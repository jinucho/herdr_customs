"""Exercise the POSIX installer without modifying the developer's home or calling a model."""
import contextlib
import io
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
                for mod in (app/"mods").glob("*/main.js"):
                    install.subprocess.run(["node","--input-type=module","--check"],input=mod.read_bytes(),check=True)


if __name__=="__main__":
    unittest.main()
