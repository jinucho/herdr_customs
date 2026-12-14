import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { props, readTextFile, watchFolder, theme, checking } from "herdr";

export default class MermaidView extends View {
  init(_props, cx) {
    this.file = props()?.file;
    this.width = this.height = this.index = this.zoom = 0;
    if (!this.file || checking()) return;
    const dir = this.file.slice(0, Math.max(this.file.lastIndexOf("/"), this.file.lastIndexOf("\\")));
    cx.spawn(async cx => {
      for (;;) {
        const changed = watchFolder(dir).catch(() => new Promise(resolve => cx.timer.after(2000, resolve)));
        try {
          const doc = JSON.parse(await readTextFile(this.file, {on:null}));
          if (!doc?.charts?.length) throw Error("차트를 찾을 수 없습니다.");
          if (doc.id !== this.doc?.id) this.index = this.zoom = 0;
          this.doc = doc;
          this.error = null;
        } catch (e) {
          this.error = String(e);
        }
        cx.notify();
        await changed;
      }
    });
  }

  render(cx) {
    const t = theme();
    const root = v_flex().id("mermaid-root").size_full().bg(t.background).text_color(t.foreground).text_size(12);
    if (!this.doc || this.error) return root.p(14).child(this.error || "Mermaid 차트 불러오는 중");
    const {title, charts, id} = this.doc;
    const item = charts[this.index];
    const fit = Math.min(1.5, Math.max(1,this.width-8)/item.w, Math.max(1,this.height-8)/item.h);
    const scale = this.zoom || fit;
    const button = (key, label, tip, click) => div().id(key).h(24).px(6).rounded(3).flex_none()
      .flex().items_center().cursor_pointer().tooltip(tip).accessibility_label(tip)
      .hover(s => s.bg(t.hover)).on_click((_e,cx) => { click(); cx.notify(); }).child(label);
    const step = delta => { this.index = (this.index + delta + charts.length) % charts.length; this.zoom = 0; };
    const bar = h_flex().px(8).py(5).items_center().gap(2).flex_none().bg(t.chrome).border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(title));
    if (charts.length > 1) bar
      .child(button("prev","‹","이전 차트",()=>step(-1)))
      .child(div().text_color(t.muted).child((this.index+1)+" / "+charts.length))
      .child(button("next","›","다음 차트",()=>step(1)));
    bar.child(button("smaller","−","축소",()=>{ this.zoom = Math.max(Math.min(fit,0.1),scale/1.25); }))
      .child(button("natural",Math.round(scale*100)+"%","원래 크기",()=>{ this.zoom = 1; }))
      .child(button("larger","+","확대",()=>{ this.zoom = Math.min(4,scale*1.25); }))
      .child(button("fit","맞춤","패널에 맞추기",()=>{ this.zoom = 0; }));
    const w = item.w * scale, h = item.h * scale;
    const body = div().id("viewport").flex_1().min_h(0).w_full().bg("#171a20").overflow_hidden()
      .on_size_change((size,cx) => {
        if (Math.abs(size.width-this.width)>1 || Math.abs(size.height-this.height)>1) {
          this.width = size.width;
          this.height = size.height;
          cx.notify();
        }
      });
    if (this.width && this.height) body.child(div().id(id+"-"+this.index).size_full().overflow_scrollbar()
      .child(h_flex().w(Math.max(this.width,w)).h(Math.max(this.height,h)).justify_center().items_center()
        .child(image(item.image).w(w).h(h).flex_none())));
    return root.child(bar).child(body);
  }
}
