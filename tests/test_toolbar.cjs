// Drive the shared UI without opening user tabs. Record native button callbacks
// and evaluate conditional branches at representative panel widths.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"), path=require("node:path"), vm=require("node:vm");

function fixture(selection) {
  const buttons=new Map(), events=[];
  function element(id) {
    const state={};
    const el=new Proxy(state,{get:(obj,key)=>(...args)=>{
      if(key==="when") { if(args[0]) args[1](el); }
      else obj[key]=args[0];
      return el;
    }});
    if(id) buttons.set(id,state);
    return el;
  }
  const ui={Button:{new:element},Popover:{new:element},div:element,h_flex:element,v_flex:element,
    svg:()=>element(),theme:()=>({}),settings:()=>({zoom:1}),openOverlay:r=>events.push(r.mod),
    exec:async(app,args)=>{events.push(JSON.parse(args[2]));return {code:0,stdout:'{"terminal":"t2"}'};},
    notify:()=>events.push("notice")};
  function load(file,exports) {
    const code=fs.readFileSync(path.join(__dirname,"../src/mods/shared",file),"utf8")
      .replace(/^import .*$/gm,"").replace(/^export /gm,"");
    return vm.runInNewContext(code+"\n({"+exports+"})",ui);
  }
  ui.shared=()=>selection;
  Object.assign(ui,load("../common/harnesses.js","enabledHarnesses"));
  const toolbar=load("role-launcher/toolbar.js","renderToolbar,density,quotaInfo,refreshHostQuota,openQuotaLogin");
  const {takeoverDialog}=load("role-model-settings/takeover.js","takeoverDialog");
  const view={modelInfo:()=>({model:"test",display:"Test"}),quotaInfo:n=>toolbar.quotaInfo(n,"WSL",{},10),
    launch:(role,cx,resume)=>events.push(resume || role.id),openPicker:id=>events.push(id),
    refreshTps:()=>{},refreshQuota:()=>events.push("refresh"),openModels:()=>events.push("models")};
  const roles=["main","code","planner","architect","reviewer"].map(id=>({id,label:id}));
  const click=id=>buttons.get(id).on_click({},{notify(){}});
  return {toolbar,view,buttons,click,events,takeoverDialog,roles};
}

test("hidden harnesses have no quota requests or login rows",async()=>{
  const {toolbar,view,buttons,roles}=fixture(["codex"]);
  view.quota={};
  const reads=[], draws=[], tasks=[];
  const cx={notify(){},spawn:fn=>tasks.push(fn(cx))};
  toolbar.refreshHostQuota(view,cx,"Windows",async name=>{
    reads.push(name);return {code:0,stdout:'{"Codex":{"status":"login_required"}}'};
  });
  await Promise.all(tasks);
  view.quotaInfo=n=>{draws.push(n);return toolbar.quotaInfo(n,"Windows",view.quota.Windows,0);};
  toolbar.renderToolbar(view,roles,{folder:"work"});
  assert.deepEqual(reads,["Codex"]);
  assert.deepEqual(draws,["Codex"]);
  assert.ok(buttons.has("quota-codex-login"));
  assert.ok(!buttons.has("quota-agy-login"));
});

test("width changes retain the five roles, resume, takeover and utilities",()=>{
  const {toolbar,view,buttons,click,events,roles}=fixture();
  for(const width of [1500,970,610,355,250]) {
    buttons.clear();events.length=0;
    view.width=width;
    toolbar.renderToolbar(view,roles,{folder:"/test"});
    for(const {id} of roles) click((width<310 && id!=="main"?"alt-":"role-")+id);
    for(const id of ["main-model-once","main-takeover","main-resume-claude","main-resume-codex",
      "main-resume-agy","turn-tps-open","quota-refresh","role-model-settings-open"]) click(id);
    assert.deepEqual(events,["main","code","planner","architect","reviewer","once","takeover",
      "claude","codex","agy-history","tps-report","refresh","models"]);
    assert.equal(buttons.get("session-menu").anchor,"top_left");
    assert.equal(buttons.get("quota-menu").anchor,"top_right");
  }
  toolbar.renderToolbar(view,roles,{error:"no terminal"});
  assert.ok(buttons.get("role-main").disabled && buttons.get("main-resume-trigger").disabled);
});

test("slow agy sign-in cannot mask Codex or open another background request",async()=>{
  const {toolbar:{quotaInfo,refreshHostQuota}}=fixture();
  const view={quota:{}},calls=[],cx={spawn:fn=>fn(cx),notify(){}};
  let release;
  const waiting=new Promise(resolve=>{release=resolve;});
  const read=async name=>{
    calls.push(name);
    if(name==="agy")await waiting;
    if(name==="Claude")throw Error("offline");
    const row=name==="agy"?{status:"login_required"}:{at:10,windows:[{label:"주간",left:54,reset:200}]};
    return {code:0,stdout:JSON.stringify({[name]:row})};
  };
  refreshHostQuota(view,cx,"Windows",read);
  refreshHostQuota(view,cx,"Windows",read);
  await new Promise(resolve=>setImmediate(resolve));
  const info=name=>quotaInfo(name,"Windows",view.quota.Windows,11);
  assert.equal(info("Codex").summary,"주간 54%");
  assert.equal(info("agy").summary,"조회 중");
  assert.equal(calls.length,3);
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(info("agy").summary,"로그인 필요");
  assert.equal(info("agy").login,"로그인");
  assert.equal(info("Codex").summary,"주간 54%");
});

test("login tabs open only on click for the displayed CLI and environment",async()=>{
  const win={Claude:["claude.exe","auth","login"],Codex:["codex.exe","login"],
    agy:["node.exe","windows-role.cjs","agy-login"]};
  for(const host of ["Windows","WSL","Mac"])for(const name of Object.keys(win)) {
    const {toolbar,view,roles,events,buttons,click}=fixture();
    const target={space:{id:"s1",machine:host==="WSL"?"wsl":null},windows:host==="Windows"};
    const cx={spawn:fn=>fn(cx),notify(){}};
    const data={[name]:{status:"login_expired"}},id="quota-"+name.toLowerCase()+"-login";
    view.quotaInfo=n=>toolbar.quotaInfo(n,host,data,10);
    view.loginQuota=(n,h)=>toolbar.openQuotaLogin(view,cx,n,h,target,"app","launcher",win);
    toolbar.renderToolbar(view,roles,target);
    assert.equal(view.quotaInfo(name).summary,"로그인 만료");
    assert.equal(view.quotaInfo(name).login,"다시 로그인");
    assert.equal(events.length,0);
    click(id);
    click(id);
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(events.pop(),{name:name+" 로그인",space:"s1",
      argv:target.windows?win[name]:["launcher","--"+name.toLowerCase()+"-login"]});
    view.loginQuota(name,host==="Mac"?"Windows":"Mac");
    assert.deepEqual(events,["notice"]);
    for(const record of [{status:"no_limits"},{status:"unavailable"},{windows:[{left:0,label:"주간",reset:300}]}]){
      data[name]=record;
      buttons.clear();
      toolbar.renderToolbar(view,roles,target);
      assert.ok(!buttons.has(id));
    }
    assert.equal(view.quotaInfo(name).summary,"주간 0%");
  }
});

test("a signed-out response following a working account offers re-login until recovery",async()=>{
  const {toolbar:{quotaInfo,refreshHostQuota}}=fixture();
  const view={quota:{}},cx={spawn:fn=>fn(cx),notify(){}};
  const active={windows:[{label:"주간",left:54,reset:200}]};
  for(const row of [active,{status:"login_required"},{status:"login_required"},active]){
    refreshHostQuota(view,cx,"Windows",async name=>({code:0,stdout:JSON.stringify({[name]:row})}));
    await new Promise(resolve=>setImmediate(resolve));
    for(const name of ["Claude","Codex","agy"])
      assert.equal(quotaInfo(name,"Windows",view.quota.Windows,11).login,row===active?undefined:"다시 로그인");
  }
});

test("expired quotas are hidden and old observations marked",()=>{
  const {toolbar:{quotaInfo}}=fixture();
  const data={Claude:{at:10,windows:[{label:"5시간",left:0,reset:720},{label:"주간",left:82,reset:950}]}};
  assert.equal(quotaInfo("Claude","Mac",data,20).summary,"5h 0%  ·  주간 82%");
  assert.equal(quotaInfo("Claude","Mac",data,730).summary,"주간 82% *");
  assert.equal(quotaInfo("Claude","Mac",data,999).summary,"조회 불가");
  const agy={agy:{at:100,windows:[{label:"Gemini 주간",left:41},{label:"Gemini 5시간",left:99}]}};
  assert.equal(quotaInfo("agy","WSL",agy,110).summary,"5h 99%  ·  주간 41%");
  assert.equal(agy.agy.windows[0].label,"Gemini 주간");
  assert.equal(quotaInfo("agy","WSL",agy,850).summary,"조회 불가");
});

test("takeover choices appear once and require the selected ticket",()=>{
  const {view,buttons,click,takeoverDialog,events}=fixture();
  Object.assign(view,{contexts:["a","b"].map(ticket=>({ticket,updated:100,preview:ticket,unconfirmed:1})),
    dialog:{folder:"/test"},loading:false,saving:false,submitPick:(ticket,id)=>events.push([ticket,id])});
  takeoverDialog(view,{});
  assert.equal([...buttons.keys()].filter(k=>k.startsWith("claim-")).length,3);
  assert.ok(buttons.get("claim-codex").disabled);
  click("claim-codex");
  assert.equal(events.length,0);
  click("task-b");
  takeoverDialog(view,{});
  click("claim-codex");
  assert.deepEqual(events,[["b","codex"]]);
});

test("unified picker resumes only the current native source and retains the separate CLI fallback",()=>{
  const {view,buttons,click,takeoverDialog,events}=fixture();
  Object.assign(view,{contexts:[{ticket:"task",provider:"codex",native:true,conversation:"chosen",preview:"main",updated:100}],
    selectedTicket:"task",dialog:{folder:"/test"},submitPick:(ticket,id,cx,source)=>events.push([ticket,id,source])});
  takeoverDialog(view,{});
  assert.equal(buttons.get("claim-codex").child,"Codex · 재개");
  assert.equal(buttons.get("claim-claude").child,"Claude Code · 인수");
  click("claim-codex");click("claim-claude");click("toggle-history");
  takeoverDialog(view,{});click("claim-claude");
  assert.deepEqual(events,[["task","codex","chosen"],["task","claude",null],["history","claude",null]]);
});
