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
                         CLAUDE_CONFIG_DIR=str(self.home/".claude"),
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

    def install_helper(self):
        helper = self.root/"harness_update.py"
        shutil.copyfile(ROOT/"src/bin/harness_update.py",helper)
        self.info["files"] = {str(helper):updater.digest(helper.read_bytes())}
        (self.root/"installed.json").write_bytes(updater.encode(self.info))
        return helper

    def test_concurrent_native_updates_and_manager_locks(self):
        self.install_helper()
        # Both children must enter update before either can finish.
        for name, other in (("codex", "claude"), ("claude", "codex")):
            self.script(self.bin/name, f"""
case "$1" in
  --version) echo 1.1.1 ;;
  --help) echo update ;;
  update)
    touch "$HOME/{name}.started"
    for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
        test -f "$HOME/{other}.started" && exit 0
        sleep 0.1
    done
    exit 3 ;;
esac
""")
        rows = updater.run("harnesses", ["desktop"])["rows"]
        cli = [sys.executable, "-I", "-B", str(ROOT/"src/bin/customs_update.py"), "harnesses", "desktop"]
        children = [subprocess.Popen([*cli, r["id"], r["token"]], stdout=subprocess.PIPE) for r in rows[:2]]
        results = [json.loads(child.communicate(timeout=12)[0]) for child in children]
        for result in results:
            self.assertFalse(result.get("failure") or result.get("failed"), result)
        for manager in ("Homebrew", "npm", "WinGet"):
            with updater.harness_locks(self.root, ["desktop", "codex", manager+".x"]):
                with self.assertRaises(updater.Busy), updater.harness_locks(self.root):
                    pass
                for cli, token in (("codex", "other"), ("claude", manager+".y")):
                    with self.assertRaises(updater.Busy), updater.harness_locks(self.root, ["desktop", cli, token]):
                        pass
                with updater.harness_locks(self.root, ["wsl", "codex", manager+".x"]):
                    pass
        with updater.harness_locks(self.root):
            with self.assertRaises(updater.Busy):
                updater.run("harnesses", ["desktop", "check", "codex"])

    def test_native_channel_and_read_only_checks(self):
        config = self.home/".claude/settings.json"
        config.parent.mkdir()
        config.write_text('{"autoUpdatesChannel":"stable"}')
        def check(name):
            return h.request(self.info, ["desktop", "check", name])["rows"][0]
        with patch.object(h, "metadata", return_value="1.1.10") as fetch:
            row = check("claude")
            self.assertEqual((row["status"], row["latest"], row["channel"]), ("available", "1.1.10", "stable"))
            self.assertTrue(fetch.call_args.args[0].endswith("/stable"))
        with patch.object(h, "metadata", side_effect=[TimeoutError(), '{"tag_name":"rust-v1.1.1"}']):
            self.assertEqual(check("codex")["status"], "current")
        with patch.object(h.platform, "machine", return_value="ARM64"), \
                patch.object(h, "metadata", return_value='{"version":"1.0.9"}') as fetch:
            self.assertEqual(check("agy")["status"], "ahead")
            self.assertTrue(fetch.call_args.args[0].endswith("/darwin_arm64.json"))
        for invalid in (TimeoutError(), '{"tag_name":"rust-v1.1.1-beta"}', '{}', 'not json'):
            with patch.object(h, "metadata", side_effect=[invalid, invalid]):
                row = check("codex")
                self.assertEqual(row["status"], "unknown")
                self.assertNotIn("latest", row)
        self.assertFalse(self.log.exists())

    def test_package_checks_never_use_install_or_upgrade(self):
        def latest(method, args, system="windows"):
            return h.latest_version(dict(id="claude",method=method), args, system, {})
        with patch.object(h, "metadata", return_value='{"version":"2.0.0"}') as fetch:
            self.assertEqual(latest("Homebrew", ["brew","upgrade","--cask","claude-code@latest"]), "2.0.0")
            self.assertTrue(fetch.call_args.args[0].endswith("/claude-code@latest.json"))
        with patch.object(h, "probe", return_value="버전\n-----\n1.9.0\n1.10.0\n") as probe:
            self.assertEqual(latest("WinGet", ["winget","upgrade","--id","Anthropic.ClaudeCode"]), "1.10.0")
            self.assertEqual(probe.call_args.args[0][1], "show")
            probe.return_value = "  Candidate: 2.1.1-1\n"
            self.assertEqual(latest("APT", None, "wsl"), "2.1.1")
            self.assertEqual(probe.call_args.args[0][1], "policy")
        with patch.object(h, "invoke", return_value=subprocess.CompletedProcess([], 0, '"2.1.0"', "warning")) as npm:
            self.assertEqual(latest("npm", ["npm","install","-g","@anthropic-ai/claude-code@latest"]), "2.1.0")
            self.assertEqual(npm.call_args.args[0][1], "view")
        with patch.object(h.platform, "machine", return_value="x86_64"), \
                patch.object(h, "metadata", return_value='{"version":"1.5.0"}') as fetch:
            for system, target in (("windows", "windows_amd64"), ("wsl", "linux_amd64")):
                h.latest_version(dict(id="agy", method="네이티브"), [], system, {})
                self.assertTrue(fetch.call_args.args[0].endswith("/"+target+".json"))

    def test_native_isolation_and_stale_selection(self):
        helper = self.install_helper()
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

    def test_windows_npm_selects_matching_root_and_rechecks_before_install(self):
        self.info["platform"] = "windows"
        package = self.home/"Roaming/npm/node_modules/@openai/codex"
        cli = package/"node_modules/@openai/codex-win32-x64/vendor/bin/codex.exe"
        cli.parent.mkdir(parents=True)
        shutil.copy(self.bin/"codex", cli)
        (package/"package.json").write_text('{"name":"@openai/codex"}')
        self.info["tools"]["codex"] = str(cli)
        fnm, broken, system = [self.home/p/"npm.cmd" for p in ("fnm", "broken", "Program Files/nodejs")]
        self.info["tools"]["node"] = str(fnm.parent/"node.exe")
        os.environ["PATH"] = os.pathsep.join([str(broken.parent), str(system.parent), "/usr/bin", "/bin"])
        self.script(fnm, 'test "$1" = root && echo "$HOME/fnm/node_modules"')
        self.script(broken, "exit 1")
        self.script(system, """
case "$1" in
  root) echo "$HOME/Roaming/npm/node_modules" ;;
  view) echo '"2.2.2"' ;;
  install) echo "$*" >> "$HOME/calls"; touch "$HOME/codex.new" ;;
  *) exit 9 ;;
esac
""")
        row = h.manage(self.info, ["check", "codex"])["rows"][0]
        self.assertEqual(row["method"], "npm", row["reason"])
        self.assertEqual(row["status"], "available")
        self.assertFalse(self.log.exists())
        # An old preview must not authorize a different npm, even for the same root.
        shutil.copy(system, broken)
        with self.assertRaisesRegex(ValueError, "다시 조회"):
            h.manage(self.info, ["codex", row["token"]])
        broken.unlink()
        system.rename(system.with_suffix(".bak"))
        with self.assertRaisesRegex(ValueError, "다시 조회"):
            h.manage(self.info, ["codex", row["token"]])
        blocked = h.manage(self.info, ["check", "codex"])["rows"][0]
        self.assertFalse(blocked["token"])
        self.assertIn("전역", blocked["reason"])
        self.assertFalse(self.log.exists())
        system.with_suffix(".bak").rename(system)
        result = h.manage(self.info, ["codex", row["token"]])
        self.assertIn("1.1.1 → 2.2.2", result["message"])
        self.assertEqual(self.log.read_text(), "install -g @openai/codex@latest\n")

    def test_npm_skips_failed_and_duplicate_paths(self):
        modules = self.home/"lib/node_modules"
        first, alias, owner = (self.home/p/"npm" for p in ("node", "alias", "other"))
        self.script(first, "exit 1")
        alias.parent.mkdir()
        alias.symlink_to(first)
        self.script(owner, "exit 1")
        env = {"PATH": os.pathsep.join(str(p.parent) for p in (first, alias, owner))}
        responses = [subprocess.TimeoutExpired("npm", 8),
                     subprocess.CompletedProcess([], 0, str(modules)+"\n")]
        with patch.object(h, "invoke", side_effect=responses) as invoke:
            self.assertEqual(h.owning_npm(modules, "wsl", env), str(owner))
            self.assertEqual([call.args[0][0] for call in invoke.call_args_list], [str(first), str(owner)])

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
        env["PATH"] = str(self.bin)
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
