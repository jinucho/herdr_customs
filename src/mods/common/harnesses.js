import { shared, setShared, run } from "herdr";

// A desktop owns one selection, including its WSL spaces. Never change role
// templates or remove history when the user hides a harness.
const key = "herdr.customs.harnesses";
export const harnessNames = {codex:"Codex", claude:"Claude Code", agy:"agy"};

export function enabledHarnesses() {
  const saved = shared(key);
  const all = Object.keys(harnessNames);
  const valid = Array.isArray(saved) ? all.filter(id => saved.includes(id)) : [];
  return valid.length ? valid : all;
}

export function toggleHarness(id) {
  const current = enabledHarnesses();
  if (!Object.hasOwn(harnessNames,id)) return;
  const enable = !current.includes(id);
  const next = enable ? [...current,id] : current.filter(item => item !== id);
  if (!next.length) return;
  setHarnesses(next);
}

export function setHarnesses(ids) {
  const current=enabledHarnesses();
  if (!ids.length || ids.some(id=>!Object.hasOwn(harnessNames,id))) throw Error("하네스 선택을 확인하세요.");
  setShared(key,ids);
  if (ids.some(id=>!current.includes(id))) run("role-launcher.harness-enabled");
}

export function modelEnabled(model, ids=enabledHarnesses()) {
  if (!model) return false;
  const id = model.startsWith("gpt-") ? "codex" : model.startsWith("claude-") ? "claude"
    : model.startsWith("gemini-") ? "agy" : null;
  return ids.includes(id);
}

export function modelArgs(action) {
  return enabledHarnesses().includes("claude") ? [action] : [action,"--skip-claude-cache"];
}

export async function readSelectedModels(view, manual=false) {
  const ids=enabledHarnesses(), tasks=[];
  if (manual && ids.includes("claude")) tasks.push(view.readClaude().catch(()=>"Claude 조회 실패 · 이전 목록"));
  if (ids.includes("codex")) tasks.push(view.readCodex().catch(()=>"Codex 조회 실패 · 이전 목록"));
  if (ids.includes("agy")) tasks.push(view.readAgy().catch(()=>"agy 조회 실패 · 이전 목록"));
  return tasks.length ? Promise.all(tasks) : ["Claude 저장 목록"];
}
