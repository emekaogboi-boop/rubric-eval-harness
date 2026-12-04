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

The engine has three parts:

- **RubricDoctor** lints a rubric and suggests rewrites.
- **ClaimGuard** splits an answer into claims and compares each with the closest source passage on shared terms, numbers, negations, and a short antonym list. `matchScore` is a term-overlap ratio, not a probability.
- **JudgeTrust** computes agreement, score variance, and position bias from judge scores.

A suite with several model outputs gets the lowest individual answer score as its CI score, so one weak answer can't hide behind strong ones.

The Python and TypeScript engines must produce identical output. The benchmark enforces this by running `lib/engine.ts` through Node on every input.

## Benchmark results

`benchmarks/cases.json` has 50 cases (51 labeled claims) covering supported facts, numeric contradictions, negation flips, unsupported extrapolations, unverifiable claims, and edge cases. I labeled each case by reading it, not from engine output. Some cases deliberately expose known misses.

Output of `python benchmarks/run_benchmark.py` (Python 3.15.2, Node 26.13.1):

```text
Cases: 50   Labeled claims: 51
Accuracy: 0.863 (44/51)

Verdict        Support  Precision   Recall      F1
supported           15      0.778    0.933   0.848
contradicted        20      0.947    0.900   0.923
unsupported          8      1.000    0.500   0.667
unverifiable         8      0.800    1.000   0.889
macro avg                   0.881    0.833   0.832

Misclassified claims (7):
  G04: expected contradicted, got supported
  U01: expected unsupported, got unverifiable
  U02: expected unsupported, got unverifiable
  U03: expected unsupported, got supported
  U06: expected unsupported, got supported
  E06: expected contradicted, got supported
  E07: expected supported, got contradicted

TypeScript/Python parity:
  verdicts identical: 60/60 answers
  quality scores identical: 60/60 answers
  full results identical: 60/60 answers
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

- Claim verdicts come from word, number, and negation overlap. Paraphrases, multi-hop reasoning, and subtle contradictions can be misjudged in both directions. On the benchmark, recall for `unsupported` claims is only 0.500: the engine often calls them `supported` or `unverifiable`.
- The benchmark is 50 hand-labeled cases written for this project, with one labeler. It is a regression check, not a validation study.
- Claim splitting is based on line breaks and sentence-ending punctuation and is tuned for English prose.
- The live endpoint returns one answer per call. It has no automated tests against the real provider APIs.
- The web app keeps run history in the browser's `localStorage`. Nothing is stored server-side, and clearing site data erases the history.
- `next build` downloads the Geist fonts from Google Fonts, so building needs network access.
- Tested locally on Windows with Python 3.15.2 and Node 26. CI uses Python 3.12 and Node 22 on Linux. I haven't tested older Python versions.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md). Licensed under the [MIT License](LICENSE).
