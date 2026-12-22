import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { props, readTextFile, watchFolder, theme, checking, settings } from "herdr";

// Store the image origin in panel units. Pointer events arrive in window pixels.
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const origin = (pos, viewport, image, anchored) => image <= viewport
  ? anchored ? clamp(pos, 0, viewport-image) : (viewport-image)/2
  : clamp(pos, viewport-image, 0);

export default class MermaidView extends View {
  init(_props, cx) {
    this.file = props()?.file;
    this.width = this.height = this.index = 0;
    this.fit();
    if (!this.file || checking()) return;
    const dir = this.file.slice(0, Math.max(this.file.lastIndexOf("/"), this.file.lastIndexOf("\\")));
    cx.spawn(async cx => {
      for (;;) {
        const changed = watchFolder(dir).catch(() => new Promise(resolve => cx.timer.after(2000, resolve)));
        try {
          const doc = JSON.parse(await readTextFile(this.file, {on:null}));
          if (!doc?.charts?.length) throw Error("차트를 찾을 수 없습니다.");
          if (doc.id !== this.doc?.id || !doc.charts[this.index]) {
            this.index = 0;
            this.fit();
          }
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

  fit() {
    this.drag = null;
    this.anchored = false;
    this.x = this.y = this.zoom = 0;
  }

  render(cx) {
    const t = theme();
    const root = v_flex().id("mermaid-root").size_full().bg(t.background).text_color(t.foreground).text_size(12);
    if (!this.doc || this.error) return root.p(14).child(this.error || "Mermaid 차트 불러오는 중");
    const {title, charts} = this.doc;
    const item = charts[this.index];
    const fit = Math.min(1.5, Math.max(1,this.width-8)/item.w, Math.max(1,this.height-8)/item.h);
    const scale = this.zoom || fit;
    const unit = settings().zoom || 1;
    const w = item.w * scale, h = item.h * scale;
    this.x = origin(this.x, this.width, w, this.anchored);
    this.y = origin(this.y, this.height, h, this.anchored);
    const zoomTo = (value, point) => {
      const current = this.zoom || fit;
      const next = clamp(value, Math.min(fit,0.1), 4);
      if (next === current && point) return;
      // Preserve the image coordinate under the pointer, or the panel center
      // for toolbar buttons. A wheel burst can arrive before the next render.
      const x = point ? point.x/unit : this.width/2;
      const y = point ? point.y/unit : this.height/2;
      this.anchored = Boolean(point);
      this.x = origin(x + (this.x-x)*next/current, this.width, item.w*next, this.anchored);
      this.y = origin(y + (this.y-y)*next/current, this.height, item.h*next, this.anchored);
      this.zoom = next;
      this.drag = null;
    };
    const button = (key, label, tip, click) => div().id(key).h(24).px(6).rounded(3).flex_none()
      .flex().items_center().cursor_pointer().tooltip(tip).accessibility_label(tip)
      .hover(s => s.bg(t.hover)).on_click((_e,cx) => { click(); cx.notify(); }).child(label);
    const step = delta => { this.index = (this.index + delta + charts.length) % charts.length; this.fit(); };
    const bar = h_flex().px(8).py(5).items_center().gap(2).flex_none().bg(t.chrome).border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(title));
    if (charts.length > 1) bar
      .child(button("prev","‹","이전 차트",()=>step(-1)))
      .child(div().text_color(t.muted).child((this.index+1)+" / "+charts.length))
      .child(button("next","›","다음 차트",()=>step(1)));
    bar.child(button("smaller","−","축소 · 커서 기준은 Ctrl + 휠 아래로",()=>zoomTo(scale/1.25)))
      .child(button("natural",Math.round(scale*100)+"%","원래 크기",()=>zoomTo(1)))
      .child(button("larger","+","확대 · 커서 기준은 Ctrl + 휠 위로",()=>zoomTo(scale*1.25)))
      .child(button("fit","맞춤","패널에 맞추기",()=>this.fit()));
    const movable = w > this.width || h > this.height;
    const begin = (e, cx, dx=1, dy=1) => {
      if (!movable) return;
      cx.stop_propagation();
      this.drag = {start:e.position, x:this.x, y:this.y, dx, dy};
      cx.notify();
    };
    const end = (_e, cx) => {
      if (this.drag) {
        this.drag = null;
        cx.notify();
      }
    };
    const move = (e, cx) => {
      const drag = this.drag;
      if (!drag) return;
      if (e.pressed_button !== "left") return end(e,cx);
      if (w > this.width) this.x = origin(drag.x + (e.position.x-drag.start.x)*drag.dx/unit, this.width, w);
      if (h > this.height) this.y = origin(drag.y + (e.position.y-drag.start.y)*drag.dy/unit, this.height, h);
      cx.notify();
    };
    const body = div().id("viewport").relative().flex_1().min_h(0).w_full().bg("#171a20").overflow_hidden()
      .on_size_change((size,cx) => {
        const width = size.width/unit, height = size.height/unit;
        if (Math.abs(width-this.width)>0.5 || Math.abs(height-this.height)>0.5) {
          this.drag = null;
          this.anchored = false;
          this.width = width;
          this.height = height;
          cx.notify();
        }
      })
      .on_mouse_down("left",begin)
      .on_scroll_wheel((e,cx) => {
        if (e.modifiers.control) {
          cx.stop_propagation();
          if (!e.delta.y || !this.width || !this.height) return;
          const point = e.local_position ?? (e.bounds && e.position && {
            x:e.position.x-e.bounds.x, y:e.position.y-e.bounds.y
          });
          const steps = e.delta_lines?.y ? Math.sign(e.delta.y) : clamp(e.delta.y/100,-1,1);
          zoomTo((this.zoom || fit)*1.25**steps,point);
          cx.notify();
          return;
        }
        if (!movable) return;
        const horizontal = e.modifiers.shift || (h<=this.height && !e.delta.x);
        if (w > this.width) this.x = origin(this.x+(e.delta.x+(horizontal?e.delta.y:0))/unit, this.width, w);
        if (h > this.height) this.y = origin(this.y+(horizontal?0:e.delta.y)/unit, this.height, h);
        cx.stop_propagation();
        cx.notify();
      });
    if (movable) {
      if (this.drag) body.cursor_grabbing();
      else body.cursor_grab();
      if (body.on_window_mouse_move && body.on_window_mouse_up) {
        body.on_window_mouse_move(move).on_window_mouse_up("left",end);
      } else {
        body.on_mouse_move(move).on_mouse_up("left",end).on_hover((over,cx)=>{ if(!over) end(null,cx); });
      }
    }
    if (this.width && this.height) {
      body.child(div().absolute().left(this.x).top(this.y).w(w).h(h)
        .child(image(item.image).w(w).h(h).flex_none()));
      // Native scroll offsets are read-only. Keep draggable scroll thumbs in
      // sync with the same origin used by the wheel and the hand cursor.
      const thumb = (vertical, view, extent, offset) => {
        if (extent <= view || view < 44) return;
        const track = view-16;
        const length = Math.max(24,track*view/extent);
        const ratio = (view-extent)/(track-length);
        const at = 4+offset/ratio;
        const el = div().id(vertical?"pan-y":"pan-x").absolute().rounded(4)
          .bg(t.muted).opacity(0.65).hover(s=>s.opacity(1))
          .on_mouse_down("left",(e,cx)=>begin(e,cx,vertical?0:ratio,vertical?ratio:0));
        body.child(vertical ? el.right(3).top(at).w(7).h(length) : el.bottom(3).left(at).h(7).w(length));
      };
      thumb(false,this.width,w,this.x);
      thumb(true,this.height,h,this.y);
    }
    return root.child(bar).child(body);
  }
}
