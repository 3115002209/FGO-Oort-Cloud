"""Recognise complete level pairs on CN enhancement cards (1600×900 BGR).

The references are single 13×10 glyphs in several subpixel phases. The
separator, each digit and both sides of the pair must independently pass.
"""
from pathlib import Path
from functools import lru_cache

import cv2 as cv
import numpy as np


def _normalize(data: np.ndarray) -> np.ndarray:
    vec = data.astype(np.float32).reshape(-1, 130)
    vec -= vec.mean(axis=1, keepdims=True)
    # Flat or almost invisible glyphs should never be normalized to a match.
    return vec / np.maximum(350, np.sqrt((vec * vec).sum(axis=1, keepdims=True)))


def _refs():
    with np.load(Path(__file__).with_name("numbers.npz"), allow_pickle=False) as archive:
        groups = [archive[f"t{i}"] for i in range(11)]  # digits 0–9, then slash
    return _normalize(np.concatenate(groups)), np.cumsum([0] + list(map(len, groups)))[:-1]


_BANK, _START = _refs()
_COLUMNS = (15, 26, 37, 48, 60, 71, 82)
_CAPS = frozenset((*range(20, 91, 5), *range(92, 121, 2)))


def _scores(a: np.ndarray, x: int, y: int) -> np.ndarray | None:
    """Score the right-aligned digit slots, including the slash."""
    if (not isinstance(a, np.ndarray) or a.shape != (900, 1600, 3) or a.dtype != np.uint8
            or not 90 <= x <= 1593 or not 12 <= y <= 887):
        return None
    # White digits survive the minimum across BGR. The gold 等级 prefix drops out.
    area = a[y-12:y+13, x-90:x+7].min(axis=2)
    windows = np.lib.stride_tricks.sliding_window_view(area, (13, 10))
    # Each slot tolerates a one-pixel horizontal and two-pixel vertical shift.
    glyphs = np.stack([windows[4:9, col-1:col+2] for col in _COLUMNS])
    corr = cv.gemm(_normalize(glyphs), _BANK, 1, None, 0, flags=cv.GEMM_2_T)
    return np.maximum.reduceat(corr, _START, axis=1).reshape(7, 15, 11).max(axis=1)


def np_rank(a: np.ndarray, x: int, y: int) -> int | None:
    """Read a single NP digit only beside its own /5 on an NP-sorted card."""
    scores = _scores(a, x, y)
    if scores is None:
        return None
    digit, slash, cap = scores[4:].argmax(axis=1)
    if digit not in range(1, 6) or slash != 10 or cap != 5:
        return None
    ranked = np.sort(scores[4:], axis=1)
    if (np.any(ranked[:, -1] < [.85, .78, .85]) or
            np.any(ranked[:, -1] - ranked[:, -2] < .065)):
        return None
    return int(digit)


def under_cap(a: np.ndarray, x: int, y: int) -> tuple[int, int] | None:
    """Require positive evidence of room for EXP. Never infer it from a failed cap read."""
    scores = _scores(a, x, y)
    if scores is None:
        return None
    digits = scores.argmax(axis=1)
    ranked = np.sort(scores, axis=1)
    strength = ranked[:, -1]
    margin = strength - ranked[:, -2]
    mid = 4 if digits[4] == 10 else 3
    if digits[mid] != 10 or strength[mid] < .80 or margin[mid] < .10:
        return None
    # The prefix can be one, two or three digits. A weak leading digit
    # must not turn 60/60 into 0/60 or 114/114 into 14/114.
    start = mid - 1
    while start > 0 and strength[start-1] >= .72:
        start -= 1
    if mid - start > 3 or not digits[start] or not digits[mid+1]:
        return None
    # Light portrait backgrounds can show through the open sides of the
    # last digit. Only recheck a consecutive three-digit level with an
    # independently clear slash, matching prefix and verified cap.
    if (start==0 and mid==3 and digits[0]==1 and np.array_equal(digits[:2],digits[4:6])
            and digits[6]-digits[2] in (1,2) and .72<=strength[2]<.91 and margin[2]>=.10
            and np.all(strength[[0,1,3,4,5,6]]>=.90) and np.all(margin[[0,1,3,4,5,6]]>=.10)):
        cap=int(100+10*digits[5]+digits[6])
        cap_clear=strength[6]>=.94 and margin[6]>=.14
        if cap in _CAPS and _ink_pair(a,x,y,digits,cap_clear):
            return int(cap-digits[6]+digits[2]),cap
    current, maximum = 0, 0
    for i in range(start, 7):
        if i == mid:
            continue
        if digits[i] == 10 or strength[i] < .83 or margin[i] < .065:
            return None
        if i < mid:
            current = current * 10 + int(digits[i])
        else:
            maximum = maximum * 10 + int(digits[i])
    if maximum not in _CAPS or not 1 <= current < maximum:
        return None
    # In particular the rightmost card can make the 6 in 60/60 look
    # like 8. Verify the digits that decide whether the unit can level.
    if mid-start == 6-mid:
        for left, right in zip(range(start, mid), range(mid+1, 7)):
            if digits[left] != digits[right]:
                if min(strength[left], strength[right]) < .91 or min(margin[left], margin[right]) < .10:
                    # The last digit of three-digit levels is compressed on
                    # emulator downsampling. Recheck both competing glyphs,
                    # only for a valid one- or two-level grail increment.
                    if (mid != 3 or start != 0 or current < 100 or maximum-current not in (1,2)
                            or min(strength[left],strength[right]) < .87
                            or min(margin[left],margin[right]) < .08
                            or not _verified_increment(a,x,y,left,right,digits)):
                        return None
                break
    return current, maximum


@lru_cache(maxsize=1)
def _phase_bank():
    # Reuse the bundled shapes. Linear resampling puts the small numeral gap
    # between device pixels at some scroll positions.
    with np.load(Path(__file__).with_name("numbers.npz"), allow_pickle=False) as archive:
        groups = [archive[f"t{i}"] for i in range(10)]
    transformed = [cv.warpAffine(g, np.float32([[1, 0, x], [0, 1, y]]), (10, 13),
                                 flags=cv.INTER_LINEAR, borderMode=cv.BORDER_REPLICATE)
                   for group in groups for g in group
                   for y in (-.42, 0, .42) for x in (-.42, 0, .42)]
    return _normalize(np.stack(transformed)), _START[:10] * 9


def _verified_increment(a,x,y,left,right,digits):
    area = a[y-12:y+13,x-90:x+7].min(axis=2)
    windows = np.lib.stride_tricks.sliding_window_view(area,(13,10))
    glyphs = _normalize(np.stack([windows[4:9,col-2:col+2]
                                 for col in (_COLUMNS[left],_COLUMNS[right])]))
    bank,starts = _phase_bank()
    corr = cv.gemm(glyphs, bank, 1, None, 0, flags=cv.GEMM_2_T)
    votes = np.maximum.reduceat(corr,starts,axis=1).reshape(2,20,10).max(axis=1)
    ranked = np.sort(votes,axis=1)
    return (np.array_equal(votes.argmax(axis=1),digits[[left,right]])
            and np.all(ranked[:,-1] >= .935)
            and np.all(ranked[:,-1]-ranked[:,-2] >= .07))


@lru_cache(maxsize=1)
def _ink_bank():
    """Match each complete stroke and its one-pixel outline, excluding artwork."""
    bank,starts=_phase_bank()
    bright=(bank-bank.min(1,keepdims=True))>.75*np.ptp(bank,axis=1,keepdims=True)
    mask=np.stack([cv.dilate(g,np.ones((3,3),np.uint8))
                   for g in bright.reshape(-1,13,10).astype(np.uint8)]).reshape(-1,130).astype(np.float32)
    size=mask.sum(1,keepdims=True)
    centered=mask*(bank-(bank*mask).sum(1,keepdims=True)/size)
    return mask,size,centered/np.linalg.norm(centered,axis=1,keepdims=True),starts


def _ink_pair(a,x,y,digits,cap_clear):
    area=a[y-12:y+13,x-90:x+7].min(axis=2)
    windows=np.lib.stride_tricks.sliding_window_view(area,(13,10))
    samples=np.stack([windows[4:9,col-2:col+2] for col in (_COLUMNS[2],_COLUMNS[6])])
    values=samples.reshape(-1,130).astype(np.float32).T
    mask,size,templates,starts=_ink_bank()
    variance=mask@(values*values)-(mask@values)**2/size
    corr=(templates@values)/np.sqrt(np.maximum(variance,350**2))
    votes=np.maximum.reduceat(corr,starts,axis=0).reshape(10,2,20).max(axis=2).T
    ranked=np.sort(votes,axis=1)
    return (np.array_equal(votes.argmax(axis=1),digits[[2,6]])
            and np.all(ranked[:,-1]>=.94)
            and np.all(ranked[:,-1]-ranked[:,-2]>=[.10,.06 if cap_clear else .08]))


def realigned_cap(a: np.ndarray, x: int, y: int) -> int | None:
    """Second read for an offset three-digit slash or a weak 6/8 on the CN grid.

    Both whole tens glyphs must independently beat every other digit. A
    positive under-cap reading is never converted to a capped one.
    """
    if x not in (226, 393, 560, 727, 893, 1060, 1227):
        return None
    regular = _scores(a, x, y)
    if regular is None:
        return None
    # A slash at a three-digit boundary may shift right by a pixel.
    # Require both alignments to read every character identically and
    # the second one to pass the ordinary complete pair test as well.
    if regular[3].argmax() == 10:
        aligned = _scores(a, x+1, y)
        if (aligned is not None and np.array_equal(regular.argmax(axis=1), aligned.argmax(axis=1))
                and np.all(np.delete(regular.max(axis=1),3) >= .88)
                and regular[3,10] >= .72 and aligned[3,10] >= .86):
            level = pair(a,x+1,y)
            if level is not None and level >= 100:
                return level
        return None
    scores = np.maximum(regular, _scores(a, x-1, y))
    values = scores.argmax(axis=1)
    if (scores[:2].max() >= .72 or values[4] != 10 or
            values[2] not in (6, 8) or values[5] not in (6, 8)
            or values[3] not in (0, 5) or values[3] != values[6]):
        return None
    ranked = np.sort(scores[[3,4,6]], axis=1)
    if (np.any(ranked[:, -1] < [.92, .86, .92]) or
            np.any(ranked[:, -1] - ranked[:, -2] < [.075, .14, .075])):
        return None
    area = a[y-12:y+13, x-90:x+7].min(axis=2)
    windows = np.lib.stride_tricks.sliding_window_view(area, (13, 10))
    glyphs = _normalize(np.stack([windows[4:9, col-2:col+1] for col in (37, 71)]))
    bank, starts = _phase_bank()
    corr = cv.gemm(glyphs, bank, 1, None, 0, flags=cv.GEMM_2_T)
    votes = np.maximum.reduceat(corr, starts, axis=1).reshape(2, 15, 10).max(axis=1)
    left, right = votes.argmax(axis=1)
    ranked = np.sort(votes, axis=1)
    if (left == right and left in (6, 8) and np.all(scores[[2,5],left] >= .86)
            and np.all(ranked[:, -1] >= .935)
            and np.all(ranked[:, -1] - ranked[:, -2] >= .045)
            and np.all(ranked[:, -2] < .91)):
        return int(10*left + values[3])
    return None


def pair(a: np.ndarray, x: int, y: int) -> int | None:
    """Return the cap only for a clearly visible identical current/max pair."""
    scores = _scores(a, x, y)
    if scores is None:
        return None
    digits = scores.argmax(axis=1)
    # The slash is the fourth glyph in 100/100, fifth in a right-aligned 90/90.
    start = 2 if digits[4] == 10 else 0
    mid = (7 + start) // 2
    if (digits[mid] != 10 or digits[start] == 0 or 10 in digits[start:mid]
            or not np.array_equal(digits[start:mid], digits[mid+1:])):
        return None
    # The slash covers fewer pixels than a digit. Rescaling can weaken its
    # contrast, so require a wider lead over the nearest competing shape.
    ranked = np.sort(scores, axis=1)
    margin = ranked[:, -1] - ranked[:, -2]
    if ranked[mid, -1] < .78 or margin[mid] < (.14 if ranked[mid, -1] < .83 else .065):
        return None
    used = (slice(start, mid), slice(mid+1, 7))
    if any(ranked[side, -1].min() < .83 or margin[side].min() < .065 for side in used):
        return None
    cap = 0
    for digit in digits[mid+1:]:
        cap = cap * 10 + int(digit)
    return cap if cap in _CAPS else None
