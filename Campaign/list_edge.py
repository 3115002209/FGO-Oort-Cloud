"""CH support list scroll thumb in 1920 x 1080 BGR design coordinates.

Return a visual hint only. The caller still checks continuity and confirms
that the final row was inspected. No frame or account data is retained.
"""
from functools import lru_cache

import cv2 as cv
import numpy as np


@lru_cache(maxsize=1)
def _templates():
    from witchalice.vision import Templates
    return Templates.load("CH")


def _anchors(frame):
    from witchalice.flows.support import rows
    t = _templates()
    # Same title, row and dialog gates as support.list in 0.5.3. Reject
    # loading/sort overlays without running a second full-screen classifier.
    if not t.present(frame, "support.title") or any(t.present(frame, key) for key in (
            "dialog.mark", "apple.title", "apple.decide", "support.sort.dialog", "connecting")):
        return ()
    return rows(frame, t, {"anchor": "support.row", "pitch": 300})


def _thumb(frame):
    stripe = frame[247:1076, 1878:1886].mean(axis=1)
    bright = stripe.min(axis=1) > 175
    marks = np.flatnonzero(np.diff(np.r_[False, bright, False]))
    if len(marks) != 2:
        return None
    first, last = int(marks[0])+247, int(marks[1])+246
    if not 52 <= last-first+1 <= 510 or first < 260 or last > 1062:
        return None
    # White pearl centre, warm gold trim and a dark shadow on both sides.
    # Require all three, since plain white cards also form vertical bands.
    body = frame[first+9:last-8]
    center = body[:, 1871:1894].mean(axis=(0, 1))
    if center.min() < 209 or center.max() - center.min() > 34:
        return None
    for x, outer in ((1864, 1858), (1900, 1906)):
        b, g, r = body[:, x].mean(axis=0)
        if r-b < 42 or g < 125 or r < 167 or body[:, outer].mean() > 108:
            return None
    # Exclude an overlay, a faded thumb and an interrupted rail.
    outside = stripe[264-247:1060-247]
    y = np.arange(264, 1060)
    rail = outside[(y < first-10) | (y > last+10)]
    if len(rail) < 160 or np.mean(rail.mean(axis=1) < 105) < .94:
        return None
    return first, last


def edge(frame):
    """Return 'top', 'bottom', 'middle' or None for an unconfirmed edge."""
    if (not isinstance(frame, np.ndarray) or frame.shape != (1080, 1920, 3)
            or frame.dtype != np.uint8):
        return None
    mark = _thumb(frame)
    if mark is None:
        return None
    try:
        anchors = tuple(_anchors(frame))
    except (ImportError, OSError, ValueError, TypeError, KeyError, AttributeError, cv.error):
        return None
    if len(anchors) not in (2, 3) or any(abs(b-a-300) > 3 for a, b in zip(anchors, anchors[1:])):
        return None
    first, last = mark
    # The rail's end caps are centred at y=259 and 1063. The white core
    # sits ~4 pixels inside each cap. Near-end partial positions are unknown.
    if first <= 265:
        return "top" if len(anchors) == 3 and abs(anchors[0]-316) <= 2 else None
    if last >= 1058:
        # The CH capped list may leave a footer. The measured last two
        # anchors are 410/710, while shorter footers put the last near 839.
        return "bottom" if 705 <= anchors[-1] <= 846 else None
    if first >= 269 and last <= 1053:
        return "middle"
    return None


def displacement(before, after):
    """Infer a translation only when rail, row pitch and pixels agree."""
    if any(getattr(image,'shape',None)!=(1080,1920,3) for image in (before,after)):
        return None
    a,b=_thumb(before),_thumb(after)
    if not a or not b or abs((a[1]-a[0])-(b[1]-b[0]))>8:
        return None
    old,new=tuple(_anchors(before)),tuple(_anchors(after))
    if min(len(old),len(new))<2:
        return None
    travel=((b[0]+b[1])-(a[0]+a[1]))/2
    estimate=travel*1620/max(1,a[1]-a[0]+b[1]-b[0]+2)
    # The long-list thumb has a minimum height. On the CH client one
    # pixel of travel can correspond to ~13px of content at that limit.
    low,high=sorted((estimate,travel*13.5 if a[1]-a[0]<104 else estimate))
    delta=old[0]-new[0]
    candidates=[p for p in range(delta-600,delta+901,300)
                if -12<=p<=520 and low-46<=p<=high+46]
    if len(candidates)!=1:
        return None
    pixels=candidates[0]
    # Only pixels from the portrait and CE columns, not any player text.
    # A nearly identical blank strip is insufficient evidence of movement.
    h=min(320,760-max(0,pixels))
    crop=before[283+pixels:283+pixels+h,86:537]
    window=after[278:288+h,86:537]
    if np.std(crop)<24:
        return None
    _,score,_,(_,y)=cv.minMaxLoc(cv.matchTemplate(window,crop,cv.TM_CCOEFF_NORMED))
    return int(pixels+5-y) if score>=.86 else None
