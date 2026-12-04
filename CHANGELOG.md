# Changelog

All notable changes are listed here, newest first.

## Unreleased

### Added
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
