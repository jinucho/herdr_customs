// Exercise the native adapter with a temporary directory in place of the WSL share.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),vm=require("node:vm");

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
