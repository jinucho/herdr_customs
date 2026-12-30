import { div } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { pickFolder, pickFiles, readTextFile, writeTextFile, closeOverlay, props, setShared } from "herdr";
import { enabledHarnesses, harnessNames, setHarnesses } from "./harnesses.js";
import { settingsTabs } from "./updates.js";

const format="herdr-settings-v1", file="herdr-settings.json", folderKey="herdr.sync.folder";
const labels={main:"메인",code:"구현",planner:"플래닝",architect:"아키텍처",reviewer:"리뷰"};
const ids=Object.keys(labels);
const levels=["default","minimal","low","medium","high","xhigh","max","ultra","none"];
const validModel=/^(?:gpt-\d+(?:\.\d+)*(?:-[a-z0-9]+)*|claude-[a-z0-9-]+-\d+(?:-\d+)*|gemini-\d+(?:\.\d+)*-(?:neon|hydrogen))$/;
const exact=(obj,keys)=>obj && typeof obj==="object" && !Array.isArray(obj)
  && Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));

// Rebuild a portable document from allowlisted fields. Never copy command lines,
// template text, local paths, authentication or the host's permission policy.
export function validateSettings(data) {
  if (!exact(data,["format","harnesses","roles"]) || data.format!==format || !exact(data.roles,ids))
    throw Error("지원하는 Herdr 설정 파일이 아닙니다.");
  const h=data.harnesses;
  if (!Array.isArray(h) || !h.length || new Set(h).size!==h.length || h.some(k=>typeof k!=="string" || !Object.hasOwn(harnessNames,k)))
    throw Error("파일의 하네스 목록을 확인하세요.");
  const roles={};
  for (const id of ids) {
    const r=data.roles[id];
    if (!exact(r,["model","effort"]) || typeof r.model!=="string" || r.model.length>96 ||
        !validModel.test(r.model) || !levels.includes(r.effort)) throw Error(labels[id]+" 모델 또는 추론 레벨을 확인하세요.");
    roles[id]={model:r.model,effort:r.effort};
  }
  return {format,harnesses:Object.keys(harnessNames).filter(id=>h.includes(id)),roles};
}

export function portableSettings(snapshot,harnesses) {
  const roles={};
  for (const {id,model,effort} of snapshot.roles) if (ids.includes(id)) roles[id]={model,effort};
  return validateSettings({format,harnesses,roles});
}

function parse(text) {
  if (text===null) return null;
  if (text.length>16384) throw Error("설정 파일 크기를 확인하세요.");
  let data;
  try {data=JSON.parse(text);} catch {throw Error("설정 파일의 JSON 형식을 확인하세요.");}
  return validateSettings(data);
}

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const dirty=v=>v.snapshot?.roles.some(r=>v.models[r.id]!==r.model || v.efforts[r.id]!==r.effort);

async function modelRequest(view,args) {
  const r=await view.syncModels(args);
  if (r.code!==0) throw Error(r.stderr?.trim().slice(0,200) || "역할 모델을 확인하지 못했습니다.");
  return JSON.parse(r.stdout);
}

async function inspect(view,path,single) {
  const snapshot=await modelRequest(view,["list","--skip-claude-cache"]);
  const local=portableSettings(snapshot,enabledHarnesses());
  const text=path ? await readTextFile(path) : null;
  if (single && text===null) throw Error("선택한 파일을 찾을 수 없습니다.");
  return {path,single,text,local,remote:parse(text),revision:snapshot.revision};
}

export async function transfer(view,preview,direction) {
  if (!preview?.path || dirty(view)) throw Error("역할 설정을 저장한 다음 다시 확인하세요.");
  const current=await inspect(view,preview.path,preview.single);
  if (preview.text!==current.text || preview.revision!==current.revision || !same(preview.local,current.local))
    throw Error("비교 후 설정이 바뀌었습니다. 다시 확인하세요.");
  if (direction==="push" && !current.single) {
    const text=JSON.stringify(current.local,null,2)+"\n";
    await writeTextFile(current.path,text,current.text);
    return {...current,text,remote:current.local};
  }
  if (direction!=="pull" || !current.remote) throw Error("가져올 설정이 없습니다.");
  const {roles,harnesses}=current.remote;
  const payload={revision:current.revision,models:{},efforts:{}};
  for (const id of ids) {
    payload.models[id]=roles[id].model;
    payload.efforts[id]=roles[id].effort;
  }
  // The existing host-side saver checks the revision, validates CLI support,
  // backs up changed templates and rolls back on a failed write.
  const saved=await modelRequest(view,["save","--skip-claude-cache","--payload",JSON.stringify(payload)]);
  if (!same(portableSettings(saved,harnesses),current.remote)) throw Error("저장된 모델을 다시 확인하세요.");
  setHarnesses(harnesses);
  setShared("role-launcher.models",saved);
  view.modelsStarted=false;
  view.snapshot=null;
  return {...current,local:current.remote,revision:saved.revision};
}

export function syncAction(view,cx,action="inspect") {
  if (view.syncBusy) return;
  view.confirmSync=null;
  view.syncError="";
  view.syncMessage="";
  view.syncBusy=true;
  cx.notify();
  cx.spawn(async cx=>{
    try {
      if (dirty(view)) throw Error("역할별 모델 탭에 저장하지 않은 변경이 있습니다. 먼저 저장하세요.");
      if (action==="push" || action==="pull") {
        view.preview=await transfer(view,view.preview,action);
        view.syncMessage=action==="push"?"파일을 저장했습니다. 다른 기기에서 확인 후 적용하세요.":"이 기기에 적용했습니다. 새 세션부터 사용합니다.";
      } else {
        let folder=localStorage.getItem(folderKey), path=null, single=false;
        if (action==="folder") {
          folder=await pickFolder({prompt:"설정 폴더 선택"});
          if (!folder) return;
          localStorage.setItem(folderKey,folder);
        } else if (action==="forget") {
          localStorage.removeItem(folderKey);
          folder=null;
        } else if (action==="file") {
          path=(await pickFiles({prompt:"Herdr 설정 파일 열기",multiple:false}))?.[0];
          if (!path) return;
          single=true;
        } else if (action==="refresh" && view.preview?.single) {
          path=view.preview.path;
          single=true;
        }
        if (!single && folder) path=folder.replace(/[\\/]+$/,"")+"/"+file;
        view.preview=await inspect(view,path,single);
      }
    } catch(e) {
      view.preview=null;
      view.syncError=String(e.message || e).slice(0,200);
    } finally {
      view.syncBusy=false;
      cx.notify();
    }
  });
}

export function syncDialog(view,t) {
  const p=view.preview, busy=Boolean(view.syncBusy), confirm=view.confirmSync;
  const button=(id,name,fn,disabled=false,primary=false)=>Button.new("sync-"+id).h(32).px(10).rounded(5)
    .disabled(busy || disabled).text_size(12).bg(primary?t.solid:t.surface)
    .text_color(disabled?t.dim:primary?t.solid_foreground:t.foreground).hover(s=>s.opacity(.82))
    .on_click((_e,cx)=>{if (!disabled && !busy) fn(cx);}).child(name);
  const act=(key,label)=>button(key,label,cx=>syncAction(view,cx,key));
  const row=(key,left,right,header=false)=>{
    const changed=!header && p?.remote && left!==right;
    const cell=(text,color)=>div().flex_1().min_w(0).truncate().tooltip(text).text_color(color).child(text);
    return h_flex().h(31).flex_none().gap(8).items_center().px(8).rounded(4)
      .when(Boolean(changed),el=>el.bg(t.selected))
      .child(div().w(70).text_color(t.muted).child(key))
      .child(cell(left,header?t.muted:t.foreground)).child(cell(right,changed?t.accent:header?t.muted:t.foreground));
  };
  const list=v_flex().id("sync-rows").flex_1().min_h(0).overflow_y_scroll().gap(2)
    .child(row("항목","이 기기","설정 파일",true));
  if (p) {
    const names=d=>d?d.harnesses.map(k=>harnessNames[k]).join(" · "):"—";
    list.child(row("하네스",names(p.local),names(p.remote)));
    for (const id of ids) {
      const label=d=>d?d.roles[id].model+" · "+d.roles[id].effort:"—";
      list.child(row(labels[id],label(p.local),label(p.remote)));
    }
  }
  const equal=p && same(p.local,p.remote);
  const ask=direction=>cx=>{view.confirmSync=direction;cx.notify();};
  const hint=busy?"설정을 확인하고 있습니다…":view.syncError || (confirm==="pull"?"파일의 하네스와 역할 모델을 이 기기에 적용할까요?"
    :confirm==="push"?"이 기기의 설정으로 기존 파일을 덮어쓸까요?":view.syncMessage || (equal?"두 설정이 같습니다."
    :!p?.path?"폴더에 저장해 다른 기기로 옮기거나, 받은 파일을 여세요."
    :!p.remote?"선택한 폴더에 새 설정 파일을 만들 수 있습니다.":"색이 표시된 항목이 다릅니다. 적용할 방향을 선택하세요."));
  const path=p?.path || localStorage.getItem(folderKey) || "선택한 폴더 없음";
  return v_flex().size_full().p(20).gap(10).bg(t.popover).text_color(t.foreground).text_size(12)
    .child(settingsTabs(view,t))
    .child(h_flex().items_center().gap(6)
      .child(act("folder","폴더 선택")).child(act("file","파일 열기")).child(act("refresh","다시 확인"))
      .child(div().flex_1()).when(Boolean(localStorage.getItem(folderKey)),el=>el.child(act("forget","폴더 연결 해제"))))
    .child(div().text_size(11.5).text_color(t.muted).truncate().tooltip(path).child(path))
    .child(list)
    .child(div().text_color(view.syncError?t.blocked:t.muted).tooltip(hint).truncate().child(hint))
    .child(h_flex().items_center().gap(8)
      .child(button("close",confirm?"취소":"닫기",cx=>{
        if (!confirm) closeOverlay(props().overlay);
        else {view.confirmSync=null;cx.notify();}
      })).child(div().flex_1())
      .when(Boolean(confirm),el=>el.child(button("confirm",confirm==="push"?"덮어쓰기":"적용 확인",cx=>syncAction(view,cx,confirm),false,true)))
      .when(!confirm,el=>el.child(button("push","파일에 저장",p?.remote?ask("push"):cx=>syncAction(view,cx,"push"),!p?.path || p.single || equal))
        .child(button("pull","이 기기에 적용",ask("pull"),!p?.remote || equal,true))));
}
