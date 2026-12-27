"""Read-only CH reserve selection. Never select, save, or launch a game party."""
from __future__ import annotations

from collections import Counter
from copy import copy, deepcopy
from dataclasses import replace
from itertools import combinations
import json
from pathlib import Path
from types import SimpleNamespace

from care.bond15 import History
from care.flow import active_snapshot
from care.imports import batch
from care.integration import _catalog
from witchalice.files.team import TeamError, parse, passengers
from witchalice_app.api_error import ApiError


def _require(ok, detail="无法核实账号和队伍资料，请刷新后重新选择。"):
    if not ok:
        raise ValueError(detail)


def _number(n, low, high):
    return type(n) is int and low <= n <= high


def _slot(seq, pos):
    return seq[pos-1] if len(seq) >= pos else None


def _static(data, slots):
    team = parse(data)
    reason = "只能替换国服单波固定 1T 或 2T 队伍中不参与战斗指令的第 5、6 位自有从者。"
    empty = vacancies(team)
    _require(team.server == "CH" and team.quest and team.quest.id and team.quest.war
             and 4 <= len(team.servants) <= 6 and all(team.servants[:4]) and team.support
             and empty <= set(slots)
             and _number(team.support_place, 1, 3) and not team.support.ce_only
             and team.support.servant == _slot(team.servants, team.support_place)
             and data.get("eraReviewRequired", False) is False
             and data.get("eraSimulationFailed", False) is False, reason)
    _require(not (team.swap_on or team.swap_auto or team.swap or team.swap_skip or team.swap_first)
             and len(team.plan.waves) == 1 and len(team.plan.waves[0]) in (1, 2), reason)
    turns = team.plan.waves[0]
    recorded = data["plan"]["waves"][0]["turns"]
    _require(len(recorded) == len(turns), reason)
    for turn, raw in zip(turns, recorded):
        _require(turn.np and not (turn.conditions or turn.exits or turn.branches or turn.wait or turn.picks)
                 and not any(k in raw for k in ("branches", "otherwise", "if", "only", "roll", "deck", "bar"))
                 and all(step.kind in ("skill", "master", "enemy") and not step.conditions
                         and not step.unless and not step.transform for step in turn.do), reason)
        if len(turns) == 2:
            # An implicit follow-up or an Order Change into either reserve
            # cannot prove the last two slots remain unused on turn two.
            _require(any(step.kind == "skill" for step in turn.do)
                     and all(not step.swap or step.swap[1] == 1 for step in turn.do),
                     "固定 2T 每回合都需指定从者技能和宝具，换人只能换入第 4 位。")
    unused = passengers(team)
    _require(all(pos in empty or pos in unused for pos in slots), reason)
    for pos in slots:
        _require(not _slot(team.lanterns, pos) and pos not in team.bond_ignore
                 and not isinstance(_slot(data.get("ces") or (), pos), dict)
                 and _slot(data.get("art") or (), pos) in (None, 1),
                 "替换位置有专属立绘、冠位礼装、梦火或忽略羁绊设置，请先人工核对。")
    return team


def vacancies(team):
    """Only actual empty cells, never a support slot or an existing servant."""
    return {p for p in (5,6) if p != team.support_place and _slot(team.servants,p) in (None,"")}


def _identities(root, catalog):
    # Names in the client database and in Atlas can legitimately differ. Both
    # must refer to one ID, class and original rarity. Never fuzzy-match a name.
    atlas = root/"assets/atlas/support/CN"
    rows = json.loads((atlas/"servants.json").read_text("utf-8-sig"))
    info = json.loads((root/"assets/data/servant_info_CH.json").read_text("utf-8-sig"))
    by_id = {sn: (name, cls.casefold(), star) for sn, name, cls, star, *_ in rows}
    unique = Counter(int(sn) for sn, _ in catalog.values())
    result = {}
    for name, (sn, star) in catalog.items():
        sid = int(sn)
        canon = info.get(name) or {}
        if sid not in by_id or unique[sid] != 1 or not _number(star, 1, 5):
            continue
        alias, cls, rarity = by_id[sid]
        if (cls and alias and cls == str(canon.get("class", "")).casefold()
                and str(canon.get("SN")) == str(sid) and star == rarity == canon.get("star")):
            result[sid] = (name, alias, cls, star)
    return result


def _local(app):
    # Keep the native settled-bond and COST calculations. The parsed snapshot
    # supplies the import side; an older raw login must never hide settlement.
    view = copy(app)
    view._login_profile = lambda server: None
    if hasattr(app, "atlas"):
        view.atlas = copy(app.atlas)

        def offline(*args, **kwargs):
            raise ValueError("缺少本地礼装资料")
        view.atlas._download_list = offline
    return view


def _settled(app, team, names):
    # known_bond enumerates only the first six slots, skipping the support.
    # Use detached, never-saved probes with no borrowed slot for candidates.
    out = {}

    def read(probe):
        for row in app.known_bond(probe):
            pos, name = row["place"], row["name"]
            _require(_number(pos, 1, len(probe.servants)) and pos != probe.support_place
                     and _slot(probe.servants, pos) == name and name not in out,
                     "结算羁绊与队伍位置不符。")
            out[name] = row
    read(team)
    for start in range(0, len(names), 6):
        read(replace(team, servants=tuple(names[start:start+6]), support_place=None))
    return out


def _bond(card, row):
    latest = card.bond
    if not _number(latest, 0, 15):
        return None, True
    if not row:
        return latest, False
    level, cap, full = row.get("level"), row.get("cap"), row.get("max")
    if (not _number(level, 0, 15) or not _number(cap, level, 15) or type(full) is not bool):
        return None, True
    # Bond never decreases. Retain the higher reading even when an import
    # is older than the latest run or the native roster was just restored.
    return max(latest, level), full or max(latest, level) >= cap


def _pool(app, root, history, team, slots, base, *, allow_at15=False):
    snapshot = active_snapshot(root, history)
    _require(snapshot.roster_complete, "从者快照不完整，请更新用户数据后再换人。")
    catalog = _catalog(root)
    identities = _identities(root, catalog)
    _require(all(n in catalog for n in team.servants if n), "无法确认原队从者的图鉴编号。")
    current = {int(catalog[n][0]) for n in (*team.servants, *base["servants"]) if n}
    thresholds = {}
    capped = history.known(catalog, thresholds=thresholds)
    copies = Counter(s.svt_id for s in snapshot.servants)
    groups = Counter((s.name, s.class_name.casefold(), s.rarity) for s in snapshot.servants)
    valid = {}
    for card in snapshot.servants:
        sid = card.svt_id
        if sid not in identities or card.storage is not False or copies[sid] != 1:
            continue
        name, alias, cls, star = identities[sid]
        if (card.name not in (name, alias) or card.class_name.casefold() != cls
                or not _number(card.rarity, 1, 5) or card.rarity != star
                or groups[(card.name, cls, star)] != 1):
            continue
        valid[name] = card
    names = [n for n, s in valid.items() if s.rarity<5 and s.svt_id not in current and s.svt_id not in capped
             and s.svt_id not in thresholds
             and s.can_enhance is True and _number(s.level, 1, 120) and _number(s.np_level, 1, 5)
             and _number(s.ascension, 0, 4)]
    readings = _settled(app, team, names)
    for pos in (5, 6):
        name = _slot(team.servants, pos)
        if name and name != _slot(base["servants"], pos):
            _require(name in valid and valid[name].rarity<5 and team.servants.count(name) == 1 and name not in base["servants"],
                     f"上次替补的第 {pos} 位已无法确认。")
    for pos in slots:
        old = _slot(team.servants, pos)
        if pos in vacancies(team):
            continue
        oldcard = valid.get(old)
        _require(oldcard is not None, f"第 {pos} 位不是唯一在主仓且可核对的从者。")
        bond, _ = _bond(oldcard, readings.get(old))
        sid = oldcard.svt_id
        if oldcard.rarity == 5:
            _require(allow_at15 is True and (sid in capped or bond == 15),
                     f"第 {pos} 位五星未确认满 15 绊或未获准更换。")
        else:
            _require(sid in capped or sid in thresholds or _number(bond,9,15),
                     f"第 {pos} 位尚未确认达到 9 绊。")
    candidates = []
    for name in names:
        bond, full = _bond(valid[name], readings.get(name))
        if not full and _number(bond, 0, 8):
            candidates.append((name, valid[name], bond))
    return sorted(candidates, key=lambda x: (-x[2], -x[1].level, -x[1].np_level, x[1].svt_id))


def _replace(data, slots, picks):
    new = deepcopy(data)
    sim = new.setdefault("sim", {})
    known = sim.setdefault("known", [])
    units = sim.get("units", [])
    art = new.get("art", [])
    _require(all(isinstance(seq, list) and len(seq) <= 6 for seq in (known, units, art)))
    for pos, (name, card, bond) in zip(slots, picks):
        while len(new["servants"]) < pos:
            new["servants"].append(None)
        new["servants"][pos-1] = name
        while len(known) < pos:
            known.append(None)
        known[pos-1] = dict(name=name, level=card.level, np=card.np_level,
                            limit=card.ascension, bondLevel=bond)
        if len(units) >= pos and units[pos-1] is not None:
            # Drop per-servant overrides, never transfer a previous servant's
            # skills, portrait, NP or bond to the replacement. Keep CE settings.
            unit = units[pos-1]
            allowed = {"level", "np", "skills", "appends", "limit", "bond", "bondLevel", "fou", "hpFou"}
            ce = {"ce", "ceId", "ceLevel", "ceMlb"}
            _require(isinstance(unit, dict) and unit.keys() <= (allowed | ce)
                     and (not unit.get("ce") or unit["ce"] == _slot(data.get("ces", []), pos)),
                     f"第 {pos} 位有无法确认的专属模拟配置，请先人工核对。")
            units[pos-1] = {k: v for k, v in unit.items() if k in ce} or None
    return new


def _choose(app, root, data, slots, pool, limit):
    from .campaign import _figures
    available, deltas = {}, {}

    def priced(team):
        costs = app._cost(team)
        _require(costs.get("unknown") == [] and _number(costs.get("total"), 0, 1000),
                 "从者或礼装 COST 无法核实。")
        return costs["total"]

    # A saved team with empty positions may not have a valid native COST
    # until all positions are populated. Never reject a complete proposal on
    # the basis of a partial team's temporary unknown slots.
    estimate_ok = len(slots)>1 and len(data["servants"])==6 and all(data["servants"])
    base = priced(data) if estimate_ok else 0
    for picks in combinations(pool, len(slots)):
        # Native COST adds the individual slots. Cache each possible change
        # and still recompute the complete proposed team before returning it.
        if estimate_ok:
            estimate = base
            for pos, pick in zip(slots, picks):
                key = pos, pick[0]
                if key not in deltas:
                    deltas[key] = priced(_replace(data, (pos,), (pick,))) - base
                estimate += deltas[key]
            if estimate > limit:
                continue
        new = _replace(data, slots, picks)
        cost = priced(new)
        if cost > limit:
            continue
        for name, card, _ in picks:
            if name not in available:
                available[name] = bool(_figures(root, str(card.svt_id)))
            if not available[name]:
                break
        else:
            parse(new)
            return dict(data=new, cost=cost, limit=limit, swaps=[
                dict(position=p, old=_slot(data["servants"], p), new=name,
                     bond=bond, level=card.level, np=card.np_level)
                for p, (name, card, bond) in zip(slots, picks)])
    raise ValueError("没有足够的未满 9 绊、立绘可核对且 COST 合规的低星后排，保留原队。")


def _same(a, b):
    return json.dumps(a, sort_keys=True, allow_nan=False) == json.dumps(b, sort_keys=True, allow_nan=False)


def _check_base(data, base):
    """Reconstruct precisely an earlier output, without trusting arbitrary overrides."""
    if _same(base, data):
        return
    slots, picks = [], []
    for pos in (5, 6):
        name = _slot(data["servants"], pos)
        if name != _slot(base["servants"], pos):
            kept = _slot(data["sim"]["known"], pos)
            _require(_number(kept["level"], 1, 120) and _number(kept["np"], 1, 5)
                     and _number(kept["limit"], 0, 4) and _number(kept["bondLevel"], 0, 8))
            card = SimpleNamespace(level=kept["level"], np_level=kept["np"], ascension=kept["limit"])
            slots.append(pos)
            picks.append((name, card, kept["bondLevel"]))
    _static(base, slots)
    _require(slots and _same(_replace(base, slots, picks), data),
             "临时队伍与原文件的差异超出已核对的后排位置。")


def plan(app, root, file, data, positions, *, device=None, base_data=None, allow_at15=False):
    """Return {data, swaps, cost, limit} for one saved team or raise ValueError.

    The caller owns any eventual save and pre-sortie verification. This
    function does not edit a team, connect a device, or authorize a run.
    """
    try:
        _require(isinstance(positions, (tuple, list, set, frozenset)) and 1 <= len(positions) <= 2
                 and all(_number(p, 5, 6) for p in positions) and len(set(positions)) == len(positions),
                 "只能选择不重复的第 5、6 位。")
        slots = tuple(sorted(positions))
        root = Path(root).resolve(strict=True)
        _require(isinstance(file, str) and file.endswith(".json") and Path(file).name == file
                 and ":" not in file and isinstance(data, dict) and Path(app.data_dir).absolute() == root/"config")
        accounts = app.accounts
        history = History.bind(root, accounts, accounts.active_id, "CH")
        _require(history is not None)
        source, stamp = batch(history.folder), app.teams.stamp(file)
        base = data if base_data is None else base_data
        _require(stamp and _same(app.teams.read(file), base), "队伍已更新，请重新读取。")
        _check_base(data, base)
        team = _static(data, slots)
        view = _local(app)
        pool = _pool(view, root, history, team, slots, base, allow_at15=allow_at15)
        limit, _ = app.cost_limit("CH", device)
        _require(_number(limit, 1, 500), "无法确认当前 COST 上限，请先核对设备和御主等级。")
        result = _choose(view, root, data, slots, pool, limit)
        history.check()
        # A completed battle can change the roster even without a new import.
        # Re-read the proposed names and the local cap history before returning.
        # A vacant slot can only be checked against the native battle plan
        # once populated. Reject any draft that uses it in a command.
        proposed = _static(result["data"],slots)
        _require(not vacancies(proposed),"未能补齐安全后排。")
        final = _settled(view, proposed, [])
        thresholds = {}
        capped = history.known(_catalog(root), thresholds=thresholds)
        for item in result["swaps"]:
            name = item["new"]
            card = next(s for n, s, _ in pool if n == name)
            _require(card.svt_id not in capped and card.svt_id not in thresholds
                     and _bond(card, final.get(name)) == (item["bond"], False),
                     "换人期间结算羁绊已变化，请重新核对。")
        _require(app.accounts is accounts and source == batch(history.folder)
                 and _same(app.teams.read(file), base) and app.teams.stamp(file) == stamp
                 and app.cost_limit("CH", device)[0] == limit, "换人期间账号、导入、队伍或 COST 状态改变。")
        history.check()
        return result
    except (TeamError, ApiError, OSError, RuntimeError, TypeError, KeyError, IndexError, AttributeError) as exc:
        raise ValueError("无法确认原队、后排身份或本地资料，已保留原队。") from exc
