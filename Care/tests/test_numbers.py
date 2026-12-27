"""Level-pair regression cases. Local captures are read only, if installed."""
from pathlib import Path
import os

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = Path(os.environ.get("FGO_CARE_FIXTURES", ROOT / "Care" / "samples"))
import unittest

import cv2 as cv
import numpy as np

from care import numbers


class TestNumbers(unittest.TestCase):
    def setUp(self):
        with np.load(Path(numbers.__file__).with_name("numbers.npz"), allow_pickle=False) as refs:
            self.samples = [refs[f"t{i}"][0] for i in range(11)]
        self.frame = np.zeros((900, 1600, 3), dtype=np.uint8)

    def read(self, text):
        cell = self.frame[288:313, 136:233]
        cell.fill(0)
        for x, char in zip(numbers._COLUMNS[-len(text):], text):
            idx = 10 if char == "/" else int(char)
            cell[6:19, x:x+10] = self.samples[idx][:, :, None]
        return numbers.pair(self.frame, 226, 300)

    def test_caps(self):
        for n in [20, 40, 45, 55, 85, 90, 92, 94, 96, 98, 100, 114, 120]:
            with self.subTest(n=n):
                self.assertEqual(self.read(f"{n}/{n}"), n)

    def test_different_digits_and_invalid_pairs(self):
        for text in ["1/40", "19/20", "25/35", "30/40", "35/40", "40/50",
                     "50/55", "80/90", "89/90", "90/92", "94/96", "98/100",
                     "99/100", "100/102", "113/114", "119/120", "100/120",
                     "0/0", "91/91", "130/130", "90", "9090"]:
            with self.subTest(text=text):
                self.assertIsNone(self.read(text))

    def test_missing_or_obscured(self):
        self.assertIsNone(numbers.pair(self.frame, 226, 300))
        self.read("90/90")
        self.frame[294:307, 173:183] = 0
        self.assertIsNone(numbers.pair(self.frame, 226, 300))
        self.assertIsNone(numbers.pair(self.frame[:600], 226, 300))
        self.assertIsNone(numbers.pair(None, 226, 300))

    def test_only_confirmed_lower_level_is_eligible_for_embers(self):
        for current, maximum in [(1, 40), (25, 35), (60, 80), (99, 100), (113, 114)]:
            with self.subTest(current=current, maximum=maximum):
                self.read(f"{current}/{maximum}")
                self.assertEqual(numbers.under_cap(self.frame, 226, 300), (current, maximum))
        for text in ("60/60", "60/50", "100/100", "0/40", "1/13", "120", "999/120"):
            self.read(text)
            self.assertIsNone(numbers.under_cap(self.frame, 226, 300), text)
        self.assertIsNone(numbers.under_cap(None, 226, 300))

    def test_resampled_pairs_must_not_collapse_unequal_levels(self):
        for pair in ("60/80", "65/85", "60/65", "80/85", "80/90", "85/90"):
            cell = np.zeros((24,96),np.uint8)
            for col,char in zip(numbers._COLUMNS[2:],pair):
                cell[5:18,col:col+10] = self.samples[10 if char=="/" else int(char)]
            for dy in (-.45, 0, .45):
                for dx in (-1, -.65, -.35, 0):
                    warped = cv.warpAffine(cell,np.float32([[1,0,dx],[0,1,dy]]),(96,24))
                    self.frame[289:313,1137:1233] = warped[:,:,None]
                    self.assertIsNone(numbers.realigned_cap(self.frame,1227,300), (pair,dx,dy))

    def test_light_background_is_not_a_digit_or_an_upgrade(self):
        for value in (140,190,210):
            self.read('107/108')
            self.frame[300:307,180:183]=value
            self.assertEqual(numbers.under_cap(self.frame,226,300),(107,108))
        for text in ('108/108','107/107','117/118','107/109','109/108'):
            self.read(text)
            self.frame[300:307,180:183]=210
            if text=='117/118':
                self.frame[294:299,173:183]=0
            self.assertIsNone(numbers.under_cap(self.frame,226,300),text)

    def test_right_edge_requires_whole_strong_pair(self):
        for x in (1060, 1227):
            for pair in ("60/60","60/80","80/60","6/60","100/110","80/90","90/92","60/65"):
                self.frame.fill(0)
                for col,char in zip(numbers._COLUMNS[-len(pair):],pair):
                    left=x-91+col
                    self.frame[294:307,left:left+10]=self.samples[10 if char=="/" else int(char)][:,:,None]
                self.assertEqual(numbers.realigned_cap(self.frame,x,300),60 if pair=="60/60" else None,pair)
                self.assertIsNone(numbers.realigned_cap(self.frame,x-1,300))

    def test_ambiguous_six_or_eight_is_not_a_target(self):
        from unittest.mock import patch
        scores = np.zeros((7, 11))
        scores[range(2,7), (6,0,10,8,0)] = [.93,.97,.93,.88,.96]
        scores[5,6] = .79
        with patch.object(numbers, '_scores', return_value=scores):
            self.assertIsNone(numbers.pair(self.frame,226,300))
            self.assertIsNone(numbers.under_cap(self.frame,226,300))
            self.assertIsNone(numbers.realigned_cap(self.frame,1227,300))


# Labels are listed in row-major order. None includes partial levels and
# the one empty cell at the end of the grail list.
def _expected():
    cases = {
        "top": [None, None, 25, 25, 30, None, 50, 65, 65, 70, 70, 70, 70] + [80]*4 + [90]*11,
        "scan0": [None]*21 + [20, 20, None, 25, 30, None, 30],
        "scan1": [90]*9 + [94, None, 120] + [None]*16,
        "scan3": [None]*28,
        "scan6": [None]*14 + [20, 20, None, 25, 30, None, 30] + [30]*7,
        "scan7": [20, 20, None, 25, 30, None] + [30]*9 + [35, None] + [40]*5 + [None] + [40]*5,
        "scan8": [30, 35, None] + [40]*5 + [None] + [40]*13 + [None] + [40]*4 + [50],
        "scan9": [60, 65, 70, 70, 70] + [80]*16,
        "scan11": [80]*21,
        "scan12": [80]*28,
        "scan13": [80]*18 + [90]*3,
        "glist": [100]*3 + [94]*2 + [90]*23,
        "last": [90]*16 + [94, 100, 100, 100, None],
        "bottom": [80]*18 + [90]*10,
    }
    cases.update(scan2=cases["scan1"], scan4=cases["scan3"],
                 scan5=cases["scan3"], scan10=cases["scan9"])
    return cases


class TestCapturedNumbers(unittest.TestCase):
    def test_captures(self):
        from care.vision import row_positions
        tested = 0
        for name, expected in _expected().items():
            path = SAMPLES / f"wg_{name}.png"
            if not path.is_file():
                continue
            src = cv.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv.IMREAD_COLOR)
            scaled = cv.resize(cv.resize(src, (1920, 1080)), (1600, 900))
            for mode, image in [("original", src), ("resized", scaled)]:
                with self.subTest(name=name, mode=mode):
                    actual = [numbers.pair(image, round(226.5 + 166.667 * c), y)
                              for y in row_positions(image) for c in range(7)]
                    self.assertEqual(actual, expected)
                    tested += len(actual)
        if not tested:
            self.skipTest("No local CN grid screenshots")


if __name__ == "__main__":
    unittest.main()
