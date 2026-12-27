"""Offline 120/NP5 recognition, cursor lifetime, overlap and no-input checks."""
from pathlib import Path
import sys
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start
entry = Start.prepare()
from Campaign import priority, mumu_scroll
from Launcher import support_finder as finder
from witchalice.device import to_design
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.vision.readers import Readers
import cv2 as cv
import numpy as np

class TestFinder(unittest.TestCase):
    def setUp(self):
        self.frame = np.zeros((1080, 1920, 3), np.uint8)
        self.gestures = []
        self.worker = SimpleNamespace(device=SimpleNamespace(swipe=lambda *a:self.gestures.append(a)))
        self.ctx = (object(), SimpleNamespace(templates={}, classify=lambda f: ("support.list", 1)),
                    SimpleNamespace(spec={"support": {}}))
        self.active = True
        self.tab = self.enterContext(patch.object(finder, "_tab", return_value="saber"))
        self.read = self.enterContext(patch.object(finder, "matches", return_value=[]))
        self.enterContext(patch.object(finder.support, "support_pictures", return_value={}))
        self.enterContext(patch.object(finder, "_identify", return_value="example"))
        self.enterContext(patch.object(finder.scroll, "settled", return_value=self.frame))
        self.shift = self.enterContext(patch.object(finder.scroll.Scroller,"shift",return_value=390))

    def step(self, cursor=None, account="a"):
        return finder._step(self.worker, self.frame, self.ctx, account, cursor, lambda:self.active, ROOT)

    def test_pause_or_other_screen(self):
        self.active = False
        self.assertEqual(self.step()["state"], "busy")
        self.active = True
        self.tab.return_value = None
        self.assertEqual(self.step()["state"], "screen")
        self.assertFalse(self.gestures)

    def test_cursor(self):
        key = self.step()["cursor"]
        self.assertEqual(self.step(key,"b")["state"], "changed")
        self.tab.return_value = "caster"
        self.assertEqual(self.step(key)["state"], "changed")
        self.tab.return_value = "saber"
        self.frame[:] = 128
        self.assertEqual(self.step(key)["state"], "changed")
        self.frame[:] = 0
        self.worker._era_find120.expires = 0
        self.assertEqual(self.step(key)["state"], "changed")
        self.assertFalse(self.gestures)

    def test_same_portrait_different_row(self):
        self.read.return_value = [dict(y=710)]
        a = self.step()
        self.assertEqual(a["state"], "found")
        self.assertFalse(self.gestures)
        self.read.return_value = [dict(y=320), dict(y=620)]
        b = self.step(a["cursor"])
        self.assertEqual(b["matches"], [dict(y=620, name="example")])
        self.assertEqual(self.step(a["cursor"])["state"], "changed")
        self.assertEqual(len(self.gestures), 1)

    def test_end_retry_and_overshoot(self):
        self.shift.return_value = 0
        a = self.step(self.step()["cursor"])
        self.assertEqual(a["state"], "more")
        b = self.step(a["cursor"])
        self.assertTrue(self.worker._era_find120.update)
        with patch.object(finder, "_update", return_value=("ok",self.frame)) as refresh:
            result = self.step(b["cursor"])
            self.assertEqual(result["refreshes"],1)
            self.assertEqual(result["state"],"more")
            self.worker._era_find120.update = True
            cool = self.step(result["cursor"])
            self.assertEqual(cool["state"],"cooldown")
            self.assertGreater(cool["waitMs"],0)
            self.worker._era_find120.next_update = 0
            self.assertEqual(self.step(cool["cursor"])["refreshes"],2)
            self.assertEqual(refresh.call_count,2)
        for distance in (None, 524, -10):
            self.shift.return_value = distance
            result = self.step(self.step()["cursor"])
            self.assertEqual(result["state"], "uncertain")
            self.assertIsNone(result["cursor"])

    def test_unlimited(self):
        key = self.step()["cursor"]
        for total in range(1,35):
            got = self.step(key)
            self.assertEqual(got["state"], "more")
            self.assertEqual(got["steps"],total)
            key = got["cursor"]
        self.assertEqual(len(self.gestures), 34)
        self.assertFalse(finder._heading(self.frame))

    def test_never_confirm_another_dialog(self):
        device = SimpleNamespace(tap=lambda x,y:self.gestures.append((x,y)),
                                 screenshot=lambda:self.frame)
        classifier = SimpleNamespace(templates=SimpleNamespace(present=lambda f,k:k!="dialog.close"))
        with patch.object(finder.support, "selected_tab",return_value="saber"), \
                patch.object(finder.time, "monotonic",side_effect=[0,1,5]):
            status,_=finder._update(device,(None,classifier,None),"saber",lambda:True)
        self.assertEqual(status, "uncertain")
        self.assertEqual(self.gestures,[(1392,192)])

    def test_exact_numbers(self):
        with patch.object(priority.support, "row_levels") as read:
            for level, np_level in [(100,5),(119,5),(120,4),(None,None),(120,None)]:
                read.return_value = {"level":level,"np":np_level}
                self.assertIsNone(priority.numbers(self.frame, 450, {"tap":(925,100)}, {}))
            read.return_value = {"level":120,"np":5}
            self.assertIsNotNone(priority.numbers(self.frame, 450, {"tap":(925,100)}, {}))

    def test_release_on_error(self):
        up = []
        def fail(*args):
            raise RuntimeError("interrupted")
        raw = SimpleNamespace(api=SimpleNamespace(touch_down=fail,touch_up=lambda *args: up.append(args)),
                              handle=1, display=2,_point=lambda x,y:(x,y))
        with self.assertRaises(RuntimeError):
            mumu_scroll.drag(SimpleNamespace(_to_device=lambda p:p),raw,420,finder.Cancel())
        self.assertEqual(up,[(1,2)])


class TestSamples(unittest.TestCase):
    @unittest.skipUnless(os.environ.get("FGO_CARE_FIXTURES"), "private local fixtures absent")
    def test_high_and_low_resolution(self):
        base = Path(os.environ["FGO_CARE_FIXTURES"])
        classifier, readers, layout = Classifier.load("CH"), Readers.load("CH"), Layout.load("CH")
        spec = readers.spec["support"]
        pics = priority.support.support_pictures(readers)
        for name in ("go_med_full", "go_med1", "go_med6", "go_med7"):
            file = base / (name + ".png")
            if not file.exists():
                self.skipTest("support fixtures absent")
            f = to_design(cv.imdecode(np.fromfile(file, dtype=np.uint8),cv.IMREAD_COLOR))
            tab = finder._tab(f,layout,classifier,spec)
            self.assertEqual(tab, "saber")
            rows = priority.matches(f,classifier.templates,spec,pics)
            self.assertTrue(any(finder._identify(f,row["y"],ROOT,tab)=="美杜莎(Saber)" for row in rows))

if __name__ == "__main__":
    unittest.main()
