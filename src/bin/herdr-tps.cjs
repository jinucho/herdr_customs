const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {createHash} = require("node:crypto");
const {DatabaseSync} = require("node:sqlite");

const WEEK = 7 * 86400000;
const home = os.homedir();
const hash = s => createHash("sha256").update(s).digest("hex");
const number = v => Number.isSafeInteger(v) && v >= 0;

function dirs(dir) {
  try { return fs.readdirSync(dir, {withFileTypes:true}); }
  catch (e) { if (e.code === "ENOENT") return []; throw e; }
}

const names = {codex:"Codex",claude:"Claude Code",agy:"agy"};
function sources(ids) {
  const files = [];
  function add(full, provider, agentId) {
    const stat = fs.statSync(full, {throwIfNoEntry:false});
    if (!stat || stat.mtimeMs < Date.now()-WEEK) return;
    if (agentId) {
      // The marker can arrive after the last transcript line. Recheck on each scan.
      try {
        if (JSON.parse(fs.readFileSync(full.slice(0,-6)+".meta.json","utf8")).finished !== true) return;
      } catch (e) { if (e.code === "ENOENT" || e instanceof SyntaxError) return; throw e; }
    }
    files.push({full, provider, agentId, size:stat.size, ino:String(stat.ino), mtime:stat.mtimeMs});
  }
  function visit(dir, depth, provider) {
    for (const item of dirs(dir)) {
      const full = path.join(dir, item.name);
      if (depth > 0 && item.isDirectory()) visit(full, depth - 1, provider);
      if (depth === 0 && item.isFile() && item.name.endsWith(".jsonl")) add(full,provider);
      if (depth === 0 && provider === "Claude Code" && item.isDirectory()) {
        const sub = path.join(full,"subagents");
        for (const child of dirs(sub)) {
          const match = /^agent-([\w-]+)\.jsonl$/.exec(child.name);
          if (match && child.isFile()) add(path.join(sub,child.name),provider,match[1]);
        }
      }
    }
  }
  if (ids.includes("claude")) visit(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home,".claude"),"projects"),1,"Claude Code");
  const current=process.env.CODEX_HOME || path.join(home,".codex");
  const main=path.basename(current)==="herdr-delegated" ? path.dirname(current) : current;
  if (ids.includes("codex")) {
    for(const root of [main,path.join(main,"herdr-delegated")]) visit(path.join(root,"sessions"),3,"Codex");
  }
  return files.sort((a,b)=>b.mtime-a.mtime);
}

function subagent(s,r,agentId) {
  if (!r.isSidechain || r.agentId !== agentId || !r.sessionId ||
      (r.entrypoint && r.entrypoint !== "cli") || !["user","assistant"].includes(r.type)) return;
  const at = Date.parse(r.timestamp);
  if (!Number.isFinite(at)) return;
  s.session = r.sessionId;
  s.first = Math.min(s.first ?? at,at);
  s.last = Math.max(s.last ?? at,at);
  const m = r.message;
  const id = m?.id || r.requestId;
  if (r.type === "assistant" && id && m?.model && m.model !== "<synthetic>" && number(m.usage?.output_tokens)) {
    (s.responses ??= {})[hash(id)] = {count:m.usage.output_tokens,model:m.model};
  }
}

function codex(s,r,save) {
  const p = r.payload || {};
  if (r.type === "session_meta") {
    s.ignore = p.source !== "cli";
    s.session = p.id || p.session_id;
  } else if (r.type === "turn_context") {
    s.model = p.model;
  } else if (r.type === "event_msg") {
    if (p.type === "task_started") {
      s.turn = p.turn_id;
      s.base = s.total ?? null;
      s.measured = false;
    } else if (p.type === "token_count") {
      const total = p.info?.total_token_usage?.output_tokens;
      if (!number(total)) return;
      if (s.turn && s.base == null) {
        const last = p.info.last_token_usage?.output_tokens;
        if (number(last) && total >= last) s.base = total-last;
      }
      if (s.turn && total < (s.total ?? 0)) s.turn = null;
      s.total = total;
      s.measured = true;
    } else if (p.type === "turn_aborted") {
      s.turn = null;
    } else if (p.type === "task_complete" && p.turn_id && p.turn_id === s.turn) {
      if (s.measured && number(s.base) && s.session)
        save(s.session+"/"+s.turn, r.timestamp, s.model, s.total-s.base, p.duration_ms);
      s.turn = null;
    }
  }
}

function claude(s,r,save) {
  if (r.isSidechain || (r.entrypoint && r.entrypoint !== "cli")) return;
  const m = r.message || {};
  if (r.type === "user" && !r.isMeta && !r.toolUseResult &&
      !(Array.isArray(m.content) && m.content.some(x=>x?.type === "tool_result"))) {
    s.responses = {};
    s.started = true;
  } else if (r.type === "assistant" && s.started && r.entrypoint === "cli") {
    const id = m.id || r.requestId;
    const count = m.usage?.output_tokens;
    if (id && number(count) && m.model && m.model !== "<synthetic>") {
      s.responses[hash(id)] = {count, model:m.model};
    }
  } else if (r.type === "system" && r.subtype === "turn_duration") {
    const rows = Object.values(s.responses || {});
    const models = [...new Set(rows.map(v=>v.model))];
    if (rows.length && r.sessionId && r.uuid)
      save(r.sessionId+"/"+r.uuid, r.timestamp, models.join(" + "), rows.reduce((a,v)=>a+v.count,0), r.durationMs);
    s.responses = {};
    s.started = false;
  }
}

// Advance only over complete lines. Appending the second half of a line on a
// later run must produce the same records as reading the whole file once.
async function consume(file, start, limit, state, save) {
  const input = fs.createReadStream(file.full, {start,end:file.size-1});
  let fragments = [], length = 0, offset = start;
  const parse = file.agentId ? (s,r)=>subagent(s,r,file.agentId) : file.provider === "Codex" ? codex : claude;
  for await (const buf of input) {
    let from = 0;
    for (;;) {
      const nl = buf.indexOf(10,from);
      if (nl < 0) break;
      const tail = buf.subarray(from,nl);
      const bytes = length ? Buffer.concat([...fragments,tail],length+tail.length) : tail;
      let r;
      try { r = JSON.parse(bytes); } catch {}
      if (r && typeof r === "object") parse(state,r,save);
      offset += bytes.length+1;
      fragments = []; length = 0; from = nl+1;
      if (state.ignore) return file.size;
      if (offset-start >= limit) return offset;
    }
    if (from < buf.length) { fragments.push(buf.subarray(from)); length += buf.length-from; }
  }
  return offset;
}

async function report() {
  const args=process.argv.slice(2);
  const ids=args.length===0 ? Object.keys(names) : args[0]==="--only" && args.length===2 ? args[1].split(",") : [];
  if (!ids.length || ids.some(id=>!Object.hasOwn(names,id))) throw Error("Expected --only codex,claude,agy");
  const root = process.platform === "win32" ? path.join(process.env.LOCALAPPDATA,"Herdr","tps") : path.join(home,".local/share/herdr/tps");
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const db = new DatabaseSync(path.join(root,"turns.sqlite3"));
  db.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS checkpoints(file TEXT PRIMARY KEY, ino TEXT, pos INTEGER, state TEXT);
    CREATE TABLE IF NOT EXISTS turns(id TEXT PRIMARY KEY, provider TEXT, ended INTEGER, model TEXT, tokens INTEGER, ms INTEGER);
    CREATE INDEX IF NOT EXISTS turns_time ON turns(ended);`);
  let backlog = false;
  try {
    const insert = db.prepare("INSERT OR IGNORE INTO turns VALUES(?,?,?,?,?,?)");
    const saveSub = db.prepare(`INSERT INTO turns VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      ended=excluded.ended,model=excluded.model,tokens=excluded.tokens,ms=excluded.ms`);
    const checkpoint = db.prepare("INSERT OR REPLACE INTO checkpoints VALUES(?,?,?,?)");
    const get = db.prepare("SELECT * FROM checkpoints WHERE file=?");
    let budget = 64*1024*1024;
    for (const file of sources(ids)) {
      const key = hash(file.full);
      if (budget <= 0) { backlog = true; break; }
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = get.get(key);
        const valid = row && row.ino===file.ino && row.pos<=file.size;
        const start = valid ? row.pos : 0;
        const state = valid ? JSON.parse(row.state) : {};
        if (start < file.size && !state.ignore) {
          const save = (id, timestamp, model, tokens, ms) => {
            const end = Date.parse(timestamp);
            if (Number.isFinite(end) && end >= Date.now()-WEEK && number(tokens) && tokens>0 && number(ms) && ms>0)
              insert.run(hash(file.provider+id),file.provider,end,model || "모델 미상",tokens,ms);
          };
          const pos = await consume(file,start,Math.min(budget,16*1024*1024),state,save);
          if (file.agentId && pos === file.size && state.last > state.first) {
            const responses = Object.values(state.responses || {});
            const tokens = responses.reduce((sum,r)=>sum+r.count,0);
            if (tokens && state.last >= Date.now()-WEEK)
              saveSub.run("sub:"+hash(state.session+"/"+file.agentId),file.provider,state.last,
                [...new Set(responses.map(r=>r.model))].join(" + "),tokens,state.last-state.first);
          }
          if (!state.ignore) budget -= pos-start;
          if (pos < file.size-1) backlog = true;
          checkpoint.run(key,file.ino,pos,JSON.stringify(state));
        }
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); if (e.code !== "ENOENT") throw e; }
    }
    const since = Date.now()-WEEK;
    if (ids.includes("agy")) require("./agy-tps.cjs").collectAgy(db,home,since);
    return {...statistics(db,since,ids.map(id=>names[id])),backlog};
  } finally { db.close(); }
}
if (require.main === module) report().then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e.message);process.exitCode=1;});
function statistics(db,since,providers=Object.values(names)) {
  const where = `ended>=? AND provider IN (${providers.map(()=>"?").join(",")})`;
  // Limit after grouping. A less frequently used model can be absent from
  // the last 100 turns of its CLI while still having a full week of data.
  const rows=db.prepare(`SELECT provider,ended,model,tokens,ms,subagent,position FROM (
    SELECT provider,ended,model,tokens,ms,id LIKE 'sub:%' AS subagent,
      ROW_NUMBER() OVER (PARTITION BY provider ORDER BY ended DESC,id) AS position,
      ROW_NUMBER() OVER (PARTITION BY provider,model ORDER BY ended DESC,id) AS model_position
    FROM turns WHERE ${where}) WHERE model_position<=100 ORDER BY ended DESC`).all(since,...providers);
  const totals=db.prepare(`SELECT provider,model,COUNT(*) AS n,SUM(tokens) AS tokens,SUM(ms) AS ms
    FROM turns WHERE ${where} GROUP BY provider,model ORDER BY provider,MAX(ended) DESC`).all(since,...providers);
  return {rows,totals};
}
module.exports = {codex,claude,consume,statistics};
