// Exercise the real stdio document server, launch specs and SQLite store. The
// terminal transport is isolated so tests never type into a user's session.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {randomUUID} = require("node:crypto");
const {spawnSync,execFile} = require("node:child_process");
const {test} = require("node:test");
const work = require(path.resolve(process.env.HERDR_TEST_WORK || path.join(__dirname,"../src/bin/herdr-work.cjs")));

test("native POSIX Claude identity uses the versioned foreground process and launcher", {skip:process.platform==="win32"}, () => {
  const info={foreground:{name:"2.1.339",pid:44,argv:["/Users/test/.local/bin/claude","--resume"]},status:{app:"claude-code"}};
  assert.equal(work.agentIdentity(info),"claude:44");
  for(const change of [{argv:["/usr/bin/zsh"]},{argv:["claude"]},{argv:[]},{pid:0},{name:"python"}]){
    assert.equal(work.agentIdentity({...info,foreground:{...info.foreground,...change}}),null);
  }
  assert.equal(work.agentIdentity({...info,status:{app:"codex"}}),null);
});

test("delegated reports survive blocked, replaced and resumed parents", async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"Herdr reports "));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const project=path.join(root,"Mixed Case");
  fs.mkdirSync(project);
  const store=path.join(root,"state","delegations");
  const parent={address:"t1",state:"live",created_ms:10,foreground:{name:"claude",pid:44},labels:{"herdr.space":"s"}};
  const child={address:"t2",state:"live",created_ms:20,foreground:{name:"claude",pid:45}};
  let alive=false,server,launchCwd;
  const writeParent=()=>fs.writeFileSync(path.join(root,"target"),JSON.stringify(parent));
  writeParent();
  // node <get|send> --json ... implements the same argv/JSON boundary as hc.
  fs.writeFileSync(path.join(root,"get"),"console.log(require('fs').readFileSync('target','utf8'))");
  fs.writeFileSync(path.join(root,"send"),"require('fs').appendFileSync('sent',JSON.stringify(process.argv.slice(3))+'\\n');console.log('{}')");
  const hc=([cmd,...args])=>{
    if(cmd==="get")return args[0]===parent.address?parent:child;
    if(cmd==="ls")return {terminals:alive?[child]:[]};
    if(cmd==="run"){
      launchCwd=args[args.indexOf("--cwd")+1];
      server=JSON.parse(args[args.indexOf("--mcp-config")+1]).mcpServers.herdr_document;
      child.labels=Object.fromEntries(args.flatMap((v,i)=>v==="--label"?[args[i+1].split("=")]:[]));
      alive=true;
    }
    return {};
  };
  const config={store,hc:process.execPath,call:hc,prepare:()=>["claude","--session-id",randomUUID(),"HERDR_INITIAL_TASK"]};
  const original=process.env.HC_TERMINAL_ID;
  t.after(()=>{if(original) process.env.HC_TERMINAL_ID=original; else delete process.env.HC_TERMINAL_ID;});
  process.env.HC_TERMINAL_ID=parent.address;
  function delegate() {return work.run(["planner","--cwd",project,"--work-key","plan","--task","plan it"],config);}
  const first=delegate(), id=first.delegation_id;
  assert.equal(launchCwd,fs.realpathSync.native(project));
  function rpc(name,args,endpoint=server){
    const r=spawnSync(endpoint.command,endpoint.args,{cwd:root,encoding:"utf8",timeout:10000,
      input:JSON.stringify({id:1,method:"tools/call",params:{name,arguments:args}})+"\n"});
    assert.equal(r.status,0,r.stderr);
    return JSON.parse(r.stdout).result;
  }
  function send(name,args){
    const r=rpc(name,args);
    assert.ok(!r.isError,r.content[0].text);
    return JSON.parse(r.content[0].text);
  }
  const read=()=>work.run(["results","--continue",id,"--cwd",project],config).reports;
  const doc=send("save_document",{markdown:"my result"});
  assert.equal(doc.delivery,"submitted");
  assert.equal(fs.readFileSync(doc.file,"utf8"),"my result");
  assert.equal(send("save_document",{markdown:"my result"}).number,doc.number);
  assert.equal(fs.readFileSync(path.join(root,"sent"),"utf8").trim().split("\n").length,1);
  parent.status={kind:"permission",state:"blocked"};writeParent();
  assert.equal(send("report_status",{status:"blocked",message:"needs input"}).delivery,"pending");
  parent.status={};parent.foreground.pid++;writeParent();
  assert.equal(send("report_status",{status:"completed",message:"replacement check"}).delivery,"pending");
  parent.state="dead";writeParent();
  assert.equal(send("save_document",{markdown:"later result"}).delivery,"pending");
  parent.state="live";parent.address="t3";parent.created_ms++;writeParent();
  process.env.HC_TERMINAL_ID=parent.address;
  assert.equal(read().length,4);
  assert.throws(()=>work.run(["results","--continue",id,"--cwd",root],config));
  const reused=delegate();
  assert.equal(reused.mode,"reuse");assert.equal(reused.pending_reports.length,3);
  assert.notEqual(first.request_id,reused.request_id);
  assert.ok(rpc("report_status",{status:"completed",message:"ambiguous"}).isError);
  assert.ok(rpc("report_status",{status:"completed",message:"unknown",request_id:randomUUID()}).isError);
  assert.equal(send("report_status",{status:"completed",message:"late",request_id:first.request_id}).dispatch,1);
  assert.equal(send("report_status",{status:"completed",message:"now",request_id:reused.request_id}).dispatch,2);
  assert.match(fs.readFileSync(path.join(root,"sent"),"utf8"),/이전 요청의 회신/);
  const previous=server;
  alive=false;child.created_ms++;
  assert.equal(delegate().mode,"resume");
  assert.ok(rpc("report_status",{status:"completed",message:"obsolete"},previous).isError);
  assert.equal(send("report_status",{status:"completed",message:"done"}).delivery,"submitted");
  assert.match(fs.readFileSync(path.join(root,"sent"),"utf8"),/"t3"/);
  const concurrent=await Promise.all(["first","second","first"].map(message=>new Promise((resolve,reject)=>{
    const proc=execFile(server.command,server.args,{cwd:root,timeout:15000},(err,out)=>{
      if(err) return reject(err);
      try {resolve(JSON.parse(JSON.parse(out).result.content[0].text));}catch(error){reject(error);}
    });
    proc.stdin.end(JSON.stringify({id:1,method:"tools/call",params:{name:"report_status",
      arguments:{status:"completed",message}}})+"\n");
  })));
  assert.ok(concurrent.every(r=>r.delivery==="submitted"));
  assert.equal(concurrent[0].number,concurrent[2].number);
  assert.notEqual(concurrent[0].number,concurrent[1].number);
  assert.equal(read().filter(r=>r.body==="first").length,1);
  parent.status={app:"claude-code"};parent.foreground={name:"python",pid:76};writeParent();
  assert.equal(send("report_status",{status:"blocked",message:"unknown process"}).delivery,"pending");
  const unverified=delegate();
  parent.foreground={name:"claude",pid:77};writeParent();
  assert.equal(send("report_status",{status:"completed",message:"unverified at launch",request_id:unverified.request_id}).delivery,"pending");
  const codex=work.argsFor({provider:"codex",spec:'["codex","--sandbox","read-only"]'},true,randomUUID(),"task",server.args.slice(1));
  assert.ok(codex.includes("--sandbox") && codex.includes("read-only"));
  assert.ok(codex.some(s=>s.startsWith("mcp_servers.herdr_document.args=")));
  assert.equal(codex.at(-1),"task");
});

test("a selected main transfers only its own project work, including live and pending replies",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"Herdr takeover "));
  const {HC_TERMINAL_ID,HC_SESSION}=process.env;
  t.after(()=>{
    for (const [key,value] of Object.entries({HC_TERMINAL_ID,HC_SESSION})) {
      if (value===undefined) delete process.env[key]; else process.env[key]=value;
    }
    fs.rmSync(root,{recursive:true,force:true});
  });
  const cwd=path.join(root,"프로젝트 A"),store=path.join(root,"state","delegations");
  fs.mkdirSync(cwd);
  const terminals=new Map(),sent=[];
  const add=(address,name,pid)=>terminals.set(address,{address,state:"live",created_ms:pid,cwd,
    foreground:{name,pid},labels:{"herdr.space":"test"}});
  add("a","claude",1);add("b","codex",2);add("c","agy",3);
  let launches=0;
  const call=([command,...args])=>{
    if(command==="get")return terminals.get(args[0]);
    if(command==="send"){sent.push(args);return {};}
    if(command==="ls"){
      const [key,value]=args.at(-1).split("=");
      return {terminals:[...terminals.values()].filter(t=>t.labels[key]===value)};
    }
    if(command==="run"){
      const address="child"+ ++launches;
      add(address,"agy",10+launches);
      terminals.get(address).labels=Object.fromEntries(args.flatMap((v,i)=>v==="--label"?[args[i+1].split("=")]:[]));
      return {};
    }
    throw Error(command);
  };
  const run=(who,...args)=>{
    process.env.HC_TERMINAL_ID=who;
    if(args[0]!=="report" && !args.includes("--cwd")) args.push("--cwd",cwd);
    return work.run(args,{store,call,prepare:()=>["agy","HERDR_INITIAL_TASK"]});
  };
  process.env.HC_SESSION="test";
  const note=run("a","checkpoint","--task","합의 사항 및 검증 기록");
  assert.deepEqual(run("a","checkpoint","--task","합의 사항 및 검증 기록"),note);
  assert.throws(()=>run("a","checkpoint","--task","a".repeat(5001)));
  const task=run("a","code","--work-key","alpha","--task","작업 하나");
  const other=run("c","code","--work-key","beta","--task","작업 둘");
  const report=(job,body)=>run(job.child,"report","--request",job.request_id,body);
  assert.throws(()=>report({...task,request_id:other.request_id},"wrong"));
  assert.throws(()=>run(task.child,"takeover","--from",note.ticket));
  terminals.get("a").state="dead";
  const pending=report(task,"일단 보관");
  assert.equal(pending.delivery,"pending");
  assert.equal(run("","contexts").length,2);
  assert.deepEqual(run("","contexts","--cwd",root),[]);
  assert.throws(()=>run("b","takeover","--from",note.ticket,"--cwd",root));
  process.env.HC_SESSION="other";
  assert.deepEqual(run("","contexts"),[]);
  assert.throws(()=>run("b","takeover","--from",note.ticket));
  process.env.HC_SESSION="test";
  terminals.get("b").status={state:"blocked",kind:"permission"};
  assert.throws(()=>run("b","takeover","--from",note.ticket),/사용자 입력/);
  const preview=run("b","context","--from",note.ticket);
  assert.equal(preview.owner,"a");
  terminals.get("b").status={state:"working"};
  const claim=run("b","takeover","--from",note.ticket);
  assert.notEqual(claim.ticket,note.ticket);
  assert.equal(claim.owner,"b");
  assert.deepEqual(run("b","takeover","--from",note.ticket),claim);
  assert.equal(launches,2);
  assert.equal(sent.length,0);
  assert.equal(claim.jobs,1);
  assert.equal(claim.inbox[0].number,pending.number);
  assert.match(claim.markdown,/합의 사항.*[\s\S]+작업 하나[\s\S]+일단 보관/);
  assert.doesNotMatch(claim.markdown,/작업 둘/);
  terminals.get("a").state="live";
  assert.throws(()=>run("a","takeover","--from",note.ticket));
  assert.throws(()=>run("a","code","--work-key","alpha","--task","stale"));
  assert.throws(()=>run("c","ack","--report",String(pending.number),"--state","read"));
  const ack=state=>run("b","ack","--report",String(pending.number),"--state",state);
  assert.equal(ack("read").applied_at,null);
  const applied=ack("applied");
  assert.ok(applied.read_at && applied.applied_at);
  assert.deepEqual(ack("read"),applied);
  assert.equal(run("b","context").unconfirmed,0);
  assert.equal(report(task,"새 메인으로").delivery,"submitted");
  assert.equal(report(other,"별도 메인으로").delivery,"submitted");
  assert.deepEqual(sent.map(pair=>pair[0]),["b","c"]);
  const saved=run("b","results","--continue",task.delegation_id);
  assert.equal(saved.dispatch,1);
  assert.equal(saved.requests[0].request_id,task.request_id);
  assert.equal(saved.reports.length,2);
  assert.equal(run("b","code","--work-key","alpha","--task","보완").mode,"reuse");
  assert.equal(launches,2);
});

test("v1.3 work and reports migrate once and keep their original contents",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"Herdr migration "));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const {DatabaseSync}=require("node:sqlite");
  const file=path.join(root,"work.sqlite3"),db=new DatabaseSync(file);
  const ns=process.env.HC_SESSION || "default", real=fs.realpathSync.native(root);
  const cwd=process.platform==="win32"?real.toLowerCase():real;
  db.exec(`CREATE TABLE work(ns TEXT,id TEXT,role TEXT,cwd TEXT,work_key TEXT,title TEXT,provider TEXT,spec TEXT,
    conversation TEXT,parent TEXT,parent_ms INTEGER,child TEXT,child_ms INTEGER,started INTEGER DEFAULT 0,updated INTEGER,
    binding TEXT,parent_agent TEXT,dispatch INTEGER DEFAULT 0,PRIMARY KEY(ns,id),UNIQUE(ns,cwd,role,work_key));
    CREATE TABLE reports(number INTEGER PRIMARY KEY, ns TEXT,work_id TEXT,dispatch INTEGER,kind TEXT,body TEXT,sent INTEGER,
    UNIQUE(ns,work_id,dispatch,kind,body));`);
  db.prepare("INSERT INTO work(ns,id,cwd,parent,parent_ms,title,updated) VALUES(?,?,?,?,?,?,?)")
    .run(ns,"abcd1234",cwd,"old",50,"기존 요청",123);
  db.prepare("INSERT INTO reports VALUES(?,?,?,?,?,?,?)").run(1,ns,"abcd1234",0,"completed","기존 보고",1);
  db.close();
  const list=()=>work.run(["contexts","--cwd",cwd],{store:root});
  const rows=list();
  assert.deepEqual(list(),rows);
  assert.equal(rows.length,1);
  assert.equal(rows[0].preview,"기존 요청");
  assert.equal(rows[0].unconfirmed,1);
  const after=new DatabaseSync(file,{readOnly:true});
  assert.equal(after.prepare("SELECT body FROM reports WHERE number=1").get().body,"기존 보고");
  after.close();
});
