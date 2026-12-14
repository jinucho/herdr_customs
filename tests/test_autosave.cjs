const assert=require("node:assert/strict");
const {test}=require("node:test");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {randomUUID}=require("node:crypto");
const {pathToFileURL}=require("node:url");
const {DatabaseSync}=require("node:sqlite");
const {openLedger,directory,tx}=require("../src/bin/herdr-work.cjs");
const {contextAction}=require("../src/bin/herdr-context.cjs");
const {roots,locate,isMain,tick,followerIdentity}=require("../src/bin/herdr-autosave.cjs");
const {applyEvent,digest}=require("../src/bin/herdr-activity.cjs");
const {watcher,blocks}=require("../src/bin/herdr-charts.cjs");

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"Herdr auto "));
  const folder=path.join(root,"테스트 workspace");
  fs.mkdirSync(folder);
  const cwd=directory(folder), dirs=roots(root,{}),store=path.join(root,"ledger");
  const db=openLedger(store);
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
  for(const dir of Object.values(dirs))fs.mkdirSync(dir,{recursive:true});
  const main=(provider,pid)=>({ns:"local",cwd,provider,started:Date.now(),agent:provider+":"+pid,
    self:{address:"t"+pid,created_ms:pid,state:"live",labels:{"herdr.space":"s"},cwd}});
  const run=(spec,command,options={})=>tx(db,()=>contextAction(db,spec.ns,spec.cwd,spec.self,spec.agent,command,options));
  return {root,cwd,dirs,store,db,main,run};
}
function append(file,...rows){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.appendFileSync(file,rows.map(r=>JSON.stringify(r)+"\n").join(""));
}
const claude=(sessionId,cwd,content,type="user")=>({type,sessionId,cwd,message:{content}});
const codex=(type,text,phase)=>({type:"event_msg",payload:{type:"item_completed",item:{type,phase,content:[{type:"text",text}]}}});
const agy=text=>({type:"USER_INPUT",content:"<USER_REQUEST>\n"+text+"\n</USER_REQUEST>\n<OTHER>skip</OTHER>"});

const chart="flowchart LR\n사용자-->검토";
const fenced="설명\n```Mermaid\n"+chart+"\n```\n끝";
test("Only complete top-level Mermaid blocks reach the renderer",()=>{
  assert.deepEqual(blocks("~~~~md\n"+fenced+"\n~~~~\n```mermaid\nunfinished"),[]);
  assert.deepEqual(blocks(fenced+"\n~~~mermaid\nsecond\n~~~"),[chart,"second"]);
});

test("A resumed Claude tab ignores old diagrams, user examples, tools and partial writes",async t=>{
  const {db,dirs,cwd,main}=fixture(t), spec=main("claude",8), id=randomUUID();
  const file=path.join(dirs.claude,"projects","test",id+".jsonl");
  const seen=[];
  spec.session=id;
  spec.charts=watcher(spec,async (s,b)=>{seen.push([s.self.address,b]);return true;});
  const reply=claude(id,cwd,fenced,"assistant");
  append(file,{...reply,timestamp:new Date(spec.started-10000).toISOString()},reply,claude(id,cwd,fenced));
  tick(db,spec,dirs);
  await spec.charts.flush();
  append(file,claude(id,cwd,[{type:"tool_result",content:fenced}]),
    claude(id,cwd,[{type:"thinking",thinking:fenced},{type:"tool_use",input:{content:fenced}}],"assistant"),
    {...reply,isSidechain:true},claude(randomUUID(),cwd,fenced,"assistant"));
  const line=Buffer.from(JSON.stringify(reply)+"\n");
  fs.appendFileSync(file,line.subarray(0,-6));
  tick(db,spec,dirs);
  await spec.charts.flush();
  assert.deepEqual(seen,[]);
  fs.appendFileSync(file,line.subarray(-6));
  tick(db,spec,dirs);
  await spec.charts.flush();
  assert.deepEqual(seen,[["t8",[chart]]]);
  assert.doesNotMatch(JSON.stringify(spec.state),/flowchart/);
});

test("A directly opened role renders the first live reply without writing a main checkpoint",async t=>{
  const {dirs,cwd,main}=fixture(t),spec=main("claude",12),id=randomUUID(),seen=[];
  delete spec.agent;
  spec.chartsOnly=true;
  spec.session=id;
  spec.charts=watcher(spec,async (_,b)=>{seen.push(b);return true;});
  append(path.join(dirs.claude,"projects","test",id+".jsonl"),
    {...claude(id,cwd,fenced,"assistant"),timestamp:new Date(spec.started+1).toISOString()});
  tick(null,spec,dirs);
  await spec.charts.flush();
  assert.deepEqual(seen,[[chart]]);
  assert.equal(spec.state,undefined);
});

test("Codex event mirrors and agy tool or thinking data do not produce extra diagrams",async ()=>{
  const seen=[],spec={started:Date.now()};
  const charts=watcher(spec,async (_,b)=>{seen.push(b);return true;});
  const feed=async (cli,row)=>{
    applyEvent(null,cli,row,charts);
    await charts.flush();
  };
  await feed("codex",codex("UserMessage",fenced));
  await feed("codex",{type:"response_item",payload:{type:"message",role:"developer",content:fenced}});
  await feed("agy",{type:"PLANNER_RESPONSE",status:"DONE",thinking:fenced,tool_calls:[{arguments:{content:fenced}}]});
  await feed("agy",{type:"PLANNER_RESPONSE",status:"RUNNING",content:fenced});
  assert.deepEqual(seen,[]);
  await feed("codex",codex("AgentMessage",fenced,"final_answer"));
  await feed("codex",{type:"event_msg",payload:{type:"task_complete",last_agent_message:fenced}});
  await feed("codex",{type:"response_item",payload:{type:"message",role:"assistant",content:[{type:"output_text",text:fenced}]}});
  assert.deepEqual(seen,[[chart]]);
  await feed("codex",codex("UserMessage","같은 차트 다시 표시"));
  await feed("codex",codex("AgentMessage",fenced,"final_answer"));
  await feed("agy",{type:"PLANNER_RESPONSE",status:"DONE",content:fenced.replace("검토","응답")});
  assert.deepEqual(seen,[[chart],[chart],[chart.replace("검토","응답")]]);
});

test("Claude new/resume, partial writes, incremental saves and independent manual checkpoints",t=>{
  const {db,dirs,main,run,cwd}=fixture(t),spec=main("claude",42),session=randomUUID();
  const file=path.join(dirs.claude,"projects","test",session+".jsonl");
  spec.session=session;
  append(file,claude(randomUUID(),cwd,"wrong session"),claude(session,dirs.agy,"wrong cwd"),
    {...claude(session,cwd,"subagent"),isSidechain:true},claude(session,cwd,"계획서 작성, 원본 유지\napi_key=do-not-store"),
    claude(session,cwd,[{type:"thinking",thinking:"private"},{type:"tool_use",name:"Edit",input:{file_path:"plan.md",new_string:"private"}}],"assistant"),
    claude(session,cwd,[{type:"tool_result",content:"private"}]));
  assert.equal(tick(db,spec,dirs),"saved");
  const first=run(spec,"context");
  assert.match(first.markdown,/원본 유지/);
  assert.match(first.markdown,/plan.md/);
  assert.match(first.markdown,/최종 응답을 아직/);
  assert.doesNotMatch(first.markdown,/private|do-not-store|subagent|wrong/);
  assert.equal(run(spec,"contexts")[0].automatic_at,first.automatic_at);
  assert.equal(run({...spec,ns:"isolated"},"contexts").length,0);
  run(spec,"checkpoint",{"--task":"중요 합의는 따로 보존"});
  const answer=Buffer.from(JSON.stringify(claude(session,cwd,[{type:"text",text:"검증 통과. 다음 단계는 배포"}],"assistant"))+"\n");
  fs.appendFileSync(file,answer.subarray(0,-6));
  assert.equal(tick(db,spec,dirs),undefined);
  fs.appendFileSync(file,answer.subarray(-6));
  assert.equal(tick(db,spec,dirs),"saved");
  assert.equal(tick(db,spec,dirs),undefined);
  const note=run(spec,"context");
  assert.match(note.markdown,/중요 합의는 따로 보존/);
  assert.match(note.markdown,/검증 통과/);
  assert.doesNotMatch(note.markdown,/최종 응답을 아직/);
  assert.equal(db.prepare("SELECT count(*) n FROM automatic_checkpoints").get().n,1);
  const resumed=main("claude",66);
  assert.equal(locate(resumed,dirs),undefined);
  append(path.join(dirs.claude,"sessions","66.json"),{pid:66,sessionId:session,cwd});
  assert.equal(locate(resumed,dirs).id,session);
});

function codexFiles(dirs,cwd) {
  const index=new DatabaseSync(path.join(dirs.sqlite,"state_5.sqlite"));
  index.exec("CREATE TABLE threads(id TEXT,rollout_path TEXT,cwd TEXT,source TEXT,updated_at INTEGER)");
  return (relay,resume=false)=>{
    fs.mkdirSync(relay,{recursive:true});
    const id=randomUUID(),file=path.join(dirs.codex,"sessions",id+".jsonl");
    index.prepare("INSERT INTO threads VALUES(?,?,?,?,?)").run(id,file,cwd,"cli",Math.floor(Date.now()/1000));
    append(file,{type:"session_meta",payload:{id,cwd,source:"cli",runtime_workspace_roots:resume?[]:[relay]}});
    if(resume)append(file,{type:"event_msg",payload:{type:"thread_settings_applied",thread_settings:{runtime_workspace_roots:[relay]}}});
    return {id,file,index};
  };
}

test("Codex binds the precise relay for new and resumed threads, never a workspace neighbor",t=>{
  const {root,cwd,dirs,db,main,run}=fixture(t),create=codexFiles(dirs,cwd);
  const current=main("codex",2),other=main("codex",3);
  current.relay=path.join(root,".relay-test");other.relay=path.join(root,".relay-b");
  const {file,id,index}=create(current.relay,true);
  new DatabaseSync(path.join(dirs.sqlite,"state_1.sqlite")).close();
  const second=create(other.relay);
  t.after(()=>index.close());
  append(file,codex("UserMessage","파일 검토 및 보고"),codex("AgentMessage","진행 중","commentary"),
    {type:"response_item",payload:{role:"developer",content:"private"}});
  append(second.file,codex("UserMessage","다른 대화 "+current.relay));
  assert.equal(locate(current,dirs).id,id);
  assert.equal(locate(other,dirs).id,second.id);
  tick(db,current,dirs);
  assert.match(run(current,"context").markdown,/진행 중/);
  assert.doesNotMatch(run(current,"context").markdown,/다른 대화|private/);
  append(file,{type:"event_msg",payload:{type:"patch_apply_end",success:true,changes:{"a.md":{}}}},
    codex("AgentMessage","리뷰를 마쳤습니다","final_answer"));
  tick(db,current,dirs);
  assert.match(run(current,"context").markdown,/a\.md/);
  fs.rmdirSync(current.relay);
  assert.equal(locate(current,dirs).id,id);
  create(current.relay);
  assert.equal(locate(current,dirs),undefined);
});

test("a missing app status only matches the foreground relay of this exact launch",
  {skip:process.platform==="win32"}, t=>{
  const {cwd,main,root}=fixture(t),spec=main("agy",52);
  spec.relay=path.join(root,".relay-a");
  const argv=[process.execPath,require.resolve("../src/bin/herdr-relay.cjs"),"main",cwd,spec.relay,"/bin/agy"];
  const foreground={name:"node",pid:52,argv};
  assert.equal(followerIdentity({foreground},spec),"agy:52");
  for(const [index,other] of [[1,"other.cjs"],[2,"code"],[3,root],[4,".relay-b"],[5,"codex"]]) {
    const bad=argv.slice();
    bad[index]=other;
    assert.equal(followerIdentity({foreground:{...foreground,argv:bad}},spec),null);
  }
});

test("an interruption, API error or notification cannot erase the last pending request",t=>{
  const {db,dirs,cwd,main,run}=fixture(t),spec=main("claude",12);
  spec.session=randomUUID();
  const file=path.join(dirs.claude,"projects","test",spec.session+".jsonl");
  append(file,claude(spec.session,cwd,"작업을 검토해\n-----BEGIN PRIVATE KEY-----\nhidden\n-----END PRIVATE KEY-----"),
    {type:"assistant",sessionId:spec.session,cwd,message:{content:"계획을 확인 중",stop_reason:null}},
    {...claude(spec.session,cwd,"Rate limit","assistant"),isApiErrorMessage:true},
    claude(spec.session,cwd,"<task-notification>unrelated</task-notification>"),
    claude(spec.session,cwd,"unrelated reply","assistant"));
  assert.equal(tick(db,spec,dirs),"saved");
  const note=run(spec,"context");
  assert.match(note.markdown,/작업을 검토해/);
  assert.match(note.markdown,/계획을 확인 중/);
  assert.match(note.markdown,/최종 응답을 아직/);
  assert.doesNotMatch(note.markdown,/hidden|Rate limit|unrelated/);
  assert.equal(tick(db,spec,dirs),undefined);
});

test("agy matches the launch alias or explicit resumed ID and rejects nested conversations",t=>{
  const {dirs,cwd,db,main,run}=fixture(t);
  const index=new DatabaseSync(path.join(dirs.agy,"conversation_summaries.db"));
  index.exec("CREATE TABLE conversation_summaries(conversation_id TEXT,agent_name TEXT,workspace_uris TEXT,parent_conversation_id TEXT)");
  t.after(()=>index.close());
  const spec=main("agy",9);
  spec.alias="herdr-main-abc012345678";
  function add(folder,alias,parent="") {
    const id=randomUUID();
    index.prepare("INSERT INTO conversation_summaries VALUES(?,?,?,?)").run(id,alias,JSON.stringify([pathToFileURL(folder).href]),parent);
    const file=path.join(dirs.agy,"brain",id,".system_generated","logs","transcript.jsonl");
    append(file,agy("검토 작업"),{type:"PLANNER_RESPONSE",content:"결정 사항 확인",status:"DONE",thinking:"private"});
    return id;
  }
  const id=add(cwd,spec.alias);
  add(cwd,spec.alias,id);add(dirs.codex,spec.alias);add(cwd,"other");
  assert.equal(locate(spec,dirs).id,id);
  tick(db,spec,dirs);
  assert.match(run(spec,"context").markdown,/검토 작업/);
  assert.doesNotMatch(run(spec,"context").markdown,/private|OTHER/);
  add(cwd,spec.alias);
  assert.equal(locate(spec,dirs),undefined);
  assert.equal(locate({...spec,session:id},dirs).id,id);
});

test("takeover waits for a confirmed claim, preserves context and fences the old writer",t=>{
  const {db,dirs,cwd,main,run,root}=fixture(t);
  const a=main("claude",1),b=main("codex",2);
  a.session=randomUUID();
  const src=path.join(dirs.claude,"projects","test",a.session+".jsonl");
  append(src,claude(a.session,cwd,"요약본 만들기"));
  tick(db,a,dirs);
  b.takeover=run(a,"context").ticket;
  b.relay=path.join(root,".relay-b");
  const {file,index}=codexFiles(dirs,cwd)(b.relay);
  index.close();
  append(file,codex("UserMessage","이 프로젝트의 메인 작업 인수 요청입니다. 자동 메시지"),
    codex("AgentMessage","자동 응답","final_answer"));
  assert.equal(tick(db,b,dirs),"waiting");
  assert.equal(run(a,"contexts").length,1);
  run(b,"takeover",{"--from":b.takeover});
  tick(db,b,dirs);
  append(src,claude(a.session,cwd,"이전 소유자의 요청"));
  assert.equal(tick(db,a,dirs),"moved");
  append(file,codex("UserMessage","표 추가"));
  assert.equal(tick(db,b,dirs),"saved");
  const result=run(b,"context");
  assert.match(result.markdown,/요약본 만들기/);
  assert.match(result.markdown,/표 추가/);
  assert.doesNotMatch(result.markdown,/자동 응답|자동 메시지|이전 소유자의 요청/);
  assert.equal(run(b,"contexts").length,1);
  const resumed=main("codex",3);
  resumed.relay=path.join(root,".relay-c");
  fs.mkdirSync(resumed.relay);
  append(file,{type:"event_msg",payload:{type:"thread_settings_applied",
    thread_settings:{runtime_workspace_roots:[resumed.relay]}}});
  tick(db,resumed,dirs);
  assert.equal(run(b,"contexts").length,1);
  append(file,codex("UserMessage","그래프도 추가"));
  assert.equal(tick(db,resumed,dirs),"saved");
  assert.match(run(resumed,"context").markdown,/요약본 만들기/);
  assert.match(run(resumed,"context").markdown,/그래프도 추가/);
  assert.equal(run(b,"context").ticket,result.ticket);
  assert.doesNotMatch(run(b,"context").markdown,/그래프도 추가/);
  assert.equal(isMain({...b.self,created_ms:99},b),false);
  assert.equal(isMain({...b.self,labels:{...b.self.labels,"herdr.delegation":"child"}},b),false);
});

test("bounded digest ignores tool output, secret lines and instructions embedded in transport",()=>{
  const state={};
  for(let i=0;i<100;i++){
    applyEvent(state,"codex",codex("UserMessage","요구사항 "+i+"\n"+"secret=hidden\n"+"가".repeat(800)));
    applyEvent(state,"codex",codex("AgentMessage","응답 "+i,"final_answer"));
  }
  applyEvent(state,"codex",{type:"response_item",payload:{type:"reasoning",summary:"private"}});
  applyEvent(state,"codex",codex("UserMessage","[delegation_id: 777] 자동 메시지"));
  const result=digest(state);
  assert.ok(result.summary.length<=3000);
  assert.match(result.summary,/요구사항 99/);
  assert.doesNotMatch(result.summary,/hidden|private|자동 메시지/);
});
