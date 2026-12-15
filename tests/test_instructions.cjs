// Exercise the native adapter with a temporary directory in place of the WSL share.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),vm=require("node:vm");

test("Windows Codex omits only verified defaults for a fresh main",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"Herdr codex "));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const config=path.join(root,"settings"),cwd=path.join(root,"project");
  fs.mkdirSync(config);fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(config,"config.toml"),'model="gpt-test"\nmodel_reasoning_effort="high"\n');
  for (const role of ["main","code"])fs.writeFileSync(path.join(root,role+".md"),
    '---\ncommand: codex --model gpt-test --sandbox workspace-write -c model_reasoning_effort="high"\n---\nnotes');
  const src=fs.readFileSync(path.join(__dirname,"../src/bin/windows-role.cjs"),"utf8")
    .split("function delegate(")[0].replace('"@TEMPLATES@"',JSON.stringify(root))
    .replaceAll('"@CODEX@"',JSON.stringify(process.execPath));
  const prepare=vm.runInNewContext(src+"\nprepare",{__dirname,__filename,require,
    process:{execPath:process.execPath,env:{CODEX_HOME:config},cwd:()=>cwd}});
  const python=process.platform==="win32"?"python":"python3";
  const launch=vm.runInNewContext(src.replaceAll("@PYTHON@",python)+"\nprepare",{__dirname,__filename,require,
    process:{execPath:process.execPath,env:{CODEX_HOME:config},cwd:()=>cwd}});
  assert.ok(!launch("main").includes("--model"));
  assert.ok(!launch("main").includes('model_reasoning_effort="high"'));
  assert.ok(launch("code").includes("--model"));
  assert.ok(prepare("main").includes("--model"),"no interpreter means explicit options");
  fs.writeFileSync(path.join(config,"config.toml"),'model="gpt-test"\nprofile="other"');
  assert.ok(launch("main").includes("--model"));
  fs.writeFileSync(path.join(config,"config.toml"),'model="gpt-test"');
  fs.mkdirSync(path.join(cwd,".codex"));
  fs.writeFileSync(path.join(cwd,".codex","config.toml"),'model="different"');
  assert.ok(launch("main").includes("--model"));
});

test("Windows uses common and role notes from Ubuntu on delegation, resume and takeover",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"Herdr 추가 지침 "));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const templates=path.join(root,"herdr-core/templates");
  const notes=path.join(root,"herdr-customs/instructions");
  fs.mkdirSync(templates,{recursive:true});
  fs.mkdirSync(notes,{recursive:true});
  fs.writeFileSync(path.join(notes,"common.md"),"공통 지침");
  for(const role of ["main","code"]) {
    fs.writeFileSync(path.join(templates,role+".md"),"---\ncommand: claude --model claude-test\n---\n공통 본문");
    fs.writeFileSync(path.join(notes,role+".md"),role+" 개인 지침");
  }
  const source=fs.readFileSync(path.join(__dirname,"../src/bin/windows-role.cjs"),"utf8")
    .split("function delegate(")[0].replace('"@TEMPLATES@"',JSON.stringify(templates))
    .replaceAll('"@CLAUDE@"',JSON.stringify(process.execPath))
    .replaceAll('"@CODEX@"',JSON.stringify(process.execPath));
  let agyPrompt;
  const prepare=vm.runInNewContext(source+'\nfindAgy=()=>process.execPath;prepare',{
    __dirname, __filename, process, require:key=>{
      if(key==="./herdr-policy.cjs") return {agyAgent:(_,p)=>{agyPrompt=p;return "agent";}};
      if(key==="node:child_process") return {execFileSync:()=>""};
      return require(key);
    }});
  for(const args of [["code","task"],["main",null],...["claude","codex","agy"].flatMap(provider=>[
    ["main",null,provider,null,"00000000-0000-4000-8000-000000000000"],
    ["main",null,null,null,null,provider]])]) {
    agyPrompt=null;
    const argv=prepare(...args);
    const text=agyPrompt || argv.join(" ");
    for(const part of ["공통 본문","공통 지침",args[0]+" 개인 지침"]) assert.equal(text.split(part).length,2);
    assert.ok(!text.includes((args[0]==="main"?"code":"main")+" 개인 지침"));
  }
  fs.unlinkSync(path.join(notes,"code.md"));
  assert.ok(!prepare("code","next").join(" ").includes("code 개인 지침"));
});
