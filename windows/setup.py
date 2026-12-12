"""Render the native desktop mods and install the matching backend in WSL."""
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys


def resolve(name, *candidates):
    for candidate in [shutil.which(name), *candidates]:
        if candidate and Path(candidate).is_file():
            return str(Path(candidate).absolute())
    raise ValueError(f"{name} 실행 파일을 찾을 수 없습니다.")


def install_windows(source, distro, dry_run, apply_files, manage_layout, add_shared_ui):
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
    node = str(Path(resolve("node.exe")).resolve())
    codex_install = roaming/"npm/node_modules/@openai/codex"
    codex = resolve("codex.exe",*codex_install.glob("node_modules/@openai/codex-win32-*/vendor/*/bin/codex.exe"))
    claude = resolve("claude.exe",Path.home()/".local/bin/claude.exe",
                     *(local/"Microsoft/WinGet/Packages").glob("Anthropic.ClaudeCode_*/claude.exe"))
    subprocess.run([node,"-e","new (require('node:sqlite').DatabaseSync)(':memory:').close()"],check=True)
    # Construct a full UNC name rather than assuming a Windows drive or WSL user.
    templates = "\\\\wsl.localhost\\"+distro+"\\"+"\\".join(PurePosixPath(config).parts[1:])+r"\herdr-core\templates"
    markers = dict(APP=desktop,HC=hc,NODE=node,PYTHON=sys.executable,APP_HOME=str(app),BIN=home+"/.local/bin",
                   WSL_HOME=home,WSL_NODE=wsl_node,DISTRO=distro,TEMPLATES=templates,
                   WSL_TPS=home+"/.local/share/herdr/tps/bin/herdr-tps.cjs",CODEX=codex,CLAUDE=claude)
    files = {}
    def add(target, path):
        text = path.read_text(encoding="utf8")
        text = re.sub(r"@([A-Z_]+)@",lambda m:json.dumps(markers[m[1]],ensure_ascii=False)[1:-1],text)
        files[target] = (text.encode("utf8"),0o644)
    add_shared_ui(files, source, app)
    mods = ["role-launcher","role-model-settings","wsl-home-tabs","wsl-home-spaces","wsl-home-menu","tps-report"]
    for mod in mods:
        folder = source/("src" if mod=="tps-report" else "windows")/"mods"/mod
        for name in ("main.js","mod.json"):
            add(app/"mods"/mod/name,folder/name)
    for name in ("herdr-document.cjs","herdr-context.cjs","herdr-work.cjs","herdr-activity.cjs","herdr-autosave.cjs",
                 "herdr-policy.cjs","herdr-relay.cjs","herdr-tps.cjs","agy-tps.cjs"):
        add(app/name,source/"src/bin"/name)
    add(app/"windows-role.cjs",source/"windows/windows-role.cjs")
    add(app/"herdr-quota.py",source/"src/bin/herdr-quota")
    layout=app/"layouts/role-workspace.json"
    first=not layout.exists()
    manage_layout(files,layout,source/"windows/layouts/role-workspace.json")
    subprocess.run(prefix+["python3",script,"--wsl-backend"]+(["--dry-run"] if dry_run else []),check=True)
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
    apply_files(files,dry_run,verify)
    if first and not dry_run:
        print('Herdr에서 role-workspace 레이아웃을 선택하세요.')
