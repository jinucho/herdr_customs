// Stdio MCP server. The caller supplies content only; the server owns the path.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const readline = require("node:readline");

const binding = process.argv.slice(2);
if(binding.length && binding.length!==5) throw Error("Invalid delegation arguments");
const directory = binding.length ? path.join(path.dirname(path.dirname(binding[0])),"handoffs") : process.platform === "win32"
  ? path.join(process.env.LOCALAPPDATA, "Herdr", "handoffs")
  : path.join(os.homedir(), ".local", "share", "herdr", "handoffs");
const requestField = binding.length ? {request_id:{type:"string",description:"Copy request_id from the delegation being answered."}} : {};
const documentTool = {
  name: "save_document",
  description: binding.length ? "Save final Markdown and notify the assigned parent with its path. A pending report can be recovered by delegation ID." : "Save Markdown and return its absolute path.",
  inputSchema: {type:"object", properties:{...requestField,markdown:{type:"string",minLength:1}},
    required:["markdown"], additionalProperties:false}
};
const statusTool = {
  name:"report_status",description:"Report a short completion or blocker to this delegation's parent.",
  inputSchema:{type:"object",properties:{...requestField,status:{type:"string",enum:["completed","blocked"]},message:{type:"string",minLength:1,maxLength:4000}},
    required:["status","message"],additionalProperties:false}
};
function save(args) {
  if (typeof args?.markdown !== "string" || !args.markdown.trim() ||
      Object.keys(args).some(key => key !== "markdown" && !(binding.length && key==="request_id"))) throw Error("Expected a nonempty markdown field.");
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const id=binding.length ? createHash("sha256").update(binding[2]+"\0"+binding[3]+"\0"+args.markdown).digest("hex") : randomUUID();
  const file=path.join(directory,id+".md");
  if(binding.length && fs.existsSync(file)){
    if(fs.readFileSync(file,"utf8")!==args.markdown) throw Error("기존 결과 파일이 변경되었습니다: "+file);
    return file;
  }
  const temp=path.join(directory,randomUUID()+".tmp");
  try {
    fs.writeFileSync(temp,args.markdown,{flag:"wx",mode:0o600});
    fs.renameSync(temp,file);
  } finally { fs.rmSync(temp,{force:true}); }
  return file;
}
function call(name,args) {
  if(name==="save_document"){
    const file=save(args);
    if(!binding.length) return file;
    try {
      const receipt=require("./herdr-work.cjs").boundReport(binding,"document",file,args.request_id);
      return JSON.stringify({file,...receipt});
    } catch(e) {throw Error("문서는 저장됐지만 보고 등록에 실패했습니다: "+file+" · "+e.message);}
  }
  if(!binding.length || name!=="report_status") throw Error("Unknown tool");
  if(!args || !["completed","blocked"].includes(args.status) || typeof args.message!=="string" ||
     !args.message.trim() || args.message.length>4000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(args.message.replace(/\r\n/g,"\n")) ||
     Object.keys(args).some(k=>k!=="message" && k!=="status" && k!=="request_id")) throw Error("Invalid completion or blocker");
  return JSON.stringify(require("./herdr-work.cjs").boundReport(binding,args.status,args.message.trim().replace(/\r\n/g,"\n"),args.request_id));
}
function respond(request) {
  switch(request.method) {
    case "initialize":
      return {protocolVersion:["2024-11-05","2025-03-26","2025-06-18","2025-11-25"].includes(request.params?.protocolVersion)
        ? request.params.protocolVersion : "2025-06-18", capabilities:{tools:{}},serverInfo:{name:"herdr-document",version:"1.0"}};
    case "ping": return {};
    case "tools/list": return {tools:binding.length?[documentTool,statusTool]:[documentTool]};
    case "tools/call":
      try { return {content:[{type:"text",text:call(request.params?.name,request.params?.arguments)}]}; }
      catch(e) { return {isError:true,content:[{type:"text",text:e.message}]}; }
    default: throw Error("Method not found");
  }
}
readline.createInterface({input:process.stdin,crlfDelay:Infinity}).on("line",line=>{
  let req;
  try {
    req=JSON.parse(line);
    if(req.id==null) return;
    console.log(JSON.stringify({jsonrpc:"2.0",id:req.id,result:respond(req)}));
  } catch(e) {
    console.log(JSON.stringify({jsonrpc:"2.0",id:req?.id??null,
      error:{code:req?-32601:-32700,message:e.message}}));
  }
});
