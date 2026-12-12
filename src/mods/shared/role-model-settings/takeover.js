import { div, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { closeOverlay, props } from "herdr";

const names={claude:"Claude Code",codex:"Codex",agy:"agy"};

function taskRow(view,row,t) {
  const selected=view.selectedTicket===row.ticket;
  const date=new Date(row.updated);
  const when=(date.getMonth()+1)+"/"+date.getDate()+" "+date.getHours()+":"+String(date.getMinutes()).padStart(2,"0");
  const source=names[row.agent?.split(":")[0]] || "기존 세션";
  const title=(row.preview || "위임 기록").replace(/\s+/g," ").trim();
  const info=when+"   ·   "+source+"   ·   "+row.owner+"   ·   위임 "+row.jobs+"건"+(row.automatic_at?"   ·   자동 기록":"");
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
  const selected=view.contexts.find(row=>row.ticket===view.selectedTicket);
  const disabled=!selected || view.saving || view.loading;
  return v_flex().size_full().p(18).gap(12).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().justify_between()
      .child(div().font_semibold().text_size(16).child("메인 작업 인수"))
      .child(Button.new("contexts-close").size(28).rounded(5).accessibility_label("닫기").tooltip("닫기")
        .hover(s=>s.bg(t.hover)).on_click(()=>closeOverlay(props().overlay))
        .child(svg("mods/workspace-chrome/x.svg").size(16).text_color(t.muted))))
    .child(div().text_size(12).truncate().text_color(t.muted).tooltip(view.dialog.folder).child(view.dialog.folder))
    .when(Boolean(view.error),el=>el.child(div().text_size(12).text_color(t.blocked).child(view.error)))
    .child(v_flex().id("context-list").min_h(0).flex_1().overflow_y_scroll().gap(6)
      .when(!view.contexts.length && !view.error,el=>el.items_center().justify_center().text_size(13)
        .text_color(t.muted).child(view.loading?"작업을 확인하는 중…":"이 폴더에 저장된 작업이 없습니다."))
      .children(view.contexts.map(row=>taskRow(view,row,t))))
    .when(view.contexts.length>0,el=>el.child(v_flex().gap(10).pt(12).border_t(1).border_color(t.border)
      .child(div().text_size(12).text_color(t.muted).child(selected
        ?"선택한 작업의 요약과 이후 회신을 받을 메인을 고르세요.":"인수할 작업을 먼저 선택하세요."))
      .child(h_flex().gap(8).children(Object.entries(names).map(([id,label])=>
        Button.new("claim-"+id).flex_1().h(36).rounded(6).border_1().border_color(t.border)
          .text_color(disabled?t.dim:t.foreground).bg(t.surface).disabled(disabled)
          .hover(s=>s.bg(t.hover)).focus(s=>s.border_color(t.accent)).text_size(13)
          .accessibility_label(label+"로 인수")
          .on_click((_event,cx)=>{if(!disabled)view.submitPick(selected.ticket,id,cx);}).child(label))))));
}
