"""Install the Windows desktop with local settings or a shared WSL backend."""
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import uuid
from src.bin import customs_update as updater
from src.roles import templates as roles


def ubuntu_registered():
    # Running the wsl.exe stub can open the WSL installation prompt.
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Lxss") as root:
            for index in range(winreg.QueryInfoKey(root)[0]):
                try:
                    with winreg.OpenKey(root, winreg.EnumKey(root, index)) as key:
                        if winreg.QueryValueEx(key, "DistributionName")[0].lower() == "ubuntu":
                            return True
                except OSError:
                    continue
    except OSError:
        pass
    return False


def select_distro(windows_only, requested):
    if windows_only:
        return None
    if requested is not None:
        if not requested.strip() or any(c in requested for c in "\\/:") or requested in (".", ".."):
            raise ValueError("WSL 배포판 이름을 확인하세요.")
        return requested
    old = updater.read(updater.state_dir()/"installed.json", {})
    if old.get("platform") == "windows":
        return old.get("distro") or None
    return "Ubuntu" if ubuntu_registered() else None


def resolve(name, *candidates):
    for candidate in [shutil.which(name), *candidates]:
        if candidate and Path(candidate).is_file():
            return str(Path(candidate).absolute())
    raise ValueError(f"{name} 실행 파일을 찾을 수 없습니다.")


def install_windows(source, distro, dry_run, apply_files, add_desktop_ui):
    local = Path(os.environ["LOCALAPPDATA"])
    roaming = Path(os.environ["APPDATA"])
    app = Path(os.getenv("HERDR_APP_HOME") or Path.home()/".config/herdr-app").absolute()
    if not (app/"mods/tabs/main.js").is_file():
        raise ValueError("먼저 Herdr 데스크톱 앱을 한 번 여세요.")
    if sys.version_info < (3, 11):
        raise ValueError("Python 3.11 이상이 필요합니다.")
    print("설치 환경 · Windows" + (" + WSL " + distro if distro else " 단독"))
    if distro:
        prefix = ["wsl.exe", "-d", distro, "--exec"]
        def wsl(*args):
            return subprocess.check_output(prefix+list(args),encoding="utf8").strip()

        script = wsl("wslpath", "-a", str(source/"install.py"))
        old = updater.read(updater.state_dir()/"installed.json", {})
        seed = []
        if old.get("platform") == "windows" and not old.get("distro"):
            win_config = Path(old.get("config") or Path.home()/".config").absolute()
            seed = ["--seed-config", wsl("wslpath", "-a", str(win_config))]
            print("WSL에 없는 역할 설정과 개인 지침을 Windows에서 가져옵니다.")
        home, config, wsl_node = json.loads(wsl("python3","-c",
            "from pathlib import Path;import json,os,shutil;"
            "print(json.dumps([str(Path.home()),str(os.environ.get('XDG_CONFIG_HOME') or Path.home()/'.config'),"
            "shutil.which('node') or str(Path.home()/'.local/bin/node')]))"))
        templates = "\\\\wsl.localhost\\"+distro+"\\"+"\\".join(PurePosixPath(config).parts[1:])+r"\herdr-core\templates"
    else:
        home = wsl_node = ""
        config = Path(os.getenv("XDG_CONFIG_HOME") or Path.home()/".config").absolute()
        templates = str(config/"herdr-core/templates")
    hc = resolve("hc.exe", local/"Programs/herdr-core/hc.exe")
    desktop = resolve("herdr-app.exe",local/"Programs/herdr-app/herdr-app.exe")
    # Prefer a stable PowerShell installation over the private copy bundled
    # with the application running this installer.
    windows = Path(os.environ.get("SystemRoot", "C:/Windows"))
    powershell = next((str(p) for p in (
        Path(os.environ.get("ProgramFiles", "C:/Program Files"))/"PowerShell/7/pwsh.exe",
        local/"Microsoft/WindowsApps/pwsh.exe",
    ) if p.is_file()), str(windows/"System32/WindowsPowerShell/v1.0/powershell.exe"))
    node = str(Path(resolve("node.exe")).resolve())
    codex_install = roaming/"npm/node_modules/@openai/codex"
    codex = resolve("codex.exe", Path.home()/".local/bin/codex.exe",
                    *codex_install.glob("node_modules/@openai/codex-win32-*/vendor/*/bin/codex.exe"))
    claude = resolve("claude.exe",Path.home()/".local/bin/claude.exe",
                     *(local/"Microsoft/WinGet/Packages").glob("Anthropic.ClaudeCode_*/claude.exe"))
    subprocess.run([node,"-e","new (require('node:sqlite').DatabaseSync)(':memory:').close()"],check=True)
    markers = dict(APP=desktop,HC=hc,NODE=node,PYTHON=sys.executable,APP_HOME=str(app),BIN=home+"/.local/bin",
                   WSL_HOME=home,WIN_HOME=str(Path.home()),POWERSHELL=powershell,
                   WSL_NODE=wsl_node,DISTRO=distro or "",TEMPLATES=templates,
                   WSL_TPS=home+"/.local/share/herdr/tps/bin/herdr-tps.cjs",CODEX=codex,CLAUDE=claude)
    files = {}
    extras = {}
    tools = dict(claude=claude, codex=codex, node=node, hc=hc)
    local_config = [f"{key.upper()} = {value!r}" for key, value in tools.items()]
    files[app/"herdr_agy.py"] = ((source/"src/bin/herdr_agy.py").read_bytes(), 0o644)
    if not distro:
        local_config.extend(["from pathlib import Path", f"CONFIG = Path({str(config)!r})", "FRESH = ['--no-daemon']"])
        for name in ("herdr-role-models", "herdr-codex-catalog", "herdr_effort.py"):
            files[app/name] = ((source/"src/bin"/name).read_bytes(), 0o644 if name.endswith(".py") else 0o755)
        extras = roles.stage(files, source, config, updater.state_dir(), tools,
                             lambda name: resolve(name+".exe", Path.home()/".local/bin"/(name+".exe")), ["--no-daemon"])
    files[app/"herdr_local.py"] = (("\n".join(local_config)+"\n").encode("utf8"), 0o600)
    def add(target, path):
        text = path.read_text(encoding="utf8")
        text = re.sub(r"@([A-Z_]+)@",lambda m:json.dumps(markers[m[1]],ensure_ascii=False)[1:-1],text)
        files[target] = (text.encode("utf8"),0o644)
    for mod in ("wsl-home-menu", "wsl-home-spaces"):
        add(app/"mods"/mod/"shell.js",source/"src/mods/windows/shell.js")
    mods, first = add_desktop_ui(files, source, app, "windows", markers)
    for name in ("herdr-document.cjs","herdr-context.cjs","herdr-work.cjs","herdr-activity.cjs","herdr-autosave.cjs","herdr-charts.cjs",
                 "herdr-history.cjs", "herdr-lifecycle.cjs","herdr-policy.cjs","herdr-relay.cjs","herdr-tps.cjs","agy-tps.cjs","windows-role.cjs"):
        add(app/name,source/"src/bin"/name)
    add(app/"herdr-quota.py",source/"src/bin/herdr-quota")
    add(app/"herdr-mermaid.py",source/"src/bin/herdr-mermaid")
    add(app/"herdr-mermaid.cjs",source/"src/bin/herdr-mermaid.cjs")
    launcher = Path.home()/".local/bin/herdr-mermaid.cmd"
    files[launcher] = (f'@echo off\r\nchcp 65001 >nul\r\n"{sys.executable}" -B -X utf8 "{app/"herdr-mermaid.py"}" %*\r\n'.encode("utf8"), 0o644)
    commit = updater.add_release(files, source, "windows",
                                 dict(hc=hc, desktop=desktop, node=node, codex=codex, claude=claude),
                                 app, distro)
    files.update(extras)
    def verify():
        if not distro:
            listing = subprocess.check_output([sys.executable,"-B","-X","utf8",str(app/"herdr-role-models"),"list"],
                                              timeout=20)
            if len(json.loads(listing)["roles"]) != 5:
                raise ValueError("Windows 역할 설정을 확인하세요.")
        subprocess.run([node,"-e","require(process.argv[1])",str(app/"herdr-autosave.cjs")],check=True,timeout=20)
        adapter=str(app/"windows-role.cjs")
        subprocess.run([node,adapter,"delegate","--help"],stdout=subprocess.DEVNULL,timeout=20,check=True)
        for provider in ("claude","codex"):
            subprocess.run([node,adapter,"check","main","--takeover",provider,
                            "--from","00000000-0000-4000-8000-000000000000"],timeout=30,check=True)
        for mod in mods:
            subprocess.run([desktop,"check",str(app/"mods"/mod)],timeout=45,check=True)
        for role in ("main","code","planner","architect","reviewer"):
            subprocess.run([node,adapter,"check",role],timeout=30,check=True)
    if not distro:
        apply_files(files, dry_run, verify)
        if first and not dry_run:
            print('Herdr에서 role-workspace 레이아웃을 선택하세요.')
        return
    # Check both destinations before committing either half of a desktop update.
    backend = prefix + ["python3", "-B", script, "--wsl-backend", *seed, "--source-commit", commit,
                        "--windows-mermaid", sys.executable, str(app/"herdr-mermaid.py")]
    apply_files(files, True, verify)
    subprocess.run(backend + ["--dry-run"], check=True)
    if dry_run:
        return
    token = uuid.uuid4().hex
    subprocess.run(backend + ["--transaction", token], check=True)
    try:
        apply_files(files, False, verify)
    except (Exception, KeyboardInterrupt):
        try:
            subprocess.run(backend + ["--restore-wsl", token], check=True)
        except (OSError, subprocess.SubprocessError) as error:
            raise ValueError("Windows 설치 및 WSL 복구 실패 · 두 환경의 설치 상태를 확인하세요.") from error
        raise
    if first and not dry_run:
        print('Herdr에서 role-workspace 레이아웃을 선택하세요.')
