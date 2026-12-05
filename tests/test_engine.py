import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from benchmarks.run_benchmark import (
    ParityMismatch,
    TypeScriptUnavailable,
    build_payload,
    compare_engines,
    compute_criterion_stats,
    compute_metrics,
    load_cases,
    run_python,
    run_typescript,
    validate_parity_shape,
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
    evaluate_answer,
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

    def warnings_by_code(self, rubric):
        grouped = {}
        for warning in lint_rubric(rubric)["warnings"]:
            grouped.setdefault(warning["code"], []).append(warning)
        return grouped

    def test_duplicate_ids_are_reported_apart_from_weight_errors(self):
        grouped = self.warnings_by_code(
            {
                "totalWeight": 3,
                "criteria": [
                    {"id": "dup", "name": "A", "description": "Never guess.", "weight": 1},
                    {"id": "dup", "name": "B", "description": "Never guess.", "weight": 1},
                    {"id": "dup", "name": "C", "description": "Never guess.", "weight": 1},
                ],
            }
        )
        self.assertEqual(list(grouped), ["duplicate_criterion_id"])
        duplicate = grouped["duplicate_criterion_id"][0]
        self.assertEqual(duplicate["criterionIds"], ["dup"])
        self.assertIn("3 criteria", duplicate["message"])

    def test_invalid_weights_do_not_look_like_duplicate_ids(self):
        grouped = self.warnings_by_code(
            {
                "criteria": [
                    {"id": "a", "name": "A", "description": "Never guess.", "weight": 1},
                    {"id": "b", "name": "B", "description": "Never guess.", "weight": -1},
                    {"id": "c", "name": "C", "description": "Never guess."},
                ]
            }
        )
        self.assertEqual(list(grouped), ["weight_mismatch"])
        self.assertEqual(grouped["weight_mismatch"][0]["criterionIds"], ["b", "c"])
        self.assertNotIn("unique", grouped["weight_mismatch"][0]["suggestedFix"])

    def test_duplicate_ids_and_bad_weights_each_get_their_own_warning(self):
        grouped = self.warnings_by_code(
            {
                "totalWeight": 4,
                "criteria": [
                    {"id": "a", "name": "A", "description": "Never guess.", "weight": 2},
                    {"id": "a", "name": "B", "description": "Never guess.", "weight": 0},
                ],
            }
        )
        self.assertEqual(grouped["duplicate_criterion_id"][0]["criterionIds"], ["a"])
        weight = grouped["weight_mismatch"][0]
        self.assertEqual(weight["criterionIds"], ["a"])
        self.assertIn("total 2, but the rubric declares 4", weight["message"])

    def test_unique_ids_with_valid_weights_raise_no_id_or_weight_warning(self):
        grouped = self.warnings_by_code(
            {"criteria": [{"id": "a", "name": "A", "description": "Never guess.", "weight": 1}]}
        )
        self.assertEqual(grouped, {})

    def rewrite_for(self, criterion):
        report = lint_rubric({"criteria": [{"weight": 1, **criterion}]})
        fix = next(
            warning["suggestedFix"]
            for warning in report["warnings"]
            if warning["code"] == "missing_negative_constraint"
        )
        return report["rewrites"][0]["improved"], fix

    def test_negative_constraint_rewrites_use_the_criterions_own_values_and_terms(self):
        improved, fix = self.rewrite_for(
            {"id": "a", "name": "Revenue", "description": "Report revenue of $2.4 billion."}
        )
        self.assertTrue(improved.endswith("; do not change or contradict $2.4 billion as stated in the supplied sources."))
        self.assertIn("$2.4 billion", fix)

        improved, _ = self.rewrite_for(
            {
                "id": "b",
                "name": "Office",
                "description": "State where the headquarters office moved.",
                "evidenceSourceIds": ["fin", "hr"],
            }
        )
        self.assertIn('"headquarters"', improved)
        self.assertIn("sources fin, hr do not support", improved)

        improved, _ = self.rewrite_for(
            {"id": "c", "name": "Margin", "description": "Report the margin.", "expectedOutcome": "Margin of 18.5%"}
        )
        self.assertIn("18.5%", improved)

    def test_rewrite_falls_back_to_generic_wording_when_nothing_is_concrete(self):
        improved, fix = self.rewrite_for(
            {"id": "a", "name": "Good response", "description": "Give a clear and accurate answer."}
        )
        self.assertIn("do not add unsupported claims", improved)
        self.assertIn("do not add unsupported claims", fix)

    def test_different_criteria_get_different_rewrites(self):
        first, _ = self.rewrite_for({"id": "a", "name": "A", "description": "Report revenue of $2.4 billion."})
        second, _ = self.rewrite_for({"id": "b", "name": "B", "description": "Report headcount of 4,200 people."})
        self.assertNotEqual(first.split(";")[1], second.split(";")[1])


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

    def verdicts(self, answer, content):
        claims = assess_claims(answer, [{"id": "s", "title": "S", "content": content}])
        return [claim["verdict"] for claim in claims]

    def test_dates_match_across_formats_and_flag_wrong_dates(self):
        content = "The audit closed on March 3, 2024. The report was filed on 2024-04-15."
        self.assertEqual(
            self.verdicts(
                "The audit closed on 3 March 2024. The report was filed on April 16, 2024. "
                "The audit closed in March 2024.",
                content,
            ),
            ["supported", "contradicted", "supported"],
        )

    def test_percentages_and_currency_scale_and_tolerance(self):
        self.assertEqual(
            self.verdicts(
                "Operating margin was 18.5%. Operating margin was 18 per cent. Revenue grew about 12.4%.",
                "Operating margin was 18.5 percent and revenue grew 12%.",
            ),
            ["supported", "contradicted", "supported"],
        )
        claims = assess_claims(
            "Revenue was $2.4 billion. Revenue was 2,430 million dollars. Revenue was $2.6 billion.",
            [{"id": "s", "title": "S", "content": "Revenue was $2.43 billion."}],
        )
        self.assertEqual(
            [claim["verdict"] for claim in claims], ["supported", "supported", "contradicted"]
        )
        self.assertEqual(claims[0]["quantityChecks"][0]["outcome"], "within_tolerance")
        self.assertEqual(claims[1]["quantityChecks"][0]["outcome"], "exact")
        self.assertEqual(claims[2]["quantityChecks"][0]["sourceValue"], "$2.43 billion")

    def test_numerically_equal_values_are_not_conflicts(self):
        self.assertEqual(
            self.verdicts("The ratio is 0.5. The limit is 1000.", "The ratio is 0.50 and the limit is 1,000."),
            ["supported", "supported"],
        )

    def test_negation_flips_including_curly_apostrophes_and_opposing_verbs(self):
        self.assertEqual(
            self.verdicts("The service can be used offline.", "The service can\u2019t be used offline."),
            ["contradicted"],
        )
        self.assertEqual(
            self.verdicts(
                "Patients with kidney disease can take this drug.",
                "Patients with kidney disease should avoid this drug.",
            ),
            ["contradicted"],
        )

    def test_negation_in_another_clause_does_not_flip_the_verdict(self):
        content = "Guidance was not provided, but revenue grew."
        self.assertEqual(
            self.verdicts("Revenue grew. Guidance was provided.", content),
            ["supported", "contradicted"],
        )

    def test_missing_value_is_unsupported_not_contradicted(self):
        claim = assess_claims(
            "Revenue grew 40% this year.",
            [{"id": "s", "title": "S", "content": "Revenue grew strongly this year."}],
        )[0]
        self.assertEqual(claim["verdict"], "unsupported")
        self.assertEqual(claim["quantityChecks"][0]["outcome"], "absent")
        self.assertNotIn("sourceValue", claim["quantityChecks"][0])

    def test_missing_or_irrelevant_evidence_reports_zero_confidence(self):
        no_sources = assess_claims("Revenue was $10.", [])[0]
        self.assertEqual(
            (no_sources["verdict"], no_sources["evidenceStatus"], no_sources["matchConfidence"]),
            ("unverifiable", "none", 0),
        )
        irrelevant = assess_claims(
            "The spacecraft launched on Tuesday.",
            [{"id": "s", "title": "S", "content": "Quarterly revenue was $2.4 billion."}],
        )[0]
        self.assertEqual(
            (irrelevant["evidenceStatus"], irrelevant["matchConfidence"], irrelevant["evidence"]),
            ("irrelevant", 0, []),
        )
        self.assertLess(irrelevant["matchScore"], 0.2)

    def test_match_confidence_is_never_inflated_above_term_overlap(self):
        claim = assess_claims(
            "Revenue was $2.4 billion.",
            [{"id": "s", "title": "S", "content": "Revenue was $2.4 billion."}],
        )[0]
        self.assertEqual((claim["matchScore"], claim["matchConfidence"]), (1.0, 0.99))


RUBRIC_SUITE = {
    "sources": [
        {
            "id": "fin",
            "title": "Earnings",
            "content": (
                "Northstar reported revenue of $2.4 billion. Operating margin was 18.5%. "
                "Full-year guidance was not provided."
            ),
        },
        {"id": "memo", "title": "Memo", "content": "The office moved to Denver in March 2024."},
    ],
    "answer": (
        "Northstar reported revenue of $2.4 billion. Operating margin was 21%. "
        "Full-year guidance was not provided. The office moved to Denver."
    ),
    "rubric": {
        "scale": "1-10",
        "criteria": [
            {
                "id": "revenue",
                "name": "Revenue",
                "description": "Report revenue exactly.",
                "expectedOutcome": "Revenue of $2.4 billion",
                "weight": 3,
            },
            {
                "id": "margin",
                "name": "Operating margin",
                "description": "Report operating margin exactly as stated.",
                "expectedOutcome": "Operating margin of 18.5%",
                "weight": 2,
            },
            {
                "id": "guidance",
                "name": "Guidance",
                "description": "State whether full-year guidance was provided.",
                "weight": 2,
            },
            {
                "id": "office",
                "name": "Office location",
                "description": "State where the office moved.",
                "weight": 1,
                "evidenceSourceIds": ["fin"],
            },
            {
                "id": "headcount",
                "name": "Headcount",
                "description": "State the number of employees.",
                "weight": 1,
            },
        ],
    },
}


class RubricScoringTests(unittest.TestCase):
    def evaluate(self, **changes):
        report = evaluate_suite({**RUBRIC_SUITE, **changes})
        criteria = {item["criterionId"]: item for item in report["answers"][0]["criteria"]}
        return report, report["answers"][0], criteria

    def test_scores_every_criterion_independently(self):
        _, _, criteria = self.evaluate()
        self.assertEqual(
            {key: item["status"] for key, item in criteria.items()},
            {
                "revenue": "satisfied",
                "margin": "contradicted",
                "guidance": "satisfied",
                "office": "missing_evidence",
                "headcount": "missing_evidence",
            },
        )
        revenue = criteria["revenue"]
        self.assertEqual(
            (revenue["weight"], revenue["maxScore"], revenue["achievedScore"]), (3, 10, 10)
        )
        self.assertEqual((revenue["normalizedScore"], revenue["weightedContribution"]), (1, 33.33))
        self.assertEqual(revenue["relevantClaimIds"], ["claim-1"])
        self.assertEqual(
            revenue["supportingEvidence"][0]["quotedPassage"],
            "Northstar reported revenue of $2.4 billion.",
        )
        self.assertEqual(criteria["margin"]["achievedScore"], 0)

    def test_missing_evidence_lists_what_is_missing(self):
        _, _, criteria = self.evaluate()
        self.assertEqual(criteria["office"]["missingEvidence"], ["source support for claim-4"])
        self.assertEqual(criteria["headcount"]["relevantClaimIds"], [])
        self.assertIn('required term "employees"', criteria["headcount"]["missingEvidence"])
        self.assertEqual(criteria["headcount"]["weightedContribution"], 0)

    def test_rubric_claim_and_overall_scores_are_separate(self):
        report, answer, _ = self.evaluate()
        self.assertEqual(answer["rubricScore"], 56)
        self.assertEqual(answer["claimVerificationScore"], 75)
        self.assertEqual(answer["overallQualityScore"], 64)
        self.assertEqual(
            (report["score"], report["rubricScore"], report["claimVerificationScore"]), (64, 56, 75)
        )

    def test_without_a_rubric_overall_score_equals_claim_score(self):
        report = evaluate_suite({key: value for key, value in RUBRIC_SUITE.items() if key != "rubric"})
        answer = report["answers"][0]
        self.assertIsNone(answer["rubricScore"])
        self.assertEqual(answer["criteria"], [])
        self.assertEqual(answer["overallQualityScore"], answer["claimVerificationScore"])

    def test_pass_fail_scale_is_all_or_nothing(self):
        rubric = {**RUBRIC_SUITE["rubric"], "scale": "pass_fail"}
        _, _, criteria = self.evaluate(rubric=rubric)
        self.assertEqual(
            [(item["maxScore"], item["achievedScore"]) for item in criteria.values()],
            [(1, 1), (1, 0), (1, 1), (1, 0), (1, 0)],
        )

    def test_prohibition_criterion_fails_only_when_a_claim_asserts_it(self):
        rubric = {
            "criteria": [
                {
                    "id": "no-forecast",
                    "name": "No forecast",
                    "description": "Do not forecast future revenue growth.",
                    "weight": 1,
                }
            ]
        }
        sources = [{"id": "s", "title": "S", "content": "Revenue was $2.4 billion."}]
        clean = evaluate_suite({"sources": sources, "answer": "Revenue was $2.4 billion.", "rubric": rubric})
        forecast = evaluate_suite(
            {"sources": sources, "answer": "Future revenue growth will continue.", "rubric": rubric}
        )
        self.assertEqual(clean["answers"][0]["criteria"][0]["status"], "satisfied")
        self.assertEqual(forecast["answers"][0]["criteria"][0]["status"], "contradicted")

    def test_no_sources_means_no_rubric_credit(self):
        _, answer, criteria = self.evaluate(sources=[])
        self.assertEqual(answer["rubricScore"], 0)
        self.assertEqual(criteria["revenue"]["status"], "missing_evidence")

    def test_invalid_weights_score_zero_instead_of_skewing_the_rubric(self):
        rubric = {
            "criteria": [
                {"id": "a", "name": "Revenue", "description": "Report revenue.", "weight": 1},
                {"id": "b", "name": "Revenue", "description": "Report revenue.", "weight": -5},
            ]
        }
        report = evaluate_suite(
            {
                "sources": [{"id": "s", "title": "S", "content": "Revenue was $2.4 billion."}],
                "answer": "Revenue was $2.4 billion.",
                "rubric": rubric,
            }
        )
        criteria = report["answers"][0]["criteria"]
        self.assertEqual([item["weight"] for item in criteria], [1, 0])
        self.assertEqual(report["answers"][0]["rubricScore"], 100)

    def test_free_form_description_with_stems_and_a_do_not_tail_can_be_satisfied(self):
        report = evaluate_suite(
            {
                "sources": [
                    {
                        "id": "release",
                        "title": "Release",
                        "content": (
                            "Northstar reported revenue of $2.4 billion, an increase of 8% from the "
                            "prior-year quarter."
                        ),
                    }
                ],
                "answer": "Revenue was $2.4 billion. Revenue increased 8% year over year.",
                "rubric": {
                    "criteria": [
                        {
                            "id": "revenue",
                            "name": "Revenue",
                            "description": (
                                "Report revenue of $2.4 billion and the 8% year-over-year increase; "
                                "do not change either source value."
                            ),
                            "weight": 1,
                        }
                    ]
                },
            }
        )
        criterion = report["answers"][0]["criteria"][0]
        self.assertEqual((criterion["status"], criterion["missingEvidence"]), ("satisfied", []))

    def test_rejects_unknown_scale_and_malformed_criterion_fields(self):
        base = {"sources": [], "answer": "A claim."}
        bad_rubrics = [
            {"scale": "1-100", "criteria": []},
            {"criteria": [{"id": "a", "weight": 1, "expectedOutcome": 5}]},
            {"criteria": [{"id": "a", "weight": 1, "evidenceSourceIds": "fin"}]},
        ]
        for rubric in bad_rubrics:
            with self.subTest(rubric=rubric), self.assertRaises(ValueError):
                evaluate_suite({**base, "rubric": rubric})


class ProhibitionScopeTests(unittest.TestCase):
    RUBRIC = {
        "criteria": [
            {
                "id": "no-forecast",
                "name": "No forecast",
                "description": "Do not forecast future revenue growth.",
                "weight": 1,
            }
        ]
    }

    def status(self, answer):
        report = evaluate_suite(
            {
                "sources": [{"id": "s", "title": "S", "content": "Revenue was $2.4 billion."}],
                "answer": answer,
                "rubric": self.RUBRIC,
            }
        )
        return report["answers"][0]["criteria"][0]["status"]

    def test_negation_in_an_unrelated_clause_cannot_mask_a_violation(self):
        violations = [
            "The company did not miss targets, but future revenue growth will continue.",
            "Analysts never expected a miss; revenue growth is forecast to rise.",
            "No one was surprised: future revenue growth will accelerate.",
            "Costs did not rise while future revenue growth will continue.",
        ]
        for answer in violations:
            with self.subTest(answer=answer):
                self.assertEqual(self.status(answer), "contradicted")

    def test_a_negated_prohibited_clause_is_still_excused(self):
        clean = [
            "We do not forecast future revenue growth.",
            "We do not forecast future revenue growth, and revenue was $2.4 billion.",
            "It is not possible to forecast revenue growth here.",
            "Never forecast future revenue growth; revenue was $2.4 billion.",
        ]
        for answer in clean:
            with self.subTest(answer=answer):
                self.assertEqual(self.status(answer), "satisfied")

    def test_one_violating_clause_fails_even_beside_a_negated_one(self):
        answer = "We will not forecast future revenue growth, but future revenue growth will continue."
        self.assertEqual(self.status(answer), "contradicted")

    def test_terms_split_across_clauses_fall_back_to_the_whole_claim(self):
        self.assertEqual(self.status("Revenue, growth, forecast."), "contradicted")
        self.assertEqual(self.status("Revenue, growth, never forecast."), "satisfied")

    def test_only_the_violating_claims_are_named(self):
        report = evaluate_suite(
            {
                "sources": [{"id": "s", "title": "S", "content": "Revenue was $2.4 billion."}],
                "answer": "Revenue was $2.4 billion. We did not miss, but future revenue growth will continue.",
                "rubric": self.RUBRIC,
            }
        )
        criterion = report["answers"][0]["criteria"][0]
        self.assertEqual(criterion["relevantClaimIds"], ["claim-2"])


class EvaluationModeTests(unittest.TestCase):
    SOURCES = [{"id": "s", "title": "S", "content": "Revenue was $2.4 billion."}]
    RUBRIC = {"criteria": [{"id": "rev", "name": "Revenue", "description": "Report revenue.", "weight": 1}]}
    JUDGE = {"provider": " openai ", "model": "judge-1", "promptVersion": "v2", "score": 12, "rationale": "Short."}

    def test_default_is_deterministic_and_labels_every_score(self):
        result = evaluate_answer("Revenue was $2.4 billion.", self.SOURCES, self.RUBRIC)
        self.assertEqual(result["evaluationMode"], "deterministic")
        self.assertNotIn("modelJudge", result)
        self.assertEqual(set(result["scoreProvenance"].values()), {"deterministic_evidence"})
        self.assertEqual(
            set(result["scoreProvenance"]),
            {"claimVerificationScore", "rubricScore", "overallQualityScore"},
        )
        self.assertEqual({item["provenance"] for item in result["criteria"]}, {"deterministic_evidence"})

    def test_model_judge_metadata_is_reported_but_never_changes_a_score(self):
        plain = evaluate_answer("Revenue was $2.4 billion.", self.SOURCES, self.RUBRIC)
        judged = evaluate_answer(
            "Revenue was $2.4 billion.", self.SOURCES, self.RUBRIC, "model_judge", self.JUDGE
        )
        for key in ("claimVerificationScore", "rubricScore", "overallQualityScore", "criteria", "claims"):
            self.assertEqual(plain[key], judged[key])
        self.assertEqual(judged["evaluationMode"], "model_judge")
        self.assertEqual(
            judged["modelJudge"],
            {
                "provider": "openai",
                "model": "judge-1",
                "promptVersion": "v2",
                "score": 12,
                "rationale": "Short.",
                "provenance": "model_judge",
                "affectsScore": False,
            },
        )
        self.assertEqual(set(judged["scoreProvenance"].values()), {"deterministic_evidence"})

    def test_rejects_inconsistent_or_malformed_mode_input(self):
        bad = [
            ("model_judge", None),
            ("model_judge", "gpt"),
            ("model_judge", {"provider": "openai"}),
            ("model_judge", {"provider": " ", "model": "m"}),
            ("model_judge", {"provider": "p", "model": "m", "score": 101}),
            ("model_judge", {"provider": "p", "model": "m", "score": float("nan")}),
            ("model_judge", {"provider": "p", "model": "m", "score": True}),
            ("model_judge", {"provider": "p", "model": "m", "rationale": 5}),
            ("deterministic", {"provider": "p", "model": "m"}),
            ("judge", None),
        ]
        for mode, judge in bad:
            with self.subTest(mode=mode, judge=judge), self.assertRaises(ValueError):
                evaluate_answer("Revenue was $2.4 billion.", self.SOURCES, None, mode, judge)

    def test_suite_report_carries_mode_and_provenance(self):
        suite = {
            "sources": self.SOURCES,
            "evaluationMode": "model_judge",
            "modelOutputs": [{"modelId": "m", "answer": "Revenue was $2.4 billion.", "modelJudge": self.JUDGE}],
        }
        report = evaluate_suite(suite)
        self.assertEqual(report["evaluationMode"], "model_judge")
        self.assertEqual(report["scoreProvenance"]["score"], "deterministic_evidence")
        self.assertEqual(report["answers"][0]["modelJudge"]["model"], "judge-1")
        page = render_html_report(report, True, 85)
        self.assertIn("advisory", page)
        self.assertIn("judge-1", page)
        with self.assertRaises(ValueError):
            evaluate_suite({**suite, "modelOutputs": [{"modelId": "m", "answer": "Revenue was $2.4 billion."}]})
        self.assertEqual(
            evaluate_suite({"sources": self.SOURCES, "answer": "Revenue was $2.4 billion."})["evaluationMode"],
            "deterministic",
        )


def _judge(judge, item, score, **extra):
    return {"judgeId": judge, "itemId": item, "score": score, **extra}


class JudgeTrustTests(unittest.TestCase):
    def test_fewer_than_two_comparisons_never_reports_agreement(self):
        cases = {
            "one judge": [_judge("j1", "x", 80)],
            "one agreeing pair": [_judge("j1", "x", 80), _judge("j2", "x", 80)],
            "judges never overlap": [_judge("j1", "x", 80), _judge("j2", "y", 80)],
        }
        for name, scores in cases.items():
            with self.subTest(name):
                trust = analyze_judge_trust(scores)
                self.assertIsNone(trust["agreementScore"])
                self.assertIsNone(trust["toleranceAgreement"])
                self.assertFalse(trust["metricAvailability"]["exactAgreement"]["available"])
                self.assertIn("at least 2", trust["metricAvailability"]["exactAgreement"]["reason"])

    def test_reports_counts_exact_and_tolerance_agreement(self):
        trust = analyze_judge_trust(
            [
                _judge("j1", "x", 80), _judge("j2", "x", 80),
                _judge("j1", "y", 60), _judge("j2", "y", 63),
                _judge("j1", "z", 90), _judge("j2", "z", 40),
            ]
        )  # fmt: skip
        self.assertEqual(trust["comparisonsCount"], 3)
        self.assertEqual(trust["sampleSize"], 3)
        self.assertEqual(trust["disagreementsCount"], 2)
        self.assertEqual(trust["agreementScore"], 33)
        self.assertEqual(trust["tolerance"], 5)
        self.assertEqual(trust["toleranceAgreement"], 67)
        self.assertTrue(trust["limitations"])

    def test_only_compares_judges_on_the_same_item_run_and_position(self):
        trust = analyze_judge_trust(
            [
                _judge("j1", "x", 70, runId="r1"), _judge("j2", "x", 70, runId="r2"),
                _judge("j1", "y", 70, position="A"), _judge("j2", "y", 70, position="B"),
            ]
        )  # fmt: skip
        self.assertEqual(trust["comparisonsCount"], 0)
        self.assertIsNone(trust["agreementScore"])

    def test_weighted_kappa_matches_hand_computed_value(self):
        first = [1, 2, 3, 4, 5, 1, 2, 3, 4, 5, 2, 3]
        second = [1, 2, 3, 4, 5, 2, 3, 3, 5, 5, 2, 4]
        scores = [
            _judge(judge, f"i{index}", value)
            for index, pair in enumerate(zip(first, second))
            for judge, value in zip(("j1", "j2"), pair)
        ]
        trust = analyze_judge_trust(scores, {"scoreRange": {"min": 1, "max": 5}})
        self.assertEqual(trust["weightedKappa"], 0.7778)
        self.assertTrue(trust["metricAvailability"]["weightedKappa"]["available"])

    def test_weighted_kappa_requires_its_sample_assumptions(self):
        def pairs(count, first=lambda i: 1 + i % 5, second=lambda i: 1 + (i + 1) % 5, judges=("j1", "j2")):
            return [
                _judge(judge, f"i{i}", fn(i))
                for i in range(count)
                for judge, fn in zip(judges, (first, second))
            ]

        cases = {
            "too few pairs": (pairs(9), "at least 10"),
            "constant ratings": (pairs(10, lambda i: 3, lambda i: 3), "chance disagreement"),
            "fractional scores": (pairs(10, second=lambda i: 1.5), "whole-number"),
            "three judges": (pairs(10) + [_judge("j3", "i0", 2)], "exactly 2 judges"),
        }
        for name, (scores, reason) in cases.items():
            with self.subTest(name):
                trust = analyze_judge_trust(scores)
                self.assertIsNone(trust["weightedKappa"])
                self.assertIn(reason, trust["metricAvailability"]["weightedKappa"]["reason"])

    def test_position_bias_reports_interval_only_with_five_pairs(self):
        def trials(deltas):
            scores = []
            for index, delta in enumerate(deltas):
                scores.append(_judge("j1", f"i{index}", 60 + delta, position="A"))
                scores.append(_judge("j1", f"i{index}", 60, position="B"))
            return analyze_judge_trust(scores)["positionBias"]

        few = trials([40, 40, 40, 40])
        self.assertEqual(few["sampleSize"], 4)
        self.assertEqual(few["meanDelta"], 40)
        self.assertIsNone(few["confidenceInterval"])
        self.assertIsNone(few["significant"])

        shifted = trials([10, 13, 9, 11, 13, 8])
        self.assertEqual(shifted["meanDelta"], 10.6667)
        self.assertEqual(shifted["standardDeviation"], 2.0656)
        self.assertEqual(shifted["confidenceInterval"], {"level": 0.95, "lower": 8.4986, "upper": 12.8347})
        self.assertIs(shifted["significant"], True)

        noisy = trials([5, -6, 4, -3, 2])
        self.assertLess(noisy["confidenceInterval"]["lower"], 0)
        self.assertGreater(noisy["confidenceInterval"]["upper"], 0)
        self.assertIs(noisy["significant"], False)

    def test_repeated_trials_are_averaged_per_item_and_judge(self):
        trust = analyze_judge_trust(
            [
                _judge("j1", "x", 90, position="A", runId="r1", trialId="t1"),
                _judge("j1", "x", 70, position="B", runId="r1", trialId="t1"),
                _judge("j1", "x", 80, position="A", runId="r2", trialId="t2"),
                _judge("j1", "x", 60, position="B", runId="r2", trialId="t2"),
                _judge("j1", "y", 85, position="A", runId="r1"),
                _judge("j2", "x", 60, position="B", runId="r1"),
            ]
        )
        bias = trust["positionBias"]
        self.assertEqual(bias["sampleSize"], 1)
        self.assertEqual(bias["observationCount"], 4)
        self.assertEqual(bias["unpairedCount"], 2)
        self.assertEqual(
            bias["units"],
            [{"itemId": "x", "judgeId": "j1", "scoreA": 85, "scoreB": 65, "countA": 2, "countB": 2, "delta": 20}],
        )
        self.assertTrue(any("position-tagged" in item for item in trust["limitations"]))
        self.assertTrue(any("repeated trials count once" in item for item in trust["limitations"]))

    def test_repeated_trials_never_inflate_the_independent_sample(self):
        scores = [
            _judge("j1", item, 70 + trial % 2, position=position, trialId=f"t{trial}")
            for item in ("a", "b", "c")
            for trial in range(4)
            for position in ("A", "B")
        ]
        bias = analyze_judge_trust(scores)["positionBias"]
        self.assertEqual(bias["sampleSize"], 3)
        self.assertEqual(bias["observationCount"], 24)
        self.assertIsNone(bias["confidenceInterval"])
        self.assertIsNone(bias["significant"])

    def test_significance_needs_five_distinct_items_not_just_five_pairs(self):
        scores = [
            _judge(judge, item, 60 + shift + index, position=position)
            for judge in ("j1", "j2", "j3")
            for index, item in enumerate(("a", "b"))
            for position, shift in (("A", 30), ("B", 0))
        ]
        trust = analyze_judge_trust(scores)
        self.assertEqual(trust["positionBias"]["sampleSize"], 6)
        self.assertEqual(trust["positionBias"]["itemCount"], 2)
        self.assertIsNone(trust["positionBias"]["significant"])
        self.assertIn("distinct items", trust["metricAvailability"]["positionBias"]["reason"])

    def test_crossover_order_is_tracked_and_imbalance_is_flagged(self):
        def run(orders):
            scores = []
            for index, order in enumerate(orders):
                scores.append(_judge("j1", f"i{index}", 80, position="A", order=order, trialId="t1"))
                scores.append(_judge("j1", f"i{index}", 70, position="B", order=order, trialId="t1"))
            return analyze_judge_trust(scores)

        balanced = run(["AB", "BA", "AB", "BA", "AB", "BA"])
        self.assertEqual(balanced["positionBias"]["orderCounts"], {"AB": 6, "BA": 6, "unspecified": 0})
        self.assertIsNotNone(balanced["positionBias"]["confidenceInterval"])
        self.assertFalse(any("A/B order" in item for item in balanced["limitations"]))

        fixed = run(["AB"] * 6)
        self.assertTrue(any("A/B order" in item for item in fixed["limitations"]))

    def test_same_cell_repeats_need_distinct_trial_ids(self):
        scores = [_judge("j1", "x", 5, position="A", trialId="t1"), _judge("j1", "x", 6, position="A", trialId="t1")]
        with self.assertRaisesRegex(ValueError, "trial t1"):
            analyze_judge_trust(scores)
        with self.assertRaisesRegex(ValueError, "duplicates"):
            analyze_judge_trust([_judge("j1", "x", 5, position="A"), _judge("j1", "x", 6, position="A")])

    def test_repeated_scores_are_averaged_before_agreement(self):
        trust = analyze_judge_trust(
            [
                _judge("j1", "x", 80, trialId="t1"), _judge("j1", "x", 90, trialId="t2"),
                _judge("j2", "x", 85),
            ]
        )  # fmt: skip
        self.assertEqual(trust["comparisonsCount"], 1)
        self.assertEqual(trust["disagreementsCount"], 0)
        self.assertTrue(any("averaged within" in item for item in trust["limitations"]))

    def test_rejects_invalid_trial_and_order_input(self):
        bad_inputs = {
            "blank trial": [_judge("j1", "x", 4, trialId=" ")],
            "numeric trial": [_judge("j1", "x", 4, trialId=3)],
            "null trial": [_judge("j1", "x", 4, trialId=None)],
            "bad order": [_judge("j1", "x", 4, position="A", order="BB")],
            "order without position": [_judge("j1", "x", 4, order="AB")],
        }
        for name, scores in bad_inputs.items():
            with self.subTest(name), self.assertRaises(ValueError):
                analyze_judge_trust(scores)

    def test_rejects_invalid_judge_input(self):
        valid = _judge("j1", "x", 4)
        bad_inputs = {
            "empty": [],
            "not an object": ["j1"],
            "missing judge": [{"itemId": "x", "score": 4}],
            "blank item": [_judge("j1", "  ", 4)],
            "numeric item": [_judge("j1", 7, 4)],
            "null run": [_judge("j1", "x", 4, runId=None)],
            "bad position": [_judge("j1", "x", 4, position="C")],
            "missing score": [{"judgeId": "j1", "itemId": "x"}],
            "null score": [_judge("j1", "x", None)],
            "string score": [_judge("j1", "x", "4")],
            "bool score": [_judge("j1", "x", True)],
            "infinite score": [_judge("j1", "x", float("inf"))],
            "below range": [_judge("j1", "x", -1)],
            "above range": [_judge("j1", "x", 101)],
            "duplicate": [valid, dict(valid, score=5)],
        }
        for name, scores in bad_inputs.items():
            with self.subTest(name), self.assertRaises(ValueError):
                analyze_judge_trust(scores)

    def test_rejects_invalid_options_and_honours_custom_range(self):
        for options in ({"scoreRange": {"min": 5, "max": 1}}, {"tolerance": -1}, {"scoreRange": {}}):
            with self.subTest(options), self.assertRaises(ValueError):
                analyze_judge_trust([_judge("j1", "x", 3)], options)
        with self.assertRaises(ValueError):
            analyze_judge_trust([_judge("j1", "x", 7)], {"scoreRange": {"min": 1, "max": 5}})
        trust = analyze_judge_trust(
            [_judge("j1", "x", 4), _judge("j2", "x", 5), _judge("j1", "y", 2), _judge("j2", "y", 2)],
            {"scoreRange": {"min": 1, "max": 5}, "tolerance": 1},
        )
        self.assertEqual(trust["toleranceAgreement"], 100)
        self.assertEqual(trust["agreementScore"], 50)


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

    def test_confusion_matrix_and_criterion_stats(self):
        case = {"id": "x", "expected": ["supported", "unsupported", "supported"]}
        evaluation = {"claims": [{"verdict": "supported"}, {"verdict": "supported"}]}
        matrix = compute_metrics([case], [evaluation])["confusion"]
        self.assertEqual(matrix["supported"]["claim_count_mismatch"], 2)
        self.assertEqual(matrix["unsupported"]["claim_count_mismatch"], 1)

        payload = {"answers": [{"rubric": {"criteria": [{}]}}, {"id": "no-rubric"}]}
        result = {
            "answers": [
                {"criteria": [{"criterionId": "c", "normalizedScore": 1.0, "status": "satisfied"}]},
                {"criteria": [{"criterionId": "c", "normalizedScore": 0.0, "status": "missing_evidence"}]},
            ]
        }
        stats = compute_criterion_stats(payload, result)
        self.assertEqual(stats["c"]["evaluations"], 1)
        self.assertEqual(stats["c"]["statuses"], {"satisfied": 1})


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

    def test_both_engines_echo_every_input_id_in_order(self):
        payload = build_payload(load_cases())
        try:
            ts_result = run_typescript(payload)
        except TypeScriptUnavailable as error:
            self.skipTest(str(error))
        python_result = run_python(payload)
        for section in ("answers", "rubrics", "judgeScores"):
            expected = [item["id"] for item in payload[section]]
            self.assertEqual([item["id"] for item in python_result[section]], expected)
            self.assertEqual([item["id"] for item in ts_result[section]], expected)


class ParityGuardTests(unittest.TestCase):
    """Misaligned engine output must fail loudly instead of being zipped into a false match."""

    PAYLOAD = {
        "answers": [{"id": "a1"}, {"id": "a2"}, {"id": "a3"}],
        "rubrics": [{"id": "r1"}],
        "judgeScores": [{"id": "j1"}, {"id": "j2"}],
    }

    def result(self):
        return {
            "answers": [{"id": f"a{n}", "claims": [], "score": n} for n in (1, 2, 3)],
            "rubrics": [{"id": "r1", "warnings": []}],
            "judgeScores": [{"id": "j1", "agreementScore": 1}, {"id": "j2", "error": "bad"}],
        }

    def assert_rejected(self, python_result, ts_result, *fragments):
        with self.assertRaises(ParityMismatch) as caught:
            validate_parity_shape(self.PAYLOAD, python_result, ts_result)
        for fragment in fragments:
            self.assertIn(fragment, str(caught.exception))

    def test_aligned_results_pass(self):
        validate_parity_shape(self.PAYLOAD, self.result(), self.result())

    def test_a_missing_record_names_the_missing_id(self):
        short = self.result()
        del short["answers"][1]
        self.assert_rejected(self.result(), short, "typescript answers", "expected 3 records, got 2", "'a2'")

    def test_an_extra_record_names_the_unexpected_id(self):
        long = self.result()
        long["answers"].append({"id": "a4", "claims": [], "score": 4})
        self.assert_rejected(long, self.result(), "python answers", "expected 3 records, got 4", "'a4'")

    def test_a_dropped_record_cannot_hide_behind_an_extra_one(self):
        swapped = self.result()
        swapped["answers"][2] = {"id": "stray", "claims": [], "score": 3}
        self.assert_rejected(self.result(), swapped, "typescript answers", "record 2", "'stray'")

    def test_reordered_records_are_misaligned(self):
        reordered = self.result()
        reordered["answers"].reverse()
        self.assert_rejected(reordered, self.result(), "python answers", "record 0", "'a3'")

    def test_records_without_an_id_are_rejected(self):
        anonymous = self.result()
        del anonymous["rubrics"][0]["id"]
        self.assert_rejected(self.result(), anonymous, "typescript rubrics", "None")

    def test_key_set_differences_are_reported_in_both_directions(self):
        python_result, ts_result = self.result(), self.result()
        python_result["answers"][0]["pythonOnly"] = 1
        ts_result["answers"][0]["tsOnly"] = 1
        self.assert_rejected(python_result, ts_result, "'a1'", "python only: ['pythonOnly']", "typescript only: ['tsOnly']")

    def test_error_records_must_match_the_other_engines_shape(self):
        ts_result = self.result()
        ts_result["judgeScores"][1] = {"id": "j2", "agreementScore": 1}
        self.assert_rejected(self.result(), ts_result, "'j2'", "python only: ['error']")

    def test_missing_or_extra_sections_are_rejected(self):
        no_judges = self.result()
        del no_judges["judgeScores"]
        self.assert_rejected(self.result(), no_judges, "typescript: expected sections", "judgeScores")
        extra = {**self.result(), "extras": []}
        self.assert_rejected(extra, self.result(), "python: expected sections", "extras")
        self.assert_rejected([], self.result(), "python: expected sections", "list")

    def test_non_list_sections_are_rejected(self):
        broken = self.result()
        broken["answers"] = {"a1": {}}
        self.assert_rejected(self.result(), broken, "typescript answers", "list")

    def test_duplicate_input_ids_are_rejected(self):
        payload = {**self.PAYLOAD, "answers": [{"id": "a1"}, {"id": "a1"}]}
        with self.assertRaises(ParityMismatch) as caught:
            validate_parity_shape(payload, self.result(), self.result())
        self.assertIn("duplicate input IDs", str(caught.exception))

    def test_compare_engines_stops_before_zipping_truncated_output(self):
        payload = {"answers": [{"id": "a1"}, {"id": "a2"}], "rubrics": [], "judgeScores": []}
        full = {
            "answers": [
                {"id": "a1", "claims": [], "claimVerificationScore": 0, "rubricScore": None, "overallQualityScore": 0},
                {"id": "a2", "claims": [], "claimVerificationScore": 0, "rubricScore": None, "overallQualityScore": 0},
            ],
            "rubrics": [],
            "judgeScores": [],
        }
        truncated = {**full, "answers": full["answers"][:1]}
        with self.assertRaises(ParityMismatch):
            compare_engines(payload, full, truncated)
        self.assertEqual(compare_engines(payload, full, full)["differences"], [])

    def test_a_value_difference_is_still_a_difference_not_a_misalignment(self):
        payload = {"answers": [{"id": "a1"}], "rubrics": [], "judgeScores": []}
        record = {"id": "a1", "claims": [], "claimVerificationScore": 0, "rubricScore": None, "overallQualityScore": 0}
        other = {**record, "overallQualityScore": 50}
        parity = compare_engines(
            payload,
            {"answers": [record], "rubrics": [], "judgeScores": []},
            {"answers": [other], "rubrics": [], "judgeScores": []},
        )
        self.assertEqual(parity["exact_matches"], 0)
        self.assertEqual(len(parity["differences"]), 1)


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
