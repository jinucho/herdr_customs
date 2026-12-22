// One durable work record per project, role and work key. Both launchers use this module.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {randomUUID} = require("node:crypto");
const {execFileSync} = require("node:child_process");
// A foreground role launcher only needs the host identity helpers. Load
// SQLite in the process that actually opens the ledger or history.
function openDatabase(...args) {
  const {DatabaseSync}=require("node:sqlite");
  return new DatabaseSync(...args);
}

const {migrate,ownerContext,contextAction} = require("./herdr-context.cjs");
const lifecycle=require("./herdr-lifecycle.cjs");
const contextCommands = ["contexts","context","checkpoint","takeover","ack"];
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
function options(args,allowed=["--task","--task-file","--cwd","--work-key","--continue"]) {
  const o={};
  for(let i=0;i<args.length;i+=2) {
    const key=args[i];
    if(!allowed.includes(key) ||
       args[i+1]===undefined || Object.hasOwn(o,key)) throw Error("Invalid option: "+key);
    o[key]=args[i+1];
  }
  return o;
}
function hcClient(hc, namespace=process.env.HC_SESSION) {
  return args=>{
    try {return JSON.parse(execFileSync(hc,[args[0],"--json",...args.slice(1)],{encoding:"utf8",windowsHide:true,timeout:15000,
      env:namespace ? {...process.env,HC_SESSION:namespace} : process.env,maxBuffer:32*1024*1024,stdio:["ignore","pipe","pipe"]}));}
    catch(e){throw Error("hc "+args[0]+": "+(String(e.stderr||"").trim() || e.code || "failed"));}
  };
}
function tx(db,fn) {
  db.exec("BEGIN IMMEDIATE");
  try {const out=fn();db.exec("COMMIT");return out;}
  catch(e){db.exec("ROLLBACK");throw e;}
}
function agentIdentity(info) {
  const name=path.basename(info.foreground?.name || "").toLowerCase().replace(/\.exe$/,"");
  const pid=info.foreground?.pid;
  const app=(info.status?.app || "").toLowerCase().replace(/\.exe$/,"").replace(/^claude-code$/,"claude").replace(/^antigravity$/,"agy");
  const providers=["claude","codex","agy"];
  if(providers.includes(name)) return pid ? name+":"+pid : null;
  // POSIX hc can report the native executable's version as its foreground
  // name while argv[0] still points at the Claude launcher.
  if(process.platform!=="win32" && app==="claude" && /^\d+\.\d+\.\d+$/.test(name)){
    const launcher=info.foreground.argv?.[0];
    if(Number.isSafeInteger(pid) && pid>0 && typeof launcher==="string" &&
       path.isAbsolute(launcher) && path.basename(launcher)==="claude") return "claude:"+pid;
  }
  if(!providers.includes(app)) return null;
  if(process.platform==="win32" && ["cmd","pwsh","powershell","node"].includes(name)){
    if(!Number.isSafeInteger(pid) || pid<=0) return null;
    // ConPTY can keep reporting the original PowerShell PID throughout a Claude
    // session. Follow only the foreground launcher chain, never unrelated jobs.
    const script=String.raw`
$ErrorActionPreference='Stop'
$procs=Get-CimInstance Win32_Process
$proc=$procs | Where-Object ProcessId -eq ([int]$env:HERDR_FOREGROUND_PID)
for($i=0;$proc -and $i -lt 5;$i++){
  if($proc.Name -eq ($env:HERDR_PROVIDER+'.exe')){Write-Output $proc.ProcessId; break}
  if($proc.Name -eq 'node.exe'){
    if($proc.CommandLine -notmatch '(herdr-relay\.cjs"?\s|herdr-policy\.cjs"?\s+"?--env\b|windows-role\.cjs"?\s+"?open\b|herdr-work\.cjs"?\s+"?--private-codex\b)'){break}
  } elseif($proc.Name -notin @('cmd.exe','pwsh.exe','powershell.exe')){break}
  # A relay handling a request has a second child beside the interactive CLI.
  # Ignore only that short-lived RPC adapter. Other ambiguous trees still fail.
  $children=@($procs | Where-Object {
    $_.ParentProcessId -eq $proc.ProcessId -and $_.Name -notin @('conhost.exe','OpenConsole.exe') -and
    -not ($_.Name -eq 'node.exe' -and $_.CommandLine -match '\\(?:windows-role\.cjs"?\s+"?delegate"?\s+"?--relay-stdin"?\s*$|herdr-autosave\.cjs"?\s+"?--follow\b)')
  })
  if($children.Count -ne 1){break}
  $proc=$children[0]
}`;
    try {
      const exe=path.join(process.env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe");
      const child=execFileSync(exe,["-NoProfile","-NonInteractive","-Command",script],{
        encoding:"utf8",windowsHide:true,timeout:5000,env:{...process.env,HERDR_FOREGROUND_PID:String(pid),HERDR_PROVIDER:app}
      }).trim();
      return /^\d+$/.test(child) ? app+":"+child : null;
    } catch {return null;}
  }
  return ["node","bun"].includes(name) && pid ? app+":"+pid : null;
}
function sessionProvider(argv) {
  const provider=path.basename(argv[0]).toLowerCase().replace(/\.exe$/,"");
  if(!["claude","codex","agy"].includes(provider)) throw Error("Unsupported child CLI");
  return provider;
}
function argsFor(record,resume,conversation,message,binding) {
  const argv=JSON.parse(record.spec);
  // Upgrade stored launch specs as well as new tasks. Only the launcher supplies
  // the binding; neither the model nor the document gets to choose a recipient.
  if(binding && record.provider!=="agy") {
    const server={command:process.execPath,args:[path.join(__dirname,"herdr-document.cjs"),...binding]};
    if(record.provider==="claude"){
      const i=argv.indexOf("--mcp-config");
      if(i<0) argv.push("--mcp-config",JSON.stringify({mcpServers:{herdr_document:server}}));
      else {
        const config=JSON.parse(argv[i+1]);
        config.mcpServers.herdr_document=server;
        argv[i+1]=JSON.stringify(config);
      }
      argv.push("--allowedTools","mcp__herdr_document__save_document","mcp__herdr_document__report_status");
    } else {
      for (const [key,value] of Object.entries({...server,default_tools_approval_mode:"approve"})) {
        const prefix="mcp_servers.herdr_document."+key+"=";
        const i=argv.findIndex(arg=>arg.startsWith(prefix));
        if(i<0) argv.push("-c",prefix+JSON.stringify(value));
        else argv[i]=prefix+JSON.stringify(value);
      }
    }
  }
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
  if(binding && record.provider==="claude") argv.push("--");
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
function codexHistory(cwd,id=null,legacyTask=null,verifiedRole=null,dirs=null,requireFile=false) {
  const {main,privateDir}=homes();
  const matches=new Map();
  for(const dir of dirs || [...new Set([process.env.CODEX_SQLITE_HOME || main,main,privateDir])])
  for(const file of entries(dir).filter(e=>/^state_\d+\.sqlite$/.test(e.name))){
    const db=openDatabase(path.join(dir,file.name),{readOnly:true});
    try {
      const fields=requireFile?"id,cwd,first_user_message,rollout_path":"id,cwd,first_user_message";
      const rows=db.prepare("SELECT "+fields+" FROM threads WHERE source='cli' AND instr(first_user_message,?)>0")
        .all("delegation_id: "+(id || ""));
      for(const r of rows) {
        let project;try{project=directory(r.cwd);}catch{continue;}
        if(project!==cwd || !uuid.test(r.id)) continue;
        if(requireFile && (!r.rollout_path || !fs.statSync(r.rollout_path,{throwIfNoEntry:false})?.size))continue;
        let item=historyEntry(r.first_user_message);
        if(!item && legacyTask && verifiedRole && legacyTask.startsWith("delegation_id: "+id+"\n") &&
            r.first_user_message===legacyTask) item={id,role:verifiedRole,title:verifiedRole};
        if(item && (!id || item.id===id)) matches.set(r.id,{...item,session:r.id});
      }
    } finally {db.close();}
  }
  return [...matches.values()];
}
function claudeHistory(cwd,id=null,session=null) {
  const dirs=path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(),".claude"),"projects");
  const matches=[];
  for(const project of entries(dirs).filter(e=>e.isDirectory())){
    const dir=path.join(dirs,project.name);
    if(session && (!uuid.test(session) || !fs.existsSync(path.join(dir,session+".jsonl"))))continue;
    for(const f of entries(dir).filter(e=>e.isFile()&&(!session || e.name===session+".jsonl")&&uuid.test(e.name.replace(/\.jsonl$/,""))&&e.name.endsWith(".jsonl"))){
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
function agyHistory(cwd,id,root=path.join(os.homedir(),".gemini","antigravity-cli")) {
  const file=path.join(root,"conversation_summaries.db");
  if(!fs.existsSync(file)) return [];
  const db=openDatabase(file,{readOnly:true});
  try {
    // agy may checkpoint the summary before indexing the first turn in FTS.
    // Confirm the work ID against the initial user turn of same-project sessions.
    const history=db.prepare("SELECT conversation_id AS session,workspace_uris FROM conversation_summaries").all();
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
function checkTarget(hc,row) {
  const target=hc(["get",row.parent]);
  const identity=agentIdentity(target);
  if(target.state!=="live" || target.created_ms!==row.parent_ms || !identity || row.parent_agent!==identity ||
     target.status?.kind==="permission" || target.status?.state==="blocked")
    throw Error("메인이 종료·교체되었거나 사용자 입력을 기다립니다.");
}

function reports(db,ns,id,pendingOnly=false) {
  return db.prepare("SELECT number,dispatch,kind,body,sent,read_at,applied_at FROM reports WHERE ns=? AND work_id=?"+
    (pendingOnly?" AND sent=0 AND read_at IS NULL":"")+" ORDER BY number").all(ns,id);
}

// Commit the handoff before touching the parent's terminal. A killed process or a
// failed hc send leaves a readable receipt. hc send confirms submission, not consumption.
function publishReport(db,ns,id,verify,kind,body,hc,requestId) {
  const binding=()=> {
    const row=db.prepare("SELECT * FROM work WHERE ns=? AND id=?").get(ns,id);
    if(!row || !verify(row)) throw Error("이 위임의 현재 자식 세션을 확인할 수 없습니다.");
    return row;
  };
  const {number,dispatch}=tx(db,()=>{
    const row=binding();
    let dispatch=row.dispatch;
    if (requestId!==undefined) {
      if (typeof requestId!=="string" || !uuid.test(requestId)) throw Error("Invalid request_id");
      const request=db.prepare("SELECT dispatch FROM requests WHERE ns=? AND work_id=? AND request_id=?")
        .get(ns,id,requestId);
      if (!request) throw Error("이 위임의 request_id를 사용하세요.");
      dispatch=request.dispatch;
    } else if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='requests'").get() &&
               db.prepare("SELECT needs_id FROM requests WHERE ns=? AND work_id=? AND dispatch=?").get(ns,id,dispatch)?.needs_id) {
      throw Error("이전 요청과 구분하려면 해당 위임 메시지의 request_id를 포함하세요.");
    }
    const saved=db.prepare("INSERT OR IGNORE INTO reports(ns,work_id,dispatch,kind,body) VALUES(?,?,?,?,?)")
      .run(ns,id,dispatch,kind,body);
    if (saved.changes && row.context_id)
      db.prepare("UPDATE main_contexts SET updated=? WHERE id=?").run(Date.now(),row.context_id);
    return db.prepare("SELECT number,dispatch FROM reports WHERE ns=? AND work_id=? AND dispatch=? AND kind=? AND body=?")
      .get(ns,id,dispatch,kind,body);
  });
  try {
    // Keep the last identity check and send together so a takeover cannot
    // switch owners while a receipt is being submitted to the old terminal.
    tx(db,()=>{
      const row=binding();
      const report=db.prepare("SELECT * FROM reports WHERE number=?").get(number);
      if(report.sent || report.read_at) return;
      checkTarget(hc,row);
      const age=dispatch===row.dispatch ? "" : " [이전 요청의 회신]";
      const instruction=!age && ["completed","document"].includes(kind) &&
        db.prepare("SELECT 1 FROM sqlite_master WHERE name='worker_sessions'").get() &&
        db.prepare("SELECT 1 FROM worker_sessions WHERE ns=? AND id=? AND dispatch=?").get(ns,id,dispatch)
        ? "\n[Herdr] 확인 후 ack --report "+number+" --state read 또는 applied에 --keep '후속 작업' 또는 --finish '종료 근거'를 붙이세요. 재작업 가능성이 있으면 보관하고 "+row.role+" --continue "+id+" 로 잇습니다." : "";
      hc(["send",row.parent,`[delegation_id: ${id}] [dispatch: ${dispatch}] [report: ${number}]${age} ${kind}\n${body}${instruction}`]);
      db.prepare("UPDATE reports SET sent=1 WHERE number=?").run(number);
    });
    return {delegation_id:id,number,dispatch,delivery:"submitted"};
  } catch(error) {
    return {delegation_id:id,number,dispatch,delivery:"pending",reason:error.message};
  }
}

function boundReport([file,ns,id,token,exe],kind,body,requestId) {
  if(!fs.existsSync(file) || !idPattern.test(id) || !uuid.test(token)) throw Error("Invalid delegation binding");
  const db=openDatabase(file);
  try {
    db.exec("PRAGMA busy_timeout=15000");
    return publishReport(db,ns,id,row=>row.binding===token,kind,body,hcClient(exe,ns),requestId);
  } finally {db.close();}
}

function openLedger(store) {
  const dbFile=path.join(store,"work.sqlite3");
  fs.mkdirSync(store,{recursive:true,mode:0o700});
  const db=openDatabase(dbFile);
  try {
    db.exec("PRAGMA busy_timeout=15000");
    if (db.prepare("PRAGMA user_version").get().user_version<4) tx(db,()=>{
      if(db.prepare("PRAGMA user_version").get().user_version<3) {
        db.exec(`
        CREATE TABLE IF NOT EXISTS work(ns TEXT,id TEXT,role TEXT,cwd TEXT,work_key TEXT,title TEXT,provider TEXT,spec TEXT,
        conversation TEXT,parent TEXT,parent_ms INTEGER,child TEXT,child_ms INTEGER,started INTEGER DEFAULT 0,updated INTEGER,
        PRIMARY KEY(ns,id), UNIQUE(ns,cwd,role,work_key));
        CREATE TABLE IF NOT EXISTS reports(number INTEGER PRIMARY KEY, ns TEXT NOT NULL,work_id TEXT NOT NULL,
          dispatch INTEGER NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL,sent INTEGER NOT NULL DEFAULT 0,
          UNIQUE(ns,work_id,dispatch,kind,body));`);
        const columns=db.prepare("PRAGMA table_info(work)").all().map(c=>c.name);
        if(!columns.includes("binding")) db.exec("ALTER TABLE work ADD COLUMN binding TEXT");
        if(!columns.includes("parent_agent")) db.exec("ALTER TABLE work ADD COLUMN parent_agent TEXT");
        if(!columns.includes("dispatch")) db.exec("ALTER TABLE work ADD COLUMN dispatch INTEGER NOT NULL DEFAULT 0");
        migrate(db);
      }
      lifecycle.migrate(db);
      db.exec("PRAGMA user_version=4");
    });
    return db;
  } catch (error) {db.close();throw error;}
}

function run(args,config) {
  if (args.length===1 && args[0]==="--relay-stdin") args=JSON.parse(fs.readFileSync(0,"utf8"));
  const hc=config.call || hcClient(config.hc);
  const [action,...rest]=args;
  if(["--help","-h"].includes(action) || rest.includes("--help") && rest.length===1)
    return {new_or_followup:"ROLE --work-key KEY --task TEXT [--cwd DIR] [--new REASON]",existing:"ROLE --continue DELEGATION_ID --task TEXT",
      discover:"list [--scope mine] [--cwd DIR]",results:"results --continue ID [--cwd DIR]",report:"report --request UUID --state completed|blocked MESSAGE",
      context:"continuations [--cwd DIR] | contexts | context [--from TICKET] | takeover --from TICKET | checkpoint --task TEXT | ack --report N --state read|applied [--keep FOLLOWUP | --finish REASON]",role:roles};
  const relay=process.env.HERDR_ROLE_RELAY || process.env.HERDR_AGY_RELAY;
  if(relay) return require("./herdr-relay.cjs").request(relay,args);
  const namespace=process.env.HC_SESSION || "default";
  const store=config.store || path.join(process.platform==="win32"?path.join(process.env.LOCALAPPDATA,"Herdr"):
    path.join(os.homedir(),".local/share/herdr"),"delegations");
  if(action==="continuations") {
    const cwd=directory(options(rest,["--cwd"])["--cwd"] || process.cwd());
    const db=openLedger(store);
    try {return require("./herdr-history.cjs").refresh(db,namespace,cwd);}
    finally {db.close();}
  }
  const address=process.env.HC_TERMINAL_ID;
  if(!address && action!=="contexts") throw Error("Herdr 터미널에서 실행하세요.");
  const self=action==="contexts" ? {} : hc(["get",address]);
  if(action!=="contexts" && (self.state!=="live" || !Number.isSafeInteger(self.created_ms))) throw Error("Current terminal is not live");
  const labels=self.labels || {};
  const dbFile=path.join(store,"work.sqlite3");
  function legacyDeliver(parent,text) {
    const target=hc(["get",parent]);
    if(target.state!=="live" || target.status?.state==="blocked" || target.status?.kind==="permission" || !agentIdentity(target))
      throw Error("회신 대상 메인이 종료되었거나 다른 프로그램으로 바뀌었습니다. 현재 메인에서 같은 작업을 다시 위임하세요.");
    return hc(["send",target.address,text]);
  }
  let requestId,kind="status";
  if(action==="report" && rest[0]==="--request"){
    rest.shift();
    requestId=rest.shift();
    if(!uuid.test(requestId||"")) throw Error("Invalid request ID");
    if(rest[0]==="--state"){
      rest.shift();kind=rest.shift();
      if(!["completed","blocked"].includes(kind))throw Error("report --request UUID --state completed|blocked MESSAGE");
    }
  }
  if(action==="report" && (!rest.length || !rest.join(" ").trim())) throw Error("Empty report");
  if(action==="report" && !fs.existsSync(dbFile)) {
    if(!self.parent) throw Error("No delegation parent");
    if(labels["herdr.work"]) throw Error("Missing work binding");
    return legacyDeliver(self.parent,rest.join(" "));
  }
  if(!["report","results","list",...roles,...contextCommands].includes(action)) throw Error("Unknown Herdr command");
  if(action==="contexts" && !fs.existsSync(dbFile)) return [];
  const db=openLedger(store);
  try {
    const byId=id=>db.prepare("SELECT * FROM work WHERE ns=? AND id=?").get(namespace,id);
    if(action==="report"){
      const id=labels["herdr.delegation"];
      const row=id && byId(id);
      if(!row){
        if(!self.parent || labels["herdr.work"]) throw Error("Missing work binding");
        return legacyDeliver(self.parent,rest.join(" "));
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
      return publishReport(db,namespace,id,r=>self.address===r.child && self.created_ms===r.child_ms,kind,rest.join(" "),hc,requestId);
    }
    const contextOptions={contexts:[],context:["--from"],takeover:["--from"],checkpoint:["--task","--task-file"],ack:["--report","--state","--keep","--finish"]};
    const allowed=contextCommands.includes(action)?["--cwd",...contextOptions[action]]:
      action==="list"?["--cwd","--scope"]:roles.includes(action)?["--task","--task-file","--cwd","--work-key","--continue","--new"]:undefined;
    const o=options(rest,allowed), launchDir=fs.realpathSync.native(o["--cwd"] || process.cwd()), cwd=directory(launchDir);
    if(contextCommands.includes(action)) {
      if (o["--task-file"]) {
        if (o["--task"]!==undefined) throw Error("Specify one checkpoint source");
        o["--task"]=fs.readFileSync(o["--task-file"],"utf8");
      }
      const agent=agentIdentity(self);
      if (action==="takeover" && self.cwd && directory(self.cwd)!==cwd)
        throw Error("인수할 프로젝트에서 메인을 시작하세요.");
      const reply=tx(db,()=>{
        const receipt=contextAction(db,namespace,cwd,self,agent,action,o);
        if(action!=="ack")return receipt;
        return {...receipt,...lifecycle.decide(db,namespace,receipt.number,o)};
      });
      if(action==="ack" && reply.batch && config.hc && !config.call){
        try {lifecycle.start(namespace,store,config.hc,reply.batch);}
        catch {lifecycle.cancel(db,reply.batch);reply.session="kept";}
        delete reply.batch;
      }
      return reply;
    }
    if(action==="results"){
      const row=byId(o["--continue"] || "");
      if(!row || row.cwd!==cwd) throw Error("이 프로젝트의 위임 ID를 지정하세요.");
      const requests=db.prepare("SELECT dispatch,request_id,task,created FROM requests WHERE ns=? AND work_id=? ORDER BY dispatch").all(namespace,row.id);
      return {delegation_id:row.id,provider:row.provider,child:row.child,dispatch:row.dispatch,requests,reports:reports(db,namespace,row.id)};
    }
    if(action==="list") {
      if(o["--scope"]!==undefined && o["--scope"]!=="mine")throw Error("list --scope mine");
      const mine=o["--scope"]==="mine";
      const owner=mine && ownerContext(db,namespace,cwd,self,agentIdentity(self));
      if(mine && !owner)return [];
      const rows=db.prepare(`SELECT w.id AS delegation_id,w.role,w.provider,w.work_key,w.title,w.updated,w.dispatch,w.parent,w.child,
        r.kind AS latest_report,r.number AS report_number,s.id IS NOT NULL AS managed,
        CASE WHEN s.report=r.number THEN s.decision END AS decision,
        CASE WHEN s.report=r.number THEN s.reason END AS session_reason,s.batch IS NOT NULL AS closing
        FROM work w LEFT JOIN worker_sessions s ON s.ns=w.ns AND s.id=w.id AND s.dispatch=w.dispatch
        LEFT JOIN reports r ON r.number=(SELECT max(number) FROM reports WHERE ns=w.ns AND work_id=w.id AND dispatch=w.dispatch)
        WHERE w.ns=? AND w.cwd=? AND (? IS NULL OR w.context_id=?) ORDER BY w.updated DESC`).all(namespace,cwd,owner?.id??null,owner?.id??null);
      if(mine)return rows;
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
    if(o["--new"]!==undefined && (!key || !o["--new"].trim() || o["--new"].length>240))
      throw Error("별개 작업은 새 --work-key와 --new 뒤에 240자 이내의 이유를 지정하세요.");
    function terminals(id,all=false) {
      return hc(["ls",...(all?["--all"]:[]),"--label","herdr.delegation="+id]).terminals.map(t=>hc(["get",t.address]))
        .filter(t=>t.labels?.["herdr.role"]===action);
    }
    // Reserve the ID before launching. If the caller dies after hc run, a retry
    // finds the same terminal by label, even before the binding was committed.
    const agent=agentIdentity(self);
    const id=tx(db,()=>{
      let row=previous?byId(previous):key?db.prepare("SELECT * FROM work WHERE ns=? AND cwd=? AND role=? AND work_key=?").get(namespace,cwd,action,key):null;
      if(row){
        if(row.cwd!==cwd || row.role!==action) throw Error("Work belongs to a different project or role");
        if(o["--new"] && row.started)throw Error("이미 사용한 작업 키입니다. 별개 작업에는 새 키를 쓰세요.");
        return row.id;
      }
      if(!previous && !o["--new"])lifecycle.checkNew(db,namespace,ownerContext(db,namespace,cwd,self,agent),action,hc);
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
      const row=byId(id);
      const context=ownerContext(db,namespace,cwd,self,agent,true);
      if (row.context_id && row.context_id!==context.id) {
        const old=db.prepare("SELECT previous_ticket FROM main_contexts WHERE id=?").get(row.context_id);
        if(old?.previous_ticket) throw Error("인수된 작업은 현재 소유 메인에서 이어가세요.");
        if(db.prepare("SELECT 1 FROM worker_sessions WHERE ns=? AND id=? AND decision IS NOT NULL").get(namespace,id))
          throw Error("다른 메인이 관리하는 세션입니다. 메인 작업 이어가기에서 위임을 먼저 인수하세요.");
      }
      const dispatch=row.dispatch+1;
      const requestId=randomUUID();
      const matches=terminals(id,true).filter(t=>t.labels["herdr.work"]===id ||
        (t.address===row.child && t.created_ms===row.child_ms) || directory(t.cwd)===cwd);
      const live=matches.filter(t=>t.state==="live" && agentIdentity(t));
      if(live.length>1 || (!live.length && matches.some(t=>t.state==="live")))
        throw Error("자식이 시작 중이거나 터미널 상태가 불명확합니다. 같은 작업으로 다시 확인하세요.");
      const mode=live.length?"reuse":row.started || matches.length?"resume":"new";
      if(live.length && row.child) {
        const active=live[0], tracked=db.prepare("SELECT instance FROM worker_sessions WHERE ns=? AND id=?").get(namespace,id);
        if(tracked && (active.address!==row.child || active.created_ms!==row.child_ms ||
          active.labels["herdr.instance"]!==tracked.instance || active.labels["herdr.work"]!==id ||
          !agentIdentity(active)?.startsWith(row.provider+":") || (active.cwd && directory(active.cwd)!==cwd)))
          throw Error("기존 담당 세션의 식별 정보가 달라졌습니다. 후속 요청을 보내지 않았습니다.");
      }
      const liveBinding=live[0]?.labels?.["herdr.report-binding"] || row.binding;
      const useTools=row.provider!=="agy" && (!live.length || liveBinding);
      if (live.length && !db.prepare("SELECT 1 FROM requests WHERE ns=? AND work_id=? AND dispatch=?").get(namespace,id,row.dispatch))
        throw Error("이전 버전에서 열린 위임입니다. 현재 회신은 수신할 수 있습니다. 후속 요청은 자식을 닫고 같은 ID로 재개하세요.");
      const reporting=useTools
        ? "문서는 save_document, 문서 없는 완료·차단은 report_status 도구로 보고합니다. 두 도구에 이 요청의 request_id를 반드시 넣으세요. 같은 결과로 셸 report를 추가 실행하지 마세요."
        : "역할 지침의 위임 도구로 report --request "+requestId+" --state completed \"보고 내용\" 형태로 최종 회신하세요. 차단이면 completed 대신 blocked를 사용하세요.";
      const message=["메인에서 위임한 작업입니다.","delegation_id: "+id,"role: "+action,"herdr_work: "+id,
        "parent_terminal: "+self.address,"request_id: "+requestId,"dispatch: "+dispatch,"",task,"",reporting,require("./herdr-policy.cjs").scopeNote].join("\n");
      let child=live[0], conversation=row.conversation;
      const instance=child?child.labels["herdr.instance"]:randomUUID();
      let token=liveBinding;
      if(child) {
        if(child.status?.kind==="permission" || child.status?.state==="blocked")
          throw Error("자식 세션이 사용자 입력을 기다립니다. 해당 창에서 확인 후 같은 작업으로 다시 시도하세요.");
        hc(["send",child.address,message]);
        if(child.labels["herdr.space"]!==space) {
          try {hc(["label",child.address,"herdr.space="+space]);}
          catch(e) {console.error("작업은 전달됐지만 공간 표시 갱신 실패:",e.message);}
        }
      } else {
        if(mode==="resume") conversation=conversationFor(row,matches);
        token=useTools ? randomUUID() : null;
        const argv=argsFor(row,mode==="resume",conversation,message,token && [dbFile,namespace,id,token,config.hc]);
        const policy = require("./herdr-policy.cjs");
        const launch = policy.launchPolicy({role:action, argv, cwd:launchDir, store, id, hasTask:true,
          codex:config.codex || process.env.HERDR_CODEX_EXECUTABLE});
        const command = row.provider==="codex" ? delegatedCodex(launch.argv,conversation,cwd) : launch.argv;
        const envCommand = process.platform==="win32"
          ? [process.execPath,require.resolve("./herdr-policy.cjs"),"--env",JSON.stringify(launch.env)]
          : ["/usr/bin/env",...Object.entries(launch.env).map(([k,v])=>k+"="+v)];
        hc(["run","--bg","--parent",self.address,"--outlive-parent","--no-notify","--name",action+"-"+id.slice(0,16),
          "--cwd",launch.cwd,"--label","herdr.space="+space,"--label","herdr.role="+action,"--label","herdr.delegation="+id,
          "--label","herdr.instance="+instance,
          "--label","herdr.work="+id,...(token?["--label","herdr.report-binding="+token]:[]),
          "--",...envCommand,...command]);
        const active=terminals(id).filter(t=>t.state==="live");
        if(active.length!==1) throw Error("Launch requested but child did not stay live. Inspect its Herdr terminal.");
        child=active[0];
      }
      db.prepare("INSERT INTO requests(ns,work_id,dispatch,request_id,task,created,needs_id) VALUES(?,?,?,?,?,?,?)")
        .run(namespace,id,dispatch,requestId,task,Date.now(),mode==="reuse"?1:0);
      db.prepare("UPDATE main_contexts SET updated=? WHERE id=?").run(Date.now(),context.id);
      db.prepare("UPDATE work SET started=1,context_id=?,parent=?,parent_ms=?,parent_agent=?,child=?,child_ms=?,conversation=?,binding=?,dispatch=dispatch+1,updated=? WHERE ns=? AND id=?")
        .run(context.id,self.address,self.created_ms,agent,child.address,child.created_ms,conversation,token,Date.now(),namespace,id);
      if(uuid.test(instance) && child.labels["herdr.instance"]===instance)lifecycle.track(db,namespace,id,dispatch,instance);
      return {delegation_id:id,dispatch,request_id:requestId,work_key:row.work_key,role:action,mode,parent:self.address,child:child.address,
        pending_reports:reports(db,namespace,id,true),
        launch:{address:child.address},followup:action+" --continue "+id+" --task <후속 요청>",note:"작업 완료는 위임 ID와 요청 회차(dispatch)가 일치하는 회신으로 확인하세요."};
    });
  } finally {db.close();}
}
// The launcher may check availability, but only a request made from the new
// main can take ownership. A CLI waiting on a trust prompt can appear idle.
function checkTakeover(hc,source,ticket,nativeId,provider) {
  const address=process.env.HC_TERMINAL_ID;
  if (!address || !hc) throw Error("Herdr 메인 터미널에서 인수하세요.");
  const self=hcClient(hc)(["get",address]);
  if (self.state!=="live" || !Number.isSafeInteger(self.created_ms) || self.labels?.["herdr.delegation"])
    throw Error("인수 대상 터미널을 확인할 수 없습니다.");
  const contexts=run(["contexts","--cwd",source],{hc});
  const task=contexts.find(row=>row.ticket===ticket);
  if (!task) throw Error("이 프로젝트의 메인 작업 목록을 새로 고치세요.");
  if(nativeId && (task.provider!==provider || task.conversation!==nativeId ||
     !require("./herdr-history.cjs").available(directory(source),provider,nativeId)))
    throw Error("선택한 메인 대화를 확인할 수 없습니다. 작업 목록을 새로 고치세요.");
}

module.exports={openLedger,tx,hcClient,directory,run,argsFor,codexHistory,claudeHistory,agyHistory,delegatedCodex,boundReport,agentIdentity,checkTakeover};
if(require.main===module) {
  if(process.argv[2]==="--private-codex") {
    const [, , ,dir,exe,...args]=process.argv;
    if(dir!==homes().privateDir || path.basename(exe).toLowerCase()!=="codex.exe") throw Error("Invalid private Codex launch");
    const result=require("node:child_process").spawnSync(exe,args,{stdio:"inherit",windowsHide:false,
      env:{...process.env,CODEX_HOME:dir,CODEX_SQLITE_HOME:dir}});
    if(result.error) throw result.error;
    process.exit(result.status ?? 1);
  } else {
  const [hc,delegate,...args]=process.argv.slice(2);
  try {
    const prepare=role=>JSON.parse(execFileSync(delegate,["--build-role-spec",role],{encoding:"utf8"}));
    console.log(JSON.stringify(run(args,{hc,prepare})));
  } catch(e) {console.error("Herdr delegation:",e.message);process.exitCode=1;}
  }
}
