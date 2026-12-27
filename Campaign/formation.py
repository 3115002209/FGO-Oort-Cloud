"""CH party cards and the compact servant picker. Keep the native test first.

During raids, alternating bonus, skill and CE overlays cover the lower
part of a party portrait. Compare the stable region above them, in the
same design coordinates as the engine. Never reduce its score thresholds.
"""
from functools import wraps

import cv2
import numpy as np
from witchalice.flows import party, quest


_EYES = (.15, .25, .85, .63)
_CHEEK = (.14, .53, .48, .85)


def _same_face(screen, left, top, original, crop, minimum):
    """Recheck one part of the same ascension at the same card origin."""
    tile = party.face_picture(original, crop)
    h, w = tile.shape[:2]
    x = left + int(party.FACE * crop[0])
    y = top + int(party.FACE * crop[1])
    roi = screen[y-3:y+h+3, x-3:x+w+3]
    if roi.shape[:2] != (h+6, w+6) or tile.std(axis=(0, 1)).mean() < 12:
        return False
    scores = cv2.matchTemplate(roi, tile, cv2.TM_CCOEFF_NORMED)
    _, score, _, (dx, dy) = cv2.minMaxLoc(scores)
    if not minimum <= score <= 1.001:
        return False
    return cv2.absdiff(roi[dy:dy+h, dx:dx+w], tile).mean() <= 21


def _install_picker():
    native = party.find_face
    if getattr(native, "_era_picker", False):
        return

    @wraps(native)
    def find(screen, pictures, crop, area, templates, threshold=party.THRESHOLD,
             confirm=None, originals=None, here_threshold=party.HERE_THRESHOLD):
        hit = native(screen, pictures, crop, area, templates, threshold, confirm, originals, here_threshold)
        # The default crop also sees the black/yellow COST label. It has a
        # disproportionate effect on pale portraits in the eight-column grid.
        if (hit is not None or confirm is not None or tuple(crop) != party.SERVANT_CROP
                or tuple(area) != party.SERVANT_AREA or party.FACE != 178
                or not isinstance(screen, np.ndarray) or screen.shape != (1080, 1920, 3)
                or screen.dtype != np.uint8 or not isinstance(originals, (tuple, list))
                or not originals or len(originals) != len(pictures)):
            return hit
        if not all(isinstance(v, np.ndarray) and v.shape in ((128,128,3), (128,128,4))
                   and v.dtype == np.uint8 for v in originals):
            return None
        limit = max(.90, threshold, here_threshold)
        tiles = tuple(party.face_picture(v, _EYES) for v in originals)
        match = native(screen, tiles, _EYES, area, templates, limit, None, originals, limit)
        if not match:
            return None
        (cx, cy), here, score = match
        left, top = cx - party.FACE//2, cy - party.FACE//2
        # Do not click on partial rows, between cards, or on two different
        # variants that happen to resemble the top and bottom of one card.
        if (not limit <= score <= 1.001 or top < area[1] or top + party.REMOVE_FOOT > area[3]
                or not any(abs(cx - (234 + col*210)) <= 8 for col in range(8))):
            return None
        for original in originals:
            if (_same_face(screen, left, top, original, _EYES, limit)
                    and _same_face(screen, left, top, original, _CHEEK, .84)):
                return match
        return None

    find._era_picker = True
    party.find_face = find


def portrait(frame, rect, figure):
    if (not isinstance(frame, np.ndarray) or frame.dtype != np.uint8
            or not isinstance(figure, np.ndarray) or figure.dtype != np.uint8
            or frame.shape != (1080, 1920, 3) or figure.shape != (375, 148, 4)
            or any(type(getattr(rect, name, None)) is not int for name in ("x1", "x2", "y1", "y2"))
            or rect.x1 not in (60, 360, 660, 982, 1282, 1582)
            or getattr(rect, "x2", None) != rect.x1 + 282
            or (getattr(rect, "y1", None), getattr(rect, "y2", None)) != (300, 540)):
        return 0.
    scale = party.FIGURE_SCALE
    tile = cv2.resize(figure, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    h, w = tile.shape[:2]
    tile = tile[int(h * .165):int(h * .426), int(w * .14):int(w * .86)]
    h, w = tile.shape[:2]
    opaque = tile[:, :, 3] > 170
    if opaque.mean() < .40:
        return 0.
    rgb = np.ascontiguousarray(tile[:, :, :3])
    # Centered CH narrowFigure. Bound the peak within the expected card,
    # well above the event bonus that animates for both guests and owners.
    left = rect.x1 + (rect.x2 - rect.x1 - w) // 2 - 8
    area = frame[324:344 + h, left:left + w + 16]
    if area.shape[:2] != (20 + h, 16 + w):
        return 0.
    scores = cv2.matchTemplate(area, rgb, cv2.TM_CCOEFF_NORMED, mask=opaque.astype(np.uint8))
    scores[~np.isfinite(scores)] = 0
    _, score, _, (x, y) = cv2.minMaxLoc(scores)
    if not .88 <= score <= 1.001:
        return 0.
    pixels = rgb[opaque]
    if pixels.std(axis=0).mean() < 18:
        return 0.
    delta = cv2.absdiff(area[y:y+h, x:x+w], rgb)[opaque]
    if delta.mean() > 23 or (delta < 35).mean() < .78:
        return 0.
    return min(1., score)


def install():
    from . import grand_gear
    grand_gear.install()
    _install_picker()
    original = party.figure_shown
    if getattr(original, "_era_portrait", False):
        return

    @wraps(original)
    def shown(screen, layout, n, figures):
        score = original(screen, layout, n, figures)
        if .50 <= score < party.FIGURE_SURE:
            rect = layout.rect(f"party.place.{n}")
            for figure in figures:
                score = max(score, portrait(screen, rect, figure))
                if score >= party.FIGURE_SURE:
                    break
        return score

    shown._era_portrait = True
    party.figure_shown = quest.figure_shown = shown
