"""Herdr Customs desktop updater. Checking a tag never runs its installer."""
import argparse
from datetime import datetime
from contextlib import contextmanager, ExitStack
import difflib
import hashlib
import inspect
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
import zlib

REMOTE = "https://github.com/jinucho/herdr_customs.git"
INTERVAL = 6 * 3600
TAG = re.compile(r"v(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})", re.ASCII)
SHA = re.compile(r"[0-9a-f]{40}")


def state_dir():
    return Path.home() / ".local/state/herdr-customs"


def read(path, default=None):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf8"))


def encode(obj):
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf8")


def digest(data):
    return hashlib.sha256(data).hexdigest()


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


def transaction_dir(token):
    if not re.fullmatch("[0-9a-f]{32}", token):
        raise ValueError("잘못된 설치 식별자입니다.")
    return Path.home() / ".local/state/herdr-role-backups" / ("wsl-" + token)


def restore_files(completed, originals):
    for dest in reversed(completed):
        original = originals[dest]
        if original:
            source = Path(original)
            atomic(Path(dest), source.read_bytes(), source.stat().st_mode & 0o777)
        else:
            replace_managed(Path(dest))


def apply_files(files, dry_run, verify, transaction=None, *, quiet=False):
    updates = {}
    for dest, (data, mode) in files.items():
        if dest.is_symlink() or (dest.exists() and not dest.is_file()):
            raise ValueError(f"일반 파일이 아닌 대상이 있습니다: {dest}")
        mask = 0o200 if os.name == "nt" else 0o777
        if not dest.exists() or dest.read_bytes() != data or (dest.stat().st_mode ^ mode) & mask:
            updates[dest] = (data, mode)
    if not quiet:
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
        (backup / "manifest.json").write_bytes(encode(manifest))
        if transaction:
            after = {str(p): digest(data) for p, (data, _) in updates.items()}
            (backup / "after.json").write_bytes(encode(after))
        if not quiet:
            print("백업:", backup)
    try:
        for dest, (data, mode) in updates.items():
            atomic(dest, data, mode)
            completed.append(dest)
        verify()
    except (Exception, KeyboardInterrupt):
        restore_files(completed, originals)
        raise


def version(tag):
    match = TAG.fullmatch(tag)
    if not match:
        raise ValueError("정식 버전 태그를 확인하세요.")
    return tuple(map(int, match.groups()))


def identity(info):
    return {key: info.get(key, "") for key in ("version", "commit")}


def add_release(files, source, platform, tools, app=None, distro=None, commit=None):
    """Record the installed build independently of the user's development checkout."""
    meta = read(source / "src/release.json")
    version(meta["version"])
    if commit is None and (source / ".git").exists():
        commit = subprocess.check_output(["git", "-C", str(source), "rev-parse", "HEAD"],
                                         text=True, timeout=10).strip()
    if commit and not SHA.fullmatch(commit):
        raise ValueError("설치할 커밋을 확인하세요.")
    root = state_dir()
    path = root / "installed.json"
    old = read(path, {})
    info = dict(meta, platform=platform, commit=commit or "")
    if platform == "wsl":
        info.update(tools=tools, config=os.getenv("XDG_CONFIG_HOME", ""))
    else:
        files[root / "customs_update.py"] = ((source / "src/bin/customs_update.py").read_bytes(), 0o600)
        files[root / "harness_update.py"] = ((source / "src/bin/harness_update.py").read_bytes(), 0o600)
        files[root / "desktop_ui.py"] = ((source / "src/bin/desktop_ui.py").read_bytes(), 0o600)
        base = root/"layouts/role-workspace.json"
        if base in files:
            info["desktop_base"] = json.loads(files[base][0])["cloned_from"]["version"]
            info["base_digest"] = digest(files[base][0])
        info.update(app=str(app), distro=distro, tools=dict(tools, git=shutil.which("git") or "git"),
                    config=os.getenv("XDG_CONFIG_HOME", ""))
        # Rollback reinstalls code, not a different host's role settings.
        if old.get("distro") == distro:
            if old.get("commit") and version(old["version"]) < version(info["version"]):
                info["previous"] = identity(old)
            elif old.get("previous") and old["version"] == info["version"]:
                info["previous"] = old["previous"]
    # Only executable code and shipped mod files are read-only. Model headers,
    # personal notes, layout, generated data and updater state remain editable.
    protected = []
    for dest, (data, mode) in files.items():
        if dest.suffix in (".cjs", ".py", ".js", ".cmd") or dest.name == "mod.json" or (not dest.suffix and mode & 0o111):
            protected.append(str(dest))
            files[dest] = (data, mode & ~0o222)
    info["protected"] = sorted(protected)
    info["files"] = {str(p): None if p.name == "role-workspace.json" else file_digest(p, data)
                     for p, (data, _) in files.items()}
    # Compare against the rendered installation, not raw Git templates containing
    # placeholders. Keep the original locally without headers or user settings.
    originals = {info["files"][str(p)]: managed_bytes(p, data).decode("utf8")
                 for p, (data, _) in files.items() if info["files"][str(p)]}
    files[root / "originals.zlib"] = (zlib.compress(encode(originals)), 0o600)
    files[path] = (encode(info), 0o600)
    # A live launcher may re-import as soon as main.js changes.
    if platform != "wsl":
        for mod in ("role-launcher", "role-model-settings"):
            main = app / "mods" / mod / "main.js"
            files[main] = files.pop(main)
    return info["commit"]


class Busy(ValueError):
    pass


@contextmanager
def locked(root, wait=False, *, name="update"):
    # An OS lock is released on exit, including a crash. Never delete the lock inode.
    with (root / (name + ".lock")).open("a+b") as lock:
        try:
            if os.name == "nt":
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK if wait else msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except OSError:
            raise Busy("업데이트를 처리 중입니다. 잠시 후 다시 확인하세요.") from None
        yield


HARNESS_HOSTS = ("desktop", "wsl")
HARNESS_IDS = ("codex", "claude", "agy")


@contextmanager
def harness_locks(root, args=None, wait=False):
    # A Customs installation needs every CLI idle. Per-CLI updates only exclude
    # their own executable and, where applicable, their shared package manager.
    with ExitStack() as locks:
        if args is None:
            for host in HARNESS_HOSTS:
                for cli in (*HARNESS_IDS, "scan"):
                    locks.enter_context(locked(root, wait, name=f"harness-{host}-{cli}"))
        else:
            if len(args) not in (1, 3) or args[0] not in HARNESS_HOSTS:
                raise ValueError("업데이트할 환경과 하네스를 확인하세요.")
            host = args[0]
            cli = "scan" if len(args) == 1 else args[2] if args[1] == "check" else args[1]
            if len(args) == 3 and cli not in HARNESS_IDS:
                raise ValueError("하네스 선택을 확인하세요.")
            locks.enter_context(locked(root, name=f"harness-{host}-{cli}"))
            if len(args) == 3 and args[1] != "check":
                group = args[2].partition(".")[0]
                if group in ("Homebrew", "npm", "WinGet"):
                    locks.enter_context(locked(root, name=f"harness-{host}-{group}"))
        yield


def save(root, state):
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as stream:
        temp = Path(stream.name)
        stream.write(encode(state))
    try:
        temp.replace(root / "updates.json")
    finally:
        temp.unlink(missing_ok=True)


def environment(info):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="Never", PYTHONUTF8="1",
               HERDR_APP_HOME=info["app"], XDG_CONFIG_HOME=info["config"])
    dirs = [str(Path(p).parent) for p in info["tools"].values() if Path(p).is_absolute()]
    env["PATH"] = os.pathsep.join(dict.fromkeys([*dirs, env.get("PATH", "")]))
    return env


def git(info, *args, cwd=None):
    try:
        return subprocess.check_output([info["tools"].get("git","git"), *args], cwd=cwd or state_dir(), env=environment(info),
            stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, timeout=35, encoding="utf8").strip()
    except (OSError, subprocess.SubprocessError):
        raise ValueError("GitHub 조회 실패 · 네트워크와 Git 저장소 접근 권한을 확인하세요.") from None


def latest_tag(refs):
    tags, peeled = {}, {}
    for line in refs.splitlines():
        sha, _, ref = line.partition("\trefs/tags/")
        tag = ref.removesuffix("^{}")
        if SHA.fullmatch(sha) and TAG.fullmatch(tag):
            (tags if tag == ref else peeled)[tag] = sha
    if not tags:
        raise ValueError("정식 배포 태그를 찾지 못했습니다.")
    tag = max(tags, key=version)
    return dict(version=tag, commit=peeled.get(tag, tags[tag]))


def fetch_release(info, target, folder):
    tag = target["version"]
    version(tag)
    git(info, "init", "-q", cwd=folder)
    git(info, "fetch", "--quiet", "--depth=1", "--no-tags", REMOTE, "refs/tags/" + tag, cwd=folder)
    sha = git(info, "rev-parse", "FETCH_HEAD^{commit}", cwd=folder)
    if sha != target["commit"] or not SHA.fullmatch(sha):
        raise ValueError("확인한 태그의 커밋이 달라졌습니다. 설치를 중단했습니다.")
    meta = json.loads(git(info, "show", sha + ":src/release.json", cwd=folder))
    if not isinstance(meta, dict) or meta.get("version") != tag:
        raise ValueError("배포 파일의 버전이 태그와 다릅니다.")
    history = meta.get("history")
    if (not isinstance(history, list) or not history or
            not all(isinstance(row, dict) and isinstance(row.get("version"), str) and
                    isinstance(row.get("notes"), list) and all(isinstance(n, str) for n in row["notes"])
                    for row in history) or history[0]["version"] != tag):
        raise ValueError("변경 이력을 읽지 못했습니다.")
    minimum = meta.get("minimum", {})
    if not isinstance(minimum, dict) or not all(isinstance(v, str) and TAG.fullmatch("v"+v) for v in minimum.values()):
        raise ValueError("호환 버전 정보를 읽지 못했습니다.")
    return meta


def check(info, state):
    latest = latest_tag(git(info, "ls-remote", "--tags", REMOTE, "refs/tags/v*"))
    if version(latest["version"]) > version(info["version"]):
        if latest == state.get("latest") and state.get("release"):
            meta = state["release"]
        else:
            with tempfile.TemporaryDirectory() as tmp:
                meta = fetch_release(info, latest, tmp)
    else:
        meta = {}
    state.update(latest=latest, release=meta, checked=int(time.time()), error="")


def managed_bytes(path, data):
    if path.parent.name == "templates":
        data = data.replace(b"\r\n", b"\n").partition(b"\n---\n")[2]
    return data


def file_digest(path, data):
    return digest(managed_bytes(path, data))


def changes(info, root, compare=False):
    originals = {}
    if compare:
        try:
            originals = json.loads(zlib.decompress((root/"originals.zlib").read_bytes()))
        except (OSError, ValueError, zlib.error):
            pass
    rows = []
    budget = 12000
    protected = set(info.get("protected", []))
    for name, expected in info["files"].items():
        path = Path(name)
        current = None
        try:
            if path.is_symlink():
                reason = "심볼릭 링크로 교체됨"
            elif not path.exists():
                reason = "파일 없음"
            elif not path.is_file():
                reason = "일반 파일이 아님"
            else:
                current = managed_bytes(path, path.read_bytes()) if expected else None
                if expected and digest(current) != expected:
                    reason = "내용 변경"
                elif name in protected and path.stat().st_mode & 0o222:
                    reason = "읽기 전용 해제"
                else:
                    continue
        except OSError:
            reason = "읽기 실패"
        entry = dict(file=path.name, path=name, reason=reason)
        if compare and reason == "내용 변경":
            original = originals.get(expected) if isinstance(originals, dict) else None
            if not isinstance(original, str) or digest(original.encode()) != expected:
                entry["diff"] = "설치 원본을 검증할 수 없습니다."
            elif not budget or len(current) > 1024*1024:
                entry["diff"] = "표시 범위를 초과했습니다."
            else:
                diff = difflib.unified_diff(original.splitlines(), current.decode("utf8", "replace").splitlines(),
                                            fromfile="설치 원본", tofile="현재 파일", n=1, lineterm="")
                text = "\n".join(diff) or "줄바꿈 형식 변경"
                limit = min(6000, budget)
                entry["diff"] = text[:limit] + ("\n… 일부만 표시" if len(text)>limit else "")
                budget -= min(limit, len(text))
        rows.append(entry)
    return rows


def inspect_files(info):
    return [r["file"] for r in changes(info, state_dir())]


def inspect_wsl(distro, compare=False):
    # Use the backend's own home, even when the current space is Windows-native.
    # Use the same diagnostic code on both hosts, even if the backend files
    # themselves are missing or changed. Never import the code under inspection.
    script = "import json, hashlib, difflib, zlib\nfrom pathlib import Path\n"
    script += "\n".join(inspect.getsource(fn) for fn in (digest, managed_bytes, changes))
    script += f"\ncompare = {compare!r}\n" + r"""
p = Path.home()/'.local/state/herdr-customs/installed.json'
i = json.loads(p.read_text(encoding='utf8')) if p.is_file() else {"files":{}}
rows = changes(i, p.parent, compare)
reviews = sorted({f.stem.split('-')[0] for f in (p.parent/'prompt-reviews').glob('*.diff')})
print(json.dumps([i.get('version'), i.get('commit'), [r['file'] for r in rows], reviews, rows]))
"""
    return json.loads(subprocess.check_output(["wsl.exe", "-d", distro, "--exec", "python3", "-I", "-B", "-c", script],
                       timeout=20, stderr=subprocess.DEVNULL, encoding="utf8"))


def compatibility(info, meta):
    versions, issues = {}, []
    for name, key in (("Herdr", "desktop" if info["platform"] == "windows" else "herdr-app"), ("hc", "hc")):
        try:
            output = subprocess.check_output([info["tools"][key], "--version"], timeout=8,
                                             stderr=subprocess.DEVNULL, encoding="utf8")
            value = re.search(r"\d+\.\d+\.\d+", output)[0]
            versions[name] = value
        except (OSError, subprocess.SubprocessError, TypeError, KeyError):
            versions[name] = "확인 불가"
        required = meta.get("minimum", {}).get(name)
        if required and (versions[name] == "확인 불가" or version("v"+versions[name]) < version("v"+required)):
            issues.append(f"{name} {required} 이상 필요")
    return versions, issues


def diagnose(info, meta, compare=False):
    details = changes(info, state_dir(), compare)
    issues = [r["file"] for r in details]
    backend = None
    reviews = []
    if info.get("distro"):
        try:
            backend, sha, errors, reviews, rows = inspect_wsl(info["distro"], compare)
            details.extend(dict(r, wsl=True) for r in rows)
            issues.extend("WSL " + err for err in errors)
            if backend != info["version"] or sha != info["commit"]:
                issues.append("WSL 버전 불일치")
        except (OSError, ValueError, subprocess.SubprocessError):
            issues.append("WSL 연결 확인 필요")
    else:
        reviews = sorted({f.stem.split("-")[0] for f in (state_dir()/"prompt-reviews").glob("*.diff")})
    versions, conflicts = compatibility(info, meta)
    return dict(backend=backend, issues=issues, details=details, reviews=reviews, build=identity(info), versions=versions, conflicts=conflicts)


def available(info, state):
    latest = state.get("latest")
    return bool(latest and version(latest["version"]) > version(info["version"]))


def snapshot(info, state, now, automatic=False):
    latest = state.get("latest", {})
    tag = latest.get("version")
    newer = available(info, state)
    skipped = newer and tag == state.get("skip")
    later = newer and tag == state.get("later") and now < state.get("until", 0)
    badge = newer and not skipped and not later
    auto = state.get("auto", True)
    alerts = state.get("alerts", True)
    alert = bool(automatic and auto and alerts and badge and not state.get("error")
                 and not state.get("job") and state.get("notified") != tag)
    if alert:
        state["notified"] = tag
    diag = state.get("diagnosis", {})
    if diag.get("build") != identity(info):
        diag = {}
    meta = state.get("release") if newer else info
    delay = max(1, min(INTERVAL, INTERVAL - (now - state.get("attempt", now)))) if auto else INTERVAL
    return dict(current=identity(info), latest=latest, previous=info.get("previous"), delay=delay,
                desktopBase=info.get("desktop_base"), desktopWarning=state.get("desktopWarning","")
                if state.get("desktopBuild")==identity(info) else "",
                platform=info["platform"], distro=info.get("distro"), backend=diag.get("backend"),
                issues=diag.get("issues", []), details=diag.get("details", []), reviews=diag.get("reviews", []),
                versions=diag.get("versions", {}), conflicts=diag.get("conflicts", []),
                history=(meta or {}).get("history", [])[:12],
                checked=state.get("checked"), auto=auto, alerts=alerts, badge=badge, alert=alert,
                newer=newer, skipped=skipped, later=later, error=state.get("error", ""),
                running=bool(state.get("job")),
                result=state.get("result", "") if state.get("result", "").startswith(info["version"]+" ") else "")


def target_for(info, state, action):
    if action == "install" and available(info, state):
        return state["latest"]
    if action == "rollback" and info.get("previous"):
        return info["previous"]
    if action == "repair" and info.get("commit"):
        return identity(info)
    raise ValueError("설치할 버전을 다시 확인하세요.")


@contextmanager
def legacy_windows_install(info, target):
    # The old installer cannot replace read-only Windows files. Unlock only
    # for the actual downgrade and re-protect on failure.
    unlocked = []
    done = False
    try:
        if os.name == "nt" and version(target["version"]) < (1, 13, 0):
            for name in info.get("protected", []):
                path = Path(name)
                if (name in info["files"] and not path.is_symlink() and path.is_file()
                        and not path.stat().st_mode & 0o200):
                    path.chmod(0o600)
                    unlocked.append(path)
        yield
        done = True
    finally:
        if not done:
            for path in unlocked:
                if not path.is_symlink() and path.is_file():
                    path.chmod(0o400)


def apply_release(info, target):
    with tempfile.TemporaryDirectory(prefix="herdr-customs-") as tmp:
        meta = fetch_release(info, target, tmp)
        _, conflicts = compatibility(info, meta)
        if conflicts:
            raise ValueError(" · ".join(conflicts))
        git(info, "checkout", "--quiet", "--detach", target["commit"], cwd=tmp)
        command = [sys.executable, "-B", str(Path(tmp) / "install.py")]
        if info.get("distro"):
            command.extend(["--wsl-distro", info["distro"]])
        elif info["platform"] == "windows":
            command.append("--windows-only")
        def install(flags):
            result = subprocess.run(command + flags, cwd=tmp, env=environment(info), stdin=subprocess.DEVNULL,
                                    capture_output=True, encoding="utf8", errors="replace")
            if result.returncode:
                detail = (result.stderr or result.stdout).strip().splitlines()
                raise ValueError(("사전 검사" if flags else "설치") + " 실패 · " +
                                 (detail[-1][:240] if detail else "설치 환경을 확인하세요."))
        install(["--dry-run"])
        with legacy_windows_install(info, target):
            install([])
            if identity(read(state_dir() / "installed.json")) != target:
                raise ValueError("설치 버전이 일치하지 않습니다. 설치 파일을 진단하세요.")


def launch_worker(token, root):
    # Desktop mods can reload when their own files change. Keep the installer independent.
    options = dict(creationflags=subprocess.CREATE_NO_WINDOW) if os.name == "nt" else dict(start_new_session=True)
    subprocess.Popen([sys.executable, "-I", "-B", str(Path(__file__).resolve()), "_apply", token],
                     cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     **options)


def worker(root, token):
    with locked(root, wait=True), harness_locks(root, wait=True):
        state = read(root / "updates.json")
        job = state.get("job")
        if not job or job["token"] != token:
            return
        target = job["target"]
        try:
            info = read(root / "installed.json")
            if identity(info) != job["from"] or target_for(info, state, job["action"]) != target:
                raise ValueError("설치 상태가 변경되었습니다. 다시 확인하세요.")
            apply_release(info, target)
            if job["action"] == "rollback":
                state["skip"] = info["version"]
            state.update(result=target["version"] + " 적용 완료 · 기존 세션은 유지됩니다.", error="")
        except Exception as error:
            state.update(error=str(error)[:300], result="")
        finally:
            state.pop("job", None)
            state.pop("diagnosis", None)
            save(root, state)


def run(action, args):
    root = state_dir()
    if action == "_apply":
        return worker(root, args[0])
    now = int(time.time())
    try:
        if action == "harnesses":
            with harness_locks(root, args):
                job = read(root / "updates.json", {}).get("job")
                if job and now-job["started"] < 120:
                    raise Busy("Herdr Customs 설치가 끝나면 다시 확인하세요.")
                info = read(root / "installed.json")
                helper = root / "harness_update.py"
                if helper.is_symlink() or digest(helper.read_bytes()) != info["files"].get(str(helper)):
                    raise ValueError("업데이트 탭에서 하네스 도구를 복구하세요.")
                return runpy.run_path(str(helper))["request"](info, args)
        with locked(root):
            if action in ("install", "rollback", "repair"):
                with harness_locks(root):
                    return dispatch(root, action, args, now)
            return dispatch(root, action, args, now)
    except Busy:
        if action not in ("auto", "poll", "status"):
            raise
        return snapshot(read(root / "installed.json"), read(root / "updates.json", {}), now)


def sync_desktop(info, root):
    """Refresh only the desktop overlay, under the same lock as release installs."""
    helper = root/"desktop_ui.py"
    if helper.is_symlink() or digest(helper.read_bytes()) != info["files"].get(str(helper)):
        raise ValueError("화면 갱신 도구를 복구하세요.")
    ui = runpy.run_path(str(helper))
    app = Path(info["app"])
    platform = info["platform"]
    exe = info["tools"]["desktop" if platform == "windows" else "herdr-app"]
    build = ui["version"](exe)
    if build == info["desktop_base"]:
        return info
    base = root/"layouts/role-workspace.json"
    target = app/"layouts/role-workspace.json"
    if base.is_symlink() or digest(base.read_bytes()) != info["base_digest"]:
        raise ValueError("기존 레이아웃 비교 원본이 변경되었습니다.")
    previous = target.read_bytes()
    files = ui["stage"](app, platform, exe, root, build)
    protected = set(info["protected"])
    for name in protected:
        path = Path(name)
        if path.parent.parent == app/"mods" and path.parent.name in ui["CLONES"]:
            if path.is_symlink() or digest(path.read_bytes()) != info["files"][name] or path.stat().st_mode & 0o222:
                raise ValueError("개인 변경 확인 필요 · "+path.parent.name+"/"+path.name)
    originals = json.loads(zlib.decompress((root/"originals.zlib").read_bytes()))
    updated = dict(info, files=dict(info["files"]), desktop_base=build, base_digest=digest(files[base][0]))
    for path, (data, _) in files.items():
        if path in (target, base):
            continue
        if str(path) not in protected and path.exists():
            raise ValueError("같은 이름의 파일이 있습니다 · "+path.name)
        protected.add(str(path))
        updated["files"][str(path)] = digest(data)
        originals[digest(data)] = data.decode("utf8")
    updated["protected"] = sorted(protected)
    keep = set(updated["files"].values())
    files[root/"originals.zlib"] = (zlib.compress(encode({k:v for k,v in originals.items() if k in keep})), 0o600)
    files[root/"installed.json"] = (encode(updated), 0o600)
    ui["preflight"](app, exe, files)
    if previous != target.read_bytes() or read(root/"installed.json") != info:
        raise ValueError("설치 상태가 변경되었습니다. 다시 확인하세요.")
    def verify():
        for mod in ui["CLONES"] if platform == "windows" else ():
            ui["verify"](exe, app/"mods"/mod)
        ui["verify"](exe, app/"mods/role-launcher")
    apply_files(files, False, verify, quiet=True)
    return updated


def dispatch(root, action, args, now):
    info = read(root / "installed.json")
    state = read(root / "updates.json", {})
    if state.get("job"):
        if now - state["job"]["started"] < 120:
            return snapshot(info, state, now)
        state.pop("job")
        state["error"] = "업데이트가 중단되었습니다. 설치 상태를 확인하세요."
    if action in ("auto", "check"):
        if info.get("desktop_base") and (action=="check" or state.get("auto", True)):
            state["desktopBuild"] = identity(info)
            try:
                before = info["desktop_base"]
                info = sync_desktop(info, root)
                state.pop("desktopWarning", None)
                if before != info["desktop_base"]:
                    state.pop("diagnosis", None)
            except (OSError, ValueError, subprocess.SubprocessError, zlib.error) as error:
                state["desktopWarning"] = "기존 화면 유지 · "+str(error)[:180]
        elapsed = now - state.get("attempt", 0)
        if action == "check" or (state.get("auto", True) and not 0 <= elapsed < INTERVAL):
            state["attempt"] = now
            try:
                check(info, state)
            except (ValueError, OSError, subprocess.SubprocessError) as error:
                state["error"] = str(error)
    elif action in ("auto-on", "auto-off", "alerts-on", "alerts-off"):
        key, flag = action.split("-")
        state[key] = flag == "on"
    elif action in ("skip", "later", "remind"):
        if not available(info, state) or args != [state["latest"]["version"]]:
            raise ValueError("알림을 설정할 버전을 다시 확인하세요.")
        state["skip"] = args[0] if action == "skip" else None
        state["later"] = args[0] if action == "later" else None
        state["until"] = now + 86400
        state.pop("notified", None)
    elif action in ("install", "rollback", "repair"):
        target = target_for(info, state, action)
        if args != [target["version"], target["commit"]]:
            raise ValueError("선택한 버전이 바뀌었습니다. 다시 확인하세요.")
        token = uuid.uuid4().hex
        state.update(job={"token": token, "started": now, "action": action, "target": target,
                          "from": identity(info)}, error="", result="")
        save(root, state)
        try:
            launch_worker(token, root)
        except OSError:
            state.pop("job")
            save(root, state)
            raise
    elif action == "compare":
        # Source excerpts belong to this settings window only, never updates.json.
        result = diagnose(info, state.get("release") or info, compare=True)
        return snapshot(info, dict(state, diagnosis=result), now)
    elif action not in ("status", "poll"):
        raise ValueError("지원하지 않는 작업입니다.")
    if action in ("status", "check"):
        state["diagnosis"] = diagnose(info, state.get("release") or info)
    data = snapshot(info, state, now, action == "auto")
    save(root, state)
    return data


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action")
    parser.add_argument("args", nargs="*")
    cli = parser.parse_args()
    try:
        print(json.dumps(run(cli.action, cli.args)))
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        print(json.dumps({"failure": str(exc)[:300]}))
        sys.exit(1)
