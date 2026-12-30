import { div } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { closeOverlay, props } from "herdr";
import { requestUpdate, updateBadge } from "./update-client.js";
import { enabledHarnesses, harnessNames, toggleHarness } from "./harnesses.js";

export function refreshUpdate(view, cx, action="status", ...args) {
  if (view.updateBusy) return;
  view.updateBusy = action;
  view.updateError = "";
  view.confirmUpdate = null;
  cx.notify();
  cx.spawn(async cx => {
    try {
      const state = await requestUpdate(action, ...args);
      view.updateState = state;
      if (state.running) cx.timer.after(2000, cx=>refreshUpdate(view,cx,"poll"));
      else if (action==="poll") cx.timer.after(100, cx=>refreshUpdate(view,cx));
    } catch (e) {
      view.updateError = String(e.message || e).slice(0,240);
    } finally {
      view.updateBusy = null;
      cx.notify();
    }
  });
}

export function settingsTabs(view,t) {
  const tab=(id,title,active)=>Button.new("settings-"+id).h(34).px(13).rounded(5)
    .text_size(13).text_color(active?t.foreground:t.muted).disabled(Boolean(view.saving || view.harnessBusy || view.syncBusy))
    .when(active,el=>el.bg(t.selected)).hover(el=>el.bg(t.hover))
    .on_click((_e,cx)=>{
      if (active || view.saving || view.harnessBusy || view.syncBusy) return;
      view.openRole=null;
      view.confirmUpdate=null;
      view.updatesOpen=id==="updates";
      view.harnessOpen=id==="harnesses";
      view.syncOpen=id==="sync";
      if (view.syncOpen) view.openSync(cx);
      else if (view.harnessOpen) refreshHarnesses(view,cx);
      else if (view.updatesOpen) refreshUpdate(view,cx);
      else if (!view.modelsStarted || view.selectionChanged) view.load(cx);
      cx.notify();
    }).child(h_flex().items_center().gap(6).child(title)
      .when(id==="updates" && Boolean(updateBadge()),el=>el.child(div().size(6).rounded_full().bg(t.accent))));
  return h_flex().items_center().gap(3)
    .child(tab("models","역할별 모델",!view.updatesOpen && !view.harnessOpen && !view.syncOpen))
    .child(tab("harnesses","하네스",view.harnessOpen))
    .child(tab("sync","동기화",view.syncOpen))
    .child(tab("updates","업데이트",view.updatesOpen));
}

function stamp(seconds) {
  if (!seconds) return "아직 확인하지 않음";
  const d=new Date(seconds*1000);
  return (d.getMonth()+1)+"/"+d.getDate()+" "+d.getHours()+":"+String(d.getMinutes()).padStart(2,"0")+" 확인";
}

export function updatesDialog(view,t) {
  const s=view.updateState, busy=Boolean(view.updateBusy || s?.running);
  const error=view.updateError || s?.error;
  const button=(id,label,fn,primary=false,disabled=busy)=>Button.new("update-"+id)
    .h(32).px(10).rounded(5).text_size(12).disabled(disabled)
    .bg(primary?t.solid:t.surface).text_color(primary?t.solid_foreground:t.foreground)
    .hover(el=>el.opacity(0.82)).on_click((_e,cx)=>fn(cx)).child(label);
  const option=(key,title)=>Button.new("update-"+key).h(29).px(5).rounded(5).disabled(busy)
    .hover(el=>el.bg(t.hover)).accessibility_label(title+(s[key]?" 켜짐":" 꺼짐"))
    .on_click((_e,cx)=>refreshUpdate(view,cx,key+(s[key]?"-off":"-on")))
    .child(h_flex().gap(7).items_center()
      .child(div().size(14).rounded(4).border_1().border_color(s[key]?t.accent:t.border)
        .flex().items_center().justify_center()
        .when(s[key],el=>el.child(div().size(8).rounded(2).bg(t.accent))))
      .child(title));
  const confirm=view.confirmUpdate;
  const prepare=(action,target)=>cx=>{view.confirmUpdate={action,target};cx.notify();};
  const close=()=>closeOverlay(props().overlay);
  const next=s?.latest.version;
  const desktop=s?.platform==="windows" || view.platform==="windows" || s?.distro ? "Windows" : "macOS";
  const platform=s?.distro?"Windows  ·  WSL "+s.distro+" "+(s.backend || "확인 필요"):desktop;
  const details=s?.details || [];
  const files=new Set(details.map(row=>(row.wsl?"WSL ":"")+row.file));
  const issues=[...(s?.conflicts || []),...(s?.issues || []).filter(msg=>!files.has(msg))];
  const note=s?.running?"사전 검사 및 설치 중… 창을 닫아도 계속됩니다."
    :view.updateBusy==="check"?"새 버전을 확인하는 중…"
    :s?.newer?next+(s.skipped?" 알림을 건너뛰었습니다.":s.later?" 알림을 하루 미뤘습니다.":" 버전을 설치할 수 있습니다.")
    :details.length?"설치 파일이 원본과 다릅니다. 복구 전에 변경 내용을 확인하세요."
    :s?.result || (!next?"업데이트를 확인해 주세요.":next===s.current.version?"최신 버전을 사용 중입니다.":"정식 배포보다 앞선 버전입니다.");
  const status=v_flex().id("customs-updates").min_h(0).flex_1().overflow_y_scroll().gap(12);
  if (error) status.child(div().text_color(t.blocked).child(error));
  if (!s && !error) status.child("설치 상태 확인 중…");
  if (s) {
    status.child(v_flex().flex_none().p(14).rounded(8).gap(8).bg(t.surface)
      .child(h_flex().items_center().justify_between()
        .child(div().text_size(16).font_semibold().tooltip(s.current.commit || "로컬 설치")
          .child("Herdr Customs   "+s.current.version))
        .child(div().text_color(t.muted).child(platform)))
      .when(!error || Boolean(s.newer || s.running),el=>el.child(div().text_color(s.newer?t.accent:t.foreground).child(note)))
      .child(h_flex().justify_between().text_size(11.5).text_color(t.muted)
        .child("최신  "+(next || "—")+"    ·    "+stamp(s.checked))
        .child(Object.entries(s.versions).map(([k,v])=>k+" "+v).join("   ·   "))));
    if (s.desktopBase) {
      const host=s.versions?.Herdr;
      const pending=host && host!=="확인 불가" && host!==s.desktopBase;
      status.child(div().text_color(s.desktopWarning?t.blocked:t.muted)
        .child("화면 기준  ·  Herdr "+s.desktopBase+(pending?"   ·   지금 확인을 눌러 화면 갱신":"")));
      if (s.desktopWarning) status.child(div().text_color(t.blocked).child(s.desktopWarning));
    }
    if (issues.length) status.child(div().text_color(t.blocked).tooltip(issues.join(" · "))
      .child("확인 필요  ·  "+issues.slice(0,3).join(" · ")+(issues.length>3?" 외 "+(issues.length-3)+"건":"")));
    if (details.length) {
      const expanded=details.some(row=>row.diff);
      status.child(h_flex().items_center().gap(6).flex_none()
        .child(div().flex_1().font_semibold().child("설치 파일 점검  "+details.length+"건"))
        .when(details.some(row=>row.reason==="내용 변경"),el=>el.child(
          button("compare",expanded?"비교 닫기":"원본과 비교",cx=>refreshUpdate(view,cx,expanded?"status":"compare"))))
        .when(Boolean(s.current.commit),el=>el.child(button("repair","현재 버전 복구",prepare("repair",s.current)))));
      for (const row of details) {
        const host=row.wsl?"WSL":desktop;
        status.child(h_flex().items_center().gap(8).flex_none()
          .child(div().text_color(t.muted).child(host))
          .child(div().flex_1().truncate().tooltip(row.path).child(row.file))
          .child(div().text_color(t.blocked).child(row.reason)));
        if (row.diff) status.child(v_flex().flex_none().p(10).bg(t.surface).text_size(11.5).gap(2)
          .children(row.diff.split("\n").map(line=>div().text_color(line.startsWith("+")?t.ansi2:line.startsWith("-")?t.blocked:t.muted)
            .child(line || " "))));
      }
    }
    if (s.reviews?.length) status.child(v_flex().flex_none().gap(3).text_size(11.5).text_color(t.muted)
      .child("이전 공통 지침 수정 내역 보관  ·  "+s.reviews.join(", "))
      .child((s.distro?"WSL "+s.distro+"  ·  ":"")+"~/.local/state/herdr-customs/prompt-reviews/"));
    if (s.newer) {
      const reminder=(id,title)=>button(id,title,cx=>refreshUpdate(view,cx,id,next));
      status.child(h_flex().gap(8).items_center()
        .when(s.skipped || s.later,el=>el.child(reminder("remind","다시 알리기")))
        .when(!s.skipped && !s.later,el=>el.child(reminder("later","하루 뒤 알림")).child(reminder("skip","이 버전 건너뛰기"))));
    }
    status.child(h_flex().items_center().gap(16)
      .child(option("auto","6시간마다 자동 확인")).child(option("alerts","새 버전 알림")));
    status.child(div().h(1).flex_none().bg(t.border));
    status.child(h_flex().justify_between().items_center()
      .child(div().font_semibold().child("변경 이력"))
      .child(button("history",view.fullHistory?"접기":"이전 버전",cx=>{view.fullHistory=!view.fullHistory;cx.notify();})));
    for (const row of s.history.slice(0,view.fullHistory?12:1)) {
      status.child(v_flex().flex_none().gap(5).text_color(t.muted)
        .child(div().font_semibold().child(row.version))
        .children(row.notes.map(text=>div().child("•  "+text))));
    }
    if (s.previous || (!details.length && s.issues.length && s.current.commit)) {
      status.child(h_flex().items_center().gap(8)
        .when(Boolean(s.previous),el=>el.child(button("rollback",s.previous?.version+" 버전으로 복귀",prepare("rollback",s.previous))))
        .when(Boolean(!details.length && s.issues.length && s.current.commit),el=>el.child(button("repair","현재 버전 복구",prepare("repair",s.current)))));
    }
  }
  const footer=h_flex().items_center().gap(8).flex_none();
  if (confirm) {
    footer.child(div().flex_1().text_size(12).child(confirm.action==="repair"
      ? "변경 파일을 백업한 뒤 "+confirm.target.version+" 원본을 다시 설치합니다. 개인 설정은 유지됩니다."
      : confirm.target.version+" 버전을 검사하고 백업 후 적용합니다."))
      .child(button("cancel","취소",cx=>{view.confirmUpdate=null;cx.notify();}))
      .child(button("apply","적용",cx=>refreshUpdate(view,cx,confirm.action,confirm.target.version,confirm.target.commit),true));
  } else {
    footer.child(button("check",view.updateBusy==="check"?"확인 중…":"지금 확인",cx=>refreshUpdate(view,cx,"check")))
      .child(div().flex_1())
      .child(button("close","닫기",close,false,false))
      .when(Boolean(s?.newer),el=>el.child(button("install","업데이트",prepare("install",s.latest),true,busy || Boolean(s.conflicts.length))));
  }
  return v_flex().size_full().p(20).gap(14).text_size(12.5).bg(t.popover).text_color(t.foreground)
    .child(settingsTabs(view,t)).child(status).child(footer);
}

function managerBusy(view,row) {
  return ["Homebrew","npm","WinGet"].includes(row.method) &&
    view.harnessRows.some(other=>other!==row && other.pending==="update" && other.method===row.method);
}

function canUpdate(view,row) {
  return row.token && !row.pending && !["current","ahead"].includes(row.status) && !managerBusy(view,row);
}

export function refreshHarnesses(view,cx,row=null,keep=false) {
  if (row ? !canUpdate(view,row) : view.harnessBusy && !keep) return;
  const host=view.harnessHost;
  if (!row) view.harnessRows=enabledHarnesses().map(id=>
    (keep && view.harnessRows?.find(item=>item.id===id)) || {id,name:harnessNames[id],pending:"new"});
  for (const item of row?[row]:view.harnessRows.filter(r=>r.pending==="new")) {
    item.pending=row?"update":"check";
    item.message="";
    item.failed=false;
    cx.spawn(async cx=>{
      try {
        if (row) {
          const result=await requestUpdate("harnesses",host,item.id,item.token);
          item.message=result.message;
          item.failed=result.failed;
        }
        const result=await requestUpdate("harnesses",host,"check",item.id);
        const next=result.rows.find(r=>r.id===item.id);
        if (!next) throw Error("설치 정보를 다시 확인하세요.");
        Object.assign(item,{latest:"",channel:"",status:"",command:""},next);
      } catch (e) {
        item.failed=true;
        item.message=String(e.message || e).slice(0,200);
        item.token="";
        item.status="unknown";
        item.latest="";
      } finally {
        item.pending=null;
        view.harnessBusy=view.harnessRows.some(r=>r.pending);
        cx.notify();
      }
    });
  }
  view.harnessBusy=view.harnessRows.some(r=>r.pending);
  cx.notify();
}

export function harnessDialog(view,t) {
  const busy=Boolean(view.harnessBusy), host=view.harnessHost;
  const action=(id,label,fn,disabled=busy)=>Button.new("harness-"+id).h(32).px(11).rounded(5)
    .disabled(disabled).text_size(12).bg(t.surface).text_color(t.foreground)
    .hover(el=>el.bg(t.hover)).focus(el=>el.bg(t.selected)).on_click((_e,cx)=>fn(cx)).child(label);
  const switchHost=(key,label)=>action(key,label,cx=>{
    if (busy || key===host) return;
    view.harnessHost=key;
    view.harnessRows=[];
    refreshHarnesses(view,cx);
  }).when(key===host,el=>el.bg(t.selected).text_color(t.accent));
  const list=v_flex().id("harness-list").flex_1().min_h(0).overflow_y_scroll().gap(8);
  for (const row of view.harnessRows || []) {
    const available=row.status==="available", unknown=row.status==="unknown";
    const active=Boolean(canUpdate(view,row));
    const label=row.pending==="check"?"확인 중…":row.pending?"업데이트 중…"
      :row.status==="current"?"최신":row.status==="ahead"?"현재 버전이 높음"
      :managerBusy(view,row)?"관리 도구 사용 중":!row.token?"확인 필요"
      :unknown?"직접 업데이트":"업데이트";
    const version=available?row.version+" → "+row.latest:row.version;
    const method=row.method==="APT"?"APT 로컬 목록":row.method;
    const detail=[version,method,unknown?"최신 버전 확인 불가":row.channel?row.channel+" 채널":""].filter(Boolean).join("  ·  ");
    const tip=[row.path,row.latest?"배포 버전 "+row.latest:"",row.reason || row.command].filter(Boolean).join("\n");
    list.child(h_flex().flex_none().items_center().p(12).gap(14).rounded(7).bg(t.surface)
      .child(v_flex().min_w(0).flex_1().gap(5)
        .child(h_flex().items_center().gap(12)
          .child(div().text_size(14).font_semibold().child(row.name))
          .child(div().min_w(0).truncate().text_size(12).text_color(available?t.accent:unknown?t.working:t.muted)
            .tooltip(tip).child(detail)))
        .child(div().text_size(11.5).truncate().text_color(row.reason?t.working:t.muted)
          .tooltip(tip).child(row.reason || row.path || (row.pending?"설치 경로와 버전 확인 중…":"다시 확인을 눌러주세요.")))
        .when(Boolean(row.message),el=>el.child(div().text_size(11.5).truncate()
          .text_color(row.failed?t.blocked:t.muted).tooltip(row.message).child(row.message))))
      .child(action(row.id,label,cx=>refreshHarnesses(view,cx,row),!active)
        .accessibility_label(row.name+" "+label).tooltip(tip)
        .when(active,el=>el.bg(t.selected).text_color(t.accent))));
  }
  const rows=view.harnessRows || [];
  const count=rows.filter(r=>r.pending==="update").length;
  const selected=enabledHarnesses();
  const choices=Object.entries(harnessNames).map(([id,name])=>{
    const on=selected.includes(id), last=on && selected.length===1;
    return action("use-"+id,(on?"✓  ":"")+name,cx=>{
      if (last || count) return;
      toggleHarness(id);
      view.selectionChanged=true;
      refreshHarnesses(view,cx,null,true);
    },last || count>0).accessibility_label(name+(on?" 사용 중":" 사용 안 함"))
      .tooltip(last?"하네스를 한 개 이상 선택하세요.":name+(on?" 숨기기":" 사용하기"))
      .when(on,el=>el.bg(t.selected).text_color(t.accent));
  });
  const message=count?count+"개 업데이트 중 · 같은 패키지 관리자는 한 번에 하나씩 실행합니다."
    :busy?"설치 버전과 배포 버전을 비교하고 있습니다…"
    :rows.some(r=>r.status==="unknown")?"조회하지 못한 버전은 다시 확인하거나 직접 업데이트할 수 있습니다."
    :"선택한 환경의 CLI만 업데이트합니다. 실행 중인 세션은 그대로 유지됩니다.";
  return v_flex().size_full().p(20).gap(14).bg(t.popover).text_color(t.foreground).text_size(12.5)
    .child(settingsTabs(view,t))
    .child(h_flex().flex_none().gap(7).items_center()
      .child(div().font_semibold().child("사용할 하네스")).children(choices))
    .child(div().text_size(11.5).text_color(t.muted).child(
      (view.distro?"Windows와 WSL 공통 · ":"")+"한도, TPS, 모델 목록에 바로 적용됩니다. 저장된 역할은 유지됩니다."))
    .child(h_flex().gap(7).items_center()
      .when(!view.distro,el=>el.child(div().font_semibold().child(view.platform==="windows"?"Windows":"macOS")))
      .when(Boolean(view.distro),el=>el.child(switchHost("desktop","Windows")).child(switchHost("wsl","WSL · "+view.distro)))
      .child(div().flex_1()).child(action("scan","다시 확인",cx=>refreshHarnesses(view,cx))))
    .child(list)
    .child(h_flex().gap(10).items_center()
      .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(message))
      .child(action("close","닫기",()=>closeOverlay(props().overlay),false)));
}
