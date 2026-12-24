import { watchUpdates, updateBadge } from "./update-client.js";
import { enabledHarnesses, modelArgs } from "./harnesses.js";
import { View } from "gpui-kit";
import { quotaInfo, refreshHostQuota, renderToolbar, openQuotaLogin } from "./toolbar.js";
import { spaces, focused, terminals, machines, exec, nextCommand, notify, openOverlay, shared, setShared, checking } from "herdr";

const APP = "@APP@";
const LAUNCHER = "@BIN@/herdr-role-session";
const MODEL_TOOL = "@BIN@/herdr-role-models";
const HOSTS = "@DISTRO@" ? ["Windows","WSL"] : ["Windows"];
const HC = "@BIN@/hc";
const WIN_HC = "@HC@";
const WIN_NODE = "@NODE@";
const WIN_ROLE = "@APP_HOME@\\windows-role.cjs";
const ROLES = [
  { id: "main", label: "메인", detail: "요구 정리 · 작업 배분 · 결과 통합" },
  { id: "code", label: "구현", detail: "코드 구현 · 테스트 · 수정" },
  { id: "planner", label: "플래닝", detail: "계획 모드 · 단계와 검증 기준" },
  { id: "architect", label: "아키텍처", detail: "읽기 전용 · 독립 설계 세션" },
  { id: "reviewer", label: "리뷰", detail: "읽기 전용 · 새 독립 리뷰 세션" },
];

function selectedSpace(f) {
  return spaces().find(s => s.id === f?.space) ?? spaces().find(s => s.active);
}

function currentTarget() {
  const f = focused();
  const space = selectedSpace(f);
  if (!"@DISTRO@" && (!space || space.machine != null)) return {error:"Windows 작업 공간을 선택하세요."};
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
    this.message = "";
    this.error = false;
    this.lastLaunch = 0;
    this.quota = {};
    if (!checking()) {
      setShared("herdr.turn-tps.hosts", HOSTS);
      watchUpdates(cx);
      this.refreshQuota(cx);
      this.refreshTps(cx);
      cx.timer.every(60000, cx => this.refreshTps(cx));
      cx.timer.every(120000, cx => this.refreshQuota(cx));
    }
    cx.spawn(async cx => {
      try {
        const r = "@DISTRO@"
          ? await exec(MODEL_TOOL, modelArgs("list"), {on:"wsl",timeout:10000})
          : await exec("@PYTHON@", ["-B","-X","utf8","@APP_HOME@\\herdr-role-models",...modelArgs("list")], {timeout:10000});
        if(r.code === 0) setShared("role-launcher.models", JSON.parse(r.stdout));
      } catch (_) { /* Settings provides a retry if WSL is not connected yet. */ }
      cx.notify();
    });
    // The palette and native buttons share the exact same launch path.
    cx.spawn(async (cx) => {
      for (;;) {
        const name = await nextCommand();
        if (name==="harness-enabled") {
          this.refreshQuota(cx);
          this.refreshTps(cx);
          continue;
        }
        if (name==="session-menu" || name==="quota-menu") {
          this.menu=this.menu===name ? null : name;
          cx.notify();
          continue;
        }
        if (name === "updates") { this.openModels(true); continue; }
        if (name === "models") { this.openModels(); continue; }
        if (name === "main-once") { this.openPicker("once"); continue; }
        if (name === "main-takeover") { this.openPicker("takeover"); continue; }
        if (name === "main-agy-history") { this.openPicker("agy-history"); continue; }
        if (name.startsWith("pick--")) {
          const [,ticket,value,effort,conversation]=name.split("--");
          const request=this.pickRequest;
          if (request && ticket===request.ticket) {
            this.pickRequest=null;
            if(request.mode==="once") this.launch(ROLES[0],cx,null,request.target,["--model",value.replace(/_/g,"."),"--effort",effort]);
            else if(request.mode==="takeover" && value==="history") this.launch(ROLES[0],cx,effort,request.target);
            else if(request.mode==="takeover" && conversation) this.launch(ROLES[0],cx,effort,request.target,
              ["--conversation",conversation,"--from",value]);
            else if(request.mode==="takeover" && effort) this.launch(ROLES[0],cx,null,request.target,["--takeover",effort,"--from",value]);
            else this.launch(ROLES[0],cx,"agy",request.target,["--conversation",value]);
          }
          continue;
        }
        const role = ROLES.find(r => r.id === name);
        if (role) this.launch(role, cx);
      }
    });
  }

  openModels(updates=false) {
    openOverlay({mod:"role-model-settings",kind:"dialog",width:620,height:510,props:{updates,wsl:selectedSpace(focused())?.machine==="wsl"}});
  }

  openPicker(mode) {
    const target=currentTarget();
    if(target.error) { notify({title:target.error,level:"error"}); return; }
    if(mode==="takeover" && !target.folder) { notify({title:"이어갈 프로젝트에서 터미널을 선택하세요.",level:"error"}); return; }
    const ticket=Date.now().toString(36)+Math.random().toString(36).slice(2,8);
    this.pickRequest={ticket,target,mode};
    openOverlay({mod:"role-model-settings",kind:"dialog",width:600,height:mode==="once"?248:466,
      props:{mode,ticket,folder:target.folder,windows:Boolean(target.windows)}});
  }

  refreshTps(cx) {
    if (this.readingTps) return;
    this.readingTps = true;
    const ids=enabledHarnesses().join(",");
    cx.spawn(async cx => {
      try {
        await Promise.all(HOSTS.map(async host => {
          const key = "herdr.turn-tps." + host;
          try {
            const result = host === "Windows"
              ? await exec(WIN_NODE, ["@APP_HOME@\\herdr-tps.cjs","--only",ids], {timeout:45000})
              : await exec("@WSL_NODE@", ["@WSL_TPS@","--only",ids], {on:"wsl",timeout:45000});
            if (result.code !== 0) throw Error("수집 실패");
            const data = JSON.parse(result.stdout);
            setShared(key, {...data, at:Date.now(), error:false});
          } catch (_) {
            setShared(key, {...(shared(key) || {}), error:true});
          }
        }));
      } finally {
        this.readingTps = false;
        if (ids!==enabledHarnesses().join(",")) this.refreshTps(cx);
        cx.notify();
      }
    });
  }

  refreshQuota(cx) {
    for (const host of HOSTS) {
      refreshHostQuota(this,cx,host,name=>host==="Windows"
        ? exec("@PYTHON@", ["-B","-X","utf8","@APP_HOME@\\herdr-quota.py","--only",name], {timeout:24000})
        : exec("@BIN@/herdr-quota", ["--only",name], {on:"wsl",timeout:24000}));
    }
  }

  loginQuota(name,host,cx) {
    openQuotaLogin(this,cx,name,host,currentTarget(),APP,LAUNCHER,{
      Claude:["@CLAUDE@","auth","login"],Codex:["@CODEX@","login"],agy:[WIN_NODE,WIN_ROLE,"agy-login"]
    });
  }

  quotaInfo(name) {
    const space = selectedSpace(focused());
    const host = "@DISTRO@" && space?.machine==="wsl" ? "WSL" : "Windows";
    return quotaInfo(name,host,this.quota[host],Date.now()/1000);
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
    const action = !resume ? "작업 인수" : selectionArgs.includes("--from") ? "메인 이어가기" : "대화 재개";
    const label = provider ? action+" · "+({claude:"Claude Code",codex:"Codex",agy:"agy"}[provider]) : role.label;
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
        if(selectionArgs.includes("--from") && target.folder!==folder)
          throw Error("작업 폴더가 바뀌었습니다. 이어갈 작업을 다시 선택하세요.");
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
        this.message = resume && !selectionArgs.length ? `${folder} · 기존 대화를 선택하세요.` : `${label} ${number} · ${folder}에서 새 세션을 열었습니다.`;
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

  render() {
    return renderToolbar(this,ROLES,currentTarget(),updateBadge());
  }
}
