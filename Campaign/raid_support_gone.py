"""Read the CH support-expired dialog without issuing input or storing frames."""
from __future__ import annotations

from functools import lru_cache

import cv2 as cv
import numpy as np

from .raid_closed import BUTTON, _letters, _normal, _render

TITLE = "该支援角色不存在。"
_TEXT = TITLE[:-1] + BUTTON
_ALPHABET = "".join(dict.fromkeys(_TEXT + "关卡已关闭取消确定请重新选择"))


@lru_cache(maxsize=1)
def _font():
    try:
        glyphs = tuple(_normal(char) for char in _render(_ALPHABET))
        if any(g is None for g in glyphs) or len(np.unique(glyphs, axis=0)) != len(glyphs):
            return None
        return np.stack(glyphs)
    except (OSError, AttributeError, cv.error):
        return None


def _title(mask, height):
    """Split at cell boundaries, allowing a gap inside the first character."""
    x, y, width, h = cv.boundingRect(mask)
    if (not .035*height < h < .060*height or not 8*h < width < 10.8*h
            or abs(2*x+width-mask.shape[1]) > .10*mask.shape[1]):
        return ()
    # Eight ideographs and the first third of a full-width punctuation cell.
    pitch = width / (len(TITLE) - 1 + 1/3)
    blank = np.flatnonzero(~np.any(mask, axis=0))
    if not blank.size:
        return ()
    cuts = [x]
    for i in range(1, len(TITLE)):
        target = x + (i - .05) * pitch
        cut = blank[np.argmin(abs(blank - target))]
        if abs(cut-target) > .10*pitch:
            return ()
        cuts.append(cut)
    dot = mask[:, cuts[-1]:]
    dx, dy, dw, dh = cv.boundingRect(dot)
    if (not .22*h < dw < .45*h or not .22*h < dh < .45*h or dy-y < .55*h
            or not .76*dh < dw < 1.3*dh or dy+dh < y+.88*h):
        return ()
    # The ideographic full stop is a single ring, not a dot, comma or suffix.
    ring = dot[dy:dy+dh, dx:dx+dw]
    contours, hierarchy = cv.findContours(ring, cv.RETR_CCOMP, cv.CHAIN_APPROX_SIMPLE)
    if (len(contours) != 2 or hierarchy[0, 1, 3] != 0
            or cv.countNonZero(ring[dh*2//5:dh*3//5, dw*2//5:dw*3//5])):
        return ()
    chars = []
    for a, b in zip(cuts, cuts[1:]):
        part = mask[:, a:b]
        _, _, cw, ch = cv.boundingRect(part)
        if not (.68*h < cw < 1.2*h and .78*h < ch <= h):
            return ()
        chars.append(_normal(part))
    return tuple(chars)


def exit_point(frame):
    """Return the measured button centre only for the exact support message."""
    if (not isinstance(frame, np.ndarray) or frame.dtype != np.uint8 or frame.ndim != 3
            or frame.shape[2] != 3 or frame.shape[0] < 540 or frame.shape[1] < 960):
        return None
    h, w = frame.shape[:2]
    if abs(9*w-16*h) > 16:
        return None
    # Look beyond the middle third to reject a second button to either side.
    region = frame[2*h//3:7*h//8, w//6:5*w//6]
    white = cv.inRange(region, (170,)*3, (255,)*3)
    contours, _ = cv.findContours(white, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
    buttons = [cv.boundingRect(c) for c in contours if cv.contourArea(c) > .007*w*h]
    if len(buttons) != 1:
        return None
    x, y, bw, bh = buttons[0]
    if (not .15*w < bw < .27*w or not .06*h < bh < .12*h
            or not .74*h < 2*h//3 + y + bh/2 < .83*h
            or abs(2*x+bw-region.shape[1]) > .04*region.shape[1]):
        return None
    label = region[y+bh//8:y+bh-bh//8, x+bw//4:x+bw-bw//4]
    button = _letters(cv.inRange(label, (0,)*3, (100,)*3), len(BUTTON), h)
    if not button:
        return None
    # Reject extra lines or unrelated bright text outside the title crop.
    block = cv.inRange(frame[h//5:2*h//3, w//5:4*w//5], (192,)*3, (255,)*3)
    left, top, tw, th = cv.boundingRect(block)
    if (w//5+left < w//3 or w//5+left+tw > 2*w//3
            or h//5+top < .41*h or h//5+top+th > .54*h):
        return None
    title = _title(block[:, w//3-w//5:2*w//3-w//5], h)
    if not title or any(g is None for g in title + button):
        return None
    bank = _font()
    if bank is None:
        return None
    scores = []
    for char, glyph in zip(_TEXT, title + button):
        matches = (bank * glyph).sum(axis=(1, 2))
        idx = _ALPHABET.index(char)
        if matches.argmax() != idx or matches[idx] < .60:
            return None
        scores.append(matches[idx])
    if sum(scores) < .72 * len(_TEXT):
        return None
    return w//6 + x + bw//2, 2*h//3 + y + bh//2


def matches(frame):
    return exit_point(frame) is not None
