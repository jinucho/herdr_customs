// Only public assistant text from the conversation bound to this Herdr tab.
// Never forward the rest of the response, tool calls or user text to the renderer.
const path=require("node:path");
const {spawn}=require("node:child_process");
const {createHash}=require("node:crypto");

function blocks(text) {
  if(typeof text!=="string" || !/mermaid/i.test(text))return [];
  const charts=[];
  let fence,body;
  for(const line of text.split(/\r?\n/)) {
    if(fence) {
      const end=line.match(/^ {0,3}(\x60+|~+)\s*$/);
      if(end && end[1][0]===fence[0] && end[1].length>=fence.length) {
        const chart=body?.join("\n").trim();
        if(chart)charts.push(chart);
        fence=body=null;
      } else body?.push(line);
    } else {
      const start=line.match(/^ {0,3}(\x60{3,}|~{3,})(.*)$/);
      if(!start)continue;
      fence=start[1];
      body=/^mermaid(?:\s|$)/i.test(start[2].trim())?[]:null;
    }
  }
  return charts;
}

function render(spec,charts) {
  const windows=process.platform==="win32";
  const exe=windows?"@PYTHON@":path.join(__dirname,"herdr-mermaid");
  const args=windows?["-B","-X","utf8",path.join(__dirname,"herdr-mermaid.py")]:[];
  const name={claude:"Claude Code",codex:"Codex",agy:"agy"}[spec.provider];
  args.push("--charts-stdin","--terminal",spec.self.address,"--title",name+" · Mermaid");
  return new Promise((resolve,reject)=>{
    const child=spawn(exe,args,{windowsHide:true,stdio:["pipe","ignore","ignore"],timeout:240000});
    child.on("error",reject);
    child.on("close",code=>resolve(code===0));
    child.stdin.on("error",reject);
    child.stdin.end(JSON.stringify(charts));
  });
}

function watcher(spec,display=render) {
  let last="",pending,running=false,closed=false;
  async function flush() {
    if(running || closed || !pending)return;
    running=true;
    try {
      while(pending && !closed) {
        const {charts,key}=pending;
        pending=null;
        try {
          if(!await display(spec,charts) && last===key)last="";
        } catch {if(last===key)last="";}
      }
    } finally {running=false;}
  }
  return {
    // A new user turn can legitimately request the same diagram again after
    // closing the pane. Mirrors of a single response must not reopen it.
    newTurn(){last="";},
    answer(value,row,initial) {
      if(typeof value!=="string" || !/mermaid/i.test(value))return;
      const time=Date.parse(row.timestamp || row.created_at);
      // Initial scans also replay resumed conversations. Unknown dates are
      // accepted only on subsequent appends to an already bound transcript.
      if(Number.isFinite(time)?time<spec.started:initial)return;
      const charts=blocks(value);
      if(!charts.length || charts.length>32)return;
      const key=createHash("sha256").update(JSON.stringify(charts)).digest("hex");
      if(key===last)return;
      last=key;
      pending={charts,key};
    },
    flush,
    close(){closed=true;pending=null;}
  };
}
module.exports={blocks,watcher};
