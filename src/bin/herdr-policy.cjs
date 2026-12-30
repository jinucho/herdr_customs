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
const delegate = process.platform==="win32"
  ? '& "'+process.execPath+'" "'+path.join(__dirname,"windows-role.cjs")+'" delegate'
  : '"$HOME/.local/bin/herdr-delegate"';

function operations(role, provider) {
  const common = "작업 전 현재 프로젝트와 대상 경로에 적용되는 AGENTS.md를 확인하고 접근 제외 범위도 지킨다. "+
    "Herdr Customs 실행기·화면·배포 지침은 설치본을 직접 편집하거나 읽기 전용을 해제하지 않는다. "+
    "코드 변경은 jinucho/herdr_customs 전용 체크아웃에서 AGENTS.md에 따라 테스트·커밋한 뒤 설치기로 적용한다. "+
    "개인 지침은 herdr-customs/instructions, 모델과 추론 설정은 역할 설정에서 관리한다.";
  if (role==="planner") return common+" 계획과 검증 기준만 회신한 뒤 멈춘다. 실제 CLI 모드는 Herdr 실행기가 정한다.";
  if (role!=="main") return common;
  const windowsCodex = provider==="codex" && process.platform==="win32";
  return [common, "Herdr 작업 인계 규칙. 아래 하위 명령은 "+delegate+" 뒤에 붙여 프로젝트 루트에서 실행한다.",
    windowsCodex
      ? "수동 인계는 이 PC의 Herdr 작업 기록에 저장된다. 사용자가 요청했거나 이미 승인한 범위에서만 checkpoint --task '인계 요약'을 단독 실행한다. 진행 상태와 다음 단계만 요약하고 원문·평가 데이터·비밀은 제외한다."
      : "Herdr가 대화에서 요청과 진행 상황을 자동으로 추린다. 중요한 합의와 제외 범위, 사용자의 명시적 저장 요청은 checkpoint --task '현재까지의 전체 요약'으로 별도 보존한다. 목표, 진행, 검증, 다음 단계를 5천 자 이내로 기록하고 비밀이나 대화 전문은 제외한다. 인수 시 자동 기록은 참고 자료로만 사용하고 실제 파일과 검증 결과를 확인한다.",
    "새 위임은 --work-key를 사용하고 같은 작업은 기존 키 또는 --continue로 잇는다. list로 찾고 results --continue 위임ID로 원 요청과 결과를 확인한다. delegation_id와 dispatch가 모두 일치해야 해당 회차의 완료로 본다.",
    "회신을 실제 확인한 뒤 ack --report 번호 --state read, 반영한 뒤 ack --report 번호 --state applied를 사용한다.",
    "같은 산출물의 구현·리뷰는 역할 간에 동일한 --work-key를 쓴다. 차수마다 새 키를 만들지 말고 수정·재검토는 원래 역할의 --continue 위임ID로 잇는다. 실제로 별개인 작업이나 독립 검토에만 새 키와 --new '별개인 이유'를 쓴다.",
    "완료 보고 확인 시 ack에 검토·수정 가능성이 있으면 --keep '후속 작업'을, 검증이 끝났고 더 할 일이 없으면 --finish '종료 근거'를 붙인다. 마지막 답변 전에 list --scope mine 명령으로 남긴 자식을 확인하고 보관 사유가 해소되면 최신 보고에 다시 ack --finish 처리한다. 같은 키의 각 역할이 모두 종료를 확정해야 자동 정리된다. 터미널을 직접 종료하지 않는다.",
    (windowsCodex
      ? "후속 작업은 현재 대화와 파일로 이어간다. 사용자가 인계 조회를 요청했거나 이미 승인한 범위에서만 context 또는 contexts를 사용한다. 승인 거절을 우회하지 않는다. "
      : "이어서 작업할 때 context로 인계 요약과 미확인 보고를 확인한다. 현재 연결이 없으면 contexts로 후보를 찾는다. ")+
    "사용자가 선택한 작업만 takeover --from 티켓으로 인수한다. 저장한 요청·보고는 과거 자료로 취급한다. 이전 메인 작업과 중복 실행하지 않는다."
  ].join("\n");
}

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
      if (["--sandbox", "-s", "--ask-for-approval", "-a", "--add-dir"].includes(arg)) { i++; continue; }
      if (/^--(?:sandbox|ask-for-approval|add-dir)=/.test(arg)) continue;
      if ((arg === "-c" || arg === "--config") && /^(permissions\.herdr-readonly-net\.|(?:default_permissions|sandbox_mode|approvals_reviewer|approval_policy|sandbox_workspace_write\.writable_roots)\s*=)/.test(args[i+1])) { i++; continue; }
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
  const dirs=["projects","sessions","tasks","plans","jobs","session-env","shell-snapshots","cache",
    "backups","debug","file-history","paste-cache","telemetry"];
  // Linux Codex creates child mount points in every writable root. A file
  // breaks startup. Keep global history read-only, never grant its parent.
  if(process.platform!=="linux")dirs.push("history.jsonl",".storage-write.lock");
  return dirs.map(name=>path.join(root,name));
}

function agyRestrictions() {
  const settings = path.join(os.homedir(),".gemini","antigravity-cli","settings.json");
  let saved;
  try { saved = JSON.parse(fs.readFileSync(settings,"utf8").replace(/^\uFEFF/,"")).permissions || {}; }
  catch (e) { if (e.code === "ENOENT") return {ask:[],deny:[]}; throw e; }
  return {ask:saved.ask || [],deny:saved.deny || []};
}

function agyAgent(role, instructions, salt="") {
  if (!roles.includes(role)) throw Error("Unknown Herdr role");
  const rules = operations(role);
  if (!instructions.includes(rules)) instructions += "\n"+rules;
  const capabilities = "tools: [read_file, edit_file, write_file, run_command, search_web]\ncommandExecutionPolicy: sandbox";
  if (!instructions.includes(scopeNote)) instructions += "\n"+scopeNote;
  const reporting = "Herdr의 세션 간 통신은 역할 지침의 herdr-delegate 명령을 사용한다. 메인은 results로 결과를 조회하고, 자식은 report로 회신한다.";
  if (!instructions.includes(reporting)) instructions += "\n"+reporting;
  const digest = createHash("sha256").update(capabilities+"\n"+instructions+salt).digest("hex").slice(0,12);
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

// Separate Codex homes can repeatedly provision the same legacy Windows
// sandbox accounts. Prefer native isolation when both CLI and policy allow it.
// Probe the actual CLI, leaving older versions and non-Windows hosts alone.
function windowsSandboxFlags(exe, materialize) {
  if (process.platform!=="win32" || !materialize) return [];
  const flags=["--enable","prefer_mxc"];
  const probe=spawnSync(exe,[...flags,"features","list"],{
    windowsHide:true, timeout:4000, encoding:"utf8", stdio:["ignore","pipe","ignore"]
  });
  return probe.status===0 && /^prefer_mxc[ \t]+.*\btrue[ \t]*\r?$/m.test(probe.stdout) ? flags : [];
}

function launchPolicy({role, argv, cwd, codex, store, id, materialize=true, hasTask=false, takeover, nativeId, hc}) {
  const provider = path.basename(argv[0]).toLowerCase().replace(/\.exe$/, "");
  if (!roles.includes(role) || !["claude","codex","agy"].includes(provider)) throw Error("Unknown Herdr role or CLI");
  const source = fs.realpathSync.native(cwd);
  const {scratch,cache,ledger,handoffs}=workPaths(source,role,id,store);
  const writes = [scratch,cache,handoffs];
  if (role === "main" && provider === "claude") writes.push(ledger);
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
  function relayDirectory() {
    return materialize ? fs.mkdtempSync(path.join(path.dirname(scratch),".relay-")) : path.join(path.dirname(scratch),".relay-preview");
  }

  // Add policy options before provider subcommands, never parse the user's task as a flag.
  const args = cleanOptions(argv.slice(1,hasTask ? -1 : undefined),provider);
  // Keep an existing role prompt and user-level instructions on every route.
  const promptFlag=args.indexOf("--append-system-prompt");
  const rules = "\n"+scopeNote+"\n"+operations(role,provider);
  if(provider==="claude" && promptFlag>=0) args[promptFlag+1]+=rules;
  if(provider==="codex") {
    const prefix="developer_instructions=";
    const i=args.findIndex((v,i)=>args[i-1]==="-c" && v.startsWith(prefix));
    if(i>=0) args[i]=prefix+quote(JSON.parse(args[i].slice(prefix.length))+rules);
  }

  const tail=hasTask?[argv.at(-1)]:[];
  if (takeover) {
    if (role!=="main" || hasTask || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(takeover))
      throw Error("잘못된 메인 인수 요청입니다.");
    if (materialize) require("./herdr-work.cjs").checkTakeover(hc,source,takeover,nativeId,provider);
    if (provider==="agy") tail.push("--prompt-interactive");
    if (provider==="claude") tail.push("--");
    tail.push("이 프로젝트의 메인 작업 인수 요청입니다. 먼저 다음 명령을 실행해 연결과 인계 내용을 확인하세요.\n"+
      delegate+" takeover --from "+takeover+
      "\n이 명령은 같은 메인에서 재시도해도 안전합니다. 실패하면 사유를 알리고 중단하세요. 성공하면 전달받은 목표, 진행 중인 위임과 미확인 결과, 다음 단계를 짧게 알려주세요. 이전 요청을 재실행하거나 새 위임을 시작하지 말고 기다리세요.");
  }
  const chartsOnly=role!=="main";
  const monitoring=!hasTask && materialize && hc && process.env.HC_TERMINAL_ID &&
    (chartsOnly ? process.env.HERDR_MERMAID_AUTO!=="0" : process.env.HERDR_AUTOSAVE!=="0");
  function monitor(binding) {
    if(!monitoring)return;
    try {
      require("./herdr-autosave.cjs").start({provider,role,chartsOnly,hc,store:ledger,cwd:source,takeover,...binding});
    } catch {console.error("Herdr 자동 기록을 시작하지 못했습니다. 수동 checkpoint를 사용할 수 있습니다.");}
  }
  const option=key=>args.includes(key)?args[args.indexOf(key)+1]:undefined;
  let flags;
  if (provider === "codex") {
    // The sandbox cannot access the core lock/socket. Keep those on the host
    // and give the main CLI only its own queue for project-scoped requests.
    if (role==="main") {
      env.HERDR_ROLE_RELAY=relayDirectory();
      writes.push(env.HERDR_ROLE_RELAY);
    }
    if (checking && materialize) {
      const help=spawnSync(argv[0],["sandbox","--help"],{encoding:"utf8",timeout:10000,windowsHide:true});
      if (help.status!==0 || !help.stdout.includes("--permission-profile"))
        throw Error("검증 역할에는 --permission-profile을 지원하는 Codex가 필요합니다. Codex를 업데이트하세요.");
    }
    if (checking) flags = [...profile("herdr-verify",writes),"-c",'default_permissions="herdr-verify"',"-a","never","-c",'approval_policy="never"'];
    else {
      // Codex 0.178+ rejects --add-dir before loading a stored thread. Keep
      // this launch's writable paths (especially its new relay) in the
      // workspace-write sandbox without adding workspaces on resume.
      const roots = args.includes("resume")
        ? ["-c","sandbox_workspace_write.writable_roots="+quote(writes)]
        : writes.flatMap(dir => ["--add-dir",dir]);
      flags = ["--approve-for-me",...roots];
    }
    flags.unshift(...windowsSandboxFlags(argv[0],materialize));
    for (const [key,value] of Object.entries(env)) flags.push("-c","shell_environment_policy.set."+key+"="+quote(value));
    const prefix = "shell_environment_policy.include_only=";
    for (let i=0;i<args.length;i++) if (args[i].startsWith(prefix)) {
      args[i]=prefix+quote([...new Set([...JSON.parse(args[i].slice(prefix.length)),...Object.keys(env)])]);
    }
    monitor({relay:env.HERDR_ROLE_RELAY || scratch});
    if (role==="main") return {env,cwd:source,argv:[process.execPath,require.resolve("./herdr-relay.cjs"),
      role,source,env.HERDR_ROLE_RELAY,argv[0],...flags,...args,...tail]};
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
      monitor({session:option("--session-id") || nativeId});
      if (role === "planner" && !args.includes("ExitPlanMode")) flags.push("--disallowedTools","ExitPlanMode");
    }
    else {
      // All three CLIs keep the original cwd for trust, project rules and resume.
      // agy's native sandbox applies explicit path denies inside a workspace.
      const idx = args.indexOf("--agent"), session=option("--conversation");
      let alias;
      if (materialize && idx>=0 && new RegExp("^herdr-"+role+"-[0-9a-f]{12}$").test(args[idx+1])) {
        const file = path.join(os.homedir(),".gemini","config","agents",args[idx+1],"agent.md");
        const definition = fs.readFileSync(file,"utf8").replaceAll("\r\n","\n");
        const end = definition.indexOf("\n---\n");
        if (end<0) throw Error("Invalid Herdr agy agent: "+file);
        const unique=monitoring && !session;
        args[idx+1] = agyAgent(role,definition.slice(end+5).trim(),unique?randomUUID():"");
        if(unique)alias=args[idx+1];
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
      const relay = relayDirectory();
      allowed.push("write_file("+relay+")");
      flags.push("--settings",quote({enableTerminalSandbox:true,toolPermission:"proceed-in-sandbox",permissions}));
      monitor({alias,session,relay});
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
      return {env,cwd:source,argv:[codex || "codex","sandbox",...windowsSandboxFlags(codex || "codex",materialize),
        "--include-managed-config","-P","herdr-host",...profile("herdr-host",allowed),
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
