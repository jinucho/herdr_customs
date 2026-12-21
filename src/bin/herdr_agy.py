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
    pass


def signed_in_cli():
    """Background calls must never start an interactive sign-in flow."""
    cli = executable()
    try:
        result = subprocess.run([cli, "login", "--status"], cwd=tempfile.gettempdir(), timeout=5,
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise ValueError("agy 로그인 상태를 확인할 수 없습니다.") from None
    if result.returncode == 1:
        raise LoginRequired("agy 로그인 필요 · 터미널에서 agy login 실행")
    if result.returncode:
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
    out = subprocess.check_output([signed_in_cli(), "usage", "--json"], stdin=subprocess.DEVNULL,
                                  encoding="utf8", cwd=tempfile.gettempdir(), timeout=15, stderr=subprocess.DEVNULL)
    result = json.loads(out)
    if result.get("command", {}).get("name") != "usage":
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
