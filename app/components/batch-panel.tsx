"use client";

import { useRef, useState } from "react";
import { parseDataset, type Row } from "@/lib/dataset";
import { evaluateAnswer } from "@/lib/engine";
import { redactDeep } from "@/lib/redact";
import type { EvaluationRubric } from "@/lib/types";
import { Button } from "./ui";

type Score = ReturnType<typeof evaluateAnswer>;
type Result = Row & {baseline?:Score; candidate?:Score; failure?:string};
export type Batch = {name:string;rows:Result[];rubric?:EvaluationRubric;started?:string};

function save(name:string,value:unknown){
  const link=document.createElement("a");
  link.href=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:"application/json"}));
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

const example=[{id:"1",prompt:"How much did revenue grow?",evidence:"Revenue grew by 12%.",answer:"Revenue grew by 21%.",candidate:"Revenue grew by 12%."}];

export function BatchPanel({rubric,secrets,batch,set}:{rubric:EvaluationRubric;secrets:string[];batch?:Batch;set:(value:Batch|undefined)=>void}){

  const [error,warn]=useState("");
  const [busy,lock]=useState(false);
  const [progress,tick]=useState(0);
  const [page,go]=useState(0);
  const stop=useRef(false);
  async function upload(file:File){
    lock(true);warn("");set(undefined);go(0);
    try{
      if(file.size>2*1024*1024)throw Error("File exceeds 2 MiB.");
      set({name:file.name,rows:parseDataset(file.name,await file.text())});
    }catch(e){warn(e instanceof Error?e.message:"Cannot read file.");}
    finally{lock(false);}
  }
  async function run(retry:boolean){
    if(!batch)return;
    stop.current=false;lock(true);warn("");tick(0);go(0);
    const snapshot=retry?batch.rubric:structuredClone(rubric);
    const rows:Result[] = batch.rows.map(({row,error,sample,...rest})=>sample?
      {row,sample,...(retry&&rest.baseline?rest:{})}:{row,error:error??"Invalid input"});
    try{
      for(const [i,r] of rows.entries()){
        if(stop.current)break;
        if(r.sample&&!r.baseline){
          const source=[{id:"workspace-reference",title:"Workspace reference",content:r.sample.evidence}];
          try{
            const a=evaluateAnswer(r.sample.answer,source,snapshot);
            const b=r.sample.candidate.trim()?evaluateAnswer(r.sample.candidate,source,snapshot):undefined;
            r.baseline=a;r.candidate=b;
          }catch{r.failure="Evaluation failed. Retry or revise this record.";}
        }
        tick(i+1);
        if(i%4===0)await new Promise(resolve=>setTimeout(resolve,0));
      }
      set({name:batch.name,rows,rubric:snapshot,started:retry?batch.started:new Date().toISOString()});
    }finally{lock(false);}
  }
  const rows=batch?.rows??[];
  const valid=rows.filter(r=>r.sample);
  const done=valid.filter(r=>r.baseline);
  const pairs=done.filter(r=>r.candidate);
  const mean=(values:number[])=>values.length?Number((values.reduce((a,b)=>a+b,0)/values.length).toFixed(2)):null;
  const changes=pairs.map(r=>r.candidate!.overallQualityScore-r.baseline!.overallQualityScore);
  const summary={completed:done.length,invalid:rows.length-valid.length,remaining:valid.length-done.length,
    meanBaseline:mean(done.map(r=>r.baseline!.overallQualityScore)),paired:pairs.length,
    pairedBaseline:mean(pairs.map(r=>r.baseline!.overallQualityScore)),pairedCandidate:mean(pairs.map(r=>r.candidate!.overallQualityScore)),
    meanChange:mean(changes),regressions:changes.filter(x=>x<0).length};
  return <details id="batch" className="shell__wide comparison batch">
    <summary>Batch evaluation · Import dataset</summary>
    <div className="review-panel">
      <p>Score up to 500 records locally with the current studio rubric. No model calls. Files up to 2 MiB.</p>
      <p className="caption">CSV headers, JSON array or one JSON object per JSONL line. Required text fields: evidence, answer. Optional: id, prompt, candidate. Use up to 12,000 characters of evidence and answers per record.</p>
      <div className="row">
        <label>Dataset file<input type="file" accept=".csv,.json,.jsonl" disabled={busy}
          onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void upload(file);}}/></label>
        <Button onClick={()=>save("example.json",example)}>Download example</Button>
      </div>
      {error&&<p role="alert">{error}</p>}
      {batch&&<>
        <strong>{batch.name} · {valid.length} valid · {summary.invalid} invalid</strong>
        <p className="caption">Export before replacing the file or leaving. Correct invalid rows in your file and reimport.</p>
        {busy?<div><progress max={rows.length} value={progress}/> {progress}/{rows.length} <Button onClick={()=>{stop.current=true;}}>Stop batch</Button></div>:
        <div className="row">
          <Button disabled={!valid.length} onClick={()=>run(false)}>Run batch</Button>
          {batch.started&&summary.remaining>0&&<Button onClick={()=>run(true)}>Retry unfinished rows</Button>}
          <Button onClick={()=>set(undefined)}>Clear dataset</Button>
        </div>}
        {batch.started&&!busy&&<>
          <div role="status">{done.length} completed · {summary.remaining} unfinished · Mean answer score {summary.meanBaseline??"—"}
            {pairs.length>0&&<p>{pairs.length} paired · Answer {summary.pairedBaseline} → Candidate {summary.pairedCandidate} · Mean change {summary.meanChange} · Lower scores {summary.regressions}</p>}
          </div>
          <p className="caption">Paired means use only records with both answers. Any lower overall score counts as a decline. Export includes the imported text, saved rubric and individual results.</p>
          {JSON.stringify(batch.rubric)!==JSON.stringify(rubric)&&<strong>Rubric changed. Results and retries use the previous rubric. Run batch again to apply edits.</strong>}
          <Button onClick={()=>save("batch-report.json",redactDeep({...batch,summary},secrets))}>Export batch JSON</Button>
        </>}
        {!busy&&rows.slice(page*20,page*20+20).map(r=><details key={r.row}>
          <summary>#{r.row} {r.sample?.id} · {r.error??r.failure??(r.baseline?"Answer "+r.baseline.overallQualityScore+(r.candidate?" · Candidate "+r.candidate.overallQualityScore:""):"Pending")}</summary>
          {r.sample&&<><p>{r.sample.prompt}</p><p>Evidence · {r.sample.evidence}</p><p>Answer · {r.sample.answer}</p>{r.sample.candidate&&<p>Candidate · {r.sample.candidate}</p>}</>}
          {[r.baseline,r.candidate].map((score,i)=>score&&<div key={i}><b>{i?"Candidate":"Answer"} claims</b>{score.claims.map(claim=><p key={claim.claimId}>{claim.verdict} · {claim.claim}</p>)}</div>)}
        </details>)}
        {rows.length>20&&<div className="row"><Button disabled={!page} onClick={()=>go(page-1)}>Previous</Button>
          <Button disabled={(page+1)*20>=rows.length} onClick={()=>go(page+1)}>Next</Button></div>}
      </>}
    </div>
  </details>;
}
