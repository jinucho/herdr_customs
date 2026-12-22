const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"), path=require("node:path"), vm=require("node:vm");

function chart(unit=1,legacy=false) {
  const elements=new Map();
  const element=()=>{
    const events={};
    const el=new Proxy({}, {get:(_,key)=>{
      if(legacy && key.startsWith("on_window_"))return undefined;
      return (...args)=>{
        if(key==="id")elements.set(args[0],events);
        events[key]=args.at(-1);
        return el;
      };
    }});
    return el;
  };
  const source=fs.readFileSync(path.join(__dirname,"../src/mods/shared/mermaid-view/main.js"),"utf8")
    .replace(/^import .*$/gm,"").replace("export default class","class");
  const Chart=vm.runInNewContext(source+"\nMermaidView",{
    View:class{},div:element,h_flex:element,v_flex:element,image:element,
    settings:()=>({zoom:unit}),props:()=>({}),theme:()=>({})});
  const view=new Chart(), cx={notify(){},stop_propagation(){}};
  const render=()=>{elements.clear();view.render(cx);};
  const emit=(id,event,data={})=>{elements.get(id)[event](data,cx);render();};
  const pointer=(event,x,y,id="viewport",pressed_button="left")=>emit(id,event,{position:{x,y},pressed_button});
  const click=id=>emit(id,"on_click");
  view.init({},cx);
  view.doc={id:"demo",charts:[{w:1000,h:800},{w:210,h:500}]};
  render();
  emit("viewport","on_size_change",{width:500*unit,height:400*unit});
  return {view,click,pointer,emit,elements};
}

test("Mermaid pan follows the pointer at UI zoom, stops on release and clamps at edges",()=>{
  const {view,click,pointer,elements}=chart(2);
  click("natural");
  assert.deepEqual([view.x,view.y],[-250,-200]);
  assert.ok(elements.has("pan-x") && elements.has("pan-y"));
  pointer("on_mouse_down",300,350);
  pointer("on_window_mouse_move",400,270);
  assert.deepEqual([view.x,view.y],[-200,-240]);
  pointer("on_window_mouse_up",1800,900);
  pointer("on_window_mouse_move",500,100);
  assert.deepEqual([view.x,view.y],[-200,-240]);
  click("larger");
  assert.deepEqual([view.x,view.y],[-312.5,-350]);
  pointer("on_mouse_down",200,250);
  pointer("on_window_mouse_move",-1800,1200);
  assert.deepEqual([view.x,view.y],[-750,0]);
  pointer("on_window_mouse_move",0,0,"viewport",null);
  assert.equal(view.drag,null);
});

test("Mermaid wheel, draggable thumbs, fit, resize and page changes share one viewport",()=>{
  const {view,click,pointer,emit,elements}=chart();
  click("natural");
  emit("viewport","on_scroll_wheel",{delta:{x:0,y:-32},modifiers:{}});
  emit("viewport","on_scroll_wheel",{delta:{x:0,y:17},modifiers:{shift:true}});
  assert.deepEqual([view.x,view.y],[-233,-232]);
  pointer("on_mouse_down",495,180,"pan-y");
  pointer("on_window_mouse_move",330,400);
  assert.deepEqual([view.x,view.y],[-233,-400]);
  click("fit");
  assert.equal(view.drag,null);
  assert.ok(!elements.has("pan-x") && !elements.has("pan-y"));
  click("natural");
  emit("viewport","on_size_change",{width:1200,height:1000});
  assert.deepEqual([view.x,view.y],[100,100]);
  click("next");
  assert.equal(view.zoom,0);
  assert.equal(view.index,1);
  assert.deepEqual([view.x,view.y],[442.5,125]);
});

test("older Herdr stops the drag on leaving the chart",()=>{
  const {view,click,emit,pointer}=chart(1,true);
  click("natural");
  pointer("on_mouse_down",200,200);
  pointer("on_mouse_move",200,240);
  assert.equal(view.y,-160);
  emit("viewport","on_hover",false);
  assert.equal(view.drag,null);
});
