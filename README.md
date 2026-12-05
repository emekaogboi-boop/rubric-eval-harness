# RubricCheck

RubricCheck scores LLM answers against a rubric and a set of source passages. It lints the rubric, labels each claim in an answer as `supported`, `contradicted`, `unsupported`, or `unverifiable` with the quoted source passage, and reports how much a set of judge scores can be trusted. It has a Next.js web app and a standard-library Python CLI that works offline with no API keys.

The claim checks are a lexical heuristic, not an LLM or semantic entailment. They are fast and repeatable, and they are wrong some of the time (see [Limitations](#limitations)).

## Quick start

Requirements: Python 3 (the engine uses only the standard library) and Node.js 22.18+ (needed for the benchmark parity check; Next.js itself needs less).

```bash
# Web app
npm install
npm run dev            # http://localhost:3000

# CLI: evaluate sample.json, write evaluation-report.json and evaluation-report.html
python cli/evaluate.py --suite sample.json --min-score 85
```

CLI options: `--suite` (required), `--min-score` (0-100, default 85), `--json-report` and `--html-report` (output paths, default to the current directory).

CLI exit codes:

| Code | Meaning |
| --- | --- |
| 0 | Score is at or above `--min-score` |
| 1 | Score is below `--min-score` |
| 2 | Invalid input: unreadable or malformed suite, or a bad argument |
| 3 | A report file could not be written |

## Checks

```bash
python -m unittest                  # 20 tests
python benchmarks/run_benchmark.py  # accuracy plus Python/TypeScript parity
npm run lint
npm run build
```

The same four checks run in CI on every push and pull request ([ci.yml](.github/workflows/ci.yml)).

## Architecture

- `engine/evaluator.py` is the Python engine. `cli/evaluate.py` wraps it as EvalGuard CI.
- `lib/engine.ts` is the same logic in TypeScript for the web app. `lib/types.ts` holds the shared types and `lib/presets.ts` holds three illustrative sample suites (financial earnings, medical/policy compliance, Python bug fix). The sample answers and evidence are made up, not live model output.
- `app/` is the Next.js App Router UI. `app/api/evaluate-live/route.ts` is the only server endpoint. It forwards one prompt to OpenAI, Anthropic, Gemini, or an Ollama server and returns the model's text.
- `benchmarks/` holds the labeled cases, the parity fixtures, and the runner.

The engine has four parts:

- **RubricDoctor** lints a rubric and suggests rewrites.
- **Rubric scoring** evaluates every criterion on its own against the answer's claims and the sources. Each criterion reports `criterionId`, `weight`, `maxScore`, `achievedScore`, `normalizedScore`, `weightedContribution`, `status` (`satisfied`, `partial`, `missing_evidence`, `contradicted`), `explanation`, `supportingEvidence`, `missingEvidence`, and `relevantClaimIds`. A criterion only earns credit for claims the sources back, so missing or irrelevant evidence scores 0. Criteria can set `expectedOutcome` (scored in place of the description) and `evidenceSourceIds` (limits which sources count). Criteria that start with a prohibition ("Do not ...") fail only when a claim without negation touches the prohibited content.
- **ClaimGuard** splits an answer into claims and compares each with the closest source passage on shared terms, dates, percentages, currency amounts, numbers, negations, and a short antonym list. Values are compared by meaning, so `0.50` equals `0.5`, `$2.4 billion` equals `2,400 million dollars`, and `3 March 2024` equals `March 3, 2024`. A claim that rounds a source value (`$2.4 billion` for `$2.43 billion`) or hedges it ("about 12.4%" for 12%, within 5%) is `within_tolerance`. A value the passage never states makes the claim `unsupported`, not `contradicted`. Negation is checked in the passage clause that best matches the claim, and a negation plus an opposing term cancel out. `matchScore` is a term-overlap ratio. `matchConfidence` is a heuristic from 0 to 1 and is 0 when no relevant source exists (`evidenceStatus` is `none` or `irrelevant`). Neither is a probability.
- **JudgeTrust** computes agreement, score variance, and position bias from judge scores.

Three scores stay separate: `rubricScore` (weighted criterion scores, 0-100, `null` without a rubric), `claimVerificationScore` (share of claims the sources back, 0-100), and `overallQualityScore` (0.6 × rubric + 0.4 × claim verification, or the claim score when there is no rubric).

A suite with several model outputs gets the lowest individual `overallQualityScore` as its CI score, so one weak answer can't hide behind strong ones.

The Python and TypeScript engines must produce identical output. The benchmark enforces this by running `lib/engine.ts` through Node on every input.

## Benchmark results

`benchmarks/cases.json` has 50 cases (51 labeled claims) covering supported facts, numeric contradictions, negation flips, unsupported extrapolations, unverifiable claims, and edge cases. I labeled each case by reading it, not from engine output. Some cases deliberately expose known misses.

Output of `python benchmarks/run_benchmark.py` (Python 3.15.2, Node 26.13.1):

```text
Cases: 50   Labeled claims: 51
Accuracy: 0.922 (47/51)

Verdict        Support  Precision   Recall      F1
supported           15      0.882    1.000   0.938
contradicted        20      1.000    1.000   1.000
unsupported          8      1.000    0.500   0.667
unverifiable         8      0.800    1.000   0.889
macro avg                   0.921    0.875   0.873

Misclassified claims (4):
  U01: expected unsupported, got unverifiable
  U02: expected unsupported, got unverifiable
  U03: expected unsupported, got supported
  U06: expected unsupported, got supported

TypeScript/Python parity:
  verdicts identical: 69/69 answers
  quality scores identical: 69/69 answers (claim, rubric, overall)
  full results identical: 69/69 answers
  rubric and judge fixtures compared: 17, differences overall: 0
```

The benchmark exits `1` on any parity difference and `2` if Node can't run the TypeScript engine. `--skip-parity` skips that step. These numbers measure agreement with my own labels on a small hand-written set. Don't read them as accuracy on real model output.

## Security model

- Cloud provider API keys are sent with each request and used for that one upstream call. The app doesn't store or log them. The server you deploy to can still see them, so use HTTPS.
- The route rejects bodies over 256 KB, caps field lengths, times upstream calls out after 30 seconds, refuses upstream redirects, and returns generic error messages.
- Ollama defaults to `http://127.0.0.1:11434`. Set `OLLAMA_BASE_URL` to change it. Hosts other than `localhost`, `127.0.0.1`, and `::1` are rejected unless listed in `OLLAMA_ALLOWED_HOSTS` (comma-separated).
- The CLI escapes all dynamic text in the HTML report.
- **The endpoint has no authentication or rate limiting.** Run it locally or put your own auth in front of it before exposing it.

See [SECURITY.md](SECURITY.md) for reporting and scope.

## Limitations

- Claim verdicts come from word, date, number, and negation overlap. Paraphrases, multi-hop reasoning, and subtle contradictions can be misjudged in both directions. On the benchmark, recall for `unsupported` claims is only 0.500: the engine often calls them `supported` or `unverifiable`.
- Rubric scoring is lexical too. Criterion relevance is shared key terms, `partial` means some required terms or values are missing, and a prohibition criterion can't see paraphrased violations. Scores are proportional (0 to `maxScore`), so a `1-5` criterion with no evidence scores 0, not 1. Negative numbers, ambiguous `MM/DD/YYYY` dates, and units (`mg` versus `psi`) aren't parsed.
- The benchmark is 50 hand-labeled cases written for this project, with one labeler. It is a regression check, not a validation study.
- Claim splitting is based on line breaks and sentence-ending punctuation and is tuned for English prose.
- The live endpoint returns one answer per call. It has no automated tests against the real provider APIs.
- The web app keeps run history in the browser's `localStorage`. Nothing is stored server-side, and clearing site data erases the history.
- `next build` downloads the Geist fonts from Google Fonts, so building needs network access.
- Tested locally on Windows with Python 3.15.2 and Node 26. CI uses Python 3.12 and Node 22 on Linux. I haven't tested older Python versions.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md). Licensed under the [MIT License](LICENSE).
