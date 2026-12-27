"""Offline checks for the CH expired support alert. System fonts only."""
from pathlib import Path
import sys
import unittest
from types import SimpleNamespace as NS
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine
engine.prepare()
import cv2 as cv
import numpy as np
from Campaign import raid_closed, raid_support_gone as gone


def synthetic(title="该支援角色不存在", label="退出", *, period=True):
    image = np.full((1080, 1920, 3), (120, 78, 38), dtype=np.uint8)
    cv.rectangle(image, (768, 792), (1152, 884), (236,)*3, -1)
    for text, y, color in ((title, 512, 250), (label, 838, 8)):
        if not text:
            continue
        cells = len(text) + int(y == 512 and period)
        for i, ink in enumerate(raid_closed._render(text)):
            x, top, w, h = cv.boundingRect(ink)
            glyph = cv.resize(ink[top:top+h, x:x+w], (48, 48), interpolation=cv.INTER_NEAREST)
            left = 960 + 56*i - cells*28 + 4
            image[y-24:y+24, left:left+48][glyph > 0] = color
    if period:
        cv.circle(image, (960 + (len(title)-1)*28 + 12, 528), 7, (250,)*3, 2)
    return image


@unittest.skipUnless(sys.platform == "win32", "Windows system Chinese font renderer")
class SupportGone(unittest.TestCase):
    def test_geometry_and_exclusivity(self):
        image = synthetic()
        for w, h in ((960, 540), (1280, 720), (1600, 900), (1920, 1080)):
            with self.subTest(size=(w, h)):
                screen = cv.resize(image, (w, h))
                original = screen.copy()
                self.assertTrue(gone.matches(screen))
                self.assertFalse(raid_closed.matches(screen))
                x, y = gone.exit_point(screen)
                self.assertLessEqual(abs(x - w/2), 1)
                self.assertLessEqual(abs(y - 838*h/1080), 1)
                self.assertTrue(np.array_equal(screen, original))

    def test_recovery_exits_only_verified_stale_selection_once(self):
        from Campaign.recovery import _expired_guest, _Session
        from witchalice.flows.quest import TaskError
        from witchalice.flows.navigate import QuestTarget
        from witchalice.waiting import FakeClock, Cancel
        quest = NS(id=4000812, war=407)
        image = synthetic()
        q = NS(device=Mock(), quest=quest, team=NS(server="CH", quest=quest),
               bond_full=set(), to_feed=[], to_swap=[], ended_early=False, _rotation_verified=True,
               support_listed=True, party_checked=True, search="old", classifier=Mock(),
               cancel=Cancel(), clock=FakeClock(0), log=Mock())
        q.classifier.classify.return_value = ("loading", 1)
        s = _Session(q, NS(), type("Fake", (), {}))
        s.check = Mock()
        check = lambda frame: _expired_guest(s, "loading", frame)
        sealed = synthetic("关卡已关闭", period=False)
        self.assertFalse(check(sealed))
        for other in (image, image.view(), sealed, synthetic(label="确认")):
            q.device.screenshot.return_value = other
            self.assertTrue(check(image))
        q.device.tap.assert_not_called()
        q.device.screenshot.return_value = image.copy()
        q.quest = None
        with self.assertRaises(TaskError):
            check(image)
        q.device.tap.assert_not_called()
        q.quest = QuestTarget("Synthetic", raid=True)
        for attempt in range(1, 4):
            self.assertTrue(check(image))
            self.assertTrue(check(image))
            self.assertEqual(q.device.tap.call_count, attempt)
            self.assertFalse(q.support_listed or q.party_checked or q._rotation_verified)
            self.assertIsNone(q.search)
            self.assertFalse(_expired_guest(s, "support.list", None))
        with self.assertRaises(TaskError):
            check(image)
        self.assertEqual(q.device.tap.call_count, 3)
        _expired_guest(s, "battle.command", None)
        self.assertEqual(s.guest_exits, 0)

    def test_game_closed_must_not_trigger_support_exit(self):
        closed = synthetic("关卡已关闭", period=False)
        self.assertTrue(raid_closed.matches(closed))
        self.assertFalse(gone.matches(closed))
        self.assertIsNone(gone.exit_point(closed))

    def test_exact_text_and_label(self):
        for title in ("该支援角色已存在", "该支援角色不存在了", "该支援角色不在", "该支援角色不存有",
                      "该支援角色不可用", "该支援角色不可选", "该支援角色不存左", "该支援角色不存在！", ""):
            with self.subTest(title=title):
                self.assertIsNone(gone.exit_point(synthetic(title)))
        for button in ("确定", "取消", "关闭", "进入", "退出战斗", ""):
            with self.subTest(button=button):
                self.assertFalse(gone.matches(synthetic(label=button)))
        self.assertFalse(gone.matches(synthetic(period=False)))
        solid = synthetic()
        cv.circle(solid, (1168, 528), 7, (250,)*3, -1)
        self.assertFalse(gone.matches(solid))

    def test_clipping_extra_button_and_font_failure(self):
        multiple = synthetic()
        cv.rectangle(multiple, (384, 792), (700, 884), (230,)*3, -1)
        covered = synthetic()
        covered[470:541, 771:813] = 0
        no_button = synthetic()
        no_button[740:] = 0
        multiline = synthetic()
        multiline[330:396] = multiline[479:545]
        for wrong in (multiple, covered, no_button, multiline, None, np.zeros((1080, 1920), np.uint8),
                      np.zeros((1080, 1920, 4), np.uint8), synthetic().astype(np.float32),
                      synthetic()[:720], cv.resize(synthetic(), (480, 270))):
            self.assertIsNone(gone.exit_point(wrong))
        with patch.object(gone, "_font", return_value=None):
            self.assertFalse(gone.matches(synthetic()))


if __name__ == "__main__":
    unittest.main(verbosity=2)
