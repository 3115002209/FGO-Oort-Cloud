"""Bounded, read-only MuMu recovery and local, account-scoped checkpoints.

Install last, before constructing an App. Never reopen the emulator, repeat a
worker, restore an unconfirmed transaction or start a job from a saved record.
"""
from __future__ import annotations

from contextvars import ContextVar
from dataclasses import replace
from datetime import datetime
from functools import wraps
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import threading
import uuid

from .run_facts import RunWindow

_LOCK = threading.RLock()
_CURRENT = ContextVar("era_recovery", default=None)
_FRUIT = ("gold", "silver", "blue", "copper")
_BUSY = ("running", "stopping", "preparing")
_STATES = ("running", "interrupted", "stopped", "failed", "done")
_MODES = ("single", "queue", "rotation")
_PHASES = ("unknown", "pending", "support", "battle", "settled", "care")
_CODE = {
    "running": "任务执行中",
    "done": "已完成任务",
    "stopped": "任务已取消",
    "interrupted": "未收到最终结果，请先核对游戏画面和实际场次",
    "rotation.next": "切换助战队伍",
    "device": "设备不可用",
    "device.lost": "设备连接中断",
    "network.lost": "游戏连接超时",
    "screen.unknown": "当前画面无法确认",
    "quest.closed": "关卡已关闭，已停止出击并保留退出弹窗。",
    "wait.timeout": "等待目标页面超时",
    "read.timeout": "MuMu 读取画面重试 3 次后仍失败",
    "entry.timeout": "入场间隔 10 秒补点 3 次仍未进入，已停止",
    "entry.alpha": "未能确认上次执行为目标柱的 120★★★ 追忆战 α，请核对关卡名称和推荐等级。",
    "entry.changed": "入场画面已变更或提交结果不明，请核对现场",
    "battle.timeout": "战斗未确认结束，禁止自动续关",
    "support.none": "未找到符合要求的助战",
    "party.stuck": "队伍核验失败，请检查从者、礼装与助战位置",
    "bond.care": "触发羁绊保护，请查看养成提示",
    "bond.full": "队内羁绊已满",
    "apple.none": "体力不足或没有符合设置的苹果",
    "apple.wrong": "未能确认苹果类型",
    "box.paused": "从者满仓，已按战后设置暂停。请腾出空间后再启动剩余场次。",
    "box.budget": "强化所需的种火或圣杯超过今日剩余额度，已暂停。",
    "box.enhanceTimeout": "从者强化入口补点三次后仍未进入，已暂停并保留现场。",
    "box": "仓库已满或养成操作未能确认",
    "lantern": "梦火操作未能确认",
    "prepare": "准备任务未完成",
    "internal": "引擎异常，需核对游戏画面",
    "other": "请查看任务报告，核对当前游戏画面",
}
_MAX = 8
_TRANSIENT = (.4, 1., 2.)
_ENTRY_WAIT = 10
_ENTRY_RETRIES = 3


def _hash(*parts):
    data = json.dumps(parts, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(data.encode()).hexdigest()


def _stamp():
    return datetime.now().isoformat(timespec="seconds")


def _scope(app):
    """Bind to the current account folder, server and imported user if known."""
    manager = app.accounts
    key = manager.active_id
    if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", key):
        raise ValueError("account")
    row = manager.get(key)
    server = row.get("server") or "CH"
    folder = Path(app.data_dir).absolute() / "accounts" / key
    if (folder.parents[1].name != "config" or folder.resolve(strict=True) != folder
            or Path(manager.account_dir(key)).resolve(strict=True) != folder
            or row.get("id", key) != key or manager.active_id != key):
        raise ValueError("folder")
    user = row.get("userId")
    verified = type(user) in (str, int) and str(user).isdecimal() and int(user) > 0
    owner = _hash("account", key, server, row.get("createdAt"), str(user) if verified else None)
    return folder, owner, server, verified


def _tag(scope, kind, value):
    return _hash(scope[1], kind, value)


def _team_version(app, scope, file):
    try:
        if not isinstance(file, str) or Path(file).name != file or not app.teams.get(file):
            return None
        path = Path(app.teams.folder).absolute() / file
        if path.resolve(strict=True) != path:
            return None
        return _tag(scope, "version", app.teams.read(file))
    except (OSError, KeyError, ValueError, TypeError):
        # An unsaved draft or externally changed file may still have a useful
        # run count. It must not be matched to a saved team for continuation.
        return None


def _same_plan(saved, actual):
    if not saved or actual.leftover_ap:
        return False
    # The native "start here" mode removes quest after validating the team.
    return replace(saved, quest=saved.quest if actual.quest else None, times=actual.times,
                   apples=actual.apples, teapot=actual.teapot, stormpod=actual.stormpod,
                   lanterns=actual.lanterns, bond_ignore=actual.bond_ignore) == actual


def _valid_inventory(value):
    # A diagnostic only. No slot estimate may authorize a material action.
    return (isinstance(value, dict) and set(value) == {"held", "limit"}
            and all(type(n) is int for n in value.values())
            and 100 <= value["limit"] <= value["held"] <= 9999)


def _inventory_frame(loop, frame):
    """Read only the numeric servant counter on the CH blocking dialog."""
    import numpy as np
    if (loop.team.server != "CH" or not isinstance(frame, np.ndarray)
            or frame.shape != (1080, 1920, 3) or frame.dtype != np.uint8
            or loop.classifier.classify(frame)[0] != "box.full"
            or not loop.templates.present(frame, "box.full.servants")):
        return None
    # The total is centred. Locate the white slash independently, so a
    # three-digit limit never truncates the held count or shifts a digit.
    import cv2 as cv
    region = frame[542:612, 776:1144]
    white = cv.inRange(region, (142, 142, 142), (255, 255, 255))
    marks = cv.connectedComponentsWithStats(white)[2][1:]
    slash = [(int(x) + 776, int(w)) for x, _, w, h, _ in marks
             if 922 <= x+776 <= 984 and 9 <= w <= 20 and 41 <= h <= 51]
    if len(slash) != 1:
        return None
    x, width = slash[0]
    held = loop.readers._number(frame, [x-150,545,x-2,615])
    limit = loop.readers._number(frame, [x+width,545,x+width+150,615])
    value = {"held":held, "limit":limit}
    return value if _valid_inventory(value) else None


def _note_inventory(session, first):
    """The task already stopped. An optional read must never change its outcome."""
    import numpy as np
    loop = session.loop
    raw = getattr(session, "raw", None)

    def binding():
        return (raw.index, raw.handle, raw.display, tuple(raw.size)) if raw is not None else None

    def current():
        loop.cancel.check()
        return (session.worker._era_record is session.record
                and session.worker.device is session.device and session.record.current()
                and getattr(session, "raw", None) is raw and binding() == expected)

    try:
        expected = binding()
        if not current():
            return
        value = _inventory_frame(loop, first)
        if value is None:
            return
        loop.clock.sleep(.15, loop.cancel)
        if not current():
            return
        # Optional OCR must not turn a pause into a device outage. Keep
        # the device binding check but skip _capture retries, which can
        # publish a different terminal reason while unwinding.
        token = _CURRENT.set(None)
        try:
            second = loop.device.screenshot()
        finally:
            _CURRENT.reset(token)
        if not current() or second is first or np.shares_memory(first, second) or _inventory_frame(loop, second) != value:
            return
        if current():
            session.record.inventory = value
    except Exception:
        # Preserve the original task failure even if optional OCR, account
        # binding or the underlying capture is no longer available.
        return


def _valid(row):
    fields = {"id", "team", "version", "status", "ended", "startedAt", "updatedAt", "runs",
              "times", "apples", "mode", "phase", "retries", "saved"}
    if not isinstance(row, dict):
        return False
    if "inventory" in row:
        if (row.get("ended") not in ("box", "box.paused", "box.budget") or not _valid_inventory(row["inventory"])):
            return False
        fields.add("inventory")
    if set(row) not in (fields, fields | {"oneTurn", "multiTurn"}):
        return False
    return (row["status"] in _STATES and row["ended"] in _CODE and row["mode"] in _MODES
            and row["phase"] in _PHASES and type(row["saved"]) is bool
            and re.fullmatch(r"[0-9a-f]{32}", row["id"])
            and re.fullmatch(r"[0-9a-f]{64}", row["team"])
            and (row["version"] is None or re.fullmatch(r"[0-9a-f]{64}", row["version"]))
            and all(datetime.fromisoformat(row[k]).isoformat(timespec="seconds") == row[k]
                    for k in ("startedAt", "updatedAt"))
            and isinstance(row["apples"], dict) and set(row["apples"]) == set(_FRUIT)
            and all(type(v) is int and v >= 0 for v in
                    (row["runs"], row["times"], row["retries"], *row["apples"].values()))
            and row["times"] <= 999
            and all(type(row.get(k,0)) is int and row.get(k,0)>=0 for k in ('oneTurn','multiTurn'))
            and row.get('oneTurn',0)+row.get('multiTurn',0)<=row['runs'])


def _load(path):
    if path.resolve() != path or path.is_symlink():
        raise ValueError("path")
    if not path.exists():
        return []
    if path.stat().st_size > 131072:
        raise ValueError("size")
    rows = json.loads(path.read_text("utf-8"))
    if not isinstance(rows, list) or len(rows) > _MAX or not all(_valid(row) for row in rows):
        raise ValueError("checkpoint")
    return rows


def _write(path, rows, check):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         prefix="era-run-", suffix=".tmp", delete=False) as stream:
            temporary = Path(stream.name)
            json.dump(rows, stream, separators=(",", ":"))
            stream.flush()
            os.fsync(stream.fileno())
        if check() and path.resolve() == path:
            os.replace(temporary, path)
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)


class _Record:
    """Track only known counters and reason codes, never free-form logs."""
    def __init__(self, worker, team, file):
        self.worker = worker
        self.app = app = worker.on_ended.__self__
        self.scope = _scope(app)
        device = worker.device_id
        if self.scope[2] != team.server or app.workers.get(device) is not worker:
            raise ValueError("worker")
        binding = getattr(app, "_lantern_team", {}).get(file)
        if binding and binding[1] != self.scope[0].name:
            raise ValueError("changed account")
        self.path = self.scope[0] / ("era-run-" + self.scope[1][:24] + "-" +
                                     _tag(self.scope, "device", device) + ".json")
        rotation = getattr(worker, "_era_rotation", None)
        self.retired = False
        mode = "rotation" if rotation else "queue" if device in app._queues else "single"
        times = rotation.options["times"] if rotation else team.times
        self.base_runs = rotation.runs if rotation else 0
        self.base_apples = dict.fromkeys(_FRUIT, 0)
        stamp = _stamp()
        self.row = dict(id=uuid.uuid4().hex, startedAt=stamp, updatedAt=stamp, mode=mode,
                        oneTurn=0, multiTurn=0,
                        status="running", ended="running", times=times, runs=self.base_runs,
                        apples=self.base_apples.copy(), phase="unknown", retries=0,
                        team=_tag(self.scope, "team", file), version=_team_version(app, self.scope, file),
                        saved=mode == "single" and _same_plan(app.teams.get(file), team))
        if rotation:
            # All segments share one ID, including relaunches of the same
            # file after a reserve swap. Give only one of them write access.
            with _LOCK:
                old = getattr(rotation, "_era_record", None)
                if old and old.scope == self.scope:
                    old.retired = True
                    self.row.update({k: old.row[k] for k in ("id", "startedAt", "retries","oneTurn","multiTurn")})
                    self.base_apples = old.row["apples"].copy()
                    self.row["apples"] = self.base_apples.copy()
                rotation._era_record = self
        self.screen = None
        self.reason = None
        self.persisted = None
        self.inventory = None
        self.handoff = False
        self.window = RunWindow()
        self.last_vector = None

    def observe(self, event, fields):
        self.window.observe(event, fields)

    def current(self):
        return (not self.retired and self.worker is self.app.workers.get(self.worker.device_id)
                and self.scope == _scope(self.app))

    def finish_handoff(self, status, ended):
        """The next worker never started. Do not replay the last segment's counters."""
        with _LOCK:
            if (self.row['ended']=='rotation.next' and self.worker._era_record is self
                    and getattr(self.worker, '_era_rotation', None) is None):
                self.row.update(status=status, ended=ended)
                self.publish()

    def publish(self, state=None, *, phase=None, retry=False, reason=None):
        # Bookkeeping must never turn a completed tap into a failed operation.
        try:
            with _LOCK:
                row = self.row
                if self.retired or (state and (row["status"] != "running" or row["ended"] == "rotation.next")):
                    return
                if state and (type(state.get("runs")) is not int
                              or state["runs"] + self.base_runs < row["runs"]):
                    return
                if retry:
                    row["retries"] += 1
                if reason:
                    self.reason = reason
                if phase:
                    row["phase"] = phase
                if state:
                    if state.get("swaps"):
                        # A changed party is no longer a saved, reusable single team.
                        row["saved"] = False
                    if self.screen != state.get("screen"):
                        self.screen = screen = state.get("screen") or ""
                        row["phase"] = ("support" if screen == "support.list" else
                                        "battle" if screen.startswith("battle.") else
                                        "settled" if screen == "run.again" and row["runs"] > self.base_runs else
                                        "care" if screen.startswith("box.") else "unknown")
                    total=state["runs"]+self.base_runs
                    if total>row["runs"]:
                        self.last_vector = None
                        if total == row["runs"] + 1 and self.window.results:
                            vector = self.window.vector(total)
                            if vector[1] == 2:
                                row["multiTurn"] += 1
                            elif vector[1] == 1:
                                row["oneTurn"] += 1
                            self.last_vector = vector
                        self.window = RunWindow()
                        # The native 'run' arrives on drops, before the next
                        # input. It confirms the count, not a safe resume page.
                        row["runs"] = total
                    # The engine reports cumulative counts *within* a worker.
                    # Empty or late snapshots cannot refund a confirmed apple.
                    apples = state.get("apples") or {}
                    row["apples"] = {kind: max(row["apples"][kind], n + apples.get(kind, 0))
                                     for kind, n in self.base_apples.items()}
                    if state["status"] not in _BUSY:
                        status = state["status"]
                        end = self.reason or state.get("ended") or "other"
                        if end == "rotation.next" and row["mode"] == "rotation" and status == "done":
                            status = "running"
                        if end not in _CODE:
                            end = end.split(".")[0] if end.startswith(("lantern.", "box.")) else "other"
                        row.update(status=status if status in _STATES else "interrupted", ended=end)
                        if end in ("box", "box.paused", "box.budget") and _valid_inventory(self.inventory):
                            row["inventory"] = dict(self.inventory)
                if row == self.persisted or not self.current() or not _valid(row):
                    return
                records = _load(self.path)
                # A late worker exit must not replace a newer task.
                if records and self.persisted and records[0]["id"] != row["id"]:
                    return
                row["updatedAt"] = _stamp()
                records = [row] + [r for r in records if r["id"] != row["id"]][:_MAX-1]
                _write(self.path, records, self.current)
                self.persisted = dict(row)
        except Exception:
            # No logs or exception details go to this file. The native worker
            # still publishes its own counters if local storage is unavailable.
            return


def _preparing_next(worker, live, task):
    rotation = getattr(worker, "_era_rotation", None)
    return (live.handoff or (rotation and getattr(rotation, "_era_record", None) is live
            and live.row["ended"] == "rotation.next" and task.get("status") == "preparing"))


def summary(app):
    """Read-only. A stale in-progress record can never authorize another run."""
    empty = dict(ready=False, records=[])
    try:
        scope = _scope(app)
        snapshot = app.store.snapshot()
        devices = {_tag(scope, "device", d["id"]): d for d in snapshot["devices"]}
        teams = {_tag(scope, "team", t["file"]): t["file"] for t in snapshot["teams"] if not t.get("error")}
        items, versions, ready = [], {}, True
        prefix = "era-run-" + scope[1][:24] + "-"
        for path in scope[0].glob(prefix + "*.json"):
            device = devices.get(path.stem.removeprefix(prefix), {})
            dev_id = device.get("id")
            worker = app.workers.get(dev_id)
            live = getattr(worker, "_era_record", None)
            task = getattr(worker, "_task", None)
            displayed = device.get("task") or {}
            busy = (displayed.get("status") in _BUSY or device.get("queue")
                    or dev_id in getattr(app, "_preparing", {}) or dev_id in app._queues
                    or getattr(worker, "_era_rotation", None))
            try:
                # On Windows an overlapping open can prevent os.replace.
                with _LOCK:
                    rows = _load(path)
            except (OSError, ValueError, KeyError, TypeError, OverflowError):
                ready = False
                continue
            for index, row in enumerate(rows):
                file = teams.get(row["team"])
                if file and file not in versions:
                    versions[file] = _team_version(app, scope, file)
                if file and (not row["version"] or row["version"] != versions[file]):
                    file = None
                status, ended = row["status"], row["ended"]
                same_live = live and live.scope == scope and live.row["id"] == row["id"]
                if status == "running" and not (same_live and (task and task[0].is_alive()
                                                 or _preparing_next(worker, live, displayed))):
                    status = ended = "interrupted"
                remaining = max(0, row["times"]-row["runs"]) if row["times"] else None
                # Failed preparation can replace the displayed task without
                # ever launching a worker or writing a newer checkpoint.
                matches = not displayed or (same_live and displayed.get("team")==file
                           and displayed.get("status")==status and displayed.get("ended")==ended
                           and displayed.get("runs")==row["runs"] and displayed.get("times")==row["times"])
                eligible = (index == 0 and remaining and scope[3] and file and row["saved"]
                            and row["mode"] == "single" and row["phase"] in ("support", "settled")
                            and status in ("failed", "stopped")
                            and ended in ("stopped", "support.none", "device.lost", "read.timeout", "wait.timeout")
                            and matches and device.get("status") == "connected" and not busy and not task)
                one,multi=row.get('oneTurn',0),row.get('multiTurn',0)
                items.append(dict(device=dev_id, team=file, status=status, ended=ended, reason=_CODE[ended],
                                  oneTurn=one,multiTurn=multi,unconfirmedTurns=row['runs']-one-multi,
                                  remaining=remaining, canResume=bool(eligible), **{k: row[k] for k in (
                                      "startedAt", "updatedAt", "runs", "times", "apples", "retries", "mode")}))
                if "inventory" in row:
                    items[-1]["inventory"] = dict(row["inventory"])
        if _scope(app) != scope:
            return empty
        return dict(ready=ready, records=sorted(items, key=lambda r: r["updatedAt"], reverse=True)[:32])
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError):
        return empty


class _Session:
    """One task thread. Do not alter an idle preview or another device."""
    def __init__(self, loop, worker, cls):
        self.loop, self.worker = loop, worker
        self.device = getattr(worker, "device", None)
        self.record = getattr(worker, "_era_record", None)
        self.sent = None
        self.guest_exits = 0
        self.guest_return = None
        self.outages = 0
        self.raw = None
        device = loop.device
        # _Watched -> RecordingDevice -> ScaledDevice -> MuMuDevice
        for _ in range(5):
            if isinstance(device, cls):
                self.raw = device
                break
            device = getattr(device, "device", None)

    def publish(self, **values):
        if self.record:
            self.record.publish(**values)

    def stop(self, code, reason):
        from witchalice.flows.quest import TaskError
        self.publish(reason=reason, phase="pending")
        raise TaskError(code, _CODE[reason]) from None

    def check(self):
        self.loop.cancel.check()
        try:
            current = (self.record and self.worker._era_record is self.record
                       and getattr(self.worker, "device", None) is self.device and self.record.current())
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            current = False
        if not current:
            self.stop("device.lost", "device.lost")


def _capture(session, raw, read):
    """Only reissue a failed screenshot on the same handle, size and display."""
    import numpy as np
    loop = session.loop
    def binding():
        return raw.index, raw.handle, raw.display, raw.size

    expected = binding()
    def checked():
        frame = read(raw)
        if binding() != expected:
            session.stop("device.lost", "device.lost")
        if (not isinstance(frame, np.ndarray) or frame.dtype != np.uint8
                or frame.shape != (expected[3][1], expected[3][0], 3)):
            session.stop("device.lost", "device.lost")
        return frame

    def recoverable(exc):
        # Do not retry resolution, account, permission or other device errors.
        return (isinstance(exc, (TimeoutError, ConnectionResetError, ConnectionAbortedError, BrokenPipeError))
                or type(exc) is ConnectionError and str(exc).startswith("MuMu screenshot failed"))

    try:
        return checked()
    except (ConnectionError, TimeoutError) as exc:
        if not recoverable(exc) or not session.record:
            raise
    session.outages += 1
    if hasattr(loop.device, "last"):
        loop.device.last = None
    for seconds in _TRANSIENT:
        session.check()
        loop.clock.sleep(seconds, loop.cancel)
        session.check()
        if binding() != expected:
            session.stop("device.lost", "device.lost")
        session.publish(retry=True)
        try:
            checked()
            # Do not let the first frame after a lost capture drive a tap.
            loop.clock.sleep(.12, loop.cancel)
            session.check()
            frame = checked()
            session.check()
            return frame
        except (ConnectionError, TimeoutError) as exc:
            if not recoverable(exc):
                raise
    session.stop("device.lost", "read.timeout")


def _sample(frame, point):
    import cv2 as cv
    from witchalice.flows.quest import TaskError
    x, y = map(int, point)
    if frame.shape[:2] != (1080, 1920) or not (0 <= x < 1920 and 0 <= y < 1080):
        raise TaskError("wait.timeout", _CODE["entry.changed"])
    # Small, in-memory patches only. Check the overall formation/list as well
    # as the row or button itself so a moving support list can't be retapped.
    return (cv.resize(frame, (120, 68), interpolation=cv.INTER_AREA),
            cv.resize(frame[max(0, y-52):y+52, max(0, x-160):x+160],
                      (80, 26), interpolation=cv.INTER_AREA))


def _unchanged(before, after):
    import cv2 as cv
    import numpy as np
    for a, b in zip(before, after):
        delta = cv.absdiff(a, b)
        if delta.mean() > 9 or np.count_nonzero(delta > 40) > .055 * delta.size:
            return False
    return True


def _alpha_quest(loop):
    team = getattr(loop, "team", None)
    if getattr(team, "server", None) != "CH":
        return None
    target = getattr(team, "quest", None)
    if target is None and getattr(loop, "pillar", False):
        # "Start here" drops the quest from the running team. Only a
        # bound rotation has an independently checked original target.
        from .rotation import current
        rotation = current(loop)
        if rotation:
            target = rotation.candidate.team.quest
    qid = getattr(target, "id", None)
    if getattr(target, "war", None) == 407 and type(qid) is int and qid in range(4000806, 4000849, 6):
        return qid
    return None


def _expired_guest(session, found, frame):
    """A server rejection invalidates the pick and every party/repeat approval."""
    from . import raid_support_gone as gone
    from .raid_closed import LOADING
    from .repeat import reset_party
    from .rotation import current
    from witchalice.flows.quest import TaskError

    loop = session.loop
    if session.guest_return is not None and _alpha_quest(loop) != session.guest_return:
        session.stop("wait.timeout", "entry.changed")
    if found == "support.list":
        session.guest_return = None
    if found == "battle.command":
        if session.guest_return is not None:
            session.stop("wait.timeout", "entry.changed")
        session.guest_exits = 0
    if found not in LOADING:
        return False
    point = gone.exit_point(frame)
    if point is None:
        return False
    # Do not interact with an expired support without a saved alpha target.
    target = _alpha_quest(loop)
    # QuestTarget is the runtime navigation object. Its saved numeric ID
    # belongs to team.quest. Hold both identities across the second capture.
    route = getattr(loop, "quest", None)
    if (not target or route is None or getattr(loop.team.quest, "id", None) != target
            or getattr(route, "id", target) != target
            or loop.bond_full or loop.to_feed or loop.to_swap or loop.ended_early):
        raise TaskError("support.none", "该支援角色不存在。未确认原关卡和出击状态，请手动核对。")
    session.check()
    loop.clock.sleep(.2, loop.cancel)
    fresh = loop.device.screenshot()
    session.check()
    import numpy as np
    if (not isinstance(fresh, np.ndarray) or np.shares_memory(fresh, frame)
            or loop.classifier.classify(fresh)[0] not in LOADING or gone.exit_point(fresh) != point):
        return True
    if session.guest_return is not None:
        # The same dialog may linger during the transition. Never tap twice.
        if loop.clock.now() - session.guest_at > 10:
            raise TaskError("support.none", "已退出一次失效助战提示，页面仍未变化。请核对游戏。")
        return True
    if session.guest_exits >= 3:
        raise TaskError("support.none", "连续三次重选后助战仍失效，已停止出击。")
    r = current(loop)
    if r:
        r.guard()
    session.check()
    if (_alpha_quest(loop) != target or loop.quest is not route
            or getattr(loop.team.quest, "id", None) != target
            or loop.bond_full or loop.to_feed or loop.to_swap or loop.ended_early):
        session.stop("wait.timeout", "entry.changed")
    session.guest_exits += 1
    session.guest_return = target
    session.guest_at = loop.clock.now()
    session.sent = None
    reset_party(loop)
    loop.search = loop.support_scroll = None
    loop.entering = None
    loop.reenter = loop.back_in = False
    loop.again = True
    if r:
        r.repeat_file = None
        r.rewind = False
        r.reset_search()
    loop.cancel.check()
    loop.device.tap(*point)
    loop.log("support.expired", attempt=session.guest_exits)
    return True


def _alpha_row(session, frame, qid, expected):
    from witchalice.flows.quest import LAST_TAP
    from .raid_alpha import matches
    loop = session.loop
    last = loop.templates.present(frame, "quest.last")
    if (_alpha_quest(loop) != qid or loop.templates.present(frame, "dialog.mark")
            or not matches(frame, last, qid)):
        session.stop("wait.timeout", "entry.alpha")
    point = (last[0]+LAST_TAP[0], last[1]+LAST_TAP[1])
    if expected is not None and tuple(expected) != point:
        session.stop("wait.timeout", "entry.alpha")
    return point


def _enter(session, point, source, *, alpha=None, fixed=False):
    """Initial input plus at most three verified navigation retries."""
    import numpy as np
    loop = session.loop
    proof = None
    if source == "support.list":
        from .support_speed import _PROOF, _Recheck
        proof = _PROOF.get()
        if proof is not None:
            if proof.loop is not loop or proof.point != point or not proof.second:
                session.stop("wait.timeout", "entry.changed")
            proof.permit()
    if session.sent == source:
        session.stop("wait.timeout", "entry.changed")
    session.check()
    previous = getattr(loop.device, "last", None)
    frame = loop.device.screenshot()
    if (loop.classifier.classify(frame)[0] != source or loop.templates.present(frame, "connecting")
            or source == "support.list" and loop.templates.present(frame, "dialog.mark")):
        session.stop("wait.timeout", "entry.changed")
    if proof is not None:
        proof.check(frame)
    if alpha is not None:
        # The alternate fixed button is not tied to a row. Resolve it to
        # the same native last-quest point, never to an arbitrary entry.
        point = _alpha_row(session, frame, alpha, None if fixed else point)
        initial = frame
        seen = session.outages
        loop.clock.sleep(.15, loop.cancel)
        session.check()
        frame = loop.device.screenshot()
        if (loop.classifier.classify(frame)[0] != source or loop.templates.present(frame, "connecting")
                or session.outages != seen or np.shares_memory(initial, frame)
                or not _unchanged(_sample(initial, point), _sample(frame, point))):
            session.stop("wait.timeout", "entry.changed")
        _alpha_row(session, frame, alpha, point)
    before = _sample(frame, point)
    if isinstance(previous, np.ndarray) and not _unchanged(_sample(previous, point), before):
        session.stop("wait.timeout", "entry.changed")
    session.sent = source
    session.publish(phase="pending")
    observed = session.outages
    first = proof.entry_retries if proof is not None else 0
    for attempt in range(first,_ENTRY_RETRIES+1):
        session.check()
        if attempt:
            session.publish(retry=True)
        loop.device.tap(*point)
        end = loop.clock.now() + _ENTRY_WAIT
        connecting = False
        while True:
            loop.cancel.check()
            frame = loop.device.screenshot()
            if loop.classifier.classify(frame)[0] != source:
                return
            connecting = connecting or bool(loop.templates.present(frame, "connecting"))
            remaining = end - loop.clock.now()
            if remaining <= 1e-6:
                break
            loop.clock.sleep(min(.2, remaining), loop.cancel)
        if connecting or session.outages != observed:
            session.stop("wait.timeout", "entry.changed")
        if attempt == _ENTRY_RETRIES:
            session.stop("wait.timeout", "entry.timeout")
        # Two fresh, stable readings before a retry. Never replay a lagging
        # click across connecting, loading or a changed support selection.
        retry_first = frame
        for i in range(2):
            if i:
                loop.clock.sleep(.15, loop.cancel)
                frame = loop.device.screenshot()
                if loop.classifier.classify(frame)[0] != source:
                    return
            if (session.outages != observed or loop.templates.present(frame, "connecting")
                    or not _unchanged(before, _sample(frame, point))):
                session.stop("wait.timeout", "entry.changed")
            if alpha is not None:
                if i and np.shares_memory(retry_first, frame):
                    session.stop("wait.timeout", "entry.changed")
                _alpha_row(session, frame, alpha, point)
        if source == "support.list":
            # A thumbnail comparison is not enough to establish identity.
            # Return control to the matcher instead of reusing a coordinate.
            if proof is None:
                session.stop("wait.timeout", "entry.changed")
            proof.check(frame)
            session.check()
            session.sent = None
            raise _Recheck()


def _waiting(app, device):
    worker = getattr(app, "workers", {}).get(device)
    record = getattr(worker, "_era_record", None)
    rotation = getattr(worker, "_era_rotation", None)
    if (isinstance(record, _Record) and getattr(rotation, "_era_record", None) is record
            and record.row["ended"] == "rotation.next"):
        return record


def _watch_handoffs(api):
    """A support miss or a reserve swap can end *between* native workers.

    Rotation updates the store directly on a synchronous launch failure or
    stop. Asynchronous preparation failures go through the queue callbacks.
    None of those paths sends the old worker another _push_task.
    """
    ended = api._task_ended

    @wraps(ended)
    def finish(app, record):
        pending = _waiting(app, record["device"]) if record.get("ended") == "rotation.next" else None
        if not pending:
            return ended(app, record)
        pending.handoff = True
        try:
            value = ended(app, record)
            task = (app.store.device(record["device"]) or {}).get("task") or {}
            if (task.get("status"), task.get("ended")) in (("stopped", "stopped"), ("failed", "prepare")):
                pending.finish_handoff(task["status"], task["ended"])
            return value
        finally:
            pending.handoff = False

    def wrap_prepare(original, status, reason):
        @wraps(original)
        def prepare(app, id):
            record = _waiting(app, id)
            value = original(app, id)
            if record:
                record.finish_handoff(status, reason)
            return value
        return prepare

    api._task_ended = finish
    api._queue_failed = wrap_prepare(api._queue_failed, "failed", "prepare")
    api._queue_end = wrap_prepare(api._queue_end, "stopped", "stopped")


def install(root):
    """Install once. The active App owns its own config, including test roots."""
    from platforms.windows.mumu import MuMuDevice
    from witchalice.flows.quest import QuestLoop, TaskError
    from witchalice_app.tasks_api import TasksApi
    from witchalice_app.worker import Worker
    if getattr(Worker, "_era_recovery_installed", False):
        return
    start, push, capture = Worker._start_task, Worker._push_task, MuMuDevice.screenshot
    task_event = Worker._task_event
    run, leave, handle = QuestLoop.run, QuestLoop._leave_point, QuestLoop._handle

    @wraps(start)
    def launch(worker, team, file, *args, **kw):
        if worker._task is None:
            worker._era_raid_notified = False
            worker._era_record = None
            try:
                worker._era_record = _Record(worker, team, file)
            except Exception:
                # Missing account or team metadata cannot become a recovery
                # authorization. The original task can still run normally.
                pass
        return start(worker, team, file, *args, **kw)

    @wraps(push)
    def update(worker):
        record = getattr(worker, "_era_record", None)
        state = None
        if worker._task_state:
            with worker._task_lock:
                state = dict(worker._task_state)
            if record:
                record.publish(state)
        result = push(worker)
        if state and state.get("status") in ("failed", "stopped", "done"):
            from Launcher import raid_window
            raid_window.notify(worker, state)
        return result

    @wraps(task_event)
    def observe(worker,event,**fields):
        record=getattr(worker,'_era_record',None)
        if isinstance(record,_Record) and event in ('screen','battle','support','bond'):
            try:
                record.observe(event,fields)
            except (ValueError,TypeError,AttributeError):
                record.window = RunWindow()
                record.window.unclear = True
        return task_event(worker,event,**fields)

    @wraps(run)
    def guarded(loop):
        worker = getattr(loop.log, "__self__", None)
        if not isinstance(worker, Worker):
            return run(loop)
        session = _Session(loop, worker, MuMuDevice)
        token = _CURRENT.set(session)
        try:
            return run(loop)
        finally:
            _CURRENT.reset(token)

    @wraps(capture)
    def screenshot(raw):
        session = _CURRENT.get()
        if not session or session.raw is not raw:
            return capture(raw)
        return _capture(session, raw, capture)

    @wraps(handle)
    def entered(loop, found, screen, first, scrolled):
        session = _CURRENT.get()
        if (session and session.loop is loop and session.sent and found != session.sent
                and found not in ("loading", "support.loading", "unknown")):
            session.sent = None
        try:
            if (session and session.loop is loop and session.record and getattr(loop, "pillar", False)
                    and loop.team.server == "CH" and _expired_guest(session, found, screen)):
                return None
            return handle(loop, found, screen, first, scrolled)
        except TaskError as exc:
            if (session and session.loop is loop and session.record and found == "box.full"
                    and exc.code in ("box.paused", "box.full", "box.budget")):
                _note_inventory(session, screen)
            raise

    @wraps(leave)
    def transition(loop, point, screen_id, what, every=10):
        session = _CURRENT.get()
        navigation = ((screen_id, what) in {("party", "party.start"), ("quest.list", "上次执行"),
                                             ("quest.list", "quest.list.last")}
                      or screen_id == "support.list" and (what == "support.first" or what.startswith("the support ")))
        once = what in {"apple.confirm", "quest.start", "run.again.yes", "party.edit.decide"}
        if navigation and screen_id == "quest.list":
            alpha = _alpha_quest(loop)
            if alpha is not None:
                if not session or session.loop is not loop or not session.record:
                    raise TaskError("wait.timeout", _CODE["entry.alpha"])
                return _enter(session, point, screen_id, alpha=alpha, fixed=what=="quest.list.last")
        if session and session.loop is loop and (navigation or once):
            if navigation and session.record:
                return _enter(session, point, screen_id)
            if session.sent == screen_id:
                session.stop("wait.timeout", "entry.changed")
            if session.record:
                session.check()
                session.publish(phase="pending")
            session.sent = screen_id
            # Native 0.5.3 computes attempts as round(30 / every). Preserve
            # its original verified confirmation frame and make one input.
            every = 30
        return leave(loop, point, screen_id, what, every)

    Worker._start_task, Worker._push_task = launch, update
    Worker._task_event=observe
    _watch_handoffs(TasksApi)
    MuMuDevice.screenshot = screenshot
    QuestLoop.run, QuestLoop._leave_point, QuestLoop._handle = guarded, transition, entered
    Worker._era_recovery_installed = True
