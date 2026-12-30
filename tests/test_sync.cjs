const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"), path=require("node:path"), vm=require("node:vm");
const roles=["main","code","planner","architect","reviewer"];
const json=v=>JSON.parse(JSON.stringify(v));

function setup(platform="windows",distro="") {
  const events=[],store=new Map(),cache=new Map(),files=new Map(),buttons=new Map();
  const folder=platform==="macos"?"/Users/test/설정":"C:\\설정";
  const target=folder+"/herdr-settings.json";
  const snapshot={revision:"local",roles:roles.map(id=>({id,model:"claude-opus-5-5",effort:"high",command:"private",display:"private"}))};
  const element=id=>{
    const btn={};
    if(id) buttons.set(id,btn);
    const el=new Proxy({},{get:(_,k)=>(...args)=>{
      if(k==="when"){if(args[0])args[1](el);}
      else btn[k]=args[0];
      return el;
    }});
    return el;
  };
  let picked=target, fail=false;
  const api={View:class{},div:element,Button:{new:element},v_flex:element,h_flex:element,
    theme:()=>({}),updateBadge:()=>"",shared:k=>store.get(k),setShared:(k,v)=>store.set(k,json(v)),
    localStorage:{getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)},
    pickFolder:async()=>folder,pickFiles:async()=>[picked],readTextFile:async p=>files.get(p)??null,
    writeTextFile:async(p,text,expected)=>{assert.equal(files.get(p)??null,expected);files.set(p,text);},
    run:name=>events.push(name),exec:async(exe,args,opts)=>{
      events.push({exe,args,opts});
      if(args.includes("save")){
        if(fail)return {code:1,stderr:"unsupported"};
        const payload=JSON.parse(args.at(-1));
        assert.equal(payload.revision,snapshot.revision);
        for(const row of snapshot.roles){row.model=payload.models[row.id];row.effort=payload.efforts[row.id];}
        snapshot.revision="new";
      }
      return {code:0,stdout:JSON.stringify(snapshot)};
    }};
  function load(file,keys){
    const code=fs.readFileSync(path.join(__dirname,"../src/mods",file+".js"),"utf8")
      .replaceAll("@DISTRO@",distro).replace(/^import .*$/gm,"").replace("export default class","const Mod=class").replace(/^export /gm,"");
    Object.assign(api,vm.runInNewContext(code+"\n;({"+keys+"})",{...api}));
  }
  load("common/harnesses","enabledHarnesses,setHarnesses,harnessNames");
  load("shared/role-model-settings/updates","settingsTabs");
  load("shared/role-model-settings/sync","syncDialog,syncAction,transfer,portableSettings,validateSettings");
  load(platform+"/role-model-settings/main","Mod");
  const v=new api.Mod(), pending=[];
  const cx={notify(){},spawn:f=>pending.push(f(cx))};
  const click=async id=>{
    buttons.clear();
    if(v.syncOpen)v.render();else api.settingsTabs(v,{});
    const b=buttons.get(id);
    assert.ok(b,id);
    if(!b.disabled)b.on_click({},cx);
    await Promise.all(pending.splice(0));
  };
  return {api,v,store,events,files,target,click,snapshot,cache,fail:()=>fail=true,pick:p=>picked=p};
}

for(const [platform,distro] of [["macos",""],["windows",""],["windows","Ubuntu"]]){
  test(platform+distro+" compares both directions, confirms changes and uses the destination's role tool",async()=>{
    const {v,store,events,files,target,click,snapshot,cache}=setup(platform,distro);
    await click("settings-sync");
    await click("sync-folder");
    assert.equal(files.size,0);
    await click("sync-push");
    const data=JSON.parse(files.get(target));
    assert.deepEqual(Object.keys(data),["format","harnesses","roles"]);
    assert.deepEqual(Object.keys(data.roles),roles);
    assert.ok(!files.get(target).includes("private") && !files.get(target).includes("revision"));
    data.harnesses=["codex","agy"];
    data.roles.main={model:"gpt-6.3-astra",effort:"high"};
    data.roles.planner={model:"gemini-4-neon",effort:"high"};
    files.set(target,JSON.stringify(data));
    await click("sync-refresh");
    await click("sync-push");
    assert.deepEqual(JSON.parse(files.get(target)),data);
    await click("sync-close");
    await click("sync-pull");
    assert.equal(snapshot.revision,"local");
    await click("sync-confirm");
    assert.equal(v.syncError,"");
    assert.equal(snapshot.roles[0].model,"gpt-6.3-astra");
    assert.equal(snapshot.roles[2].model,"gemini-4-neon");
    assert.deepEqual(store.get("herdr.customs.harnesses"),["codex","agy"]);
    const call=events.find(e=>e.args?.includes("save"));
    assert.equal(call.opts.on,distro?"wsl":undefined);
    assert.ok(!call.args.at(-1).includes("private"));
    await click("sync-forget");
    assert.equal(cache.size,0);assert.ok(files.has(target));
  });
}

test("changed file, harness selection, local revision or unsaved draft cancels transfer",async()=>{
  for (const kind of ["remote","harness","local","unsaved"]) {
    const {v,click,snapshot,files,target,store,events}=setup();
    await click("settings-sync");await click("sync-folder");await click("sync-push");
    const changed=JSON.parse(files.get(target));
    changed.harnesses=["codex"];files.set(target,JSON.stringify(changed));
    await click("sync-refresh");await click("sync-pull");
    if(kind==="remote")files.set(target,files.get(target)+" ");
    if(kind==="local")snapshot.revision="changed";
    if(kind==="harness")store.set("herdr.customs.harnesses",["agy"]);
    if(kind==="unsaved")Object.assign(v,{snapshot,models:{},efforts:{}});
    await click("sync-confirm");
    assert.ok(v.syncError);
    assert.ok(!events.some(e=>e.args?.includes("save")));
  }
});

test("one-off import is read only and failed model validation keeps the old harness selection",async()=>{
  const {v,api,click,files,target,fail,store,snapshot}=setup();
  files.set(target,JSON.stringify(api.portableSettings(snapshot,["agy"])));
  await click("settings-sync");await click("sync-file");
  await click("sync-push");assert.ok(!v.confirmSync);
  fail();await click("sync-pull");await click("sync-confirm");
  assert.equal(v.syncError,"unsupported");
  assert.equal(store.size,0);
});

test("reject unknown roles, commands, unsupported schema, invalid harnesses, models or levels",()=>{
  const {api,snapshot}=setup();
  for(const change of [d=>d.roles.admin={},d=>delete d.roles.main,d=>d.roles.main.command="exec",d=>d.format="future",
    d=>d.harnesses=[],d=>d.harnesses=["agy","agy"],d=>d.harnesses=["constructor"],d=>d.roles.main.model="--help",
    d=>d.roles.main.effort="arbitrary",d=>d.roles.main.model="gpt-6;echo"]){
    const data=json(api.portableSettings(snapshot,["agy"]));
    change(data);assert.throws(()=>api.validateSettings(data));
  }
});
