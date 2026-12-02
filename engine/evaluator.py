"""Offline rubric, evidence, and judge-consistency evaluation helpers."""

from __future__ import annotations

import re
from collections import defaultdict
from datetime import datetime, timezone
from math import isclose, isfinite
from typing import Any

VAGUE_TERMS = (
    "good",
    "clear",
    "accurate",
    "appropriate",
    "nice",
    "proper",
    "effective",
    "high quality",
)
NEGATIVE_CONSTRAINT = re.compile(
    r"\b(?:do not|don't|must not|should not|never|avoid|without|mustn't|cannot|can't)\b",
    re.IGNORECASE,
)
STOP_WORDS = set(
    "a an and are as at be been being by can could did do does for from had has have "
    "he her him his i if in into is it its may might must of on or our should that "
    "the their them then there these they this those to was we were will with would "
    "you your".split()
)
NEGATIONS = {"no", "not", "never", "without", "cannot", "can't"}
ANTONYMS = (
    ("increase", "decrease"),
    ("increased", "decreased"),
    ("rise", "fall"),
    ("rose", "fell"),
    ("up", "down"),
    ("higher", "lower"),
    ("provided", "withheld"),
    ("present", "absent"),
    ("allow", "prohibit"),
    ("allowed", "prohibited"),
    ("pass", "fail"),
    ("passed", "failed"),
)


def _rewrite_description(description: str) -> str:
    replacements = (
        (r"\bgood\b", "meets the stated requirement"),
        (r"\bclear\b", "states the required information directly"),
        (r"\baccurate\b", "matches the supplied facts and values"),
        (r"\bappropriate\b", "follows the stated policy or requirement"),
        (r"\bnice\b", "meets the stated requirement"),
        (r"\bproper\b", "follows the stated procedure"),
        (r"\beffective\b", "achieves the stated outcome"),
        (r"\bhigh quality\b", "meets the stated requirements"),
    )
    improved = description
    for pattern, replacement in replacements:
        improved = re.sub(pattern, replacement, improved, flags=re.IGNORECASE)
    if not NEGATIVE_CONSTRAINT.search(improved):
        improved = improved.rstrip(". ") + (
            "; do not add unsupported claims or contradict the supplied requirements."
        )
    return improved


def lint_rubric(rubric: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    """Report vague language, missing negative constraints, and invalid weights."""
    warnings: list[dict[str, Any]] = []
    rewrites: list[dict[str, str]] = []
    criteria = rubric.get("criteria", [])
    seen_ids: set[str] = set()
    invalid_weight_ids: list[str] = []
    total_weight = 0.0

    for criterion in criteria:
        criterion_id = str(criterion.get("id", ""))
        if criterion_id in seen_ids:
            invalid_weight_ids.append(criterion_id)
        seen_ids.add(criterion_id)
        weight = criterion.get("weight")
        if not isinstance(weight, (int, float)) or isinstance(weight, bool) or weight <= 0:
            invalid_weight_ids.append(criterion_id)
        else:
            total_weight += weight

        name = str(criterion.get("name", ""))
        description = str(criterion.get("description", ""))
        guidance = criterion.get("scoringGuidance", [])
        text = f"{name} {description} {' '.join(map(str, guidance))}"
        matched = [term for term in VAGUE_TERMS if re.search(rf"\b{re.escape(term)}\b", text, re.I)]
        if matched:
            warnings.append(
                {
                    "id": f"vague-{criterion_id}",
                    "code": "vague_language",
                    "severity": "high",
                    "message": f'Criterion "{name}" uses subjective wording: {", ".join(matched)}.',
                    "criterionIds": [criterion_id],
                    "matchedText": ", ".join(matched),
                    "suggestedFix": "Replace subjective terms with an observable action, value, or test result.",
                }
            )
            rewrites.append(
                {
                    "criterionId": criterion_id,
                    "original": description,
                    "improved": _rewrite_description(description),
                    "reason": "The rewrite replaces vague language with observable requirements and an explicit constraint.",
                }
            )

        if not NEGATIVE_CONSTRAINT.search(text):
            warnings.append(
                {
                    "id": f"negative-{criterion_id}",
                    "code": "missing_negative_constraint",
                    "severity": "medium",
                    "message": f'Criterion "{name}" does not state what the response must avoid.',
                    "criterionIds": [criterion_id],
                    "suggestedFix": "Add a relevant prohibition, such as not inventing facts or contradicting the source.",
                }
            )
            if not matched:
                rewrites.append(
                    {
                        "criterionId": criterion_id,
                        "original": description,
                        "improved": _rewrite_description(description),
                        "reason": "The rewrite adds a relevant negative constraint.",
                    }
                )

    declared_weight = rubric.get("totalWeight")
    if invalid_weight_ids or (
        declared_weight is not None
        and not isclose(total_weight, declared_weight, rel_tol=1e-9, abs_tol=1e-9)
    ):
        unique_ids = list(dict.fromkeys(invalid_weight_ids))
        warnings.append(
            {
                "id": "weight-mismatch",
                "code": "weight_mismatch",
                "severity": "high",
                "message": (
                    f"Criterion weights total {total_weight:g}, but the rubric declares {declared_weight}."
                    if declared_weight is not None
                    else "Criterion weights must be unique, finite, positive values."
                ),
                "criterionIds": unique_ids,
                "suggestedFix": (
                    f"Adjust the criterion weights so they sum to {declared_weight}."
                    if declared_weight is not None
                    else "Give every criterion a unique ID and a finite positive weight."
                ),
            }
        )
    return {"warnings": warnings, "rewrites": rewrites}


def _tokenize(text: str) -> list[str]:
    return [
        token
        for token in re.findall(r"[a-z0-9]+(?:['’][a-z0-9]+)?", text.lower())
        if token not in STOP_WORDS
    ]


def _split_passages(content: str) -> list[str]:
    return [
        part.strip()
        for part in re.findall(r"[^\n]+?(?:[.!?](?=\s|$)|(?=\n|$))", content)
        if part.strip()
    ]


def _split_claims(answer: str) -> list[str]:
    claims = re.split(r"\n+|(?<=[.!?])\s+", answer)
    return [
        re.sub(r"^\s*(?:[-*•]|\d+[.)])\s*", "", claim).strip()
        for claim in claims
        if claim.strip()
    ]


def _has_contradiction(claim: str, passage: str) -> bool:
    claim_tokens = set(_tokenize(claim))
    passage_tokens = set(_tokenize(passage))
    if bool(claim_tokens & NEGATIONS) != bool(passage_tokens & NEGATIONS):
        return True
    return any(
        (left in claim_tokens and right in passage_tokens)
        or (right in claim_tokens and left in passage_tokens)
        for left, right in ANTONYMS
    )


def _match_claim(claim: str, claim_id: str, sources: list[dict[str, Any]]) -> dict[str, Any]:
    claim_tokens = list(dict.fromkeys(_tokenize(claim)))
    candidates: list[tuple[float, dict[str, Any], str]] = []
    for source in sources:
        for passage in _split_passages(str(source.get("content", ""))):
            passage_tokens = set(_tokenize(passage))
            overlap = sum(token in passage_tokens for token in claim_tokens)
            ratio = overlap / len(claim_tokens) if claim_tokens else 0
            candidates.append((ratio, source, passage))
    candidates.sort(key=lambda candidate: candidate[0], reverse=True)

    base = {"claimId": claim_id, "claim": claim}
    if not candidates or candidates[0][0] < 0.2:
        return {
            **base,
            "verdict": "unverifiable",
            "rationale": "No sufficiently relevant source passage was found.",
            "evidence": [],
        }

    overlap_ratio, source, passage = candidates[0]
    claim_numbers = re.findall(r"\b\d+(?:[,.]\d+)*(?:%|st|nd|rd|th)?\b", claim.lower())
    passage_numbers = re.findall(r"\b\d+(?:[,.]\d+)*(?:%|st|nd|rd|th)?\b", passage.lower())
    numeric_conflict = bool(claim_numbers) and overlap_ratio >= 0.25 and any(
        number not in passage_numbers for number in claim_numbers
    )
    contradiction = _has_contradiction(claim, passage)
    if numeric_conflict or contradiction:
        verdict = "contradicted"
        rationale = (
            "The relevant source passage contains different numeric values."
            if numeric_conflict
            else "The relevant source passage states the opposite polarity or outcome."
        )
        relation = "contradicts"
    elif overlap_ratio >= 0.5:
        verdict = "supported"
        rationale = "The claim's key terms match the quoted source passage."
        relation = "supports"
    else:
        verdict = "unsupported"
        rationale = "A relevant passage was found, but it does not contain enough matching detail to support the claim."
        relation = "context"

    evidence: dict[str, Any] = {
        "sourceId": source.get("id", ""),
        "sourceTitle": source.get("title", ""),
        "quotedPassage": passage,
        "relation": relation,
    }
    if source.get("locator"):
        evidence["locator"] = source["locator"]
    return {
        **base,
        "verdict": verdict,
        "confidence": min(0.99, max(0.5, overlap_ratio)),
        "rationale": rationale,
        "evidence": [evidence],
    }


def assess_claims(answer: str, sources: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        _match_claim(claim, f"claim-{index}", sources)
        for index, claim in enumerate(_split_claims(answer), start=1)
    ]


def _quality_score(claims: list[dict[str, Any]]) -> int:
    if not claims:
        return 0
    values = {"supported": 1.0, "unsupported": 0.25, "contradicted": 0.0, "unverifiable": 0.5}
    return round(sum(values[claim["verdict"]] for claim in claims) / len(claims) * 100)


def evaluate_answer(answer: str, sources: list[dict[str, Any]]) -> dict[str, Any]:
    claims = assess_claims(answer, sources)
    return {"claims": claims, "qualityScore": _quality_score(claims)}


def analyze_judge_trust(scores: list[dict[str, Any]]) -> dict[str, Any]:
    if not scores:
        raise ValueError("At least one judge score is required.")
    if any(
        not isinstance(item.get("score"), (int, float))
        or isinstance(item.get("score"), bool)
        or not isfinite(item["score"])
        for item in scores
    ):
        raise ValueError("Judge scores must be finite numbers.")

    by_item: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for entry in scores:
        by_item[str(entry["itemId"])].append(entry)
    agreements = 0
    comparisons = 0
    disagreement_count = 0
    item_variances: list[float] = []
    for entries in by_item.values():
        values = [entry["score"] for entry in entries]
        mean = sum(values) / len(values)
        item_variances.append(sum((value - mean) ** 2 for value in values) / len(values))
        for index, left in enumerate(entries):
            for right in entries[index + 1 :]:
                comparisons += 1
                if left["score"] == right["score"]:
                    agreements += 1
                else:
                    disagreement_count += 1

    position_a = [entry["score"] for entry in scores if entry.get("position") == "A"]
    position_b = [entry["score"] for entry in scores if entry.get("position") == "B"]
    a_mean = sum(position_a) / len(position_a) if position_a else None
    b_mean = sum(position_b) / len(position_b) if position_b else None
    position_delta = a_mean - b_mean if a_mean is not None and b_mean is not None else 0.0
    return {
        "agreementScore": round(agreements / comparisons * 100) if comparisons else 100,
        "metric": "percent_agreement",
        "sampleCount": len(by_item),
        "runCount": len({entry.get("runId", "default") for entry in scores}),
        "judgeIds": list(dict.fromkeys(entry["judgeId"] for entry in scores)),
        "disagreementCount": disagreement_count,
        "calculatedAt": datetime.now(timezone.utc).isoformat(),
        "scoreVariance": sum(item_variances) / len(item_variances) if item_variances else 0.0,
        "positionBiasDetected": (
            a_mean is not None and b_mean is not None and abs(position_delta) > 5
        ),
        "positionScoreDelta": position_delta,
    }


def evaluate_suite(suite: dict[str, Any]) -> dict[str, Any]:
    sources = suite.get("sources", [])
    outputs = suite.get("modelOutputs") or suite.get("answers")
    if outputs is None and isinstance(suite.get("answer"), str):
        outputs = [{"modelId": "answer", "label": "Answer", "answer": suite["answer"]}]
    if not isinstance(outputs, list) or not outputs:
        raise ValueError("Suite must contain modelOutputs, answers, or answer.")

    results = []
    for output in outputs:
        answer = output.get("answer")
        if not isinstance(answer, str) or not answer.strip():
            raise ValueError("Each model output must contain a non-empty answer.")
        evaluation = evaluate_answer(answer, sources)
        results.append(
            {
                "modelId": output.get("modelId", "answer"),
                "label": output.get("label", output.get("modelId", "Answer")),
                **evaluation,
            }
        )
    score = min(result["qualityScore"] for result in results)
    report: dict[str, Any] = {
        "suiteId": suite.get("id", "unnamed-suite"),
        "title": suite.get("title", "Evaluation suite"),
        "score": score,
        "answers": results,
        "rubricDoctor": lint_rubric(suite.get("rubric", {"criteria": []})),
    }
    if isinstance(suite.get("judgeScores"), list) and suite["judgeScores"]:
        report["judgeTrust"] = analyze_judge_trust(suite["judgeScores"])
    return report
