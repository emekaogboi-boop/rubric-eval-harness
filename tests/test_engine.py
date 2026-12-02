import unittest

from engine.evaluator import (
    analyze_judge_trust,
    assess_claims,
    evaluate_suite,
    lint_rubric,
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


if __name__ == "__main__":
    unittest.main()
