"""Offline timing and safety checks for the servant enhancement menu."""
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np

from care import flow as f
from care import vision as v
from care.planner import Servant, Snapshot
from witchalice.waiting import Cancel, Cancelled, FakeClock


def frame(*keys):
    # Run the real classifier on isolated reference patches, without account data.
    a = np.zeros((900, 1600, 3), np.uint8)
    for key in keys:
        x, y, right, bottom = v.COORDS[key]
        a[y:bottom, x:right] = v.REFS[key]
    return a


def point(key):
    x, y, right, bottom = v.COORDS[key]
    return round(((x + right) // 2) * 1.2), round(((y + bottom) // 2) * 1.2)


class EnhanceEntry(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.menu = frame("close", "menuTitle", "enhance")
        cls.dim = cls.menu // 12  # A fade can still match the normalized template.
        cls.empty = frame("close", "feedTitle", "empty")
        cls.feed = frame("close", "feedTitle", "again")
        cls.picker = frame("close", "feedTitle", "choose")

    def setUp(self):
        self.clock = FakeClock(start=0)
        self.cancel = Cancel()
        self.device = Mock()
        loop = SimpleNamespace(device=self.device, clock=self.clock, cancel=self.cancel, log=Mock())
        self.room = f.Room(loop, Path(__file__).resolve().parents[2], True)
        self.room.log = Mock()
        self.flags = {"embers": True, "grails": True}
        self.enterContext(patch.object(f, "switches", return_value=self.flags))
        self.times = []
        self.pressed = []
        self.before = lambda: self.menu
        self.after = lambda: self.empty
        self.device.screenshot.side_effect = self.screenshot
        self.device.tap.side_effect = self.tap

    def screenshot(self):
        self.assertLess(self.clock.now(), 60, "Unbounded entry wait")
        if self.pressed:
            return self.picker
        return self.after() if self.times else self.before()

    def tap(self, x, y):
        if (x, y) == point("enhance"):
            self.times.append(self.clock.now())
        else:
            self.pressed.append((x, y))

    def tearDown(self):
        self.device.swipe.assert_not_called()
        self.assertEqual((self.room.used, self.room.cups), (0, 0))
        for first, second in zip(self.times, self.times[1:]):
            self.assertGreaterEqual(second - first, 10 - 1e-8)
            self.assertLess(second - first, 12)

    def success(self, taps, button="empty"):
        self.assertIs(self.room.open_list(self.before()), self.picker)
        self.assertEqual(len(self.times), taps)
        self.assertEqual(self.pressed, [point(button)])

    def test_wait_for_first_fade(self):
        self.assertEqual(v.screen(self.dim), "menu")
        self.before = lambda: self.dim if self.clock.now() < .5 else self.menu
        self.success(1)
        self.assertGreaterEqual(self.times[0], .5)

    def test_scrolled_grail_menu_waits_for_controls_before_swipe(self):
        lower = frame("close", "menuTitle")
        self.before = lambda: lower // 12 if self.clock.now() < .75 else lower
        with patch.object(self.room, "swipe") as swipe:
            def move(*args):
                self.assertGreaterEqual(self.clock.now(), .75)
                self.before = lambda: self.menu
            swipe.side_effect = move
            self.success(1)
            swipe.assert_called_once_with(1210, 305, 720)

    def test_scrolled_menu_fade_can_reveal_entry_without_swipe(self):
        faded = frame("close", "menuTitle") // 12
        self.before = lambda: faded if self.clock.now() < .5 else self.menu
        self.success(1)
        self.assertGreaterEqual(self.times[0], .5)

    def test_scrolled_menu_never_swipes_on_dialog_or_persistent_fade(self):
        faded = frame("close", "menuTitle") // 12
        for next_frame in (frame("feedDlg", "ok"), faded):
            self.before = lambda: next_frame
            with self.assertRaisesRegex(RuntimeError, "未滑动"):
                self.room.open_list(faded)
            self.assertFalse(self.times or self.pressed)
        self.assertGreaterEqual(self.clock.now(), f.ENTRY_WAIT)

    def test_ascension_parenthesis_is_not_a_standalone_enhance_button(self):
        menu = frame("close", "menuTitle")
        x, y, r, b = v.COORDS["enhance"]
        menu[y:b, x+92:r+92] = v.REFS["enhance"]
        self.assertEqual(v.enhance_button(menu), (None, False))
        menu[y+189:b+189, x:r] = v.REFS["enhance"]
        self.assertEqual(v.enhance_button(menu)[0], ((x+r)//2,(y+b)//2+189))

    def test_immediate_feed(self):
        self.after = lambda: self.feed
        self.success(1, "again")
        self.assertLess(self.clock.now(), 10)

    def test_arrival_at_retry_deadline_wins(self):
        self.after = lambda: self.menu if self.clock.now() - self.times[0] < 10 else self.empty
        self.success(1)

    def test_first_retry_succeeds(self):
        self.after = lambda: self.menu if len(self.times) == 1 else self.empty
        self.success(2)

    def test_last_retry_still_gets_a_full_response_window(self):
        def after():
            if len(self.times) == 4 and self.clock.now() - self.times[-1] >= 9.8:
                return self.feed
            return self.menu
        self.after = after
        self.success(4, "again")

    def test_stuck_menu_reports_after_three_retries_and_final_wait(self):
        self.after = lambda: self.menu
        with self.assertRaises(f.EnhanceEntryError) as caught:
            self.room.open_list(self.menu)
        self.assertIsInstance(caught.exception, RuntimeError)
        self.assertEqual(len(self.times), 4)
        self.assertGreaterEqual(self.clock.now() - self.times[-1], 10 - 1e-8)
        self.assertLess(self.clock.now() - self.times[-1], 12)
        self.assertFalse(self.pressed)

    def test_no_retry_on_dark_menu_unknown_screen_or_confirmation(self):
        for page in (self.dim, frame("enhance"), frame("feedDlg", "ok", "enhance")):
            with self.subTest(kind=v.screen(page)):
                self.times.clear()
                self.after = lambda: page
                with self.assertRaises(RuntimeError):
                    self.room.open_list(self.menu)
                self.assertEqual(len(self.times), 1)
                self.assertFalse(self.pressed)

    def test_cancel_during_last_check_blocks_retry(self):
        def after():
            if self.clock.now() - self.times[0] >= 10:
                self.cancel.set()
            return self.menu
        self.after = after
        with self.assertRaises(Cancelled):
            self.room.open_list(self.menu)
        self.assertEqual(len(self.times), 1)
        self.assertFalse(self.pressed)

    def test_disable_care_before_retry(self):
        def after():
            self.flags["embers"] = False
            return self.menu
        self.after = after
        with self.assertRaises(RuntimeError):
            self.room.open_list(self.menu)
        self.assertEqual(len(self.times), 1)
        self.assertFalse(self.pressed)

    def exit_menu(self, frames, initial=None):
        def close(x, y):
            self.assertEqual((x, y), point("close"))
            self.times.append(self.clock.now())
        self.room.loop.classifier = SimpleNamespace(
            classify=lambda a: ("quest.list" if a is self.picker else "unknown", 1))
        self.device.tap.side_effect = close
        self.device.screenshot.side_effect = frames
        self.room._exit_menu(self.menu if initial is None else initial)

    def test_exit_waits_for_bright_frames_and_retries_lost_close(self):
        def frames():
            if self.clock.now() < 1:
                return self.dim
            return self.picker if len(self.times) == 2 else self.menu
        self.assertIsNone(v.menu_close(self.dim))
        self.exit_menu(frames, self.dim)
        self.assertEqual(len(self.times), 2)
        self.assertGreaterEqual(self.times[0], 1.3)

    def test_exit_does_not_click_through_loading(self):
        def frames():
            if not self.times:
                return self.menu
            if self.clock.now() - self.times[0] >= 32:
                return self.picker
            return self.dim
        self.exit_menu(frames)
        self.assertEqual(len(self.times), 1)

    def test_exit_stuck_after_three_retries(self):
        with self.assertRaisesRegex(RuntimeError, "补点 3 次"):
            self.exit_menu(lambda: self.menu)
        self.assertEqual(len(self.times), 4)
        self.assertGreaterEqual(self.clock.now() - self.times[-1], 10 - 1e-8)

    def test_exit_rechecks_permission_and_screen_before_tap(self):
        def disabled():
            self.flags["embers"] = False
            return self.menu
        with self.assertRaisesRegex(RuntimeError, "已关闭"):
            self.exit_menu(disabled)
        self.assertFalse(self.times)
        self.flags["embers"] = True
        with self.assertRaisesRegex(RuntimeError, "未回到"):
            self.exit_menu(lambda: self.feed)
        self.assertFalse(self.times)

    def filter_list(self):
        from witchalice.layout import Layout
        self.room.loop.layout = Layout.load("CH")
        self.room.loop.templates = Mock()
        self.room.loop.templates.present.side_effect = lambda a, k: a is self.dim and k == "filter.title"
        clear = frame("choose", "close", "feedTitle", "status", "allClasses", "filterOff")
        active = clear.copy()
        x, y, r, b = v.COORDS["filterOff"]
        active[y:b, x:r] = (0, 135, 255)
        return active, clear

    def test_filter_clear_only_on_stable_picker_and_dialog(self):
        active, clear = self.filter_list()
        self.device.screenshot.side_effect = [active, *([self.dim] * 4), clear]
        self.assertIs(self.room._clear_initial_filter(active), clear)
        self.assertEqual(self.pressed, [point("filterOff")] + [
            self.room.loop.layout.rect(k).center for k in ("filter.reset", "filter.decide")])
        self.assertIs(self.room._clear_initial_filter(clear), clear)
        self.assertEqual(len(self.pressed), 3)

    def test_filter_never_confirm_if_dialog_disappears(self):
        active, clear = self.filter_list()
        self.device.screenshot.side_effect = [active, self.dim, self.dim, self.dim, self.feed]
        with self.assertRaisesRegex(RuntimeError, "没有确认筛选"):
            self.room._clear_initial_filter(active)
        self.assertEqual(self.pressed, [point("filterOff"), self.room.loop.layout.rect("filter.reset").center])

    def test_changed_or_incomplete_filter_list_stops(self):
        active, clear = self.filter_list()
        self.device.screenshot.side_effect = [clear]
        with self.assertRaisesRegex(RuntimeError, "筛选状态变化"):
            self.room._clear_initial_filter(active)
        x, y, r, b = v.COORDS["status"]
        active[y:b, x:r] = 0
        self.assertIsNone(v.active_list_filter(active))
        self.assertFalse(self.pressed)


class ResumeSelection(unittest.TestCase):
    """Exercise the real list, selection and screen gates without spending."""
    def setUp(self):
        self.device = Mock()
        loop = SimpleNamespace(device=self.device, clock=FakeClock(), cancel=Cancel(), log=Mock())
        self.room = f.Room(loop, Path(__file__).resolve().parents[2], False)
        self.room.feed = Mock(side_effect=RuntimeError("preview reached"))
        self.room.target = Mock(side_effect=AssertionError("no grail search on recovery"))
        self.empty = frame("close", "feedTitle", "empty")
        self.feed = frame("close", "feedTitle", "again")
        self.first = frame("close", "feedTitle", "choose", "allClasses", "filterOff", "status")
        self.next = self.first.copy()
        self.card = v.Card(200, 415, None, 0, (15, 40), 2)
        self.fresh = replace(self.card, x=400, col=1)
        self.main = Servant(1, 101, "Main", 4, 15, 40, 0, np_level=2, class_name="caster")
        self.other = replace(self.main, name="Other", instance_id=2, svt_id=102)
        self.sid = self.main.svt_id
        self.flags = dict(embers=True)
        self.enterContext(patch.object(f, "switches", return_value=self.flags))
        self.enterContext(patch.object(f, "active_snapshot", return_value=Snapshot((self.main, self.other))))
        self.enterContext(patch.object(f, "has_embers", return_value=True))
        self.enterContext(patch.object(v, "thumb", return_value=(300, 400, 500)))
        self.enterContext(patch.object(v, "grid", side_effect=lambda a: [
            [self.card if a is self.first else self.fresh]]))
        self.enterContext(patch.object(f, "identify_card", side_effect=lambda root, a, x, y:
                                      self.main.svt_id if a is self.first else self.sid))
        self.match = self.enterContext(patch.object(f, "match_card", return_value=True))
        self.pick = (240, 480)
        self.reopened = [self.pick, point("empty")]

    def replay(self, *frames, error=None):
        self.device.screenshot.side_effect = [self.first]*3 + list(frames)
        with self.assertRaisesRegex(RuntimeError, error or "."):
            self.room.resume_list()
        self.device.swipe.assert_not_called()
        self.assertEqual((self.room.used, self.room.cups), (0, 0))
        if error != "preview reached":
            self.room.feed.assert_not_called()
            self.assertIsNone(self.room._selected)
        return [call.args for call in self.device.tap.call_args_list]

    def test_reopen_once_rescans_and_selects_at_new_position(self):
        taps = self.replay(self.empty, self.empty.copy(), self.next, self.next, self.next,
                           self.feed, error="preview reached")
        self.assertEqual(taps, self.reopened + [(480, 480)])
        self.assertEqual(self.room._selected.servant, self.main)
        self.assertEqual(self.match.call_count, 2)
        self.assertIs(self.match.call_args.args[1], self.next)

    def test_normal_preview_no_reopen(self):
        self.assertEqual(self.replay(self.feed, error="preview reached"), [self.pick])

    def test_single_empty_then_feed_stops_without_reopening(self):
        self.assertEqual(self.replay(self.empty, self.feed), [self.pick])

    def test_dim_empty_is_not_a_stable_empty_slot(self):
        self.assertEqual(self.replay(self.empty, self.empty // 2), [self.pick])

    def test_repeated_deselection_does_not_loop(self):
        taps = self.replay(self.empty, self.empty.copy(), self.next, self.next, self.next, self.empty)
        self.assertEqual(taps, self.reopened + [(480, 480)])

    def test_changed_identity_same_stats_stops_before_selection(self):
        self.sid = self.other.svt_id
        self.assertEqual(self.replay(self.empty, self.empty.copy(), self.next, self.next), self.reopened)

    def test_changed_live_level_stops_before_selection(self):
        self.fresh = replace(self.fresh, unfinished=(16, 40))
        self.assertEqual(self.replay(self.empty, self.empty.copy(), self.next, self.next), self.reopened)

    def test_changed_list_stops(self):
        self.assertEqual(self.replay(self.empty, self.empty.copy(), self.next, self.feed), self.reopened)

    def test_disable_after_deselection_prevents_reopen(self):
        def revoke(*_):
            self.flags["embers"] = False
        self.device.tap.side_effect = revoke
        self.assertEqual(self.replay(self.empty, self.empty.copy()), [self.pick])

    def test_no_inventory_at_rescan_does_not_fall_through_to_grails(self):
        with patch.object(f, "has_embers", side_effect=[True]*5 + [False]):
            taps = self.replay(self.empty, self.empty.copy(), self.next, self.next)
        self.assertEqual(taps, self.reopened)

    def test_budget_is_checked_again_before_picking(self):
        with patch.object(self.room, "_within_budget", side_effect=[True, False]):
            taps = self.replay(self.empty, self.empty.copy(), self.next, self.next)
        self.assertEqual(taps, self.reopened)

    def test_fresh_card_mismatch_blocks_second_tap(self):
        self.match.side_effect = [True, False]
        taps = self.replay(self.empty, self.empty.copy(), self.next, self.next, self.next)
        self.assertEqual(taps, self.reopened)
