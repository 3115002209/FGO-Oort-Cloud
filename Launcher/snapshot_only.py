"""FGO: Oort Cloud on the bundled 0.5.3 engine. No live game video.

Install before creating any App or Worker, in both the desktop and MCP
processes. One authenticated era.snapshot call returns an image directly.
Nothing is published to /frame, the store or a screenshot history.
"""
from __future__ import annotations

import base64
from functools import wraps


def _ignore(*args, **kwargs):
    return None


def _snapshot(app, args):
    from witchalice_app import agent_tools, worker
    from witchalice_app.server import ApiError
    import cv2

    if (not isinstance(args, dict) or set(args) != {"id"}
            or not isinstance(args["id"], str) or not args["id"]):
        raise ApiError(400, "error.api.args")
    device_id = args["id"]
    device = app._known(device_id)
    if device.get("status") != "connected":
        raise ApiError(409, "error.device.notConnected", device_id)
    w = app._worker(device_id)
    task = device.get("task") or {}
    watched = w._watched
    active = (w._task is not None or watched is not None
              or task.get("status") in agent_tools.ACTIVE)
    if active:
        # _Watched.screenshot sets last before calling _task_shot. Never
        # open a competing capture while the battle owns the device.
        image = getattr(watched, "last", None)
        screen = task.get("screen") or "unknown"
        if image is None:
            return {"jpeg": None, "screen": screen, "fromTask": True}
    else:
        # Serialize the single read with the device worker. A failed request
        # must not disconnect the device or return an earlier screenshot.
        image = app.look(device_id, lambda frame: frame, keep=True)
        if image is None:
            raise ApiError(409, "tool.noFrame")
        screen = "unknown"
        try:
            account = app.accounts.get(app.accounts.active_id) or {}
            classifier = app._resources_for(account.get("server") or "CH")[1]
            screen = classifier.classify(image)[0] or screen
        except Exception:
            # Screen classification is optional when resources are missing.
            pass
    height, width = image.shape[:2]
    if width > worker.FRAME_WIDTH:
        shape = (worker.FRAME_WIDTH, round(height * worker.FRAME_WIDTH / width))
        image = cv2.resize(image, shape, interpolation=cv2.INTER_AREA)
    ok, jpg = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 75])
    if not ok:
        raise ApiError(500, "tool.noFrame")
    # Do not offer the route editor an interactive picture taken during a
    # task transition, or a picture from a worker that has disconnected.
    now = app._known(device_id)
    if now.get("status") != "connected" or app._worker(device_id) is not w:
        raise ApiError(409, "error.device.notConnected", device_id)
    if (w._watched is not watched or (not active and
            (w._task is not None or (now.get("task") or {}).get("status") in agent_tools.ACTIVE))):
        return {"jpeg": None, "screen": "unknown", "fromTask": True}
    return {"jpeg": base64.b64encode(jpg).decode("ascii"),
            "screen": screen, "fromTask": active}


def _screenshot(self, device):
    """MCP screenshot, shared by local and stdio clients."""
    from witchalice_app import agent_tools as tools

    self._connected(device)

    def take():
        result = self.b.call("era.snapshot", {"id": device})
        return result if result.get("jpeg") else None

    # Only a task awaiting its first recognition frame needs a retry.
    result = self._until(take, tools.FRAME_WAIT, step=0.2)
    if not result:
        raise tools.AgentError("No current device picture", key="tool.noFrame")
    data = base64.b64decode(result["jpeg"], validate=True)
    size = tools.jpeg_size(data)
    screen = result.get("screen") or "unknown"
    note = {"device": device, "screen": screen,
            "screenText": tools.text("screen." + str(screen)) or "unknown",
            "image": size and {"width": size[0], "height": size[1]},
            "tapScale": size and round(tools.DESIGN[0] / size[0], 4)}
    if result.get("fromTask"):
        note["screenSeenBy"] = "the running task, last"
    return tools.Image(data, note)


def install(entry):
    """Apply once, before entry.main, without changing any saved settings."""
    from witchalice_app import agent_tools, worker
    from witchalice_app.devices_api import DevicesApi
    from witchalice_app.server import ApiError

    if getattr(entry.App, "_era_snapshots_only", False):
        return
    original_call = entry.App.call
    original_send = worker.Worker.send

    @wraps(original_call)
    def call(self, name, args):
        if name == "era.snapshot":
            return _snapshot(self, args)
        return original_call(self, name, args)

    def preview(self, id, on):
        self._known(id)
        if on:
            raise ApiError(409, "era.previewOff")

    @wraps(original_send)
    def send(self, kind, **args):
        if kind == "preview":
            if args.get("on"):
                raise ApiError(409, "era.previewOff")
            return None
        return original_send(self, kind, **args)

    # Neither the idle timer nor the independent task callback should read,
    # encode or announce a video frame. Keep recognition and saved captures.
    DevicesApi.preview = preview
    worker.Worker.send = send
    worker.Worker._capture = _ignore
    worker.Worker._task_shot = _ignore
    worker.Worker._publish = _ignore
    agent_tools.Tools.t_screenshot = _screenshot
    entry.App.call = call
    entry.App._era_snapshots_only = True
