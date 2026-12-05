"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { Scale, Trash2, Upload } from "lucide-react";
import { formatScores, judgeTrialPresets } from "@/lib/judge-presets";
import { MAX_JUDGE_INPUT_CHARS, parseJudgeInput } from "@/lib/judge-input";
import type { JudgeTrust, MetricAvailability } from "@/lib/types";
import {
  Button,
  Card,
  EmptyState,
  Input,
  Notice,
  RubricCell,
  RubricRow,
  RubricTable,
  Select,
  StatusPill,
  Textarea,
} from "./ui";

const MAX_TABLE_ROWS = 20;

const FIXED_LIMITATIONS = [
  "Agreement shows that judges give the same score, not that the score is right. Two judges can agree and both be wrong.",
  "The position interval is a 95% t-interval on the per-pair differences. It assumes the differences are roughly bell-shaped, which small samples cannot confirm.",
  "Percentages and the interval are descriptive. There is no correction for running several checks, and no significance test is reported for agreement.",
  "Position and order effects can only be separated when both crossover orders (AB and BA) appear in the data.",
];

function signed(value: number, digits = 2) {
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}`;
}

function Availability({ availability }: { availability: MetricAvailability }) {
  return availability.available ? (
    <StatusPill tone="pass">Available</StatusPill>
  ) : (
    <StatusPill tone="neutral">Not available</StatusPill>
  );
}

function Metric({
  label,
  value,
  availability,
  caption,
}: {
  label: string;
  value: string;
  availability: MetricAvailability;
  caption: ReactNode;
}) {
  return (
    <div className="kpi">
      <span className="kpi__label">{label}</span>
      <span className="kpi__value">{availability.available ? value : "—"}</span>
      <Availability availability={availability} />
      <span className="caption">{availability.reason ?? caption}</span>
    </div>
  );
}

function PositionBiasResults({ trust }: { trust: JudgeTrust }) {
  const bias = trust.positionBias;
  const interval = bias.confidenceInterval;
  const shown = bias.units.slice(0, MAX_TABLE_ROWS);
  const orderTotal = bias.orderCounts.AB + bias.orderCounts.BA + bias.orderCounts.unspecified;

  let verdict: ReactNode;
  if (bias.significant === true && bias.meanDelta !== null) {
    verdict = (
      <>
        <StatusPill tone="warn">Position effect detected</StatusPill>
        <p className="secondary">
          The 95% interval excludes 0. On these trials, scores in position A averaged {Math.abs(bias.meanDelta).toFixed(2)} points{" "}
          {bias.meanDelta > 0 ? "higher" : "lower"} than in position B.
          {bias.sampleSize > bias.itemCount ? " Treat the interval as approximate, because several judges scored the same items." : ""}
        </p>
      </>
    );
  } else if (bias.significant === false) {
    verdict = (
      <>
        <StatusPill tone="neutral">Interval includes 0</StatusPill>
        <p className="secondary">
          No clear position effect in these trials. That does not prove there is none: a small sample gives a wide interval.
        </p>
      </>
    );
  } else {
    verdict = (
      <>
        <StatusPill tone="neutral">Interval not available</StatusPill>
        <p className="secondary">{trust.metricAvailability.positionBias.reason}</p>
      </>
    );
  }

  return (
    <div className="stack">
      <div className="stack stack--tight">
        <span className="eyebrow">Position bias, paired A minus B</span>
        {verdict}
      </div>

      <div className="kpis">
        <div className="kpi">
          <span className="kpi__label">Mean difference</span>
          <span className="kpi__value">{bias.meanDelta === null ? "—" : signed(bias.meanDelta)}</span>
          <span className="caption">
            {bias.sampleSize} (item, judge) pair{bias.sampleSize === 1 ? "" : "s"} from {bias.itemCount} item{bias.itemCount === 1 ? "" : "s"}.
            {bias.sampleSize > bias.itemCount ? " Judges share items, so the pairs are correlated." : ""}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi__label">95% interval</span>
          <span className="kpi__value">{interval ? `${signed(interval.lower)} to ${signed(interval.upper)}` : "—"}</span>
          <span className="caption">
            {interval
              ? `Standard deviation of the pair differences: ${bias.standardDeviation?.toFixed(2)}.`
              : "Needs at least 5 pairs from at least 5 distinct items."}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi__label">Crossover order</span>
          <span className="kpi__value">{orderTotal === 0 ? "—" : `${bias.orderCounts.AB} / ${bias.orderCounts.BA}`}</span>
          <span className="caption">
            {orderTotal === 0
              ? "No pair is complete, so no order was counted."
              : `AB / BA scores${bias.orderCounts.unspecified ? `, plus ${bias.orderCounts.unspecified} with no order recorded` : ""}.`}
          </span>
        </div>
      </div>

      {bias.units.length > 0 && (
        <>
          <RubricTable
            columns={["Item", "Judge", "Position A", "Position B", "A − B"]}
            template="minmax(0,1fr) minmax(0,1fr) 84px 84px 72px"
          >
            {shown.map((unit) => (
              <RubricRow key={`${unit.itemId}|${unit.judgeId}`}>
                <RubricCell label="Item">{unit.itemId}</RubricCell>
                <RubricCell label="Judge">{unit.judgeId}</RubricCell>
                <RubricCell numeric label="Position A">
                  {unit.scoreA}
                  {unit.countA > 1 ? ` (${unit.countA}×)` : ""}
                </RubricCell>
                <RubricCell numeric label="Position B">
                  {unit.scoreB}
                  {unit.countB > 1 ? ` (${unit.countB}×)` : ""}
                </RubricCell>
                <RubricCell numeric label="A − B">{signed(unit.delta)}</RubricCell>
              </RubricRow>
            ))}
          </RubricTable>
          <p className="caption">
            {bias.units.length > shown.length
              ? `Showing ${shown.length} of ${bias.units.length} pairs. `
              : ""}
            Repeated trials are averaged inside each position first, so each (item, judge) counts once.
            {bias.unpairedCount > 0 ? ` ${bias.unpairedCount} score(s) without a counterpart position are excluded.` : ""}
          </p>
        </>
      )}
    </div>
  );
}

export function JudgeTrustPanel({ onAnalyzed }: { onAnalyzed: (trust: JudgeTrust | null) => void }) {
  const [text, setText] = useState("");
  const [presetId, setPresetId] = useState("");
  const [min, setMin] = useState("0");
  const [max, setMax] = useState("100");
  const [tolerance, setTolerance] = useState("");
  const [uploadError, setUploadError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const deferredText = useDeferredValue(text);
  const parsed = useMemo(
    () => parseJudgeInput(deferredText, { min, max, tolerance }),
    [deferredText, min, max, tolerance],
  );
  const trust = parsed.status === "ok" ? parsed.trust : null;

  useEffect(() => {
    onAnalyzed(trust);
  }, [trust, onAnalyzed]);

  const preset = judgeTrialPresets.find((item) => item.id === presetId);

  function loadPreset(id: string) {
    setPresetId(id);
    setUploadError("");
    const next = judgeTrialPresets.find((item) => item.id === id);
    if (!next) return;
    setText(formatScores(next.scores));
    setMin("0");
    setMax("100");
    setTolerance("");
  }

  function edit(value: string) {
    setText(value);
    setPresetId("");
    setUploadError("");
  }

  function clear() {
    edit("");
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_JUDGE_INPUT_CHARS) {
      setUploadError(`${file.name} is larger than ${(MAX_JUDGE_INPUT_CHARS / 1_000_000).toFixed(0)} MB. Split it into smaller trials.`);
      return;
    }
    try {
      edit(await file.text());
    } catch {
      setUploadError(`${file.name} could not be read.`);
    }
  }

  return (
    <Card
      title="Judge reliability and position bias"
      description="Import scores from independent judges to check how much they agree, and whether the order answers are shown in changes the score."
    >
      <div className="trust-layout">
        <div className="stack">
          <Select
            label="Sample trial"
            value={presetId}
            onChange={(event) => loadPreset(event.target.value)}
            hint={preset?.description ?? "Load an example, paste JSON, or upload a file. The examples are made-up numbers."}
          >
            <option value="">Choose a sample…</option>
            {judgeTrialPresets.map((item) => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </Select>

          <Textarea
            label="Judge scores (JSON)"
            className="textarea--code"
            rows={12}
            spellCheck={false}
            value={text}
            placeholder={'[{"judgeId":"judge-1","itemId":"item-1","position":"A","order":"AB","trialId":"t1","score":82}]'}
            hint="An array of scores, each with judgeId, itemId, and score. Optional: runId, position (A or B), trialId, order (AB or BA)."
            onChange={(event) => edit(event.target.value)}
          />

          <div className="row">
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              tabIndex={-1}
              aria-label="Upload a JSON file of judge scores"
              onChange={onFile}
            />
            <Button icon={<Upload size={16} aria-hidden="true" />} onClick={() => fileInput.current?.click()}>
              Upload JSON
            </Button>
            <Button variant="ghost" icon={<Trash2 size={16} aria-hidden="true" />} disabled={!text} onClick={clear}>
              Clear
            </Button>
          </div>

          <div className="grid-3">
            <Input label="Minimum score" type="number" value={min} onChange={(event) => setMin(event.target.value)} />
            <Input label="Maximum score" type="number" value={max} onChange={(event) => setMax(event.target.value)} />
            <Input
              label="Tolerance (optional)"
              type="number"
              min="0"
              value={tolerance}
              placeholder="5% of range"
              onChange={(event) => setTolerance(event.target.value)}
            />
          </div>

          {uploadError && <Notice tone="error">{uploadError}</Notice>}
          {parsed.status === "error" && <Notice tone="error">{parsed.error}</Notice>}
          {parsed.status === "ok" && (
            <Notice>
              {parsed.scoreCount} score{parsed.scoreCount === 1 ? "" : "s"} passed validation from {parsed.trust.judgeIds.length} judge
              {parsed.trust.judgeIds.length === 1 ? "" : "s"}.
            </Notice>
          )}
        </div>

        <div className="stack">
          {trust === null ? (
            <EmptyState icon={<Scale size={22} />} title={parsed.status === "error" ? "Fix the input to see results" : "No scores analysed yet"}>
              {parsed.status === "error"
                ? "Results appear as soon as every score passes validation. Nothing is estimated for rejected input."
                : "Load a sample or paste judge scores. Results update as you type."}
            </EmptyState>
          ) : (
            <>
              <div className="kpis">
                <Metric
                  label="Exact agreement"
                  value={`${trust.agreementScore}%`}
                  availability={trust.metricAvailability.exactAgreement}
                  caption={`${trust.comparisonsCount - trust.disagreementsCount} of ${trust.comparisonsCount} judge pairs gave the same score.`}
                />
                <Metric
                  label={`Within ${trust.tolerance} points`}
                  value={`${trust.toleranceAgreement}%`}
                  availability={trust.metricAvailability.toleranceAgreement}
                  caption={`Share of ${trust.comparisonsCount} judge pairs within the tolerance.`}
                />
                <Metric
                  label="Weighted kappa"
                  value={String(trust.weightedKappa)}
                  availability={trust.metricAvailability.weightedKappa}
                  caption="Linear-weighted Cohen's kappa for the two judges."
                />
                <Metric
                  label="Position bias"
                  value={trust.positionBias.meanDelta === null ? "—" : signed(trust.positionBias.meanDelta)}
                  availability={trust.metricAvailability.positionBias}
                  caption="Mean A minus B difference with a 95% interval."
                />
              </div>
              <p className="caption">
                {trust.sampleSize} item/run/position cell{trust.sampleSize === 1 ? "" : "s"} compared · {trust.comparisonsCount} judge pair
                {trust.comparisonsCount === 1 ? "" : "s"} · {trust.runCount} run{trust.runCount === 1 ? "" : "s"} · scores {trust.scoreRange.min} to {trust.scoreRange.max}
              </p>
              <PositionBiasResults trust={trust} />
            </>
          )}
        </div>
      </div>

      <div className="stack stack--tight" style={{ marginTop: 20 }}>
        {trust !== null && trust.limitations.length > 0 && (
          <>
            <span className="eyebrow">Limits found in this data</span>
            <ul className="bullets">
              {trust.limitations.map((limitation) => (
                <li key={limitation}>{limitation}</li>
              ))}
            </ul>
          </>
        )}
        <span className="eyebrow">Statistical limits that always apply</span>
        <ul className="bullets">
          {FIXED_LIMITATIONS.map((limitation) => (
            <li key={limitation}>{limitation}</li>
          ))}
        </ul>
      </div>
    </Card>
  );
}
