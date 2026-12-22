// One host-side follower per Herdr main. Bind to a conversation using identifiers
// from this launch, never by choosing the newest transcript in the project.
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {fileURLToPath}=require("node:url");
const {spawn}=require("node:child_process");
const {createHash}=require("node:crypto");
const {openLedger,tx,directory,agentIdentity,hcClient}=require("./herdr-work.cjs");
const {ownerContext,bindSource}=require("./herdr-context.cjs");
const {applyEvent,digest}=require("./herdr-activity.cjs");
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MB=1024*1024;
const entries=dir=>fs.existsSync(dir)?fs.readdirSync(dir,{withFileTypes:true}):[];
const parse=line=>{try{return JSON.parse(line);}catch{return null;}};
function sameFolder(value,cwd) {
  try{return typeof value==="string" && directory(value)===cwd;}catch{return false;}
}
function sameRelay(value,relay) {
  // The relay cleans up before our final read. Its absolute launch path is
  // still unique even when the directory is no longer available to realpath.
  if(typeof value!=="string" || !path.isAbsolute(value))return false;
  if(path.relative(value,relay)==="")return true;
  try{return sameFolder(value,directory(relay));}catch{return false;}
}
function fileWithin(root,file) {
  try {
    const relative=path.relative(directory(root),directory(file));
    return !relative.startsWith(".."+path.sep) && relative!==".." && !path.isAbsolute(relative) && fs.statSync(file).isFile();
  } catch {return false;}
}
function select(file,fn) {
  if(!fs.existsSync(file))return [];
  const {DatabaseSync}=require("node:sqlite");
  const db=new DatabaseSync(file,{readOnly:true});
  try{return fn(db);}finally{db.close();}
}
function roots(home=os.homedir(),env=process.env) {
  const codex=env.CODEX_HOME || path.join(home,".codex");
  return {codex,sqlite:env.CODEX_SQLITE_HOME || codex,
    claude:env.CLAUDE_CONFIG_DIR || path.join(home,".claude"),agy:path.join(home,".gemini","antigravity-cli")};
}
function readPart(file,start,length) {
  const fd=fs.openSync(file,"r");
  try {
    const b=Buffer.alloc(length);
    return b.subarray(0,fs.readSync(fd,b,0,length,start));
  } finally {fs.closeSync(fd);}
}

function claudeSource(spec,root) {
  let id=spec.session;
  // The interactive resume picker selects its conversation after launch.
  const pid=Number(spec.agent?.split(":")[1]);
  const record=path.join(root,"sessions",pid+".json");
  if(!id && Number.isSafeInteger(pid) && fs.existsSync(record)) {
    const r=parse(fs.readFileSync(record,"utf8"));
    if(r?.pid===pid && sameFolder(r.cwd,spec.cwd) && uuid.test(r.sessionId)) id=r.sessionId;
  }
  if(!uuid.test(id))return;
  const projects=path.join(root,"projects");
  const files=entries(projects).filter(e=>e.isDirectory()).map(e=>path.join(projects,e.name,id+".jsonl"))
    .filter(file=>fs.existsSync(file) && fileWithin(projects,file));
  if(files.length===1)return {id,file:files[0]};
}
const generatedAlias=/^herdr-(?:main|planner|architect|reviewer|code)-[a-f0-9]{12}$/;
function agySource(spec,root) {
  const explicit=uuid.test(spec.session);
  if(!explicit && !generatedAlias.test(spec.alias || ""))return;
  const rows=select(path.join(root,"conversation_summaries.db"),db=>{
    const field=explicit?"conversation_id":"agent_name";
    const cols=db.prepare("PRAGMA table_info(conversation_summaries)").all().map(c=>c.name);
    const fields=["conversation_id","workspace_uris","parent_conversation_id","nesting_depth"].filter(c=>cols.includes(c));
    return db.prepare("SELECT "+fields.join(",")+" FROM conversation_summaries WHERE "+field+"=?")
      .all(explicit?spec.session:spec.alias);
  });
  const matches=rows.filter(r=>uuid.test(r.conversation_id) && !r.parent_conversation_id && !r.nesting_depth &&
    (parse(r.workspace_uris) || []).some(uri=>{
      try{return sameFolder(fileURLToPath(uri),spec.cwd);}catch{return false;}
    }));
  if(matches.length!==1)return;
  const id=matches[0].conversation_id;
  const file=path.join(root,"brain",id,".system_generated","logs","transcript.jsonl");
  if(fileWithin(path.join(root,"brain"),file))return {id,file};
}
function codexSource(spec,dirs) {
  if(!spec.relay)return;
  const found=new Map();
  for(const entry of entries(dirs.sqlite).filter(f=>/^state_\d+\.sqlite$/.test(f.name))) {
    const rows=select(path.join(dirs.sqlite,entry.name),db=>{
      const columns=db.prepare("PRAGMA table_info(threads)").all().map(c=>c.name);
      if(!["id","rollout_path","cwd","source","updated_at"].every(c=>columns.includes(c)))return [];
      return db.prepare(
        "SELECT id,rollout_path,cwd FROM threads WHERE source='cli' AND updated_at>=? ORDER BY updated_at DESC"
      ).all(Math.floor(spec.started/1000)-60);
    });
    for(const {id,rollout_path:file,cwd} of rows) {
      if(!uuid.test(id) || !sameFolder(cwd,spec.cwd) || !fileWithin(path.join(dirs.codex,"sessions"),file))continue;
      const size=fs.statSync(file).size;
      const head=readPart(file,0,Math.min(size,MB)).toString("utf8").split("\n");
      const meta=parse(head[0]);
      if(meta?.type!=="session_meta" || (meta.payload?.id || meta.payload?.session_id)!==id ||
         meta.payload.source!=="cli" || !sameFolder(meta.payload.cwd,spec.cwd))continue;
      // A resumed rollout keeps its old header. New turn settings carry this
      // launch's private, randomly named relay directory.
      const parts=size<=MB ? head : head.concat(readPart(file,size-MB,MB).toString("utf8").split("\n").slice(1));
      const matched=parts.some(line=>{
        if(!line.includes(path.basename(spec.relay)))return false;
        const item=parse(line), payload=item?.payload;
        const roots=item?.type==="session_meta"?payload?.runtime_workspace_roots:
          item?.type==="turn_context"?payload?.sandbox_policy?.writable_roots:
          item?.type==="event_msg" && payload?.type==="thread_settings_applied"?payload.thread_settings?.runtime_workspace_roots:null;
        if(Array.isArray(roots) && roots.some(dir=>sameRelay(dir,spec.relay)))return true;
        // A directly opened verification role uses a named permission profile
        // instead of --add-dir. Its unique scratch directory is the binding.
        if(spec.chartsOnly && item?.type==="turn_context") {
          const rules=payload?.permission_profile?.file_system?.entries;
          return Array.isArray(rules) && rules.some(r=>r.access==="write" && sameRelay(r.path?.path,spec.relay));
        }
        return false;
      });
      if(matched)found.set(id,{id,file});
    }
  }
  if(found.size===1)return [...found.values()][0];
}
function locate(spec,dirs=roots()) {
  if(spec.provider==="claude")return claudeSource(spec,dirs.claude);
  if(spec.provider==="agy")return agySource(spec,dirs.agy);
  if(spec.provider==="codex")return codexSource(spec,dirs);
}

// Keep byte offsets, not text lengths. Do not split UTF-8 or treat a partial
// write as a completed turn. Large tool responses are skipped in bounded chunks.
function advance(source,spec,state,final=false) {
  const stat=fs.statSync(source.file);
  if(!stat.isFile())return;
  if(source.ino!==stat.ino || stat.size<source.offset) {
    source.ino=stat.ino;
    source.offset=0;
    source.skip=false;
    source.initialSize=stat.size;
  }
  if(source.offset===stat.size)return;
  const end=stat.size;
  // A long resumed session needs its opening request and the recent tail.
  if(!source.offset && end>12*MB)source.jump=end-8*MB;
  while(source.offset<end) {
    const data=readPart(source.file,source.offset,Math.min(MB,end-source.offset));
    if(!data.length)break;
    let pos=0;
    while(pos<data.length) {
      let nl=data.indexOf(10,pos);
      if(nl<0) {
        if(data.length===MB && pos===0) {source.skip=true;pos=data.length;break;}
        if(!final || source.offset+data.length<end)break;
        nl=data.length;
      }
      if(!source.skip) {
        const row=parse(data.toString("utf8",pos,nl));
        if(row && (spec.provider!=="claude" || (row.sessionId===source.id && sameFolder(row.cwd,spec.cwd))))
          applyEvent(state,spec.provider,row,final?null:spec.charts,source.offset+pos<source.initialSize);
      }
      source.skip=false;
      pos=Math.min(data.length,nl+1);
    }
    if(!pos)break;
    source.offset+=pos;
    if(source.jump && source.offset>=MB) {
      source.offset=source.jump;
      source.jump=null;
      source.skip=true;
    }
  }
}

function save(db,spec,source,state) {
  const note=digest(state);
  if(!note)return;
  // Suppression is local to the current input stream. A notification in the
  // same read as a real request must not prevent that request being saved.
  const {ignore,...work}=state;
  const json=JSON.stringify(work);
  if(json===source.saved)return;
  const updated=Date.now();
  const result=tx(db,()=>{
    let own=ownerContext(db,spec.ns,spec.cwd,spec.self,spec.agent);
    // A picker launch cannot create a competing context before takeover, and
    // an old main cannot write any more once its ticket has moved.
    if(spec.takeover && own?.previous_ticket!==spec.takeover)return "waiting";
    if(spec.bound && (own?.id!==spec.bound.id || own.ticket!==spec.bound.ticket))return "moved";
    if(!own)own=ownerContext(db,spec.ns,spec.cwd,spec.self,spec.agent,true);
    bindSource(db,own.id,spec.provider,source.id);
    db.prepare("INSERT INTO automatic_checkpoints(context_id,provider,conversation,updated,preview,summary,state) "+
      "VALUES(?,?,?,?,?,?,?) ON CONFLICT(context_id) DO UPDATE SET provider=excluded.provider,"+
      "conversation=excluded.conversation,updated=excluded.updated,preview=excluded.preview,summary=excluded.summary,state=excluded.state")
      .run(own.id,spec.provider,source.id,updated,note.preview,note.summary,json);
    db.prepare("UPDATE main_contexts SET updated=? WHERE id=?").run(updated,own.id);
    spec.bound={id:own.id,ticket:own.ticket};
    return "saved";
  });
  if(result==="saved")source.saved=json;
  return result;
}

function isMain(info,spec) {
  return info?.state==="live" && info.address===spec.self.address &&
    info.created_ms===spec.self.created_ms && sameFolder(info.cwd,spec.cwd) &&
    Boolean(info.labels?.["herdr.space"]) && !info.labels["herdr.delegation"] &&
    (!info.labels["herdr.role"] || info.labels["herdr.role"]==="main");
}

function matchesTab(info,spec) {
  if(!spec.chartsOnly)return isMain(info,spec);
  return info?.state==="live" && info.address===spec.self.address && info.created_ms===spec.self.created_ms &&
    sameFolder(info.cwd,spec.cwd) && info.labels?.["herdr.space"] && !info.labels["herdr.delegation"] &&
    (!info.labels["herdr.role"] || info.labels["herdr.role"]===spec.role);
}

function followerIdentity(info,spec) {
  const agent=agentIdentity(info);
  if(agent || info.status?.app)return agent;
  // A non-interactive or idle POSIX CLI may not publish app status. Only
  // accept this launch's exact foreground relay, never an arbitrary Node PID.
  if(process.platform==="win32")return null;
  const {argv,pid,name}=info.foreground || {};
  if(name!=="node" || !Number.isSafeInteger(pid) || pid<=0 || !spec.relay ||
     !Array.isArray(argv) || argv[1]!==require.resolve("./herdr-relay.cjs") || argv[2]!=="main" ||
     !sameFolder(argv[3],spec.cwd) || argv[4]!==spec.relay ||
     path.basename(argv[5] || "")!==spec.provider)return null;
  return spec.provider+":"+pid;
}

function tick(db,spec,dirs,final=false) {
  if(spec.chartsOnly) {
    spec.source ||= locate(spec,dirs);
    if(spec.source)advance(spec.source,spec,null,final);
    return;
  }
  const own=ownerContext(db,spec.ns,spec.cwd,spec.self,spec.agent);
  if(spec.bound && (own?.id!==spec.bound.id || own.ticket!==spec.bound.ticket))return "moved";
  if(spec.takeover && own?.previous_ticket!==spec.takeover)return "waiting";
  if(own)spec.bound={id:own.id,ticket:own.ticket};
  if(!spec.source) {
    const source=locate(spec,dirs);
    if(!source)return "waiting";
    if(own)tx(db,()=>{
      const current=ownerContext(db,spec.ns,spec.cwd,spec.self,spec.agent);
      if(current?.ticket===own.ticket)bindSource(db,own.id,spec.provider,source.id);
    });
    spec.source=source;
    let prior=own && db.prepare("SELECT state FROM automatic_checkpoints WHERE context_id=?").get(own.id);
    // A native resume following a cross-provider takeover has only the new
    // provider's turns on disk. Keep the inherited goal, but never transfer
    // ownership, reports or manual notes without an explicit takeover.
    if(!prior && !spec.takeover)prior=db.prepare(`SELECT a.state FROM automatic_checkpoints a
      JOIN main_contexts c ON c.id=a.context_id WHERE c.ns=? AND c.cwd=? AND a.provider=? AND a.conversation=?
      ORDER BY a.updated DESC LIMIT 1`).get(spec.ns,spec.cwd,spec.provider,source.id);
    spec.state=prior?JSON.parse(prior.state):{};
    source.saved=JSON.stringify(spec.state);
  }
  advance(spec.source,spec,spec.state,final);
  return save(db,spec,spec.source,spec.state);
}

async function follow(spec) {
  const hc=hcClient(spec.hc,spec.ns), dirs=roots();
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const db=spec.chartsOnly?null:openLedger(spec.store);
  if(process.env.HERDR_MERMAID_AUTO!=="0")spec.charts=require("./herdr-charts.cjs").watcher(spec);
  let misses=0, failures=0, checkAt=0, unrecognized=0;
  try {
    for(;;) {
      if(Date.now()>=checkAt) {
        let info;
        try {info=hc(["get",spec.self.address]);misses=0;}
        catch {if(++misses<3){await wait(1000);continue;}}
        if(!matchesTab(info,spec))break;
        // Direct role tabs have per-launch identifiers even behind a sandbox
        // wrapper. Only main checkpoints require an agent process identity.
        if(!spec.chartsOnly) {
          const agent=followerIdentity(info,spec);
          if(!agent && spec.agent && ++unrecognized<4) {await wait(1000);continue;}
          if(!agent || !agent.startsWith(spec.provider+":")) {
            if(spec.agent || Date.now()-spec.started>180000)break;
            await wait(800);
            continue;
          }
          unrecognized=0;
          if(spec.agent && agent!==spec.agent)break;
          spec.agent=agent;
        }
        checkAt=Date.now()+10000;
      }
      try {
        if(tick(db,spec,dirs)==="moved")return;
        if(spec.charts)void spec.charts.flush();
        failures=0;
      } catch {
        // A provider may rotate the file or lock its index during a write.
        if(spec.source && !fs.existsSync(spec.source.file))spec.source=null;
        if(++failures===4) console.error("Herdr 자동 기록 재시도 중");
      }
      await wait(spec.source?2000:3000);
    }
    if(spec.agent)tick(db,spec,dirs,true);
  } finally {
    spec.charts?.close();
    db?.close();
    // Only remove a generated per-launch alias after its CLI has exited.
    // Never remove the stable role definition or user modifications.
    if(spec.aliasHash && generatedAlias.test(spec.alias)) {
      try {
        const file=aliasFile(spec.alias);
        if(aliasHash(file)===spec.aliasHash) {
          fs.unlinkSync(file);
          fs.rmdirSync(path.dirname(file));
        }
      } catch { /* the CLI or user may have removed the alias already */ }
    }
  }
}

function aliasFile(name) {return path.join(os.homedir(),".gemini","config","agents",name,"agent.md");}
function aliasHash(file) {return createHash("sha256").update(fs.readFileSync(file)).digest("hex");}

function start(spec) {
  const address=process.env.HC_TERMINAL_ID;
  if(!address || !spec.hc)return;
  const current=hcClient(spec.hc)(["get",address]);
  const self={address,created_ms:current.created_ms};
  const options={...spec,cwd:directory(spec.cwd),ns:process.env.HC_SESSION || "default",
    self,started:Date.now()};
  if(!Number.isSafeInteger(self.created_ms) || !matchesTab(current,options))return;
  if(spec.alias)options.aliasHash=aliasHash(aliasFile(spec.alias));
  const child=spawn(process.execPath,[__filename,"--follow",JSON.stringify(options)],
    {detached:true,stdio:"ignore",windowsHide:true});
  child.on("error",()=>console.error("Herdr 자동 기록을 시작하지 못했습니다."));
  child.unref();
}

module.exports={start,follow,roots,locate,tick,isMain,followerIdentity,uuid,entries,parse,sameFolder,fileWithin,select,readPart};
if(require.main===module && process.argv[2]==="--follow") {
  follow(JSON.parse(process.argv[3])).catch(()=>{process.exitCode=1;});
}
