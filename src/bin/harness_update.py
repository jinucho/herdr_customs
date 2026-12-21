"""Resolve the CLI Herdr launches. Accept a provider and a preview ID, never a command."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import platform
import re
import shlex
import subprocess
import sys
from urllib.request import Request, urlopen

NAMES = {"codex": "Codex", "claude": "Claude Code", "agy": "agy"}
CASKS = {"codex": ("codex",), "claude": ("claude-code", "claude-code@latest"), "agy": ("antigravity-cli",)}
NPM = {"codex": "@openai/codex", "claude": "@anthropic-ai/claude-code"}
WINGET = {"codex": "OpenAI.Codex", "claude": "Anthropic.ClaudeCode"}
WINGET_UPDATE_NOT_APPLICABLE = 0x8A15002B
AGY_RELEASES = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests"
LOOKUP_ERRORS = (OSError, ValueError, KeyError, TypeError, http.client.HTTPException, subprocess.SubprocessError)


def metadata(url):
    # Only read release metadata. Never run a command or download a binary from the response.
    with urlopen(Request(url, headers={"User-Agent": "Herdr-Customs"}), timeout=6) as response:
        raw = response.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            raise ValueError("metadata too large")
        return raw.decode("utf8").strip()


def claude_channel(env, system):
    config = Path(env.get("CLAUDE_CONFIG_DIR") or Path.home()/".claude")
    managed = {"macos": Path("/Library/Application Support/ClaudeCode"),
               "wsl": Path("/etc/claude-code"),
               "windows": Path(env.get("ProgramFiles", "C:/Program Files"))/"ClaudeCode"}[system]
    channel = "latest"
    for path in (config/"settings.json", managed/"managed-settings.json"):
        if path.is_file():
            settings = json.loads(path.read_text(encoding="utf-8-sig"))
            if not isinstance(settings, dict):
                raise ValueError("settings")
            channel = settings.get("autoUpdatesChannel", channel)
    if channel not in ("latest", "stable"):
        raise ValueError("channel")
    return channel


def latest_version(row, argv, system, env):
    name, method = row["id"], row["method"]
    if method == "Homebrew":
        cask = argv[-1]
        return json.loads(metadata(f"https://formulae.brew.sh/api/cask/{cask}.json"))["version"]
    if method == "npm":
        result = invoke([argv[0], "view", argv[-1], "version", "--json", "--fetch-retries=0"], env)
        if result.returncode:
            raise ValueError("npm")
        return json.loads(result.stdout)
    if method == "WinGet":
        # --versions yields a version-only table even on localized systems.
        raw = probe([argv[0], "show", *argv[2:], "--versions"], env)
        versions = re.findall(r"(?m)^\s*(\d+\.\d+\.\d+)\s*$", raw)
        return max(versions, key=version_key)
    if method == "APT":
        result = probe(["/usr/bin/apt-cache", "policy", "claude-code"], dict(env, LC_ALL="C"))
        match = re.search(r"Candidate:\s*(\d+\.\d+\.\d+)(?:-\S+)?\s", result+"\n")
        if not match:
            raise ValueError("apt")
        return match[1]
    if method != "네이티브":
        raise ValueError("unknown")
    if name == "codex":
        def release(url):
            tag = json.loads(metadata(url))["tag_name"]
            if not isinstance(tag, str) or not tag.startswith("rust-v"):
                raise ValueError("tag_name")
            return tag.removeprefix("rust-v")
        try:
            return release("https://releases.openai.com/codex/channels/latest")
        except LOOKUP_ERRORS:
            return release("https://api.github.com/repos/openai/codex/releases/latest")
    if name == "claude":
        row["channel"] = claude_channel(env, system)
        return metadata("https://downloads.claude.ai/claude-code-releases/" + row["channel"])
    os_id = {"windows": "windows", "macos": "darwin", "wsl": "linux"}[system]
    arch = {"aarch64":"arm64", "arm64":"arm64", "x86_64":"amd64", "amd64":"amd64"}[platform.machine().lower()]
    return json.loads(metadata(f"{AGY_RELEASES}/{os_id}_{arch}.json"))["version"]


def version_key(value):
    match = re.fullmatch(r"v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:\+[a-zA-Z0-9.-]+)?", value)
    if not match:
        raise ValueError("version")
    return tuple(map(int, match.groups()))


def check_version(info, name, env):
    row, argv = inspect_cli(info, name, env)
    if not argv and row["method"] != "APT":
        return row
    try:
        latest = latest_version(row, argv, info["platform"], env)
        target = version_key(latest)
        current = version_key(row["version"])
        row["latest"] = latest
        row["status"] = "available" if target > current else "current" if target == current else "ahead"
        if row["method"] == "APT" and row["status"] != "available":
            row["reason"] = ""
    except LOOKUP_ERRORS:
        row["status"] = "unknown"
    return row


def host_environment(info):
    # GUI and WSL --exec sessions may not have the interactive shell's PATH.
    env = dict(os.environ)
    dirs = [str(Path.home()/".local/bin")]
    dirs.extend(str(Path(p).parent) for p in info["tools"].values() if Path(p).is_absolute())
    dirs.extend(os.get_exec_path())
    if info["platform"] != "windows":
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin"])
    env["PATH"] = os.pathsep.join(dict.fromkeys(d for d in dirs if allowed_dir(d, info["platform"])))
    env.update(NPM_CONFIG_UPDATE_NOTIFIER="false", HOMEBREW_NO_INSTALL_CLEANUP="1", GIT_TERMINAL_PROMPT="0")
    return env


def allowed_dir(directory, platform):
    return Path(directory).is_absolute() and not (
        platform == "wsl" and re.match(r"^/mnt/[a-z](?:/|$)", str(directory), re.I))


def binary_candidates(binary, dirs, platform):
    # Don't let Windows implicitly search the workspace before the explicit PATH.
    for directory in dirs:
        if allowed_dir(directory, platform):
            candidate = Path(directory) / binary
            if candidate.is_file() and os.access(candidate, os.X_OK):
                yield str(candidate)


def find_binary(binary, dirs, platform):
    return next(binary_candidates(binary, dirs, platform), None)


def invoke(argv, env, timeout=8):
    return subprocess.run(argv, env=env, cwd=Path.home(), stdin=subprocess.DEVNULL, capture_output=True,
                          encoding="utf8", errors="replace", timeout=timeout)


def probe(argv, env):
    result = invoke(argv, env)
    if result.returncode:
        raise ValueError("설치 정보 확인 실패")
    return (result.stdout+"\n"+result.stderr).strip()


def executable(info, name):
    windows = info["platform"] == "windows"
    suffix = ".exe" if windows else ""
    location = info["tools"].get(name)
    # Match windows-role.cjs and herdr_agy.py before adding package manager paths.
    if name == "agy":
        local = Path.home()/".local/bin"
        dirs = [local, *os.get_exec_path()] if windows else [
            *os.get_exec_path(), local, "/opt/homebrew/bin", "/usr/local/bin"]
        location = find_binary(name+suffix, dirs, info["platform"])
    if not location:
        return None
    path = Path(location)
    if not path.is_absolute() or not path.is_file() or not os.access(path, os.X_OK):
        return None
    if not allowed_dir(path.resolve(), info["platform"]):
        raise ValueError("WSL의 Linux 설치본을 확인하세요.")
    if not windows:
        config = Path(info.get("config") or Path.home()/".config")
        for role in ("main", "code", "planner", "architect", "reviewer"):
            template = config/"herdr-core/templates"/(role+".md")
            if not template.is_file():
                continue
            header = template.read_text(encoding="utf8").partition("\n---\n")[0]
            line = re.search(r"^command:\s*(.+)$", header, re.M)
            args = shlex.split(line[1]) if line else []
            if args and Path(args[0]).name == name and Path(args[0]).resolve() != path.resolve():
                raise ValueError("역할별 실행 경로가 다릅니다. 설치 경로를 확인하세요.")
    return path


def owning_npm(modules, platform, env):
    # A version manager's Node may precede the npm that installed this CLI.
    binary = "npm.cmd" if platform == "windows" else "npm"
    seen = set()
    for npm in binary_candidates(binary, env["PATH"].split(os.pathsep), platform):
        try:
            real = Path(npm).resolve()
            if real in seen or not allowed_dir(real, platform):
                continue
            seen.add(real)
            result = invoke([npm, "root", "-g"], env)
            root = Path(result.stdout.strip())
            if not result.returncode and root.is_absolute() and root.resolve() == modules:
                return npm
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
            continue
    if not seen:
        raise ValueError(binary+"을 찾을 수 없습니다.")
    raise ValueError("이 패키지를 전역으로 설치한 npm을 찾을 수 없습니다.")


def plan(name, path, platform, env):
    real = path.resolve()
    home = Path.home()
    windows = platform == "windows"
    def tool(binary):
        found = find_binary(binary, env["PATH"].split(os.pathsep), platform)
        if not found:
            raise ValueError(binary+"을 찾을 수 없습니다.")
        return found

    # Prefer the owning manager over the CLI's own self-updater.
    for parent in real.parents:
        if parent.parent.name == "Caskroom" and parent.name in CASKS[name]:
            brew = parent.parent.parent/"bin/brew"
            if not brew.is_file():
                raise ValueError("이 설치를 관리하는 Homebrew를 찾을 수 없습니다.")
            return "Homebrew", [str(brew), "upgrade", "--cask", parent.name]
        if windows and name in WINGET and parent.parent.name.casefold() == "packages" and \
                parent.parent.parent.name.casefold() == "winget" and \
                parent.name.casefold().startswith(WINGET[name].casefold()+"_"):
            return "WinGet", [tool("winget.exe"), "upgrade", "--id", WINGET[name], "--exact",
                              "--source", "winget", "--disable-interactivity"]
        if name in NPM and parent.parent.parent.name == "node_modules" and \
                parent.as_posix().endswith("/"+NPM[name]):
            meta = json.loads((parent/"package.json").read_text(encoding="utf8"))
            if meta.get("name") != NPM[name]:
                raise ValueError("npm 패키지 이름이 일치하지 않습니다.")
            npm = owning_npm(parent.parent.parent, platform, env)
            return "npm", [npm, "install", "-g", NPM[name]+"@latest"]
    if platform == "wsl" and name == "claude" and path == Path("/usr/bin/claude"):
        owner = invoke(["/usr/bin/dpkg-query","-S",str(path)], env)
        if owner.returncode == 0 and owner.stdout.startswith("claude-code:"):
            return "APT", None
    local_exe = windows and real == (home/".local/bin").resolve()/(name+".exe")
    if name == "codex":
        root = Path(env.get("CODEX_HOME") or home/".codex")/"packages/standalone"
        native = real.is_relative_to(root.resolve()) or local_exe
    elif name == "claude":
        native = real.is_relative_to((home/".local/share/claude/versions").resolve()) or local_exe
    else:
        default = Path(env.get("LOCALAPPDATA",home/"AppData/Local"))/"agy/bin/agy.exe" if windows else home/".local/bin/agy"
        native = real == default.parent.resolve()/default.name or local_exe
    # Recent native Claude builds contain their own claude.app under versions/.
    if not native and (any(part.endswith(".app") for part in real.parts) or "WindowsApps" in real.parts):
        raise ValueError("앱에 포함된 CLI입니다. 해당 앱에서 업데이트하세요.")
    if not native:
        raise ValueError("설치 방식 확인 필요")
    if not re.search(r"^\s*update(?:\|upgrade)?(?:\s|$)",probe([str(path),"--help"],env),re.M):
        raise ValueError("이 버전에서 자체 업데이트 명령을 확인할 수 없습니다.")
    return "네이티브", [str(path), "update"]


def inspect_cli(info, name, env):
    row = dict(id=name, name=NAMES[name], version="", method="", path="", reason="", token="")
    try:
        path = executable(info, name)
        if not path:
            row["reason"] = "실행 파일을 찾을 수 없습니다."
            return row, None
        row["path"] = str(path)
        raw = probe([str(path),"--version"], env)
        match = re.search(r"\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?", raw)
        if not match:
            raise ValueError("버전을 확인할 수 없습니다.")
        row["version"] = match[0]
        row["method"], argv = plan(name, path, info["platform"], env)
        if not argv:
            row["reason"] = "Ubuntu에서 sudo apt install --only-upgrade claude-code 실행"
            return row, None
        row["command"] = " ".join([Path(argv[0]).name, *argv[1:]])
        st = path.stat()
        key = [info["platform"], name, str(path), str(path.resolve()), st.st_mtime_ns, st.st_size,
               row["version"], argv]
        # The desktop locks this manager before invoking WSL. Recompute and match
        # the entire token here, including the manager, before running an update.
        group = name if row["method"] == "네이티브" else row["method"]
        row["token"] = group + "." + hashlib.sha256(json.dumps(key).encode()).hexdigest()
        return row, argv
    except subprocess.TimeoutExpired:
        row["reason"] = "조회 시간 초과"
    except OSError:
        row["reason"] = "실행 파일 또는 관리 도구 확인 필요"
    except ValueError as error:
        row["reason"] = str(error)[:110]
    return row, None


def manage(info, args):
    env = host_environment(info)
    if len(args) == 2 and args[0] == "check" and args[1] in NAMES:
        return dict(rows=[check_version(info, args[1], env)])
    message = ""
    failed = False
    if args:
        if len(args) != 2 or args[0] not in NAMES:
            raise ValueError("하네스 선택을 확인하세요.")
        name, token = args
        before, argv = inspect_cli(info, name, env)
        if not argv or not token or before["token"] != token:
            raise ValueError("설치 경로나 버전이 변경됐습니다. 다시 조회하세요.")
        try:
            result = invoke(argv, env, timeout=240)
            unchanged = (before["method"] == "WinGet"
                         and result.returncode & 0xffffffff == WINGET_UPDATE_NOT_APPLICABLE)
            if result.returncode and not unchanged:
                failed = True
                message = f'{NAMES[name]} 업데이트 실패 (종료 코드 {result.returncode}) · '
                message += "파일 사용 중이거나 권한이 필요할 수 있습니다. " + before["command"]
        except subprocess.TimeoutExpired:
            failed, message = True, NAMES[name]+" 업데이트 시간 초과 · 버전을 다시 확인하세요."
    rows = [inspect_cli(info, key, env)[0] for key in ([name] if args else NAMES)]
    if args and not failed:
        after = rows[0]
        if not after["version"]:
            failed, message = True, NAMES[name]+" 실행 경로와 설치 결과를 확인하세요."
        elif after["version"] == before["version"]:
            message = f'{NAMES[name]} {after["version"]} · 버전 변경 없음'
        else:
            message = f'{NAMES[name]} {before["version"]} → {after["version"]} · 새 세션부터 사용'
    return dict(rows=rows, message=message, failed=failed)


def request(info, args):
    if not args or args[0] not in ("desktop", "wsl"):
        raise ValueError("업데이트할 환경을 선택하세요.")
    if args[0] == "desktop":
        return manage(info, args[1:])
    if info.get("platform") != "windows" or not info.get("distro"):
        raise ValueError("연결된 WSL 환경이 없습니다.")
    # Send the same code to the configured distro. No shell or Windows PATH lookup inside WSL.
    command = ["wsl.exe", "-d", info["distro"], "--exec", "python3", "-I", "-B", "-", *args[1:]]
    result = subprocess.run(command, input=Path(__file__).read_bytes(), capture_output=True, timeout=400)
    if result.returncode:
        raise ValueError("WSL 연결과 Ubuntu 백엔드 설치 상태를 확인하세요.")
    data = json.loads(result.stdout)
    if data.get("failure"):
        raise ValueError(data["failure"])
    return data


if __name__ == "__main__":
    try:
        manifest = Path.home()/".local/state/herdr-customs/installed.json"
        backend = json.loads(manifest.read_text(encoding="utf8"))
        if backend["platform"] != "wsl" or "tools" not in backend:
            raise ValueError("WSL 백엔드 업데이트가 필요합니다.")
        print(json.dumps(manage(backend, sys.argv[1:])))
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        print(json.dumps({"failure": str(error)[:180]}))
