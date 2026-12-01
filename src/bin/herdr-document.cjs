// Stdio MCP server. The caller supplies content only; the server owns the path.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const readline = require("node:readline");

const directory = process.platform === "win32"
  ? path.join(process.env.LOCALAPPDATA, "Herdr", "handoffs")
  : path.join(os.homedir(), ".local", "share", "herdr", "handoffs");
const tool = {
  name: "save_document",
  description: "Save the completed Markdown deliverable once. Returns an absolute path for the parent.",
  inputSchema: {type:"object", properties:{markdown:{type:"string",minLength:1}},
    required:["markdown"], additionalProperties:false}
};
function save(args) {
  if (typeof args?.markdown !== "string" || !args.markdown.trim() ||
      Object.keys(args).some(key => key !== "markdown")) throw Error("Expected a nonempty markdown field.");
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const id=randomUUID();
  const file=path.join(directory,id+".md");
  const temp=path.join(directory,id+".tmp");
  try {
    fs.writeFileSync(temp,args.markdown,{flag:"wx",mode:0o600});
    fs.renameSync(temp,file);
  } finally { fs.rmSync(temp,{force:true}); }
  return file;
}
function respond(request) {
  switch(request.method) {
    case "initialize":
      return {protocolVersion:["2024-11-05","2025-03-26","2025-06-18","2025-11-25"].includes(request.params?.protocolVersion)
        ? request.params.protocolVersion : "2025-06-18", capabilities:{tools:{}},serverInfo:{name:"herdr-document",version:"1.0"}};
    case "ping": return {};
    case "tools/list": return {tools:[tool]};
    case "tools/call":
      if(request.params?.name!==tool.name) throw Error("Unknown tool");
      try { return {content:[{type:"text",text:save(request.params.arguments)}]}; }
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
