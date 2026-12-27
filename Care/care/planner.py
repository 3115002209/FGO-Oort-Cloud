"""Read-only FGO enhancement planning. No UI, network, material consumption or writes.

load_local reads only this installation's parsed gameplay export and static Atlas files.
from_gameplay accepts a *full*, already decoded gameplay table, never a login
response or a delta. next_action nominates a target, not material IDs. A caller
must verify the displayed target, cap and available materials before each step.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import asdict, dataclass
from functools import lru_cache
import gzip
import json
from pathlib import Path
from typing import Literal
from . import grail as ruleset
from .imports import latest_parsed, same_server

ROOT = Path(__file__).resolve().parents[2]
Priority = Iterable[int | str]
Record = Mapping[str, object]


@dataclass(frozen=True, slots=True)
class Servant:
    instance_id: int
    svt_id: int
    name: str
    rarity: int
    level: int
    cap: int
    ascension: int
    grails: int | None = None
    bond: int | None = None
    np_level: int | None = None
    cap_exact: bool = True
    storage: bool = False
    can_enhance: bool = True
    can_grail: bool = True
    class_name: str = ""
    exp: int | None = None


@dataclass(frozen=True, slots=True)
class Ember:
    instance_id: int
    svt_id: int
    name: str
    rarity: int | None
    class_id: int | None
    locked: bool | None
    storage: bool

    @property
    def usable(self) -> bool:
        return self.locked is False and self.storage is False


@dataclass(frozen=True, slots=True)
class Snapshot:
    servants: tuple[Servant, ...]
    embers: tuple[Ember, ...] = ()
    warnings: tuple[str, ...] = ()
    embers_complete: bool = False
    servants_complete: bool = True
    source: str = "gameplay"
    # A local gameplay export can enumerate all owned servants without
    # containing their exact level caps. Only a full on-screen scan supplies
    # the latter. A partial or salvaged export must never qualify.
    parsed_roster_complete: bool = False

    @property
    def roster_complete(self) -> bool:
        return self.servants_complete or (self.source == "parsed" and self.parsed_roster_complete)


@dataclass(frozen=True, slots=True)
class FeedTarget:
    servant: Servant
    duplicate: bool

    def requires_np(self, live_level: int) -> bool:
        # A lower copy may have caught up since import. A fresh acquisition
        # also starts at level one, even when only one copy was imported.
        return self.duplicate or live_level == 1


def _groups(snapshot: Snapshot):
    """Validate the entire inventory before grouping, including storage."""
    if not snapshot.roster_complete:
        return {}
    groups: dict[tuple[str, int, str], list[Servant]] = {}
    identities = {}
    instances = set()
    for s in snapshot.servants:
        if (not isinstance(s.name, str) or not s.name.strip()
                or not isinstance(s.class_name, str) or not s.class_name.strip()
                or any(type(n) is not int or n < 1 for n in (s.instance_id, s.svt_id, s.level, s.cap))
                or s.instance_id in instances or type(s.storage) is not bool
                or type(s.can_enhance) is not bool or type(s.rarity) is not int
                or (s.np_level is not None and (type(s.np_level) is not int or s.np_level not in range(1, 6)))
                or s.rarity not in range(6) or not s.level <= s.cap <= 120):
            # An incomplete identity could belong to any otherwise valid group.
            return {}
        instances.add(s.instance_id)
        key = (s.name.strip(), s.rarity, s.class_name.strip().casefold())
        if identities.setdefault(s.svt_id, key) != key:
            return {}
        groups.setdefault(key, []).append(s)
    return groups


def _ranked(groups):
    targets = {}
    for copies in groups.values():
        level = max(s.level for s in copies)
        top = [s for s in copies if s.level == level]
        if len(top) > 1 and any(type(s.np_level) is not int or s.np_level not in range(1, 6)
                                for s in top):
            continue
        best = min(top, key=lambda s: (-(s.np_level or 0), s.instance_id))
        same = [s for s in top if s.svt_id == best.svt_id]
        if (best.storage or not best.can_enhance or
                sum(s.np_level == best.np_level for s in same) != 1):
            # Two cards with identical portrait, level and NP are ambiguous.
            continue
        target = FeedTarget(best, len(copies) > 1)
        if target.requires_np(best.level) and (type(best.np_level) is not int
                                              or best.np_level not in range(1, 6)):
            continue
        targets[best.svt_id] = target
    return targets


def feed_targets(snapshot: Snapshot) -> dict[int, FeedTarget]:
    """Choose the one identifiable main copy before applying eligibility filters.

    The grouping key is the displayed name, natural stars and class. The
    catalogue ID identifies the portrait, not the group or the owned copy.
    A stored, maxed or disabled winner must never promote a lower copy.
    """
    return _ranked(_groups(snapshot))


@dataclass(frozen=True, slots=True)
class CopyGroup:
    main: Servant
    others: tuple[Servant, ...]


def copy_groups(snapshot: Snapshot) -> dict[int, CopyGroup]:
    """Index only strict winners by every member's catalogue ID.

    A deterministic ID tie-break can select one of two different portraits
    for feeding. It cannot prove that either unfinished copy is inferior.
    """
    groups = _groups(snapshot)
    targets = _ranked(groups)
    result = {}
    for members in groups.values():
        if len(members) < 2:
            continue
        main = next((s for s in members if s.svt_id in targets and
                     targets[s.svt_id].servant == s), None)
        if main is None or main.np_level is None:
            continue
        others = tuple(s for s in members if s != main)
        if any(s.level == main.level and (s.np_level is None or s.np_level >= main.np_level)
               for s in others):
            continue
        group = CopyGroup(main, others)
        for s in members:
            result[s.svt_id] = group
    return result


@dataclass(frozen=True, slots=True)
class Action:
    kind: Literal["feed", "grail", "stop"]
    target: Servant | None
    reason: str
    next_cap: int | None = None


def _int(value: object) -> int | None:
    if type(value) is int:
        return value
    if isinstance(value, str) and value.isascii() and value.isdecimal():
        return int(value)
    return None


def _flag(value: object) -> bool | None:
    if type(value) is bool:
        return value
    n = _int(value)
    return bool(n) if n in (0, 1) else None


def inactive(row: Record) -> bool:
    """CN status 6 records remain in userSvt but are absent from the playable list.

    This is an exact comparison. Nonzero flags such as 16 and 128 also occur
    on playable servants. Storage is a separate field, not an inactive state.
    """
    return _int(row.get("status")) == 6


def _rows(table: object, key: str) -> Iterable[Record]:
    if isinstance(table, Mapping):
        for ident, row in table.items():
            if isinstance(row, Mapping):
                yield {key: ident, **row}
            else:
                raise ValueError("玩法表中有无效记录")
    elif isinstance(table, (list, tuple)):
        for row in table:
            if not isinstance(row, Mapping):
                raise ValueError("玩法表中有无效记录")
            yield row
    else:
        raise ValueError("玩法表须为列表或按 ID 索引的字典")


def _region(region: str) -> str:
    region = {"CH": "CN", "CNTW": "TW"}.get(region.upper(), region.upper())
    if region not in ("CN", "JP", "TW"):
        raise ValueError("不支持的区服")
    return region


def _json(path: Path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


@lru_cache(maxsize=1536)
def _limits(path: Path, mtime: int) -> tuple[int, ...]:
    # Keep only the five limits in memory, never the large skill/portrait tables.
    with gzip.open(path, "rt", encoding="utf-8") as stream:
        data = json.load(stream)["data"]
    if str(data["id"]) + ".json.gz" != path.name:
        raise ValueError("Atlas 从者编号与文件不符")
    return _limit_values(data["limits"])


def _limit_values(rows: object) -> tuple[int, ...]:
    values = {_int(r.get("limitCount")): _int(r.get("lvMax"))
              for r in _rows(rows, "limitCount")}
    caps = tuple(values.get(i) for i in range(5))
    if not all(v is not None and 0 < v <= 90 for v in caps) or sorted(set(caps)) != list(caps):
        raise ValueError("缺少有效的灵基再临上限")
    return caps


def _base_caps(atlas: Path, region: str, sid: int, rarity: int, master: Record) -> tuple[int, ...]:
    path = atlas / "sim" / "raw" / region / "svt" / f"{sid}.json.gz"
    if path.is_file():
        return _limits(path, path.stat().st_mtime_ns)
    if "limits" in master:
        return _limit_values(master["limits"])
    if sid == 800100:
        return (30, 40, 60, 70, 80)
    # Fallback for a complete master table supplied without the Atlas export.
    final = (65, 60, 65, 70, 80, 90)[rarity]
    return tuple(range(final - 40, final + 1, 10))


def _caps_after_grails(base: int) -> tuple[int, ...]:
    # https://fgo.wiki/w/圣杯转临
    if base not in (60, 65, 70, 80, 90):
        raise ValueError("未知的满破等级上限")
    return (base,) + tuple(n for n in (70, 75, 80, 85, 90, *range(92, 121, 2)) if n > base)


def _cap(row: Record, sid: int, base: int, level: int, asc: int) -> tuple[int, bool, int | None]:
    """Return cap or a safe lower bound, certainty, and known grail count.

    Collection.maxLv is a historical maximum across copies, not a cap.
    At a grail boundary e.g. Lv.90, the current cap may already be 92.
    """
    given = _int(row.get("lvMax", row.get("levelCap", row.get("maxLv"))))
    count = _int(row.get("exceedCount", row.get("grailCount")))
    if sid == 800100:  # Mash has story unlocks independent of ordinary grails.
        if given is not None and level <= given <= 120:
            return given, True, None
        return max(base, level), level < base or level == 120, None
    if asc < 4:
        if count not in (None, 0) or given not in (None, base) or level > base:
            raise ValueError("未满破的等级或圣杯计数冲突")
        return base, True, 0
    caps = _caps_after_grails(base)
    if count is not None:
        if not 0 <= count < len(caps) or given not in (None, caps[count]):
            raise ValueError("圣杯计数和上限冲突")
        given = caps[count]
    if given is not None:
        if given not in caps or given < level:
            raise ValueError("当前等级或上限不合法")
        return given, True, caps.index(given)
    lower = next(n for n in caps if n >= level)
    # A subsequent cap requires reaching this one. Non-boundary levels are exact.
    exact = level != lower or lower == 120
    return lower, exact, caps.index(lower) if exact else None


def _servant(row: Record, sid: int, iid: int, master: Record, catalog: list | None,
             bonds: dict[int, int | None], atlas: Path, region: str, stored: bool) -> Servant:
    name, klass, rarity = (catalog[:3] if catalog else
                           (master.get("name", ""), master.get("className", ""), master.get("rarity")))
    rarity = _int(rarity)
    level = _int(row.get("lv", row.get("level")))
    asc = _int(row.get("limitCount", row.get("ascension")))
    if rarity not in range(6) or level not in range(1, 121) or asc not in range(5):
        raise ValueError("从者数据缺失或不合法")
    caps = _base_caps(atlas, region, sid, rarity, master)
    cap, exact, count = _cap(row, sid, caps[asc], level, asc)
    np = _int(row.get("np", row.get("treasureDeviceLv", row.get("npLevel"))))
    bond = _int(row.get("friendshipRank", row.get("bondLevel", bonds.get(sid))))
    return Servant(
        instance_id=iid, svt_id=sid, name=name.strip() if isinstance(name, str) else "",
        rarity=rarity, level=level, cap=cap,
        ascension=asc, grails=count, np_level=np if np in range(1, 6) else None,
        bond=bond if bond is not None and bond >= 0 else None, cap_exact=exact,
        storage=stored, class_name=klass.strip() if isinstance(klass, str) else "",
        exp=_int(row.get("exp")),
        can_enhance=_flag(row.get("canEnhance", True)) is True,
        can_grail=(sid != 800100 and caps[4] == 90 and _flag(row.get("canGrail", True)) is True),
    )


def from_gameplay(gameplay: Record, master_svt=None, *, root: str | Path = ROOT,
                  region: str = "CN") -> Snapshot:
    """Parse full userSvt/master_svt or a reduced servants/collection table.

    Material classification uses master_svt.type, never name, level or rarity.
    A partial/delta input should set complete=False to block grail selection.
    No account, device or authentication field is used.
    """
    region = _region(region)
    atlas = Path(root) / "assets" / "atlas"
    catalog_path = atlas / "userdata" / region / "servants.json"
    catalog = _json(catalog_path) if catalog_path.is_file() else {}
    if master_svt is None:
        master_svt = gameplay.get("master_svt", {})
    masters = {_int(r.get("id")): r for r in _rows(master_svt, "id")}
    parsed = "userSvt" not in gameplay
    units = gameplay.get("servants" if parsed else "userSvt")
    storage = gameplay.get("userSvtStorage", ())
    if parsed and storage:
        raise ValueError("解析快照与单独的保管室表混用，请重新导入完整快照。")
    collection = gameplay.get("userSvtCollection", gameplay.get("collection", ()))
    bonds = {_int(r.get("svtId")): _int(r.get("friendshipRank"))
             for r in _rows(collection, "svtId")}
    servants, embers, warnings = [], [], []
    complete = _flag(gameplay.get("complete", True)) is True
    if parsed:
        warnings.append("本地解析文件未保留火种库存和完整圣杯计数，仅供预览。")
    if not complete:
        warnings.append("数据不是完整快照，不能判断全员是否满级。")
    seen = set()
    # Some full exports keep the archive in its own table. Include it in
    # copy ranking even though neither its servants nor its embers can be used.
    rows = ((row, archived) for table, archived in ((units, False), (storage, True))
            for row in _rows(table, "id"))
    for row, archived in rows:
        sid, iid = _int(row.get("svtId")), _int(row.get("id"))
        if not sid or sid < 0 or not iid or iid < 0 or iid in seen:
            raise ValueError("从者或材料实例 ID 缺失、无效或重复")
        seen.add(iid)
        master = masters.get(sid, {})
        info = catalog.get(str(sid))
        # https://github.com/atlasacademy/fgo-game-data-api/blob/master/app/schemas/gameenums.py
        raw_kind = master.get("type")
        kind = _int(raw_kind) if _int(raw_kind) is not None else raw_kind
        stored = _flag(row.get("storage", row.get("isStorage", archived)))
        if (stored is None or (archived and not stored)
                or ("isStorage" in row and _flag(row["isStorage"]) is not stored)):
            complete = False
            warnings.append(f"图鉴 {sid} 的仓库状态不确定，已排除。")
            continue
        if kind in (3, "combineMaterial") and not info:
            embers.append(Ember(iid, sid, str(master.get("name", "")), _int(master.get("rarity")),
                                _int(master.get("classId")), _flag(row.get("isLock")), stored))
            continue
        if not info and kind in (4, 5, 6, 7, 8, 10, 11, 12,
                                 "enemy", "enemyCollection", "servantEquip", "statusUp",
                                 "svtEquipMaterial", "all", "commandCode", "svtMaterialTd"):
            continue
        if (kind not in (1, 2, "normal", "heroine")
                and not (info and kind is None)):
            warnings.append(f"图鉴 {sid} 的类型无法确认。")
            complete = False
            continue
        if "status" in row and _int(row["status"]) is None:
            warnings.append(f"图鉴 {sid} 的持有状态不确定，已排除。")
            complete = False
            continue
        if inactive(row):
            continue
        if any(_flag(row.get(key, True)) is None for key in ("canEnhance", "canGrail")):
            warnings.append(f"图鉴 {sid} 的可强化状态不确定，已排除。")
            complete = False
            continue
        try:
            servants.append(_servant(row, sid, iid, master, info, bonds, atlas, region, stored))
        except (ValueError, KeyError, OSError, IndexError) as exc:
            warnings.append(f"图鉴 {sid} 无法确认等级上限（{type(exc).__name__}）。")
            complete = False
    uncertain = sum(not s.cap_exact and not s.storage and s.can_enhance for s in servants)
    if uncertain:
        warnings.append(f"{uncertain} 个可培养实例仅有等级上限下界，需核实后才能喂杯。")
    return Snapshot(tuple(servants), tuple(embers), tuple(warnings), complete and not parsed,
                    complete and not parsed, "parsed" if parsed else "gameplay",
                    parsed_roster_complete=complete and parsed)


def load_local(root: str | Path = ROOT, *, region: str = "CN",
               roster_path: str | Path | None = None) -> Snapshot:
    """Use the newest *.parsed.json for a single account. Never inspect the raw export.

    An explicit roster_path may name a parsed file, its account directory, or
    roster.json. The latter only locates the folder; it merges duplicate units.
    """
    accounts = Path(root).absolute() / "config" / "accounts"
    if roster_path is None:
        folders = [folder for folder in accounts.glob("*") if (folder/"sniffs").is_dir()]
        if len(folders) > 1:
            raise ValueError("检测到多份账号快照，请指定单个解析文件。")
        latest = latest_parsed(folders[0]) if folders else None
    else:
        path = Path(roster_path).absolute()
        if path.name == "roster.json":
            path = path.parent
        if path.is_dir():
            latest = latest_parsed(path)
        elif path.name.endswith(".parsed.json"):
            latest = path
        else:
            raise ValueError("只支持已解析的 .parsed.json 玩法文件。")
    if latest is None:
        raise FileNotFoundError("未找到本地已解析的玩法文件。")
    if latest.resolve() != latest:
        raise ValueError("不读取指向其他文件的快照链接。")
    data = _json(latest)
    if not same_server(data, region):
        raise ValueError("从者快照与目标区服不符")
    summary = data.get("summary", {})
    if not isinstance(summary, Mapping):
        raise ValueError("从者快照摘要缺失或无效")
    # Only an explicit, internally consistent export may authorize a live
    # action. A truncated file without a summary must not certify itself.
    complete = (not data.get("userSvtStorage") and _flag(data.get("complete", True)) is True
                and summary.get("salvaged") is False
                and type(summary.get("servants")) is int and summary["servants"] > 0
                and summary["servants"] == len(data["servants"])
                and all(_int(row.get("status")) is not None and _flag(row.get("storage")) is not None
                        for row in data["servants"]))
    return from_gameplay({"servants": data["servants"], "collection": data.get("collection", ()),
                          "complete": complete},
                         root=root, region=region)


def _queues(snapshot: Snapshot, priority: Priority, grail_rules=None):
    rules = ruleset.effective(grail_rules)
    prefs = tuple(str(i) for i in priority)

    def feed_order(s: Servant):
        rank = next((i for i, item in enumerate(prefs)
                     if item in (s.name, str(s.svt_id), str(s.instance_id))), len(prefs))
        return rank, -s.level, -(s.np_level or 0), s.svt_id, s.instance_id

    active = [s for s in snapshot.servants if s.can_enhance and not s.storage]
    primary = [t.servant for t in feed_targets(snapshot).values()]
    feed = sorted((s for s in primary if s.level < s.cap), key=feed_order)
    # A preview may show potential candidates. next_action separately requires
    # full information about *all* active targets before returning a grail.
    # A missing NP rank may be an eligible NP5. Keep it in the provisional
    # list to block spending on a lower priority choice until verified.
    grail = sorted((s for s in primary if s.can_grail is True and s.rarity == 5 and s.ascension == 4
                    and s.level == s.cap and s.cap in ruleset.LEVELS
                    and s.cap < ruleset.ceiling(rules, s.np_level or 5)),
                   key=lambda s: ruleset.sort_key(rules, s.np_level, s.level, s.bond, s.svt_id))
    return active, feed, grail


def _decide(snapshot: Snapshot, active: list[Servant], feed: list[Servant],
            grail: list[Servant]) -> Action:
    if feed:
        return Action("feed", feed[0], "先用火种培养至当前上限。", feed[0].cap)
    if not grail:
        return Action("stop", None, "没有可确认的培养目标。")
    # A lower duplicate is deliberately not raised. It no longer vetoes a
    # grail once its one eligible main is independently at a known cap.
    groups = copy_groups(snapshot)
    def covered(s):
        if s.cap_exact and s.cap == s.level:
            return True
        group = groups.get(s.svt_id)
        return (s.cap_exact and group is not None and s != group.main and
                group.main.cap_exact and group.main.level == group.main.cap)
    if not snapshot.servants_complete or not all(covered(s) for s in active):
        return Action("stop", None, "需核实所有可培养从者的当前上限，暂停喂杯。")
    if any(s.np_level is None or type(s.bond) is not int or s.bond not in range(16) for s in grail):
        return Action("stop", None, "圣杯候选缺少宝具等级或羁绊，无法可靠排序。")
    target = grail[0]
    return Action("grail", target, "可培养的主本均已达当前上限，仅提升一次自然五星上限。", target.cap + 2)


def next_action(snapshot: Snapshot, priority: Priority = (), *, grail_rules=None) -> Action:
    """Return one goal. Rebuild the snapshot after every enhancement or grail.

    An absent inventory never authorizes skipping a feed and going to grails.
    Priority affects feeding only. Grail priorities default to NP, level, bond.
    """
    return _decide(snapshot, *_queues(snapshot, priority, grail_rules))


def preview(snapshot: Snapshot, priority: Priority = (), *, grail_rules=None) -> dict:
    """JSON-safe report. The candidate list itself does not authorize a grail."""
    active, feed, grail = _queues(snapshot, priority, grail_rules)
    return {
        "source": snapshot.source, "warnings": list(snapshot.warnings),
        "embers_complete": snapshot.embers_complete, "servants_complete": snapshot.servants_complete,
        "ember_count": len(snapshot.embers) if snapshot.embers_complete else None,
        "usable_ember_count": sum(e.usable for e in snapshot.embers) if snapshot.embers_complete else None,
        "servant_count": len(snapshot.servants), "active_count": len(active),
        "feed_count": len(feed), "grail_count": len(grail),
        "action": asdict(_decide(snapshot, active, feed, grail)),
        "feed_queue": [asdict(s) for s in feed], "grail_queue": [asdict(s) for s in grail],
    }
