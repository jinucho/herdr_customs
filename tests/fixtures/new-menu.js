// Minimal host surface for the installer's menu integration tests.
export default class NewMenu extends View {
  init(_props, cx) {
    const machine = spaces().find(s => s.active)?.machine;
    this.agents = [];
    cx.spawn(async () => {
      try { this.agents = await knownAgents({ on: machine }); }
      catch { this.failed = true; }
    });
  }
  render() {
    const space = spaces().find(s => s.active);
    const startAgent = agent => run("tab.new", { space: space?.id, argv: agent.run });
    div().on_key_down(e => startAgent(this.agents[Number(e.key)-1]));
    this.row("terminal", null, "Terminal", () => run("tab.new", { space: space?.id }), shortcut("tab.new"));
    this.row("space", null, "New space", () => run("space.new"), shortcut("space.new"));
    this.row("worktree-open",null,"Open",()=>openOverlay({props:{space:space.id}}));
    for(const a of this.agents) this.row(a.key,null,a.name,()=>startAgent(a));
  }
}
