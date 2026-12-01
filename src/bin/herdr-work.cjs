// One durable work record per project, role and work key. Both launchers use this module.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {randomUUID} = require("node:crypto");
const {execFileSync} = require("node:child_process");
const {DatabaseSync} = require("node:sqlite");

const roles = ["code","planner","architect","reviewer"];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const idPattern = /^[0-9a-f]{8,32}$/i;
function entries(dir) {
  try {return fs.readdirSync(dir,{withFileTypes:true});}
  catch(e) {if(e.code==="ENOENT") return []; throw e;}
}
function directory(p) {
  const value=fs.realpathSync.native(p);
  return process.platform==="win32" ? value.toLowerCase() : value;
}
function options(args) {
  const o={};
  for(let i=0;i<args.length;i+=2) {
    const key=args[i];
    if(!["--task","--task-file","--cwd","--work-key","--continue"].includes(key) ||
       args[i+1]===undefined || Object.hasOwn(o,key)) throw Error("Invalid option: "+key);
    o[key]=args[i+1];
  }
  return o;
}
function hcClient(hc) {
  return args=>{
    try {return JSON.parse(execFileSync(hc,[args[0],"--json",...args.slice(1)],{encoding:"utf8",windowsHide:true,maxBuffer:32*1024*1024,stdio:["ignore","pipe","pipe"]}));}
    catch(e){throw Error("hc "+args[0]+": "+(String(e.stderr||"").trim() || e.code || "failed"));}
  };
}
function tx(db,fn) {
  db.exec("BEGIN EXCLUSIVE");
  try {const out=fn();db.exec("COMMIT");return out;}
  catch(e){db.exec("ROLLBACK");throw e;}
}
function agent(info) {
  const name=path.basename(info.foreground?.name || "").toLowerCase().replace(/\.exe$/,"");
  if(["bash","sh","zsh","fish","powershell","pwsh","cmd"].includes(name)) return false;
  return /^(claude(-code)?|codex|agy)(\.exe)?$/i.test(info.status?.app || "") || ["claude","codex","agy"].includes(name);
}
function sessionProvider(argv) {
  const provider=path.basename(argv[0]).replace(/\.exe$/i,"");
  if(!["claude","codex","agy"].includes(provider)) throw Error("Unsupported child CLI");
  return provider;
}
function argsFor(record,resume,conversation,message) {
  const argv=JSON.parse(record.spec);
  if(resume){
    if(!uuid.test(conversation)) throw Error("No confirmed conversation ID; refusing to open a different conversation.");
    if(record.provider==="claude"){
      const i=argv.indexOf("--session-id");
      if(i<0) throw Error("Invalid Claude session specification");
      argv.splice(i,2,"--resume",conversation);
      const n=argv.indexOf("--name"); if(n>=0) argv.splice(n,2);
    } else if(record.provider==="agy") argv.splice(1,0,"--conversation",conversation);
    else argv.push("resume",conversation);
  }
  argv.push(message);
  return argv;
}

function historyEntry(text) {
  if(typeof text!=="string") return null;
  const lines=text.trimStart().split(/\r?\n/);
  if(lines[0]!=="메인에서 위임한 작업입니다.") return null;
  const id=lines[1]?.match(/^delegation_id: ([0-9a-f]{8,32})$/i)?.[1];
  const role=lines[2]?.match(/^role: (code|planner|architect|reviewer)$/)?.[1];
  if(!id || !role) return null;
  const title=text.split(/\r?\n\r?\n/)[1]?.split(/\r?\n/)[0]?.trim().slice(0,140) || role;
  return {id,role,title};
}
function homes() {
  const current=process.env.CODEX_HOME || path.join(os.homedir(),".codex");
  const main=path.basename(current)==="herdr-delegated" ? path.dirname(current) : current;
  return {main,privateDir:path.join(main,"herdr-delegated")};
}
function delegatedCodex(argv,conversation,cwd) {
  const {main,privateDir}=homes();
  // A pre-upgrade Mac or Windows conversation can still belong to the original store.
  if(conversation && !codexHistory(cwd,null,null,null,[privateDir]).some(r=>r.session===conversation)) return argv;
  fs.mkdirSync(privateDir,{recursive:true,mode:0o700});
  for(const name of ["auth.json","auth.lock","auth.json.lock","config.toml","AGENTS.md","AGENTS.override.md",
    "hooks.json","hooks","agents","skills","rules","prompts","plugins","RTK.md","managed_config.toml",
    "attachments","generated_images","visualizations"]) {
    const source=path.join(main,name), target=path.join(privateDir,name);
    if(!fs.existsSync(source) && !["auth.json","auth.lock","auth.json.lock","config.toml"].includes(name)) continue;
    if(fs.existsSync(target) && fs.realpathSync.native(target)===fs.realpathSync.native(source)) continue;
    try { fs.symlinkSync(source,target,process.platform==="win32" && fs.statSync(source,{throwIfNoEntry:false})?.isDirectory()?"junction":"file"); }
    catch(e) {
      if(e.code!=="EEXIST" || !fs.lstatSync(target).isSymbolicLink() || fs.readlinkSync(target)!==source) throw e;
    }
  }
  if(process.platform==="win32") return [process.execPath,__filename,"--private-codex",privateDir,...argv];
  return ["/usr/bin/env","CODEX_HOME="+privateDir,"CODEX_SQLITE_HOME="+privateDir,...argv];
}
function codexHistory(cwd,id=null,legacyTask=null,verifiedRole=null,dirs=null) {
  const {main,privateDir}=homes();
  const matches=new Map();
  for(const dir of dirs || [...new Set([process.env.CODEX_SQLITE_HOME || main,main,privateDir])])
  for(const file of entries(dir).filter(e=>/^state_\d+\.sqlite$/.test(e.name))){
    const db=new DatabaseSync(path.join(dir,file.name),{readOnly:true});
    try {
      const rows=db.prepare("SELECT id,cwd,first_user_message FROM threads WHERE source='cli' AND instr(first_user_message,?)>0")
        .all("delegation_id: "+(id || ""));
      for(const r of rows) {
        let project;try{project=directory(r.cwd);}catch{continue;}
        if(project!==cwd || !uuid.test(r.id)) continue;
        let item=historyEntry(r.first_user_message);
        if(!item && legacyTask && verifiedRole && legacyTask.startsWith("delegation_id: "+id+"\n") &&
            r.first_user_message===legacyTask) item={id,role:verifiedRole,title:verifiedRole};
        if(item && (!id || item.id===id)) matches.set(r.id,{...item,session:r.id});
      }
    } finally {db.close();}
  }
  return [...matches.values()];
}
function claudeHistory(cwd,id=null) {
  const dirs=path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(),".claude"),"projects");
  const matches=[];
  for(const project of entries(dirs).filter(e=>e.isDirectory())){
    const dir=path.join(dirs,project.name);
    for(const f of entries(dir).filter(e=>e.isFile()&&uuid.test(e.name.replace(/\.jsonl$/,""))&&e.name.endsWith(".jsonl"))){
      const fd=fs.openSync(path.join(dir,f.name),"r");
      try {
        // Only for explicit legacy adoption. Read initial records, never the full history.
        const b=Buffer.alloc(256*1024);const n=fs.readSync(fd,b,0,b.length,0);
        for(const line of b.toString("utf8",0,n).split("\n")){
          if(!line.includes(id || "delegation_id:")) continue;
          let r;try{r=JSON.parse(line);}catch{continue;}
          if(r.type!=="user" || r.isMeta || r.isSidechain || !r.cwd) continue;
          const text=r.message?.content;
          const item=(typeof text==="string"?[text]:Array.isArray(text)?text.map(v=>v.text):[]).map(historyEntry).find(v=>v && (!id || v.id===id));
          if(!item) continue;
          let projectPath;try{projectPath=directory(r.cwd);}catch{continue;}
          if(projectPath===cwd && r.sessionId===f.name.slice(0,-6)) matches.push({...item,session:r.sessionId});
          break;
        }
      } finally {fs.closeSync(fd);}
    }
  }
  return matches;
}
function agyHistory(cwd,id) {
  const root=path.join(os.homedir(),".gemini","antigravity-cli");
  const file=path.join(root,"conversation_summaries.db");
  if(!fs.existsSync(file)) return [];
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    const history=db.prepare("SELECT DISTINCT c.conversation_id AS session,c.workspace_uris FROM conversation_summaries c JOIN conversations_fts f USING(conversation_id) WHERE instr(f.user_body,?)>0").all("delegation_id: "+id);
    const found=[];
    for(const entry of history) {
      if(!uuid.test(entry.session)) continue;
      const uris=JSON.parse(entry.workspace_uris || "[]");
      if(!uris.some(u=>{try{return directory(require("node:url").fileURLToPath(u))===cwd;}catch{return false;}})) continue;
      const transcript=path.join(root,"brain",entry.session,".system_generated","logs","transcript.jsonl");
      if(!fs.existsSync(transcript)) continue;
      const fd=fs.openSync(transcript,"r");
      try {
        const buf=Buffer.alloc(256*1024), n=fs.readSync(fd,buf,0,buf.length,0);
        for(const line of buf.toString("utf8",0,n).split("\n")){
          let row;try{row=JSON.parse(line);}catch{continue;}
          if(row.type!=="USER_INPUT") continue;
          const text=String(row.content).replace(/^\s*<USER_REQUEST>\s*/,"");
          const match=historyEntry(text);
          if(match?.id===id) found.push({...match,session:entry.session});
          break;
        }
      } finally {fs.closeSync(fd);}
    }
    return found;
  } finally {db.close();}
}
function conversationFor(row, terminals) {
  if(row.conversation) return row.conversation;
  const ids=new Set(terminals.map(t=>t.labels?.["herdr.conversation"]).filter(s=>uuid.test(s)));
  if(!ids.size) {
    const history=row.provider==="agy"?agyHistory:row.provider==="codex"?codexHistory:claudeHistory;
    for(const entry of history(row.cwd,row.id)) if(entry.role===row.role) ids.add(entry.session);
  }
  if(ids.size!==1) throw Error("원래 대화 ID를 단일하게 확인할 수 없습니다. 동일 작업에 새 대화를 생성하지 않았습니다.");
  return [...ids][0];
}
function run(args,config) {
  const hc=config.call || hcClient(config.hc);
  const [action,...rest]=args;
  if(["--help","-h"].includes(action) || rest.includes("--help") && rest.length===1)
    return {new_or_followup:"ROLE --work-key KEY --task TEXT [--cwd DIR]",existing:"ROLE --continue DELEGATION_ID --task TEXT",
      discover:"list [--cwd DIR]",report:"report MESSAGE",role:roles};
  const address=process.env.HC_TERMINAL_ID;
  if(!address) throw Error("Herdr 터미널에서 실행하세요.");
  const self=hc(["get",address]);
  if(self.state!=="live" || !Number.isSafeInteger(self.created_ms)) throw Error("Current terminal is not live");
  const labels=self.labels || {};
  const namespace=process.env.HC_SESSION || "default";
  const store=config.store || path.join(process.platform==="win32"?path.join(process.env.LOCALAPPDATA,"Herdr"):
    path.join(os.homedir(),".local/share/herdr"),"delegations");
  const dbFile=path.join(store,"work.sqlite3");
  function deliver(parent,text,created) {
    const target=hc(["get",parent]);
    if(target.state!=="live" || (created!=null && target.created_ms!==created) || !agent(target))
      throw Error("회신 대상 메인이 종료되었거나 다른 프로그램으로 바뀌었습니다. 현재 메인에서 같은 작업을 다시 위임하세요.");
    return hc(["send",target.address,text]);
  }
  if(action==="report" && (!rest.length || !rest.join(" ").trim())) throw Error("Empty report");
  if(action==="report" && !fs.existsSync(dbFile)) {
    if(!self.parent) throw Error("No delegation parent");
    return deliver(self.parent,rest.join(" "));
  }
  if(!["report","list",...roles].includes(action)) throw Error("Expected role, list or report");
  fs.mkdirSync(store,{recursive:true,mode:0o700});
  const db=new DatabaseSync(dbFile,{readOnly:action==="report"});
  try {
    db.exec("PRAGMA busy_timeout=15000");
    if(action!=="report") db.exec(`PRAGMA journal_mode=DELETE;
      CREATE TABLE IF NOT EXISTS work(ns TEXT,id TEXT,role TEXT,cwd TEXT,work_key TEXT,title TEXT,provider TEXT,spec TEXT,
      conversation TEXT,parent TEXT,parent_ms INTEGER,child TEXT,child_ms INTEGER,started INTEGER DEFAULT 0,updated INTEGER,
      PRIMARY KEY(ns,id), UNIQUE(ns,cwd,role,work_key));`);
    const byId=id=>db.prepare("SELECT * FROM work WHERE ns=? AND id=?").get(namespace,id);
    if(action==="report"){
      // A shared read lock holds the binding until delivery finishes. A child
      // replying immediately waits for its launching/rebinding writer to commit.
      db.exec("BEGIN");
      const id=labels["herdr.delegation"];
      const row=id && byId(id);
      if(!row){
        if(!self.parent || labels["herdr.work"]) throw Error("Missing work binding");
        return deliver(self.parent,rest.join(" "));
      }
      if(self.address!==row.child || self.created_ms!==row.child_ms) throw Error("This child has been superseded");
      if(row.provider==="codex" && !row.conversation && !labels["herdr.conversation"]) {
        // A parent Codex process can also export CODEX_THREAD_ID. Only accept
        // a conversation that contains *this child's* initial delegation.
        try {
          const found=codexHistory(row.cwd,row.id).filter(item=>item.role===row.role);
          if(found.length===1) hc(["label",self.address,"herdr.conversation="+found[0].session]);
        } catch(e) {console.error("대화 ID 저장 보류:",e.message);}
      }
      return deliver(row.parent,rest.join(" "),row.parent_ms);
    }
    const o=options(rest), cwd=directory(o["--cwd"] || process.cwd());
    if(action==="list") {
      const rows=db.prepare("SELECT id AS delegation_id,role,work_key,title,updated FROM work WHERE ns=? AND cwd=? ORDER BY updated DESC").all(namespace,cwd);
      const known=new Set(rows.map(row=>row.delegation_id));
      for(const entry of [...codexHistory(cwd),...claudeHistory(cwd)]) {
        if(known.has(entry.id)) continue;
        known.add(entry.id);
        rows.push({delegation_id:entry.id,role:entry.role,title:entry.title,legacy:true});
      }
      // Older Windows tasks carry their role in the Herdr label only.
      for(const role of roles) for(const live of hc(["ls","--all","--label","herdr.role="+role]).terminals) {
        if(!live.cwd || path.normalize(live.cwd).toLowerCase()!==cwd.toLowerCase()) continue;
        const t=hc(["get",live.address]), id=t.labels?.["herdr.delegation"];
        if(!idPattern.test(id||"") || known.has(id) || directory(t.cwd)!==cwd) continue;
        const message=t.argv?.at(-1) || "";
        known.add(id);
        rows.push({delegation_id:id,role,title:historyEntry(message)?.title || message.split(/\r?\n/)[2]?.slice(0,140) || role,legacy:true});
      }
      return rows;
    }
    if(Object.hasOwn(o,"--task")===Object.hasOwn(o,"--task-file")) throw Error("Specify exactly one of --task or --task-file");
    const task=o["--task-file"]?fs.readFileSync(o["--task-file"],"utf8"):o["--task"];
    const space=labels["herdr.space"], key=o["--work-key"], previous=o["--continue"];
    if(!fs.statSync(cwd).isDirectory() || !space || !task?.trim()) throw Error("Missing project, task or Herdr space");
    if(key!==undefined && !/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,95}$/u.test(key)) throw Error("Invalid work key");
    if(previous!==undefined && (!idPattern.test(previous) || key!==undefined)) throw Error("Use one existing delegation ID or a work key");
    function terminals(id,all=false) {
      return hc(["ls",...(all?["--all"]:[]),"--label","herdr.delegation="+id]).terminals.map(t=>hc(["get",t.address]))
        .filter(t=>t.labels?.["herdr.role"]===action);
    }
    // Reserve the ID before launching. If the caller dies after hc run, a retry
    // finds the same terminal by label, even before the binding was committed.
    const id=tx(db,()=>{
      let row=previous?byId(previous):key?db.prepare("SELECT * FROM work WHERE ns=? AND cwd=? AND role=? AND work_key=?").get(namespace,cwd,action,key):null;
      if(row){
        if(row.cwd!==cwd || row.role!==action) throw Error("Work belongs to a different project or role");
        return row.id;
      }
      const id=previous || randomUUID().replaceAll("-","");
      const spec=config.prepare(action,"HERDR_INITIAL_TASK");
      if(spec.pop()!=="HERDR_INITIAL_TASK") throw Error("Invalid role launch specification");
      const provider=sessionProvider(spec);
      let conversation=provider==="claude"?spec[spec.indexOf("--session-id")+1]:null;
      let started=0;
      if(previous){
        const old=terminals(id,true).filter(t=>directory(t.cwd)===cwd);
        const candidates=old.flatMap(t=>{
          const argv=t.argv || [], i=argv.indexOf("--session-id");
          return i>=0 && uuid.test(argv[i+1]) ? [{id:argv[i+1],provider:"claude"}] : [];
        });
        const windowsTask=old.map(t=>t.argv?.at(-1)).find(s=>s?.startsWith("delegation_id: "+id+"\n"));
        for(const entry of codexHistory(cwd,id,windowsTask,action)) if(entry.role===action) candidates.push({id:entry.session,provider:"codex"});
        for(const entry of claudeHistory(cwd,id)) if(entry.role===action) candidates.push({id:entry.session,provider:"claude"});
        const ids=new Set(candidates.map(c=>c.id));
        if(ids.size>1 || candidates.some(c=>c.provider!==provider)) throw Error("기존 대화 또는 공급사가 일치하지 않습니다.");
        if(!old.some(t=>t.state==="live") && !ids.size) throw Error("기존 작업 및 대화 ID를 확인할 수 없습니다.");
        conversation=candidates[0]?.id || null;
        started=1;
      }
      if(!previous && provider==="claude" && !uuid.test(conversation)) throw Error("Missing Claude session UUID");
      db.prepare("INSERT INTO work(ns,id,role,cwd,work_key,title,provider,spec,conversation,started,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .run(namespace,id,action,cwd,key??null,task.trim().split(/\r?\n/)[0].slice(0,140),provider,JSON.stringify(spec),conversation,started,Date.now());
      return id;
    });
    return tx(db,()=>{
      const row=byId(id), matches=terminals(id,true).filter(t=>t.labels["herdr.work"]===id ||
        (t.address===row.child && t.created_ms===row.child_ms) || directory(t.cwd)===cwd);
      const live=matches.filter(t=>t.state==="live" && agent(t));
      if(live.length>1 || (!live.length && matches.some(t=>t.state==="live")))
        throw Error("자식이 시작 중이거나 터미널 상태가 불명확합니다. 같은 작업으로 다시 확인하세요.");
      const mode=live.length?"reuse":row.started || matches.length?"resume":"new";
      const message=["메인에서 위임한 작업입니다.","delegation_id: "+id,"role: "+action,"herdr_work: "+id,
        "parent_terminal: "+self.address,"",task,"","완료·차단·후속 결과는 역할 지침의 report 명령으로 회신하세요. 보고 맨 앞에 [delegation_id: "+id+"]를 넣으세요."].join("\n");
      let child=live[0], conversation=row.conversation;
      if(child) {
        hc(["send",child.address,message]);
        if(child.labels["herdr.space"]!==space) {
          try {hc(["label",child.address,"herdr.space="+space]);}
          catch(e) {console.error("작업은 전달됐지만 공간 표시 갱신 실패:",e.message);}
        }
      } else {
        if(mode==="resume") conversation=conversationFor(row,matches);
        const argv=argsFor(row,mode==="resume",conversation,message);
        hc(["run","--bg","--parent",self.address,"--outlive-parent","--no-notify","--name",action+"-"+id.slice(0,16),
          "--cwd",cwd,"--label","herdr.space="+space,"--label","herdr.role="+action,"--label","herdr.delegation="+id,
          "--label","herdr.work="+id,"--",...(row.provider==="codex" ? delegatedCodex(argv,conversation,cwd) : argv)]);
        const active=terminals(id).filter(t=>t.state==="live");
        if(active.length!==1) throw Error("Launch requested but child did not stay live. Inspect its Herdr terminal.");
        child=active[0];
      }
      db.prepare("UPDATE work SET started=1,parent=?,parent_ms=?,child=?,child_ms=?,conversation=?,updated=? WHERE ns=? AND id=?")
        .run(self.address,self.created_ms,child.address,child.created_ms,conversation,Date.now(),namespace,id);
      return {delegation_id:id,work_key:row.work_key,role:action,mode,parent:self.address,child:child.address,
        launch:{address:child.address},followup:action+" --continue "+id+" --task <후속 요청>",note:"작업 완료는 이 위임 ID의 회신으로 확인하세요."};
    });
  } finally {db.close();}
}
module.exports={run,argsFor,codexHistory,claudeHistory,delegatedCodex};
if(require.main===module) {
  if(process.argv[2]==="--private-codex") {
    const [, , ,dir,exe,...args]=process.argv;
    if(dir!==homes().privateDir || path.basename(exe).toLowerCase()!=="codex.exe") throw Error("Invalid private Codex launch");
    const result=require("node:child_process").spawnSync(exe,args,{stdio:"inherit",windowsHide:false,
      env:{...process.env,CODEX_HOME:dir,CODEX_SQLITE_HOME:dir}});
    if(result.error) throw result.error;
    process.exit(result.status ?? 1);
  }
  const [hc,delegate,...args]=process.argv.slice(2);
  try {
    const prepare=role=>JSON.parse(execFileSync(delegate,["--build-role-spec",role],{encoding:"utf8"}));
    console.log(JSON.stringify(run(args,{hc,prepare})));
  } catch(e) {console.error("Herdr delegation:",e.message);process.exitCode=1;}
}
