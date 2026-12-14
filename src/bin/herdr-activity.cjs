// Extract bounded, labelled facts from public turns. No model calls, shell
// commands, tool output, developer instructions or reasoning go in the digest.
const clip=(value,n)=>value.length>n?value.slice(0,n-1)+"…":value;
const secret=/(?:passw(?:or)?d|passwd|secret|api[_ -]?key|authorization|access[_ -]?token|refresh[_ -]?token|bearer\s+\S|비밀번호|인증키|토큰\s*[:=]|-----BEGIN .*KEY|(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{10,}|\b[\w-]{45,}\b|https?:\/\/[^/\s]+:[^/\s]+@)/i;
const agreement=/합의|결정|확정|제외|유지|금지|하지\s*마|하지\s*않|변경\s*없이|승인|진행해|그대로|반드시|필수|방식으로|(?:^|\s)\d+번|\b(?:agreed|must|keep|decid\w*|never|exclude|only|do not)\b/i;
const next=/남은|미완|다음\s*(?:단계|작업)|해야\s*할|보류|차단|대기|실패|미해결|아직|추가\s*확인|\b(?:pending|blocked|todo|next step|remaining|failed)\b/i;
const verified=/테스트|검증|통과|빌드|\b(?:tests?|verified|passed|build)\b/i;
function clean(text) {
  if(typeof text!=="string") return "";
  return text.slice(0,24000)
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gi," ")
    .replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g," ")
    .replace(/<((?:system|environment_context|instructions|context|additional_metadata|tool_result|system-reminder|ide_\w+))\b[^>]*>[\s\S]*?<\/\1>/gi," ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g," ")
    .split("\n").map(line=>line.trim()).filter(line=>line && !secret.test(line) && !/^(\$ |[<>]|https?:\/\/)/i.test(line))
    .join("\n").trim();
}
const compact=(text,n)=>clip(text.replace(/\s+/g," "),n);
function remember(state,key,value,n) {
  if(value) state[key]=[...(state[key] || []).filter(x=>x!==value),value].slice(-n);
}
function content(parts) {
  if(typeof parts==="string")return parts;
  return Array.isArray(parts)?parts.filter(p=>["text","Text","output_text","input_text"].includes(p?.type))
    .map(p=>p.text).join("\n"):"";
}
function user(state,value) {
  if(typeof value!=="string")return;
  value=value.replace(/^\s*<pasted_content\b[^>]*>\s*/i,"");
  // Ignore Herdr control messages and their replies, including a new main's
  // acknowledgement of a takeover. Keep the original owner's work digest.
  if(/^\s*(?:이 프로젝트의 메인 작업 인수 요청입니다\.|\[delegation_id:|메인에서 위임한 작업입니다\.|<hc\b|<task-notification|<local-command|<command-|<system-reminder|<environment_context>|# AGENTS\.md instructions)/i.test(value)){
    state.ignore=true;
    return;
  }
  const text=clean(value);
  state.ignore=!text;
  if(!text)return;
  const request=compact(text,275);
  state.goal ||= request;
  remember(state,"requests",request,3);
  for(const line of text.split("\n")) if(agreement.test(line))remember(state,"constraints",compact(line,160),3);
  state.pending=true;
  delete state.progress;
  delete state.next;
}
function assistant(state,value,final) {
  if(state.ignore || !state.goal)return;
  const text=clean(value);
  if(!text)return;
  const lines=text.split("\n");
  const matched=pattern=>lines.filter(line=>pattern.test(line)).slice(-2).join(" ");
  const decision=matched(agreement), check=matched(verified), outstanding=matched(next);
  if(decision)state.decision=compact(decision,180);
  if(check)state.check=compact(check,170);
  if(outstanding)state.next=compact(outstanding,200);
  if(final) {
    state.result=compact(text,370);
    state.pending=false;
    delete state.progress;
    if(!outstanding)delete state.next;
  } else state.progress=compact(text,180);
}
function file(state,name) {
  if(!state.ignore && state.goal && typeof name==="string" && !secret.test(name) &&
     !/[\r\n\0]|(?:^|[\\/])(?:\.env\b|auth\.json|credentials\b)/i.test(name))
    remember(state,"files",clip(name,94),6);
}
function applyEvent(state,provider,row,charts,initial=false) {
  function request(value) {
    charts?.newTurn();
    if(state)user(state,value);
  }
  function answer(value,final) {
    charts?.answer(value,row,initial);
    if(state)assistant(state,value,final);
  }
  // Chart-only followers never build a checkpoint or track user requests.
  if(!state && !charts)return;
  if(provider==="claude") {
    if(row.isMeta || row.isSidechain || row.isCompactSummary || row.isApiErrorMessage)return;
    const body=row.message?.content;
    if(row.type==="user") {
      if(Array.isArray(body) && body.some(p=>p.type==="tool_result"))return;
      request(content(body));
    } else if(row.type==="assistant") {
      const tools=Array.isArray(body)?body.filter(p=>p.type==="tool_use"):[];
      if(state)for(const tool of tools) if(["Edit","Write","MultiEdit","NotebookEdit"].includes(tool.name))
        file(state,tool.input?.file_path || tool.input?.notebook_path);
      const stop=row.message?.stop_reason;
      answer(content(body),!tools.length && (stop===undefined || stop==="end_turn" || stop==="stop_sequence"));
    }
  } else if(provider==="agy") {
    if(row.type==="USER_INPUT")request(row.content?.match?.(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1] ?? row.content);
    if(row.type==="PLANNER_RESPONSE" && row.status==="DONE") {
      if(state)for(const tool of row.tool_calls || []) {
        if(!["write_to_file","replace_file_content","multi_replace_file_content","edit_file","write_file"].includes(tool.name))continue;
        const args=tool.arguments || tool.args;
        file(state,args?.TargetFile || args?.path || args?.file_path);
      }
      answer(row.content,!row.tool_calls?.length);
    }
  } else if(provider==="codex" && row.type==="response_item") {
    const message=row.payload;
    if(message?.type==="message" && message.role==="assistant")charts?.answer(content(message.content),row,initial);
  } else if(provider==="codex" && row.type==="event_msg") {
    const e=row.payload || {}, item=e.item || {};
    if(e.type==="user_message") request(e.message);
    if(e.type==="agent_message") answer(e.message,e.phase==="final_answer");
    if(e.type==="task_complete")answer(e.last_agent_message,true);
    if(e.type==="item_completed") {
      if(item.type==="UserMessage")request(content(item.content));
      if(item.type==="AgentMessage")answer(content(item.content),item.phase==="final_answer");
      if(state && item.type==="FileChange" && Array.isArray(item.changes))
        for(const change of item.changes)file(state,change.path);
    }
    if(state && e.type==="patch_apply_end" && e.success)for(const name of Object.keys(e.changes || {}))file(state,name);
  }
}
function digest(state) {
  if(!state.goal)return null;
  const lines=[];
  const add=(label,value)=>{if(value)lines.push("- "+label+" · "+value);};
  add("첫 요청",state.goal);
  add("최근 요청",state.requests?.filter(v=>v!==state.goal).join(" → "));
  if(state.pending)lines.push("- 마지막 요청에 대한 최종 응답을 아직 확인하지 못했습니다.");
  add("사용자 조건·선택",state.constraints?.filter(v=>v!==state.goal && !state.requests.includes(v)).join(" / "));
  add("메인이 언급한 결정",state.decision);
  add("편집 대상",state.files?.join(", "));
  add("최근 최종 응답",state.result);
  add("검증 언급",state.check);
  add("진행 상황",state.progress);
  add("후속 확인",state.next);
  return {preview:clip(state.requests.at(-1),240),summary:clip(lines.join("\n"),3000)};
}
module.exports={applyEvent,digest};
