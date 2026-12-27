"""Compare a CH opening command screen with Olga's planned skill set, offline."""
import json
from pathlib import Path
from unicodedata import normalize

import cv2
import numpy as np
from witchalice import pictures
from witchalice.battle.forms import portrait_form


# AtlasSupport._download_commands numbers pictures from zero and extends the
# last one through 3. portrait_form returns max(limits) for each distinct art.
# The simulator's formOf instead takes the actual ascension count (0 through 4).
_ARTS = {"status_servant_1": [0], "status_servant_2": [1],
         "status_servant_3": [2, 3], "status_servant_11": [11]}
_SEEN = {0: "惊天动地", 1: "惊天动地", 3: "核能设施"}
_SKILLS = {"惊天动地": [2516650, 2517450, 2518650],
           "核能设施": [2512650, 2513450, 2514650]}


def _portraits(root):
    # Use only the complete, known local set. Keep the costume as a competing
    # match even though we don't infer its skills. AtlasSupport can download
    # missing art, so don't call its loader from this read-only check.
    folder = Path(root) / "assets/atlas/support/CN/portraits/4000100"
    rows = json.loads((folder / "commands.json").read_text("utf-8-sig"))
    if len(rows) != len(_ARTS) or {r["file"]: r["limits"] for r in rows} != _ARTS:
        return None
    arts = []
    for name, limits in _ARTS.items():
        art = pictures.read(str(folder / (name + ".png")), "unchanged")
        if (art is None or art.shape != (256, 256, 4) or art.dtype != np.uint8
                or (art[:153, :, 3] > 128).mean() < .4):
            return None
        arts.append((tuple(limits), art))
    return arts


def check_opening(team, screen, readers, root):
    """Return a reason only for an unambiguous skill mismatch before any swaps."""
    if (getattr(team, "server", None) != "CH" or not isinstance(screen, np.ndarray)
            or screen.shape != (1080, 1920, 3) or screen.dtype != np.uint8):
        return None
    try:
        units = team.extra["sim"]["units"]
        if not isinstance(units, (list, tuple)):
            return None
        arts = None
        for i, (name, unit) in enumerate(zip(team.servants[:3], units)):
            if not isinstance(name, str) or normalize("NFKC", name) != "U-奥尔加玛丽":
                continue
            limit = unit.get("limit") if isinstance(unit, dict) else None
            if type(limit) is not int or not 0 <= limit <= 4:
                continue
            planned = "惊天动地" if limit <= 2 else "核能设施"
            # Imported skill IDs can override limit in the simulator.
            if unit.get("skillIds") is not None and unit["skillIds"] != _SKILLS[planned]:
                continue
            spec = readers.spec["portraits"]
            region = tuple(spec["regions"][i])
            scales = tuple(spec["scales"])
            if region != (15 + i*480, 520, 475 + i*480, 880) or scales != (1.65, 1.7, 1.75):
                continue
            if arts is None:
                arts = _portraits(root)
                if not arts:
                    return None
            result = portrait_form(screen, region, arts, scales)
            if result is None:
                continue
            seen, score, second = result
            actual = _SEEN.get(seen)
            if (actual and actual != planned and .88 <= score <= 1.
                    and 0 <= second <= score - .15):
                return (f"第 {i+1} 位所长的战斗形态与队伍模拟不符。"
                        f"开场头像对应「{actual}」，队伍按「{planned}」模拟。"
                        "请核对游戏内的战斗形态，或按当前形态重新模拟。")
    except (AttributeError, IndexError, KeyError, OSError, TypeError, ValueError, cv2.error):
        return None
    return None
