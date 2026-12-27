"""Per-device rotation bookmarks, stored in the active account's local directory.

Only team references, modification times and a common AP budget are saved.
Loading never grants party edits, unlimited refills, shutdown, or a task start.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile
import threading

from Campaign import campaign, rotation
from witchalice_app.api_error import ApiError

_LOCK = threading.RLock()
_FIELDS = {"id", "expectedAccount"}
_MAX = 20


def _require(condition, message="轮换预设格式不正确，请重新检查。"):
    if not condition:
        raise ApiError(400, "error.task.team", message)


def _scope(app, args):
    active, device = args["expectedAccount"], args["id"]
    _require(isinstance(device, str) and 1 <= len(device) <= 256 and app.store.device(device)
             and isinstance(active, str) and re.fullmatch("[a-zA-Z0-9_-]{1,128}", active)
             and active == app.accounts.active_id, "账号或设备已切换，请重新选择。")
    config = Path(app.data_dir).absolute()
    folder = config / "accounts" / active
    _require(config.name == "config" and folder.resolve(strict=True) == folder
             and Path(app.accounts.account_dir(active)).resolve(strict=True) == folder)
    identity, server, revision = rotation.context(app, device)
    path = folder / ("rotation-" + identity + ".json")
    _require(not path.is_symlink() and path.resolve() == path)
    return path, identity, server, revision


def _name(value):
    _require(isinstance(value, str) and value == value.strip() and 1 <= len(value) <= 48
             and not re.search(r"[\x00-\x1f]", value), "请输入 1～48 个字符的预设名。")


def _validate(value):
    _require(isinstance(value, dict) and set(value) == {"name", "teams", "stamps", "budget", "scan"}
             and value["scan"] in ("hybrid", "page", "full"))
    _name(value["name"])
    names, stamps, budget = value["teams"], value["stamps"], value["budget"]
    _require(isinstance(names, list) and 2 <= len(names) <= _MAX and isinstance(stamps, dict)
             and all(isinstance(n, str) and n.endswith(".json") and len(n) <= 255
                     and not re.search(r'[\\/:*?"<>|\x00-\x1f]', n) for n in names)
             and len(set(n.casefold() for n in names)) == len(names) and stamps.keys() == set(names)
             and all(type(t) in (float, int) and t > 0 and math.isfinite(t) for t in stamps.values()))
    _require(isinstance(budget, dict) and set(budget) == {"times", "apples", *rotation.BOOL}
             and all(type(budget[k]) is bool for k in rotation.BOOL)
             and type(budget["times"]) is int and budget["times"] in range(1000)
             and isinstance(budget["apples"], list) and all(k in rotation.FRUIT for k in budget["apples"])
             and len(set(budget["apples"])) == len(budget["apples"])
             and (budget["times"] or not budget["leftoverAp"]), "补给设置有误，只支持四种苹果。")


def _read(path, owner):
    if not path.exists():
        return [], ""
    _require(path.is_file() and path.stat().st_size < 1_000_000)
    raw = path.read_bytes()
    data = json.loads(raw.decode())
    _require(isinstance(data, dict) and data.get("owner") == owner and data.get("version") == 1)
    items = data.get("items")
    _require(isinstance(items, list) and len(items) <= _MAX)
    for row in items:
        _validate(row)
    _require(len({p["name"] for p in items}) == len(items))
    return items, hashlib.sha256(raw).hexdigest()


def _catalog(app, server):
    status = app.call("era.status", {}) if server == "CH" else {}
    record = status.get("bond15") or {}
    known = (record.get("accountId") == app.accounts.active_id and record.get("server") == server
             and isinstance(record.get("names"), list))
    excluded = set(record["names"]) if known else set()
    if excluded:
        from care.integration import _catalog as servants
        from care.settings import post_defaults
        from Campaign.substitution import route
        catalog=servants(Path(__file__).resolve().parents[1])
        rules=status.get("post") or post_defaults({})
    groups, rows = [], {}
    for entry in app.store.snapshot().get("teams") or ():
        file = entry.get("file")
        team = app.teams.get(file)
        if (entry.get("error") or not team or team.server != server or not team.quest
                or not team.quest.id or not team.quest.war):
            continue
        idx = team.support_place
        s = team.support
        reason = ""
        # The parser preserves unmodelled top-level fields in extra. A display
        # name alone is not proof of approval: a renamed draft is still a draft.
        if team.extra.get("eraSimulationFailed", False) is not False:
            reason = "方案模拟未通过，不能加入轮换"
        elif team.extra.get("eraReviewRequired", False) is not False:
            reason = "方案草稿尚未复核"
        elif not s or s.first or s.ce_only or not s.servant or not idx or idx > 6:
            reason = "请指定助战核心"
        elif not 4 <= len(team.servants) <= 6 or not all(team.servants[:4]):
            reason = "请填齐前四个战斗位置"
        elif idx > len(team.servants) or team.servants[idx-1] != s.servant:
            reason = "助战位置与名字不符"
        elif team.swap_on or team.swap_auto:
            reason = "请先关闭动态替补"
        elif team.name in campaign._NAMES and not (campaign.BASE / "medusa.npz").is_file():
            reason = "本机缺少专队识别模板"
        elif len(team.servants) != 6 or not all(team.servants):
            from Campaign.reserves import _static, vacancies
            from witchalice.files.team import TeamError
            try:
                _static(app.teams.read(file), vacancies(team))
            except (TeamError, OSError, ValueError, TypeError, KeyError, AttributeError, IndexError):
                reason = "只能补齐单波固定 1T 或 2T 队伍的非战斗后排"
        if not reason and excluded:
            for pos,name in enumerate(team.servants,1):
                if name in excluded and pos!=idx:
                    try:
                        route(team,pos,catalog.get(name,(None,None))[1],15,rules,
                              exempt=status.get("at15Exempt", ()))
                    except ValueError as exc:
                        reason=str(exc)
                        break
        stamp = app.teams.stamp(file)
        if not stamp or stamp != entry.get("stamp"):
            reason = "文件已变更，请重新加载队伍"
        group = rotation._own(team)
        if group not in groups:
            groups.append(group)
        rows[file] = dict(stamp=stamp, reason=reason, group=groups.index(group),
                          edit=bool(team.edit_party or len(team.servants)!=6 or not all(team.servants)),
                          party=team.party if type(team.party) is int else None)
    return rows, known


def _save(app, args, scope, items, revision, catalog):
    path, owner, server, consent = scope
    _require(args["expectedScope"] == consent, "导入或账号信息已变化，请刷新后重新选择。")
    _require(args["revision"] == revision, "预设已在别处更新，请重新打开。")
    name = args["name"]
    _name(name)
    prior = next((item for item in items if item["name"] == name), None)
    op = args["operation"]
    _require(op in ("create", "replace", "remove") and (prior is None) == (op == "create"),
             "同名预设已存在，或要更新的预设已被移除。")
    result = [p for p in items if p["name"] != name]
    if op != "remove":
        value = dict(name=name, teams=args["teams"], budget=args["budget"], stamps=args["stamps"], scan=args["scan"])
        _validate(value)
        _require(len(result) < _MAX, "每台设备最多保存 20 个预设。")
        for f in value["teams"]:
            _require(f in catalog and not catalog[f]["reason"] and catalog[f]["stamp"] == value["stamps"][f],
                     "队伍已变更或不再适合轮换，请重新选择。")
        candidates, _ = rotation.plan(app, [dict(team=f, **value["budget"]) for f in value["teams"]])
        _require(all(c.team.server == server and app.teams.stamp(c.file) == value["stamps"][c.file]
                     for c in candidates), "保存时队伍发生变化，请刷新。")
        result.insert(0, value)
    raw = json.dumps(dict(version=1, owner=owner, items=result), ensure_ascii=False).encode()
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".rotation-", delete=False) as f:
            tmp = Path(f.name)
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        _require(scope == _scope(app, args) and _read(path, owner)[1] == revision, "预设状态已变化。")
        os.replace(tmp, path)
    finally:
        if tmp:
            tmp.unlink(missing_ok=True)
    return result, hashlib.sha256(raw).hexdigest()


def dispatch(app, name, args):
    _require(name in ("era.rotation.presets", "era.rotation.save") and isinstance(args, dict))
    fields = set(_FIELDS)
    if name == "era.rotation.save":
        fields.update(("name", "operation", "revision", "expectedScope"))
        if args.get("operation") != "remove":
            fields.update(("teams", "budget", "stamps", "scan"))
    _require(set(args) == fields)
    try:
        with _LOCK:
            scope = _scope(app, args)
            path, owner, server, consent = scope
            items, revision = _read(path, owner)
            catalog, known = _catalog(app, server)
            if name == "era.rotation.save":
                items, revision = _save(app, args, scope, items, revision, catalog)
            _require(scope == _scope(app, args), "账号或设备已切换。")
            old = hashlib.sha256(json.dumps([args['expectedAccount'],server,args['id']]).encode()).hexdigest()
            legacy = path.with_name('rotation-' + old + '.json')
            return dict(items=items, revision=revision, scope=consent, catalog=catalog, knownBond=known,
                        legacy=not items and not legacy.is_symlink() and legacy.is_file())
    except ApiError:
        raise
    except (KeyError, TypeError, OSError, ValueError, OverflowError, AttributeError, RecursionError) as exc:
        raise ApiError(400, "error.task.team", "无法核对本机预设，请检查当前账号和设备。") from exc
