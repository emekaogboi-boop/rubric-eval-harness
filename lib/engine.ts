import type {
  ClaimAssessment,
  CriterionEvaluation,
  CriterionStatus,
  EvaluationMode,
  EvaluationRubric,
  EvidenceStatus,
  EvidenceTrace,
  JudgeTrust,
  ModelJudgeMetadata,
  ModelJudgeRecord,
  QuantityCheck,
  QuantityKind,
  RubricCriterion,
  RubricDoctorReport,
  RubricDoctorWarning,
  ScoreProvenance,
  ScoreProvenanceMap,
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

const DETERMINISTIC_PROVENANCE: ScoreProvenance = "deterministic_evidence";
const EVALUATION_MODES: readonly EvaluationMode[] = ["deterministic", "model_judge"];

export interface EvaluationOptions {
  /** Defaults to "deterministic". Scores never depend on the mode. */
  mode?: EvaluationMode;
  /** Required with mode "model_judge" and rejected otherwise. Reported beside the scores, never blended in. */
  modelJudge?: ModelJudgeMetadata | null;
}

export interface JudgeScore {
  judgeId: string;
  itemId: string;
  score: number;
  runId?: string;
  position?: "A" | "B";
  /** Names one repeated trial. Lets the same judge score the same item and position more than once. */
  trialId?: string;
  /** Which position was shown first in this trial's crossover. Requires `position`. */
  order?: "AB" | "BA";
}

export interface EngineEvaluation {
  claims: ClaimAssessment[];
  criteria: CriterionEvaluation[];
  /** Share of claims the sources back, from 0 to 100. */
  claimVerificationScore: number;
  /** Weighted per-criterion rubric score from 0 to 100, or null without scorable criteria. */
  rubricScore: number | null;
  overallQualityScore: number;
  evaluationMode: EvaluationMode;
  /** Labels where each score came from. Every engine score is deterministic and offline. */
  scoreProvenance: ScoreProvenanceMap;
  /** Present only in "model_judge" mode. Advisory metadata that no score uses. */
  modelJudge?: ModelJudgeRecord;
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

/** A "do not ..." clause built from what this criterion actually asks for. */
function negativeConstraintClause(criterion: RubricCriterion): string {
  const expected = typeof criterion.expectedOutcome === "string" ? criterion.expectedOutcome : "";
  const text = [criterion.name ?? "", criterion.description ?? "", expected].join(" ");
  const { quantities, masked } = extractQuantities(text);
  const values = [...new Set(quantities.map((quantity) => quantity.raw))].slice(0, 3);
  const vagueWords = new Set(vagueTerms.filter((term) => !term.includes(" ")));
  const terms = criterionTerms(masked)
    .filter((term) => !vagueWords.has(term))
    .slice(0, 3);
  const allowed = Array.isArray(criterion.evidenceSourceIds)
    ? criterion.evidenceSourceIds.filter((id) => typeof id === "string")
    : [];
  const scope = allowed.length ? `sources ${allowed.join(", ")}` : "the supplied sources";
  if (values.length) return `do not change or contradict ${values.join(", ")} as stated in ${scope}`;
  if (terms.length) {
    return `do not make claims about ${terms.map((term) => `"${term}"`).join(", ")} that ${scope} do not support`;
  }
  return "do not add unsupported claims or contradict the supplied requirements";
}

function rewriteDescription(criterion: RubricCriterion): string {
  let improved = criterion.description ?? "";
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
    improved = `${improved.trim().replace(/[. ]+$/, "")}; ${negativeConstraintClause(criterion)}.`;
  }
  return improved;
}

export function lintRubric(rubric: EvaluationRubric): RubricDoctorReport {
  const warnings: RubricDoctorWarning[] = [];
  const rewrites: RubricDoctorReport["rewrites"] = [];
  const idCounts = new Map<string, number>();
  let invalidWeightIds: string[] = [];
  let totalWeight = 0;

  for (const criterion of rubric.criteria) {
    const criterionId = criterion.id == null ? "" : String(criterion.id);
    idCounts.set(criterionId, (idCounts.get(criterionId) ?? 0) + 1);
    if (!Number.isFinite(criterion.weight) || criterion.weight <= 0) {
      invalidWeightIds.push(criterionId);
    } else {
      totalWeight += criterion.weight;
    }

    const text = `${criterion.name} ${criterion.description} ${(criterion.scoringGuidance ?? []).join(" ")}`;
    const matched = vagueTerms.filter((term) =>
      new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text),
    );
    if (matched.length) {
      const improved = rewriteDescription(criterion);
      warnings.push(
        warning(
          `vague-${criterionId}`,
          "vague_language",
          "high",
          `Criterion "${criterion.name}" uses subjective wording: ${matched.join(", ")}.`,
          [criterionId],
          "Replace subjective terms with an observable action, value, or test result.",
          matched.join(", "),
        ),
      );
      rewrites.push({
        criterionId,
        original: criterion.description,
        improved,
        reason: "The rewrite replaces vague language with observable requirements and an explicit constraint.",
      });
    }

    if (!negativeConstraintPattern.test(text)) {
      const clause = negativeConstraintClause(criterion);
      warnings.push(
        warning(
          `negative-${criterionId}`,
          "missing_negative_constraint",
          "medium",
          `Criterion "${criterion.name}" does not state what the response must avoid.`,
          [criterionId],
          `Add a prohibition tied to this criterion, for example: ${clause}.`,
        ),
      );
      if (!matched.length) {
        rewrites.push({
          criterionId,
          original: criterion.description,
          improved: rewriteDescription(criterion),
          reason: `The rewrite adds a negative constraint drawn from this criterion: ${clause}.`,
        });
      }
    }
  }

  for (const [duplicateId, count] of idCounts) {
    if (count > 1) {
      warnings.push(
        warning(
          `duplicate-id-${duplicateId}`,
          "duplicate_criterion_id",
          "high",
          `Criterion ID "${duplicateId}" is used by ${count} criteria, so their scores cannot be told apart.`,
          [duplicateId],
          `Give each criterion that uses the ID "${duplicateId}" its own unique ID.`,
        ),
      );
    }
  }

  const declaredWeight = rubric.totalWeight ?? undefined;
  const mismatched = declaredWeight !== undefined && Math.abs(totalWeight - declaredWeight) > 1e-9;
  if (invalidWeightIds.length || mismatched) {
    invalidWeightIds = [...new Set(invalidWeightIds)];
    const messages: string[] = [];
    const fixes: string[] = [];
    if (invalidWeightIds.length) {
      const listed = invalidWeightIds.map((id) => `"${id}"`).join(", ");
      messages.push(`Criteria with a missing, non-finite, or non-positive weight: ${listed}.`);
      fixes.push("Give every listed criterion a finite positive weight.");
    }
    if (mismatched) {
      messages.push(`Criterion weights total ${totalWeight}, but the rubric declares ${declaredWeight}.`);
      fixes.push(`Adjust the criterion weights so they sum to ${declaredWeight}.`);
    }
    warnings.push(
      warning("weight-mismatch", "weight_mismatch", "high", messages.join(" "), invalidWeightIds, fixes.join(" ")),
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

// Preserve short entity labels that ordinary tokenization drops (e.g. "Plan A").
function entityKey(text: string) {
  return text.toLowerCase().match(/\b(?:room|plan|team|group|model|site|route|product|class|option|phase|unit) [a-z]\b/)?.[0];
}

function extraDetail(claim: string, passage: string) {
  const clean = (s:string) => s.toLowerCase().trim().replace(/[.!?]+$/, "");
  const a=clean(claim), b=clean(passage);
  if (b.length >= 10 && a.startsWith(b+" ") && !/^(?:and|or|but)$/.test(a.slice(b.length+1))) return true;
  const reason=a.match(/\b(?:because of|because|due to|caused by|thanks to|attributed to|as a result of)\s+(.+)/);
  return !!reason && !b.includes(reason[0]);
}

// Only align by position when every nonnumeric token is identical.
function numericFrame(text:string) {
  return text.toLowerCase().replace(/[.!?]+$/, "").replace(/\d+(?:[.,]\d+)*/g,"#");
}

function temperature(text:string) {
  const m=text.match(/(?:^|\s)((minus |negative |positive |plus |[+-])?(\d{1,4})\s*(?:degrees?\s+|°\s*)(celsius|fahrenheit|c|f)\b)/i);
  if(m) return {raw:m[1],unit:m[4][0].toLowerCase(),value:Number(m[3])*(/^(minus|negative|-)/i.test(m[2]??"")?-1:1)};
}

function mass(text:string) {
  const matches=[...text.matchAll(/(?<![\w.,+-])(\d{1,9})\s*(kilograms?|kg|grams?|g|milligrams?|mg)\b/gi)];
  if(matches.length!==1 || /\/| per /i.test(text)) return;
  const m=matches[0];
  const scale=/^k/i.test(m[2])?1000000:/^m/i.test(m[2])?1:1000;
  return {raw:m[0], value:Number(m[1])*scale};
}

function matchClaim(
  claim: string,
  claimId: string,
  sources: SourceDocument[],
): ClaimAssessment {
  const entity = entityKey(claim);
  const claimTokens = tokenize(claim);
  const { quantities: claimQuantities, masked: claimMasked } = extractQuantities(claim);
  const uniqueClaimTokens = [...new Set(tokenize(claimMasked))];
  const hedged = hedgePattern.test(claim);
  const candidates = sources.flatMap((source) =>
    splitPassages(source.content).filter(p => !entity || !entityKey(p) || entityKey(p)===entity).map((passage) => {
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
  const aligned = claimQuantities.length>1 && claimQuantities.length===best.passageQuantities.length &&
    (numericFrame(claim)===numericFrame(best.passage) || (claimQuantities.every(q=>q.kind==="date") && claimMasked.toLowerCase()===extractQuantities(best.passage).masked.toLowerCase()));
  const checks = claimQuantities.map((quantity,i) =>
    checkQuantity(quantity, aligned?[best.passageQuantities[i]]:best.passageQuantities, hedged),
  );
  if(checks.length===1 && checks[0].kind==="number" && best.passageQuantities.length===1){
    const x=temperature(claim),y=temperature(best.passage);
    if(x && y && x.unit===y.unit) checks[0]={kind:"number",claimValue:x.raw,sourceValue:y.raw,outcome:x.value===y.value?"exact":"conflict"};
    const a=mass(claim), b=mass(best.passage);
    if(a && b) checks[0]={kind:"number",claimValue:a.raw,sourceValue:b.raw,outcome:a.value===b.value?"exact":"conflict"};
  }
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
  } else if (extraDetail(claim,best.passage)) {
    verdict = "unsupported";
    rationale = "The claim adds a qualifier or cause not stated in the matched passage.";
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

function hasNegation(text: string): boolean {
  return tokenize(text).some((token) => isNegationToken(token) || token === "avoid");
}

/**
 * True when a clause that carries the prohibited terms is not itself negated. A "not" in an
 * unrelated clause must not excuse the clause that makes the prohibited statement. When the
 * terms are spread over several clauses, no single clause qualifies and the whole claim is judged.
 */
function assertsProhibited(claim: string, topicTerms: string[]): boolean {
  const needed = Math.min(2, topicTerms.length);
  const scoped = claim
    .split(clauseSplitPattern)
    .filter((clause) => {
      const roots = stemSet(clause);
      return topicTerms.filter((term) => roots.has(stem(term))).length >= needed;
    });
  return (scoped.length ? scoped : [claim]).some((clause) => !hasNegation(clause));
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
    const violations = relevant.filter((claim) => assertsProhibited(claim.claim, topicTerms));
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
      provenance: DETERMINISTIC_PROVENANCE,
    };
  });
  return { criteria, rubricScore: totalWeight > 0 ? roundHalfUp(points) : null };
}

export function resolveEvaluationMode(
  mode: unknown,
  modelJudge: unknown,
): { mode: EvaluationMode; modelJudge?: ModelJudgeRecord } {
  const resolved = mode ?? "deterministic";
  if (!EVALUATION_MODES.includes(resolved as EvaluationMode)) {
    throw new Error("Evaluation mode must be deterministic or model_judge.");
  }
  if (resolved === "deterministic") {
    if (modelJudge != null) throw new Error("modelJudge metadata requires evaluationMode model_judge.");
    return { mode: "deterministic" };
  }
  if (modelJudge == null || typeof modelJudge !== "object" || Array.isArray(modelJudge)) {
    throw new Error("evaluationMode model_judge requires modelJudge metadata.");
  }
  const input = modelJudge as Record<string, unknown>;
  const text = (field: "provider" | "model") => {
    const value = input[field];
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`modelJudge.${field} must be a non-empty string.`);
    }
    return value.trim();
  };
  const optionalText = (field: "promptVersion" | "rationale") => {
    const value = input[field];
    if (value == null) return undefined;
    if (typeof value !== "string") throw new Error(`modelJudge.${field} must be a string.`);
    return value;
  };
  const score = input.score;
  if (score != null && (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 100)) {
    throw new Error("modelJudge.score must be a number from 0 to 100.");
  }
  const promptVersion = optionalText("promptVersion");
  const rationale = optionalText("rationale");
  return {
    mode: "model_judge",
    modelJudge: {
      provider: text("provider"),
      model: text("model"),
      ...(promptVersion === undefined ? {} : { promptVersion }),
      ...(rationale === undefined ? {} : { rationale }),
      ...(score == null ? {} : { score: score as number }),
      provenance: "model_judge",
      affectsScore: false,
    },
  };
}

export function evaluateAnswer(
  answer: string,
  sources: SourceDocument[],
  rubric?: EvaluationRubric,
  options: EvaluationOptions = {},
): EngineEvaluation {
  const { mode, modelJudge } = resolveEvaluationMode(options?.mode, options?.modelJudge);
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
    evaluationMode: mode,
    scoreProvenance: {
      claimVerificationScore: DETERMINISTIC_PROVENANCE,
      rubricScore: DETERMINISTIC_PROVENANCE,
      overallQualityScore: DETERMINISTIC_PROVENANCE,
    },
    ...(modelJudge ? { modelJudge } : {}),
  };
}

export interface JudgeTrustOptions {
  /** Inclusive range every score must fall in. Defaults to 0-100. */
  scoreRange?: { min: number; max: number };
  /** Largest score gap counted as tolerance agreement. Defaults to 5% of the range. */
  tolerance?: number;
}

const DEFAULT_SCORE_RANGE = { min: 0, max: 100 };
const DEFAULT_TOLERANCE_SHARE = 0.05;
const MIN_AGREEMENT_COMPARISONS = 2;
const MIN_KAPPA_COMPARISONS = 10;
const MIN_INTERVAL_PAIRS = 5;
const SMALL_SAMPLE_CELLS = 5;
const INTERVAL_LEVEL = 0.95;
// Two-sided 95% Student t critical values for 1 to 30 degrees of freedom.
const T_CRITICAL_95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145,
  2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048,
  2.045, 2.042,
];

function tCritical95(degreesOfFreedom: number): number {
  if (degreesOfFreedom <= 30) return T_CRITICAL_95[degreesOfFreedom - 1];
  // Rounding the degrees of freedom down keeps the interval slightly wide rather than narrow.
  if (degreesOfFreedom < 40) return 2.042;
  if (degreesOfFreedom < 60) return 2.021;
  if (degreesOfFreedom < 120) return 2.0;
  return 1.98;
}

function orderedSum(values: number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function requireId(value: unknown, field: string, index: number): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Judge score at index ${index} needs a non-empty string ${field}.`);
  }
  return value;
}

function resolveJudgeOptions(options: JudgeTrustOptions) {
  const range = options.scoreRange ?? DEFAULT_SCORE_RANGE;
  if (!Number.isFinite(range.min) || !Number.isFinite(range.max) || range.min >= range.max) {
    throw new Error("scoreRange needs finite min and max values with min below max.");
  }
  const tolerance = options.tolerance ?? (range.max - range.min) * DEFAULT_TOLERANCE_SHARE;
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new Error("tolerance must be a finite number that is not negative.");
  }
  return { range: { min: range.min, max: range.max }, tolerance };
}

interface ValidJudgeScore {
  judgeId: string;
  itemId: string;
  runId: string;
  position: "A" | "B" | null;
  trialId: string | null;
  order: "AB" | "BA" | null;
  score: number;
}

function validateJudgeScores(
  scores: unknown,
  range: { min: number; max: number },
): ValidJudgeScore[] {
  if (!Array.isArray(scores) || scores.length === 0) {
    throw new Error("At least one judge score is required.");
  }
  const seen = new Map<string, number>();
  return scores.map((raw: unknown, index) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error(`Judge score at index ${index} must be an object.`);
    }
    const entry = raw as Record<string, unknown>;
    const judgeId = requireId(entry.judgeId, "judgeId", index);
    const itemId = requireId(entry.itemId, "itemId", index);
    const runId = entry.runId === undefined ? "default" : requireId(entry.runId, "runId", index);
    if (entry.position !== undefined && entry.position !== "A" && entry.position !== "B") {
      throw new Error(`Judge score at index ${index} has position ${JSON.stringify(entry.position)}; use "A" or "B".`);
    }
    const position = (entry.position as "A" | "B" | undefined) ?? null;
    const trialId = entry.trialId === undefined ? null : requireId(entry.trialId, "trialId", index);
    if (entry.order !== undefined && entry.order !== "AB" && entry.order !== "BA") {
      throw new Error(`Judge score at index ${index} has order ${JSON.stringify(entry.order)}; use "AB" or "BA".`);
    }
    const order = (entry.order as "AB" | "BA" | undefined) ?? null;
    if (order !== null && position === null) {
      throw new Error(`Judge score at index ${index} sets an order without a position.`);
    }
    const score = entry.score;
    if (score === undefined || score === null) {
      throw new Error(`Judge score at index ${index} is missing a score.`);
    }
    if (typeof score !== "number" || !Number.isFinite(score)) {
      throw new Error(`Judge score at index ${index} must be a finite number.`);
    }
    if (score < range.min || score > range.max) {
      throw new Error(
        `Judge score at index ${index} is ${score}, outside the allowed range ${range.min} to ${range.max}.`,
      );
    }
    const key = JSON.stringify([judgeId, itemId, runId, position, trialId]);
    const first = seen.get(key);
    if (first !== undefined) {
      const trial = trialId === null ? "" : `, trial ${trialId}`;
      throw new Error(
        `Judge score at index ${index} duplicates index ${first} (judge ${judgeId}, item ${itemId}, run ${runId}, position ${position ?? "none"}${trial}).`,
      );
    }
    seen.set(key, index);
    return { judgeId, itemId, runId, position, trialId, order, score };
  });
}

function weightedKappa(
  pairs: Array<[number, number]>,
): { kappa: number | null; reason: string | null } {
  const observed = orderedSum(pairs.map(([left, right]) => Math.abs(left - right)));
  const countsOf = (index: 0 | 1) => {
    const counts = new Map<number, number>();
    for (const pair of pairs) counts.set(pair[index], (counts.get(pair[index]) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0] - b[0]);
  };
  const leftCounts = countsOf(0);
  const rightCounts = countsOf(1);
  let expected = 0;
  for (const [leftValue, leftCount] of leftCounts) {
    for (const [rightValue, rightCount] of rightCounts) {
      expected += leftCount * rightCount * Math.abs(leftValue - rightValue);
    }
  }
  if (expected === 0) {
    return { kappa: null, reason: "Weighted kappa is undefined because chance disagreement is zero." };
  }
  // Linear weights share the same range divisor in both terms, so it cancels out.
  return { kappa: roundTo(1 - (observed * pairs.length) / expected, 10000), reason: null };
}

function analyzePositionBias(entries: ValidJudgeScore[]): JudgeTrust["positionBias"] {
  // Repeated trials of one (item, judge) are averaged per position first, so they count as one pair.
  const groups = new Map<
    string,
    { itemId: string; judgeId: string; a: number[]; b: number[]; orders: Array<"AB" | "BA" | null> }
  >();
  let tagged = 0;
  for (const entry of entries) {
    if (entry.position === null) continue;
    tagged += 1;
    const key = JSON.stringify([entry.itemId, entry.judgeId]);
    const group = groups.get(key) ?? { itemId: entry.itemId, judgeId: entry.judgeId, a: [], b: [], orders: [] };
    (entry.position === "A" ? group.a : group.b).push(entry.score);
    group.orders.push(entry.order);
    groups.set(key, group);
  }
  const complete = [...groups.values()].filter((group) => group.a.length > 0 && group.b.length > 0);
  const orderCounts = { AB: 0, BA: 0, unspecified: 0 };
  let observationCount = 0;
  const deltas: number[] = [];
  const units = complete.map((group) => {
    const meanA = orderedSum(group.a) / group.a.length;
    const meanB = orderedSum(group.b) / group.b.length;
    deltas.push(meanA - meanB);
    observationCount += group.a.length + group.b.length;
    for (const order of group.orders) orderCounts[order ?? "unspecified"] += 1;
    return {
      itemId: group.itemId,
      judgeId: group.judgeId,
      scoreA: roundTo(meanA, 10000),
      scoreB: roundTo(meanB, 10000),
      countA: group.a.length,
      countB: group.b.length,
      delta: roundTo(meanA - meanB, 10000),
    };
  });
  const count = deltas.length;
  const itemCount = new Set(units.map((unit) => unit.itemId)).size;
  const mean = count > 0 ? orderedSum(deltas) / count : null;
  const deviation =
    mean !== null && count >= 2
      ? Math.sqrt(orderedSum(deltas.map((delta) => (delta - mean) * (delta - mean))) / (count - 1))
      : null;
  let confidenceInterval: JudgeTrust["positionBias"]["confidenceInterval"] = null;
  let significant: boolean | null = null;
  if (mean !== null && deviation !== null && count >= MIN_INTERVAL_PAIRS && itemCount >= MIN_INTERVAL_PAIRS) {
    const margin = (tCritical95(count - 1) * deviation) / Math.sqrt(count);
    const lower = mean - margin;
    const upper = mean + margin;
    significant = lower > 0 || upper < 0;
    confidenceInterval = {
      level: INTERVAL_LEVEL,
      lower: roundTo(lower, 10000),
      upper: roundTo(upper, 10000),
    };
  }
  return {
    sampleSize: count,
    itemCount,
    observationCount,
    unpairedCount: tagged - observationCount,
    orderCounts,
    units,
    meanDelta: mean === null ? null : roundTo(mean, 10000),
    standardDeviation: deviation === null ? null : roundTo(deviation, 10000),
    confidenceInterval,
    significant,
  };
}

export function analyzeJudgeTrust(scores: JudgeScore[], options: JudgeTrustOptions = {}): JudgeTrust {
  const { range, tolerance } = resolveJudgeOptions(options);
  const entries = validateJudgeScores(scores, range);

  // A judge who scored the same cell more than once (distinct trialIds) counts once, by mean score.
  const rawCells = new Map<string, Map<string, number[]>>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.itemId, entry.runId, entry.position]);
    const byJudge = rawCells.get(key) ?? new Map<string, number[]>();
    const scoresForJudge = byJudge.get(entry.judgeId) ?? [];
    scoresForJudge.push(entry.score);
    byJudge.set(entry.judgeId, scoresForJudge);
    rawCells.set(key, byJudge);
  }
  let averaged = 0;
  const cells = [...rawCells.values()].map((byJudge) =>
    [...byJudge.entries()].map(([judgeId, values]) => {
      averaged += values.length - 1;
      return { judgeId, score: orderedSum(values) / values.length, scoreCount: values.length };
    }),
  );
  const judgeIds = [...new Set(entries.map((entry) => entry.judgeId))];
  const runCount = new Set(entries.map((entry) => entry.runId)).size;

  let comparisons = 0;
  let exact = 0;
  let withinTolerance = 0;
  let sampleSize = 0;
  let unmatched = 0;
  const cellVariances: number[] = [];
  const kappaPairs: Array<[number, number]> = [];
  for (const cell of cells) {
    if (cell.length < 2) {
      unmatched += orderedSum(cell.map((entry) => entry.scoreCount));
      continue;
    }
    sampleSize += 1;
    const values = cell.map((entry) => entry.score);
    const mean = orderedSum(values) / values.length;
    cellVariances.push(
      orderedSum(values.map((value) => (value - mean) * (value - mean))) / values.length,
    );
    for (let left = 0; left < cell.length; left += 1) {
      for (let right = left + 1; right < cell.length; right += 1) {
        comparisons += 1;
        if (cell[left].score === cell[right].score) exact += 1;
        if (Math.abs(cell[left].score - cell[right].score) <= tolerance) withinTolerance += 1;
      }
    }
    if (judgeIds.length === 2) {
      const first = cell.find((entry) => entry.judgeId === judgeIds[0]);
      const second = cell.find((entry) => entry.judgeId === judgeIds[1]);
      if (first && second) kappaPairs.push([first.score, second.score]);
    }
  }

  const agreementReason =
    comparisons < MIN_AGREEMENT_COMPARISONS
      ? `Needs at least ${MIN_AGREEMENT_COMPARISONS} valid paired comparisons; found ${comparisons}.`
      : null;
  let kappa: number | null = null;
  let kappaReason: string | null = null;
  if (judgeIds.length !== 2) {
    kappaReason = `Cohen's kappa needs exactly 2 judges; found ${judgeIds.length}.`;
  } else if (comparisons < MIN_KAPPA_COMPARISONS) {
    kappaReason = `Weighted kappa needs at least ${MIN_KAPPA_COMPARISONS} paired comparisons; found ${comparisons}.`;
  } else if (
    entries.some((entry) => !Number.isInteger(entry.score)) ||
    kappaPairs.some((pair) => !Number.isInteger(pair[0]) || !Number.isInteger(pair[1]))
  ) {
    kappaReason = "Weighted kappa needs whole-number scores.";
  } else {
    ({ kappa, reason: kappaReason } = weightedKappa(kappaPairs));
  }

  const positionBias = analyzePositionBias(entries);
  let biasReason: string | null = null;
  if (positionBias.sampleSize < MIN_INTERVAL_PAIRS) {
    biasReason = `A confidence interval needs at least ${MIN_INTERVAL_PAIRS} independent (item, judge) position A/B pairs; found ${positionBias.sampleSize}.`;
  } else if (positionBias.itemCount < MIN_INTERVAL_PAIRS) {
    biasReason = `A confidence interval needs pairs from at least ${MIN_INTERVAL_PAIRS} distinct items; found ${positionBias.itemCount}.`;
  }

  const limitations: string[] = [];
  if (unmatched > 0) {
    limitations.push(
      `${unmatched} score(s) had no other judge on the same item, run, and position and were left out of agreement.`,
    );
  }
  if (averaged > 0) {
    limitations.push(
      `${averaged} repeated score(s) from the same judge were averaged within their item/run/position cell before agreement was computed.`,
    );
  }
  if (positionBias.unpairedCount > 0) {
    limitations.push(
      `${positionBias.unpairedCount} position-tagged score(s) had no counterpart in the other position and were left out of the bias pairs.`,
    );
  }
  if (positionBias.observationCount > positionBias.sampleSize * 2) {
    limitations.push(
      `${positionBias.observationCount} position-tagged scores were averaged into ${positionBias.sampleSize} (item, judge) pair(s); repeated trials count once.`,
    );
  }
  if (positionBias.sampleSize > positionBias.itemCount) {
    limitations.push(
      "Several judges scored the same item, so their position pairs are correlated; treat the bias interval as approximate.",
    );
  }
  if (positionBias.orderCounts.AB > 0 !== (positionBias.orderCounts.BA > 0)) {
    limitations.push(
      "Every trial with a recorded order used the same A/B order, so a position effect cannot be separated from an order effect.",
    );
  }
  if (sampleSize > 0 && sampleSize < SMALL_SAMPLE_CELLS) {
    limitations.push(
      `Only ${sampleSize} item/run/position cell(s) were compared; agreement figures are unstable below ${SMALL_SAMPLE_CELLS}.`,
    );
  }
  if (comparisons > 0 && (comparisons > sampleSize || runCount > 1)) {
    limitations.push(
      "Comparisons that share an item, run, or judge are treated as independent, so agreement figures are descriptive.",
    );
  }

  const percent = (count: number) => roundHalfUp((count / comparisons) * 100);
  return {
    agreementScore: agreementReason === null ? percent(exact) : null,
    metric: "percent_agreement",
    sampleSize,
    comparisonsCount: comparisons,
    disagreementsCount: comparisons - exact,
    toleranceAgreement: agreementReason === null ? percent(withinTolerance) : null,
    tolerance,
    weightedKappa: kappa,
    scoreRange: range,
    runCount,
    judgeIds,
    calculatedAt: new Date().toISOString(),
    scoreVariance: cellVariances.length > 0 ? orderedSum(cellVariances) / cellVariances.length : null,
    metricAvailability: {
      exactAgreement: { available: agreementReason === null, reason: agreementReason },
      toleranceAgreement: { available: agreementReason === null, reason: agreementReason },
      weightedKappa: { available: kappa !== null, reason: kappaReason },
      positionBias: { available: biasReason === null, reason: biasReason },
    },
    positionBias,
    limitations,
  };
}
