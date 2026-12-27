"""CH raid map checks on generated geometry. No emulator or saved player images."""
from pathlib import Path
from types import SimpleNamespace as NS
import sys
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start
Start.prepare()
import cv2 as cv
import numpy as np
from Launcher import raid_map as m, support_finder
from witchalice_app.api_error import ApiError


def rows(*values):
    return tuple(("decision" if v is None else "raid" if v else "cleared", v or 0) for v in values)


class Routing(unittest.TestCase):
    def test_ascending_and_little_changes(self):
        a = rows(0, 10000, 0, 4000, 0, 0, 0, 50000)
        b = rows(0, 9999, 0, 3998, 0, 0, 0, 49980)
        ranked = m.rank(a, b)
        self.assertEqual((ranked["state"], ranked["tier"], ranked["action"]), ("ok", 5, "raid"))
        self.assertEqual([r["quest"] for r in ranked["ranked"]], [4000824, 4000812, 4000848])
        self.assertEqual([r["remaining"] for r in ranked["ranked"]], [3998, 9999, 49980])
        self.assertEqual(ranked["cleared"], list("狂术弓剑枪"))

    def test_pending_decisions_are_not_repeat_quests(self):
        a = rows(0, 12000, 0, None, 0, None, 0, 9000)
        x = m.rank(a, a)
        self.assertEqual((x["action"], x["tier"]), ("decision", 4))
        self.assertEqual(x["decisions"], [dict(quest=4000754, cls="杀"), dict(quest=4000756, cls="剑")])
        self.assertTrue(all(r["remaining"] > 0 for r in x["ranked"]))

    def test_tie_and_end(self):
        a = rows(0, 9, 0, 9, 0, 0, 0, 10)
        self.assertEqual(m.rank(a, a)["action"], "tied")
        a = rows(*([0]*8))
        self.assertEqual((m.rank(a, a)["action"], m.rank(a, a)["tier"]), ("finished", 7))

    def test_movement_and_invalid_counters(self):
        a = rows(0, 1001, 0, 1000, 0, 0, 0, 9999)
        for i, v in [(1, 999), (3, None), (3, 0), (3, 1001), (3, 500)]:
            b = list(a)
            b[i] = rows(v)[0]
            self.assertEqual(m.rank(a, b), {"state": "unstable"})
        for bad in (a[:-1], (("raid", 0),) + a[1:], (("invalid", 0),) + a[1:]):
            self.assertEqual(m.rank(a, bad), {"state": "uncertain"})


class Panel(unittest.TestCase):
    def test_return_header_rejected_even_with_similar_ink_count(self):
        panel = np.zeros((680, 316, 3), np.uint8)
        panel[18:100, 30:256] = 255
        panel[45:80, 45:58] = 0
        panel[45:80, 127:150] = 0
        panel[45:80, 166:171] = 0
        self.assertTrue(m._header(panel))
        cv.rectangle(panel, (171, 48), (193, 75), (0, 0, 0), 2)
        self.assertLess(np.count_nonzero(panel[43:84, 126:204, 1] < 105), 1350)
        self.assertFalse(m._header(panel))

    def test_fourth_row_yellow_decision_with_zero(self):
        panel = np.full((680, 316, 3), 15, np.uint8)
        y = m._ROWS[3]
        yellow = (90, 210, 235)
        panel[y-39:y-20, 79:159] = yellow
        for x in (8, 30, 52):
            panel[y-7:y+9, x:x+10] = yellow
        panel[y-11:y+12, 77:116] = yellow
        strip = panel[y-14:y+16, 117:248]
        cv.ellipse(strip, (10, 14), (5, 10), 0, 0, 360, yellow, 2)
        strip[10:20, 17] = (30, 70, 123)
        self.assertEqual(m._state(panel, y, 3), "decision")
        self.assertEqual(m._number(strip, "decision", None), 0)
        with self.assertRaises(m.Unreadable):
            m._number(strip, "cleared", None)

    def test_raid_title_green_corner_does_not_extend_the_text(self):
        panel = np.full((680, 316, 3), 15, np.uint8)
        y = m._ROWS[7]
        red, green = (60, 160, 240), (70, 190, 80)
        for x in (8, 30, 52):
            panel[y-7:y+9, x:x+10] = red
        panel[y-11:y+12, 77:116] = red
        panel[y-39:y-20, 98:169] = red
        self.assertEqual(m._state(panel, y, 7), "raid")
        panel[y-20:y-17, 257] = green
        self.assertEqual(m._state(panel, y, 7), "raid")
        for x, height, color in ((257, 3, red), (257, 4, green), (220, 3, green)):
            frame = panel.copy()
            frame[y-17-height:y-17, x] = color
            with self.assertRaises(m.Unreadable):
                m._state(frame, y, 7)


class Number(unittest.TestCase):
    def setUp(self):
        self.strip = np.full((30,131,3), 15, np.uint8)
        self.ocr = Mock()
        self.ocr.read.return_value = ("111", .99)
        for x in (4, 14, 24):
            self.strip[5:25,x:x+5] = (123, 200, 245)
        self.strip[9:18,29] = (20,25,150)

    def test_partitions_and_consensus(self):
        with patch.object(m, "_digit", return_value="1"):
            self.assertEqual(m._number(self.strip, "raid", self.ocr), 111)
            self.ocr.read.side_effect = [(s,1) for s in ("11","111","11","111","111","111","111","11")]
            self.assertEqual(m._number(self.strip, "raid", self.ocr), 111)
            self.ocr.read.side_effect = [(s,1) for s in ("711","111","11","111")]
            with self.assertRaises(m.Unreadable):
                m._number(self.strip, "raid", self.ocr)
            self.ocr.read.side_effect = [(s,1) for s in ("71","111","71","111","111","111","111","111")]
            with self.assertRaises(m.Unreadable):
                m._number(self.strip, "raid", self.ocr)
            self.assertEqual(len(list(self.ocr.read.side_effect)),4)

    def test_leading_digit_margin_does_not_relax_consensus(self):
        shifted = np.roll(self.strip, 2, axis=1)
        # The simulated reader mistakes 7 for 1 when the border is too wide.
        self.ocr.read.side_effect = lambda view: ("711" if view.shape[1] <= 42 else "111", 1)
        with patch.object(m, "_digit", side_effect="711"):
            self.assertEqual(m._number(shifted, "raid", self.ocr), 711)
        self.assertEqual([c.args[0].shape[1] for c in self.ocr.read.call_args_list], [32, 32, 42, 42])
        self.ocr.read.side_effect = [(s, 1) for s in ("711", "711", "111", "111")]
        with patch.object(m, "_digit", side_effect="711"), self.assertRaises(m.Unreadable):
            m._number(shifted, "raid", self.ocr)

    def test_obscured_or_shorter_suffix(self):
        with patch.object(m, "_digit", return_value="1"):
            for start in (20, 29, 68):
                frame = self.strip.copy()
                frame[:,start:] = 0
                with self.assertRaises(m.Unreadable):
                    m._number(frame,"raid",self.ocr)

    def test_zero_requires_a_complete_closed_hole(self):
        self.strip[:] = 15
        cv.ellipse(self.strip, (10,14), (5,9), 0, 0, 360, (250,200,163), 2)
        m._zero(self.strip, 4, 4, 13, 21)
        self.strip[12:16,10:] = 0
        with self.assertRaises(m.Unreadable):
            m._zero(self.strip, 4, 4, 13, 21)

    def test_reject_wrong_frame_and_non_image(self):
        for frame in (None, self.strip, np.zeros((680,316,3), np.uint8)):
            with self.assertRaises(m.Unreadable):
                m.read_panel(frame, self.ocr)


class ReadOnly(unittest.TestCase):
    def setUp(self):
        self.a = np.zeros((1080,1920,3), np.uint8)
        self.b = self.a.copy()
        self.live = dict(status="connected")
        self.worker = NS(_route=None, _task=None, _watched=None, _preparing=False,
                         device=NS(screenshot=Mock(return_value=self.b), tap=Mock(), swipe=Mock()))
        self.cls = NS(classify=lambda f: ("quest.list",), templates=NS(present=lambda *a:False))
        self.app = NS(accounts=NS(active_id="test", get=lambda _: {"server":"CH"}),
                      store=NS(device=lambda _: self.live), _known=lambda _: self.live,
                      _worker=lambda _: self.worker, workers={"unit":self.worker},
                      _resources_for=lambda _: (None, self.cls, NS(ocr=Mock())), look=self.look)
        self.enterContext(patch.object(m, "_header", return_value=True))
        self.sleep = self.enterContext(patch.object(m.time, "sleep"))
        self.panel = self.enterContext(patch.object(m, "read_panel", return_value=rows(1,0,0,0,0,0,0,0)))

    def look(self, ident, read, keep):
        self.assertTrue(keep)
        return read(self.a)

    def call(self):
        return support_finder.raid_map(self.app, {"id":"unit"}, ROOT)

    def tearDown(self):
        self.worker.device.tap.assert_not_called()
        self.worker.device.swipe.assert_not_called()

    def test_two_independent_frames(self):
        self.assertEqual(self.call()["action"], "raid")
        self.assertEqual(self.panel.call_count, 2)
        self.worker.device.screenshot.assert_called_once()
        self.sleep.assert_called_once_with(.5)

    def test_unknown_overlay_only_yields_confirmed_decisions(self):
        self.cls.classify = lambda _: ("unknown",)
        self.assertEqual(self.call(), {"state": "wrongScreen"})
        pending = rows(0, 2500, 0, None, 0, 0, 0, 9900)
        self.panel.return_value = pending
        result = self.call()
        self.assertEqual((result["action"], result["tier"]), ("decision", 5))
        self.assertEqual(result["decisions"], [dict(quest=4000754, cls="杀")])
        self.panel.side_effect = [pending, rows(0, 2500, 0, 0, 0, 0, 0, 9900)]
        self.assertEqual(self.call(), {"state": "unstable"})
        self.cls.templates.present = lambda _, k: k == "dialog.mark"
        self.assertEqual(self.call(), {"state": "wrongScreen"})

    def test_unknown_second_frame_cannot_recommend_a_raid(self):
        self.cls.classify = Mock(side_effect=[("quest.map",), ("unknown",)])
        self.assertEqual(self.call(), {"state": "wrongScreen"})

    def test_unfolding_requires_two_more_frames(self):
        seen = rows(0, 5000, 0, 1000, 0, 0, 0, 8000)
        self.panel.side_effect = [m.Unreadable(), seen, seen]
        self.worker.device.screenshot.side_effect = [self.b, self.b.copy()]
        self.assertEqual(self.call()["ranked"][0]["cls"], "杀")
        self.assertEqual(self.worker.device.screenshot.call_count, 2)

    def test_no_retry_on_change_or_second_failure(self):
        self.panel.side_effect = [rows(0,8,0,5,0,0,0,12), rows(0,8,0,None,0,0,0,12)]
        self.assertEqual(self.call(), {"state": "unstable"})
        self.panel.side_effect = [rows(0,8,0,5,0,0,0,12), m.Unreadable()]
        self.assertEqual(self.call(), {"state": "uncertain"})
        self.assertEqual(self.worker.device.screenshot.call_count, 2)

    def test_bounded_retry_and_reader_error(self):
        self.panel.side_effect = m.Unreadable()
        self.assertEqual(self.call(), {"state": "uncertain"})
        self.worker.device.screenshot.assert_called_once()
        self.panel.side_effect = RuntimeError("reader unavailable")
        self.assertEqual(self.call(), {"state": "uncertain"})
        self.assertEqual(self.worker.device.screenshot.call_count, 2)

    def test_no_stale_frame_or_wrong_screen(self):
        self.worker.device.screenshot.return_value = self.a.view()
        self.assertEqual(self.call(), {"state":"unstable"})
        self.cls.classify = lambda _: ("party",)
        self.assertEqual(self.call(), {"state":"wrongScreen"})
        self.panel.assert_not_called()

    def test_account_change_and_busy(self):
        self.live["busy"] = True
        self.assertEqual(self.call(), {"state":"busy"})
        self.live["busy"] = False
        self.sleep.side_effect = lambda _: setattr(self.app.accounts, "active_id", "different")
        self.assertEqual(self.call(), {"state":"changed"})
        self.worker.device.screenshot.assert_not_called()
        self.panel.assert_not_called()

    def test_jp_or_unexpected_args(self):
        self.app.accounts.get = lambda _: {"server":"JP"}
        self.assertEqual(self.call(), {"state":"server"})
        for args in (None, {"id":5}, {"id":"unit", "tap":True}):
            with self.assertRaises(ApiError):
                support_finder.raid_map(self.app, args, ROOT)


if __name__ == "__main__":
    unittest.main()
