import type {
  ClaimAssessment,
  EvaluationRubric,
  EvidenceTrace,
  JudgeTrust,
  RubricDoctorReport,
  RubricDoctorWarning,
  SourceDocument,
} from "./types";

const vagueTerms = [
  "good",
  "clear",
  "accurate",
  "appropriate",
  "nice",
  "proper",
  "effective",
  "high quality",
];
const negativeConstraintPattern =
  /\b(?:do not|don't|must not|should not|never|avoid|without|mustn't|cannot|can't)\b/i;
const stopWords = new Set(
  "a an and are as at be been being by can could did do does for from had has have he her him his i if in into is it its may might must of on or our should that the their them then there these they this those to was we were will with would you your".split(
    " ",
  ),
);
const negations = new Set(["no", "not", "never", "without", "cannot", "can't"]);
const antonyms = [
  ["increase", "decrease"],
  ["increased", "decreased"],
  ["rise", "fall"],
  ["rose", "fell"],
  ["up", "down"],
  ["higher", "lower"],
  ["provided", "withheld"],
  ["present", "absent"],
  ["allow", "prohibit"],
  ["allowed", "prohibited"],
  ["pass", "fail"],
  ["passed", "failed"],
];

export interface JudgeScore {
  judgeId: string;
  itemId: string;
  score: number;
  runId?: string;
  position?: "A" | "B";
}

export interface EngineEvaluation {
  claims: ClaimAssessment[];
  qualityScore: number;
}

function warning(
  id: string,
  code: RubricDoctorWarning["code"],
  severity: RubricDoctorWarning["severity"],
  message: string,
  criterionIds: string[],
  suggestedFix: string,
  matchedText?: string,
): RubricDoctorWarning {
  return {
    id,
    code,
    severity,
    message,
    criterionIds,
    suggestedFix,
    ...(matchedText ? { matchedText } : {}),
  };
}

function rewriteDescription(description: string): string {
  let improved = description;
  const replacements: Array<[RegExp, string]> = [
    [/\bgood\b/gi, "meets the stated requirement"],
    [/\bclear\b/gi, "states the required information directly"],
    [/\baccurate\b/gi, "matches the supplied facts and values"],
    [/\bappropriate\b/gi, "follows the stated policy or requirement"],
    [/\bnice\b/gi, "meets the stated requirement"],
    [/\bproper\b/gi, "follows the stated procedure"],
    [/\beffective\b/gi, "achieves the stated outcome"],
    [/\bhigh quality\b/gi, "meets the stated requirements"],
  ];
  for (const [pattern, replacement] of replacements) {
    improved = improved.replace(pattern, replacement);
  }
  if (!negativeConstraintPattern.test(improved)) {
    improved = `${improved.trim().replace(/[. ]+$/, "")}; do not add unsupported claims or contradict the supplied requirements.`;
  }
  return improved;
}

export function lintRubric(rubric: EvaluationRubric): RubricDoctorReport {
  const warnings: RubricDoctorWarning[] = [];
  const rewrites: RubricDoctorReport["rewrites"] = [];
  const seenIds = new Set<string>();
  const invalidWeightIds: string[] = [];
  let totalWeight = 0;

  for (const criterion of rubric.criteria) {
    if (seenIds.has(criterion.id)) {
      invalidWeightIds.push(criterion.id);
    }
    seenIds.add(criterion.id);
    if (!Number.isFinite(criterion.weight) || criterion.weight <= 0) {
      invalidWeightIds.push(criterion.id);
    } else {
      totalWeight += criterion.weight;
    }

    const text = `${criterion.name} ${criterion.description} ${(criterion.scoringGuidance ?? []).join(" ")}`;
    const matched = vagueTerms.filter((term) =>
      new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text),
    );
    if (matched.length) {
      const improved = rewriteDescription(criterion.description);
      warnings.push(
        warning(
          `vague-${criterion.id}`,
          "vague_language",
          "high",
          `Criterion "${criterion.name}" uses subjective wording: ${matched.join(", ")}.`,
          [criterion.id],
          "Replace subjective terms with an observable action, value, or test result.",
          matched.join(", "),
        ),
      );
      rewrites.push({
        criterionId: criterion.id,
        original: criterion.description,
        improved,
        reason: "The rewrite replaces vague language with observable requirements and an explicit constraint.",
      });
    }

    if (!negativeConstraintPattern.test(text)) {
      warnings.push(
        warning(
          `negative-${criterion.id}`,
          "missing_negative_constraint",
          "medium",
          `Criterion "${criterion.name}" does not state what the response must avoid.`,
          [criterion.id],
          "Add a relevant prohibition, such as not inventing facts or contradicting the source.",
        ),
      );
      if (!matched.length) {
        rewrites.push({
          criterionId: criterion.id,
          original: criterion.description,
          improved: rewriteDescription(criterion.description),
          reason: "The rewrite adds a relevant negative constraint.",
        });
      }
    }
  }

  const declaredWeight = rubric.totalWeight ?? undefined;
  if (
    invalidWeightIds.length ||
    (declaredWeight !== undefined && Math.abs(totalWeight - declaredWeight) > 1e-9)
  ) {
    const ids = [...new Set(invalidWeightIds)];
    warnings.push(
      warning(
        "weight-mismatch",
        "weight_mismatch",
        "high",
        declaredWeight === undefined
          ? "Criterion weights must be unique, finite, positive values."
          : `Criterion weights total ${totalWeight}, but the rubric declares ${declaredWeight}.`,
        ids,
        declaredWeight === undefined
          ? "Give every criterion a unique ID and a finite positive weight."
          : `Adjust the criterion weights so they sum to ${declaredWeight}.`,
      ),
    );
  }

  return { warnings, rewrites };
}

function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+(?:['’][a-z0-9]+)?/g) ?? []).filter(
    (token) => !stopWords.has(token),
  );
}

function splitPassages(content: string): string[] {
  return (content.match(/[^\n]+?(?:[.!?](?=\s|$)|(?=\n|$))/g) ?? [])
    .map((passage) => passage.trim())
    .filter(Boolean);
}

function splitClaims(answer: string): string[] {
  return answer
    .split(/\n+|(?<=[.!?])\s+/)
    .map((claim) => claim.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter((claim) => claim.length > 0);
}

function numericTokens(text: string): string[] {
  return text.toLowerCase().match(/\b\d+(?:[,.]\d+)*(?:%|st|nd|rd|th)?\b/g) ?? [];
}

function hasContradiction(claim: string, passage: string): boolean {
  const claimTokens = new Set(tokenize(claim));
  const passageTokens = new Set(tokenize(passage));
  const claimNegated = [...claimTokens].some((token) => negations.has(token));
  const passageNegated = [...passageTokens].some((token) => negations.has(token));
  if (claimNegated !== passageNegated) return true;
  return antonyms.some(([left, right]) =>
    (claimTokens.has(left) && passageTokens.has(right)) ||
    (claimTokens.has(right) && passageTokens.has(left)),
  );
}

function matchClaim(
  claim: string,
  claimId: string,
  sources: SourceDocument[],
): ClaimAssessment {
  const claimTokens = tokenize(claim);
  const uniqueClaimTokens = [...new Set(claimTokens)];
  const candidates = sources.flatMap((source) =>
    splitPassages(source.content).map((passage) => {
      const sourceTokens = new Set(tokenize(passage));
      const overlap = uniqueClaimTokens.filter((token) => sourceTokens.has(token)).length;
      return {
        source,
        passage,
        overlapRatio: uniqueClaimTokens.length ? overlap / uniqueClaimTokens.length : 0,
        overlap,
      };
    }),
  );
  candidates.sort((left, right) => right.overlapRatio - left.overlapRatio);
  const best = candidates[0];
  if (!best || best.overlapRatio < 0.2) {
    return {
      claimId,
      claim,
      verdict: "unverifiable",
      rationale: "No sufficiently relevant source passage was found.",
      evidence: [],
    };
  }

  const claimNumbers = numericTokens(claim);
  const passageNumbers = numericTokens(best.passage);
  const numericConflict =
    claimNumbers.length > 0 &&
    best.overlapRatio >= 0.25 &&
    claimNumbers.some((number) => !passageNumbers.includes(number));
  const contradiction = hasContradiction(claim, best.passage);
  let verdict: ClaimAssessment["verdict"];
  let rationale: string;
  let relation: EvidenceTrace["relation"];

  if (numericConflict || contradiction) {
    verdict = "contradicted";
    rationale = numericConflict
      ? "Heuristic flag: a number in the claim does not appear in the best-matching passage."
      : "Heuristic flag: negation or an opposing term differs from the best-matching passage.";
    relation = "contradicts";
  } else if (best.overlapRatio >= 0.5) {
    verdict = "supported";
    rationale = "Most key terms in the claim also appear in the quoted passage (lexical match).";
    relation = "supports";
  } else {
    verdict = "unsupported";
    rationale = "A relevant passage was found, but it does not contain enough matching detail to support the claim.";
    relation = "context";
  }

  return {
    claimId,
    claim,
    verdict,
    matchScore: Math.min(0.99, Math.max(0.5, best.overlapRatio)),
    rationale,
    evidence: [
      {
        sourceId: best.source.id,
        sourceTitle: best.source.title,
        ...(best.source.locator ? { locator: best.source.locator } : {}),
        quotedPassage: best.passage,
        relation,
      },
    ],
  };
}

export function assessClaims(answer: string, sources: SourceDocument[]): ClaimAssessment[] {
  return splitClaims(answer).map((claim, index) => matchClaim(claim, `claim-${index + 1}`, sources));
}

export function calculateQualityScore(claims: ClaimAssessment[]): number {
  if (claims.length === 0) return 0;
  const value = {
    supported: 1,
    unsupported: 0.25,
    contradicted: 0,
    unverifiable: 0.5,
  } as const;
  return Math.round(
    (claims.reduce((sum, claim) => sum + value[claim.verdict], 0) / claims.length) * 100,
  );
}

export function evaluateAnswer(answer: string, sources: SourceDocument[]): EngineEvaluation {
  const claims = assessClaims(answer, sources);
  return { claims, qualityScore: calculateQualityScore(claims) };
}

export function analyzeJudgeTrust(scores: JudgeScore[]): JudgeTrust {
  if (!scores.length) throw new Error("At least one judge score is required.");
  if (scores.some((entry) => !Number.isFinite(entry.score))) {
    throw new Error("Judge scores must be finite numbers.");
  }

  const byItem = new Map<string, JudgeScore[]>();
  for (const entry of scores) {
    const values = byItem.get(entry.itemId) ?? [];
    values.push(entry);
    byItem.set(entry.itemId, values);
  }
  let agreements = 0;
  let comparisons = 0;
  let disagreementCount = 0;
  for (const entries of byItem.values()) {
    for (let left = 0; left < entries.length; left += 1) {
      for (let right = left + 1; right < entries.length; right += 1) {
        comparisons += 1;
        if (entries[left].score === entries[right].score) agreements += 1;
        else disagreementCount += 1;
      }
    }
  }

  const itemVariances = [...byItem.values()].map((entries) => {
    const mean = entries.reduce((sum, entry) => sum + entry.score, 0) / entries.length;
    return entries.reduce((sum, entry) => sum + (entry.score - mean) ** 2, 0) / entries.length;
  });
  const scoreVariance =
    itemVariances.length > 0
      ? itemVariances.reduce((sum, variance) => sum + variance, 0) / itemVariances.length
      : 0;
  const positionA = scores.filter((entry) => entry.position === "A");
  const positionB = scores.filter((entry) => entry.position === "B");
  const mean = (entries: JudgeScore[]) =>
    entries.length ? entries.reduce((sum, entry) => sum + entry.score, 0) / entries.length : null;
  const aMean = mean(positionA);
  const bMean = mean(positionB);
  const positionScoreDelta = aMean !== null && bMean !== null ? aMean - bMean : 0;

  return {
    agreementScore: comparisons ? Math.round((agreements / comparisons) * 100) : 100,
    metric: "percent_agreement",
    sampleCount: byItem.size,
    runCount: new Set(scores.map((entry) => entry.runId ?? "default")).size,
    judgeIds: [...new Set(scores.map((entry) => entry.judgeId))],
    disagreementCount,
    calculatedAt: new Date().toISOString(),
    scoreVariance,
    positionBiasDetected: aMean !== null && bMean !== null && Math.abs(positionScoreDelta) > 5,
    positionScoreDelta,
  };
}
