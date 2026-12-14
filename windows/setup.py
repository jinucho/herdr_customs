"""Render the native desktop mods and install the matching backend in WSL."""
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import uuid
from src.bin import customs_update as updater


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
    prefix = ["wsl.exe", "-d", distro, "--exec"]
    def wsl(*args):
        return subprocess.check_output(prefix+list(args),encoding="utf8").strip()

    script = wsl("wslpath", "-a", str(source/"install.py"))
    context = json.loads(wsl("python3","-c",
        "from pathlib import Path;import json,os,shutil;"
        "print(json.dumps([str(Path.home()),str(os.environ.get('XDG_CONFIG_HOME') or Path.home()/'.config'),"
        "shutil.which('node') or str(Path.home()/'.local/bin/node')]))"))
    home, config, wsl_node = context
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
    codex = resolve("codex.exe",*codex_install.glob("node_modules/@openai/codex-win32-*/vendor/*/bin/codex.exe"))
    claude = resolve("claude.exe",Path.home()/".local/bin/claude.exe",
                     *(local/"Microsoft/WinGet/Packages").glob("Anthropic.ClaudeCode_*/claude.exe"))
    subprocess.run([node,"-e","new (require('node:sqlite').DatabaseSync)(':memory:').close()"],check=True)
    # Construct a full UNC name rather than assuming a Windows drive or WSL user.
    templates = "\\\\wsl.localhost\\"+distro+"\\"+"\\".join(PurePosixPath(config).parts[1:])+r"\herdr-core\templates"
    markers = dict(APP=desktop,HC=hc,NODE=node,PYTHON=sys.executable,APP_HOME=str(app),BIN=home+"/.local/bin",
                   WSL_HOME=home,WIN_HOME=str(Path.home()),POWERSHELL=powershell,
                   WSL_NODE=wsl_node,DISTRO=distro,TEMPLATES=templates,
                   WSL_TPS=home+"/.local/share/herdr/tps/bin/herdr-tps.cjs",CODEX=codex,CLAUDE=claude)
    files = {}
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
    backend = prefix + ["python3", "-B", script, "--wsl-backend", "--source-commit", commit,
                        "--windows-mermaid", sys.executable, str(app/"herdr-mermaid.py")]
    def verify():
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
    # Check both destinations before committing either half of a desktop update.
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
