"""Detect visible empty Craft Essence slots on an already classified CH party page."""
import cv2 as cv
import numpy as np


def _emblem():
    # The neutral placeholder is two overlapping diamonds, faded at the top.
    # Construct only the geometry. Nothing from a player's screen is stored.
    mask = np.zeros((100, 72), np.uint8)
    for y in (37, 63):
        points = np.array([(36, y-27), (58, y), (36, y+27), (14, y)], np.int32)
        cv.polylines(mask, [points], True, 255, 5, cv.LINE_AA)
    gradient = np.clip((np.arange(100)-10)/60, .1, 1)[:, None]
    return cv.GaussianBlur((mask*gradient).astype(np.uint8), (5, 5), 1.1)


_MARK = _emblem()
_LEFT = (60, 360, 660, 982, 1282, 1582)


def _empty(frame, left):
    # All six native CE strips are 282 x 124, centred at y=718. Ignore the
    # servant art bleeding through the sides and the animated bonus above.
    x = left + 141
    area = frame[660:776, x-44:x+44]
    if np.ptp(area, axis=2).mean() > 14:
        return False
    gray = cv.cvtColor(area, cv.COLOR_BGR2GRAY)
    matches = cv.matchTemplate(gray, _MARK, cv.TM_CCOEFF_NORMED)
    _, score, _, (dx, dy) = cv.minMaxLoc(matches)
    if not (.84 <= score <= 1.001 and abs(dx-8) <= 5 and abs(dy-8) <= 5):
        return False
    tile = gray[dy:dy+100, dx:dx+72]
    background = tile[_MARK < 15].mean()
    contrast = tile[_MARK > 180].mean() - background
    if not (55 <= background <= 125 and 22 <= contrast <= 75):
        return False
    # A vacant servant position has neither the level digits nor all five
    # command-card icons. These remain visible while bonus labels alternate.
    level = frame[785:825, left:left+115].min(axis=2)
    cards = cv.cvtColor(frame[785:825, left+120:left+275], cv.COLOR_BGR2HSV)
    colour = (cards[:, :, 1] > 95) & (cards[:, :, 2] > 90)
    coverage = colour.reshape(40, 5, 31).mean(axis=(0, 2))
    return np.count_nonzero(level > 160) >= 50 and coverage.min() > .18


def _design_frame(screen):
    if not isinstance(screen, np.ndarray) or screen.dtype != np.uint8:
        return None
    if screen.shape == (900, 1600, 3):
        return cv.resize(screen, (1920, 1080), interpolation=cv.INTER_LINEAR)
    return screen if screen.shape == (1080, 1920, 3) else None


def empty_slots(screen, layout) -> tuple[int, ...]:
    """Return 1-based occupied slots showing an empty CE, including support.

    Call on a stable party confirmation frame before launch. An empty tuple
    cannot establish which CE is equipped or verify hidden Grand CE slots.
    """
    screen = _design_frame(screen)
    if getattr(layout, "server", None) != "CH" or screen is None:
        return ()
    missing = []
    for i, left in enumerate(_LEFT, 1):
        try:
            rect = layout.rect(f"party.ce.{i}").scaled(1)
        except (AttributeError, KeyError, TypeError, ValueError):
            return ()
        if rect != (left, 656, left+282, 780):
            return ()
        if _empty(screen, left):
            missing.append(i)
    return tuple(missing)


def _required(team):
    # A Grand strip cycles through several slots. Its visible vacancy cannot
    # establish that the normal CE is missing, even when ces[i] has a name.
    grand = getattr(team, "grand_ces", ()) or ()
    support = getattr(team, "support_place", None)
    names = getattr(team, "servants", ()) or ()
    ces = getattr(team, "ces", ()) or ()
    return {i: ce.strip() for i, (name, ce) in enumerate(zip(names, ces), 1)
            if i <= 6 and i != support and not (i <= len(grand) and grand[i-1])
            and isinstance(name, str) and name.strip()
            and isinstance(ce, str) and ce.strip()}


def _sample(loop, required):
    from witchalice.flows import party
    loop.cancel.check()
    frame = _design_frame(loop.device.screenshot())
    if frame is None:
        return None
    missing = tuple(i for i in empty_slots(frame, loop.layout) if i in required)
    if not missing or loop.classifier.classify(frame)[0] != "party":
        return None
    # The actual support can be in a different position when auto-edit is off.
    support = party.support_place(frame, loop.templates, loop.layout)
    if support is None:
        return None
    missing = tuple(i for i in missing if i != support)
    if not missing:
        return None
    # Ignore the animated bonus text, but detect a sliding preset or swap even
    # when the two teams happen to have the same vacant strip.
    portraits = tuple(frame[340:520, x:x+282].copy() for x in _LEFT)
    return missing, support, portraits


def check_before_start(loop) -> str | None:
    """Read the post-edit party screen just before sending party.start."""
    team = getattr(loop, "team", None)
    if (getattr(team, "server", None) != "CH" or getattr(loop.layout, "server", None) != "CH"
            or not loop.party_checked or loop.party_fixed):
        return None
    if (getattr(team, "party", None) == "grand" and getattr(team, "grand_ces", None)
            and getattr(loop, "formation", None) and not getattr(loop, "_rotation_verified", False)):
        from .grand_gear import verify_worn
        reason = verify_worn(loop, loop.formation)
        if reason:
            return reason
    required = _required(team)
    if not required:
        return None
    first = _sample(loop, required)
    if first is None:
        return None
    loop.clock.sleep(.30, loop.cancel)
    second = _sample(loop, required)
    loop.cancel.check()
    if second is None or first[:2] != second[:2]:
        return None
    if any(cv.absdiff(a, b).mean() > 4 for a, b in zip(first[2], second[2])):
        return None
    slots = "、".join(f"第 {i} 位「{required[i]}」" for i in first[0])
    return f"队伍确认时连续两次发现普通礼装槽为空，已暂停出击。请装备{slots}后重试。"
