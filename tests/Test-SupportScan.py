"""Synthetic scrolling list. No accounts, emulator, network or game images."""
from pathlib import Path
import sys
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start
entry = Start.prepare()
from Launcher import support_finder as finder
from witchalice.vision.readers import Readers
from witchalice.waiting import FakeClock
import numpy as np


class Scan(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.texture = np.random.default_rng(13).integers(0, 256, (7300, 490, 3), dtype=np.uint8)
        cls.readers = Readers.load("CH")

    def setUp(self):
        self.y, self.end, self.moves = 0, 5777, []
        self.tab, self.dialog, self.rail = "rider", False, True
        self.overshoot = self.frozen = False
        self.live = dict(status="connected")
        self.device = NS(screenshot=self.frame)
        self.worker = NS(device=self.device, _task=None, _route=None, _watched=None,
                         _preparing=False, _era_find120=object())
        self.other = self.worker._era_find120
        classifier = NS(templates=NS(present=lambda f, name: self.dialog),
                        classify=lambda _: ("support.list", 1))
        self.resources = (object(), classifier, self.readers)
        self.app = NS(_known=lambda _: self.live, _worker=lambda _: self.worker,
                      store=NS(device=lambda _: self.live), workers={"test": self.worker},
                      _resources_for=lambda _: self.resources, look=self.look,
                      accounts=NS(active_id="a", get=lambda _: {"server":"CH"}))
        self.enterContext(patch.object(finder, "_tab", side_effect=lambda *_: self.tab))
        self.enterContext(patch.object(finder.support, "rows", side_effect=self.anchors))
        self.enterContext(patch.object(finder.list_edge, "_anchors", side_effect=self.anchors))
        self.enterContext(patch.object(finder, "_classes", return_value={}))
        self.enterContext(patch.object(finder, "_identify", return_value="synthetic"))
        self.enterContext(patch.object(finder.support, "is_grand", return_value=False))
        self.enterContext(patch.object(finder.support, "support_pictures", return_value={"grandLabel":None}))
        self.ocr = self.enterContext(patch.object(finder.support, "row_levels",
            return_value=dict(level=120, np=5, skills=[10]*3, friend="private", code=123)))
        self.enterContext(patch.object(finder, "Clock", side_effect=lambda: FakeClock(0)))
        self.raw = self.enterContext(patch.object(finder.mumu_scroll, "driver", return_value=object()))
        self.enterContext(patch.object(finder.mumu_scroll, "drag", side_effect=self.drag))

    def tearDown(self):
        self.assertIs(self.worker._era_find120, self.other)
        self.assertFalse(finder._page_pending)

    def frame(self):
        frame = np.full((1080, 1920, 3), (70, 58, 40), dtype=np.uint8)
        frame[:, 80:570] = self.texture[self.y:self.y+1080]
        frame[0, 0, :2] = divmod(self.y, 256)
        if self.rail:
            y = 263 + round(self.y * 698/self.end)
            frame[y:y+99, 1867:1897] = (244, 236, 231)
            frame[y:y+99, 1862:1867] = (112, 160, 206)
            frame[y:y+99, 1897:1903] = (100, 189, 221)
        return frame

    def anchors(self, frame, *_):
        at = int(frame[0, 0, 0])*256 + int(frame[0, 0, 1])
        return [y-at for y in range(316, 6617, 300) if 250 <= y-at <= 1010]

    def look(self, ident, read, keep):
        self.assertTrue(keep)
        return read(self.frame())

    def drag(self, device, raw, pixels, cancel):
        self.assertIs(device, self.device)
        self.moves.append(pixels)
        if not self.frozen:
            self.y = min(self.end, self.y + (620 if self.overshoot else 2*round(pixels/2)))

    def scan(self, key=None):
        return finder.scan_page(self.app, {"id":"test", **({"cursor":key} if key else {})}, ROOT)

    def finish(self):
        result = self.scan()
        rows = list(result["rows"])
        self.assertEqual(result["steps"], 0)
        self.assertFalse(self.moves)
        for step in range(1, 40):
            if result["state"] != "more":
                break
            self.assertEqual(result["coverage"], "checking")
            result = self.scan(result["cursor"])
            self.assertEqual(len(self.moves), step)
            self.assertEqual(result["steps"], step)
            rows.extend(result["rows"])
        self.assertIsNone(result["cursor"])
        return result, rows

    def test_short_footer_and_no_identity_deduplication(self):
        result, rows = self.finish()
        self.assertEqual(result["state"], "done", (self.y, self.moves, result))
        self.assertEqual(result["coverage"], "continuous")
        self.assertTrue(result["top"] and result["bottom"])
        self.assertEqual(len(rows), 22)
        self.assertEqual(rows, [dict(name="synthetic", cls="rider", level=120, np=5, skills=[10]*3,
                                    grand=False, partial=False)]*22)
        self.assertEqual(self.ocr.call_count, len(rows))
        self.assertLess(min(self.moves), 420)

    def test_fallback_to_measured_rail_when_native_loses_motion(self):
        self.end = 5906
        self.tab = "berserker"
        with patch.object(finder.scroll, "list_shift", return_value=None):
            result, rows = self.finish()
        self.assertEqual(result["state"], "done", (self.y, self.moves, result))
        self.assertEqual(len(rows), 22)
        self.assertEqual(rows[-1]["cls"], "berserker")

    def test_long_list_needs_unique_overlap_and_consistent_anchors(self):
        self.end = 16200
        a = self.frame()
        self.y = 420
        b = self.frame()
        marks = finder.list_edge._thumb(a), finder.list_edge._thumb(b)
        self.assertIsNone(finder.list_edge.displacement(a, b))
        with patch.object(finder.scroll, "list_shift", return_value=None):
            self.assertEqual(finder._distance(a, b, (316,616), (496,796), *marks), 420)
            self.assertIsNone(finder._distance(a, b, (316,616), (502,802), *marks))
            self.assertIsNone(finder._distance(a, a.view(), (316,616), (316,616), *marks))
            a[406:566, 86:537] = b[286:446, 86:537]
            self.assertIsNone(finder._distance(a, b, (316,616), (496,796), *marks))

    def test_legacy_finder_reuses_rail_fallback_without_scanner_state(self):
        self.worker._era_scan = sentinel = object()
        def step(cursor=None):
            return finder._step(self.worker, self.frame(), self.resources, "a", cursor, lambda:True, ROOT)
        with patch.object(finder, "matches", return_value=[]), \
                patch.object(finder.scroll.Scroller, "shift", return_value=None), \
                patch.object(finder.scroll, "list_shift", return_value=None):
            result = step(step()["cursor"])
        self.assertEqual((result["state"],result["steps"],result["refreshes"]), ("more",1,0))
        self.assertIs(self.worker._era_scan, sentinel)
        self.assertEqual(self.moves, [420])
        self.worker._era_find120 = self.other

    def test_no_false_complete_from_middle_or_missing_thumb(self):
        self.y = self.end-320
        result, rows = self.finish()
        self.assertEqual(result["state"], "uncertain")
        self.assertTrue(result["bottom"])
        self.assertFalse(result["top"])
        self.assertTrue(rows)
        self.rail = False
        self.moves.clear()
        self.y = self.end
        result, rows = self.finish()
        self.assertEqual(result["state"], "uncertain")
        self.assertFalse(result["bottom"] or result["top"])
        self.assertTrue(rows)

    def test_gap_and_unconfirmed_last_row_stop(self):
        self.overshoot = True
        got = self.scan(self.scan()["cursor"])
        self.assertEqual((got["state"],got["cursor"],got["rows"]), ("uncertain", None, []))
        self.end = 5760  # y=856 clips the last skill box
        self.y = self.end
        self.moves.clear()
        result, rows = self.finish()
        self.assertEqual(result["state"], "uncertain")
        self.assertFalse(result["bottom"])
        self.assertEqual(len(rows), 1)

    def test_frozen_not_end_and_no_refresh(self):
        self.frozen = True
        result, rows = self.finish()
        self.assertEqual(len(self.moves), 2)
        self.assertEqual(len(rows), 2)
        self.assertEqual(result["state"], "uncertain")
        self.assertTrue(result["top"] and not result["bottom"])

    def test_two_pixels_late_settling_and_animated_ce_do_not_break_continuity(self):
        initial = self.scan()
        self.y = 2
        read = self.frame
        def animated():
            frame = read()
            for anchor in self.anchors(frame):
                frame[anchor+165:anchor+225, 80:300] = 245
            return frame
        self.frame = self.device.screenshot = animated
        before = self.frame()
        self.assertGreater(finder.cv.absdiff(finder._strip(before), finder._strip(read())).mean(), 4)
        second = self.scan(initial["cursor"])
        self.assertEqual(second["state"], "more", second)
        self.assertEqual(len(self.moves), 1)
        self.assertTrue(second["top"])

    def test_motion_during_recheck_or_changed_combat_cards_cannot_advance(self):
        key = self.scan()["cursor"]
        self.y = 2
        def moving():
            self.y += 2
            return self.frame()
        self.device.screenshot = moving
        self.assertEqual(self.scan(key)["reason"], "unstable")
        key = self.scan()["cursor"]
        self.device.screenshot = self.frame
        read = self.frame
        def swapped():
            frame = read()
            y = self.anchors(frame)[0]
            frame[y+25:y+135,85:295] = 0
            return frame
        self.frame = self.device.screenshot = swapped
        self.assertEqual(self.scan(key)["reason"], "portrait")
        self.assertFalse(self.moves)

    def test_persistent_skill_glow_needs_two_matching_rechecks(self):
        key = self.scan()["cursor"]
        base = self.frame
        checks = []
        def glow():
            frame = base()
            y = self.anchors(frame)[0]
            frame[y+198:y+234,1243:1293] = 185
            checks.append(len(self.moves))
            return frame
        self.frame = self.device.screenshot = glow
        result = self.scan(key)
        self.assertEqual(result["state"], "more", result)
        self.assertEqual(checks.count(0), 3)
        self.assertEqual(len(self.moves), 1)

    def test_changed_np_or_unreadable_skill_never_permits_a_drag(self):
        base = self.frame
        for detail in ("np","skills"):
            with self.subTest(detail=detail):
                self.ocr.return_value = dict(level=120,np=5,skills=[10]*3)
                self.frame = self.device.screenshot = base
                key = self.scan()["cursor"]
                def replaced():
                    frame = base()
                    y = self.anchors(frame)[0]
                    frame[y+150:y+225,580:1225] = 220
                    frame[y+198:y+234,1243:1293] = 225
                    return frame
                self.frame = self.device.screenshot = replaced
                self.ocr.return_value = dict(level=120,np=4 if detail=="np" else 5,skills=[None,10,10])
                result = self.scan(key)
                self.assertEqual((result["state"],result["reason"]), ("changed",detail))
                self.assertFalse(self.moves)

    def test_loading_overlay_must_clear_without_any_input(self):
        key = self.scan()["cursor"]
        self.resources[1].templates.present = lambda frame,k: k == "connecting"
        self.assertEqual(self.scan(key)["reason"], "loading")
        self.assertFalse(self.moves)
        self.resources[1].templates.present = lambda *_: False
        key = self.scan()["cursor"]
        loading = iter((True,False,False))
        self.resources[1].templates.present = lambda frame,k: k == "connecting" and next(loading)
        self.assertEqual(self.scan(key)["state"], "more")
        self.assertEqual(len(self.moves), 1)

    def test_invalidated_cursor_cannot_move(self):
        for change in ("account","device","tab","scroll","dialog","expiry","portrait"):
            with self.subTest(change=change):
                key = self.scan()["cursor"]
                if change == "account":
                    self.app.accounts.active_id = "b"
                elif change == "device":
                    self.worker.device = object()
                elif change == "tab":
                    self.tab = "saber"
                elif change == "scroll":
                    self.y = 300
                elif change == "dialog":
                    self.dialog = True
                elif change == "expiry":
                    self.worker._era_scan.expires = 0
                else:
                    self.worker._era_scan.strip[:] = 0
                self.assertEqual(self.scan(key)["state"], "changed")
                self.app.accounts.active_id, self.worker.device = "a", self.device
                self.tab, self.y, self.dialog = "rider", 0, False
                self.assertEqual(self.scan(key)["state"], "changed")
        self.assertFalse(self.moves)

    def test_strict_args_busy_and_device_limits(self):
        for args in (None, {}, {"id":" "}, {"id":"test","refresh":True},
                     {"id":"test","cursor":"x"*24},{"id":"test","cursor":None}):
            with self.assertRaises(finder.ApiError):
                finder.scan_page(self.app, args, ROOT)
        with patch.dict(self.live, task={"status":"running"}):
            self.assertEqual(self.scan()["state"], "busy")
        self.raw.return_value = None
        got = self.scan(self.scan()["cursor"])
        self.assertEqual(got["state"], "uncertain")
        self.assertFalse(self.moves)

    def test_late_account_switch_drops_rows_and_stale_key(self):
        def read(*args):
            self.app.accounts.active_id = "b"
            return {"level":120, "np":5, "skills":[10]*3}
        self.ocr.side_effect = read
        got = self.scan()
        self.assertEqual((got["state"], got["rows"], got["cursor"]), ("changed", [], None))
        self.assertFalse(self.moves)

    def test_replay_never_advances_and_stationary_alias_cannot_hide_travel(self):
        first = self.scan()
        self.assertEqual(self.scan(first["cursor"])["state"], "more")
        self.assertEqual(self.scan(first["cursor"])["state"], "changed")
        self.assertEqual(len(self.moves), 1)
        with patch.object(finder.coverage, "offset", return_value=0):
            self.assertIsNone(finder._distance(None, None, (316,616), (316,616), (263,361), (305,403)))


if __name__ == "__main__":
    unittest.main()
