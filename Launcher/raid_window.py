"""Restore Oort's own main window exactly once when a CH pillar closes."""
from __future__ import annotations

import threading

_lock = threading.Lock()
_main = None
_pending = False


def bind(bridge, view):
    """Called only for the desktop main view, never the floating widget."""
    global _main
    with _lock:
        _main = (bridge, view)


def _restore(bridge, view):
    # Use the same native path as the tray's Open command. It also detaches
    # the hidden-window listener before making the main form visible.
    try:
        background = getattr(bridge, "_background", None)
        if background is not None:
            background.back()
            return
    except Exception:
        pass
    try:
        view.show()
        view.restore()
    except Exception:
        # Closing the app in parallel must not change the end of a run.
        pass


def _closed(state):
    error = state.get("error")
    return state.get("status") in ("failed", "stopped", "done") and (
        state.get("ended") == "quest.closed" or isinstance(error, dict) and (
            error.get("key") == "task.error.quest.closed" or error.get("code") == "quest.closed"))


def notify(worker, state):
    """Do not wait for a WebView or hold the task lock during window calls."""
    if not _closed(state):
        return
    with _lock:
        if _main is None or getattr(worker, "_era_raid_notified", False):
            return
        target = _main
        worker._era_raid_notified = True
    try:
        threading.Thread(target=_restore, args=target, name="OortRaidClosed", daemon=True).start()
    except RuntimeError:
        pass


def arm_startup():
    """Only a local runner starting the desktop after a verified closure uses this."""
    global _pending
    with _lock:
        _pending = True


def consume():
    global _pending
    with _lock:
        pending, _pending = _pending, False
    return {"pending": pending}
