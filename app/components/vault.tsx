"use client";
import {useState} from "react";
import type {EvaluationRubric} from "@/lib/types";
import {Button} from "./ui";

function encode(bytes:Uint8Array){
  let s="";
  for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(s);
}
const decode=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
type Session<T>={id:string;key:CryptoKey;salt:string;raw:string;items:{title:string;at:string;data:T}[]};

async function persist<T>(session:Session<T>){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const bytes=new TextEncoder().encode(JSON.stringify(session.items));
  const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv},session.key,bytes);
  const raw=JSON.stringify({salt:session.salt,iv:encode(iv),cipher:encode(new Uint8Array(cipher))});
  if((localStorage.getItem(session.id)??"")!==session.raw)throw Error("Profile changed in another tab. Lock and reopen.");
  localStorage.setItem(session.id,raw);
  return {...session,raw};
}

export function Vault<T extends {rubric:EvaluationRubric}>({capture,restore,clear,disabled}:{
  capture:()=>T;restore:(data:T,onlyRubric:boolean)=>void;clear:()=>void;disabled:boolean;
}){
  const [user,name]=useState("");
  const [password,type]=useState("");
  const [session,update]=useState<Session<T>>();
  const [title,label]=useState("");
  const [message,tell]=useState("");
  const [busy,lock]=useState(false);
  async function act(task:()=>Promise<void>){
    lock(true);tell("");
    try{await task();}
    catch(e){tell(e instanceof DOMException?"Could not unlock or save. Check your password and browser storage.":e instanceof Error?e.message:"Operation failed.");}
    finally{lock(false);}
  }
  function enter(create:boolean){
    return act(async()=>{
      const id="rc:v1:"+user.trim().toLowerCase();
      const raw=localStorage.getItem(id)??"";
      if(create && raw)throw Error("Profile already exists.");
      if(!create&&!raw)throw Error("No profile here. Use the same browser and site address.");
      const data=raw?JSON.parse(raw):null;
      const salt=data?.salt??encode(crypto.getRandomValues(new Uint8Array(16)));
      const material=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveKey"]);
      const key=await crypto.subtle.deriveKey({name:"PBKDF2",salt:decode(salt),hash:"SHA-256",iterations:600000},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
      const items=data?JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:decode(data.iv)},key,decode(data.cipher)))):[];
      const next={id,salt,key,items,raw};
      update(create?await persist<T>(next):next);type("");tell("Profile unlocked.");
    });
  }
  return <details className="shell__wide comparison">
    <summary>Saved workspaces · Local profiles</summary>
    <fieldset disabled={busy||disabled} className="review-panel">
      <p>Optional encrypted saves on this browser and site address only. No password reset. Clearing site data removes saves. Recent score summaries remain shared in this browser.</p>
      {!session?<><label>Profile name<input autoComplete="off" value={user} maxLength={60} onChange={e=>name(e.target.value)}/></label>
        <label>Local password (12+ characters)<input type="password" autoComplete="off" value={password} onChange={e=>type(e.target.value)}/></label>
        <div className="row"><Button disabled={!user.trim()||password.length<12} onClick={()=>enter(true)}>Create profile</Button>
        <Button disabled={!user.trim()||!password} onClick={()=>enter(false)}>Unlock profile</Button></div></>:
        <><strong>{user} · {session.items.length} saved</strong>
        <label>Workspace title<input maxLength={90} value={title} onChange={e=>label(e.target.value)}/></label>
        <p>Save a copy including answers, rubric, reviews and dataset. Judge imports and credentials are excluded. Opening or locking replaces unsaved work.</p>
        <div className="row"><Button disabled={!title.trim()} onClick={()=>act(async()=>{
          const entry={title:title.trim(),at:new Date().toISOString(),data:capture()};
          update(await persist({...session,items:[entry,...session.items]}));label("");tell("Workspace saved.");
        })}>Save workspace</Button>
        <Button onClick={()=>{clear();update(undefined);name("");label("");tell("Profile locked.");}}>Lock and clear</Button></div>
        {session.items.map((item,i)=><div key={item.at} className="row"><strong>{item.title}</strong> {new Date(item.at).toLocaleString()}
          <Button onClick={()=>{restore(item.data,false);tell("Workspace opened.");}}>Open saved workspace</Button>
          <Button onClick={()=>{restore(item.data,true);tell("Rubric loaded.");}}>Use rubric</Button>
          <Button onClick={()=>{if(confirm("Delete this saved copy?"))void act(async()=>{
            update(await persist({...session,items:session.items.filter((_,j)=>j!==i)}));tell("Copy deleted.");
          });}}>Delete copy</Button></div>)}</>}
      <p role="status">{message}</p>
    </fieldset>
  </details>;
}
