#!/usr/bin/env python3
"""Install Herdr Customs on macOS or Windows, optionally including WSL."""
import argparse
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import re
from src.bin import customs_update as updater, desktop_ui
from src.bin.customs_update import apply_files, restore_files, transaction_dir
from src.roles import templates
from src.roles.templates import split_template

ROLES = ("main", "code", "planner", "architect", "reviewer")
MODS = {
    "macos": ("role-launcher", "role-model-settings", "tps-report", "math-view", "mermaid-view"),
    "windows": ("role-launcher", "role-model-settings", "wsl-home-tabs", "wsl-home-spaces", "wsl-home-menu", "tps-report", "mermaid-view"),
}
SHARED_UI = {"role-launcher": ("toolbar.js",), "role-model-settings": ("takeover.js", "updates.js", "sync.js")}


def executable(name):
    for directory in [str(Path.home()/".local/bin"), *os.get_exec_path(),
                      "/opt/homebrew/bin", "/usr/local/bin"]:
        if sys.platform.startswith("linux") and re.match(r"^/mnt/[a-z]/", directory, re.I):
            continue
        path = Path(directory).absolute() / name
        if path.is_file() and os.access(path, os.X_OK):
            return str(path)
    raise ValueError(f"{name} 실행 파일을 찾을 수 없습니다. 설치 후 터미널에서 {name} 명령이 실행되는지 확인하세요.")


def install(source, dry_run, backend=False, transaction=None, commit=None, windows_mermaid=None, seed_config=None):
    if sys.version_info < (3, 11):
        raise ValueError("Python 3.11 이상이 필요합니다.")
    home = Path.home()
    bin_dir = home / ".local/bin"
    config = Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config").absolute()
    app = Path(os.environ.get("HERDR_APP_HOME") or config / "herdr-app").absolute()
    if not backend and not (app / "layouts/main.json").is_file():
        raise ValueError(f"Herdr를 한 번 실행한 뒤 다시 시도하세요. 앱 설정 위치: {app}")
    tools = {key: executable(key) for key in (("claude", "codex", "node", "hc") if backend else ("claude", "codex", "node", "hc", "herdr-app"))}
    subprocess.run([tools["node"], "-e", "new (require('node:sqlite').DatabaseSync)(':memory:').close()"], check=True)
    help_text = subprocess.check_output([tools["codex"], "--help"], text=True, timeout=20)
    fresh = ["--no-daemon"] if "--no-daemon" in help_text else []
    files = {}
    def add(path, text, mode=0o644):
        files[path] = (text.encode("utf8"), mode)

    # LaunchServices may start Herdr with a shorter PATH than Terminal.
    dirs = list(dict.fromkeys([str(bin_dir), *(str(Path(p).parent) for p in tools.values())]))
    local = ["import os", "from pathlib import Path",
             f"CONFIG = Path({str(config)!r})", f"FRESH = {fresh!r}",
             f"os.environ['PATH'] = {os.pathsep.join(dirs)!r} + os.pathsep + os.environ.get('PATH', '')"]
    for key in ("claude", "codex", "node", "hc"):
        local.append(f"{key.upper()} = {tools[key]!r}")
    add(bin_dir / "herdr_local.py", "\n".join(local)+"\n")
    # herdr-math draws into a pane of this machine's window, so the WSL backend skips it.
    for name in ("herdr-role-session", "herdr-role-models", "herdr-codex-catalog",
                 "herdr-quota", "herdr-delegate", "herdr-document.cjs", "herdr-mermaid", *(() if backend else ("herdr-math",))):
        content = (source / "src/bin" / name).read_text(encoding="utf8")
        if name == "herdr-mermaid" and backend and windows_mermaid:
            content = content.replace("WINDOWS = None", f"WINDOWS = {windows_mermaid!r}")
        if name != "herdr-document.cjs":
            # /bin/sh trampoline also works with spaces in the Python path.
            python = shlex.quote(sys.executable)
            content = content.replace("#!/usr/bin/env python3", "#!/bin/sh\n'''exec' " + python + ' "$0" "$@"\n\' \'\'\'')
            compile(content, name, "exec")
        add(bin_dir / name, content, 0o755)

    for name in ("herdr-activity.cjs", "herdr-autosave.cjs", "herdr-charts.cjs", "herdr-history.cjs", "herdr-lifecycle.cjs", "herdr-policy.cjs",
                 "herdr-relay.cjs", "herdr-context.cjs", "herdr-work.cjs", "herdr_agy.py", "herdr_effort.py"):
        add(bin_dir / name, (source / "src/bin" / name).read_text(encoding="utf8"))
    tps = home / ".local/share/herdr/tps/bin"
    add(tps / "herdr-tps.cjs", (source / "src/bin/herdr-tps.cjs").read_text(encoding="utf8"))
    add(tps / "agy-tps.cjs", (source / "src/bin/agy-tps.cjs").read_text(encoding="utf8"))
    add(tps / "collect", "#!/bin/sh\nexec " + shlex.join([tools["node"], str(tps/"herdr-tps.cjs")]) + ' "$@"\n', 0o755)
    extras = templates.stage(files, source, config, updater.state_dir(), tools, executable, fresh, seed_config)

    mods = ()
    if not backend:
        add(bin_dir/"herdr-mermaid.cjs", (source/"src/bin/herdr-mermaid.cjs").read_text(encoding="utf8"))
        markers = dict(APP=tools["herdr-app"], HC=tools["hc"], BIN=str(bin_dir), TPS=str(tps/"collect"))
        mods, first_install = add_desktop_ui(files, source, app, "macos", markers)

    updater.add_release(files, source, "wsl" if backend else "macos", tools, app, commit=commit)

    # Local notes and review diffs participate in backup/rollback, never in release hashes.
    files.update(extras)

    def verify():
        subprocess.run([tools["node"],"-e","require(process.argv[1])",bin_dir/"herdr-autosave.cjs"],check=True,timeout=20)
        subprocess.run([bin_dir/"herdr-delegate","--help"],stdout=subprocess.DEVNULL,check=True,timeout=20)
        for role in ROLES:
            subprocess.run([bin_dir / "herdr-role-session", "--check", role], check=True, timeout=30)
        for provider in ("claude", "codex"):
            subprocess.run([bin_dir/"herdr-role-session","--check","main","--resume",provider],check=True,timeout=30)
            subprocess.run([bin_dir/"herdr-role-session","--check","main","--takeover",provider,
                            "--from","00000000-0000-4000-8000-000000000000"],check=True,timeout=30)
        for role in ROLES[1:]:
            subprocess.run([bin_dir/"herdr-delegate","--build-role-spec",role],stdout=subprocess.DEVNULL,check=True,timeout=30)
        for mod in mods:
            subprocess.run([tools["herdr-app"], "check", app / "mods" / mod], check=True, timeout=45)
        if not backend:
            subprocess.run([bin_dir/"herdr-math", "--check"], check=True, timeout=30)

    apply_files(files, dry_run, verify, transaction)
    if not dry_run and not backend:
        print("Herdr 통합 설치 완료.")
        switch = [tools["herdr-app"], "do", "layout.switch", '{"name":"role-workspace"}']
        if first_install:
            try:
                if subprocess.run(switch,capture_output=True,timeout=8).returncode == 0:
                    return
            except (OSError, subprocess.TimeoutExpired):
                pass
        print("역할 화면을 선택하려면 Herdr에서 역할 레이아웃을 열거나 다음 명령을 실행하세요.")
        print(shlex.join(switch))


def restore_backend(token):
    """Undo only the files written by this Windows install, never a later user edit."""
    backup = transaction_dir(token)
    if not backup.exists():
        return  # The backend already matched.
    originals = updater.read(backup / "manifest.json")
    expected = updater.read(backup / "after.json")
    if not originals or not expected or originals.keys() != expected.keys():
        raise ValueError("WSL 백업 목록을 확인하세요.")
    for path, old in originals.items():
        dest = Path(path)
        if (dest.is_symlink() or updater.digest(dest.read_bytes()) != expected[path] or
                (old and (Path(old).parent != backup or not Path(old).is_file()))):
            raise ValueError("WSL 설치 이후 변경이 감지되어 복구를 중단했습니다.")
    restore_files(list(originals), originals)


def add_desktop_ui(files, source, app, platform, markers):
    """Assemble the same installed mod paths from shared and platform-specific files."""
    root = source / "src/mods"
    markers = dict(markers, PYTHON=sys.executable, UPDATER=str(updater.state_dir()/"customs_update.py"))
    def render(path):
        code = path.read_text(encoding="utf8")
        return re.sub(r"@([A-Z_]+)@", lambda m: json.dumps(markers[m[1]], ensure_ascii=False)[1:-1], code)

    client = render(root / "common/update-client.js")
    for mod in ("role-launcher", "role-model-settings", "tps-report"):
        files[app/"mods"/mod/"harnesses.js"] = ((root/"common/harnesses.js").read_bytes(), 0o644)
    for mod, names in SHARED_UI.items():
        files[app/"mods"/mod/"update-client.js"] = (client.encode("utf8"), 0o644)
        for name in names:
            files[app/"mods"/mod/name] = ((root/"shared"/mod/name).read_bytes(), 0o644)
    for mod in MODS[platform]:
        if mod in desktop_ui.CLONES:
            continue
        folder = root / ("shared" if mod in ("tps-report", "mermaid-view") else platform) / mod
        for name in ("main.js", "mod.json"):
            code = render(folder / name)
            files[app/"mods"/mod/name] = (code.encode("utf8"), 0o644)
    layout = app / "layouts/role-workspace.json"
    files.update(desktop_ui.stage(app, platform, markers["APP"], updater.state_dir()))
    desktop_ui.preflight(app, markers["APP"], files)
    return MODS[platform], not layout.exists()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Install or update Herdr customizations.")
    parser.add_argument("--dry-run", action="store_true")
    host = parser.add_mutually_exclusive_group()
    host.add_argument("--wsl-distro", help="Install Windows and this WSL distribution")
    host.add_argument("--windows-only", action="store_true", help="Use only Windows tools and local role settings")
    parser.add_argument("--wsl-backend", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--seed-config", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--windows-mermaid", nargs=2, help=argparse.SUPPRESS)
    parser.add_argument("--transaction", help=argparse.SUPPRESS)
    parser.add_argument("--source-commit", help=argparse.SUPPRESS)
    parser.add_argument("--restore-wsl", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        source = Path(__file__).resolve().parent
        if os.name == "nt":
            from windows.setup import install_windows, select_distro
            distro = select_distro(args.windows_only, args.wsl_distro)
            install_windows(source, distro, args.dry_run, apply_files, add_desktop_ui)
        elif args.windows_only or args.wsl_distro is not None:
            raise ValueError("Windows 설치 옵션은 Windows PowerShell에서 사용하세요.")
        elif args.restore_wsl and args.wsl_backend and not args.dry_run:
            restore_backend(args.restore_wsl)
        elif sys.platform == "darwin" or args.wsl_backend:
            install(source, args.dry_run, args.wsl_backend, args.transaction, args.source_commit, args.windows_mermaid,
                    args.seed_config if args.wsl_backend else None)
        else:
            raise ValueError("Windows + WSL에서는 Windows에서 install.py를 실행하세요.")
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
