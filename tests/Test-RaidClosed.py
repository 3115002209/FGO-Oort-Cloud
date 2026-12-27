"""Synthetic loading screens, local fonts and fake clocks only."""
import json
from pathlib import Path
import sys
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start
Start.prepare()
sys.path.insert(0, str(ROOT / "tests"))
from Preview import _team
from Campaign import raid_closed, recovery
from witchalice.files.team import parse
from witchalice.flows.quest import QuestLoop, TaskError
from witchalice.flows.support import SupportPick
from witchalice.layout import Layout
from witchalice.vision.readers import Readers
from witchalice.waiting import Cancel, Cancelled, FakeClock
import cv2 as cv
import numpy as np


def synthetic(title="关卡已关闭", label="退出"):
    image = np.full((1080, 1920, 3), (110, 60, 25), dtype=np.uint8)
    cv.rectangle(image, (768, 770), (1152, 860), (235,)*3, -1)
    for text, center, color in ((title, 528, 250), (label, 815, 5)):
        if not text:
            continue
        for i, ink in enumerate(raid_closed._render(text)):
            x, y, w, h = cv.boundingRect(ink)
            letter = cv.resize(ink[y:y+h, x:x+w], (48, 48), interpolation=cv.INTER_NEAREST)
            left = 960 + 56*i - len(text)*28 + 4
            image[center-24:center+24, left:left+48][letter > 0] = color
    return image


def new_loop(*screens, server="CH", pillar=True, war=407, quest=4000836):
    target = {"war":war, "id":quest, "name":"Synthetic", "ap":40}
    data = dict(_team(), server=server)
    if quest is not None:
        data["quest"] = target
    team = parse(data)
    device = NS(screenshot=Mock(side_effect=screens))
    classifier = NS(classify=Mock(return_value=("loading", 1.0)),
                    templates=NS(present=lambda *_:False))
    loop = QuestLoop(device, Layout.load("CH"), classifier, Readers.load("CH"), team, Cancel(),
                     clock=FakeClock(0), pillar=pillar, support=SupportPick(team.support.servant,
                                                                          servant=("mock",)))
    loop.starting = True
    return loop


class Closed(unittest.TestCase):
    def test_report(self):
        self.assertIn("关卡已关闭",recovery._CODE["quest.closed"])
        for lang in ("zh-Hans", "zh-Hant", "en"):
            file = ROOT / "_internal" / "ui" / "i18n" / (lang+".json")
            self.assertTrue(json.loads(file.read_text(encoding="utf8"))["task.error.quest.closed"])

    def test_outside_raid(self):
        for options in (dict(server="JP"), dict(pillar=False), dict(war=1),
                        dict(quest=4000755), dict(quest=4000999)):
            with self.subTest(options=options), patch.object(raid_closed, "check") as check:
                loop = new_loop(**options)
                loop._handle("loading", None, False, False)
                check.assert_not_called()
                loop.device.screenshot.assert_not_called()

    @unittest.skipUnless(sys.platform=="win32", "Windows font renderer")
    def test_message_and_button(self):
        screen = synthetic()
        self.assertTrue(raid_closed.matches(screen))
        for size in ((960,540), (1280,720), (1600,900)):
            self.assertTrue(raid_closed.matches(cv.resize(screen, size)))
        for wrong in (synthetic("关卡已开放"), synthetic("关卡未关闭"), synthetic(""),
                      synthetic(label="确认"), synthetic(label=""), np.zeros_like(screen), None):
            self.assertFalse(raid_closed.matches(wrong))
        with patch.object(raid_closed, "_font", return_value=None):
            self.assertFalse(raid_closed.matches(screen))

    @unittest.skipUnless(sys.platform=="win32", "Windows font renderer")
    def test_stops_on_two_independent_reads(self):
        for quest in (4000801, 4000848, None):
            with self.subTest(quest=quest):
                loop = new_loop(synthetic(), synthetic(), quest=quest)
                with self.assertRaises(TaskError) as error:
                    loop.run()
                self.assertEqual(error.exception.code, "quest.closed")
                self.assertIn("关卡已关闭", error.exception.detail)
                self.assertEqual(loop.device.screenshot.call_count, 2)
                self.assertEqual(loop.result.runs, 0)
                self.assertLess(loop.clock.now(), 1)

    @unittest.skipUnless(sys.platform=="win32", "Windows font renderer")
    def test_disagreement_and_cancellation(self):
        first = synthetic()
        for second in (first, first.view(), np.zeros_like(first), synthetic(label="取消")):
            loop = new_loop(second)
            self.assertIsNone(loop._handle("loading", first, False, False))
            loop.device.screenshot.assert_called_once()
        loop = new_loop(first.copy())
        loop.classifier.classify.return_value = ("support.list", 1.0)
        self.assertIsNone(loop._handle("loading", first, False, False))
        loop = new_loop()
        loop.cancel.set()
        with self.assertRaises(Cancelled):
            loop._handle("loading", first, False, False)
        loop.device.screenshot.assert_not_called()


if __name__=="__main__":
    unittest.main(verbosity=2)
