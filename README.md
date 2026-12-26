# RubricCheck

**Evaluate model answers against source material, inspect disputed claims, and catch regressions in pull requests.**

[Try a local example](#run-locally) · [Benchmark results](#benchmark-results) · [GitHub Action](#github-actions-integration) · [Security](SECURITY.md) · [MIT license](LICENSE)

![RubricCheck landing page with an interactive claim check](docs/screenshots/home.png)

A release says subscription revenue grew by **12%**. A generated answer says **21%**. RubricCheck flags the discrepancy and shows the passage it used. Change the figure on the landing page to see the verdict update.

The browser studio and Python CLI use deterministic rules. Both work with pasted answers without an account, provider key or paid inference service. The engine matches text and quantities. A high score still needs human judgment.

## Explore the studio

1. Open **Studio**, select one of six presets and click **Run sample evaluation**.
2. Open **Compare outputs** to inspect criterion scores and adjust the allowed score drop or increase in unsupported claims.
3. Select **Evidence** and expand a claim. Review the quoted passage, accept the verdict or record a correction with a reason.
4. Export the original report as HTML or JSON, or download the separate review JSON to preserve decisions and revised scores.

![Studio showing the rubric editor, evaluation scores and evidence workflow](docs/screenshots/dashboard-overview.png)

| Workflow | What you can inspect |
| --- | --- |
| Rubric design | Criteria, weights, scoring scale and warnings about ambiguous instructions |
| Claim review | Supported, contradicted, unsupported and unverifiable statements with evidence where available |
| Judge reliability | Agreement, weighted kappa and position bias from imported judge scores |
| Batch evaluation | Per-record errors, retryable runs, paired score differences and JSON export |
| Saved workspaces | Optional encrypted browser snapshots of inputs, results, rubrics, reviews and datasets |

## Run locally

Use Python 3.12 and Node.js 22.18 or later. The Python engine uses the standard library.

**Browser studio**

```bash
npm ci
npm run dev
```

Open [the landing page](http://localhost:3000) or [the studio](http://localhost:3000/studio). The production build downloads Geist fonts.

**Offline evaluation**

```bash
python cli/evaluate.py --suite sample.json --min-score 85
```

The [sample suite](sample.json) demonstrates the CLI schema. The default outputs are `evaluation-report.json` and `evaluation-report.html`. Override them with `--json-report` and `--html-report`.

| Exit | Meaning |
| --- | --- |
| 0 | Score meets the minimum |
| 1 | Score below the minimum |
| 2 | Invalid suite or argument |
| 3 | Report write failed |

## Batch input

In **Batch**, upload a CSV, a JSON array, or JSONL with one object per line. The following example is a complete CSV file.

```csv
id,prompt,evidence,answer,candidate
1,What was the growth rate?,Revenue grew by 12%.,Revenue grew by 21%.,Revenue grew by 12%.
```

Only `evidence` and `answer` are required. Each record uses the current studio rubric. Paired averages include only rows with both answers. Limits are 500 records, 2 MiB per file and 12,000 characters of combined evidence and answers per record. The CLI uses a separate suite format.

## How scores work

- **Weighted claims** award 100 points for supported, 50 for unverifiable, 25 for unsupported and 0 for contradicted. The dashboard separately shows the percentage fully supported.
- **Rubric score** combines normalized criterion results using their weights.
- **Overall score** combines 60% rubric and 40% weighted claims. Without a rubric it uses the weighted claim score alone.
- **Judge agreement** describes supplied ratings. It is independent of the answer score and cannot establish correctness.

## Benchmark results

Measured on [revision 545929d](https://github.com/emekaogboi-boop/rubric-eval-harness/actions/runs/51978672143) with the Python and TypeScript engines checked for parity.

| Dataset | Correct claims | Accuracy | Macro F1 | Unsupported recall |
| --- | ---: | ---: | ---: | ---: |
| [Original](benchmarks/cases.json) · 50 cases | 48/51 | 94.1% | 0.906 | 5/8 |
| [Synthetic challenge](benchmarks/challenge.json) · 15 scenarios | 48/60 | 80.0% | 0.801 | 12/15 |

The original set has one labeler. The challenge contains four related claims per scenario, generated with a language model and awaiting independent review. Both sets informed development. These are regression results, not an estimate of accuracy on unseen customer data.

The engine can miss implied contradictions, paraphrases, ambiguous dates and time arithmetic. Unit handling covers limited whole-number mass conversions and same-unit temperature comparisons. Review consequential claims against the source.

```bash
python -m unittest
python benchmarks/run_benchmark.py --enforce-baseline
python benchmarks/run_benchmark.py --cases benchmarks/challenge.json
npm test
npm run lint
npm run build
```

CI enforces original-set accuracy ≥ 0.90, macro F1 ≥ 0.85 and unsupported recall ≥ 0.50. The challenge checks parity and reports metrics separately. [CI](.github/workflows/ci.yml) also runs Chrome workflow tests and exercises both passing and failing score thresholds.

## Architecture

| Component | Responsibility |
| --- | --- |
| [Studio](app/studio/page.tsx) | Next.js and React workspace, input snapshots and reports |
| [TypeScript engine](lib/engine.ts) | Browser scoring, claim matching and judge statistics |
| [Python engine](engine/evaluator.py) | Offline scoring for the CLI and automation |
| [Benchmark runner](benchmarks/run_benchmark.py) | Confusion matrices, quality gates and cross-engine parity |
| [Live evaluation](lib/live-evaluation.ts) | Optional provider requests for generating an answer |

## Storage and privacy

Local profiles are scoped to the browser and site address. Different preview URLs have separate storage. Save manually before leaving. There is no cloud synchronization or password recovery. Clearing browser data deletes saves. Recent score summaries are shared across local profiles. Exported files can contain prompts, answers and source material.

See [deployment settings](docs/deployment.md) before enabling live requests. [Security policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

## GitHub Actions integration

Use this workflow in a repository containing a suite like [sample.json](sample.json). The example pins the action to a tested revision. The runner needs Bash and Python 3.12. No provider credentials are needed.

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
      - uses: emekaogboi-boop/rubric-eval-harness@545929de648c3246eb37c23fdc745947e2d121db
        id: check
        with:
          suite: sample.json
          min-score: '85'
```

The action fails below the threshold and writes the score to the run summary. Outputs are `score`, `passed` and `reports` (temporary directory with report.json and report.html). Reports may contain private evaluation data. They are not uploaded automatically. Configure the job as a required check in your repository if you want it to block merges.

