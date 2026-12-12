// A report says what a worker produced. Only its owner can decide whether
// more work is likely. Time alone never authorizes closing a terminal.
const {spawn}=require("node:child_process");
const {randomUUID}=require("node:crypto");
const path=require("node:path");
const GRACE=10_000;

function migrate(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS worker_sessions(
    ns TEXT, id TEXT, dispatch INTEGER NOT NULL, instance TEXT NOT NULL,
    report INTEGER, decision TEXT, reason TEXT, batch TEXT, PRIMARY KEY(ns,id))`);
}
const query=`SELECT w.*,s.instance,s.report,s.decision,s.reason,s.batch,r.kind,r.number,r.read_at
  FROM worker_sessions s JOIN work w ON s.ns=w.ns AND s.id=w.id AND s.dispatch=w.dispatch
  LEFT JOIN reports r ON r.number=(SELECT max(number) FROM reports
    WHERE ns=w.ns AND work_id=w.id AND dispatch=w.dispatch) WHERE w.ns=?`;
const final=row=>row.kind==="completed" || row.kind==="document";
const current=(db,ns,id)=>db.prepare(query+" AND w.id=?").get(ns,id);
const group=(db,row)=>row.work_key ? db.prepare(query+" AND w.cwd=? AND w.context_id=? AND w.work_key=?")
  .all(row.ns,row.cwd,row.context_id,row.work_key) : [row];

function cancel(db,batch) {
  if(batch)db.prepare("UPDATE worker_sessions SET batch=NULL WHERE batch=?").run(batch);
}

function track(db,ns,id,dispatch,instance) {
  // Follow-ups consume any reservation and cancel a pending close for the
  // entire deliverable, including a reviewer waiting for another revision.
  cancel(db,db.prepare("SELECT batch FROM worker_sessions WHERE ns=? AND id=?").get(ns,id)?.batch);
  db.prepare("INSERT OR REPLACE INTO worker_sessions(ns,id,dispatch,instance) VALUES(?,?,?,?)")
    .run(ns,id,dispatch,instance);
  for(const member of group(db,current(db,ns,id)))cancel(db,member.batch);
}

function decide(db,ns,number,options) {
  const keep=options["--keep"], finish=options["--finish"];
  if(keep===undefined && finish===undefined)return {};
  if(keep!==undefined && finish!==undefined)throw Error("--keep 또는 --finish 중 하나만 지정하세요.");
  const reason=(keep??finish).trim();
  if(!reason || reason.length>240)throw Error("후속 작업 또는 종료 근거를 240자 이내로 적어 주세요.");
  const row=db.prepare(query+" AND r.number=?").get(ns,number);
  if(!row || !final(row))throw Error("관리 중인 서브세션의 최신 완료 보고를 지정하세요.");
  const decision=keep!==undefined?"keep":"finish";
  cancel(db,row.batch);
  db.prepare("UPDATE worker_sessions SET report=?,decision=?,reason=? WHERE ns=? AND id=?")
    .run(number,decision,reason,ns,row.id);
  if(decision==="keep")return {session:"kept",followup:row.role+" --continue "+row.id+" --task <후속 요청>"};
  const members=group(db,current(db,ns,row.id));
  const waiting=members.filter(m=>!ready(m));
  if(waiting.length)return {session:"waiting",waiting_for:waiting.map(m=>({role:m.role,id:m.id,report:m.number}))};
  const batch=randomUUID();
  for(const item of members)db.prepare("UPDATE worker_sessions SET batch=? WHERE ns=? AND id=?").run(batch,ns,item.id);
  return {session:"scheduled",batch};
}
const ready=row=>final(row) && row.read_at && row.decision==="finish" && row.report===row.number;

// Never infer equivalence from role alone. Require an explicit choice when
// an existing worker could take the follow-up.
function checkNew(db,ns,context,role,hc) {
  if(!context)return;
  const rows=db.prepare(query+" AND w.context_id=? AND w.role=?").all(ns,context.id,role);
  const candidates=[];
  for(const row of rows) {
    if(!final(row))continue;
    const live=hc(["ls","--label","herdr.instance="+row.instance]).terminals;
    if(!live.some(t=>t.address===row.child && t.state==="live"))continue;
    candidates.push([row.work_key || row.title,row.decision==="keep"?row.reason:"",role+" --continue "+row.id+" --task <후속 요청>"].filter(Boolean).join(" · "));
  }
  if(candidates.length)throw Error("같은 메인에 완료된 "+role+" 세션이 남아 있습니다. 후속 작업이면 아래 위임을 사용하세요. 별개 작업이면 새 키와 --new <독립 작업인 이유>를 지정하세요.\n"+candidates.join("\n"));
}

function identity(row,t) {
  const {agentIdentity,directory}=require("./herdr-work.cjs");
  const l=t?.labels;
  // hc.keep is recovery after a core restart. A pin is a separate app label.
  if(!t || t.state!=="live" || l?.["herdr.pinned"]==="1" || t.address!==row.child || t.created_ms!==row.child_ms ||
    !l?.["herdr.space"] || l["herdr.delegation"]!==row.id || l["herdr.work"]!==row.id ||
    l["herdr.role"]!==row.role || l["herdr.instance"]!==row.instance ||
    (row.binding && l["herdr.report-binding"]!==row.binding) || directory(t.cwd)!==row.cwd ||
    !["done","idle"].includes(t.status?.state) || t.status.kind ||
    !Number.isSafeInteger(t.status_ms) || t.status_ms<row.updated || !Number.isSafeInteger(t.turn))return null;
  const agent=agentIdentity(t);
  if(!agent?.startsWith(row.provider+":"))return null;
  return [agent,t.turn,t.status_ms].join("/");
}

function history(row) {
  const {claudeHistory,codexHistory,agyHistory}=require("./herdr-work.cjs");
  const matches=row.provider==="claude"?claudeHistory(row.cwd,row.id,row.conversation):
    row.provider==="codex"?codexHistory(row.cwd,row.id,null,null,null,true):agyHistory(row.cwd,row.id);
  const ids=new Set(matches.filter(r=>r.role===row.role).map(r=>r.session));
  if(ids.size!==1)return;
  const [id]=ids;
  if(!row.conversation || row.conversation===id)return id;
}

// Each batch is bound to one main, one deliverable and the precise final
// receipts. Re-read these and the foreground identity under the dispatch lock.
function sweep(db,ns,batch,hc,observed,now=Date.now(),resolve=history) {
  const {tx}=require("./herdr-work.cjs");
  const rows=db.prepare(query+" AND s.batch=?").all(ns,batch);
  if(!rows.length)return false;
  if(!rows.every(ready)) {cancel(db,batch);return false;}
  let stable=true;
  for(const row of rows) {
    const t=hc(["get",row.child]),key=identity(row,t),last=observed.get(row.instance);
    if(last && (last.key!==key || last.parent!==row.parent || last.owner!==row.parent_ms)) {
      cancel(db,batch);return false;
    }
    if(!key){stable=false;continue;}
    if(!last)observed.set(row.instance,{key,parent:row.parent,owner:row.parent_ms,since:now});
    if(!last || now-last.since<GRACE)stable=false;
  }
  if(!stable)return true;
  for(const row of rows) {
    const conversation=resolve(row);
    if(!conversation)return true;
    // Save the verified resume ID durably before terminating the program.
    db.prepare("UPDATE work SET conversation=? WHERE ns=? AND id=? AND dispatch=? AND conversation IS NULL")
      .run(conversation,ns,row.id,row.dispatch);
    row.conversation=conversation;
  }
  return tx(db,()=>{
    const members=group(db,rows[0]);
    if(members.length!==rows.length || !members.every(m=>m.batch===batch && ready(m))) {
      cancel(db,batch);return false;
    }
    for(const row of rows) {
      const fresh=members.find(member=>member.id===row.id);
      if(!fresh || fresh.batch!==batch || fresh.instance!==row.instance || fresh.dispatch!==row.dispatch ||
         fresh.conversation!==row.conversation || fresh.context_id!==row.context_id ||
         fresh.parent!==row.parent || fresh.parent_ms!==row.parent_ms ||
         identity(fresh,hc(["get",fresh.child]))!==observed.get(row.instance).key) {
        cancel(db,batch);return false;
      }
    }
    for(const fresh of members) {
      if(identity(fresh,hc(["get",fresh.child]))!==observed.get(fresh.instance).key) {
        cancel(db,batch);return false;
      }
      hc(["kill",fresh.child]);
      db.prepare("DELETE FROM worker_sessions WHERE ns=? AND id=? AND batch=?").run(ns,fresh.id,batch);
    }
    return false;
  });
}

// Only run a short-lived host watcher for an explicitly finalized batch.
// Waiting for review or revision needs no polling process or model calls.
function start(ns,store,hc,batch) {
  const child=spawn(process.execPath,[__filename,"--watch",ns,store,hc,batch],
    {detached:true,stdio:"ignore",windowsHide:true,cwd:path.dirname(store)});
  child.on("error",()=>console.error("Herdr 서브세션 정리 감시기를 시작하지 못했습니다."));
  child.unref();
}
async function watch(ns,store,exe,batch) {
  const {openLedger,hcClient}=require("./herdr-work.cjs");
  const db=openLedger(store),hc=hcClient(exe,ns),observed=new Map();
  try {
    const deadline=Date.now()+120000;
    while(Date.now()<deadline) {
      try {if(!sweep(db,ns,batch,hc,observed))return;}
      catch { /* An uncertain status is never a reason to close. */ }
      await new Promise(r=>setTimeout(r,2500));
    }
  } finally {cancel(db,batch);db.close();}
}
module.exports={migrate,track,decide,checkNew,sweep,start,history,GRACE,cancel};
if(require.main===module && process.argv[2]==="--watch")
  watch(...process.argv.slice(3)).catch(()=>{process.exitCode=1;});
