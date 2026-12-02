RubricCheck evaluates answers, validates the judge, and verifies the evidence. The web platform uses Next.js App Router, TypeScript, and Tailwind CSS. Its companion Python engine is planned to use only the standard library by default, so local evaluation works offline without API keys. Optional BYOK providers will include OpenAI, Anthropic, Gemini, and Ollama.

## Run the web app

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Run `npm run lint` and `npm run build` to check the web app.

## Foundation

- `lib/types.ts` defines rubric scales and criteria, RubricDoctor findings, four-state ClaimGuard verdicts with quoted EvidenceTrace passages, JudgeTrust agreement metrics, and evaluation history.
- `lib/presets.ts` provides three sample suites: Financial Earnings Grounding, Medical/Policy Safety Compliance, and Python Bug-Fix Verification. Their sample answers and evidence are illustrative, not live model results or professional advice.
- `lucide-react` is installed for the web interface icons.

## Evaluation engines

- `lib/engine.ts` and `engine/evaluator.py` provide RubricDoctor checks and rewrite suggestions, four-state claim assessments with exact source passages, quality scores, and JudgeTrust agreement, score-variance, and position-bias metrics.
- Claim matching is deterministic lexical matching. It is useful for repeatable local checks, but it is not a semantic entailment model; inspect claims marked unsupported or unverifiable.
- A suite with multiple model outputs uses the lowest individual answer score as its CI score, so one weak answer cannot be hidden by stronger answers.
- `app/api/evaluate-live/route.ts` accepts one evaluation request and forwards it to OpenAI, Anthropic, Gemini, or a local Ollama server. Cloud provider keys are sent with the request only; the app does not persist them.
- `sample.json` is a runnable suite. The CLI writes JSON and HTML reports in the current directory and exits nonzero when the score is below the gate:

```bash
python cli/evaluate.py --suite sample.json --min-score 85
python -m unittest
npm run build
```

Use `--json-report` and `--html-report` to choose different report paths.
