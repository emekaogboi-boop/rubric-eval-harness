"""EvalGuard CI: run an offline RubricCheck suite and write JSON and HTML reports.

Exit codes: 0 passed, 1 score below --min-score, 2 invalid input, 3 report write failure.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from engine.evaluator import evaluate_suite, render_html_report

EXIT_PASSED = 0
EXIT_BELOW_THRESHOLD = 1
EXIT_INVALID_INPUT = 2
EXIT_WRITE_FAILED = 3


def _load_suite(path: Path) -> dict[str, Any]:
    try:
        suite = json.loads(path.read_text(encoding="utf-8"))
    except OSError as error:
        raise ValueError(f"could not read suite file: {error.strerror or error}") from error
    except UnicodeDecodeError as error:
        raise ValueError("suite file is not valid UTF-8") from error
    except (json.JSONDecodeError, RecursionError) as error:
        raise ValueError(f"suite file is not valid JSON: {error}") from error
    if not isinstance(suite, dict):
        raise ValueError("suite JSON root must be an object")
    return suite


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--suite", required=True, type=Path, help="Suite JSON file")
    parser.add_argument("--min-score", type=float, default=85, help="Minimum passing score (0-100)")
    parser.add_argument("--json-report", type=Path, default=Path("evaluation-report.json"))
    parser.add_argument("--html-report", type=Path, default=Path("evaluation-report.html"))
    args = parser.parse_args(argv)
    if not 0 <= args.min_score <= 100:
        parser.error("--min-score must be between 0 and 100")

    try:
        report = evaluate_suite(_load_suite(args.suite))
    except (ValueError, TypeError, KeyError, AttributeError) as error:
        print(f"evaluation failed: {error}", file=sys.stderr)
        return EXIT_INVALID_INPUT

    report["minScore"] = args.min_score
    report["passed"] = report["score"] >= args.min_score
    try:
        args.json_report.write_text(
            json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        args.html_report.write_text(
            render_html_report(report, report["passed"], args.min_score), encoding="utf-8"
        )
    except OSError as error:
        print(f"could not write report: {error.strerror or error}", file=sys.stderr)
        return EXIT_WRITE_FAILED

    print(json.dumps(report, indent=2))
    return EXIT_PASSED if report["passed"] else EXIT_BELOW_THRESHOLD


if __name__ == "__main__":
    raise SystemExit(main())
