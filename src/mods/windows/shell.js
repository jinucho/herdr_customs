// The null machine is Windows. Only a missing space defaults to Ubuntu.
export function activeMachine(space) {
  return space ? space.machine ?? null : "wsl";
}

export function shell(machine) {
  if (machine == null) return { label: "PowerShell", folder: "@WIN_HOME@", argv: ["@POWERSHELL@", "-NoLogo"] };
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
