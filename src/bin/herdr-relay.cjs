// Sandboxed CLI shells cannot open the Herdr control socket. Pass only the
// existing delegation protocol across it. The host selects the terminal, CLI,
// project and role; a request never supplies a command to run on the host.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {randomUUID} = require("node:crypto");
const {spawn, spawnSync} = require("node:child_process");

const maxBytes = 1024 * 1024;
const childRoles = ["planner", "architect", "code", "reviewer"];

function readPacket(file) {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.size > maxBytes) throw Error("Invalid Herdr request file");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.ino !== info.ino || stat.size > maxBytes) throw Error("Invalid Herdr request file");
    const data = Buffer.alloc(stat.size);
    const length = fs.readSync(fd, data, 0, data.length, 0);
    return JSON.parse(data.toString("utf8",0,length));
  } finally { fs.closeSync(fd); }
}

function writePacket(file, value) {
  const data = JSON.stringify(value);
  if (Buffer.byteLength(data) > maxBytes) throw Error("Herdr request exceeds 1 MiB");
  const staging = path.join(path.dirname(file), randomUUID()+".tmp");
  fs.writeFileSync(staging, data, {flag:"wx",mode:0o600});
  fs.renameSync(staging, file);
}

function request(dir, args) {
  const argv = [...args];
  if (argv[0] !== "report") {
    // Read a task file inside the calling sandbox. Its path is never passed to the host.
    for (let i=1; i<argv.length; i+=2) {
      if (argv[i] === "--task-file") {
        argv[i] = "--task";
        argv[i+1] = fs.readFileSync(argv[i+1],"utf8");
      }
      if (argv[i] === "--cwd") argv[i+1] = path.resolve(argv[i+1]);
    }
  }
  const id = randomUUID(), reply = path.join(dir,id+".reply");
  writePacket(path.join(dir,id+".request"),argv);
  const deadline = Date.now()+60000, wait = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now()<deadline) {
    if (fs.existsSync(reply)) {
      const result = readPacket(reply);
      fs.unlinkSync(reply);
      if (result.error) throw Error(result.error);
      return result.value;
    }
    Atomics.wait(wait,0,0,100);
  }
  throw Error("Herdr 응답 시간이 초과되었습니다. 같은 작업 키나 위임 ID로 상태를 확인하세요.");
}

function validate(role, source, args) {
  if (!Array.isArray(args) || !args.every(arg=>typeof arg==="string" && !arg.includes("\0"))) throw Error("Invalid Herdr request");
  const [action,...rest] = args;
  if (role!=="main") {
    if (action!=="report" || !rest.join(" ").trim()) throw Error("이 역할은 현재 위임의 회신만 보낼 수 있습니다.");
    return;
  }
  if (![...childRoles,"list","results","checkpoint","contexts","continuations","context","takeover","ack"].includes(action)) throw Error("Invalid main delegation action");
  if (rest.length%2!==0) throw Error("Invalid delegation options");
  for (let i=0; i<rest.length; i+=2) {
    if (!["--task","--continue","--cwd","--work-key","--from","--report","--state","--keep","--finish","--new","--scope"].includes(rest[i])) throw Error("Invalid delegation option");
    if (rest[i]==="--cwd") {
      const rel = path.relative(source,fs.realpathSync.native(rest[i+1]));
      if (rel===".." || rel.startsWith(".."+path.sep) || path.isAbsolute(rel)) throw Error("다른 프로젝트에는 해당 공간의 메인에서 위임하세요.");
    }
  }
}

function serve(role, source, dir, provider, args) {
  source = fs.realpathSync.native(source);
  const env = {...process.env};
  delete env.HERDR_AGY_RELAY;
  delete env.HERDR_ROLE_RELAY;
  const command = process.platform==="win32"
    ? [process.execPath,path.join(__dirname,"windows-role.cjs"),"delegate"]
    : [path.join(__dirname,"herdr-delegate")];
  const key=path.basename(provider).toLowerCase().replace(/\.exe$/,"")==="codex" ? "HERDR_ROLE_RELAY" : "HERDR_AGY_RELAY";
  const child = spawn(provider,args,{stdio:"inherit",env:{...env,[key]:dir}});
  function drain() {
    for (const file of fs.readdirSync(dir)) {
      if (!/^[a-f\d-]{36}\.request$/.test(file)) continue;
      const input = path.join(dir,file), reply = input.replace(/\.request$/,".reply");
      let response;
      try {
        const argv = readPacket(input);
        validate(role,source,argv);
        const result = spawnSync(command[0],[...command.slice(1),"--relay-stdin"],{
          input:JSON.stringify(argv),cwd:source,env,encoding:"utf8",timeout:50000,maxBuffer:maxBytes,windowsHide:true
        });
        if (result.status!==0) throw Error(result.error?.message || result.stderr.trim() || "Herdr delegation failed");
        response = {value:JSON.parse(result.stdout)};
      } catch (e) { response = {error:e.message}; }
      writePacket(reply,response);
      fs.unlinkSync(input);
    }
  }
  // fs.watch wakes promptly; periodic scanning also covers lost/coalesced events.
  const watcher = fs.watch(dir,drain);
  const timer = setInterval(drain,1000);
  child.on("error",e=>{ console.error(e.message); });
  child.on("close",(code,signal)=>{
    watcher.close();
    clearInterval(timer);
    try { drain(); } finally { fs.rmSync(dir,{recursive:true,force:true}); }
    process.exitCode = code ?? (signal ? 128+(os.constants.signals[signal] || 1) : 1);
  });
}

module.exports = {request};
if (require.main===module) serve(...process.argv.slice(2,6),process.argv.slice(6));
