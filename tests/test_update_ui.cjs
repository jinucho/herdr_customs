const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function setup(platform,standalone=false) {
  const events=[],buttons=new Map(),store=new Map(),notifications=[],timers=[];
  const state={
    current:{version:"v1.9.0",commit:"a".repeat(40)},latest:{version:"v1.10.0",commit:"b".repeat(40)},
    previous:{version:"v1.8.0",commit:"c".repeat(40)},newer:true,badge:true,alerts:true,auto:true,
    history:[{version:"v1.10.0",notes:["new release"]}],versions:{},issues:[],conflicts:[],
    platform,distro:platform==="windows" && !standalone?"Ubuntu-24.04":null, backend:"v1.9.0"
  };
  const cx={notify(){},focus_handle:()=>({}),spawn:f=>f(cx),
    timer:{every:(delay,fn)=>timers.push({delay,fn}),after:(delay,fn)=>timers.push({delay,fn})}};
  function element(id){
    const button={};
    if(id)buttons.set(id,button);
    const el=new Proxy(button,{get:(_,key)=>(...args)=>{
      if(key==="when"){if(args[0])args[1](el);}
      else button[key]=args[0];
      return el;
    }});
    return el;
  }
  let overlay,command;
  const api={View:class{},Button:{new:element},div:element,h_flex:element,v_flex:element,
    spaces:()=>[{id:"s1",active:true,machine:standalone?null:"wsl"}],focused:()=>({space:"s1"}),
    quotaInfo:(name,host)=>host,
    theme:()=>({}),checking:()=>false,shared:key=>store.get(key),setShared:(key,val)=>store.set(key,val),
    run:name=>events.push({name,args:[]}),
    notify:data=>notifications.push(data),openOverlay:o=>{overlay=o;},props:()=>overlay?.props,
    localStorage:{getItem:()=>null,setItem(){}},nextCommand:()=>new Promise(resolve=>{command=resolve;}),
    exec:async(exe,args,opts)=>{
      if(args[0]==="list") return {code:1};
      events.push({exe,args,opts});
      if(standalone && args[3]?.endsWith("herdr-role-models"))
        return {code:0,stdout:JSON.stringify(args[4]==="agy-models"?[]:{roles:[]})};
      if(args[3]==="harnesses") {
        if(args[5]!=="check") return {code:0,stdout:JSON.stringify({message:args[5]+" 완료",failed:false})};
        const id=args[6];
        return {code:0,stdout:JSON.stringify({rows:[{
          id,name:id,method:"네이티브",path:"/example/"+id,version:"1.0.0",token:"preview-"+id,
          latest:id==="agy"?"1.0.0":"1.1.0",status:id==="agy"?"current":"available"
        }]})};
      }
      return {code:0,stdout:JSON.stringify({...state,alert:args[3]==="auto",running:args[3]==="install"})};
    }};
  function load(file,exports) {
    const source=fs.readFileSync(path.join(__dirname,"../src/mods",file),"utf8")
      .replaceAll("@DISTRO@",state.distro || "")
      .replace(/^import .*$/gm,"").replace("export default class","const Mod=class").replace(/^export /gm,"");
    return vm.runInNewContext(source+"\n;({"+exports+"})",{...api});
  }
  Object.assign(api,load("common/harnesses.js","enabledHarnesses,harnessNames,toggleHarness,modelEnabled,modelArgs,readSelectedModels"));
  Object.assign(api,load("shared/role-launcher/toolbar.js","refreshHostQuota"));
  Object.assign(api,load("common/update-client.js","watchUpdates,updateBadge,requestUpdate"));
  Object.assign(api,load("shared/role-model-settings/updates.js","refreshUpdate,settingsTabs,updatesDialog,refreshHarnesses,harnessDialog"));
  const launcher=new (load(platform+"/role-launcher/main.js","Mod").Mod)();
  if(!standalone)launcher.refreshTps=launcher.refreshQuota=()=>{};
  const settings=new (load(platform+"/role-model-settings/main.js","Mod").Mod)();
  const click=id=>{
    buttons.clear();settings.render();
    const b=buttons.get(id);
    assert.ok(b,id);
    if (!b.disabled) b.on_click({},cx);
  };
  return {cx,launcher,settings,events,timers,notifications,buttons,click,send:name=>command(name),state,store,
    check:()=>api.requestUpdate("check")};
}

test("desktop conflict warns once, then clears after recovery",async()=>{
  const {check,state,notifications}=setup("windows");
  state.desktopBase="0.1.21";
  state.desktopWarning="기존 화면 유지";
  await check();
  await check();
  assert.equal(notifications.length,1);
  assert.equal(notifications[0].action.name,"role-launcher.updates");
  state.desktopWarning="";
  await check();
  state.desktopWarning="기존 화면 유지";
  await check();
  assert.equal(notifications.length,2);
});

test("Windows alone runs model, quota, TPS and harness requests locally",async()=>{
  const {launcher,settings,events,cx,send,store}=setup("windows",true);
  launcher.init({},cx);
  send("models");
  await tick();
  settings.init({},cx);
  await tick();
  send("harnesses");
  await tick();
  assert.ok(events.every(e=>e.opts.on===undefined));
  assert.ok(events.some(e=>e.args[3]?.endsWith("herdr-codex-catalog")));
  assert.ok(events.some(e=>e.args.includes("agy-models")));
  assert.deepEqual(events.filter(e=>e.args[3]?.endsWith("herdr-quota.py")).map(e=>e.args.at(-1)),["Claude","Codex","agy"]);
  assert.deepEqual(Array.from(store.get("herdr.turn-tps.hosts")),["Windows"]);
  assert.equal(events.filter(e=>e.args[3]==="harnesses" && e.args[4]==="desktop").length,3);
  for(const name of ["Claude","Codex","agy"])assert.equal(launcher.quotaInfo(name),"Windows");
});

test("all three quota labels follow the selected Windows or WSL account",()=>{
  const {launcher}=setup("windows");
  launcher.quota={};
  for(const name of ["Claude","Codex","agy"])assert.equal(launcher.quotaInfo(name),"WSL");
});

for (const platform of ["macos","windows"]) {
  test(platform+" forwards the selected harnesses to each collector",async()=>{
    const {launcher,cx,events,store}=setup(platform);
    store.set("herdr.customs.harnesses",["agy","codex"]);
    delete launcher.refreshTps;
    delete launcher.refreshQuota;
    launcher.init({},cx);
    await tick();
    const calls=events.filter(e=>e.args.includes("--only"));
    for(const on of platform==="macos"?[undefined]:[undefined,"wsl"]) {
      assert.deepEqual(calls.filter(e=>e.opts.on===on).map(e=>e.args.at(-1)).sort(),["Codex","agy","codex,agy"]);
    }
  });
  test(platform+" persists one selection for version checks, model queries and the temporary picker",async()=>{
    const {settings,cx,events,click,buttons,send,store}=setup(platform);
    settings.init({},cx);
    send("harnesses");await tick();
    click("harness-use-claude");
    click("harness-use-agy");
    click("harness-use-codex");
    assert.deepEqual(Array.from(store.get("herdr.customs.harnesses")),["codex"]);
    assert.equal(buttons.get("harness-use-codex").disabled,true);
    assert.ok(!buttons.has("harness-claude"));
    events.length=0;
    click("harness-scan");await tick();
    assert.deepEqual(events.map(e=>e.args.at(-1)),["codex"]);
    settings.agy=[{id:"gemini-3-neon-high",label:"Neon"}];
    const calls=[];
    for (const name of ["Claude","Codex","Agy"]) settings["read"+name]=async()=>{calls.push(name);return name;};
    settings.refresh(cx);await tick();
    assert.deepEqual(calls,["Codex"]);
    assert.deepEqual(Array.from(settings.options("main"),r=>r.provider),["Codex","Codex","Codex"]);
    settings.mode="once"; settings.snapshot={roles:[]};
    settings.models.main="claude-opus-5-5";
    assert.equal(settings.options("effort-main").length,0);
    settings.submitPick=()=>assert.fail("hidden model launched");
    settings.save(cx);assert.match(settings.error,/모델/);
    settings.mode=null;
    click("harness-use-agy");await tick();
    assert.equal(settings.options("main").at(-1).id,"gemini-3-neon");
    assert.ok(events.some(e=>e.name==="role-launcher.harness-enabled"));
  });
  test(platform+" keeps one button per CLI and scopes each action to one selected host",async()=>{
    const {settings,launcher,cx,events,click,send,buttons}=setup(platform);
    launcher.init({},cx);
    send("models");
    await tick();
    settings.init({},cx);
    send("harnesses");
    await tick();
    const host=platform==="windows"?"wsl":"desktop";
    assert.deepEqual(events.slice(-3).map(e=>Array.from(e.args.slice(3))),
      ["codex","claude","agy"].map(id=>["harnesses",host,"check",id]));
    const count=events.length;
    click("harness-agy");
    assert.equal(buttons.get("harness-agy").child,"최신");
    assert.equal(events.length,count);
    assert.equal([...buttons.keys()].filter(k=>/^harness-(codex|claude|agy)$/.test(k)).length,3);
    click("harness-codex");
    click("harness-codex");
    click("harness-claude");
    assert.equal(events.length,count+2);
    assert.deepEqual(Array.from(events[count].args.slice(3)),["harnesses",host,"codex","preview-codex"]);
    assert.deepEqual(Array.from(events[count+1].args.slice(3)),["harnesses",host,"claude","preview-claude"]);
    await tick();
    assert.equal(events.length,count+4);
    assert.deepEqual(Array.from(settings.harnessRows,r=>r.message),["codex 완료","claude 완료",""]);
    assert.equal(settings.harnessBusy,false);
    if(platform==="windows"){
      click("harness-desktop");
      await tick();
      assert.deepEqual(Array.from(events.at(-1).args.slice(3)),["harnesses","desktop","check","agy"]);
    }
    click("harness-claude");
    await tick();
    assert.deepEqual(Array.from(events.at(-2).args.slice(3)),["harnesses","desktop","claude","preview-claude"]);
  });
  test(platform+" protects shared managers and differentiates unknown and newer installations",async()=>{
    const {settings,cx,events,click,buttons,send}=setup(platform);
    settings.init({},cx);
    send("harnesses");
    await tick();
    const [codex,claude,agy]=settings.harnessRows;
    codex.method=claude.method="npm";
    codex.status="unknown";
    agy.status="ahead";
    const count=events.length;
    click("harness-agy");
    assert.equal(buttons.get("harness-agy").child,"현재 버전이 높음");
    assert.equal(buttons.get("harness-codex").child,"직접 업데이트");
    click("harness-codex");
    click("harness-claude");
    assert.equal(buttons.get("harness-claude").child,"관리 도구 사용 중");
    assert.equal(events.length,count+1);
    await tick();
    click("harness-claude");
    assert.equal(events.length,count+3);
    await tick();
  });
  test(platform+" compares managed files and requires confirmation before repair",async()=>{
    const {settings,events,click,state}=setup(platform);
    state.issues=["herdr-policy.cjs"];
    state.details=[{file:"herdr-policy.cjs",path:"/test/herdr-policy.cjs",reason:"내용 변경"}];
    Object.assign(settings,{updatesOpen:true,updateState:state});
    click("update-compare");
    await tick();
    assert.equal(events[0].args[3],"compare");
    state.details[0].diff="-old\n+new";
    click("update-repair");
    assert.equal(events.length,1);
    click("update-apply");
    await tick();
    assert.deepEqual(Array.from(events[1].args.slice(3)),["repair",state.current.version,state.current.commit]);
  });
  test(platform+" checks from the desktop and opens settings directly from an alert",async()=>{
    const {launcher,settings,cx,timers,events,send,notifications,buttons,click}=setup(platform);
    launcher.init({},cx);
    await tick();
    assert.ok(timers.some(timer=>timer.delay===21600000));
    assert.equal(notifications[0].action.name,"role-launcher.updates");
    send("updates");
    await tick();
    settings.init({},cx);
    await tick();
    assert.equal(events.length,2);
    for(const item of events){
      assert.equal(item.exe,"@PYTHON@");
      assert.equal(item.args[2],"@UPDATER@");
      assert.equal(item.opts.on,undefined);
    }
    assert.equal(events[1].args[3],"status");
    click("update-install");
    assert.equal(events.length,2);
    click("update-cancel");
    click("update-check");
    await tick();
    assert.equal(events[2].args[3],"check");
    click("update-install");
    click("update-apply");
    await tick();
    assert.deepEqual(Array.from(events.at(-1).args.slice(3)),["install","v1.10.0","b".repeat(40)]);
    assert.equal(timers.at(-1).delay,2000);
    settings.render();
    assert.ok(buttons.get("update-install").disabled);
  });

  test(platform+" retains unsaved models across tabs and sends version-specific reminders",async()=>{
    const {settings,cx,events,click,state}=setup(platform);
    Object.assign(settings,{modelsStarted:true,models:{main:"custom"},saving:false,updatesOpen:true,updateState:state});
    click("update-later");
    await tick();
    assert.deepEqual(Array.from(events.at(-1).args.slice(3)),["later","v1.10.0"]);
    click("update-skip");
    await tick();
    assert.deepEqual(Array.from(events.at(-1).args.slice(3)),["skip","v1.10.0"]);
    click("update-rollback");
    click("update-apply");
    await tick();
    assert.deepEqual(Array.from(events.at(-1).args.slice(3)),["rollback","v1.8.0","c".repeat(40)]);
    click("settings-models");
    assert.equal(settings.updatesOpen,false);
    assert.equal(settings.models.main,"custom");
  });
}
