import { View, div } from "gpui-kit";
import { Button, Select, Popup, h_flex, v_flex } from "gpui-base";
import { shared, theme, props, closeOverlay, window as appWindow } from "herdr";
import { enabledHarnesses, harnessNames } from "./harnesses.js";

const pageSize = 10;
const formulaTooltip = "TPS = 출력 토큰 ÷ 소요 시간 (도구 실행·대기 포함)\nClaude 서브는 완료된 실행 하나를 한 건으로 세며, 첫 대화 기록부터 마지막 기록까지 측정합니다.\n최근 7일 평균은 총 출력 토큰 ÷ 각 실행의 소요 시간 합계입니다.";
const collectionTooltip = "1분마다 자동 갱신 · 환경당 선택한 CLI 또는 모델의 최근 100턴 표시";

const rate = (tokens, ms) => (ms > 0 ? (tokens * 1000 / ms).toFixed(1) : "—");
const count = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const pad = n => String(n).padStart(2, "0");

function time(ms, date = false) {
  const d = new Date(ms);
  const hm = pad(d.getHours()) + ":" + pad(d.getMinutes());
  return date ? pad(d.getMonth() + 1) + "/" + pad(d.getDate()) + " " + hm : hm;
}

function modelName(id) {
  return String(id || "—").split(" + ").map(s => {
    const claude = /^claude-(opus|sonnet|haiku|fable)-(\d+)-(\d+)$/.exec(s);
    if (claude) return claude[1][0].toUpperCase() + claude[1].slice(1) + " " + claude[2] + "." + claude[3];
    return s.replace(/^gpt-([\d.]+)-(astra|terra|sol)$/i, (_m, v, f) => "GPT-" + v + " " + f[0].toUpperCase() + f.slice(1));
  }).join(" + ");
}

function label(text, size, color) {
  return div().text_size(size).text_color(color).child(text);
}

function numeric(text, width, color, size = 12, bold = false) {
  return div().w(width).flex_none().text_right().text_size(size).text_color(color)
    .when(bold, el => el.font_semibold()).child(text);
}

function summaryItem(provider, states, t, model=null) {
  const data = states.flatMap(s => s.totals || []).filter(r => r.provider === provider && (!model || r.model===model));
  const sum = k => data.reduce((a, r) => a + r[k], 0);
  const n = sum("n");
  const tokens = sum("tokens");
  const ms = sum("ms");
  return v_flex().flex_1().min_w(0).gap(3)
    .child(h_flex().items_baseline().gap(8)
      .child(label(provider, 12, model?t.accent:t.foreground).font_medium())
      .child(h_flex().items_baseline().gap(4)
        .child(label(n && ms > 0 ? rate(tokens, ms) : "—", 16, t.foreground).font_semibold())
        .child(label("tok/s", 11, t.muted))))
    .child(label(n ? count(n) + "턴 · 출력 " + count(tokens) + " 토큰" : "집계된 턴 없음", 11, n ? t.muted : t.dim));
}

function statusChip(s, t) {
  const text = s.error
    ? (s.at ? "조회 실패 (" + time(s.at) + ")" : "조회 실패")
    : s.at
      ? (s.backlog ? "이력 수집 중" : time(s.at))
      : "수집 중";
  const detail = s.host + ": " + text
    + (typeof s.error === "string" && s.error ? "\n오류: " + s.error : "")
    + "\n" + collectionTooltip;
  return h_flex().px(7).py(2).rounded(4).gap(5).items_center()
    .bg(s.error ? t.selected : t.surface)
    .tooltip(detail)
    .child(div().w(6).h(6).rounded(3).bg(s.error || s.backlog || !s.at ? t.accent : t.muted))
    .child(label(s.host, 11, s.error ? t.accent : t.foreground).font_medium())
    .child(label(text, 11, s.error ? t.accent : t.muted));
}

function historyRow(r, t) {
  return h_flex().w_full().h(28).px(8).gap(8).items_center().border_b(1).border_color(t.border)
    .child(label(time(r.ended, true), 11.5, t.muted).w(86).flex_none())
    .child(label(r.provider, 11.5, t.muted).w(76).flex_none().truncate())
    .child(label(r.host, 11.5, t.muted).w(56).flex_none().truncate())
    .child(div().flex_1().min_w(0).tooltip(r.model || "모델 ID 없음")
      .child(label(modelName(r.model) + (r.subagent ? " · 서브" : ""), 12.5, t.foreground).truncate().font_medium()))
    .child(numeric(rate(r.tokens, r.ms), 64, t.foreground, 12, true))
    .child(numeric(count(r.tokens), 74, t.foreground, 12))
    .child(numeric((r.ms / 1000).toFixed(1) + "초", 62, t.muted, 11.5));
}

function emptyState(states, provider, totalCount, t) {
  let title = "표시할 완료 턴이 없습니다.";
  let hint = "CLI에서 턴이 완료되면 1분마다 자동으로 집계됩니다.";
  if (states.every(s => s.error)) {
    title = "턴 이력을 불러오지 못했습니다.";
    hint = "하단 상태 배지에서 환경별 오류를 확인해 주세요.";
  } else if (states.some(s => !s.at && !s.error)) {
    title = "완료된 턴을 불러오는 중입니다…";
    hint = "수집이 끝나면 최근 완료 턴이 자동으로 표시됩니다.";
  } else if (provider !== "전체" && totalCount > 0) {
    title = provider + "에서 완료된 턴이 없습니다.";
    hint = "상단 필터에서 전체를 선택해 다른 CLI 이력을 확인할 수 있습니다.";
  }
  return v_flex().flex_1().py(56).items_center().gap(4)
    .child(label(title, 13, t.foreground).font_medium())
    .child(label(hint, 11.5, t.muted));
}

export default class TpsReport extends View {
  init(_props,cx) {
    this.provider = "전체";
    this.models={};
    this.open=false;
    this.trigger=cx.focus_handle();
    this.options=cx.focus_handle();
    this.page = 0;
  }

  modelPicker(models,selected,t) {
    const all=this.provider==="전체",values=[null,...models];
    const setOpen=(open,cx)=>{
      this.open=open;
      this.highlight=Math.max(0,values.indexOf(selected));
      (open?this.options:this.trigger).focus();
      cx.notify();
    };
    const choose=(value,cx)=>{
      this.models[this.provider]=value;
      this.page=0;
      setOpen(false,cx);
    };
    const trigger=Button.new("tps-model").track_focus(this.trigger).tab_index(0)
      .w_full().h(26).px(8).rounded(5).border_1().border_color(selected?t.accent:t.border)
      .disabled(all || !models.length).bg(t.surface).hover(s=>s.bg(t.hover))
      .tooltip(all?"CLI를 선택하면 모델을 필터링할 수 있습니다.":selected || "전체 모델")
      .on_click((_e,cx)=>setOpen(!this.open,cx))
      .child(h_flex().w_full().items_center().gap(5)
        .child(label(selected?modelName(selected):"전체 모델",11.5,all?t.dim:t.foreground).flex_1().min_w(0).truncate())
        .child(label("▾",11,t.muted)));
    const list=v_flex().id("tps-model-options").role("list_box").track_focus(this.options)
      .w(224).max_h(210).overflow_y_scroll().p(4).bg(t.popover).rounded(6)
      .on_key_down((e,cx)=>{
        if(e.key==="down")this.highlight=Math.min(values.length-1,this.highlight+1);
        else if(e.key==="up")this.highlight=Math.max(0,this.highlight-1);
        else if(e.key==="enter")choose(values[this.highlight],cx);
        else if(e.key==="escape")setOpen(false,cx);
        else return;
        cx.stop_propagation();cx.notify();
      })
      .children(values.map((v,i)=>h_flex().id("tps-model-"+i).role("list_box_option")
        .aria_selected(v===selected).flex_none().h(29).px(7).gap(6).rounded(4).items_center().cursor_pointer()
        .when(i===this.highlight,el=>el.bg(t.selected)).hover(s=>s.bg(t.hover))
        .tooltip(v || "전체 모델").on_click((_e,cx)=>choose(v,cx))
        .child(label(v===selected?"✓":"",12,t.accent).w(12))
        .child(label(v?modelName(v):"전체 모델",12,t.foreground).truncate())));
    return Select.new("tps-model-select").w(168).flex_none().open(this.open).disabled(all || !models.length)
      .accessibility_label("모델 필터").track_focus(this.trigger).content_focus_handle(this.options)
      .on_open_change(setOpen).on_confirm((_e,cx)=>choose(values[this.highlight],cx))
      .child(Popup.new("tps-model-popup",trigger).anchor("bottom_left").when(this.open,el=>el.content(list)));
  }

  render() {
    const t = theme();
    const providers=enabledHarnesses().map(id=>harnessNames[id]);
    const filters=providers.length===1 ? providers : ["전체", ...providers];
    if (!filters.includes(this.provider)) {
      this.provider=filters[0]; this.open=false; this.page=0;
    }
    const hosts = appWindow()?.platform === "macos" ? ["Mac"] : (shared("herdr.turn-tps.hosts") || ["Windows", "WSL"]);
    const states = hosts.map(host => ({ host, ...(shared("herdr.turn-tps." + host) || {}) }));
    const models=[...new Set(states.flatMap(s=>s.totals || []).filter(r=>r.provider===this.provider && r.model)
      .map(r=>r.model))].sort();
    const model=models.includes(this.models[this.provider])?this.models[this.provider]:null;
    const history = states.flatMap(s => (s.rows || []).filter(r=>providers.includes(r.provider))
      .map(r => ({ ...r, host: s.host })));
    const allRows = history.filter(r => !r.position || r.position<=100);
    const rowsFor = p => {
      if (p==="전체") return allRows;
      const selected=this.models[p];
      if (selected && history.some(r=>r.provider===p && r.model===selected))
        return history.filter(r=>r.provider===p && r.model===selected);
      return allRows.filter(r=>r.provider===p);
    };
    const rows = rowsFor(this.provider).sort((a, b) => b.ended - a.ended);
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    const page = Math.min(this.page, pages - 1);
    const visible = rows.slice(page * pageSize, (page + 1) * pageSize);
    const rangeText = rows.length
      ? (page * pageSize + 1) + "–" + (page * pageSize + visible.length) + " / " + count(rows.length) + "턴"
      : "0턴";

    const button = (id, title, onClick, disabled = false) => Button.new(id).h(24).px(8).rounded(4)
      .text_size(11.5).text_color(disabled ? t.dim : t.foreground).disabled(disabled)
      .hover(s => s.bg(t.hover)).accessibility_label(title).on_click(onClick).child(title);

    return v_flex().size_full().px(22).py(14).bg(t.popover).text_color(t.foreground)
      .child(h_flex().h(28).items_center().justify_between()
        .child(h_flex().items_center().gap(8)
          .child(label("턴 TPS 리포트", 15.5, t.foreground).font_semibold())
          .child(div().px(7).py(2).rounded(4).bg(t.surface).tooltip(formulaTooltip)
            .child(label("산식 · 측정 기준", 11, t.muted))))
        .child(button("close", "닫기", () => closeOverlay(props().overlay))))
      .child(div().h(8))
      .child(h_flex().h(46).items_center().gap(16).border_b(1).border_color(t.border)
        .child(v_flex().w(84).flex_none().gap(2).tooltip(formulaTooltip)
          .child(label("최근 7일", 12, t.foreground).font_medium())
          .child(label("가중 평균", 11, t.muted)))
        .children(providers.map(p=>summaryItem(p,states,t,p===this.provider?model:null))))
      .child(div().h(10))
      .child(h_flex().h(30).items_center().justify_between()
        .child(h_flex().items_center().gap(8)
          .child(h_flex().px(3).py(3).rounded(6).bg(t.surface).gap(2)
            .children(filters.map(p => {
              const active = this.provider === p;
              const title = p + " " + count(rowsFor(p).length);
              return Button.new("filter-" + p).h(24).px(9).rounded(4).text_size(11.5)
                .text_color(active ? t.accent : t.muted)
                .when(active, b => b.bg(t.selected))
                .hover(s => s.bg(t.hover))
                .accessibility_label(p + " 필터")
                .on_click((_e, cx) => { this.provider = p; this.page = 0; this.open=false; cx.notify(); })
                .child(title);
            })))
          .child(this.modelPicker(models,model,t)))
        .child(label(rangeText, 11.5, t.muted)))
      .child(div().h(6))
      .child(h_flex().h(26).px(8).gap(8).items_center().border_b(1).border_color(t.border)
        .child(label("완료 시각", 11, t.muted).font_medium().w(86).flex_none())
        .child(label("CLI", 11, t.muted).font_medium().w(76).flex_none())
        .child(label("환경", 11, t.muted).font_medium().w(56).flex_none())
        .child(label("모델", 11, t.muted).font_medium().flex_1().min_w(0))
        .child(div().w(64).flex_none().tooltip(formulaTooltip)
          .child(numeric("tok/s", 64, t.muted, 11).font_medium()))
        .child(numeric("출력 토큰", 74, t.muted, 11).font_medium())
        .child(numeric("소요 시간", 62, t.muted, 11).font_medium()))
      .child(v_flex().flex_1().min_h(0)
        .children(visible.map(r => historyRow(r, t)))
        .when(!rows.length, el => el.child(emptyState(states, this.provider, allRows.length, t))))
      .child(div().h(6))
      .child(h_flex().h(28).items_center().justify_between()
        .child(h_flex().flex_1().min_w(0).gap(6).items_center().tooltip(collectionTooltip)
          .children(states.map(s => statusChip(s, t)))
          .child(label("1분마다 갱신", 11, t.dim).truncate()))
        .child(h_flex().gap(4).items_center()
          .child(button("previous", "이전", (_e, cx) => { this.page = page - 1; cx.notify(); }, page === 0))
          .child(label((page + 1) + " / " + pages, 11.5, t.muted).px(6))
          .child(button("next", "다음", (_e, cx) => { this.page = page + 1; cx.notify(); }, page + 1 >= pages))));
  }
}
