"""A measured support-list drag for the local MuMu Windows adapter only."""
from time import sleep

STEP = 420
LIMIT = 427
DRAG_TIME = 12 * .018 + 10 * .020


def driver(scaled):
    """Keep connection, display selection and coordinate scaling in the engine."""
    raw = getattr(scaled, "device", None)
    if (getattr(raw, "kind", None) != "mumu" or type(raw).__name__ != "MuMuDevice"
            or not callable(getattr(scaled, "_to_device", None))
            or not callable(getattr(raw, "_point", None))
            or not callable(getattr(getattr(raw, "api", None), "touch_down", None))
            or not callable(getattr(raw.api, "touch_up", None))
            or not hasattr(raw, "handle") or not hasattr(raw, "display")):
        return None
    return raw


def drag(scaled, raw, pixels, cancel):
    """Slow down before release so the list cannot coast past a full row."""
    if not 180 <= pixels <= LIMIT:
        raise ValueError("Support drag outside calibrated range")
    x, start = scaled._to_device((960, 969))
    _, end = scaled._to_device((960, 969-pixels))
    api, handle, display = raw.api, raw.handle, raw.display
    points = [(round(start + (end-start)*i/11), .018) for i in range(12)]
    # Ease back four physical pixels before lifting. A quick release alone
    # led to a long inertial scroll, which the engine had to undo.
    points.extend((end+i//2, .020) for i in range(10))
    cancel.check()
    try:
        for y, pause in points:
            api.touch_down(handle, display, *raw._point(x, y))
            sleep(pause)
    finally:
        api.touch_up(handle, display)
    cancel.check()


def setup(loop, private_method):
    """Bind only to a measured device. Leave all other gestures untouched."""
    from witchalice_app.worker import RecordingDevice, ScaledDevice, _Watched
    watched = loop.device
    wrapped = getattr(watched, "device", None)
    recording = type(wrapped) is RecordingDevice
    if recording:
        # The desktop worker records a design-coordinate event before
        # delegating to ScaledDevice. Accept only this exact adapter chain.
        if type(watched) is not _Watched or type(wrapped.device) is not ScaledDevice:
            return False
        recorder = wrapped.recorder
        if not callable(getattr(recorder, "swipe", None)):
            return False
        scaled = wrapped.device
    else:
        scaled = wrapped
    raw = driver(scaled)
    if raw is None:
        return False
    normal = loop._support_swipe
    def current():
        return (loop.device is watched and watched.device is wrapped
                and (not recording or (wrapped.device is scaled and wrapped.recorder is recorder))
                and driver(scaled) is raw)
    def ready():
        return current() and not getattr(getattr(loop, "_era_support_speed", None), "slow", False)
    def swipe(length):
        if recording and not current():
            from witchalice.flows.quest import TaskError
            raise TaskError('support.none', '助战滑动设备已变化，已停止。')
        if not 180 <= length <= LIMIT or not ready():
            return normal(length)
        if recording:
            loop.cancel.check()
            recorder.swipe((960,969),(960,969-length),DRAG_TIME)
            loop.cancel.check()
            if not current():
                from witchalice.flows.quest import TaskError
                raise TaskError('support.none', '助战滑动设备已变化，已停止。')
        loop._era_measured_moves+=1
        return drag(scaled, raw, length, loop.cancel)
    loop._era_measured_moves=0
    loop._era_measured_drag = lambda scroller: (scroller.swipe is swipe and ready())
    loop._support_swipe = swipe
    loop._support_scroller = private_method(
        loop, "_support_scroller", SUPPORT_STEP=STEP, SUPPORT_SAFE=480, SUPPORT_DRAG=(90, LIMIT))
    return True
