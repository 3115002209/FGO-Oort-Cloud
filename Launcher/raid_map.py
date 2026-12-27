"""Read the open CH final chapter raid panel. No account data or stored pictures.

Coordinates describe the eight rows of the region-wide panel, never the
rotating headline. Reading a map cannot start a quest or update user data.
"""
from collections import Counter
from math import ceil
import re
import time

import cv2 as cv
import numpy as np

from .support_boards import _font

_ROWS = (182, 248, 314, 379, 445, 511, 576, 642)
_CLASSES = "狂骑术杀弓剑枪伪"
# Widths in full-width letters, without the separator between the two words.
_LENGTHS = (4, 6, 6, 4, 6, 7, 7, 3)


class Unreadable(ValueError):
    pass


def _check(condition):
    if not condition:
        raise Unreadable()


def _header(panel):
    green = panel[:, :, 1]
    # White trapezoid, back arrow, 关闭 and the dark gap below.
    if not (green[20:40, 80:243].mean() > 185
            and 800 < np.count_nonzero(green[43:84, 126:204] < 105) < 1350
            and 270 < np.count_nonzero(green[40:87, 41:72] < 90) < 650
            and green[122:135, 70:225].mean() < 90):
        return False
    # 返回 has the same arrow, but 回 encloses a large counter. Reject it
    # independently of the total ink count and of the partially visible rows.
    ink = (green[40:90, 164:207] < 105).astype(np.uint8)
    contours, tree = cv.findContours(ink, cv.RETR_CCOMP, cv.CHAIN_APPROX_SIMPLE)
    return tree is not None and not any(
        node[3] >= 0 and cv.contourArea(c) > 80 for c, node in zip(contours, tree[0]))


def _state(panel, y, index):
    # Classify the fixed 剩余 suffix by its glow. Validate the preceding
    # row type independently using the ink spans of 终, 决断战 or 追忆战.
    label = panel[y-11:y+12, 77:116]
    b, g, r = label.mean(axis=(0, 1))
    stamp = panel[y-9:y+14, 5:69]
    left, middle, right = (np.count_nonzero(stamp[:, x:x+20, 1] > 140)
                           for x in (0, 22, 44))
    if b-r > 45 and b-g > 20:
        _check(max(left, right) < 40 and 115 <= middle <= 280)
        status = "cleared"
    elif r-b > 45 and g-b > 22 and 0 < r-g < 36:
        _check(min(left, middle, right) > 95 and stamp[:, :, 1].mean()-stamp[:, :, 0].mean() > 14)
        status = "decision"
    else:
        _check(r-b > 55 and r-g > 45 and min(left, middle, right) > 45)
        status = "raid"
    # This also rejects clipped rows, partially opened lists and many
    # reordered maps. A defeated title is wider and starts farther left.
    title = panel[y-42:y-17, 75:258].astype(np.int16)
    lit = title[:, :, 1] > 128
    # The green map border can graze the lower-right corner of a red
    # title. Ignore only a shallow green fringe, never a taller stroke.
    if status == "raid" and not lit[:-3, -2:].any():
        edge = title[-3:, -2:]
        lit[-3:, -2:] &= edge[:, :, 1] <= np.maximum(edge[:, :, 0], edge[:, :, 2]) + 20
    xs = np.flatnonzero(lit.sum(axis=0) > 2) + 75
    live = status == "raid"
    width = _LENGTHS[index] * (19 if live else 20)
    # Some cleared titles retain a full-width interpunct.
    span = xs[-1]-xs[0] if len(xs) else 0
    gaps = (16,) if live else (0, 18)
    _check(len(xs) and abs(xs[0] - (97 if live else 79)) <= 6
           and any(abs(span-width-gap) <= 10 for gap in gaps) and lit.sum() > 320)
    blue, green, red = title[lit].mean(axis=0)
    if status == "decision":
        _check(green-blue > 18 and red-blue > 25)
    elif live:
        _check(red-blue > 20)
    else:
        _check(blue-red > 20)
    return status


def _zero(strip, x, y, w, h):
    # A true zero has one tall enclosed counter even as the glow varies.
    # The number recognizer by itself is unreliable on a single zero.
    _check(3 <= x <= 6 and 10 <= w <= 14 and 18 <= h <= 23)
    for cutoff in (125, 145, 165):
        binary = (strip[:, :, 1] > cutoff).astype(np.uint8)
        contours, tree = cv.findContours(binary, cv.RETR_CCOMP, cv.CHAIN_APPROX_SIMPLE)
        _check(tree is not None)
        holes = [cv.boundingRect(c) for c, node in zip(contours, tree[0]) if node[3] >= 0]
        _check(len(holes) == 1)
        a, b, width, height = holes[0]
        _check(x < a and y < b and a + width <= x + w and b + height <= y + h
               and 5 <= width <= 10 and 12 <= height <= 19)


def _digit(pixels):
    # Independent of whole-string OCR, using the existing NP font.
    votes = []
    for threshold in (76, 82, 88):
        glyph = cv.resize((pixels > threshold).astype(np.float32), (16, 24),
                          interpolation=cv.INTER_AREA).ravel()
        _check(np.linalg.norm(glyph) > 0)
        scores = _font() @ glyph / np.linalg.norm(glyph)
        second, best = np.argsort(scores)[-2:]
        if scores[best] >= .60 and scores[best] - scores[second] >= .014:
            votes.append(str(best))
    _check(len(votes) >= 2 and len(set(votes)) == 1)
    return votes[0]


def _number(strip, status, ocr):
    live = status == "raid"
    mask = ((strip[:, :, 1] > 132) & (strip[:, :, 2] > 124)).astype(np.uint8)
    stats = cv.connectedComponentsWithStats(mask)[2][1:].tolist()
    parts = sorted(p for p in stats if p[4] >= 2)
    _check(1 <= len(parts) <= 10 and 2 <= parts[0][0] <= 8)
    x, r, w, h, area = parts[-1]
    edge = x + w
    tail = strip[5:24, edge+4:]
    channel = 0 if status == "cleared" else 2
    _check(tail.shape[1] >= 4 and tail.max() <= 110 and tail.mean(axis=(0, 2)).min() >= 5
           and strip[4:24, edge:edge+2, channel].max() >= (125 if live else 100))
    if not live:
        _check(len(parts) == 1)
        b, g, red = strip[r:r+h, x:x+w].mean(axis=(0, 1))
        _check((status == "decision" and g-b > 18 and 0 < red-g < 35 and area >= 145)
               or (status == "cleared" and b-red > 30 and 86 <= area <= 165))
        _zero(strip, x, r, w, h)
        return 0
    digits, gaps, end = [], [], None
    for x, r, w, h, area in parts:
        if end is not None:
            _check(0 <= x-end <= 7)
            gaps.append(x-end)
        end = x+w
        mark = strip[r:r+h, x:x+w]
        _check(mark[:, :, 2].mean() - mark[:, :, 0].mean() > 34)
        if 1 <= w <= 4 and 2 <= h <= 8 and 18 <= r <= 23 and 3 <= area <= 21:
            digits.append(",")
        else:
            _check(4 <= w <= 14 and 17 <= h <= 22 and 32 <= area <= 165 and 2 <= r <= 7)
            digits.append(_digit(mark[:, :, 1]))
    raw = "".join(digits)
    _check(re.fullmatch(r"[1-9][0-9]{0,2}(?:,[0-9]{3}){1,2}", raw)
           or (re.fullmatch(r"[1-9][0-9]{0,5}", raw) and max(gaps, default=0) <= 5))
    text = raw.replace(",", "")
    _check(len(text) <= 8)
    votes = Counter()
    # Keep at most four blank columns before the first connected glyph.
    # Extra padding can cause a leading 7 to read as 1 in both bordered
    # views. Keep the original strip for the independent geometry checks.
    left = max(0, parts[0][0] - 4)
    for margin in (3, 2):
        crop = strip[:, left:edge+margin]
        views = [crop, crop[:, :, 1]]
        views += [cv.copyMakeBorder(v, 0, 0, 5, 5, cv.BORDER_CONSTANT) for v in views]
        votes.update(ocr.read(view)[0] for view in views)
        if margin == 3:
            if votes[text] >= 3:
                return int(text)
            # A tied vote merits another crop only for the observed failure
            # mode where the whole-string reader merges two adjacent 1s.
            merged = {text[:i]+text[i+1:] for i in range(len(text)-1) if text[i:i+2] == "11"}
            _check(votes[text] == 2 and merged and set(votes) <= merged | {text})
        else:
            _check(votes[text] >= 5 and set(votes) <= merged | {text})
    return int(text)


def read_panel(panel, ocr):
    """Read all eight rows. Partial panels never produce a recommendation."""
    _check(isinstance(panel, np.ndarray) and panel.dtype == np.uint8
           and panel.shape == (680, 316, 3) and _header(panel))
    rows = []
    for index, y in enumerate(_ROWS):
        label = _state(panel, y, index)
        n = _number(panel[y-14:y+16, 117:248], label, ocr)
        rows.append((label, n))
    return tuple(rows)


def rank(before, after):
    """Reject changing status or order and implausible counter movement."""
    def order(rows):
        return sorted((i for i, (s, _) in enumerate(rows) if s == "raid"),
                      key=lambda i: (rows[i][1], i))
    for rows in (before, after):
        if (len(rows) != 8 or any(label not in ("cleared", "raid", "decision")
                or type(n) is not int or n < 0 or (label == "raid") != (n > 0)
                for label, n in rows)):
            return {"state": "uncertain"}
    indices = order(after)
    if (order(before) != indices
            or any(a != b or not 0 <= n-m <= min(20000, ceil(n * .01))
                   for (a, n), (b, m) in zip(before, after))):
        return {"state": "unstable"}
    ranked = [dict(quest=4000806 + 6*i, cls=_CLASSES[i], remaining=after[i][1]) for i in indices]
    decisions = [dict(quest=4000751+i, cls=_CLASSES[i]) for i, (s, _) in enumerate(after)
                 if s == "decision"]
    cleared = [cls for cls, (s, _) in zip(_CLASSES, after) if s == "cleared"]
    if decisions:
        action = "decision"
    elif not ranked:
        action = "finished"
    elif len(ranked) > 1 and ranked[0]["remaining"] == ranked[1]["remaining"]:
        action = "tied"
    else:
        action = "raid"
    return dict(state="ok", action=action, tier=min(7, len(cleared)),
                ranked=ranked, decisions=decisions, cleared=cleared)


def read(worker, frame, resources, ready):
    """Caller owns the CH idle worker's serialized read. Never send a tap."""
    classifier, ocr = resources[1], resources[2].ocr
    decision_only = False

    def correct(image):
        nonlocal decision_only
        if not (isinstance(image, np.ndarray) and image.shape == (1080, 1920, 3)
                and image.dtype == np.uint8 and _header(image)):
            return False
        screen = classifier.classify(image)[0]
        if screen == "unknown":
            # The decision overlay hides ordinary quest-list anchors. Only
            # allow a pending decision confirmed by two complete panels.
            decision_only = True
        elif screen not in ("quest.list", "quest.map"):
            return False
        return not any(classifier.templates.present(image, k) for k in ("connecting", "dialog.mark"))
    if not ready():
        return {"state": "changed"}
    if not correct(frame):
        return {"state": "wrongScreen"}
    if ocr is None:
        return {"state": "uncertain"}

    # The rows appear sequentially after leaving enhancement. Only retry an
    # unreadable first panel. Never drop a valid observation to force agreement.
    def next_frame(previous):
        time.sleep(.5)
        if not ready():
            return None
        current = worker.device.screenshot()
        if not ready() or not correct(current) or np.shares_memory(previous, current):
            return None
        return current

    def failed():
        return {"state": "unstable" if ready() else "changed"}

    first = frame[:680, :316].copy()
    try:
        second = next_frame(frame)
        if second is None:
            return failed()
        last = second[:680, :316].copy()
        try:
            a = read_panel(first, ocr)
        except Unreadable:
            if not ready():
                return {"state": "changed"}
            a = read_panel(last, ocr)
            third = next_frame(second)
            if third is None:
                return failed()
            last = third[:680, :316].copy()
        if not ready():
            return {"state": "changed"}
        b = read_panel(last, ocr)
    except (Unreadable, RuntimeError):
        return {"state": "uncertain" if ready() else "changed"}
    if not ready():
        return {"state": "changed"}
    result = rank(a, b)
    if decision_only and result["state"] == "ok" and result["action"] != "decision":
        return {"state": "wrongScreen"}
    return result
