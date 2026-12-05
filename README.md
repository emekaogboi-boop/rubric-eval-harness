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
python -m unittest                  # 47 tests
python benchmarks/run_benchmark.py  # accuracy, confusion matrix, per-criterion stats, parity
npm test                            # 25 tests for the live endpoint, redaction, and reports
npm run lint
npm run build
```

The same five checks run in CI on every push and pull request ([ci.yml](.github/workflows/ci.yml)). `npm test` uses Node's built-in test runner, so it needs Node 22.18+ and no extra packages.

## Web app

The page is a three-step workflow. The header has the brand, a **Preset** menu, and a light/dark toggle. The left side holds the inputs as three tabs: **1 Rubric** (criteria, weights, score scale, and the RubricDoctor health check), **2 Evidence** (the source passages), and **3 Model output** (the prompt and one or two outputs, pasted or generated live). Below the tabs there is one primary button, **Run Evaluation**, and a separate row of secondary actions: **Load Sample**, **Reset**, and **Export Report** (HTML or JSON).

The right side is the results dashboard. It opens with the overall score ring and three summary cards (rubric score, claim verification score, judge reliability), then three collapsible panels: the per-criterion scorecard, the claim-by-claim evidence trace, and judge reliability with position bias. Each number has a one-line plain-English caption. Judge reliability always reads "Not measured" in the web app, because the app has no independent judges. Results are computed by `evaluateAnswer` from `lib/engine.ts`, the same code the benchmark checks against Python.

### Theme and colors

All colors are CSS variables defined at the top of `app/globals.css`, in a light set and a dark set. Dark applies when the OS prefers it, or when you press the header toggle, which stores your choice in `localStorage` and wins over the OS setting. No component or report contains a hex value. Indigo is the only accent: the one primary button, links, focus rings, selected tabs, and the score arc. Cyan is decorative only (the ring highlight, the header glow, a status dot). Green, red, amber, and slate appear only on verdict pills, and every pill has an icon and a text label. Focus rings are 2px solid `--primary`, controls are at least 40px tall, and animations stop under `prefers-reduced-motion`.

Contrast, measured against the exact token values (WCAG 2.x ratios):

- Body text, secondary text, links, and every verdict pill (text on its tinted background, 7.7:1 to 9.5:1) pass AA in both themes.
- Four pairs fall short. Light `--text-muted` on `--surface-sunken` is 4.32:1, so muted text is only used on `--bg` and `--surface`, and sunken surfaces such as table headers use `--text-secondary` (7.1:1). Dark white-on-`--primary-hover` is 4.47:1 (AA needs 4.5) and shows only while hovering the primary button. Dark `--primary` focus rings are 2.83:1 on `--surface` and 3.07:1 on `--bg` (3:1 is the target for non-text), so use `--link` for `--focus-ring` in the dark block if you need to clear it. Input borders (`--border-strong`) are 1.6:1 to 1.8:1 against their surface; fields carry a visible label and a sunken fill, but the edge alone is under 3:1.

The standalone HTML report has no colors of its own. It uses the reader's system colors, so it follows their light or dark setting.

## Architecture

- `engine/evaluator.py` is the Python engine. `cli/evaluate.py` wraps it as EvalGuard CI.
- `lib/engine.ts` is the same logic in TypeScript for the web app. `lib/types.ts` holds the shared types and `lib/presets.ts` holds three illustrative sample suites (financial earnings, medical/policy compliance, Python bug fix). The sample answers and evidence are made up, not live model output.
- `app/` is the Next.js App Router UI. `app/components/ui.tsx` holds the reusable primitives (Button, StatusPill, Card, ScoreRing, RubricTable and RubricRow, Input, Textarea, Select, Tabs, Disclosure, and the empty, loading, and error states). `app/api/evaluate-live/route.ts` is the only server endpoint. It hands the request to `lib/live-evaluation.ts`, which forwards one prompt to OpenAI, Anthropic, Gemini, or an Ollama server and returns the model's text.
- `lib/report.ts` builds the JSON and HTML reports, and `lib/redact.ts` removes secrets from them and from error text.
- `benchmarks/` holds the labeled cases, the parity fixtures, and the runner. `tests/` holds the Python unit tests and the Node tests (`*.test.mjs`).

The engine has four parts:

- **RubricDoctor** lints a rubric and suggests rewrites.
- **Rubric scoring** evaluates every criterion on its own against the answer's claims and the sources. Each criterion reports `criterionId`, `weight`, `maxScore`, `achievedScore`, `normalizedScore`, `weightedContribution`, `status` (`satisfied`, `partial`, `missing_evidence`, `contradicted`), `explanation`, `supportingEvidence`, `missingEvidence`, and `relevantClaimIds`. A criterion only earns credit for claims the sources back, so missing or irrelevant evidence scores 0. Criteria can set `expectedOutcome` (scored in place of the description) and `evidenceSourceIds` (limits which sources count). Criteria that start with a prohibition ("Do not ...") fail only when a claim without negation touches the prohibited content.
- **ClaimGuard** splits an answer into claims and compares each with the closest source passage on shared terms, dates, percentages, currency amounts, numbers, negations, and a short antonym list. Values are compared by meaning, so `0.50` equals `0.5`, `$2.4 billion` equals `2,400 million dollars`, and `3 March 2024` equals `March 3, 2024`. A claim that rounds a source value (`$2.4 billion` for `$2.43 billion`) or hedges it ("about 12.4%" for 12%, within 5%) is `within_tolerance`. A value the passage never states makes the claim `unsupported`, not `contradicted`. Negation is checked in the passage clause that best matches the claim, and a negation plus an opposing term cancel out. `matchScore` is a term-overlap ratio. `matchConfidence` is a heuristic from 0 to 1 and is 0 when no relevant source exists (`evidenceStatus` is `none` or `irrelevant`). Neither is a probability.
- **JudgeTrust** measures judge reliability only when the sample supports it. Scores are validated first (non-empty string judge, item, and run IDs, positions `A`/`B`, finite scores inside `scoreRange` (default 0-100), no duplicate judge/item/run/position, no missing scores), and invalid input is rejected. Judges are compared on the same item, run, and position. It reports `sampleSize`, `comparisonsCount`, `disagreementsCount`, exact agreement (`agreementScore`), `toleranceAgreement`, linearly weighted Cohen's `weightedKappa`, `metricAvailability` (with a reason for every metric it could not compute), and `limitations`. Agreement is `null` with fewer than 2 valid paired comparisons, so a single agreeing pair never reads as 100%. Kappa needs exactly 2 judges, at least 10 paired comparisons, whole-number scores, and some chance disagreement. Position bias tracks each item/judge/run scored in both position A and B, and reports the pair count, mean paired delta (A minus B), sample standard deviation, and a 95% t-interval. The interval, and `significant`, stay `null` below 5 pairs. Pairs are treated as independent trials.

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
  rubric and judge fixtures compared: 37, differences overall: 0
```

The benchmark exits `1` on any parity difference and `2` if Node can't run the TypeScript engine. `--skip-parity` skips that step. These numbers measure agreement with my own labels on a small hand-written set. Don't read them as accuracy on real model output.

## Security model

- Cloud provider API keys are sent with each request and used for that one upstream call. The app doesn't store or log them, and they are stripped from error messages, model answers, and exported reports. The server you deploy to can still see them, so use HTTPS.
- The route rejects bodies over 256 KB (declared or streamed), caps field lengths, requires `application/json`, times upstream calls out after 30 seconds, refuses upstream redirects, and returns generic error messages.
- Provider responses are validated strictly. The route accepts only the documented success shape of each provider, as JSON under 2 MB, with a non-empty text answer. Anything else becomes a generic 502.
- **Ollama is locked to one URL.** The server talks only to `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434`). A request may include `ollamaBaseUrl`, but it must resolve to exactly that origin, or the request gets a 400 and nothing is fetched. Other ports, other hosts, credentials, paths, queries, and non-http(s) schemes are all rejected. A bad `OLLAMA_BASE_URL` makes Ollama requests fail with a 500. `OLLAMA_ALLOWED_HOSTS` is no longer read.
- **Optional bearer token.** Set `RUBRICCHECK_API_TOKEN` and every request needs `Authorization: Bearer <token>` (the web app has an optional token field in step 3). Use a long random value, and note the token is checked in constant time.
- **In-memory rate limit.** Each client gets 30 requests per 60 seconds by default (`RUBRICCHECK_RATE_LIMIT`, `RUBRICCHECK_RATE_WINDOW_SECONDS`; set the limit to `0` to turn it off). Over the limit returns 429 with `Retry-After`. Failed token attempts count too. Counts live in one process's memory, so each server instance counts separately and a restart resets them. The client address is read from `X-Forwarded-For` or `X-Real-IP` only when `RUBRICCHECK_TRUST_PROXY=1`, and only the last forwarded address is used; without it every caller shares one bucket.
- The CLI escapes all dynamic text in the HTML report.
- Without `RUBRICCHECK_API_TOKEN` the endpoint is open to anyone who can reach it. Set a token or keep it on localhost, and put a real rate limiter or gateway in front of a public deployment.

See [SECURITY.md](SECURITY.md) for reporting and scope.

## Limitations

- Claim verdicts come from word, date, number, and negation overlap. Paraphrases, multi-hop reasoning, and subtle contradictions can be misjudged in both directions. On the benchmark, recall for `unsupported` claims is only 0.500: the engine often calls them `supported` or `unverifiable`.
- Rubric scoring is lexical too. Criterion relevance is shared key terms, `partial` means some required terms or values are missing, and a prohibition criterion can't see paraphrased violations. Scores are proportional (0 to `maxScore`), so a `1-5` criterion with no evidence scores 0, not 1. Negative numbers, ambiguous `MM/DD/YYYY` dates, and units (`mg` versus `psi`) aren't parsed.
- The benchmark is 50 hand-labeled cases written for this project, with one labeler. It is a regression check, not a validation study.
- Claim splitting is based on line breaks and sentence-ending punctuation and is tuned for English prose.
- The live endpoint returns one answer per call. Its tests use a mocked `fetch`, so nothing is tested against the real provider APIs.
- The web app keeps run history in the browser's `localStorage`. Nothing is stored server-side, and clearing site data erases the history.
- `next build` downloads the Geist fonts from Google Fonts, so building needs network access.
- Tested locally on Windows with Python 3.15.2 and Node 26. CI uses Python 3.12 and Node 22 on Linux. I haven't tested older Python versions.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md). Licensed under the [MIT License](LICENSE).
