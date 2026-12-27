"""CH formation rehearsal. No task submission, battle loop, navigation or commit.

The CH editor's Decide (1752,1005) overlaps Start (1750,1005). A trial ends
before either one. Every input is checked on a new frame on the device worker.
"""
from __future__ import annotations

from functools import wraps
import re
import threading
import time

from witchalice.flows import party
from witchalice.flows.quest import QuestLoop, GRAND_PARTY
from witchalice.waiting import CLOCK, Cancel, Cancelled
from witchalice_app.api_error import ApiError
from witchalice_app.devices_api import DevicesApi
from witchalice_app.tasks_api import TasksApi

from .rotation import BUSY, context
from .rotation_party import _check_templates


_LOCK = threading.RLock()
_ACTIVE = None
_CLOSED = {}
_BUSY = "设备、账号或任务状态已改变，请回到空闲设备的队伍确认页。"
_STOP = "画面或操作目标无法核实，已停止试编队。"
_MARK = "试编队只能使用专用入口，不可用于实战或队列。"


class Stop(Exception):
    pass


def require(ok, message=_STOP):
    if not ok:
        raise Stop(message)


class _Request:
    def __init__(self, key):
        self.key = key
        self.cancel = Cancel()
        self.touch = threading.RLock()
        self.deadline = time.monotonic() + 180
        self.changed = False
        self.phase = ""

    def describe(self, message):
        # No parser exception, file path, account or servant name is returned.
        return f"{self.phase}。{message}" if self.phase else message


def _busy(app, ident):
    with _LOCK:
        return _ACTIVE is not None and _ACTIVE.key[:2] == (id(app), ident)


def install():
    """Never let an inline rehearsal become a real sortie, including via a queue."""
    if getattr(TasksApi, "_era_trial", False):
        return
    asked, idle, look = TasksApi._asked_team, DevicesApi._idle, DevicesApi.look

    @wraps(asked)
    def checked(app, file, data=None):
        if isinstance(data, dict) and "eraTrial" in data:
            raise ApiError(400, "error.task.team", _MARK)
        team = asked(app, file, data)
        # The native parser retains unrecognized keys in Team.extra when
        # the caller saved the temporary data and launched by filename.
        if "eraTrial" in (getattr(team, "extra", None) or {}):
            raise ApiError(400, "error.task.team", _MARK)
        return team

    @wraps(idle)
    def available(app, device):
        if _busy(app, device.get("id")):
            raise ApiError(409, "era.busy")
        return idle(app, device)

    @wraps(look)
    def exclusive(app, id, read, keep=False):
        with _LOCK:
            if _busy(app, id) and getattr(read, "_trial_request", None) is not _ACTIVE:
                raise ApiError(409, "era.busy")
        return look(app, id, read, keep=keep)

    TasksApi._asked_team = checked
    DevicesApi._idle, DevicesApi.look = available, exclusive
    TasksApi._era_trial = True


class _Device:
    """Worker look callbacks are single-use. An expired callback cannot send a tap."""
    def __init__(self, app, args, request):
        self.app, self.id, self.request = app, args["id"], request
        self.worker = app.workers.get(self.id)
        require(self.worker and self.worker.device is not None, _BUSY)
        self.raw = self.worker.device
        self.manager = app.accounts
        self.scope = context(app, self.id)
        require(self.scope[1] == "CH", "试编队目前只支持国服。")
        self.file = args["team"]
        require(app.teams.get(self.file), "请选择已保存的队伍。")
        self.stamp = app.teams.stamp(self.file)
        require(self.stamp is not None, "保存的队伍已失效。")
        self.started = ((app.store.device(self.id) or {}).get("task") or {}).get("started")
        self.armed = self.slot = self.ce = None
        self.selected = False
        self.guard()

    def guard(self):
        self.request.cancel.check()
        require(time.monotonic() < self.request.deadline, "试编队超时，已停止操作。")
        info = self.app.store.device(self.id) or {}
        task = info.get("task") or {}
        w = self.worker
        require(self.app.workers.get(self.id) is w and w.device is self.raw
                and self.manager is self.app.accounts and context(self.app, self.id) == self.scope
                and self.app.teams.stamp(self.file) == self.stamp
                and info.get("status") == "connected" and not info.get("busy")
                and not info.get("route") and not info.get("queue")
                and task.get("started") == self.started and task.get("status") not in BUSY
                and task.get("ended") != "rotation.next"
                and (info.get("entering") or {}).get("status") != "running"
                and (self.app.store.snapshot().get("acquisition") or {}).get("status") != "running"
                and self.id not in self.app._preparing and self.id not in self.app._queues
                and w._task is None and w._watched is None and w._route is None
                and not getattr(w, "_preparing", False) and not getattr(w, "_era_rotation", None), _BUSY)

    def _read(self, gesture=None):
        self.guard()
        expires = time.monotonic() + 10
        claimed = False

        def once(frame):
            nonlocal claimed
            with self.request.touch:
                try:
                    require(not claimed and time.monotonic() < expires)
                    claimed = True
                    self.guard()
                    require(frame.shape == (1080, 1920, 3))
                    if gesture:
                        self._allow(frame, *gesture)
                        self.guard()
                        require(time.monotonic() < expires)
                        self.request.changed = True
                        if len(gesture) == 1:
                            self.raw.tap(*gesture[0])
                        else:
                            self.raw.swipe(*gesture)
                    return frame
                except (Stop, Cancelled) as error:
                    return error
                except Exception:
                    return Stop(_STOP)

        once._trial_request = self.request
        result = self.app.look(self.id, once, keep=True)
        if isinstance(result, Exception):
            raise result
        require(claimed and result is not None)
        return result

    def screenshot(self):
        return self._read()

    def tap(self, x, y):
        self._read(((x, y),))

    def swipe(self, start, end, duration):
        self._read((tuple(start), tuple(end), duration))

    def target(self, n, ce=False, action="选择"):
        require(type(n) is int and 1 <= n <= 6 and n != self.view.team.support_place)
        self.slot, self.ce = n, ce
        self.request.phase = f"正在{action}第 {n} 位{'礼装' if ce else '从者'}"

    def _allow(self, frame, point, end=None, duration=None):
        view = self.view
        layout = view.layout
        # Hard spatial boundary independent of screen classification. In
        # particular never tap party.edit.decide, even on a genuine edit page.
        for x, y in (point,) if end is None else (point, end):
            require(0 <= x < 1920 and 0 <= y < 1080 and not (x >= 1630 and y >= 935),
                    "已拦截出击区域的操作，请手动核对编成。")
        page = view.classifier.classify(frame)[0]
        require(page in (*party.PARTY, "party.servants", "party.ces", "unknown"))
        for overlay, reason in (("party.ce.change", "礼装已被其他位置使用，未确认转移。"),
                                ("party.cost.title", "队伍 COST 超出上限，未确认编成。"),
                                ("party.short", "前排人数不足，未确认编成。"),
                                ("party.cancel.title", "出现取消编成提示，请自行确认。")):
            require(not view.templates.present(frame, overlay), reason)
        def at(*names):
            return any(point == layout.rect(name).center for name in names)
        if view.templates.present(frame, "filter.title"):
            require(self.slot is not None and (
                (end is not None and (point, end) == party.FILTER_DRAG[:2])
                or (end is None and at(*(n for n in layout.buttons if n.startswith("filter."))))))
            return
        if view.templates.present(frame, "party.ce.kind"):
            require(self.ce and end is None and at(*party.KIND_SLOTS, "party.ce.kind.cancel",
                                                    "party.ce.kind.decide"))
            return
        if page in party.PARTY:
            view.party(frame)
            require(party.figure_shown(frame, layout, view.team.support_place,
                                       view.support.figures) >= party.FIGURE_THRESHOLD,
                    f"第 {view.team.support_place} 位助战立绘未通过复核。")
            if end is not None:
                require(page == "party.edit")
                places = {layout.rect(f"party.place.{i}").center: i for i in range(1, 7)
                          if i != view.team.support_place}
                src, dst = places.get(point), places.get(end)
                require(src and dst and src != dst)
                target = view._rotation_formation[dst-1]
                require(party.figure_shown(frame, layout, src, target.figures) >= party.FIGURE_SURE)
                return
            if page == "party" and at("party.edit.open"):
                return
            require(self.slot and self.slot != view.team.support_place
                    and at(f"party.{'ce' if self.ce else 'place'}.{self.slot}"))
            if self.ce:
                target = view._rotation_formation[self.slot-1]
                require(party.figure_shown(frame, layout, self.slot, target.figures) >= party.FIGURE_THRESHOLD,
                        f"第 {self.slot} 位从者尚未匹配，未修改礼装。")
            return
        require(self.slot and page == ("party.ces" if self.ce else "party.servants"))
        if end is not None:
            require(point[0] == end[0] and 0 < duration <= 2)
            return
        if self.armed:
            chosen, check = self.armed
            self.armed = None
            require(point == chosen and check(frame), "候选与最新画面不一致，未选择。")
            self.selected = True
            return
        if self.ce and self.selected and at("party.ce.decide"):
            self.selected = False
            return
        require(at("nav.back", "party.list.size", "party.ce.filter") or
                (self.ce and at("party.ce.all")))


def _ce_art(frame, point, faces):
    """Confirm two unobscured parts of the same CE on the CH small grid.

    The level, lock and gold stars on a max-limit-broken CE overlap the
    generic crop. Use both upper art and lower left at its exact centre.
    Do not rescue an equipped, cropped, flat or dimmed card.
    """
    import cv2
    import numpy as np
    x, y = point
    half = party.FACE // 2
    if frame.shape[:2] != (1080, 1920) or half != 89 or y - half < party.CE_AREA[1]:
        return False
    tile = frame[y-half:y+half, x-half:x+half, :3]
    if tile.shape != (178, 178, 3):
        return False

    def same(a, b):
        return (float(np.std(b, axis=(0, 1)).mean()) >= 14
                and float(cv2.absdiff(a, b).mean()) <= 10
                and cv2.matchTemplate(a, b, cv2.TM_CCOEFF_NORMED)[0, 0] >= .965)

    for face in faces:
        ref = cv2.resize(face[:, :, :3], (178, 178))
        if same(tile[34:89, 29:151], ref[34:89, 29:151]) and same(tile[89:144, 28:82], ref[89:144, 28:82]):
            return True
    return False


class _Editor(party.PartyEditor):
    """Use native list search but require an independent, fresh target match."""
    _oort_read_only_grands = True

    def _decide(self, bare):
        # Only called after PartyEditor has checked every slot. Never save.
        return None

    def _move_support(self, *args):
        raise Stop("当前助战位置不符，请手动确认。")

    def _move_servant(self, k, n, place):
        self.device.target(n, action="调整")
        return super()._move_servant(k, n, place)

    def _take_off(self, *args, **kwargs):
        raise Stop("需要卸下已有礼装，已停止试编队。")

    def _moved(self, *args, **kwargs):
        raise Stop("礼装已被其他位置使用，未确认转移。")

    def _choose(self, n, part, place, *args, **kwargs):
        self.device.target(n, part == "ce")
        self.device.armed, self.device.selected = None, False
        self.here = False
        return super()._choose(n, part, place, *args, **kwargs)

    def _open_ces(self, n, *args, **kwargs):
        self.device.target(n, True)
        return super()._open_ces(n, *args, **kwargs)

    def _open_kind(self, n):
        self.device.target(n, True, "检查")
        return super()._open_kind(n)

    def _grand_due(self, n, place, again):
        if n in self.device.view.confirmed_grands:
            # Already checked on the confirmation page. No selection dialog
            # for slots which the editor cannot show on the party card.
            return []
        return super()._grand_due(n, place, again)

    def _filter(self, wanted, screen_id="party.ces"):
        self.device.target(self.device.slot, screen_id == "party.ces", "筛选")
        return super()._filter(wanted, screen_id)

    def _back(self, screen_id):
        require(getattr(self, "here", False), "未能核实目标，已停在选择页。")
        return super()._back(screen_id)

    def _search(self, screen_id, pictures, crop, area, here_threshold=party.HERE_THRESHOLD, worn=False):
        self.device.target(self.device.slot, screen_id == "party.ces", "查找")
        self.device.armed = None
        found = super()._search(screen_id, pictures, crop, area, here_threshold, worn=False)
        self.here = bool(found and found[1])
        if found and not self.here:
            point, _, score = found
            faces, cut = pictures
            ce = screen_id == "party.ces"
            art = ce and .78 <= score < party.SURE and _ce_art(self.shot, point, faces)
            require(score >= party.SURE or art, "候选识别置信度不足，未选择。")
            floor = .78 if art else party.SURE

            def matches(frame):
                second = party.find_face(frame, cut, crop, area, self.templates,
                                         floor, party.CE_CONFIRM if ce else None, faces, here_threshold)
                return (second and not second[1] and second[0] == point and second[2] >= floor
                        and (not art or _ce_art(frame, point, faces)))

            self.device.armed = point, matches
        return found


class _View:
    # These two native methods only read screenshots. Never instantiate a
    # QuestLoop: its constructor can invoke account-specific post-battle hooks.
    _support_wrong = QuestLoop._support_wrong
    _grand_ces_seen = QuestLoop._grand_ces_seen
    log = staticmethod(lambda *args, **kwargs: None)

    def __init__(self, device, data):
        device.view = self
        self.device, self.cancel, self.clock = device, device.request.cancel, CLOCK
        self.confirmed_grands = set()
        self.support_checked = False
        app = device.app
        device.request.phase = "正在核对队伍配置"
        team = self.team = app._asked_team(device.file, data)
        s, slot = team.support, team.support_place
        require(team.server == "CH" and s and s.servant and not s.first and not s.ce_only
                and len(team.servants) == 6 and type(slot) is int and 1 <= slot <= 6
                and team.servants[slot-1] in (s.servant, None)
                and all(name for i, name in enumerate(team.servants, 1) if i != slot),
                "请指定助战及其位置，并填齐五个自有从者。")
        self.layout, self.classifier, self.readers = app._resources_for("CH")
        self.templates = self.classifier.templates
        device.request.phase = f"正在准备第 {slot} 位助战核验"
        self.support = app.teams.pick(team, None, self.readers.spec["support"])
        device.request.phase = "正在准备自有从者及礼装立绘"
        self._rotation_formation = app._formation(team)
        _check_templates(self)
        device.request.phase = ""

    def party(self, frame):
        page = self.classifier.classify(frame)[0]
        require(page in party.PARTY, "请先进入目标关卡的队伍确认页。")
        if page == "party":
            number = self.readers.party(frame)
            want = self.team.party
            require((want == GRAND_PARTY and not number)
                    or (type(number) is int and 1 <= number <= 15
                        and (want is None or want == number)),
                    "当前编队编号与目标不符，未切换编队。")
            require(getattr(self, "number", number) == number, "当前编队已变更。")
            self.number = number
        require(party.support_place(frame, self.templates, self.layout) == self.team.support_place,
                "助战位置不符，未移动助战。")
        return page

    def _visible_ce(self, frame, slot, faces):
        if faces:
            box = self.layout.rect(f"party.ce.{slot}").scaled(1)
            require(party.strip_shown(frame, [party.strip_picture(face) for face in faces], box),
                    f"第 {slot} 位可见的普通礼装未通过复核。")

    def verify_support(self, frame, *, editing=False):
        if editing:
            slot = self.team.support_place
            require(self.support_checked, "尚未在队伍确认页完整核对助战。")
            require(party.support_place(frame, self.templates, self.layout) == slot
                    and party.figure_shown(frame, self.layout, slot, self.support.figures)
                    >= party.FIGURE_THRESHOLD, f"第 {slot} 位助战立绘或位置未通过复核。")
            self._visible_ce(frame, slot, self.support.party_ces)
            grand = self.team.support.grand
            # Teams.pick omits empty groups: index zero can be the bond CE
            # when no normal CE was requested. Never treat it as visible.
            if grand and grand.normal:
                self._visible_ce(frame, slot, self.support.party_grand[0])
            return
        wrong, slot = self._support_wrong(frame)
        label = {"ce": "礼装", "servant": "立绘"}.get(wrong, "位置")
        require(not wrong and slot == self.team.support_place,
                f"第 {self.team.support_place} 位助战{label}未能核实，未重新选择。")
        self.support_checked = True

    def _check_owned(self, shot, *, before=False, editing=False):
        for i, place in enumerate(self._rotation_formation, 1):
            if i == self.team.support_place:
                continue
            hidden = any(place.grand_slots[1:])
            if before and not hidden:
                continue
            require(party.figure_shown(shot, self.layout, i, place.figures) >= party.FIGURE_THRESHOLD,
                    f"第 {i} 位冠位从者不符，无法预先核实隐藏礼装。" if before else
                    f"第 {i} 位从者未通过复核，已停止。")
            names = self.team.grand_ces[i-1] if i <= len(self.team.grand_ces) else ()
            visible = place.grand_slots[0] if place.grand_slots else ()
            groups = [g for g in place.grand_slots if g]
            if place.ce and place.ce not in (names or ()):
                groups.append(place.ce_strips)
                visible = visible or place.ce_strips
            if editing:
                require(not hidden or i in self.confirmed_grands, f"第 {i} 位冠位礼装缺少确认页核验。")
                self._visible_ce(shot, i, visible)
            elif groups:
                require(self._grand_ces_seen(shot, i, groups), f"第 {i} 位礼装未通过复核，已停止。")
                if before:
                    self.confirmed_grands.add(i)

    def run(self):
        shot = self.device.screenshot()
        require(self.party(shot) == "party", "请先进入队伍确认页，不可从编制页直接开始。")
        self.verify_support(shot)
        self._check_owned(shot, before=True)
        editor = _Editor(self.device, self.layout, self.classifier, self._rotation_formation,
                         self.cancel, self.clock, self.log, support_place=self.team.support_place,
                         grand=self.team.party == GRAND_PARTY)
        self.device.request.phase = "正在核对编成位置"
        editor.run()
        self.device.request.phase = ""
        shot = self.device.screenshot()
        page = self.party(shot)
        self.verify_support(shot, editing=page == "party.edit")
        self._check_owned(shot, editing=page == "party.edit")
        self.device.guard()
        return page == "party.edit"


def dispatch(app, name, args, root):
    """One foreground preview, one idempotent cancellation. Never schedule a task."""
    global _ACTIVE
    cancel = name == "era.party.cancel"
    def reply(state, detail, changed=False, decision=False):
        return dict(state=state, detail=detail, changed=changed, needsDecision=decision, needsRecheck=decision)

    if (name not in ("era.party.preview", "era.party.cancel") or not isinstance(args, dict)
            or set(args) != ({"id", "requestId"} if cancel else {"id", "requestId", "team", "data"})
            or not isinstance(args.get("id"), str) or not 1 <= len(args["id"]) <= 256
            or not isinstance(args.get("requestId"), str)
            or not re.fullmatch(r"[0-9a-f]{32}", args["requestId"])):
        return reply("error", "请重新确认试编队请求。")
    key = id(app), args["id"], args["requestId"]
    with _LOCK:
        now = time.monotonic()
        for old in [k for k, end in _CLOSED.items() if end <= now]:
            del _CLOSED[old]
        if key in _CLOSED:
            return reply("cancelled", "该请求已结束。")
        request = _ACTIVE
        if cancel:
            if request and request.key == key:
                request.cancel.set()
            else:
                if len(_CLOSED) >= 1024:
                    return reply("error", _BUSY)
                _CLOSED[key] = now + 300
                return reply("cancelled", "已取消。")
        else:
            if request or len(_CLOSED) >= 1024:
                return reply("error", _BUSY)
            request = _ACTIVE = _Request(key)
    if cancel:
        with request.touch:
            return reply("cancelled", "已停止试编队，请手动核对当前位置。", request.changed)
    try:
        require(isinstance(args["team"], str) and re.fullmatch(r'[^\\/:\x00-\x1f]+\.json', args["team"])
                and isinstance(args["data"], dict) and args["data"].get("eraTrial") == "formation",
                "缺少明确的试编队授权。")
        data = dict(args["data"])
        del data["eraTrial"]
        pending = _View(_Device(app, args, request), data).run()
        request.cancel.check()
        return reply("ready", "已核对从者和可见礼装，停在编制页。请手动点「决定」后，在队伍确认页重新核对全部礼装。" if pending
                     else "当前队伍已核对，未开始任务。", request.changed, pending)
    except Cancelled:
        return reply("cancelled", "已停止试编队，请核对当前位置。", request.changed)
    except Stop as exc:
        return reply("error", request.describe(str(exc)), request.changed)
    except party.PartyError as exc:
        tip = {"party.filter": "无法核实筛选条件。", "party.stuck": "没有看到预期的编成画面。",
               "party.ce": "未找到匹配的礼装。", "party.servant": "未找到匹配的从者。",
               "party.support": "助战位置不符。"}.get(exc.code, "编成画面未通过检查。")
        return reply("error", request.describe(tip + "已停止操作。"), request.changed)
    except Exception:
        return reply("error", request.describe("无法完成核验，已停止。请检查队伍、立绘和当前编成。"),
                     request.changed)
    finally:
        request.cancel.set()
        with request.touch, _LOCK:
            _CLOSED[key] = time.monotonic() + 300
            _ACTIVE = None
