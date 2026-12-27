"""Confirm low-rarity rank 8 -> 9 through a CH level-up overlay, before drops.

Only trusted per-place readings survive this round. Never retain a screenshot,
guess a level from the banner alone, or issue a gesture on a results page.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from functools import wraps

import cv2 as cv
import numpy as np
from . import bondprogress


def _growth():
    return {sid: ten-nine for sid, (_, nine, ten) in bondprogress.growth().items()}


def _rollover_gain(before, after, sid):
    if (type(before) is not int or not 0 < before < 50000 or type(sid) is not int
            or type(after) is not int or after <= 150000):
        return None
    total = _growth().get(sid, 0)
    gain = before + total - after
    return gain if after <= total and 0 < gain < 50000 else None


def _rollover(before, after, sid):
    return _rollover_gain(before, after, sid) is not None


@dataclass
class _Round:
    own: tuple
    before: dict
    ids: dict
    banner: bool = False
    banner_pairs: int = 0
    ordinary: bool = False
    confirmed: dict = field(default_factory=dict)
    unchanged: dict = field(default_factory=dict)
    partial: dict = field(default_factory=dict)
    short_eights: dict = field(default_factory=dict)
    banner_partial: dict = field(default_factory=dict)
    raised_eight: dict = field(default_factory=dict)
    saved_eights: set = field(default_factory=set)
    suspect: set = field(default_factory=set)
    conflicts: set = field(default_factory=set)
    reported: set = field(default_factory=set)
    transition_seen: bool = False
    entering_seen: bool = False
    transition_eights: set = field(default_factory=set)
    # Five bits from the native bond-panel event, scoped to this clear.
    # No frame, player text, global key or previous quest can supply a vote.
    badge_mask: int | None = None


def _begin(loop):
    from .integration import _target
    state = getattr(loop, "_care_banner", None)
    if state is not None or not getattr(loop, "_care_bond", False) or loop.team.server != "CH":
        return state
    bondprogress.resume(loop)
    own = tuple(loop._own_places())
    progress = getattr(loop, "_care_progress", {})
    before, ids = {}, {}
    for pos in own:
        star = loop._care_stars.get(pos)
        if type(star) is not int or star not in range(1, 5) or pos in loop.bond_full or _target(loop, pos):
            continue
        ids[pos] = loop._care_ids.get(pos)
        level, points = progress.get(pos, (None, None))
        if type(level) is int and level == 8:
            before[pos] = points
        elif level is None and pos in getattr(loop, "_care_known_eights", ()):
            before[pos] = None
    if ids:
        state = loop._care_banner = _Round(own, before, ids)
    return state


def _partial_ninth(hsv, grid, x, sid, points):
    """Independently check the fill edge against both neighbouring gems.

    An ordinary CH panel can show a bright centre well before rank nine.
    Require a coloured left edge, a dark grey right edge, and a matching
    NEXT fraction for this servant. An indistinct edge is not evidence.
    """
    limits = bondprogress.growth().get(sid)
    if not limits or not bondprogress._points(points):
        return False
    span = limits[1] - limits[0]
    if span <= 0 or not .37 <= 1 - points / span <= .78:
        return False
    y = grid["rows"][1]
    def sample(i, offset):
        px = round(x + grid["dx"] + i * grid["pitch"]) + offset
        return hsv[y-2:y+3, px:px+4, 1:].mean(axis=(0, 1))
    # The neighbour at index 2 must be lit, and index 4 must still be dark.
    s8, v8 = sample(2, 10)
    sl, vl = sample(3, -10)
    sr, vr = sample(3, 10)
    s10, v10 = sample(4, 10)
    return (min(s8, sl) > 110 and min(v8, vl) > 165 and max(sr, s10) < 78
            and max(vr, v10) < 100 and min(vr, v10) > 20 and abs(vr - v10) < 28)


def _displayed_gain(loop, frame, col):
    """Read one CH +x,xxx(+y,yyy) row. Other formats have no authority here."""
    spec = loop.readers.spec["results"]["columns"]
    x = round(spec["first"] + col * spec["pitch"])
    bgr = frame[729:786, x-15:x+310]
    hsv = cv.cvtColor(bgr, cv.COLOR_BGR2HSV)

    def components(light):
        mask = cv.inRange(hsv, (12, 100, light), (45, 255, 255))
        return sorted((int(a)-15, int(w), int(h))
                      for a, _, w, h, area in cv.connectedComponentsWithStats(mask)[2][1:] if area > 15)

    marks = components(115)
    if len(marks) == 13:
        # A dim gold fringe can join two adjacent digits after a comma.
        # Require two separate bright cores inside that one wide glyph.
        # Keep the original signs, delimiters and unmodified OCR pixels.
        wide = [i for i, (_, w, h) in enumerate(marks) if 30 <= w <= 50 and 32 <= h <= 43]
        if len(wide) != 1 or wide[0] not in (3, 4, 10, 11):
            return None
        i = wide[0]
        left, width, _ = marks[i]
        cores = [(a, w, h) for a, w, h in components(145) if left <= a and a+w <= left+width]
        if (len(cores) != 2 or cores[0][0]+cores[0][1] > cores[1][0]
                or not all(10 <= w <= 26 and 32 <= h <= 43 for _, w, h in cores)):
            return None
        marks[i:i+1] = cores
    if len(marks) != 14:
        return None
    # The signs and parentheses delimit the digit crops. Reject clipped
    # rows and other layouts instead of splitting at a fixed digit width.
    for i, left in ((0, 0), (7, 157)):
        a, w, h = marks[i]
        if not (abs(a - left) <= 12 and 17 <= w <= 26 and 21 <= h <= 32):
            return None
        if not (4 <= marks[i+2][1] <= 10 and 10 <= marks[i+2][2] <= 20
                and all(32 <= marks[i+j][2] <= 43 for j in (1, 3, 4, 5))
                and 6 <= marks[i+6][1] <= 15 and 42 <= marks[i+6][2] <= 50):
            return None
    parts = []
    for i in (0, 7):
        left, right = marks[i][0] + marks[i][1], marks[i+6][0]
        value = loop.readers._number(frame, [x+left+2, 728, x+right-1, 785])
        if type(value) is not int or not 1000 <= value <= 9999:
            return None
        parts.append(value)
    return tuple(parts)


def _dark_tenth(loop, frame, col):
    """Bright eighth/ninth centres beside a still-unlit tenth in the same column."""
    spec = loop.readers.spec["results"]["columns"]
    grid = spec["gems"]["grid"]
    x = spec["first"] + col * spec["pitch"] + grid["dx"]
    y = grid["rows"][1]

    def centre(i):
        px = round(x + i * grid["pitch"])
        area = frame[y-2:y+3, px-3:px+4]
        return cv.cvtColor(area, cv.COLOR_BGR2HSV)[:, :, 1:].mean(axis=(0, 1))

    s8, v8 = centre(2)
    s9, v9 = centre(3)
    s10, v10 = centre(4)
    return min(s8, s9) > 120 and min(v8, v9) > 160 and s10 < 60 and 20 < v10 < 90


# Per-character ink percentages across twelve horizontal and twelve vertical
# bands of the CH 等级提升 badge. The large banner is shared by all columns.
_BADGE = np.array([
    [11,52,29,8,57,8,50,10,55,11,22,11, 0,17,29,32,33,29,38,45,57,34,10,0],
    [10,39,30,35,47,33,31,38,33,24,50,11, 0,25,57,34,18,51,54,29,46,48,18,0],
    [25,38,42,42,37,26,50,22,25,34,35,24, 1,16,85,23,14,60,31,49,43,48,31,0],
    [7,31,27,19,21,72,21,21,20,19,23,13, 0,14,29,57,40,17,11,35,64,7,12,9],
], dtype=np.float32)


def _column(loop, col):
    spec = loop.readers.spec["results"]["columns"]
    return round(spec["first"] + col * spec["pitch"])


def _badge_ink(loop, frame, col, *, offset, contrast):
    """Recognise the small promotion label on this portrait only."""
    if (not isinstance(frame, np.ndarray) or frame.shape != (1080, 1920, 3)
            or frame.dtype != np.uint8 or col not in range(5)):
        return False
    x = _column(loop, col)
    b, g, r = cv.split(frame[510+offset:558+offset, x+41:x+245].astype(np.int16))
    ink = ((r > 225) & (g > 209) & (b > 123) & (r-b > contrast)).astype(np.float32)
    if not .18 < ink.mean() < .40:
        return False
    for dy in (2, 1, 3, 0, 4):
        for dx in (2, 1, 3, 0, 4):
            for i, expected in enumerate(_BADGE):
                patch = ink[dy:dy+44, dx+i*50:dx+i*50+50]
                values = np.concatenate([cv.resize(patch, size, interpolation=cv.INTER_AREA).ravel()
                                         for size in ((1, 12), (12, 1))])
                delta = np.abs(values*100 - expected)
                if delta.mean() > 7 or delta.max() > 24:
                    break
            else:
                return True
    return False


def _badge(loop, frame, col, *, offset=0):
    return _badge_ink(loop, frame, col, offset=offset, contrast=25)


def _moving_badge(loop, frame, col):
    # The CH label bounces down by up to 30 pixels during a promotion.
    return any(_badge(loop, frame, col, offset=dy) for dy in (0, 25, 20, 30, 15, 10, 5))


def _complete_grid(loop, frame, col, rank):
    """Check both edges, the top and centre of every gem, including dark ones."""
    if rank == 9 and not _dark_tenth(loop, frame, col):
        return False
    spec = loop.readers.spec["results"]["columns"]
    grid = spec["gems"]["grid"]
    x = spec["first"] + col * spec["pitch"] + grid["dx"]
    for i in range(10):
        px = round(x + (i % 5) * grid["pitch"])
        y = grid["rows"][i // 5]
        patch = cv.cvtColor(frame[y-11:y+11, px-13:px+14], cv.COLOR_BGR2HSV)
        for dx, dy in ((-11, 0), (0, -9), (0, 0), (11, 0)):
            sat, val = patch[dy+9:dy+14, dx+11:dx+16, 1:].mean(axis=(0, 1))
            if i < rank:
                if val < 115 or sat < 45 or (i == 8 and val < 175):
                    return False
            elif sat > (60 if rank == 8 else 45) or not 10 < val < 135:
                return False
    return True


def _banner_eight(loop, first, second, col, sid, old, points, *, edge):
    """Prove a partial ninth or a new eight from this column alone."""
    limits = bondprogress.growth().get(sid)
    if not limits:
        return False
    span = limits[1] - limits[0]
    if not 0 < points <= span:
        return False
    try:
        if edge:
            if not bondprogress._points(old) or not points < old <= span:
                return False
        elif not all(_moving_badge(loop, f, col) and _complete_grid(loop, f, col, 8)
                     for f in (first, second)):
            return False
        gain = _displayed_gain(loop, first, col)
        if not gain or gain != _displayed_gain(loop, second, col):
            return False
        # A nearly full eighth can be stored as eight before a real 7 -> 8.
        # A reset is only valid within this clear's visible base + bonus.
        earned = sum(gain)
        if edge:
            return old - points == earned
        # Some servants have almost equal tier sizes. A ninth gem might
        # still be animating. Never clear a possible 8 -> 9 reset here.
        return span - points < earned and not 0 <= limits[2] - limits[1] - points < earned
    except (AttributeError, IndexError, KeyError, TypeError, ValueError, cv.error):
        return False


def _departing(loop, frame, col):
    """A fading banner may outlast the panel. Reject occlusion or a new result."""
    if (not loop.templates.present(frame, "bond.banner")
            or loop.templates.present(frame, "results.bond.title")):
        return False
    x = _column(loop, col)
    hsv = cv.cvtColor(frame[628:846, x:x+300], cv.COLOR_BGR2HSV)
    # No remaining gold gain, NEXT text, or lit gold gems in this column.
    return (hsv[:, :, 2].std() > 15 and
            cv.countNonZero(cv.inRange(hsv, (12, 100, 115), (45, 255, 255))) < 40)


def _explicit_nine(loop, state, first, second, pos, reading, other):
    """A CH banner can disappear before a second complete grid is available.

    This path requires the local rank-up text, complete grid and both OCR
    numbers. It can never certify a first unknown rank or override a conflict.
    """
    if (not state.banner or reading[0] != 9 or not reading[2]
            or tuple(loop._own_places()) != state.own or loop.team.support_place in state.own
            or pos in loop.bond_full or loop._care_stars.get(pos) not in (1, 2, 3, 4)):
        return False
    col = state.own.index(pos)
    if (not loop.templates.present(first, "bond.banner") or not _moving_badge(loop, first, col)
            or not _complete_grid(loop, first, col, 9)
            or (other != reading and (other is not None or not _departing(loop, second, col)))):
        return False
    limits = bondprogress.growth().get(state.ids[pos])
    gain = _displayed_gain(loop, first, col)
    if not limits or not gain:
        return False
    points, old = reading[1], state.before[pos]
    eight, nine, ten = limits
    # The visible NEXT must have just reset. The amount already earned on
    # tier nine must be smaller than this clear's base plus bonus.
    earned = ten - nine - points
    if not 0 <= earned < sum(gain):
        return False
    if old is None:
        return pos in getattr(loop, "_care_known_eights", ()) and points > nine-eight
    return _rollover_gain(old, points, state.ids[pos]) == sum(gain)


def _gain_matches(loop, first, second, col, sid, old, points, misses=0, *, overlay=False,
                  paired_edge=False):
    limits = bondprogress.growth().get(sid)
    if not limits or not bondprogress._points(old) or not bondprogress._points(points):
        return False
    eight, nine, ten = limits
    if not (0 < points < old <= nine-eight and points < ten-nine-50000):
        return False
    try:
        parts = _displayed_gain(loop, first, col)
        if not parts or parts != _displayed_gain(loop, second, col):
            return False
        count, remainder = divmod(old-points, sum(parts))
        if remainder or count <= misses or count > 4:
            return False
        if overlay:
            # A rank-up animation elsewhere can hide or shift this column.
            # Require a single, exact gain plus both tenth-gem checks below.
            if count != 1 or misses:
                return False
        elif count == 1:
            return True
        elif paired_edge and misses in (1, 2) and count == misses + 1:
            # Both ordinary frames independently proved the same partial
            # ninth, including its dark tenth and tier-specific fill range.
            # A prior clipped rank can leave the reliable NEXT one run behind.
            return all(not _moving_badge(loop, img, col) for img in (first, second))
        # A skipped panel may leave the baseline a few clears behind. Do not
        # infer a rank from the multiple alone. If this were a nine, its tenth
        # gem would be over 65% full, visibly lit at the centre on both frames.
        return (points * 100 < min(nine-eight, ten-nine) * 35
                and _dark_tenth(loop, first, col) and _dark_tenth(loop, second, col))
    except (AttributeError, IndexError, KeyError, TypeError, ValueError, cv.error):
        return False


def _short_bounds(loop, hsv, x, *, ordinary=False):
    """Locate a whole short CH NEXT line without relying on a guessed value."""
    # In the CH short layouts the fixed number box can include the
    # right end of the T. Never move the box on a guess about the value.
    if tuple(loop.readers.spec["results"]["columns"]["number"]) != (126, 786, 294, 846):
        return None
    band = hsv[786:846, x-6:x+302]
    if band.shape != (60, 308, 3):
        return None
    ink = cv.inRange(band, (12, 100, 115), (45, 255, 255))
    marks = sorted((int(a)-6, int(y), int(w), int(h))
                   for a, y, w, h, area in cv.connectedComponentsWithStats(ink)[2][1:]
                   if area > 15)
    # Ordinary panels may show just three digits without a comma. The
    # entire label then shifts right, while the last digit ends further left.
    # Do not accept this or the proportional five-digit layout on banners.
    if len(marks) != 9 and not (ordinary and len(marks) in (7, 10)):
        return None
    triple = len(marks) == 7
    comma_index = -1 if triple else len(marks) - 4
    end_x = marks[-1][0] + marks[-1][2]
    if triple:
        if not (24 <= marks[0][0] <= 40 and 253 <= end_x <= 270):
            return None
    else:
        comma, cy, cw, ch = marks[comma_index]
        # Narrow 1s shift the comma right. Require a corresponding narrow
        # digit after the comma instead of widening the four-digit layout.
        upper = 208 if len(marks) == 10 and min(m[2] for m in marks[-3:]) <= 21 else 199
        if not (0 <= marks[0][0] <= 10 and 280 <= end_x <= 292
                and 181 <= comma <= upper and 35 <= cy <= 42 and 5 <= cw <= 10 and 13 <= ch <= 20):
            return None
    if not (all(5 <= y <= 11 and 34 <= h <= 42 and
                    (27 <= w <= 39 if i < 4 else 14 <= w <= 33)
                    for i, (_, y, w, h) in enumerate(marks) if i != comma_index)
            and all(0 <= right[0]-left[0]-left[2] <= 7
                    for i, (left, right) in enumerate(zip(marks, marks[1:])) if i != 3)):
        return None
    tx, ty, tw, th = marks[3]
    end, digit = tx+tw, marks[4][0]
    if not 10 <= digit-end <= 16:
        return None
    if triple:
        if not (128 <= tx <= 146 and 172 <= digit <= 194):
            return None
    elif len(marks) == 9:
        if not (106 <= tx <= 120 and 152 <= digit <= 168):
            return None
    elif not (98 <= tx <= 108 and 138 <= digit <= 154):
        return None
    # Require a complete top bar and centred, continuous stem. A leading
    # digit from a longer number cannot simply be treated as part of NEXT.
    tee = ink[ty:ty+th, tx+6:end+6]
    stem = tee[th//3:]
    cols = np.flatnonzero(stem.any(axis=0))
    if not (np.count_nonzero(tee[:7].any(axis=0)) == tw
            and np.count_nonzero(np.count_nonzero(tee[:7], axis=1) >= .85*tw) >= 3
            and 5 <= len(cols) <= 11 and abs(cols[0]+cols[-1]-(tw-1)) <= 4
            and stem[:, tw//2-1:tw//2+2].all()):
        return None
    return x+(end+digit)//2, x+end_x, 3 if triple else len(marks)-5


def _short_next(loop, frame, hsv, x):
    """Keep the four-digit banner fallback separate from ordinary results."""
    bounds = _short_bounds(loop, hsv, x)
    if bounds is None:
        return None
    value = loop.readers._number(frame, [bounds[0], 786, x+294, 846])
    return value if type(value) is int and 1000 <= value <= 9999 else None


def _half_gem(loop, frame, col, level):
    """A coloured centre alone cannot prove a new sixth, seventh or eighth gem."""
    grid = loop.readers.spec["results"]["columns"]["gems"]["grid"]
    x = round(_column(loop, col) + grid["dx"] + (level - 5) * grid["pitch"])
    y = grid["rows"][1]
    patch = cv.cvtColor(frame[y-2:y+3, x-9:x+11], cv.COLOR_BGR2HSV)
    left = patch[:, :4, 1:].mean(axis=(0, 1))
    right = patch[:, -4:, 1:].mean(axis=(0, 1))
    return left[0] > 105 and left[1] > 115 and right[0] < 65 and 20 < right[1] < 90


def _ssr_eight(loop, frame, col, pos, sid, row, points, before, gap):
    """Only a known five-star eight can bridge the dim ninth-gem centre.

    A partial ninth gem can make the native rank disappear for multiple
    panels. Require the real decrease, the sum printed on this portrait
    and a visible fill edge consistent with its rank-eight NEXT range.
    This path never handles low-rarity substitutions or an existing nine.
    """
    if (loop._care_stars.get(pos) != 5 or not bondprogress._points(points)
            or (row is not None and (row.get("level") != 9 or row.get("cap") != 10))):
        return False
    level, old = before.get(pos, (None, None))
    if gap and gap[:3] == (sid, 5, 8):
        level, old = gap[2:]
    if (level != 8 or not bondprogress._points(old) or not 0 < old-points < 40000
            or _moving_badge(loop, frame, col)):
        return False
    gain = _displayed_gain(loop, frame, col)
    if not gain:
        return False
    if not ((not gap and old-points == sum(gain)) or old-points == 2*sum(gain)):
        return False
    limits = bondprogress.growth().get(sid)
    # A nearly complete ninth can look solid. With so few points left
    # on a true nine, the tenth centre would already have to be bright.
    if (limits and row is not None and (old-points == sum(gain) or gap)
            and points * 100 < min(limits[1]-limits[0], limits[2]-limits[1]) * 35
            and _dark_tenth(loop, frame, col)):
        return True
    grid = loop.readers.spec["results"]["columns"]["gems"]["grid"]
    return _partial_ninth(cv.cvtColor(frame, cv.COLOR_BGR2HSV), grid,
                          _column(loop, col), sid, points)


def _recover_short_next(loop, frame, read, *, pending=None):
    """Check short NEXT lines and keep a rank when only its gem centre lit up."""
    before = getattr(loop, "_care_progress", None)
    gaps = getattr(loop, "_care_early_gap", {})
    if (before is None or not read or not getattr(loop, "_care_bond", False)
            or loop.team.server != "CH" or not isinstance(frame, np.ndarray)
            or frame.shape != (1080, 1920, 3) or frame.dtype != np.uint8):
        return read
    nexts, levels = read
    own = tuple(loop._own_places())
    if (not levels or len(levels) != 5 or len(own) != 5 or nexts is None
            or len(nexts) > 5
            or own != tuple(p for p in range(1, 7) if p != loop.team.support_place)
            or not loop.templates.present(frame, "results.bond.title")
            or loop.templates.present(frame, "bond.banner")):
        return read
    # Readers.bond_next trims trailing None values without shifting any columns.
    values = list(nexts) + [None] * (5-len(nexts))
    ids = getattr(loop, "_care_ids", {})
    hsv = None
    length = len(nexts)
    ranks = None
    for col, (pos, row) in enumerate(zip(own, levels)):
        sid = ids.get(pos)
        if ((row is not None and (not isinstance(row, dict) or row.get("max") is not False))
                or pos in loop.bond_full or col in loop.max_seen
                or getattr(loop, "_care_unread_nines", {}).get(pos)
                or type(sid) is not int or sid <= 0 or tuple(ids.values()).count(sid) != 1):
            continue
        level, old = before.get(pos, (None, None))
        gap = gaps.get(pos) if pos not in before else None
        if (getattr(loop, "_care_stars", {}).get(pos) == 5
                and _ssr_eight(loop, frame, col, pos, sid, row, values[col], before, gap)):
            if ranks is None:
                ranks = list(levels)
            ranks[col] = dict(level=8, cap=10, max=False, fill=None)
            continue
        if row is None or (gap and gap[2] in (8, 9)):
            continue
        if pos not in before and not gap:
            # An ambiguous first panel is not a baseline. Do not reduce a
            # rank on colour alone or save just the NEXT half of this row.
            rank = row.get("level")
            if (type(rank) is int and rank in (6, 7, 8) and row.get("cap") == 10
                    and pos not in getattr(loop, "_care_known_eights", ())
                    and getattr(loop, "_care_stars", {}).get(pos) in (1, 2, 3, 4, 5)
                    and _half_gem(loop, frame, col, rank - 1)
                    and not _moving_badge(loop, frame, col)):
                if ranks is None:
                    ranks = list(levels)
                ranks[col] = values[col] = None
            continue
        if gap:
            # Never use a skipped observation for a short number, a new
            # occupant of this slot or a previously known eighth rank.
            if (gap[:2] != (sid, getattr(loop, "_care_stars", {}).get(pos))
                    or pos in getattr(loop, "_care_known_eights", ())
                    or values[col] is None or row.get("level") != gap[2] + 1):
                continue
            level, old = gap[2:]
        cap = row.get("cap")
        if (type(level) is not int or type(row.get("level")) is not int
                or type(cap) is not int or not (0 <= level < cap <= 15)
                or not bondprogress._points(old)):
            continue
        # Do not affect ninth-bond protection, MAX or a higher cap. A real
        # promotion resets NEXT and has a badge on this specific portrait.
        early = row["level"] != level
        # An apparently full ninth with no native NEXT still needs the
        # same rank-eight evidence after the short number is recovered.
        star = getattr(loop, "_care_stars", {}).get(pos)
        short_eight = (level == 8 and row["level"] == 9 and values[col] is None
                       and (star == 5 or (pending is not None and star in (1, 2, 3, 4))))
        if early and ((level not in (5, 6, 7) and not short_eight) or row["level"] != level + 1 or cap != 10
                      or pos not in getattr(loop, "_care_stars", {})
                      or _moving_badge(loop, frame, col)):
            continue
        current = values[col]
        if current is not None and early:
            if not bondprogress._points(current) or not 0 < old-current < 40000:
                continue
            gain = _displayed_gain(loop, frame, col)
            # A simultaneous level-up may obscure one settlement. For two
            # gains require the partial fill itself, including its dark edge.
            if not gain or not ((not gap and old-current == sum(gain))
                    or (old-current == 2*sum(gain) and _half_gem(loop, frame, col, level))):
                continue
            if ranks is None:
                ranks = list(levels)
            ranks[col] = dict(row, level=level)
            continue
        # On a four-digit line the fixed crop can read the stem of the
        # NEXT label as a leading 1. Only reconsider a same-rank increase,
        # never a normal countdown, an unchanged row or a promotion.
        if current is not None and (gap or not bondprogress._points(current)
                or not 11000 <= current < 20000 or not current-10000 < old < current
                or _moving_badge(loop, frame, col)):
            continue
        # At most five remaining digits plus two four-digit gain terms.
        if old >= 120000:
            continue
        if hsv is None:
            hsv = cv.cvtColor(frame, cv.COLOR_BGR2HSV)
        bounds = _short_bounds(loop, hsv, _column(loop, col), ordinary=True)
        if bounds is None:
            continue
        left, right, digits = bounds
        # Each crop must independently pass the native four-of-six OCR vote.
        value = loop.readers._number(frame, [left, 786, right+4, 846])
        if type(value) is not int or len(str(value)) != digits or not 0 < value < old:
            continue
        if current is not None and (digits != 4 or current != 10000 + value):
            continue
        other = loop.readers._number(frame, [left, 786, right+6, 846])
        if type(other) is not int or value != other:
            continue
        gain = _displayed_gain(loop, frame, col)
        if gain and old - value == sum(gain):
            if short_eight and star != 5:
                # A missing NEXT cannot by itself downgrade a possible nine.
                # Request a paired read, preserving the native row for now.
                if digits == 4 and _dark_tenth(loop, frame, col):
                    pending[pos] = value
                continue
            if short_eight and not _ssr_eight(loop, frame, col, pos, sid, row, value, before, gap):
                continue
            values[col] = value
            length = max(length, col + 1)
            if early:
                if ranks is None:
                    ranks = list(levels)
                ranks[col] = dict(row, level=level)
    if ranks is not None or values[:length] != list(nexts):
        return values[:length], ranks if ranks is not None else levels
    return read


def _read(loop, state, frame, *, partial=None, entering=False):
    """Only the unclustered ten-gem grid. An overlay is never proof of MAX."""
    from witchalice.vision.readers import _grid
    if (not isinstance(frame, np.ndarray) or frame.shape != (1080, 1920, 3)
            or frame.dtype != np.uint8 or len(state.own) != 5 or len(set(state.own)) != 5
            or loop.team.support_place in state.own or tuple(loop._own_places()) != state.own):
        return {}
    if not (entering or loop.templates.present(frame, "bond.banner")
            or loop.templates.present(frame, "results.bond.title")):
        return {}
    spec = loop.readers.spec["results"]["columns"]
    gems, grid = spec["gems"], spec["gems"]["grid"]
    dx1, y1, dx2, y2 = spec["number"]
    hsv = cv.cvtColor(frame, cv.COLOR_BGR2HSV)
    out = {}
    for col, pos in enumerate(state.own):
        if pos not in state.before or col in loop.max_seen:
            continue
        x = spec["first"] + col * spec["pitch"]
        row = _grid(hsv, x, gems)
        if row not in (("grid", 8), ("grid", 9)):
            continue
        full = True
        if row[1] == 9:
            # A centre-only average can turn a half-filled ninth gem into 9.
            cx = round(x + grid["dx"] + 3 * grid["pitch"])
            cy, r = grid["rows"][1], grid["r"]
            patch = hsv[cy-r:cy+r+1, cx-r:cx+r+1, 2]
            full = min(patch[:, :r].mean(), patch[:, -r:].mean()) >= gems["lit"]["patch"]
        # _number requires four agreeing high-confidence OCR reads. A missing
        # recognizer returns None, which cannot authorize an upgrade.
        points = loop.readers._number(frame, [round(x)+dx1, y1, round(x)+dx2, y2])
        if points is None and row[1] == 9:
            points = _short_next(loop, frame, hsv, round(x))
        if type(points) is int and 0 < points <= 2000000:
            if (partial is not None and row[1] == 9 and
                    _partial_ninth(hsv, grid, x, state.ids[pos], points)):
                partial[pos] = points
                full = False
            out[pos] = row[1], points, bool(full)
    return out


def _transition_gem(loop, frame, col, sid, points):
    """Match a dark or partially filled ninth gem even as the panel dims."""
    from witchalice.vision.readers import _grid
    spec = loop.readers.spec["results"]["columns"]
    grid = spec["gems"]["grid"]
    x = spec["first"] + col * spec["pitch"]
    y = grid["rows"][1]
    # Normalize against the eighth gem of this column only. Reject rows
    # already hidden by the animation rather than amplifying a black frame.
    px = round(x + grid["dx"] + 2 * grid["pitch"])
    light = frame[y-2:y+3, px-2:px+3].max(axis=2).mean()
    if light < 95:
        return None
    hsv = cv.cvtColor(cv.convertScaleAbs(frame, alpha=220/light), cv.COLOR_BGR2HSV)
    grid_read = _grid(hsv, x, spec["gems"])
    if grid_read == ("grid", 9) and _partial_ninth(hsv, grid, x, sid, points):
        return 9
    span = bondprogress.growth()[sid]
    if grid_read != ("grid", 8) or not .60 <= points / (span[1]-span[0]) <= 1:
        return None
    for k in (3, 4):
        px = round(x + grid["dx"] + k * grid["pitch"])
        sat, val = hsv[y-2:y+3, px-2:px+3, 1:].mean(axis=(0, 1))
        if sat > 64 or not 20 < val < 100:
            return None
    return 8


def _max_transition(loop, state, first, second, anchor):
    """A different servant hits MAX just as the CH title disappears.

    The next frame can already be shaded by a large promotion banner. Use
    the visible pre-banner NEXT and gain only with two matching local grids
    and an independent NEXT confirmation on the second frame.
    """
    if not loop.templates.present(second, "bond.banner"):
        return
    state.banner = True
    if (loop.templates.present(second, "results.bond.max") != anchor
            or tuple(loop._own_places()) != state.own or len(state.own) != 5
            or loop.team.support_place in state.own):
        return
    start, y, end, bottom = loop.readers.spec["results"]["columns"]["number"]
    verified, pending = set(), {}
    for col, pos in enumerate(state.own):
        old, sid = state.before.get(pos), state.ids.get(pos)
        x = _column(loop, col)
        if (not bondprogress._points(old) or old <= 50000 or sid not in bondprogress.growth()
                or loop._care_ids.get(pos) != sid or tuple(loop._care_ids.values()).count(sid) != 1
                or col in loop.max_seen or pos in loop.bond_full or pos in state.confirmed
                or pos in state.suspect or pos in state.conflicts or pos in state.reported
                or pos in state.unchanged or loop._care_unread_nines.get(pos, 0)
                or x <= (anchor[0]+anchor[2])/2 <= x+300
                or any(_moving_badge(loop, f, col) for f in (first, second))):
            continue
        eight, nine, _ = bondprogress.growth()[sid]
        box = [x+start, y, x+end, bottom]
        points = loop.readers._number(first, box)
        if not bondprogress._points(points) or not 0 < points < old <= nine-eight:
            continue
        gain = _displayed_gain(loop, first, col)
        if not gain or old-points != sum(gain):
            continue
        rank = _transition_gem(loop, first, col, sid, points)
        if not rank or rank != _transition_gem(loop, second, col, sid, points):
            continue
        other = loop.readers._number(second, box)
        if other is not None and other != points:
            continue
        if other is None and second[y:bottom, x+start:x+end].max() >= 200:
            # A visible but unreadable number cannot be called occluded.
            continue
        if other == points:
            verified.add(gain)
        pending[pos] = (rank, points, gain)
    for pos, (rank, points, gain) in pending.items():
        # An occluded NEXT needs another reserve with the same independently
        # measured gain and a stable NEXT. Never borrow its rank or points.
        if gain not in verified:
            continue
        if rank == 9:
            state.partial[pos] = state.banner_partial[pos] = points
        else:
            state.raised_eight[pos] = points
        state.unchanged[pos] = points
        state.transition_eights.add(pos)


def _badges(loop, frame):
    # The small label can also bounce above the original portrait line.
    # The wider search only locates an unrelated animation, never a nine.
    return {col for col in range(5) if _moving_badge(loop, frame, col)
            or any(_badge(loop, frame, col, offset=dy) for dy in (-5,-10,-15,-20,-25,-30))}


def _other_badges(loop, first, second, entering):
    left = entering if entering is not None else _badges(loop, first)
    right = _badges(loop, second)
    if left and not right:
        # Recheck only a badge already identified on the first frame.
        # JPEG chroma averaging can dim its outline by a few levels.
        # Retain all four character checks, both local OCR reads and the
        # native banner check. Never use this retry to confirm a promotion.
        right = {col for col in left if any(_badge_ink(loop, second, col, offset=dy, contrast=20)
                 for dy in range(-30,31,5))}
    return left, right


def _ordinary_eight(loop, first, second, col, sid, old, points, misses):
    """An earlier almost-filled eighth can leave a stale, small NEXT.

    After a missed banner accept the reset only on two ordinary panels
    proving eight complete gems and the exact same gain for this column.
    An equally plausible rollover to nine must still stop for review.
    """
    limits = bondprogress.growth().get(sid)
    if not limits or not (bondprogress._points(old) and old < 50000
                          and bondprogress._points(points) and points > 150000):
        return False
    eight, nine, ten = limits
    if points > nine - eight or misses not in (0, 1, 2):
        return False
    try:
        for image in (first, second):
            if (not loop.templates.present(image, "results.bond.title")
                    or loop.templates.present(image, "bond.banner")
                    or _moving_badge(loop, image, col)
                    or not _complete_grid(loop, image, col, 8)):
                return False
        gain = _displayed_gain(loop, first, col)
        if not gain or gain != _displayed_gain(loop, second, col):
            return False
        earned = sum(gain)
        if not 0 < earned < 50000:
            return False
        clears, remainder = divmod(old + nine - eight - points, earned)
        if remainder or not misses < clears <= 4:
            return False
        alternate = old + ten - nine - points
        return not (points <= ten - nine and alternate > 0 and alternate % earned == 0)
    except (AttributeError, IndexError, KeyError, TypeError, ValueError, cv.error):
        return False


def _pair(loop, state, first, native_max, *, transition=None, entering=None, resets=None, shorts=None):
    # Capture before running OCR. The banner may disappear within half a second.
    loop.cancel.check()
    loop.clock.sleep(.12, loop.cancel)
    try:
        second = loop.device.screenshot()
    except (OSError, RuntimeError, ValueError, cv.error):
        # An optional read cannot authorize anything or cancel normal counting.
        return
    loop.cancel.check()
    if (second is first or not isinstance(second, np.ndarray) or second.shape != (1080, 1920, 3)
            or second.dtype != np.uint8 or np.shares_memory(first, second)):
        return
    native_max(loop, second)
    try:
        if transition is not None:
            _max_transition(loop, state, first, second, transition)
            return
        edges_a, edges_b = {}, {}
        badges = None
        if entering is not None:
            # The incoming banner sometimes masks both titles for one poll,
            # then the portrait covers the NEXT/gain row. The second frame
            # must prove this is the same promotion. Never authorize a nine
            # from the untitled frame.
            if not loop.templates.present(second, "bond.banner"):
                return
            badges = _other_badges(loop, first, second, entering)
            if not badges[0].intersection(badges[1]):
                return
            state.banner = True
        a = _read(loop, state, first, partial=edges_a, entering=entering is not None)
        b = _read(loop, state, second, partial=edges_b)
    except (KeyError, AttributeError, TypeError, IndexError, ValueError, cv.error):
        return
    stable = {pos: v for pos, v in a.items() if b.get(pos) == v}
    for pos, value in (shorts or {}).items():
        if any(pos in rows and rows[pos][1] != value for rows in (a, b)):
            state.conflicts.add(pos)
    # Some level-up animations hide the native title for the entire panel.
    # An independent eight on the same two frames can corroborate a NEXT
    # decrease, just as the native results event does on a regular round.
    def independent(pos, *, allow_gap=False):
        return (pos not in state.conflicts and pos not in state.suspect
                and pos not in loop.bond_full
                and state.ids.get(pos) == loop._care_ids.get(pos)
                and type(state.ids.get(pos)) is int and state.ids[pos] > 0
                and tuple(loop._care_ids.values()).count(state.ids[pos]) == 1
                and (allow_gap or not loop._care_unread_nines.get(pos, 0)))

    # A rank-up can be a five-star's 6 -> 7, or a nine without a prior
    # NEXT. Its badge locates the animation only. Require TWO local reads
    # of the same small decrease, base, bonus and dark tenth, and no local
    # promotion. Never borrow another column's gain or carry a stale miss.
    if state.banner:
        for pos, (level, points, _) in stable.items():
            col = state.own.index(pos)
            old = state.before[pos]
            if (level != 9 or not bondprogress._points(old) or not 0 < old-points < 50000
                    or not independent(pos) or col in loop.max_seen or pos in state.confirmed
                    or pos in state.unchanged or pos in state.reported
                    or getattr(loop, "_care_stars", {}).get(pos) not in (1, 2, 3, 4)):
                continue
            if badges is None:
                badges = _other_badges(loop, first, second, entering)
            left, right = badges
            # A portrait can slide over the rising servant between the two
            # NEXT readings. Accept an earlier independent title-panel vote
            # only for a single *other* column. Never infer a promotion.
            masked = (not right and len(left) == 1 and entering is None and old > 50000
                      and state.badge_mask == 1 << next(iter(left))
                      and loop.templates.present(first, "bond.banner")
                      and loop.templates.present(second, "bond.banner"))
            if ((left & right or masked) and col not in left and col not in right
                    and _gain_matches(loop, first, second, col, state.ids[pos], old, points, overlay=True)):
                state.banner_partial[pos] = state.unchanged[pos] = points
    if entering is not None:
        return

    # Keep these confirmations local. A disappearing column cannot serve as
    # a second servant's gain baseline, even if its own evidence is complete.
    if state.banner:
        for pos, reading in a.items():
            if (not independent(pos) or pos in state.unchanged or pos in state.reported
                    or (pos in stable and state.before[pos] is not None)):
                continue
            try:
                explicit = _explicit_nine(loop, state, first, second, pos, reading, b.get(pos))
            except (KeyError, AttributeError, TypeError, IndexError, ValueError, cv.error):
                continue
            if explicit:
                if pos in state.confirmed and state.confirmed[pos] != reading[1]:
                    state.conflicts.add(pos)
                else:
                    state.confirmed[pos] = reading[1]

    def decrease(pos, points):
        old = state.before.get(pos)
        if (bondprogress._points(old) and 0 < old - points < 50000
                and pos not in state.confirmed and independent(pos)):
            return old - points

    # Use only paired readings from this overlay. A verified rank-up can
    # corroborate a different slot's decreasing NEXT even if no clear eight
    # is visible. Resolve both directions independently of column order.
    gains = {}
    for pos, (level, points, full) in stable.items():
        col = state.own.index(pos)
        verified = state.raised_eight.get(pos, state.banner_partial.get(pos))
        if verified is not None and (
                points != verified or (pos in state.raised_eight and level != 8)
                or (pos in state.partial and level == 9 and full
                    and all(_complete_grid(loop, f, col, 9) for f in (first, second)))):
            state.conflicts.add(pos)
            continue
        old = state.before[pos]
        edge = level == 9 and not full and edges_a.get(pos) == edges_b.get(pos) == points
        if (state.banner and (edge or level == 8) and independent(pos, allow_gap=level == 8)
                and pos not in state.confirmed and pos not in state.reported
                and pos not in state.unchanged and col not in loop.max_seen
                and _banner_eight(loop, first, second, col, state.ids[pos], old, points, edge=edge)):
            if edge:
                state.partial[pos] = state.banner_partial[pos] = points
            else:
                state.raised_eight[pos] = points
            state.unchanged[pos] = points
            continue
        if (resets and resets.get(pos) == points and not state.banner and state.ordinary
                and level == 8 and independent(pos, allow_gap=True) and col not in loop.max_seen
                and pos not in state.confirmed and pos not in state.reported and pos not in state.unchanged
                and getattr(loop, "_care_stars", {}).get(pos) in (1, 2, 3, 4)
                and _ordinary_eight(loop, first, second, col, state.ids[pos], old, points,
                                    loop._care_unread_nines.get(pos, 0))):
            state.raised_eight[pos] = state.unchanged[pos] = points
            continue
        if (not state.banner and state.ordinary and level == 9 and independent(pos, allow_gap=True)
                and pos not in state.confirmed and pos not in state.reported):
            misses = loop._care_unread_nines.get(pos, 0)
            if shorts and pos in shorts:
                # Both local reads must match the alternate crop. Require
                # exactly one visible gain and two dark tenth gems.
                if (points == shorts[pos] and not misses and col not in loop.max_seen
                        and not ((state.badge_mask or 0) & (1 << col))
                        and all(loop.templates.present(f, "results.bond.title")
                                and not loop.templates.present(f, "bond.banner")
                                and col not in _badges(loop, f) for f in (first, second))
                        and _gain_matches(loop, first, second, col, state.ids[pos], old, points,
                                          overlay=True)):
                    state.short_eights[pos] = state.partial[pos] = state.unchanged[pos] = points
                continue
            known = old is None and pos in getattr(loop, "_care_known_eights", ())
            dropped = bondprogress._points(old) and 0 < old - points < 50000
            # A new reserve can have a login rank but no recent NEXT. An
            # older login can only corroborate one exact visible gain on an
            # ordinary panel, with two dark tenth gems. Never roll it over.
            verified = False
            if known and not misses and not edge:
                prior = bondprogress.login_eight_for_comparison(loop, pos)
                verified = _gain_matches(loop, first, second, state.own.index(pos),
                                         state.ids[pos], prior, points, overlay=True)
            if (verified or (edge and not misses and (known or dropped)) or
                    (dropped and _gain_matches(loop, first, second, state.own.index(pos),
                                              state.ids[pos], old, points, misses, paired_edge=edge))):
                state.partial[pos] = points
                state.unchanged[pos] = points
                continue
        sid = state.ids[pos]
        if (type(sid) is not int or sid <= 0 or sid != loop._care_ids.get(pos)
                or tuple(loop._care_ids.values()).count(sid) != 1):
            state.conflicts.add(pos)
            continue
        rollover = _rollover_gain(old, points, sid) if level == 9 and full else None
        if rollover is not None:
            if pos in state.confirmed and state.confirmed[pos] != points:
                state.conflicts.add(pos)
            state.confirmed[pos] = points
            if independent(pos) and pos not in state.unchanged:
                gains[pos] = rollover
        elif level == 8 and type(old) is int and 0 < old - points < 50000:
            state.unchanged[pos] = points
            if (gain := decrease(pos, points)) is not None:
                gains[pos] = gain
    # Different bond CEs can give each reserve a different gain. Only a
    # verified rollover from this very pair can anchor the banner fallback.
    promoted = state.confirmed.keys() & gains.keys()
    for pos, (level, points, _) in stable.items():
        if (level != 9 or pos in state.reported or pos in gains
                or not (state.banner or (state.ordinary and promoted))):
            continue
        delta = decrease(pos, points)
        if delta in gains.values():
            state.unchanged[pos] = points
        elif (delta and state.banner and promoted and pos not in state.unchanged
              and _gain_matches(loop, first, second, state.own.index(pos), state.ids[pos],
                                state.before[pos], points, overlay=True)):
            state.banner_partial[pos] = points
            state.unchanged[pos] = points


def guard(loop, read):
    """Run after bondprogress.resolve and before the native roster event."""
    state = getattr(loop, "_care_banner", None)
    if state is None or not read:
        return read
    nexts, levels = (list(values or ()) for values in read)
    for col, pos in enumerate(state.own):
        if pos not in state.ids:
            continue
        row = levels[col] if col < len(levels) and isinstance(levels[col], dict) else {}
        level = row.get("level")
        points = nexts[col] if col < len(nexts) else None
        old = state.before.get(pos)
        verified = state.raised_eight.get(pos, state.banner_partial.get(pos))
        if (verified is not None and
                ((bondprogress._points(points) and points != verified)
                 or (level is not None and level not in (8, 9)) or row.get("max") == 1
                 or (pos in state.raised_eight and level == 9)
                 or row.get("cap") not in (None, 10))):
            # Even an apparent eight later in the animation must not erase
            # a conflicting NEXT. Suppress the roster write until reviewed.
            state.conflicts.add(pos)
            state.suspect.add(pos)
            loop._care_progress.pop(pos, None)
            # A conflicting NEXT can still be visible past the last level.
            if col < len(levels):
                levels[col] = None
            if col < len(nexts):
                nexts[col] = None
            continue
        if (type(level) is int and level == 8 and row.get("max") is False and row.get("cap") == 10
                and type(points) is int and type(old) is int and 0 < points < old < points + 50000):
            state.unchanged[pos] = points
        # Near zero the engine can trim the last OCR column, even across
        # several runs. Preserve the last genuine NEXT, never invent a zero.
        missing = type(points) is not int or not 0 < points <= 2000000
        carry = missing and type(old) is int and old > 0 and pos not in loop.bond_full
        if carry and level in (None, 8):
            loop._care_progress[pos] = (8, old)
        if level == 8 and row.get("max") is False and row.get("cap") == 10:
            if missing:
                # A truncated NEXT must not refresh an older number's timestamp.
                levels[col] = None
            elif points == verified:
                state.saved_eights.add(pos)
        if pos in state.confirmed and level is not None and level != 9:
            state.conflicts.add(pos)
        if pos in state.before and (row.get("max") == 1 or type(level) is int and level > 9):
            state.conflicts.add(pos)
            state.suspect.add(pos)
        if level != 9 or row.get("max") == 1:
            continue
        partial = state.banner_partial if state.banner else state.partial
        if (pos in partial and points == partial[pos] and row.get("cap") == 10
                and row.get("max") is False and pos not in state.conflicts and pos not in state.confirmed
                and pos not in loop.bond_full and col not in loop.max_seen
                and state.ids[pos] == loop._care_ids.get(pos) and tuple(loop._own_places()) == state.own):
            levels[col] = dict(row, level=8, fill=None)
            loop._care_progress[pos] = (8, points)
            state.saved_eights.add(pos)
            continue
        if pos in state.unchanged and points != state.unchanged[pos]:
            # During the animation an earlier pair can still show the old
            # eight. Do not let it erase a later, different NEXT under nine.
            state.conflicts.add(pos)
        if (type(level) is int and row.get("max") is False and row.get("cap") == 10
                and type(points) is int and state.confirmed.get(pos) == points
                and pos not in state.unchanged and pos not in state.conflicts):
            state.reported.add(pos)
            continue
        # Avoid persisting an ambiguous nine. A later overlay can still supply
        # a verified pair before the current run is counted.
        if carry and not state.banner and pos not in state.confirmed:
            loop._care_progress[pos] = (8, old)
        else:
            # A nine with no earlier eight is also unverified. It must not
            # enter the roster or cause an automatic team edit.
            state.before.setdefault(pos, None)
            state.suspect.add(pos)
            if pos in state.confirmed and not missing and state.confirmed[pos] != points:
                state.conflicts.add(pos)
            loop._care_progress.pop(pos, None)
        levels[col] = None
        if col < len(nexts):
            nexts[col] = None
    return nexts, levels


def _finish(loop):
    from .integration import _flag
    state = getattr(loop, "_care_banner", None)
    if state is None:
        return
    nexts, rows = [None]*len(state.own), [None]*len(state.own)
    updated = set()
    for col, pos in enumerate(state.own):
        if pos not in state.before:
            continue
        points = state.confirmed.get(pos)
        banner_eight = pos in state.banner_partial or pos in state.raised_eight
        identity_ok = (tuple(loop._care_ids.values()).count(state.ids[pos]) == 1
                       and loop._care_stars.get(pos) in (1, 2, 3, 4) and pos != loop.team.support_place)
        same = (state.own == tuple(loop._own_places()) and state.ids[pos] == loop._care_ids.get(pos)
                and pos not in state.conflicts and ((points is None and not banner_eight) or identity_ok))
        if (same and pos in state.unchanged and points is None
                and col not in loop.max_seen and pos not in loop.bond_full):
            loop._care_progress[pos] = (8, state.unchanged[pos])
            loop._care_unread_nines.pop(pos, None)
            if banner_eight and pos not in state.saved_eights and pos not in state.suspect:
                nexts[col] = state.unchanged[pos]
                rows[col] = dict(level=8, cap=10, max=False, fill=None)
                updated.add(pos)
            continue
        if (same and not state.banner and pos not in state.suspect and points is None
                and col not in loop.max_seen and pos not in loop.bond_full):
            # Count once per completed run, including a completely missed
            # column or panel. Repeated polls of the same run are not misses.
            old = state.before[pos]
            level, now = loop._care_progress.get(pos, (None, None))
            if old is None and level == 8 and bondprogress._points(now):
                loop._care_unread_nines.pop(pos, None)
                continue
            if bondprogress._points(old):
                loop._care_progress[pos] = (8, old)
            misses = loop._care_unread_nines.get(pos, 0) + 1
            loop._care_unread_nines[pos] = misses
            if misses <= 2:
                continue
        if (same and points is not None and pos not in state.unchanged and pos not in state.reported
                and col not in loop.max_seen and pos not in loop.bond_full):
            nexts[col] = points
            rows[col] = dict(level=9, cap=10, max=False, fill=None)
            updated.add(pos)
        elif (not same or pos not in state.reported or pos in state.unchanged or col in loop.max_seen):
            getattr(loop, "_era_nine", set()).discard(pos)
            if not same or pos in state.unchanged or col in loop.max_seen:
                detail = "从者身份、羁绊读数或满绊标记不一致"
            elif state.before[pos] is None and pos not in getattr(loop, "_care_known_eights", ()):
                detail = "缺少该从者此前的 8 绊记录"
            elif state.banner:
                detail = "升级动画中未能核实该位置的等级提升、菱形与结算点数"
            else:
                detail = "结算中的羁绊等级或剩余点数不完整"
            _flag(loop, pos, f"未能确认是否升至 9 绊，{detail}。已暂停，请核对从者资料")
    if updated:
        # The native hook records the verified change. Retain other columns'
        # current readings, which were not part of this supplemental event.
        keep = {p: v for p, v in loop._care_progress.items() if p not in updated}
        gaps = getattr(loop, "_care_early_gap", {})
        loop._note_results("bond", (nexts, rows))
        loop._care_progress.update(keep)
        # These empty columns are placeholders, not another missed clear.
        loop._care_early_gap = {p: v for p, v in gaps.items() if p not in updated}
    bondprogress.remember(loop)
    loop._care_banner = None


def install():
    """Install after Care, before any QuestLoop instances are started."""
    from witchalice.flows.quest import QuestLoop
    if getattr(QuestLoop, "_care_banner_installed", False):
        return
    handle, note_max, read_bond = QuestLoop._handle, QuestLoop._note_max, QuestLoop._read_bond

    def overlay(loop, state, shot):
        if (not state.transition_seen and not state.banner
                and any(bondprogress._points(v) and v > 50000 for v in state.before.values())
                and not loop.templates.present(shot, "results.bond.title")
                and not loop.templates.present(shot, "bond.banner")
                and (anchor := loop.templates.present(shot, "results.bond.max"))):
            state.transition_seen = True
            _pair(loop, state, shot, note_max, transition=anchor)
        if (not state.banner and not state.entering_seen and not state.transition_seen
                and len(state.own) == 5 and any(bondprogress._points(v) for v in state.before.values())
                and not loop.templates.present(shot, "results.bond.title")
                and not loop.templates.present(shot, "bond.banner")
                and (badges := _badges(loop, shot))):
            state.entering_seen = True
            _pair(loop, state, shot, note_max, entering=badges)
        if (state.before and state.banner_pairs < 2
                and loop.templates.present(shot, "bond.banner")):
            state.banner = True
            for pos in state.transition_eights:
                col = state.own.index(pos)
                if _moving_badge(loop, shot, col) or _complete_grid(loop, shot, col, 9):
                    state.conflicts.add(pos)
            if any(p not in state.confirmed and p not in state.unchanged and (
                    (type(v) is int and v > 0) or
                    (v is None and p in getattr(loop, "_care_known_eights", ())
                     and _moving_badge(loop, shot, state.own.index(p))))
                    for p, v in state.before.items()):
                state.banner_pairs += 1
                _pair(loop, state, shot, note_max)

    panel = QuestLoop._panel

    @wraps(panel)
    def watch_panel(loop, shot, kind):
        visible = panel(loop, shot, kind)
        state = getattr(loop, "_care_banner", None)
        if (kind != "bond" or not state or not state.before or state.banner
                or not isinstance(shot, np.ndarray) or shot.shape != (1080, 1920, 3)):
            return visible
        if visible and not loop.templates.present(shot, "bond.banner"):
            if state.badge_mask is None:
                state.badge_mask = sum(1 << col for col in _badges(loop, shot))
        elif (state.badge_mask and loop.templates.present(shot, "bond.banner")):
            # _standing can consume the only unobscured reading while
            # waiting for the title. Observe even with MAX tracking off.
            overlay(loop, state, shot)
        return visible

    @wraps(note_max)
    def observe(loop, shot):
        result = note_max(loop, shot)
        state = _begin(loop)
        if state is not None:
            overlay(loop, state, shot)
        return result

    @wraps(read_bond)
    def verify(loop, shot):
        state = _begin(loop)
        raw = read_bond(loop, shot)
        shorts = {} if state and not state.banner else None
        read = _recover_short_next(loop, shot, raw, pending=shorts)
        # A banner may cover one NEXT column while another is already clear.
        # Let that remaining position use the ordinary panel's one paired read.
        if (state and read and not state.ordinary and
                any(pos not in state.confirmed and pos not in state.unchanged
                    and pos not in state.conflicts for pos in state.before)):
            # Only the native reading can request a reset check. A partial
            # ninth projected to eight must never qualify for it.
            resets = {} if state.banner or not raw else {
                p: value for p, value, row in zip(state.own, *raw)
                if bondprogress._points(state.before.get(p)) and state.before[p] < 50000
                and isinstance(row, dict) and row.get("level") == 8 and row.get("cap") == 10
                and row.get("max") is False and bondprogress._points(value) and value > 150000
                and p not in state.unchanged and p not in state.confirmed and p not in state.conflicts}
            if shorts or resets or any(p in state.before and isinstance(row, dict) and row.get("level") == 9
                   and (_rollover(state.before[p], value, state.ids[p]) or
                        (not state.banner and bondprogress._points(value) and
                         (state.before[p] is None or (bondprogress._points(state.before[p])
                          and 0 < state.before[p] - value < 50000))))
                   for p, value, row in zip(state.own, *read)):
                state.ordinary = True
                _pair(loop, state, shot, note_max, resets=resets, shorts=shorts)
        if shorts and not state.banner and state.own == tuple(loop._own_places()):
            # Restore only the independently read number. The normal guard
            # still decides the rank and rejects conflicting observations.
            values = list(read[0])
            for p, value in shorts.items():
                col = state.own.index(p)
                if (state.short_eights.get(p) == value and p not in state.conflicts and p not in state.confirmed
                        and p not in state.suspect and p not in loop.bond_full and col not in loop.max_seen
                        and state.ids.get(p) == loop._care_ids.get(p)):
                    values.extend([None] * (col + 1 - len(values)))
                    values[col] = value
            return values, read[1]
        return read

    @wraps(handle)
    def route(loop, found, screen, first, scrolled):
        if found in ("results", "bond"):
            state = _begin(loop)
            if state and found == "bond":
                overlay(loop, state, screen)
        elif found in ("drops", "run.again"):
            if found == "drops" and first:
                _begin(loop)
            _finish(loop)
        return handle(loop, found, screen, first, scrolled)

    QuestLoop._panel = watch_panel
    QuestLoop._handle, QuestLoop._note_max, QuestLoop._read_bond = route, observe, verify
    QuestLoop._care_banner_installed = True
