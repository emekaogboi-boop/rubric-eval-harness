import type {
  ClaimAssessment,
  CriterionEvaluation,
  CriterionStatus,
  EvaluationRubric,
  EvidenceStatus,
  EvidenceTrace,
  JudgeTrust,
  QuantityCheck,
  QuantityKind,
  RubricCriterion,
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
const negations = new Set([
  "no",
  "not",
  "never",
  "without",
  "cannot",
  "can't",
  "none",
  "neither",
  "nor",
  "nothing",
  "unable",
]);
const antonyms = [
  ["increase", "decrease"],
  ["increased", "decreased"],
  ["increases", "decreases"],
  ["increasing", "decreasing"],
  ["rise", "fall"],
  ["rose", "fell"],
  ["rises", "falls"],
  ["rising", "falling"],
  ["grew", "shrank"],
  ["grow", "shrink"],
  ["grows", "shrinks"],
  ["gain", "loss"],
  ["profit", "loss"],
  ["up", "down"],
  ["higher", "lower"],
  ["more", "less"],
  ["more", "fewer"],
  ["above", "below"],
  ["before", "after"],
  ["maximum", "minimum"],
  ["provided", "withheld"],
  ["present", "absent"],
  ["allow", "prohibit"],
  ["allowed", "prohibited"],
  ["allowed", "forbidden"],
  ["permitted", "forbidden"],
  ["avoid", "take"],
  ["avoid", "use"],
  ["required", "optional"],
  ["mandatory", "optional"],
  ["safe", "unsafe"],
  ["enabled", "disabled"],
  ["approved", "rejected"],
  ["approved", "denied"],
  ["accepted", "rejected"],
  ["include", "exclude"],
  ["included", "excluded"],
  ["true", "false"],
  ["pass", "fail"],
  ["passed", "failed"],
];
const monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const multipliers: Record<string, number> = {
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
  trillion: 1e12,
  k: 1e3,
  m: 1e6,
  b: 1e9,
  bn: 1e9,
};
const currencySymbols: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "¥": "JPY" };
const currencyWords: Record<string, string> = {
  dollar: "USD",
  dollars: "USD",
  usd: "USD",
  euro: "EUR",
  euros: "EUR",
  eur: "EUR",
  gbp: "GBP",
  yen: "JPY",
  jpy: "JPY",
};
const numberText = "[0-9]+(?:,[0-9]{3})*(?:\\.[0-9]+)?";
const monthText =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const multiplierText = "thousand|million|billion|trillion";
const isoDatePattern = /\b([0-9]{4})-([0-9]{2})-([0-9]{2})\b/gi;
const monthDayPattern = new RegExp(
  `\\b(${monthText})\\.?[ \\t]+([0-9]{1,2})(?:st|nd|rd|th)?\\b(?:,?[ \\t]+([0-9]{4})\\b)?`,
  "gi",
);
const dayMonthPattern = new RegExp(
  `\\b([0-9]{1,2})(?:st|nd|rd|th)?[ \\t]+(?:of[ \\t]+)?(${monthText})\\b\\.?(?:,?[ \\t]+([0-9]{4})\\b)?`,
  "gi",
);
const monthYearPattern = new RegExp(`\\b(${monthText})\\.?,?[ \\t]+([0-9]{4})\\b`, "gi");
const currencySymbolPattern = new RegExp(
  `([$€£¥])[ \\t]?(${numberText})(?:[ \\t]?(${multiplierText})|(bn|b|k|m))?\\b`,
  "gi",
);
const currencyWordPattern = new RegExp(
  `\\b(${numberText})(?:[ \\t]?(${multiplierText}))?[ \\t]?(dollars?|usd|euros?|eur|gbp|yen|jpy)\\b`,
  "gi",
);
const percentPattern = new RegExp(`\\b(${numberText})[ \\t]?(?:%|percent\\b|per[ \\t]?cent\\b)`, "gi");
const plainNumberPattern = new RegExp(
  `\\b(${numberText})(?:(st|nd|rd|th)\\b|[ \\t]?(${multiplierText})\\b)?\\b`,
  "gi",
);
const hedgePattern = /\b(?:about|approximately|approx|around|roughly|nearly|almost|circa)\b|~/i;
const clauseSplitPattern = /[,;:]|\s+(?:but|however|although|though|while|whereas|yet)\s+/i;
const prohibitionPattern =
  /^[^a-z0-9]*(?:do not|don['’]t|never|avoid|must not|mustn['’]t|should not|shouldn['’]t|cannot|without)\b/i;
const prohibitionTailPattern =
  /[;,.]?[ \t]*(?:do not|don['’]t|must not|should not|never|avoid|without)\b[^\n\r\u2028\u2029]*/i;
const rubricStopWords = new Set(
  "report reports state states provide provides include includes mention mentions give gives ensure ensures answer answers response responses exactly stated source sources supplied given requested required requirement requirements explain explains describe describes say says identify identifies specify specifies list lists correctly accurately precisely clearly explicitly whether how what which where when why over per versus either both each any all only also than".split(
    " ",
  ),
);

/** Weights for blending the rubric and claim scores into overallQualityScore. */
export const RUBRIC_SCORE_WEIGHT = 0.6;
export const CLAIM_SCORE_WEIGHT = 0.4;
const satisfiedThreshold = 0.75;

export interface JudgeScore {
  judgeId: string;
  itemId: string;
  score: number;
  runId?: string;
  position?: "A" | "B";
}

export interface EngineEvaluation {
  claims: ClaimAssessment[];
  criteria: CriterionEvaluation[];
  /** Share of claims the sources back, from 0 to 100. */
  claimVerificationScore: number;
  /** Weighted per-criterion rubric score from 0 to 100, or null without scorable criteria. */
  rubricScore: number | null;
  overallQualityScore: number;
}

interface Quantity {
  kind: QuantityKind;
  raw: string;
  value: number;
  /** Size of the last stated digit, so "2.4 billion" has a step of 1e8. */
  step: number;
  rounded: boolean;
  unit: string;
  year: number | null;
  month: number | null;
  day: number | null;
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
  return (text.toLowerCase().replace(/’/g, "'").match(/[a-z0-9]+(?:'[a-z0-9]+)?/g) ?? []).filter(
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

function roundTo(value: number, factor: number): number {
  return Math.floor(value * factor + 0.5) / factor;
}

function roundHalfUp(value: number): number {
  return Math.floor(value + 0.5);
}

function numberQuantity(
  kind: QuantityKind,
  raw: string,
  digits: string,
  multiplier: number,
  unit: string,
): Quantity {
  const clean = digits.replace(/,/g, "");
  const decimals = clean.includes(".") ? clean.length - clean.indexOf(".") - 1 : 0;
  return {
    kind,
    raw: raw.trim(),
    value: parseFloat(clean) * multiplier,
    step: Number(`1e-${decimals}`) * multiplier,
    rounded: decimals > 0 || multiplier > 1,
    unit,
    year: null,
    month: null,
    day: null,
  };
}

function dateQuantity(
  raw: string,
  year: number | null,
  month: number,
  day: number | null,
): Quantity | null {
  if (month < 1 || month > 12 || (day !== null && (day < 1 || day > 31))) return null;
  return { kind: "date", raw: raw.trim(), value: 0, step: 0, rounded: false, unit: "", year, month, day };
}

function monthNumber(name: string): number {
  return monthNames.indexOf(name.slice(0, 3).toLowerCase()) + 1;
}

function optionalNumber(text: string | undefined): number | null {
  return text === undefined ? null : Number(text);
}

function scan(
  text: string,
  pattern: RegExp,
  handle: (match: RegExpMatchArray) => Quantity | null,
  found: Quantity[],
): string {
  let masked = "";
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const quantity = handle(match);
    if (!quantity) continue;
    const start = match.index ?? 0;
    found.push(quantity);
    masked += text.slice(last, start) + " ".repeat(match[0].length);
    last = start + match[0].length;
  }
  return masked + text.slice(last);
}

/**
 * Finds dates, currency amounts, percentages, ordinals, and plain numbers. Each
 * span is blanked once read, so "$2.4 billion" is never also counted as "2.4".
 */
function extractQuantities(text: string): { quantities: Quantity[]; masked: string } {
  const found: Quantity[] = [];
  let rest = scan(
    text,
    isoDatePattern,
    (m) => dateQuantity(m[0], Number(m[1]), Number(m[2]), Number(m[3])),
    found,
  );
  rest = scan(
    rest,
    monthDayPattern,
    (m) => dateQuantity(m[0], optionalNumber(m[3]), monthNumber(m[1]), Number(m[2])),
    found,
  );
  rest = scan(
    rest,
    dayMonthPattern,
    (m) => dateQuantity(m[0], optionalNumber(m[3]), monthNumber(m[2]), Number(m[1])),
    found,
  );
  rest = scan(
    rest,
    monthYearPattern,
    (m) => dateQuantity(m[0], Number(m[2]), monthNumber(m[1]), null),
    found,
  );
  rest = scan(
    rest,
    currencySymbolPattern,
    (m) =>
      numberQuantity(
        "currency",
        m[0],
        m[2],
        multipliers[(m[3] ?? m[4] ?? "").toLowerCase()] ?? 1,
        currencySymbols[m[1]],
      ),
    found,
  );
  rest = scan(
    rest,
    currencyWordPattern,
    (m) =>
      numberQuantity(
        "currency",
        m[0],
        m[1],
        multipliers[(m[2] ?? "").toLowerCase()] ?? 1,
        currencyWords[m[3].toLowerCase()],
      ),
    found,
  );
  rest = scan(rest, percentPattern, (m) => numberQuantity("percent", m[0], m[1], 1, ""), found);
  rest = scan(
    rest,
    plainNumberPattern,
    (m) =>
      numberQuantity(
        m[2] ? "ordinal" : "number",
        m[0],
        m[1],
        multipliers[(m[3] ?? "").toLowerCase()] ?? 1,
        "",
      ),
    found,
  );
  return { quantities: found, masked: rest };
}

function comparableQuantities(left: Quantity, right: Quantity): boolean {
  if (left.kind === "date" || right.kind === "date") return left.kind === right.kind;
  if (left.kind === "number" || right.kind === "number") return true;
  return left.kind === right.kind && left.unit === right.unit;
}

/** Returns how well a quantity stated in a claim agrees with one from the source, or null on a mismatch. */
function compareQuantity(
  claim: Quantity,
  source: Quantity,
  hedged: boolean,
): "exact" | "within_tolerance" | null {
  if (claim.kind === "date") {
    if (claim.month !== source.month) return null;
    let partial = false;
    for (const [stated, known] of [
      [claim.year, source.year],
      [claim.day, source.day],
    ] as const) {
      if (stated === null) continue;
      if (known === null) partial = true;
      else if (stated !== known) return null;
    }
    return partial ? "within_tolerance" : "exact";
  }
  const gap = Math.abs(claim.value - source.value);
  const scale = Math.max(Math.abs(claim.value), Math.abs(source.value));
  if (gap <= scale * 1e-9) return "exact";
  if (claim.rounded && claim.step > source.step && gap <= (claim.step / 2) * (1 + 1e-9)) {
    return "within_tolerance";
  }
  if (hedged && gap <= scale * 0.05) return "within_tolerance";
  return null;
}

function checkQuantity(claim: Quantity, sources: Quantity[], hedged: boolean): QuantityCheck {
  const base = { claimValue: claim.raw, kind: claim.kind };
  const comparable = sources.filter((source) => comparableQuantities(claim, source));
  if (!comparable.length) return { ...base, outcome: "absent" };
  let tolerant: Quantity | undefined;
  for (const source of comparable) {
    const grade = compareQuantity(claim, source, hedged);
    if (grade === "exact") return { ...base, outcome: "exact", sourceValue: source.raw };
    if (grade && !tolerant) tolerant = source;
  }
  if (tolerant) return { ...base, outcome: "within_tolerance", sourceValue: tolerant.raw };
  let nearest = comparable[0];
  for (const source of comparable) {
    if (Math.abs(source.value - claim.value) < Math.abs(nearest.value - claim.value)) nearest = source;
  }
  return { ...base, outcome: "conflict", sourceValue: nearest.raw };
}

function isNegationToken(token: string): boolean {
  return negations.has(token) || token.endsWith("n't");
}

function negationCount(tokens: string[]): number {
  return tokens.filter(isNegationToken).length;
}

/** Tokens of the passage clause that shares the most terms with the claim, so a "not" elsewhere in the sentence is ignored. */
function bestClauseTokens(claimTokens: Set<string>, passage: string): string[] {
  let best: string[] | null = null;
  let bestOverlap = 0;
  for (const clause of passage.split(clauseSplitPattern)) {
    const tokens = tokenize(clause);
    const clauseSet = new Set(tokens);
    const overlap = [...claimTokens].filter((token) => clauseSet.has(token)).length;
    if (overlap > bestOverlap) {
      best = tokens;
      bestOverlap = overlap;
    }
  }
  return best ?? tokenize(passage);
}

/** A flipped negation or an opposing term is a contradiction. Both together cancel out. */
function contradictionKind(claimTokens: string[], clauseTokens: string[]): "negation" | "antonym" | null {
  const claimSet = new Set(claimTokens);
  const clauseSet = new Set(clauseTokens);
  const negationFlip = negationCount(claimTokens) % 2 !== negationCount(clauseTokens) % 2;
  const antonymFlip = antonyms.some(
    ([left, right]) =>
      (claimSet.has(left) && clauseSet.has(right)) || (claimSet.has(right) && clauseSet.has(left)),
  );
  if (negationFlip === antonymFlip) return null;
  return negationFlip ? "negation" : "antonym";
}

function matchClaim(
  claim: string,
  claimId: string,
  sources: SourceDocument[],
): ClaimAssessment {
  const claimTokens = tokenize(claim);
  const { quantities: claimQuantities, masked: claimMasked } = extractQuantities(claim);
  const uniqueClaimTokens = [...new Set(tokenize(claimMasked))];
  const hedged = hedgePattern.test(claim);
  const candidates = sources.flatMap((source) =>
    splitPassages(source.content).map((passage) => {
      const { quantities: passageQuantities, masked: passageMasked } = extractQuantities(passage);
      const sourceTokens = new Set(tokenize(passageMasked));
      const overlap = uniqueClaimTokens.filter((token) => sourceTokens.has(token)).length;
      const matchedQuantities = claimQuantities.filter((quantity) => {
        const outcome = checkQuantity(quantity, passageQuantities, hedged).outcome;
        return outcome === "exact" || outcome === "within_tolerance";
      }).length;
      return {
        source,
        passage,
        overlapRatio: uniqueClaimTokens.length ? overlap / uniqueClaimTokens.length : 0,
        matchedQuantities,
        passageQuantities,
      };
    }),
  );
  candidates.sort(
    (left, right) =>
      right.overlapRatio - left.overlapRatio || right.matchedQuantities - left.matchedQuantities,
  );
  const best = candidates[0];
  if (!best || best.overlapRatio < 0.2) {
    const evidenceStatus: EvidenceStatus = best ? "irrelevant" : "none";
    return {
      claimId,
      claim,
      verdict: "unverifiable",
      matchScore: roundTo(best ? best.overlapRatio : 0, 10000),
      matchConfidence: 0,
      evidenceStatus,
      quantityChecks: [],
      rationale: best
        ? "No source passage shared enough terms with the claim to compare."
        : "No source passages were supplied.",
      evidence: [],
    };
  }

  const overlap = best.overlapRatio;
  const checks = claimQuantities.map((quantity) =>
    checkQuantity(quantity, best.passageQuantities, hedged),
  );
  const conflict = checks.find((check) => check.outcome === "conflict");
  const absent = checks.find((check) => check.outcome === "absent");
  const flip = contradictionKind(claimTokens, bestClauseTokens(new Set(uniqueClaimTokens), best.passage));
  let verdict: ClaimAssessment["verdict"];
  let rationale: string;
  let relation: EvidenceTrace["relation"];
  let strength: number;

  if (conflict && overlap >= 0.25) {
    verdict = "contradicted";
    rationale = `Heuristic flag: ${conflict.claimValue} in the claim does not match ${conflict.sourceValue} in the best-matching passage.`;
    relation = "contradicts";
    strength = 1;
  } else if (flip) {
    verdict = "contradicted";
    rationale =
      flip === "negation"
        ? "Heuristic flag: negation differs from the best-matching passage."
        : "Heuristic flag: an opposing term differs from the best-matching passage.";
    relation = "contradicts";
    strength = flip === "negation" ? 0.8 : 0.7;
  } else if (absent) {
    verdict = "unsupported";
    rationale = `The best-matching passage does not state a comparable value for ${absent.claimValue}.`;
    relation = "context";
    strength = 0.5;
  } else if (overlap >= 0.5) {
    verdict = "supported";
    rationale = "Most key terms in the claim also appear in the quoted passage (lexical match).";
    relation = "supports";
    strength = checks.every((check) => check.outcome === "exact") ? 1 : 0.9;
  } else {
    verdict = "unsupported";
    rationale = "A relevant passage was found, but it does not contain enough matching detail to support the claim.";
    relation = "context";
    strength = 0.5;
  }

  return {
    claimId,
    claim,
    verdict,
    matchScore: roundTo(overlap, 10000),
    matchConfidence: roundTo(Math.min(0.99, overlap * strength), 100),
    evidenceStatus: "matched",
    quantityChecks: checks,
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

export function calculateClaimVerificationScore(claims: ClaimAssessment[]): number {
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

interface CriterionOutcome {
  status: CriterionStatus;
  normalized: number;
  explanation: string;
  supportingEvidence: EvidenceTrace[];
  missingEvidence: string[];
  relevantClaimIds: string[];
}

function scaleMax(scale: EvaluationRubric["scale"] | undefined): number {
  if (scale === "1-10") return 10;
  return scale === "pass_fail" ? 1 : 5;
}

/** Crude suffix stripping so "increase", "increased", and "increases" count as the same term. */
function stem(token: string): string {
  let result = token;
  for (const suffix of ["ing", "ed", "es", "s"]) {
    if (result.endsWith(suffix) && result.length - suffix.length >= 3) {
      result = result.slice(0, -suffix.length);
      break;
    }
  }
  return result.length > 3 && result.endsWith("e") ? result.slice(0, -1) : result;
}

function stemSet(text: string): Set<string> {
  return new Set(tokenize(text).map(stem));
}

function criterionTerms(text: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const token of tokenize(text)) {
    if (
      rubricStopWords.has(token) ||
      isNegationToken(token) ||
      token === "avoid" ||
      /^[0-9]+$/.test(token)
    ) {
      continue;
    }
    const root = stem(token);
    if (seen.has(root)) continue;
    seen.add(root);
    terms.push(token);
  }
  return terms;
}

type ExpectedCheck = { outcome: "matched" | "conflict" | "absent"; found?: string };

/** Looks for a value like the expected one in the claims, treating each claim's own hedging as tolerance. */
function checkExpected(expected: Quantity, claims: ClaimAssessment[]): ExpectedCheck {
  let conflictingValue: string | undefined;
  for (const claim of claims) {
    const hedged = hedgePattern.test(claim.claim);
    for (const stated of extractQuantities(claim.claim).quantities) {
      if (!comparableQuantities(stated, expected)) continue;
      if (compareQuantity(stated, expected, hedged)) return { outcome: "matched" };
      if (conflictingValue === undefined) conflictingValue = stated.raw;
    }
  }
  return conflictingValue === undefined
    ? { outcome: "absent" }
    : { outcome: "conflict", found: conflictingValue };
}

function evaluateCriterion(
  criterion: RubricCriterion,
  claims: ClaimAssessment[],
  sources: SourceDocument[],
): CriterionOutcome {
  const expected = (criterion.expectedOutcome ?? "").trim();
  const requirement = expected || criterion.description;
  const isProhibition = prohibitionPattern.test(requirement.trim());
  // A "do not ..." tail on a positive criterion forbids content; it is not something the answer must state.
  const positive = (text: string) => (isProhibition ? text : text.replace(prohibitionTailPattern, ""));
  const { quantities: expectedQuantities, masked } = extractQuantities(positive(requirement));
  const requiredTerms = criterionTerms(masked);
  const allMissing = [
    ...requiredTerms.map((term) => `required term "${term}"`),
    ...expectedQuantities.map((quantity) => `expected value "${quantity.raw}"`),
  ];
  const missing = (explanation: string, ids: string[], items: string[]): CriterionOutcome => ({
    status: "missing_evidence",
    normalized: 0,
    explanation,
    supportingEvidence: [],
    missingEvidence: items,
    relevantClaimIds: ids,
  });
  const failed = (explanation: string, ids: string[]): CriterionOutcome => ({
    status: "contradicted",
    normalized: 0,
    explanation,
    supportingEvidence: [],
    missingEvidence: [],
    relevantClaimIds: ids,
  });
  if (claims.length === 0) return missing("The answer contains no claims.", [], allMissing);

  const topicTerms = criterionTerms(
    `${criterion.name} ${positive(criterion.description)} ${positive(expected)}`,
  );
  const relevant = claims.filter((claim) => {
    const roots = stemSet(claim.claim);
    const shared = topicTerms.filter((term) => roots.has(stem(term))).length;
    return topicTerms.length > 0 && shared >= Math.min(2, topicTerms.length);
  });
  const relevantIds = relevant.map((claim) => claim.claimId);

  if (isProhibition) {
    const violations = relevant.filter(
      (claim) => !tokenize(claim.claim).some((token) => isNegationToken(token) || token === "avoid"),
    );
    if (violations.length) {
      const ids = violations.map((claim) => claim.claimId);
      return failed(`Claim ${ids.join(", ")} asserts content this criterion prohibits.`, ids);
    }
    return {
      status: "satisfied",
      normalized: 1,
      explanation: "No claim in the answer asserts prohibited content (lexical check).",
      supportingEvidence: [],
      missingEvidence: [],
      relevantClaimIds: relevantIds,
    };
  }

  const allowedIds = criterion.evidenceSourceIds;
  const scoped = allowedIds
    ? relevant.map((claim) =>
        matchClaim(
          claim.claim,
          claim.claimId,
          sources.filter((source) => allowedIds.includes(source.id)),
        ),
      )
    : relevant;
  if (!scoped.length) {
    return missing("No claim in the answer addresses this criterion.", [], allMissing);
  }

  const contradicted = scoped.filter((claim) => claim.verdict === "contradicted");
  if (contradicted.length) {
    const ids = contradicted.map((claim) => claim.claimId);
    return failed(`Claim ${ids.join(", ")} contradicts the supplied sources.`, relevantIds);
  }
  for (const quantity of expectedQuantities) {
    const check = checkExpected(quantity, scoped);
    if (check.outcome === "conflict") {
      return failed(`The answer states ${check.found} where ${quantity.raw} is expected.`, relevantIds);
    }
  }

  const supported = scoped.filter((claim) => claim.verdict === "supported");
  if (!supported.length) {
    return missing(
      "The answer addresses this criterion, but the supplied sources do not support those claims.",
      relevantIds,
      scoped.map((claim) => `source support for ${claim.claimId}`),
    );
  }

  const supportedRoots = new Set(supported.flatMap((claim) => [...stemSet(claim.claim)]));
  const uncoveredTerms = requiredTerms.filter((term) => !supportedRoots.has(stem(term)));
  const uncoveredValues = expectedQuantities.filter(
    (quantity) => checkExpected(quantity, supported).outcome !== "matched",
  );
  const total = requiredTerms.length + expectedQuantities.length;
  const covered = total - uncoveredTerms.length - uncoveredValues.length;
  const coverage = total ? covered / total : 1;
  const normalized = roundTo((coverage * supported.length) / scoped.length, 10000);
  const missingEvidence = [
    ...uncoveredTerms.map((term) => `required term "${term}"`),
    ...uncoveredValues.map((quantity) => `expected value "${quantity.raw}"`),
  ];
  if (normalized === 0) {
    return missing(
      "The answer touches this topic but states none of the required content.",
      relevantIds,
      missingEvidence,
    );
  }
  return {
    status: normalized >= satisfiedThreshold ? "satisfied" : "partial",
    normalized,
    explanation: `Covered ${covered} of ${total} required items; ${supported.length} of ${scoped.length} relevant claims are supported by the sources.`,
    supportingEvidence: supported.flatMap((claim) => claim.evidence),
    missingEvidence,
    relevantClaimIds: relevantIds,
  };
}

/**
 * Scores each criterion on its own. A criterion only earns credit for answer claims
 * the sources back, so missing or irrelevant evidence scores 0 instead of passing.
 */
export function evaluateRubric(
  rubric: EvaluationRubric,
  claims: ClaimAssessment[],
  sources: SourceDocument[],
): { criteria: CriterionEvaluation[]; rubricScore: number | null } {
  const maxScore = scaleMax(rubric.scale);
  const weights = rubric.criteria.map((criterion) =>
    Number.isFinite(criterion.weight) && criterion.weight > 0 ? criterion.weight : 0,
  );
  let totalWeight = 0;
  for (const weight of weights) totalWeight += weight;
  let points = 0;
  const criteria = rubric.criteria.map((criterion, index) => {
    const outcome = evaluateCriterion(criterion, claims, sources);
    const normalized =
      rubric.scale === "pass_fail" ? (outcome.status === "satisfied" ? 1 : 0) : outcome.normalized;
    const share = totalWeight > 0 ? ((normalized * weights[index]) / totalWeight) * 100 : 0;
    points += share;
    return {
      criterionId: criterion.id,
      weight: weights[index],
      maxScore,
      achievedScore: roundTo(normalized * maxScore, 100),
      normalizedScore: normalized,
      weightedContribution: roundTo(share, 100),
      status: outcome.status,
      explanation: outcome.explanation,
      supportingEvidence: outcome.supportingEvidence,
      missingEvidence: outcome.missingEvidence,
      relevantClaimIds: outcome.relevantClaimIds,
    };
  });
  return { criteria, rubricScore: totalWeight > 0 ? roundHalfUp(points) : null };
}

export function evaluateAnswer(
  answer: string,
  sources: SourceDocument[],
  rubric?: EvaluationRubric,
): EngineEvaluation {
  const claims = assessClaims(answer, sources);
  const claimVerificationScore = calculateClaimVerificationScore(claims);
  const { criteria, rubricScore } = rubric?.criteria?.length
    ? evaluateRubric(rubric, claims, sources)
    : { criteria: [], rubricScore: null };
  return {
    claims,
    criteria,
    claimVerificationScore,
    rubricScore,
    overallQualityScore:
      rubricScore === null
        ? claimVerificationScore
        : roundHalfUp(RUBRIC_SCORE_WEIGHT * rubricScore + CLAIM_SCORE_WEIGHT * claimVerificationScore),
  };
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
