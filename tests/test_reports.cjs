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

test("native macOS Claude identity uses the versioned foreground process and launcher", {skip:process.platform!=="darwin"}, () => {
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
  delegate();
  parent.foreground={name:"claude",pid:77};writeParent();
  assert.equal(send("report_status",{status:"completed",message:"unverified at launch"}).delivery,"pending");
  const codex=work.argsFor({provider:"codex",spec:'["codex","--sandbox","read-only"]'},true,randomUUID(),"task",server.args.slice(1));
  assert.ok(codex.includes("--sandbox") && codex.includes("read-only"));
  assert.ok(codex.some(s=>s.startsWith("mcp_servers.herdr_document.args=")));
  assert.equal(codex.at(-1),"task");
});
