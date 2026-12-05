// Runs lib/engine.ts on a JSON payload so Python can compare both engines.
// Reads {"answers": [...], "rubrics": [...], "judgeScores": [...]} from stdin and
// writes the matching results to stdout. Needs Node 22.18+ (built-in TypeScript stripping).
import { pathToFileURL, fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const engine = await import(pathToFileURL(resolve(root, "lib", "engine.ts")).href);

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));

const result = {
  answers: (payload.answers ?? []).map(({ answer, sources, rubric }) =>
    engine.evaluateAnswer(answer, sources, rubric),
  ),
  rubrics: (payload.rubrics ?? []).map((rubric) => engine.lintRubric(rubric)),
  judgeScores: (payload.judgeScores ?? []).map((scores) => {
    const trust = engine.analyzeJudgeTrust(scores);
    delete trust.calculatedAt;
    return trust;
  }),
};
process.stdout.write(JSON.stringify(result));
