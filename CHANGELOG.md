# Changelog

All notable changes are listed here, newest first.

## Unreleased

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
