const {test}=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {pathToFileURL}=require("node:url");
const {DatabaseSync}=require("node:sqlite");
const {directory,openLedger,tx}=require("../src/bin/herdr-work.cjs");
const {roots}=require("../src/bin/herdr-autosave.cjs");
const {contextAction,ownerContext}=require("../src/bin/herdr-context.cjs");
const {refresh,available}=require("../src/bin/herdr-history.cjs");

function setup(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"Herdr 작업 "));
  const cwd=directory(dir),db=openLedger(path.join(cwd,"ledger")),dirs=roots(cwd,{});
  for(const root of Object.values(dirs))fs.mkdirSync(root,{recursive:true});
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const list=()=>refresh(db,"default",cwd,dirs).rows;
  const run=(addr,agent,command,options={})=>tx(db,()=>contextAction(db,"default",cwd,
    {address:addr,created_ms:1,labels:{"herdr.space":"test"}},agent,command,options));
  function seed(addr,id,child) {
    const ctx=ownerContext(db,"default",cwd,{address:addr,created_ms:1},"claude:1",true);
    db.prepare("INSERT INTO work(ns,id,role,cwd,context_id,title,parent,child,updated) VALUES('default',?,'reviewer',?,?,'child title',?,?,1)")
      .run(id,cwd,ctx.id,addr,child);
    db.prepare("INSERT INTO reports(ns,work_id,dispatch,kind,body) VALUES('default',?,1,'status','ok')").run(id);
    return {type:"tool_result",content:JSON.stringify({delegation_id:id,role:"reviewer",child,parent:addr})};
  }
  function transcript(file,records) {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,records.map(r=>JSON.stringify(r)+"\n").join(""));
    return file;
  }
  function claude(id,rows) {
    return transcript(path.join(dirs.claude,"projects",cwd.replace(/[^a-z0-9]/gi,"-"),id+".jsonl"),
      rows.map(row=>({sessionId:id,cwd,...row})));
  }
  return {cwd,db,dirs,list,run,seed,claude,transcript};
}
const user=content=>({type:"user",message:{content}});
test("two former owners of the same conversation display once and move only after a successful claim",t=>{
  const {seed,list,run,db,claude,cwd,dirs}=setup(t);
  const id=randomUUID(),a=seed("a","a1234567","t8"), b=seed("b","b1234567","t9");
  run("a","claude:1","checkpoint",{"--task":"Keep this agreement"});
  const file=claude(id,[user("메인 요청\napi_key=private"),user([a]),user([b])]);
  const parents=()=>db.prepare("SELECT parent FROM work ORDER BY id").all().map(r=>r.parent);
  const rows=list();
  assert.equal(rows.length,1);
  assert.equal(rows[0].conversation,id);
  assert.equal(rows[0].jobs,2);assert.equal(rows[0].unconfirmed,2);
  assert.equal(rows[0].preview,"Keep this agreement");
  assert.equal(rows[0].goal,"메인 요청");
  assert.equal(rows[0].native,true);
  const preview=run("c","codex:2","context",{"--from":rows[0].ticket});
  assert.equal(preview.jobs,2);assert.equal(preview.unconfirmed,2);
  assert.match(preview.markdown,/Keep this agreement/);
  assert.deepEqual(list(),rows);
  assert.deepEqual(parents(),["a","b"]);
  assert.equal(available(cwd,"claude",id,dirs),true);
  assert.equal(refresh(db,"other",cwd,dirs).rows.length,0);
  assert.throws(()=>run("c","codex:2","takeover",{"--from":randomUUID()}));
  assert.deepEqual(parents(),["a","b"]);
  const claimed=run("c","codex:2","takeover",{"--from":rows[0].ticket});
  assert.equal(claimed.jobs,2);assert.equal(claimed.unconfirmed,2);
  assert.match(claimed.markdown,/Keep this agreement/);
  assert.doesNotMatch(claimed.markdown,/private/);
  assert.deepEqual(parents(),["c","c"]);
  assert.equal(list().length,1);
  assert.equal(list()[0].native,false);
  assert.throws(()=>run("d","claude:3","takeover",{"--from":rows[0].ticket}));
  fs.unlinkSync(file);
  assert.equal(available(cwd,"claude",id,dirs),false);
});

test("a fork retains its own work without claiming copied receipts or report notifications",t=>{
  const {seed,list,claude}=setup(t);
  const first=randomUUID(),second=randomUUID();
  const a=seed("t1","a1234567","t8"),b=seed("t2","b1234567","t9");
  const common=[user("original"),user([a]),user("<pasted_content>\n[delegation_id: a1234567]\n[report: 1]")];
  claude(first,common);
  claude(second,[{type:"derived-from",sessions:[{via:"fork",id:first}]},...common,user("follow up"),user([b])]);
  const rows=list();
  assert.equal(rows.length,2);
  assert.deepEqual(rows.map(r=>[r.owner,r.conversation,r.jobs]).sort(),[["t1",first,1],["t2",second,1]]);
  assert.deepEqual(list(),rows);
});

test("historical main detection excludes children, wrong directories, missing transcripts and invented matches",t=>{
  const {list,seed,claude,cwd}=setup(t);
  const marker={type:"custom-title",customTitle:"herdr-main"};
  const original=randomUUID(),file=claude(original,[marker,user("기존 목표")]);
  claude(randomUUID(),[marker,user("메인에서 위임한 작업입니다.\ndelegation_id: a1234567")]);
  claude(randomUUID(),[marker,{...user("다른 폴더"),cwd:path.dirname(cwd)}]);
  claude(randomUUID(),[marker,{...user("내부 대화"),isSidechain:true}]);
  const receipt=seed("t1","a1234567","t2");
  for(let i=0;i<2;i++)claude(randomUUID(),[user("ambiguous"),user([receipt])]);
  const rows=list();
  assert.equal(rows.length,2);
  assert.ok(rows.some(r=>r.conversation===original && r.preview==="기존 목표"));
  assert.ok(rows.some(r=>!r.native && r.jobs===1 && !r.preview.includes("child title")));
  fs.unlinkSync(file);
  assert.equal(list().filter(r=>r.native).length,0);
});

test("Codex and agy import only verified top-level Herdr mains, including work without delegation",t=>{
  const {cwd,dirs,list,transcript}=setup(t);
  const codex=new DatabaseSync(path.join(dirs.sqlite,"state_5.sqlite"));
  codex.exec("CREATE TABLE threads(id TEXT,cwd TEXT,rollout_path TEXT,source TEXT)");
  const make=(source,prompt)=>{
    const id=randomUUID(),file=path.join(dirs.codex,"sessions",id+".jsonl");
    codex.prepare("INSERT INTO threads VALUES(?,?,?,?)").run(id,cwd,file,source);
    transcript(file,[{type:"session_meta",payload:{source,cwd,id}},
      {type:"response_item",payload:{role:"developer",content:prompt}},
      {type:"event_msg",payload:{type:"user_message",message:"Codex goal"}}]);
    return id;
  };
  const c=make("cli","Herdr 작업 인계 규칙");
  make("vscode","Herdr 작업 인계 규칙");make("cli","ordinary CLI");codex.close();
  const agy=new DatabaseSync(path.join(dirs.agy,"conversation_summaries.db"));
  agy.exec("CREATE TABLE conversation_summaries(conversation_id TEXT,workspace_uris TEXT,agent_name TEXT,nesting_depth INTEGER)");
  const add=(name,depth)=>{
    const id=randomUUID();
    agy.prepare("INSERT INTO conversation_summaries VALUES(?,?,?,?)").run(id,JSON.stringify([pathToFileURL(cwd).href]),name,depth);
    transcript(path.join(dirs.agy,"brain",id,".system_generated/logs/transcript.jsonl"),[
      {type:"USER_INPUT",content:"<USER_REQUEST>agy 목표</USER_REQUEST>"}]);
    return id;
  };
  const a=add("herdr-main-abc123def456",0);
  add("herdr-main-abc123def456",1);add("herdr-code-abc123def456",0);agy.close();
  const saved=process.env.HERDR_AUTOSAVE;
  try {process.env.HERDR_AUTOSAVE="0";assert.deepEqual(list(),[]);}
  finally {if(saved===undefined)delete process.env.HERDR_AUTOSAVE;else process.env.HERDR_AUTOSAVE=saved;}
  assert.deepEqual(list().map(r=>r.conversation).sort(),[a,c].sort());
  assert.equal(list().length,2);
});
