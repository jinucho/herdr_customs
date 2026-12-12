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
        (self.app/"mods/tabs").mkdir(parents=True)
        (self.app/"mods/tabs/main.js").touch()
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
        with patch.object(update,"inspect_wsl",return_value=["v1.8.0","c"*40,["backend.py"]]) as boundary:
            diag = update.diagnose(self.info,{"minimum":{"Herdr":"1.0.0"}})
            boundary.assert_called_once_with("Ubuntu-24.04")
            self.assertEqual(diag["issues"],["WSL backend.py","WSL 버전 불일치"])
            self.assertTrue(diag["conflicts"])
        tool.write_bytes(b"after")
        self.assertEqual(update.inspect_files(self.info),["helper"])

    def test_windows_failure_reverts_only_matching_backend_transaction(self):
        script = "/mnt/c/한글/install.py"
        paths = [script, json.dumps(["/home/test","/home/test/.config","/usr/bin/node"]), "a"*40]
        def apply(files, dry, verify):
            if not dry:
                raise ValueError("desktop failed")
        with (patch.object(setup,"resolve",side_effect=lambda exe,*args:str(self.home/exe)),
              patch.object(subprocess,"check_output",side_effect=paths), patch.object(subprocess,"run") as run):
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
        first = release("v1.9.0")
        (self.root/"installed.json").unlink()
        subprocess.run([sys.executable,"-B",repo/"install.py"],cwd=repo,check=True,stdout=subprocess.DEVNULL)
        role = self.home/".config/herdr-core/templates/main.md"
        role.write_text(role.read_text().replace("claude-opus-5-5","claude-sonnet-5-5")+"\nlocal prompt\n")
        before = role.read_bytes()
        second = release("v1.10.0")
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
        self.assertEqual(role.read_bytes(),before)
        self.assertEqual(cli("status")["issues"],[])
        self.assertTrue(cli("rollback",*first.values())["running"])
        result = finish()
        self.assertEqual(result["current"],first,result)
        self.assertTrue(result["skipped"])
        self.assertEqual(role.read_bytes(),before)
        git("tag","-f",second["version"],first["commit"])
        self.assertTrue(cli("install",*second.values())["running"])
        result = finish()
        self.assertIn("커밋",result["error"])
        self.assertEqual(result["current"],first)
        self.assertIn("dirty checkout",(repo/"install.py").read_text())


if __name__ == "__main__":
    unittest.main()
