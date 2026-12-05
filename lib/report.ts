import type { EngineEvaluation } from "./engine.ts";
import { redactDeep, redactSecrets } from "./redact.ts";
import type { ClaimVerdict, CriterionStatus, EvaluationRubric } from "./types.ts";

export interface ReportOutput {
  label: string;
  modelName: string;
  answer: string;
  evaluation: EngineEvaluation;
}

export interface ReportInput {
  suiteTitle: string;
  prompt: string;
  rubric: EvaluationRubric;
  evidence: string;
  outputs: ReportOutput[];
  generatedAt: string;
}

const NOT_MEASURED = "Not measured. No independent judge scores are attached to this run.";
const HEURISTIC_NOTE =
  "Scores come from word, number, and date matching against your source passages. They are not semantic entailment and not an LLM judgment.";

const VERDICT_MARK: Record<ClaimVerdict, string> = {
  supported: "✓ Supported",
  contradicted: "✕ Contradicted",
  unsupported: "! Unsupported",
  unverifiable: "? Unverifiable",
};

const STATUS_MARK: Record<CriterionStatus, string> = {
  satisfied: "✓ Satisfied",
  partial: "! Partial",
  missing_evidence: "? Missing evidence",
  contradicted: "✕ Contradicted",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character,
  );
}

/** Builds the machine-readable report. Secrets and credential-shaped strings are removed from every field. */
export function buildJsonReport(input: ReportInput, secrets: Array<string | undefined> = []): string {
  const report = {
    generatedAt: input.generatedAt,
    suite: input.suiteTitle,
    prompt: input.prompt,
    rubric: input.rubric,
    evidence: input.evidence,
    note: HEURISTIC_NOTE,
    outputs: input.outputs.map((output) => ({
      label: output.label,
      model: output.modelName,
      answer: output.answer,
      scores: {
        overallQuality: output.evaluation.overallQualityScore,
        rubric: output.evaluation.rubricScore,
        claimVerification: output.evaluation.claimVerificationScore,
      },
      evaluationMode: output.evaluation.evaluationMode,
      scoreProvenance: output.evaluation.scoreProvenance,
      ...(output.evaluation.modelJudge ? { modelJudge: output.evaluation.modelJudge } : {}),
      criteria: output.evaluation.criteria,
      claims: output.evaluation.claims,
    })),
    judgeTrust: { status: "not_measured", reason: NOT_MEASURED },
  };
  return JSON.stringify(redactDeep(report, secrets), null, 2);
}

/**
 * Builds a standalone HTML report. It has no hard-coded colors: it uses the reader's system
 * colors, so it follows their light or dark setting, and every verdict carries an icon and a label.
 */
export function buildHtmlReport(input: ReportInput, secrets: Array<string | undefined> = []): string {
  const clean = (value: string) => escapeHtml(redactSecrets(value, secrets));
  const criterionName = new Map(input.rubric.criteria.map((criterion) => [criterion.id, criterion.name]));
  const score = (value: number | null) => (value === null ? "n/a" : `${value} / 100`);

  const sections = input.outputs
    .map((output) => {
      const { evaluation } = output;
      const criteria = evaluation.criteria
        .map(
          (criterion) =>
            `<tr><td>${clean(criterionName.get(criterion.criterionId) ?? criterion.criterionId)}</td><td>${criterion.weight}</td><td>${criterion.achievedScore} / ${criterion.maxScore}</td><td>${STATUS_MARK[criterion.status]}</td><td>${clean(criterion.explanation)}</td></tr>`,
        )
        .join("");
      const claims = evaluation.claims
        .map(
          (claim) =>
            `<li><strong>${VERDICT_MARK[claim.verdict]}</strong> ${clean(claim.claim)}${
              claim.evidence[0] ? `<blockquote>${clean(claim.evidence[0].quotedPassage)}</blockquote>` : ""
            }</li>`,
        )
        .join("");
      return `<section><h2>${clean(output.label)} <small>${clean(output.modelName)}</small></h2>
<p>Overall quality <strong>${evaluation.overallQualityScore} / 100</strong> · Rubric score <strong>${score(evaluation.rubricScore)}</strong> · Claim verification <strong>${evaluation.claimVerificationScore} / 100</strong></p>
<p><small>Evaluation mode: ${evaluation.evaluationMode}. Every score above is deterministic and computed offline from the supplied evidence.</small></p>${
        evaluation.modelJudge
          ? `<p><small>Model-judge metadata (advisory, not part of any score): ${clean(evaluation.modelJudge.provider)} / ${clean(evaluation.modelJudge.model)}${evaluation.modelJudge.score === undefined ? "" : `, reported score ${evaluation.modelJudge.score}`}.</small></p>`
          : ""
      }
${criteria ? `<h3>Criterion scorecard</h3><table><thead><tr><th>Criterion</th><th>Weight</th><th>Score</th><th>Status</th><th>Why</th></tr></thead><tbody>${criteria}</tbody></table>` : ""}
<h3>Claim evidence trace</h3>${claims ? `<ul>${claims}</ul>` : "<p>No claims were found in this output.</p>"}</section>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>RubricCheck report</title>
<style>
:root{color-scheme:light dark}
body{font:15px/1.5 system-ui,sans-serif;max-width:920px;margin:40px auto;padding:0 20px}
section{border:1px solid ButtonBorder;border-radius:12px;padding:20px;margin:16px 0}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid ButtonBorder;padding:6px 10px;text-align:left;vertical-align:top}
blockquote{margin:8px 0;padding:8px 12px;border-left:3px solid ButtonBorder}
small{opacity:.75;font-weight:400}
</style></head><body>
<h1>RubricCheck · ${clean(input.suiteTitle)}</h1>
<p>${clean(input.prompt)}</p>
<p><small>${HEURISTIC_NOTE} Generated ${clean(input.generatedAt)}.</small></p>
${sections}
<section><h2>Judge trust</h2><p>${NOT_MEASURED}</p></section>
</body></html>`;
}
