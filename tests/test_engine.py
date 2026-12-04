import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from benchmarks.run_benchmark import (
    TypeScriptUnavailable,
    build_payload,
    compare_engines,
    compute_metrics,
    load_cases,
    run_python,
    run_typescript,
)
from cli.evaluate import (
    EXIT_BELOW_THRESHOLD,
    EXIT_INVALID_INPUT,
    EXIT_PASSED,
    EXIT_WRITE_FAILED,
    main as cli_main,
)
from engine.evaluator import (
    analyze_judge_trust,
    assess_claims,
    evaluate_suite,
    lint_rubric,
    render_html_report,
)


class RubricDoctorTests(unittest.TestCase):
    def test_flags_vague_language_negative_constraint_and_weight_mismatch(self):
        report = lint_rubric(
            {
                "totalWeight": 5,
                "criteria": [
                    {
                        "id": "quality",
                        "name": "Good response",
                        "description": "Give a clear and accurate answer.",
                        "weight": 2,
                    }
                ],
            }
        )
        codes = {warning["code"] for warning in report["warnings"]}
        self.assertIn("vague_language", codes)
        self.assertIn("missing_negative_constraint", codes)
        self.assertIn("weight_mismatch", codes)
        self.assertIn("do not", report["rewrites"][0]["improved"])


class ClaimGuardTests(unittest.TestCase):
    def test_attaches_exact_source_and_detects_conflicting_number(self):
        sources = [
            {
                "id": "release",
                "title": "Quarterly release",
                "locator": "Paragraph 1",
                "content": "Northstar reported revenue of $2.4 billion for the quarter.",
            }
        ]
        claims = assess_claims(
            "Northstar reported revenue of $2.4 billion. Northstar reported revenue of $2.6 billion.",
            sources,
        )
        self.assertEqual([claim["verdict"] for claim in claims], ["supported", "contradicted"])
        self.assertEqual(
            claims[0]["evidence"][0]["quotedPassage"],
            "Northstar reported revenue of $2.4 billion for the quarter.",
        )
        self.assertEqual(claims[0]["evidence"][0]["locator"], "Paragraph 1")

    def test_distinguishes_unverifiable_claim(self):
        claims = assess_claims(
            "The spacecraft launched on Tuesday.",
            [{"id": "source", "title": "Source", "content": "Quarterly revenue was $2.4 billion."}],
        )
        self.assertEqual(claims[0]["verdict"], "unverifiable")


class JudgeTrustTests(unittest.TestCase):
    def test_reports_agreement_variance_and_position_bias(self):
        trust = analyze_judge_trust(
            [
                {"judgeId": "j1", "itemId": "x", "score": 90, "position": "A", "runId": "r1"},
                {"judgeId": "j2", "itemId": "x", "score": 80, "position": "B", "runId": "r1"},
                {"judgeId": "j1", "itemId": "y", "score": 90, "position": "A", "runId": "r2"},
                {"judgeId": "j2", "itemId": "y", "score": 80, "position": "B", "runId": "r2"},
            ]
        )
        self.assertEqual(trust["agreementScore"], 0)
        self.assertEqual(trust["disagreementCount"], 2)
        self.assertEqual(trust["runCount"], 2)
        self.assertTrue(trust["positionBiasDetected"])
        self.assertGreater(trust["scoreVariance"], 0)


class SuiteEvaluationTests(unittest.TestCase):
    def test_scores_suite_from_model_outputs(self):
        report = evaluate_suite(
            {
                "id": "sample",
                "sources": [
                    {
                        "id": "s1",
                        "title": "Report",
                        "content": "The product shipped on Monday.",
                    }
                ],
                "modelOutputs": [
                    {
                        "modelId": "m1",
                        "label": "Model 1",
                        "answer": "The product shipped on Monday.",
                    }
                ],
            }
        )
        self.assertEqual(report["score"], 100)
        self.assertEqual(report["answers"][0]["claims"][0]["verdict"], "supported")

    def test_quality_gate_score_uses_worst_answer(self):
        report = evaluate_suite(
            {
                "sources": [{"id": "s", "title": "Source", "content": "Revenue was $10."}],
                "modelOutputs": [
                    {"modelId": "good", "answer": "Revenue was $10."},
                    {"modelId": "bad", "answer": "The moon is made of cheese."},
                ],
            }
        )
        self.assertEqual(report["score"], 50)


class InvalidInputTests(unittest.TestCase):
    def test_rejects_malformed_suite_structures(self):
        bad_suites = [
            [],
            {"modelOutputs": "nope"},
            {"modelOutputs": [{"answer": "  "}]},
            {"modelOutputs": ["text"]},
            {"sources": "text", "answer": "A claim."},
            {"sources": [{"content": 5}], "answer": "A claim."},
            {"answer": "A claim.", "rubric": {"criteria": "x"}},
            {"answer": "A claim.", "rubric": {"criteria": [], "totalWeight": "5"}},
            {"answer": "A claim.", "judgeScores": [{"score": 1}]},
        ]
        for suite in bad_suites:
            with self.subTest(suite=suite), self.assertRaises(ValueError):
                evaluate_suite(suite)

    def test_rejects_non_finite_judge_scores(self):
        with self.assertRaises(ValueError):
            analyze_judge_trust([{"judgeId": "j", "itemId": "x", "score": float("nan")}])


class HtmlReportTests(unittest.TestCase):
    def test_escapes_every_dynamic_string(self):
        payload = '<script>alert("x")</script>'
        report = evaluate_suite(
            {
                "title": payload,
                "sources": [{"id": "s", "title": payload, "content": f"Revenue was $10 {payload}."}],
                "modelOutputs": [{"modelId": "m", "label": payload, "answer": f"Revenue was $10 {payload}."}],
            }
        )
        page = render_html_report(report, True, 85)
        self.assertNotIn("<script>", page)
        self.assertIn("&lt;script&gt;", page)


class BenchmarkCaseTests(unittest.TestCase):
    def test_cases_file_has_fifty_well_formed_cases(self):
        cases = load_cases()
        self.assertEqual(len(cases), 50)
        self.assertEqual(len({case["id"] for case in cases}), 50)
        allowed = {"supported", "contradicted", "unsupported", "unverifiable"}
        for case in cases:
            with self.subTest(case=case["id"]):
                self.assertTrue(set(case["expected"]) <= allowed)

    def test_metrics_count_claim_count_mismatch_as_wrong(self):
        case = {"id": "x", "expected": ["supported", "supported"]}
        metrics = compute_metrics([case], [{"claims": [{"verdict": "supported"}]}])
        self.assertEqual(metrics["correct"], 0)
        self.assertEqual(metrics["claims"], 2)


class RoundingTests(unittest.TestCase):
    def test_halves_round_up_like_javascript(self):
        sources = [{"id": "s", "title": "S", "content": "Revenue was $10."}]
        answer = " ".join(f"Revenue was ${n}." for n in range(11, 17)) + (
            " The moon is made of cheese. Penguins eat fish."
        )
        report = evaluate_suite({"sources": sources, "answer": answer})
        self.assertEqual(report["score"], 13)

        trust = analyze_judge_trust(
            [
                {"judgeId": f"j{i}", "itemId": item, "score": score}
                for i, (item, score) in enumerate(
                    [("x", 1), ("x", 2), ("x", 3), ("x", 4), ("y", 5), ("y", 6), ("z", 7), ("z", 7)]
                )
            ]
        )
        self.assertEqual(trust["agreementScore"], 13)

    def test_rubric_weight_message_matches_javascript_number_format(self):
        report = lint_rubric(
            {
                "totalWeight": 0.4,
                "criteria": [
                    {"id": "a", "name": "A", "description": "Never guess.", "weight": 0.1},
                    {"id": "b", "name": "B", "description": "Never guess.", "weight": 0.2},
                ],
            }
        )
        self.assertIn(
            "total 0.30000000000000004, but the rubric declares 0.4", report["warnings"][0]["message"]
        )


class TypeScriptParityTests(unittest.TestCase):
    """lib/engine.ts and engine/evaluator.py must agree on every shared fixture."""

    def test_engines_match_on_benchmark_cases_and_parity_fixtures(self):
        payload = build_payload(load_cases())
        try:
            ts_result = run_typescript(payload)
        except TypeScriptUnavailable as error:
            self.skipTest(str(error))
        parity = compare_engines(payload, run_python(payload), ts_result)
        self.assertEqual(parity["differences"], [])
        self.assertEqual(parity["exact_matches"], parity["answers"])


class CliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def run_cli(self, suite_text, *extra):
        suite_path = self.dir / "suite.json"
        if suite_text is not None:
            suite_path.write_text(suite_text, encoding="utf-8")
        args = [
            "--suite", str(suite_path),
            "--json-report", str(self.dir / "r.json"),
            "--html-report", str(self.dir / "r.html"),
            *extra,
        ]
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()) as err:
            code = cli_main(args)
        return code, err.getvalue()

    def suite(self, answer="Revenue was $10."):
        return json.dumps(
            {
                "title": "<b>Suite</b>",
                "sources": [{"id": "s", "title": "Source", "content": "Revenue was $10."}],
                "modelOutputs": [{"modelId": "m", "label": "<img src=x>", "answer": answer}],
            }
        )

    def test_exit_zero_when_score_meets_threshold(self):
        code, _ = self.run_cli(self.suite(), "--min-score", "100")
        self.assertEqual(code, EXIT_PASSED)
        html_report = (self.dir / "r.html").read_text(encoding="utf-8")
        self.assertNotIn("<img src=x>", html_report)
        self.assertNotIn("<b>Suite</b>", html_report)

    def test_exit_one_when_score_below_threshold(self):
        code, _ = self.run_cli(self.suite("The moon is made of cheese."), "--min-score", "85")
        self.assertEqual(code, EXIT_BELOW_THRESHOLD)

    def test_malformed_json_exits_with_invalid_input(self):
        code, err = self.run_cli("{not json")
        self.assertEqual(code, EXIT_INVALID_INPUT)
        self.assertIn("not valid JSON", err)

    def test_non_object_root_and_missing_file_exit_with_invalid_input(self):
        self.assertEqual(self.run_cli("[1, 2]")[0], EXIT_INVALID_INPUT)
        self.assertEqual(self.run_cli(None)[0], EXIT_INVALID_INPUT)

    def test_unwritable_report_path_exits_with_write_failure(self):
        suite_path = self.dir / "suite.json"
        suite_path.write_text(self.suite(), encoding="utf-8")
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            code = cli_main(
                ["--suite", str(suite_path), "--json-report", str(self.dir / "missing" / "r.json")]
            )
        self.assertEqual(code, EXIT_WRITE_FAILED)

    def test_out_of_range_min_score_is_rejected(self):
        with self.assertRaises(SystemExit) as raised, redirect_stderr(io.StringIO()):
            self.run_cli(self.suite(), "--min-score", "101")
        self.assertEqual(raised.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
