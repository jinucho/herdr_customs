import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, TextView } from "gpui-base";
import { props, readTextFile, watchFolder, theme, settings, checking } from "herdr";

// herdr-math writes a manifest of Markdown, display math and lines with inline math.
// Formula SVGs live under the app folder and are tinted with the theme's text color.
const TEXT = 14;
const LINE = 22;
const PX_PER_PT = 1.55; // 10pt TeX next to 14px UI text
const DISPLAY_PX_PER_PT = 1.7;
const HEADING = { h1: 20, h2: 18, h3: 16, h4: 15, h5: 14, h6: 14 };

function dirname(path) {
  const i = path.lastIndexOf("/");
  return i > 0 ? path.slice(0, i) : path;
}

function time(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export default class MathView extends View {
  init(_props, cx) {
    this.file = props()?.file || null;
    this.doc = null;
    this.raw = null;
    this.error = null;
    this.width = 0;
    this.scroll = ScrollHandle.new();
    if (!this.file) return;
    this.reload(cx);
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        try {
          await watchFolder(dirname(this.file));
        } catch (_) {
          // Too many watches: fall back to a gentle poll.
          await new Promise((resolve) => cx.timer.after(2000, () => resolve()));
        }
        await this.load();
        cx.notify();
      }
    });
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      await this.load();
      cx.notify();
    });
  }

  async load() {
    let text;
    try {
      text = await readTextFile(this.file);
    } catch (e) {
      this.error = String(e);
      return;
    }
    if (text === this.raw) return;
    this.raw = text;
    if (text == null) {
      this.doc = null;
      return;
    }
    try {
      const doc = JSON.parse(text);
      const fresh = doc.id !== this.doc?.id;
      this.doc = doc;
      this.error = null;
      if (fresh) this.scroll.scroll_to_item(0);
    } catch (e) {
      this.error = "결과 파일을 읽지 못했습니다: " + e;
    }
  }

  render(cx) {
    const t = theme();
    const root = v_flex().id("math-root").size_full().bg(t.background).text_color(t.foreground)
      .text_size(TEXT).line_height(`${LINE}px`)
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.width) > 1) { this.width = size.width; cx.notify(); }
      });
    const doc = this.doc;
    if (!doc) {
      return root.p(16).gap(6)
        .child(div().font_semibold().child("수식 패널"))
        .child(div().text_color(t.muted).child(this.error || "터미널에서 herdr-math 파일.md 를 실행하면 여기에 풀이와 수식이 표시됩니다."));
    }
    const header = h_flex().px(14).py(6).gap(8).items_center().border_b(1).border_color(t.border).bg(t.chrome)
      .text_size(12).text_color(t.muted)
      .child(div().flex_1().truncate().text_color(t.foreground).font_semibold().child(doc.title || "수식"))
      .when(doc.failed > 0, (el) => el.child(div().text_color(t.blocked).child(`원문 표시 ${doc.failed}`)))
      .child(div().child(time(doc.at)));
    const body = v_flex().id("math-body").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
      .px(16).py(12).gap(10)
      .children((doc.blocks || []).map((b, i) => this.block(b, `${doc.id}-${i}`, t)));
    if (this.error) root.child(div().px(14).py(4).text_color(t.blocked).text_size(12).child(this.error));
    return root.child(header).child(body);
  }

  block(b, key, t) {
    if (b.type === "markdown") {
      return div().w_full().child(TextView.markdown(`md-${key}`, b.text).selectable(true).raw_html(false));
    }
    if (b.type === "display") {
      const inner = this.formula(b, DISPLAY_PX_PER_PT, t, true);
      return h_flex().id(`dm-${key}`).w_full().justify_center().py(4).overflow_x_scroll().child(inner);
    }
    if (b.type === "line") return this.line(b, key, t);
    return div();
  }

  // A rendered formula; unrenderable ones show their TeX source.
  formula(m, scale, t, display) {
    if (!m.svg) {
      const src = display ? `$$${m.tex}$$` : `$${m.tex}$`;
      return div().px(4).rounded(3).bg(t.raised).text_color(t.blocked).text_size(TEXT - 1).child(src);
    }
    let s = scale;
    const avail = this.width - 40;
    if (display && avail > 80 && m.w * s > avail) s = Math.max(scale * 0.6, avail / m.w);
    return svg(m.svg).w(m.w * s).h(m.h * s).flex_none().text_color(t.foreground);
  }

  line(b, key, t) {
    const size = HEADING[b.kind] || TEXT;
    const scale = PX_PER_PT * size / TEXT;
    const lineH = Math.round(size * LINE / TEXT);
    // Every item hangs from the same baseline: text sits on it, formulas drop by their depth.
    const descent = lineH - (lineH - size * 1.2) / 2 - size * 0.95;
    const depth = Math.max(descent, ...b.inlines.filter((r) => r.t === "math" && r.svg).map((r) => r.depth * scale));
    const items = [];
    b.inlines.forEach((r, i) => {
      if (r.t === "math") {
        const el = this.formula(r, scale, t, false);
        items.push(r.svg ? div().flex_none().pb(depth - r.depth * scale).child(el) : div().pb(Math.max(0, depth - descent)).child(el));
        return;
      }
      // Split into words so the line wraps around formulas.
      const words = r.text.match(/\s*\S+\s*|\s+/g) || [];
      words.forEach((w, j) => {
        let el = div().flex_none().h(lineH).pb(0).child(w.replace(/ /g, "\u00a0"));
        if (r.b || b.kind.startsWith("h")) el = el.font_semibold();
        if (r.i) el = el.italic();
        if (r.code) el = el.font_family(String(settings().font_family || "Menlo")).bg(t.raised);
        items.push(div().flex_none().pb(depth - descent).child(el));
      });
    });
    if (b.marker) {
      items.unshift(div().flex_none().pb(depth - descent)
        .child(div().h(lineH).min_w(b.kind === "ol" ? 24 : 16).text_color(t.muted).child(b.marker + "\u00a0")));
    }
    let el = h_flex().w_full().flex_wrap().items_end().text_size(size).line_height(`${lineH}px`).pl(b.indent * 16).children(items);
    if (b.kind === "quote") el = el.border_l(3).border_color(t.border).pl(10 + b.indent * 16).text_color(t.muted);
    if (b.kind.startsWith("h")) el = el.pt(4);
    return el;
  }
}
