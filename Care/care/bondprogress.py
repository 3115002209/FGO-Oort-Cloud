"""Reject false nine-bond jumps caused by a half-filled ninth gem."""
from __future__ import annotations

from datetime import datetime
from functools import lru_cache
import json
from pathlib import Path
from time import monotonic
from types import MappingProxyType


# Atlas Academy CN, dataVer 1008, 2026-12-23. Static public numeric data only.
# https://api.atlasacademy.io/export/CN/nice_servant.json
# For the 448 IDs in the shipped CN catalog, group by bondGrowth[7:10].
# These are cumulative thresholds to reach 8, 9 and 10, not incremental costs.
_GROUPS = {
    (530000, 780000, 1035000): (603800,),
    (550000, 765000, 1035000): (201300,),
    (550000, 770000, 1020000): (601400, 700500),
    (560000, 780000, 1075000): (600100, 700900),
    (600000, 880000, 1196000): (300600, 300900),
    (617000, 865000, 1180000): (203500,),
    (620000, 870000, 1170000): (400800,),
    (640000, 870000, 1145000): (103800,),
    (640000, 890000, 1203000): (400600, 500700, 601200),
    (645000, 865000, 1090000): (403400, 501500, 702800),
    (649000, 869000, 1130000): (304900,),
    (670000, 877000, 1150000): (204100,),
    (670000, 980000, 1340000): (201400, 203400, 300700, 401400, 402500, 601100),
    (700000, 980000, 1250000): (504400, 701000, 701500),
    (700000, 980000, 1330000): (401100, 701300, 703500),
    (710000, 960000, 1260000): (303900, 500500),
    (710000, 990000, 1315000): (101400, 403100, 501400),
    (710000, 1000000, 1350000): (101200, 101300, 300100, 401500),
    (715000, 960000, 1210000): (600200,),
    (719500, 1069500, 1469500): (403600,),
    (730000, 1080000, 1480000): (100300, 102600, 103100, 103500, 104000, 104300, 202500, 202700,
         202800, 203600, 204400, 303400, 303500, 304300, 402300, 403000, 404600, 503800, 505000,
         602700, 602900, 700400, 702600, 702900, 901500, 1000100, 1101200, 1101900, 2300700, 2300800),
    (745000, 1095000, 1495000): (604800,),
    (750000, 980000, 1275000): (601300,),
    (751000, 1101000, 1501000): (603900,),
    (755000, 1010000, 1280000): (703400,),
    (770000, 1070000, 1465000): (104500, 202200, 203700, 302500, 302700, 400400, 402400, 405000,
         503300, 504700, 603400, 704600, 900700, 1101600, 2500800),
    (770500, 1080000, 1490000): (105700, 203000, 204300, 301100, 303100, 400900, 404900, 502000,
         502300, 505200, 700100, 703700, 900800, 901200, 1102100, 2800800),
    (775000, 1090000, 1455000): (204200, 205200, 300500, 302600, 305100, 401700, 502600, 502700,
         504800, 505400, 704100, 705200, 1001200, 1001900, 1102200, 2800400),
    (778000, 1087500, 1497500): (204500,),
    (780000, 1050000, 1365000): (102200, 105800, 201200, 205100, 301400, 301600, 302800, 501000,
         501100, 502100, 700300),
    (780000, 1090000, 1455000): (101000,),
    (788000, 1088000, 1483000): (1101400,),
    (790000, 1060000, 1400000): (504300, 600300, 600700, 603300, 1100600),
    (790000, 1090000, 1485000): (306000, 504100),
    (790000, 1100000, 1390000): (200300, 201000, 400100, 500200),
    (800000, 1180000, 1618000): (103700, 105900, 106400, 203100, 203800, 205000, 205400, 303200,
         305000, 305400, 305700, 400200, 700600, 702400, 703600, 705100, 1001300, 1001600, 2500100,
         2500500),
    (815000, 1195000, 1633000): (204800,),
    (820000, 1080000, 1415000): (201800, 301000, 403900, 503600, 701100),
    (830000, 1210000, 1648000): (604200, 1100700),
    (840000, 1170000, 1606000): (104100, 105200, 106100, 203200, 304200, 305300, 402900, 403700,
         502200, 503900, 901400, 1001000, 1001700, 2500700),
    (840000, 1200000, 1530000): (103600, 105400, 105500, 200500, 303000, 501200, 502500, 503400,
         601500, 601700, 602600, 602800, 603000, 605000, 702200, 704800, 2301000, 2800600),
    (850000, 1120000, 1377000): (200600, 300200, 500100, 501600, 505100, 600900, 601900, 1001400),
    (852500, 1182500, 1618500): (901800,),
    (855000, 1198600, 1630000): (403500, 502800, 504900, 603600, 703200, 703900, 900900, 1001100,
         2300200, 2300900, 2501000, 2501100),
    (856250, 1186250, 1622250): (1000900,),
    (858000, 1160000, 1467000): (800100,),
    (868750, 1212350, 1643750): (304800,),
    (869500, 1213100, 1644500): (2300300,),
    (880000, 1190000, 1540000): (100200, 102000, 104400, 202100, 203900, 301900, 304400, 500400,
         504000, 604100, 700200, 702700, 703800, 704200),
    (880500, 1190000, 1505000): (100500, 100800, 103000, 103400, 104800, 106000, 106200, 200100,
         202900, 301700, 303800, 304700, 305500, 305600, 305800, 306100, 401900, 404100, 404200,
         404400, 405800, 601000, 700800, 701600, 703000, 704900, 900400, 2500300, 2501600, 2800700),
    (900000, 1180000, 1550000): (103200, 104700, 201600, 202400, 203300, 300300, 303300, 501800,
         604300, 604400, 604500, 1100100, 1100400, 1100500),
    (910000, 1230000, 1565000): (200800, 304000, 304100, 501700, 602300, 602400, 603500, 703100),
    (929375, 1309375, 1669375): (703300,),
    (930000, 1170000, 1550000): (104600, 306200, 404000, 405500, 504600, 604600, 704300, 901000,
         901700, 1101100, 2501300),
    (930000, 1270000, 1640000): (100100, 101700, 103300, 105300, 202300, 202600, 204600, 302400,
         403200, 403800, 404700, 500300, 503200, 704700, 900100, 1001500, 1101500, 2300500, 2800900),
    (940000, 1230000, 1516000): (100700, 101900, 103900, 105000, 204900, 302900, 402200, 402600,
         404500, 405300, 604000, 1000400, 1000500, 2300100, 2501200, 2800200, 2800500),
    (940000, 1270000, 1680000): (101800, 104200, 105100, 401800, 404800, 505800, 602100, 602500,
         604700, 604900, 702300, 704000, 901100, 1101300, 2500900, 2801200),
    (940000, 1320000, 1680000): (305900, 400300, 401300, 402700, 503000, 505300, 603100, 705000,
         900600, 1100900, 2300400, 2300600, 2301100, 2500200, 2500400, 2801000, 2801100, 3300100),
    (942500, 1282500, 1652500): (405200,),
    (945000, 1325000, 1685000): (603700,),
    (952500, 1292500, 1662500): (704400,),
    (970000, 1210000, 1590000): (605100,),
    (970000, 1290000, 1695000): (102800, 200200, 200900, 201500, 204700, 205300, 401200, 402800,
         500800, 501900, 503500, 504200, 504500, 505500, 600500, 603200, 700700, 701400, 702000,
         702500, 900500, 901300, 901900, 1000200, 1000800, 1100300, 1101000, 2500600, 2800100,
         2800300),
    (980000, 1330000, 1705000): (201100, 300400, 301200, 301300, 404300, 1000300, 1001800, 1100200,
         1101700, 1101800),
    (1020000, 1340000, 1655000): (100600, 100900, 102700, 102900, 104900, 105600, 106300, 202000,
         204000, 300800, 302000, 303600, 304600, 405700, 500900, 600800, 601800, 900200, 901600,
         1000700, 2501400, 3300200, 4000100),
}
_PUBLIC = MappingProxyType({sid: limits for limits, ids in _GROUPS.items() for sid in ids})
# Same CN export and ID set as _PUBLIC. Cumulative bondGrowth[4:7]
# makes rank 5 through 7 available without a per-account growth cache.
_EARLY_GROUPS = {
    (5000, 267500, 557500): (800100,),
    (9500, 219500, 449500): (403600,),
    (10000, 170000, 350000): (601400, 700500),
    (10000, 190000, 390000): (400800,),
    (10000, 215000, 450000): (101400, 403100, 501400),
    (10000, 235000, 490000): (204200, 205200, 300500, 302600, 305100, 401700, 502600, 502700, 504800,
         505400, 704100, 705200, 1001200, 1001900, 1102200, 2800400),
    (10000, 310000, 610000): (104600, 306200, 404000, 405500, 504600, 604600, 704300, 901000, 901700,
         1101100, 2501300),
    (15000, 175000, 360000): (201300,),
    (15000, 196000, 400000): (203500,),
    (15000, 220000, 450000): (401100, 701300, 703500),
    (15000, 240000, 500000): (104500, 202200, 203700, 302500, 302700, 400400, 402400, 405000, 503300,
         504700, 603400, 704600, 900700, 1101600, 2500800),
    (15000, 260000, 540000): (104100, 105200, 106100, 203200, 304200, 305300, 402900, 502200, 503900,
         901400, 1001000, 1001700, 2500700),
    (20000, 190000, 380000): (300600, 300900),
    (20000, 210000, 418000): (201400, 203400, 300700, 401400, 402500, 601100),
    (20000, 230000, 460000): (100300, 102600, 103100, 103500, 104000, 104300, 202500, 202700, 202800,
         203600, 204400, 303400, 303500, 402300, 403000, 404600, 503800, 505000, 602700, 602900, 700400,
         702600, 702900, 901500, 1000100, 1101200, 1101900, 2300700, 2300800),
    (20000, 250000, 500000): (105900, 106400, 203100, 203800, 205000, 205400, 305000, 305400, 305700,
         400200, 700600, 702400, 703600, 705100, 1001300, 1001600, 2500100, 2500500),
    (24375, 189375, 569375): (703300,),
    (27250, 260000, 540000): (403700,),
    (27500, 195000, 365000): (600100, 700900),
    (27500, 220000, 418000): (400600, 500700, 601200),
    (27500, 220000, 430000): (403400, 501500, 702800),
    (27500, 240000, 460000): (101200, 101300, 300100, 401500),
    (27500, 240000, 476000): (600200,),
    (27500, 260000, 500000): (105700, 203000, 204300, 301100, 303100, 400900, 404900, 502000, 502300,
         505200, 700100, 900800, 901200, 1102100, 2800800),
    (27500, 270000, 520000): (102200, 105800, 201200, 205100, 301400, 301600, 302800, 501000, 501100,
         502100, 700300),
    (27500, 270000, 570000): (200600, 300200, 500100, 501600, 505100, 600900, 601900, 1001400),
    (27500, 272500, 552500): (901800,),
    (27500, 285000, 546000): (403500, 502800, 504900, 603600, 703200, 703900, 900900, 1001100, 2300900,
         2501000, 2501100),
    (27500, 290000, 580000): (100500, 100800, 103000, 103400, 104800, 106000, 106200, 200100, 202900,
         301700, 303800, 304700, 305500, 305600, 305800, 306100, 401900, 404100, 404200, 404400, 405800,
         601000, 700800, 701600, 703000, 704900, 900400, 2500300, 2501600, 2800700),
    (27500, 300000, 630000): (100700, 101900, 103900, 105000, 204900, 302900, 402200, 402600, 404500,
         405300, 604000, 1000400, 1000500, 2300100, 2501200, 2800200, 2800500),
    (27500, 310000, 610000): (100100, 101700, 103300, 105300, 202300, 202600, 204600, 302400, 403200,
         403800, 404700, 500300, 503200, 704700, 900100, 1001500, 1101500, 2300500, 2800900),
    (27500, 320000, 680000): (100600, 100900, 102700, 102900, 104900, 105600, 106300, 202000, 204000,
         300800, 302000, 303600, 304600, 405700, 500900, 600800, 601800, 900200, 901600, 1000700,
         2501400, 3300200, 4000100),
    (31000, 230000, 460000): (304300,),
    (31250, 276250, 556250): (1000900,),
    (32000, 250000, 500000): (103700,),
    (33000, 258000, 518000): (1101400,),
    (33500, 253000, 502000): (101000,),
    (35000, 145000, 403000): (103800,),
    (35000, 160000, 440000): (504400, 701000, 701500),
    (35000, 169000, 336000): (603800,),
    (35000, 180000, 490000): (200300, 201000, 400100, 500200),
    (35000, 190000, 530000): (103600, 105400, 105500, 200500, 303000, 501200, 502500, 503400, 601500,
         601700, 602600, 602800, 603000, 605000, 702200, 704800, 2301000, 2800600),
    (35000, 200000, 580000): (305900, 400300, 401300, 402700, 503000, 505300, 603100, 705000, 900600,
         1100900, 2300400, 2300600, 2301100, 2500200, 2500400, 2801000, 2801100, 3300100),
    (35000, 220000, 500000): (306000, 504100),
    (35000, 245000, 475000): (604800,),
    (35000, 260000, 500000): (703700,),
    (35000, 265000, 515000): (204800,),
    (35000, 267500, 507500): (204500,),
    (37000, 250000, 500000): (303200,),
    (40000, 109000, 410000): (304900,),
    (40000, 120000, 450000): (303900, 500500),
    (40000, 130000, 500000): (504300, 600300, 600700, 603300, 1100600),
    (40000, 150000, 600000): (101800, 104200, 105100, 401800, 404800, 505800, 602100, 602500, 604700,
         604900, 702300, 704000, 901100, 1101300, 2500900, 2801200),
    (40000, 200000, 565000): (100200, 102000, 104400, 202100, 203900, 301900, 304400, 500400, 504000,
         604100, 700200, 702700, 703800, 704200),
    (40000, 322500, 622500): (405200,),
    (41000, 251000, 481000): (603900,),
    (41250, 298750, 559750): (304800,),
    (42000, 299500, 560500): (2300300,),
    (50000, 155000, 441000): (204100,),
    (50000, 170000, 500000): (601300,),
    (50000, 172000, 505000): (703400,),
    (50000, 180000, 540000): (201800, 301000, 403900, 503600, 701100),
    (50000, 200000, 600000): (103200, 104700, 200800, 201600, 202400, 203300, 300300, 303300, 304000,
         304100, 501700, 501800, 602300, 602400, 603500, 604300, 604400, 604500, 703100, 1100100,
         1100400, 1100500),
    (50000, 200000, 630000): (102800, 200200, 200900, 201500, 204700, 205300, 401200, 402800, 500800,
         501900, 503500, 504200, 504500, 505500, 600500, 603200, 700700, 701400, 702000, 702500, 900500,
         901300, 901900, 1000200, 1000800, 1100300, 1101000, 2500600, 2800100, 2800300),
    (50000, 205000, 585000): (603700,),
    (50000, 210000, 650000): (201100, 300400, 301200, 301300, 404300, 1000300, 1001800, 1100200,
         1101700, 1101800),
    (50000, 280000, 530000): (604200, 1100700),
    (50000, 285000, 546000): (2300200,),
    (50000, 332500, 632500): (704400,),
    (50000, 350000, 650000): (605100,),
}
_EARLY = MappingProxyType({sid: limits for limits, ids in _EARLY_GROUPS.items() for sid in ids})
_GROWTH_PATH = Path(__file__).resolve().parents[2] / "assets/data/bond_growth_CN.json"
# Cumulative points relative to rank 10, for 10 through 15 inclusive.
# https://fgo.wiki/w/牵绊等级上限开放
_AFTER_TEN = (0, 1_090_000, 2_320_000, 3_680_000, 5_180_000, 6_820_000)


def _points(value):
    return type(value) is int and 0 < value <= 2000000


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate CN bond table keys")
    return result


@lru_cache(maxsize=1)
def _merge_growth(raw):
    # Cache on content, not timestamps. Two imports can replace this small
    # public table in the same second without changing the file size.
    rows = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=_unique)
    if not isinstance(rows, dict):
        raise ValueError("Invalid CN bond table")
    merged = dict(_PUBLIC)
    for key, row in rows.items():
        if not key.isascii() or not key.isdecimal() or key.startswith("0"):
            raise ValueError("Invalid CN servant ID")
        sid = int(key)
        # An explicit corrupt or conflicting entry is different from a
        # missing one. Quarantine that ID even if the delta alone agrees.
        known = merged.pop(sid, None)
        if not isinstance(row, list) or len(row) < 10:
            continue
        limits = tuple(row[7:10])
        if not all(type(n) is int for n in limits):
            continue
        eight, nine, ten = limits
        if (eight > 0 and _points(nine-eight) and _points(ten-nine)
                and (known is None or limits == known)):
            merged[sid] = limits
    return MappingProxyType(merged)


def growth():
    """Return CH cumulative thresholds by servant ID for imports and banner checks."""
    try:
        raw = _GROWTH_PATH.read_bytes()
    except FileNotFoundError:
        return _PUBLIC
    except OSError:
        return {}
    try:
        return _merge_growth(raw)
    except (ValueError, RecursionError):
        # Do not reuse a previous valid snapshot during a partial rewrite.
        return {}


def _next_points(sid, rank, points, thresholds):
    """Return a verified NEXT from an import, not only for the eight-bond tier.

    A nearly full ninth gem can look like nine to the engine. The existing
    cross-check recognises that false nine only when another party member's
    NEXT decreased by the same amount. Those members may be at levels above
    eight, so their current points are needed too. The first three growth
    thresholds for eight through ten come from ``growth()``. Above ten the
    published increments are common. Never ship a player's growth cache.
    """
    if (type(sid) is not int or type(rank) is not int or type(points) is not int
            or not 1 <= rank < 15 or sid not in thresholds):
        return None
    limits = thresholds[sid]
    if rank == 8:
        return (8, limits[1] - points) if limits[0] <= points < limits[1] else None
    try:
        rows = json.loads(_GROWTH_PATH.read_text("utf-8-sig"), object_pairs_hook=_unique)
    except FileNotFoundError:
        rows = {}
    except (OSError, ValueError, TypeError, RecursionError):
        return None
    if not isinstance(rows, dict):
        return None
    public = _PUBLIC.get(sid)
    if str(sid) not in rows:
        # Only an absent row permits a fallback. A bad row is a stop signal.
        if public is None or limits != public:
            return None
        if rank in (5, 6, 7):
            lo, hi = (_EARLY[sid] + (public[0],))[rank - 5:rank - 3]
            return (rank, hi - points) if lo <= points < hi else None
        if rank < 9:
            return None
        steps = (public[1],) + tuple(public[2] + n for n in _AFTER_TEN)
        lo, hi = steps[rank - 9:rank - 7]
        return (rank, hi - points) if lo <= points < hi else None
    row = rows[str(sid)]
    if (not isinstance(row, list) or len(row) < 15
            or any(type(n) is not int or n <= 0 for n in row[:15])
            or any(a >= b for a, b in zip(row[:15], row[1:15]))
            or tuple(row[7:10]) != tuple(limits)
            or (public is not None and 5 <= rank <= 7 and tuple(row[4:7]) != _EARLY[sid])
            or (public is not None and rank >= 9 and
                any(row[9+i] != public[2] + n for i, n in enumerate(_AFTER_TEN)))):
        return None
    return (rank, row[rank] - points) if row[rank - 1] <= points < row[rank] else None


def _recent_import(loop, history, missing):
    """Read current own-servant baselines from a new, complete CH import."""
    from .imports import batch, stamp
    source = batch(history.folder)
    if not 0 <= (datetime.now() - stamp(source[0].name)[0]).total_seconds() <= 1800:
        return {}
    return _read_import(loop, history, missing, source)


def _read_import(loop, history, missing, source):
    from .imports import batch, same_server
    from .planner import inactive
    data = json.loads(source[0].read_text("utf-8-sig"))
    cards, summary = data["servants"], data["summary"]
    if (not same_server(data, "CH") or summary.get("salvaged", False) is not False
            or data.get("complete", True) is not True or data.get("userSvtStorage")
            or type(summary.get("servants")) is not int or not isinstance(cards, list)
            or summary.get("servants") != len(cards)):
        return {}
    thresholds = growth()
    found = {}
    for pos in missing:
        sid = loop._care_ids.get(pos)
        if type(sid) is not int:
            continue
        owned = [card for card in cards if card.get("svtId") == sid and not inactive(card)]
        matches = [v for v in data["collection"] if v.get("svtId") == sid and not inactive(v)]
        if (len(owned) != 1 or owned[0].get("storage") is not False
                or type(owned[0].get("status")) is not int or len(matches) != 1):
            continue
        item = matches[0]
        rank, points = item.get("friendshipRank"), item.get("friendship")
        if type(rank) is not int:
            continue
        if rank == 8:
            found[pos] = None  # Known eight without points can only request review.
        remaining = _next_points(sid, rank, points, thresholds)
        if remaining is not None:
            found[pos] = remaining
    return found if source == batch(history.folder) else {}


def login_eight_for_comparison(loop, pos):
    """Only for checking an exact one-run gain. Never seed progress or a promotion."""
    from .imports import batch, stamp, STALE_HOURS
    source = getattr(loop, "_care_login_batch", None)
    history = getattr(loop, "_care_history", None)
    if not source or history is None or pos not in loop._care_known_eights:
        return None
    try:
        history.check()
        age = (datetime.now() - stamp(source[0].name)[0]).total_seconds()
        if not 0 <= age <= STALE_HOURS*3600 or batch(history.folder) != source:
            return None
        path = history.folder / "roster.json"
        if path.resolve() != path:
            return None
        row = json.loads(path.read_text("utf-8-sig"))["servants"]["CH"][loop._name(pos)]
        if (row.get("bondLevel") != 8 or row.get("bondMax") is not False
                or row.get("bondFrom", "login") != "login" or row.get("bondNext") is not None):
            return None
        item = _read_import(loop, history, (pos,), source).get(pos)
        history.check()
        if item and item[0] == 8:
            return item[1]
    except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError, RuntimeError):
        return None


def begin(loop, history, rows):
    loop._care_login_batch = None
    loop._care_progress = {}
    loop._care_early_gap = {}
    loop._care_known_eights = {r["place"] for r in rows if type(r.get("level")) is int
                                and r["level"] == 8 and loop._name(r["place"]) == r["name"]}
    if history is None:
        return
    try:
        history.check()
        path = history.folder / "roster.json"
        if path.resolve() != path:
            return
        cards = json.loads(path.read_text("utf-8-sig"))["servants"]["CH"] if path.is_file() else {}
        # A parsed-only migration can lack native known_bond rows entirely.
        # A local settlement (including a later unreadable one) takes priority.
        known = {r["place"] for r in rows}
        missing = {p for p in loop._care_ids if p not in known and loop._name(p)
                   and loop._care_stars.get(p) in (1, 2, 3, 4)
                   and cards.get(loop._name(p), {}).get("bondFrom", "login") == "login"
                   and cards.get(loop._name(p), {}).get("bondLevel") in (None, 8)}
        older = {}
        for item in rows:
            pos, name, level = item["place"], item["name"], item["level"]
            row = cards.get(name, {})
            if (pos in loop._care_known_eights and row.get("bondFrom", "login") == "login"
                    and row.get("bondLevel") in (None, 8)):
                missing.add(pos)
            if (not row or row.get("bondFrom") != "results" or row.get("bondMax") is not False
                    or type(level) is not int or row.get("bondLevel") != level
                    or not _points(row.get("bondNext")) or name != loop._name(pos)):
                continue
            when = datetime.fromisoformat(row["bondAt"])
            age = (datetime.now(when.tzinfo) - when).total_seconds()
            if age < 0:
                continue
            if age <= 1800:
                loop._care_progress[pos] = (level, row["bondNext"])
            else:
                older[pos] = (level, row["bondNext"])
        # A complete, recent login snapshot carries the current friendship of
        # every owned copy. Refresh the low-rarity eight-bond baselines and
        # every other own place as well: the latter can corroborate a small
        # NEXT decrease on the next settlement when a nearly full ninth gem
        # looks like nine. After a long pause the last results row can be
        # stale, and the import still proves the exact current points. Never
        # override a newer same-session result with this older snapshot.
        # A parsed import may be the only record of a rank below eight.
        # Only use it for a unique owned slot with a compatible login row.
        early = {}
        for pos, sid in loop._care_ids.items():
            if pos in known or type(sid) is not int or sid <= 0 or not loop._name(pos):
                continue
            star = loop._care_stars.get(pos)
            card = cards.get(loop._name(pos), {})
            level = card.get("bondLevel")
            if (type(star) is int and 1 <= star <= 5
                    and tuple(loop._care_ids.values()).count(sid) == 1
                    and card.get("bondFrom", "login") == "login"
                    and card.get("bondMax", False) is False and card.get("bondCap", 10) == 10
                    and (level is None or type(level) is int and level in (5, 6, 7))):
                early[pos] = level
        refresh = missing | early.keys()
        # A lantern opens a new cap. Neither the retained NEXT field nor
        # a pre-lift login snapshot can establish progress for that tier.
        refresh.update(p for p in known if p in loop._care_ids and loop._name(p)
                       and cards.get(loop._name(p), {}).get("bondFrom") != "lantern")
        if refresh:
            try:
                if missing & loop._care_known_eights:
                    from .imports import batch
                    loop._care_login_batch = batch(history.folder)
                found = _recent_import(loop, history, refresh)
                for pos in refresh - known:
                    value = found.get(pos)
                    if value and value[0] in (5, 6, 7):
                        if pos not in early or early[pos] not in (None, value[0]):
                            found.pop(pos)
                    elif pos not in missing:
                        found.pop(pos, None)
                native = {r["place"]: r.get("level") for r in rows}
                loop._care_known_eights.update(
                    p for p, value in found.items()
                    if (value is None or value[0] == 8) and native.get(p, 8) == 8)
                for p, value in found.items():
                    # An older import cannot lower a recorded nine, even
                    # if the latest results did not include its NEXT.
                    rank = native.get(p)
                    if value and type(rank) is int and rank >= 9 and value[0] < rank:
                        continue
                    if value and p not in loop._care_progress:
                        loop._care_progress[p] = value
            except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError):
                pass
        # Without a recent complete import, an older settlement NEXT is still a
        # usable lower-priority baseline. NEXT decreases while the same tier
        # holds; every consumer still requires a small positive decrease below
        # 50,000 points or the verified rollover formula. A large stale gap
        # therefore fails closed rather than authorizing an edit. Never let
        # this fallback replace a fresh result or a recent import value.
        for p, value in older.items():
            if p not in loop._care_progress:
                loop._care_progress[p] = value
        history.check()
    except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError):
        loop._care_progress = {}


def _session(loop):
    """Use the worker's actual rotation, never a global or disk-backed cache."""
    worker = getattr(getattr(loop, "log", None), "__self__", None)
    history = getattr(loop, "_care_history", None)
    if history is None or getattr(worker, "_era_rotation", None) is None:
        return None
    from Campaign.rotation import current
    rotation = current(loop)
    if (not rotation or rotation.stopped or rotation.worker is not worker
            or rotation.app.accounts is not history.manager or rotation.account != history.folder.name):
        return None
    history.check()
    owner = (history.folder, history._stamp, id(history.manager), id(getattr(worker, "device", worker)))
    stamp, cache = getattr(rotation, "_care_eights", (None, None))
    if stamp != owner:
        cache = {}
        rotation._care_eights = (owner, cache)
    return cache


def _keys(loop):
    ids = list(loop._care_ids.values())
    for pos in loop._own_places():
        sid, star, name = loop._care_ids.get(pos), loop._care_stars.get(pos), loop._name(pos)
        if (type(sid) is int and sid > 0 and ids.count(sid) == 1 and type(star) is int
                and star in (1, 2, 3, 4) and name):
            yield pos, (sid, star, name)


def resume(loop):
    """Restore once per loop, by servant identity even if the slot changed."""
    if hasattr(loop, "_care_eight_session"):
        return
    cache = loop._care_eight_session = _session(loop)
    loop._care_unread_nines = {}
    if not cache:
        return
    for pos, key in _keys(loop):
        if key not in cache or pos in loop.bond_full:
            continue
        old, misses, at = cache[key]
        level, now = loop._care_progress.get(pos, (None, None))
        if level not in (None, 8):
            continue
        loop._care_known_eights.add(pos)
        loop._care_unread_nines[pos] = misses
        if _points(old) and 0 <= monotonic() - at <= 1800:
            # A native projection may still have the pre-rotation reading.
            loop._care_progress[pos] = (8, min(now, old) if _points(now) else old)


def remember(loop):
    cache = getattr(loop, "_care_eight_session", None)
    if cache is None or _session(loop) is not cache:
        return
    for pos, key in _keys(loop):
        level, value = loop._care_progress.get(pos, (None, None))
        if pos in loop.bond_full or level not in (None, 8):
            cache.pop(key, None)
            continue
        misses = loop._care_unread_nines.get(pos, 0)
        if level == 8 or misses:
            old = cache.get(key)
            at = old[2] if old and misses and value == old[0] else monotonic()
            cache[key] = value, misses, at


def _hold_incomplete(loop, own, nexts, rows, previous, fresh):
    """Quarantine an incomplete CH reading for one more ordinary panel.

    The native roster stores NEXT and level separately. Do not combine a
    partial observation with an older value, or give it a new timestamp.
    This private baseline cannot corroborate an apparent rank nine.
    """
    if (len(own) != 5 or not getattr(loop, "_care_bond", False)
            or loop.team.server != "CH"
            or tuple(own) != tuple(p for p in range(1, 7) if p != loop.team.support_place)):
        return nexts
    ids = loop._care_ids
    values = None
    for col, pos in enumerate(own):
        level, old = previous.get(pos, (None, None))
        sid, star = ids.get(pos), loop._care_stars.get(pos)
        ssr = level in (8, 9) and star == 5
        if (type(level) is not int or not (ssr or level in (5, 6, 7)) or not _points(old)
                or type(sid) is not int or sid <= 0 or tuple(ids.values()).count(sid) != 1
                or type(star) is not int or not 1 <= star <= 5
                or pos in loop.bond_full or col in loop.max_seen
                or getattr(loop, "_care_unread_nines", {}).get(pos)
                or (not ssr and pos in getattr(loop, "_care_known_eights", ()))):
            continue
        row = rows[col]
        value = nexts[col] if col < len(nexts) else None
        if row is not None:
            if (not isinstance(row, dict) or row.get("max") is not False or row.get("cap") != 10
                    or type(row.get("level")) is not int or row["level"] not in (level, level + 1)
                    or row["level"] >= 10 or value is not None):
                continue
        elif value is not None and not (_points(value) and 0 < old - value < 40000):
            continue
        if values is None:
            values = list(nexts)
        if col < len(values):
            values[col] = None
        rows[col] = None
        fresh.pop(pos, None)
        loop._care_early_gap[pos] = (sid, star, level, old)
    return values if values is not None else nexts


def resolve(loop, read):
    """Run before native persistence. Never turn an existing nine into an eight.

    A small drop matching a second party member's gain means that NEXT is
    still counting down on the same bond. A real rank-up resets NEXT. The
    kernel samples the centre of a gem, which lights up halfway through.
    """
    previous = getattr(loop, "_care_progress", None)
    if previous is None:
        return read
    loop._care_early_gap = {}
    nexts, levels = read
    own = loop._own_places()
    if not levels or len(levels) != len(own) or nexts is None or len(nexts) > len(own):
        return read
    if not nexts:
        # The engine may trim every NEXT while reporting all five ranks.
        # Leave the eight-bond path and other prior readings untouched.
        out, fresh = list(levels), dict(previous)
        _hold_incomplete(loop, own, nexts, out, previous, fresh)
        loop._care_progress = fresh
        return nexts, out
    deltas, fresh = {}, {}
    ids = getattr(loop, "_care_ids", {})
    misses = getattr(loop, "_care_unread_nines", {})
    for col, (pos, value, row) in enumerate(zip(own, nexts, levels)):
        if not isinstance(row, dict) or not _points(value) or type(row.get("level")) is not int:
            continue
        fresh[pos] = (row["level"], value)
        sid = ids.get(pos)
        if (pos in previous and _points(previous[pos][1]) and row.get("max") is False
                and pos not in loop.bond_full and col not in getattr(loop, "max_seen", ())
                and not misses.get(pos) and type(sid) is int and sid > 0
                and tuple(ids.values()).count(sid) == 1):
            deltas[pos] = previous[pos][1] - value
    out = list(levels)
    for col, pos in enumerate(own):
        if (pos not in deltas or previous[pos][0] != 8
                or loop._care_stars.get(pos) not in (1, 2, 3, 4) or pos in loop.bond_full):
            continue
        row, gain = levels[col], deltas[pos]
        if (row["level"] != 9 or row.get("cap") != 10 or row.get("max") is not False
                or not 0 < gain < 50000):
            continue
        if any(p != pos and delta == gain and previous[p][0] == fresh[p][0]
               for p, delta in deltas.items()):
            out[col] = dict(row, level=8)
            fresh[pos] = (8, fresh[pos][1])
    nexts = _hold_incomplete(loop, own, nexts, out, previous, fresh)
    loop._care_progress = fresh
    return nexts, out
