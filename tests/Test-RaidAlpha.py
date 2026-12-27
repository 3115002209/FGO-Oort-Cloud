"""CH raid row recognition with generated system text only. No device or account."""
from functools import lru_cache
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import engine
engine.prepare(ROOT)
import cv2 as cv
import numpy as np
from Campaign import raid_alpha as ra
from Campaign.raid_closed import _render

# Explicit catalogue and display coordinates independent of the recognizer.
QUESTS = {
    4000806: "大蛇·冻土",
    4000812: "阔边帽·默示录",
    4000818: "马亚尔·永恒",
    4000824: "旋涡·剃刀",
    4000830: "麦哲伦·星路",
    4000836: "赛弗特·聚光灯下",
    4000842: "类星体·创世记",
    4000848: "Ｍ·光谱",
}
RIDER = 4000812
LAST = (936, 254, 1030, 288)


@lru_cache(maxsize=96)
def ink(char, width, height):
    g = _render(char)[0]
    x, y, w, h = cv.boundingRect(g)
    crop = g[y:y+h, x:x+w].astype(np.float32)
    return cv.resize(crop, (width, height), interpolation=cv.INTER_AREA) >= .38


def row(qid=RIDER, *, number="120", suffix="α", stars=3, title="追忆战"):
    f = np.zeros((1080, 1920, 3), np.uint8)
    f[239:450, 936:1846] = (20, 35, 183)

    def draw(char, x, y, w, h):
        f[y:y+h, x:x+w][ink(char, w, h)] = (245, 245, 250)

    x = 1172
    for char in QUESTS[qid]:
        if char == "·":
            draw(char, x+10, 282, 5, 5)
        else:
            draw(char, x, 272, 24, 25)
        x += 28
    x += 8
    for char in title:
        draw(char, x, 272, 24, 25)
        x += 28
    if suffix:
        draw(suffix, x+5, 281, 15, 14)
    for char, x in zip("推荐", (1699, 1724)):
        draw(char, x, 247, 23, 23)
    for char, x in zip("等级", (1669, 1691)):
        draw(char, x, 284, 16, 18)
    for char, x in zip(number, (1707, 1718, 1729)):
        draw(char, x, 280, 6 if char == "1" else 10, 23)
    for i in range(stars):
        draw("★", 1741+12*i, 284, 11, 16)
    return f


@unittest.skipUnless(sys.platform == "win32", "Windows system font")
class RaidAlpha(unittest.TestCase):
    def test_all_eight_names_and_other_pillars(self):
        for qid, name in QUESTS.items():
            with self.subTest(quest=name):
                frame = row(qid)
                before = frame.copy()
                recognized = [q for q in QUESTS if ra.matches(frame, list(LAST), q)]
                self.assertEqual(recognized, [qid])
                self.assertTrue(np.array_equal(frame, before))

    def test_difficulty_and_title_are_independent(self):
        for number, suffix in (("100", "γ"), ("110", "β"), ("100", "α"), ("110", "α"),
                               ("120", "γ"), ("120", "β"), ("120", "")):
            with self.subTest(number=number, suffix=suffix):
                self.assertFalse(ra.matches(row(number=number, suffix=suffix), LAST, RIDER))
        self.assertFalse(ra.matches(row(title="决断战"), LAST, RIDER))
        self.assertFalse(ra.matches(row(stars=2), LAST, RIDER))

    def test_incomplete_row(self):
        for x1, x2, y1, y2 in (
            (1170, 1198, 266, 304), (1254, 1282, 266, 304), (1374, 1402, 266, 304),
            (1458, 1486, 266, 304), (1696, 1749, 240, 274), (1667, 1707, 277, 307),
            (1707, 1715, 277, 307), (1715, 1729, 277, 307), (1729, 1740, 277, 307),
            (1740, 1752, 277, 307), (1752, 1764, 277, 307), (1764, 1776, 277, 307),
        ):
            with self.subTest(left=x1):
                frame = row()
                frame[y1:y2, x1:x2] = 0
                self.assertFalse(ra.matches(frame, LAST, RIDER))

    def test_never_combine_two_rows(self):
        # The last row has the right quest name but the wrong difficulty.
        frame = row(number="110")
        frame[520:731] = row(4000824)[239:450]
        self.assertFalse(ra.matches(frame, LAST, RIDER))
        self.assertFalse(ra.matches(frame, LAST, 4000824))
        # Even a complete correct row elsewhere cannot authorize the last row.
        frame[520:731] = row()[239:450]
        self.assertFalse(ra.matches(frame, LAST, RIDER))
        self.assertTrue(ra.matches(frame, (936, 535, 1030, 569), RIDER))

    def test_ambiguous_middle_digit(self):
        # Only the lowest of the three thresholds still sees this digit.
        frame = row()
        frame[277:307, 1715:1729] = np.minimum(frame[277:307, 1715:1729], 111)
        self.assertFalse(ra.matches(frame, LAST, RIDER))

    def test_invalid_inputs(self):
        frame = row()
        for bad in (None, frame[:650], frame[:, :, 0], frame.astype(np.float32)):
            self.assertFalse(ra.matches(bad, LAST, RIDER))
        for bad in (None, (), LAST[:2], (936, 535, 1030, 569), (936, 254, 1030, 980)):
            self.assertFalse(ra.matches(frame, bad, RIDER))
        for bad in (None, RIDER-1, RIDER+1, 4000752, str(RIDER)):
            self.assertFalse(ra.matches(frame, LAST, bad))


if __name__ == "__main__":
    unittest.main()
