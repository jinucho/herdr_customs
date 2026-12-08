// Resolve permissions on the machine that will run the CLI. Stored delegation
// specs contain historical CLI flags; they are not authoritative for a new run.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {createHash, randomUUID} = require("node:crypto");
const {spawnSync} = require("node:child_process");

const roles = ["main", "code", "planner", "architect", "reviewer"];
const quote = JSON.stringify;
const scopeNote = "검산·테스트에는 HERDR_SCRATCH_DIR에 필요한 입력만 복사해 사용한다. 강제 푸시, 대량 삭제, 시스템 설정 변경은 사용자가 해당 범위를 승인했을 때만 실행한다.";

function profile(name, writes) {
  const table = [...new Set(writes)].map(p => quote(p) + '="write"').join(",");
  return ["-c", 'permissions.' + name + '.extends=":read-only"',
    "-c", "permissions." + name + ".filesystem={" + table + "}",
    "-c", "permissions." + name + ".network.enabled=true"];
}

function cleanOptions(args, provider) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (provider === "codex") {
      if (["--approve-for-me", "--full-auto", "--yolo", "--dangerously-bypass-approvals-and-sandbox"].includes(arg)) continue;
      if (["--sandbox", "-s", "--ask-for-approval", "-a"].includes(arg)) { i++; continue; }
      if (/^--(?:sandbox|ask-for-approval)=/.test(arg)) continue;
      if ((arg === "-c" || arg === "--config") && /^(permissions\.herdr-readonly-net\.|(?:default_permissions|sandbox_mode|approvals_reviewer|approval_policy)\s*=)/.test(args[i+1])) { i++; continue; }
    } else {
      if (arg === "--dangerously-skip-permissions") continue;
      const mode = provider === "agy" ? "--mode" : "--permission-mode";
      if (arg === mode) { i++; continue; }
      if (arg.startsWith(mode+"=")) continue;
    }
    out.push(arg);
  }
  return out;
}

function within(parent, child) {
  const rel = path.relative(parent,child);
  return rel === "" || (rel !== ".." && !rel.startsWith(".."+path.sep) && !path.isAbsolute(rel));
}

function claudeState() {
  const root = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(),".claude"));
  return ["projects","sessions","tasks","plans","jobs","session-env","shell-snapshots","cache",
    "backups","debug","file-history","paste-cache","telemetry","history.jsonl",".storage-write.lock"]
    .map(name=>path.join(root,name));
}

function agyRestrictions() {
  const settings = path.join(os.homedir(),".gemini","antigravity-cli","settings.json");
  let saved;
  try { saved = JSON.parse(fs.readFileSync(settings,"utf8").replace(/^\uFEFF/,"")).permissions || {}; }
  catch (e) { if (e.code === "ENOENT") return {ask:[],deny:[]}; throw e; }
  return {ask:saved.ask || [],deny:saved.deny || []};
}

function agyAgent(role, instructions) {
  if (!roles.includes(role)) throw Error("Unknown Herdr role");
  const capabilities = "tools: [read_file, edit_file, write_file, run_command, search_web]\ncommandExecutionPolicy: sandbox";
  if (!instructions.includes(scopeNote)) instructions += "\n"+scopeNote;
  const reporting = "Herdr의 세션 간 통신은 역할 지침의 herdr-delegate 명령을 사용한다. 메인은 results로 결과를 조회하고, 자식은 report로 회신한다.";
  if (!instructions.includes(reporting)) instructions += "\n"+reporting;
  const digest = createHash("sha256").update(capabilities+"\n"+instructions).digest("hex").slice(0,12);
  const name = "herdr-"+role+"-"+digest;
  const dir = path.join(os.homedir(),".gemini","config","agents",name);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const target = path.join(dir,"agent.md");
  const body = "---\nname: "+name+"\ndescription: Herdr "+role+" role\n"+capabilities+"\n---\n"+instructions+"\n";
  if (!fs.existsSync(target) || fs.readFileSync(target,"utf8")!==body) {
    const stage = target+"."+randomUUID();
    fs.writeFileSync(stage,body,{flag:"wx",mode:0o600});
    fs.renameSync(stage,target);
  }
  return name;
}

function workPaths(source,role,id,store) {
  const base = store ? path.dirname(store) : process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA,"Herdr") : path.join(os.homedir(),".local/share/herdr");
  const key = createHash("sha256").update(process.platform === "win32" ? source.toLowerCase() : source).digest("hex").slice(0,20);
  const project = path.join(base,"role-work",key);
  return {scratch:path.join(project,role,id || randomUUID()),cache:path.join(project,"cache",role),
    ledger:store || path.join(base,"delegations"),handoffs:path.join(base,"handoffs")};
}

function launchPolicy({role, argv, cwd, codex, store, id, materialize=true, hasTask=false}) {
  const provider = path.basename(argv[0]).toLowerCase().replace(/\.exe$/, "");
  if (!roles.includes(role) || !["claude","codex","agy"].includes(provider)) throw Error("Unknown Herdr role or CLI");
  const source = fs.realpathSync.native(cwd);
  const {scratch,cache,ledger,handoffs}=workPaths(source,role,id,store);
  const writes = [scratch,cache,handoffs];
  if (role === "main" && provider !== "agy") writes.push(ledger);
  const checking = !["main","code"].includes(role);
  const env = {HERDR_SOURCE_DIR:source, HERDR_SCRATCH_DIR:scratch, UV_CACHE_DIR:path.join(cache,"uv"), PIP_CACHE_DIR:path.join(cache,"pip"),
    npm_config_cache:path.join(cache,"npm"), TMPDIR:scratch, TEMP:scratch, TMP:scratch};
  if (provider === "claude") env.CLAUDE_CODE_TMPDIR=scratch;
  function guard(dir) {
    // Resolve existing ancestors too: a symlink in the state tree must never
    // turn a cache grant into a write grant on the source checkout.
    let ancestor=dir;
    while (!fs.existsSync(ancestor)) ancestor=path.dirname(ancestor);
    const resolved=path.resolve(fs.realpathSync.native(ancestor),path.relative(ancestor,dir));
    // A space can open at the user's home (especially a new WSL tab). Its
    // ordinary Herdr and CLI state are explicit exceptions within that root.
    const home = os.homedir();
    const homeProject = path.relative(source,fs.realpathSync.native(home)) === "";
    const expected = path.resolve(source,path.relative(home,dir));
    if (within(resolved,source) || (within(source,resolved) && !(homeProject && path.relative(expected,resolved)==="")))
      throw Error("Verification state overlaps the project: "+dir);
  }
  if (checking) writes.forEach(guard);
  if (materialize) for (const dir of writes) fs.mkdirSync(dir,{recursive:true,mode:0o700});

  // Add policy options before provider subcommands, never parse the user's task as a flag.
  const args = cleanOptions(argv.slice(1,hasTask ? -1 : undefined),provider);
  // Keep an existing role prompt and user-level instructions on every route.
  const promptFlag=args.indexOf("--append-system-prompt");
  if(provider==="claude" && promptFlag>=0) args[promptFlag+1]+="\n"+scopeNote;
  if(provider==="codex") {
    const prefix="developer_instructions=";
    const i=args.findIndex((v,i)=>args[i-1]==="-c" && v.startsWith(prefix));
    if(i>=0) args[i]=prefix+quote(JSON.parse(args[i].slice(prefix.length))+"\n"+scopeNote);
  }

  const tail=hasTask?[argv.at(-1)]:[];
  let flags;
  if (provider === "codex") {
    if (checking && materialize) {
      const help=spawnSync(argv[0],["sandbox","--help"],{encoding:"utf8",timeout:10000,windowsHide:true});
      if (help.status!==0 || !help.stdout.includes("--permission-profile"))
        throw Error("검증 역할에는 --permission-profile을 지원하는 Codex가 필요합니다. Codex를 업데이트하세요.");
    }
    if (checking) flags = [...profile("herdr-verify",writes),"-c",'default_permissions="herdr-verify"',"-a","never","-c",'approval_policy="never"'];
    else flags = ["--approve-for-me","-c",'approvals_reviewer="auto_review"',...writes.flatMap(dir => ["--add-dir",dir])];
    for (const [key,value] of Object.entries(env)) flags.push("-c","shell_environment_policy.set."+key+"="+quote(value));
    const prefix = "shell_environment_policy.include_only=";
    for (let i=0;i<args.length;i++) if (args[i].startsWith(prefix)) {
      args[i]=prefix+quote([...new Set([...JSON.parse(args[i].slice(prefix.length)),...Object.keys(env)])]);
    }
  } else {
    // Claude plan mode also stops for the MCP tool that reports completion.
    // The host sandbox already enforces a planner's read-only source access.
    const mode = provider === "agy" && checking ? (role === "planner" ? "plan" : "accept-edits") : "auto";
    flags = [provider === "agy" ? "--mode" : "--permission-mode",mode];
    if (provider === "claude") {
      // --add-dir would load project-level instructions from writable scratch
      // and ask the operator to trust every new delegation directory. Grant
      // file-tool access to those paths without making them Claude workspaces.
      const fileRules = writes.flatMap(dir => {
        const absolute = dir.replaceAll(path.sep,"/").replace(/^([A-Za-z]):\//,"/$1/");
        return ["Read","Edit"].map(tool => tool+"(/"+absolute+"/**)");
      });
      flags.push("--settings",quote({permissions:{allow:fileRules}}));
      if (role === "planner" && !args.includes("ExitPlanMode")) flags.push("--disallowedTools","ExitPlanMode");
    }
    else {
      // All three CLIs keep the original cwd for trust, project rules and resume.
      // agy's native sandbox applies explicit path denies inside a workspace.
      const idx = args.indexOf("--agent");
      if (materialize && idx>=0 && new RegExp("^herdr-"+role+"-[0-9a-f]{12}$").test(args[idx+1])) {
        const file = path.join(os.homedir(),".gemini","config","agents",args[idx+1],"agent.md");
        const definition = fs.readFileSync(file,"utf8").replaceAll("\r\n","\n");
        const end = definition.indexOf("\n---\n");
        if (end<0) throw Error("Invalid Herdr agy agent: "+file);
        args[idx+1] = agyAgent(role,definition.slice(end+5).trim());
      }
      const allowed = writes.map(dir => "write_file("+dir+")");
      const permissions = {...agyRestrictions(),allow:allowed};
      if (checking) {
        if (process.platform === "win32" && Number(os.release().split(".")[2]) < 26100)
          throw Error("agy 검증 역할에는 Windows 11 24H2 이상의 터미널 샌드박스가 필요합니다. WSL Ubuntu 공간에서도 사용할 수 있습니다.");
        allowed.push("read_file("+source+")");
        permissions.deny.push("write_file("+source+")");
      } else {
        allowed.push("write_file("+source+")");
      }
      const relay = materialize ? fs.mkdtempSync(path.join(path.dirname(scratch),".relay-")) : path.join(path.dirname(scratch),".relay-preview");
      allowed.push("write_file("+relay+")");
      flags.push("--settings",quote({enableTerminalSandbox:true,toolPermission:"proceed-in-sandbox",permissions}));
      return {env,cwd:source,argv:[process.execPath,require.resolve("./herdr-relay.cjs"),role,source,relay,argv[0],...flags,...args,...tail]};
    }
    if (checking) {
      // Keep the source cwd for session history and project instructions. The
      // outer filesystem policy also covers native file tools and shell children.
      const allowed = [...writes, ...claudeState(), ledger];
      allowed.forEach(guard);
      // Windows Codex forwards the sandbox process through pipes. Give the
      // interactive provider a console inside that boundary.
      const consoleHost = process.platform === "win32" ?
        [path.join(process.env.SystemRoot,"System32/conhost.exe"),"--headless","--"] : [];
      return {env,cwd:source,argv:[codex || "codex","sandbox","--include-managed-config","-P","herdr-host",...profile("herdr-host",allowed),
        "--",...consoleHost,argv[0],...flags,...args,...tail]};
    }
  }
  return {env,cwd:source,argv:[argv[0],...flags,...args,...tail]};
}

module.exports={launchPolicy,scopeNote,agyAgent};
if(require.main===module){
  if(process.argv[2]==="--agy-agent"){
    process.stdout.write(agyAgent(process.argv[3],fs.readFileSync(0,"utf8")));
  }else if(process.argv[2]==="--env"){
    const [vars,exe,...args]=process.argv.slice(3);
    const r=spawnSync(exe,args,{env:{...process.env,...JSON.parse(vars)},stdio:"inherit"});
    if(r.error) throw r.error;
    process.exitCode=r.status ?? 1;
  }else process.stdout.write(JSON.stringify(launchPolicy(JSON.parse(fs.readFileSync(0,"utf8")))));
}
