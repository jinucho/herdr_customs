#!/usr/bin/env python3
"""Install Herdr Customs on macOS or on Windows with a WSL backend."""
import argparse
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import re
from datetime import datetime
from src.bin import customs_update as updater
from src.roles import templates

ROLES = ("main", "code", "planner", "architect", "reviewer")
MODS = {
    "macos": ("role-launcher", "role-model-settings", "tps-report", "math-view", "mermaid-view"),
    "windows": ("role-launcher", "role-model-settings", "wsl-home-tabs", "wsl-home-spaces", "wsl-home-menu", "tps-report", "mermaid-view"),
}
SHARED_UI = {"role-launcher": ("toolbar.js",), "role-model-settings": ("takeover.js", "updates.js")}


def executable(name):
    for directory in [str(Path.home()/".local/bin"), *os.get_exec_path(),
                      "/opt/homebrew/bin", "/usr/local/bin"]:
        if sys.platform.startswith("linux") and re.match(r"^/mnt/[a-z]/", directory, re.I):
            continue
        path = Path(directory).absolute() / name
        if path.is_file() and os.access(path, os.X_OK):
            return str(path)
    raise ValueError(f"{name} 실행 파일을 찾을 수 없습니다. 설치 후 터미널에서 {name} 명령이 실행되는지 확인하세요.")


def replace_managed(dest, temp=None):
    """Windows needs the old file writable during replacement, including rollback."""
    locked = os.name == "nt" and dest.exists() and not dest.stat().st_mode & 0o200
    if locked:
        dest.chmod(0o600)
    try:
        if temp is None:
            dest.unlink(missing_ok=True)
        else:
            temp.replace(dest)
    except BaseException:
        if locked and dest.exists():
            dest.chmod(0o400)
        raise


def atomic(dest, data, mode):
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as f:
        temp = Path(f.name)
    try:
        temp.write_bytes(data)
        temp.chmod(mode)
        replace_managed(dest, temp)
    finally:
        if temp.exists():
            replace_managed(temp)


def install(source, dry_run, backend=False, transaction=None, commit=None, windows_mermaid=None):
    if sys.version_info < (3, 11):
        raise ValueError("Python 3.11 이상이 필요합니다.")
    home = Path.home()
    bin_dir = home / ".local/bin"
    config = Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config").absolute()
    app = Path(os.environ.get("HERDR_APP_HOME") or config / "herdr-app").absolute()
    if not backend and not (app / "mods/tabs/main.js").is_file():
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
    add(tps / "collect", "#!/bin/sh\nexec " + shlex.join([tools["node"], str(tps/"herdr-tps.cjs")]) + "\n", 0o755)
    roles_dir = source / "src/roles"
    defaults = json.loads((roles_dir / "defaults.json").read_text(encoding="utf8"))
    worker_rules = (roles_dir / "worker-rules.md").read_text(encoding="utf8").strip()
    extras = {}
    state = updater.state_dir()
    for role in ROLES:
        dest = config / "herdr-core/templates" / (role+".md")
        base = state / "prompts" / (role+".md")
        incoming = (roles_dir / (role+".md")).read_text(encoding="utf8").strip()
        if role != "main":
            incoming += "\n\n" + worker_rules
        incoming += "\n"
        if dest.exists():
            header, body = split_template(dest.read_text(encoding="utf8"))
            header = templates.refresh_command(header, tools, executable)
            previous = base.read_text(encoding="utf8") if base.exists() else incoming
            templates.migrate(role, body, previous, incoming, config, state, extras)
        else:
            settings = defaults[role]
            command = settings["command"].replace("@FRESH@", " --no-daemon" if fresh else "")
            for key in ("claude", "codex"):
                command = command.replace("@"+key.upper()+"_CMD@", shlex.quote(tools[key]))
            header = "---\ndescription: "+settings["description"]+"\ncommand: "+command+"\n---\n"
        add(dest, header+incoming, dest.stat().st_mode & 0o777 if dest.exists() else 0o644)
        add(base, incoming, 0o600)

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


def transaction_dir(token):
    if not re.fullmatch("[0-9a-f]{32}", token):
        raise ValueError("잘못된 설치 식별자입니다.")
    return Path.home() / ".local/state/herdr-role-backups" / ("wsl-" + token)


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


def restore_files(completed, originals):
    for dest in reversed(completed):
        original = originals[dest]
        if original:
            source = Path(original)
            atomic(Path(dest), source.read_bytes(), source.stat().st_mode & 0o777)
        else:
            replace_managed(Path(dest))


def apply_files(files, dry_run, verify, transaction=None):
    updates = {}
    for dest, (data, mode) in files.items():
        if dest.is_symlink() or (dest.exists() and not dest.is_file()):
            raise ValueError(f"일반 파일이 아닌 대상이 있습니다: {dest}")
        mask = 0o200 if os.name == "nt" else 0o777
        if not dest.exists() or dest.read_bytes() != data or (dest.stat().st_mode ^ mode) & mask:
            updates[dest] = (data, mode)
    for dest in updates:
        print(dest)
    if dry_run:
        print(f"미리보기 완료 · 변경 예정 {len(updates)}개")
        return

    backup = (transaction_dir(transaction) if transaction else
              Path.home() / ".local/state/herdr-role-backups" / datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
    originals = {}
    completed = []
    if updates:
        backup.mkdir(parents=True, mode=0o700)
        for i, dest in enumerate(updates):
            original = None
            if dest.exists():
                original = backup / f"{i:02d}.bak"
                shutil.copy2(dest, original)
            originals[dest] = original
        manifest = {str(p): str(v) if v else None for p, v in originals.items()}
        (backup / "manifest.json").write_bytes(updater.encode(manifest))
        if transaction:
            after = {str(p): updater.digest(data) for p, (data, _) in updates.items()}
            (backup / "after.json").write_bytes(updater.encode(after))
        print("백업:", backup)
    try:
        for dest, (data, mode) in updates.items():
            atomic(dest, data, mode)
            completed.append(dest)
        verify()
    except (Exception, KeyboardInterrupt):
        restore_files(completed, originals)
        raise


def split_template(text):
    match = re.match(r"\A(---\n.*?\n---\n)(.*)\Z", text, re.S)
    if not match:
        raise ValueError("Invalid local role template")
    return match.groups()


def merge_layout(local, base, incoming, role):
    if incoming == base or local == incoming:
        return local
    if local == base:
        return incoming
    with tempfile.TemporaryDirectory() as tmp:
        paths = [Path(tmp)/name for name in ("local", "base", "incoming")]
        for path, content in zip(paths, (local,base,incoming)):
            path.write_text(content, encoding="utf8")
        result = subprocess.run(["git","merge-file","-p",*paths],capture_output=True)
        if result.returncode:
            raise ValueError(f"{role} 파일의 로컬 수정과 업데이트가 겹칩니다. 로컬 파일과 배포 소스를 병합한 후 다시 실행하세요.")
        return result.stdout.decode("utf8")


def add_desktop_ui(files, source, app, platform, markers):
    """Assemble the same installed mod paths from shared and platform-specific files."""
    root = source / "src/mods"
    markers = dict(markers, PYTHON=sys.executable, UPDATER=str(updater.state_dir()/"customs_update.py"))
    def render(path):
        code = path.read_text(encoding="utf8")
        return re.sub(r"@([A-Z_]+)@", lambda m: json.dumps(markers[m[1]], ensure_ascii=False)[1:-1], code)

    client = render(root / "common/update-client.js")
    for mod, names in SHARED_UI.items():
        files[app/"mods"/mod/"update-client.js"] = (client.encode("utf8"), 0o644)
        for name in names:
            files[app/"mods"/mod/name] = ((root/"shared"/mod/name).read_bytes(), 0o644)
    for mod in MODS[platform]:
        folder = root / ("shared" if mod in ("tps-report", "mermaid-view") else platform) / mod
        for name in ("main.js", "mod.json"):
            code = render(folder / name)
            files[app/"mods"/mod/name] = (code.encode("utf8"), 0o644)
    layout = app / "layouts/role-workspace.json"
    manage_layout(files, layout, source / "src/layouts" / (platform+".json"))
    return MODS[platform], not layout.exists()


def manage_layout(files, target, source):
    base = Path.home()/".local/state/herdr-customs/layouts"/target.name
    incoming = source.read_text(encoding="utf8")
    text = target.read_text(encoding="utf8") if target.exists() else incoming
    if base.exists():
        text = merge_layout(text, base.read_text(encoding="utf8"), incoming, target.name)
    json.loads(text)
    files[target] = (text.encode("utf8"), 0o644)
    files[base] = (incoming.encode("utf8"), 0o600)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Install or update Herdr customizations.")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--wsl-distro", default="Ubuntu")
    parser.add_argument("--wsl-backend", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--windows-mermaid", nargs=2, help=argparse.SUPPRESS)
    parser.add_argument("--transaction", help=argparse.SUPPRESS)
    parser.add_argument("--source-commit", help=argparse.SUPPRESS)
    parser.add_argument("--restore-wsl", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        source = Path(__file__).resolve().parent
        if os.name == "nt":
            from windows.setup import install_windows
            install_windows(source, args.wsl_distro, args.dry_run, apply_files, add_desktop_ui)
        elif args.restore_wsl and args.wsl_backend and not args.dry_run:
            restore_backend(args.restore_wsl)
        elif sys.platform == "darwin" or args.wsl_backend:
            install(source, args.dry_run, args.wsl_backend, args.transaction, args.source_commit, args.windows_mermaid)
        else:
            raise ValueError("Windows + WSL에서는 Windows에서 install.py를 실행하세요.")
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
