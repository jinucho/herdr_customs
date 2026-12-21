"""No real provider update is run. All executables and package roots are temporary."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from src.bin import harness_update as h, customs_update as updater


@unittest.skipIf(os.name == "nt", "Run in Ubuntu or macOS")
class HarnessTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="Herdr 도구 ")
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.bin = self.home/".local/bin"
        self.bin.mkdir(parents=True)
        env = patch.dict(os.environ, HOME=tmp.name, CODEX_HOME=str(self.home/".codex"),
                         PATH=str(self.bin)+os.pathsep+"/usr/bin:/bin", LOCALAPPDATA=str(self.home/"Local"))
        env.start()
        self.addCleanup(env.stop)
        self.info = dict(platform="macos",tools={k:str(self.bin/k) for k in ("codex","claude")})
        self.root = updater.state_dir()
        self.root.mkdir(parents=True)
        self.log = self.home/"calls"
        for key, target in (
                ("codex",".codex/packages/standalone/releases/1/bin/codex"),
                ("claude",".local/share/claude/versions/bundles/1/claude.app/Contents/MacOS/claude"),
                ("agy",".local/bin/agy")):
            cli = self.home/target
            self.script(cli,f"""
case "$1" in
  --version) if test -f "$HOME/{key}.new"; then echo 2.2.2; else echo 1.1.1; fi ;;
  --help) echo '  update    Update CLI' ;;
  update) echo {key} >> "$HOME/calls"; touch "$HOME/{key}.new" ;;
  *) exit 9 ;;
esac
""")
            if cli!=self.bin/key:
                (self.bin/key).symlink_to(cli)

    def script(self, path, body):
        path.parent.mkdir(exist_ok=True,parents=True)
        path.write_text("#!/bin/sh\n"+body+"\n")
        path.chmod(0o755)

    def test_native_isolation_and_stale_selection(self):
        helper = self.root/"harness_update.py"
        shutil.copyfile(ROOT/"src/bin/harness_update.py",helper)
        self.info["files"] = {str(helper):updater.digest(helper.read_bytes())}
        (self.root/"installed.json").write_bytes(updater.encode(self.info))
        def request(*args):
            return updater.run("harnesses",["desktop",*args])
        rows = request()["rows"]
        self.assertEqual([r["method"] for r in rows],["네이티브"]*3)
        self.assertFalse(self.log.exists())
        for row in rows:
            with self.assertRaises(ValueError):
                request(row["id"],"stale")
            out = request(row["id"],row["token"])
            self.assertIn("1.1.1 → 2.2.2",out["message"])
            with self.assertRaises(ValueError):
                request(row["id"],row["token"])
        self.assertEqual(self.log.read_text().splitlines(),["codex","claude","agy"])
        with self.assertRaises(ValueError):
            request("unknown","id")
        helper.write_text("raise RuntimeError('changed helper ran')")
        with self.assertRaisesRegex(ValueError,"복구"):
            request()

    def test_windows_native_and_bundled_symlink(self):
        self.info["platform"] = "windows"
        for key in h.NAMES:
            path = self.bin/(key+".exe")
            shutil.copy(self.bin/key, path)
            if key != "agy":
                self.info["tools"][key] = str(path)
        rows = h.manage(self.info, [])["rows"]
        self.assertEqual([r["method"] for r in rows], ["네이티브"]*3)
        bundled = self.home/"WindowsApps/ChatGPT/codex.exe"
        bundled.parent.mkdir(parents=True)
        path = self.bin/"codex.exe"
        path.rename(bundled)
        path.symlink_to(bundled)
        self.assertIn("앱", h.manage(self.info, [])["rows"][0]["reason"])
        with self.assertRaisesRegex(ValueError, "다시 조회"):
            h.manage(self.info, ["codex", rows[0]["token"]])
        self.assertFalse(self.log.exists())

    def test_winget_no_applicable_update(self):
        self.info["platform"] = "windows"
        cli = self.home/"Microsoft/WinGet/Packages/OpenAI.Codex_source/codex.exe"
        cli.parent.mkdir(parents=True)
        shutil.copy(self.bin/"codex", cli)
        self.info["tools"]["codex"] = str(cli)
        self.script(self.bin/"winget.exe", "exit 42")
        invoke = h.invoke
        def run(argv, env, timeout=8):
            if argv[0].endswith("winget.exe"):
                self.assertEqual(argv[1:5], ["upgrade", "--id", "OpenAI.Codex", "--exact"])
                return subprocess.CompletedProcess(argv, -1978335189)
            return invoke(argv, env, timeout)
        row = h.manage(self.info, [])["rows"][0]
        with patch.object(h, "invoke", side_effect=run):
            result = h.manage(self.info, ["codex", row["token"]])
        self.assertFalse(result["failed"])
        self.assertIn("변경 없음", result["message"])
        self.assertFalse(self.log.exists())

    def test_global_npm_update_only_for_owner(self):
        folder = self.home/"npm/node_modules/@openai/codex"
        cli = folder/"bin/codex.js"
        cli.parent.mkdir(parents=True)
        shutil.copy(self.bin/"codex", cli)
        (folder/"package.json").write_text(json.dumps({"name":"@openai/codex"}))
        (self.bin/"codex").unlink()
        (self.bin/"codex").symlink_to(cli)
        self.script(self.bin/"npm", """
case "$1" in
  root) echo "$HOME/npm/node_modules" ;;
  install) echo "$*" >> "$HOME/calls"; touch "$HOME/codex.new" ;;
  *) exit 9 ;;
esac
""")
        row = h.manage(self.info, [])["rows"][0]
        self.assertEqual(row["method"], "npm")
        result = h.manage(self.info, ["codex", row["token"]])
        self.assertIn("1.1.1 → 2.2.2", result["message"])
        self.assertEqual(self.log.read_text(), "install -g @openai/codex@latest\n")

    def test_package_ownership_beats_update_subcommand(self):
        env=h.host_environment(self.info)
        brew = self.home/"brew/bin/brew"
        self.script(brew,"exit 42")
        for key,casks in h.CASKS.items():
            for cask in casks:
                path = self.home/"brew/Caskroom"/cask/"1.0"/key
                self.assertEqual(h.plan(key,path,"macos",env),
                                 ("Homebrew",[str(brew.resolve()),"upgrade","--cask",cask]))
        self.script(self.bin/"winget.exe","exit 42")
        for key, package in h.WINGET.items():
            path=self.home/"Microsoft/WinGet/Packages"/(package+"_source")/(key+".exe")
            method, command=h.plan(key,path,"windows",env)
            self.assertEqual(method,"WinGet")
            self.assertIn(package,command)
            self.assertIn("--exact",command)
        self.script(self.bin/"npm",'echo "$HOME/npm/node_modules"')
        self.script(self.bin/"npm.cmd",'echo "$HOME/npm/node_modules"')
        for key,package in h.NPM.items():
            folder=self.home/"npm/node_modules"/package
            folder.mkdir(parents=True)
            (folder/"package.json").write_text(json.dumps({"name":package}))
            for platform in ("macos","windows","wsl"):
                method, command=h.plan(key,folder/"bin"/key,platform,env)
                self.assertEqual(method,"npm")
                self.assertEqual(command[1:],["install","-g",package+"@latest"])
        self.script(self.bin/"npm",'echo "$HOME/other/node_modules"')
        with self.assertRaisesRegex(ValueError,"전역"):
            h.plan("codex",self.home/"npm/node_modules/@openai/codex/bin/codex","macos",env)

    def test_unknown_and_conflicting_paths_never_update(self):
        other=self.home/"ChatGPT.app/Contents/MacOS/codex"
        self.script(other,"echo 1.1.1")
        self.info["tools"]["codex"]=str(other)
        item=h.manage(self.info,[])["rows"][0]
        self.assertFalse(item["token"])
        self.assertIn("앱",item["reason"])
        role=self.home/".config/herdr-core/templates/main.md"
        role.parent.mkdir(parents=True)
        role.write_text('---\ncommand: /different/codex --model test\n---\nx')
        self.assertIn("역할별",h.manage(self.info,[])["rows"][0]["reason"])
        with patch.object(h, "find_binary", return_value=None):
            self.assertFalse(h.manage(self.info,[])["rows"][2]["token"])
        self.assertFalse(self.log.exists())

    def test_wsl_uses_configured_distro_and_linux_cli(self):
        desktop=dict(platform="windows",distro="Ubuntu-24.04")
        self.info["platform"]="wsl"
        (self.root/"installed.json").write_bytes(updater.encode(self.info))
        run=subprocess.run
        def linux(cmd,**kwargs):
            self.assertEqual(cmd[:5],["wsl.exe","-d","Ubuntu-24.04","--exec","python3"])
            return run([sys.executable,*cmd[5:]],**kwargs)
        with patch.object(h.subprocess,"run",side_effect=linux):
            row=h.request(desktop,["wsl"])["rows"][0]
            self.assertTrue(row["token"])
            self.assertFalse(h.request(desktop,["wsl","codex",row["token"]])["failed"])
        self.assertEqual(self.log.read_text(),"codex\n")

    def test_error_does_not_fall_back_to_other_managers(self):
        self.script(self.bin/"agy", 'case "$1" in --version) echo 1.0.0;; --help) echo "update CLI";; *) exit 23;; esac')
        row=h.manage(self.info,[])["rows"][2]
        result=h.manage(self.info,["agy",row["token"]])
        self.assertTrue(result["failed"])
        self.assertIn("23",result["message"])
        self.assertFalse(self.log.exists())


if __name__=="__main__":
    unittest.main()
