"""Recheck each borrowed servant's simulated requirements on the live CH list."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from types import FunctionType


@dataclass(frozen=True)
class Requirements:
    turns: int
    class_score: int
    grand_score: int
    attack: int
    grand_mlb: bool
    level: int
    np: int
    skills: tuple[int, ...]
    grand_normal: bool


def requirements(team):
    """The native team format preserves extension fields in Team.extra."""
    extra = getattr(team, 'extra', None) or {}
    if 'supportProof' not in extra:
        return None
    data = extra['supportProof']
    fields = {'version', 'turns', 'verified', 'classScore', 'grandScore', 'attackBonus', 'grandMlb'}
    if (not isinstance(data, dict) or set(data) - fields
            or data.get('verified') is not True or type(data.get('version')) is not int or data['version'] != 1
            or type(data.get('turns')) is not int or data['turns'] not in (1, 2, 3)
            or type(data.get('classScore')) is not int or not 0 <= data['classScore'] <= 62
            or type(data.get('grandScore')) is not int or not 0 <= data['grandScore'] <= 16
            or type(data.get('attackBonus', 0)) is not int or data.get('attackBonus', 0) not in (0, 20, 40, 60, 75, 90, 100)
            or type(data.get('grandMlb', False)) is not bool):
        raise ValueError('助战星图或攻击加成条件无效，请重新模拟队伍。')
    choice = team.support
    if (team.server != 'CH' or not choice or not choice.servant or choice.first or choice.ce_only
            or not choice.check_level or not choice.check_np or not choice.check_skills
            or choice.otherwise != 'stop' or not team.support_place
            or team.support_place > len(team.servants) or team.servants[team.support_place-1] != choice.servant
            or (data['grandScore'] and not choice.grand)
            or (data.get('grandMlb') and not (choice.grand and choice.grand.normal))
            or sum(len(wave) for wave in team.plan.waves) != data['turns']):
        raise ValueError('已模拟的助战条件、位置或回合数不符，请重新模拟队伍。')
    # Native support_levels defaults absent NP to 1 and absent skills to 10.
    # Require explicit simulated ranks before accepting any normalized pick.
    sim = extra.get('sim')
    units = sim.get('units') if isinstance(sim, dict) else None
    place = team.support_place
    unit = units[place-1] if isinstance(units, list) and 1 <= place <= len(units) else None
    if not isinstance(unit, dict):
        raise ValueError('缺少已模拟的助战练度，请重新模拟队伍。')
    level, np, skills = unit.get('level'), unit.get('np'), unit.get('skills')
    if (type(level) is not int or not (100 if choice.grand else 1) <= level <= 120
            or type(np) is not int or not 1 <= np <= 5
            or not isinstance(skills, list) or len(skills) != 3
            or any(type(n) is not int or not 1 <= n <= 10 for n in skills)):
        raise ValueError('已模拟的助战等级、宝具或技能无效，请重新模拟队伍。')
    return Requirements(data['turns'], data['classScore'], data['grandScore'],
                        data.get('attackBonus', 0), data.get('grandMlb', False),
                        level, np, tuple(skills), bool(choice.grand and choice.grand.normal))


def _verify(frame, anchor, spec, pick, icons, needed, root):
    """No cross-row combination. An unknown required value never qualifies."""
    from witchalice.flows import support
    from Launcher import support_equipment
    import cv2

    cls = grand = attack = 0
    try:
        if needed.class_score or needed.grand_score:
            from Launcher import support_boards
            scores = support_boards.inspect(frame, anchor, spec, root)
            if needed.class_score:
                cls = scores.get('classScore')
                if type(cls) is not int or not needed.class_score <= cls <= 62:
                    return None
            if needed.grand_score:
                grand = scores.get('grandScore')
                if type(grand) is not int or not needed.grand_score <= grand <= 16:
                    return None
        if needed.attack:
            attack = support_equipment._attack_bonus(frame, anchor, root)
            if type(attack) is not int or attack not in (20, 40, 60, 75, 90, 100) or attack < needed.attack:
                return None
        if needed.grand_normal or needed.grand_mlb:
            # Native Grand matching permits a swap between slots 1 and 3.
            # The simulated normal CE must be in the first strip even if
            # its MLB effect wasn't needed. Only then check any required star.
            box = support._box(spec, None, anchor, spec['grandSlots'][0])
            if not any(support._match_part(frame, pic, box, spec['margin'], spec['threshold'],
                                           tuple(spec['grandTrim'])) for pic in pick.grand.slots[0]):
                return None
            if (needed.grand_mlb and
                    support_equipment._mlb(frame, anchor, spec, icons['star'], True, slot=0) is not True):
                return None
    except (OSError, ValueError, TypeError, KeyError, AttributeError, IndexError, cv2.error):
        return None
    return cls, grand, attack


def find_row(frame, templates, spec, pick, pictures=None, other=None, defer=False, *, needed, root):
    """Use the complete native matcher per row, including portrait, NP, CE and both skill displays."""
    from witchalice.flows import support
    from witchalice.flows.quest import TaskError

    fn = support.find
    if 'rows' not in fn.__code__.co_names or pick.servant is None or (needed.grand_score and not pick.grand):
        raise TaskError('support.none', '无法逐行核验已模拟助战，已停止。')
    # Local globals keep parallel devices and the native module independent.
    # OCR costs are incurred only after every native constraint passes.
    env = dict(fn.__globals__)
    match = FunctionType(fn.__code__, env, fn.__name__, fn.__defaults__, fn.__closure__)
    for anchor in support.rows(frame, templates, spec):
        env['rows'] = lambda *args, y=anchor: (y,)
        point = match(frame, templates, spec, pick, pictures, other, defer)
        if point is None:
            continue
        if point != (spec['tap'][0], anchor + spec['tap'][1]):
            raise TaskError('support.none', '助战点击行与识别行不一致，已停止。')
        # The engine may have started on the append panel. Use its native
        # same-row correspondence before looking up the skill-panel scores.
        shown = ((frame, anchor) if other is None
                 else support._shown_as(frame, other, templates, spec, anchor, 'skills'))
        if shown is None:
            continue
        evidence = _verify(shown[0], int(shown[1]), spec, pick, pictures, needed, root)
        if evidence is not None:
            return point, evidence
    return None, None


def bind(loop, root):
    from witchalice.flows.quest import TaskError
    try:
        needed = requirements(loop.team)
    except ValueError as exc:
        raise TaskError('support.none', str(exc)) from exc
    if not needed:
        return
    pick = loop.support
    # Teams.pick represents NP1 and skill level 1 as 0 (no higher minimum).
    # A 0 must never satisfy an unknown or higher simulated requirement.
    if (not pick or pick.name == 'first' or pick.servant is None
            or type(pick.level) is not int or pick.level != needed.level
            or type(pick.np) is not int or pick.np != (needed.np if needed.np > 1 else 0)
            or pick.skills != tuple(n if n > 1 else 0 for n in needed.skills)
            or bool(loop.team.support.grand) != bool(pick.grand)
            or pick.otherwise != 'stop' or (needed.grand_score and not pick.grand)
            or ((needed.grand_normal or needed.grand_mlb) and not (pick.grand and pick.grand.slots[0]))):
        raise TaskError('support.none', '未能加载实际助战的练度、星图或礼装条件。')
    loop._era_requirements = needed
    loop._era_support_root = Path(root)
    loop._era_support_checked = False
    handle = loop._handle

    def guarded(found, screen, first, scrolled):
        if found in ('support.list', 'drops', 'results', 'bond', 'run.again'):
            loop._era_support_checked = False
        if found in ('party', 'party.edit', 'battle.command', 'battle.cards') and not loop._era_support_checked:
            raise TaskError('support.none', '本场助战尚未核验，请从助战列表开始。')
        return handle(found, screen, first, scrolled)

    loop._handle = guarded
