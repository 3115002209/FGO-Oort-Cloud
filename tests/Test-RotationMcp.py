"""Run with runtime/python.exe -I -S -B -X utf8 tests/Test-RotationMcp.py.

The real tool dispatcher talks only to the in-memory application below.
No server, emulator, user profile, file writes or MCP client are needed.
"""
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import engine
engine.prepare(ROOT)
from Launcher import rotation_mcp
from witchalice_app import agent, agent_tools


FILES = ["主队.json", "备队.json"]


class FakeApp:
    def __init__(self):
        self.device = {"id": "fixture", "status": "connected"}
        devices = {"fixture": self.device}
        self.data = {"quest": {"ap": 40}, "plan": {"waves": 1}}
        self.store = SimpleNamespace(
            devices=devices, device=devices.get, shutdown=None,
            accounts={"activeId":"demo"},
            teams=[dict(self.data, file=f, stamp=1.0, apples=["quartz"]) for f in FILES])
        self.calls = []

    def call(self, name, args):
        self.calls.append((name, args))
        if name == "era.rotation.status":
            return {"active": False}
        if name == "era.rotation.context":
            return {"scope":"account-generation"}
        if name == "teams.read":
            return {"data": self.data}
        if name == "era.rotation.start":
            self.device["task"] = {"status": "running"}
            return {"ok": True}
        if name == "task.stop":
            self.device["task"] = {"status": "stopped"}
            return {}
        if name == "runs.recent":
            return {"tasks": []}
        raise AssertionError(name)


class TestRotationMcp(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rotation_mcp.install()
        rotation_mcp.install()

    def setUp(self):
        self.app = FakeApp()
        self.mcp = agent.Mcp(agent.Local(self.app))

    def request(self, method, **params):
        reply = self.mcp.handle({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
        return reply["result"]

    def call(self, tool, **kwargs):
        result = self.request("tools/call", name=tool, arguments={"device": "fixture", **kwargs})
        return result["structuredContent"]

    def start(self, **changes):
        args = dict(teams=FILES, times=2, userAgreed=["switchParty"])
        return self.call("start_rotation", **{**args, **changes})

    def test_discovery_and_status(self):
        tools = self.request("tools/list")["tools"]
        by_name = {tool["name"]: tool for tool in tools}
        self.assertEqual(len(tools), len(by_name))
        self.assertTrue(by_name["rotation_status"]["annotations"]["readOnlyHint"])
        start = by_name["start_rotation"]
        self.assertTrue(start["annotations"]["destructiveHint"])
        self.assertNotIn("quartz", start["inputSchema"]["properties"]["apples"]["items"]["enum"])
        self.assertIn("start_queue", by_name)
        self.assertIn("stop_task", by_name)
        self.assertEqual(self.call("rotation_status"), {"active": False})
        self.assertEqual(self.app.calls, [("era.rotation.status", {"id": "fixture"})])

    def test_opt_in_and_native_plan_check(self):
        result = self.call("start_rotation", teams=FILES, times=2)
        self.assertEqual(result["error"]["needs"], ["switchParty"])
        self.assertFalse(self.app.calls)
        self.mcp.tools._sure[agent_tools._fingerprint(self.app.data)] = {
            "clears": False, "said": "uncertain"}
        self.assertEqual(self.start()["error"]["needs"], ["planNotSure"])
        self.assertNotIn("era.rotation.start", [name for name, _ in self.app.calls])
        self.assertTrue(self.start(userAgreed=["switchParty", "planNotSure"])["started"])

    def test_argument_and_busy_guards(self):
        for bad in (dict(apples=["quartz"]), dict(apples=["gold", "gold"]),
                    dict(teams=FILES[:1]), dict(teams=FILES * 2),
                    dict(teams=["../one.json", FILES[0]]), dict(teams=["a.json", "A.json"]),
                    dict(teams=["other.json", FILES[0]]), dict(times=-1), dict(times=1000),
                    dict(shutdown=True), dict(stormpod=True), dict(teapot=True),
                    dict(userAgreed=["planNotSure"]), dict(userAgreed=["switchParty", "quartz"])):
            with self.subTest(bad=bad):
                self.assertIn("error", self.start(**bad))
        self.app.device["task"] = {"status": "running"}
        self.assertEqual(self.start()["error"]["key"], "error.task.running")
        self.assertNotIn("era.rotation.start", [name for name, _ in self.app.calls])

    def test_safe_defaults_shared_budget_and_native_stop(self):
        self.assertTrue(self.start()["started"])
        self.assertEqual(self.app.calls[-1], ("era.rotation.start", {
            "id": "fixture", "shutdown": False,
            "allowEdit":True, "expectedAccount":"demo", "expectedScope":"account-generation",
            "expectedStamps":dict.fromkeys(FILES,1.0), "scan":"hybrid",
            "entries": [dict(team=f, times=2, apples=[], here=False, teapot=False,
                             stormpod=False, leftoverAp=False) for f in FILES]}))
        self.assertTrue(self.call("stop_task")["stopped"])
        self.assertIn(("task.stop", {"id": "fixture"}), self.app.calls)

    def test_zero_with_explicit_apples(self):
        result = self.start(times=0, apples=["silver", "blue"], here=True)
        self.assertTrue(result["started"])
        notes = " ".join(result["notes"])
        self.assertIn("silver, blue", notes)
        self.assertNotIn("eats no apples", notes)
        for entry in self.app.calls[-1][1]["entries"]:
            self.assertTrue(entry["here"])
            self.assertEqual(entry["times"], 0)
            self.assertEqual(entry["apples"], ["silver", "blue"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
