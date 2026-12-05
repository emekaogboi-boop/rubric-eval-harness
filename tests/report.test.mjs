import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const load = (file) => import(pathToFileURL(resolve(root, "lib", file)).href);
const { evaluateAnswer } = await load("engine.ts");
const { buildHtmlReport, buildJsonReport } = await load("report.ts");
const { redactSecrets, redactDeep } = await load("redact.ts");

const KEY = "sk-" + "live-abcdefghijklmnop1234567890";
const TOKEN = "session-access-token-value";

const rubric = {
  id: "r",
  name: "r",
  scale: "1-5",
  criteria: [{ id: "c1", name: "Revenue <figure>", description: "States revenue of $2.4 billion.", weight: 1 }],
};
const sources = [{ id: "s", title: "Report", content: "Revenue was $2.4 billion in 2024." }];

function input(answer, extra = {}) {
  return {
    suiteTitle: "Suite",
    prompt: `Summarize. My key is ${KEY}`,
    rubric,
    evidence: sources[0].content,
    generatedAt: "2026-01-01T00:00:00.000Z",
    outputs: [{ label: "Output A", modelName: "model", answer, evaluation: evaluateAnswer(answer, sources, rubric) }],
    ...extra,
  };
}

test("JSON report removes API keys and tokens from every field", () => {
  const report = buildJsonReport(input(`Revenue was $2.4 billion. Token ${TOKEN}`), [KEY, TOKEN]);
  assert.doesNotMatch(report, /sk-live|session-access-token/);
  assert.equal(JSON.parse(report).outputs.length, 1);
});

test("HTML report removes secrets, escapes markup, and uses no hard-coded colors", () => {
  const html = buildHtmlReport(input(`Revenue was $2.4 billion. <script>alert(1)</script> ${KEY}`), [KEY]);
  assert.doesNotMatch(html, /sk-live/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /Revenue &lt;figure&gt;/);
  assert.doesNotMatch(html, /#[0-9a-fA-F]{3,8}\b/);
});

test("credential-shaped strings are redacted even when the key is unknown", () => {
  assert.equal(redactSecrets("Authorization: Bearer abcdefghijklmnop"), "[redacted]");
  assert.doesNotMatch(redactSecrets("key=sk-ant-abcdefghijklmnopqrstuv"), /abcdefghijkl/);
  assert.doesNotMatch(redactSecrets("AIza" + "SyA1234567890abcdefghijklmnopqrstuv"), /AIza/);
  assert.deepEqual(redactDeep({ a: [`x ${KEY}`], n: 3 }, [KEY]), { a: ["x [redacted]"], n: 3 });
});
