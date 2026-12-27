"""Eligibility to probe another loan on a shared frame. Never a selection or a tap."""
from __future__ import annotations

import json
from pathlib import Path

from witchalice.files.team import parse
from .support_proof import requirements


def _key(data):
    # Python dictionary equality treats True, 1 and 1.0 as interchangeable.
    return json.dumps(data, sort_keys=True, allow_nan=False, separators=(',', ':'))


def _without_reserves(data):
    """Only the two inactive positions may be filled by a runtime substitution."""
    sim = data['sim']
    # teamOf omits known. A reserve edit pads it with nulls up to slot 5/6.
    # Compare the same four positions without weakening any populated entry.
    known = sim.get('known', [])
    if not isinstance(known, list) or len(known) > 6:
        raise ValueError('Invalid simulation roster')
    front = known[:4]
    front.extend([None] * (4 - len(front)))
    return {**data, 'servants': data['servants'][:4],
            'sim': {**sim, 'units': sim['units'][:4], 'known': front}}


def _board_ok(board, proof):
    if not isinstance(board, dict) or board.keys() - {'squares', 'grand', 'stats'}:
        return False
    for field, score, end in (('squares', proof.class_score, 62), ('grand', proof.grand_score, 16)):
        ids = board.get(field, [])
        if (not isinstance(ids, list) or len(ids) > score
                or not all(type(i) is int and 1 <= i <= end for i in ids)
                or len(set(ids)) != len(ids)):
            return False
    stats = board.get('stats', [])
    # List evidence can only certify the borrowed class score (stat type 1).
    if stats == []:
        return True
    if not isinstance(stats, list) or len(stats) != 1:
        return False
    row = stats[0]
    return (isinstance(row, list) and len(row) == 3 and all(type(n) is int for n in row)
            and row[0] > 0 and row[1:] == [1, proof.class_score])


def _gear_ok(choice, unit, proof):
    grand = choice.grand
    if grand and (choice.ce or choice.max_limit_break):
        return False
    normal = grand.normal if grand else choice.ce
    if 'ce' in unit and unit['ce'] != normal:
        return False
    if 'ceMlb' in unit and type(unit['ceMlb']) is not bool:
        return False
    if not normal:
        # teamOf writes a default ceMlb even when there is no normal CE.
        return not (proof.grand_mlb or choice.max_limit_break)
    return unit.get('ceMlb') is (proof.grand_mlb if grand else choice.max_limit_break)


def _signature(candidate, data):
    from .campaign import _FILES, _NAMES

    saved, original = candidate.data, candidate.team
    planned, edit = getattr(saved, 'edit', False), getattr(data, 'edit', False)
    if (candidate.one_turn is not True or type(planned) is not bool or type(edit) is not bool
            or (planned and not edit)
            or not isinstance(data, dict) or not isinstance(saved, dict)
            or original.name in _NAMES or Path(candidate.file).name in _FILES
            or original != parse(saved)):
        return None
    # A reserve draft does not replace the proof held by Rotation.bind.
    # Match its original commands, loan and equipment before comparing it
    # against another *effective* draft (including both actual reserves).
    if data is not saved and _key(saved) != _key(data):
        if not edit or _key(_without_reserves(saved)) != _key(_without_reserves(data)):
            return None
    team = parse(data) if data is not saved else original
    proof = requirements(team)
    if (not proof or proof.turns != 1 or proof != requirements(original)
            or team.server != 'CH' or not team.quest or not team.quest.id or not team.quest.war
            or len(team.servants) != 6 or not all(team.servants)
            or team.swap_on or team.swap_auto or team.support.check_appends
            or data.get('eraSimulationFailed', False) is not False
            or data.get('eraReviewRequired', False) is not False
            or data.get('eraSortieWarnings') or 'eraTrial' in data
            or len(team.plan.waves) != 1 or len(team.plan.waves[0]) != 1):
        return None
    slot = team.support_place - 1
    sim = data['sim']
    units = sim['units']
    unit = units[slot]
    if (type(data['supportPlace']) is not int or data['supportPlace'] != team.support_place
            or _key(unit) != _key(saved['sim']['units'][slot])
            or _key(data['supportProof']) != _key(original.extra['supportProof'])
            or 'panelAtk' in data or 'panelAtk' in sim
            or any(isinstance(m, dict) and 'panelAtk' in m for m in units)
            or not _gear_ok(team.support, unit, proof)):
        return None
    appends = unit.get('appends', [])
    if (not isinstance(appends, list) or len(appends) > 5
            or any(type(n) is not int or n != 0 for n in appends)
            or ('board' in unit and not _board_ok(unit['board'], proof))
            or ('bond' in unit and (type(unit['bond']) is not int or not 0 <= unit['bond'] <= 15))):
        return None
    # Keep every other raw field, including future extensions, CE identities,
    # the other five units, art, run settings, master and exact turn order.
    shared = dict(data)
    del shared['name']
    variable = {'classScore', 'grandScore', 'attackBonus', 'grandMlb'}
    shared['supportProof'] = {k: v for k, v in data['supportProof'].items() if k not in variable}
    ranks = {'level', 'np', 'board', 'bond'}
    if proof.grand_normal:
        ranks.add('ceMlb')  # each candidate has its own verified Grand MLB flag
    kept = units.copy()
    kept[slot] = {k: v for k, v in unit.items() if k not in ranks}
    shared['sim'] = {**sim, 'units': kept}
    return planned, edit, team.edit_party, _key(shared)


def compatible(base, other, base_data, other_data):
    """Return only a scan hint. The selected candidate still needs its own live checks."""
    try:
        first = _signature(base, base_data)
        return first is not None and first == _signature(other, other_data)
    except (AttributeError, IndexError, KeyError, TypeError, ValueError, OverflowError, RecursionError):
        return False
