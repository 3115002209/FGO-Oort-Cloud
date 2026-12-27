"""Recognise one CH 407 alpha row relative to the last-quest marker.

Only operating-system glyphs are cached. No account or device access.
All coordinates refer to the native 1920 x 1080 design canvas.
"""
from functools import lru_cache

import cv2 as cv
import numpy as np

from Launcher.support_boards import _digit
from .raid_closed import _normal, _render

NAMES = ("大蛇·冻土", "阔边帽·默示录", "马亚尔·永恒", "旋涡·剃刀",
         "麦哲伦·星路", "赛弗特·聚光灯下", "类星体·创世记", "Ｍ·光谱")
ALPHAS = range(4000806, 4000849, 6)


@lru_cache(maxsize=1)
def _templates():
    chars = "".join(sorted(set("".join(NAMES) + "追忆战αβγ推荐等级★") - {"·"}))
    glyphs = _render(chars)
    if len(np.unique(glyphs, axis=0)) != len(chars):
        raise ValueError("Missing font glyphs")
    return dict(zip(chars, map(_normal, glyphs)))


def _sim(plane, char):
    ref = _templates()[char]
    best = -1.
    for threshold in (112, 122, 132):
        normal = _normal((plane >= threshold).astype(np.uint8))
        if normal is not None and ref is not None:
            best = max(best, float((normal * ref).sum()))
    return best


def _size(plane):
    return cv.boundingRect((plane >= 116).astype(np.uint8))[2:]


def _digits(crop, threshold):
    digits = []
    for left, right in ((1707, 1715), (1715, 1729), (1729, 1740)):
        mask = (crop(left, right, 198, 226) >= threshold).astype(np.uint8)
        x, y, width, height = cv.boundingRect(mask)
        if not (19 <= height <= 26 and 3 <= width <= 12):
            return None
        digit = _digit(mask[y:y+height, x:x+width], False)
        if digit is None:
            return None
        digits.append(digit)
    return tuple(digits)


def _match(frame, x, y, name):
    dx, dy = x-936, y-175
    if not (-3 <= dx <= 3 and -150 <= dy <= 820):
        return False

    def crop(left, right, top=187, bottom=225):
        return frame[top+dy:bottom+dy, left+dx:right+dx, 1]

    # The middle digit distinguishes the three 40 AP rows at level 100,
    # 110 and 120. One unreadable threshold is tolerable, disagreement is not.
    digits = [_digits(crop, t) for t in (108, 114, 120)]
    if digits.count((1, 2, 0)) < 2 or any(n not in (None, (1, 2, 0)) for n in digits):
        return False
    if min(_sim(crop(k, k+12, 198, 226), "★") for k in (1740, 1752, 1764)) < .59:
        return False
    label = [_sim(crop(*rect), c) for c, rect in zip("推荐等级", (
        (1696, 1723, 157, 196), (1723, 1749, 157, 196),
        (1667, 1689, 195, 229), (1689, 1707, 195, 229)))]
    if min(label) < .25 or np.mean(label) < .41:
        return False

    scores = []
    for i, char in enumerate(name):
        left = 1170 + 28*i
        letter = crop(left, left+28)
        w, h = _size(letter)
        if char == "·":
            if not (3 <= w <= 8 and 3 <= h <= 8):
                return False
            continue
        if not (14 <= w <= 28 and 16 <= h <= 30):
            return False
        scores.append(_sim(letter, char))
    if min(scores) < .32 or np.mean(scores) < .52:
        return False
    start = 1178 + 28*len(name)
    for i, char in enumerate("追忆战"):
        if _sim(crop(start+28*i, start+28*(i+1)), char) < .48:
            return False
    suffix = crop(start+84, start+112)
    w, h = _size(suffix)
    score = _sim(suffix, "α")
    return (11 <= w <= 19 and 10 <= h <= 19 and score >= .59
            and score - max(_sim(suffix, "β"), _sim(suffix, "γ")) >= .2)


def matches(frame, last, qid):
    if (not isinstance(frame, np.ndarray) or frame.dtype != np.uint8 or frame.shape != (1080, 1920, 3)
            or type(qid) is not int or qid not in ALPHAS
            or not isinstance(last, (tuple, list)) or len(last) != 4
            or any(type(n) is not int for n in last)):
        return False
    x, y, right, bottom = last
    if abs(right-x-94) > 3 or abs(bottom-y-34) > 3:
        return False
    try:
        return bool(_match(frame, x, y, NAMES[ALPHAS.index(qid)]))
    except (OSError, AttributeError, TypeError, ValueError, KeyError, cv.error):
        return False
