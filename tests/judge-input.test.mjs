import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const load = (...parts) => import(pathToFileURL(resolve(root, ...parts)).href);
const { parseJudgeInput } = await load("lib", "judge-input.ts");
const { judgeTrialPresets, formatScores } = await load("lib", "judge-presets.ts");

const defaults = { min: "0", max: "100", tolerance: "" };
const preset = (id) => judgeTrialPresets.find((item) => item.id === id);
const analyse = (id) => parseJudgeInput(formatScores(preset(id).scores), defaults);

test("blank input is empty, not an error", () => {
  assert.equal(parseJudgeInput("   ", defaults).status, "empty");
});

test("the balanced crossover sample unlocks every metric and the interval", () => {
  const result = analyse("balanced-crossover");
  assert.equal(result.status, "ok");
  const { metricAvailability, positionBias } = result.trust;
  assert.ok(Object.values(metricAvailability).every((item) => item.available));
  assert.equal(positionBias.sampleSize, 12);
  assert.equal(positionBias.itemCount, 6);
  assert.deepEqual(positionBias.orderCounts, { AB: 12, BA: 12, unspecified: 0 });
  assert.equal(positionBias.significant, true);
  assert.ok(positionBias.confidenceInterval.lower > 0);
});

test("the too-few-items sample explains why the interval and kappa are missing", () => {
  const { trust } = analyse("too-few-items");
  assert.equal(trust.positionBias.confidenceInterval, null);
  assert.equal(trust.positionBias.significant, null);
  assert.equal(trust.metricAvailability.positionBias.available, false);
  assert.match(trust.metricAvailability.positionBias.reason, /distinct items|at least 5/);
  assert.equal(trust.metricAvailability.weightedKappa.available, false);
  assert.equal(trust.metricAvailability.exactAgreement.available, true);
});

test("the fixed-order sample reports the order-confounding limitation", () => {
  const { trust } = analyse("fixed-order");
  assert.equal(trust.metricAvailability.exactAgreement.available, false);
  assert.ok(trust.limitations.some((text) => /same A\/B order/.test(text)));
});

test("the invalid sample is rejected with the engine's index-level message", () => {
  const result = analyse("invalid");
  assert.equal(result.status, "error");
  assert.match(result.error, /index 1 is 140, outside the allowed range 0 to 100/);
});

test("malformed JSON, wrong shapes, and unknown wrapper fields give readable errors", () => {
  assert.match(parseJudgeInput("[{", defaults).error, /^Not valid JSON/);
  assert.match(parseJudgeInput('"hello"', defaults).error, /Expected a JSON array/);
  assert.match(parseJudgeInput('{"scoreRange":{"min":1,"max":5},"scores":[]}', defaults).error, /Unknown field "scoreRange"/);
  assert.match(parseJudgeInput("[]", defaults).error, /At least one judge score/);
});

test("the wrapper object form and the range fields are honoured", () => {
  const scores = [
    { judgeId: "a", itemId: "x", score: 4 },
    { judgeId: "b", itemId: "x", score: 4 },
  ];
  const ok = parseJudgeInput(JSON.stringify({ scores }), { min: "1", max: "5", tolerance: "1" });
  assert.equal(ok.status, "ok");
  assert.equal(ok.trust.tolerance, 1);
  assert.match(parseJudgeInput(JSON.stringify(scores), { min: "1", max: "3", tolerance: "" }).error, /outside the allowed range 1 to 3/);
  assert.match(parseJudgeInput(JSON.stringify(scores), { min: "", max: "5", tolerance: "" }).error, /Minimum score must be a finite number/);
  assert.match(parseJudgeInput(JSON.stringify(scores), { min: "5", max: "1", tolerance: "" }).error, /min below max/);
});

test("the judge panel and brand mark use design tokens, not hard-coded colors", () => {
  for (const file of [
    ["app", "components", "judge-trust-panel.tsx"],
    ["app", "components", "ui.tsx"],
    ["app", "page.tsx"],
  ]) {
    assert.doesNotMatch(readFileSync(resolve(root, ...file), "utf8"), /#[0-9a-fA-F]{3,8}\b|rgba?\(/, file.join("/"));
  }
});
