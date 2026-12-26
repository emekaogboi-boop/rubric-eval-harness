export type Sample = {id:string;prompt:string;evidence:string;answer:string;candidate:string};
export type Row = {row:number;sample:Sample;error?:never}|{row:number;error:string;sample?:never};

function csv(text:string) {
  const rows:string[][]=[];
  let fields:string[]=[],value="",quoted=false,closed=false;
  for(let i=0;i<=text.length;i++){
    const c=text[i]??"\n";
    if(quoted){
      if(c!=='"') value+=c;
      else if(text[i+1]==='"'){value+='"';i++;}
      else {quoted=false;closed=true;}
    }else if(c===","||c==="\n"||c==="\r"){
      fields.push(value);value="";closed=false;
      if(c!==","){
        if(fields.length>1||fields[0].trim())rows.push(fields);
        fields=[];
        if(c==="\r"&&text[i+1]==="\n")i++;
      }
    }else if(!closed&&c==='"'&&!value)quoted=true;
    else if(closed||c==='"')throw Error("Invalid CSV quotation. Quote fields containing commas or line breaks.");
    else value+=c;
    if(fields.length>50||rows.length>501)throw Error("CSV exceeds 500 records or 50 columns.");
  }
  if(quoted)throw Error("Unclosed CSV quote.");
  const headers=rows.shift()?.map(s=>s.trim().toLowerCase())??[];
  if(!headers.includes("answer")||!headers.includes("evidence")||new Set(headers).size!==headers.length)
    throw Error("Use unique CSV headers including evidence and answer.");
  return rows.map(fields=>fields.length===headers.length?
    Object.fromEntries(headers.map((h,i)=>[h,fields[i]])):null);
}

export function parseDataset(name:string,raw:string):Row[]{
  const text=raw.replace(/^\uFEFF/,"");
  let records:unknown;
  if(/\.csv$/i.test(name))records=csv(text);
  else if(/\.jsonl$/i.test(name))records=text.split(/\r?\n/).filter(s=>s.trim()).map(line=>{
    try{return JSON.parse(line);}catch{return null;}
  });
  else if(/\.json$/i.test(name)){
    try{records=JSON.parse(text);}catch{throw Error("Invalid JSON. Provide an array of records.");}
  }else throw Error("Choose CSV, JSON or JSONL.");
  if(!Array.isArray(records)||!records.length||records.length>500)throw Error("Provide 1 to 500 records.");
  return records.map((item,i):Row=>{
    const row=i+1;
    if(!item||typeof item!=="object"||Array.isArray(item))return {row,error:"Invalid record or mismatched columns."};
    const {id,prompt="",evidence,answer,candidate=""}=item;
    if(typeof answer!=="string"||!answer.trim()||typeof evidence!=="string"||!evidence.trim())
      return {row,error:"Evidence and answer must be nonempty text."};
    if(typeof candidate!=="string"||typeof prompt!=="string"||(id!=null&&!["string","number"].includes(typeof id)))
      return {row,error:"Check id, prompt and candidate types."};
    if(answer.length+evidence.length+candidate.length>12000)return {row,error:"Over 12,000 characters of evidence and answers."};
    return {row,sample:{id:String(id||id===0?id:row),prompt,evidence,answer,candidate}};
  });
}
