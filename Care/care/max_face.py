"""CN enhancement grid only. Read a capped face under the two-line MAX label."""
from functools import lru_cache
from pathlib import Path

import cv2 as cv
import numpy as np

from . import faces


# The label obscures the middle of the face. Use only the unchanged strips
# above and below it, excluding the padlock, badges, level, stars and border.
_r, _c = np.where(faces._VISIBLE)
_MASK = ((_r <= 12) & (_c > 6) & (_c <= 30)) | ((_r >= 24) & (_r <= 29) & (_c > 2))
# A selected target's white remove button covers the last three rows.
# Also score each surviving strip independently at the same alignment.
_STRIPS = {"full": _MASK, "selected": _MASK & (_r <= 26),
           "above": _MASK & (_r <= 12), "below": _MASK & (_r >= 24) & (_r <= 26)}


@lru_cache(maxsize=8)
def _references(root, strip):
    bank = faces._bank(root, False)
    pixels = bank.pixels[:, _STRIPS[strip]]
    return bank.ids, pixels, faces._normalized(pixels)


def _label(area):
    if area.shape != (48, 98, 3):
        return False
    counts = np.count_nonzero(area.min(axis=2) > 140, axis=1)
    # Two bright text lines on a darkened tile, with a narrow clear gap.
    return any(np.count_nonzero(counts[i:i+16] >= 8) >= 13 and
               np.count_nonzero(counts[i+20:i+36] >= 8) >= 13 and
               counts[i+17:i+20].max() <= 4 and counts[i-2:i].min() <= 4 and
               counts[i+37:i+39].min() <= 4 for i in range(2, 10))


def _match(root, samples, strip):
    ids, pixels, vectors = _references(root, strip)
    samples = samples[:, _STRIPS[strip]]
    scores = cv.gemm(faces._normalized(samples * 2.45), vectors, 1, None, 0, flags=cv.GEMM_2_T)
    row, col = np.unravel_index(scores.argmax(), scores.shape)
    sid = int(ids[col])
    rivals = ids != sid
    if (not rivals.any() or scores[row, col] < .94
            or scores[row, col] - scores[:, rivals].max() < .15):
        return None
    # Fixed dimming. Never fit a brightness factor to an arbitrary modal.
    observed = samples[row]
    if observed.max() <= 116 and np.abs(observed - pixels[col] * .407).mean() < 5.5:
        return sid, row, col
    return None


@lru_cache(maxsize=1)
def _remove_letters():
    # Generate only the public UI text with the system font. No captured art.
    from Campaign.raid_closed import _render
    glyphs = _render("卸除")
    if np.array_equal(*glyphs):
        return None
    letters = []
    for g in glyphs:
        x, y, w, h = cv.boundingRect(g)
        if not w or not h:
            return None
        ink = cv.resize(g[y:y+h, x:x+w].astype(np.float32), (21, 25), interpolation=cv.INTER_AREA)
        letters.append(cv.GaussianBlur(ink, (5, 5), 1))
    return letters


def _remove_button(area):
    if area.shape != (46, 144, 3):
        return False
    white = (area.min(axis=2) > 145).astype(np.uint8)
    _, _, boxes, _ = cv.connectedComponentsWithStats(white)
    if not any(3 <= x <= 8 and 2 <= y <= 7 and 130 <= w <= 138 and
               35 <= h <= 40 and 3500 <= size <= 4300 for x, y, w, h, size in boxes[1:]):
        return False
    sides = area[10:35, np.r_[12:38, 106:132]]
    if np.mean(sides.min(axis=2) >= 190) < .98 or np.ptp(sides, axis=2).mean() > 10:
        return False
    letters = _remove_letters()
    if not letters:
        return False
    # Read the two dark glyphs separately, allowing only a small shift.
    ink = np.maximum(222 - area[9:37, 44:100, 2].astype(np.float32), 0)
    for half, letter in zip(np.split(ink, 2, axis=1), letters):
        _, score, _, (x, y) = cv.minMaxLoc(cv.matchTemplate(half, letter, cv.TM_CCOEFF_NORMED))
        if score < .75 or not 1 <= x <= 6 or not 1 <= y <= 3:
            return False
    return True


def capped_id(root, frame, card):
    """No fallback for unfinished cards, shop selections or consumption dialogs."""
    try:
        x, y = card.x, card.y
        if (type(card.cap) is not int or card.cap <= 0 or card.unfinished is not None
                or not faces._valid(frame) or not (155 <= x <= 1175 and 290 <= y <= 830)
                or not _label(frame[y-24:y+24, x-49:x+49])):
            return None
        root = Path(root)
        samples = faces._card_samples(frame, x, y)
        ordinary = _match(root, samples, "full")
        if ordinary:
            return ordinary[0]
        if not _remove_button(frame[y+33:y+79, x-72:x+72]):
            return None
        from . import vision
        if (vision.screen(frame) != "list" or not vision.shows(frame, "close", "allClasses", "filterOff")
                or not any(card == item for row in vision.grid(frame) for item in row)):
            return None
        selected = _match(root, samples, "selected")
        if selected and all(_match(root, samples, key) == selected for key in ("above", "below")):
            return selected[0]
    except (AttributeError, ImportError, RuntimeError, *faces._INVALID):
        pass
    return None
