"""FGO: Oort Cloud CH task hooks for the bundled 0.5.3 runtime.

The original task owns the device, cancellation, results, and lantern ledger.
Local policy, daily reservations and bond-15 history are scoped to its account.
"""
from __future__ import annotations

import dataclasses
import functools
import json
from pathlib import Path
import threading
import weakref

from . import EnhanceEntryError, lanterns
from .bond15 import History, confirmed
from .settings import (DailyLimitReached, bond_choices, check_lantern_budget, check_task, dry_run,
                       post_rules, report, spend, switches)


def _report(loop, phase, message, *, suggestions=False):
    rows = getattr(loop, "_care_replacements", {}) if suggestions else {}
    report(phase, message, getattr(loop, "_care_history", None),
           replacements=[rows[p] for p in sorted(rows)], team=loop.team.name)


@functools.lru_cache(maxsize=2)
def _catalog(root):
    base = root / "assets"
    rows = json.loads((base / "atlas/support/CN/servants.json").read_text("utf-8-sig"))
    info = json.loads((base / "data/servant_info_CH.json").read_text("utf-8-sig"))
    # Bind an exact canonical Chinese name to its ID. Ascension, grails and
    # in-game level do not affect the base rarity recorded by Atlas.
    atlas = {str(sn): (name, star) for sn, name, _, star, *_ in rows}
    out = {}
    for name, record in info.items():
        sn = str(record.get("SN", ""))
        if not sn.isdecimal():
            continue
        if sn not in atlas:
            # A new local 1–4★ entry can already be protected at bond 9.
            # Never grant a 5★ allowance without both data sources.
            local = record.get("star")
            if type(local) is int and 0 <= local < 5:
                out[name] = (sn, local)
            continue
        _, star = atlas[sn]
        if type(star) is int and 0 <= star <= 5:
            if star == 5 and record.get("star") != 5:
                continue
            out[name] = (sn, star)
    return out


def _target(loop, place):
    """Zero means no authorization. Never grant a support's target to an own place."""
    if (place == loop.team.support_place or place not in loop._own_places()
            or getattr(loop, "_care_post", {}).get("cap") != "lantern"):
        return 0
    return lanterns.target(getattr(loop, "_care_lantern_rules", lanterns.defaults()),
                           loop._care_ids.get(place), loop._care_stars.get(place))


def _exempt(loop, place):
    return (place in getattr(loop, "_care_exempt", ()) and place in loop._own_places()
            and place != loop.team.support_place)


def _identity(loop, root, place):
    """Check the live party before the native code may spend a Lantern."""
    from witchalice import pictures
    from witchalice.flows.party import FIGURE_THRESHOLD, figure_shown, support_place

    name = loop._name(place)
    sn, star = _catalog(root).get(name, (None, None))
    if (not _target(loop, place) or not sn or loop._care_ids.get(place) != int(sn)
            or loop._care_stars.get(place) != star):
        return False
    folder = root / "assets/atlas/support/CN/figures" / sn
    images = [pictures.read(str(p), "unchanged") for p in sorted(folder.glob("*.webp"))]
    images = [a for a in images if a is not None]
    if not images:
        return False
    for attempt in range(3):
        loop.cancel.check()
        if attempt:
            loop.clock.sleep(0.35, loop.cancel)
        shot = loop.device.screenshot()
        if loop.classifier.classify(shot)[0] != "party":
            continue
        actual = support_place(shot, loop.templates, loop.layout)
        if actual != loop.team.support_place or actual == place:
            continue
        if figure_shown(shot, loop.layout, place, images) >= FIGURE_THRESHOLD:
            return True
    return False


def _flag(loop, place, reason, *, suggest=False, level=None):
    # A later identity, persistence or recognition failure supersedes any
    # older permission to replace this position.
    getattr(loop, "_era_nine", set()).discard(place)
    getattr(loop, "_era_at15", set()).discard(place)
    if place not in loop.bond_full:
        loop.bond_full.append(place)
    loop._care_reasons[place] = f"{place} 号位 {loop._name(place) or '未知从者'} {reason}"
    loop.to_feed.discard(place)
    loop.lanterns[place-1] = 0
    if suggest and place in loop._own_places() and loop._name(place):
        loop._care_replacements[place] = dict(place=place, name=loop._name(place),
                                              level=level, rarity=loop._care_stars.get(place))


def _top_allowed(loop, place):
    return (place in loop._own_places() and (_exempt(loop, place) or
            (loop._care_stars.get(place) == 5 and loop._care_post.get("at15") == "allow"))
            and loop._care_ids.get(place) in loop._care_latest_ids
            and loop._care_latest_ids[loop._care_ids[place]] == 15
            and place not in loop._care_reasons)


def _last_cap_marker(loop, place):
    # The promotion banner can hide the new digits. A known 14/15 and
    # this exact own column's MAX suffice to decline another lantern.
    # Never persist a level or authorize a replacement from this inference.
    own = tuple(loop._own_places())
    sid = loop._care_ids.get(place)
    return (place in own and (_exempt(loop, place) or
            (loop._care_stars.get(place) == 5 and loop._care_post.get("at15") == "allow"))
            and sid is not None and loop._care_latest_ids.get(sid) == 14
            and getattr(loop, "_care_final_cap", {}).get(place) == sid
            and own.index(place) in getattr(loop, "max_seen", ())
            and place not in loop._care_reasons)


def _keep_top(loop):
    """Suppress the engine's generic MAX only after checking this own place."""
    for place in set(loop.bond_full) | set(loop.to_feed):
        if _top_allowed(loop, place) or _last_cap_marker(loop, place):
            loop.to_feed.discard(place)
            while place in loop.bond_full:
                loop.bond_full.remove(place)


def _consider(loop, place, reading):
    if place not in loop._own_places():
        return
    # A stored 15 is permanent. MAX-only pages and older OCR cannot grant
    # another lantern or turn a confirmed 15 into a 10–14 lift.
    if _top_allowed(loop, place) or (reading.get("max") == 1 and reading.get("level") is None
                                     and _last_cap_marker(loop, place)):
        _keep_top(loop)
        return
    level = reading.get("level")
    if type(level) is not int or not 0 <= level <= 15:
        if reading.get("max") == 1:
            _flag(loop, place, "羁绊已满但无法核对等级，未使用梦火")
        return
    star = loop._care_stars.get(place)
    cap = reading.get("cap")
    if cap is not None and (type(cap) is not int or not level <= cap <= 15
                            or reading.get("max") == 1 and cap != level):
        _flag(loop, place, "羁绊等级和上限冲突，未使用梦火")
        return
    target = _target(loop, place)
    if star == 5 or target or ((level == 15 or _exempt(loop, place)) and place in loop._care_ids):
        loop._care_latest[loop._name(place)] = level
        loop._care_latest_ids[loop._care_ids[place]] = level
        loop._care_lantern_pending.pop(place, None)
        loop._care_lantern_next.pop(place, None)
        if level >= target or (type(cap) is int and cap >= target):
            loop.to_feed.discard(place)
            loop.lanterns[place-1] = 0
            if level == 14 and cap == 15 and reading.get("max") == 0:
                loop._care_final_cap = getattr(loop, "_care_final_cap", {})
                loop._care_final_cap[place] = loop._care_ids[place]
        if place in getattr(loop, "_care_final_cap", {}) and cap is not None and cap != 15:
            _flag(loop, place, "已核实的 15 绊上限与本次读数冲突，未使用梦火")
            return
        # MAX is a separate, short-lived marker. A level from an older
        # settlement alone cannot authorize spending at a newly seen cap.
        if reading.get("max") == 1 and cap == level and 10 <= level < target:
            loop._care_lantern_caps[place] = (loop._care_ids[place], level)
        else:
            loop._care_lantern_caps.pop(place, None)
            if reading.get("max") == 0 and cap == level + 1 and 10 <= cap < target:
                loop._care_lantern_next[place] = (loop._care_ids[place], cap)
    outcome = dry_run(loop._care_post, level=level, rarity=star, capped=reading.get("max") == 1,
                      place=place, servantId=loop._care_ids.get(place),
                      lantern_rules=getattr(loop, "_care_lantern_rules", None),
                      exempt=getattr(loop, "_care_exempt", ()))
    if outcome["action"] in ("pause", "suggest", "replace"):
        reason=outcome["reason"]
        if outcome["action"]=="replace" and place not in (5,6):
            reason=f"已达 {level} 绊，属于固定战斗位置，已暂停，请手动调整队伍"
        _flag(loop, place, reason, suggest=outcome["action"] == "suggest", level=level)
        if outcome["action"]=="replace" and star in (1,2,3,4) and 9<=level<=15:
            loop._era_nine=getattr(loop,'_era_nine',set())|{place}
        if outcome["action"]=="replace" and level==15 and star==5:
            loop._era_at15=getattr(loop,'_era_at15',set())|{place}
    elif star == 5 or target or _exempt(loop, place):
        loop.lanterns[place-1] = min(loop.lanterns[place-1], max(0, target - level))
        if level == 15:
            _keep_top(loop)


def _remember(loop, places):
    history = getattr(loop, "_care_history", None)
    if history is None or not places:
        return
    try:
        history.remember({loop._care_ids[p] for p in places if p in loop._care_ids})
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        for p in places:
            _flag(loop, p, "已达 15 绊，本机记录未能保存，请检查当前账号和记录文件")


def _stop(loop):
    from witchalice.flows.quest import TaskError
    reason = "；".join(loop._care_reasons.values()) or "队内有从者羁绊已满，已停止出击"
    if loop.to_feed and getattr(loop, "_era_nine", None):
        reason = "九绊换人和五星梦火同时待处理，本场已暂停，未换人或使用梦火。" + reason
    _report(loop, "stopped", reason, suggestions=True)
    loop.log("lantern.careStop", detail=reason, places=list(loop.bond_full))
    raise TaskError("bond.care", reason)


def _preflight(loop, pending):
    """Validate all pending servant identities before refilling AP or opening a lift."""
    if not pending or loop._care_history is None:
        return None
    rotation = check_task(loop, final=True)
    owner = rotation if rotation is not None else loop
    if not hasattr(owner, "_care_lifted"):
        owner._care_lifted = {}
    lifted = owner._care_lifted
    if bond_choices(loop._care_history)[0] != loop._care_lantern_rules:
        raise RuntimeError("梦火名单或目标已改变，请重新核对")
    check_lantern_budget(loop._care_history, len(pending))
    for place in pending:
        sid = loop._care_ids.get(place)
        level = loop._care_latest_ids.get(sid)
        proof = loop._care_lantern_caps.get(place)
        if proof is None:
            # Only a real MAX marker in this run can promote a previous
            # 12/13 reading to a *pending* 13/13. Verify both digits in game.
            proof = loop._care_lantern_pending.get(place)
            if type(level) is not int or proof != (sid, level + 1):
                raise RuntimeError("未读清从者羁绊上限，未使用梦火")
            level += 1
        if (type(place) is not int or place not in loop._own_places()
                or loop.team.support_place == place
                or type(sid) is not int or list(loop._care_ids.values()).count(sid) != 1
                or type(level) is not int or not 10 <= level < _target(loop, place)
                or proof != (sid, level)
                or loop._care_post["cap"] != "lantern" or loop.lanterns[place-1] <= 0):
            raise RuntimeError("未确认自有从者已满绊且仍低于指定目标，未使用梦火")
        if level <= lifted.get(sid, 0):
            raise RuntimeError("这名从者的羁绊上限已提交过梦火，禁止重复使用，请核对最新羁绊")
    return lifted


class _LanternInput:
    """Check cancellation and spending permission at the original input boundary."""

    def __init__(self, loop, root, place, lifted):
        self._loop, self._root, self._place = loop, root, place
        self._lifted = lifted
        self._proof = loop._care_lantern_caps.get(place) or loop._care_lantern_pending.get(place)
        self._device = loop.device
        self._scope = loop._care_history
        self._templates = loop.classifier.templates
        self._decide = loop.layout.rect("lantern.decide").center
        self._last = None
        self._target = _target(loop, place)
        self._check_detail = loop._care_lantern_rules["mode"] == "selected" or self._target < 15
        self._checked = False
        self.charge = None
        self.submitted = False

    def __getattr__(self, key):
        return getattr(self._device, key)

    def _allowed(self, *, final=False):
        from witchalice.flows.quest import TaskError
        check_task(self._loop, final=final)
        if not switches(self._scope)["lanterns"]:
            raise TaskError("bond.care", "自动梦火已关闭，已中止后续操作，请核对当前画面")
        if self._scope is not None:
            sid, level = self._proof
            if (self._loop._care_ids.get(self._place) != sid or _target(self._loop, self._place) != self._target
                    or level >= self._target or bond_choices(self._scope)[0] != self._loop._care_lantern_rules):
                raise TaskError("bond.care", "梦火目标、名单或位置已改变，已停止操作")

    def screenshot(self):
        self._last = self._device.screenshot()
        return self._last

    def _read_cap(self, x, y):
        from witchalice.flows.quest import TaskError
        place, loop = self._place, self._loop
        if self._last is None or (not self._check_detail and place not in loop._care_lantern_pending):
            return
        first = self._last
        button = self._templates.present(first, "lantern.button")
        if not button or (x, y) != ((button[0]+button[2])//2, (button[1]+button[3])//2):
            return
        sid, level = self._proof
        loop.clock.sleep(.16, loop.cancel)
        second = self.screenshot()
        # A capture backend may hand out different ROI views of a reused
        # backing buffer. They only provide one independent observation.
        import numpy as np
        if first is second or (isinstance(first, np.ndarray) and isinstance(second, np.ndarray)
                               and np.may_share_memory(first, second)):
            raise TaskError("bond.care", "能力页两次截图共用缓存，未使用梦火")
        for frame in (first, second):
            page = loop.readers.bond_page(frame, self._templates)
            if (self._templates.present(frame, "lantern.button") != button
                    or not self._templates.present(frame, "servant.detail")
                    or not page or type(page.get("level")) is not int or type(page.get("cap")) is not int
                    or page["level"] != level or page["cap"] != level or page.get("left") is not False):
                raise TaskError("bond.care", "未能在两个能力页画面确认从者已达羁绊上限，未使用梦火")
        self._allowed(final=True)
        self._checked = True
        loop._care_latest_ids[sid] = loop._care_latest[loop._name(place)] = level
        loop._care_lantern_caps[place] = self._proof
        loop._care_lantern_pending.pop(place, None)
        loop._care_lantern_next.pop(place, None)

    def tap(self, x, y):
        from witchalice.flows.quest import TaskError
        self._allowed()
        if (x, y) == self._decide:
            # Native tap_until retries a decision if the dialog stays open.
            # A timeout or a lost reply cannot authorize a second submission.
            if self.submitted or self.charge is None or (self._check_detail and not self._checked):
                raise TaskError("bond.care", "梦火确认状态不明，已禁止重复提交")
            self.charge.verify()
            if not self._templates.present(self.screenshot(), "lantern.dialog"):
                raise TaskError("bond.care", "梦火确认页已变化，未提交")
            self._allowed(final=True)
            self.remember()
            self.submitted = True
        elif self._last is not None:
            self._read_cap(x, y)
            # The legacy path uses a generic 決定 match and taps that same
            # position again to skip animations. It cannot prove a single lift.
            decide = self._templates.present(self._last, "apple.decide")
            if decide and (x, y) == ((decide[0]+decide[2])//2, (decide[1]+decide[3])//2):
                raise TaskError("bond.care", "无法核对旧版梦火确认页，已停止操作")
        return self._device.tap(x, y)

    def swipe(self, start, end, duration):
        self._allowed()
        from witchalice.flows.lantern import CARD_Y
        from witchalice.flows.quest import TaskError
        left, right = self._loop.readers.spec["partyCards"]["places"][self._place-1]
        if (start != end or start != ((left+right)//2, CARD_Y)
                or not _identity(self._loop, self._root, self._place)):
            raise TaskError("bond.care", "长按前无法复核梦火目标位置，未提交")
        self._allowed()
        return self._device.swipe(start, end, duration)

    def remember(self):
        if self._lifted is not None:
            sid, level = self._proof
            if (self._loop._care_lantern_caps.get(self._place) != self._proof
                    or self._loop._care_ids.get(self._place) != sid
                    or level <= self._lifted.get(sid, 0)):
                raise RuntimeError("梦火目标已改变或该上限已提交，请重新核对")
            self._lifted[sid] = level


def _record_lift(loop, fields):
    """Supply the verified rank on the original FED event, without a second write."""
    device, place = loop.device, fields.get("place")
    if (not isinstance(device, _LanternInput) or device._loop is not loop
            or not device.submitted or device._lifted is None
            or type(place) is not int or place != device._place
            or not fields.get("servant") or fields["servant"] != loop._name(place)
            or "level" in fields or "cap" in fields):
        return
    proof = device._proof
    if not isinstance(proof, tuple) or len(proof) != 2:
        return
    sid, level = proof
    if (type(sid) is not int or type(level) is not int or not 10 <= level < 15
            or loop._care_lantern_caps.get(place) != proof or loop._care_ids.get(place) != sid
            or device._lifted.get(sid) != level or level >= _target(loop, place)):
        return
    # A successful lift opens one tier. The rank stays at the former cap,
    # even when an animation hid the settlement that reached that rank.
    fields.update(level=level, cap=level + 1)
    getattr(loop, "_care_progress", {}).pop(place, None)


def _native_lift(loop, feed):
    """Observe the engine's actual detail reading. Its boolean stop loses both digits."""
    original, tops = loop.log, []

    def relay(event, *args, **fields):
        if event == "lantern":
            _record_lift(loop, fields)
        if event == "lantern.top":
            # This event can update the native roster. Forward it only
            # after confirming the return to the same party below.
            tops.append(fields)
            return None
        return original(event, *args, **fields)

    # Care and rotation validate the bound worker on every native input.
    relay.__self__ = getattr(original, "__self__", None)
    loop.log = relay
    try:
        return feed(loop), tops
    finally:
        loop.log = original


def _detail_top(loop, root, place, tops, unspent):
    """Return only for a confirmed, permitted 15/15 on the same owned party."""
    history = loop._care_history
    row = tops[0] if len(tops) == 1 else {}
    if (history is None or not unspent or type(row.get("place")) is not int
            or row["place"] != place or row.get("servant") != loop._name(place)
            or not confirmed(row.get("level"), row.get("cap")) or row.get("cap") != 15
            or not _identity(loop, root, place)):
        _flag(loop, place, "详情页满绊状态与任务资料无法相互核实，已暂停")
        _stop(loop)
    try:
        check_task(loop, final=True)
        current = post_rules(history, switches(history))
        exempt = bond_choices(history)[1]
    except RuntimeError as exc:
        _flag(loop, place, str(exc))
        _stop(loop)
    loop.log("lantern.top", **row)
    _consider(loop, place, dict(level=15, cap=15, max=True))
    _remember(loop, [place])
    if current["at15"] != loop._care_post["at15"] or exempt != loop._care_exempt:
        _flag(loop, place, "满 15 绊处理设置已改变，请重新确认")
    if not _top_allowed(loop, place) or loop.bond_full or loop.to_swap or loop.ended_early:
        _stop(loop)


def install(root: Path):
    """Install once, before the packaged main creates any App or Worker."""
    from witchalice import __version__
    from witchalice.flows.quest import BOX_ROOMS, QuestLoop, TaskError
    from witchalice.waiting import Cancelled
    from witchalice_app.app import App

    root = Path(root).resolve()
    if __version__ != "0.5.3":
        raise RuntimeError("国服养成仅适配内置任务引擎 0.5.3")
    if getattr(QuestLoop, "_care_installed", False):
        return
    native_known = App.known_bond
    native_capped = QuestLoop._known_capped
    native_max = QuestLoop._bond_max
    native_note = QuestLoop._note_results
    native_feed = QuestLoop._feed
    native_handle = QuestLoop._handle
    native_run = QuestLoop.run
    native_room = QuestLoop._make_room
    # TasksApi passes the same Team to Worker. A cached Team can serve two
    # workers. Keep its binding until the weak reference is released.
    pending = {}
    lock = threading.RLock()

    @functools.wraps(native_known)
    def known(app, team):
        if team.server != "CH":
            return native_known(app, team)
        key = id(team)
        manager = getattr(app, "accounts", None)
        active = getattr(manager, "active_id", None)

        def discard(ref):
            with lock:
                if pending.get(key, (None,))[0] is ref:
                    pending.pop(key, None)

        # The native task catches an unavailable roster. Retain the account
        # binding in that case, so confirmed IDs are still checked at launch.
        rows = ()
        try:
            rows = native_known(app, team)
            return rows
        finally:
            kept = [{k: row.get(k) for k in ("place", "name", "level", "cap", "max")}
                    for row in (rows or ()) if isinstance(row, dict)]
            with lock:
                pending[key] = weakref.ref(team, discard), kept, manager, active

    @functools.wraps(native_capped)
    def capped(loop, places, seen):
        team = loop.team
        # Turning off spending must not turn off the user's stop conditions.
        loop._care_bond = team.server == "CH"
        if not loop._care_bond:
            return native_capped(loop, places, seen)
        with lock:
            ref, rows, manager, active = pending.get(id(team), (None, (), None, None))
        if ref is None or ref() is not team:
            rows, manager, active = (), None, None
        try:
            history = loop._care_history = History.bind(root, manager, active, team.server)
            flags = switches(history)
            loop._care_post = post_rules(history, flags)
            loop._care_lantern_rules, loop._care_exempt = bond_choices(history)
            auto = flags["lanterns"]
        except (OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError) as exc:
            raise TaskError("bond.care", "无法核实当前账号、区服和养成设置") from exc
        try:
            catalog = _catalog(root)
        except (OSError, ValueError, TypeError, KeyError) as exc:
            raise TaskError("bond.care", f"读取国服从者星级失败，未使用梦火。{exc}") from exc
        loop._care_reasons = {}
        loop._care_replacements = {}
        loop._care_latest = {}
        loop._care_latest_ids = {}
        loop._care_lantern_caps = {}
        loop._care_lantern_next = {}
        loop._care_lantern_pending = {}
        loop._care_final_cap = {}
        loop._care_stars = {p: catalog.get(loop._name(p), (None, None))[1]
                            for p in loop._own_places()}
        loop._care_ids = {p: int(catalog[loop._name(p)][0])
                          for p in loop._care_stars if loop._name(p) in catalog}
        loop.swap = None
        loop.lanterns = [max(0, _target(loop, p) - 10) if auto else 0 for p in range(1, 7)]
        loop.team = dataclasses.replace(team, bond_stop=True, bond_ignore=(),
                                        lanterns=tuple(loop.lanterns))
        own_rows = [row for row in rows if row["place"] in loop._care_stars
                    and row["name"] == loop._name(row["place"])]
        top, thresholds = set(), {}
        try:
            from . import bondprogress
            bondprogress.begin(loop, history, own_rows)
            if history is not None:
                top = history.known(catalog, thresholds=thresholds)
                top.update(loop._care_ids[row["place"]] for row in own_rows
                           if row["place"] in loop._care_ids and confirmed(row["level"], row["cap"]))
                history.remember(top)
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
            raise TaskError("bond.care", "无法核实当前账号的 15 绊记录，请检查账号、区服和名单文件") from exc
        by_place = {row["place"]: row for row in own_rows}
        for row in own_rows:
            p = row["place"]
            if loop._care_ids.get(p) not in top:
                _consider(loop, p, row)
        # A parsed-only backup may have no native login profile. Respect
        # low-star thresholds even if the native roster is older. For five
        # stars a newer confirmed lantern can supersede an old cap, so defer
        # to the native reading if available. Never skip live verification.
        places = set(places)
        for p, sid in loop._care_ids.items():
            if sid in top:
                _consider(loop, p, {"place": p, "name": loop._name(p), "level": 15, "cap": 15, "max": True})
            elif sid in thresholds:
                row = thresholds[sid]
                current = by_place.get(p)
                if current is None or (loop._care_stars[p] < 5 and
                                       type(current["level"]) is int and current["level"] < row["level"]):
                    _consider(loop, p, row)
                    if row["max"]:
                        places.add(p)
        if auto:
            places.update(loop._care_lantern_caps)
        places={p for p in places if p in loop._care_stars and not _top_allowed(loop,p)}
        native_capped(loop, places, set(seen or ()) & places)
        _keep_top(loop)
        for p in places:
            if p not in loop._care_reasons and not (auto and _target(loop, p)):
                advise = loop._care_post["cap"] == "suggest" and loop._care_stars[p] == 5
                _flag(loop, p, "羁绊已满，不使用梦火" + ("，建议换人" if advise else ""),
                      suggest=advise, level=loop._care_latest_ids.get(loop._care_ids.get(p)))

    @functools.wraps(native_max)
    def bond_max(loop, *args, **kwargs):
        result = native_max(loop, *args, **kwargs)
        if getattr(loop, "_care_bond", False):
            _keep_top(loop)
        return result

    @functools.wraps(native_run)
    def run(loop):
        if not getattr(loop, "_care_bond", False):
            return native_run(loop)
        if loop.bond_full or loop.ended_early:
            _stop(loop)
        _report(loop, "watching", "正在检查国服队伍羁绊与从者仓库")
        try:
            if loop.to_feed:
                try:
                    _preflight(loop, loop.to_feed)
                except RuntimeError as exc:
                    raise TaskError("bond.care", str(exc)) from exc
            result = native_run(loop)
        except Cancelled:
            _report(loop, "stopped", "本次任务已取消")
            raise
        except TaskError as exc:
            if exc.code == "lantern.none":
                _report(loop, "stopped", "梦火或量子不足，无法确认开放羁绊上限")
            elif exc.code.startswith("lantern."):
                _report(loop, "stopped", "未能核实梦火操作，已停止出击")
            elif exc.code in ("bond.care","box.paused","box.budget","box.stuck","box.enhanceTimeout"):
                _report(loop, "stopped", str(exc.detail), suggestions=exc.code == "bond.care")
            elif exc.code.startswith("box."):
                _report(loop, "stopped", "从者满仓，未能安全完成养成")
            else:
                _report(loop, "stopped", "任务已停止，请查看任务详情")
            raise
        except Exception:
            _report(loop, "stopped", "任务意外中止，请核对当前游戏画面")
            raise
        pending = "。梦火尚未处理，下次出击前需核对" if loop.to_feed else ""
        _report(loop, "done", f"本次任务结束，完成 {result.runs} 场" + pending)
        return result

    @functools.wraps(native_note)
    def note(loop, kind, read):
        if getattr(loop, "_care_bond", False) and kind == "bond" and read:
            from . import bondbanner, bondprogress
            read = bondbanner.guard(loop, bondprogress.resolve(loop, read))
        result = native_note(loop, kind, read)
        if getattr(loop, "_care_bond", False) and kind == "bond" and read:
            own, levels = loop._own_places(), read[1] or ()
            reached = []
            for col, (place, reading) in enumerate(zip(own, levels)):
                if isinstance(reading, dict):
                    if confirmed(reading.get("level"), reading.get("cap")) and len(levels) != len(own):
                        _flag(loop, place, "15 绊结算位置不完整，已暂停核对")
                        continue
                    # The settled results shot can differ from the first frame
                    # passed to _bond_max. Keep its positive identification too.
                    if reading.get("max") == 1:
                        loop.max_seen.add(col)
                    _consider(loop, place, reading)
                    if len(levels) == len(own) and confirmed(reading.get("level"), reading.get("cap")):
                        reached.append(place)
            _remember(loop, reached)
        return result

    @functools.wraps(native_handle)
    def handle(loop, found, screen, first, scrolled):
        if not getattr(loop, "_care_bond", False):
            return native_handle(loop, found, screen, first, scrolled)
        if loop.bond_full and found not in ("results", "bond", "drops", "run.again", "loading"):
            # Some raids return directly to the last-quest list. Only a
            # recorded drop for this run can stand in for declining repeat.
            if (found == "quest.list" and getattr(loop, "_care_drop_run", None) == loop.result.runs
                    and loop.result.runs > 0 and not loop.to_feed):
                from Campaign.substitution import after_results
                if after_results(loop):
                    from Campaign.rotation import NEXT
                    return NEXT
            _stop(loop)
        if found in ("drops", "run.again"):
            # Drops clears max_seen. Retain only pending owned places the
            # native watcher itself has marked for a lift in this battle.
            for col, p in enumerate(loop._own_places()):
                if col in loop.max_seen and p in loop.to_feed and p in loop._care_lantern_next:
                    loop._care_lantern_pending[p] = loop._care_lantern_next[p]
        if (loop.to_feed and not loop.bond_full
                and found in ("run.again", "ap.short", "apple.list", "apple.confirm")
                and not (loop.team.times and loop.result.runs >= loop.team.times and not loop.team.leftover_ap)):
            try:
                _preflight(loop, loop.to_feed)
            except RuntimeError as exc:
                for p in sorted(loop.to_feed):
                    _flag(loop, p, str(exc))
                if found != "run.again":
                    _stop(loop)
        # Let the original loop count the drop and decline the next run. Do
        # not return 'bond.full' here: a queue treats it as permission to move on.
        before = loop.result.runs if found == "drops" else None
        result = native_handle(loop, found, screen, first, scrolled)
        if before is not None and loop.result.runs == before + 1 and loop.bond_full:
            loop._care_drop_run = loop.result.runs
        if found == "run.again" and loop.bond_full:
            if (result=='bond.full' and (getattr(loop,'_era_nine',None) or getattr(loop,'_era_at15',None))
                    and not loop.to_feed):
                from Campaign.substitution import after_results
                if after_results(loop):
                    from Campaign.rotation import NEXT
                    return NEXT
            _stop(loop)
        return result

    @functools.wraps(native_feed)
    def feed(loop):
        if not getattr(loop, "_care_bond", False):
            return native_feed(loop)
        if loop.bond_full:
            _stop(loop)
        if loop.ended_early or loop.to_swap:
            raise TaskError("bond.care", "仍有停止条件或换人操作，未使用梦火")
        try:
            lifted = _preflight(loop, loop.to_feed)
        except RuntimeError as exc:
            raise TaskError("bond.care", str(exc)) from exc
        for place in sorted(loop.to_feed):
            loop.cancel.check()
            _report(loop, "lantern", f"正在核对 {place} 号位 {loop._name(place)} 的羁绊上限")
            history = loop._care_history
            try:
                enabled = switches(history)["lanterns"]
            except RuntimeError as exc:
                raise TaskError("bond.care", str(exc)) from exc
            if (not enabled or not _target(loop, place)
                    or loop.lanterns[place-1] <= 0 or not _identity(loop, root, place)):
                _flag(loop, place, "自动梦火已关闭或无法核对从者身份和位置，未使用梦火")
                _stop(loop)
            loop.to_feed = {place}
            # Use the native transaction and log event exactly once. The worker
            # records the feed, persists the count and updates the roster.
            original_device = loop.device
            loop.device = _LanternInput(loop, root, place, lifted)
            try:
                before = loop.result.lanterns.get(place, 0)
                check_task(loop, final=True)
                with spend(history, "lanterns", 1) as charge:
                    loop.device.charge = charge
                    stop, tops = _native_lift(loop, native_feed)
                    unspent = loop.result.lanterns.get(place, 0) == before
                    if unspent:
                        if loop.device.submitted:
                            raise TaskError("bond.care", "梦火提交后结果不明，已保留额度")
                        # Non-capped, unread or top selections never submitted.
                        charge["state"] = None
                    elif not loop.device.submitted:
                        loop.device.remember()
            except (TaskError, Cancelled):
                raise
            except RuntimeError as exc:
                raise TaskError("bond.care", str(exc)) from exc
            finally:
                loop.device = original_device
            if place in loop.unread:
                _flag(loop, place, "未能读清羁绊上限，未继续出击")
                _stop(loop)
            if stop:
                _detail_top(loop, root, place, tops, unspent)
            _report(loop, "watching", f"已核对 {place} 号位 {loop._name(place)} 的羁绊上限")
        return False

    @functools.wraps(native_room)
    def room(loop):
        if loop.team.server != "CH":
            return native_room(loop)
        history = getattr(loop, "_care_history", None)
        try:
            flags = switches(history)
            mode = dry_run(post_rules(history, flags), event="box")
        except RuntimeError as exc:
            raise TaskError("box.stuck", str(exc)) from exc
        if mode["action"] == "pause":
            raise TaskError("box.paused", mode["reason"])
        if mode["action"] == "native":
            return native_room(loop)
        if not flags["embers"]:
            raise TaskError("box.stuck", "养成开关已变更，不处理满仓")
        loop.cancel.check()
        rooms = loop.box_rooms.get("care", 0)
        if rooms >= BOX_ROOMS:
            raise TaskError("box.again", "本场连续处理种火后仍满仓，已停止")
        try:
            from care.flow import make_room
            from care.settings import grail_rules

            def return_enabled():
                if history is None:
                    return False
                current = switches(history)
                return (current["embers"] and post_rules(history, current)["box"] == "feed"
                        and grail_rules(history)["returnLowStars"] is True)

            if return_enabled():
                from Launcher.auto_return import return_servants
                _report(loop, "embers", "检测到从者满仓，先核对可变还的未锁定一至三星从者")
                sold = return_servants(loop, root, enabled=return_enabled)
                check_task(loop)
                if not return_enabled():
                    raise RuntimeError("变还或强化设置已变化，已停止")
                _report(loop, "embers", f"已变还 {sold} 名未锁定低星从者，正在复核种火与强化目标")
                make_room(loop, root, flags["grails"], from_menu=True, sold=sold)
            else:
                _report(loop, "embers", "检测到从者满仓，正在核对种火与强化目标")
                make_room(loop, root, flags["grails"])
        except (Cancelled, TaskError):
            raise
        except DailyLimitReached as exc:
            raise TaskError("box.budget", str(exc)) from exc
        except EnhanceEntryError as exc:
            raise TaskError("box.enhanceTimeout", str(exc)) from exc
        except (RuntimeError, ImportError) as exc:
            raise TaskError("box.stuck", str(exc)) from exc
        loop.cancel.check()
        loop.box_rooms["care"] = rooms + 1
        loop.entering = None
        if loop.quest is not None:
            if loop.result.runs:
                loop.back_in = True
            else:
                loop.navigations = max(0, loop.navigations - 1)
        return "busy"

    App.known_bond = known
    QuestLoop._known_capped = capped
    QuestLoop._bond_max = bond_max
    QuestLoop.run = run
    QuestLoop._note_results = note
    QuestLoop._handle = handle
    QuestLoop._feed = feed
    QuestLoop._make_room = room
    QuestLoop._care_installed = True
    from . import bondbanner
    bondbanner.install()
