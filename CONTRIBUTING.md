# Contributing

## Setup

You need Python 3 and Node.js 22.18 or newer. The Python engine uses only the
standard library, so there is nothing to `pip install`. CI runs Python 3.12 and
Node 22.

```bash
npm install
```

## Checks to run before you push

Run the core checks before pushing. CI also tests the composite action and the studio in Chrome.

```bash
python -m unittest
python benchmarks/run_benchmark.py --enforce-baseline
python benchmarks/run_benchmark.py --cases benchmarks/challenge.json
npm test
npm run lint
npm run build
```

## Keep the two engines in sync

The scoring logic exists twice: `engine/evaluator.py` (Python, used by the CLI) and
`lib/engine.ts` (TypeScript, used by the web app). They must return identical
results. If you change one, change the other, then run
`python benchmarks/run_benchmark.py`. It runs `lib/engine.ts` through Node on every
benchmark case and fixture and exits `1` on any difference.

## Benchmark cases

`benchmarks/cases.json` labels are written by reading each case, never copied from
engine output. If you add a case, label it first, then run the benchmark. Don't
relabel a case to make a miss go away. If the engine gets a case wrong, leave the
label and the miss in place. Cases that expose known heuristic limits are
intentional.

## Pull requests

- Keep a change focused on one thing.
- Add or update a test in `tests/test_engine.py` for behavior you change.
- Update `README.md` and `CHANGELOG.md` if commands, metrics, or behavior change.
  If the benchmark numbers move, paste the new output into the README.
- Don't commit `.env*` files, API keys, or generated reports
  (`evaluation-report.*`).
