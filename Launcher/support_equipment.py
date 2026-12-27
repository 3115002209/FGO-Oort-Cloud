"""CH support CE readouts, solely from visible pixels and bundled public art.

No screenshots, player data, or per-user files are cached. A coarse search
never decides a CE by itself. Verify the original strip and its star separately.
"""
from functools import lru_cache
import json
import threading

import cv2 as cv
import numpy as np
from witchalice import pictures
from witchalice.flows import support

_OCR_LOCK = threading.Lock()
_BONUSES = ("20", "40", "60", "75", "90", "100")


@lru_cache(maxsize=1)
def _ocr(path):
    from witchalice.vision.ocr import DigitOCR
    return DigitOCR(str(path))


def _attack_icon(icon):
    """Crossed weapons left of the bonus, separate from CE and event points."""
    hsv = cv.cvtColor(icon, cv.COLOR_BGR2HSV)
    for mask in (cv.inRange(hsv, (12,110,155), (37,255,255)),
                 cv.inRange(hsv, (0,0,115), (179,72,255))):
        cells = cv.resize(mask, (5,5), interpolation=cv.INTER_AREA)
        # A non-Grand CE can add its vertical frame at the far left.
        # Only accept it with the diagonal hilt and clear gap below it.
        left = cells[2,0] < 65 or (min(cells[:3,0]) > 75 and cells[3,0] < 35
                                  and cells[4,0] > 60 and cells[3,1] > 125)
        if (left and min(cells[1,1:4]) > 120 and cells[2,2] > 110 and cells[3,1] > 100
                and cells[3,4] < 65 and 45 < mask.mean() < 135):
            return True
    return False


def _bonus_digits(band):
    # JPEG scaling breaks thin strokes in the level reader's outlined mask.
    # Use the bright interiors instead. Identify both rings and the diagonal
    # separately so a bare event count or a trailing zero is never a percent.
    gray = cv.cvtColor(band, cv.COLOR_BGR2GRAY)
    _, labels, stats, _ = cv.connectedComponentsWithStats((gray >= 160).astype(np.uint8))
    marks = sorted((x,y,w,h,i) for i,(x,y,w,h,area) in enumerate(stats[1:].tolist(),1)
                   if area >= 18 and y >= 13 and y+h <= 42 and h >= 7 and x+w < gray.shape[1])
    # Ordinary CE art can show through the center of a zero. Ignore only
    # a narrow island fully inside a digit, never a neighboring glyph.
    marks = [m for m in marks if not (m[2] <= 4 and m[3] <= 9 and any(
        14 <= w <= 20 and 17 <= h <= 25 and x < m[0] and m[0]+m[2] < x+w
        and y < m[1] and m[1]+m[3] < y+h for x,y,w,h,_ in marks))]
    if len(marks) not in (6,7):
        return None
    plus, *digits, upper, slash, lower = marks
    x,y,w,h,i = plus
    if not (7<=x<=13 and 18<=y<=24 and 10<=w<=17 and 10<=h<=17):
        return None
    cross = labels[y:y+h,x:x+w] == i
    if (cross.sum(axis=0).max() < h-2 or cross.sum(axis=1).max() < w-2
            or not .14 <= cross.mean() <= .50):
        return None
    if not 24 <= digits[0][0] <= 32 or any(
            not (14<=t<=20 and 17<=dh<=25 and 6<=dw<=20 and 35<=t+dh<=41)
            for _,t,dw,dh,_ in digits):
        return None
    if any(not 1 <= b[0]-a[0]-a[2] <= 9 for a,b in zip(digits,digits[1:])):
        return None
    left, right = digits[0][0], digits[-1][0]+digits[-1][2]
    x,y,w,h,i = slash
    if not (2<=upper[0]-right<=8 and 7<=x-right<=15 and 14<=y<=20
            and 9<=w<=17 and 17<=h<=25 and 4<=x-upper[0]<=10
            and 6<=lower[0]-x<=13 and 9<=lower[1]-upper[1]<=15
            and abs(upper[1]-y)<=2 and abs(lower[1]+lower[3]-y-h)<=2):
        return None
    rows, cols = np.where(labels[y:y+h,x:x+w] == i)
    if np.corrcoef(rows,cols)[0,1] > -.88:
        return None
    for x,y,w,h,i in (upper,lower):
        if not (7<=w<=13 and 7<=h<=13):
            return None
        ring = (labels[y:y+h,x:x+w] == i).astype(np.uint8)
        if len(cv.findContours(ring, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE)[0]) != 2:
            return None
    # A narrow leading 1 needs an extra pixel of margin. Stop before the
    # percent sign's upper ring, which OCR can mistake for a zero.
    margin = 3 if digits[0][2] < 10 else 2
    return left-margin, right+2, len(digits)


def _attack_bonus(frame, anchor, root):
    """Read only the +NN% / +NNN% line under a CH support portrait, in design coordinates."""
    if anchor < 0 or anchor+267 > frame.shape[0] or frame.shape[1] < 244:
        return None
    if not _attack_icon(frame[anchor+217:anchor+267,70:120]):
        return None
    band = frame[anchor+217:anchor+264,120:244]
    digits = _bonus_digits(band)
    if not digits:
        return None
    left, right, count = digits
    crop = band[13:42,left:right]
    path = root/"assets/data/ocr/text_recognition_CRNN_EN_2021sep.onnx"
    if not path.is_file():
        return None
    with _OCR_LOCK:
        model = _ocr(path)
        value, confidence = model.read(crop)
        if confidence < .8 or value not in _BONUSES or count != len(value):
            return None
        best, probability = model.choose(crop, _BONUSES)
        return int(value) if best == value and probability >= .995 else None


def _bond_tier(root, sid, percent):
    """Minimum rank for this particular bonus on the CH finale raid field.

    A 100% combat modifier means the EX tier, not a known exact bond rank.
    Never interpret the number as a CE bonus to bond points.
    """
    if type(sid) is not int or not percent:
        return None
    data = json.loads((root/f"assets/atlas/sim/CN/svt/{sid}.json").read_text("utf-8-sig"))
    if data.get("id") != sid:
        return None
    tiers = set()
    for item in data.get("extras", ()):
        gate = item.get("when") or {}
        if gate.get("event") != 80593 or gate.get("bond") not in range(5,11):
            continue
        for f in item.get("functions", ()):
            if (94000180 in (f.get("qtvals") or []) and (f.get("buff") or {}).get("type") == "upDamage"
                    and any(v.get("Rate") == 1000 and v.get("Value") == percent*10 for v in f.get("svals", ()))):
                tiers.add(gate["bond"])
    return next(iter(tiers)) if len(tiers) == 1 else None


def _vector(image):
    # Exclude the two badges, stars and event indicators on the edges.
    small = cv.resize(image[9:59,46:191], (16,8), interpolation=cv.INTER_AREA)
    v = small.astype(np.float32).ravel()
    v -= v.mean()
    return v / max(1., float(np.linalg.norm(v)))


@lru_cache(maxsize=1)
def _bank(base, stamp):
    from witchalice.vision.readers import Readers
    spec = Readers.load("CH").spec["support"]
    rows = json.loads((base/"ces.json").read_text("utf-8-sig"))
    items, vectors = [], []
    for sid, name, _, kind, owner, *_ in rows:
        if type(sid) is not int or not isinstance(name, str) or not name:
            continue
        path = base/"ces"/f"{sid}.webp"
        if not path.is_file():
            continue
        image = pictures.read(str(path), "unchanged")
        if image is None:
            continue
        strip = support.from_atlas(image, "ce", spec)
        if strip.shape != (68,237,3):
            continue
        items.append((sid,name,kind,owner))
        vectors.append(_vector(strip))
    return items, np.asarray(vectors)


def _match(frame, anchor, spec, base, box, grand):
    l,t,r,b = box
    x,y = round((l+r-237)/2), anchor+round((t+b-68)/2)
    if y-6 < 250 or y+68 > frame.shape[0]:
        return None
    # The ordinary support strip can be vertically offset inside its frame.
    # Search only the CE column and never inspect the adjacent player label.
    items, bank = _bank(base, (base/"ces.json").stat().st_mtime_ns)
    if not items:
        return None
    offsets = ((0,0), (2,-2), (-2,2)) if grand else ((0,0), (4,12), (4,8), (-3,-3))
    candidates = [_vector(frame[y+j:y+j+68,x+i:x+i+237]) for i,j in offsets if y+j+68 <= frame.shape[0]]
    scores = np.maximum.reduce([np.einsum("ij,j->i", bank, v) for v in candidates])
    best = int(scores.argmax())
    if scores[best] < .82 or np.count_nonzero(scores > scores[best]-.065) != 1:
        return None
    sid, name, kind, owner = items[best]
    image = pictures.read(str(base/"ces"/f"{sid}.webp"), "unchanged")
    if image is None:
        return None
    strip = support.from_atlas(image, "ce", spec)
    if not support._match_part(frame, strip, (l,anchor+t,r,anchor+b), spec["margin"],
                               max(.8, spec["threshold"]), trim=spec["grandTrim"] if grand else None):
        return None
    return dict(name=name, id=sid, kind=kind, owner=owner)


def _mlb(frame, anchor, spec, star, grand, slot=0):
    if grand:
        # The star in a Grand row belongs to the right end of the individual
        # CE strip, not to the servant portrait or its other two CE slots.
        offset = spec["grandSlots"][slot][1] - spec["grandSlots"][0][1]
        spec = {**spec, "starBox":[515,54+offset,568,99+offset]}
    x,t,r,b = spec["starBox"]
    if anchor+t < 250 or anchor+b > frame.shape[0]:
        return None
    region = frame[anchor+t:anchor+b,x:r]
    if region.std() < 8:
        return None
    marks = support.starmap(region).astype(np.float32)
    pattern = support.starmap(star).astype(np.float32)
    score = cv.minMaxLoc(cv.matchTemplate(marks, pattern, cv.TM_CCORR_NORMED))[1]
    detected = support.is_max_limit_break(frame, spec, anchor, star)
    if detected and score >= .43:
        return True
    # Do not count a faint, clipped or ambiguous indicator as unbroken.
    return False if detected is not None and not detected and score <= .14 else None


def inspect(frame, anchor, row, spec, icons, root, servant_id):
    """Only return recognised equipment. Null indicates an unmet visual gate."""
    if row.get("partial") or not isinstance(row.get("grand"), bool) or "star" not in icons:
        return {}
    base = root/"assets/atlas/support/CN"
    grand = row["grand"]
    result = dict(ce=None, ceMlb=None, bondCe=None, bondType=None)
    try:
        result["attackBonus"] = _attack_bonus(frame, anchor, root)
        result["pillarBondFloor"] = _bond_tier(root, servant_id, result["attackBonus"])
    except (ImportError, OSError, ValueError, TypeError, KeyError, AttributeError, IndexError, cv.error):
        pass
    try:
        ordinary = _match(frame, anchor, spec, base, spec["grandSlots"][0] if grand else spec["ce"], grand)
        if ordinary:
            result["ce"] = {"name":ordinary["name"], "id":ordinary["id"]}
            result["ceMlb"] = _mlb(frame, anchor, spec, icons["star"], grand)
        if grand and servant_id:
            bound = _match(frame, anchor, spec, base, spec["grandSlots"][1], True)
            if bound and bound["kind"] == "bond" and bound["owner"] == servant_id:
                marks = (icons["bondInitial"], icons["bondNp50"])
                mode = support.bond_type(frame, spec, anchor, marks)
                result["bondCe"] = dict(name=bound["name"], id=bound["id"], owner=servant_id,
                                         ceMlb=_mlb(frame, anchor, spec, icons["star"], True, slot=1))
                if mode in ("np50", "initial"):
                    result["bondType"] = mode
    except (OSError, ValueError, TypeError, KeyError, AttributeError, IndexError, cv.error):
        # An unsupported native engine or a missing atlas must not invalidate
        # the separate level, NP and skill readings.
        pass
    return result
