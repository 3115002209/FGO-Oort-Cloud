"""One support list screenshot, no in-game actions or identifying data."""
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import patch
import os
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start
entry = Start.prepare()
from Launcher import support_finder as finder
from witchalice.device import to_design
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.vision.readers import Readers
from witchalice_app.api_error import ApiError
import cv2 as cv
import numpy as np


class Screen(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.resources = Layout.load("CH"), Classifier.load("CH"), Readers.load("CH")

    def setUp(self):
        self.reads = 0
        self.gestures = []
        self.live = dict(status="connected")
        self.cursor = object()
        self.frame = np.zeros((1080, 1920, 3), np.uint8)
        self.device = NS(tap=lambda *a: self.gestures.append(a), swipe=lambda *a: self.gestures.append(a))
        self.worker = NS(device=self.device, _task=None, _route=None, _watched=None,
                         _preparing=False, _era_find120=self.cursor)
        self.account = {"server": "CH"}
        self.args = {"id": "test"}
        self.app = NS(_known=lambda _: self.live, _worker=lambda _: self.worker,
                      store=NS(device=lambda _: self.live), workers={"test": self.worker},
                      _resources_for=lambda _: self.resources, look=self.look,
                      accounts=NS(active_id="local", get=lambda _: self.account))

    def tearDown(self):
        self.assertIs(self.worker._era_find120, self.cursor)
        self.assertFalse(self.gestures)

    def look(self, ident, read, keep=False):
        self.assertEqual(ident, "test")
        self.assertTrue(keep)
        self.reads += 1
        return read(self.frame)

    def read(self):
        return finder.page(self.app, self.args, ROOT)

    def test_strict_args(self):
        for args in (None, {}, {"id":" "}, {"id":1}, {"id":"test", "cursor":"legacy"},
                     {"id":"test", "account":"private"}, {"id":"test","repeat":3}):
            with self.assertRaises(ApiError):
                finder.page(self.app, args, ROOT)
        self.assertEqual(self.reads, 0)

    def test_refuses_busy_before_look(self):
        for attr in ("_task", "_preparing", "_route", "_watched"):
            with patch.object(self.worker, attr, True):
                self.assertEqual(self.read(), {"state":"busy","rows":[]})
        for fields in ({"busy":True}, {"route":{"active":True}}, {"status":"connecting"},
                       *({"task":{"status":s}} for s in ("preparing","running","stopping"))):
            with patch.dict(self.live, fields):
                self.assertEqual(self.read()["state"], "busy")
        with patch.dict(self.account, server="JP"):
            self.assertEqual(self.read()["state"], "server")
        with patch.dict(self.app.workers, test=object()):
            self.assertEqual(self.read()["state"], "busy")
        with patch.object(self.worker, "device", None):
            self.assertEqual(self.read()["state"], "busy")
        self.assertEqual(self.reads, 0)

    def test_becomes_busy_while_loading_readers(self):
        def start(_):
            self.live["task"] = {"status":"running"}
            return self.resources
        self.app._resources_for = start
        self.assertEqual(self.read()["state"], "busy")
        self.assertEqual(self.reads, 0)

    def test_one_frame_and_no_recursion(self):
        def nested(*args, **kwargs):
            self.assertEqual(self.read()["state"], "busy")
            return self.look(*args, **kwargs)
        self.app.look = nested
        self.assertEqual(self.read(), {"state":"screen","rows":[]})
        self.assertEqual(self.reads, 1)

    def test_drop_late_reply(self):
        def swap(*_a, **_kw):
            self.app.accounts.active_id = "changed"
            return {"state":"ok","rows":[{"name":"discarded"}]}
        self.app.look = swap
        self.assertEqual(self.read(), {"state":"changed","rows":[]})

    def test_changed_while_identifying(self):
        with patch.object(finder, "_visible_page", side_effect=ValueError("raw details")):
            self.assertEqual(self.read(), {"state":"uncertain","rows":[]})
        self.assertEqual(self.reads, 1)

    def test_only_combat_crops_are_read(self):
        self.frame[:] = 123
        spec = self.resources[2].spec["support"]
        # Upper-right is the player name and text area. It must be blank in
        # both the native OCR and sharpening passes, and absent from results.
        def check(strip, *args):
            self.assertFalse(np.any(strip[:160,620:1200]))
            return dict(np=6, level=121, skills=[11, 10, -1], player="secret", friendCode="secret")
        with patch.object(finder.support, "row_levels", side_effect=check), \
             patch.object(finder.support, "is_grand", return_value=False), \
             patch.object(finder, "_identify", return_value=""):
            got = finder._visible_row(self.frame, 445, spec, {"grandLabel":None}, "extra", {}, ROOT)
        self.assertEqual(got, dict(name="", cls=None, np=None, level=None, grand=False,
                                   skills=[None, 10, None], partial=False))

    @unittest.skipUnless(os.getenv("FGO_CARE_FIXTURES"), "local game replays not available")
    def test_replays(self):
        base = Path(os.environ["FGO_CARE_FIXTURES"])
        def replay(name):
            self.frame = to_design(cv.imdecode(np.fromfile(base/(name+".png"), dtype=np.uint8), cv.IMREAD_COLOR))
            before = self.reads
            got = self.read()
            self.assertEqual(self.reads, before + 1)
            self.assertEqual(set(got), {"state","rows"})
            for row in got["rows"]:
                self.assertEqual(set(row), {"name","cls","level","np","skills","grand","partial"})
            return got
        for name in ("go_med6", "go_med_full", "go_med_top", "go_medcont3", "go_med2"):
            if not (base/(name+".png")).exists():
                self.skipTest("local fixture incomplete")
        short = replay("go_med6")
        self.assertEqual(short["state"], "ok")
        self.assertEqual(short["rows"], [
            dict(name="尼禄·克劳狄乌斯〔新娘〕", cls="saber", level=90, np=1, grand=False,
                 skills=[10,10,10], partial=False),
            dict(name="美杜莎(Saber)", cls="saber", level=120, np=5, grand=True,
                 skills=[10,10,10], partial=False)])
        full = replay("go_med_full")["rows"]
        self.assertEqual(full[:2], short["rows"])
        self.assertEqual(full[2]["level"], 110)
        self.assertTrue(full[2]["partial"])
        self.assertIsNone(full[2]["np"])
        top = replay("go_med_top")["rows"]
        self.assertEqual(top[-1]["name"], "美杜莎(Saber)")
        self.assertTrue(top[-1]["partial"])
        self.assertIsNone(top[-1]["np"])
        self.assertEqual(top[-1]["skills"], [None]*3)
        self.assertEqual(replay("go_medcont3")["rows"][-1]["np"], 2)
        self.assertEqual(replay("go_med2"), {"state":"screen","rows":[]})


if __name__ == "__main__":
    unittest.main()
