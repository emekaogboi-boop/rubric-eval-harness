# RubricCheck

RubricCheck scores LLM answers against a rubric and a set of source passages. It lints the rubric, labels each claim in an answer as `supported`, `contradicted`, `unsupported`, or `unverifiable` with the quoted source passage, and reports how much a set of judge scores can be trusted. It has a Next.js web app and a standard-library Python CLI that works offline with no API keys.

The claim checks are a lexical heuristic, not an LLM or semantic entailment. They are fast and repeatable, and they are wrong some of the time (see [Limitations](#limitations)).

## Screenshots

![RubricCheck dashboard overview](docs/screenshots/dashboard-overview.png)

![RubricCheck full workflow](docs/screenshots/full-workflow.png)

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
python -m unittest                  # 83 tests
python benchmarks/run_benchmark.py  # accuracy, confusion matrix, per-criterion stats, parity
npm test                            # 62 tests for the engine, judge import, live endpoint, security, redaction, and reports
npm run lint
npm run build
```

The dashboard also shows the percentage of fully supported claims. After editing inputs, rerun the evaluation before exporting a report.

CI runs `python benchmarks/run_benchmark.py --enforce-baseline` and requires accuracy ≥ 0.90, macro F1 ≥ 0.85 and unsupported recall ≥ 0.50. A quality failure alone returns exit code 3.

The same five checks run in CI on every push and pull request ([ci.yml](.github/workflows/ci.yml)). `npm test` uses Node's built-in test runner, so it needs Node 22.18+ and no extra packages.

## Web app

The page is a three-step workflow. The header has the brand, a **Preset** menu, and a light/dark toggle. The left side holds the inputs as three tabs: **1 Rubric** (criteria, weights, score scale, and the RubricDoctor health check), **2 Evidence** (the source passages), and **3 Model output** (the prompt and one or two outputs, pasted or generated live). Below the tabs there is one primary button, **Run Evaluation**, and a separate row of secondary actions: **Load Sample**, **Reset**, and **Export Report** (HTML or JSON).

The right side is the results dashboard. It opens with the overall score ring and three summary cards (rubric score, claim verification score, judge reliability), then three collapsible panels: the per-criterion scorecard, the claim-by-claim evidence trace, and judge reliability with position bias. Each number has a one-line plain-English caption. Results are computed by `evaluateAnswer` from `lib/engine.ts`, the same code the benchmark checks against Python.

**Judge reliability and position bias panel.** The full-width card at the bottom of the page analyses judge scores you bring; the app never generates them. Paste JSON, upload a `.json` file, or load a sample trial (balanced crossover, too few items, fixed order only, and an invalid one that shows validation). Input is an array of `{ judgeId, itemId, score }` objects, optionally with `runId`, `position` (`A`/`B`), `trialId`, and `order` (`AB`/`BA`), or an object whose only key is `scores`. The score range and tolerance are set in the fields under the editor, and an unknown key in a wrapper object is rejected rather than ignored. The input is validated on every edit by `analyzeJudgeTrust` from `lib/engine.ts` (the benchmark checks it against the Python engine), and the first problem is shown as an error (for example `Judge score at index 1 is 140, outside the allowed range 0 to 100.`); nothing is analysed or estimated until the input is valid. Limits: 1,000,000 characters and 20,000 scores. When the input is valid the panel shows exact agreement, tolerance agreement, weighted kappa, and position bias, each with an **Available** or **Not available** badge and the engine's reason when it is unavailable, then the paired position-bias results (mean A minus B, standard deviation, 95% interval, AB/BA counts, a per-pair table of the first 20 pairs) and two lists of limitations: the ones the engine found in your data and the ones that always apply. The summary card in the dashboard shows exact agreement once scores are imported, labelled as coming from the imported scores, not from the answer being scored. The panel is read-only analysis: imported scores are not saved, not added to history, and not included in exported reports, which still say judge trust was not measured.

### Theme and colors

All colors are CSS variables defined at the top of `app/globals.css`, in a light set and a dark set. Dark applies when the OS prefers it, or when you press the header toggle, which stores your choice in `localStorage` and wins over the OS setting. No component or report contains a hex value. The one exception is `app/icon.svg`, the browser-tab icon: a standalone file can't read the page's CSS, so it declares `--primary`, `--accent`, and `--on-primary` once in its own `:root` with the same values as the light theme. The header mark (`BrandMark` in `app/components/ui.tsx`) is the same geometry, three rubric bars and a check badge, and reads `--primary`, `--accent`, and `--on-primary` from the page, so it follows the theme. Indigo is the only accent: the one primary button, links, focus rings, selected tabs, and the score arc. Cyan is decorative only (the ring highlight, the header glow, a status dot). Green, red, amber, and slate appear only on verdict pills, and every pill has an icon and a text label. Focus rings are 2px solid `--primary`, controls are at least 40px tall, and animations stop under `prefers-reduced-motion`.

Contrast, measured against the exact token values (WCAG 2.x ratios):

- Body text, secondary text, links, and every verdict pill (text on its tinted background, 7.7:1 to 9.5:1) pass AA in both themes.
- Four pairs fall short. Light `--text-muted` on `--surface-sunken` is 4.32:1, so muted text is only used on `--bg` and `--surface`, and sunken surfaces such as table headers use `--text-secondary` (7.1:1). Dark white-on-`--primary-hover` is 4.47:1 (AA needs 4.5) and shows only while hovering the primary button. Dark `--primary` focus rings are 2.83:1 on `--surface` and 3.07:1 on `--bg` (3:1 is the target for non-text), so use `--link` for `--focus-ring` in the dark block if you need to clear it. Input borders (`--border-strong`) are 1.6:1 to 1.8:1 against their surface; fields carry a visible label and a sunken fill, but the edge alone is under 3:1.

The standalone HTML report has no colors of its own. It uses the reader's system colors, so it follows their light or dark setting.

## Architecture

- `engine/evaluator.py` is the Python engine. `cli/evaluate.py` wraps it as EvalGuard CI.
- `lib/engine.ts` is the same logic in TypeScript for the web app. `lib/types.ts` holds the shared types and `lib/presets.ts` holds three illustrative sample suites (financial earnings, medical/policy compliance, Python bug fix). The sample answers and evidence are made up, not live model output.
- `app/` is the Next.js App Router UI. `app/components/ui.tsx` holds the reusable primitives (Button, StatusPill, Card, ScoreRing, BrandMark, RubricTable and RubricRow, Input, Textarea, Select, Tabs, Disclosure, and the empty, loading, and error states). `app/components/judge-trust-panel.tsx` is the JudgeTrust import panel; `lib/judge-input.ts` parses and validates its input and `lib/judge-presets.ts` holds the sample trials. `app/api/evaluate-live/route.ts` is the only server endpoint. It hands the request to `lib/live-evaluation.ts`, which forwards one prompt to OpenAI, Anthropic, Gemini, or an Ollama server and returns the model's text.
- `lib/report.ts` builds the JSON and HTML reports, and `lib/redact.ts` removes secrets from them and from error text.
- `benchmarks/` holds the labeled cases, the parity fixtures, and the runner. `tests/` holds the Python unit tests and the Node tests (`*.test.mjs`).

The engine has four parts:

- **RubricDoctor** lints a rubric and suggests rewrites. It reports vague wording, missing negative constraints, `duplicate_criterion_id` (one warning per reused ID), and `weight_mismatch` (criteria with a missing, non-finite, or non-positive weight, or a total that differs from `totalWeight`). Duplicate IDs and bad weights are separate warnings. A rewrite that adds a "do not ..." clause draws it from the criterion itself: the quantities it names, else its key terms (scoped to `evidenceSourceIds` when set), else a generic fallback.
- **Rubric scoring** evaluates every criterion on its own against the answer's claims and the sources. Each criterion reports `criterionId`, `weight`, `maxScore`, `achievedScore`, `normalizedScore`, `weightedContribution`, `status` (`satisfied`, `partial`, `missing_evidence`, `contradicted`), `explanation`, `supportingEvidence`, `missingEvidence`, and `relevantClaimIds`. A criterion only earns credit for claims the sources back, so missing or irrelevant evidence scores 0. Criteria can set `expectedOutcome` (scored in place of the description) and `evidenceSourceIds` (limits which sources count). Criteria that start with a prohibition ("Do not ...") fail when a claim makes the prohibited statement. Negation is checked in the clause that carries the prohibited terms (clauses split on commas, semicolons, colons, and "but", "while", and similar), so a "not" in an unrelated clause can't excuse a violation. When the terms are spread across clauses, the whole claim is judged.
- **ClaimGuard** splits an answer into claims and compares each with the closest source passage on shared terms, dates, percentages, currency amounts, numbers, negations, and a short antonym list. Values are compared by meaning, so `0.50` equals `0.5`, `$2.4 billion` equals `2,400 million dollars`, and `3 March 2024` equals `March 3, 2024`. A claim that rounds a source value (`$2.4 billion` for `$2.43 billion`) or hedges it ("about 12.4%" for 12%, within 5%) is `within_tolerance`. A value the passage never states makes the claim `unsupported`, not `contradicted`. Negation is checked in the passage clause that best matches the claim, and a negation plus an opposing term cancel out. `matchScore` is a term-overlap ratio. `matchConfidence` is a heuristic from 0 to 1 and is 0 when no relevant source exists (`evidenceStatus` is `none` or `irrelevant`). Neither is a probability.
- **JudgeTrust** measures judge reliability only when the sample supports it. Scores are validated first (non-empty string judge, item, and run IDs, positions `A`/`B`, finite scores inside `scoreRange` (default 0-100), no duplicate judge/item/run/position, no missing scores), and invalid input is rejected. Judges are compared on the same item, run, and position. It reports `sampleSize`, `comparisonsCount`, `disagreementsCount`, exact agreement (`agreementScore`), `toleranceAgreement`, linearly weighted Cohen's `weightedKappa`, `metricAvailability` (with a reason for every metric it could not compute), and `limitations`. Agreement is `null` with fewer than 2 valid paired comparisons, so a single agreeing pair never reads as 100%. Kappa needs exactly 2 judges, at least 10 paired comparisons, whole-number scores, and some chance disagreement. Position bias is analysed per (item, judge) so repeated trials are not counted as independent observations. Every score may carry a `trialId` (lets one judge score the same item and position more than once), a `runId`, a `position` (`A`/`B`), and an `order` (`AB` or `BA`, which position was shown first in a randomized crossover). Scores in the same (item, judge) are averaged within each position, then one paired difference (A minus B) is taken per (item, judge). The report gives `sampleSize` (those independent pairs), `itemCount`, `observationCount` (raw scores averaged in), `unpairedCount`, `orderCounts`, the per-pair `units`, the mean delta, the sample standard deviation, and a 95% t-interval. The interval, and `significant`, stay `null` unless there are at least 5 pairs from at least 5 distinct items; a fixed presentation order, repeated trials, and several judges scoring the same items are each called out in `limitations`. Without `trialId`, a repeated judge/item/run/position is still rejected as a duplicate; with it, repeated scores in a non-position cell are averaged per judge before agreement is computed.

Three scores stay separate: `rubricScore` (weighted criterion scores, 0-100, `null` without a rubric), `claimVerificationScore` (weighted average on a 0–100 scale with 100 for supported, 50 for unverifiable, 25 for unsupported and 0 for contradicted), and `overallQualityScore` (0.6 × rubric + 0.4 × claim verification, or the claim score when there is no rubric).

A suite with several model outputs gets the lowest individual `overallQualityScore` as its CI score, so one weak answer can't hide behind strong ones.

**Evaluation modes.** Scoring is always deterministic and offline. Every result carries `evaluationMode` and a `scoreProvenance` map that labels `claimVerificationScore`, `rubricScore`, and `overallQualityScore` as `deterministic_evidence`, and each criterion has `provenance: "deterministic_evidence"`. The default mode is `deterministic`. In `model_judge` mode you supply metadata from an outside judge (`evaluationMode: "model_judge"` on the suite and a `modelJudge` object with `provider`, `model`, and optionally `promptVersion`, `score` from 0 to 100, and `rationale` on each model output). The engine never calls a model. It reports that metadata as `modelJudge` with `provenance: "model_judge"` and `affectsScore: false`, and it never blends it into any score. `model_judge` without metadata, or metadata without `model_judge`, is rejected.

The Python and TypeScript engines must produce identical output. The benchmark enforces this by running `lib/engine.ts` through Node on every input. Both engines echo each record's `id`, and the benchmark checks section names, record counts, ID order, and per-record key sets before it compares any values. A missing, extra, reordered, or differently shaped record stops the run instead of being zipped against the wrong partner.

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

Confusion matrix (rows expected, columns predicted):
expected \ got  supported  contradicted  unsupported  unverifiable  claim_count_mismatch
supported              15             0            0             0                     0
contradicted            0            20            0             0                     0
unsupported             2             0            4             2                     0
unverifiable            0             0            0             8                     0

Misclassified claims (4):
  U01: expected unsupported, got unverifiable
  U02: expected unsupported, got unverifiable
  U03: expected unsupported, got supported
  U06: expected unsupported, got supported

TypeScript/Python parity:
  verdicts identical: 73/73 answers
  quality scores identical: 73/73 answers (claim, rubric, overall)
  full results identical: 73/73 answers
  rubric and judge fixtures compared: 51, differences overall: 0
```

The runner also prints a per-criterion table and a JudgeTrust fixture table (one row per fixture with its pairs, agreement, kappa, position-bias pair count, mean delta, and interval); both are left out above. The 51 fixtures include 11 crossover and trial-validation cases. Python unit tests: 83 pass. `npm test`: 62 pass.

The benchmark exits `1` on any parity difference or misaligned output (wrong record count, missing, extra, or reordered IDs, or differing key sets) and `2` if Node can't run the TypeScript engine. `--skip-parity` skips that step. These numbers measure agreement with my own labels on a small hand-written set. Don't read them as accuracy on real model output.

## Security model

- Cloud provider API keys are sent with each request and used for that one upstream call. The app doesn't store or log them, and they are stripped from error messages, model answers, and exported reports. The server you deploy to can still see them, so use HTTPS.
- The route rejects bodies over 256 KB (declared or streamed), caps field lengths, requires `application/json`, times upstream calls out after 30 seconds, refuses upstream redirects, and returns generic error messages.
- Provider responses are validated strictly. The route accepts only the documented success shape of each provider, as JSON under 2 MB, with a non-empty text answer. Anything else becomes a generic 502.
- **Ollama is locked to one URL.** The server talks only to `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434`). A request may include `ollamaBaseUrl`, but it must resolve to exactly that origin, or the request gets a 400 and nothing is fetched. Other ports, other hosts, credentials, paths, queries, and non-http(s) schemes are all rejected. A bad `OLLAMA_BASE_URL` makes Ollama requests fail with a 500. `OLLAMA_ALLOWED_HOSTS` is no longer read.
- **Bearer token, required in production.** Set `RUBRICCHECK_API_TOKEN` and every request needs `Authorization: Bearer <token>` (the web app has an optional token field in step 3). Use a long random value; the token is checked in constant time. When `NODE_ENV=production` and no token is set, the endpoint refuses every request with a 503 until you set one, or set `RUBRICCHECK_ALLOW_UNAUTHENTICATED=1` to run open on purpose (only the exact value `1` counts). That opt-out never loosens a configured token. Outside production the token stays optional.
- **Rate limit.** Each client gets 30 requests per 60 seconds by default (`RUBRICCHECK_RATE_LIMIT`, `RUBRICCHECK_RATE_WINDOW_SECONDS`; set the limit to `0` to turn it off). Over the limit returns 429 with `Retry-After`. Rejected auth attempts count too, because the limiter runs first. By default counts live in one process's memory, so each server instance counts separately and a restart resets them. For a shared limit across instances, set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (the Vercel KV names `KV_REST_API_URL` and `KV_REST_API_TOKEN` work too). The URL must be a plain `https://` origin or it is ignored. If the store is unreachable or answers oddly, that request is counted in memory instead, so limiting never switches off. `RateLimitStore` in `lib/live-evaluation.ts` is the interface for plugging in another backend. The client address is read from `X-Forwarded-For` or `X-Real-IP` only when `RUBRICCHECK_TRUST_PROXY` is `1` or `true`, and only the last forwarded address is used; without it every caller shares one bucket.
- The CLI escapes all dynamic text in the HTML report.
- Outside production, with no token, the endpoint is open to anyone who can reach it. Keep it on localhost, and put a gateway in front of a public deployment if you need strict quotas.

### Deploying behind a reverse proxy (Vercel)

- Set `RUBRICCHECK_TRUST_PROXY=true` when the app runs behind a reverse proxy like Vercel. Each visitor then gets their own rate-limit bucket, keyed on the client address the proxy forwards. Without it, every caller falls into the single `"shared"` bucket, so one noisy client can use up the limit for everyone.
- In production, `/api/evaluate-live` needs either `RUBRICCHECK_API_TOKEN` or `RUBRICCHECK_ALLOW_UNAUTHENTICATED=1`. With neither set, the endpoint answers every request with a 503.

See [SECURITY.md](SECURITY.md) for reporting and scope.

## Limitations

- Claim verdicts come from word, date, number, and negation overlap. Paraphrases, multi-hop reasoning, and subtle contradictions can be misjudged in both directions. On the benchmark, recall for `unsupported` claims is only 0.500: the engine often calls them `supported` or `unverifiable`.
- Rubric scoring is lexical too. Criterion relevance is shared key terms, `partial` means some required terms or values are missing, and a prohibition criterion can't see paraphrased violations or a negation that shares a clause with the prohibited terms ("no one doubts revenue growth will continue"). Scores are proportional (0 to `maxScore`), so a `1-5` criterion with no evidence scores 0, not 1. Negative numbers, ambiguous `MM/DD/YYYY` dates, and units (`mg` versus `psi`) aren't parsed.
- The benchmark is 50 hand-labeled cases written for this project, with one labeler. It is a regression check, not a validation study.
- The position-bias interval treats each (item, judge) pair as one observation. When several judges score the same items, those pairs are correlated, so the interval is usually narrower than it should be. The engine and the web panel flag this, but they don't correct for it. For a defensible interval, score each item with one judge per position, or analyse per-item means. The `weightedKappa`, agreement, and interval figures describe the scores you supplied; they don't show that any judge is accurate.
- The sample trials in the judge panel are made-up numbers, and the judge panel's tests check wiring and validation, not statistical power.
- Claim splitting is based on line breaks and sentence-ending punctuation and is tuned for English prose.
- The live endpoint returns one answer per call. Its tests use a mocked `fetch`, so nothing is tested against the real provider APIs.
- The web app keeps run history in the browser's `localStorage`. Nothing is stored server-side, and clearing site data erases the history.
- `next build` downloads the Geist fonts from Google Fonts, so building needs network access.
- Tested locally on Windows with Python 3.15.2 and Node 26. CI uses Python 3.12 and Node 22 on Linux. I haven't tested older Python versions.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md). Licensed under the [MIT License](LICENSE).

## GitHub Actions integration

Use this workflow in a repository containing a suite like [sample.json](sample.json). Replace FULL_COMMIT_SHA with the reviewed 40-character revision that contains action.yml. The runner needs Bash and Python 3.12. No provider credentials are needed.

```yaml
name: Answer quality
on: [pull_request, push]
permissions:
  contents: read
jobs:
  evaluate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - uses: emekaogboi-boop/rubric-eval-harness@FULL_COMMIT_SHA
        id: check
        with:
          suite: sample.json
          min-score: '85'
```

The action fails below the threshold and writes the score to the run summary. Outputs are `score`, `passed` and `reports` (temporary directory with report.json and report.html). Reports may contain private evaluation data. They are not uploaded automatically. Configure the job as a required check in your repository if you want it to block merges.

## Synthetic challenge set

Run `python benchmarks/run_benchmark.py --cases benchmarks/challenge.json` for 60 additional examples in 15 groups. Each group shares one source across four verdicts. Labels are AI-authored and pending independent review. CI checks engine parity and reports these metrics separately. Only the original benchmark enforces quality thresholds.
