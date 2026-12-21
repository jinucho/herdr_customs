"""Optional Antigravity CLI integration for the local Herdr role tools."""
import datetime
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time


def executable():
    if os.name == "nt":
        for directory in [Path.home()/".local/bin", *map(Path, os.get_exec_path())]:
            if directory.is_absolute() and (directory/"agy.exe").is_file():
                return str(directory/"agy.exe")
        raise FileNotFoundError("Windows용 agy 실행 파일을 찾을 수 없습니다.")
    for name in [shutil.which("agy"), Path.home()/".local/bin/agy", "/opt/homebrew/bin/agy", "/usr/local/bin/agy"]:
        if name and os.access(name, os.X_OK):
            return str(name)
    raise FileNotFoundError("이 환경에서 agy 실행 파일을 찾을 수 없습니다.")


class LoginRequired(ValueError):
    def __init__(self, expired=False):
        super().__init__("agy 로그인 필요 · 터미널에서 agy login 실행")
        self.status = "login_expired" if expired else "login_required"


def check_login_error(text, signed_out=False):
    # Keep CLI output, which can contain account details, out of the exception.
    if re.search(r"\b(?:401|unauthenticated|unauthorized|invalid_grant|invalid_token|token_expired)\b|"
                 r"(?:token|session|login|credentials?) (?:has |is |was |been )*(?:expired|revoked|invalidated)|"
                 r"(?:log|sign) in again", text, re.I):
        raise LoginRequired(expired=True)
    if re.search(r"not (?:logged|signed) in|(?:login|authentication) required", text, re.I):
        raise LoginRequired()
    if signed_out and not re.search(r"network|timed? ?out|connection|offline|unreachable|dns|rate limit", text, re.I):
        raise LoginRequired()


def signed_in_cli():
    """Background calls must never start an interactive sign-in flow."""
    cli = executable()
    try:
        result = subprocess.run([cli, "login", "--status"], cwd=tempfile.gettempdir(), timeout=5,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                encoding="utf8", errors="replace")
    except subprocess.TimeoutExpired:
        raise ValueError("agy 로그인 상태를 확인할 수 없습니다.") from None
    if result.returncode:
        check_login_error(result.stdout, signed_out=result.returncode == 1)
        raise ValueError("agy 로그인 상태 확인 실패 · agy 버전을 확인하세요.")
    return cli


def history():
    return subprocess.call([signed_in_cli(), "conversations", "list", "--sort", "age", "--limit", "0"],
                           stdin=subprocess.DEVNULL)


def models():
    out = subprocess.check_output([signed_in_cli(), "models"], encoding="utf8", cwd=Path.home(),
                                  stdin=subprocess.DEVNULL, timeout=13)
    rows = {}
    for line in out.splitlines():
        slug, sep, label = line.partition("\t")
        if sep and re.fullmatch(r"gemini-\d+(?:\.\d+)*-(?:neon|hydrogen)(?:-(?:low|medium|high|xhigh|max))?", slug) and label.strip():
            rows[slug] = {"id":slug, "label":label.strip()[:120], "provider":"agy", "vendor":"Antigravity"}
    if not rows:
        raise ValueError("agy가 모델 목록을 반환하지 않았습니다.")
    return list(rows.values())


def quota():
    proc = subprocess.run([signed_in_cli(), "usage", "--json"], stdin=subprocess.DEVNULL,
                          encoding="utf8", errors="replace", cwd=tempfile.gettempdir(), timeout=15, capture_output=True)
    if proc.returncode:
        check_login_error(proc.stderr + "\n" + proc.stdout)
        raise ValueError("agy 한도 정보를 확인할 수 없습니다.")
    result = json.loads(proc.stdout)
    if result.get("error") or (result.get("command") or {}).get("name") != "usage":
        check_login_error(str(result.get("error") or result.get("response") or result.get("status")))
        raise ValueError("agy 한도 정보를 확인할 수 없습니다.")
    windows = []
    for group in result["command"]["data"]["groups"]:
        if not ("gemini" in group["name"].lower() or any(b.get("id","").startswith("gemini-") for b in group.get("buckets",[]))):
            continue
        for bucket in group.get("buckets", []):
            left = bucket.get("remaining_fraction")
            if not isinstance(left,(int,float)) or not 0 <= left <= 1:
                continue
            stamp = bucket.get("reset_time")
            reset = int(datetime.datetime.fromisoformat(stamp.replace("Z","+00:00")).timestamp()) if stamp else 0
            if reset and reset <= time.time():
                continue
            period = {"weekly":"주간","5h":"5시간"}.get(bucket.get("window"),bucket.get("name",""))
            group_name = {"Gemini Models":"Gemini","Claude and GPT models":"Claude·GPT"}.get(group["name"],group["name"])
            windows.append({"label":group_name+" "+period,"left":round(left*100),"reset":reset})
    return {"at":int(time.time()),"windows":windows}


def agent_args(role, instructions, task):
    from herdr_local import NODE
    policy = Path(__file__).with_name("herdr-policy.cjs")
    name = subprocess.check_output([NODE, str(policy), "--agy-agent", role], input=instructions, text=True)
    return ["--agent",name]+(["--prompt-interactive"] if task is not None else [])


if __name__ == "__main__" and sys.argv[1:] == ["history"]:
    try:
        sys.exit(history())
    except (ValueError, OSError) as error:
        sys.exit(str(error))
