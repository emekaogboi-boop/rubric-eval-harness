"use client";

import { useState } from "react";
import type { RunResult } from "./results-dashboard";
import { redactDeep } from "@/lib/redact";
import { Button } from "./ui";

export function Comparison({run,stale,secrets}:{run:RunResult;stale:boolean;secrets:string[]}) {
  const [reverse,swap]=useState(false);
  const [limit,setLimit]=useState("0");
  const [extra,setExtra]=useState("0");
  const [base,next]=reverse?[run.outputs[1],run.outputs[0]]:run.outputs;
  const a=base.evaluation,b=next.evaluation;
  const valid=[limit,extra].every(v=>v.trim()!=="" && Number.isSafeInteger(+v) && +v>=0) && +limit<=100;
  const row=(metric:string,left:number|null,right:number|null,unit="points")=>({
    metric,left,right,unit,delta:left===null||right===null?null:Number((right-left).toFixed(4))
  });
  const count=(ev:typeof a,verdict:string)=>ev.claims.filter(c=>c.verdict===verdict).length;
  const rows=[
    row("Overall score",a.overallQualityScore,b.overallQualityScore),
    row("Rubric score",a.rubricScore,b.rubricScore),
    row("Weighted claims",a.claimVerificationScore,b.claimVerificationScore),
    row("Total claims",a.claims.length,b.claims.length,"claims"),
    ...["supported","unsupported","contradicted","unverifiable"].map(v=>row(v[0].toUpperCase()+v.slice(1),count(a,v),count(b,v),"claims")),
    ...a.criteria.map(x=>row(run.rubric.criteria.find(c=>c.id===x.criterionId)?.name??x.criterionId,x.achievedScore,
      b.criteria.find(y=>y.criterionId===x.criterionId)?.achievedScore??null,"points"))
  ];
  const scoreDrop=a.overallQualityScore-b.overallQualityScore;
  const increase=count(b,"unsupported")-count(a,"unsupported");
  const reasons=[
    ...(scoreDrop>+limit?["Overall score fell by "+scoreDrop+" points."]:[]),
    ...(increase>+extra?["Unsupported claims increased by "+increase+"."]:[])
  ];
  function download(){
    if(stale||!valid)return;
    const report=redactDeep({version:1,runAt:run.ranAt,suite:run.suiteTitle,prompt:run.prompt,evidence:run.evidence,rubric:run.rubric,
      scoring:"automatic",baseline:base,candidate:next,rows,policy:{maxScoreDrop:+limit,maxExtraUnsupported:+extra},
      regression:reasons.length>0,reasons},secrets);
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));
    link.download="rubriccheck-comparison.json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  }
  return <details className="comparison">
    <summary>Compare outputs · Regression check</summary>
    <div className="review-panel">
      <p className="caption">Automatic scores for this prompt only. Change is candidate minus baseline. Human reviews stay separate.</p>
      <div className="review-pair">
        {[base,next].map((output,i)=><div key={output.label}>
          <strong>{i?"Candidate":"Baseline"} · {output.label}</strong>
          <p>{output.modelName}</p><details><summary>Read answer</summary><p style={{whiteSpace:"pre-wrap"}}>{output.answer}</p></details>
        </div>)}
      </div>
      <Button onClick={()=>swap(!reverse)}>Swap baseline</Button>
      <table><thead><tr><th>Metric</th><th>{base.label}</th><th>{next.label}</th><th>Change</th></tr></thead>
        <tbody>{rows.map(({metric,left,right,delta},i)=><tr key={i}><th scope="row">{metric}</th><td>{left??"—"}</td>
          <td>{right??"—"}</td><td>{delta===null?"—":(delta>0?"+":"")+delta}</td></tr>)}</tbody>
      </table>
      <label>Allowed score drop (0–100 points)<input type="number" min="0" max="100" value={limit} onChange={e=>setLimit(e.target.value)}/></label>
      <label>Allowed additional unsupported claims<input type="number" min="0" value={extra} onChange={e=>setExtra(e.target.value)}/></label>
      <strong role="status">{stale?"Rerun to compare edited inputs.":!valid?"Enter valid nonnegative whole numbers.":reasons.length?"Regression detected. "+reasons.join(" "):"Within limits"}</strong>
      <p className="caption">The JSON includes both answers, the prompt, rubric and evidence.</p>
      <Button disabled={stale||!valid} onClick={download}>Export comparison JSON</Button>
    </div>
  </details>;
}
