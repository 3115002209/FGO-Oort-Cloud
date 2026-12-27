"""Read local profile data and extract eligible copies for offline simulation.

The reduced export never acts as a login session or a new import.
"""
from __future__ import annotations

import datetime as dt
import functools
import json
from pathlib import Path
import re


from .imports import latest_parsed, revision, same_server, signature, stamp
_INVALID = (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError, OverflowError)


def _read(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError("不可用的本地快照")
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _atlas(folder, key):
    return {int(k): v for k, v in _read(folder / (key + ".json")).items()}


def _show_results(root, account, at, servants):
    """Overlay newer, same-account readings by card ID, never by Atlas name."""
    try:
        history = _read(account / "roster.json")["servants"]["CH"]
        catalog = _read(root / "assets/data/servant_info_CH.json")
        records = list(history.items())
    except _INVALID:
        return
    by_id = {s["id"]: s for s in servants}
    for name, record in records:
        try:
            card = by_id[int(catalog[name]["SN"])]
            level = record["bondLevel"]
            cap = record["bondCap"]
            stamp = dt.datetime.fromisoformat(record["bondAt"])
            if (record["bondFrom"] not in {"results", "lantern"} or stamp < at
                    or type(level) is not int or type(cap) is not int
                    or not (10 <= cap <= 15 and card["bond"] <= level <= cap)):
                continue
            if level > card["bond"]:
                card["bond"] = level
                card["bondPoints"] = None  # Old accumulated points no longer apply.
            card["bondCap"] = max(card.get("bondCap") or 0, cap)
        except _INVALID:
            continue


def _snapshot(root, accounts, active):
    from witchalice_app import userdata as ui

    account = accounts.get(active)
    server = account.get("server") or "CH"
    region = ui.REGIONS.get(server)
    if not region or not isinstance(active, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", active):
        return None
    directory = Path(accounts.sniffs_dir()).resolve()
    if directory != root / "config/accounts" / active / "sniffs":
        return None
    path = latest_parsed(directory.parent)
    if path is None:
        return None
    at, _ = stamp(path.name)
    source = signature(path)
    data = _read(path)
    summary = data.get("summary", {})
    cards, collection, equips = data["servants"], data["collection"], data["craft_essences"]
    if (not same_server(data, region) or summary.get("salvaged") or not cards
            or not all(isinstance(rows, list) for rows in (cards, collection, equips))
            or summary.get("servants", len(cards)) != len(cards)
            or summary.get("craftEssences", len(equips)) != len(equips)):
        return None
    folder = root / "assets/atlas/userdata"
    servant_list = _atlas(folder / region, "servants")
    ce_list = _atlas(folder / region, "ces")
    # Use the same native card ranking, aggregation, and artwork as the full
    # profile. Both inputs are exclusively the exported gameplay rows.
    servants = ui._servants({"servants": cards}, {"userSvtCollection": collection}, servant_list)
    ces = ui._grouped(equips, "svtId", ce_list, ui._ce_extra)
    if not servants:
        return None
    for s in servants:
        s.update(coins="—", grand=None)  # Unavailable in the reduced export.
    if server == "CH":
        _show_results(root, directory.parent, at, servants)
    result = {
        "accountId": active, "account": {"name": account.get("name") or "本地快照"},
        "dump": {"file": path.name, "at": at.isoformat(), "server": server, "region": region},
        "parsedOnly": True, "availableViews": ["servants", "ces"],
        "named": bool(servant_list and ce_list), "servants": servants, "ces": ces,
        "totals": {"servants": len(servant_list), "ces": len(ce_list), "ccs": None},
        "currency": [], "ccs": [], "boards": [], "summons": None,
        "items": {g: [] for g in ("tickets", "beast", "gems", "pieces", "materials", "special")},
    }
    result = ui._local_pics(result, folder)
    for row in result["servants"] + result["ces"]:
        if not (row.get("face") or "").startswith("/udpic/"):
            row["face"] = None  # Use the profile's offline text fallback.
    return result if (accounts.active_id == active and path == latest_parsed(directory.parent)
                      and source == signature(path)) else None


def _battle_cards(view, roster, raw):
    """Keep collection counts intact. Battle planning may only see active copies."""
    owned = {}
    for s in roster.servants:
        owned.setdefault(s.svt_id, []).append(s)

    def extra(s):
        row = raw[s.instance_id]
        return dict(storage=s.storage, fou=row.get("fou"), hpFou=row.get("hpFou"))

    display, battle = [], []
    for base in view["servants"]:
        copies = owned.get(base["id"], ())
        matches = [s for s in copies if (s.level, s.np_level) == (base.get("lv"), base.get("np"))]
        display.append(dict(base, **extra(matches[0])) if len(matches) == 1 else base)
        active = [s for s in copies if not s.storage]
        if not active:
            continue
        chosen = max(active, key=lambda s: (s.level, s.np_level or 0, -s.instance_id))
        row = raw[chosen.instance_id]
        battle.append(dict(base, lv=chosen.level, np=chosen.np_level, limit=chosen.ascension,
                           skills=row.get("skills") or [], appends=row.get("appends") or [],
                           copies=len(active), **extra(chosen)))
    return display, battle


def _battle_ces(view, data):
    """Aggregate only eligible main-inventory cards. Keep the gallery unchanged."""
    from witchalice_app import userdata as ui
    from .planner import inactive, _int

    rows = data.get("craft_essences")
    total = (data.get("summary") or {}).get("craftEssences")
    if (not isinstance(rows, list) or type(total) is not int or len(rows) != total
            or not isinstance(view.get("ces"), list)):
        return None
    catalog = {e["id"]: [e["name"], e.get("rarity"), e.get("no"), None] for e in view["ces"]}
    active, seen = [], set()
    for row in rows:
        if (not isinstance(row, dict) or type(row.get("storage")) is not bool
                or row.get("kind", "ce") != "ce"):
            return None
        if row["storage"] or inactive(row):
            continue
        if "status" in row and _int(row["status"]) is None:
            return None
        card_id = _int(row.get("id"))
        if card_id is None or card_id <= 0 or card_id in seen:
            return None
        seen.add(card_id)
        if (row.get("svtId") not in catalog or type(row.get("lv")) is not int
                or not 1 <= row["lv"] <= 100 or type(row.get("limitCount")) is not int
                or not 0 <= row["limitCount"] <= 4):
            continue
        active.append(row)
    grouped = ui._grouped(active, "svtId", catalog, ui._ce_extra)
    return [dict(id=e["id"], name=e["name"], rarity=e.get("rarity"), n=e["n"],
                 mlb=e.get("mlb", 0), lv=e.get("lv", 1)) for e in grouped]


def _with_copies(root, accounts, active, view):
    """Expand only the same import as the visible profile. Never expose instance IDs."""
    from .planner import load_local
    # The native view may be cached. Do not mutate it or expose the tentative
    # equipment map on an early return without a matching battle revision.
    levels = None
    if "_pendingMasterLevels" in view or "battleMasterLevels" in view:
        view = dict(view)
        levels = view.pop("_pendingMasterLevels", None)
        view.pop("battleMasterLevels", None)
    try:
        dump = view["dump"]
        filename = dump["file"]
        if not isinstance(filename, str) or not re.fullmatch(
                r"toplogin-\d{8}-\d{6}(?:-\d+)?(?:\.parsed\.json|\.txt)", filename):
            return view
        if (not isinstance(active, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", active)
                or accounts.active_id != active or active != view["accountId"]):
            return view
        directory = Path(accounts.sniffs_dir()).resolve()
        if directory != root / "config/accounts" / active / "sniffs":
            return view
        path = directory / (filename.removesuffix(".txt") + ".parsed.json"
                            if filename.endswith(".txt") else filename)
        if path != latest_parsed(directory.parent):
            return view
        source = signature(path)
        roster = load_local(root, region=dump["region"], roster_path=path)
        if not roster.roster_complete:
            return view
        data = _read(path)
        raw = {int(s["id"]): s for s in data["servants"]}
        display, battle = _battle_cards(view, roster, raw)
        try:
            ces = _battle_ces(view, data)
        except _INVALID:
            ces = None
        groups = {}
        for s in roster.servants:
            if not s.name or not s.class_name:
                return view
            locked = raw[s.instance_id].get("isLock")
            groups.setdefault((s.name, s.class_name, s.rarity), []).append(dict(
                lv=s.level, np=s.np_level, storage=s.storage,
                locked=locked if type(locked) is bool else None))
        copies = [dict(name=name, cls=cls, rarity=rarity,
                       cards=sorted(cards, key=lambda c: (-c["lv"], -(c["np"] or 0), c["storage"])))
                  for (name, cls, rarity), cards in groups.items() if len(cards) > 1]
        master = {}
        if (isinstance(levels, dict) and levels and filename.endswith(".txt") and not view.get("parsedOnly")
                and all(type(k) is str and re.fullmatch(r"[1-9][0-9]{0,3}", k)
                        and type(v) is int and 1 <= v <= 10 for k, v in levels.items())
                and _complete(data) and _complete(data.get("summary"))
                and _same_owner(view.get("account", {}), data["summary"], data.get("account", {}))):
            master["battleMasterLevels"] = dict(levels)
        if (accounts.active_id == active and path == latest_parsed(directory.parent)
                and signature(path) == source):
            return dict(view, servants=display, battleServants=battle, battleCes=ces,
                        battleAt=stamp(path.name)[0].isoformat(), battleRevision=revision(source),
                        copyGroups=sorted(copies, key=lambda g: (-g["rarity"], g["name"])), **master)
    except _INVALID:
        pass
    return view


def _pillar_progress(tables):
    """Count distinct cleared Decision quests in the current full profile.

    Never use the raid counters, questPhase, challengeNum or public HP.
    Keep only gameplay IDs for the eight possible Decision quests.
    """
    rows = tables.get("userQuest") if isinstance(tables, dict) else None
    if not isinstance(rows, list) or not rows:
        return None

    def number(value):
        if type(value) is int and value >= 0:
            return value
        if isinstance(value, str) and 0 < len(value) <= 10 and value.isascii() and value.isdecimal():
            return int(value)
        return None

    decisions = {}
    chapter = False
    for row in rows:
        quest = number(row.get("questId")) if isinstance(row, dict) else None
        if quest is None:
            return None
        if 4000745 <= quest <= 4000749:
            chapter = True
        if not 4000751 <= quest <= 4000758:
            continue
        clears = number(row.get("clearNum"))
        if clears is None or (quest in decisions and decisions[quest] != (clears > 0)):
            return None
        decisions[quest] = clears > 0
    if not decisions and not chapter:
        return None
    cleared = sorted(q for q, done in decisions.items() if done)
    return {"cut": min(len(cleared), 7), "cleared": cleared}


def _complete(data):
    return (isinstance(data, dict) and data.get("complete", True) is True
            and data.get("salvaged", False) is False and data.get("_salvaged", False) is False)


def _same_owner(*rows):
    # Some older dumps omit userId. Never copy an identifier into a level map.
    owner = None
    for row in rows:
        if not isinstance(row, dict):
            return False
        if "userId" in row:
            value = row["userId"]
            if type(value) not in (int, str) or not value or owner not in (None, str(value)):
                return False
            owner = str(value)
    return True


def _master_levels(data, tables, result):
    """Project one valid, complete userEquip list to Mystic Code IDs and levels."""
    if not all(_complete(v) for v in (data, data.get("summary", {}), data.get("cache", {}), tables)):
        return None
    rows = tables.get("userEquip")
    if (not isinstance(rows, list) or not 1 <= len(rows) <= 9999
            or not _same_owner(result.get("account", {}), data.get("summary", {}), *rows)):
        return None

    def number(value, limit):
        if type(value) is str and 0 < len(value) <= 4 and value.isascii() and value.isdecimal():
            value = int(value)
        return value if type(value) is int and 1 <= value <= limit else None

    levels = {}
    for row in rows:
        if not _complete(row):
            return None
        equip = number(row.get("equipId"), 9999)
        level = number(row.get("lv"), 10)
        if equip is None or level is None or str(equip) in levels:
            return None
        levels[str(equip)] = level
    return levels


def _install_progress(userdata):
    # Consume the in-memory tables during the ordinary native read.
    # No second import, independent file access or persistent account cache.
    previous = userdata.build
    if getattr(previous, "_era_progress", False):
        return

    @functools.wraps(previous)
    def build(data, *args, **kwargs):
        result = previous(data, *args, **kwargs)
        try:
            if isinstance(data, dict) and not data.get("salvaged") and not data.get("summary", {}).get("salvaged"):
                tables = userdata.sniff_login.tables(data)
                progress = _pillar_progress(tables)
                if progress is not None:
                    result = dict(result, pillarProgress=progress)
                levels = _master_levels(data, tables, result)
                if levels:
                    result = dict(result, _pendingMasterLevels=levels)
        except _INVALID:
            pass
        return result

    build._era_progress = True
    userdata.build = build


def _install_availability():
    """Preserve the per-card state that the bundled import otherwise discards."""
    from witchalice_app import sniff_login as login, userdata
    from .planner import inactive, _int
    _install_progress(userdata)
    original = login._parse_svt_row
    if getattr(original, "_era_status", False):
        return

    @functools.wraps(original)
    def parse(row, appends, kind, storage=False):
        result = original(row, appends, kind, storage)
        if kind == "servant" or (kind == "ce" and row.get("status") is not None):
            result["status"] = _int(row.get("status"))
        return result

    def available(fn):
        @functools.wraps(fn)
        def read(parsed, *args, **kwargs):
            if isinstance(parsed, dict) and isinstance(parsed.get("servants"), list):
                cards = [s for s in parsed["servants"] if not inactive(s)]
                parsed = dict(parsed, servants=cards)
            return fn(parsed, *args, **kwargs)
        return read

    parse._era_status = True
    login._parse_svt_row = parse
    login.best_servant_cards = available(login.best_servant_cards)
    userdata._servants = available(userdata._servants)


def install(root):
    """Call after care.integration.install and before constructing the App."""
    from witchalice_app.app import App
    from witchalice_app.api_error import ApiError
    _install_availability()

    previous = App.get_userdata
    if getattr(previous, "_care_profile", False):
        return
    root = Path(root).resolve()

    @functools.wraps(previous)
    def get_userdata(self, refresh=False):
        active = self.accounts.active_id
        try:
            view = previous(self, refresh=refresh)
        except ApiError as exc:
            if exc.key != "error.userdata.none" or exc.status != 404:
                raise
            try:
                view = _snapshot(root, self.accounts, active)
            except _INVALID:
                view = None
            if view is None:
                raise
        # The native reader sorts raw filenames lexically. A newer parsed-only
        # batch or decimal suffix 10 after 9 must win over the older raw file.
        try:
            if active != self.accounts.active_id or view.get("accountId") != active:
                raise ValueError("账号已变化")
            filename = (view.get("dump") or {}).get("file")
            if filename and not view.get("parsedOnly"):
                folder = Path(self.accounts.sniffs_dir()).parent
                latest = latest_parsed(folder)
                if latest and stamp(latest.name) != stamp(filename):
                    view = _snapshot(root, self.accounts, active)
                    if view is None:
                        raise ValueError("解析导入批次失败")
            view = _with_copies(root, self.accounts, active, view)
            if self.accounts.active_id != active:
                raise ValueError("账号已变化")
            return view
        except _INVALID:
            raise ApiError(400, "error.userdata.read") from None

    get_userdata._care_profile = True
    App.get_userdata = get_userdata
