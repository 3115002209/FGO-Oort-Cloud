"""Offline validation only. Use runtime/python.exe -I -S -B -X utf8 on this file."""
from io import BytesIO
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import tomllib
import unittest
from unittest.mock import Mock, patch


ROOT = Path(__file__).resolve().parent.parent


def setUpModule():
    sys.path.insert(0, str(ROOT))
    import engine
    if "witchalice_app.agent_setup" not in sys.modules:
        engine.prepare()
    from Launcher.mcp_integration import install
    install(ROOT)
    install(ROOT)


class TestMcpIntegration(unittest.TestCase):
    def setUp(self):
        from witchalice_app import agent_setup
        temp = tempfile.TemporaryDirectory(prefix="test MCP 接入 ")
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.folder = self.home / "config"
        self.data = str(self.folder)
        self.entry = {"command": str(ROOT / "FGO Oort Cloud.exe"),
                      "args": ["--mcp", "--data", self.data]}
        self.where = agent_setup.Where(
            home=str(self.home), env={"APPDATA": str(self.home), "LOCALAPPDATA": str(self.home)},
            platform="win32", which=lambda name: None,
            run=Mock(side_effect=AssertionError("No external commands during tests")))
        self.clients = agent_setup.clients(self.where)

    def test_identity(self):
        from witchalice_app import agent, agent_setup
        request = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}
        info = agent.Mcp(None).handle(request)["result"]["serverInfo"]
        self.assertEqual((info["name"], info["title"]), ("fgo_new_era", "FGO: Oort Cloud"))
        import Start
        self.assertEqual(info["version"], Start.VERSION)
        self.assertEqual(agent.stdio_command(self.data), self.entry)
        self.assertEqual(agent_setup._entry(self.data), self.entry)
        self.assertEqual(agent_setup._entry("config")["args"][-1], str(ROOT / "config"))
        doc = agent_setup.prompt(self.data)
        self.assertIn("FGO: Oort Cloud", doc)
        self.assertIn("FGO: Oort Cloud", agent.INSTRUCTIONS)
        self.assertIn("FGO Oort Cloud.exe", doc)
        self.assertIn("[mcp_servers.fgo_new_era]", doc)
        self.assertNotIn("[mcp_servers.witchgo]", doc)
        self.assertNotIn("pythonw.exe", doc)
        client = self.clients["claudeCode"]
        self.assertEqual(client.removes, ["mcp", "remove", "fgo_new_era", "--scope", "user"])
        self.assertEqual(client.adds(self.entry), ["mcp", "add", "fgo_new_era", "--scope", "user",
                                                  "--", self.entry["command"], *self.entry["args"]])
        self.where.run.assert_not_called()

    def test_shell_captions_preserve_protocol_and_folder_names(self):
        import engine
        from witchalice_app import __main__ as entry, agent, agent_setup, ball, popup, server, tray
        self.assertEqual(engine.TITLE, "FGO: Oort Cloud")
        self.assertIn(engine.TITLE, entry.main.__code__.co_consts)
        self.assertEqual(ball.TITLE, engine.TITLE + " 悬浮球")
        self.assertIn(engine.TITLE, tray.Tray.add.__code__.co_consts)
        self.assertIn(engine.TITLE + " · ", popup.Popup._show.__code__.co_consts)
        self.assertIn("Local\\WitchGO-", tray._door_name.__code__.co_consts)
        self.assertEqual(server.HEADER, "X-WitchGO-Token")
        path = str(self.folder / "my WitchGO settings")
        self.assertIn("my WitchGO settings", agent_setup.prompt(path))
        self.assertEqual(agent.stdio_command(path)["args"][-1], path)
        reply = agent.Mcp(None).handle({"jsonrpc":"2.0", "id":2, "method":"tools/list", "params":{}})
        descriptions = [t["description"] for t in reply["result"]["tools"]]
        self.assertTrue(any(engine.TITLE in text for text in descriptions))
        self.assertFalse(any("WitchGO" in text for text in descriptions))

    def test_stdio_roundtrip_without_controller(self):
        from witchalice_app import agent
        messages = [{"jsonrpc": "2.0", "id": i, "method": name, "params": {}}
                    for i, name in enumerate(("initialize", "ping", "tools/list"), 1)]
        stream = BytesIO(b"".join(json.dumps(m).encode() + b"\n" for m in messages))
        output = BytesIO()
        with patch.object(agent, "Line"):
            self.assertEqual(agent.run_stdio(self.data, stdin=stream, stdout=output), 0)
        replies = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual([r.get("id") for r in replies], [1, 2, 3])
        self.assertEqual(replies[0]["result"]["serverInfo"]["name"], "fgo_new_era")
        self.assertEqual(replies[1]["result"], {})
        self.assertTrue(replies[2]["result"]["tools"])

    def test_malformed_config_is_not_replaced(self):
        from witchalice_app.api_error import ApiError
        for name, rel in (("codex", ".codex/config.toml"), ("cursor", ".cursor/mcp.json")):
            target = self.home / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"invalid syntax {")
            with self.assertRaises(ApiError):
                self.clients[name].add(self.data)
            self.assertEqual(target.read_bytes(), b"invalid syntax {")

    def test_disabled_then_on_then_off(self):
        from witchalice_app import agent, config
        self.assertIs(config.SETTINGS.defaults["agentApi"], False)
        self.assertEqual(agent.DEFAULT_PORT, 51921)
        access = agent.Access(self.data, Mock())
        self.assertFalse(access.info(False)["enabled"])
        self.assertFalse((self.folder / agent.FILE).exists())
        # Only synthetic state in an empty test folder. No web server is started.
        with patch.object(agent.secrets, "token_urlsafe", return_value="x" * 42):
            access.sync(True, "http://127.0.0.1:51921")
            self.assertTrue(access.info(True)["enabled"])
            self.assertEqual(access.info(True)["stdio"], self.entry)
            self.assertTrue(access.info(True)["onFixedPort"])
            self.assertTrue(access.allows("Bearer " + "x" * 42))
            self.assertFalse(access.allows("Bearer wrong"))
            access.sync(True, "http://127.0.0.1:7351")
            self.assertFalse(access.info(True)["onFixedPort"])
            access.sync(False)
        self.assertFalse(access.info(True)["enabled"])
        self.assertFalse(access.allows("Bearer " + "x" * 42))
        self.assertFalse((self.folder / agent.FILE).exists())

    def test_revocation_survives_restore_and_locked_discovery_file(self):
        from witchalice_app import agent
        url = "http://127.0.0.1:39001"
        path = self.folder / agent.FILE
        access = agent.Access(self.data, Mock())
        remote = agent.Remote(self.data)
        access.sync(True, url)
        prior = path.read_bytes()
        header = "Bearer " + remote.where()[1]
        # An ordinary restart with access still on retains manual HTTP configurations.
        access = agent.Access(self.data, Mock())
        access.sync(True, url)
        self.assertTrue(access.allows(header))
        access.sync(False)
        path.write_bytes(prior)
        access.sync(True, url)
        self.assertFalse(access.allows(header))
        current = "Bearer " + remote.where()[1]
        self.assertTrue(access.allows(current))
        unlink = Path.unlink
        def locked(item, *args, **kwargs):
            if item == path:
                raise PermissionError("synthetic lock")
            return unlink(item, *args, **kwargs)
        with patch.object(Path, "unlink", locked):
            access.sync(False)
        self.assertFalse(access.allows(current))
        with self.assertRaises(agent.AgentError):
            remote.where()
        restarted = agent.Access(self.data, Mock())
        restarted.sync(True,url)
        self.assertFalse(restarted.allows(current))
        self.assertTrue(restarted.allows("Bearer "+remote.where()[1]))
        restarted.sync(False)
        self.assertFalse(list(self.folder.iterdir()))

    def test_invalid_discovery_never_contacts_any_endpoint(self):
        from witchalice_app import agent
        from Launcher import mcp_integration as integration
        self.folder.mkdir()
        remote = agent.Remote(self.data)
        for url in ("http://example.invalid:123", "https://127.0.0.1:123", "http://127.0.0.1:12/",
                    "http://127.0.0.1:0", "http://127.0.0.1:65536", None):
            (self.folder / agent.FILE).write_text(json.dumps(
                dict(format=agent.FORMAT,url=url,token='x'*42)),encoding="utf-8")
            with patch.object(integration,"build_opener") as opener, self.assertRaises(agent.AgentError):
                remote.state()
            opener.assert_not_called()

    def test_authenticated_read_never_uses_proxy_or_follows_redirect(self):
        from witchalice_app import agent
        events = []
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):
                pass
            def do_GET(self):
                events.append((self.path, bool(self.headers.get("Authorization"))))
                if self.path == "/api/state":
                    self.send_response(302)
                    self.send_header("Location","/another-path")
                else:
                    self.send_response(200)
                self.end_headers()
        with HTTPServer(("127.0.0.1",0),Handler) as server:
            thread = threading.Thread(target=server.serve_forever,daemon=True)
            thread.start()
            access = agent.Access(self.data,Mock())
            try:
                access.sync(True,"http://127.0.0.1:"+str(server.server_port))
                with patch("urllib.request.getproxies",side_effect=AssertionError("unexpected proxy lookup")), \
                        self.assertRaises(agent.AgentError):
                    agent.Remote(self.data,timeout=3).state()
            finally:
                access.sync(False)
                server.shutdown()
                thread.join(timeout=3)
        self.assertEqual(events,[("/api/state",True)])

    def test_config_does_not_duplicate_credentials_or_leave_temp_files(self):
        from Launcher import mcp_integration as integration
        from witchalice_app import agent, agent_setup
        key = "synthetic-" + "Z"*38
        for name, rel, source in (
                ("codex",".codex/config.toml",'[mcp_servers.other.env]\nAPI_KEY = "'+key+'"\n'),
                ("cursor",".cursor/mcp.json",json.dumps({"mcpServers":{
                    "other":{"headers":{"Authorization":"Bearer "+key}}}}))):
            path = self.home / rel
            path.parent.mkdir()
            path.write_text(source,encoding="utf-8")
            self.clients[name].add(self.data)
            self.assertIn(key,path.read_text(encoding="utf-8"))
            self.clients[name].remove(self.data)
            self.assertIn(key,path.read_text(encoding="utf-8"))
            self.assertEqual(list(path.parent.iterdir()),[path])
        access = agent.Access(self.data, Mock())
        with patch.object(agent.secrets,"token_urlsafe",return_value=key), \
                patch.object(integration.os,"replace",side_effect=PermissionError), self.assertRaises(PermissionError):
            access.sync(True,"http://127.0.0.1:39001")
        self.assertFalse(access.allows("Bearer "+key))
        self.assertFalse(list(self.folder.iterdir()))
        self.assertNotIn(key,agent_setup.prompt(self.data))
        self.assertNotIn(key,json.dumps(agent_setup._entry(self.data)))

    def test_linked_config_is_not_overwritten(self):
        from Launcher import mcp_integration as integration
        first, second = self.home / "one.json", self.home / "two.json"
        first.write_bytes(b"{}")
        os.link(first, second)
        with self.assertRaises(OSError):
            integration._write_json(second,{"added":1})
        self.assertEqual(first.read_bytes(),b"{}")
        self.assertEqual(second.read_bytes(),b"{}")

    def test_json_keeps_existing_servers(self):
        for client_name, folder, key in (("cursor", ".cursor", "mcpServers"),
                                         ("vscode", "Code/User", "servers")):
            with self.subTest(client=client_name):
                target = self.home / folder / "mcp.json"
                target.parent.mkdir(parents=True)
                client = self.clients[client_name]
                self.assertEqual(client.files(), [str(target)])
                original = {key: {"witchgo": {"command": "old.exe"}, "another": {"args": ["keep"]}},
                            "misc": [1, 2, 3]}
                original_bytes = json.dumps(original).encode("utf8")
                target.write_bytes(original_bytes)
                old_backup = Path(str(target) + ".witchgo.bak")
                old_backup.write_bytes(b"keep the existing backup")
                self.assertEqual(client.status(self.data)["added"], "no")
                client.add(self.data)
                self.assertEqual(client.status(self.data)["added"], "yes")
                data = json.loads(target.read_text(encoding="utf8"))
                published = data[key].pop("fgo_new_era")
                self.assertEqual(published["command"], self.entry["command"])
                self.assertEqual(published["args"], self.entry["args"])
                self.assertEqual(data, original)
                self.assertEqual(Path(str(target)+".fgo_new_era.bak").read_bytes(), original_bytes)
                self.assertEqual(old_backup.read_bytes(), b"keep the existing backup")
                self.assertEqual(client.status(str(self.home / "moved"))["added"], "stale")
                client.remove(self.data)
                self.assertEqual(json.loads(target.read_text(encoding="utf8")), original)

    def test_toml_keeps_old_sections_and_comments(self):
        target = self.home / ".codex" / "config.toml"
        target.parent.mkdir()
        original = ('# retain this line\n[mcp_servers.witchgo]\ncommand = "old.exe"\n'
                    '[mcp_servers.witchgo.env]\nA = "value"\n[other]\nenabled = true\n')
        target.write_text(original, encoding="utf8")
        client = self.clients["codex"]
        self.assertEqual(client.path, str(target))
        self.assertEqual(client.status(self.data)["added"], "no")
        client.add(self.data)
        self.assertEqual(client.status(self.data)["added"], "yes")
        client.add(self.data)
        text = target.read_text(encoding="utf8")
        self.assertIn("# retain this line", text)
        data = tomllib.loads(text)
        self.assertEqual(data["mcp_servers"].pop("fgo_new_era"), self.entry)
        self.assertEqual(data, tomllib.loads(original))
        client.remove(self.data)
        self.assertEqual(tomllib.loads(target.read_text(encoding="utf8")), tomllib.loads(original))
        self.assertEqual(client.status(self.data)["added"], "no")


if __name__ == "__main__":
    unittest.main()
