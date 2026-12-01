const fs = require("node:fs");
const path = require("node:path");
const {DatabaseSync} = require("node:sqlite");
const {createHash} = require("node:crypto");
const digest = s => createHash("sha256").update(s).digest("hex");

// Antigravity stores step creation (field 1) and completion (field 8) as
// protobuf Timestamps. Never substitute transcript mtime or response start.
function wire(buffer) {
  let i=0;
  function integer() {
    let n=0n;
    for(let shift=0n;i<buffer.length && shift<70n;shift+=7n) {
      const b=buffer[i++];
      n|=BigInt(b & 127)<<shift;
      if(b<128) return Number(n);
    }
    throw Error("invalid varint");
  }
  const fields=new Map();
  while(i<buffer.length) {
    const tag=integer(), key=Math.floor(tag/8), type=tag%8;
    if(type===0) fields.set(key,integer());
    else if(type===2) {
      const size=integer(); if(size>buffer.length-i) throw Error("invalid field length");
      fields.set(key,buffer.subarray(i,i+size)); i+=size;
    } else if(type===1 || type===5) i+=type===1?8:4;
    else throw Error("unknown wire type");
  }
  return fields;
}

function stepTimes(query, r) {
  try {
    const fields=wire(query.get(r.step_index).metadata);
    function stamp(key) {
      const t=wire(fields.get(key)), sec=t.get(1), nano=t.get(2)??0;
      if(!Number.isInteger(sec) || !Number.isInteger(nano) || nano<0 || nano>=1e9) return NaN;
      return sec*1000+Math.floor(nano/1e6);
    }
    const start=stamp(1);
    if(Math.abs(start-Date.parse(r.created_at))>=1000 || !Number.isFinite(Date.parse(r.created_at))) return {};
    return {start,end:fields.has(8)?stamp(8):null};
  } catch {return {};}
}

function collectAgy(db,home,since) {
  const base=path.join(home,".gemini","antigravity-cli"), brain=path.join(base,"brain");
  if(!fs.existsSync(brain)) return;
  const seen=db.prepare("SELECT state FROM checkpoints WHERE file=?");
  const mark=db.prepare("INSERT OR REPLACE INTO checkpoints VALUES(?,'agy',0,?)");
  const insert=db.prepare("INSERT OR IGNORE INTO turns VALUES(?,'agy',?,?,?,?)");
  for(const entry of fs.readdirSync(brain,{withFileTypes:true})) {
    if(!entry.isDirectory() || !/^[\da-f-]{36}$/i.test(entry.name)) continue;
    const transcript=path.join(brain,entry.name,".system_generated","logs","transcript.jsonl");
    const file=path.join(base,"conversations",entry.name+".db");
    const stat=fs.statSync(transcript,{throwIfNoEntry:false});
    if(!stat || stat.mtimeMs<since || !fs.existsSync(file)) continue;
    const key=digest("agy-v1/"+transcript), signature=JSON.stringify([stat.size,stat.mtimeMs,
      fs.statSync(file).mtimeMs,fs.statSync(file+"-wal",{throwIfNoEntry:false})?.mtimeMs]);
    if(seen.get(key)?.state===signature) continue;
    let source;
    try {
      source=new DatabaseSync(file,{readOnly:true});
      const query=source.prepare("SELECT metadata FROM steps WHERE idx=?");
      let start, responses=new Map(), rows=[], incomplete=false;
      for(const line of fs.readFileSync(transcript,"utf8").split("\n")) {
        if(!line.trim()) continue;
        const r=JSON.parse(line);
        if(r.type==="USER_INPUT") {start=stepTimes(query,r).start;responses=new Map();continue;}
        if(!Number.isFinite(start) || r.type!=="PLANNER_RESPONSE" || r.status!=="DONE") continue;
        if(!Number.isSafeInteger(r.output_tokens) || r.output_tokens<0 || !r.model) {start=null;continue;}
        responses.set(r.step_index,r);
        if(r.tool_calls?.length) continue;
        const end=stepTimes(query,r).end;
        if(!Number.isFinite(end)){incomplete=true;continue;}
        const data=[...responses.values()], tokens=data.reduce((n,x)=>n+x.output_tokens,0);
        const model=[...new Set(data.map(x=>x.model))].join(" + ");
        if(end>=since && end>start && tokens>0) {
          // Forked histories can repeat an identical completed turn.
          const id=digest(JSON.stringify([start,end,data.map(x=>[x.step_index,x.model,x.output_tokens])]));
          rows.push(["agy:"+id,end,model,tokens,end-start]);
        }
        start=null;
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        for(const row of rows) insert.run(...row);
        if(!incomplete) mark.run(key,signature);
        db.exec("COMMIT");
      } catch(e){db.exec("ROLLBACK");throw e;}
    } catch(e) {
      if(!(e instanceof SyntaxError) && !["ERR_SQLITE_ERROR","ENOENT"].includes(e.code)) throw e;
    } finally {source?.close();}
  }
}
module.exports={collectAgy};
