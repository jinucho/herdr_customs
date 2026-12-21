"""Upgrade the distribution-owned body separately from local role settings."""
import difflib
import hashlib
import json
import os
from pathlib import Path
import re
import shlex


def split_template(text):
    match = re.match(r"\A(---\n.*?\n---\n)(.*)\Z", text, re.S)
    if not match:
        raise ValueError("Invalid local role template")
    return match.groups()


def seed_header(path, role, tools, executable, fresh):
    from src.bin import herdr_effort as reasoning
    header, _ = split_template(path.read_text(encoding="utf8"))
    line = re.search(r"^command:[ \t]*(.+)$", header, re.M)
    argv = shlex.split(line[1]) if line else []
    if "--model" not in argv or argv.index("--model")+1 >= len(argv):
        raise ValueError(f"Windows 역할의 모델을 확인하세요 · {role}")
    model = argv[argv.index("--model")+1]
    provider = {"gpt":"codex", "claude":"claude", "gemini":"agy"}.get(model.partition("-")[0])
    if not provider or not re.fullmatch(r"[a-z0-9][a-z0-9.\-]{2,95}", model):
        raise ValueError(f"Windows 역할의 모델을 확인하세요 · {role}")
    _, effort, _ = reasoning.unpack(argv, model)
    if effort != "default" and effort not in reasoning.LEVELS:
        raise ValueError(f"Windows 역할의 추론 레벨을 확인하세요 · {role}")
    cli = tools.get(provider) or executable(provider)
    args = reasoning.role_command(role, provider, cli, model, fresh)
    if provider != "agy":
        args.extend(reasoning.flags(provider, effort))
    description = next((s for s in header.splitlines() if s.startswith("description:")), "description: "+role)
    return "---\n"+description+"\ncommand: "+shlex.join(args)+"\n---\n"


def stage(files, source, config, state, tools, executable, fresh, seed=None):
    """Render the same role settings and managed prompts on every host."""
    roles_dir = source / "src/roles"
    defaults = json.loads((roles_dir / "defaults.json").read_text(encoding="utf8"))
    worker_rules = (roles_dir / "worker-rules.md").read_text(encoding="utf8").strip()
    extras = {}
    if seed:
        if not seed.is_absolute() or not (seed/"herdr-core/templates").is_dir():
            raise ValueError("Windows 역할 설정 폴더에 접근할 수 없습니다.")
        for name in ("common", *defaults):
            relative = Path("herdr-customs/instructions") / (name+".md")
            note, target = seed/relative, config/relative
            if note.is_file() and not note.is_symlink() and not target.exists():
                extras[target] = (note.read_bytes(), 0o600)
    for role in defaults:
        dest = config / "herdr-core/templates" / (role+".md")
        base = state / "prompts" / (role+".md")
        incoming = (roles_dir / (role+".md")).read_text(encoding="utf8").strip()
        if role != "main":
            incoming += "\n\n" + worker_rules
        incoming += "\n"
        if dest.exists():
            header, body = split_template(dest.read_text(encoding="utf8"))
            header = refresh_command(header, tools, executable)
            previous = base.read_text(encoding="utf8") if base.exists() else incoming
            migrate(role, body, previous, incoming, config, state, extras)
        elif seed and (seed/"herdr-core/templates"/dest.name).is_file():
            header = seed_header(seed/"herdr-core/templates"/dest.name, role, tools, executable, fresh)
        else:
            settings = defaults[role]
            command = settings["command"].replace("@FRESH@", " --no-daemon" if fresh else "")
            for key in ("claude", "codex"):
                command = command.replace("@"+key.upper()+"_CMD@", shlex.quote(tools[key]))
            header = "---\ndescription: "+settings["description"]+"\ncommand: "+command+"\n---\n"
        files[dest] = ((header+incoming).encode("utf8"), dest.stat().st_mode & 0o777 if dest.exists() else 0o644)
        files[base] = (incoming.encode("utf8"), 0o600)
    return extras


def refresh_command(header, tools, executable):
    """Resolve moved CLI binaries without replacing a working custom install or its flags."""
    line = re.search(r"^command:[ \t]*(.+)$", header, re.M)
    if not line:
        raise ValueError("역할 템플릿의 실행 명령이 없습니다.")
    argv = shlex.split(line[1])
    if not argv:
        raise ValueError("역할 템플릿의 실행 명령이 비어 있습니다.")
    path = Path(argv[0])
    if path.is_absolute() and path.is_file() and os.access(path, os.X_OK):
        return header
    name = path.stem.lower() if path.suffix.lower() == ".exe" else path.name
    if name not in ("claude", "codex", "agy"):
        return header
    argv[0] = tools.get(name) or executable(name)
    return header[:line.start(1)] + shlex.join(argv) + header[line.end(1):]


def migrate(role, body, previous, incoming, config, state, extras):
    """Only independent insertions can be safely carried forward as extra instructions."""
    if body.strip() == incoming.strip() or body.strip() == previous.strip():
        return
    path = config / "herdr-customs/instructions" / (role + ".md")
    original = path.read_text(encoding="utf8") if path.exists() else extras.get(path, (b"",))[0].decode("utf8")
    extra = original
    before, local = previous.splitlines(), body.splitlines()
    review = False
    for op, _, _, start, stop in difflib.SequenceMatcher(None, before, local, autojunk=False).get_opcodes():
        if op == "equal":
            continue
        if op != "insert":
            review = True
            continue
        block = "\n".join(local[start:stop]).strip("\n")
        if not block.strip():
            continue
        if any("\n"+block+"\n" in "\n"+text+"\n" for text in (previous, incoming, extra)):
            continue
        extra = extra.rstrip("\n") + ("\n\n" if extra else "") + block + "\n"
    if extra != original:
        extras[path] = (extra.encode("utf8"), 0o600)
        print("사용자 추가 지침 분리 ·", path)
    if review:
        # Never reactivate a removed rule or append both versions of a rewritten sentence.
        diff = "\n".join(difflib.unified_diff(before, local, fromfile="distribution", tofile="local",
                                             lineterm="", n=2)) + "\n"
        key = hashlib.sha256(diff.encode("utf8")).hexdigest()[:16]
        target = state / "prompt-reviews" / f"{role}-{key}.diff"
        if not target.exists():
            extras[target] = (diff.encode("utf8"), 0o600)
        print("기존 본문 수정·삭제 내역 보관 ·", target)
