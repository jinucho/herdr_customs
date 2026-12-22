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
  const view=new Chart(), cx={stopped:0,notify(){},stop_propagation(){this.stopped++;}};
  const render=()=>{elements.clear();view.render(cx);};
  const emit=(id,event,data={})=>{elements.get(id)[event](data,cx);render();};
  const pointer=(event,x,y,id="viewport",pressed_button="left")=>emit(id,event,{position:{x,y},pressed_button});
  const click=id=>emit(id,"on_click");
  view.init({},cx);
  view.doc={id:"demo",charts:[{w:1000,h:800},{w:210,h:500}]};
  render();
  emit("viewport","on_size_change",{width:500*unit,height:400*unit});
  return {view,click,pointer,emit,elements,cx};
}

test("Ctrl+wheel keeps a panned image point under the pointer at non-default UI zoom",()=>{
  const {view,click,pointer,emit,cx}=chart(2);
  click("natural");
  pointer("on_mouse_down",350,410);
  pointer("on_window_mouse_move",450,350);
  pointer("on_window_mouse_up",450,350);
  const before=[view.x,view.y], stopped=cx.stopped;
  const wheel=y=>emit("viewport","on_scroll_wheel",{modifiers:{control:true},local_position:{x:200,y:510},
    delta:{x:0,y:y*48},delta_lines:{x:0,y:y*3}});
  wheel(1);
  assert.equal(view.zoom,1.25);
  assert.equal((100-view.x)/view.zoom,100-before[0]);
  assert.equal((255-view.y)/view.zoom,255-before[1]);
  wheel(-1);
  assert.deepEqual([view.x,view.y,view.zoom],[...before,1]);
  assert.equal(cx.stopped,stopped+2);
});

test("Ctrl+wheel starts at fit, handles narrow charts and ignores panel offsets",()=>{
  const {view,click,emit}=chart();
  click("next");
  const x=view.x, y=view.y;
  const wheel=dy=>emit("viewport","on_scroll_wheel",{modifiers:{control:true},position:{x:1610,y:470},
    bounds:{x:1410,y:170},delta:{x:0,y:dy}});
  wheel(100);
  assert.equal(view.zoom,0.98);
  assert.ok(Math.abs(view.x-(200+(x-200)*1.25))<1e-10);
  assert.ok(Math.abs(view.y-(300+(y-300)*1.25))<1e-10);
  const anchoredX=view.x;
  emit("viewport","on_scroll_wheel",{modifiers:{},delta:{x:0,y:25}});
  assert.equal(view.x,anchoredX);
  assert.equal(view.zoom,0.98);
  click("fit");
  assert.deepEqual([view.x,view.y,view.zoom],[x,y,0]);
});

test("two-axis pixel scrolling and Control zoom work together without the platform key",()=>{
  const {view,click,emit}=chart(2);
  click("natural");
  click("larger");
  assert.equal(view.zoom,1.25);
  click("smaller");
  const scroll=(x,y,control=false)=>emit("viewport","on_scroll_wheel",{
    modifiers:{control,platform:false},local_position:{x:300,y:250},delta:{x,y}
  });
  scroll(25,-41);
  assert.deepEqual([view.x,view.y,view.zoom],[-237.5,-220.5,1]);
  scroll(0,100,true);
  assert.equal(view.zoom,1.25);
  assert.equal((150-view.x)/view.zoom,387.5);
  assert.equal((125-view.y)/view.zoom,345.5);
  scroll(0,-100,true);
  assert.deepEqual([view.x,view.y,view.zoom],[-237.5,-220.5,1]);
});

test("trackpad bursts accumulate before repaint and stay within zoom limits",()=>{
  const {view,click,elements,cx}=chart();
  click("natural");
  const dispatch=elements.get("viewport").on_scroll_wheel;
  const wheel=y=>dispatch({modifiers:{control:true},local_position:{x:125,y:80},delta:{x:0,y}},cx);
  wheel(50);wheel(50);
  assert.ok(Math.abs(view.zoom-1.25)<1e-10);
  assert.ok(Math.abs((125-view.x)/view.zoom-375)<1e-10);
  for(let i=0;i<20;i++)wheel(100);
  assert.equal(view.zoom,4);
  for(let i=0;i<30;i++)wheel(-100);
  assert.equal(view.zoom,0.1);
});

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
