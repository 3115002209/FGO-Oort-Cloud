"""Conservative identity checks for the CN 1600×900 enhancement screens.

These functions verify a servant ID, not which owned copy it is. The caller
must still check the screen state, exact level, cap, rarity and instance.
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
import json
import math
from pathlib import Path

import cv2 as cv
import numpy as np


# The face is 140px square and its centre is 5px above the grid cell centre.
# Avoid class, padlock, level, ascension pips, rarity and the "可以强化" strip.
_VISIBLE = np.zeros((35, 35), bool)
_VISIBLE[8:15, 3:33] = True
_VISIBLE[15:22, 30:33] = True
_VISIBLE[22:33, 3:14] = True
_VISIBLE[11:22, 3:6] = True
# The upper-left badge extends six samples into the visible portrait.
_VISIBLE[8:10, 3:6] = False


def _read(file: Path) -> np.ndarray:
    result = cv.imdecode(np.frombuffer(file.read_bytes(), np.uint8), cv.IMREAD_COLOR)
    if result is None:
        raise ValueError("从者图像无法解码")
    return result


def _sample(image: np.ndarray, figure: bool) -> np.ndarray:
    if figure:
        return cv.resize(image, (20, 46), interpolation=cv.INTER_AREA).reshape(-1, 3)
    return cv.resize(image, (35, 35), interpolation=cv.INTER_AREA)[_VISIBLE]


def _normalized(pixels: np.ndarray) -> np.ndarray:
    values = pixels.astype(np.float32)
    values -= values.mean(axis=1, keepdims=True)
    values = values.reshape(len(values), -1)
    # Flat or severely dimmed crops cannot establish identity.
    length = np.linalg.norm(values, axis=1, keepdims=True)
    return values / np.maximum(length, 10.0 * math.sqrt(values.shape[1]))


@dataclass(frozen=True)
class _Bank:
    ids: np.ndarray
    files: tuple[Path, ...]
    pixels: np.ndarray
    vectors: np.ndarray

    def unique(self, sample: np.ndarray, sid: int) -> bool:
        # Compare with all rarities, classes and alternate versions. Several
        # identical ascensions of one servant do not count as a competing ID.
        scores = np.einsum("ij,j->i", self.vectors, _normalized(sample[None])[0])
        best = int(scores.argmax())
        other = self.ids != sid
        if self.ids[best] != sid or not np.any(other):
            return False
        if scores[best] < .90 or scores[best] - scores[other].max() < .10:
            return False
        # Correlation alone is invariant to a screen-wide dark modal overlay.
        return float(cv.absdiff(self.pixels[best], sample).mean()) < 18.0


@lru_cache(maxsize=4)
def _bank(root: Path, figure: bool) -> _Bank:
    base = root / "assets" / "atlas" / "support" / "CN"
    roster = json.loads((base / "servants.json").read_text(encoding="utf-8-sig"))
    directory = base / ("figures" if figure else "faces")
    ids, files, pixels = [], [], []
    # Missing references could silently remove the nearest rival. Reject the
    # whole incomplete bank rather than treating unrecognised art as a match.
    catalog = {int(row[0]) for row in roster}
    if catalog != {int(p.name) for p in directory.iterdir() if p.is_dir() and p.name.isdecimal()}:
        raise ValueError("从者图像目录和图鉴不一致")
    for sid in sorted(catalog):
        folder = directory / str(sid)
        expected = set(json.loads((folder / "faces.json").read_text(encoding="utf-8-sig")))
        paths = sorted(folder.glob("*.webp"))
        if not paths or expected != {p.stem for p in paths}:
            raise ValueError("从者图像缺失")
        for file in paths:
            img = _read(file)
            if img.shape[:2] != ((375, 148) if figure else (128, 128)):
                raise ValueError("从者图像尺寸不匹配")
            if figure:
                img = img[10:355]
            pixels.append(_sample(img, figure))
            ids.append(sid)
            files.append(file)
    data = np.stack(pixels)
    return _Bank(np.array(ids), tuple(files), data, _normalized(data))


def _valid(screen: np.ndarray) -> bool:
    return (isinstance(screen, np.ndarray) and screen.shape == (900, 1600, 3)
            and screen.dtype == np.uint8)


_INVALID = (OSError, ValueError, TypeError, KeyError, IndexError, OverflowError, cv.error)


def _card_samples(screen: np.ndarray, x: float, y: float) -> np.ndarray:
    # Small offsets cover rounding and partial scrolls without including a neighbour.
    left, top = round(x) - 70, round(y) - 75
    return np.stack([
        _sample(screen[top+dy:top+dy+140, left+dx:left+dx+140], False)
        for dy in (-4, -2, 0, 2, 4) for dx in (-2, 0, 2)
    ])


def identify_card(root: Path, screen: np.ndarray, x: float, y: float) -> int | None:
    """Read a portrait against the entire CN catalogue, including unowned rivals."""
    try:
        if not _valid(screen) or not (155 <= x <= 1175 and 290 <= y <= 830):
            return None
        bank = _bank(Path(root), False)
        samples = _card_samples(screen, x, y)
        scores = cv.gemm(_normalized(samples), bank.vectors, 1, None, 0, flags=cv.GEMM_2_T)
        i, j = np.unravel_index(scores.argmax(), scores.shape)
        sid = int(bank.ids[j])
        return sid if bank.unique(samples[i], sid) else None
    except _INVALID:
        return None


def match_card(root: Path, screen: np.ndarray, x: float, y: float, svt_id: int) -> bool:
    """Check one grid cell of the enhancement or grail list (BGR pixels)."""
    try:
        if not _valid(screen) or not (155 <= x <= 1175 and 290 <= y <= 830):
            return False
        bank = _bank(Path(root), False)
        selected = bank.vectors[bank.ids == svt_id]
        if not len(selected):
            return False
        samples = _card_samples(screen, x, y)
        scores = np.einsum("ij,kj->ik", _normalized(samples), selected).max(axis=1)
        return bool(scores.max() >= .90 and bank.unique(samples[scores.argmax()], svt_id))
    except _INVALID:
        return False


def match_coin(root: Path, screen: np.ndarray, svt_id: int) -> bool:
    """Verify the portrait on the second material against the selected ID.

    The coin can use the first ascension even when the large card does not.
    Its center excludes the rarity stars, blue ring and inventory numbers.
    The grid and full portrait still require independent unique matches.
    """
    try:
        if not _valid(screen):
            return False
        bank = _bank(Path(root), False)
        area = screen[610:683, 766:858]
        for index in np.flatnonzero(bank.ids == svt_id):
            face = _read(bank.files[index])
            # CN coins use two observed portrait scales within the same rim.
            for size in (119, 126):
                b = size // 2
                reference = cv.resize(face, (size, size))[b-36:b+28, b-40:b+40]
                _, score, _, (x, y) = cv.minMaxLoc(cv.matchTemplate(area, reference, cv.TM_CCOEFF_NORMED))
                if score >= .92 and cv.absdiff(area[y:y+64, x:x+80], reference).mean() < 18:
                    return True
        return False
    except _INVALID:
        return False


def _aligned_figure(area: np.ndarray, files: list[Path]) -> np.ndarray | None:
    """Locate a scaled figure on the large left card, then refine at full size."""
    # Each FGO card crops a different part of the original art. Search at
    # quarter resolution, suppressing the gold border and bottom text.
    small = cv.resize(area, (area.shape[1] // 4, area.shape[0] // 4), interpolation=cv.INTER_AREA)
    best, choice = .72, None
    for file in files:
        art = _read(file)[10:355]
        for w in range(17, 62):
            h = round(w * 345 / 148)
            ref = cv.resize(art, (w, h), interpolation=cv.INTER_AREA)
            _, score, _, (x, y) = cv.minMaxLoc(cv.matchTemplate(small, ref, cv.TM_CCOEFF_NORMED))
            if score > best:
                best, choice = score, (art, w * 4, x * 4, y * 4)
    if choice is None:
        return None
    art, width, x, y = choice
    best, crop = .89, None
    x0, y0 = max(0, x - 10), max(0, y - 12)
    for w in range(width - 5, width + 6):
        h = round(w * 345 / 148)
        window = area[y0:y+h+12, x0:x+w+10]
        if min(window.shape[0] - h, window.shape[1] - w) < 0:
            continue
        ref = cv.resize(art, (w, h), interpolation=cv.INTER_AREA)
        _, score, _, (u, v) = cv.minMaxLoc(cv.matchTemplate(window, ref, cv.TM_CCOEFF_NORMED))
        if score > best:
            best, crop = score, window[v:v+h, u:u+w]
    return crop


def match_portrait(root: Path, screen: np.ndarray, svt_id: int, *, detail: bool = False) -> bool:
    """Independently check the full card in a details page or upgrade preview."""
    try:
        if not _valid(screen):
            return False
        bank = _bank(Path(root), True)
        files = [bank.files[i] for i in np.flatnonzero(bank.ids == svt_id)]
        if not files:
            return False
        area = screen[:876, 86:618] if detail else screen[154:738, 33:457]
        crop = _aligned_figure(area, files)
        return crop is not None and bank.unique(_sample(crop, True), svt_id)
    except _INVALID:
        return False
