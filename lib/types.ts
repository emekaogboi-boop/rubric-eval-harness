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
  | "weight_mismatch"
  | "duplicate_criterion_id";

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
  category: "finance" | "safety" | "code" | "support" | "research" | "operations";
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

export interface PositionUnit {
  itemId: string;
  judgeId: string;
  /** Mean of this judge's position A scores for the item (one or more repeated trials). */
  scoreA: number;
  /** Mean of this judge's position B scores for the item. */
  scoreB: number;
  /** Number of position A scores averaged into scoreA. */
  countA: number;
  /** Number of position B scores averaged into scoreB. */
  countB: number;
  /** scoreA - scoreB after averaging, rounded to 4 decimals. */
  delta: number;
}

export interface PositionBiasTrials {
  /** Number of independent (item, judge) units scored in both position A and position B. */
  sampleSize: number;
  /** Distinct items among those units. */
  itemCount: number;
  /** Position-tagged scores averaged into the units, counting every repeated trial. */
  observationCount: number;
  /** Position-tagged scores in (item, judge) groups missing the other position. They are excluded. */
  unpairedCount: number;
  /** Crossover order recorded on the scores used in the units. */
  orderCounts: { AB: number; BA: number; unspecified: number };
  /** One entry per (item, judge). Repeated trials are averaged before the paired difference. */
  units: PositionUnit[];
  /** Mean of the unit deltas (A minus B). Null without any complete unit. */
  meanDelta: number | null;
  /** Sample standard deviation of the unit deltas. Null with fewer than 2 units. */
  standardDeviation: number | null;
  /** 95% t-interval for the mean delta. Null unless there are 5 independent units from 5 distinct items. */
  confidenceInterval: { level: number; lower: number; upper: number } | null;
  /** True when the interval excludes 0. Null (never true) while the interval is unavailable. */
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

/**
 * Scoring is always deterministic and offline. "model_judge" only attaches metadata
 * produced by an outside judge; it is reported next to the scores, never blended into them.
 */
export type EvaluationMode = "deterministic" | "model_judge";

/** Where a score came from. Engine scores are always "deterministic_evidence". */
export type ScoreProvenance = "deterministic_evidence" | "model_judge";

export interface ModelJudgeMetadata {
  provider: string;
  model: string;
  promptVersion?: string;
  /** The judge's own 0 to 100 score. Advisory only. */
  score?: number;
  rationale?: string;
}

export interface ModelJudgeRecord extends ModelJudgeMetadata {
  provenance: "model_judge";
  /** Always false: judge metadata never changes a deterministic score. */
  affectsScore: false;
}

export interface ScoreProvenanceMap {
  claimVerificationScore: ScoreProvenance;
  rubricScore: ScoreProvenance;
  overallQualityScore: ScoreProvenance;
}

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
  /** Always "deterministic_evidence": criterion scores come from the offline evidence engine. */
  provenance: ScoreProvenance;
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
  evaluationMode?: EvaluationMode;
  scoreProvenance?: ScoreProvenanceMap;
  modelJudge?: ModelJudgeRecord;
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
