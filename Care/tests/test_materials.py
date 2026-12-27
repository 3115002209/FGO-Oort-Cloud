"""Synthetic layout/negative cases, plus optional unmodified local captures."""

from pathlib import Path
import os

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = Path(os.environ.get("FGO_CARE_FIXTURES", ROOT / "Care" / "samples"))
import unittest

import numpy as np

from care.materials import _templates, count_embers, has_embers


def put(frame, name, x, y):
    ref = _templates()[name]
    if ref.ndim == 3 and ref.shape[2] != 3:
        ref = ref[0]
    if ref.ndim == 2:
        ref = ref[:, :, None]
    h, w = ref.shape[:2]
    frame[y:y+h, x:x+w] = ref


def sample(n, dialog=False):
    frame = np.zeros((900, 1600, 3), dtype=np.uint8)
    if dialog:
        put(frame, "dialog_title", 719, 153)
        put(frame, "decide", 1000, 710)
        frame[214:459, 238:1362] = [165, 96, 45]
    else:
        put(frame, "preview_title", 504, 192)
    for i in range(n if dialog else 20):
        col, row = i % 10, i // 10
        if dialog and n <= 10:
            x, y = round(800 + (col - (n-1)/2) * 111.72), 329
        elif dialog:
            x, y = round(297.25 + 111.72 * col), 278 + row * 117
        else:
            x, y = round(542 + 109.375 * col), 294 + row * 122
        if i < n:
            frame[y-57:y+57, x-52:x+52] = [84, 174, 211]
            put(frame, "level", x + 24, y - 50)
            put(frame, "exp", x - 9, y + 46)
        else:
            frame[y-57:y+57, x-52:x+52] = [84, 82, 80]
            put(frame, "slot", x - 29, y - 29)
    return frame


def inventory():
    frame = np.zeros((900, 1600, 3), dtype=np.uint8)
    put(frame, "active_tab", 1306, 264)
    for row in range(8):
        for col in range(5):
            put(frame, "zero", round(1370 + 48.5 * col) - 10,
                round(369 + 68.75 * row) - 14)
    return frame


class Materials(unittest.TestCase):
    def test_small_batch_needs_both_track_boundaries(self):
        from care import vision as v
        a=np.zeros((900,1600,3),np.uint8)
        for key in ('feedTitle','again','go'):
            x,y,r,b=v.COORDS[key]
            a[y:b,x:r]=v.REFS[key]
        a[177:190,1310:1340]=(5,200,235)
        for x in (750,1316):
            a[600:606,x:x+42]=(4,205,242)
            a[600:606,x+42:x+258]=94
        self.assertFalse(v.preview_ready(a,batch=2))
        a[600:606,1358:1360]=(4,240,137)
        self.assertTrue(v.preview_ready(a,batch=2))
        self.assertEqual(v.small_exp(a),(42,44))
        self.assertFalse(v.preview_ready(a,batch=3))
        for x in (750+39,1316+39,750+46,1316+46,1351,1364):
            bad=a.copy()
            bad[600:606,x]=(4,240,137)
            self.assertFalse(v.preview_ready(bad,batch=2))

    def test_three_embers_straddling_the_resized_track_edge(self):
        from care import vision as v
        a=np.zeros((900,1600,3),np.uint8)
        for key in ('feedTitle','again','go'):
            x,y,r,b=v.COORDS[key]
            a[y:b,x:r]=v.REFS[key]
        a[177:190,1310:1340]=(5,200,235)
        for x in (750,1316):
            a[600:606,x:x+130]=(4,205,242)
            a[600:606,x+130:x+258]=94
        a[600:606,750+130]=(78,113,120)
        a[600:606,1316+129:1316+133]=(4,235,140)
        self.assertFalse(v._new_exp(a))
        self.assertEqual(v.small_exp(a),(129,133))
        self.assertTrue(v.preview_ready(a,batch=3))
        self.assertTrue(v.preview_ready(a,batch=4))
        for batch in (1,2,5,20,None):
            self.assertFalse(v.preview_ready(a,batch=batch))
        for start, offset, pixel in ((750,129,(5,150,240)),(750,130,(4,210,244)),
                 (1316,130,(5,205,243)),(1316,99,(4,235,140)),
                 (750,135,(5,205,243)),(1316,135,(5,205,243))):
            b=a.copy()
            b[600:606,start+offset]=pixel
            self.assertFalse(v.preview_ready(b,batch=3))
        a[177:199,1308:1425]=0
        self.assertFalse(v.preview_ready(a,batch=3))

    def test_progress_without_a_level_up_requires_a_new_contiguous_strip(self):
        from care import vision as v
        frame = np.zeros((900,1600,3),np.uint8)
        for key in ("feedTitle","again","ready","go"):
            x,y,r,b = v.COORDS[key]
            frame[y:b,x:r] = v.REFS[key]
        frame[600:606,750:1008] = 93
        frame[600:606,1316:1574] = 93
        self.assertFalse(v.preview_ready(frame))
        frame[600:606,1332:1352] = (6,231,132)
        self.assertTrue(v.preview_ready(frame))
        self.assertFalse(v.preview_ready(frame // 2))
        frame[600:606,1338:1340] = 93
        self.assertFalse(v.preview_ready(frame))
        frame[600:606,750:1008] = frame[600:606,1316:1574]
        self.assertFalse(v.preview_ready(frame))

    def test_refill_caption_needs_automatic_indicator_and_new_progress(self):
        from care import vision as v
        frame = np.zeros((900,1600,3),np.uint8)
        for key in ("feedTitle","again","go"):
            x,y,r,b = v.COORDS[key]
            frame[y:b,x:r] = v.REFS[key]
        frame[600:606,750:1008] = 93
        frame[600:606,1316:1574] = 93
        frame[600:606,1332:1352] = (6,231,132)
        self.assertFalse(v.preview_ready(frame))
        frame[177:190,1310:1340] = (5,200,235)
        self.assertTrue(v.preview_ready(frame))
        frame[600:606,1316:1574] = 93
        self.assertFalse(v.preview_ready(frame))

    def test_every_batch_size(self):
        for n in range(1, 21):
            for dialog in (False, True):
                with self.subTest(count=n, confirm=dialog):
                    self.assertEqual(count_embers(sample(n, dialog), dialog), n)
        self.assertEqual(count_embers(sample(0)), 0)
        self.assertEqual(count_embers(sample(0, True), True), -1)

    def test_label_and_level_both_required(self):
        for confirm, x, y in [(False, 1526, 416), (True, 1303, 395)]:
            for dx, dy in [(0, 50), (34, -43)]:
                frame = sample(20, confirm)
                frame[y+dy-9:y+dy+9, x+dx-12:x+dx+12] = 100
                self.assertEqual(count_embers(frame, confirm), -1)

    def test_gaps_dialog_extra_and_wrong_page(self):
        frame = sample(3)
        frame[237:351, 599:703] = sample(0)[237:351, 599:703]
        self.assertEqual(count_embers(frame), -1)
        frame = sample(3, True)
        frame[227:270, 300:350] = 255
        self.assertEqual(count_embers(frame, True), -1)
        self.assertEqual(count_embers(sample(3, True)), -1)
        self.assertEqual(count_embers(sample(3), True), -1)
        for bad in (None, np.zeros((720, 1280, 3), dtype=np.uint8), sample(1)[:, :, 0]):
            self.assertEqual(count_embers(bad), -1)
            self.assertIsNone(has_embers(bad))

    def test_inventory(self):
        frame = inventory()
        self.assertIs(has_embers(frame), False)
        frame[836:865, 1348:1392] = 0
        self.assertIsNone(has_embers(frame))
        frame[840:860, 1368:1372] = 255
        self.assertIsNone(has_embers(frame))  # white streak over a dim card
        frame[825:832, 1355:1385] = [120, 150, 230]
        self.assertIs(has_embers(frame), True)
        frame[264:317, 1306:1396] = 0
        self.assertIsNone(has_embers(frame))

    def test_local_captures_if_available(self):
        path = SAMPLES
        if not (path / "wg_init.png").exists():
            self.skipTest("Local screenshots not present")
        import cv2 as cv
        for file, expected, dialog in [
                ("wg_init", 11, False), ("wg_confirm", 11, True),
                ("wg_feed", 3, False), ("wg_confirm3", 3, True),
                ("wg_max2", 0, False), ("wg_g90dlg", -1, True),
                ("wg_top", -1, False), ("wg_empty", -1, False)]:
            image = path / (file + ".png")
            if not image.exists():
                continue
            src=cv.imdecode(np.fromfile(image,np.uint8),1)
            for size in [(1600, 900), (1920, 1080)]:
                with self.subTest(file=file, size=size):
                    frame = cv.resize(src,size)
                    self.assertEqual(count_embers(frame, dialog), expected)
                    self.assertIs(has_embers(frame), True if file == "wg_top" else None)


class InventoryTransition(unittest.TestCase):
    """Real EXP tab, status, filter and thumb checks with synthetic card rows."""

    def setUp(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from care import flow, vision as v
        from witchalice.waiting import Cancel, FakeClock

        self.device = Mock()
        loop = SimpleNamespace(clock=FakeClock(), cancel=Cancel(), device=self.device, log=Mock())
        self.room = flow.Room(loop, ROOT, True)
        self.flags = {"embers": True}
        self.enterContext(patch.object(flow, "switches", return_value=self.flags))
        self.enterContext(patch.object(v, "grid", return_value=[[v.Card(164,325,80,0)]]))
        self.empty = inventory()
        for key in ("choose","feedTitle","allClasses","filterOff","status"):
            x,y,r,b = v.COORDS[key]
            self.empty[y:b,x:r] = v.REFS[key]
        self.empty[260:344,1258:1271] = 255
        self.empty[276:304,114:214] = np.random.default_rng(12).integers(
            0, 255, size=(28,100,3), dtype=np.uint8)
        self.loading = self.empty.copy()
        self.loading[836:865,1348:1392] = 0
        self.loaded = self.loading.copy()
        self.loaded[840:860,1368:1372] = 255
        self.loaded[825:832,1355:1385] = [120,150,230]
        self.assertIsNone(has_embers(self.loading))
        self.assertIs(has_embers(self.loaded), True)
        self.assertIs(has_embers(self.empty), False)

    def tearDown(self):
        self.device.tap.assert_not_called()
        self.device.swipe.assert_not_called()
        self.assertEqual((self.room.used,self.room.cups), (0,0))

    def test_picker_fade_does_not_hide_the_scrollbar_after_last_feed(self):
        from care import vision as v
        dim = self.empty // 3
        self.assertEqual(v.screen(dim), "list")
        with self.assertRaises(RuntimeError):
            v.thumb(dim)
        self.device.screenshot.side_effect=[dim, self.empty//2, self.empty]
        page=self.room._wait_picker()
        self.assertIs(page, self.empty)
        self.assertFalse(self.room.check_list(page))
        self.assertEqual(self.device.screenshot.call_count,3)

    def test_picker_fade_never_retries_on_changed_screen(self):
        dim = self.loaded // 3
        self.device.screenshot.side_effect=[dim,np.zeros_like(dim),self.loaded]
        with self.assertRaisesRegex(RuntimeError,"列表已变化"):
            self.room._wait_picker()
        self.assertEqual(self.device.screenshot.call_count,2)

    def test_permanent_fade_cannot_authorize_a_scroll_or_tap(self):
        self.device.screenshot.return_value=self.loaded // 3
        with self.assertRaisesRegex(RuntimeError,"列表持续变暗"):
            self.room._wait_picker()
        self.assertEqual(self.device.screenshot.call_count,9)

    def test_inventory_rechecks_only_unreadable_tab_on_same_grid(self):
        for settled, expected in ((self.loaded,True),(self.empty,False)):
            with self.subTest(expected=expected):
                self.device.screenshot.reset_mock()
                self.assertIs(self.room.check_list(settled), expected)
                self.device.screenshot.assert_not_called()
                final=settled.copy()
                self.device.screenshot.side_effect=[self.loading.copy(),settled,final]
                frame, remaining=self.room._list_inventory(self.loading)
                self.assertIs(remaining,expected)
                self.assertIs(frame,final)
                self.assertEqual(self.device.screenshot.call_count,3)

    def test_ambiguous_inventory_stops_without_touching_the_screen(self):
        self.device.screenshot.side_effect=[self.loading.copy() for _ in range(6)]
        with self.assertRaisesRegex(RuntimeError,"无法确认剩余种火"):
            self.room.check_list(self.loading)
        self.assertEqual(self.device.screenshot.call_count,6)

    def test_material_recheck_rejects_navigation_stale_frame_or_changed_quantity(self):
        for case in ("reused","masked","scroll","filter","portrait","order","quantity","empty","unreadable"):
            with self.subTest(case=case):
                final=self.loaded.copy()
                if case=="reused": final=self.loaded
                if case=="masked": final[:88]=0
                if case=="scroll": final[260:270,1258:1271]=0
                if case=="filter": final[134:184,1156:1268]=0
                if case=="portrait": final[276:304,114:214]=255-final[276:304,114:214]
                if case=="order":
                    from care import vision as v
                    x,y,r,b=v.COORDS["copyNP"]
                    final[y:b,x:r]=v.REFS["copyNP"]
                if case=="quantity":
                    final[840:860,1376:1380]=255
                    self.assertIs(has_embers(final),True)
                if case=="empty": final=self.empty
                if case=="unreadable": final=self.loading.copy()
                self.device.screenshot.side_effect=[self.loaded,final]
                with self.assertRaises(RuntimeError):
                    self.room.check_list(self.loading)

    def test_revoked_ember_permission_stops_before_recapture(self):
        self.flags["embers"]=False
        with self.assertRaisesRegex(RuntimeError,"已关闭自动养成"):
            self.room.check_list(self.loading)
        self.device.screenshot.assert_not_called()


class PreviewTransition(unittest.TestCase):
    """Exercise real card, title and button checks without an emulator."""

    def setUp(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from care import flow, vision as v
        from witchalice.waiting import Cancel, FakeClock

        def screen(n, confirm=False):
            a = sample(n, confirm)
            for key in (("feedDlg", "ok") if confirm else ("feedTitle", "again", "ready", "go", "gain")):
                x, y, r, b = v.COORDS[key]
                a[y:b, x:r] = v.REFS[key]
            return a

        self.enterContext(patch.object(flow, "switches", return_value={"embers": True}))
        self.device = Mock()
        loop = SimpleNamespace(clock=FakeClock(), cancel=Cancel(), device=self.device)
        self.room = flow.Room(loop, ROOT, False)
        # These synthetic images test materials and transitions only.
        from care.planner import FeedTarget, Servant
        target = FeedTarget(Servant(1, 101, "Fixture", 2, 1, 25, 0, class_name="caster"),
                            False)
        self.room._selected = target
        self.room._verify_feed_target = Mock()
        self.room._main_copies = Mock(return_value={101: target})
        self.room.log = Mock()
        self.screen = screen
        self.preview, self.dialog, self.done = screen(11), screen(11, True), screen(0)
        self.dim = self.preview // 12
        self.assertEqual(v.screen(self.dim), "feed")
        self.assertEqual(count_embers(self.dim), -1)
        self.room.result = Mock(return_value=self.done)

    def full_track(self, growth=12, count=11):
        from care import vision as v
        a=self.screen(count)
        x,y,r,b=v.COORDS["ready"]
        a[y:b,x:r]=0
        a[177:190,1310:1340]=(5,200,235)
        a[600:606,750:1008]=90
        a[600:606,750:1005-growth]=(5,200,235)
        a[600:606,1316:1571]=(6,235,130)
        a[600:606,1571:1574]=60
        return a

    def test_level_up_full_track_bevel_keeps_confirmation_checks(self):
        from care import vision as v
        full=self.full_track()
        self.assertFalse(v.shows(full,"ready"))
        self.assertTrue(v.preview_ready(full))
        self.device.screenshot.side_effect=[full.copy(),self.dialog,self.dialog]
        self.assertIs(self.room.feed(full), self.done)
        self.assertEqual(self.room.used,11)
        self.assertEqual(self.device.tap.call_count,2)
        self.assertEqual(self.room._verify_feed_target.call_count,2)
        self.room.result.assert_called_once()

    def test_rollover_requires_two_level_markers_and_intact_colour_boundary(self):
        from care import vision as v
        full=self.full_track(2)
        full[600:606,1316:1333]=(3,134,245)
        full[574:596,1170:1180]=(15,216,235)
        self.assertTrue(v.preview_ready(full))
        target=self.room._selected
        for part in ('badge','highlight','old','gap','end','split','auto','material'):
            with self.subTest(part=part):
                self.room._selected=target
                a=full.copy()
                if part=='badge':
                    x,y,r,b=v.COORDS['gain']
                    a[y:b,x:r]=0
                if part=='highlight': a[566:612,1160:1256]=0
                if part=='old': a[600:606,750:760]=90
                if part=='gap': a[600:606,1400:1406]=90
                if part=='end': a[600:606,1570:1574]=90
                if part=='split': a[600:606,1410:1418]=(3,134,245)
                if part=='auto': a[177:199,1308:1425]=0
                if part=='material': a[455:476,529:555]=0
                with self.assertRaisesRegex(RuntimeError,'未读到纯种火'):
                    self.room.feed(a)
                self.device.tap.assert_not_called()
        self.room._selected=target
        self.device.screenshot.side_effect=[full.copy(),self.dialog,self.dialog]
        self.assertIs(self.room.feed(full),self.done)
        self.assertEqual(self.room.used,11)

    def test_final_small_batch_fills_last_pixel_without_orange_carry(self):
        from care import vision as v
        full=self.full_track(1,3)
        full[574:596,1170:1180]=(15,216,235)
        full[600:606,1004]=(92,108,110)  # Slight tint after resampling.
        self.assertEqual(count_embers(full),3)
        self.assertTrue(v.preview_ready(full,batch=3))
        two=full.copy()
        two[600:606,1003]=94
        self.assertTrue(v.preview_ready(two,batch=3))
        for size in (None,0,True,5,20):
            self.assertFalse(v.preview_ready(full,batch=size))
        target=self.room._selected
        for case in ('badge','highlight','old-level','already-full','gap','bevel',
                     'old-gap','tinted','no-brightening','auto','material'):
            with self.subTest(case=case):
                self.room._selected=target
                frame=full.copy()
                if case=='badge':
                    x,y,r,b=v.COORDS['gain']
                    frame[y:b,x:r]=0
                if case=='highlight': frame[566:612,1160:1256]=0
                if case=='old-level': frame[574:596,600:610]=(15,216,235)
                if case=='already-full': frame[600:606,1004]=(5,200,235)
                if case=='gap': frame[600:606,1400]=90
                if case=='bevel': frame[600:606,1571]=(6,235,130)
                if case=='old-gap': frame[600:606,850]=90
                if case=='tinted': frame[600:606,1004]=(70,108,135)
                if case=='no-brightening':
                    frame[600:606,1004]=140
                    frame[600:606,1570]=(10,184,130)
                if case=='auto': frame[177:199,1308:1425]=0
                if case=='material': frame[332:355,529:555]=0
                with self.assertRaisesRegex(RuntimeError,"未读到纯种火"):
                    self.room.feed(frame)
                self.device.tap.assert_not_called()
                self.device.screenshot.assert_not_called()
        self.room._selected=target
        self.room._verify_feed_target.reset_mock()
        dialog=self.screen(3,True)
        self.device.screenshot.side_effect=[full.copy(),dialog,dialog.copy()]
        self.assertIs(self.room.feed(full),self.done)
        self.assertEqual(self.room.used,3)
        self.assertEqual(self.room._verify_feed_target.call_count,2)
        self.assertEqual(self.device.tap.call_count,2)

    def test_level_up_bevel_cannot_substitute_for_growth_or_known_embers(self):
        from care import vision as v
        for case in ("none","tiny","broken","no gain","no auto","mixed"):
            with self.subTest(case=case):
                a=self.full_track({"none":0,"tiny":2}.get(case,12))
                if case=="broken": a[600:606,1400:1410]=90
                if case=="no gain":
                    x,y,r,b=v.COORDS["gain"]
                    a[y:b,x:r]=0
                if case=="no auto": a[177:199,1308:1425]=0
                if case=="mixed": a[455:476,529:555]=0
                with self.assertRaisesRegex(RuntimeError,"未读到纯种火"):
                    self.room.feed(a)
                self.assertEqual(self.room.used,0)
                self.device.tap.assert_not_called()
                self.device.screenshot.assert_not_called()

    def test_fade_before_preview_and_after_result(self):
        self.room.result.return_value = self.done // 12
        self.device.screenshot.side_effect = [self.dim, self.preview, self.preview,
                                              self.dialog, self.dialog, self.done]
        self.assertIs(self.room.feed(self.dim), self.done)
        self.assertEqual(self.room.used, 11)
        self.assertEqual(self.device.tap.call_count, 2)
        self.room.result.assert_called_once()

    def test_frozen_fade_never_taps(self):
        self.device.screenshot.return_value = self.dim
        with self.assertRaisesRegex(RuntimeError, "未提交"):
            self.room.feed(self.dim)
        self.assertEqual(self.device.screenshot.call_count, 8)
        self.device.tap.assert_not_called()

    def test_changed_screen_or_mixed_material_never_retried(self):
        mixed = self.preview.copy()
        mixed[455:476, 529:555] = 0  # Erase the eleventh EXP label.
        for frame in (self.dialog, mixed):
            self.device.reset_mock()
            self.device.screenshot.side_effect = [frame, self.preview]
            with self.assertRaises(RuntimeError):
                self.room.feed(self.dim)
            self.device.screenshot.assert_called_once()
            self.device.tap.assert_not_called()

    def test_last_batch_toast_waits_for_two_empty_frames_without_taps(self):
        from unittest.mock import patch
        from care import flow
        with patch.object(flow, "count_embers", side_effect=[-1,-1,0,0]):
            self.device.screenshot.side_effect = [self.done,self.done,self.done]
            self.assertIs(self.room._empty_after_feed(self.done,self.room._selected),self.done)
            self.assertEqual(self.device.screenshot.call_count,3)
        with patch.object(flow, "count_embers", side_effect=[-1,0,20]):
            self.device.screenshot.side_effect = [self.done,self.preview]
            with self.assertRaisesRegex(RuntimeError,"未追加消耗"):
                self.room._empty_after_feed(self.done,self.room._selected)
        self.device.tap.assert_not_called()

    def test_bad_confirmation_is_never_retried(self):
        self.device.screenshot.side_effect = [self.preview, self.preview, self.dialog // 12, self.dialog]
        with self.assertRaisesRegex(RuntimeError, "未消耗"):
            self.room.feed(self.dim)
        self.assertEqual(self.room.used, 0)
        self.device.tap.assert_called_once()
        self.room.result.assert_not_called()


if __name__ == "__main__":
    unittest.main()
