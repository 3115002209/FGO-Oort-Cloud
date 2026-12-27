"""Read level and NP independently. A grail cap, portrait or CE is not a level."""
from functools import lru_cache
import cv2 as cv
from witchalice.flows import support
from witchalice.vision.readers import Readers


@lru_cache(maxsize=1)
def _resources():
    readers = Readers.load("CH")
    return readers.spec["support"], support.support_pictures(readers)


def numbers(frame, anchor, spec=None, pictures=None):
    if pictures is None:
        spec, pictures = _resources()
    point = spec["tap"][0], anchor + spec["tap"][1]
    raw = support.row_levels(frame, spec, point, pictures)
    if raw.get("level") not in (None, 120) or raw.get("np") not in (None, 5):
        return None
    if raw.get("level") is None or raw.get("np") is None:
        # Tiny outlines on 960x540 captures become ambiguous after scaling.
        # Never override a different readable number with a sharpened guess.
        roi = frame[anchor-22:anchor+250, :1600]
        sharp = cv.addWeighted(roi, 1.65, cv.GaussianBlur(roi, (5, 5), 1.7), -.65, 0)
        raw = support.row_levels(sharp, spec, (point[0], 22+spec["tap"][1]), pictures)
    if raw.get("level") == 120 and raw.get("np") == 5:
        return raw
    return None


def full_power(frame, anchor):
    if not 280 <= anchor <= 823:
        return False
    spec, pictures = _resources()
    row = numbers(frame, anchor, spec, pictures)
    return bool(row and row.get("skills") == [10, 10, 10]
                and support.is_grand(frame, spec, anchor, pictures["grandLabel"]))


def matches(frame, templates, spec, pictures):
    result = []
    for y in support.rows(frame, templates, spec):
        if not 280 <= y <= 823:
            continue
        row = numbers(frame, y, spec, pictures)
        if row:
            result.append(dict(y=int(y), level=120, np=5, skills=list(row.get("skills") or ()),
                               grand=bool(support.is_grand(frame, spec, y, pictures["grandLabel"]))))
    return result
