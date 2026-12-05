// Runs lib/engine.ts on a JSON payload so Python can compare both engines.
// Reads {"answers": [...], "rubrics": [...], "judgeScores": [...]} from stdin and writes the
// matching results to stdout. Every input record carries an "id" that is echoed on its result so
// Python can verify the two engines stayed aligned. Answers may set "evaluationMode" and
// "modelJudge". Invalid judge input comes back as {"id", "error": message}.
// Needs Node 22.18+ (built-in TypeScript stripping).
import { pathToFileURL, fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const engine = await import(pathToFileURL(resolve(root, "lib", "engine.ts")).href);

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));

const result = {
  answers: (payload.answers ?? []).map(({ id, answer, sources, rubric, evaluationMode, modelJudge }) => ({
    id,
    ...engine.evaluateAnswer(answer, sources, rubric ?? undefined, { mode: evaluationMode, modelJudge }),
  })),
  rubrics: (payload.rubrics ?? []).map(({ id, rubric }) => ({ id, ...engine.lintRubric(rubric) })),
  judgeScores: (payload.judgeScores ?? []).map(({ id, scores, options }) => {
    try {
      const trust = engine.analyzeJudgeTrust(scores, options ?? {});
      delete trust.calculatedAt;
      return { id, ...trust };
    } catch (error) {
      return { id, error: error.message };
    }
  }),
};
process.stdout.write(JSON.stringify(result));
