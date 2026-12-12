// Build a project-local main conversation index. Never infer a relationship
// from recency, title similarity, or a terminal address alone.
const fs=require("node:fs");
const path=require("node:path");
const {fileURLToPath}=require("node:url");
const {randomUUID}=require("node:crypto");
const {entries,uuid,roots,parse,select,sameFolder,fileWithin}=require("./herdr-autosave.cjs");
const {tx}=require("./herdr-work.cjs");
const {adoptLegacy,bindSource,listContexts}=require("./herdr-context.cjs");
const {applyEvent,digest}=require("./herdr-activity.cjs");
const MB=1024*1024;
const worker=/^herdr-(?:code|architect|planner|reviewer)(?:-|$)/i;
const key=s=>s.provider+":"+s.id;
const slug=s=>s.toLowerCase().replace(/[^a-z0-9]/g,"-");

function *records(file) {
  const fd=fs.openSync(file,"r");
  try {
    const chunk=Buffer.alloc(MB), end=fs.fstatSync(fd).size;
    let tail=Buffer.alloc(0), skip=false;
    for(let pos=0;pos<end;) {
      const n=fs.readSync(fd,chunk,0,Math.min(chunk.length,end-pos),pos);
      if(!n)break;
      pos+=n;
      const data=Buffer.concat([tail,chunk.subarray(0,n)]);
      let i=0,j;
      while((j=data.indexOf(10,i))>=0) {
        if(!skip && j-i<=MB) {
          const row=parse(data.toString("utf8",i,j));
          if(row)yield row;
        }
        skip=false;
        i=j+1;
      }
      if(data.length-i>MB)skip=true;
      tail=skip?Buffer.alloc(0):data.subarray(i);
    }
    if(tail.length && !skip){const row=parse(tail.toString("utf8"));if(row)yield row;}
  } finally {fs.closeSync(fd);}
}

function sources(cwd,dirs) {
  const files=new Map(), unavailable=[];
  function add(provider,id,root,file,main=false) {
    if(!uuid.test(id) || !fileWithin(root,file))return;
    const src={provider,id,file,main};
    const old=files.get(key(src));
    if(old===undefined || old?.file===file)files.set(key(src),src);
    else files.set(key(src),null);
  }
  function collect(provider,scan) {
    try {scan();}catch {unavailable.push(provider);}
  }
  collect("claude",()=>{
    const root=path.join(dirs.claude,"projects");
    for(const dir of entries(root)) {
      if(!dir.isDirectory() || slug(dir.name)!==slug(cwd))continue;
      for(const f of entries(path.join(root,dir.name))) {
        if(f.isFile() && f.name.endsWith(".jsonl"))
          add("claude",f.name.slice(0,-6),root,path.join(root,dir.name,f.name));
      }
    }
  });
  collect("codex",()=>{
    for(const file of entries(dirs.sqlite).filter(f=>/^state_\d+\.sqlite$/.test(f.name))) {
      const rows=select(path.join(dirs.sqlite,file.name),db=>{
        const columns=db.prepare("PRAGMA table_info(threads)").all().map(c=>c.name);
        if(!["source","id","cwd","rollout_path"].every(k=>columns.includes(k)))return [];
        return db.prepare("SELECT id,cwd,rollout_path FROM threads WHERE source='cli'"+
          (columns.includes("archived")?" AND COALESCE(archived,0)=0":"")).all();
      });
      for(const r of rows) {
        if(typeof r.rollout_path!=="string" || !sameFolder(r.cwd,cwd))continue;
        add("codex",r.id,path.join(dirs.codex,"sessions"),r.rollout_path);
      }
    }
  });
  collect("agy",()=>{
    const rows=select(path.join(dirs.agy,"conversation_summaries.db"),db=>{
      const cols=db.prepare("PRAGMA table_info(conversation_summaries)").all().map(c=>c.name);
      const fields=["conversation_id","agent_name","workspace_uris","parent_conversation_id","nesting_depth"].filter(c=>cols.includes(c));
      return db.prepare("SELECT "+fields.join(",")+" FROM conversation_summaries").all();
    });
    for(const r of rows) {
      const uris=parse(r.workspace_uris);
      if(!uuid.test(r.conversation_id)||r.nesting_depth||r.parent_conversation_id||worker.test(r.agent_name)||
         !Array.isArray(uris) || !uris.some(u=>{try{return sameFolder(fileURLToPath(u),cwd);}catch{return false;}}))continue;
      const root=path.join(dirs.agy,"brain");
      add("agy",r.conversation_id,root,path.join(root,r.conversation_id,".system_generated/logs/transcript.jsonl"),
        /^herdr-main(?:-[a-f0-9]{12})?$/i.test(r.agent_name));
    }
  });
  return {files,unavailable};
}

function matches(src,cwd) {
  if(!src)return false;
  if(src.provider==="agy")return true;
  for(const r of records(src.file)) {
    if(src.provider==="codex") {
      const p=r.payload;
      return r.type==="session_meta" && p?.source==="cli" && (p.id||p.session_id)===src.id &&
        !p.forked_from_id && sameFolder(p.cwd,cwd);
    }
    if(r.cwd && r.sessionId===src.id && !r.isSidechain)return sameFolder(r.cwd,cwd);
  }
  return false;
}
function available(cwd,provider,id,dirs=roots()) {
  if(!uuid.test(id))return false;
  try {return matches(sources(cwd,dirs).files.get(provider+":"+id),cwd);}catch{return false;}
}

function inspect(src,cwd,jobs,reports) {
  const state={}, proofs=new Map(), parents=new Set();
  let main=src.main,updated=0,child=false;
  function evidence(task,token) {
    if(!task || !task.context_id)return;
    if(!proofs.has(task.context_id))proofs.set(task.context_id,new Set());
    proofs.get(task.context_id).add(token);
  }
  function result(value) {
    if(typeof value!=="string" || !value.includes("delegation_id"))return;
    // Accept a structured launch receipt; never scan arbitrary prose for IDs.
    const start=value.indexOf("{"), obj=start>=0 && parse(value.slice(start).trim());
    const task=jobs.get(obj?.delegation_id);
    if(task && task.parent===obj.parent && obj.child && task.role===obj.role &&
       (task.child===obj.child || obj.launch?.address===obj.child))
      evidence(task,"job:"+task.id+":"+obj.child);
  }
  function input(text) {
    if(typeof text!=="string")return;
    if(/^\s*(?:메인에서 위임한 작업입니다\.\s*)?delegation_id:/i.test(text))child=true;
    const m=text.match(/^\s*(?:<pasted_content\b[^>]*>\s*)?(?:<hc\b[^>]*>\s*)?\[delegation_id: ([a-f0-9]{8,32})\]\s*\[report: (\d+)\]/i);
    if(m && reports.get(Number(m[2]))===m[1])evidence(jobs.get(m[1]),"report:"+m[2]);
  }
  for(const r of records(src.file)) {
    if(src.provider==="claude") {
      if(r.sessionId!==src.id || r.isSidechain)continue;
      if(r.type==="derived-from" && Array.isArray(r.sessions))
        for(const s of r.sessions)if(s.via==="fork" && uuid.test(s.id))parents.add(s.id);
      if(r.type==="custom-title" || r.type==="agent-name") {
        const name=r.customTitle||r.agentName;
        if(worker.test(name))return;
        if(name==="herdr-main")main=true;
      }
      if(r.cwd!==cwd && !sameFolder(r.cwd,cwd))continue;
      if(r.type==="user" && !r.isMeta && !r.isCompactSummary) {
        const body=r.message?.content;
        if(typeof body==="string")input(body);
        if(Array.isArray(body))for(const block of body) {
          if(block?.type==="text")input(block.text);
          if(block?.type==="tool_result")result(block.content);
        }
      }
    } else if(src.provider==="codex") {
      const p=r.payload||{};
      if(r.type==="response_item" && p.role==="developer" &&
        /Herdr 작업 인계 규칙|메인 · 목표와 결정의 담당자/.test(JSON.stringify(p.content)))main=true;
      if(r.type==="response_item" && p.type==="function_call_output")result(p.output);
      if(r.type==="event_msg") {
        if(p.type==="user_message")input(p.message);
        if(p.item?.type==="UserMessage" && Array.isArray(p.item.content))for(const c of p.item.content)input(c.text);
      }
    } else {
      if(r.type==="USER_INPUT")input(r.content?.match?.(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1]??r.content);
      if(r.type==="TOOL_RESPONSE" || r.type==="COMMAND_STATUS")result(r.content);
    }
    if(child)return;
    applyEvent(state,src.provider,r);
    const stamp=Date.parse(r.timestamp || r.created_at);
    if(Number.isFinite(stamp))updated=Math.max(updated,stamp);
  }
  delete state.ignore;
  if(!main && !proofs.size)return;
  return {...src,proofs,parents,state,note:digest(state),updated:updated||Math.floor(fs.statSync(src.file).mtimeMs)};
}

// A fork can copy the original's launch receipts. Assign shared evidence to
// the recorded ancestor. Leave genuinely conflicting or ambiguous links alone.
function assignments(candidates) {
  const groups=new Map(),assigned=new Map();
  for(const item of candidates)for(const [id,tokens] of item.proofs) {
    if(!groups.has(id))groups.set(id,new Map());
    const group=groups.get(id);
    for(const token of tokens) {
      if(!group.has(token))group.set(token,[]);
      group.get(token).push(item);
    }
  }
  for(const [id,group] of groups) {
    const unique=new Set(),inherited=new Set();
    for(const sources of group.values()) {
      if(sources.length===1)unique.add(sources[0]);
      else {
        const origin=sources.filter(s=>!sources.some(other=>s.parents.has(other.id)));
        if(origin.length===1)inherited.add(origin[0]);
      }
    }
    const choice=unique.size?unique:inherited;
    if(choice.size===1)assigned.set(id,[...choice][0]);
  }
  return assigned;
}

function refresh(db,ns,cwd,dirs=roots()) {
  tx(db,()=>adoptLegacy(db,ns,cwd));
  const {files,unavailable}=sources(cwd,dirs);
  const tasks=db.prepare("SELECT id,provider,conversation,context_id,role,child,parent FROM work WHERE ns=? AND cwd=?").all(ns,cwd);
  const jobs=new Map(tasks.map(t=>[t.id,t]));
  const children=new Set(tasks.filter(t=>t.conversation).map(t=>t.provider+":"+t.conversation));
  const reports=new Map(db.prepare("SELECT r.number,w.id FROM reports r JOIN work w ON w.id=r.work_id AND w.ns=r.ns WHERE w.ns=? AND w.cwd=?")
    .all(ns,cwd).map(r=>[r.number,r.id]));
  const linked=()=>db.prepare("SELECT s.*,c.ns FROM main_sources s JOIN main_contexts c ON c.id=s.context_id WHERE c.cwd=?").all(cwd);
  const seen=new Set(linked().map(r=>r.provider+":"+r.conversation));
  const pending=db.prepare("SELECT 1 FROM main_contexts c WHERE c.ns=? AND c.cwd=? AND c.previous_ticket IS NULL AND c.merged_into IS NULL AND NOT EXISTS (SELECT 1 FROM main_sources WHERE context_id=c.id) LIMIT 1").get(ns,cwd);
  const candidates=[],valid=new Set();
  for(const src of files.values()) {
    if(!src || children.has(key(src)))continue;
    try {
      if(!matches(src,cwd))continue;
      valid.add(key(src));
      if(process.env.HERDR_AUTOSAVE==="0" || (!pending && seen.has(key(src))))continue;
      const candidate=inspect(src,cwd,jobs,reports);
      if(candidate)candidates.push(candidate);
    } catch {unavailable.push(src.provider);}
  }
  const assigned=assignments(candidates);
  return tx(db,()=>{
    const links=linked();
    const existing=new Set(links.map(r=>r.provider+":"+r.conversation));
    for(const item of candidates) {
      const ids=[];
      for(const [id,confirmed] of assigned) {
        if(confirmed!==item)continue;
        const c=db.prepare("SELECT * FROM main_contexts WHERE id=? AND ns=? AND cwd=? AND previous_ticket IS NULL AND merged_into IS NULL")
          .get(id,ns,cwd);
        if(!c || (c.agent && !c.agent.startsWith(item.provider+":")) || links.some(r=>r.context_id===id))continue;
        if(!db.prepare("SELECT 1 FROM work WHERE context_id=? AND ns=? AND cwd=?").get(id,ns,cwd))continue;
        ids.push(id);
      }
      // A transcript without a ledger binding has no namespace metadata.
      if(!ids.length && !existing.has(key(item)) && ns==="default" && item.note && !item.proofs.size) {
        const row=db.prepare("INSERT INTO main_contexts(ns,cwd,ticket,owner,owner_ms,updated) VALUES(?,?,?,?,?,?) RETURNING id")
          .get(ns,cwd,randomUUID(),"history-"+item.id,0,item.updated);
        ids.push(row.id);
      }
      for(const id of ids) {
        bindSource(db,id,item.provider,item.id);
        if(!item.note)continue;
        db.prepare("INSERT OR IGNORE INTO automatic_checkpoints VALUES(?,?,?,?,?,?,?)").run(
          id,item.provider,item.id,item.updated,item.state.goal.slice(0,240),item.note.summary,JSON.stringify(item.state));
      }
      if(ids.length)existing.add(key(item));
    }
    const rows=listContexts(db,ns,cwd).map(row=>{
      const native=valid.has(row.provider+":"+row.conversation);
      const title=row.manual?row.preview:row.goal || (row.automatic_at?row.preview:null);
      return {...row,preview:title||"위임 기록 · 메인 요약 없음",native,
        conversation:native?row.conversation:null, owner:row.owner.startsWith("history-")?null:row.owner};
    });
    return {rows,unavailable:[...new Set(unavailable)]};
  });
}
module.exports={refresh,available,assignments};
