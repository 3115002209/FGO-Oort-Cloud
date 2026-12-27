"""Enforce sortie limits in the RPC, saved-team and live device paths."""
from __future__ import annotations

from contextvars import ContextVar
from functools import wraps
from inspect import signature
from pathlib import Path
import re
from types import FunctionType

from witchalice.flows.quest import QuestLoop, TaskError
from witchalice.battle import act as actions_api
from witchalice.battle.act import Actor, CommandSpell
from witchalice_app.api_error import ApiError
from witchalice_app.tasks_api import TasksApi

FRUIT = frozenset(("gold", "silver", "blue", "copper"))
DENIED = frozenset({"revive", "revival", "revivewith", "revives", "continuerun", "continuebattle",
                    "revivemode", "battlecontinue", "autorevive", "resurrect", "continueondefeat",
                    "ondefeat", "retrybattle", "stonecontinue", "sealcontinue", "defeatcontinue",
                    "commandsealrevive", "quartzrevive", "resurrection", "续关", "复活"})
FAILURE = re.compile(r"(?:^|[._-])(?:lost|lose|defeat|defeated|failed|revive|revival|resurrect|wipe|gameover|continue)(?:$|[._-])", re.I)

# The native API also calls _asked_team for a read-only swap preview. Only
# real launches consult the account. The plan checker uses its own sim tier.
_PURPOSE = ContextVar("era_sortie", default=None)
_MAYALL = frozenset((4000753, *range(4000813, 4000819)))
_SPECTRUM = frozenset((4000758, *range(4000843, 4000849)))
_MAYALL_NAME = re.compile(r"^(?:马亚尔[·・ ]?永恒|メイオール[·・ ]?エタニティ)")
_MAX_PATHS = 128


def _mayall_steps(states, turn, number):
    """Follow original party slots through optional steps. Equal names are distinct."""
    for step in turn.do:
        if step.kind != "skill" and not step.swap:
            continue
        paths = set(states) if step.conditions or step.unless else set()
        for lineup, first, until in states:
            if step.kind == "skill" and not first:
                first = lineup[step.servant-1]
                if not first:
                    raise ValueError(f"第 {number} 回合无法确认首个使用技能的从者。")
                until = number + 5
            if step.swap:
                front, back = step.swap
                i, j = front-1, back+2
                if not lineup[i] or not lineup[j]:
                    raise ValueError(f"第 {number} 回合无法核对换人前后的从者位置。")
                changed = list(lineup)
                changed[i], changed[j] = changed[j], changed[i]
                lineup = tuple(changed)
            paths.add((lineup,first,until))
        if len(paths) > _MAX_PATHS:
            raise ValueError("条件换人的组合过多，无法核实宝具封印，请简化指令。")
        states = paths
    return states


def _mayall_plan(team):
    # Turn.np already includes all numbered entries of a native chain.
    # Waiting a turn cannot extend the seal. Check the earliest possible play.
    lineup = tuple(i if i <= 3 or i == team.support_place or
                   (i <= len(team.servants) and team.servants[i-1]) else 0
                   for i in range(1,7))
    states = {(lineup, 0, 0)}
    number = 0
    for wave in team.plan.waves:
        for turn in wave:
            number += 1
            # The opening is consumed once. An expired path cannot trigger
            # another seal and needs no further analysis.
            states = {s for s in states if not s[1] or number < s[2]}
            if not states:
                return
            if len(turn.branches) > _MAX_PATHS:
                raise ValueError("回合分支过多，无法核实宝具封印，请简化指令。")
            variants = turn.branches if turn.wait and turn.branches else (turn, *turn.branches)
            following = set()
            for branch in variants:
                free_np = any(pick and "np" in pick and
                              (i >= len(branch.chain) or branch.chain[i] == "card")
                              for i,pick in enumerate(branch.picks))
                for lineup, first, until in _mayall_steps(states, branch, number):
                    if first:
                        for pos in branch.np:
                            if lineup[pos-1] != first:
                                raise ValueError(f"第 {number} 回合第 {pos} 位宝具会被封印。"
                                                 f"请让宝具主攻先使用从者技能，或等到第 {until} 回合。")
                        if free_np:
                            raise ValueError(f"第 {number} 回合的自由指令卡可能选中被封印的宝具，请明确指定宝具从者。")
                    if branch.exits:
                        front, back = list(lineup[:3]), [p for p in lineup[3:] if p]
                        for pos in sorted(branch.exits):
                            front[pos-1] = back.pop(0) if back else 0
                        lineup = tuple(front + back + [0]*(3-len(back)))
                    following.add((lineup, first, until))
                    if len(following) > _MAX_PATHS:
                        raise ValueError("分支组合过多，无法核实宝具封印，请简化指令。")
            states = following


def _pillar_progress(app):
    """The same Decision IDs as detectedPillarCut in the simulator, from one active profile."""
    try:
        manager = app.accounts
        active = manager.active_id
        view = app.get_userdata(refresh=False)
        if (not active or manager is not app.accounts or manager.active_id != active
                or not isinstance(view, dict) or view.get("accountId") != active
                or view.get("parsedOnly") or not isinstance(view.get("dump"), dict)):
            return None
        progress = view.get("pillarProgress")
        if not isinstance(progress, dict):
            return None
        cut, cleared = progress.get("cut"), progress.get("cleared")
        if (type(cut) is not int or not isinstance(cleared, list)
                or not all(type(q) is int and 4000751 <= q <= 4000758 for q in cleared)
                or len(cleared) != len(set(cleared)) or cut != min(7, len(cleared))):
            return None
        return view["dump"].get("server"), cut
    except (ApiError, OSError, ValueError, RuntimeError, AttributeError, TypeError, KeyError):
        return None


def _pillar_id(quest):
    key = quest.get("id") if isinstance(quest, dict) else getattr(quest, "id", None)
    if type(key) is int and (4000751 <= key <= 4000758 or 4000801 <= key <= 4000848):
        return key
    return None


def _is_mayall(quest):
    key = _pillar_id(quest)
    # Older recorded routes can lack a quest id. A known pillar id always
    # takes priority over a user-edited label.
    if key is not None:
        return key in _MAYALL
    name = quest.get("name") if isinstance(quest,dict) else getattr(quest,"name",None)
    return isinstance(name,str) and bool(_MAYALL_NAME.match(name))


def _pillar_tiers(team):
    # Older finder teams can use distinct opening and field-effect tiers.
    # A higher field tier never turns off the first-skill seal.
    sim = team.extra.get("sim")
    def number(key):
        value = sim.get(key) if isinstance(sim, dict) else None
        return value if type(value) is int and 0 <= value <= 7 else 0
    return number("pillarN"), number("pillarWeakenN")


def _check_saved_opening(cached, raw):
    # Teams.get can still return the old parsed object when an external
    # editor changes the file. Do not compare an intentional inline draft
    # or a transient bench substitution with the original saved lineup.
    def relevant(quest):
        return _pillar_id(quest) is not None or _is_mayall(quest)

    if not (relevant(getattr(cached, "quest", None))
            or isinstance(raw, dict) and relevant(raw.get("quest"))):
        return
    from witchalice.files.team import TeamError, parse

    def opening(team):
        return team.server, team.quest, team.servants, team.support_place, team.plan, _pillar_tiers(team)

    try:
        if opening(cached) == opening(parse(raw)):
            return
    except (TeamError,ValueError,TypeError,KeyError,AttributeError,IndexError):
        pass
    raise ApiError(400,"error.task.team","柱战的本地队伍已更改，请重新加载并核对砍树档位和技能顺序。")


def check_pillar_group(teams, *, app=None, warnings=None):
    """A preview uses the draft. Launch verifies all positive tier assumptions in one lookup."""
    def issue(detail):
        if warnings is None:
            raise ApiError(400, "error.task.team", detail) from None
        warnings.append(detail)

    progress = None
    for team in teams:
        quest = getattr(team, "quest", None)
        key = _pillar_id(quest)
        mayall = _is_mayall(quest)
        if key is None and not mayall:
            continue
        opening, field = _pillar_tiers(team)
        def opening_warning():
            try:
                _mayall_plan(team)
            except ValueError as exc:
                issue("术柱马亚尔按 0～1 树保护。首名施技从者会封印其他从者（含替补）的宝具 5 回合。"
                      + str(exc))
        if mayall and opening < 2:
            opening_warning()
        required = max(opening, field, 4 if key in _SPECTRUM else 0)
        if app is None or not required:
            continue
        if progress is None:
            progress = _pillar_progress(app)
        title = "术柱马亚尔" if mayall else "柱战"
        if progress is None or progress[0] != team.server:
            issue(f"{title}的个人决断进度未确认。请更新当前账号和区服的用户数据后重新模拟。")
        elif progress[1] < required:
            issue(f"{title}当前个人决断为 {progress[1]} 档，队伍模拟需要 {required} 档。"
                  "请按当前档位重新模拟后出击。")
        if (warnings is not None and mayall and opening >= 2
                and (progress is None or progress[0] != team.server or progress[1] < 2)):
            opening_warning()


def check_fruit(apples):
    if apples is None:
        return
    if not isinstance(apples, (tuple, list)):
        raise ApiError(400, "error.api.args")
    if any(not isinstance(fruit, str) or fruit not in FRUIT for fruit in apples):
        raise ApiError(400, "era.quartz")
    if len(set(apples)) != len(apples):
        raise ApiError(400, "error.api.args")


def check_payload(value, depth=0):
    if depth > 32:
        raise ApiError(400, "error.api.args")
    if isinstance(value, dict):
        for key, val in value.items():
            norm = re.sub(r"[\s._-]", "", str(key)).casefold()
            if norm == "apples":
                check_fruit(val)
            if norm in DENIED and val not in (False, None, "", "stop", "pause", "off", "never"):
                raise ApiError(400, "era.revive")
            if norm == "spell" and val not in ("np", "heal"):
                raise ApiError(400, "era.revive")
            if isinstance(val, (dict, list, tuple)):
                check_payload(val, depth+1)
    elif isinstance(value, (tuple, list)):
        for item in value:
            check_payload(item, depth+1)


def stop():
    raise TaskError("battle.timeout", "战斗未通过。禁止圣晶石、令咒续关，未发送续关操作。")


def check_review(team, warnings=None):
    """Only explicit simulation and review warnings can be acknowledged."""
    if not isinstance(team, dict):
        return
    check_payload(team)
    if "eraTrial" in team:
        raise ApiError(400, "error.task.team", "试编队只能使用专用入口，不可用于实战或队列。")
    for key, code, message in (
            ("eraSimulationFailed", "era.simulationFailed", "模拟伤害未通过，实战可能无法按计划通关。"),
            ("eraReviewRequired", "era.review", "队伍尚未完成复核，请确认从者、礼装、助战和操作顺序。")):
        value = team.get(key, False)
        if type(value) is not bool:
            raise ApiError(400, "error.api.args")
        if value:
            if warnings is None:
                raise ApiError(400, code)
            warnings.append(message)
    extra = team.get("eraSortieWarnings", [])
    if not isinstance(extra, list) or any(not isinstance(s, str) or not s.strip() for s in extra):
        raise ApiError(400, "error.api.args")
    if extra:
        if warnings is None:
            raise ApiError(400, "era.review")
        warnings.extend(s.strip() for s in extra)


def reviewed(app, file, data=None, *, warnings=None):
    """The saved team's warnings remain in force even when running an inline copy."""
    check_review(data, warnings)
    cached = app.teams.get(file) if isinstance(file,str) else None
    if cached:
        try:
            saved = app.teams.read(file)
            check_review(saved, warnings)
            _check_saved_opening(cached, saved)
            # A file can be edited outside the app while a confirmation is
            # open. Only acknowledge the same parsed plan that will run.
            if warnings is not None and cached != app.teams.check(saved):
                raise ApiError(409, "error.task.team", "本地队伍已更改，请重新加载并核对。")
        except (ValueError, OSError) as exc:
            raise ApiError(400, "error.task.team", file) from exc


def run_limit_reached(loop):
    """No more entries after the requested number of drop screens.

    Some raids go straight back to a map without presenting run.again.
    An explicit leftover-AP pass still follows the native no-refill policy.
    """
    team = getattr(loop, "team", None)
    count = getattr(team, "times", None)
    runs = getattr(getattr(loop, "result", None), "runs", None)
    return (type(count) is int and count > 0 and type(runs) is int and runs >= count
            and getattr(team, "leftover_ap", False) is not True)


def _raid_entry(loop):
    if not getattr(loop, "pillar", False) or getattr(getattr(loop, "team", None), "server", None) != "CH":
        return False
    # Native "start here" drops the quest but retains the pillar flag.
    target = getattr(loop.team, "quest", None)
    return target is None or (getattr(target, "war", None) == 407
                              and 4000801 <= (_pillar_id(target) or 0) <= 4000848)


def install():
    if getattr(QuestLoop, "_era_no_revive", False):
        return
    asked, start, queue = TasksApi._asked_team, TasksApi.start_task, TasksApi.start_queue
    swap_preview = TasksApi.swap_preview
    handle, pick, leave = QuestLoop._handle, QuestLoop._pick_apple, QuestLoop._leave
    act, hurry = Actor.run, Actor.hurrying
    sig = signature(start)
    # Keep the native positive screen check, "when" predicate, cancellation
    # and layout target. Only change the interval inside a skill wait.
    skill_wait = ContextVar("era_skill_wait", default=None)
    quick_hurry = FunctionType(hurry.__code__, {**hurry.__globals__, "HURRY_EVERY": .15},
                               hurry.__name__, hurry.__defaults__, hurry.__closure__)
    quick_hurry.__kwdefaults__ = hurry.__kwdefaults__

    def quick_skill_wait(method):
        @wraps(method)
        def wait(actor, *args, **kwargs):
            token = skill_wait.set(actor)
            try:
                return method(actor, *args, **kwargs)
            finally:
                skill_wait.reset(token)
        return wait

    @wraps(asked)
    def checked(app, file, data=None):
        if data is not None:
            check_payload(data)
        team = asked(app, file, data)
        check_fruit(getattr(team, "apples", ()))
        purpose = _PURPOSE.get()
        if callable(purpose):
            purpose(app, file, team)
        elif purpose == "launch":
            check_pillar_group((team,), app=app)
        elif purpose not in ("swap", "inspect") and file == "preview.json" and data is not None:
            check_pillar_group((team,))
        return team

    @wraps(swap_preview)
    def preview_swap(app, *args, **kwargs):
        token = _PURPOSE.set("swap")
        try:
            return swap_preview(app, *args, **kwargs)
        finally:
            _PURPOSE.reset(token)

    @wraps(start)
    def launch(app, *args, **kwargs):
        from .sortie import claim
        bound = sig.bind(app, *args, **kwargs).arguments
        check_fruit(bound.get("apples"))
        attempt = claim(app, {k:v for k,v in bound.items() if k != "self"})
        reviewed(app, bound.get("team"), bound.get("data"), warnings=attempt.warnings if attempt else None)
        token = _PURPOSE.set(attempt.verify if attempt else "launch")
        try:
            return start(app, *args, **kwargs)
        finally:
            _PURPOSE.reset(token)

    @wraps(queue)
    def enqueue(app, id, entries, shutdown=False):
        check_payload(entries)
        if isinstance(entries,list):
            selections = []
            for item in entries:
                if isinstance(item,dict):
                    reviewed(app,item.get("team"),item.get("data"))
                    file = item.get("team")
                    if isinstance(file,str) and app.teams.get(file):
                        selections.append(app._asked_team(file,item.get("data")))
            check_pillar_group(selections,app=app)
        return queue(app, id, entries, shutdown=shutdown)

    @wraps(handle)
    def safe_handle(loop, found, screen, first, scrolled):
        if found in ("loading", "support.loading") and _raid_entry(loop):
            from .raid_closed import check
            if check(loop, screen):
                return None
        # Unknown battle screens never become a generic tap or a route restart.
        if (isinstance(found, str) and
                (FAILURE.search(found) or found.startswith("battle.") and
                 found not in ("battle.command", "battle.cards"))):
            stop()
        if found == "apple.confirm" and getattr(loop, "apple_picked", None) not in (*FRUIT, None):
            raise TaskError("apple.none", "没有确认苹果类型，已拦截体力回复。")
        # Let native dismiss the repeat prompt with NO, including bond checks.
        # A full transition to loading after drops may skip the prompt entirely.
        # Finish before a route lookup, another guest or any AP action.
        if found not in ("drops", "run.again", "results", "bond") and run_limit_reached(loop):
            return "done"
        if found == "party" and _raid_entry(loop):
            from .raid_notice import check
            if check(loop, screen):
                return None
        if found == "battle.command":
            # QuestLoop hands the initial command screen to fight(), which
            # then owns the whole battle. Stop before the first skill if the
            # equipped kit is unequivocally different from the saved one.
            from .battle_form import check_opening
            reason = check_opening(getattr(loop, "team", None), screen,
                                   getattr(loop, "readers", None), Path(__file__).resolve().parents[1])
            if reason:
                raise TaskError("battle.timeout", reason)
        return handle(loop, found, screen, first, scrolled)

    @wraps(leave)
    def safe_leave(loop, button, screen_id, *args, **kwargs):
        # A rotation that starts on the party page can ask for Back before
        # the native party handler. Never send it through a known modal.
        if button == "nav.back" and screen_id == "party" and _raid_entry(loop):
            from .raid_notice import check
            if check(loop, getattr(loop.device, "last", None)):
                return None
        # The initial party frame can precede a preset change, CE edits and
        # bond swaps. Only inspect the final frame before the native start tap.
        if button == "party.start" and screen_id == "party":
            from .party_gear import check_before_start
            reason = check_before_start(loop)
            if reason:
                raise TaskError("party.stuck", reason)
        return leave(loop, button, screen_id, *args, **kwargs)

    @wraps(pick)
    def safe_pick(loop, apple, rect):
        if apple not in FRUIT:
            raise TaskError("apple.none", "仅允许使用金、银、蓝、铜苹果。")
        return pick(loop, apple, rect)

    @wraps(hurry)
    def wait_for_results(actor, check, *args, **kwargs):
        # A queued "hurry" tap during the black transition can dismiss the
        # first settlement panel before the quest loop sees its bond rows.
        # Keep polling and cancellation, but leave post-card frames alone.
        if getattr(actor, "_era_cards_played", False):
            return check
        if skill_wait.get() is actor and getattr(actor.layout, "server", None) == "CH":
            return quick_hurry(actor, check, *args, **kwargs)
        return hurry(actor, check, *args, **kwargs)

    @wraps(act)
    def safe_actions(actor, actions, alive=(True, True, True)):
        # Preserve explicit in-battle NP/heal skills from manual team files.
        # Neither is a revival. Generated plans request no command spells.
        seq = tuple(actions)
        if any(isinstance(a, CommandSpell) and a.kind not in ("np", "heal") for a in seq):
            stop()
        # The stock actor fills an unacknowledged NP with ordinary cards
        # after five seconds. That can put a buffed attacker to permanent
        # sleep without firing. Never guess which NP was accepted.
        count = sum(isinstance(a, actions_api.NP) for a in seq)
        if not isinstance(actor, Actor):
            return act(actor, seq, alive)
        actor._era_cards_played = False
        if not count:
            result = act(actor, seq, alive)
            actor._era_cards_played = any(isinstance(a, actions_api.Cards) for a in seq)
            return result
        old_pause = actor.np_pause
        old_played = vars(actor).get("_played")
        def require_played(used):
            try:
                actor._wait(lambda: not actor._on(actions_api.CARDS),
                            actions_api.CARDS_TIMEOUT, "宝具出卡确认")
            except actions_api.TimedOut as exc:
                raise TaskError("battle.timeout", "未确认宝具出卡，已停止补卡。请核对已选宝具。") from exc
        try:
            actor.np_pause = max(old_pause or 0, 1.15 if count > 1 else .55)
            actor._played = require_played
            result = act(actor, seq, alive)
            actor._era_cards_played = True
            return result
        finally:
            actor.np_pause = old_pause
            if old_played is None:
                del actor._played
            else:
                actor._played = old_played

    TasksApi._asked_team = checked
    TasksApi.swap_preview = preview_swap
    TasksApi.start_task = launch
    TasksApi.start_queue = enqueue
    QuestLoop._handle = safe_handle
    QuestLoop._pick_apple = safe_pick
    QuestLoop._leave = safe_leave
    Actor.hurrying = wait_for_results
    Actor._skill_done = quick_skill_wait(Actor._skill_done)
    Actor._back_to_command = quick_skill_wait(Actor._back_to_command)
    Actor.run = safe_actions
    QuestLoop._era_no_revive = True
