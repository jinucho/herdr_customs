// Modified from Herdr App v0.1.15 for WSL home navigation. See THIRD_PARTY.md.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, spaces, focused, panes, knownAgents, run, openOverlay, closeOverlay, props, shared, setShared } from "herdr";
import { activeMachine, shell, newSpace } from "./shell.js";

const KNOWN = "new-menu.agents";

function openTab(space, agent) {
  const machine = activeMachine(space);
  const { folder, argv } = shell(machine);
  if (!space) {
    run("space.new", newSpace(machine, agent && { tab: agent.name, argv: agent.run }));
    return;
  }
  run("tab.new", {
    space: space.id,
    // Without an explicit folder Herdr inherits the focused pane's live
    // directory and retries at home if the directory no longer exists.
    ...(agent && folder ? { folder } : {}),
    ...(agent ? { name: agent.name, argv: agent.run } : argv ? { argv } : {})
  });
}

export default class NewMenu extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.loadAgents(activeMachine(spaces().find(s => s.active)), cx);
  }
  loadAgents(machine, cx) {
    this.machine = machine;
    this.failed = false;
    const where = machine ?? "";
    this.agents = shared(KNOWN)?.[where] ?? [];
    cx.spawn(async cx => {
      try {
        const agents = await knownAgents({ on: machine });
        if (machine !== this.machine) return;
        this.agents = agents;
        setShared(KNOWN, { ...shared(KNOWN), [where]: agents });
      }
      catch { if (machine === this.machine) this.failed = true; }
      cx.notify();
    });
  }
  row(id, icon, name, action, hint = "", enabled = true) {
    const t = theme();
    return h_flex().id(id).h(31).px(9).gap(10).rounded(7).items_center().flex_none()
      .text_color(enabled ? t.foreground : t.dim).when(enabled, el => el.hover(s => s.bg(t.selected)))
      .on_click(() => { if (enabled) { closeOverlay(props().overlay); action(); } })
      .child(icon).child(div().flex_1().child(name)).child(div().max_w(112).truncate().text_size(11).text_color(t.dim).child(hint));
  }
  render(cx) {
    const t = theme();
    const space = spaces().find(s => s.active);
    const machine = activeMachine(space);
    if (machine !== this.machine) this.loadAgents(machine, cx);
    const terminal = shell(machine);
    const current = focused();
    const cwd = space && current?.space === space.id && current.terminal ? current.cwd : null;
    const installed = this.agents.filter(a => a.installed);
    const choices = this.failed ? installed : [...installed, ...this.agents.filter(a => !a.installed).slice(0, 2)];
    return v_flex().min_h(0).w_full().h(Math.min(491, 167 + Math.max(1, choices.length + (this.failed ? 1 : 0)) * 31)).bg(t.popover).p(5).text_size(12.8)
      .id("new-menu").track_focus(this.handle)
      .on_key_down((e) => {
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        const agent = /^[1-9]$/.test(e.key) ? installed[Number(e.key) - 1] : null;
        if (!agent) return;
        closeOverlay(props().overlay);
        openTab(space, agent);
      })
      .child(this.row("terminal", svg("icons/shell.svg").size(14), terminal.label, () => openTab(space), cwd || terminal.folder)
        .when(Boolean(cwd), el => el.tooltip(cwd)))
      .child(div().px(9).pt(8).pb(4).text_size(11).text_color(t.dim).child("Start an agent"))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar()
        .children(choices.map((a, i) => this.row(a.key, a.tint ? svg(a.icon).size(14).text_color(t.foreground) : image(a.icon).size(14), a.name,
          () => openTab(space, a), a.installed ? (i < 9 ? String(i + 1) : "") : "not installed", a.installed)))
        .when(this.failed || this.agents.length === 0, el => el.child(div().px(9).py(6).text_color(t.dim).child(this.failed ? "Could not check installed agents" : "Checking installed agents…"))))
      .child(div().h(1).mx(4).my(5).bg(t.border))
      .child(this.row("space", div().w(14).child("+"), "New space", () => run("space.new", newSpace(machine)), terminal.folder))
      .child(this.row("worktree", svg("mods/workspace-chrome/branch.svg").size(14), "New worktree…", () => openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "new" } }), "", Boolean(space)))
      .child(this.row("worktree-open", svg("mods/workspace-chrome/branch.svg").size(14), "Open worktree\u2026", () => openOverlay({ mod: "worktree", kind: "dialog", width: 560, height: 480, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "open" } }), "", Boolean(space)));
  }
}
