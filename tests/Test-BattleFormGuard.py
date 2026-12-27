"""Offline opening guard tests, using synthetic screens and local CH status art."""
from copy import deepcopy
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import engine
engine.prepare(ROOT)
import cv2
import numpy as np
from witchalice import pictures
from Campaign import battle_form as guard

SPEC = json.loads((ROOT / "_internal/templates/CH.json").read_text("utf-8"))["readers"]
READERS = SimpleNamespace(spec=SPEC)
FOLDER = ROOT / "assets/atlas/support/CN/portraits/4000100"


def team(limit, place=2, name="U－奥尔加玛丽"):
    return SimpleNamespace(server="CH", servants=("其他",)*(place-1)+(name,),
                           extra={"sim": {"units": [None]*(place-1)+[{"limit": limit}]}})


def screen(number=None, place=2):
    frame = np.full((1080, 1920, 3), 70, dtype=np.uint8)
    if number is not None:
        art = pictures.read(str(FOLDER / f"status_servant_{number}.png"), "unchanged")
        sprite = cv2.resize(art, None, fx=1.7, fy=1.7, interpolation=cv2.INTER_LINEAR)
        alpha = sprite[:, :, 3:] / 255.
        h, w = sprite.shape[:2]
        x = 26 + (place-1)*480
        frame[550:550+h, x:x+w] = sprite[:, :, :3]*alpha + 70*(1-alpha)
    frame.flags.writeable = False
    return frame


class Opening(unittest.TestCase):
    def test_actual_native_portraits_and_simulated_limits(self):
        for art, place, name in ((1, 2, "U－奥尔加玛丽"), (2, 1, "Ｕ－奥尔加玛丽"),
                                 (3, 3, "U-奥尔加玛丽")):
            frame = screen(art, place)
            for limit in range(5):
                with self.subTest(art=art, place=place, limit=limit):
                    obj = team(limit, place, name)
                    before = deepcopy(obj)
                    result = guard.check_opening(obj, frame, READERS, ROOT)
                    self.assertEqual(before, obj)
                    if (art == 3) == (limit >= 3):
                        self.assertIsNone(result)
                    else:
                        self.assertIn(f"第 {place} 位", result)
                        self.assertIn("惊天动地", result)
                        self.assertIn("核能设施", result)

    def test_no_inference_for_costume_missing_portrait_or_another_slot(self):
        for frame in (screen(11), screen(), screen(1, 1), screen(1)[:720]):
            self.assertIsNone(guard.check_opening(team(4), frame, READERS, ROOT))

    def test_unknown_configurations_do_not_read_art(self):
        other = team(4)
        other.server = "JP"
        override = team(4)
        override.extra["sim"]["units"][1]["skillIds"] = [2516650, 2517450, 2518650]
        bad = team(4)
        bad.extra = {}
        subjects = [team(x) for x in (None, 11, -1, 5, "4", True, 4.)]
        subjects.extend([other, override, bad, team(4, 4), team(4, name="其他")])
        with patch.object(guard, "_portraits", side_effect=AssertionError):
            frame = screen(1)
            for obj in subjects:
                self.assertIsNone(guard.check_opening(obj, frame, READERS, ROOT))

    def test_missing_or_changed_resources_are_inconclusive(self):
        frame = screen(1)
        self.assertIsNone(guard.check_opening(team(4), frame, READERS, ROOT/"missing"))
        self.assertIsNone(guard.check_opening(team(4), frame, SimpleNamespace(spec={}), ROOT))
        with patch.object(pictures, "read", return_value=None):
            self.assertIsNone(guard.check_opening(team(4), frame, READERS, ROOT))
        with patch.object(Path, "read_text", return_value="[]"):
            self.assertIsNone(guard.check_opening(team(4), frame, READERS, ROOT))

    def test_uncertain_or_unmapped_scores_never_block(self):
        frame = screen(1)
        for hit in (None, (0, .85, .22), (0, .91, .8), (0, float("inf"), .2),
                    (0, float("nan"), .2), (2, .99, .1), (11, .99, .1)):
            with patch.object(guard, "portrait_form", return_value=hit):
                self.assertIsNone(guard.check_opening(team(4), frame, READERS, ROOT))


if __name__ == "__main__":
    unittest.main()
