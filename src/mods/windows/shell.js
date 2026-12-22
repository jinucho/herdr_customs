import { run } from "herdr";

// The null machine is Windows. Default to Ubuntu only on dual installations.
export function activeMachine(space) {
  return space ? space.machine ?? null : "@DISTRO@" ? "wsl" : null;
}

// PowerShell tracks its own location separately from the process directory
// Herdr sees. Keep this shell in sync without editing the user's profile.
const syncLocation = `
function global:Sync-HerdrLocation {
  if ($PWD.Provider.Name -eq 'FileSystem') {
    try { [Environment]::CurrentDirectory = $PWD.ProviderPath } catch {}
  }
}
Sync-HerdrLocation
if ($ExecutionContext.SessionState.InvokeCommand.PSObject.Properties['LocationChangedAction']) {
  $ExecutionContext.SessionState.InvokeCommand.LocationChangedAction = [Delegate]::Combine(
    $ExecutionContext.SessionState.InvokeCommand.LocationChangedAction,
    [System.EventHandler[System.Management.Automation.LocationChangedEventArgs]]{ Sync-HerdrLocation }
  )
} else {
  $global:HerdrPreviousPrompt = (Get-Command prompt).ScriptBlock
  function global:prompt { Sync-HerdrLocation; & $global:HerdrPreviousPrompt }
}
`.trim();

export function shell(machine) {
  if (machine == null) return { label: "PowerShell", folder: "@WIN_HOME@", argv: ["@POWERSHELL@", "-NoLogo", "-NoExit", "-Command", syncLocation] };
  if (machine === "wsl") return { label: "Ubuntu (WSL)", folder: "@WSL_HOME@" };
  return { label: "Terminal" };
}

export function newSpace(machine, agent) {
  const { folder, argv } = shell(machine);
  return {
    machine: machine ?? "",
    ...(folder ? { folder } : {}),
    ...(machine === "wsl" ? { name: "Ubuntu WSL", tab: "Ubuntu" } : {}),
    ...(argv ? { argv } : {}),
    ...agent
  };
}

export function openTab(space, agent) {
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
