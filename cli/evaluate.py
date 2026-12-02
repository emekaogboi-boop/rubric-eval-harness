"""Run an offline evaluation suite and write JSON and HTML reports."""

from __future__ import annotations

import argparse
import html
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from engine.evaluator import evaluate_suite


def _html_report(report: dict[str, Any], passed: bool, threshold: float) -> str:
    rows = []
    for answer in report["answers"]:
        rows.append(
            "<tr>"
            f"<td>{html.escape(str(answer['label']))}</td>"
            f"<td>{answer['qualityScore']}</td>"
            f"<td>{len(answer['claims'])}</td>"
            "</tr>"
        )
    state = "PASS" if passed else "FAIL"
    return (
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\">"
        f"<title>{html.escape(str(report['title']))} evaluation</title>"
        "<body><main>"
        f"<h1>{html.escape(str(report['title']))}</h1>"
        f"<p>Status: <strong>{state}</strong></p>"
        f"<p>Suite score: {report['score']} / 100 (minimum {threshold:g})</p>"
        "<table><thead><tr><th>Answer</th><th>Score</th><th>Claims</th></tr></thead>"
        f"<tbody>{''.join(rows)}</tbody></table>"
        f"<pre>{html.escape(json.dumps(report, indent=2, ensure_ascii=False))}</pre>"
        "</main></body></html>"
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", required=True, type=Path, help="Suite JSON file")
    parser.add_argument("--min-score", type=float, default=85, help="Minimum passing score (0-100)")
    parser.add_argument("--json-report", type=Path, default=Path("evaluation-report.json"))
    parser.add_argument("--html-report", type=Path, default=Path("evaluation-report.html"))
    args = parser.parse_args(argv)
    if not 0 <= args.min_score <= 100:
        parser.error("--min-score must be between 0 and 100")

    try:
        suite = json.loads(args.suite.read_text(encoding="utf-8"))
        if not isinstance(suite, dict):
            raise ValueError("Suite JSON root must be an object.")
        report = evaluate_suite(suite)
    except (OSError, json.JSONDecodeError, ValueError) as error:
        print(f"evaluation failed: {error}", file=sys.stderr)
        return 2

    report["minScore"] = args.min_score
    report["passed"] = report["score"] >= args.min_score
    try:
        args.json_report.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        args.html_report.write_text(
            _html_report(report, report["passed"], args.min_score), encoding="utf-8"
        )
    except OSError as error:
        print(f"could not write report: {error}", file=sys.stderr)
        return 2

    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
