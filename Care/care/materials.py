"""Read-only checks for Chinese FGO servant enhancement (BGR screenshots).

The reference strips are from 1600x900 wg_init, wg_max2, wg_confirm and
wg_top.  No faces, inventory quantities or player IDs are used as templates.
"""

from functools import lru_cache
from pathlib import Path

import numpy as np


@lru_cache(maxsize=1)
def _templates():
    with np.load(Path(__file__).with_suffix(".npz"), allow_pickle=False) as data:
        return {key: data[key].astype(np.float32) for key in data.files}


def _frame(screen):
    if not isinstance(screen, np.ndarray) or screen.dtype != np.uint8:
        return None
    if screen.shape == (900, 1600, 3):
        return screen
    if screen.shape != (1080, 1920, 3):
        return None
    # Pixel centres align every five output pixels.  Interpolate instead of
    # taking nearest neighbours to preserve the seven-pixel-tall 经验 label.
    def resample(a, axis, size):
        p = (np.arange(size, dtype=np.float32) + .5) * 1.2 - .5
        lo = p.astype(np.intp)
        weight = (p - lo).astype(np.float32).reshape((-1, 1, 1) if axis == 0 else (1, -1, 1))
        return np.take(a, lo, axis) * (1-weight) + np.take(a, lo+1, axis) * weight
    return resample(resample(screen, 1, 1600), 0, 900)


def _anchor(frame, x, y, key):
    ref = _templates()[key]
    part = frame[y:y+ref.shape[0], x:x+ref.shape[1]]
    return np.mean(np.abs(part - ref)) < 19


def _matches(gray, x, y, key, threshold, radius=2):
    ref = _templates()[key]
    # The fractional horizontal spacing gives the digits and small text
    # several different subpixel alignments. Keep samples of each.
    h, w = ref.shape[-2:]
    x -= w // 2
    y -= h // 2
    area = gray[y-radius:y+h+radius, x-radius:x+w+radius]
    patches = np.lib.stride_tricks.sliding_window_view(area, (h, w)).reshape(-1, h*w)
    ref = ref.reshape(-1, h*w)
    ref = ref - ref.mean(axis=1, keepdims=True)
    patches = patches - patches.mean(axis=1, keepdims=True)
    scales = np.outer(np.linalg.norm(patches, axis=1), np.linalg.norm(ref, axis=1))
    return np.max((patches @ ref.T) / np.maximum(1, scales)) >= threshold


def _ember(gray, x, y):
    # The level alone also matches Fou cards. The type alone is too small to
    # rely on. Require both on each card, independent of rarity and class.
    return (_matches(gray, x + 34, y - 43, "level", .72)
            and _matches(gray, x, y + 50, "exp", .79))


def _preview_count(frame):
    if not _anchor(frame, 504, 192, "preview_title"):
        return -1
    gray = frame.mean(axis=2, dtype=np.float32)
    count = 0
    for i in range(20):
        x = round(542 + 109.375 * (i % 10))
        y = 294 + 122 * (i // 10)
        tile = gray[y-48:y+48, x-44:x+44]
        if tile.std() < 18 and _matches(gray, x, y, "slot", .85):
            continue
        if count != i or not _ember(gray, x, y):
            return -1
        count += 1
    return count


def _dialog_count(frame):
    if not (_anchor(frame, 719, 153, "dialog_title")
            and _anchor(frame, 1000, 710, "decide")):
        return -1
    # Up to ten cards are centred on a single row. Eleven or more start
    # at the left edge. The translucent blue overlay shows preview cards
    # underneath, so identify the opaque foreground before checking labels.
    area = frame[214:459, 238:1362].astype(np.float32)
    ink = (area[:, :, 0] - area[:, :, 2] < 20) | (area[:, :, 2] > 195)
    two_rows = ink[:45].sum() > 300 or ink[-45:].sum() > 300
    rows = (278, 395) if two_rows else (329,)
    gray = frame.mean(axis=2, dtype=np.float32)
    count = 0
    for y in rows:
        columns = ink[y-214-54:y-214+54].sum(axis=0) > 25
        edges = np.flatnonzero(np.diff(columns.astype(np.int8), prepend=0, append=0))
        n = len(edges) // 2
        if not 1 <= n <= 10 or (two_rows and y == 278 and n != 10):
            return -1
        for j, (start, end) in enumerate(edges.reshape(-1, 2)):
            x = round(800 + (j - (9 if two_rows else n-1)/2) * 111.72)
            if not 98 <= end - start <= 109 or abs(238+(start+end)/2 - x) > 2:
                return -1
            if not _ember(gray, x, y):
                return -1
            ink[y-214-58:y-214+58, x-238-54:x-238+54] = False
        count += n
    return count if ink.sum() < 60 else -1


def count_embers(screen, confirm=False) -> int:
    """Return 0 for an empty preview, 1–20 for verified embers, or -1 if unsure."""
    frame = _frame(screen)
    if frame is None:
        return -1
    return _dialog_count(frame) if confirm else _preview_count(frame)


def has_embers(screen) -> bool | None:
    """Check all 8 classes × 5 rarities on the active EXP inventory tab.

    A zero is a dim, outlined 0. Positive counts have bright white numerals
    on a lit card. A blocked tab or unrecognised quantity is inconclusive.
    """
    frame = _frame(screen)
    if frame is None or not _anchor(frame, 1306, 264, "active_tab"):
        return None
    gray = frame.mean(axis=2, dtype=np.float32)
    found = False
    for row in range(8):
        for col in range(5):
            x = round(1370 + 48.5 * col)
            y = round(369 + 68.75 * row)
            digits = frame[y-12:y+12, x-22:x+22]
            white = digits.min(axis=2) > 195
            # Check the card above the number independently. Empty cells
            # have a dark overlay (each channel at most about 105).
            art = frame[y-29:y-15, x-20:x+20]
            lit = np.count_nonzero(art.max(axis=2) > 155) >= 8
            if (lit and 42 <= white.sum() <= 680 and white.any(axis=1).sum() >= 15
                    and digits.max(axis=2).min() < 45):
                found = True
            elif lit or white.any() or not _matches(gray, x, y, "zero", .74, radius=3):
                return None
    return found
