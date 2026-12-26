# Changelog

All notable changes are listed here, newest first.

## Unreleased

### Studio and automation

- Added an interactive landing page, six studio presets, comparison thresholds and human review history.
- Added local profile snapshots and batch evaluation for CSV, JSON and JSONL.
- Added a reusable GitHub Action, browser tests and a separate synthetic challenge set.
- Improved quantity alignment, mass comparisons, temperature signs and detection of unsupported qualifiers.


### Added (web app: JudgeTrust and position-bias workflow)
- A full-width **Judge reliability and position bias** panel (`app/components/judge-trust-panel.tsx`).
  Paste JSON, upload a `.json` file, or load a sample trial (balanced crossover, too few
  items, fixed order only, invalid input). The input is validated on every edit by
  `analyzeJudgeTrust`, and the first problem is shown as an error with its score index.
  Nothing is analysed until the input is valid.
- Results show exact agreement, tolerance agreement, weighted kappa, and position bias, each
  with an Available or Not available badge and the engine's reason. Position bias shows the
  paired A minus B mean, standard deviation, 95% interval (only with 5 or more pairs from 5 or
  more items), AB/BA counts, and a per-pair table. Limitations the engine found in the data
  are listed next to the statistical limits that always apply.
- Score range and tolerance fields, a 1,000,000-character and 20,000-score input cap, and a
  strict wrapper format (an array, or an object with only `scores`).
- `lib/judge-input.ts` (parse and validate, never throws), `lib/judge-presets.ts` (made-up
  sample trials), and `tests/judge-input.test.mjs` (8 tests, including a check that the panel,
  primitives, and page contain no hard-coded colors).
- The dashboard's judge reliability card shows exact agreement once scores are imported,
  labelled as coming from the imported scores. Exported reports are unchanged and still say
  judge trust was not measured.
- A geometric brand mark: `app/icon.svg` for the browser tab and a `BrandMark` component in
  the header. The header mark reads `--primary`, `--accent`, and `--on-primary`; the standalone
  SVG declares those three values once in its own `:root` because it can't read page CSS.
- `npm test` grew from 54 to 62 tests.

### Changed (JudgeTrust position bias, both languages)
- Position-bias analysis now supports randomized crossover tracking. Judge scores accept
  `trialId`, `runId`, `position`, and `order` (`AB` or `BA`). Repeated trials of one
  (item, judge) are averaged per position before the paired difference, so they count as
  one independent pair. `positionBias.trials` is replaced by `units`, with `itemCount`,
  `observationCount`, and `orderCounts` added.
- The 95% interval and `significant` are reported only with at least 5 independent pairs
  from at least 5 distinct items. Otherwise they stay `null` and `metricAvailability`
  says why. Limitations now flag repeated trials, judges sharing items, and a fixed
  presentation order.
- Repeated scores from one judge in a non-position cell are averaged before agreement and
  kappa. Duplicate detection includes `trialId`.
- `lib/engine.ts` and `engine/evaluator.py` still produce identical output; the parity
  fixtures now cover crossover trials and trial validation.

### Security (public API deployment)
- With `NODE_ENV=production` and no `RUBRICCHECK_API_TOKEN`, the endpoint now refuses
  every request (503) unless `RUBRICCHECK_ALLOW_UNAUTHENTICATED=1` is set. The opt-out
  never weakens a configured token.
- Distributed rate limiting through Upstash Redis REST (`UPSTASH_REDIS_REST_URL`,
  `UPSTASH_REDIS_REST_TOKEN`, or the `KV_REST_API_*` names), behind a `RateLimitStore`
  interface. It falls back to the in-memory limiter when the store is unset, misconfigured,
  unreachable, or returns an unexpected reply.
- New `tests/security.test.mjs` covers unauthenticated production requests, concurrent
  bursts, forged forwarding headers, token guessing, the distributed limiter and its
  fallbacks, SSRF through Ollama URLs, model names, provider fields, and redirects.
- Python tests grew from 77 to 83 and `npm test` from 32 to 54.

### Changed (engine, both languages)
- Prohibition criteria ("Do not ...") check negation in the clause that carries the
  prohibited terms, so a "not" in an unrelated clause no longer masks a violation. When
  the terms are spread across clauses, the whole claim is judged as before.
- RubricDoctor reports reused criterion IDs as a new `duplicate_criterion_id` warning
  (one per ID). `weight_mismatch` now covers only invalid weights and a total that
  differs from `totalWeight`, and its message lists the offending criteria.
- Negative-constraint rewrites and suggested fixes are built from the criterion's own
  quantities, key terms, and `evidenceSourceIds` instead of one generic sentence.
- Every result carries `evaluationMode` and `scoreProvenance`, and every criterion has
  `provenance`. `deterministic` stays the default. `model_judge` mode accepts optional
  outside-judge metadata (`modelJudge`) that is reported as advisory and never changes a
  score. Reports and the results dashboard state the mode.
- Rubric warnings gain a one-click fix for duplicate criterion IDs in the web app.

### Changed (benchmark)
- Both engines echo each record's `id`. `benchmarks/run_benchmark.py` now checks section
  names, record counts, ID order, and key sets before comparing, and fails with a clear
  message (exit `1`) on a missing, extra, reordered, or differently shaped record.
- Parity fixtures cover prohibition masking, duplicate IDs, context-aware rewrites, and
  both evaluation modes, crossover trials, and trial validation (73 answers, 51 rubric
  and judge fixtures).
- Benchmark results for this release (Python 3.15.2, Node 26.13.1): accuracy 0.922 (47/51
  labeled claims), macro precision 0.921, recall 0.875, F1 0.873; `unsupported` recall is
  0.500. TypeScript/Python parity is identical on 73/73 answers and 51 rubric and judge
  fixtures, with 0 differences. Accuracy did not change from the previous release.
- Python tests grew from 47 to 77 and `npm test` from 25 to 32 (new `tests/engine.test.mjs`).

### Security
- The live endpoint's Ollama access is pinned to the exact `OLLAMA_BASE_URL` origin.
  Request-supplied URLs must match it, so other localhost ports, internal hosts, and
  metadata addresses are rejected before any network call. `OLLAMA_ALLOWED_HOSTS` is
  removed.
- Optional bearer-token auth (`RUBRICCHECK_API_TOKEN`) and an in-memory per-client rate
  limit (`RUBRICCHECK_RATE_LIMIT`, `RUBRICCHECK_RATE_WINDOW_SECONDS`,
  `RUBRICCHECK_TRUST_PROXY`) with 401, 415, and 429 responses.
- Provider responses are validated against each provider's documented success shape,
  limited to 2 MB of JSON, and oversized answers are flagged with `truncated`.
- API keys, tokens, and credential-shaped strings are stripped from error messages,
  model answers, and the exported JSON and HTML reports (`lib/redact.ts`).
- `npm test` runs 25 Node tests covering SSRF payloads, invalid ports, oversized
  bodies, rate limits, auth, malformed provider replies, and report redaction.

### Changed (web app)
- Rebuilt the UI as a three-step workflow: header (brand, preset menu, light/dark
  toggle), input tabs (Rubric, Evidence, Model output) with one primary
  **Run Evaluation** button and separate Load Sample, Reset, and Export Report actions,
  and a results dashboard (score ring, summary cards, collapsible scorecard, evidence
  trace, and judge-reliability panels) with plain-English captions.
- The web app now scores with `evaluateAnswer` from `lib/engine.ts`, so it shows the
  same rubric, claim, and overall scores as the CLI instead of its own formula.
- Light and dark design tokens live in `app/globals.css` (OS preference plus a manual
  toggle); components and reports contain no hard-coded colors.
- Reusable UI primitives in `app/components/ui.tsx`.
- Exported reports now include the per-criterion scorecard. The HTML report uses system
  colors, and run history is no longer included in exports.
- `lib/live-evaluation.ts` now holds the endpoint logic; `route.ts` is a thin wrapper.
  `tsconfig.json` enables `allowImportingTsExtensions` so Node can run those files in tests.

### Added
- JudgeTrust reports `comparisonsCount`, `toleranceAgreement`, linearly weighted
  Cohen's `weightedKappa` (exactly 2 judges, 10+ comparisons, whole-number scores),
  `metricAvailability`, and `limitations`.
- Paired position-bias trials per item/judge/run with mean delta, standard deviation,
  and a 95% t-interval that appears only with 5 or more pairs.
- The benchmark prints a confusion matrix, per-criterion stats, and a JudgeTrust
  fixture table, and the parity check covers judge validation errors.
- Per-criterion rubric scoring in both engines (`evaluateRubric` / `evaluate_rubric`).
  Each criterion reports weight, max/achieved/normalized score, weighted contribution,
  status, explanation, supporting and missing evidence, and relevant claim IDs.
  Criteria accept optional `expectedOutcome` and `evidenceSourceIds`.
- `rubricScore`, `claimVerificationScore`, and `overallQualityScore` as separate scores.
- ClaimGuard parses dates, percentages, currency amounts (with `thousand`/`million`/
  `billion` scales), and plain numbers, with rounding and hedge tolerances.
  Claims now carry `matchConfidence`, `evidenceStatus`, and `quantityChecks`.
- Parity fixtures for dates, percentages, currency, tolerances, negation flips, and
  rubric scoring.
- GitHub Actions workflow (`.github/workflows/ci.yml`) that runs Python unit tests,
  the benchmark with TypeScript parity, a CLI smoke test, ESLint, and the Next.js
  production build on every push and pull request.
- 50-case labeled benchmark (`benchmarks/cases.json`) with per-verdict precision,
  recall, and F1, and a Python/TypeScript parity check
  (`benchmarks/run_benchmark.py`, `benchmarks/parity_fixtures.json`).
- Unit tests for rubric linting, claim verdicts, judge trust, suite scoring, invalid
  input, HTML escaping, rounding, CLI exit codes, and engine parity.
- `LICENSE` (MIT), `SECURITY.md`, `CONTRIBUTING.md`.

### Changed
- **Breaking:** `JudgeTrust` is statistically guarded in both engines. `agreementScore`
  is `null` (never 100) with fewer than 2 valid paired comparisons. `sampleCount` and
  `disagreementCount` are now `sampleSize` and `disagreementsCount`, and
  `positionBiasDetected` / `positionScoreDelta` are replaced by `positionBias`.
  Judge scores are validated (IDs, run IDs, positions, score range, duplicates,
  missing values) and rejected when invalid. `analyzeJudgeTrust` takes optional
  `scoreRange` and `tolerance`.
- `qualityScore` is now `claimVerificationScore`, `calculateQualityScore` is now
  `calculateClaimVerificationScore`, and a suite's CI score is the lowest
  `overallQualityScore` (identical to the claim score when there is no rubric).
- `matchScore` is the raw term-overlap ratio (it was clamped to 0.5-0.99) and is
  reported as 0 when nothing matched. A claim value missing from the closest passage
  is now `unsupported` instead of `contradicted`.
- Negation is checked in the best-matching passage clause, covers `n't` contractions
  and curly apostrophes, and cancels against an opposing term. The antonym list grew.
- CLI exits `2` on unreadable or malformed suites and `3` when a report cannot be
  written, and validates `--min-score` is between 0 and 100.
- `app/api/evaluate-live/route.ts` validates the request shape, caps body and field
  sizes, times out upstream calls after 30 seconds, refuses upstream redirects,
  returns generic errors, and restricts Ollama hosts to loopback unless listed in
  `OLLAMA_ALLOWED_HOSTS`.
- A suite with several model outputs is scored by its lowest answer score.
- README rewritten to match verified commands and measured benchmark results.

### Fixed
- The Python and TypeScript engines now produce identical results on all benchmark
  and parity inputs.
- `AGENTS.md` and `__pycache__/` are ignored by git.

## 0.1.0

- Initial RubricCheck harness: Next.js web app, Python engine, and EvalGuard CI CLI.
