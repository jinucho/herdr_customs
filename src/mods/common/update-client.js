// The desktop owns notifications even when the focused terminal is in WSL.
import { exec, notify, shared, setShared } from "herdr";

const KEY = "herdr-customs.available";
export function updateBadge() { return shared(KEY) || ""; }

export async function requestUpdate(action, ...args) {
  const r = await exec("@PYTHON@", ["-I","-B","@UPDATER@",action,...args], {timeout:action==="harnesses"?450000:240000});
  const state = JSON.parse(r.stdout);
  if (r.code !== 0 || state.failure) throw Error(state.failure || "업데이트 도구를 실행하지 못했습니다.");
  if (action==="harnesses") return state;
  const badge = state.badge ? state.latest.version : "";
  if (updateBadge() !== badge) setShared(KEY, badge);
  if (action==="auto" || action==="check") {
    const warning=state.desktopWarning || "", key=KEY+".desktop-warning";
    if ((shared(key) || "")!==warning) {
      setShared(key,warning);
      if (warning && state.alerts) notify({title:"Herdr 화면 갱신 보류",body:warning,
        level:"error",action:{name:"role-launcher.updates"}});
    }
  }
  if (state.alert) notify({
    title:"Herdr Customs "+badge+" 업데이트",
    body:"새 버전이 있습니다. 클릭하면 변경 사항을 볼 수 있습니다.",
    level:"info", action:{name:"role-launcher.updates"}
  });
  return state;
}

export function watchUpdates(cx) {
  const check = cx => cx.spawn(async cx => {
    let seconds = 6*60*60;
    try {
      const data = await requestUpdate("auto");
      seconds = data.running ? 3 : data.delay || seconds;
    } catch { /* Offline checks must not interrupt a terminal. Manual checks show errors. */ }
    cx.timer.after(seconds*1000, check);
  });
  check(cx);
}
