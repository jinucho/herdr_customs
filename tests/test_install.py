"""Exercise the POSIX installer without modifying the developer's home or calling a model."""
import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import install


@unittest.skipIf(os.name == "nt", "Run this test in WSL or macOS")
class InstallTest(unittest.TestCase):
    def test_standalone_claude_quota(self):
        # Windows installs just this script, without the WSL configuration modules.
        with tempfile.TemporaryDirectory() as tmp:
            collector = Path(tmp)/"herdr-quota.py"
            shutil.copyfile(ROOT/"src/bin/herdr-quota", collector)
            cli = Path(tmp)/"fake claude"
            cli.write_text(
                "#!/usr/bin/env python3\n"
                "import json, sys, time\n"
                "request = json.loads(sys.stdin.readline())\n"
                "assert request['request']['subtype'] == 'get_usage'\n"
                "row = {'utilization': 27, 'resets_at': int(time.time()) + 3600}\n"
                "reply = {'rate_limits': {'five_hour': row, 'seven_day': row}}\n"
                "print(json.dumps({'type':'control_response', 'response':"
                "{'request_id':request['request_id'], 'response':reply}}))\n")
            cli.chmod(0o755)
            raw = install.subprocess.check_output(
                [sys.executable, "-I", str(collector), "--claude-only", str(cli)], timeout=20)
            result = json.loads(raw)
            self.assertEqual(list(result), ["Claude"])
            self.assertEqual([(w["label"], w["left"]) for w in result["Claude"]["windows"]],
                             [("5시간", 73), ("주간", 73)])

    def test_install_update_and_rollback(self):
        with tempfile.TemporaryDirectory(prefix="Herdr install ") as tmp:
            home = Path(tmp)/"home"
            tools = home/".local/bin"
            tools.mkdir(parents=True)
            for name in ("claude","codex","hc","herdr-app"):
                path = tools/name
                path.write_text("#!/bin/sh\necho --no-daemon\n")
                path.chmod(0o755)
            source = Path(tmp)/"source"
            for name in ("src","prompts","defaults"):
                shutil.copytree(ROOT/name, source/name)
            config = home/"config space"
            app = config/"herdr-app"
            (app/"mods/tabs").mkdir(parents=True)
            (app/"mods/tabs/main.js").touch()
            env = {"HOME":str(home),"XDG_CONFIG_HOME":str(config),"HERDR_APP_HOME":str(app),
                   "PATH":str(tools)+os.pathsep+os.environ["PATH"]}
            with patch.dict(os.environ,env),contextlib.redirect_stdout(io.StringIO()):
                install.install(source,True)
                role = config/"herdr-core/templates/main.md"
                self.assertFalse(role.exists())
                install.install(source,False)
                role.write_text(role.read_text().replace("claude-opus-5-5","claude-sonnet-5-5").replace(
                    "--name herdr-main","--effort high --name herdr-main")+"\nlocal notes\n")
                pre_update=role.read_text()
                prompt=source/"prompts/main.md"
                prompt.write_text(prompt.read_text().replace("목표와 결정의 담당자","목표와 결정"))
                # A failed validation must also restore the previous merge base.
                app_check = tools/"herdr-app"
                app_check.write_text("#!/bin/sh\nexit 2\n")
                with self.assertRaises(install.subprocess.CalledProcessError):
                    install.install(source,False)
                self.assertEqual(role.read_text(),pre_update)
                app_check.write_text("#!/bin/sh\nexit 0\n")
                install.install(source,False)
                self.assertIn("claude-sonnet-5-5",role.read_text())
                self.assertIn("--effort high",role.read_text())
                self.assertIn("local notes",role.read_text())
                self.assertNotIn("목표와 결정의 담당자",role.read_text())
                with contextlib.redirect_stdout(io.StringIO()) as preview:
                    install.install(source,True)
                self.assertIn("변경 예정 0개",preview.getvalue())
                self.assertTrue((app/"mods/math-view/main.js").is_file())
                self.assertEqual(install.subprocess.run([tools/"herdr-math","--check"]).returncode, 0)
                for mod in (app/"mods").glob("*/main.js"):
                    install.subprocess.run(["node","--input-type=module","--check"],input=mod.read_bytes(),check=True)

    def test_role_sessions_skip_needless_approvals(self):
        import runpy, types
        # The installer generates herdr_local; the helpers under test do not use it.
        local = types.SimpleNamespace(CONFIG=Path(), NODE="node", CLAUDE="claude", CODEX="codex", FRESH=[])
        with patch.dict(sys.modules, {"herdr_local": local}):
            role_session = runpy.run_path(str(ROOT/"src/bin/herdr-role-session"), run_name="role_session_test")
        harden = role_session["avoid_needless_approvals"]
        with tempfile.TemporaryDirectory() as tmp:
            modern, legacy = Path(tmp)/"codex-new", Path(tmp)/"codex-old"
            modern.write_text("#!/bin/sh\necho '  -P, --permission-profile <NAME>'\n")
            legacy.write_text("#!/bin/sh\necho usage\n")
            for path in (modern, legacy):
                path.chmod(0o755)
            argv = [str(modern), "--model", "m", "--sandbox", "read-only", "--ask-for-approval", "on-request"]
            harden(argv, "codex")
            self.assertNotIn("--sandbox", argv)
            self.assertIn('default_permissions="herdr-readonly-net"', argv)
            self.assertIn('permissions.herdr-readonly-net.extends=":read-only"', argv)
            # Without permission profiles the keys would be ignored, so keep the read-only flag.
            argv = [str(legacy), "--sandbox", "read-only"]
            harden(argv, "codex")
            self.assertEqual(argv, [str(legacy), "--sandbox", "read-only"])
            # Writable sandboxes are left alone.
            argv = [str(modern), "--sandbox", "workspace-write"]
            harden(argv, "codex")
            self.assertEqual(argv, [str(modern), "--sandbox", "workspace-write"])
        argv = ["claude", "--model", "m", "--permission-mode", "plan", "--name", "herdr-planner"]
        harden(argv, "claude")
        self.assertEqual(argv[3:7], ["--permission-mode", "plan", "--disallowedTools", "ExitPlanMode"])
        harden(argv, "claude")
        self.assertEqual(argv.count("--disallowedTools"), 1)
        argv = ["claude", "--model", "m", "--name", "herdr-code"]
        harden(argv, "claude")
        self.assertEqual(argv, ["claude", "--model", "m", "--name", "herdr-code"])

    def test_math_markdown_split(self):
        import runpy
        math = runpy.run_path(str(ROOT/"src/bin/herdr-math"), run_name="herdr_math_test")
        blocks = math["parse"]("**E(X)**\n$$E(X)=\\frac34$$\n**분산** $a+b$ 비용 $5와 $10, `$x$`\n```\n$$y$$\n```\n")
        self.assertEqual([b["type"] for b in blocks], ["markdown", "display", "line", "markdown"])
        self.assertEqual(blocks[1]["tex"], "E(X)=\\frac34")
        runs = blocks[2]["inlines"]
        self.assertEqual([r["tex"] for r in runs if r["t"] == "math"], ["a+b"])
        self.assertTrue(runs[0]["b"])
        self.assertTrue(any(r.get("code") and r["text"] == "$x$" for r in runs))
        self.assertIn("$$y$$", blocks[3]["text"])
        self.assertFalse(math["balanced"]("\\frac{1}{"))
        self.assertTrue(math["balanced"]("\\left(\\frac{1}{2}\\right)"))
        self.assertEqual(math["svg_metrics"]("<svg viewBox='.3 -17 159.5 27.1'>")["depth"], 10.1)


if __name__=="__main__":
    unittest.main()
