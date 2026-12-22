const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm"), fs = require("node:fs"), path = require("node:path");
const script='from src.bin.desktop_ui import menu;from pathlib import Path;print(menu(Path("tests/fixtures/new-menu.js").read_text()))';
const generated=require("node:child_process").execFileSync(process.platform==="win32"?"py":"python3",
  ["-B","-c",script],{cwd:path.join(__dirname,".."),encoding:"utf8"})
  .replace(/^import .*$/gm,"").replace("export default ","");

function fixture(distro="Ubuntu") {
  const files = name => fs.readFileSync(path.join(__dirname,"../src/mods/windows",name),"utf8")
    .replaceAll("@DISTRO@",distro).replace(/^import .*$/gm,"").replace(/^export (default )?/gm,"");
  const actions=[], rows=new Map(), queries=[], cache={};
  const spaces=[{id:"wsl/s1",machine:"wsl"},{id:"s2",machine:null,active:true},{id:"wsl/s3",machine:"wsl"}];
  let keydown,focus,live;
  const el=new Proxy({},{get:(_,key)=>(...args)=>{
    if(key==="on_key_down")keydown=args[0];
    return el;
  }});
  const env={spaces:()=>spaces,focused:()=>focus,terminals:()=>live?[live]:[],panes:()=>[{focused:true,cwd:"work"}],theme:()=>({}),
    View:class{},svg:()=>el,image:()=>el,div:()=>el,v_flex:()=>el,h_flex:()=>el,
    knownAgents:({on})=>new Promise(resolve=>queries.push({on,resolve})),
    shared:k=>cache[k],setShared:(k,v)=>cache[k]=v,props:()=>({}),closeOverlay(){},
    run:(name,args)=>actions.push([name,JSON.parse(JSON.stringify(args))]),
    openOverlay:options=>actions.push(["worktree",options.props.space])};
  const Menu=vm.runInNewContext(files("shell.js")+"\n"+generated+"\nNewMenu",env);
  const menu=new Menu();
  const cx={focus_handle:()=>({focus(){}}),notify(){},spawn:fn=>fn(cx)};
  menu.init({},cx);
  menu.row=(id,icon,name,action,hint)=>{rows.set(id,{name,action,hint});return el;};
  return {actions,queries,rows,render(){rows.clear();menu.render(cx);},click:id=>rows.get(id).action(),
    focus:(value,info)=>{focus=value;live=info;},select:id=>spaces.forEach(s=>s.active=s.id===id),key:()=>keydown({modifiers:{},key:"1"})};
}

for (const windows of [true,false]) test((windows?"Windows":"WSL")+" + uses only the active space",async ()=>{
  const f=fixture(), space=windows?"s2":"wsl/s3", folder=windows?"@WIN_HOME@":"@WSL_HOME@";
  f.select(space);
  f.render();
  assert.equal(f.rows.get("terminal").name,windows?"PowerShell":"Ubuntu (WSL)");
  assert.equal(f.rows.get("terminal").hint,folder);
  const cwd=windows?"D:\\한글 작업\\repo":"/mnt/d/한글 작업/repo";
  f.focus({space,terminal:windows?"t2":"wsl/t2",cwd});
  f.render();
  assert.equal(f.rows.get("terminal").hint,cwd);
  f.click("terminal");
  const [cmd,tab]=f.actions.pop();
  assert.equal(cmd,"tab.new");
  assert.equal(tab.space,space);
  assert.ok(!("folder" in tab),"let Herdr inherit the focused directory at click time");
  if(windows) {
    assert.deepEqual(tab.argv.slice(0,4),["@POWERSHELL@","-NoLogo","-NoExit","-Command"]);
    assert.match(tab.argv[4],/LocationChangedAction/);
    assert.ok(!tab.argv[4].includes(cwd));
  } else assert.ok(!("argv" in tab));
  f.focus({space:"other",terminal:"t3",cwd:"wrong"});
  f.render();
  assert.equal(f.rows.get("terminal").hint,folder);
  f.click("space");
  const [,target]=f.actions.pop();
  assert.equal(target.machine,windows?"":"wsl");
  assert.equal(target.folder,folder);
  f.click("worktree-open");
  assert.deepEqual(f.actions.pop(),["worktree",space]);
  assert.equal(f.queries.at(-1).on,windows?null:"wsl");
  f.queries.at(-1).resolve([{key:"codex",name:"Codex",installed:true,run:["codex"]}]);
  await new Promise(resolve=>setImmediate(resolve));
  if(!windows) {
    f.queries[0].resolve([{key:"late",name:"Windows",installed:true,run:["wrong"]}]);
    await new Promise(resolve=>setImmediate(resolve));
  }
  f.focus({space,terminal:windows?"t2":"wsl/t2",cwd});
  f.render();
  assert.ok(!f.rows.has("late"));
  f.click("codex");
  const expected=folder=>["tab.new",{space,...(folder?{folder}:{}),name:"Codex",argv:["codex"]}];
  assert.deepEqual(f.actions.pop(),expected(cwd));
  const terminal=windows?"t2":"wsl/t2", moved=cwd+(windows?"\\docs":"/docs");
  f.focus({space,terminal,cwd},{address:terminal,cwd,foreground:{cwd:moved}});
  f.key();
  assert.deepEqual(f.actions.pop(),expected(moved));
  f.render();
  assert.equal(f.rows.get("terminal").hint,moved);
  for(const stale of [{space:"other",terminal,cwd},{space,terminal:windows?"wsl/t2":"t2",cwd},null]){
    f.focus(stale);
    f.click("codex");
    assert.deepEqual(f.actions.pop(),expected(null));
  }
});

for (const distro of ["","Ubuntu"]) test("agent uses home only when creating the first space ("+(distro||"Windows")+")",async ()=>{
  const f=fixture(distro);
  f.select(null);
  f.render();
  f.queries.at(-1).resolve([{key:"claude",name:"Claude Code",installed:true,run:["claude","--verbose"]}]);
  await new Promise(resolve=>setImmediate(resolve));
  f.render();
  f.click("claude");
  const [cmd,target]=f.actions.pop();
  assert.equal(cmd,"space.new");
  assert.equal(target.machine,distro?"wsl":"");
  assert.equal(target.folder,distro?"@WSL_HOME@":"@WIN_HOME@");
  assert.equal(target.tab,"Claude Code");
  assert.deepEqual(target.argv,["claude","--verbose"]);
});

test("an empty workspace keeps the Ubuntu default",()=>{
  const f=fixture();
  f.select(null);
  f.render();
  f.click("terminal");
  assert.deepEqual(f.actions.pop(),["space.new",{machine:"wsl",folder:"@WSL_HOME@",name:"Ubuntu WSL",tab:"Ubuntu"}]);
});

test("an empty Windows-only workspace opens PowerShell without a WSL machine",()=>{
  const f=fixture("");
  f.select(null);
  f.render();
  f.click("terminal");
  const [action,target]=f.actions.pop();
  assert.equal(action,"space.new");
  assert.equal(target.machine,"");
  assert.equal(target.folder,"@WIN_HOME@");
  assert.equal(target.argv[0],"@POWERSHELL@");
  assert.ok(f.queries.every(q=>q.on===null));
});
