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

export interface MetricAvailability {
  available: boolean;
  /** Why the metric could not be computed. Null when it is available. */
  reason: string | null;
}

export interface PositionTrial {
  itemId: string;
  judgeId: string;
  runId: string;
  scoreA: number;
  scoreB: number;
  /** scoreA - scoreB for the same item, judge, and run. */
  delta: number;
}

export interface PositionBiasTrials {
  /** Number of complete item/judge/run pairs scored in both position A and position B. */
  sampleSize: number;
  /** Position-tagged scores with no counterpart in the other position. They are excluded. */
  unpairedCount: number;
  trials: PositionTrial[];
  /** Mean of the paired deltas (A minus B). Null without any complete pair. */
  meanDelta: number | null;
  /** Sample standard deviation of the paired deltas. Null with fewer than 2 pairs. */
  standardDeviation: number | null;
  /** 95% t-interval for the mean delta. Null with fewer than 5 pairs. */
  confidenceInterval: { level: number; lower: number; upper: number } | null;
  /** True when the interval excludes 0. Null (never true) when fewer than 5 pairs exist. */
  significant: boolean | null;
}

export interface JudgeTrust {
  /** Exact-agreement percentage from 0 to 100. Null with fewer than 2 valid paired comparisons. */
  agreementScore: number | null;
  /** What agreementScore measures. */
  metric: JudgeAgreementMetric;
  /** Item/run/position cells that contributed at least one judge pair. */
  sampleSize: number;
  /** Valid judge-versus-judge comparisons on the same item, run, and position. */
  comparisonsCount: number;
  /** Comparisons whose scores differ exactly. */
  disagreementsCount: number;
  /** Percentage of comparisons within `tolerance` points. Null with fewer than 2 comparisons. */
  toleranceAgreement: number | null;
  /** Largest score gap counted as agreement. */
  tolerance: number;
  /** Linearly weighted Cohen's kappa. Null unless its sample assumptions hold. */
  weightedKappa: number | null;
  scoreRange: { min: number; max: number };
  runCount: number;
  judgeIds: string[];
  calculatedAt: string;
  /** Mean within-cell score variance. Null when no cell has two judges. */
  scoreVariance: number | null;
  metricAvailability: {
    exactAgreement: MetricAvailability;
    toleranceAgreement: MetricAvailability;
    weightedKappa: MetricAvailability;
    positionBias: MetricAvailability;
  };
  positionBias: PositionBiasTrials;
  limitations: string[];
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
