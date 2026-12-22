"""Update policy and full staged upgrades, using only temporary homes and local Git tags."""
import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import install
from host_fixture import host
from src.bin import customs_update as update
from windows import setup


@unittest.skipIf(os.name == "nt", "Run this test in WSL or macOS")
class UpdateTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="Customs 업데이트 ")
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.home = self.folder / "home"
        self.tools = self.home / ".local/bin"
        self.tools.mkdir(parents=True)
        self.app = self.home / ".config/herdr-app"
        host(self.app)
        env = patch.dict(os.environ, HOME=str(self.home), XDG_CONFIG_HOME=str(self.home/".config"),
                         HERDR_APP_HOME=str(self.app), PATH=str(self.tools)+os.pathsep+os.getenv("PATH"),
                         LOCALAPPDATA=str(self.home/"Local"), APPDATA=str(self.home/"AppData"))
        env.start()
        self.addCleanup(env.stop)
        self.root = update.state_dir()
        self.root.mkdir(parents=True)
        self.info = dict(version="v1.9.0", commit="a"*40, files={}, tools={}, platform="macos")
        (self.root/"installed.json").write_bytes(update.encode(self.info))

    def test_semver_and_annotated_tags(self):
        data = "\n".join(c*40+"\trefs/tags/"+tag for c, tag in [
            ("a","v1.9.9"),("b","v1.10.0"),("c","v1.10.0^{}"),("d","v9.1.2-rc1"),
            ("e","v2.03.0"),("f","v2.0.0^{}"),("9","v999.0.0+dev")])
        self.assertEqual(update.latest_tag(data),dict(version="v1.10.0",commit="c"*40))
        with self.assertRaises(ValueError):
            update.latest_tag("invalid")

    def test_notification_schedule_skip_retry_offline(self):
        tag = "v1.10.0"
        def check(_info, state):
            state.update(latest=dict(version=tag,commit="b"*40),error="")
        with patch.object(update,"check",side_effect=check) as remote:
            def act(now, action="auto", *args):
                return update.dispatch(self.root,action,list(args),now+100000)
            self.assertTrue(act(0)["alert"])
            self.assertFalse(act(1)["alert"])
            self.assertEqual(remote.call_count,1)
            self.assertFalse(act(21600)["alert"])
            self.assertEqual(remote.call_count,2)
            self.assertFalse(act(21601,"later",tag)["badge"])
            self.assertFalse(act(21602)["alert"])
            self.assertTrue(act(21601+86400)["alert"])
            self.assertFalse(act(110000,"skip",tag)["badge"])
            self.assertFalse(act(140000)["alert"])
            tag = "v1.11.0"
            self.assertTrue(act(170000)["alert"])
            act(180000,"auto-off")
            remote.reset_mock()
            act(230000)
            remote.assert_not_called()
            act(240000,"alerts-off")
            self.assertFalse(act(240001,"check")["alert"])
            remote.assert_called_once()
            remote.side_effect = ValueError("오프라인")
            state = act(240002,"check")
            self.assertEqual(state["latest"]["version"],tag)
            self.assertIn("오프라인", state["error"])
            self.assertFalse(state["alert"])

    def test_diagnostics_and_version_requirements(self):
        tool = self.tools/"helper"
        tool.write_bytes(b"before")
        self.info.update(distro="Ubuntu-24.04", files={str(tool):update.digest(b"before")})
        with patch.object(update,"inspect_wsl",return_value=["v1.8.0","c"*40,["backend.py"],["main"],[{"file":"backend.py"}]]) as boundary:
            diag = update.diagnose(self.info,{"minimum":{"Herdr":"1.0.0"}})
            boundary.assert_called_once_with("Ubuntu-24.04",False)
            self.assertTrue(diag["details"][0]["wsl"])
            self.assertEqual(diag["issues"],["WSL backend.py","WSL 버전 불일치"])
            self.assertEqual(diag["reviews"],["main"])
            self.assertTrue(diag["conflicts"])
        tool.write_bytes(b"after")
        self.assertEqual(update.inspect_files(self.info),["helper"])

    def test_local_and_wsl_diagnose_only_managed_body(self):
        role = self.home/"templates/main.md"
        role.parent.mkdir()
        role.write_text("---\ncommand: old\n---\ninstructions\n")
        self.info["files"][str(role)] = update.file_digest(role,role.read_bytes())
        (self.root/"installed.json").write_bytes(update.encode(self.info))
        role.write_bytes(b"---\ncommand: new\n---\ninstructions\n")
        real = subprocess.check_output
        def ubuntu(args, **opts):
            return real([sys.executable, "-c", args[-1]], **opts)
        with patch.object(subprocess,"check_output",side_effect=ubuntu):
            self.assertEqual(update.inspect_files(self.info),[])
            self.assertEqual(update.inspect_wsl("Ubuntu")[2],[])
            role.write_text(role.read_text()+"edit\n")
            self.assertEqual(update.inspect_files(self.info),["main.md"])
            self.assertEqual(update.inspect_wsl("Ubuntu")[2],["main.md"])

    def test_readonly_compare_and_restore(self):
        tool = self.tools/"herdr-policy.cjs"
        active = self.home/"templates/main.md"
        files = {tool:(b"original\n",0o644), active:(b"---\ncommand: private\n---\nbody\n",0o644)}
        update.add_release(files, ROOT, "wsl", {}, commit="a"*40)
        def apply():
            with contextlib.redirect_stdout(io.StringIO()):
                install.apply_files(files,False,lambda:None)
        apply()
        info = update.read(self.root/"installed.json")
        self.assertFalse(tool.stat().st_mode & 0o222)
        self.assertNotIn(b"private",update.zlib.decompress((self.root/"originals.zlib").read_bytes()))
        active.write_text("---\ncommand: personal\n---\nbody\n")
        self.assertEqual(update.inspect_files(info),[])
        tool.chmod(0o644)
        self.assertEqual(update.changes(info,self.root)[0]["reason"],"읽기 전용 해제")
        tool.write_text("local-only\n")
        with patch.object(update,"compatibility",return_value=({},[])):
            status=update.dispatch(self.root,"status",[],1000)
            comparison=update.dispatch(self.root,"compare",[],1001)
        self.assertNotIn("diff",status["details"][0])
        self.assertIn("-original",comparison["details"][0]["diff"])
        self.assertIn("+local-only",comparison["details"][0]["diff"])
        self.assertNotIn("local-only",(self.root/"updates.json").read_text())
        real=subprocess.check_output
        with patch.object(subprocess,"check_output",side_effect=lambda args,**kw:real([sys.executable,"-c",args[-1]],**kw)):
            self.assertEqual(update.inspect_wsl("Ubuntu",True)[4],comparison["details"])
        (self.root/"originals.zlib").write_bytes(b"bad")
        self.assertIn("검증",update.changes(info,self.root,True)[0]["diff"])
        tool.unlink()
        self.assertEqual(update.changes(info,self.root)[0]["reason"],"파일 없음")
        tool.symlink_to(active)
        self.assertIn("링크",update.changes(info,self.root)[0]["reason"])
        tool.unlink()
        apply()
        self.assertEqual(update.inspect_files(info),[])

    def test_standalone_windows_repair_keeps_windows_only(self):
        self.info.update(platform="windows", distro=None, app=str(self.app), config="")
        (self.root/"installed.json").write_bytes(update.encode(self.info))
        with (patch.object(update,"fetch_release",return_value={}),patch.object(update,"git"),
              patch.object(update,"compatibility",return_value=({},[])),
              patch.object(subprocess,"run") as run):
            run.return_value.returncode = 0
            update.apply_release(self.info,update.identity(self.info))
            self.assertEqual([c.args[0][3:] for c in run.call_args_list],
                             [["--windows-only","--dry-run"],["--windows-only"]])

    def test_windows_failure_reverts_only_matching_backend_transaction(self):
        script = "/mnt/c/한글/install.py"
        paths = [script, json.dumps(["/home/test","/home/test/.config","/usr/bin/node"]), "a"*40]
        def apply(files, dry, verify):
            if not dry:
                raise ValueError("desktop failed")
        with (patch.object(setup,"resolve",side_effect=lambda exe,*args:str(self.home/exe)),
              patch.object(subprocess,"check_output",side_effect=paths),
              patch.object(subprocess,"run",return_value=subprocess.CompletedProcess([],0,"0.1.21")) as run):
            with self.assertRaisesRegex(ValueError,"desktop failed"):
                setup.install_windows(ROOT,"Ubuntu-24.04",False,apply,install.add_desktop_ui)
        steps = [c.args[0] for c in run.call_args_list if c.args[0][0]=="wsl.exe"]
        self.assertEqual(steps[0][-1],"--dry-run")
        self.assertEqual(steps[1][-2],"--transaction")
        self.assertEqual(steps[2],steps[1][:-2]+["--restore-wsl",steps[1][-1]])
        self.assertTrue(all(s[2]=="Ubuntu-24.04" for s in steps))

    def test_recovery_refuses_later_edits(self):
        first, second = self.home/"original", self.home/"new"
        first.write_bytes(b"before")
        token = "a"*32
        with contextlib.redirect_stdout(io.StringIO()):
            install.apply_files({first:(b"installed",0o600),second:(b"new",0o600)},False,lambda:None,token)
        second.write_bytes(b"local edit")
        with self.assertRaises(ValueError):
            install.restore_backend(token)
        self.assertEqual(first.read_bytes(),b"installed")
        second.write_bytes(b"new")
        install.restore_backend(token)
        self.assertEqual(first.read_bytes(),b"before")
        self.assertFalse(second.exists())

    def test_local_desktop_upgrade_and_conflict(self):
        # Use the installed helper and a fake Herdr executable, no release download.
        exe = self.tools/"herdr-app"
        def desktop(build, fail=False):
            exe.write_text(f'#!/bin/sh\nif [ "$1" = --version ]; then echo {build}; '
                           f'elif [ "$(basename "$2")" = role-launcher ]; then exit {int(fail)}; fi\n')
            exe.chmod(0o755)
        desktop("0.1.15")
        files = {}
        for name in ("role-launcher","role-model-settings"):
            files[self.app/"mods"/name/"main.js"]=(b"// role",0o644)
        for name in ("wsl-home-menu","wsl-home-spaces"):
            files[self.app/"mods"/name/"shell.js"]=(b"// shell",0o644)
        files.update(install.desktop_ui.stage(self.app,"windows",exe,self.root))
        update.add_release(files,ROOT,"windows",dict(desktop=str(exe)),self.app,commit="c"*40)
        with contextlib.redirect_stdout(io.StringIO()):
            install.apply_files(files,False,lambda:None)
        path = self.app/"layouts/role-workspace.json"
        path.write_text(path.read_text().replace('"px": 268','"px": 310'))
        previous = path.read_bytes()
        before = (self.root/"installed.json").read_bytes()
        original = host(self.app,sheet=True)
        original["options"]={"future":{"default":"on"}}
        src = self.app/"layouts/main.json"
        src.write_bytes(update.encode(original))
        (self.app/"mods/sheet-tabs/sidebar.js").write_text("// added")
        def auto():
            with patch.object(update,"check",side_effect=ValueError("offline")):
                return update.dispatch(self.root,"auto",[],100000)
        desktop("0.1.21",fail=True)
        self.assertIn("기존 화면 유지",auto()["desktopWarning"])
        self.assertEqual(path.read_bytes(),previous)
        self.assertEqual((self.root/"installed.json").read_bytes(),before)
        self.assertFalse((self.app/"mods/wsl-home-tabs/sidebar.js").exists())
        desktop("0.1.21")
        state=auto()
        self.assertEqual(state["desktopBase"],"0.1.21",state)
        self.assertFalse(state["desktopWarning"])
        self.assertEqual(update.read(src),original)
        layout=update.read(path)
        self.assertEqual(layout["options"],original["options"])
        self.assertEqual(layout["children"][0]["size"]["px"],310)
        self.assertEqual(path.read_text().count('"id": "role-launcher"'),1)
        self.assertIn("wsl-home-menu",(self.app/"mods/wsl-home-tabs/main.js").read_text())
        self.assertTrue((self.app/"mods/wsl-home-tabs/sidebar.js").read_text().endswith("// added"))
        self.assertFalse(update.inspect_files(update.read(self.root/"installed.json")))
        saved=path.stat().st_mtime_ns
        auto()
        self.assertEqual(path.stat().st_mtime_ns,saved)
        desktop("0.1.22")
        original["children"][0]["size"]["px"]=290
        src.write_bytes(update.encode(original))
        self.assertIn("개인 설정",auto()["desktopWarning"])
        self.assertEqual(update.read(path),layout)
        (self.app/"mods/sheet-tabs/main.js").write_text("// removed menu")
        self.assertIn("새 탭",auto()["desktopWarning"])
        self.assertEqual(update.read(path),layout)
        self.assertEqual(update.read(self.root/"installed.json")["desktop_base"],"0.1.21")

    def test_staged_upgrade_and_rollback(self):
        repo = self.folder/"source"
        shutil.copytree(ROOT/"src", repo/"src")
        # Force the desktop path in a temporary home when the suite runs in WSL.
        script = (ROOT/"install.py").read_text().replace('sys.platform == "darwin"', "True")
        (repo/"install.py").write_text(script)
        client = repo/"src/bin/customs_update.py"
        client.write_text(client.read_text().replace(update.REMOTE,repo.as_uri()))
        for name in ("claude","codex","hc","herdr-app"):
            path = self.tools/name
            path.write_text("#!/bin/sh\necho --no-daemon 1.0.0\n")
            path.chmod(0o755)
        def git(*args):
            return subprocess.check_output(["git","-c","user.name=Test","-c","user.email=test@example.invalid",
                                            "-C",repo,*args],encoding="utf8").strip()
        git("init","-q")
        def release(tag):
            (repo/"src/release.json").write_bytes(update.encode(dict(version=tag,history=[dict(version=tag,notes=["ok"])])))
            git("add",".")
            git("commit","-qm",tag)
            git("tag","-a",tag,"-m",tag)
            return dict(version=tag,commit=git("rev-parse","HEAD"))
        # Recreate the pre-Mermaid baseline and the truncated local body which
        # conflicted at exactly the point the next release inserts a new line.
        prompt = repo/"src/roles/main.md"
        full = prompt.read_text()
        prior = "\n".join(line for line in full.splitlines() if "Mermaid" not in line)+"\n"
        prompt.write_text(prior)
        first = release("v1.9.0")
        (self.root/"installed.json").unlink()
        subprocess.run([sys.executable,"-B",repo/"install.py"],cwd=repo,check=True,stdout=subprocess.DEVNULL)
        role = self.home/".config/herdr-core/templates/main.md"
        header,_ = install.split_template(role.read_text())
        header = header.replace("claude-opus-5-5","claude-sonnet-5-5 --effort high")
        short = prior.split("\n## 같은 작업의 후속 위임")[0].rstrip()+"\n"
        role.write_text(header+short.replace("현재 환경의", "이 Mac의").replace(
            "## 사용자에게 보고", "local prompt\n\n## 사용자에게 보고"))
        prompt.write_text(full)
        second = release("v1.12.0")
        (repo/"install.py").write_text('raise RuntimeError("never use dirty checkout")')
        def cli(*args):
            proc = subprocess.run([sys.executable,"-I","-B",self.root/"customs_update.py",*args],
                                  cwd=self.home,capture_output=True,timeout=60)
            return json.loads(proc.stdout)
        def finish():
            until = time.monotonic()+60
            while time.monotonic() < until:
                data = cli("poll")
                if not data["running"]:
                    return data
                time.sleep(0.2)
            self.fail("background installation did not finish")
        state = cli("auto")
        self.assertTrue(state["alert"],state)
        self.assertEqual(state["latest"],second)
        self.assertEqual(state["current"],first)
        self.assertIn("failure",cli("install",second["version"],first["commit"]))
        self.assertTrue(cli("install",*second.values())["running"])
        result = finish()
        self.assertEqual(result["current"],second,result)
        self.assertEqual(result["previous"],first)
        self.assertEqual(role.read_text(),header+full)
        personal = self.home/".config/herdr-customs/instructions/main.md"
        self.assertEqual(personal.read_text(),"local prompt\n")
        self.assertEqual(cli("status")["reviews"],["main"])
        self.assertEqual(cli("status")["issues"],[])
        policy = self.tools/"herdr-policy.cjs"
        self.assertFalse(policy.stat().st_mode & 0o222)
        policy.chmod(0o644)
        policy.write_text(policy.read_text()+"\n// local test\n")
        self.assertIn("+// local test",cli("compare")["details"][0]["diff"])
        self.assertTrue(cli("repair",*second.values())["running"])
        self.assertEqual(finish()["error"],"")
        self.assertEqual(cli("status")["issues"],[])
        self.assertFalse(policy.stat().st_mode & 0o222)
        self.assertEqual(role.read_text(),header+full)
        self.assertEqual(personal.read_text(),"local prompt\n")
        self.assertEqual(len(list((self.root/"prompt-reviews").glob("main-*.diff"))),1)
        self.assertTrue(cli("rollback",*first.values())["running"])
        result = finish()
        self.assertEqual(result["current"],first,result)
        self.assertTrue(result["skipped"])
        self.assertEqual(role.read_text(),header+prior)
        self.assertEqual(personal.read_text(),"local prompt\n")
        git("tag","-f",second["version"],first["commit"])
        self.assertTrue(cli("install",*second.values())["running"])
        result = finish()
        self.assertIn("커밋",result["error"])
        self.assertEqual(result["current"],first)
        self.assertIn("dirty checkout",(repo/"install.py").read_text())


if __name__ == "__main__":
    unittest.main()
