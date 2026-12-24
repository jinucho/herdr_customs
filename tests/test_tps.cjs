const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {DatabaseSync}=require("node:sqlite");
const {statistics}=require("../src/bin/herdr-tps.cjs");

test("a single-harness scan never opens the other transcript folders",t=>{
  const {execFileSync}=require("node:child_process");
  const root=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"herdr-tps-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const id of ["codex","agy","claude"]) {
    const home=path.join(root,id);
    const folders={codex:".codex/sessions",claude:".claude/projects",agy:".gemini/antigravity-cli/brain"};
    for(const [provider,folder] of Object.entries(folders)) {
      if (provider===id) continue;
      const target=path.join(home,folder);
      fs.mkdirSync(path.dirname(target),{recursive:true});
      fs.writeFileSync(target,"not a directory"); // readdir must fail if the filter is ignored.
    }
    const env={...process.env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,
      CLAUDE_CONFIG_DIR:path.join(home,".claude"),CODEX_HOME:path.join(home,".codex")};
    const output=execFileSync(process.execPath,[require.resolve("../src/bin/herdr-tps.cjs"),"--only",id],{env});
    assert.deepEqual(JSON.parse(output),{rows:[],totals:[],backlog:false});
  }
});

function sample(host,providers) {
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE turns(id TEXT PRIMARY KEY,provider TEXT,ended INTEGER,model TEXT,tokens INTEGER,ms INTEGER)");
  const put=db.prepare("INSERT INTO turns VALUES(?,?,?,?,?,?)");
  for(const provider of ["Claude Code","Codex","agy"]) {
    put.run(provider+"expired",provider,1,"expired",999,1000);
    put.run(provider+"rare",provider,4,provider+" A",host==="Windows"?12:30,host==="Windows"?1000:2000);
    for(let i=0;i<123;i++)put.run(provider+i,provider,10+i,provider+" B",10,1000);
  }
  const data=statistics(db,3,providers);db.close();
  return {...data,at:Date.now()};
}

test("statistics exclude stored rows and totals for disabled providers",()=>{
  const data=sample("Mac",["Claude Code"]);
  assert.equal(data.rows.length,101);
  assert.equal(data.totals.length,2);
  assert.ok([...data.rows,...data.totals].every(r=>r.provider==="Claude Code"));
});

test("model selection has its own recent 100 turns and uncapped seven-day totals",()=>{
  const data=sample("Windows");
  assert.equal(data.rows.length,303);
  assert.equal(data.rows.filter(r=>r.position<=100).length,300);
  assert.equal(data.totals.length,6);
  assert.ok(data.totals.every(r=>r.model.endsWith("A")?r.n===1:r.n===123));
});

test("model picker keeps independent filters, aggregates Windows and WSL by duration and resets pages",()=>{
  const controls=new Map(),text=[];
  const element=id=>{
    const state={};
    const e=new Proxy(state,{get:(_,key)=>(...args)=>{
      if(key==="when"){if(args[0])args[1](e);}
      else if(key==="id")controls.set(args[0],state);
      else if(key==="child" && typeof args[0]==="string")text.push(args[0]);
      else state[key]=args[0];
      return e;
    }});
    if(id)controls.set(id,state);
    return e;
  };
  const states={Windows:sample("Windows"),WSL:sample("WSL")};
  const source=fs.readFileSync(path.join(__dirname,"../src/mods/shared/tps-report/main.js"),"utf8")
    .replace(/^import .*$/gm,"").replace("export default class","class")+"\nTpsReport";
  const prefs=fs.readFileSync(path.join(__dirname,"../src/mods/common/harnesses.js"),"utf8")
    .replace(/^import .*$/gm,"").replace(/^export /gm,"");
  const Report=vm.runInNewContext(prefs+"\n"+source,{View:class{},theme:()=>({}),appWindow:()=>({platform:"windows"}),
    shared:key=>states[key.split(".").at(-1)],h_flex:element,v_flex:element,div:element,
    Button:{new:element},Popup:{new:element},Select:{new:element}});
  const view=new Report(),cx={notify(){},focus_handle:()=>({focus(){}})};
  const draw=()=>{controls.clear();text.length=0;view.render();};
  const click=id=>{controls.get(id).on_click({},cx);draw();};
  view.init({},cx);draw();
  assert.equal(controls.get("tps-model").disabled,true);
  for(const provider of ["Codex","Claude Code","agy"]) {
    click("filter-"+provider);
    assert.ok(text.includes("1–10 / 200턴"));
    click("next");click("tps-model");
    assert.equal(controls.get("tps-model-1").tooltip,provider+" A");
    click("tps-model-1");
    assert.equal(view.page,0);
    assert.ok(text.includes("1–2 / 2턴"));
    assert.ok(text.includes("전체 600"));
    assert.ok(text.includes(provider+" 2"));
    assert.ok(text.includes("14.0"));
    assert.ok(text.includes("2턴 · 출력 42 토큰"));
  }
  click("filter-전체");assert.ok(text.includes("1–10 / 600턴"));
  click("filter-Codex");assert.ok(text.includes("1–2 / 2턴"));
  click("tps-model");click("tps-model-0");assert.ok(text.includes("1–10 / 200턴"));
  states.harnesses=["agy","claude"];draw();
  assert.equal(view.provider,"전체");
  assert.ok(text.includes("전체 400") && !controls.has("filter-Codex"));
  states.harnesses=["agy"];draw();
  assert.ok(!controls.has("filter-전체") && !controls.has("filter-Claude Code"));
  assert.equal(view.provider,"agy");
  assert.equal(controls.get("tps-model").disabled,false);
  assert.ok(text.includes("1–2 / 2턴"));
});
