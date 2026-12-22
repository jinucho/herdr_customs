"""Build role-workspace from the running desktop's shipped files. No network or checkout."""
import json
from pathlib import Path
import re
import subprocess
import tempfile

CLONES = ("wsl-home-tabs", "wsl-home-spaces", "wsl-home-menu")
LAUNCHER = {"id":"role-launcher", "type":"block", "size":{"px":54}, "content":{"mod":"role-launcher"}}


def version(exe):
    result = subprocess.run([exe, "--version"], capture_output=True, timeout=10, encoding="utf8")
    match = re.search(r"\b\d+\.\d+\.\d+\b", result.stdout)
    if result.returncode or not match:
        raise ValueError("Herdr 본체 버전을 확인할 수 없습니다.")
    return match[0]


def encode(obj):
    return (json.dumps(obj, indent=2, ensure_ascii=False)+"\n").encode("utf8")


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def require(condition, detail):
    if not condition:
        raise ValueError("Herdr 기본 화면 호환성 확인 필요 · "+detail)


# Apply only the user's edits to the new tree. Structural edits to the same
# children on both sides require manual resolution, never a guessed ordering.
MISSING = object()


def merge(old, local, new, key="root"):
    if local == old or local == new:
        return new
    if new == old:
        return local
    if all(isinstance(v, dict) for v in (old, local, new)):
        result = dict(new)
        for k in old.keys() | local.keys():
            value = merge(old.get(k, MISSING), local.get(k, MISSING), new.get(k, MISSING), key+"."+k)
            if value is MISSING:
                result.pop(k, None)
            else:
                result[k] = value
        return result
    if key.endswith(".children") and all(isinstance(v, list) for v in (old, local, new)):
        def index(items):
            ids = {item["id"]:item for item in items}
            require(len(ids) == len(items), key)
            return ids
        a, b, c = map(index, (old, local, new))
        if list(a) == list(b) or list(a) == list(c) or list(b) == list(c):
            merged = merge(a, b, c, key+"[]")
            return [merged[k] for k in (b if list(a) == list(c) else c) if k in merged]
    raise ValueError("role-workspace 개인 설정과 본체 변경이 겹칩니다 · "+key)


def nodes(node):
    yield node
    for child in node.get("children", []):
        yield from nodes(child)


def layout_for(app, platform, build):
    layout = read(app/"layouts/main.json")
    tree = list(nodes(layout))
    ids = [n.get("id") for n in tree]
    for name in ("tabs", "main", "spaces"):
        require(ids.count(name) == 1, "main.json · "+name)
    require("role-launcher" not in ids, "main.json · 역할 도구 모음 중복")
    require(tree[ids.index("main")]["content"]["tab"] == "active", "활성 터미널")
    for name in set(re.findall(r'"mod": "([^"]+)"', json.dumps(layout))):
        require(re.fullmatch(r"[\w-]+", name) and (app/"mods"/name/"main.js").is_file(), "모드 누락 · "+name)
    tabs = tree[ids.index("tabs")]
    parent = next(n for n in tree if tabs in n.get("children", []))
    require(parent.get("type") == "column" and tabs.get("type") == "block", "탭 배치")
    parent["children"].insert(parent["children"].index(tabs)+1, LAUNCHER.copy())
    layout["cloned_from"] = {"name":"main", "version":build}
    clones = {}
    if platform == "windows":
        tab = tabs["content"]["mod"]
        side = tree[ids.index("spaces")]["content"]["mod"]
        require(tab in ("tabs", "sheet-tabs") and side in ("spaces", "sheet-side"), "탭 또는 사이드바 모드")
        clones = dict(zip((tab, side, "new-menu"), CLONES))
        for node in tree:
            content = node.get("content", {})
            if content.get("mod") in clones:
                content["mod"] = clones[content["mod"]]
    return layout, clones


def once(code, before, after):
    require(code.count(before) == 1, "new-menu · "+before[:40])
    return code.replace(before, after)


def menu(code):
    # Keep the host's rows, keyboard shortcuts, worktrees and future entries.
    code = once(code, "const machine = spaces().find(s => s.active)?.machine;",
                "const machine = this.machine = activeMachine(spaces().find(s => s.active)); this.failed = false;")
    code = once(code, "this.agents = await knownAgents({ on: machine });",
                "const found = await knownAgents({ on: machine }); if (machine !== this.machine) return; this.agents = found;")
    code = once(code, "catch { this.failed = true; }", "catch { if (machine === this.machine) this.failed = true; }")
    code = once(code, "render() {", "render(cx) {")
    code = once(code, "const space = spaces().find(s => s.active);", """const space = spaces().find(s => s.active);
    const machine = activeMachine(space);
    if (machine !== this.machine) this.init({}, cx);
    const terminal = shell(machine), current = focused();
    const cwd = space && current?.space === space.id && current.terminal ? current.cwd : null;""")
    code = once(code, '"Terminal", () => run("tab.new", { space: space?.id }), shortcut("tab.new"))',
                'terminal.label, () => openTab(space), cwd || terminal.folder).tooltip(cwd || terminal.folder || shortcut("tab.new"))')
    code = once(code, 'run("space.new")', 'run("space.new", newSpace(machine))')
    code = code.replace('shortcut("space.new")', 'terminal.folder || shortcut("space.new")')
    code = code.replace('div().text_size(11).text_color(t.dim).child(hint)', 'div().max_w(112).truncate().text_size(11).text_color(t.dim).child(hint)')
    code, count = re.subn(r'run\("tab\.new", \{ (?:name: \w+\.name, )?space: space\?\.id, argv: (\w+)\.run \}\)',
                          r'openTab(space, \1)', code)
    require(count and 'run("tab.new"' not in code, "new-menu · 에이전트 실행")
    return 'import { focused } from "herdr";\nimport { activeMachine, newSpace, shell, openTab } from "./shell.js";\n'+code


def clone(files, app, original, dest, build):
    source = app/"mods"/original
    target = app/"mods"/dest
    meta = read(source/"mod.json")
    meta["cloned_from"] = {"name":original, "version":build}
    modules = {}
    for path in sorted(source.glob("*.js")):
        require(not path.is_symlink() and path.name != "shell.js", original+" · "+path.name)
        code = path.read_text(encoding="utf-8-sig")
        code = code.replace('mod: "'+original+'"', 'mod: "'+dest+'"')
        modules[path.name] = code
    main = modules["main.js"]
    if original == "new-menu":
        modules["main.js"] = menu(main)
    elif dest == "wsl-home-tabs":
        require(main.count('mod: "new-menu"') == 1, original+" · 새 탭")
        modules["main.js"] = main.replace('mod: "new-menu"', 'mod: "wsl-home-menu"')
    else:
        total = 0
        for name, code in modules.items():
            if 'run("space.new"' not in code:
                continue
            code, count = re.subn(r'run\("space\.new", \{ machine: (\w+) \?\? "" \}\)', r'run("space.new", newSpace(\1))', code)
            total += count
            code = code.replace('run("space.new")', 'run("space.new", newSpace(activeMachine(spaces().find(s => s.active))))')
            require('run("space.new"' not in code.replace('run("space.new", newSpace(', ''), original+" · "+name)
            modules[name] = 'import { activeMachine, newSpace } from "./shell.js";\n'+code
        require(total and "newSpace(activeMachine(" in modules["main.js"], original+" · 새 공간")
    files[target/"mod.json"] = (encode(meta), 0o444)
    for name in sorted(modules, key=lambda key:key=="main.js"):
        code = "// Herdr "+build+" · "+original+" · adapted by Herdr Customs\n"+modules[name]
        files[target/name] = (code.encode("utf8"), 0o444)


def stage(app, platform, exe, root, build=None):
    files = {}
    build = build or version(exe)
    base = root/"layouts/role-workspace.json"
    target = app/"layouts/role-workspace.json"
    try:
        incoming, clones = layout_for(app, platform, build)
        for original, dest in clones.items():
            clone(files, app, original, dest, build)
        current = incoming
        if target.exists():
            require(base.is_file() or read(target) == incoming, "기존 레이아웃의 비교 원본이 없습니다.")
            if base.exists():
                current = merge(read(base), read(target), incoming)
        require(current.get("cloned_from") == incoming["cloned_from"], "기본 화면 버전 정보")
        require(sum(n.get("content", {}).get("mod") == "role-launcher" for n in nodes(current)) == 1,
                "역할 도구 모음")
        files[base] = (encode(incoming), 0o600)
        files[target] = (encode(current), 0o644)
    except (KeyError, TypeError, AttributeError, StopIteration, OSError, json.JSONDecodeError) as error:
        raise ValueError("Herdr 기본 화면 또는 기존 레이아웃을 확인하세요 · "+str(error)[:120]) from error
    return files


def preflight(app, exe, files):
    """Load generated modules out of tree, including all relative imports."""
    with tempfile.TemporaryDirectory(prefix="herdr-ui-") as tmp:
        for name in CLONES:
            folder = app/"mods"/name
            if folder/"main.js" not in files:
                continue
            dest = Path(tmp)/name
            dest.mkdir()
            for path, (data, _) in files.items():
                if path.parent == folder:
                    (dest/path.name).write_bytes(data)
            if name != "wsl-home-tabs" and not (dest/"shell.js").exists():
                (dest/"shell.js").write_bytes((folder/"shell.js").read_bytes())
            verify(exe, dest)


def verify(exe, folder):
    result = subprocess.run([exe, "check", str(folder)], capture_output=True, timeout=35)
    if result.returncode:
        raise ValueError("Herdr 화면 검사 실패 · "+folder.name)
