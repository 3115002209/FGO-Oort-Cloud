"""Read the CH raid-closed message and its exit label without sending input."""
from __future__ import annotations

import ctypes as ct
from functools import lru_cache

import cv2 as cv
import numpy as np

from witchalice.flows.quest import TaskError

TITLE = "关卡已关闭"
BUTTON = "退出"
LOADING = ("loading", "support.loading")
REASON = "关卡已关闭，已停止出击并保留退出弹窗。请确认剩余柱子和决断战进度。"


def _render(text):
    """Draw typeset Chinese on a private monochrome memory DC, never the desktop."""
    gdi = ct.WinDLL("gdi32")
    ptr, num = ct.c_void_p, ct.c_int

    def api(name, *args, result=num):
        fn = getattr(gdi, name)
        fn.argtypes, fn.restype = args, result
        return fn

    side = 96
    width = side * len(text)
    dc = bitmap = font = None
    try:
        dc = api("CreateCompatibleDC", ptr, result=ptr)(None)
        bitmap = api("CreateBitmap", num, num, num, num, ptr, result=ptr)(width, side, 1, 1, None)
        font = api("CreateFontW", *([num]*13), ct.c_wchar_p, result=ptr)(
            -64, 0, 0, 0, 400, 0, 0, 0, 134, 0, 0, 3, 0, "Microsoft YaHei")
        select = api("SelectObject", ptr, ptr, result=ptr)
        if not (dc and bitmap and font and select(dc, bitmap) and select(dc, font)):
            raise OSError("Chinese font unavailable")
        api("PatBlt", ptr, num, num, num, num, num)(dc, 0, 0, width, side, 0x42)
        api("SetTextColor", ptr, num)(dc, 0xffffff)
        api("SetBkColor", ptr, num)(dc, 0)
        draw = api("TextOutW", ptr, num, num, ct.c_wchar_p, num)
        for i, c in enumerate(text):
            if not draw(dc, i*side+8, 1, c, 1):
                raise OSError("Cannot render Chinese text")
        api("DeleteDC", ptr)(dc)
        dc = None
        raw = np.empty((side, width//8), np.uint8)
        if api("GetBitmapBits", ptr, num, ptr)(bitmap, raw.size, raw.ctypes.data) != raw.size:
            raise OSError("Cannot read text")
        return np.unpackbits(raw, axis=1).reshape(side, -1, side).transpose(1, 0, 2)
    finally:
        if dc:
            api("DeleteDC", ptr)(dc)
        for handle in (bitmap, font):
            if handle:
                api("DeleteObject", ptr)(handle)


def _normal(mask):
    x, y, w, h = cv.boundingRect(mask)
    if not w or not h:
        return None
    ink = cv.resize(mask[y:y+h, x:x+w].astype(np.float32), (40, 40), interpolation=cv.INTER_AREA)
    ink = cv.GaussianBlur(ink, (5, 5), .9)
    ink -= ink.mean()
    length = np.linalg.norm(ink)
    return ink / length if length else None


@lru_cache(maxsize=1)
def _font():
    # Only references from the OS font are cached. No game pixels or crops.
    try:
        text = TITLE + BUTTON
        glyphs = _render(text)
        if len(np.unique(glyphs, axis=0)) != len(set(text)):
            return None  # Missing CJK glyphs rendered as the same square.
        return tuple(_normal(c) for c in glyphs)
    except (AttributeError, OSError, cv.error):
        return None


def _letters(mask, count, height):
    x, y, w, h = cv.boundingRect(mask)
    if (not .03*height < h < .07*height or not .8*count*h < w < 1.4*count*h
            or abs(2*x+w-mask.shape[1]) > .08*mask.shape[1]):
        return ()
    edges = np.flatnonzero(np.diff(np.pad(np.any(mask, axis=0), (1, 1))))
    if len(edges) != 2*count:
        return ()
    spans = edges.reshape(-1, 2)
    if any(not .6*h < right-left < 1.3*h for left, right in spans):
        return ()
    return tuple(_normal(mask[:, left:right]) for left, right in spans)


def matches(frame):
    """Require the single central button and all seven glyphs in their own regions."""
    if (not isinstance(frame, np.ndarray) or frame.dtype != np.uint8 or frame.ndim != 3
            or frame.shape[2] != 3 or frame.shape[0] < 540 or frame.shape[1] < 960):
        return False
    h, w = frame.shape[:2]
    region = frame[2*h//3:7*h//8, w//3:2*w//3]
    white = cv.inRange(region, (170,)*3, (255,)*3)
    contours, _ = cv.findContours(white, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
    buttons = [cv.boundingRect(c) for c in contours if cv.contourArea(c) > .007*w*h]
    if len(buttons) != 1:
        return False
    x, y, bw, bh = buttons[0]
    if (not .15*w < bw < .27*w or not .06*h < bh < .12*h or
            abs(2*x+bw-region.shape[1]) > .08*region.shape[1]):
        return False
    label = region[y+bh//8:y+bh-bh//8, x+bw//4:x+bw-bw//4]
    button = _letters(cv.inRange(label, (0,)*3, (100,)*3), len(BUTTON), h)
    if not button:
        return False
    center = frame[2*h//5:3*h//5, w//3:2*w//3]
    # Keep antialiased strokes after the emulator rescales a small viewport.
    title = _letters(cv.inRange(center, (192,)*3, (255,)*3), len(TITLE), h)
    if not title:
        return False
    refs = _font()
    if not refs or any(g is None for g in title + button + refs):
        return False
    scores = [float(np.sum(g * ref)) for g, ref in zip(title + button, refs)]
    return min(scores) >= .60 and sum(scores) >= .72 * len(scores)


def check(loop, frame):
    """A suspected modal consumes this loading tick. Confirm on a fresh capture."""
    if not matches(frame):
        return False
    loop.cancel.check()
    loop.clock.sleep(.2, loop.cancel)
    other = loop.device.screenshot()
    loop.cancel.check()
    if (other is not frame and isinstance(other, np.ndarray) and not np.shares_memory(frame, other)
            and loop.classifier.classify(other)[0] in LOADING and matches(other)):
        loop.cancel.check()
        raise TaskError("quest.closed", REASON)
    return True
