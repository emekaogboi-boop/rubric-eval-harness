export type RubricScale = "1-5" | "1-10" | "pass_fail";

export type RubricScore = number | "pass" | "fail";

export interface RubricCriterion {
  id: string;
  name: string;
  description: string;
  weight: number;
  scoringGuidance?: string[];
  /** What a passing answer must state. Scored in place of the description when present. */
  expectedOutcome?: string;
  /** Restricts the sources that may back this criterion. Defaults to every source. */
  evidenceSourceIds?: string[];
}

export interface EvaluationRubric {
  id: string;
  name: string;
  scale: RubricScale;
  criteria: RubricCriterion[];
  totalWeight?: number;
  passingThreshold?: number;
}

export type RubricDoctorWarningCode =
  | "vague_language"
  | "contradictory_rules"
  | "missing_evidence"
  | "unmeasurable_criterion"
  | "missing_negative_constraint"
  | "weight_mismatch";

export interface RubricDoctorWarning {
  id: string;
  code: RubricDoctorWarningCode;
  severity: "low" | "medium" | "high";
  message: string;
  criterionIds: string[];
  matchedText?: string;
  suggestedFix: string;
}

export interface RubricDoctorRewrite {
  criterionId: string;
  original: string;
  improved: string;
  reason: string;
}

export interface RubricDoctorReport {
  warnings: RubricDoctorWarning[];
  rewrites: RubricDoctorRewrite[];
}

export type ClaimVerdict =
  | "supported"
  | "unsupported"
  | "contradicted"
  | "unverifiable";

export interface EvidenceTrace {
  sourceId: string;
  sourceTitle: string;
  locator?: string;
  quotedPassage: string;
  relation: "supports" | "contradicts" | "context";
}

export type EvidenceStatus = "matched" | "irrelevant" | "none";

export type QuantityKind = "date" | "percent" | "currency" | "number" | "ordinal";

export type QuantityOutcome = "exact" | "within_tolerance" | "conflict" | "absent";

export interface QuantityCheck {
  /** The value as written in the claim. */
  claimValue: string;
  kind: QuantityKind;
  outcome: QuantityOutcome;
  /** The comparable value in the matched passage. Omitted when the passage has none. */
  sourceValue?: string;
}

export interface ClaimAssessment {
  claimId: string;
  claim: string;
  verdict: ClaimVerdict;
  /** Fraction of claim terms found in the best passage (lexical overlap, not a probability). 0 when nothing matched. */
  matchScore?: number;
  /** Heuristic confidence in the verdict from 0 to 1. Always 0 when no relevant evidence exists. */
  matchConfidence?: number;
  /** "none": no source text was supplied. "irrelevant": sources exist but none overlap enough. */
  evidenceStatus?: EvidenceStatus;
  /** Dates, percentages, currency amounts, and numbers in the claim compared with the matched passage. */
  quantityChecks?: QuantityCheck[];
  rationale: string;
  evidence: EvidenceTrace[];
}

export interface SourceDocument {
  id: string;
  title: string;
  locator?: string;
  content: string;
}

export interface ModelOutput {
  modelId: string;
  label: string;
  provider: "openai" | "anthropic" | "gemini" | "ollama" | "sample";
  modelName: string;
  answer: string;
}

export interface PresetClaimComparison {
  claimId: string;
  claim: string;
  assessments: Record<string, ClaimAssessment>;
}

export interface EvaluationSuite {
  id: string;
  title: string;
  description: string;
  category: "finance" | "safety" | "code";
  prompt: string;
  rubric: EvaluationRubric;
  sources: SourceDocument[];
  modelOutputs: [ModelOutput, ModelOutput];
  claimComparisons: PresetClaimComparison[];
  rubricDoctorExample?: RubricDoctorReport;
}

export type JudgeAgreementMetric =
  | "percent_agreement"
  | "cohens_kappa"
  | "krippendorffs_alpha";

export interface JudgeTrust {
  agreementScore: number;
  metric: JudgeAgreementMetric;
  sampleCount: number;
  runCount: number;
  judgeIds: string[];
  disagreementCount: number;
  calculatedAt: string;
  scoreVariance?: number;
  positionBiasDetected?: boolean;
  positionScoreDelta?: number;
}

export type CriterionStatus =
  | "satisfied"
  | "partial"
  | "missing_evidence"
  | "contradicted";

export interface CriterionEvaluation {
  criterionId: string;
  /** Weight used for scoring. 0 when the declared weight is not a finite positive number. */
  weight: number;
  /** Top of the rubric scale: 5, 10, or 1 for pass/fail. */
  maxScore: number;
  /** normalizedScore * maxScore, rounded to 2 decimals. */
  achievedScore: number;
  /** Share of the criterion earned, from 0 to 1, rounded to 4 decimals. */
  normalizedScore: number;
  /** Points out of 100 this criterion adds to rubricScore, rounded to 2 decimals. */
  weightedContribution: number;
  status: CriterionStatus;
  explanation: string;
  supportingEvidence: EvidenceTrace[];
  missingEvidence: string[];
  relevantClaimIds: string[];
}

export interface ModelEvaluation {
  modelId: string;
  /** Weighted rubric score from 0 to 100. Null when the rubric has no scorable criteria. */
  rubricScore: number | null;
  /** Claim verdict score from 0 to 100, independent of the rubric. */
  claimVerificationScore: number;
  /** Blend of rubricScore and claimVerificationScore. Equals claimVerificationScore without a rubric. */
  overallQualityScore: number;
  criteria: CriterionEvaluation[];
  claims: ClaimAssessment[];
}

export interface EvaluationRun {
  id: string;
  suiteId: string;
  createdAt: string;
  status: "completed" | "failed";
  modelEvaluations: ModelEvaluation[];
  judgeTrust?: JudgeTrust;
  error?: string;
}

export interface EvaluationRunHistory {
  runs: EvaluationRun[];
}
