import { View, div } from "gpui-kit";
import { Button, Select, Popup, h_flex, v_flex } from "gpui-base";
import { exec, theme, props, closeOverlay, setShared, notify, nextCommand, window } from "herdr";

const APP = "@APP@";
const TOOL = "@BIN@/herdr-role-models";
const ORDER = ["main", "code", "planner", "architect", "reviewer"];
const LABELS = {main:"메인", code:"구현", planner:"플래닝", architect:"아키텍처", reviewer:"리뷰"};
const DEFAULTS = {main:"claude-opus-5-5", code:"claude-opus-5-5", planner:"claude-fable-5-2", architect:"gpt-6-astra", reviewer:"gpt-6-astra"};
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
    if(this.mode==="takeover") this.loadContexts(cx);
    else if(this.mode==="agy-history") this.loadHistory(cx);
    else this.load(cx);
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "save") this.save(cx);
        if (command === "refresh" && !["agy-history","takeover"].includes(this.mode)) this.refresh(cx);
        if (this.triggers[command]) this.setOpen(command, true, cx);
      }
    });
  }

  submitPick(value,effort,cx) {
    if(this.saving || !this.dialog.ticket) return;
    this.saving=true; this.error=""; cx.notify();
    cx.spawn(async cx=>{
      try {
        const command=["pick",this.dialog.ticket,value.replace(/\./g,"_"),...(effort?[effort]:[])].join("--");
        const r=await exec(APP,["do","role-launcher."+command],{timeout:10000});
        if(r.code!==0 || JSON.parse(r.stdout).error) throw Error("실행 요청을 전달하지 못했습니다. 창을 다시 열어주세요.");
        closeOverlay(props().overlay);
      } catch(e) { this.error=String(e.message || e); }
      finally { this.saving=false; cx.notify(); }
    });
  }

  loadContexts(cx) {
    this.loading=true; this.error=""; this.contexts=[];
    cx.spawn(async cx=>{
      try {
        const folder=this.dialog.folder;
        const result=this.dialog.windows
          ? await exec("@NODE@",["@APP_HOME@\\windows-role.cjs","delegate","contexts","--cwd",folder],{timeout:20000})
          : await exec("@BIN@/herdr-delegate",["contexts","--cwd",folder],{on:"wsl",timeout:20000});
        if(result.code!==0) throw Error(result.stderr.trim() || "작업 목록을 읽지 못했습니다.");
        this.contexts=JSON.parse(result.stdout);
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

  load(cx) {
    this.loading = true; this.error = ""; cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await exec(TOOL, ["list"], {on:"wsl", timeout:10000});
        if(r.code !== 0) throw new Error(r.stderr.trim() || "설정을 읽지 못했습니다.");
        this.snapshot = JSON.parse(r.stdout);
        for(const role of this.snapshot.roles) {
          this.models[role.id] = role.model;
          this.efforts[role.id] = role.effort || "default";
        }
        setShared("role-launcher.models", this.snapshot);
        this.catalogNote = "Codex 조회 실패 · 이전 목록 표시";
        try {
          this.catalogNote = (await Promise.all([this.readCodex().catch(()=>"Codex 조회 실패"), this.readAgy().catch(()=>"agy 조회 불가")])).join(" / ");
        } catch (_) { /* Keep the offline catalog and its status. */ }
      } catch(e) { this.error = String(e.message || e); }
      finally { this.loading = false; cx.notify(); }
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
    const r = await exec(TOOL, ["agy-models"], {on:"wsl",timeout:20000});
    if (r.code !== 0) throw Error("agy 조회 실패");
    const rows = JSON.parse(r.stdout);
    if (!Array.isArray(rows)) throw Error("agy 목록 오류");
    this.agy = rows;
    localStorage.setItem("herdr.agy.models", JSON.stringify(rows));
    return "agy "+this.agyModels().length+"개";
  }

  async readCodex() {
    const response = await exec("@BIN@/herdr-codex-catalog", [], {on:"wsl",timeout:12000});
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
        const results = await Promise.all([
          this.readClaude().catch(()=>"Claude 조회 실패 · 이전 목록"),
          this.readCodex().catch(()=>"Codex 조회 실패 · 이전 목록"),
          this.readAgy().catch(()=>"agy 조회 실패 · 이전 목록")
        ]);
        localStorage.setItem(STORE,JSON.stringify(this.catalog.map(row=>row.id)));
        const changed = this.catalog.filter(row=>!previous.includes(row.id)).length;
        this.catalogNote = results.join("  /  ")+(changed ? "  ·  "+changed+"개 변경" : "");
      } finally { this.refreshing=false; cx.notify(); }
    });
  }

  save(cx) {
    if(this.loading || this.saving || this.refreshing || !this.snapshot) return;
    if(this.mode==="once") {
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
        const r = await exec(TOOL, ["save", "--payload", JSON.stringify({revision:this.snapshot.revision,models,efforts:this.efforts})], {on:"wsl",timeout:35000});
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
    if (!key.startsWith("effort-")) return this.catalog.concat(this.agyModels());
    const role = key.slice(7), model = this.models[role];
    const levels = this.levels(model);
    const saved = this.snapshot?.roles.find(row=>row.id===role && row.model===model);
    if (saved?.effort && !levels.includes(saved.effort)) levels.push(saved.effort);
    return levels.map(id=>({id,label:id==="default" ? "CLI 기본값" : id==="xhigh" ? "XHigh" : id[0].toUpperCase()+id.slice(1)}));
  }

  setOpen(id, open, cx) {
    if(this.loading || this.saving || this.refreshing || !this.snapshot) return;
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
    const trigger=Button.new(`model-${id}`).track_focus(this.triggers[id]).tab_index(0)
      .w_full().h(40).px(12).rounded(5).border_1().border_color(opened?t.accent:t.input)
      .bg(t.background).text_color(t.foreground).disabled(busy || !this.snapshot)
      .hover(s=>s.bg(t.hover)).focus(s=>s.border_color(t.accent))
      .on_click((_e,cx)=>this.setOpen(id,!opened,cx))
      .child(h_flex().w_full().items_center().justify_between()
        .child(div().text_size(12.5).child(current?.label || existing?.display || value || (this.loading?"불러오는 중…":"모델 선택")))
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
    return Select.new(`select-${id}`).flex_1().min_w(0).open(opened).disabled(busy || !this.snapshot)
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
    if(this.mode==="takeover") {
      const providers=[["claude","Claude Code"],["codex","Codex"],["agy","agy"]];
      return v_flex().size_full().p(18).gap(10).bg(t.popover).text_color(t.foreground)
        .child(h_flex().items_center().justify_between()
          .child(div().font_semibold().child("메인 작업 인수"))
          .child(button("contexts-close","닫기",()=>closeOverlay(props().overlay))))
        .child(div().text_size(12).truncate().text_color(t.muted).child(this.dialog.folder))
        .child(div().text_size(12).child("선택한 작업의 요약과 자식 회신을 새 메인으로 넘깁니다."))
        .when(this.loading,el=>el.child("작업을 확인하는 중…"))
        .when(Boolean(this.error),el=>el.child(div().text_color(t.blocked).child(this.error)))
        .when(!this.loading && !this.error && !this.contexts.length,el=>el.child("이 폴더에 저장된 메인 요약이나 위임이 없습니다."))
        .child(v_flex().id("context-list").min_h(0).flex_1().overflow_y_scroll().gap(8)
          .children(this.contexts.map(row=>{
            const date=new Date(row.updated);
            const when=(date.getMonth()+1)+"/"+date.getDate()+" "+date.getHours()+":"+String(date.getMinutes()).padStart(2,"0");
            const source=(row.agent || "기존 세션").split(":")[0]+" · "+row.owner;
            return v_flex().id("main-"+row.ticket).flex_none().p(10).gap(6).border_1().border_color(t.border).rounded(5)
              .child(div().text_size(11.5).text_color(t.muted).child(when+" · "+source+" · 위임 "+row.jobs+"건 · 미확인 "+row.unconfirmed+"건"))
              .child(div().text_size(13).child((row.preview || "위임 기록").replace(/\s+/g," ").slice(0,135)))
              .child(h_flex().gap(6).children(providers.map(([key,label])=>
                button("claim-"+key+"-"+row.ticket,label,(_e,cx)=>this.submitPick(row.ticket,key,cx)))));
          })));
    }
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
    const once=this.mode==="once";
    return v_flex().id("role-model-settings").track_focus(this.handle).w_full().min_h(0).p(20).gap(14)
      .bg(t.popover).text_color(t.foreground)
      .on_key_down((e,cx)=>{if(e.key==="escape"&&!this.saving){if(this.openRole)this.setOpen(this.openRole,false,cx);else closeOverlay(props().overlay);cx.stop_propagation();}})
      .child(h_flex().items_center().justify_between()
        .child(div().text_size(17).font_semibold().child(once?"이번 메인 세션":"역할별 모델 설정"))
        .child(button("model-refresh",this.refreshing?"조회 중…":"최신 모델 조회",(_e,cx)=>this.refresh(cx))))
      .child(h_flex().gap(12).items_center().text_size(11).text_color(t.muted)
        .child(div().w(82).child("역할")).child(div().flex_1().child("모델")).child(div().w(142).child("추론 레벨")))
      .child(v_flex().gap(10).children((once?["main"]:ORDER).map(id=>{
        const value=this.models[id]??"";
        const provider=value.startsWith("claude-")?"Claude Code":value.startsWith("gpt-")?"Codex":value.startsWith("gemini-")?"agy":"";
        return h_flex().gap(12).items_center()
          .child(v_flex().w(82).flex_none().gap(2).child(div().text_size(12.5).font_semibold().child(LABELS[id]))
            .child(div().text_size(10.5).text_color(t.muted).child(provider)))
          .child(this.picker(id,t,busy))
          .child(h_flex().w(142).flex_none().child(this.picker("effort-"+id,t,busy)));
      })))
      .child(v_flex().gap(4).text_size(11).text_color(t.muted)
        .child(this.catalogNote)
        .when(!once,el=>el.child("아키텍처와 리뷰는 각각 새 세션으로 열립니다. 모델 이용 권한은 계정에 따라 다릅니다.")))
      .when(this.loading,el=>el.child(div().text_size(12).child("WSL에서 설정을 읽는 중…")))
      .when(Boolean(this.error),el=>el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .child(h_flex().gap(8).items_center()
        .when(!once,el=>el.child(button("model-defaults","기본값 선택",(_e,cx)=>{
          this.models={...DEFAULTS}; this.efforts=Object.fromEntries(ORDER.map(role=>[role,"default"]));
          for(const [role,family] of Object.entries({main:"opus",code:"opus",planner:"fable",architect:"astra",reviewer:"astra"}))
            this.models[role]=this.catalog.find(row=>row.family===family).id;
          this.openRole=null;this.error="";cx.notify();
        })))
        .child(div().flex_1())
        .when(Boolean(this.error),el=>el.child(button("model-reload","다시 읽기",(_e,cx)=>this.load(cx))))
        .child(button("model-cancel","취소",()=>closeOverlay(props().overlay)))
        .child(button("model-save",once?(this.saving?"여는 중…":"메인 실행"):(this.saving?"저장 중…":"저장"),(_e,cx)=>this.save(cx),true)));
  }
}
