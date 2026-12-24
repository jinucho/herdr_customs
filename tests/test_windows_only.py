"""Run from Windows PowerShell with the native Herdr prerequisites installed."""
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(os.name == "nt", "Requires Windows and the Herdr desktop binaries")
class WindowsOnly(unittest.TestCase):
    def test_isolated_install_and_reopen(self):
        with tempfile.TemporaryDirectory(prefix="Herdr 단독 ") as tmp:
            home = Path(tmp)
            app = home/".config/herdr-app"
            original = Path(os.environ.get("HERDR_APP_HOME") or Path.home()/".config/herdr-app")
            (app/"layouts").mkdir(parents=True)
            shutil.copyfile(original/"layouts/main.json", app/"layouts/main.json")
            for name in ("sheet-side","sheet-tabs","sheet-pane","spaces","tabs","new-menu",
                         "agents","files","changes","workspace-chrome","workspace-status","pane"):
                if (original/"mods"/name).is_dir():
                    shutil.copytree(original/"mods"/name,app/"mods"/name)
            env = dict(os.environ, USERPROFILE=tmp, HOME=tmp, HERDR_APP_HOME=str(app),
                       XDG_CONFIG_HOME=str(home/".config"), PYTHONUTF8="1", NODE_NO_WARNINGS="1")
            def run(*args):
                result = subprocess.run(args, cwd=ROOT, env=env, capture_output=True, encoding="utf8", timeout=120)
                self.assertEqual(result.returncode, 0, result.stderr[-1500:])
                return result.stdout
            python = [sys.executable, "-B", "-X", "utf8"]
            installer = [*python, "install.py", "--windows-only"]
            self.assertIn("Windows 단독", run(*installer, "--dry-run"))
            self.assertFalse((home/".local").exists())
            run(*installer)
            state = home/".local/state/herdr-customs"
            info = json.loads((state/"installed.json").read_bytes())
            self.assertIsNone(info["distro"])
            self.assertEqual(info["platform"], "windows")
            self.assertTrue(all(Path(name).is_relative_to(home) for name in info["files"]))
            self.assertNotIn("wsl.localhost", (app/"windows-role.cjs").read_text(encoding="utf8"))
            models = [*python, app/"herdr-role-models"]
            snap = json.loads(run(*models, "list"))
            self.assertEqual(json.loads(run(*models,"list","--skip-claude-cache")),dict(snap,claudeEfforts={}))
            self.assertEqual(len(snap["roles"]), 5)
            payload = dict(revision=snap["revision"], models={r["id"]:r["model"] for r in snap["roles"]},
                           efforts={r["id"]:r["effort"] for r in snap["roles"]})
            payload["models"]["main"] = "claude-sonnet-5-5"
            payload["efforts"]["main"] = "high"
            saved = json.loads(run(*models, "save", "--payload", json.dumps(payload)))
            self.assertNotEqual(saved["revision"], snap["revision"])
            self.assertEqual(saved["roles"][0]["effort"], "high")
            adapter = [info["tools"]["node"], app/"windows-role.cjs", "check", "main"]
            self.assertIn("ok", run(*adapter, "--model", "gpt-6.2-astra", "--effort", "default"))
            self.assertIn("ok", run(*adapter, "--resume", "codex"))
            blocked = subprocess.run([*adapter[:2], "agy-login"], env=env, stdin=subprocess.DEVNULL,
                                     capture_output=True, encoding="utf8", timeout=10)
            self.assertNotEqual(blocked.returncode, 0)
            self.assertIn("터미널", blocked.stderr)
            self.assertEqual(json.loads(run(*models, "list")), saved)
            status = json.loads(run(*python, state/"customs_update.py", "status"))
            self.assertEqual(status["issues"], [])
            self.assertIsNone(status["backend"])
            # Re-running without a flag must not bind to an existing Ubuntu.
            self.assertIn("변경 예정 0개", run(*python, "install.py", "--dry-run"))


if __name__ == "__main__":
    unittest.main()
