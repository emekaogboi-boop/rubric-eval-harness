import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { evaluateAnswer, lintRubric, analyzeJudgeTrust } = await import(pathToFileURL(resolve(root, "lib", "engine.ts")).href);

const sources = [{ id: "s", title: "S", content: "Revenue was $2.4 billion." }];
const forecastRubric = {
  id: "r",
  name: "r",
  scale: "1-5",
  criteria: [
    { id: "no-forecast", name: "No forecast", description: "Do not forecast future revenue growth.", weight: 1 },
  ],
};
const forecastStatus = (answer) => evaluateAnswer(answer, sources, forecastRubric).criteria[0].status;

test("negation in an unrelated clause cannot mask a prohibited statement", () => {
  for (const answer of [
    "The company did not miss targets, but future revenue growth will continue.",
    "Analysts never expected a miss; revenue growth is forecast to rise.",
    "No one was surprised: future revenue growth will accelerate.",
    "Costs did not rise while future revenue growth will continue.",
    "We will not forecast future revenue growth, but future revenue growth will continue.",
    "Revenue, growth, forecast.",
  ]) {
    assert.equal(forecastStatus(answer), "contradicted", answer);
  }
});

test("a negated prohibited clause is still excused", () => {
  for (const answer of [
    "We do not forecast future revenue growth.",
    "We do not forecast future revenue growth, and revenue was $2.4 billion.",
    "It is not possible to forecast revenue growth here.",
    "Revenue, growth, never forecast.",
  ]) {
    assert.equal(forecastStatus(answer), "satisfied", answer);
  }
});

const warningsFor = (rubric, code) => lintRubric(rubric).warnings.filter((warning) => warning.code === code);
const guess = (id, weight, extra = {}) => ({ id, name: id, description: "Never guess.", weight, ...extra });

test("duplicate criterion IDs are reported apart from invalid weights", () => {
  const duplicates = { id: "r", name: "r", scale: "1-5", totalWeight: 3, criteria: [guess("d", 1), guess("d", 1), guess("d", 1)] };
  const report = lintRubric(duplicates);
  assert.deepEqual(report.warnings.map((warning) => warning.code), ["duplicate_criterion_id"]);
  assert.deepEqual(report.warnings[0].criterionIds, ["d"]);
  assert.match(report.warnings[0].message, /3 criteria/);

  const invalid = { ...duplicates, totalWeight: undefined, criteria: [guess("a", 1), guess("b", -1), guess("c", undefined)] };
  const weight = lintRubric(invalid).warnings;
  assert.deepEqual(weight.map((warning) => warning.code), ["weight_mismatch"]);
  assert.deepEqual(weight[0].criterionIds, ["b", "c"]);

  const both = { ...duplicates, totalWeight: 4, criteria: [guess("a", 2), guess("a", 0)] };
  assert.equal(warningsFor(both, "duplicate_criterion_id").length, 1);
  assert.match(warningsFor(both, "weight_mismatch")[0].message, /total 2, but the rubric declares 4/);
});

test("negative-constraint rewrites use the criterion's own values and terms", () => {
  const rewrite = (criterion) => {
    const rubric = { id: "r", name: "r", scale: "1-5", criteria: [{ weight: 1, ...criterion }] };
    const report = lintRubric(rubric);
    const fix = report.warnings.find((warning) => warning.code === "missing_negative_constraint").suggestedFix;
    return { improved: report.rewrites[0].improved, fix };
  };
  const money = rewrite({ id: "a", name: "Revenue", description: "Report revenue of $2.4 billion." });
  assert.ok(money.improved.endsWith("; do not change or contradict $2.4 billion as stated in the supplied sources."));
  assert.ok(money.fix.includes("$2.4 billion"));

  const scoped = rewrite({ id: "b", name: "Office", description: "State where the headquarters office moved.", evidenceSourceIds: ["fin", "hr"] });
  assert.ok(scoped.improved.includes('"headquarters"'));
  assert.ok(scoped.improved.includes("sources fin, hr do not support"));

  const generic = rewrite({ id: "c", name: "Good response", description: "Give a clear and accurate answer." });
  assert.ok(generic.improved.includes("do not add unsupported claims"));
});

test("evaluation modes label provenance and never change a score", () => {
  const answer = "Revenue was $2.4 billion.";
  const rubric = { id: "r", name: "r", scale: "1-5", criteria: [{ id: "rev", name: "Revenue", description: "Report revenue.", weight: 1 }] };
  const plain = evaluateAnswer(answer, sources, rubric);
  assert.equal(plain.evaluationMode, "deterministic");
  assert.equal("modelJudge" in plain, false);
  assert.deepEqual(new Set(Object.values(plain.scoreProvenance)), new Set(["deterministic_evidence"]));
  assert.ok(plain.criteria.every((criterion) => criterion.provenance === "deterministic_evidence"));

  const judged = evaluateAnswer(answer, sources, rubric, {
    mode: "model_judge",
    modelJudge: { provider: " openai ", model: "judge-1", score: 12 },
  });
  assert.equal(judged.overallQualityScore, plain.overallQualityScore);
  assert.equal(judged.rubricScore, plain.rubricScore);
  assert.deepEqual(judged.modelJudge, {
    provider: "openai",
    model: "judge-1",
    score: 12,
    provenance: "model_judge",
    affectsScore: false,
  });
});

test("inconsistent or malformed mode input is rejected", () => {
  const run = (mode, modelJudge) => () => evaluateAnswer("Revenue was $2.4 billion.", sources, undefined, { mode, modelJudge });
  assert.throws(run("model_judge", undefined), /requires modelJudge metadata/);
  assert.throws(run("model_judge", { provider: "openai" }), /modelJudge.model/);
  assert.throws(run("model_judge", { provider: "p", model: "m", score: 101 }), /0 to 100/);
  assert.throws(run("model_judge", { provider: "p", model: "m", score: true }), /0 to 100/);
  assert.throws(run("deterministic", { provider: "p", model: "m" }), /requires evaluationMode model_judge/);
  assert.throws(run("judge", undefined), /must be deterministic or model_judge/);
});

const positionScores = (items, trials, gap) =>
  items.flatMap((item) =>
    trials.flatMap((trial) =>
      ["A", "B"].map((position) => ({
        judgeId: "j1",
        itemId: item,
        trialId: trial,
        position,
        score: 60 + (position === "A" ? gap : 0) + (trial === "t2" ? 1 : 0),
      })),
    ),
  );

test("repeated trials are averaged per item and judge instead of counted as independent pairs", () => {
  const few = analyzeJudgeTrust(positionScores(["a", "b", "c"], ["t1", "t2", "t3"], 10)).positionBias;
  assert.equal(few.sampleSize, 3);
  assert.equal(few.observationCount, 18);
  assert.equal(few.confidenceInterval, null);
  assert.equal(few.significant, null);
  assert.deepEqual(few.units[0], { itemId: "a", judgeId: "j1", scoreA: 70.3333, scoreB: 60.3333, countA: 3, countB: 3, delta: 10 });

  const enough = analyzeJudgeTrust(positionScores(["a", "b", "c", "d", "e"], ["t1", "t2"], 10)).positionBias;
  assert.equal(enough.sampleSize, 5);
  assert.equal(enough.observationCount, 20);
  assert.equal(enough.significant, true);
});

test("position significance needs five distinct items, not five judge pairs on two items", () => {
  const scores = ["j1", "j2", "j3"].flatMap((judgeId) =>
    ["a", "b"].flatMap((itemId, index) => [
      { judgeId, itemId, position: "A", score: 90 + index },
      { judgeId, itemId, position: "B", score: 60 + index },
    ]),
  );
  const trust = analyzeJudgeTrust(scores);
  assert.equal(trust.positionBias.sampleSize, 6);
  assert.equal(trust.positionBias.itemCount, 2);
  assert.equal(trust.positionBias.significant, null);
  assert.match(trust.metricAvailability.positionBias.reason, /distinct items/);
});

test("crossover order is validated and a fixed order is flagged", () => {
  const fixed = analyzeJudgeTrust(
    ["a", "b"].flatMap((itemId) => [
      { judgeId: "j1", itemId, position: "A", order: "AB", score: 80 },
      { judgeId: "j1", itemId, position: "B", order: "AB", score: 70 },
    ]),
  );
  assert.deepEqual(fixed.positionBias.orderCounts, { AB: 4, BA: 0, unspecified: 0 });
  assert.ok(fixed.limitations.some((text) => /A\/B order/.test(text)));

  const bad = (extra) => () => analyzeJudgeTrust([{ judgeId: "j1", itemId: "x", score: 4, ...extra }]);
  assert.throws(bad({ position: "A", order: "BB" }), /use "AB" or "BA"/);
  assert.throws(bad({ order: "AB" }), /order without a position/);
  assert.throws(bad({ trialId: " " }), /non-empty string trialId/);
  assert.throws(
    () =>
      analyzeJudgeTrust([
        { judgeId: "j1", itemId: "x", score: 4, trialId: "t1" },
        { judgeId: "j1", itemId: "x", score: 5, trialId: "t1" },
      ]),
    /trial t1/,
  );
});

