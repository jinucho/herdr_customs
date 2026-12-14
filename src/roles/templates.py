"""Upgrade the distribution-owned body separately from local role settings."""
import difflib
import hashlib
import os
from pathlib import Path
import re
import shlex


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
    if path.name not in ("claude", "codex", "agy"):
        return header
    argv[0] = tools.get(path.name) or executable(path.name)
    return header[:line.start(1)] + shlex.join(argv) + header[line.end(1):]


def migrate(role, body, previous, incoming, config, state, extras):
    """Only independent insertions can be safely carried forward as extra instructions."""
    if body.strip() == incoming.strip() or body.strip() == previous.strip():
        return
    path = config / "herdr-customs/instructions" / (role + ".md")
    original = path.read_text(encoding="utf8") if path.exists() else ""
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
