import { View, div } from "gpui-kit";
import { Button, Popover, h_flex, v_flex } from "gpui-base";
import { spaces, focused, terminals, machines, theme, exec, nextCommand, notify, openOverlay, shared, setShared, checking } from "herdr";

const APP = "@APP@";
const LAUNCHER = "@BIN@/herdr-role-session";
const MODEL_TOOL = "@BIN@/herdr-role-models";
const HC = "@BIN@/hc";
const WIN_HC = "@HC@";
const WIN_NODE = "@NODE@";
const WIN_ROLE = "@APP_HOME@\\windows-role.cjs";
const ROLES = [
  { id: "main", label: "메인", model: "Opus 5.5", detail: "요구 정리 · 작업 배분 · 결과 통합" },
  { id: "code", label: "구현", model: "Opus 5.5", detail: "코드 구현 · 테스트 · 수정" },
  { id: "planner", label: "플래닝", model: "Fable 5.2", detail: "계획 모드 · 단계와 검증 기준" },
  { id: "architect", label: "아키텍처", model: "GPT-6 Astra", detail: "읽기 전용 · 독립 설계 세션" },
  { id: "reviewer", label: "리뷰", model: "GPT-6 Astra", detail: "읽기 전용 · 새 독립 리뷰 세션" },
];

function selectedSpace(f) {
  return spaces().find(s => s.id === f?.space) ?? spaces().find(s => s.active);
}

function currentTarget() {
  const f = focused();
  const space = selectedSpace(f);
  if (!space || (space.machine != null && space.machine !== "wsl")) return {error:"Windows 또는 WSL 작업 공간을 선택하세요."};
  const windows = space.machine == null;
  if (!windows && machines().find(m => m.name === "wsl")?.layout !== "ready") return { error: "WSL 연결을 기다리는 중입니다." };
  if(f?.space !== space.id || !f.terminal || (windows ? f.terminal.includes("/") : !f.terminal.startsWith("wsl/"))) return { error: "작업할 터미널을 먼저 선택하세요." };
  const terminal = windows ? f.terminal : f.terminal.slice(4);
  const live = terminals().find(t=>t.address === f.terminal);
  const folder = live?.foreground?.cwd || f.cwd || live?.cwd;
  return { space, terminal, folder, windows };
}

export default class RoleLauncher extends View {
  init(_props, cx) {
    this.pending = null;
    this.message = "선택한 터미널의 현재 경로에서 새 역할 세션을 엽니다.";
    this.error = false;
    this.lastLaunch = 0;
    this.quota = {};
    this.readingQuota = new Set();
    if (!checking()) {
      this.refreshQuota(cx);
      this.refreshTps(cx);
      cx.timer.every(60000, cx => this.refreshTps(cx));
      cx.timer.every(120000, cx => this.refreshQuota(cx));
    }
    cx.spawn(async cx => {
      try {
        const r = await exec(MODEL_TOOL, ["list"], {on:"wsl",timeout:10000});
        if(r.code === 0) setShared("role-launcher.models", JSON.parse(r.stdout));
      } catch (_) { /* Settings provides a retry if WSL is not connected yet. */ }
      cx.notify();
    });
    // The palette and native buttons share the exact same launch path.
    cx.spawn(async (cx) => {
      for (;;) {
        const name = await nextCommand();
        if (name === "models") { this.openModels(); continue; }
        if (name === "main-once") { this.openPicker("once"); continue; }
        if (name === "main-takeover") { this.openPicker("takeover"); continue; }
        if (name === "main-agy-history") { this.openPicker("agy-history"); continue; }
        if (name.startsWith("pick--")) {
          const [,ticket,value,effort]=name.split("--");
          const request=this.pickRequest;
          if (request && ticket===request.ticket) {
            this.pickRequest=null;
            if(request.mode==="once") this.launch(ROLES[0],cx,null,request.target,["--model",value.replace(/_/g,"."),"--effort",effort]);
            else if(request.mode==="takeover") this.launch(ROLES[0],cx,null,request.target,["--takeover",effort,"--from",value]);
            else this.launch(ROLES[0],cx,"agy",request.target,["--conversation",value]);
          }
          continue;
        }
        const role = ROLES.find(r => r.id === name);
        if (role) this.launch(role, cx);
      }
    });
  }

  openModels() {
    openOverlay({mod:"role-model-settings",kind:"dialog",width:620,height:510});
  }

  openPicker(mode) {
    const target=currentTarget();
    if(target.error) { notify({title:target.error,level:"error"}); return; }
    if(mode==="takeover" && !target.folder) { notify({title:"인수할 프로젝트에서 터미널을 선택하세요.",level:"error"}); return; }
    const ticket=Date.now().toString(36)+Math.random().toString(36).slice(2,8);
    this.pickRequest={ticket,target,mode};
    openOverlay({mod:"role-model-settings",kind:"dialog",width:600,height:mode==="once"?248:466,
      props:{mode,ticket,folder:target.folder,windows:Boolean(target.windows)}});
  }

  refreshTps(cx) {
    if (this.readingTps) return;
    this.readingTps = true;
    cx.spawn(async cx => {
      try {
        await Promise.all(["Windows","WSL"].map(async host => {
          const key = "herdr.turn-tps." + host;
          try {
            const result = host === "Windows"
              ? await exec(WIN_NODE, ["@APP_HOME@\\herdr-tps.cjs"], {timeout:45000})
              : await exec("@WSL_NODE@", ["@WSL_TPS@"], {on:"wsl",timeout:45000});
            if (result.code !== 0) throw Error("수집 실패");
            const data = JSON.parse(result.stdout);
            setShared(key, {...data, at:Date.now(), error:false});
          } catch (_) {
            setShared(key, {...(shared(key) || {}), error:true});
          }
        }));
      } finally { this.readingTps = false; cx.notify(); }
    });
  }

  refreshQuota(cx) {
    for (const host of ["Windows", "WSL"]) {
      if (this.readingQuota.has(host)) continue;
      this.readingQuota.add(host);
      cx.spawn(async cx => {
        try {
          const r = host === "Windows"
            ? await exec("@PYTHON@", ["-B", "@APP_HOME@\\herdr-quota.py", "--claude-only", "@CLAUDE@"], {timeout:19000})
            : await exec("@BIN@/herdr-quota", [], {on:"wsl",timeout:13000});
          this.quota[host] = r.code === 0 ? JSON.parse(r.stdout) : {};
        } catch (_) {
          this.quota[host] = {};
        } finally {
          this.readingQuota.delete(host);
          cx.notify();
        }
      });
    }
  }

  quotaLabel(name, t) {
    const space = selectedSpace(focused());
    const host = name === "Claude" && space && space.machine == null ? "Windows" : "WSL";
    const quota = this.quota[host];
    const record = quota?.[name];
    const now = Date.now()/1000;
    const windows = (record?.windows || []).filter(w => w && (w.reset > now || (name === "agy" && !w.reset && now-record.at < 600)));
    const stale = record?.at && now - record.at > 600;
    const stamp = seconds => {
      const d = new Date(seconds*1000);
      return `${d.getMonth()+1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2,"0")}`;
    };
    const values = windows.map(w => `${w.label} ${w.left}%`).join(" · ");
    const value = values ? values + (stale ? " (이전 기록)" : "") : quota ? "조회 불가" : "조회 중";
    const detail = [`${host} 계정 잔여 한도`, record?.at ? `확인 ${stamp(record.at)}` : "제공된 한도 정보가 없습니다.",
      ...windows.filter(w=>w.reset).map(w => `${w.label} 갱신 예정 ${stamp(w.reset)}`), "클릭하여 다시 확인"].join("\n");
    return Button.new(`quota-${name}`).h(26).px(6).text_size(11.5).text_color(t.foreground)
      .tooltip(detail).hover(s=>s.bg(t.hover)).on_click((_e,cx)=>this.refreshQuota(cx))
      .child(`${name} 잔여 · ${value}`);
  }

  modelInfo(role) {
    return shared("role-launcher.models")?.roles?.find(r => r.id === role.id)
      ?? {display:"모델 확인 중…",model:"모델 설정에서 확인"};
  }

  launch(role, cx, resume = null, origin = null, selectionArgs = []) {
    if (this.pending || Date.now() - this.lastLaunch < 700) return;
    const target = origin || currentTarget();
    if (target.error) {
      this.message = target.error; this.error = true; cx.notify(); return;
    }
    // Capture terminal identity before awaiting: a later tab/focus change must
    // not redirect this launch. Query its actual working directory below.
    const { space, terminal, windows } = target;
    const launchArgs = resume ? ["--resume",resume,...selectionArgs] : selectionArgs;
    const provider = resume || (selectionArgs[0]==="--takeover" ? selectionArgs[1] : null);
    const label = provider ? (resume?"메인 이어가기 · ":"작업 인수 · ")+({claude:"Claude Code",codex:"Codex",agy:"agy"}[provider]) : role.label;
    this.pending = resume ? "resume-"+resume : role.id;
    this.error = false;
    this.message = `${label} 세션을 여는 중…`;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const source = await exec(windows ? WIN_HC : HC, ["get", terminal, "--json"], {on:space.machine,timeout:10000});
        if(source.code !== 0) throw new Error("선택한 터미널의 현재 경로를 읽지 못했습니다. 터미널을 다시 선택하세요.");
        const info = JSON.parse(source.stdout);
        if(info.state !== "live") throw new Error("선택한 터미널이 종료되었습니다. 작업할 터미널을 다시 선택하세요.");
        const folder = info.foreground?.cwd || info.cwd;
        if(selectionArgs[0]==="--takeover" && target.folder!==folder)
          throw Error("작업 폴더가 바뀌었습니다. 인수할 작업을 다시 선택하세요.");
        if(typeof folder !== "string" || !(windows ? /^(?:[A-Za-z]:[\\/]|\\\\)/.test(folder) : folder.startsWith("/"))) throw new Error("현재 작업 경로를 확인할 수 없습니다. 쉘에서 작업 폴더로 이동한 뒤 다시 시도하세요.");
        const check = windows
          ? await exec(WIN_NODE, [WIN_ROLE,"check",role.id,...launchArgs], {cwd:folder,timeout:30000})
          : await exec(LAUNCHER, ["--check", role.id, ...launchArgs], { on: "wsl", cwd: folder, timeout: 30000 });
        if (check.code !== 0) throw new Error(check.stderr.trim() || "역할 템플릿을 확인할 수 없습니다.");
        if (!spaces().some(s => s.id === space.id)) throw new Error("작업 공간이 닫혔습니다. 터미널을 다시 선택하세요.");
        const tabs = spaces().find(s => s.id === space.id)?.tabs ?? [];
        let number = Number(localStorage.getItem(`count-${role.id}`) || 0) + 1;
        while (tabs.some(t => t.name === `${label} ${number}`)) number++;
        const result = await exec(APP, ["do", "tab.new", JSON.stringify({
          name: `${label} ${number}`, space: space.id, folder,
          argv: windows ? [WIN_NODE,WIN_ROLE,"open",role.id,...launchArgs] : [LAUNCHER, role.id, ...launchArgs],
        })], { timeout: 15000 });
        if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || "새 탭을 열지 못했습니다.");
        const created = JSON.parse(result.stdout);
        if (created.error || !created.terminal) throw new Error(created.error || "새 터미널 생성 결과를 확인할 수 없습니다.");
        localStorage.setItem(`count-${role.id}`, String(number));
        this.lastLaunch = Date.now();
        this.message = resume && resume!=="agy" ? `${folder} · 기존 대화를 선택하세요.` : `${label} ${number} · ${folder}에서 새 세션을 열었습니다.`;
      } catch (error) {
        this.error = true;
        this.message = String(error.message || error).slice(0, 250);
        notify({ title: "역할 세션을 열지 못했습니다", body: this.message, level: "error" });
      } finally {
        this.pending = null;
        cx.notify();
      }
    });
  }

  mainSplit(role, primary, disabled, t) {
    const trigger = Button.new("main-resume-trigger").h(42).px(8).rounded_r(4)
      .text_size(11.5).text_color(disabled ? t.dim : t.foreground).disabled(disabled)
      .hover(s=>s.bg(t.hover)).focus(s=>s.border_color(t.accent))
      .accessibility_label("메인 대화 이어가기").tooltip("이전 대화를 이어가거나 다른 공급사로 작업 인수").child("Resume ▾");
    const menu = v_flex().w(148).p(4).gap(2).rounded(5).bg(t.popover).border_1().border_color(t.border)
      .children([["claude","Claude Code"],["codex","Codex"],["agy","agy"]].map(([provider,name]) =>
        Button.new("main-resume-"+provider).h(30).w_full().px(8).rounded(3)
          .text_size(12).text_color(t.foreground).hover(s=>s.bg(t.hover))
          .accessibility_label(name+" 대화 이어가기")
          .on_click((_e,cx)=>{
            this.resumeOpen = false;
            cx.notify();
            if(provider==="agy") this.openPicker("agy-history");
            else this.launch(role,cx,provider);
          }).child(name)))
      .child(Button.new("main-takeover").h(34).w_full().px(8).rounded(3).text_size(12)
        .text_color(t.foreground).hover(s=>s.bg(t.hover)).accessibility_label("작업 문맥 확인 및 인수")
        .on_click(()=>{ this.resumeOpen=false; this.openPicker("takeover"); }).child("작업 문맥 · 인수…"));
    return h_flex().flex_1().min_w(166).h(44).items_center().rounded(5).bg(t.surface).border_1().border_color(t.border)
      .child(primary)
      .child(Button.new("main-model-once").h(42).px(5).disabled(disabled).text_size(11.5).text_color(t.foreground)
        .accessibility_label("이번 메인 세션 모델 선택").tooltip("이번 메인 세션의 모델과 추론 레벨 선택")
        .hover(s=>s.bg(t.hover)).focus(s=>s.border_color(t.accent)).on_click(()=>this.openPicker("once")).child("모델 ▾"))
      .child(div().w(1).h(26).flex_none().bg(t.border))
      .child(Popover.new("main-resume-picker").anchor("bottom_left").open(Boolean(this.resumeOpen && !disabled))
        .on_open_change((open,cx)=>{this.resumeOpen = open && !disabled; cx.notify();})
        .trigger(trigger).content(menu));
  }

  render() {
    const t = theme();
    const target = currentTarget();
    const disabled = Boolean(this.pending || target.error);
    return v_flex().size_full().px(10).py(7).gap(6).bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().gap(10).items_center()
        .child(div().flex_none().text_size(12).font_semibold().text_color(t.foreground).child("새 역할 세션"))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted)
          .tooltip(target.folder ?? target.error ?? "클릭 시 현재 경로 확인").child(target.folder ? `현재 경로 · ${target.folder}` : target.error ? "터미널 선택" : "현재 경로 확인 예정"))
        .child(this.quotaLabel("Claude", t)).child(this.quotaLabel("Codex", t)).child(this.quotaLabel("agy", t))
        .child(Button.new("turn-tps-open").h(26).px(8).text_size(11.5).text_color(t.foreground)
          .hover(s=>s.bg(t.hover)).accessibility_label("턴 TPS 리포트 열기")
          .on_click((_e,cx)=>{this.refreshTps(cx);openOverlay({mod:"tps-report",kind:"dialog",width:720,height:510});})
          .child("TPS 리포트"))
        .child(Button.new("role-model-settings-open").h(26).px(10).rounded(5).border_1().border_color(t.border)
          .bg(t.surface).text_color(t.foreground).text_size(11.5).hover(s=>s.bg(t.hover)).focus(s=>s.border_color(t.accent))
          .accessibility_label("역할별 모델 설정 열기").on_click(()=>this.openModels()).child("모델 설정")))
      .child(h_flex().gap(8).children(ROLES.map(role => {
        const main = role.id === "main";
        const primary = Button.new(`role-${role.id}`).flex_1().min_w(0).h(main ? 42 : 44).px(6)
          .when(main,b=>b.rounded_l(4)).when(!main,b=>b.rounded(5).border(1).border_color(t.border)).bg(t.surface)
          .text_color(disabled ? t.dim : t.foreground).disabled(disabled)
          .accessibility_label(`${role.label}, ${this.modelInfo(role).display}, 새 세션 열기`)
          .tooltip(`${role.detail}\n${this.modelInfo(role).model}\n매번 새 세션 · ${target.folder ?? "터미널을 선택하세요"}`)
          .hover(s => s.bg(t.hover)).active(s => s.bg(t.selected)).focus(s => s.border_color(t.accent))
          .on_click((_event, cx) => this.launch(role, cx))
          .child(v_flex().items_center().gap(1)
            .child(div().text_size(12.5).font_semibold().child(this.pending === role.id ? "여는 중…" : role.label))
            .child(div().text_size(10.5).text_color(disabled ? t.dim : t.muted).truncate().child(this.modelInfo(role).display)));
        return main ? this.mainSplit(role,primary,disabled,t) : primary;
      })))
      .child(div().min_w(0).truncate().text_size(10.5).text_color(this.error ? t.blocked : t.muted)
        .tooltip(target.error || this.message).child(target.error || this.message));
  }
}
