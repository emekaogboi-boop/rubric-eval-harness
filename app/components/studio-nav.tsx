"use client";
import { useState } from "react";
import { Layers, ChartColumn, FileSearch, ListChecks, PanelLeft, Scale, Target } from "lucide-react";
import type { RunRecord } from "./results-dashboard";

const links = [
  ["overview", "Run history", ChartColumn],
  ["inputs", "Evaluation", ListChecks],
  ["scores", "Results", Target],
  ["trace", "Evidence", FileSearch],
  ["batch","Batch",Layers],
  ["judges", "Judge analysis", Scale],
] as const;

export function StudioNav({ready}: {ready:boolean}) {
  const [compact, toggle] = useState(false);
  return <nav className="studio-nav" aria-label="Studio sections" data-compact={compact}>
    <button aria-expanded={!compact} aria-label="Toggle navigation labels" onClick={()=>toggle(!compact)}>
      <PanelLeft size={18}/><span>Workspace</span>
    </button>
    {links.map(([id,label,Icon]) => id === "trace" && !ready ? null :
      <a key={id} onClick={()=>{if(id==="batch")document.getElementById("batch")?.setAttribute("open","");}} href={"#"+id} title={label} aria-label={label}>
        <Icon size={18}/><span>{label}</span>
      </a>)}
  </nav>;
}

export function RunChart({history}: {history:RunRecord[]}) {
  const [selected, select] = useState("");
  const current = history.find(r=>r.id===selected) ?? history[0];
  return <section className="shell__wide run-chart" id="overview" aria-label="Run history">
    <div><h2>Run history</h2>
      {current ? <div aria-live="polite">
        <strong>{current.suite}</strong> · {new Date(current.createdAt).toLocaleString()}
        <p>First output {current.modelA}/100 {current.modelB !== null && " · Second output "+current.modelB+"/100"}</p>
      </div> : <p>Run a sample to compare scores. Your last 12 runs stay in this browser.</p>}
    </div>
    {current && <div><div className="bars">{[...history].reverse().map(run=>
      <button key={run.id} title={run.suite} aria-pressed={current.id===run.id}
        aria-label={run.suite+" "+new Date(run.createdAt).toLocaleString()+" scores "+run.modelA+(run.modelB === null ? "" : " and "+run.modelB)}
        onClick={()=>select(run.id)}>
        <i style={{height:run.modelA+"%"}}/>{run.modelB !== null && <i style={{height:run.modelB+"%"}}/>}
      </button>)}</div><small>Oldest to newest · Select a run to inspect</small></div>}
  </section>;
}