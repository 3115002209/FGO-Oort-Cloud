"""Read one CH palingenesis transaction from 1600 × 900 BGR frames.

The enhancement list and the two copies of the level in this form use
different fonts. Never infer a number from a button's enabled state.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2 as cv
import numpy as np

from . import vision as v
from .grail import LEVELS


@dataclass(frozen=True)
class Offer:
    level: int
    next_cap: int
    cups: tuple[int, int]       # required, held
    coins: tuple[int, int] | None
    qp: tuple[int, int]


# One isolated monochrome glyph per digit, 12 × 20 bits, left to right.
# No screenshot, portrait, complete number or user data is in the font.
_FONT = (
    "1f839c70e606e06e07e07e07e07e07e07e07e07e07e0760660639c1f80f8",
    "01f07f0ff0ff7fff8f80f00f00f00f00f00f00f00f00f00f00f00f00f006",
    "1fc3de30760760700700700700601e0380781e01c0380300700ffffff7ff",
    "1f83de606e0700700700600c0fc0f803c007007007007407e077ff1fc0f8",
    "00c01c01c03c07c07c0ec0cc18c30c30c30c60ce0cfff7fe00c00c00c00c",
    "3ff7ff7006006006006007007fc7fe00f007007007007c07e0f7fe1f8020",
    "1fc3dc306306600600c00e78ffcf8ef06e06c03c036036063063de1fc0f8",
    "fffffeffe00e00c0180180380300700600e00c00c00c00c01c01c01c01c0",
    "1f83fc39e706607e0760770e3fc3fc7fe70ef0fe07c03e077077fe3fc0f8",
    "1f83f879ee06e07e07e07e07e07f0f7ff3f7007007007c06e1e7fc3f80e0",
)


def _shape(mask):
    scaled = cv.resize(mask.astype(np.float32), (12, 20), interpolation=cv.INTER_AREA)
    smooth = cv.GaussianBlur(scaled, (5, 5), 1.15)
    centered = smooth.ravel() - smooth.mean()
    return centered / max(float(np.linalg.norm(centered)), .1)


_BANK = np.stack([_shape(np.unpackbits(np.frombuffer(bytes.fromhex(bits), np.uint8)).reshape(20, 12))
                  for bits in _FONT])


def _glyphs(mask):
    _, image, stats, _ = cv.connectedComponentsWithStats(mask.astype(np.uint8))
    for index in np.argsort(stats[1:, 0]) + 1:
        x, y, w, h, size = map(int, stats[index])
        if size >= 8:
            yield x, y, w, h, image[y:y+h, x:x+w] == index


def _digit(glyph, threshold=.80):
    scores = _BANK @ _shape(glyph)
    second, best = np.argsort(scores)[-2:]
    if scores[best] >= threshold and scores[best] - scores[second] >= .085:
        return str(best)


def _amount(roi, *, qp=False):
    """Require a whole right-aligned number, including QP grouping commas."""
    mask = roi.min(axis=2) > (149 if qp else 165)
    end = None
    text = ""
    for x, y, w, h, glyph in _glyphs(mask):
        if qp and 2 <= w <= 5 and 4 <= h <= 10 and y >= 15:
            ch = ","
        elif 6 <= w <= 18 and 17 <= h <= 23 and 2 <= y <= 10:
            ch = _digit(glyph)
            if not ch or (ch == "1") != (w <= 10):
                return None
        elif not qp and h <= 12:
            # Small flecks in the item artwork, usually above the text.
            continue
        else:
            return None
        if end is not None and not 0 <= x-end <= 6:
            return None
        end = x + w
        text += ch
    if end is None or not 2 <= roi.shape[1]-end <= 9 or not text.replace(",", "").isdigit():
        return None
    value = int(text.replace(",", ""))
    if text != (f"{value:,}" if qp else str(value)):
        return None
    return value


def _level(mask, height):
    digits = []
    for x, y, w, h, glyph in _glyphs(mask):
        if abs(h-height) <= 3 and .30 <= w/h <= .78:
            ch = _digit(glyph, threshold=.75)
            if not ch or (ch == "1") != (w/h < .48):
                return None
            digits.append(ch)
    if len(digits) in (2, 3) and digits[0] != "0":
        return int("".join(digits))


def _levels(a):
    # White current level on both sides of the arrow, red old cap, gold new cap.
    left = _level(a[261:317, 539:624].min(axis=2) > 229, 34)
    right = _level(a[261:317, 1090:1171].min(axis=2) > 229, 34)
    _, green, red = cv.split(a[261:320, 650:741].astype(np.int16))
    old = _level((red-green > 90) & (red > 130), 35)
    blue, green, red = cv.split(a[255:319, 1192:1310].astype(np.int16))
    new = _level((red-blue > 95) & (green-blue > 90) & (green > 180) & (red > 180), 46)
    if left == right == old and old in LEVELS and new == old + 2:
        return old, new


def _coin_icon(a):
    # The portrait varies. Check both the blue inner and gold outer rings.
    angles = np.linspace(0, 2*np.pi, 360, endpoint=False)

    def ring(radius):
        x = np.rint(811 + radius*np.cos(angles)).astype(int)
        y = np.rint(638 + radius*np.sin(angles)).astype(int)
        return a[y, x].astype(np.int16).T

    b, g, r = ring(83)
    if np.mean((b > r+25) & (g > r)) < .50:
        return False
    b, g, r = ring(89)
    return np.mean((r > b+45) & (g > b+20)) >= .60


def _material(a, x, y, need):
    # Coordinates relative to the preview's cup slot. Confirmation moves
    # both cards to the center and keeps their required/held labels.
    required = _amount(a[y+675:y+703, x+561:x+686])
    held = _amount(a[y+706:y+736, x+561:x+686])
    if required == need and held is not None and required <= held:
        return required, held


def _qp(a, dialog=False):
    if dialog:
        cost, held = a[531:564, 822:1034], a[564:596, 822:1034]
    else:
        cost, held = a[795:829, 839:1097], a[850:883, 839:1097]
    return _amount(cost, qp=True), _amount(held, qp=True)


def read_offer(a, level):
    if (type(level) is not int or level not in LEVELS or v.screen(a) != "grail"
            or not v.shows(a, "ready", "go", "finalAscended", "required", "singleCup", "one")
            or _levels(a) != (level, level+2)):
        return None
    cups = _material(a, 0, 0, 1)
    if not cups:
        return None
    coins = None
    if level >= 100:
        if not _coin_icon(a) or not v.find(a, "required", rect=(717, 677, 773, 706)):
            return None
        coins = _material(a, 222, 0, 30)
        if not coins:
            return None
    elif not v.grail_preview(a):
        return None
    # No third item or other prompt alongside the known materials.
    if cv.Canny(a[547:747, 936:1550], 65, 150).mean() > 4:
        return None
    cost, held = _qp(a)
    expected = (15 if level >= 100 else 9+(level-90)//2) * 1_000_000
    if cost != expected or held is None or held < cost:
        return None
    return Offer(level, level+2, cups, coins, (cost, held))


def result_point(a, level):
    """Match the max-level result ribbon, exact new cap and pulsing prompt."""
    if (type(level) is not int or level not in LEVELS or not isinstance(a,np.ndarray)
            or a.shape != (900,1600,3) or a.dtype != np.uint8
            or (a[650:795,490:1110].min(2)>190).mean() < .72):
        return None
    def gold(roi):
        b,g,r = cv.split(roi.astype(np.int16))
        return (r-b>90) & (g-b>65) & (r>145)
    title = [(x,w,h) for x,y,w,h,_ in _glyphs(gold(a[640:706,678:922])) if w>=8 and h>=12]
    if (len(title) != 4 or any(abs(x-base)>4 or not 31<=w<=49 or not 37<=h<=51
                                for (x,w,h),base in zip(title,(37,77,121,165)))):
        return None
    if _level(gold(a[720:800,889:1038]),49) != level+2:
        return None
    x,y,r,b = v.COORDS["tap"]
    if v.score(v._white_text(a[y:b,x:r]),v._TAP_TEXT)[0] >= .85:
        return (x+r)//2,(y+b)//2
    return None


def confirmed(a, preview, offer):
    """Bind the modal to the same artwork, material cards, totals and QP."""
    if (offer is None or v.screen(a) != "grail_confirm"
            or v.score(a[160:750, 40:200], preview[160:750, 40:200])[0] < .97
            or _qp(a, dialog=True) != offer.qp):
        return False
    if offer.coins is None and not v.grail_confirm(a):
        return False
    # Locate each live item independently. Matching just the fixed single
    # cup dialog would reject the two-item layout or miss a swapped coin.
    positions = []
    for dx, amount in ((0, offer.cups), (222, offer.coins)):
        if amount is None:
            continue
        icon = preview[542:670, dx+493:dx+685]
        score, (x, y) = v.score(a[260:520, 460:1150], icon)
        x, y = x+460-493, y+260-542
        if score < .95 or abs(y+252) > 4 or _material(a, x, y, amount[0]) != amount:
            return False
        positions.append(x)
    if len(positions) == 2 and abs(positions[1]-positions[0]-222) > 6:
        return False
    if abs(sum(positions)/len(positions)-216) > 8:
        return False
    # Extra cards must not be hidden outside the matching pair.
    return all(cv.Canny(area, 65, 150).mean() < 4 for area in (
        a[283:503, 300:positions[0]+475], a[283:503, positions[-1]+705:1300]))
