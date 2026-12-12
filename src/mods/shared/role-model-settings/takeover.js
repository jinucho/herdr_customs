import { div, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { closeOverlay, props } from "herdr";

const names={claude:"Claude Code",codex:"Codex",agy:"agy"};

function taskRow(view,row,t) {
  const selected=view.selectedTicket===row.ticket;
  const date=new Date(row.updated);
  const when=(date.getMonth()+1)+"/"+date.getDate()+" "+date.getHours()+":"+String(date.getMinutes()).padStart(2,"0");
  const source=names[row.provider || row.agent?.split(":")[0]] || "이전 기록";
  const title=(row.preview || "위임 기록").replace(/\s+/g," ").trim();
  const info=[when,source,row.manual?"직접 저장":row.automatic_at?"자동 기록":null,row.jobs?"위임 "+row.jobs+"건":null].filter(Boolean).join("   ·   ");
  return Button.new("task-"+row.ticket).h(62).w_full().flex_none().px(12).rounded(6)
    .border_1().border_color(selected?t.accent:t.border).bg(selected?t.selected:t.surface)
    .accessibility_label(title+" · "+info+(selected?" · 선택됨":"")).tooltip(title)
    .disabled(view.saving).focus(s=>s.border_color(t.accent)).hover(s=>s.bg(t.hover))
    .on_click((_event,cx)=>{view.selectedTicket=row.ticket;cx.notify();})
    .child(h_flex().w_full().items_center().gap(10)
      .child(div().size(14).rounded_full().border_1().border_color(selected?t.accent:t.dim)
        .flex().items_center().justify_center().flex_none()
        .when(selected,el=>el.child(div().size(8).rounded_full().bg(t.accent))))
      .child(v_flex().min_w(0).flex_1().gap(5)
        .child(div().truncate().text_size(13).text_color(t.foreground).child(title))
        .child(div().truncate().text_size(11.5).text_color(t.muted).child(info)))
      .when(row.unconfirmed>0,el=>el.child(div().flex_none().text_size(11.5).text_color(t.working)
        .child("미확인 "+row.unconfirmed+"건"))));
}

export function takeoverDialog(view,t) {
  const history=!!view.historyOnly;
  const selected=!history && view.contexts.find(row=>row.ticket===view.selectedTicket);
  const disabled=(!history && !selected) || view.saving || view.loading;
  const hint=history?"대화를 찾을 CLI를 고르세요.":!selected?"이어갈 작업을 먼저 선택하세요.":selected.native
    ?"재개는 원래 대화, 인수는 새 대화로 열립니다. 둘 다 위임 회신을 이어받습니다."
    :"원래 대화를 확인할 수 없어 저장된 기록과 위임을 새 메인에 전달합니다.";
  const choice=([id,label])=>{
    const resume=selected?.native && selected.provider===id;
    const title=label+(selected?(resume?" · 재개":" · 인수"):"");
    return Button.new("claim-"+id).flex_1().h(36).rounded(6).border_1().border_color(resume?t.accent:t.border)
      .text_color(disabled?t.dim:resume?t.accent:t.foreground).bg(resume?t.selected:t.surface).disabled(disabled)
      .hover(s=>s.bg(t.hover)).focus(s=>s.border_color(t.accent)).text_size(13)
      .accessibility_label(title).on_click((_event,cx)=>{
        if(disabled)return;
        if(history && id==="agy"){view.mode="agy-history";view.loadHistory(cx);return;}
        view.submitPick(history?"history":selected.ticket,id,cx,resume?selected.conversation:null);
      }).child(title);
  };
  const body=v_flex().min_h(0).flex_1().gap(6);
  const panel=history ? body.items_center().justify_center()
    .child(div().text_size(14).child("CLI에 저장된 다른 대화 열기"))
    .child(div().text_size(12).text_color(t.muted).child("대화를 직접 찾습니다. 기존 위임은 이동하지 않습니다."))
    : body.id("context-list").overflow_y_scroll()
    .when(!view.contexts.length && !view.error,el=>el.items_center().justify_center().text_size(13)
      .text_color(t.muted).child(view.loading?"메인 대화를 확인하는 중…":"저장된 작업이 없습니다. CLI 기록에서 대화를 찾아보세요."))
    .children(view.contexts.map(row=>taskRow(view,row,t)));
  return v_flex().size_full().p(18).gap(12).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().gap(6)
      .child(div().flex_1().font_semibold().text_size(16).child("메인 작업 이어가기"))
      .child(Button.new("toggle-history").h(26).px(9).rounded(5).text_size(12).text_color(t.muted)
        .disabled(view.loading || view.saving).hover(s=>s.bg(t.hover))
        .on_click((_e,cx)=>{view.historyOnly=!history;cx.notify();}).child(history?"작업 목록":"CLI 기록"))
      .child(Button.new("contexts-close").size(28).rounded(5).accessibility_label("닫기").tooltip("닫기")
        .hover(s=>s.bg(t.hover)).on_click(()=>closeOverlay(props().overlay))
        .child(svg("mods/workspace-chrome/x.svg").size(16).text_color(t.muted))))
    .child(div().text_size(12).truncate().text_color(t.muted).tooltip(view.dialog.folder).child(view.dialog.folder))
    .when(Boolean(view.error),el=>el.child(div().text_size(12).text_color(t.blocked).child(view.error)))
    .child(panel)
    .when(history || view.contexts.length>0,el=>el.child(v_flex().gap(10).pt(12).border_t(1).border_color(t.border)
      .child(div().text_size(12).truncate().text_color(t.muted).child(hint))
      .child(h_flex().gap(8).children(Object.entries(names).map(choice)))));
}
