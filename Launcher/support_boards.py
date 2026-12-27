"""Read only the CH support list's score badge in 1920x1080 design coordinates.

A displayed number counts unlocked nodes, not which nodes were unlocked.
Never infer either tree from the servant's level, name or Grand frame.
"""
from functools import lru_cache

import cv2 as cv
import numpy as np
from witchalice.flows import quest, support
from witchalice.vision.readers import Readers


@lru_cache(maxsize=1)
def _font():
    # The bundled NP digit glyphs have the same shapes up to aspect ratio.
    glyphs = support.support_pictures(Readers.load("CH"))["digits"]
    matrix = np.stack([glyphs[str(i)].ravel() for i in range(10)])
    return matrix / np.linalg.norm(matrix, axis=1, keepdims=True)


def _digit(mask, gold):
    glyph = cv.resize(mask.astype(np.float32), (16, 24), interpolation=cv.INTER_AREA).ravel()
    scores = _font() @ glyph / np.linalg.norm(glyph)
    second, best = np.argsort(scores)[-2:]
    if scores[best] < .76 or scores[best] - scores[second] < (.03 if gold else .05):
        return None
    return int(best)


def _number(group, cap):
    if len(group) not in (2, 3):
        return None
    (_, plus, gold), *digits = group
    h, w = plus.shape
    if not (8 <= h <= 16 and 5 <= w <= 16 and plus.sum(0).max() >= h-2
            and plus.sum(1).max() >= w-2 and .18 <= plus.mean() <= .65):
        return None
    value = 0
    for _, mask, color in digits:
        if color != gold or mask.shape[0] < 16:
            return None
        digit = _digit(mask, gold)
        if digit is None:
            return None
        value = 10*value + digit
    # Require agreement of the rendered digits and the separate gold (max)
    # highlight, including the '+' sign. White '61' must never become '62'.
    if value > cap or (value == cap) != gold or (len(digits) == 2 and value < 10):
        return None
    return value


def _parse(band, threshold):
    # White and gold interiors both have high red, in contrast to the
    # blue tile. The white outline of the tile touches the crop border.
    red = band[:, :, 2].copy()
    red[:, :7] = red[:, 89:] = 0
    _, labels, stats, _ = cv.connectedComponentsWithStats((red >= threshold).astype(np.uint8))
    marks = []
    for i, (x, y, w, h, area) in enumerate(stats.tolist()):
        if i == 0 or area < 15 or h < 8 or y < 3 or y + h > 30 or w > 17:
            continue
        mask = labels[y:y+h, x:x+w] == i
        blue = band[y:y+h, x:x+w, 0][mask].mean()
        if 98 <= blue <= 125:
            return None
        marks.append((x, mask, blue < 98))
    marks.sort(key=lambda m: m[0])
    if len(marks) not in (2, 3, 5, 6, 7):
        return None
    if not all(0 <= b[0] - a[0] - a[1].shape[1] <= 10 for a, b in zip(marks, marks[1:])):
        return None
    # The text is centered in both the single and double layouts.
    if abs(marks[0][0] + marks[-1][0] + marks[-1][1].shape[1] - 96) > 8:
        return None
    if len(marks) <= 3:
        if 22 <= marks[0][0] <= 35 and marks[-1][0] + marks[-1][1].shape[1] <= 75:
            value = _number(marks, 62)
            if value is not None:
                return value, None
        return None
    if marks[0][0] > 18 or marks[-1][0] + marks[-1][1].shape[1] < 78:
        return None
    # A slash separates the two scores, even when one of them is +0.
    for k in (2, 3):
        x, slash, gold = marks[k]
        h, w = slash.shape
        if gold or not (33 <= x <= 58 and h >= 15 and 3 <= w <= 8):
            continue
        if np.corrcoef(np.where(slash))[0, 1] > -.60:
            continue
        left = _number(marks[:k], 62)
        right = _number(marks[k+1:], 16)
        if left is not None and right is not None:
            return left, right
    return None


def inspect(frame, anchor, spec, root):
    """Unknown, cropped and conflicting readings never qualify for a score filter."""
    result = dict(classScore=None, grandScore=None)
    if (not isinstance(frame, np.ndarray) or frame.shape != (1080, 1920, 3)
            or frame.dtype != np.uint8 or not isinstance(anchor, (int, np.integer))
            or anchor < quest.SUPPORT_LIST[1] or anchor+234 > quest.SUPPORT_LIST[3]):
        return result
    # The CH "分值" header must show its blue tile, white letters and dark
    # outlines. Ignore the player name, comment and all adjacent labels.
    head = cv.cvtColor(frame[anchor+166:anchor+196, 1538:1594], cv.COLOR_BGR2HSV)
    if (cv.inRange(head, (90, 100, 134), (117, 255, 255)).mean() < 70
            or cv.inRange(head, (0, 0, 137), (179, 75, 255)).mean() < 20
            or cv.inRange(head, (0, 0, 0), (179, 255, 90)).mean() < 8):
        return result
    band = frame[anchor+197:anchor+231, 1518:1614]
    # Confirm across different thresholds. A lower-resolution capture
    # can need a sharpened pass. Never break a tie with the larger value.
    votes = [v for threshold in (112, 124, 140) if (v := _parse(band, threshold)) is not None]
    if len(votes) < 2:
        sharp = cv.addWeighted(band, 1.85, cv.GaussianBlur(band, (7, 7), 1.55), -.85, 0)
        votes.extend(v for threshold in (96, 104, 112, 116, 120, 128, 144)
                     if (v := _parse(sharp, threshold)) is not None)
    if len(votes) >= 2 and len(set(votes)) == 1:
        result["classScore"], result["grandScore"] = votes[0]
    return result
