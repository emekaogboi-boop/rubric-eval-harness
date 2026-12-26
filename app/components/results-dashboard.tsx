"use client";

import { useState, type ReactNode } from "react";
import {
  ChevronDown,
  ClipboardList,
  Gauge,
  Play,
} from "lucide-react";
import { Comparison } from "./comparison";
import { redactDeep } from "@/lib/redact";
import { calculateClaimVerificationScore, evaluateRubric, CLAIM_SCORE_WEIGHT, RUBRIC_SCORE_WEIGHT } from "@/lib/engine";
import type { ReportOutput } from "@/lib/report";
import type {
  ClaimAssessment,
  ClaimVerdict,
  CriterionStatus,
  EvaluationRubric,
  JudgeTrust,
  QuantityOutcome,
} from "@/lib/types";
import {
  Button,
  Card,
  Disclosure,
  EmptyState,
  LoadingState,
  RubricCell,
  RubricRow,
  RubricTable,
  ScoreRing,
  Segmented,
  StatusPill,
  type Tone,
} from "./ui";

export interface RunResult {
  suiteTitle: string;
  ranAt: string;
  rubric: EvaluationRubric;
  outputs: ReportOutput[];
  /** Fingerprint of the inputs this run used, so edits made afterwards can be flagged. */
  signature: string;
  prompt: string;
  evidence: string;
}

export interface RunRecord {
  id: string;
  suite: string;
  createdAt: string;
  modelA: number;
  modelB: number | null;
  agreement: number | null;
}

const DEFAULT_BAR = 75;

const verdictTone: Record<ClaimVerdict, Tone> = {
  supported: "pass",
  contradicted: "fail",
  unsupported: "warn",
  unverifiable: "neutral",
};

const verdictLabel: Record<ClaimVerdict, string> = {
  supported: "Supported",
  contradicted: "Contradicted",
  unsupported: "Unsupported",
  unverifiable: "Unverifiable",
};

const verdictMeaning: Record<ClaimVerdict, string> = {
  supported: "A source passage backs this statement.",
  contradicted: "A source passage says something different.",
  unsupported: "Related passages exist, but none confirm this statement.",
  unverifiable: "No source text was given that covers this statement.",
};

const criterionTone: Record<CriterionStatus, Tone> = {
  satisfied: "pass",
  partial: "warn",
  missing_evidence: "neutral",
  contradicted: "fail",
};

const criterionLabel: Record<CriterionStatus, string> = {
  satisfied: "Met",
  partial: "Partly met",
  missing_evidence: "No evidence",
  contradicted: "Contradicted",
};

const quantityTone: Record<QuantityOutcome, Tone> = {
  exact: "pass",
  within_tolerance: "pass",
  conflict: "fail",
  absent: "neutral",
};

const quantityLabel: Record<QuantityOutcome, string> = {
  exact: "Exact match",
  within_tolerance: "Close match",
  conflict: "Different value",
  absent: "Not in source",
};

/** The score a run must reach to count as good, on a 0-100 scale. */
export function passingBar(rubric: EvaluationRubric): number {
  const max = rubric.scale === "1-5" ? 5 : rubric.scale === "1-10" ? 10 : 0;
  if (!max || !rubric.passingThreshold || rubric.passingThreshold > max) return DEFAULT_BAR;
  return Math.round((rubric.passingThreshold / max) * 100);
}

function scoreTone(score: number, bar: number): Tone {
  if (score >= bar) return "pass";
  return score >= bar * 0.6 ? "warn" : "fail";
}

const scoreLabel: Record<Tone, string> = {
  pass: "Meets the bar",
  warn: "Needs review",
  fail: "Below the bar",
  neutral: "Not scored",
};

function Highlight({text, other}: {text:string; other:string}) {
  const terms = new Set(other.toLowerCase().match(/[\p{L}\d]+(?:[.,]\d+)*%?/gu));
  return <>{text.split(/([\p{L}\d]+(?:[.,]\d+)*%?)/gu).map((word,i)=>
    i%2 && (word.length>3 || /\d/.test(word)) && terms.has(word.toLowerCase()) ?
      <mark key={i}>{word}</mark> : word)}</>;
}

function reviewOutput(run:RunResult,index:number,reviews:Decision[]) {
  const {evaluation,label,modelName,answer}=run.outputs[index];
  const entries=evaluation.claims.map(claim=>{
    const history=reviews.filter(r=>r.index===index && r.id===claim.claimId);
    return {original:claim,history,reviewedVerdict:history.at(-1)?.verdict ?? null};
  });
  const claims=entries.map(e=>({...e.original,verdict:e.reviewedVerdict ?? e.original.verdict}));
  const weighted=calculateClaimVerificationScore(claims);
  const sources=run.evidence.trim()?[{id:"workspace-reference",title:"Workspace reference",content:run.evidence}]:[];
  const rubric=run.rubric.criteria.length?evaluateRubric(run.rubric,claims,sources).rubricScore:null;
  const overall=rubric===null?weighted:Math.round(rubric*RUBRIC_SCORE_WEIGHT+weighted*CLAIM_SCORE_WEIGHT);
  return {label,modelName,answer,originalScores:{overall:evaluation.overallQualityScore,weighted:evaluation.claimVerificationScore,rubric:evaluation.rubricScore},
    reviewedScores:{overall,weighted,rubric},entries};
}

function ReviewSummary({run,index,reviews,secrets,stale}:{run:RunResult;index:number;reviews:Decision[];secrets:string[];stale:boolean}){
  const data=reviewOutput(run,index,reviews);
  const done=data.entries.filter(e=>e.reviewedVerdict).length;
  function download(){
    if(stale || !reviews.length) return;
    const payload=redactDeep({version:1,suite:run.suiteTitle,ranAt:run.ranAt,prompt:run.prompt,evidence:run.evidence,rubric:run.rubric,
      outputs:run.outputs.map((_,i)=>reviewOutput(run,i,reviews))},secrets);
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:"application/json"}));
    link.download="rubriccheck-review.json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  }
  return <section className="review-panel">
    <strong>Human review · {data.label} · {done}/{data.entries.length} reviewed</strong>
    <div className="review-grid" aria-live="polite">{(["overall","weighted","rubric"] as const).map(k=>
      <div key={k}>{k==="weighted"?"Weighted claims":k==="overall"?"Overall":"Rubric"}<br/>
        <b>{data.originalScores[k]??"—"} → {data.reviewedScores[k]??"—"}</b></div>)}</div>
    <p className="caption">Original → reviewed. Pending claims keep their automatic verdict. Standard reports retain original scores.</p>
    <p className="caption">Export before rerunning, changing presets, resetting or leaving. Reviews last for this run only.</p>
    <Button disabled={stale || !reviews.length} onClick={download}>Export review JSON</Button>
  </section>;
}

function Editor({claim,index,reviews,saveDecision,stale}:{claim:ClaimAssessment;index:number;stale:boolean;reviews:Decision[];saveDecision:DashboardProps["saveDecision"]}){
  const past=reviews.filter(r=>r.index===index && r.id===claim.claimId);
  const [choice,choose]=useState(past.at(-1)?.verdict??claim.verdict);
  const [note,write]=useState("");
  const changed=choice!==claim.verdict;
  return <div className="review-panel">
    <label>Reviewer verdict<select value={choice} onChange={e=>choose(e.target.value as ClaimVerdict)}>
      {(Object.keys(verdictLabel) as ClaimVerdict[]).map(v=><option key={v} value={v}>{verdictLabel[v]}</option>)}
    </select></label>
    <label>Review note {changed?"(required)":"(optional)"}<textarea value={note} maxLength={2000} onChange={e=>write(e.target.value)}/></label>
    <Button disabled={stale || (changed && !note.trim())} onClick={()=>{
      saveDecision({index,id:claim.claimId,verdict:choice,note:note.trim(),at:new Date().toISOString()});write("");
    }}>{changed?"Save correction":"Accept verdict"}</Button>
    {past.map((r,i)=><p key={i}><b>{verdictLabel[r.verdict]}</b> · {new Date(r.at).toLocaleString()} {r.note}</p>)}
  </div>;
}

function Explorer({claims,index,reviews,saveDecision,stale}: {claims:ClaimAssessment[];index:number;reviews:Decision[];saveDecision:DashboardProps["saveDecision"];stale:boolean}) {
  const [filter,set] = useState("all");
  const groups = ["all",...new Set(claims.map(c=>c.verdict))];
  return <div className="stack stack--tight">
    <div className="rc-filters">{groups.map(group=>{
      const count=claims.filter(c=>group==="all" || c.verdict===group).length;
      return <button key={group} aria-pressed={filter===group} onClick={()=>set(group)}>
        {group} · {count}
        <i style={{width:(100*count/claims.length)+"%"}}/>
      </button>;
    })}</div>
    <p className="caption">Open a claim to compare passages. Highlights show shared words and numbers only.</p>
    {claims.filter(c=>filter==="all" || c.verdict===filter).map(c=><ClaimRow key={c.claimId} claim={c} reviewed={reviews.filter(r=>r.index===index && r.id===c.claimId).at(-1)?.verdict}><Editor claim={c} index={index} reviews={reviews} saveDecision={saveDecision} stale={stale}/></ClaimRow>)}
  </div>;
}

function percentGap(a:string,b?:string){
  const pattern=/^(\d+(?:\.\d+)?)\s*%$/;
  const x=a.match(pattern),y=b?.match(pattern);
  if(!x||!y)return "";
  const delta=Math.abs(Number(x[1])-Number(y[1]));
  return delta && Number.isFinite(delta)?" · "+Number(delta.toPrecision(10))+" percentage points":"";
}

function ClaimRow({ claim, children, reviewed }: { claim: ClaimAssessment; children:ReactNode; reviewed?:ClaimVerdict }) {
  return (
    <details className="claim">
      <summary>
        <StatusPill tone={verdictTone[claim.verdict]}>{verdictLabel[claim.verdict]}</StatusPill>
        <span className="claim__text">{claim.claim}{reviewed && <strong className="reviewed">Reviewed · {verdictLabel[reviewed]}</strong>}</span>
        <ChevronDown size={16} className="claim__chevron" aria-hidden="true" />
      </summary>
      <div className="claim__detail">
        <p className="caption">{verdictMeaning[claim.verdict]} {claim.rationale}</p>
        <div className="review-pair"><div><b>Answer</b><p><Highlight text={claim.claim} other={claim.evidence[0]?.quotedPassage??""}/></p></div><div><b>Source</b>{claim.evidence.map((item, index) => (
          <blockquote className="quote" key={`${item.sourceId}-${index}`}>
            “<Highlight text={item.quotedPassage} other={claim.claim} />”
            <cite>{item.sourceTitle}{item.locator ? ` · ${item.locator}` : ""}</cite>
          </blockquote>
        ))}
        {claim.evidence.length === 0 && (
          <p className="caption">
            {claim.evidenceStatus === "none"
              ? "No source passages were supplied, so there is nothing to compare against."
              : "No passage was close enough to quote."}
          </p>
        )}
        </div></div>{claim.matchScore !== undefined && (
          <p className="caption">
            Word overlap with the best passage: {Math.round(claim.matchScore * 100)}%. This counts shared key words, not meaning.
          </p>
        )}
        {claim.quantityChecks && claim.quantityChecks.length > 0 && (
          <div className="row">
            {claim.quantityChecks.map((check, index) => (
              <span className="row" key={`${check.claimValue}-${index}`}>
                <span className="secondary">Answer {check.claimValue} · Source {check.sourceValue??"missing"}
                {percentGap(check.claimValue,check.sourceValue)}</span>
                <StatusPill tone={quantityTone[check.outcome]}>{quantityLabel[check.outcome]}</StatusPill>
              </span>
            ))}
          </div>
        )}
      </div>
    {children}</details>
  );
}

function Kpi({ label, value, unit, pill, caption }: { label: string; value: string; unit?: string; pill: ReactNode; caption: string }) {
  return (
    <div className="kpi">
      <span className="kpi__label">{label}</span>
      <span className="kpi__value">{value}{unit && <small> {unit}</small>}</span>
      {pill}
      <span className="caption">{caption}</span>
    </div>
  );
}

export type Decision = { index:number; id:string; verdict:ClaimVerdict; note:string; at:string };
interface DashboardProps {
  reviews:Decision[];
  saveDecision:(item:Decision)=>void;
  secrets:string[];
  state: "idle" | "loading" | "done";
  onRunSample?: () => void;
  result: RunResult | null;
  stale: boolean;
  activeIndex: number;
  onActiveChange: (index: number) => void;
  history: RunRecord[];
  judgeTrust?: JudgeTrust | null;
}

export function ResultsDashboard({ reviews, saveDecision, secrets, onRunSample, state, result, stale, activeIndex, onActiveChange, history, judgeTrust }: DashboardProps) {
  if (state === "loading") {
    return (
      <Card title="Results" description="Scoring your outputs…">
        <LoadingState label="Evaluating your outputs" />
      </Card>
    );
  }
  if (state === "idle" || !result) {
    if (onRunSample) {
      return (
        <section className="sample-preview" aria-labelledby="sample-heading">
          <span className="sample-preview__label">Interactive example</span>
          <h2 id="sample-heading">Which answer can you trust?</h2>
          <p>Compare two sample answers against the same rubric. Open a claim to see the passage behind its verdict.</p>
          <Button variant="primary" icon={<Play size={16} aria-hidden="true" />} onClick={onRunSample}>
            Run sample evaluation
          </Button>
          <small>Runs in your browser · No API key required</small>
        </section>
      );
    }
    return (
      <Card title="Results">
        <EmptyState icon={<Gauge size={22} />} title="No results yet">
          Fill in the three steps on the left, or load the sample, then press Run Evaluation. Your scores will appear here.
        </EmptyState>
      </Card>
    );
  }

  const output = result.outputs[Math.min(activeIndex, result.outputs.length - 1)];
  const { evaluation } = output;
  const bar = passingBar(result.rubric);
  const overallTone = scoreTone(evaluation.overallQualityScore, bar);
  const criterionName = new Map(result.rubric.criteria.map((criterion) => [criterion.id, criterion.name]));
  const counts = evaluation.claims.reduce<Record<ClaimVerdict, number>>(
    (total, claim) => ({ ...total, [claim.verdict]: total[claim.verdict] + 1 }),
    { supported: 0, contradicted: 0, unsupported: 0, unverifiable: 0 },
  );

  return (
    <Card
      title="Results"
      description={`${result.suiteTitle} · ${new Date(result.ranAt).toLocaleString()}`}
      actions={stale ? <StatusPill tone="warn">Inputs changed. Run again to refresh.</StatusPill> : undefined}
      flush
    >
      <div className="card__body stack">
        {result.outputs.length > 1 && (
          <div className="row row--between">
            <Segmented
              label="Choose which output to inspect"
              value={String(activeIndex)}
              onChange={(value) => onActiveChange(Number(value))}
              options={result.outputs.map((item, index) => ({
                value: String(index),
                label: `${item.label} · ${item.evaluation.overallQualityScore}`,
              }))}
            />
            <span className="caption">{output.modelName}</span>
          </div>
        )}

        <div className="overview">
          <div className="overview__score">
            <ScoreRing value={evaluation.overallQualityScore} label="Overall quality score" />
            <div className="stack stack--tight">
              <span className="kpi__label">Overall quality</span>
              <StatusPill tone={overallTone}>{scoreLabel[overallTone]}</StatusPill>
              <span className="caption" style={{ maxWidth: "26ch" }}>
                {evaluation.rubricScore === null
                  ? "No rubric was scored, so this equals the claim verification score."
                  : `Blends the rubric score (${RUBRIC_SCORE_WEIGHT * 100}%) and claim verification (${CLAIM_SCORE_WEIGHT * 100}%). Bar: ${bar}.`}
              </span>
            </div>
          </div>

          <div className="kpis">
            <Kpi
              label="Rubric score"
              value={evaluation.rubricScore === null ? "—" : String(evaluation.rubricScore)}
              unit={evaluation.rubricScore === null ? undefined : "/ 100"}
              pill={
                evaluation.rubricScore === null ? (
                  <StatusPill tone="neutral">No rubric</StatusPill>
                ) : (
                  <StatusPill tone={scoreTone(evaluation.rubricScore, bar)}>{scoreLabel[scoreTone(evaluation.rubricScore, bar)]}</StatusPill>
                )
              }
              caption="How well the answer meets each of your criteria, weighted by importance."
            />
            <Kpi
              label="Weighted claim score"
              value={String(evaluation.claimVerificationScore)}
              unit="/ 100"
              pill={
                <StatusPill tone={scoreTone(evaluation.claimVerificationScore, bar)}>
                  {scoreLabel[scoreTone(evaluation.claimVerificationScore, bar)]}
                </StatusPill>
              }
              caption={evaluation.claims.length
                ? `Fully supported: ${counts.supported}/${evaluation.claims.length} (${Math.round(100 * counts.supported / evaluation.claims.length)}%). Unverifiable claims earn half credit and unsupported claims earn a quarter.`
                : "No claims to assess."}
            />
            <Kpi
              label="Judge reliability"
              value={judgeTrust?.agreementScore == null ? "—" : String(judgeTrust.agreementScore)}
              unit={judgeTrust?.agreementScore == null ? undefined : "% exact"}
              pill={<StatusPill tone="neutral">{judgeTrust?.agreementScore == null ? "Not measured" : "Imported scores"}</StatusPill>}
              caption={
                judgeTrust?.agreementScore == null
                  ? "Needs imported scores from two or more independent judges. Use the panel at the bottom of the page."
                  : "Agreement among the judges you imported below. It says nothing about this answer's score."
              }
            />
          </div>
        </div>

        <p className="caption">
          How scoring works: the app matches words, numbers, and dates between the answer and your sources. It does not understand meaning, so treat the scores as a fast first check. Every score here comes from the deterministic, offline evidence engine; no model judges the answer.
        </p>
      </div>

      {result.outputs.length===2 && <Comparison run={result} stale={stale} secrets={secrets}/>}
      <Disclosure
        eyebrow="Rubric scorecard"
        title="How each criterion scored"
        caption="Points earned per criterion. A criterion only earns credit when the sources back the answer."
        defaultOpen
      >
        {evaluation.criteria.length ? (
          <RubricTable columns={["Criterion", "Weight", "Points", "Result"]} template="minmax(0,1fr) 64px 84px 128px">
            {evaluation.criteria.map((criterion) => (
              <RubricRow key={criterion.criterionId}>
                <RubricCell>
                  <strong>{criterionName.get(criterion.criterionId) ?? criterion.criterionId}</strong>
                  <p className="caption">{criterion.explanation}</p>
                  {criterion.missingEvidence.length > 0 && (
                    <p className="caption">Missing: {criterion.missingEvidence.join(", ")}</p>
                  )}
                </RubricCell>
                <RubricCell numeric label="Weight">{criterion.weight}</RubricCell>
                <RubricCell numeric label="Points">{criterion.achievedScore} / {criterion.maxScore}</RubricCell>
                <RubricCell label="Result">
                  <StatusPill tone={criterionTone[criterion.status]}>{criterionLabel[criterion.status]}</StatusPill>
                </RubricCell>
              </RubricRow>
            ))}
          </RubricTable>
        ) : (
          <EmptyState icon={<ClipboardList size={22} />} title="No criteria to score">
            Add at least one criterion in step 1 to get a per-criterion scorecard.
          </EmptyState>
        )}
      </Disclosure>

      <div id="trace"><ReviewSummary run={result} index={activeIndex} reviews={reviews} secrets={secrets} stale={stale}/><Disclosure
        eyebrow="Claim evidence trace"
        title="Is each statement backed by your sources?"
        caption="The answer is split into statements and each one is checked against your source passages."
        defaultOpen
      >
        {evaluation.claims.length ? (
          <Explorer index={activeIndex} reviews={reviews} saveDecision={saveDecision} stale={stale} key={result.ranAt+activeIndex} claims={evaluation.claims} />
        ) : (
          <EmptyState icon={<ClipboardList size={22} />} title="No statements found">
            This output has no checkable statements. Add a longer answer in step 3.
          </EmptyState>
        )}
      </Disclosure></div>

      <Disclosure
        eyebrow="Judge reliability and position bias"
        title="Can you trust the judging?"
        caption="Checks whether different judges agree, and whether answer order changes the score."
        badge={<StatusPill tone="neutral">{judgeTrust ? "Imported scores" : "Not measured"}</StatusPill>}
      >
        <div className="stack stack--tight">
          <p className="secondary">
            <strong>Judge agreement</strong> tells you how often independent judges give the same score. <strong>Position bias</strong> tells you whether an answer scores differently when it is shown first instead of second.
          </p>
          <p className="secondary">
            {judgeTrust
              ? "Showing the scores you imported in the judge panel at the bottom of the page. They are separate from this run: this app scores answers by matching text and has no judges of its own."
              : "Neither can be measured from one run, because this app scores answers by matching text and has no judges. Both need scores from at least two judges on the same items (position bias also needs each answer scored in both positions). Nothing is estimated or filled in for you."}
          </p>
          <p className="caption">
            {judgeTrust
              ? "Agreement, kappa, and the position-bias interval appear in the panel with their limits."
              : "Paste or upload judge scores in the panel at the bottom of the page, or load one of its samples."}
          </p>
        </div>
      </Disclosure>

      <Disclosure
        eyebrow="Recent runs"
        title="Your last evaluations"
        caption="Saved in this browser only. API keys are never stored."
        badge={<span className="caption">{history.length} / 12</span>}
      >
        {history.length ? (
          <div>
            {history.map((run) => (
              <div className="history-row" key={run.id}>
                <span>
                  <strong>{run.suite}</strong>
                  <span className="caption"> · {new Date(run.createdAt).toLocaleString()}</span>
                </span>
                <span className="secondary">
                  A {run.modelA}{run.modelB === null ? "" : ` · B ${run.modelB}`}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="caption">Completed runs will appear here.</p>
        )}
      </Disclosure>
    </Card>
  );
}
