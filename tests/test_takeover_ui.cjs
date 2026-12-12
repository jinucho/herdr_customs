// Exercise the desktop picker's command, host selection and final tab argv.
// The only simulated boundaries are the Herdr UI and its native exec calls.
const {test}=require("node:test");
const path=require("node:path");
const fs=require('node:fs'), vm=require('node:vm'), assert=require("node:assert/strict");
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function run(host,provider,native=false){
 const id=native?require("node:crypto").randomUUID():null;
 const windows=host==="windows",wsl=host==="wsl",desktop=host==="mac"?"macos":"windows";
 const folder=windows?"C:\\Users\\Tester\\한글 폴더":"/home/test/한글 폴더";
 const ticket=require("node:crypto").randomUUID();
 const space={id:"s2",active:true,machine:wsl?"wsl":null,tabs:[]};
 const terminal=wsl?"wsl/t3":"t3";
 const logs=[];let dialog,target,cmd;
 const api={View:class{},checking:()=>true,focused:()=>({space:"s2",terminal,cwd:folder}),
   terminals:()=>[{address:terminal,foreground:{cwd:folder}}],spaces:()=>[space],machines:()=>[{name:"wsl",layout:"ready"}],
   openOverlay:o=>dialog=o.props,props:()=>dialog,closeOverlay:()=>{},localStorage:{getItem:()=>null,setItem:()=>{}},
   setShared:()=>{},nextCommand:()=>new Promise(resolve=>{cmd=resolve;}),
   exec:async(exe,args,opts)=>{
     logs.push({exe,args,opts});
     let val={};
     if(args[0]==="get")val={state:"live",cwd:folder};
     if(args.includes("continuations"))val={rows:[{ticket,preview:"test",owner:"t99",updated:Date.now(),jobs:0,unconfirmed:0,native,conversation:id}]};
     if(args[1]?.startsWith("role-launcher.pick--"))cmd(args[1].slice("role-launcher.".length));
     if(args[1]==="tab.new"){target=JSON.parse(args[2]);val={terminal:"tx"};}
     return {code:0,stdout:JSON.stringify(val),stderr:""};
   }
 };
 const ctx={notify(){},timer:{every(){}},spawn:f=>f(ctx),focus_handle:()=>({})};
 const load=name=>vm.runInNewContext(
   fs.readFileSync(path.join(__dirname,"../src/mods",desktop,name,"main.js"),"utf8")
    .replace(/^import .*$/gm,"").replace("export default class","const Mod=class")+"\nMod",{...api});
 const launcher=new (load("role-launcher"))(); launcher.refreshQuota=()=>{};launcher.init({},ctx);cmd("main-takeover");await tick();
 assert.equal(dialog.folder,folder);assert.equal(dialog.windows,windows);
 const picker=new (load("role-model-settings"))();picker.dialog=dialog;picker.loadContexts(ctx);await tick();
 assert.equal(picker.contexts[0].ticket,ticket);
 const lookup=logs.find(r=>r.args.includes("continuations"));
 assert.equal(lookup.opts.on,wsl?"wsl":undefined);
 assert.equal(lookup.exe,windows?"@NODE@":"@BIN@/herdr-delegate");
 assert.equal(lookup.args.at(-1),folder);
 picker.submitPick(ticket,provider,ctx,id);await tick();
 assert.ok(target,launcher.message);
 assert.equal(target.folder,folder);
 assert.equal(target.space,"s2");
 if(native)assert.deepEqual(target.argv.slice(-7),["main","--resume",provider,"--conversation",id,"--from",ticket]);
 else assert.deepEqual(target.argv.slice(-5),["main","--takeover",provider,"--from",ticket]);
 assert.equal(target.argv[0],windows?"@NODE@":"@BIN@/herdr-role-session");
 assert.equal(target.argv.includes("open"),windows);
 const preflight=logs.find(r=>r.args.includes("--check")||r.args.includes("check"));
 assert.equal(preflight.opts.on,wsl?"wsl":undefined);
 assert.equal(preflight.opts.cwd,folder);
}
for (const host of ["mac","windows","wsl"]) for (const provider of ["claude","codex","agy"]) {
  test(host+" resumes the selected thread in "+provider,()=>run(host,provider,true));
  test(host+" opens the selected context in "+provider,()=>run(host,provider));
}
