"""Reproducible claim-verdict benchmark plus a TypeScript/Python parity check.

Run from the repository root:

    python benchmarks/run_benchmark.py

The 50 cases in cases.json carry human-assigned verdicts. The script scores the
Python engine against them, then runs lib/engine.ts through Node on the same
inputs (plus the extra inputs in parity_fixtures.json) and reports any difference.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.evaluator import analyze_judge_trust, evaluate_answer, lint_rubric  # noqa: E402

CASES_PATH = ROOT / "benchmarks" / "cases.json"
FIXTURES_PATH = ROOT / "benchmarks" / "parity_fixtures.json"
TS_RUNNER = ROOT / "benchmarks" / "ts_runner.mjs"
VERDICTS = ("supported", "contradicted", "unsupported", "unverifiable")
COUNT_MISMATCH = "claim_count_mismatch"
EXIT_OK = 0
EXIT_PARITY_FAILED = 1
EXIT_TYPESCRIPT_UNAVAILABLE = 2


class TypeScriptUnavailable(RuntimeError):
    pass


class ParityMismatch(RuntimeError):
    """The two engines returned results that cannot be compared record by record."""


SECTIONS = ("answers", "rubrics", "judgeScores")


def load_cases(path: Path = CASES_PATH) -> list[dict[str, Any]]:
    return json.loads(path.read_text(encoding="utf-8"))["cases"]


def build_payload(cases: list[dict[str, Any]], fixtures_path: Path = FIXTURES_PATH) -> dict[str, Any]:
    """Merge the labeled cases with the unlabeled parity fixtures."""
    fixtures = json.loads(fixtures_path.read_text(encoding="utf-8"))
    answers = [
        {"id": case["id"], "sources": case["sources"], "answer": case["answer"]}
        for case in cases
    ] + fixtures["answers"]
    return {
        "answers": answers,
        "rubrics": fixtures["rubrics"],
        "judgeScores": fixtures["judgeScores"],
    }


def run_python(payload: dict[str, Any]) -> dict[str, Any]:
    judge = []
    for entry in payload["judgeScores"]:
        try:
            trust = analyze_judge_trust(entry["scores"], entry.get("options"))
        except ValueError as error:
            judge.append({"id": entry["id"], "error": str(error)})
            continue
        trust.pop("calculatedAt")
        judge.append({"id": entry["id"], **trust})
    result = {
        "answers": [
            {
                "id": item["id"],
                **evaluate_answer(
                    item["answer"],
                    item["sources"],
                    item.get("rubric"),
                    item.get("evaluationMode"),
                    item.get("modelJudge"),
                ),
            }
            for item in payload["answers"]
        ],
        "rubrics": [{"id": item["id"], **lint_rubric(item["rubric"])} for item in payload["rubrics"]],
        "judgeScores": judge,
    }
    return json.loads(json.dumps(result))


def run_typescript(payload: dict[str, Any]) -> dict[str, Any]:
    node = shutil.which("node")
    if node is None:
        raise TypeScriptUnavailable("Node.js was not found on PATH.")
    request = {
        "answers": [
            {
                "id": a["id"],
                "answer": a["answer"],
                "sources": a["sources"],
                "rubric": a.get("rubric"),
                "evaluationMode": a.get("evaluationMode"),
                "modelJudge": a.get("modelJudge"),
            }
            for a in payload["answers"]
        ],
        "rubrics": [{"id": item["id"], "rubric": item["rubric"]} for item in payload["rubrics"]],
        "judgeScores": [
            {"id": item["id"], "scores": item["scores"], "options": item.get("options")}
            for item in payload["judgeScores"]
        ],
    }
    completed = subprocess.run(
        [node, "--no-warnings", str(TS_RUNNER)],
        input=json.dumps(request),
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=ROOT,
        timeout=120,
    )
    if completed.returncode != 0:
        raise TypeScriptUnavailable(
            "Node could not run lib/engine.ts (Node 22.18+ is required):\n" + completed.stderr.strip()
        )
    try:
        return json.loads(completed.stdout)
    except json.JSONDecodeError as error:
        raise ParityMismatch(f"The TypeScript runner did not return valid JSON: {error}") from error


def _id_list(ids: list[Any], limit: int = 5) -> str:
    shown = ", ".join(repr(item) for item in ids[:limit])
    return shown + (f" and {len(ids) - limit} more" if len(ids) > limit else "")


def validate_parity_shape(
    payload: dict[str, Any], python_result: dict[str, Any], ts_result: dict[str, Any]
) -> None:
    """Fail fast unless both engines returned the same records, in order, with the same keys.

    Zipping misaligned lists would silently compare unrelated records, or drop the extras.
    """
    for section in SECTIONS:
        expected = [item["id"] for item in payload[section]]
        duplicates = sorted({item for item in expected if expected.count(item) > 1}, key=str)
        if duplicates:
            raise ParityMismatch(f"{section}: duplicate input IDs {_id_list(duplicates)}.")

    results = {"python": python_result, "typescript": ts_result}
    for name, result in results.items():
        if not isinstance(result, dict) or set(result) != set(SECTIONS):
            found = sorted(result) if isinstance(result, dict) else type(result).__name__
            raise ParityMismatch(f"{name}: expected sections {list(SECTIONS)}, found {found}.")

    for section in SECTIONS:
        expected = [item["id"] for item in payload[section]]
        for name, result in results.items():
            records = result[section]
            if not isinstance(records, list):
                raise ParityMismatch(f"{name} {section}: expected a list of records.")
            if len(records) != len(expected):
                got = [record.get("id") if isinstance(record, dict) else None for record in records]
                missing = [item for item in expected if item not in got]
                extra = [item for item in got if item not in expected]
                raise ParityMismatch(
                    f"{name} {section}: expected {len(expected)} records, got {len(records)} "
                    f"(missing: {_id_list(missing) or 'none'}; unexpected: {_id_list(extra) or 'none'})."
                )
            for index, (want, record) in enumerate(zip(expected, records)):
                got_id = record.get("id") if isinstance(record, dict) else None
                if got_id != want:
                    raise ParityMismatch(
                        f"{name} {section}: record {index} has ID {got_id!r}, expected {want!r}."
                    )
        for index, (py, ts) in enumerate(zip(python_result[section], ts_result[section])):
            if set(py) != set(ts):
                raise ParityMismatch(
                    f"{section} {py['id']!r}: key sets differ "
                    f"(python only: {sorted(set(py) - set(ts))}; typescript only: {sorted(set(ts) - set(py))})."
                )


def compare_engines(
    payload: dict[str, Any], python_result: dict[str, Any], ts_result: dict[str, Any]
) -> dict[str, Any]:
    """Return counts and per-item differences between the two engines."""
    validate_parity_shape(payload, python_result, ts_result)
    differences: list[str] = []
    verdict_matches = score_matches = exact_matches = 0
    for item, py, ts in zip(payload["answers"], python_result["answers"], ts_result["answers"]):
        py_verdicts = [claim["verdict"] for claim in py["claims"]]
        ts_verdicts = [claim["verdict"] for claim in ts["claims"]]
        py_scores = (py["claimVerificationScore"], py["rubricScore"], py["overallQualityScore"])
        ts_scores = (ts["claimVerificationScore"], ts["rubricScore"], ts["overallQualityScore"])
        verdict_matches += py_verdicts == ts_verdicts
        score_matches += py_scores == ts_scores
        if py == ts:
            exact_matches += 1
        else:
            differences.append(
                f"answer {item['id']}: python={py_verdicts}/{py_scores} "
                f"typescript={ts_verdicts}/{ts_scores}"
            )
    for section, key in (("rubrics", "rubric"), ("judgeScores", "judge")):
        for item, py, ts in zip(payload[section], python_result[section], ts_result[section]):
            if py != ts:
                differences.append(f"{key} {item['id']}: python={py!r} typescript={ts!r}")
    return {
        "answers": len(payload["answers"]),
        "verdict_matches": verdict_matches,
        "score_matches": score_matches,
        "exact_matches": exact_matches,
        "other_items": len(payload["rubrics"]) + len(payload["judgeScores"]),
        "differences": differences,
    }


def predicted_labels(case: dict[str, Any], evaluation: dict[str, Any]) -> list[str]:
    predicted = [claim["verdict"] for claim in evaluation["claims"]]
    if len(predicted) != len(case["expected"]):
        return [COUNT_MISMATCH] * len(case["expected"])
    return predicted


def compute_metrics(cases: list[dict[str, Any]], evaluations: list[dict[str, Any]]) -> dict[str, Any]:
    """Claim-level accuracy and per-verdict precision, recall, and F1.

    A class with no predicted (or no expected) claims gets 0.0 for the undefined ratio.
    """
    pairs: list[tuple[str, str, str]] = []
    for case, evaluation in zip(cases, evaluations):
        for expected, got in zip(case["expected"], predicted_labels(case, evaluation)):
            pairs.append((case["id"], expected, got))

    per_class = {}
    for verdict in VERDICTS:
        true_pos = sum(1 for _, exp, got in pairs if exp == verdict and got == verdict)
        predicted = sum(1 for _, _, got in pairs if got == verdict)
        actual = sum(1 for _, exp, _ in pairs if exp == verdict)
        precision = true_pos / predicted if predicted else 0.0
        recall = true_pos / actual if actual else 0.0
        f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
        per_class[verdict] = {
            "support": actual,
            "precision": precision,
            "recall": recall,
            "f1": f1,
        }
    correct = sum(1 for _, exp, got in pairs if exp == got)
    labels = VERDICTS + (COUNT_MISMATCH,)
    confusion = {
        exp: {got: sum(1 for _, e, g in pairs if e == exp and g == got) for got in labels}
        for exp in VERDICTS
    }
    return {
        "claims": len(pairs),
        "correct": correct,
        "accuracy": correct / len(pairs) if pairs else 0.0,
        "per_class": per_class,
        "confusion": confusion,
        "macro_precision": sum(m["precision"] for m in per_class.values()) / len(VERDICTS),
        "macro_recall": sum(m["recall"] for m in per_class.values()) / len(VERDICTS),
        "macro_f1": sum(m["f1"] for m in per_class.values()) / len(VERDICTS),
        "misses": [(case_id, exp, got) for case_id, exp, got in pairs if exp != got],
    }


def compute_criterion_stats(
    payload: dict[str, Any], python_result: dict[str, Any]
) -> dict[str, dict[str, Any]]:
    """Aggregate per-criterion results over every fixture answer that carries a rubric."""
    stats: dict[str, dict[str, Any]] = {}
    for item, result in zip(payload["answers"], python_result["answers"]):
        if not item.get("rubric"):
            continue
        for criterion in result["criteria"]:
            row = stats.setdefault(
                criterion["criterionId"],
                {"evaluations": 0, "total": 0.0, "min": 1.0, "max": 0.0, "statuses": {}},
            )
            score = criterion["normalizedScore"]
            row["evaluations"] += 1
            row["total"] += score
            row["min"] = min(row["min"], score)
            row["max"] = max(row["max"], score)
            row["statuses"][criterion["status"]] = row["statuses"].get(criterion["status"], 0) + 1
    for row in stats.values():
        row["mean"] = row.pop("total") / row["evaluations"]
    return dict(sorted(stats.items()))


def format_confusion(confusion: dict[str, dict[str, int]]) -> list[str]:
    columns = list(next(iter(confusion.values())))
    widths = {name: len(name) + 2 for name in columns}
    corner = "expected \\ got"
    lines = [f"{corner:<14}" + "".join(f"{name:>{widths[name]}}" for name in columns)]
    for expected, row in confusion.items():
        lines.append(f"{expected:<14}" + "".join(f"{row[name]:>{widths[name]}}" for name in columns))
    return lines


def format_criterion_stats(stats: dict[str, dict[str, Any]]) -> list[str]:
    lines = [f"{'Criterion':<18}{'Runs':>5}{'Mean':>8}{'Min':>7}{'Max':>7}  Statuses"]
    for criterion_id, row in stats.items():
        statuses = ", ".join(f"{name}={count}" for name, count in sorted(row["statuses"].items()))
        lines.append(
            f"{criterion_id:<18}{row['evaluations']:>5}{row['mean']:>8.3f}{row['min']:>7.2f}"
            f"{row['max']:>7.2f}  {statuses}"
        )
    return lines


def _format_optional(value: Any, spec: str = ".3f") -> str:
    return "n/a" if value is None else format(value, spec)


def format_judge_summary(payload: dict[str, Any], judge_results: list[dict[str, Any]]) -> list[str]:
    lines = [
        f"{'Fixture':<42}{'Pairs':>6}{'Exact':>7}{'Tol.':>6}{'Kappa':>8}{'A/B n':>7}{'Delta':>8}  Interval",
    ]
    for item, trust in zip(payload["judgeScores"], judge_results):
        if "error" in trust:
            lines.append(f"{item['id']:<42}rejected: {trust['error']}")
            continue
        bias = trust["positionBias"]
        interval = bias["confidenceInterval"]
        shown = "n/a" if interval is None else f"[{interval['lower']:.2f}, {interval['upper']:.2f}]"
        lines.append(
            f"{item['id']:<42}{trust['comparisonsCount']:>6}"
            f"{_format_optional(trust['agreementScore'], 'd'):>7}"
            f"{_format_optional(trust['toleranceAgreement'], 'd'):>6}"
            f"{_format_optional(trust['weightedKappa']):>8}{bias['sampleSize']:>7}"
            f"{_format_optional(bias['meanDelta'], '.2f'):>8}  {shown}"
        )
    return lines


def format_report(
    cases: list[dict[str, Any]],
    metrics: dict[str, Any],
    parity: dict[str, Any] | None,
    note: str,
    criterion_stats: dict[str, dict[str, Any]] | None = None,
    judge_lines: list[str] | None = None,
    parity_error: str | None = None,
) -> str:
    lines = [
        f"Cases: {len(cases)}   Labeled claims: {metrics['claims']}",
        f"Accuracy: {metrics['accuracy']:.3f} ({metrics['correct']}/{metrics['claims']})",
        "",
        f"{'Verdict':<14}{'Support':>8}{'Precision':>11}{'Recall':>9}{'F1':>8}",
    ]
    for verdict, m in metrics["per_class"].items():
        lines.append(
            f"{verdict:<14}{m['support']:>8}{m['precision']:>11.3f}{m['recall']:>9.3f}{m['f1']:>8.3f}"
        )
    lines.append(
        f"{'macro avg':<14}{'':>8}{metrics['macro_precision']:>11.3f}"
        f"{metrics['macro_recall']:>9.3f}{metrics['macro_f1']:>8.3f}"
    )
    lines += ["", "Confusion matrix (rows expected, columns predicted):"]
    lines += format_confusion(metrics["confusion"])
    if criterion_stats:
        lines += ["", "Per-criterion stats (rubric fixtures):"]
        lines += format_criterion_stats(criterion_stats)
    if judge_lines:
        lines += ["", "JudgeTrust fixtures (Python engine):"]
        lines += judge_lines
    lines += ["", f"Misclassified claims ({len(metrics['misses'])}):"]
    lines += [f"  {case_id}: expected {exp}, got {got}" for case_id, exp, got in metrics["misses"]]
    lines.append("")
    if parity_error is not None:
        lines.append(f"TypeScript/Python parity: FAILED before comparison, {parity_error}")
    elif parity is None:
        lines.append(f"TypeScript/Python parity: not run ({note})")
    else:
        lines += [
            "TypeScript/Python parity:",
            f"  verdicts identical: {parity['verdict_matches']}/{parity['answers']} answers",
            f"  quality scores identical: {parity['score_matches']}/{parity['answers']} answers (claim, rubric, overall)",
            f"  full results identical: {parity['exact_matches']}/{parity['answers']} answers",
            f"  rubric and judge fixtures compared: {parity['other_items']}, "
            f"differences overall: {len(parity['differences'])}",
        ]
        lines += [f"  DIFF {difference}" for difference in parity["differences"]]
    return "\n".join(lines)


def quality_failures(metrics: dict[str, Any]) -> list[str]:
    checks = [
        ("accuracy", metrics["accuracy"], 0.90),
        ("macro F1", metrics["macro_f1"], 0.85),
        ("unsupported recall", metrics["per_class"]["unsupported"]["recall"], 0.50),
    ]
    return [
        f"{name}: {value:.4f} below {minimum:.2f}"
        for name, value, minimum in checks if not value >= minimum
    ]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cases", type=Path, default=CASES_PATH)
    parser.add_argument("--skip-parity", action="store_true", help="Do not run lib/engine.ts through Node.")
    parser.add_argument("--enforce-baseline", action="store_true", help="Fail on benchmark quality regressions.")
    args = parser.parse_args(argv)

    cases = load_cases(args.cases)
    payload = build_payload(cases)
    python_result = run_python(payload)
    metrics = compute_metrics(cases, python_result["answers"][: len(cases)])

    parity = None
    note = "skipped with --skip-parity"
    parity_error = None
    code = EXIT_OK
    if not args.skip_parity:
        try:
            parity = compare_engines(payload, python_result, run_typescript(payload))
        except TypeScriptUnavailable as error:
            note = str(error)
            code = EXIT_TYPESCRIPT_UNAVAILABLE
        except ParityMismatch as error:
            parity_error = str(error)
            code = EXIT_PARITY_FAILED
        else:
            if parity["differences"]:
                code = EXIT_PARITY_FAILED
    print(
        format_report(
            cases,
            metrics,
            parity,
            note,
            compute_criterion_stats(payload, python_result),
            format_judge_summary(payload, python_result["judgeScores"]),
            parity_error,
        )
    )
    if args.enforce_baseline:
        failures = quality_failures(metrics)
        for failure in failures:
            print(f"Quality regression: {failure}", file=sys.stderr)
        if failures and code == EXIT_OK:
            return 3
    return code


if __name__ == "__main__":
    sys.exit(main())
