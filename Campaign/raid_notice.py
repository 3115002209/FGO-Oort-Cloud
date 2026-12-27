"""Dismiss only the CH notice allowing six Grand servants on party entry."""
from __future__ import annotations

from functools import lru_cache

import cv2 as cv
import numpy as np

from witchalice.flows.quest import TaskError
from .raid_closed import _normal, _render

TITLE = "编制限制"
FIRST = "在本关卡中，"
SECOND = "可最多选择6骑冠位从者进行编队"
BUTTON = "关闭"
ALPHABET = "".join(dict.fromkeys(TITLE + FIRST[:-1] + SECOND + BUTTON + "0123456789确认退出取消少"))
CONFLICTS = ("connecting", "dialog.mark", "dialog.close", "notice.close", "party.short",
             "party.cost.title", "party.cancel.title", "teapot.dialog", "stormpod.confirm", "pod.dialog",
             "lantern.dialog", "support.sort.dialog", "servant.form.dialog", "servant.form.dialog.full",
             "box.sell.confirm", "box.archive.confirm", "apple.title", "apple.dialog.copper",
             "apple.dialog.blue", "apple.dialog.silver", "apple.dialog.gold", "apple.dialog.quartz")


@lru_cache(maxsize=1)
def _font():
    """Only OS-rendered characters are cached."""
    try:
        bank = tuple(_normal(c) for c in _render(ALPHABET))
        if any(g is None for g in bank) or len(np.unique(bank, axis=0)) != len(bank):
            return None
        return np.stack(bank)
    except (OSError, AttributeError, cv.error):
        return None


def _line(mask, expected, height, bank):
    x, y, w, h = cv.boundingRect(mask)
    if (not .035*height < h < .065*height or
            abs(2*x+w-mask.shape[1]) > .05*height):
        return False
    # A radical need not touch the rest of its character. Split at empty
    # columns near each advance, allowing a proportional numeral and comma.
    advances = [.7 if c.isdigit() else .35 if c == "，" else 1 for c in expected]
    pitch = (w + .14*h) / sum(advances)
    if not .95*h < pitch < 1.3*h:
        return False
    blank = np.flatnonzero(~np.any(mask, axis=0))
    cuts = [x]
    for distance in np.cumsum(advances)[:-1]:
        target = x + distance*pitch - .07*h
        if not blank.size:
            return False
        cut = blank[np.argmin(abs(blank-target))]
        if abs(cut-target) > .12*h:
            return False
        cuts.append(cut)
    cuts.append(x+w)
    scores = []
    for c, a, b in zip(expected, cuts, cuts[1:]):
        ink = mask[:, a:b]
        _, top, width, tall = cv.boundingRect(ink)
        if c == "，":
            if not (.23*h < tall < .5*h and .25*tall < width < .8*tall and top-y > .5*h
                    and cv.connectedComponents(ink)[0] == 2):
                return False
            continue
        if tall < .75*h:
            return False
        sample = _normal(ink)
        if sample is None:
            return False
        matches = (bank * sample).sum(axis=(1, 2))
        i = ALPHABET.index(c)
        if int(matches.argmax()) != i or matches[i] < .53:
            return False
        if c == "6" and (matches[i] < .80 or matches[i]-np.partition(matches,-2)[-2] < .10):
            return False
        scores.append(matches[i])
    return sum(scores) >= .68*len(scores)


def _panel(frame):
    if (not isinstance(frame, np.ndarray) or frame.ndim != 3 or frame.shape[2] != 3
            or frame.dtype != np.uint8 or frame.shape[0] < 540 or frame.shape[1] < 960):
        return False
    h, w = frame.shape[:2]
    area = frame[h//12:11*h//12:6, w//6:5*w//6:6]
    if np.mean(area[:,:,0].astype(np.int16)-area[:,:,2] > 15) < .75:
        return False
    # A blue party backdrop on its own is not a modal.
    yellow = cv.inRange(area[:len(area)//8], (0, 175, 185), (150, 255, 255))
    light = cv.inRange(area[-len(area)//5:], (190,)*3, (255,)*3)
    return cv.countNonZero(yellow) > 8 or cv.countNonZero(light) > .04*light.size


def close_point(frame):
    """Return the measured button centre only for this exact informational notice."""
    if not _panel(frame):
        return None
    h, w = frame.shape[:2]
    if (w, h) != (1920, 1080):
        if abs(9*w-16*h) > 16:
            return None
        scaled = close_point(cv.resize(frame, (1920, 1080)))
        if scaled:
            return round(scaled[0]*w/1920), round(scaled[1]*h/1080)
        return None
    center = frame[:, w//6:5*w//6]
    white = cv.inRange(center, (190,)*3, (255,)*3)
    if any(cv.countNonZero(strip) for strip in (white[h//4:2*h//5], white[3*h//5:3*h//4])):
        return None
    buttons = white[3*h//4:11*h//12]
    contours, _ = cv.findContours(buttons, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
    if len(contours) != 1:
        return None
    x, y, bw, bh = cv.boundingRect(contours[0])
    if (not .15*w < bw < .25*w or not .055*h < bh < .11*h or
            abs(2*x+bw-buttons.shape[1]) > .02*w or
            abs(2*y+bh-buttons.shape[0]) > .04*h or cv.contourArea(contours[0]) < .8*bw*bh):
        return None
    y += 3*h//4
    label = center[y+bh//10:y+bh-bh//10, x+bw//10:x+bw-bw//10]
    lines = ((cv.inRange(center[h//12:h//6], (0, 175, 185), (150, 255, 255)), TITLE),
             (white[2*h//5:h//2], FIRST), (white[h//2:3*h//5], SECOND),
             (cv.inRange(label, (0,)*3, (100,)*3), BUTTON))
    bank = _font()
    if bank is None or not all(_line(mask, text, h, bank) for mask, text in lines):
        return None
    return w//6+x+bw//2, y+bh//2


def _party(loop, frame):
    return (loop.classifier.classify(frame)[0] == "party"
            and all(loop.templates.present(frame, name) for name in ("party.title", "party.start"))
            and not any(loop.templates.present(frame, name) for name in CONFLICTS))


def _guard(loop):
    from .rotation import current
    loop.cancel.check()
    rotation = current(loop)
    if rotation is not None:
        rotation.guard()
    if (getattr(loop, "support_listed", False) is not True or
            getattr(loop, "_era_support_checked", False) is not True):
        raise TaskError("party.stuck", "编制限制提示出现时尚未核实助战，已停止。")


def check(loop, screen):
    """Consume a notice tick without ever running the native party handler on it."""
    if not _panel(screen):
        return False
    if getattr(loop, "_era_notice_sent", False):
        raise TaskError("party.stuck", "编制限制提示再次出现，已停止，不会重复点击。")
    _guard(loop)
    point = close_point(screen)
    if point is None or not _party(loop, screen):
        raise TaskError("party.stuck", "无法确认队伍页弹窗是六骑冠位编制提示，未点击。")

    # The triggering image does not count. Two independent fresh reads
    # must agree before the only input, including during a rotation.
    previous = screen
    for _ in range(2):
        _guard(loop)
        loop.clock.sleep(.15, loop.cancel)
        at = loop.clock.now()
        frame = loop.device.screenshot()
        if (not isinstance(frame, np.ndarray) or np.shares_memory(previous, frame)
                or np.shares_memory(screen, frame) or not _party(loop, frame)
                or close_point(frame) != point):
            raise TaskError("party.stuck", "编制限制提示或按钮位置已变化，未点击。")
        _guard(loop)
        if getattr(loop.device, "last", frame) is not frame or not 0 <= loop.clock.now()-at <= .6:
            raise TaskError("party.stuck", "编制限制提示截图已失效，未点击。")
        previous = frame
    loop._era_notice_sent = True
    try:
        loop.device.tap(*point)
    except OSError as exc:
        raise TaskError("party.stuck", "无法确认关闭编制限制提示的操作结果，已停止。") from exc
    clear = False
    for _ in range(12):
        loop.clock.sleep(.2, loop.cancel)
        _guard(loop)
        frame = loop.device.screenshot()
        clean = (isinstance(frame, np.ndarray) and not np.shares_memory(previous, frame)
                 and not _panel(frame) and _party(loop, frame)
                 and getattr(loop.device, "last", frame) is frame)
        if clean and clear:
            _guard(loop)
            return True
        clear = clean
        previous = frame
    raise TaskError("party.stuck", "已点击一次关闭，未能确认编制限制提示已消失，已停止。")
