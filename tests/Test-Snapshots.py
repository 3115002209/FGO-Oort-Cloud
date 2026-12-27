"""Run runtime/python.exe -I -S -B -X utf8 tests/Test-Snapshots.py.

Isolated synthetic display, real worker queue, recognition wrapper and MCP
handlers. No network, desktop, accounts, emulator, game or real task.
"""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
ID = "offline:synthetic"


def exercise(base):
    import engine
    engine.prepare(ROOT)
    import cv2
    import numpy as np
    from witchalice_app import __main__ as entry, agent, worker
    from witchalice_app.server import ApiError
    from Launcher.snapshot_only import install

    class Synthetic:
        size = (1920, 1080)
        reads = 0
        broken = False

        def screenshot(self):
            self.reads += 1
            if self.broken:
                raise ValueError("simulated read failure")
            return np.full((1080, 1920, 3), self.reads * 35, dtype=np.uint8)

    class Classifier:
        def classify(self, image):
            assert image.shape == (1080, 1920, 3)
            return "battle", 1.0

    def forbidden():
        raise AssertionError("unexpected attempt to open a device")

    def reject(fn, status):
        try:
            fn()
        except ApiError as error:
            assert error.status == status, (error.status, error.key)
            return
        raise AssertionError("unexpected API success")

    def verify(jpeg, level):
        raw = base64.b64decode(jpeg, validate=True)
        image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        assert image.shape == (540, 960, 3)
        assert abs(int(image[42, 42, 0]) - level) <= 2

    def mcp_shot(bridge, level):
        response = bridge.handle({"jsonrpc": "2.0", "method": "tools/call", "id": 1,
            "params": {"name": "screenshot", "arguments": {"device": ID}}})
        content = response["result"]["content"]
        assert not response["result"].get("isError"), "MCP screenshot failed"
        image = next(x for x in content if x["type"] == "image")
        assert image["mimeType"] == "image/jpeg"
        verify(image["data"], level)
        note = json.loads(next(x["text"] for x in content if x["type"] == "text"))
        assert note["image"] == {"width": 960, "height": 540}
        assert note["tapScale"] == 2 and note["screen"] == "battle"
        return note

    install(entry)
    once = entry.App.call
    install(entry)
    assert entry.App.call is once
    app = entry.App(str(base / "config"), (), captures_dir=str(base / "captures"),
                    teams_dir=str(base / "teams"), runs_dir=str(base / "runs"),
                    assets_dir=str(ROOT / "assets"), program_dir=str(base))
    w = None
    try:
        assert not app.store.snapshot()["devices"] and not app.workers
        app.store.put_device(dict(id=ID, status="connected", preview=False, task=None))
        events = []
        app.store.frame = lambda *args: events.append(args)
        app._resources_for = lambda server: (None, Classifier(), None)
        raw = Synthetic()
        w = worker.Worker(ID, forbidden, app.store)
        w.device = worker.ScaledDevice(raw)
        app.workers[ID] = w
        bridge = agent.Mcp(agent.Local(app))

        class InMemoryRemote(agent.Remote):
            """Exercise the stdio-side client with no socket or config access."""
            def _open(self, method, path, data=None):
                if method == "POST" and path == "/mcp":
                    result = bridge.handle(data)
                elif method == "POST" and path == "/api/era.snapshot":
                    result = app.call("era.snapshot", data)
                elif method == "GET" and path == "/api/state":
                    result = app.store.snapshot()
                else:
                    raise AssertionError("unexpected MCP transport request")
                return json.dumps(result).encode("utf8"), {}

        remote = agent.Mcp(InMemoryRemote(str(base / "config")))

        reject(lambda: app.call("era.snapshot", {}), 400)
        reject(lambda: app.call("era.snapshot", {"id": "other"}), 404)
        reject(lambda: app.call("device.preview", {"id": ID, "on": True}), 409)
        reject(lambda: w.send("preview", on=True), 409)
        app.call("device.preview", {"id": ID, "on": False})
        w._capture()
        time.sleep(worker.PREVIEW_INTERVAL + 0.1)
        assert raw.reads == 0 and not app.store.device(ID)["preview"]
        idle = app.call("era.snapshot", {"id": ID})
        verify(idle["jpeg"], 35)
        assert not idle["fromTask"] and idle["screen"] == "battle" and raw.reads == 1
        assert not mcp_shot(remote, 70).get("screenSeenBy") and raw.reads == 2
        assert not events and app.frame(ID) is None and w._latest is None

        # Reproduce the engine's recognition wrapper, with no real task thread.
        w._task = object()
        w._watched = worker._Watched(w.device, w._task_shot)
        app.store.update_device(ID, task={"status": "running", "screen": "battle"})
        assert app.call("era.snapshot", {"id": ID})["jpeg"] is None
        assert raw.reads == 2
        seen = []

        def first_recognition(delay):
            assert not seen and delay > 0
            seen.append(w._watched.screenshot())

        waiting = agent.Mcp(agent.Local(app), sleep=first_recognition)
        assert mcp_shot(waiting, 105)["screenSeenBy"] and len(seen) == 1
        original = seen[0]
        assert original is w._watched.last and original.shape == (1080, 1920, 3)
        assert raw.reads == 3 and not events and w._frame_id == 0
        verify(app.call("era.snapshot", {"id": ID})["jpeg"], 105)
        assert mcp_shot(bridge, 105)["screenSeenBy"] and raw.reads == 3
        w._watched.screenshot()
        assert mcp_shot(remote, 140)["screenSeenBy"] and raw.reads == 4
        time.sleep(worker.PREVIEW_INTERVAL + 0.1)
        assert not events and app.frame(ID) is None and raw.reads == 4
        assert w._latest is None and w._frame_id == 0

        w._task = w._watched = None
        app.store.update_device(ID, task=None)
        raw.broken = True
        reject(lambda: app.call("era.snapshot", {"id": ID}), 500)
        assert app.store.device(ID)["status"] == "connected"
        raw.broken = False
        verify(app.call("era.snapshot", {"id": ID})["jpeg"], 210)
        app.store.update_device(ID, status="disconnected")
        reject(lambda: app.call("era.snapshot", {"id": ID}), 409)
        assert not events and app.frame(ID) is None and raw.reads == 6
    finally:
        if w is not None:
            w._task = w._watched = None
            app.workers.pop(ID, None)
            w.send("quit")
            w.thread.join(3)
            assert not w.thread.is_alive()
        app.close()


if __name__ == "__main__":
    previous = Path.cwd()
    with tempfile.TemporaryDirectory(prefix="FGO Oort Cloud snapshots ") as folder:
        try:
            os.chdir(folder)
            exercise(Path(folder))
        finally:
            os.chdir(previous)
    assert not Path(folder).exists()
    print("PASS | idle and battle MCP snapshots | synthetic recognition | "
          "no preview reads, published frames or history | isolated profile removed")
