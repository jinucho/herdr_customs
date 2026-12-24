"""Exercise installation in temporary homes without opening the desktop or calling a model."""
import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import install
from host_fixture import host
from windows import setup


@unittest.skipIf(os.name == "nt", "Run this test in WSL or macOS")
class InstallTest(unittest.TestCase):
    def test_windows_mode_selection(self):
        with (patch.object(setup,"ubuntu_registered",return_value=False) as registered,
              patch.object(install.updater,"read",return_value={}) as read):
            self.assertIsNone(setup.select_distro(False,None))
            registered.return_value=True
            self.assertEqual(setup.select_distro(False,None),"Ubuntu")
            registered.reset_mock()
            read.return_value={"platform":"windows","distro":None}
            self.assertIsNone(setup.select_distro(False,None))
            self.assertEqual(setup.select_distro(False,"Ubuntu-24.04"),"Ubuntu-24.04")
            read.return_value={"platform":"windows","distro":"Ubuntu-24.04"}
            self.assertEqual(setup.select_distro(False,None),"Ubuntu-24.04")
            self.assertIsNone(setup.select_distro(True,None))
            registered.assert_not_called()

    def test_standalone_windows_never_invokes_wsl(self):
        with tempfile.TemporaryDirectory(prefix="Herdr 단독 ") as tmp:
            home = Path(tmp)
            app = home/"herdr-app"
            host(app)
            env = dict(HOME=tmp, LOCALAPPDATA=tmp, APPDATA=tmp, HERDR_APP_HOME=str(app),
                       XDG_CONFIG_HOME=str(home/"config"))
            with (patch.dict(os.environ, env), contextlib.redirect_stdout(io.StringIO()),
                  patch.object(setup,"resolve",side_effect=lambda exe,*args:str(home/exe)),
                  patch.object(setup.subprocess,"check_output",side_effect=["a"*40,b'{"roles":[1,2,3,4,5]}']) as out,
                  patch.object(setup.subprocess,"run",return_value=install.subprocess.CompletedProcess([],0,"0.1.21")) as run):
                setup.install_windows(ROOT,None,False,install.apply_files,install.add_desktop_ui)
                for call in out.call_args_list + run.call_args_list:
                    self.assertNotIn("wsl.exe",call.args[0])
                info = install.updater.read(install.updater.state_dir()/"installed.json")
                self.assertIsNone(info["distro"])
                self.assertEqual(install.updater.inspect_files(info),[])
                self.assertTrue((app/"herdr-role-models").is_file())
                self.assertNotIn("wsl.localhost",(app/"windows-role.cjs").read_text())
                self.assertEqual(len(list((home/"config/herdr-core/templates").glob("*.md"))),5)

    def test_migration_preserves_notes_without_replaying_old_edits(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            base = "rule\ncontext\nold line\nkeep\nremoved line\n"
            local = "rule\nmy note\ncontext\nrewritten locally\nkeep\n"
            new = "new rule\ncontext\nnew line\nkeep\nrestored\n"
            notes = root/"herdr-customs/instructions/main.md"
            notes.parent.mkdir(parents=True)
            notes.write_text("existing\n")
            extras = {}
            install.templates.migrate("main",local,base,new,root,root,extras)
            self.assertEqual(notes.read_text(),"existing\n")
            self.assertEqual(extras[notes][0], b"existing\n\nmy note\n")
            diff = next(p for p in extras if p.suffix == ".diff")
            self.assertIn("+rewritten locally",extras[diff][0].decode())
            self.assertIn("-removed line",extras[diff][0].decode())
            notes.write_bytes(extras[notes][0])
            repeat = {}
            install.templates.migrate("main",local,base,new,root,root,repeat)
            self.assertNotIn(notes,repeat)
            self.assertEqual(extras[diff],repeat[diff])

    def test_relocate_missing_cli_retains_role_options(self):
        import shlex
        for name in ("claude", "codex", "agy"):
            options = '--model custom --effort high --name "with spaces"'
            header = f"---\ncommand: '/missing folder/{name}' {options}\n---\n"
            fixed = install.templates.refresh_command(header, {}, lambda n: "/new bin/"+n)
            self.assertEqual(shlex.split(fixed.splitlines()[1])[1:], ["/new bin/"+name,*shlex.split(options)])

    def test_windows_desktop_assembly(self):
        # Render the real desktop files. Simulate Windows executables and the
        # WSL boundary only. The backend is exercised separately below.
        with tempfile.TemporaryDirectory(prefix="Herdr Windows ") as tmp:
            home = Path(tmp)
            app = home/"한글 폴더"/"herdr-app"
            host(app, sheet=True)
            env = dict(HOME=tmp, LOCALAPPDATA=str(home/"Local"), APPDATA=str(home/"Roaming"),
                       HERDR_APP_HOME=str(app))
            paths = ["/mnt/c/source/install.py", json.dumps(["/home/test","/home/test/.config","/usr/bin/node"]), "a"*40]
            with (patch.dict(os.environ, env), contextlib.redirect_stdout(io.StringIO()),
                  patch.object(setup, "resolve", side_effect=lambda exe, *args: str(home/exe)),
                  patch.object(setup.subprocess, "check_output", side_effect=paths),
                  patch.object(setup.subprocess, "run",return_value=install.subprocess.CompletedProcess([],0,"0.1.21")) as run):
                setup.install_windows(ROOT, "Ubuntu", False, install.apply_files, install.add_desktop_ui)
            command = ["wsl.exe","-d","Ubuntu","--exec","python3","-B",paths[0],"--wsl-backend","--source-commit",paths[2]]
            command += ["--windows-mermaid", sys.executable, str(app/"herdr-mermaid.py")]
            self.assertTrue((home/".local/bin/herdr-mermaid.cmd").is_file())
            self.assertTrue((app/"herdr-mermaid.cjs").is_file())
            run.assert_any_call(command+["--dry-run"],check=True)
            self.assertTrue(any(c.args[0][:-1] == command+["--transaction"] for c in run.call_args_list))
            self.assertEqual(install.updater.read(home/".local/state/herdr-customs/installed.json")["distro"],"Ubuntu")
            layout = (app/"layouts/role-workspace.json").read_text()
            for name in ("wsl-home-tabs","wsl-home-spaces","role-launcher","0.1.21"):
                self.assertIn(name,layout)
            for mod in ("role-launcher","role-model-settings","wsl-home-tabs","wsl-home-spaces","wsl-home-menu","tps-report"):
                for name in ("mod.json","main.js"):
                    self.assertTrue((app/"mods"/mod/name).is_file())
            self.assertFalse((app/"mods/math-view").exists())
            for name in ("wsl-home-menu","wsl-home-spaces"):
                shell = (app/"mods"/name/"shell.js").read_text()
                self.assertIn("powershell.exe",shell)
                self.assertIn(str(home),shell)
                self.assertIn("/home/test",shell)
            for source in (ROOT/"src/mods/shared").glob("*/*"):
                self.assertEqual((app/"mods"/source.parent.name/source.name).read_bytes(),source.read_bytes())
            self.assertIn("windows-role.cjs",(app/"mods/role-launcher/main.js").read_text())
            self.assertIn("wsl.localhost",(app/"windows-role.cjs").read_text())
            self.assertTrue((app/"herdr-lifecycle.cjs").is_file())
            self.assertEqual((app/"herdr-history.cjs").read_bytes(),(ROOT/"src/bin/herdr-history.cjs").read_bytes())
            for file in app.rglob("*.*js"):
                self.assertNotRegex(file.read_text(), r"@[A-Z_]+@")

    def test_attach_wsl_imports_only_missing_settings_and_rolls_back(self):
        with tempfile.TemporaryDirectory(prefix="Herdr 연결 ") as tmp:
            root = Path(tmp)
            config, win = root/"ubuntu", root/"Windows 사용자"
            roles = Path("herdr-core/templates")
            notes = Path("herdr-customs/instructions")
            for host in (win, config):
                (host/roles).mkdir(parents=True)
                (host/notes).mkdir(parents=True)
            for role, cmd in {
                    "main":r"""'C:\My Bin\codex.exe' --model gpt-6.3-astra -c 'model_reasoning_effort="high"' --windows-extra""",
                    "code":"claude.exe --model claude-sonnet-5-5 --effort high",
                    "reviewer":"agy.exe --model gemini-3-hydrogen-high",
                    "architect":"codex.exe --model gpt-6.3-astra"}.items():
                (win/roles/(role+".md")).write_text("---\ndescription: test\ncommand: "+cmd+"\n---\nold body\n")
            (win/notes/"main.md").write_text("local extra")
            (win/notes/"common.md").write_text("windows")
            (config/notes/"common.md").write_text("ubuntu")
            existing = config/roles/"architect.md"
            existing.write_text("---\ncommand: codex --model gpt-6.2-sol --sandbox read-only\n---\noriginal\n")
            tools = {name:"/usr/bin/"+name for name in ("claude","codex","agy")}
            with patch.dict(os.environ, HOME=tmp), contextlib.redirect_stdout(io.StringIO()):
                files = {}
                extras = install.templates.stage(files, ROOT, config, root/"state", tools, None, ["--no-daemon"], win)
                files.update(extras)
                token = "a"*32
                install.apply_files(files, False, lambda:None, token)
                main = (config/roles/"main.md").read_text()
                self.assertIn("/usr/bin/codex --no-daemon --model gpt-6.3-astra --sandbox workspace-write",main)
                self.assertIn('model_reasoning_effort="high"',main)
                self.assertNotIn("windows-extra",main)
                self.assertNotIn("old body",main)
                self.assertIn("/usr/bin/claude --model claude-sonnet-5-5 --name herdr-code --effort high",
                              (config/roles/"code.md").read_text())
                self.assertIn("/usr/bin/agy --model gemini-3-hydrogen-high --mode plan",(config/roles/"reviewer.md").read_text())
                self.assertIn("gpt-6.2-sol",existing.read_text())
                self.assertEqual((config/notes/"common.md").read_text(),"ubuntu")
                self.assertEqual((config/notes/"main.md").read_text(),"local extra")
                install.restore_backend(token)
                self.assertFalse((config/notes/"main.md").exists())
                self.assertFalse((config/roles/"main.md").exists())
                self.assertEqual((win/notes/"main.md").read_text(),"local extra")
                self.assertTrue(existing.read_text().endswith("original\n"))

    def test_wsl_backend_takeover(self):
        with tempfile.TemporaryDirectory(prefix="Herdr Ubuntu ") as tmp:
            home = Path(tmp)/"home"
            tools = home/".local/bin"
            tools.mkdir(parents=True)
            for name in ("hc", "codex", "claude", "agy"):
                cli = tools/name
                cli.write_text("#!/bin/sh\necho --no-daemon\n")
                cli.chmod(0o755)
            env = {"HOME":str(home), "XDG_CONFIG_HOME":str(home/".config"),
                   "HERDR_APP_HOME":str(home/"app"), "CODEX_HOME":str(home/".codex"),
                   "PATH":str(tools)+os.pathsep+os.environ["PATH"]}
            with patch.dict(os.environ,env),contextlib.redirect_stdout(io.StringIO()):
                install.install(ROOT,False,backend=True)
                for provider in ("claude","codex","agy"):
                    blocked=install.subprocess.run([tools/"herdr-role-session",f"--{provider}-login"],
                        stdin=install.subprocess.DEVNULL,capture_output=True,text=True,timeout=10)
                    self.assertNotEqual(blocked.returncode,0)
                    self.assertIn("터미널",blocked.stderr)
                self.assertFalse((home/"app/mods").exists())
                self.assertTrue((tools/"herdr-context.cjs").is_file())
                self.assertTrue((tools/"herdr-lifecycle.cjs").is_file())
                rules = (ROOT/"src/roles/worker-rules.md").read_text().strip()
                for role in install.ROLES:
                    template = (home/".config/herdr-core/templates"/(role+".md")).read_text()
                    expected = (ROOT/"src/roles"/(role+".md")).read_text().strip()
                    if role != "main":
                        self.assertNotIn(rules, expected)
                        expected += "\n\n" + rules
                    self.assertEqual(install.split_template(template)[1], expected + "\n")
                    self.assertEqual(template.count(rules), 0 if role == "main" else 1)
                notes = home/".config/herdr-customs/instructions"
                notes.mkdir(parents=True)
                (notes/"common.md").write_text("common-extra")
                for role in install.ROLES:
                    (notes/(role+".md")).write_text(role+"-extra")
                    argv = json.loads(install.subprocess.check_output([tools/"herdr-delegate","--build-role-spec",role]))
                    text = " ".join(argv)
                    self.assertEqual(text.count("common-extra"),1)
                    self.assertEqual(text.count(role+"-extra"),1)
                    if role!="main":
                        self.assertNotIn("main-extra",text)
                ticket = "459dbaaf-feb8-4717-b850-9d44f79b9268"
                conversation = "dd1683a4-3ccd-49b4-9784-75a22021be47"
                for provider in ("claude","codex","agy"):
                    command = [tools/"herdr-role-session","--check","main","--takeover",provider,"--from",ticket]
                    result = json.loads(install.subprocess.check_output(command,cwd=tmp,timeout=15))
                    self.assertEqual(result["takeover"],provider)
                    command = [tools/"herdr-role-session","--check","main","--resume",provider,
                               "--conversation",conversation,"--from",ticket]
                    result = json.loads(install.subprocess.check_output(command,cwd=tmp,timeout=15))
                    self.assertEqual(result["resume"],provider)
                    self.assertFalse(result["fresh_session"])
                result = install.subprocess.check_output([tools/"herdr-delegate","continuations","--cwd",tmp],cwd=tmp,timeout=15)
                self.assertEqual(json.loads(result)["rows"],[])
                result = install.subprocess.check_output([tools/"herdr-delegate","contexts"],cwd=tmp,timeout=15)
                self.assertEqual(json.loads(result),[])
                # Run the installed host follower, including the transition to
                # the CLI and the final poll after the terminal is closed.
                os.environ.update(HC_TERMINAL_ID="t1",HC_SESSION="test",HERDR_AUTOSAVE="1",
                                  CLAUDE_CONFIG_DIR=str(home/".claude"))
                terminal=home/"terminal.json"
                info={"address":"t1","created_ms":42,"cwd":tmp,"labels":{"herdr.space":"test"},
                      "state":"live","foreground":{"name":"claude","pid":812}}
                terminal.write_text(json.dumps(info))
                (tools/"hc").write_text('#!/bin/sh\ncat "$HOME/terminal.json"\n')
                (tools/"claude").write_text(
                    "#!/usr/bin/env python3\nimport sys,json,os,pathlib\n"
                    "session=sys.argv[sys.argv.index('--session-id')+1]\n"
                    "folder=pathlib.Path.home()/'.claude/projects/ubuntu'\n"
                    "folder.mkdir(parents=True)\n"
                    "record=dict(type='user',sessionId=session,cwd=os.getcwd(),message=dict(content='Ubuntu test'))\n"
                    "(folder/(session+'.jsonl')).write_text(json.dumps(record)+'\\n')\n")
                try:
                    install.subprocess.run([tools/"herdr-role-session","main"],cwd=tmp,timeout=15,check=True)
                    deadline=time.monotonic()+10
                    while time.monotonic()<deadline:
                        rows=json.loads(install.subprocess.check_output([tools/"herdr-delegate","contexts"],cwd=tmp,timeout=15))
                        if rows:
                            break
                        time.sleep(0.25)
                    self.assertEqual(rows[0]["preview"],"Ubuntu test")
                    self.assertTrue(rows[0]["automatic_at"])
                finally:
                    terminal.write_text(json.dumps(dict(info,state="dead")))

    def test_background_agy_checks_login_before_any_account_query(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            for name in ("herdr-quota", "herdr_agy.py", "herdr-role-models", "herdr_effort.py"):
                shutil.copyfile(ROOT/"src/bin"/name, folder/name)
            (folder/"herdr_local.py").write_text("CLAUDE=CODEX='unused'\nCONFIG=__import__('pathlib').Path.home()\nFRESH=[]\n")
            agy = folder/"agy"
            agy.write_text("""#!/usr/bin/env python3
import os,sys,json
args=sys.argv[1:]
with open(os.environ["LOG"],"a") as log: print(" ".join(args),file=log)
state=os.environ["LOGIN"]
if args==["login","--status"]:
    if state in ("Token has expired","network timeout"):
        print(state,file=sys.stderr)
        sys.exit(1)
    sys.exit(int(state=="1"))
if args==["usage","--json"]:
    if state in ("HTTP 401 Unauthorized","HTTP 429 Too many requests"):
        sys.exit(state)
    print(json.dumps({"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models",
        "buckets":[{"remaining_fraction":0.76,"window":"weekly"}]}]}}}))
else: sys.exit(3)
""")
            agy.chmod(0o755)
            log=folder/"calls"
            def invoke(script, *args, login="1"):
                env=dict(os.environ,HOME=tmp,LOG=str(log),LOGIN=login,PATH=tmp+os.pathsep+os.environ["PATH"])
                return install.subprocess.run([sys.executable,"-B",folder/script,*args],env=env,capture_output=True,text=True,timeout=10)
            result=invoke("herdr-quota","--only","agy")
            self.assertEqual(json.loads(result.stdout),{"agy":{"status":"login_required"}})
            for script,action in (("herdr-role-models","agy-models"),("herdr_agy.py","history")):
                self.assertIn("agy login",invoke(script,action).stderr)
            self.assertEqual(log.read_text().splitlines(),["login --status"]*3)
            for state,status in [("Token has expired","login_expired"),("network timeout","unavailable"),
                                 ("HTTP 401 Unauthorized","login_expired"),("HTTP 429 Too many requests","unavailable")]:
                log.write_text("")
                result=invoke("herdr-quota","--only","agy",login=state)
                self.assertEqual(json.loads(result.stdout),{"agy":{"status":status}})
                self.assertEqual(log.read_text().splitlines(),["login --status"]+(["usage --json"] if state.startswith("HTTP") else []))
            result=invoke("herdr-quota","--only","agy",login="0")
            self.assertEqual(json.loads(result.stdout)["agy"]["windows"][0]["left"],76)
            self.assertEqual(log.read_text().splitlines()[-2:],["login --status","usage --json"])

    def test_codex_quota_login_errors(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp)
            for name in ("herdr-quota","herdr_agy.py"):
                shutil.copyfile(ROOT/"src/bin"/name,folder/name)
            cli=folder/"fake codex"
            (folder/"herdr_local.py").write_text(f"CLAUDE=CODEX={str(cli)!r}\n")
            cli.write_text("""#!/usr/bin/env python3
import json,os,sys
case=os.environ["CASE"]
if sys.argv[1:]==["login","status"]:
    if case=="out": sys.exit("Not logged in")
    print("Logged in using API key" if case=="key" else "Logged in using ChatGPT",file=sys.stderr)
    sys.exit(0)
assert sys.argv[1:]==["app-server"]
for line in sys.stdin:
    req=json.loads(line)
    if "id" not in req: continue
    if req["method"]=="initialize":
        print(json.dumps({"id":req["id"],"result":{}}),flush=True)
        continue
    msg={"out":"codex account authentication required to read rate limits","cached":"authentication required",
         "expired":"HTTP 401 Unauthorized","reused":"refresh_token_reused"}.get(case,"network error")
    print(json.dumps({"id":req["id"],"error":{"code":-32600,"message":msg,"data":"private"}}),flush=True)
""")
            cli.chmod(0o755)
            for case,status in [("out","login_required"),("cached","login_expired"),("expired","login_expired"),
                                ("reused","login_expired"),("offline","unavailable"),("key","no_limits")]:
                result=install.subprocess.run([sys.executable,"-B",folder/"herdr-quota","--only","Codex"],
                    env=dict(os.environ,HOME=tmp,CASE=case),capture_output=True,text=True,timeout=10,check=True)
                self.assertEqual(json.loads(result.stdout),{"Codex":{"status":status}},case)
                self.assertNotIn("private",result.stderr)

    def test_standalone_claude_quota(self):
        # The compatibility entry point also works without configuration modules.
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

    def test_claude_distinguishes_expiry_from_empty_or_partial_limits(self):
        with tempfile.TemporaryDirectory() as tmp:
            cli = Path(tmp)/"claude"
            cli.write_text("""#!/usr/bin/env python3
import os,sys,json,time
case=os.environ["CASE"]
if sys.argv[1:]==["auth","status","--text"]:
    print("private-account-marker")
    if case=="expired": print("Login: Expired — log in again",file=sys.stderr)
    if case in ("expired","signed_out"): print("Not logged in. Run claude auth login to authenticate.")
    if case=="error": print("Network failure")
    sys.exit(0 if case=="empty" else 1)
assert sys.argv[1]=="-p"
request=json.loads(sys.stdin.readline())
limits={}
if case=="partial":
    limits={"five_hour":{"utilization":3,"resets_at":"invalid"},
            "seven_day":{"utilization":8,"resets_at":time.time()+3600}}
print(json.dumps({"type":"control_response","response":{"request_id":request["request_id"],"subtype":"success",
    "response":{"rate_limits":limits,"rate_limits_available":bool(limits)}}}))
""")
            cli.chmod(0o755)
            def check(case):
                output=install.subprocess.check_output([sys.executable,"-I",ROOT/"src/bin/herdr-quota","--claude-only",cli],
                    env=dict(os.environ,CASE=case),timeout=10)
                self.assertNotIn(b"private-account-marker",output)
                return json.loads(output)["Claude"]
            for case,status in (("expired","login_expired"),("signed_out","login_required"),
                                ("empty","no_limits"),("error","unavailable")):
                self.assertEqual(check(case),{"status":status})
            self.assertEqual([w["left"] for w in check("partial")["windows"]],[92])

    def test_install_update_and_rollback(self):
        with tempfile.TemporaryDirectory(prefix="Herdr install ") as tmp:
            home = Path(tmp)/"home"
            tools = home/".local/bin"
            tools.mkdir(parents=True)
            for name in ("claude","codex","hc","herdr-app"):
                path = tools/name
                path.write_text("#!/bin/sh\necho --no-daemon 0.1.21\n")
                path.chmod(0o755)
            source = Path(tmp)/"source"
            shutil.copytree(ROOT/"src", source/"src")
            config = home/"config space"
            app = config/"herdr-app"
            host(app)
            env = {"HOME":str(home),"XDG_CONFIG_HOME":str(config),"HERDR_APP_HOME":str(app),
                   "PATH":str(tools)+os.pathsep+os.environ["PATH"]}
            with patch.dict(os.environ,env),contextlib.redirect_stdout(io.StringIO()):
                install.install(source,True)
                role = config/"herdr-core/templates/main.md"
                self.assertFalse(role.exists())
                install.install(source,False)
                for mod, names in install.SHARED_UI.items():
                    for name in names:
                        self.assertEqual((app/"mods"/mod/name).read_bytes(),(source/"src/mods/shared"/mod/name).read_bytes())
                    self.assertNotIn("@UPDATER@", (app/"mods"/mod/"update-client.js").read_text())
                layout = app/"layouts/role-workspace.json"
                base = home/".local/state/herdr-customs/layouts/role-workspace.json"
                previous = layout.read_text().replace('"px": 54','"px": 116')
                base.write_text(previous)
                layout.write_text(previous.replace('"px": 268','"px": 300'))
                role.write_text(role.read_text().replace("claude-opus-5-5","claude-sonnet-5-5").replace(
                    "--name herdr-main","--effort high --name herdr-main")+"\nlocal notes\n")
                notes = config/"herdr-customs/instructions/main.md"
                notes.parent.mkdir(parents=True)
                notes.write_text("existing notes\n")
                pre_update=role.read_text()
                prompt=source/"src/roles/main.md"
                prompt.write_text(prompt.read_text().replace("목표와 결정의 담당자","목표와 결정"))
                # A failed validation must also restore the previous merge base.
                app_check = tools/"herdr-app"
                app_check.write_text('#!/bin/sh\nif [ "$1" = "--version" ]; then echo 0.1.21; else exit 2; fi\n')
                with self.assertRaises(install.subprocess.CalledProcessError):
                    install.install(source,False)
                self.assertEqual(role.read_text(),pre_update)
                self.assertEqual(notes.read_text(),"existing notes\n")
                app_check.write_text("#!/bin/sh\necho 0.1.21\n")
                install.install(source,False)
                self.assertIn("claude-sonnet-5-5",role.read_text())
                self.assertIn("--effort high",role.read_text())
                self.assertNotIn("local notes",role.read_text())
                self.assertEqual(notes.read_text(),"existing notes\n\nlocal notes\n")
                self.assertEqual(install.split_template(role.read_text())[1],prompt.read_text())
                spec = json.loads(install.subprocess.check_output([tools/"herdr-delegate","--build-role-spec","main"]))
                system = spec[spec.index("--append-system-prompt")+1]
                self.assertEqual(system.count("local notes"),1)
                self.assertIn("existing notes",system)
                self.assertIn('"px": 300',layout.read_text())
                self.assertIn('"px": 54',layout.read_text())
                self.assertNotIn('"px": 116',layout.read_text())
                self.assertNotIn("목표와 결정의 담당자",role.read_text())
                with contextlib.redirect_stdout(io.StringIO()) as preview:
                    install.install(source,True)
                self.assertIn("변경 예정 0개",preview.getvalue())
                self.assertTrue((app/"mods/math-view/main.js").is_file())
                self.assertEqual((app/"mods/mermaid-view/main.js").read_bytes(),
                                 (source/"src/mods/shared/mermaid-view/main.js").read_bytes())
                for mod in ("role-model-settings","role-launcher","tps-report"):
                    self.assertEqual((app/"mods"/mod/"harnesses.js").read_bytes(),
                                     (source/"src/mods/common/harnesses.js").read_bytes())
                runner=home/".local/share/herdr/tps/bin/collect"
                self.assertIn('"$@"',runner.read_text())
                self.assertTrue((tools/"herdr-mermaid.cjs").is_file())
                install.subprocess.run([tools/"herdr-mermaid","--help"],stdout=install.subprocess.DEVNULL,check=True)
                self.assertEqual(install.subprocess.run([tools/"herdr-math","--check"]).returncode, 0)
                for mod in (app/"mods").glob("*/*.js"):
                    install.subprocess.run(["node","--input-type=module","--check"],input=mod.read_bytes(),check=True)

    def test_mermaid_input_and_panes(self):
        import runpy
        mod = runpy.run_path(str(ROOT/"src/bin/herdr-mermaid"), run_name="herdr_mermaid_test")
        parse = mod["diagrams"]
        self.assertEqual(parse("flowchart LR\nA-->B\n"), ["flowchart LR\nA-->B"])
        md = "~~~md\n```mermaid\nignore\n```\n~~~\n```Mermaid\n한글\n```\n~~~mermaid\nsecond\n~~~"
        self.assertEqual(parse(md, True), ["한글", "second"])
        for bad in ("plain", "```mermaid\nA", "```mermaid\n```"):
            with self.assertRaises(ValueError):
                parse(bad, True)
        tabs = [{"id":"wsl/tb1", "terminals":[{"terminal":"wsl/t1","pane":"wsl/p1","sub_agents":["wsl/t2"]}]}]
        self.assertEqual(mod["locate"]([dict(tabs=tabs)], "wsl/t2"), ("wsl/tb1", "wsl/p1"))
        with self.assertRaises(ValueError):
            mod["locate"]([dict(tabs=tabs)], "t1")
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp)/"charts.json"
            calls = []
            def app(cmd, action=None, args=None):
                calls.append(action)
                if cmd == "status":
                    return {"focused_pane":"p2" if "pane.split" in calls else "p1"}
                return {"pane":"p2"}
            self.assertEqual(mod["show"](app,"p1",manifest), ("p2","열림"))
            self.assertIn("pane.focus",calls)
            self.assertEqual(mod["show"](app,"p1",manifest), ("p2","갱신"))
            self.assertEqual(calls.count("pane.split"),1)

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
