export type RubricScale = "1-5" | "1-10" | "pass_fail";

export type RubricScore = number | "pass" | "fail";

export interface RubricCriterion {
  id: string;
  name: string;
  description: string;
  weight: number;
  scoringGuidance?: string[];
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

export interface ClaimAssessment {
  claimId: string;
  claim: string;
  verdict: ClaimVerdict;
  /** Fraction of claim terms found in the matched passage (lexical overlap, not a probability). */
  matchScore?: number;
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

export interface CriterionEvaluation {
  criterionId: string;
  score: RubricScore;
  rationale: string;
}

export interface ModelEvaluation {
  modelId: string;
  overallScore: RubricScore;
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
