// Use the real ledger and dispatcher, and simulate only the terminal transport.
// Never address the user's own terminals.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {randomUUID}=require("node:crypto");
const {run,openLedger,directory}=require("../src/bin/herdr-work.cjs");
const {sweep,GRACE,history}=require("../src/bin/herdr-lifecycle.cjs");

function fixture(t) {
  const root=directory(fs.mkdtempSync(path.join(os.tmpdir(),"herdr life ")));
  const cwd=path.join(root,"project"),store=path.join(root,"state","delegations");
  fs.mkdirSync(cwd);
  const db=openLedger(store),ns="life",logs=new Map(),sent=[],killed=[],launches=[];
  const env={HC_SESSION:process.env.HC_SESSION,HC_TERMINAL_ID:process.env.HC_TERMINAL_ID,CLAUDE_CONFIG_DIR:process.env.CLAUDE_CONFIG_DIR};
  process.env.HC_SESSION=ns;process.env.CLAUDE_CONFIG_DIR=path.join(root,"claude");
  t.after(()=>{
    db.close();fs.rmSync(root,{recursive:true,force:true});
    for(const [k,v] of Object.entries(env))if(v===undefined)delete process.env[k];else process.env[k]=v;
  });
  function term(address,labels,app="claude") {
    const pid=100+logs.size;
    logs.set(address,{address,state:"live",created_ms:pid,cwd,foreground:{name:app,pid},labels,keep:true,
      turn:1,status_ms:Date.now()+500,status:{state:"done",app}});
  }
  term("parent",{"herdr.space":"s"});term("other",{"herdr.space":"other"});
  function hc([cmd,...args]) {
    if(cmd==="get")return logs.get(args[0]);
    if(cmd==="ls"){
      const [key,value]=args.at(-1).split("=");
      return {terminals:[...logs.values()].filter(x=>x.labels[key]===value && (args.includes("--all") || x.state==="live"))};
    }
    if(cmd==="run"){
      launches.push(args);
      const labels=Object.fromEntries(args.flatMap((v,i)=>v==="--label"?[args[i+1].split("=")]:[]));
      term("child"+launches.length,labels);
      const session=args[args.indexOf("--session-id")+1];
      if(args.includes("--session-id")) {
        const dir=path.join(process.env.CLAUDE_CONFIG_DIR,"projects","project");
        fs.mkdirSync(dir,{recursive:true});
        fs.writeFileSync(path.join(dir,session+".jsonl"),JSON.stringify({type:"user",cwd,sessionId:session,message:{content:args.at(-1)}})+"\n");
      }
      return {};
    }
    if(cmd==="kill"){logs.get(args[0]).state="dead";killed.push(args[0]);return {};}
    if(cmd==="send"){sent.push(args);return {};}
    if(cmd==="label"){
      const [k,v]=args[1].split("=");logs.get(args[0]).labels[k]=v;return {};
    }
    throw Error(cmd);
  }
  function call(who,...args) {
    process.env.HC_TERMINAL_ID=who;
    if(args[0]!=="report")args.push("--cwd",cwd);
    return run(args,{store,hc:"hc",call:hc,prepare:()=>["claude","--session-id",randomUUID(),"HERDR_INITIAL_TASK"]});
  }
  const launch=(role,key,who="parent",...extra)=>call(who,role,"--work-key",key,"--task","작업",...extra);
  const report=(job,state="completed")=>call(job.child,"report","--request",job.request_id,"--state",state,"결과");
  const ack=(r,...args)=>call("parent","ack","--report",String(r.number),"--state","read",...args);
  const finish=r=>ack(r,"--finish","검증 통과");
  const observed=new Map();
  const poll=(batch,time=0,resolve)=>sweep(db,ns,batch,hc,observed,time,resolve);
  return {db,logs,launches,sent,killed,call,launch,report,ack,finish,poll};
}

test("keep across review, resume the same workers over several rounds, close only after both are settled",t=>{
  const {launch,report,ack,finish,poll,killed,call,launches,logs}=fixture(t);
  const code=launch("code","search"),review=launch("reviewer","search");
  const a=report(code),b=report(review);
  assert.equal(ack(a,"--keep","리뷰 후 수정").session,"kept");
  const mine=call("parent","list","--scope","mine").find(item=>item.delegation_id===code.delegation_id);
  assert.equal(mine.report_number,a.number);
  assert.equal(mine.session_reason,"리뷰 후 수정");
  assert.deepEqual(call("other","list","--scope","mine"),[]);
  assert.equal(finish(b).session,"waiting");
  assert.throws(()=>launch("code","round2"),/--continue/);
  assert.throws(()=>launch("reviewer","round2"),/--new/);
  assert.throws(()=>launch("code","search","parent","--new","unrelated"),/새 키/);
  const again=call("parent","code","--continue",code.delegation_id,"--task","리뷰 지적 수정");
  const verify=launch("reviewer","search");
  for(const [current,orig] of [[again,code],[verify,review]]) {
    assert.equal(current.mode,"reuse");assert.equal(current.child,orig.child);
    assert.equal(current.delegation_id,orig.delegation_id);assert.equal(current.dispatch,2);
  }
  assert.equal(launches.length,2);
  assert.throws(()=>finish(a),/최신/);
  const c=report(again),d=report(verify);
  assert.equal(finish(c).session,"waiting");
  const {batch}=finish(d);
  assert.ok(batch);
  poll(batch);poll(batch,GRACE-1);
  assert.deepEqual(killed,[]);
  poll(batch,GRACE);
  assert.deepEqual(killed.sort(),[code.child,review.child].sort());
  assert.equal(logs.get("parent").state,"live");
  const resumed=launch("code","search");
  assert.equal(resumed.mode,"resume");
  assert.equal(resumed.delegation_id,code.delegation_id);
  assert.equal(launches.at(-1)[launches.at(-1).indexOf("--resume")+1],launches[0][launches[0].indexOf("--session-id")+1]);
  assert.equal(call("parent","results","--continue",code.delegation_id).reports.length,2);
});

test("receipt, read or applied alone never close a worker and unrelated main and role stay independent",t=>{
  const {launch,report,call,ack,killed,db}=fixture(t);
  const j=launch("code","one"),r=report(j);
  ack(r);
  call("parent","ack","--report",String(r.number),"--state","applied");
  assert.equal(db.prepare("SELECT batch FROM worker_sessions").get().batch,null);
  assert.throws(()=>call("other","ack","--report",String(r.number),"--state","read","--finish","wrong main"));
  assert.throws(()=>ack(r,"--keep","   "));
  assert.equal(launch("code","two","other").mode,"new");
  assert.equal(launch("planner","another").mode,"new");
  assert.equal(launch("code","independent","parent","--new","별도 산출물").mode,"new");
  assert.deepEqual(killed,[]);
});

test("rework, a new hold or a fresh report revokes an already scheduled close",t=>{
  const {launch,report,ack,finish,poll,killed}=fixture(t);
  const job=launch("code","group"),r=report(job);
  const old=finish(r);poll(old.batch);
  ack(r,"--keep","수정 대기");
  poll(old.batch,GRACE*100);
  const next=finish(r);poll(next.batch);
  const reused=launch("code","group");
  poll(next.batch,GRACE*100);
  const completed=report(reused),last=finish(completed);
  poll(last.batch);
  const blocked=report(reused,"blocked");
  assert.throws(()=>finish(blocked),/최신/);
  poll(last.batch,GRACE*100);
  assert.deepEqual(killed,[]);
});

test("new related review cancels pending cleanup even when the implementation was already approved",t=>{
  const {launch,report,finish,poll,killed}=fixture(t);
  const a=launch("code","key"),approved=finish(report(a));
  poll(approved.batch);
  launch("reviewer","key");
  poll(approved.batch,GRACE*100);
  assert.deepEqual(killed,[]);
});

test("busy, blocked, pinned, replaced, manually used and unverifiable sessions are protected",t=>{
  const {launch,report,finish,poll,killed,logs}=fixture(t);
  const job=launch("architect","one"),r=report(job);
  const original=structuredClone(logs.get(job.child));
  for(const change of [
    {status:{state:"working"}},{status:{state:"blocked",kind:"permission"}},
    {labels:{...original.labels,"herdr.pinned":"1"}},
    {created_ms:999},{foreground:{name:"zsh",pid:123}},{labels:{}},{turn:5},
    {labels:{...original.labels,"herdr.instance":randomUUID()}},{cwd:os.tmpdir()},
    {foreground:{...original.foreground,pid:999}}
  ]){
    const {batch}=finish(r);
    logs.set(job.child,original);poll(batch);
    logs.set(job.child,{...original,...change});poll(batch,GRACE+1);
    logs.set(job.child,original);poll(batch,GRACE*100);
    assert.deepEqual(killed,[]);
  }
  const {batch}=finish(r);poll(batch);poll(batch,GRACE+1,()=>undefined);
  assert.deepEqual(killed,[]);
  poll(batch,GRACE*2,row=>{logs.get(job.child).status={state:"working"};return history(row);});
  assert.deepEqual(killed,[]);
});

test("handoff preserves cache decisions, invalidates a pending close and allows the new main to reuse",t=>{
  const {launch,report,ack,finish,poll,killed,call}=fixture(t);
  const code=launch("code","feature"),other=launch("planner","question");
  ack(report(code),"--keep","리뷰 후 수정");
  const {batch}=finish(report(other));
  poll(batch);
  const {ticket}=call("parent","context");
  const snapshot=call("other","takeover","--from",ticket);
  assert.match(snapshot.markdown,/보관 중 · 리뷰 후 수정/);
  poll(batch,GRACE*2);
  assert.deepEqual(killed,[]);
  assert.equal(call("other","code","--continue",code.delegation_id,"--task","수정").child,code.child);
});

test("Codex requires the rollout and agy requires a matching transcript before closing",t=>{
  const {DatabaseSync}=require("node:sqlite");
  const root=directory(fs.mkdtempSync(path.join(os.tmpdir(),"herdr history ")));
  const old={HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,CODEX_HOME:process.env.CODEX_HOME,CODEX_SQLITE_HOME:process.env.CODEX_SQLITE_HOME};
  t.after(()=>{
    for(const [k,v] of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;
    fs.rmSync(root,{recursive:true,force:true});
  });
  Object.assign(process.env,{HOME:root,USERPROFILE:root,CODEX_HOME:root,CODEX_SQLITE_HOME:root});
  const id="aa1234bb",session=randomUUID(),role="reviewer",cwd=root;
  const message="메인에서 위임한 작업입니다.\ndelegation_id: "+id+"\nrole: reviewer\n\n검토";
  const c=new DatabaseSync(path.join(root,"state_5.sqlite")),file=path.join(root,"rollout.jsonl");
  c.exec("CREATE TABLE threads(id TEXT,cwd TEXT,source TEXT,first_user_message TEXT,rollout_path TEXT)");
  c.prepare("INSERT INTO threads VALUES(?,?,'cli',?,?)").run(session,cwd,message,file);c.close();
  const row={id,role,cwd,provider:"codex"};
  assert.equal(history(row),undefined);
  fs.writeFileSync(file,JSON.stringify({type:"session_meta",payload:{id:session,cwd}}));
  assert.equal(history(row),session);
  assert.equal(history({...row,conversation:randomUUID()}),undefined);
  const base=path.join(root,".gemini","antigravity-cli"),logs=path.join(base,"brain",session,".system_generated","logs");
  fs.mkdirSync(logs,{recursive:true});
  const a=new DatabaseSync(path.join(base,"conversation_summaries.db"));
  a.exec("CREATE TABLE conversation_summaries(conversation_id TEXT,workspace_uris TEXT)");
  a.prepare("INSERT INTO conversation_summaries VALUES(?,?)").run(session,JSON.stringify([require("node:url").pathToFileURL(cwd).href]));a.close();
  row.provider="agy";
  assert.equal(history(row),undefined);
  fs.writeFileSync(path.join(logs,"transcript.jsonl"),JSON.stringify({type:"USER_INPUT",content:"<USER_REQUEST>"+message}));
  assert.equal(history(row),session);
  assert.equal(history({...row,role:"code"}),undefined);
});
