// Shared desktop controls. Launch commands and account selection stay on the host.
import { div, svg } from "gpui-kit";
import { Button, Popover, h_flex, v_flex } from "gpui-base";
import { theme, settings, openOverlay, exec, notify } from "herdr";
import { enabledHarnesses } from "./harnesses.js";

const glyphs = {main:"plus", code:"terminal", planner:"square-pen", architect:"layers", reviewer:"circle-check"};
const icon = (name, size, color) => svg("mods/workspace-chrome/"+name+".svg").size(size).flex_none().text_color(color);
const rule = t => div().h(1).w_full().flex_none().bg(t.border);

export function density(width) {
  const quotas=width>=1190;
  // Reserve space for the menu, utilities and icons before sizing five model labels.
  const modelWidth=Math.min(110,Math.floor((width-(quotas?850:480))/5));
  return {models:width>=900, modelWidth, quotas, icons:width<600, fold:width<310};
}

function quotaNames() {
  const ids=enabledHarnesses();
  return ["Claude","Codex","agy"].filter(name=>ids.includes(name.toLowerCase()));
}

export function refreshHostQuota(view,cx,host,read) {
  view.readingQuota ??= new Set();
  const quota=view.quota[host] ??= {};
  for(const name of quotaNames()) {
    const key=host+"."+name;
    if(view.readingQuota.has(key))continue;
    view.readingQuota.add(key);
    quota[name] ??= {status:"loading"};
    cx.spawn(async cx=>{
      try {
        const result=await read(name);
        const next=result.code===0 ? JSON.parse(result.stdout)[name] || {} : {};
        // Some CLI versions only report "signed out" when a session expires.
        if(next.status==="login_required" && (quota[name].windows?.some(Boolean) ||
            quota[name].status==="login_expired" || quota[name].reauth))next.reauth=true;
        quota[name]=next;
      } catch {quota[name]={};}
      finally {view.readingQuota.delete(key);cx.notify();}
    });
  }
}

const loginCommands={Claude:"claude auth login",Codex:"codex login",agy:"agy login"};

export function quotaInfo(name, host, quota, now) {
  const record=quota?.[name];
  if(loginCommands[name] && ["login_expired","login_required"].includes(record?.status)) {
    const expired=record.status==="login_expired";
    return {name,host,windows:[],summary:expired?"로그인 만료":"로그인 필요",
      login:expired || record.reauth?"다시 로그인":"로그인"};
  }
  if(record?.status==="no_limits")
    return {name,host,windows:[],summary:"한도 정보 없음",hint:"현재 계정에서 한도 수치를 받을 수 없습니다."};
  if(record?.status==="not_installed")return {name,host,windows:[],summary:"설치 확인 필요"};
  const stale=Boolean(record?.at && now-record.at>600);
  const windows=(record?.windows || []).filter(w=>w && Number.isFinite(w.left) &&
    (w.reset>now || (name==="agy" && !w.reset && now-record.at<600)));
  const short = label => label.endsWith("5시간") ? "5h" : label.endsWith("주간") ? "주간" : label;
  const order = w => short(w.label)==="5h" ? 0 : short(w.label)==="주간" ? 1 : 2;
  windows.sort((a,b)=>order(a)-order(b));
  const summary=windows.map(w=>short(w.label)+" "+w.left+"%").join("  ·  ");
  return {name,host,windows,stale,at:record?.at,
    summary: summary ? summary+(stale?" *":"") : quota && record?.status!=="loading" ? "조회 불가" : "조회 중"};
}

// Only a user's click can request a visible login tab. Never run OAuth through exec's pipes.
export function openQuotaLogin(view,cx,name,host,target,app,launcher,windowsCommands) {
  if(view.loginPending || !["Claude","Codex","agy"].includes(name) || !view.quotaInfo(name).login)return;
  const active=target.windows?"Windows":target.space?.machine==="wsl"?"WSL":"Mac";
  if(target.error || !target.space || active!==host) {
    notify({level:"error",title:target.error || "작업 공간이 바뀌었습니다. 잔여 한도를 다시 여세요."});
    return;
  }
  const argv=target.windows?windowsCommands[name]:[launcher,"--"+name.toLowerCase()+"-login"];
  const tab={name:name+" 로그인",space:target.space.id,argv};
  view.loginPending=true;
  cx.spawn(async cx=>{
    try {
      const result=await exec(app,["do","tab.new",JSON.stringify(tab)],{timeout:15000});
      if(result.code!==0 || !JSON.parse(result.stdout).terminal)throw Error();
    } catch {
      notify({level:"error",title:"로그인 탭을 열지 못했습니다",body:host+" 터미널에서 "+loginCommands[name]+" 명령을 실행하세요."});
    } finally {view.loginPending=false;cx.notify();}
  });
}

function stamp(seconds) {
  const d=new Date(seconds*1000);
  return (d.getMonth()+1)+"/"+d.getDate()+" "+d.getHours()+":"+String(d.getMinutes()).padStart(2,"0");
}

function control(id,t) {
  return Button.new(id).h(38).px(9).rounded(6).text_size(12.5).text_color(t.foreground)
    .hover(s=>s.bg(t.hover)).active(s=>s.bg(t.selected)).focus(s=>s.bg(t.selected));
}

function popover(view,id,trigger,menu,right=false,disabled=false) {
  return Popover.new(id).anchor(right?"top_right":"top_left").open(view.menu===id && !disabled)
    .on_open_change((open,cx)=>{
      if(open && !disabled) view.menu=id;
      else if(view.menu===id) view.menu=null;
      cx.notify();
    }).trigger(trigger).content(menu);
}

function action(view, fn) {
  return (_event,cx)=>{view.menu=null; cx.notify(); fn(cx);};
}

function sessionMenu(view,roles,mode,t) {
  const item=(id,label,fn,glyph)=>control(id,t).h(32).w_full().accessibility_label(label)
    .on_click(action(view,fn))
    .child(h_flex().w_full().items_center().gap(9)
      .when(Boolean(glyph),el=>el.child(icon(glyph,15,t.muted))).child(label));
  const resume=(id,label)=>control("main-resume-"+id,t).h(30).px(7).text_size(12)
    .accessibility_label(label+" 대화만 재개").tooltip(label+" 대화 목록 열기 · 기존 위임의 회신 대상 유지")
    .on_click(action(view,cx=>id==="agy"?view.openPicker("agy-history"):view.launch(roles[0],cx,id)))
    .child(label);
  return v_flex().w(218).p(5).gap(3).rounded(8).bg(t.popover).border_1().border_color(t.border)
    .when(mode.fold,el=>el.children(roles.slice(1).map(role=>
      item("alt-"+role.id,role.label+" 세션 열기",cx=>view.launch(role,cx),glyphs[role.id]))).child(rule(t)))
    .child(item("main-model-once","이번만 모델 선택…",()=>view.openPicker("once"),"square-pen"))
    .child(item("main-takeover","메인 작업 이어가기…",()=>view.openPicker("takeover"),"layers"))
    .child(rule(t))
    .child(div().px(9).pt(5).text_size(11.5).text_color(t.muted).child("대화만 재개 (Resume)"))
    .child(h_flex().w_full().justify_between().items_center()
      .child(resume("claude","Claude Code")).child(resume("codex","Codex")).child(resume("agy","agy")));
}

function roleControl(view,role,target,mode,t,disabled) {
  const main=role.id==="main", info=view.modelInfo(role);
  const pending=view.pending===role.id || (main && view.pending?.startsWith("resume-"));
  const label=pending?"여는 중…":role.label;
  const detail=[role.detail,info.model+(info.effort && info.effort!=="default"?" · "+info.effort:""),
    target.error || target.folder || "현재 터미널 경로"].join("\n");
  return control("role-"+role.id,t).disabled(disabled)
    .when(main,b=>b.rounded_r(0)).when(mode.icons,b=>b.w(34).px(0))
    .accessibility_label(role.label+", "+info.display+", 새 세션 열기").tooltip(role.label+" · "+detail)
    .on_click((_event,cx)=>view.launch(role,cx))
    .child(h_flex().items_center().gap(8)
      .child(icon(pending?"spinner":glyphs[role.id],17,disabled?t.dim:main?t.accent:t.muted)
        .when(Boolean(pending),el=>el.spin(900)))
      .when(!mode.icons,el=>el.child(v_flex().gap(1)
        .child(div().text_size(13).font_semibold().text_color(disabled?t.dim:t.foreground).child(label))
        .when(mode.models,box=>box.child(div().max_w(mode.modelWidth).truncate().text_size(11)
          .text_color(disabled?t.dim:t.muted).child(info.display))))));
}

function usageMenu(view,rows,t) {
  return v_flex().w(310).p(12).gap(10).rounded(8).bg(t.popover).border_1().border_color(t.border)
    .text_color(t.foreground).text_size(12)
    .child(h_flex().justify_between().items_center()
      .child(div().font_semibold().child("잔여 한도"))
      .child(control("quota-refresh",t).h(26).text_size(11.5).on_click((_e,cx)=>view.refreshQuota(cx)).child("새로고침")))
    .children(rows.map(row=>v_flex().gap(4)
      .child(h_flex().justify_between().items_center()
        .child(div().font_semibold().child(row.name+" · "+row.host))
        .child(div().text_color(row.stale?t.working:t.muted).text_size(11)
          .child(row.at?stamp(row.at)+(row.stale?" 이전 기록":" 확인"):"")))
      .when(row.login,el=>el.child(h_flex().justify_between().items_center()
        .child(div().text_color(t.muted).child(row.summary))
        .child(control("quota-"+row.name.toLowerCase()+"-login",t).h(26).text_size(11.5).disabled(Boolean(view.loginPending))
          .tooltip(row.host+" 터미널에서 "+loginCommands[row.name]+" 실행 · 로그인 후 새로고침")
          .on_click(action(view,cx=>view.loginQuota(row.name,row.host,cx))).child(row.login))))
      .when(!row.login && !row.windows.length,el=>el.child(div().text_color(t.muted).child(row.hint || row.summary)))
      .children(row.windows.map(w=>h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(w.label))
        .child(div().text_size(11).text_color(t.muted).child(w.reset?stamp(w.reset)+" 갱신":""))
        .child(div().font_semibold().child(w.left+"%"))))))
    .child(rule(t))
    .child(control("turn-tps-open",t).h(30).w_full().bg(t.surface)
      .on_click(action(view,cx=>{
        view.refreshTps(cx);
        openOverlay({mod:"tps-report",kind:"dialog",width:720,height:510});
      })).child("TPS 리포트 열기"));
}

export function renderToolbar(view,roles,target,update="") {
  const t=theme(), disabled=Boolean(view.pending || target.error);
  const mode=density((view.width ?? 800)/(settings().zoom || 1));
  const rows=quotaNames().map(name=>view.quotaInfo(name));
  const primary=roleControl(view,roles[0],target,mode,t,disabled);
  const arrow=control("main-resume-trigger",t).w(29).px(0).rounded_l(0).disabled(disabled)
    .accessibility_label("메인 세션 옵션").tooltip("이번만 모델 선택 · 메인 작업 이어가기 · 대화만 재개 (Resume)")
    .child(icon("chevron-down",14,disabled?t.dim:t.foreground));
  const quota=control("usage",t).accessibility_label("잔여 한도와 TPS 리포트")
    .tooltip("잔여 한도 · 갱신 시각 · TPS 리포트")
    .child(h_flex().items_center().gap(8)
      .when(mode.quotas,el=>el.child(div().pr(6).text_size(11.5).text_color(t.muted).child("잔여 한도")))
      .when(mode.quotas,el=>el.child(h_flex().items_center().gap(20).children(rows.map(row=>
        v_flex().gap(1)
          .child(div().text_size(12).font_semibold().text_color(t.foreground).child(row.name))
          .child(div().max_w(122).truncate().text_size(11).text_color(row.stale?t.working:t.muted).child(row.summary))))))
      .when(!mode.quotas && !mode.icons,el=>el.child("잔여 한도"))
      .when(mode.icons,el=>el.child(icon("clock",16,t.muted)))
      .when(!mode.icons,el=>el.child(icon("chevron-down",13,t.muted))));
  const folder=target.folder?.split(/[\\/]/).filter(Boolean).at(-1) || target.folder;
  const status=target.error || (view.pending || view.error ? view.message : "");
  return h_flex().id("role-toolbar").size_full().min_w(0).px(mode.icons?5:10).gap(mode.icons?1:5)
    .items_center().bg(t.chrome).border_b(1).border_color(t.border)
    .on_size_change(({width},cx)=>{if(view.width!==width){view.width=width;cx.notify();}})
    .child(h_flex().flex_none().items_center().rounded(6).bg(t.selected)
      .child(primary).child(div().w(1).h(21).bg(t.border))
      .child(popover(view,"session-menu",arrow,sessionMenu(view,roles,mode,t),false,disabled)))
    .when(!mode.fold,el=>el.children(roles.slice(1).map(role=>roleControl(view,role,target,mode,t,disabled))))
    .child(h_flex().min_w(0).flex_1().items_center().px(mode.icons?0:8).gap(6)
      .when(!mode.icons && !status && Boolean(folder),el=>el.child(icon("folder",14,t.dim)))
      .when(!mode.icons,el=>el.child(div().min_w(0).truncate().text_size(11.5)
        .text_color(target.error || view.error?t.blocked:t.muted).tooltip(status || target.folder || "현재 터미널")
        .child(status || folder || ""))))
    .child(popover(view,"quota-menu",quota,usageMenu(view,rows,t),true))
    .child(div().w(1).h(20).bg(t.border))
    .child(control("role-model-settings-open",t).w(34).px(0)
      .tooltip("Herdr Customs 설정 · 역할별 모델 · 하네스 · 업데이트"+(update?" "+update+" 사용 가능":""))
      .accessibility_label("Herdr Customs 설정 열기"+(update?" · "+update+" 업데이트 가능":""))
      .on_click(()=>view.openModels()).child(div().relative().size(17).child(icon("settings",17,t.muted))
        .when(Boolean(update),el=>el.child(div().absolute().right(-4).top(-3).size(8).rounded_full()
          .border_1().border_color(t.chrome).bg(t.accent)))));
}
