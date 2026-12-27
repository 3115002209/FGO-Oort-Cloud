"""Exclusive, per-quest safeguards for the CH Quasar Genesis alpha team.

Install after care.integration.install(root), before starting any workers.
No device is opened. All frames come from the current quest's own device.
"""
from __future__ import annotations

from contextvars import ContextVar
from dataclasses import replace
from functools import lru_cache, wraps
import json
from pathlib import Path
from types import FunctionType, MethodType

from witchalice.battle import act
from witchalice.files.team import parse
from witchalice.flows import quest, support
from witchalice.flows.party import FIGURE_THRESHOLD, figure_shown, support_place
from witchalice.flows.quest import QuestLoop, TaskError
from witchalice import pictures
from witchalice_app.api_error import ApiError
from witchalice_app.tasks_api import TasksApi
from care.integration import _catalog, _exempt, _target
from care.flow import active_snapshot
from .priority import full_power
from .support_speed import install_speed
from . import mumu_scroll

import cv2 as cv
import numpy as np

SUPPORT_TILES = {
    "lv120": (151, 740, 304, 774, .665),
    "codes": (1240, 811, 1564, 880, .78),
    "np5": (625, 907, 1001, 938, .79),
}
PARTY_TILES = {
    "atk18538": (490, 849, 615, 884, .87),
    "level": (396, 787, 472, 824, .81),
    "skills": (383, 605, 616, 656, .78),
    "seals": (482, 786, 632, 829, .78),
}


def _signature(strip):
    # Compare the left part of the nameplate only. Keep 128 projected
    # brightness signs, never the name, account ID, or a screenshot of it.
    small = cv.resize(cv.cvtColor(strip, cv.COLOR_BGR2GRAY), (40, 12), interpolation=cv.INTER_AREA)
    gray = small.astype(np.float32)
    high = gray - cv.GaussianBlur(gray, (5, 5), 0)
    return np.packbits((_projection() @ high.reshape(-1)) > 0)


@lru_cache(maxsize=1)
def _projection():
    return np.random.RandomState(41722).standard_normal((128, 480)).astype(np.float32)


TEAM_FILE = "枪柱α-剑美杜莎-双斯卡蒂.json"
TEAM_NAME = "枪柱α·双斯卡蒂·助战剑美杜莎"
_NAMES = (TEAM_NAME, Path(TEAM_FILE).stem)
_FILES = (TEAM_FILE, TEAM_NAME + ".json")
TEAM = ("斯卡哈·斯卡蒂", "美杜莎(Saber)", "斯卡哈·斯卡蒂(Ruler)", "奥伯龙", "徐福", "克里斯托弗·哥伦布")
BASE = Path(__file__).resolve().parent
_CURRENT = ContextVar("medusa_battle", default=None)


@lru_cache(maxsize=1)
def _tiles():
    with np.load(BASE / "medusa.npz", allow_pickle=False) as db:
        return {k: db[k] for k in db.files}


def _same(frame, key, rect, dy=0):
    x, y, right, bottom, score = rect
    sample = _tiles()[key]
    area = frame[y+dy-7:bottom+dy+7, x-7:right+7]
    if area.shape[0] < sample.shape[0] or area.shape[1] < sample.shape[1]:
        return False
    return cv.minMaxLoc(cv.matchTemplate(area, sample, cv.TM_CCOEFF_NORMED))[1] >= score


def _borrowed(frame, anchor):
    if not 280 <= anchor <= 823:
        return False
    dy = anchor - 745
    if not all(_same(frame, k, rect, dy) for k, rect in SUPPORT_TILES.items()):
        return False
    # The old 120/120 tile also correlates strongly with 100/102. Read
    # actual digits before allowing even the previously verified friend.
    if not full_power(frame, anchor):
        return False
    for d in (0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5, -6, 6):
        sig = _signature(frame[749+dy+d:805+dy+d, 580:736])
        if np.unpackbits(sig ^ _tiles()["fingerprint"]).sum() <= 26:
            return True
    return False


def _panel(frame):
    # Both verified ascensions have 18,538 attack, NP5 and the same codes.
    return any(all(_same(frame, k+suffix, r) for k, r in PARTY_TILES.items())
               for suffix in ("0", "1"))


@lru_cache(maxsize=12)
def _figures(root, sid):
    folder = root/"assets"/"atlas"/"support"/"CN"/"figures"/str(sid)
    return tuple(f for p in sorted(folder.glob("*.webp"))
                 if (f := pictures.read(str(p), "unchanged")) is not None)


def _check_party(loop, root):
    catalog = _catalog(root)
    error = "请回到队伍确认页，检查双斯卡蒂、助战剑美杜莎和三位后排。"
    for attempt in range(5):
        loop.cancel.check()
        if attempt:
            loop.clock.sleep(.45, loop.cancel)
        frame = loop.device.screenshot()
        if loop.classifier.classify(frame)[0] != "party":
            continue
        if support_place(frame, loop.templates, loop.layout) != 2 or not _panel(frame):
            error = "请回到队伍确认页，2 号位须为指定 120 级宝五剑美杜莎，攻击 18,538。"
            continue
        for pos, name in enumerate(loop.team.servants, 1):
            sid, _ = catalog[name]
            samples = _figures(root, sid)
            if not samples or not figure_shown(frame, loop.layout, pos, samples) >= FIGURE_THRESHOLD:
                error = f"请回到队伍确认页，核对第 {pos} 位的{name}。"
                break
        else:
            return frame
    raise TaskError("support.none", error)


def _check_bonds(root, names=TEAM, *, loop=None):
    catalog = _catalog(root)
    try:
        snapshot = active_snapshot(root)
    except (OSError, KeyError, TypeError, ValueError, RuntimeError) as exc:
        raise TaskError("bond.care", "未读到当前账号的玩法数据，请先更新用户数据。") from exc
    for pos, name in enumerate(names, 1):
        if pos == 2:
            continue
        sid, star = catalog[name]
        bonds = [s.bond for s in snapshot.servants if s.svt_id == int(sid) and not s.storage]
        if pos in (5,6) and name!=TEAM[pos-1] and len(bonds)!=1:
            raise TaskError("bond.care",f"未找到唯一在持有栏的第 {pos} 位替补，已停止。")
        if not bonds or any(type(v) is not int or not 0 <= v <= 15 for v in bonds):
            raise TaskError("bond.care", f"{name}的羁绊数据无法确认。")
        if star < 5 and max(bonds) >= 9:
            if loop is not None and getattr(loop, "_care_bond", False):
                level = max(max(bonds), loop._care_latest_ids.get(int(sid), 0))
                if (level == 15 and _exempt(loop, pos)) or level < _target(loop, pos):
                    continue
            raise TaskError("bond.care", f"{name}已到 9 绊，请停止使用此队。")


@lru_cache(maxsize=1)
def _expected():
    return parse(json.loads((BASE / TEAM_FILE).read_text(encoding="utf-8-sig")))


def _until_found(loop, *, campaign=False):
    """Keep the engine's own search, cancellation and refresh cooldown.

    The old dedicated profile limited refreshes to four. Other teams with a
    deliberate finite budget, and unfiltered first-slot requests, are untouched.
    """
    team = loop.team
    asked = team.support
    if team.server != "CH" or (not campaign and (asked is None or asked.limit_refresh or asked.first)):
        return
    pick = loop.support
    required = TEAM[1] if campaign else None if asked.ce_only else asked.servant
    if (pick is None or pick.name == "first" or (campaign and pick.otherwise != "stop")
            or (required and pick.name != required and not pick.name.startswith(required + " + "))):
        raise TaskError("support.none", "未能载入指定助战筛选，已停止。")
    # Teams.pick maps limit_refresh=False to refresh=None. Also cover old
    # prepared tasks with a finite SupportPick. Never write a team to disk.
    loop.support = replace(pick, refresh=None, otherwise="stop")
    if asked.limit_refresh or asked.otherwise != "stop":
        loop.team = replace(team, support=replace(asked, limit_refresh=False, otherwise="stop"))


def _formation_allowed(names):
    # Only the two unused reserves may change. Keep the swapped-in
    # fourth servant, the CE order, the entire combat plan and class gates.
    if names==TEAM:
        return True
    if len(names)!=6 or names[:4]!=TEAM[:4] or len(set(names))!=6:
        return False
    for name in names[4:]:
        entry=_catalog(BASE.parent).get(name)
        if not entry or entry[1] not in (1,2,3,4) or not _figures(BASE.parent,entry[0]):
            return False
    return True


def _validate(team):
    if not (BASE / "medusa.npz").is_file():
        raise TaskError("support.none", "缺少本机剑美杜莎助战识别模板，已阻止枪柱专队出击。")
    expected = _expected()
    if (team.server != "CH" or team.party != "grand" or not _formation_allowed(team.servants)
            or team.ces != expected.ces or team.support_place != 2 or team.edit_party
            or team.support is None
            or replace(team.support, limit_refresh=False, refresh=expected.support.refresh) != expected.support
            or team.master != expected.master
            or team.quest is None or team.quest.id != 4000842 or team.quest.war != 407
            or team.plan != expected.plan or team.swap_on or team.swap_auto):
        raise TaskError("support.none", "专用队伍或技能已变更，请恢复枪柱α剑美杜莎队伍并回到队伍确认页。")
    if any(fruit != "gold" for fruit in team.apples):
        raise TaskError("apple.none", "专用队伍只允许金苹果，也可以关闭自动补充。")


def _private_method(loop, name, **overrides):
    # Isolate the native scrolling code and globals for this single loop.
    # Another device can keep running the stock scroller at the same time.
    fn = getattr(QuestLoop, name)
    local = FunctionType(fn.__code__, {**fn.__globals__, **overrides},
                         fn.__name__, fn.__defaults__, fn.__closure__)
    local.__kwdefaults__ = fn.__kwdefaults__
    return MethodType(local, loop)


def _strict_played(actor, used):
    try:
        actor._wait(lambda: not actor._on(act.CARDS), act.CARDS_TIMEOUT, "三张宝具确认")
    except act.TimedOut as exc:
        raise TaskError("battle.timeout", "三张宝具未全部选中，已停止自动补卡。") from exc


class _Battle:
    def __init__(self, loop, root):
        self.loop, self.root = loop, root
        self.fired = False
        self.authorized = False

    def select(self, frame, templates, spec, pick, pictures=None, other=None, defer=False):
        for anchor in support.rows(frame, templates, spec):
            if _borrowed(frame, anchor):
                self.authorized = True
                return spec["tap"][0], anchor + spec["tap"][1]
        return None

    def run_actions(self, actor, actions, alive, run):
        seq = list(actions)
        if self.fired and seq:
            raise TaskError("battle.timeout", "首回合未击杀，已保留现场并停止。")
        if any(isinstance(a, act.CommandSpell) for a in seq):
            raise TaskError("battle.timeout", "枪柱α专用队伍禁止使用令咒。")
        if not any(isinstance(a, (act.NP, act.Cards)) for a in seq):
            return run(actor, seq, alive)
        if ([a.servant for a in seq if isinstance(a, act.NP)] != [1, 2, 3]
                or any(a.slots for a in seq if isinstance(a, act.Cards))):
            raise TaskError("battle.timeout", "宝具顺序不是 1、2、3，已停止自动出卡。")
        self.fired = True
        actor.np_pause = 1.1
        actor._played = MethodType(_strict_played, actor)
        return run(actor, seq, alive)

    def attach(self, *, rotating=False):
        loop, root = self.loop, self.root
        # TasksApi.start_task remembers is_pillar, then drops team.quest
        # for "start here". The quest ID was checked in _asked_team first.
        here = loop.team.quest is None and loop.pillar
        check = replace(loop.team, quest=_expected().quest) if here else loop.team
        # The original file has already passed _asked_team and _validate.
        # Only the rotation planner may request a transient party edit.
        _validate(replace(check, edit_party=False) if rotating else check)
        _until_found(loop, campaign=True)
        _check_bonds(root,loop.team.servants,loop=loop)
        if not rotating:
            _check_party(loop, root)
        loop.team = replace(loop.team, teapot=False, stormpod=False, leftover_ap=False,
                            bond_stop=True, bond_ignore=())
        loop.spare = False
        loop.np_pause = 1.1
        loop.swap = None
        if not getattr(loop, "_care_bond", False):
            loop.lanterns = [0] * 6
            loop.team = replace(loop.team, lanterns=(0,) * 6)
        loop._support_scroller = _private_method(
            loop, "_support_scroller", SUPPORT_STEP=315, SUPPORT_SAFE=420, SUPPORT_DRAG=(90, 385))
        loop._support_swipe = _private_method(loop, "_support_swipe", SUPPORT_SWIPE_TIME=.68)
        mumu_scroll.setup(loop, _private_method)
        loop._choose_support = _private_method(loop, "_choose_support", SCROLLS=24, find_support=self.select)
        install_speed(loop, campaign=True)
        note = loop._note_results
        handle = loop._handle
        pick_apple = loop._pick_apple

        def gold(apple, rect):
            if apple != "gold" or "gold" not in loop.team.apples:
                raise TaskError("apple.none", "未选择金苹果，已停止补充体力。")
            return pick_apple(apple, rect)


        def results(kind, read):
            result = note(kind, read)
            # Care handles MAX, selected Lanterns and per-place exceptions
            # after correcting the raw grid. Only standalone runs use this fallback.
            if kind == "bond" and read and not getattr(loop, "_care_bond", False):
                for place, info in zip(loop._own_places(), read[1] or ()):
                    if place not in (5, 6) or not isinstance(info, dict):
                        continue
                    level = info.get("level")
                    if info.get("max") == 1 or (type(level) is int and level >= 9):
                        raise TaskError("bond.care", f"{loop.team.servants[place-1]}已满绊或达到 9 绊，已停止。")
            return result

        def guarded(found, screen, first, scrolled):
            if found == "party" and not rotating:
                screen = _check_party(loop, root)
                self.authorized = True
            elif found == "support.list":
                self.authorized = False
                if loop.support is None or loop.support.otherwise != "stop":
                    raise TaskError("support.none", "未启用指定助战筛选，已停止。")
            elif found in ("results", "bond", "drops", "run.again"):
                self.authorized = False
                self.fired = False
            elif found in ("battle.command", "battle.cards"):
                if not self.authorized:
                    raise TaskError("battle.timeout", "未实时核对本场队伍或助战，请回到队伍确认页。")
                token = _CURRENT.set(self)
                try:
                    return handle(found, screen, first, scrolled)
                finally:
                    _CURRENT.reset(token)
            return handle(found, screen, first, scrolled)

        loop._pick_apple = gold
        loop._handle = guarded
        loop._note_results = results


def install(root):
    """Opt in by the dedicated team name. Safe to call repeatedly at startup."""
    if getattr(QuestLoop, "_medusa_installed", False):
        return
    if not getattr(QuestLoop, "_care_installed", False):
        raise RuntimeError("请先加载养成模块")
    root = Path(root).resolve()
    native_run, native_act = QuestLoop.run, act.Actor.run
    asked = TasksApi._asked_team

    @wraps(asked)
    def asked_team(api, file, data=None):
        team = asked(api, file, data)
        from .support_proof import requirements
        try:
            proof = requirements(team)
        except ValueError as exc:
            raise ApiError(400, "error.task.team", str(exc)) from exc
        if team.name in _NAMES or (isinstance(file, str) and Path(file).name in _FILES):
            if proof:
                raise ApiError(400, "error.task.team", "专队匹配器不支持额外的智能助战条件。")
            if team.name not in _NAMES:
                raise ApiError(400, "error.task.team", "专用队伍已被改名，请恢复原始配置。")
            try:
                _validate(team)
            except TaskError as exc:
                raise ApiError(400, "error.task.team", exc.detail) from exc
        return team


    @wraps(native_run)
    def run(loop):
        from .rotation import current
        from .support_proof import bind
        bind(loop, root)
        rotation = current(loop)
        if loop.team.server == "CH" and getattr(loop, "pillar", False):
            # QuestLoop decides when the opening is active. Never schedule
            # free-running taps that could spill over into command selection.
            loop._skip_opening = _private_method(loop, "_skip_opening", OPENING_EVERY=.15)
        if loop.team.name in _NAMES:
            _Battle(loop, root).attach(rotating=rotation is not None)
        elif loop.team.server == "CH":
            _until_found(loop)
            if loop.support is not None:
                if not getattr(loop, "_era_support_speed", None):
                    mumu_scroll.setup(loop, _private_method)
                install_speed(loop, campaign=False)
        if rotation is not None:
            rotation.bind(loop, root, medusa=loop.team.name in _NAMES)
        return native_run(loop)

    @wraps(native_act)
    def run_actions(actor, actions, alive=(True, True, True)):
        battle = _CURRENT.get()
        if battle is None or battle.loop.device is not actor.device:
            return native_act(actor, actions, alive)
        return battle.run_actions(actor, actions, alive, native_act)

    TasksApi._asked_team = asked_team
    QuestLoop.run = run
    act.Actor.run = run_actions
    QuestLoop._medusa_installed = True
