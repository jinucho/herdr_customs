import { View, div } from "gpui-kit";
import { settingsTabs, refreshUpdate, updatesDialog, refreshHarnesses, harnessDialog } from "./updates.js";
import { enabledHarnesses, modelArgs, modelEnabled, readSelectedModels } from "./harnesses.js";
import { takeoverDialog } from "./takeover.js";
import { syncAction, syncDialog } from "./sync.js";
import { Button, Select, Popup, h_flex, v_flex } from "gpui-base";
import { exec, theme, props, closeOverlay, setShared, notify, nextCommand, window } from "herdr";

const APP = "@APP@";
function runModels(args, timeout, tool="herdr-role-models") {
  return "@DISTRO@"
    ? exec("@BIN@/"+tool, args, {on:"wsl",timeout})
    : exec("@PYTHON@", ["-B","-X","utf8","@APP_HOME@\\"+tool,...args], {timeout});
}
const ORDER = ["main", "code", "planner", "architect", "reviewer"];
const LABELS = {main:"메인", code:"구현", planner:"플래닝", architect:"아키텍처", reviewer:"리뷰"};
const CATALOG = [
  // Offline choices for a first run.
  // https://platform.claude.com/docs/en/models/overview
  // https://developers.openai.com/api/docs/models
  {id:"claude-opus-5-5", label:"Opus 5.5", provider:"Claude Code", vendor:"Anthropic"},
  {id:"claude-fable-5-2", label:"Fable 5.2", provider:"Claude Code", vendor:"Anthropic"},
  {id:"claude-sonnet-5-5", label:"Sonnet 5.5", provider:"Claude Code", vendor:"Anthropic"},
  {id:"gpt-6.2-astra", label:"GPT-6.2 Astra", provider:"Codex", vendor:"OpenAI"},
  {id:"gpt-6.2-sol", label:"GPT-6.2 Sol", provider:"Codex", vendor:"OpenAI"},
  {id:"gpt-6.1-terra", label:"GPT-6.1 Terra", provider:"Codex", vendor:"OpenAI"},
];

const FAMILY_ORDER = ["opus", "fable", "sonnet", "astra", "sol", "terra"];
const STORE = "role-model-settings.catalog.v1";
const CLAUDE_DOC = "https://platform.claude.com/docs/en/models/overview.md";

function modelRow(id) {
  if (typeof id !== "string") return null;
  const claude = /^claude-(opus|fable|sonnet)-(\d+(?:-\d+)*)$/.exec(id);
  const gpt = /^gpt-(\d+(?:\.\d+)*)-(astra|sol|terra)$/.exec(id);
  if (!claude && !gpt) return null;
  const family = claude ? claude[1] : gpt[2];
  const name = family[0].toUpperCase()+family.slice(1);
  return {id, family, label:claude ? name+" "+claude[2].replace(/-/g,".") : "GPT-"+gpt[1]+" "+name,
    vendor:claude ? "Anthropic" : "OpenAI", provider:claude ? "Claude Code" : "Codex"};
}

function claudeIds(markdown) {
  const row = markdown.split(/\r?\n/).find(line => /^\s*\|\s*Claude API ID\s*\|/i.test(line));
  return (row || "").split("|").map(cell=>cell.trim().replace(/^`|`$/g,""))
    .filter(id=>modelRow(id)?.vendor === "Anthropic");
}

export default class ModelSettings extends View {
  init(_props, cx) {
    this.models = {}; this.efforts = {}; this.codexEfforts = {};
    try { this.codexEfforts = JSON.parse(localStorage.getItem("herdr.codex.efforts") || "{}"); } catch {}
    this.openRole = null; this.highlight = 0;
    this.catalog = CATALOG.map(row=>modelRow(row.id));
    this.agy = [];
    try { this.agy = JSON.parse(localStorage.getItem("herdr.agy.models") || "[]"); } catch {}
    this.catalogNote = "모델 목록을 확인하는 중…";
    this.refreshing = false;
    try {
      const stored = JSON.parse(localStorage.getItem(STORE) || "[]");
      if (Array.isArray(stored)) this.mergeModels(stored);
    } catch (_) { /* Use the offline choices. */ }
    this.triggers = {}; this.lists = {};
    this.loading = true; this.saving = false; this.error = ""; this.snapshot = null;
    this.handle = cx.focus_handle();
    for (const role of ORDER.flatMap(id=>[id,"effort-"+id])) {
      this.triggers[role] = cx.focus_handle();
      this.lists[role] = cx.focus_handle();
    }
    this.dialog=props() || _props || {};
    this.mode=this.dialog.mode;
    this.distro="@DISTRO@";
    this.platform="windows";
    this.harnessHost=this.distro && this.dialog.wsl?"wsl":"desktop";
    if(this.mode==="takeover") this.loadContexts(cx);
    else if(this.mode==="agy-history") this.loadHistory(cx);
    else if(this.dialog.updates && !this.mode) { this.updatesOpen=true; refreshUpdate(this,cx); }
    else this.load(cx);
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (this.syncBusy) continue;
        if (!this.mode && !this.saving && !this.harnessBusy && (command==="harnesses" || command==="updates")) {
          this.syncOpen=false;
          this.openRole=null; this.harnessOpen=command==="harnesses"; this.updatesOpen=!this.harnessOpen;
          if (this.harnessOpen) refreshHarnesses(this,cx);
          else refreshUpdate(this,cx);
          continue;
        }
        if (this.syncOpen) {
          if (command==="refresh") syncAction(this,cx,"refresh");
          continue;
        }
        if (this.harnessOpen) {
          if (command==="refresh") refreshHarnesses(this,cx);
          continue;
        }
        if (this.updatesOpen) {
          if (command==="refresh" && !this.updateState?.running) refreshUpdate(this,cx,"check");
          continue;
        }
        if (command === "save") this.save(cx);
        if (command === "refresh" && !["agy-history","takeover"].includes(this.mode)) this.refresh(cx);
        if (this.triggers[command]) this.setOpen(command, true, cx);
      }
    });
  }

  submitPick(value,effort,cx,conversation=null) {
    if(this.saving || !this.dialog.ticket) return;
    this.saving=true; this.error=""; cx.notify();
    cx.spawn(async cx=>{
      try {
        const command=["pick",this.dialog.ticket,value.replace(/\./g,"_"),...(effort?[effort]:[]),...(conversation?[conversation]:[])].join("--");
        const r=await exec(APP,["do","role-launcher."+command],{timeout:10000});
        if(r.code!==0 || JSON.parse(r.stdout).error) throw Error("실행 요청을 전달하지 못했습니다. 창을 다시 열어주세요.");
        closeOverlay(props().overlay);
      } catch(e) { this.error=String(e.message || e); }
      finally { this.saving=false; cx.notify(); }
    });
  }

  loadContexts(cx) {
    this.loading=true; this.error=""; this.contexts=[]; this.selectedTicket=null;
    cx.spawn(async cx=>{
      try {
        const folder=this.dialog.folder;
        const result=this.dialog.windows
          ? await exec("@NODE@",["@APP_HOME@\\windows-role.cjs","delegate","continuations","--cwd",folder],{timeout:20000})
          : await exec("@BIN@/herdr-delegate",["continuations","--cwd",folder],{on:"wsl",timeout:20000});
        if(result.code!==0) throw Error(result.stderr.trim() || "작업 목록을 읽지 못했습니다.");
        const data=JSON.parse(result.stdout);
        this.contexts=data.rows;
        if(data.unavailable?.length)this.error="일부 기록을 읽지 못했습니다 · "+data.unavailable.join(", ");
        if(this.contexts.length===1) this.selectedTicket=this.contexts[0].ticket;
      } catch(e) { this.error=String(e.message || e); }
      finally { this.loading=false; cx.notify(); }
    });
  }

  loadHistory(cx) {
    this.loading=true; this.error=""; this.history=[]; cx.notify();
    cx.spawn(async cx=>{
      try {
        const r=this.dialog.windows
          ? await exec("@NODE@",["@APP_HOME@\\windows-role.cjs","agy-list"],{timeout:18000})
          : await exec("@BIN@/herdr-role-session",["main","--agy-list"],{on:"wsl",timeout:18000});
        if(r.code!==0) throw Error(r.stderr.trim() || "agy 대화를 읽을 수 없습니다.");
        for(const line of r.stdout.split(/\r?\n/)) {
          const match=/^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\s+.*?\s+(\d{4}-\d\d-\d\d\s+\d\d:\d\d)\s+(\S+)\s*(.*)$/i.exec(line);
          if(match) this.history.push({id:match[1],date:match[2],title:match[4].trim()||"제목 없음"});
        }
        if(!this.history.length && /^Saved conversations:\s*[1-9]/m.test(r.stdout)) throw Error("agy 대화 목록 형식을 읽을 수 없습니다.");
        this.history.sort((a,b)=>b.date.localeCompare(a.date));
      } catch(e) { this.error=String(e.message || e); }
      finally {this.loading=false;cx.notify();}
    });
  }

  openSync(cx) { syncAction(this,cx); }

  syncModels(args) {
    return runModels(args,45000);
  }

  load(cx) {
    const preserve=this.selectionChanged && this.snapshot;
    this.selectionChanged=false;
    const request=this.request=(this.request || 0)+1;
    this.modelsStarted=true;
    this.loading = true; this.error = ""; cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await runModels(modelArgs("list"), 10000);
        if (request!==this.request) return;
        if(r.code !== 0) throw new Error(r.stderr.trim() || "설정을 읽지 못했습니다.");
        const snapshot = JSON.parse(r.stdout);
        if (preserve && snapshot.revision!==this.snapshot.revision) throw Error("모델 설정이 변경되었습니다. 다시 읽어주세요.");
        this.snapshot = snapshot;
        for(const role of this.snapshot.roles) {
          if (preserve && modelEnabled(this.models[role.id])) continue;
          this.models[role.id] = role.model;
          this.efforts[role.id] = role.effort || "default";
        }
        setShared("role-launcher.models", this.snapshot);
        this.catalogNote = "모델 목록을 확인하는 중…";
        const results=await readSelectedModels(this);
        if (request===this.request) this.catalogNote=results.join(" / ");
      } catch(e) { if (request===this.request) this.error = String(e.message || e); }
      finally { if (request===this.request) { this.loading = false; cx.notify(); } }
    });
  }

  mergeModels(ids) {
    const rows = new Map(this.catalog.map(row=>[row.family,row]));
    for (const id of ids) {
      const row = modelRow(id);
      if (row) rows.set(row.family,row);
    }
    this.catalog = FAMILY_ORDER.map(key=>rows.get(key));
  }

  async readAgy() {
    const r = await runModels(["agy-models"], 20000);
    if (r.code !== 0 && r.stderr?.includes("agy 로그인 필요"))
      return (this.distro?"WSL":"Windows")+"에서 agy login 필요";
    if (r.code !== 0) throw Error("agy 조회 실패");
    const rows = JSON.parse(r.stdout);
    if (!Array.isArray(rows)) throw Error("agy 목록 오류");
    this.agy = rows;
    localStorage.setItem("herdr.agy.models", JSON.stringify(rows));
    return "agy "+this.agyModels().length+"개";
  }

  async readCodex() {
    const response = await runModels([], 12000, "herdr-codex-catalog");
    if (response.code !== 0) throw Error("Codex 조회 실패");
    const {ids,source,efforts} = JSON.parse(response.stdout);
    const valid = ids.filter(id=>modelRow(id)?.vendor === "OpenAI");
    if (!valid.length) throw Error("Codex 목록 없음");
    if (efforts) {
      this.codexEfforts = efforts;
      localStorage.setItem("herdr.codex.efforts",JSON.stringify(efforts));
    }
    this.mergeModels(valid);
    return (source === "cache" ? "Codex 캐시" : "Codex CLI")+" "+valid.length+"/3";
  }

  async readClaude() {
    const curl = window()?.platform === "windows" ? "curl.exe" : "curl";
    const response = await exec(curl, ["--fail","--silent","--show-error","--location","--max-time","12",CLAUDE_DOC], {timeout:15000});
    if (response.code !== 0) throw Error("Claude 조회 실패");
    const ids = claudeIds(response.stdout);
    if (!ids.length) throw Error("Claude 모델 ID 없음");
    this.mergeModels(ids);
    return "Claude 공식 목록 "+ids.length+"/3";
  }

  refresh(cx) {
    if (this.refreshing || this.loading || this.saving) return;
    this.refreshing = true;
    this.openRole = null;
    this.catalogNote = "모델 목록을 조회하는 중…";
    cx.notify();
    cx.spawn(async cx=>{
      try {
        const previous = this.catalog.map(row=>row.id);
        const results = await readSelectedModels(this,true);
        if (this.selectionChanged || this.loading) return;
        localStorage.setItem(STORE,JSON.stringify(this.catalog.map(row=>row.id)));
        const changed = this.catalog.filter(row=>!previous.includes(row.id)).length;
        this.catalogNote = results.join("  /  ")+(changed ? "  ·  "+changed+"개 변경" : "");
      } finally { this.refreshing=false; cx.notify(); }
    });
  }

  save(cx) {
    if(this.loading || this.saving || this.refreshing || !this.snapshot) return;
    if(this.mode==="once") {
      if (!modelEnabled(this.models.main)) {
        this.error="이번에 사용할 모델을 선택하세요."; cx.notify(); return;
      }
      this.submitPick(this.models.main,this.efforts.main,cx);
      return;
    }
    const models = {...this.models};
    for(const id of ORDER) {
      if(!this.agyModels().some(row=>row.id===models[id]) && this.snapshot.roles.find(r=>r.id===id)?.model!==models[id] && !/^(claude-[a-z0-9-]+-\d[\d-]*|gpt-\d[a-z0-9.\-]*)$/.test(models[id])) {
        this.error = `${LABELS[id]}: 목록에서 모델을 선택하세요.`;
        this.triggers[id].focus(); cx.notify(); return;
      }
    }
    this.saving = true; this.error = ""; cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await runModels([...modelArgs("save"), "--payload", JSON.stringify({revision:this.snapshot.revision,models,efforts:this.efforts})], 35000);
        if(r.code !== 0) throw new Error(r.stderr.trim() || "모델 설정을 저장하지 못했습니다.");
        this.snapshot = JSON.parse(r.stdout);
        setShared("role-launcher.models", this.snapshot);
        notify({title:"역할 모델을 저장했습니다",body:"새로 여는 세션과 새로 위임하는 역할부터 적용됩니다.",level:"info"});
        closeOverlay(props().overlay);
      } catch(e) { this.error = String(e.message || e).slice(0,300); }
      finally { this.saving = false; cx.notify(); }
    });
  }

  agyModels() {
    const groups = new Map();
    for (const row of this.agy) {
      const match = /^(gemini-\d+(?:\.\d+)*-(?:hydrogen|neon))(?:-(low|medium|high|xhigh|max))?$/.exec(row.id);
      if (!match) continue;
      const [, id, effort] = match;
      if (!groups.has(id)) groups.set(id, {...row,id,label:row.label.replace(/\s*\([^)]*\)$/, ""),levels:[]});
      groups.get(id).levels.push(effort || "default");
    }
    return [...groups.values()];
  }

  levels(model) {
    if (model?.startsWith("gemini-")) {
      const available = this.agyModels().find(row=>row.id===model)?.levels || [];
      return ["default","low","medium","high","xhigh","max"].filter(level=>available.includes(level));
    }
    const catalog = model?.startsWith("gpt-") ? this.codexEfforts : this.snapshot?.claudeEfforts;
    return ["default", ...(catalog?.[model] || [])];
  }

  value(key) {
    return key.startsWith("effort-") ? this.efforts[key.slice(7)] : this.models[key];
  }

  options(key) {
    const ids=enabledHarnesses();
    if (!key.startsWith("effort-")) return this.catalog.concat(this.agyModels()).filter(row=>modelEnabled(row.id,ids));
    const role = key.slice(7), model = this.models[role];
    if (!modelEnabled(model,ids)) return [];
    const levels = this.levels(model);
    const saved = this.snapshot?.roles.find(row=>row.id===role && row.model===model);
    if (saved?.effort && !levels.includes(saved.effort)) levels.push(saved.effort);
    return levels.map(id=>({id,label:id==="default" ? "CLI 기본값" : id==="xhigh" ? "XHigh" : id[0].toUpperCase()+id.slice(1)}));
  }

  setOpen(id, open, cx) {
    if(this.loading || this.saving || this.refreshing || !this.snapshot || !this.options(id).length) return;
    if(open) {
      this.openRole = id;
      this.highlight = Math.max(0,this.options(id).findIndex(option=>option.id===this.value(id)));
      this.lists[id].focus();
    } else if(this.openRole === id) {
      this.openRole = null;
      this.triggers[id].focus();
    }
    cx.notify();
  }

  choose(id, option, cx) {
    if(!option || this.loading || this.saving || this.refreshing) return;
    if (id.startsWith("effort-")) this.efforts[id.slice(7)] = option.id;
    else if (this.models[id] !== option.id) {
      this.models[id] = option.id;
      const levels = this.levels(option.id);
      if (!levels.includes(this.efforts[id])) this.efforts[id] = levels.includes("default") ? "default" : levels.includes("high") ? "high" : levels[0];
    }
    this.error = "";
    this.setOpen(id, false, cx);
  }

  picker(id, t, busy) {
    const effort=id.startsWith("effort-"), role=effort?id.slice(7):id;
    const value=this.value(id), options=this.options(id), current=options.find(option=>option.id===value);
    const existing=this.snapshot?.roles.find(role=>role.id===id && role.model===this.models[id]);
    const opened=this.openRole===id;
    const hidden=this.models[role] && !modelEnabled(this.models[role]);
    const placeholder=effort?"—":this.mode==="once"?"모델 선택":"기존 설정 유지";
    const trigger=Button.new(`model-${id}`).track_focus(this.triggers[id]).tab_index(0)
      .w_full().h(40).px(12).rounded(5).border_1().border_color(opened?t.accent:t.input)
      .bg(t.background).text_color(t.foreground).disabled(busy || !this.snapshot || !options.length)
      .hover(s=>s.bg(t.hover)).focus(s=>s.border_color(t.accent))
      .on_click((_e,cx)=>this.setOpen(id,!opened,cx))
      .child(h_flex().w_full().items_center().justify_between()
        .child(div().text_size(12.5).child(hidden?placeholder:current?.label || existing?.display || value || (this.loading?"불러오는 중…":"모델 선택")))
        .child(div().text_size(11).text_color(t.muted).child("▾")));
    const list=v_flex().id(`options-${id}`).role("list_box").track_focus(this.lists[id])
      .max_h(320).overflow_y_scroll().w(effort?148:330).p(4).gap(2).rounded(5).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground)
      .on_key_down((e,cx)=>{
        if(e.key==="down"||e.key==="up") this.highlight=(this.highlight+(e.key==="down"?1:options.length-1))%options.length;
        else if(e.key==="home") this.highlight=0;
        else if(e.key==="end") this.highlight=options.length-1;
        else if(e.key==="enter") this.choose(id,options[this.highlight],cx);
        else if(e.key==="escape") this.setOpen(id,false,cx);
        else if(e.key==="tab") { this.openRole=null; cx.notify(); return; }
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .children(options.flatMap((option,index)=>[
        ...(!effort && (index===0 || option.vendor!==options[index-1].vendor)
          ? [div().px(10).py(6).text_size(11).font_semibold().text_color(t.muted).child(`${option.vendor} · ${option.provider}`)] : []),
        h_flex().id(`${id}-${option.id}`).role("list_box_option")
        .aria_selected(value===option.id).when(index===this.highlight,el=>el.aria_active_descendant())
        .flex_none().min_h(effort?32:44).px(10).gap(10).items_center().rounded(3).cursor_pointer()
        .when(index===this.highlight,el=>el.bg(t.selected)).hover(s=>s.bg(t.hover))
        .on_click((_e,cx)=>this.choose(id,option,cx))
        .child(div().w(14).text_size(12).child(value===option.id?"✓":""))
        .child(v_flex().flex_1().gap(2)
          .child(div().text_size(12.5).font_semibold().child(option.label))
          .when(!effort,el=>el.child(div().text_size(10.5).text_color(t.muted).child(option.id))))
        .when(!effort,el=>el.child(div().text_size(11).text_color(t.muted).child(option.provider)))]));
    return Select.new(`select-${id}`).flex_1().min_w(0).open(opened).disabled(busy || !this.snapshot || !options.length)
      .accessibility_label(`${LABELS[role]} ${effort?"추론 레벨":"모델"}`).track_focus(this.triggers[id]).content_focus_handle(this.lists[id])
      .on_open_change((open,cx)=>this.setOpen(id,open,cx))
      .on_confirm((_e,cx)=>this.choose(id,options[this.highlight],cx))
      .child(Popup.new(`popup-${id}`,trigger).anchor("bottom_left").when(opened,el=>el.content(list)));
  }

  render() {
    const t=theme(), busy=this.loading || this.saving || this.refreshing;
    const button=(id,label,action,primary=false) => Button.new(id).h(36).px(14).rounded(5).border_1()
      .border_color(primary?t.solid:t.border).bg(primary?t.solid:t.surface)
      .text_color(primary?t.solid_foreground:t.foreground).text_size(12).disabled(busy)
      .hover(s=>s.opacity(0.88)).focus(s=>s.border_color(t.accent)).on_click(action).child(label);
    if(this.mode==="takeover") return takeoverDialog(this,t);
    if(this.mode==="agy-history") {
      return v_flex().size_full().p(18).gap(10).bg(t.popover).text_color(t.foreground)
        .child(h_flex().items_center().justify_between()
          .child(div().font_semibold().child("agy 대화 이어가기"))
          .child(button("history-cancel","닫기",()=>closeOverlay(props().overlay))))
        .when(this.loading,el=>el.child("대화 목록을 읽는 중…"))
        .when(Boolean(this.error),el=>el.child(div().text_color(t.blocked).child(this.error)))
        .when(!this.loading && !this.error && !this.history.length,el=>el.child("저장된 agy 대화가 없습니다."))
        .child(v_flex().id("agy-history-list").min_h(0).flex_1().overflow_y_scroll().children(this.history.map(row=>
          Button.new("history-"+row.id).flex_none().h(38).w_full().px(7).disabled(busy).tooltip(row.title+" · "+row.id)
            .hover(el=>el.bg(t.hover)).on_click((_e,cx)=>this.submitPick(row.id,null,cx))
            .child(h_flex().w_full().gap(10).items_center()
              .child(div().min_w(0).flex_1().truncate().text_size(12).child(row.title))
              .child(div().text_size(11).text_color(t.muted).child(row.date))))));
    }
    if (this.syncOpen) return syncDialog(this,t);
    if (this.harnessOpen) return harnessDialog(this,t);
    if (this.updatesOpen) return updatesDialog(this,t);
    const once=this.mode==="once";
    return v_flex().id("role-model-settings").track_focus(this.handle).w_full().min_h(0).p(20).gap(14)
      .bg(t.popover).text_color(t.foreground)
      .on_key_down((e,cx)=>{if(e.key==="escape"&&!this.saving){if(this.openRole)this.setOpen(this.openRole,false,cx);else closeOverlay(props().overlay);cx.stop_propagation();}})
      .child(h_flex().items_center().justify_between()
        .child(once?div().text_size(17).font_semibold().child("이번 메인 세션"):settingsTabs(this,t))
        .child(button("model-refresh",this.refreshing?"조회 중…":"최신 모델 조회",(_e,cx)=>this.refresh(cx))))
      .child(h_flex().gap(12).items_center().text_size(11).text_color(t.muted)
        .child(div().w(82).child("역할")).child(div().flex_1().child("모델")).child(div().w(142).child("추론 레벨")))
      .child(v_flex().gap(10).children((once?["main"]:ORDER).map(id=>{
        const value=this.models[id]??"";
        const provider=!modelEnabled(value)?"":value.startsWith("claude-")?"Claude Code":value.startsWith("gpt-")?"Codex":"agy";
        return h_flex().gap(12).items_center()
          .child(v_flex().w(82).flex_none().gap(2).child(div().text_size(12.5).font_semibold().child(LABELS[id]))
            .child(div().text_size(10.5).text_color(t.muted).child(provider)))
          .child(this.picker(id,t,busy))
          .child(h_flex().w(142).flex_none().child(this.picker("effort-"+id,t,busy)));
      })))
      .child(v_flex().gap(4).text_size(11).text_color(t.muted)
        .child(this.catalogNote)
        .when(!once,el=>el.child("아키텍처와 리뷰는 각각 새 세션으로 열립니다. 모델 이용 권한은 계정에 따라 다릅니다.")))
      .when(this.loading,el=>el.child(div().text_size(12).child((this.distro?"WSL":"Windows")+"에서 설정을 읽는 중…")))
      .when(Boolean(this.error),el=>el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .child(h_flex().gap(8).items_center()
        .when(!once,el=>el.child(button("model-defaults","기본값 선택",(_e,cx)=>{
          for(const [role,family] of Object.entries({main:"opus",code:"opus",planner:"fable",architect:"astra",reviewer:"astra"})) {
            const row=this.options(role).find(row=>row.family===family);
            if (row) { this.models[role]=row.id; this.efforts[role]="default"; }
          }
          this.openRole=null;this.error="";cx.notify();
        })))
        .child(div().flex_1())
        .when(Boolean(this.error),el=>el.child(button("model-reload","다시 읽기",(_e,cx)=>this.load(cx))))
        .child(button("model-cancel","취소",()=>closeOverlay(props().overlay)))
        .child(button("model-save",once?(this.saving?"여는 중…":"메인 실행"):(this.saving?"저장 중…":"저장"),(_e,cx)=>this.save(cx),true)));
  }
}
