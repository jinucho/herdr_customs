// Windows adapter for local templates or templates shared with Ubuntu.
const fs = require("node:fs");
const path = require("node:path");
const {randomUUID} = require("node:crypto");
const {execFileSync, spawnSync} = require("node:child_process");
const roles = ["main","code","planner","architect","reviewer"];
const hc = "@HC@";
const templates = "@TEMPLATES@";
const delegateCommand = '"'+process.execPath+'" "'+__filename+'" delegate';

function findAgy() {
  const home=require("node:os").homedir();
  const cli=[path.join(home,".local","bin"),...(process.env.PATH||"").split(path.delimiter).filter(p=>path.isAbsolute(p))]
    .map(p=>path.join(p,"agy.exe")).find(p=>fs.existsSync(p));
  if(!cli) throw Error("Windows용 agy 실행 파일을 찾을 수 없습니다.");
  return cli;
}

// Only omit redundant pins for a fresh main with unambiguous user defaults.
// Project overrides, profiles and unreadable configuration keep explicit flags.
function codexMainDefaults() {
  const home=process.env.CODEX_HOME || path.join(require("node:os").homedir(),".codex");
  const config=path.resolve(home,"config.toml");
  try {
    if(!fs.existsSync(config))return {};
    for(let dir=process.cwd();;dir=path.dirname(dir)) {
      const local=path.join(dir,".codex","config.toml");
      if(path.relative(config,local) && fs.existsSync(local))return {};
      if(path.dirname(dir)===dir)break;
    }
    const read=[
      "import json, sys, tomllib",
      "with open(sys.argv[1], 'rb') as f: cfg = tomllib.load(f)",
      "print(json.dumps({} if cfg.get('profile') else {k:cfg.get(k) for k in ('model','model_reasoning_effort')}))"
    ].join("\n");
    return JSON.parse(execFileSync("@PYTHON@",["-I","-B","-c",read,config],{
      encoding:"utf8",windowsHide:true,timeout:3000,stdio:["ignore","pipe","ignore"]
    })) || {};
  } catch {return {};}
}

function prepare(role, task, resume = null, selection = null, conversation = null, takeover = null) {
  if (!roles.includes(role)) throw Error("Unknown role");
  if (resume && (role !== "main" || task || !["claude","codex","agy"].includes(resume))) throw Error("Invalid main resume request");
  const raw = fs.readFileSync(path.join(templates,role+".md"),"utf8").replace(/\r\n/g,"\n");
  const split = raw.indexOf("\n---\n");
  if (split<0) throw Error("Invalid role template");
  let header = raw.slice(0,split);
  if (selection) {
    if (role!=="main" || task || resume) throw Error("임시 모델은 새 메인에서 선택하세요.");
    const [exe,...args]="@DISTRO@"
      ? ["wsl.exe","-d","@DISTRO@","--exec","@BIN@/herdr-role-models"]
      : ["@PYTHON@","-B","-X","utf8",path.join(__dirname,"herdr-role-models")];
    const command=execFileSync(exe,[...args,"preview","--model",selection.model,"--effort",selection.effort],
      {encoding:"utf8",windowsHide:true,timeout:25000}).trim();
    if (!command.startsWith("command:") || command.includes("\n")) throw Error("임시 모델 설정을 읽을 수 없습니다.");
    header=header.split("\n").map(line=>line.startsWith("command:")?command:line).join("\n");
  }
  if ((resume==="agy" || conversation) && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(conversation || "")) throw Error("이어갈 대화를 선택하세요.");
  const model = header.match(/^command:.*? --model ([a-z0-9.-]+)(?: |$)/m)?.[1];
  if (!model) throw Error("Missing role model");
  const pieces = [raw.slice(split+5).trim()];
  for (const name of ["common",role]) {
    const file = path.join(templates,"..","..","herdr-customs","instructions",name+".md");
    try {
      const note = fs.readFileSync(file,"utf8").replace(/\r\n/g,"\n").trim();
      if (note) pieces.push("## 사용자 추가 지침 ("+name+")\n"+note);
    } catch (e) {
      if (e.code!=="ENOENT") throw e;
    }
  }
  let prompt = pieces.join("\n\n")
    .replaceAll("WSL의 ","Windows PowerShell에서 ")
    .replaceAll('"$HOME/.local/bin/herdr-mermaid"', '& "@PYTHON@" -B -X utf8 "@APP_HOME@\\herdr-mermaid.py"')
    .replaceAll('"$HOME/.local/bin/herdr-delegate"', "& "+delegateCommand)
    .replaceAll('"@BIN@/herdr-delegate"', "& "+delegateCommand)
    .replaceAll("@BIN@/herdr-delegate", "& "+delegateCommand);
  if (takeover) prompt += "\n선택된 Herdr 작업을 인수하고 인계 상태를 확인한다.";
  else if (resume) prompt += "\n이 대화를 Herdr 메인으로 이어간다. 새 위임은 현재 터미널에서 시작하고 이전 대화의 터미널 주소는 재사용 전에 확인한다.";
  else if (!task) prompt += "\n역할 세션이 열렸습니다. 사용자가 작업을 입력할 때까지 기다리세요.";
  if(role==="main") prompt += "\n자식이 결과 문서 경로를 회신하면 해당 파일을 원본으로 삼는다. 검토에 필요한 부분을 읽고 그대로 채택할 때는 파일 복사로 반영한다. 전문을 다시 생성하지 않는다.";
  if(role!=="main" && task) prompt += "\n문서 자체가 산출물인 경우 herdr_document의 save_document로 최종 문서를 저장한다. 경로는 Herdr가 부모에게 전달한다. 문서 없는 완료·차단은 report_status를 사용한다. pending이면 보고는 보관됐으며 메인이 results로 회수할 수 있다.";
  let argv;
  const provider = takeover || resume || (model.startsWith("gemini-") ? "agy" : model.startsWith("claude-") ? "claude" : model.startsWith("gpt-") ? "codex" : null);
  const defaults=provider==="codex" && role==="main" && !resume && !takeover && !selection ? codexMainDefaults() : {};
  if (provider === "claude") {
    const cli = "@CLAUDE@";
    argv = [cli,"--append-system-prompt",prompt];
    if (resume) {
      const help = execFileSync(cli,["--help"],{encoding:"utf8",windowsHide:true,timeout:15000});
      if(help.includes("--system-prompt-snapshot")) argv.push("--system-prompt-snapshot","off");
      argv.push("--resume");
      if(conversation)argv.push(conversation);
    } else {
      if (!takeover) argv.push("--model",model);
      argv.push("--name","herdr-"+role,"--session-id",randomUUID());
    }
  } else if (provider === "codex") {
    const cli = "@CODEX@";
    const sandbox = header.match(/ --sandbox (read-only|workspace-write)\b/)?.[1];
    if (!resume && !takeover && !sandbox) throw Error("Missing role sandbox");
    argv = resume ? [cli,"resume","--no-daemon"] : takeover ? [cli,"--no-daemon"] : [cli,"--no-daemon",
      ...(model===defaults.model ? [] : ["--model",model]),"--sandbox",sandbox,"--ask-for-approval","on-request"];
    argv.push("-c","developer_instructions="+JSON.stringify(prompt));
    if(resume && conversation)argv.push(conversation);
  } else if(provider==="agy"){
    const cli=findAgy();
    if(task) prompt=prompt.replace(/문서 자체가 산출물인 경우 herdr_document[^\n]+/g,"문서 산출물은 agy 아티팩트에 저장하고 실제 경로를 메인에 보고한다.");
    const name=require("./herdr-policy.cjs").agyAgent(role,prompt);
    argv=resume ? [cli,"--conversation",conversation,"--agent",name] : [cli,...(takeover?[]:["--model",model]),"--agent",name];
    if(!resume && header.includes("--mode plan")) argv.push("--mode","plan");
    if(task) argv.push("--prompt-interactive");
  } else throw Error("Unknown role provider");
  if (!resume && !takeover) {
    const command = header.split("\n").find(line=>line.startsWith("command:")) || "";
    const effort = provider === "codex"
      ? command.match(/\bmodel_reasoning_effort=["']?([a-z]+)\b/)?.[1]
      : command.match(/ --effort(?:=| )([a-z]+)\b/)?.[1];
    if (effort && effort!==defaults.model_reasoning_effort) argv.push(...(provider === "codex"
      ? ["-c", "model_reasoning_effort="+JSON.stringify(effort)] : ["--effort",effort]));
  }
  fs.accessSync(argv[0]);
  if(task && role!=="main" && provider!=="agy") {
    const server={command:process.execPath,args:[path.join(__dirname,"herdr-document.cjs")]};
    if(model.startsWith("claude-")) argv.splice(1,0,"--mcp-config",JSON.stringify({mcpServers:{herdr_document:server}}));
    else for(const [key,value] of Object.entries(server)) argv.push("-c","mcp_servers.herdr_document."+key+"="+JSON.stringify(value));
  }
  if(task) argv.push(task);
  return argv;
}

function delegate(args) {
  return require("./herdr-work.cjs").run(args,{hc,prepare,codex:"@CODEX@"});
}
try {
  const [action,...args]=process.argv.slice(2);
  if(action==="open" || action==="check") {
    const [role,flag,value,next,last,from,ticket] = args;
    const fresh=args.length===1;
    const override=args.length===5 && flag==="--model" && next==="--effort";
    const exact=flag==="--resume" && next==="--conversation" &&
      (args.length===5 || args.length===7 && from==="--from" && Boolean(ticket));
    const resume=exact || flag==="--resume" && args.length===3 && ["claude","codex"].includes(value);
    const takeover=role==="main" && args.length===5 && flag==="--takeover" && ["claude","codex","agy"].includes(value) && next==="--from";
    if (!fresh && !override && !resume && !takeover) throw Error("Invalid role arguments");
    const raw=prepare(role,null,resume?value:null,override?{model:value,effort:last}:null,resume?last:null,takeover?value:null);
    const launch=require("./herdr-policy.cjs").launchPolicy({role,argv:raw,cwd:process.cwd(),codex:"@CODEX@",hc,
      takeover:takeover?last:ticket,nativeId:exact && ticket?last:null,materialize:action!=="check"});
    const [exe,...argv]=launch.argv;
    if(action==="check") {console.log("ok"); return;}
    const result=spawnSync(exe,argv,{stdio:"inherit",cwd:launch.cwd,env:{...process.env,...launch.env}});
    if(result.error) throw result.error;
    process.exitCode=result.status ?? 1;
  }
  else if(action==="agy-login" && !args.length) {
    if(!process.stdin.isTTY)throw Error("agy 로그인은 터미널에서 실행하세요.");
    const r=spawnSync(findAgy(),["login"],{stdio:"inherit"});
    if(r.error)throw r.error;
    process.exitCode=r.status ?? 1;
  }
  else if(action==="agy-list") {
    const r=spawnSync("@PYTHON@",["-B","-X","utf8",path.join(__dirname,"herdr_agy.py"),"history"],
      {encoding:"utf8",windowsHide:true,timeout:17000,stdio:["ignore","pipe","pipe"]});
    if(r.status!==0)throw Error(r.stderr?.trim() || "agy 대화 목록을 읽을 수 없습니다.");
    process.stdout.write(r.stdout);
  }
  else if(action==="delegate") console.log(JSON.stringify(delegate(args)));
  else throw Error("Expected prepare or delegate");
} catch(e) {console.error(e.message.split("\n")[0]);process.exitCode=1;}
