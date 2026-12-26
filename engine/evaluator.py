"""Offline rubric, evidence, and judge-consistency evaluation helpers.

Claim matching is a lexical and numeric heuristic. It compares shared terms,
numbers, negations, and a short antonym list. It does not perform semantic
entailment, so treat its verdicts as a triage aid, not as ground truth.
"""

from __future__ import annotations

import html
import json
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from math import floor, isfinite, sqrt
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
# lib/engine.ts uses JavaScript regex semantics: ASCII-only \b and \d, and a fixed
# whitespace set. Every pattern here is built to match so both engines agree.
JS_WHITESPACE = (
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008"
    "\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
)
_WS = f"[{re.escape(JS_WHITESPACE)}]"
NEGATIVE_CONSTRAINT = re.compile(
    r"\b(?:do not|don't|must not|should not|never|avoid|without|mustn't|cannot|can't)\b",
    re.IGNORECASE | re.ASCII,
)
NUMBER_TEXT = r"[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?"
MONTH_TEXT = (
    r"jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?"
    r"|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?"
)
MULTIPLIER_TEXT = "thousand|million|billion|trillion"
_FLAGS = re.IGNORECASE | re.ASCII
ISO_DATE = re.compile(r"\b([0-9]{4})-([0-9]{2})-([0-9]{2})\b", _FLAGS)
MONTH_DAY = re.compile(
    rf"\b({MONTH_TEXT})\.?[ \t]+([0-9]{{1,2}})(?:st|nd|rd|th)?\b(?:,?[ \t]+([0-9]{{4}})\b)?", _FLAGS
)
DAY_MONTH = re.compile(
    rf"\b([0-9]{{1,2}})(?:st|nd|rd|th)?[ \t]+(?:of[ \t]+)?({MONTH_TEXT})\b\.?(?:,?[ \t]+([0-9]{{4}})\b)?",
    _FLAGS,
)
MONTH_YEAR = re.compile(rf"\b({MONTH_TEXT})\.?,?[ \t]+([0-9]{{4}})\b", _FLAGS)
CURRENCY_SYMBOL = re.compile(
    rf"([$€£¥])[ \t]?({NUMBER_TEXT})(?:[ \t]?({MULTIPLIER_TEXT})|(bn|b|k|m))?\b", _FLAGS
)
CURRENCY_WORD = re.compile(
    rf"\b({NUMBER_TEXT})(?:[ \t]?({MULTIPLIER_TEXT}))?[ \t]?(dollars?|usd|euros?|eur|gbp|yen|jpy)\b",
    _FLAGS,
)
PERCENT = re.compile(rf"\b({NUMBER_TEXT})[ \t]?(?:%|percent\b|per[ \t]?cent\b)", _FLAGS)
PLAIN_NUMBER = re.compile(
    rf"\b({NUMBER_TEXT})(?:(st|nd|rd|th)\b|[ \t]?({MULTIPLIER_TEXT})\b)?\b", _FLAGS
)
HEDGE = re.compile(r"\b(?:about|approximately|approx|around|roughly|nearly|almost|circa)\b|~", _FLAGS)
CLAUSE_SPLIT = re.compile(rf"[,;:]|{_WS}+(?:but|however|although|though|while|whereas|yet){_WS}+", _FLAGS)
PROHIBITION = re.compile(
    r"^[^a-z0-9]*(?:do not|don['’]t|never|avoid|must not|mustn['’]t|should not|shouldn['’]t|cannot|without)\b",
    _FLAGS,
)
PROHIBITION_TAIL = re.compile(
    r"[;,.]?[ \t]*(?:do not|don['’]t|must not|should not|never|avoid|without)\b[^\n\r\u2028\u2029]*",
    _FLAGS,
)
MONTH_NAMES = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
MULTIPLIERS = {
    "thousand": 1e3,
    "million": 1e6,
    "billion": 1e9,
    "trillion": 1e12,
    "k": 1e3,
    "m": 1e6,
    "b": 1e9,
    "bn": 1e9,
}
CURRENCY_SYMBOLS = {"$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY"}
CURRENCY_WORDS = {
    "dollar": "USD",
    "dollars": "USD",
    "usd": "USD",
    "euro": "EUR",
    "euros": "EUR",
    "eur": "EUR",
    "gbp": "GBP",
    "yen": "JPY",
    "jpy": "JPY",
}
STOP_WORDS = set(
    "a an and are as at be been being by can could did do does for from had has have "
    "he her him his i if in into is it its may might must of on or our should that "
    "the their them then there these they this those to was we were will with would "
    "you your".split()
)
RUBRIC_STOP_WORDS = set(
    "report reports state states provide provides include includes mention mentions give gives "
    "ensure ensures answer answers response responses exactly stated source sources supplied given "
    "requested required requirement requirements explain explains describe describes say says "
    "identify identifies specify specifies list lists correctly accurately precisely clearly "
    "explicitly whether how what which where when why over per versus either both each any all "
    "only also than".split()
)
NEGATIONS = {
    "no",
    "not",
    "never",
    "without",
    "cannot",
    "can't",
    "none",
    "neither",
    "nor",
    "nothing",
    "unable",
}
ANTONYMS = (
    ("increase", "decrease"),
    ("increased", "decreased"),
    ("increases", "decreases"),
    ("increasing", "decreasing"),
    ("rise", "fall"),
    ("rose", "fell"),
    ("rises", "falls"),
    ("rising", "falling"),
    ("grew", "shrank"),
    ("grow", "shrink"),
    ("grows", "shrinks"),
    ("gain", "loss"),
    ("profit", "loss"),
    ("up", "down"),
    ("higher", "lower"),
    ("more", "less"),
    ("more", "fewer"),
    ("above", "below"),
    ("before", "after"),
    ("maximum", "minimum"),
    ("provided", "withheld"),
    ("present", "absent"),
    ("allow", "prohibit"),
    ("allowed", "prohibited"),
    ("allowed", "forbidden"),
    ("permitted", "forbidden"),
    ("avoid", "take"),
    ("avoid", "use"),
    ("required", "optional"),
    ("mandatory", "optional"),
    ("safe", "unsafe"),
    ("enabled", "disabled"),
    ("approved", "rejected"),
    ("approved", "denied"),
    ("accepted", "rejected"),
    ("include", "exclude"),
    ("included", "excluded"),
    ("true", "false"),
    ("pass", "fail"),
    ("passed", "failed"),
)
# Weights for blending the rubric and claim scores into overallQualityScore.
RUBRIC_SCORE_WEIGHT = 0.6
CLAIM_SCORE_WEIGHT = 0.4
SATISFIED_THRESHOLD = 0.75
RUBRIC_SCALES = ("1-5", "1-10", "pass_fail")
# Scoring is always deterministic and offline. "model_judge" only attaches metadata that an
# outside judge produced; it is reported next to the scores and never blended into them.
EVALUATION_MODES = ("deterministic", "model_judge")
DETERMINISTIC_PROVENANCE = "deterministic_evidence"
MODEL_JUDGE_PROVENANCE = "model_judge"
SCORE_PROVENANCE = {
    "claimVerificationScore": DETERMINISTIC_PROVENANCE,
    "rubricScore": DETERMINISTIC_PROVENANCE,
    "overallQualityScore": DETERMINISTIC_PROVENANCE,
}


def _js_trim(text: str) -> str:
    return text.strip(JS_WHITESPACE)


def _round_half_up(value: float) -> int:
    """Match JavaScript Math.round; Python's round() rounds halves to even."""
    return floor(value + 0.5)


def _js_number(value: float) -> str:
    """Format a number the way JavaScript's String(number) does."""
    value = float(value)
    if value != value:
        return "NaN"
    if value in (float("inf"), float("-inf")):
        return "Infinity" if value > 0 else "-Infinity"
    if value == 0:
        return "0"
    sign = "-" if value < 0 else ""
    _, raw, exponent = Decimal(repr(abs(value))).as_tuple()
    digits = "".join(map(str, raw))
    stripped = digits.rstrip("0")
    exponent += len(digits) - len(stripped)
    digits = stripped
    count = len(digits)
    point = count + exponent
    if count <= point <= 21:
        body = digits + "0" * (point - count)
    elif 0 < point <= 21:
        body = f"{digits[:point]}.{digits[point:]}"
    elif -6 < point <= 0:
        body = "0." + "0" * -point + digits
    else:
        mantissa = digits if count == 1 else f"{digits[0]}.{digits[1:]}"
        body = f"{mantissa}e{'+' if point > 0 else '-'}{abs(point - 1)}"
    return sign + body


def _negative_constraint_clause(criterion: dict[str, Any]) -> str:
    """A "do not ..." clause built from what this criterion actually asks for."""
    expected = criterion.get("expectedOutcome")
    text = " ".join(
        [
            str(criterion.get("name", "")),
            str(criterion.get("description", "")),
            expected if isinstance(expected, str) else "",
        ]
    )
    quantities, masked = _extract_quantities(text)
    values = list(dict.fromkeys(quantity.raw for quantity in quantities))[:3]
    vague_words = {term for term in VAGUE_TERMS if " " not in term}
    terms = [term for term in _criterion_terms(masked) if term not in vague_words][:3]
    source_ids = criterion.get("evidenceSourceIds")
    allowed = [item for item in source_ids if isinstance(item, str)] if isinstance(source_ids, list) else []
    scope = f"sources {', '.join(allowed)}" if allowed else "the supplied sources"
    if values:
        return f"do not change or contradict {', '.join(values)} as stated in {scope}"
    if terms:
        quoted = ", ".join(f'"{term}"' for term in terms)
        return f"do not make claims about {quoted} that {scope} do not support"
    return "do not add unsupported claims or contradict the supplied requirements"


def _rewrite_description(criterion: dict[str, Any]) -> str:
    description = str(criterion.get("description", ""))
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
        improved = re.sub(pattern, replacement, improved, flags=re.IGNORECASE | re.ASCII)
    if not NEGATIVE_CONSTRAINT.search(improved):
        improved = f"{_js_trim(improved).rstrip('. ')}; {_negative_constraint_clause(criterion)}."
    return improved


def lint_rubric(rubric: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    """Report vague language, missing negative constraints, and invalid weights."""
    if not isinstance(rubric, dict):
        raise ValueError("Rubric must be an object.")
    criteria = rubric.get("criteria", [])
    if not isinstance(criteria, list) or not all(isinstance(item, dict) for item in criteria):
        raise ValueError("Rubric criteria must be a list of objects.")
    declared = rubric.get("totalWeight")
    if declared is not None and (
        not isinstance(declared, (int, float)) or isinstance(declared, bool) or not isfinite(declared)
    ):
        raise ValueError("Rubric totalWeight must be a finite number.")
    warnings: list[dict[str, Any]] = []
    rewrites: list[dict[str, str]] = []
    id_counts: dict[str, int] = {}
    invalid_weight_ids: list[str] = []
    total_weight = 0.0

    for criterion in criteria:
        raw_id = criterion.get("id")
        criterion_id = "" if raw_id is None else str(raw_id)
        id_counts[criterion_id] = id_counts.get(criterion_id, 0) + 1
        weight = criterion.get("weight")
        if (
            not isinstance(weight, (int, float))
            or isinstance(weight, bool)
            or not isfinite(weight)
            or weight <= 0
        ):
            invalid_weight_ids.append(criterion_id)
        else:
            total_weight += weight

        name = str(criterion.get("name", ""))
        description = str(criterion.get("description", ""))
        guidance = criterion.get("scoringGuidance", [])
        if not isinstance(guidance, list):
            raise ValueError("Criterion scoringGuidance must be a list.")
        text = f"{name} {description} {' '.join(map(str, guidance))}"
        matched = [
            term
            for term in VAGUE_TERMS
            if re.search(rf"\b{re.escape(term)}\b", text, re.IGNORECASE | re.ASCII)
        ]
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
                    "improved": _rewrite_description(criterion),
                    "reason": "The rewrite replaces vague language with observable requirements and an explicit constraint.",
                }
            )

        if not NEGATIVE_CONSTRAINT.search(text):
            clause = _negative_constraint_clause(criterion)
            warnings.append(
                {
                    "id": f"negative-{criterion_id}",
                    "code": "missing_negative_constraint",
                    "severity": "medium",
                    "message": f'Criterion "{name}" does not state what the response must avoid.',
                    "criterionIds": [criterion_id],
                    "suggestedFix": f"Add a prohibition tied to this criterion, for example: {clause}.",
                }
            )
            if not matched:
                rewrites.append(
                    {
                        "criterionId": criterion_id,
                        "original": description,
                        "improved": _rewrite_description(criterion),
                        "reason": f"The rewrite adds a negative constraint drawn from this criterion: {clause}.",
                    }
                )

    for duplicate_id, count in id_counts.items():
        if count > 1:
            warnings.append(
                {
                    "id": f"duplicate-id-{duplicate_id}",
                    "code": "duplicate_criterion_id",
                    "severity": "high",
                    "message": (
                        f'Criterion ID "{duplicate_id}" is used by {count} criteria, '
                        "so their scores cannot be told apart."
                    ),
                    "criterionIds": [duplicate_id],
                    "suggestedFix": f'Give each criterion that uses the ID "{duplicate_id}" its own unique ID.',
                }
            )

    declared_weight = rubric.get("totalWeight")
    mismatched = declared_weight is not None and abs(total_weight - declared_weight) > 1e-9
    if invalid_weight_ids or mismatched:
        invalid_weight_ids = list(dict.fromkeys(invalid_weight_ids))
        messages: list[str] = []
        fixes: list[str] = []
        if invalid_weight_ids:
            listed = ", ".join(f'"{item}"' for item in invalid_weight_ids)
            messages.append(f"Criteria with a missing, non-finite, or non-positive weight: {listed}.")
            fixes.append("Give every listed criterion a finite positive weight.")
        if mismatched:
            messages.append(
                f"Criterion weights total {_js_number(total_weight)}, but the rubric declares "
                f"{_js_number(declared_weight)}."
            )
            fixes.append(f"Adjust the criterion weights so they sum to {_js_number(declared_weight)}.")
        warnings.append(
            {
                "id": "weight-mismatch",
                "code": "weight_mismatch",
                "severity": "high",
                "message": " ".join(messages),
                "criterionIds": invalid_weight_ids,
                "suggestedFix": " ".join(fixes),
            }
        )
    return {"warnings": warnings, "rewrites": rewrites}


def _tokenize(text: str) -> list[str]:
    return [
        token
        for token in re.findall(r"[a-z0-9]+(?:'[a-z0-9]+)?", text.lower().replace("’", "'"))
        if token not in STOP_WORDS
    ]


def _split_passages(content: str) -> list[str]:
    return [
        part
        for part in (
            _js_trim(match)
            for match in re.findall(rf"[^\n]+?(?:[.!?](?={_WS}|$)|(?=\n|$))", content)
        )
        if part
    ]


def _split_claims(answer: str) -> list[str]:
    claims = re.split(rf"\n+|(?<=[.!?]){_WS}+", answer)
    cleaned = (
        _js_trim(re.sub(rf"^{_WS}*(?:[-*•]|\d+[.)]){_WS}*", "", claim)) for claim in claims
    )
    return [claim for claim in cleaned if claim]


def _round_to(value: float, factor: int) -> float:
    return floor(value * factor + 0.5) / factor


@dataclass
class _Quantity:
    kind: str
    raw: str
    value: float
    # Size of the last stated digit, so "2.4 billion" has a step of 1e8.
    step: float
    rounded: bool
    unit: str = ""
    year: int | None = None
    month: int | None = None
    day: int | None = None


def _number_quantity(kind: str, raw: str, digits: str, multiplier: float, unit: str) -> _Quantity:
    clean = digits.replace(",", "")
    decimals = len(clean) - clean.index(".") - 1 if "." in clean else 0
    return _Quantity(
        kind=kind,
        raw=_js_trim(raw),
        value=float(clean) * multiplier,
        step=float(f"1e-{decimals}") * multiplier,
        rounded=decimals > 0 or multiplier > 1,
        unit=unit,
    )


def _date_quantity(raw: str, year: int | None, month: int, day: int | None) -> _Quantity | None:
    if month < 1 or month > 12 or (day is not None and (day < 1 or day > 31)):
        return None
    return _Quantity("date", _js_trim(raw), 0.0, 0.0, False, "", year, month, day)


def _month_number(name: str) -> int:
    return MONTH_NAMES.index(name[:3].lower()) + 1


def _optional_int(text: str | None) -> int | None:
    return None if text is None else int(text)


def _scan(text: str, pattern: re.Pattern[str], handle: Any, found: list[_Quantity]) -> str:
    parts: list[str] = []
    last = 0
    for match in pattern.finditer(text):
        quantity = handle(match)
        if quantity is None:
            continue
        found.append(quantity)
        parts.append(text[last : match.start()])
        parts.append(" " * len(match.group(0)))
        last = match.end()
    parts.append(text[last:])
    return "".join(parts)


def _extract_quantities(text: str) -> tuple[list[_Quantity], str]:
    """Find dates, currency, percentages, ordinals, and plain numbers.

    Each span is blanked once read, so "$2.4 billion" is never also counted as "2.4".
    """
    found: list[_Quantity] = []
    rest = _scan(
        text,
        ISO_DATE,
        lambda m: _date_quantity(m.group(0), int(m.group(1)), int(m.group(2)), int(m.group(3))),
        found,
    )
    rest = _scan(
        rest,
        MONTH_DAY,
        lambda m: _date_quantity(
            m.group(0), _optional_int(m.group(3)), _month_number(m.group(1)), int(m.group(2))
        ),
        found,
    )
    rest = _scan(
        rest,
        DAY_MONTH,
        lambda m: _date_quantity(
            m.group(0), _optional_int(m.group(3)), _month_number(m.group(2)), int(m.group(1))
        ),
        found,
    )
    rest = _scan(
        rest,
        MONTH_YEAR,
        lambda m: _date_quantity(m.group(0), int(m.group(2)), _month_number(m.group(1)), None),
        found,
    )
    rest = _scan(
        rest,
        CURRENCY_SYMBOL,
        lambda m: _number_quantity(
            "currency",
            m.group(0),
            m.group(2),
            MULTIPLIERS.get((m.group(3) or m.group(4) or "").lower(), 1.0),
            CURRENCY_SYMBOLS[m.group(1)],
        ),
        found,
    )
    rest = _scan(
        rest,
        CURRENCY_WORD,
        lambda m: _number_quantity(
            "currency",
            m.group(0),
            m.group(1),
            MULTIPLIERS.get((m.group(2) or "").lower(), 1.0),
            CURRENCY_WORDS[m.group(3).lower()],
        ),
        found,
    )
    rest = _scan(
        rest,
        PERCENT,
        lambda m: _number_quantity("percent", m.group(0), m.group(1), 1.0, ""),
        found,
    )
    rest = _scan(
        rest,
        PLAIN_NUMBER,
        lambda m: _number_quantity(
            "ordinal" if m.group(2) else "number",
            m.group(0),
            m.group(1),
            MULTIPLIERS.get((m.group(3) or "").lower(), 1.0),
            "",
        ),
        found,
    )
    return found, rest


def _comparable(left: _Quantity, right: _Quantity) -> bool:
    if left.kind == "date" or right.kind == "date":
        return left.kind == right.kind
    if left.kind == "number" or right.kind == "number":
        return True
    return left.kind == right.kind and left.unit == right.unit


def _compare_quantity(claim: _Quantity, source: _Quantity, hedged: bool) -> str | None:
    """How well a claimed quantity agrees with a source quantity, or None on a mismatch."""
    if claim.kind == "date":
        if claim.month != source.month:
            return None
        partial = False
        for stated, known in ((claim.year, source.year), (claim.day, source.day)):
            if stated is None:
                continue
            if known is None:
                partial = True
            elif stated != known:
                return None
        return "within_tolerance" if partial else "exact"
    gap = abs(claim.value - source.value)
    scale = max(abs(claim.value), abs(source.value))
    if gap <= scale * 1e-9:
        return "exact"
    if claim.rounded and claim.step > source.step and gap <= (claim.step / 2) * (1 + 1e-9):
        return "within_tolerance"
    if hedged and gap <= scale * 0.05:
        return "within_tolerance"
    return None


def _check_quantity(claim: _Quantity, sources: list[_Quantity], hedged: bool) -> dict[str, Any]:
    base = {"claimValue": claim.raw, "kind": claim.kind}
    comparable = [source for source in sources if _comparable(claim, source)]
    if not comparable:
        return {**base, "outcome": "absent"}
    tolerant = None
    for source in comparable:
        grade = _compare_quantity(claim, source, hedged)
        if grade == "exact":
            return {**base, "outcome": "exact", "sourceValue": source.raw}
        if grade and tolerant is None:
            tolerant = source
    if tolerant is not None:
        return {**base, "outcome": "within_tolerance", "sourceValue": tolerant.raw}
    nearest = comparable[0]
    for source in comparable:
        if abs(source.value - claim.value) < abs(nearest.value - claim.value):
            nearest = source
    return {**base, "outcome": "conflict", "sourceValue": nearest.raw}


def _is_negation(token: str) -> bool:
    return token in NEGATIONS or token.endswith("n't")


def _negation_count(tokens: list[str]) -> int:
    return sum(1 for token in tokens if _is_negation(token))


def _best_clause_tokens(claim_tokens: set[str], passage: str) -> list[str]:
    """Tokens of the passage clause sharing the most terms with the claim.

    Scoping to one clause keeps a "not" elsewhere in the sentence from flipping the verdict.
    """
    best: list[str] | None = None
    best_overlap = 0
    for clause in CLAUSE_SPLIT.split(passage):
        tokens = _tokenize(clause)
        clause_set = set(tokens)
        overlap = sum(1 for token in claim_tokens if token in clause_set)
        if overlap > best_overlap:
            best = tokens
            best_overlap = overlap
    return best if best is not None else _tokenize(passage)


def _contradiction_kind(claim_tokens: list[str], clause_tokens: list[str]) -> str | None:
    """A flipped negation or an opposing term is a contradiction. Both together cancel out."""
    claim_set = set(claim_tokens)
    clause_set = set(clause_tokens)
    negation_flip = _negation_count(claim_tokens) % 2 != _negation_count(clause_tokens) % 2
    antonym_flip = any(
        (left in claim_set and right in clause_set) or (right in claim_set and left in clause_set)
        for left, right in ANTONYMS
    )
    if negation_flip == antonym_flip:
        return None
    return "negation" if negation_flip else "antonym"


def _entity_key(text: str) -> str | None:
    match = re.search(r"\b(?:room|plan|team|group|model|site|route|product|class|option|phase|unit) [a-z]\b", text.lower(), re.ASCII)
    return match[0] if match else None


def _extra_detail(claim: str, passage: str) -> bool:
    a, b = (s.lower().strip().rstrip(".!?") for s in (claim, passage))
    if len(b) >= 10 and a.startswith(b + " ") and a[len(b)+1:] not in ("and", "or", "but"):
        return True
    reason = re.search(r"\b(?:because of|because|due to|caused by|thanks to|attributed to|as a result of)\s+(.+)", a)
    return bool(reason and reason[0] not in b)


def _numeric_frame(text: str) -> str:
    return re.sub(r"\d+(?:[.,]\d+)*", "#", text.lower().rstrip(".!?"), flags=re.ASCII)


def _temperature(text: str):
    m = re.search(r"(?:^|\s)((minus |negative |positive |plus |[+-])?(\d{1,4})\s*(?:degrees?\s+|°\s*)(celsius|fahrenheit|c|f)\b)", text, re.I)
    if m:
        sign = -1 if (m[2] or "").lower() in ("minus ", "negative ", "-") else 1
        return m[1], m[4][0].lower(), int(m[3]) * sign
    return None


def _mass(text: str) -> tuple[str, int] | None:
    matches = list(re.finditer(r"(?<![\w.,+-])(\d{1,9})\s*(kilograms?|kg|grams?|g|milligrams?|mg)\b", text, re.I | re.ASCII))
    if len(matches) != 1 or "/" in text or " per " in text.lower():
        return None
    m = matches[0]
    scale = {"k": 1000000, "m": 1, "g": 1000}[m[2][0].lower()]
    return m[0], int(m[1]) * scale


def _match_claim(claim: str, claim_id: str, sources: list[dict[str, Any]]) -> dict[str, Any]:
    entity = _entity_key(claim)
    claim_tokens = _tokenize(claim)
    claim_quantities, claim_masked = _extract_quantities(claim)
    unique_claim_tokens = list(dict.fromkeys(_tokenize(claim_masked)))
    hedged = HEDGE.search(claim) is not None
    candidates: list[tuple[float, int, dict[str, Any], str, list[_Quantity]]] = []
    for source in sources:
        for passage in _split_passages(str(source.get("content", ""))):
            if entity and _entity_key(passage) not in (None, entity):
                continue
            passage_quantities, passage_masked = _extract_quantities(passage)
            passage_tokens = set(_tokenize(passage_masked))
            overlap = sum(token in passage_tokens for token in unique_claim_tokens)
            ratio = overlap / len(unique_claim_tokens) if unique_claim_tokens else 0
            matched = sum(
                _check_quantity(quantity, passage_quantities, hedged)["outcome"]
                in ("exact", "within_tolerance")
                for quantity in claim_quantities
            )
            candidates.append((ratio, matched, source, passage, passage_quantities))
    candidates.sort(key=lambda candidate: (-candidate[0], -candidate[1]))

    base = {"claimId": claim_id, "claim": claim}
    if not candidates or candidates[0][0] < 0.2:
        return {
            **base,
            "verdict": "unverifiable",
            "matchScore": _round_to(candidates[0][0] if candidates else 0, 10000),
            "matchConfidence": 0,
            "evidenceStatus": "irrelevant" if candidates else "none",
            "quantityChecks": [],
            "rationale": (
                "No source passage shared enough terms with the claim to compare."
                if candidates
                else "No source passages were supplied."
            ),
            "evidence": [],
        }

    overlap, _, source, passage, passage_quantities = candidates[0]
    aligned = (len(claim_quantities) > 1 and len(claim_quantities) == len(passage_quantities)
               and (_numeric_frame(claim) == _numeric_frame(passage)
                    or (all(q.kind == "date" for q in claim_quantities)
                        and claim_masked.lower() == _extract_quantities(passage)[1].lower())))
    checks = [_check_quantity(q, [passage_quantities[i]] if aligned else passage_quantities, hedged)
              for i, q in enumerate(claim_quantities)]
    if len(checks) == 1 and checks[0]["kind"] == "number" and len(passage_quantities) == 1:
        x, y = _temperature(claim), _temperature(passage)
        if x and y and x[1] == y[1]:
            checks[0] = dict(kind="number", claimValue=x[0], sourceValue=y[0],
                             outcome="exact" if x[2] == y[2] else "conflict")
        a, b = _mass(claim), _mass(passage)
        if a and b:
            checks[0] = dict(kind="number", claimValue=a[0], sourceValue=b[0],
                             outcome="exact" if a[1] == b[1] else "conflict")
    conflict = next((check for check in checks if check["outcome"] == "conflict"), None)
    absent = next((check for check in checks if check["outcome"] == "absent"), None)
    flip = _contradiction_kind(
        claim_tokens, _best_clause_tokens(set(unique_claim_tokens), passage)
    )
    if conflict and overlap >= 0.25:
        verdict = "contradicted"
        rationale = (
            f"Heuristic flag: {conflict['claimValue']} in the claim does not match "
            f"{conflict['sourceValue']} in the best-matching passage."
        )
        relation = "contradicts"
        strength = 1.0
    elif flip:
        verdict = "contradicted"
        rationale = (
            "Heuristic flag: negation differs from the best-matching passage."
            if flip == "negation"
            else "Heuristic flag: an opposing term differs from the best-matching passage."
        )
        relation = "contradicts"
        strength = 0.8 if flip == "negation" else 0.7
    elif absent:
        verdict = "unsupported"
        rationale = (
            f"The best-matching passage does not state a comparable value for {absent['claimValue']}."
        )
        relation = "context"
        strength = 0.5
    elif _extra_detail(claim, passage):
        verdict = "unsupported"
        rationale = "The claim adds a qualifier or cause not stated in the matched passage."
        relation = "context"
        strength = 0.5
    elif overlap >= 0.5:
        verdict = "supported"
        rationale = "Most key terms in the claim also appear in the quoted passage (lexical match)."
        relation = "supports"
        strength = 1.0 if all(check["outcome"] == "exact" for check in checks) else 0.9
    else:
        verdict = "unsupported"
        rationale = "A relevant passage was found, but it does not contain enough matching detail to support the claim."
        relation = "context"
        strength = 0.5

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
        "matchScore": _round_to(overlap, 10000),
        "matchConfidence": _round_to(min(0.99, overlap * strength), 100),
        "evidenceStatus": "matched",
        "quantityChecks": checks,
        "rationale": rationale,
        "evidence": [evidence],
    }


def assess_claims(answer: str, sources: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        _match_claim(claim, f"claim-{index}", sources)
        for index, claim in enumerate(_split_claims(answer), start=1)
    ]


def _claim_verification_score(claims: list[dict[str, Any]]) -> int:
    if not claims:
        return 0
    values = {"supported": 1.0, "unsupported": 0.25, "contradicted": 0.0, "unverifiable": 0.5}
    return _round_half_up(
        sum(values[claim["verdict"]] for claim in claims) / len(claims) * 100
    )


def _scale_max(scale: Any) -> int:
    if scale == "1-10":
        return 10
    return 1 if scale == "pass_fail" else 5


def _stem(token: str) -> str:
    """Crude suffix stripping so "increase", "increased", and "increases" count as the same term."""
    result = token
    for suffix in ("ing", "ed", "es", "s"):
        if result.endswith(suffix) and len(result) - len(suffix) >= 3:
            result = result[: -len(suffix)]
            break
    return result[:-1] if len(result) > 3 and result.endswith("e") else result


def _stem_set(text: str) -> set[str]:
    return {_stem(token) for token in _tokenize(text)}


def _criterion_terms(text: str) -> list[str]:
    seen: set[str] = set()
    terms: list[str] = []
    for token in _tokenize(text):
        if (
            token in RUBRIC_STOP_WORDS
            or _is_negation(token)
            or token == "avoid"
            or re.fullmatch(r"[0-9]+", token)
        ):
            continue
        root = _stem(token)
        if root in seen:
            continue
        seen.add(root)
        terms.append(token)
    return terms


def _check_expected(expected: _Quantity, claims: list[dict[str, Any]]) -> tuple[str, str | None]:
    """Look for a value like the expected one in the claims, treating each claim's hedging as tolerance."""
    conflicting: str | None = None
    for claim in claims:
        hedged = HEDGE.search(claim["claim"]) is not None
        for stated in _extract_quantities(claim["claim"])[0]:
            if not _comparable(stated, expected):
                continue
            if _compare_quantity(stated, expected, hedged):
                return "matched", None
            if conflicting is None:
                conflicting = stated.raw
    return ("absent", None) if conflicting is None else ("conflict", conflicting)


def _has_negation(text: str) -> bool:
    return any(_is_negation(token) or token == "avoid" for token in _tokenize(text))


def _asserts_prohibited(claim: str, topic_terms: list[str]) -> bool:
    """True when a clause that carries the prohibited terms is not itself negated.

    A "not" in an unrelated clause ("it did not miss, but revenue will grow") must not
    excuse the clause that makes the prohibited statement. When the terms are spread
    over several clauses, no single clause qualifies and the whole claim is judged.
    """
    needed = min(2, len(topic_terms))
    scoped = [
        clause
        for clause in CLAUSE_SPLIT.split(claim)
        if sum(1 for term in topic_terms if _stem(term) in _stem_set(clause)) >= needed
    ]
    return any(not _has_negation(clause) for clause in (scoped or [claim]))


def _evaluate_criterion(
    criterion: dict[str, Any], claims: list[dict[str, Any]], sources: list[dict[str, Any]]
) -> dict[str, Any]:
    expected_text = _js_trim(str(criterion.get("expectedOutcome") or ""))
    description = str(criterion.get("description", ""))
    requirement = expected_text or description
    is_prohibition = PROHIBITION.search(_js_trim(requirement)) is not None

    def positive(text: str) -> str:
        # A "do not ..." tail on a positive criterion forbids content; the answer need not state it.
        return text if is_prohibition else PROHIBITION_TAIL.sub("", text, count=1)

    expected_quantities, masked = _extract_quantities(positive(requirement))
    required_terms = _criterion_terms(masked)
    all_missing = [f'required term "{term}"' for term in required_terms] + [
        f'expected value "{quantity.raw}"' for quantity in expected_quantities
    ]

    def outcome(
        status: str,
        normalized: float,
        explanation: str,
        ids: list[str],
        missing: list[str] | None = None,
        supporting: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        return {
            "status": status,
            "normalized": normalized,
            "explanation": explanation,
            "supportingEvidence": supporting or [],
            "missingEvidence": missing or [],
            "relevantClaimIds": ids,
        }

    if not claims:
        return outcome("missing_evidence", 0, "The answer contains no claims.", [], all_missing)

    topic_terms = _criterion_terms(
        f"{criterion.get('name', '')} {positive(description)} {positive(expected_text)}"
    )
    relevant = []
    for claim in claims:
        roots = _stem_set(claim["claim"])
        shared = sum(1 for term in topic_terms if _stem(term) in roots)
        if topic_terms and shared >= min(2, len(topic_terms)):
            relevant.append(claim)
    relevant_ids = [claim["claimId"] for claim in relevant]

    if is_prohibition:
        violations = [claim for claim in relevant if _asserts_prohibited(claim["claim"], topic_terms)]
        if violations:
            ids = [claim["claimId"] for claim in violations]
            return outcome(
                "contradicted",
                0,
                f"Claim {', '.join(ids)} asserts content this criterion prohibits.",
                ids,
            )
        return outcome(
            "satisfied",
            1,
            "No claim in the answer asserts prohibited content (lexical check).",
            relevant_ids,
        )

    allowed_ids = criterion.get("evidenceSourceIds")
    if allowed_ids is not None:
        allowed_sources = [source for source in sources if source.get("id") in allowed_ids]
        scoped = [_match_claim(claim["claim"], claim["claimId"], allowed_sources) for claim in relevant]
    else:
        scoped = relevant
    if not scoped:
        return outcome(
            "missing_evidence", 0, "No claim in the answer addresses this criterion.", [], all_missing
        )

    contradicted = [claim for claim in scoped if claim["verdict"] == "contradicted"]
    if contradicted:
        ids = [claim["claimId"] for claim in contradicted]
        return outcome(
            "contradicted", 0, f"Claim {', '.join(ids)} contradicts the supplied sources.", relevant_ids
        )
    for quantity in expected_quantities:
        state, found = _check_expected(quantity, scoped)
        if state == "conflict":
            return outcome(
                "contradicted",
                0,
                f"The answer states {found} where {quantity.raw} is expected.",
                relevant_ids,
            )

    supported = [claim for claim in scoped if claim["verdict"] == "supported"]
    if not supported:
        return outcome(
            "missing_evidence",
            0,
            "The answer addresses this criterion, but the supplied sources do not support those claims.",
            relevant_ids,
            [f"source support for {claim['claimId']}" for claim in scoped],
        )

    supported_roots = {root for claim in supported for root in _stem_set(claim["claim"])}
    uncovered_terms = [term for term in required_terms if _stem(term) not in supported_roots]
    uncovered_values = [
        quantity
        for quantity in expected_quantities
        if _check_expected(quantity, supported)[0] != "matched"
    ]
    total = len(required_terms) + len(expected_quantities)
    covered = total - len(uncovered_terms) - len(uncovered_values)
    coverage = covered / total if total else 1
    normalized = _round_to(coverage * len(supported) / len(scoped), 10000)
    missing_evidence = [f'required term "{term}"' for term in uncovered_terms] + [
        f'expected value "{quantity.raw}"' for quantity in uncovered_values
    ]
    if normalized == 0:
        return outcome(
            "missing_evidence",
            0,
            "The answer touches this topic but states none of the required content.",
            relevant_ids,
            missing_evidence,
        )
    return outcome(
        "satisfied" if normalized >= SATISFIED_THRESHOLD else "partial",
        normalized,
        f"Covered {covered} of {total} required items; {len(supported)} of {len(scoped)} "
        "relevant claims are supported by the sources.",
        relevant_ids,
        missing_evidence,
        [item for claim in supported for item in claim["evidence"]],
    )


def _valid_weight(weight: Any) -> bool:
    return (
        isinstance(weight, (int, float)) and not isinstance(weight, bool) and isfinite(weight) and weight > 0
    )


def _validate_rubric(rubric: dict[str, Any]) -> None:
    scale = rubric.get("scale")
    if scale is not None and scale not in RUBRIC_SCALES:
        raise ValueError("Rubric scale must be 1-5, 1-10, or pass_fail.")
    for criterion in rubric.get("criteria", []):
        expected = criterion.get("expectedOutcome")
        if expected is not None and not isinstance(expected, str):
            raise ValueError("Criterion expectedOutcome must be a string.")
        ids = criterion.get("evidenceSourceIds")
        if ids is not None and (
            not isinstance(ids, list) or not all(isinstance(item, str) for item in ids)
        ):
            raise ValueError("Criterion evidenceSourceIds must be a list of strings.")


def evaluate_rubric(
    rubric: dict[str, Any], claims: list[dict[str, Any]], sources: list[dict[str, Any]]
) -> dict[str, Any]:
    """Score each criterion on its own.

    A criterion only earns credit for answer claims the sources back, so missing or
    irrelevant evidence scores 0 instead of passing.
    """
    _validate_rubric(rubric)
    scale = rubric.get("scale")
    criteria_input = rubric.get("criteria", [])
    max_score = _scale_max(scale)
    weights = [
        float(criterion["weight"]) if _valid_weight(criterion.get("weight")) else 0.0
        for criterion in criteria_input
    ]
    total_weight = 0.0
    for weight in weights:
        total_weight += weight
    points = 0.0
    criteria = []
    for criterion, weight in zip(criteria_input, weights):
        result = _evaluate_criterion(criterion, claims, sources)
        if scale == "pass_fail":
            normalized = 1 if result["status"] == "satisfied" else 0
        else:
            normalized = result["normalized"]
        share = normalized * weight / total_weight * 100 if total_weight > 0 else 0.0
        points += share
        criteria.append(
            {
                "criterionId": str(criterion.get("id", "")),
                "weight": weight,
                "maxScore": max_score,
                "achievedScore": _round_to(normalized * max_score, 100),
                "normalizedScore": normalized,
                "weightedContribution": _round_to(share, 100),
                "status": result["status"],
                "explanation": result["explanation"],
                "supportingEvidence": result["supportingEvidence"],
                "missingEvidence": result["missingEvidence"],
                "relevantClaimIds": result["relevantClaimIds"],
                "provenance": DETERMINISTIC_PROVENANCE,
            }
        )
    return {
        "criteria": criteria,
        "rubricScore": _round_half_up(points) if total_weight > 0 else None,
    }


def resolve_evaluation_mode(mode: Any, model_judge: Any) -> tuple[str, dict[str, Any] | None]:
    """Validate the evaluation mode and normalize optional model-judge metadata."""
    resolved = "deterministic" if mode is None else mode
    if resolved not in EVALUATION_MODES:
        raise ValueError("Evaluation mode must be deterministic or model_judge.")
    if resolved == "deterministic":
        if model_judge is not None:
            raise ValueError("modelJudge metadata requires evaluationMode model_judge.")
        return resolved, None
    if not isinstance(model_judge, dict):
        raise ValueError("evaluationMode model_judge requires modelJudge metadata.")
    record: dict[str, Any] = {}
    for field in ("provider", "model"):
        value = model_judge.get(field)
        if not isinstance(value, str) or not _js_trim(value):
            raise ValueError(f"modelJudge.{field} must be a non-empty string.")
        record[field] = _js_trim(value)
    for field in ("promptVersion", "rationale"):
        value = model_judge.get(field)
        if value is not None:
            if not isinstance(value, str):
                raise ValueError(f"modelJudge.{field} must be a string.")
            record[field] = value
    score = model_judge.get("score")
    if score is not None:
        if (
            not isinstance(score, (int, float))
            or isinstance(score, bool)
            or not isfinite(score)
            or not 0 <= score <= 100
        ):
            raise ValueError("modelJudge.score must be a number from 0 to 100.")
        record["score"] = score
    record["provenance"] = MODEL_JUDGE_PROVENANCE
    record["affectsScore"] = False
    return resolved, record


def evaluate_answer(
    answer: str,
    sources: list[dict[str, Any]],
    rubric: dict[str, Any] | None = None,
    mode: str | None = None,
    model_judge: dict[str, Any] | None = None,
) -> dict[str, Any]:
    resolved_mode, judge_record = resolve_evaluation_mode(mode, model_judge)
    claims = assess_claims(answer, sources)
    claim_score = _claim_verification_score(claims)
    if rubric and rubric.get("criteria"):
        scored = evaluate_rubric(rubric, claims, sources)
    else:
        scored = {"criteria": [], "rubricScore": None}
    rubric_score = scored["rubricScore"]
    overall = (
        claim_score
        if rubric_score is None
        else _round_half_up(RUBRIC_SCORE_WEIGHT * rubric_score + CLAIM_SCORE_WEIGHT * claim_score)
    )
    result = {
        "claims": claims,
        "criteria": scored["criteria"],
        "claimVerificationScore": claim_score,
        "rubricScore": rubric_score,
        "overallQualityScore": overall,
        "evaluationMode": resolved_mode,
        "scoreProvenance": dict(SCORE_PROVENANCE),
    }
    if judge_record is not None:
        result["modelJudge"] = judge_record
    return result


DEFAULT_SCORE_RANGE = {"min": 0, "max": 100}
DEFAULT_TOLERANCE_SHARE = 0.05
MIN_AGREEMENT_COMPARISONS = 2
MIN_KAPPA_COMPARISONS = 10
MIN_INTERVAL_PAIRS = 5
SMALL_SAMPLE_CELLS = 5
INTERVAL_LEVEL = 0.95
# Two-sided 95% Student t critical values for 1 to 30 degrees of freedom.
T_CRITICAL_95 = (
    12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145,
    2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048,
    2.045, 2.042,
)  # fmt: skip


def _t_critical_95(degrees_of_freedom: int) -> float:
    if degrees_of_freedom <= 30:
        return T_CRITICAL_95[degrees_of_freedom - 1]
    # Rounding the degrees of freedom down keeps the interval slightly wide rather than narrow.
    if degrees_of_freedom < 40:
        return 2.042
    if degrees_of_freedom < 60:
        return 2.021
    if degrees_of_freedom < 120:
        return 2.0
    return 1.98


def _ordered_sum(values: list[float]) -> float:
    """Left-to-right sum. Python 3.12+ sum() compensates and would drift from JavaScript."""
    total = 0.0
    for value in values:
        total += value
    return total


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and isfinite(value)


def _require_id(value: Any, field: str, index: int) -> str:
    if not isinstance(value, str) or not _js_trim(value):
        raise ValueError(f"Judge score at index {index} needs a non-empty string {field}.")
    return value


def _resolve_judge_options(options: dict[str, Any]) -> tuple[dict[str, Any], float]:
    score_range = options.get("scoreRange")
    if score_range is None:
        score_range = DEFAULT_SCORE_RANGE
    low, high = score_range.get("min"), score_range.get("max")
    if not _is_number(low) or not _is_number(high) or low >= high:
        raise ValueError("scoreRange needs finite min and max values with min below max.")
    tolerance = options.get("tolerance")
    if tolerance is None:
        tolerance = (high - low) * DEFAULT_TOLERANCE_SHARE
    if not _is_number(tolerance) or tolerance < 0:
        raise ValueError("tolerance must be a finite number that is not negative.")
    return {"min": low, "max": high}, tolerance


def _validate_judge_scores(scores: Any, score_range: dict[str, Any]) -> list[dict[str, Any]]:
    if not isinstance(scores, list) or not scores:
        raise ValueError("At least one judge score is required.")
    seen: dict[tuple[str, str, str, str | None, str | None], int] = {}
    valid = []
    for index, entry in enumerate(scores):
        if not isinstance(entry, dict):
            raise ValueError(f"Judge score at index {index} must be an object.")
        judge_id = _require_id(entry.get("judgeId"), "judgeId", index)
        item_id = _require_id(entry.get("itemId"), "itemId", index)
        run_id = _require_id(entry["runId"], "runId", index) if "runId" in entry else "default"
        position = entry.get("position") if "position" in entry else None
        if "position" in entry and position not in ("A", "B"):
            raise ValueError(
                f"Judge score at index {index} has position {json.dumps(position)}; use \"A\" or \"B\"."
            )
        trial_id = _require_id(entry["trialId"], "trialId", index) if "trialId" in entry else None
        order = entry.get("order") if "order" in entry else None
        if "order" in entry and order not in ("AB", "BA"):
            raise ValueError(
                f"Judge score at index {index} has order {json.dumps(order)}; use \"AB\" or \"BA\"."
            )
        if order is not None and position is None:
            raise ValueError(f"Judge score at index {index} sets an order without a position.")
        score = entry.get("score")
        if score is None:
            raise ValueError(f"Judge score at index {index} is missing a score.")
        if not _is_number(score):
            raise ValueError(f"Judge score at index {index} must be a finite number.")
        if score < score_range["min"] or score > score_range["max"]:
            raise ValueError(
                f"Judge score at index {index} is {_js_number(score)}, outside the allowed range "
                f"{_js_number(score_range['min'])} to {_js_number(score_range['max'])}."
            )
        key = (judge_id, item_id, run_id, position, trial_id)
        if key in seen:
            trial = "" if trial_id is None else f", trial {trial_id}"
            raise ValueError(
                f"Judge score at index {index} duplicates index {seen[key]} (judge {judge_id}, "
                f"item {item_id}, run {run_id}, position {position or 'none'}{trial})."
            )
        seen[key] = index
        valid.append(
            {
                "judgeId": judge_id,
                "itemId": item_id,
                "runId": run_id,
                "position": position,
                "trialId": trial_id,
                "order": order,
                "score": score,
            }
        )
    return valid


def _weighted_kappa(pairs: list[tuple[float, float]]) -> tuple[float | None, str | None]:
    observed = _ordered_sum([abs(left - right) for left, right in pairs])
    left_counts: dict[float, int] = {}
    right_counts: dict[float, int] = {}
    for left, right in pairs:
        left_counts[left] = left_counts.get(left, 0) + 1
        right_counts[right] = right_counts.get(right, 0) + 1
    expected = 0.0
    for left_value, left_count in sorted(left_counts.items()):
        for right_value, right_count in sorted(right_counts.items()):
            expected += left_count * right_count * abs(left_value - right_value)
    if expected == 0:
        return None, "Weighted kappa is undefined because chance disagreement is zero."
    # Linear weights share the same range divisor in both terms, so it cancels out.
    return _round_to(1 - (observed * len(pairs)) / expected, 10000), None


def _analyze_position_bias(entries: list[dict[str, Any]]) -> dict[str, Any]:
    # Repeated trials of one (item, judge) are averaged per position first, so they count as one pair.
    groups: dict[tuple[str, str], dict[str, Any]] = {}
    tagged = 0
    for entry in entries:
        if entry["position"] is None:
            continue
        tagged += 1
        group = groups.setdefault(
            (entry["itemId"], entry["judgeId"]),
            {"itemId": entry["itemId"], "judgeId": entry["judgeId"], "A": [], "B": [], "orders": []},
        )
        group[entry["position"]].append(entry["score"])
        group["orders"].append(entry["order"])
    order_counts = {"AB": 0, "BA": 0, "unspecified": 0}
    observation_count = 0
    deltas: list[float] = []
    units = []
    for group in groups.values():
        if not group["A"] or not group["B"]:
            continue
        mean_a = _ordered_sum(group["A"]) / len(group["A"])
        mean_b = _ordered_sum(group["B"]) / len(group["B"])
        deltas.append(mean_a - mean_b)
        observation_count += len(group["A"]) + len(group["B"])
        for order in group["orders"]:
            order_counts[order or "unspecified"] += 1
        units.append(
            {
                "itemId": group["itemId"],
                "judgeId": group["judgeId"],
                "scoreA": _round_to(mean_a, 10000),
                "scoreB": _round_to(mean_b, 10000),
                "countA": len(group["A"]),
                "countB": len(group["B"]),
                "delta": _round_to(mean_a - mean_b, 10000),
            }
        )
    count = len(deltas)
    item_count = len({unit["itemId"] for unit in units})
    mean = _ordered_sum(deltas) / count if count else None
    deviation = None
    if mean is not None and count >= 2:
        deviation = sqrt(_ordered_sum([(delta - mean) * (delta - mean) for delta in deltas]) / (count - 1))
    interval = None
    significant = None
    if mean is not None and deviation is not None and count >= MIN_INTERVAL_PAIRS and item_count >= MIN_INTERVAL_PAIRS:
        margin = (_t_critical_95(count - 1) * deviation) / sqrt(count)
        lower = mean - margin
        upper = mean + margin
        significant = lower > 0 or upper < 0
        interval = {
            "level": INTERVAL_LEVEL,
            "lower": _round_to(lower, 10000),
            "upper": _round_to(upper, 10000),
        }
    return {
        "sampleSize": count,
        "itemCount": item_count,
        "observationCount": observation_count,
        "unpairedCount": tagged - observation_count,
        "orderCounts": order_counts,
        "units": units,
        "meanDelta": None if mean is None else _round_to(mean, 10000),
        "standardDeviation": None if deviation is None else _round_to(deviation, 10000),
        "confidenceInterval": interval,
        "significant": significant,
    }


def analyze_judge_trust(
    scores: list[dict[str, Any]], options: dict[str, Any] | None = None
) -> dict[str, Any]:
    score_range, tolerance = _resolve_judge_options(options or {})
    entries = _validate_judge_scores(scores, score_range)

    # A judge who scored the same cell more than once (distinct trialIds) counts once, by mean score.
    raw_cells: dict[tuple[str, str, str | None], dict[str, list[float]]] = {}
    for entry in entries:
        by_judge = raw_cells.setdefault((entry["itemId"], entry["runId"], entry["position"]), {})
        by_judge.setdefault(entry["judgeId"], []).append(entry["score"])
    averaged = 0
    cells: list[list[dict[str, Any]]] = []
    for by_judge in raw_cells.values():
        cell = []
        for judge_id, values in by_judge.items():
            averaged += len(values) - 1
            cell.append(
                {"judgeId": judge_id, "score": _ordered_sum(values) / len(values), "scoreCount": len(values)}
            )
        cells.append(cell)
    judge_ids = list(dict.fromkeys(entry["judgeId"] for entry in entries))
    run_count = len({entry["runId"] for entry in entries})

    comparisons = exact = within_tolerance = sample_size = unmatched = 0
    cell_variances: list[float] = []
    kappa_pairs: list[tuple[float, float]] = []
    for cell in cells:
        if len(cell) < 2:
            unmatched += sum(entry["scoreCount"] for entry in cell)
            continue
        sample_size += 1
        values = [entry["score"] for entry in cell]
        mean = _ordered_sum(values) / len(values)
        cell_variances.append(_ordered_sum([(value - mean) * (value - mean) for value in values]) / len(values))
        for left_index, left in enumerate(cell):
            for right in cell[left_index + 1 :]:
                comparisons += 1
                if left["score"] == right["score"]:
                    exact += 1
                if abs(left["score"] - right["score"]) <= tolerance:
                    within_tolerance += 1
        if len(judge_ids) == 2:
            first = next((entry for entry in cell if entry["judgeId"] == judge_ids[0]), None)
            second = next((entry for entry in cell if entry["judgeId"] == judge_ids[1]), None)
            if first and second:
                kappa_pairs.append((first["score"], second["score"]))

    agreement_reason = (
        f"Needs at least {MIN_AGREEMENT_COMPARISONS} valid paired comparisons; found {comparisons}."
        if comparisons < MIN_AGREEMENT_COMPARISONS
        else None
    )
    kappa = None
    kappa_reason = None
    if len(judge_ids) != 2:
        kappa_reason = f"Cohen's kappa needs exactly 2 judges; found {len(judge_ids)}."
    elif comparisons < MIN_KAPPA_COMPARISONS:
        kappa_reason = (
            f"Weighted kappa needs at least {MIN_KAPPA_COMPARISONS} paired comparisons; found {comparisons}."
        )
    elif any(not float(entry["score"]).is_integer() for entry in entries) or any(
        not float(value).is_integer() for pair in kappa_pairs for value in pair
    ):
        kappa_reason = "Weighted kappa needs whole-number scores."
    else:
        kappa, kappa_reason = _weighted_kappa(kappa_pairs)

    position_bias = _analyze_position_bias(entries)
    bias_reason = None
    if position_bias["sampleSize"] < MIN_INTERVAL_PAIRS:
        bias_reason = (
            f"A confidence interval needs at least {MIN_INTERVAL_PAIRS} independent (item, judge) "
            f"position A/B pairs; found {position_bias['sampleSize']}."
        )
    elif position_bias["itemCount"] < MIN_INTERVAL_PAIRS:
        bias_reason = (
            f"A confidence interval needs pairs from at least {MIN_INTERVAL_PAIRS} distinct items; "
            f"found {position_bias['itemCount']}."
        )

    limitations: list[str] = []
    if unmatched > 0:
        limitations.append(
            f"{unmatched} score(s) had no other judge on the same item, run, and position "
            "and were left out of agreement."
        )
    if averaged > 0:
        limitations.append(
            f"{averaged} repeated score(s) from the same judge were averaged within their "
            "item/run/position cell before agreement was computed."
        )
    if position_bias["unpairedCount"] > 0:
        limitations.append(
            f"{position_bias['unpairedCount']} position-tagged score(s) had no counterpart in the "
            "other position and were left out of the bias pairs."
        )
    if position_bias["observationCount"] > position_bias["sampleSize"] * 2:
        limitations.append(
            f"{position_bias['observationCount']} position-tagged scores were averaged into "
            f"{position_bias['sampleSize']} (item, judge) pair(s); repeated trials count once."
        )
    if position_bias["sampleSize"] > position_bias["itemCount"]:
        limitations.append(
            "Several judges scored the same item, so their position pairs are correlated; "
            "treat the bias interval as approximate."
        )
    if (position_bias["orderCounts"]["AB"] > 0) != (position_bias["orderCounts"]["BA"] > 0):
        limitations.append(
            "Every trial with a recorded order used the same A/B order, so a position effect "
            "cannot be separated from an order effect."
        )
    if 0 < sample_size < SMALL_SAMPLE_CELLS:
        limitations.append(
            f"Only {sample_size} item/run/position cell(s) were compared; agreement figures are "
            f"unstable below {SMALL_SAMPLE_CELLS}."
        )
    if comparisons > 0 and (comparisons > sample_size or run_count > 1):
        limitations.append(
            "Comparisons that share an item, run, or judge are treated as independent, "
            "so agreement figures are descriptive."
        )

    def percent(count: int) -> int:
        return _round_half_up((count / comparisons) * 100)

    return {
        "agreementScore": percent(exact) if agreement_reason is None else None,
        "metric": "percent_agreement",
        "sampleSize": sample_size,
        "comparisonsCount": comparisons,
        "disagreementsCount": comparisons - exact,
        "toleranceAgreement": percent(within_tolerance) if agreement_reason is None else None,
        "tolerance": tolerance,
        "weightedKappa": kappa,
        "scoreRange": score_range,
        "runCount": run_count,
        "judgeIds": judge_ids,
        "calculatedAt": datetime.now(timezone.utc).isoformat(),
        "scoreVariance": _ordered_sum(cell_variances) / len(cell_variances) if cell_variances else None,
        "metricAvailability": {
            "exactAgreement": {"available": agreement_reason is None, "reason": agreement_reason},
            "toleranceAgreement": {"available": agreement_reason is None, "reason": agreement_reason},
            "weightedKappa": {"available": kappa is not None, "reason": kappa_reason},
            "positionBias": {"available": bias_reason is None, "reason": bias_reason},
        },
        "positionBias": position_bias,
        "limitations": limitations,
    }


def _validate_sources(sources: Any) -> list[dict[str, Any]]:
    if not isinstance(sources, list):
        raise ValueError("Suite sources must be a list.")
    for source in sources:
        if not isinstance(source, dict) or not isinstance(source.get("content", ""), str):
            raise ValueError("Each source must be an object with string content.")
    return sources


def evaluate_suite(suite: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(suite, dict):
        raise ValueError("Suite must be an object.")
    sources = _validate_sources(suite.get("sources", []))
    outputs = suite.get("modelOutputs") or suite.get("answers")
    if outputs is None and isinstance(suite.get("answer"), str):
        outputs = [{"modelId": "answer", "label": "Answer", "answer": suite["answer"]}]
    if not isinstance(outputs, list) or not outputs:
        raise ValueError("Suite must contain modelOutputs, answers, or answer.")

    rubric = suite.get("rubric", {"criteria": []})
    rubric_doctor = lint_rubric(rubric)
    _validate_rubric(rubric)
    suite_mode = suite.get("evaluationMode")
    results = []
    for output in outputs:
        if not isinstance(output, dict):
            raise ValueError("Each model output must be an object.")
        answer = output.get("answer")
        if not isinstance(answer, str) or not answer.strip():
            raise ValueError("Each model output must contain a non-empty answer.")
        evaluation = evaluate_answer(answer, sources, rubric, suite_mode, output.get("modelJudge"))
        results.append(
            {
                "modelId": output.get("modelId", "answer"),
                "label": output.get("label", output.get("modelId", "Answer")),
                **evaluation,
            }
        )
    rubric_scores = [result["rubricScore"] for result in results if result["rubricScore"] is not None]
    report: dict[str, Any] = {
        "suiteId": suite.get("id", "unnamed-suite"),
        "title": suite.get("title", "Evaluation suite"),
        "score": min(result["overallQualityScore"] for result in results),
        "claimVerificationScore": min(result["claimVerificationScore"] for result in results),
        "rubricScore": min(rubric_scores) if rubric_scores else None,
        "evaluationMode": results[0]["evaluationMode"],
        "scoreProvenance": {"score": DETERMINISTIC_PROVENANCE, **SCORE_PROVENANCE},
        "answers": results,
        "rubricDoctor": rubric_doctor,
    }
    if isinstance(suite.get("judgeScores"), list) and suite["judgeScores"]:
        judge_options = suite.get("judgeOptions")
        if judge_options is not None and not isinstance(judge_options, dict):
            raise ValueError("judgeOptions must be an object.")
        report["judgeTrust"] = analyze_judge_trust(suite["judgeScores"], judge_options)
    return report


def _escape(value: Any) -> str:
    return html.escape(str(value), quote=True)


def _claim_rows(claims: list[dict[str, Any]]) -> str:
    rows = []
    for claim in claims:
        evidence = claim.get("evidence") or []
        passage = evidence[0].get("quotedPassage", "") if evidence else ""
        rows.append(
            "<tr>"
            f"<td>{_escape(claim.get('verdict', ''))}</td>"
            f"<td>{_escape(claim.get('claim', ''))}</td>"
            f"<td>{_escape(passage)}</td>"
            f"<td>{_escape(claim.get('rationale', ''))}</td>"
            "</tr>"
        )
    return "".join(rows)


def _criterion_rows(criteria: list[dict[str, Any]]) -> str:
    rows = []
    for criterion in criteria:
        missing = "; ".join(str(item) for item in criterion.get("missingEvidence", []))
        rows.append(
            "<tr>"
            f"<td>{_escape(criterion.get('criterionId', ''))}</td>"
            f"<td>{_escape(criterion.get('status', ''))}</td>"
            f"<td>{_escape(criterion.get('achievedScore', ''))} / {_escape(criterion.get('maxScore', ''))}</td>"
            f"<td>{_escape(criterion.get('weightedContribution', ''))}</td>"
            f"<td>{_escape(criterion.get('explanation', ''))}</td>"
            f"<td>{_escape(missing)}</td>"
            "</tr>"
        )
    return "".join(rows)


def render_html_report(report: dict[str, Any], passed: bool, threshold: float) -> str:
    """Render a standalone HTML report; every dynamic value is HTML-escaped."""
    summary_rows = []
    claim_sections = []
    for answer in report["answers"]:
        label = _escape(answer["label"])
        rubric_score = "n/a" if answer["rubricScore"] is None else answer["rubricScore"]
        summary_rows.append(
            f"<tr><td>{label}</td><td>{_escape(answer['overallQualityScore'])}</td>"
            f"<td>{_escape(rubric_score)}</td><td>{_escape(answer['claimVerificationScore'])}</td>"
            f"<td>{len(answer['claims'])}</td></tr>"
        )
        criteria_table = (
            "<h3>Rubric criteria</h3><table><thead><tr><th>Criterion</th><th>Status</th>"
            "<th>Score</th><th>Points</th><th>Explanation</th><th>Missing evidence</th></tr></thead>"
            f"<tbody>{_criterion_rows(answer['criteria'])}</tbody></table>"
            if answer["criteria"]
            else ""
        )
        claim_sections.append(
            f"<h2>{label}</h2>{criteria_table}<h3>Claims</h3>"
            "<table><thead><tr><th>Verdict</th><th>Claim</th>"
            "<th>Matched passage</th><th>Rationale</th></tr></thead>"
            f"<tbody>{_claim_rows(answer['claims'])}</tbody></table>"
        )
    title = _escape(report["title"])
    state = "PASS" if passed else "FAIL"
    mode = report.get("evaluationMode", "deterministic")
    judge_notes = "".join(
        f"<li>{_escape(answer['label'])}: judge {_escape(answer['modelJudge']['provider'])} / "
        f"{_escape(answer['modelJudge']['model'])}"
        + (
            f", reported score {_escape(answer['modelJudge']['score'])}"
            if "score" in answer["modelJudge"]
            else ""
        )
        + "</li>"
        for answer in report["answers"]
        if "modelJudge" in answer
    )
    provenance = (
        f"<p><small>Evaluation mode: {_escape(mode)}. Every score in this report comes from the offline, "
        "evidence-grounded engine.</small></p>"
        + (
            "<p><small>Model-judge metadata is advisory and is not part of any score:</small></p>"
            f"<ul>{judge_notes}</ul>"
            if judge_notes
            else ""
        )
    )
    raw_json = _escape(json.dumps(report, indent=2, ensure_ascii=False))
    return (
        '<!doctype html><html lang="en"><meta charset="utf-8">'
        f"<title>{title} evaluation</title>"
        f"<body><main><h1>{title}</h1>"
        f"<p>Status: <strong>{state}</strong></p>"
        f"<p>Suite score: {_escape(report['score'])} / 100 (minimum {_escape(f'{threshold:g}')})</p>"
        "<p><small>Verdicts come from a lexical and numeric matching heuristic. "
        "They are not semantic entailment or an LLM judgment.</small></p>"
        f"{provenance}"
        "<table><thead><tr><th>Answer</th><th>Overall</th><th>Rubric</th><th>Claim verification</th>"
        "<th>Claims</th></tr></thead>"
        f"<tbody>{''.join(summary_rows)}</tbody></table>"
        f"{''.join(claim_sections)}"
        f"<pre>{raw_json}</pre>"
        "</main></body></html>"
    )
