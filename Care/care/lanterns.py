"""Account-local Lantern targets indexed by public servant ID, never a player copy."""
from __future__ import annotations

import json
from pathlib import Path

from .imports import latest_parsed, same_server, signature
from .planner import inactive


def defaults():
    return {"mode": "five", "target": 15, "targets": {}}


def validate(values):
    if (not isinstance(values, dict) or values.keys() != defaults().keys()
            or values["mode"] not in ("five", "selected")
            or not isinstance(values["targets"], dict)):
        raise ValueError("梦火名单格式异常")
    targets = values["targets"]
    if any(not isinstance(k, str) or not k.isascii() or not k.isdecimal()
           or len(k) > 10 or k.startswith("0") for k in targets):
        raise ValueError("从者图鉴编号无效")
    if any(type(v) is not int or not 11 <= v <= 15 for v in (values["target"], *targets.values())):
        raise ValueError("梦火目标须为 11～15 绊")
    return {**values, "targets": dict(targets)}


def positions(values):
    if (not isinstance(values, list) or any(type(v) is not int or not 1 <= v <= 6 for v in values)
            or len(set(values)) != len(values)):
        raise ValueError("15 绊豁免位置须为不重复的 1～6 号位")
    return sorted(values)


def target(rules, sid, star):
    if type(star) is not int or star not in range(6):
        return 0
    if rules["mode"] == "five":
        return rules["target"] if star == 5 else 0
    if type(sid) is not int or sid <= 0:
        return 0
    return rules["targets"].get(str(sid), 0)


def roster(app, expected, root: Path):
    """Reduce CH holdings to canonical identity, class, rarity and bond only."""
    from .integration import _catalog
    from .settings import _scope, _read

    scope = _scope(app)
    if expected != scope.folder.name:
        raise ValueError("账号已切换，请刷新名单")
    catalog = _catalog(root)
    info = json.loads((root / "assets/data/servant_info_CH.json").read_text("utf-8-sig"))
    by_id = {}
    for name, (sn, star) in catalog.items():
        if star in range(6):
            by_id.setdefault(int(sn), (name, star))
    cards = (_read(scope.folder / "roster.json") or {}).get("servants", {}).get("CH", {})
    path = latest_parsed(scope.folder)
    source = signature(path) if path else None
    data = _read(path) if path else None
    rows = {}

    def add(sid, level, cap):
        if type(sid) is not int or sid not in by_id:
            return
        name, star = by_id[sid]
        row = rows.setdefault(sid, dict(id=sid, name=name, rarity=star, level=None, cap=None,
                                         className=info.get(name, {}).get("class", "")))
        if type(level) is int and 0 <= level <= 15:
            row["level"] = max(row["level"] or 0, level)
        if type(cap) is int and 10 <= cap <= 15:
            row["cap"] = max(row["cap"] or 0, cap)

    if data is not None:
        summary = data.get("summary", {})
        owned = data.get("servants")
        if (not isinstance(owned, list) or summary.get("salvaged") or data.get("complete") is False
                or summary.get("servants", len(owned)) != len(owned) or not same_server(data, "CH")):
            raise ValueError("请更新当前国服账号的从者数据")
        for card in owned:
            if not inactive(card):
                add(card.get("svtId"), card.get("friendshipRank", card.get("bondLevel")), card.get("bondCap"))
        for card in data.get("collection", ()):
            sid = card.get("svtId")
            if sid in rows and not inactive(card):
                extra = card.get("friendshipExceedCount")
                cap = 10 + extra if type(extra) is int and extra in range(6) else None
                add(sid, card.get("friendshipRank", card.get("bondLevel")), card.get("bondCap", cap))
    for name, card in cards.items():
        if name not in catalog:
            continue
        sid = int(catalog[name][0])
        if data is None or sid in rows:
            add(sid, card.get("bondLevel"), card.get("bondCap"))
    for sid in scope.known(catalog):
        if sid in rows:
            add(sid, 15, 15)
    scope.check()
    if (scope.manager is not app.accounts or latest_parsed(scope.folder) != path
            or path and signature(path) != source):
        raise ValueError("账号资料已更新，请刷新名单")
    return dict(rows=sorted(rows.values(), key=lambda s: (-s["rarity"], s["name"], s["id"])))
