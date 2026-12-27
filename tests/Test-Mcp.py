"""Run with runtime/python.exe -I -S -B -X utf8 tests/Test-Mcp.py.

Real local EXE and MCP handlers; no UI, client registration, game, or device.
Only the temporary profile is enabled. No credentials are printed or retained.
"""
from __future__ import annotations

from http.client import HTTPConnection
import json
import logging
import os
from pathlib import Path
from queue import Empty, Queue
import subprocess
import sys
import tempfile
import threading
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
EXE = ROOT / "FGO Oort Cloud.exe"
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))


class CheckFailed(RuntimeError):
    pass


def check(condition, reason):
    if not condition:
        raise CheckFailed(reason)


class Session:
    """Keep the process alive through all requests, including revocation."""
    def __init__(self, data_dir, forbidden):
        self.folder = data_dir
        self.forbidden = forbidden
        self.replies = Queue()
        self.msg_id = 0

    def __enter__(self):
        # No user tokens, custom client settings or external proxies in the test bridge.
        allowed = {"WINDIR","SYSTEMROOT","PATH","TEMP","TMP","USERPROFILE","HOME",
                   "APPDATA","LOCALAPPDATA","CODEX_HOME","COMSPEC","PATHEXT","SYSTEMDRIVE"}
        env = {k: v for k, v in os.environ.items() if k.upper() in allowed}
        env["NO_PROXY"] = "*"
        self.proc = subprocess.Popen(
            [str(EXE), "--mcp", "--data", str(self.folder)], cwd=self.folder.parent,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env=env, creationflags=subprocess.CREATE_NO_WINDOW)
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()
        return self

    def _read(self):
        try:
            for line in self.proc.stdout:
                self.replies.put(line)
        finally:
            self.replies.put(None)

    def send(self, method, params=None, *, notification=False):
        msg = {"jsonrpc": "2.0", "method": method, "params": params or {}}
        if not notification:
            self.msg_id += 1
            msg["id"] = self.msg_id
        self.proc.stdin.write(json.dumps(msg).encode("utf-8") + b"\n")
        self.proc.stdin.flush()
        if notification:
            return
        try:
            line = self.replies.get(timeout=20)
        except Empty:
            raise CheckFailed("MCP response timeout") from None
        check(line is not None, "MCP closed its output early")
        check(not any(secret.encode() in line for secret in self.forbidden), "private text in MCP response")
        reply = json.loads(line)
        check(reply.get("jsonrpc") == "2.0" and reply.get("id") == self.msg_id,
              "unexpected response id or protocol")
        return reply

    def __exit__(self, exc_type, exc, tb):
        try:
            self.proc.stdin.close()
            self.proc.wait(timeout=8)
        finally:
            if self.proc.poll() is None:
                self.proc.kill()
                self.proc.wait()
            self.reader.join(timeout=3)
            self.proc.stdout.close()
        if exc_type is None:
            check(self.proc.returncode == 0, "MCP process exited with an error")


def http_status(server, bearer):
    """Use the test server's discovered random loopback port only."""
    host, port = server.server_address
    check(host == "127.0.0.1" and port > 0, "unsafe HTTP target")
    connection = HTTPConnection(host,port,timeout=5)
    request = dict(jsonrpc="2.0", id=1, method="tools/call", params=dict(name="status",arguments={}))
    try:
        connection.request("POST","/mcp",json.dumps(request).encode(),
                           {"Authorization":"Bearer "+bearer,"Content-Type":"application/json"})
        response = connection.getresponse()
        body = response.read()
        check(bearer.encode() not in body,"HTTP credential in response")
        if response.status == 200:
            check(json.loads(body)["result"]["structuredContent"]["teamCount"] == 1, "wrong HTTP state")
        return response.status
    finally:
        connection.close()


def exercise(entry, base, offline):
    import Start
    from Preview import _team
    template = _team()
    team = base/"teams"/"offline.json"
    team.parent.mkdir()
    team.write_text(json.dumps(template,ensure_ascii=False),encoding="utf-8")
    original = team.read_bytes()
    app = offline(entry, base)
    folder = base / "config"
    metadata = folder / "agent.json"
    try:
        check(Path(app.data_dir).resolve() == folder.resolve(), "profile not isolated")
        check(not app.store.snapshot()["devices"], "expected no devices")
        check(app.store.settings.get("agentApi") is False, "access should default to off")
        server = entry.Server(app, 0)
        check(server.server_address[0] == "127.0.0.1", "server is not loopback")
        server.start()
        try:
            check(not metadata.exists(), "unexpected access before opt-in")
            app.call("settings.update", {"agentApi": True})
            check(metadata.is_file(), "access was not enabled")
            first = json.loads(metadata.read_bytes())["token"]
            forbidden = [first, base.name]
            check(http_status(server,first) == 200,"temporary token rejected")
            with Session(folder,forbidden) as session:
                hello = session.send("initialize", {
                    "protocolVersion": "2025-03-26", "capabilities": {},
                    "clientInfo": {"name": "oort-cloud-offline-test", "version": "0.1"}})
                info = hello["result"]["serverInfo"]
                check(info.get("name") == "fgo_new_era" and info.get("title") == "FGO: Oort Cloud"
                      and info.get("version") == Start.VERSION, "unexpected application identity")
                session.send("notifications/initialized", notification=True)
                tools = session.send("tools/list")["result"]["tools"]
                by_name = {t["name"]:t for t in tools}
                for name in ("status","list_teams","read_team","get_state","rotation_status"):
                    check(by_name[name]["annotations"]["readOnlyHint"] is True,"missing read-only tool")
                def read(name, **args):
                    reply = session.send("tools/call",dict(name=name,arguments=args))["result"]
                    check(not reply.get("isError"),"read-only tool failed: "+name)
                    return reply["structuredContent"]
                call = {"name": "status", "arguments": {}}
                state = read("status")
                local = app.store.snapshot()
                check(state.get("devices") == [] and state.get("teamCount") == len(local["teams"]),
                      "status did not match the isolated local profile")
                teams = read("list_teams")
                check(teams["count"] == 1 and teams["teams"][0]["file"] == team.name,"team list mismatch")
                projected = read("get_state", keys=["teams"], full=True)
                check(projected["teams"][0]["file"] == team.name,"projected state mismatch")
                plan = read("read_team", file=team.name)["data"]
                check(plan["plan"] == template["plan"] and plan["servants"] == template["servants"]
                      and plan["support"] == template["support"], "team plan mismatch")
                device = "fixture:offline"
                with patch.dict(app.store.devices, {device:dict(id=device, name="demo", status="disconnected")}):
                    check(read("rotation_status", device=device) == {"active": False},"rotation mismatch")
                check(not app.workers and team.read_bytes()==original,"read-only call changed the profile")
                # The bridge must lose access immediately, even on the same connection.
                app.call("settings.update", {"agentApi": False})
                check(not metadata.exists(), "disabled profile still has discovery data")
                check(http_status(server,first) in (401,403),"HTTP still allowed after revocation")
                denied = session.send("tools/call", call)
                check("error" in denied or denied.get("result", {}).get("isError") is True,
                      "status still allowed after access was disabled")
                check(session.send("ping").get("result") == {}, "stdio ping failed")
                app.call("settings.update", {"agentApi": True})
                second = json.loads(metadata.read_bytes())["token"]
                forbidden.append(second)
                check(first != second,"revoked credential reused")
                check(http_status(server,first) in (401,403),"old HTTP credential restored")
                check(http_status(server,second) == 200,"new HTTP credential failed")
                check(read("status")["teamCount"] == 1,"stdio did not rediscover the new credential")
                app.call("settings.update", {"agentApi": False})
                check(http_status(server,second) in (401,403),"second HTTP credential not revoked")
            for file in base.rglob("*"):
                if file.is_file():
                    data = file.read_bytes()
                    check(not any(k.encode() in data for k in (first,second)), "credential left in fixture")
            return len(tools)
        finally:
            server.agent.sync(False)
            server.stop()
    finally:
        app.close()


def main():
    import Start
    logging.disable(logging.CRITICAL)
    with tempfile.TemporaryDirectory(prefix="FGO Oort Cloud MCP ") as temp:
        with patch.dict(os.environ,{k:temp for k in ("HOME","USERPROFILE","APPDATA","LOCALAPPDATA","CODEX_HOME")}):
            entry = Start.prepare()
            count = exercise(entry, Path(temp), Start.offline)
    check(not Path(temp).exists(), "temporary profile was not deleted")
    print(f"PASS: fgo_new_era {Start.VERSION} | EXE stdio to 127.0.0.1 | initialize | {count} tools | "
          "status, list/read team, rotation | 0 workers | HTTP revoke, renew, revoke | ping | temporary profile removed")


if __name__ == "__main__":
    try:
        main()
    except Exception as problem:
        # Never print raw replies, credentials, URLs, or a configuration file.
        detail = str(problem) if isinstance(problem, CheckFailed) else type(problem).__name__
        print("MCP test failed: " + detail, file=sys.stderr)
        sys.exit(1)
