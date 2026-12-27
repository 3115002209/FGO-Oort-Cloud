"""Offline checks for missed drags, delayed updates and scan continuity."""
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import cv2 as cv
import numpy as np

from care import flow as f
from care import vision as v
from witchalice.waiting import Cancel, Cancelled, FakeClock


ROOT = Path(__file__).resolve().parents[2]
SAMPLES = Path(os.environ.get("FGO_CARE_FIXTURES", ROOT / "Care/samples"))


def replay():
    loop = SimpleNamespace(cancel=Cancel(), clock=FakeClock(), device=Mock(), log=Mock())
    room = f.Room(loop, ROOT, True)
    room.log = Mock()
    return room


class Scroll(unittest.TestCase):
    def setUp(self):
        self.room = replay()
        self.device = self.room.loop.device
        self.grids = {}
        for module, name, options in (
            (v, "screen", {"return_value": "list"}),
            (v, "shows", {"return_value": True}),
            (v, "grid", {"side_effect": lambda frame: self.grids[id(frame)]}),
            # Synthetic rows have no portrait. The copy gate is tested separately.
            (self.room, "_feed_target", {"return_value": object()}),
            (f, "has_embers", {"return_value": True}),
        ):
            hook = patch.object(module, name, **options)
            hook.start()
            self.addCleanup(hook.stop)
        self.first = self.page(260)
        self.second = self.page(292, (2, 3, 4), unfinished=True)

    def page(self, start, order=(1, 2, 3), *, end=None, unfinished=False):
        # Use actual pixels for scrollbar, row signatures and the overlap gate.
        frame = np.zeros((900, 1600, 3), np.uint8)
        frame[start:end or start+89, 1258:1271] = 255
        rows = []
        for i, seed in enumerate(order):
            y = 325 + 178*i
            frame[y-49:y-21, 99:1224] = np.random.default_rng(seed).integers(
                0, 255, size=(28, 1125, 3), dtype=np.uint8)
            rows.append([v.Card(164+167*j, y, None, j, (1,40)) if unfinished and i==2 and j==0
                         else v.Card(164+167*j, y, 80, j)
                         for j in range(7)])
        self.grids[id(frame)] = rows
        return frame

    def tearDown(self):
        self.device.tap.assert_not_called()
        self.assertEqual((self.room.used, self.room.cups), (0, 0))

    def scan(self, *frames):
        self.device.screenshot.side_effect = frames
        return self.room.scan(self.first)

    def durations(self):
        return [c.args[2] for c in self.device.swipe.call_args_list]

    def test_late_update_needs_no_extra_drag(self):
        page, card, _ = self.scan(self.first, self.second)
        self.assertIs(page, self.second)
        self.assertIsNone(card.cap)
        self.assertEqual(self.durations(), [.50])

    def test_top_accepts_the_last_verified_drag_only(self):
        page=self.page(667)
        move=Mock(side_effect=[page,page,self.first])
        self.assertIs(self.room.top(page,move=move),self.first)
        self.assertEqual(move.call_count,3)
        move=Mock(return_value=page)
        with self.assertRaisesRegex(RuntimeError,"列表无法返回开头"):
            self.room.top(page,move=move)
        self.assertEqual(move.call_count,3)

    def test_partial_tail_needs_the_same_row_at_physical_bottom(self):
        near=self.page(761,(2,3,4,5))
        self.grids[id(near)][-1].pop()
        for seed,size,passed in ((5,6,True),(9,6,False),(5,5,False)):
            end=self.page(769,(3,4,seed))
            del self.grids[id(end)][-1][size:]
            if passed:
                self.assertIs(self.scan(near,end)[0],end)
                self.assertEqual(self.room.verified_count,34)
            else:
                with self.assertRaisesRegex(RuntimeError,"末行|遗漏"):
                    self.scan(near,end)
                self.assertEqual(self.room.verified_count,0)

    def test_overlap_cannot_erase_last_card_or_change_a_valid_pair(self):
        for change in ("removed","changed"):
            second=self.page(292,(2,3,4),unfinished=True)
            row=self.grids[id(second)][0]
            if change=="removed":
                row.pop()
            else:
                row[-1]=v.Card(1166,325,None,6,(1,40))
            with self.subTest(change=change),self.assertRaisesRegex(RuntimeError,"重叠行"):
                self.scan(second)
            self.assertEqual(self.room.verified_count,0)
            self.assertIsNone(self.room._grail_ready)

    def test_overlap_can_only_skip_a_rejected_detail_on_that_same_pass(self):
        # The last cell in the first page reappears in the second row of
        # the next one. A new row with an identical portrait still needs NP.
        a,b = self.first, self.second
        self.grids[id(a)][2][0] = v.Card(164,681,None,0,(1,40))
        self.grids[id(b)][1][0] = v.Card(164,503,None,0,(1,40))
        calls = []
        def assess(frame,card):
            calls.append((id(frame),card.y))
            if frame is b and card.y==681:
                return object()
            self.room._np_check=(frame,card,1,405000)
            return None
        self.room._feed_target.side_effect=assess
        with patch.object(f,"match_card",return_value=True):
            for attempt in range(2):
                self.assertEqual(self.scan(b)[1].y,681)
                self.assertEqual(calls,[(id(a),681),(id(b),681)]*(attempt+1))
        calls.clear()
        with patch.object(f,"match_card",return_value=False):
            self.scan(b)
        self.assertEqual(calls,[(id(a),681),(id(b),503),(id(b),681)])

    def test_faster_retry_then_longer_retry(self):
        a = self.first
        page, card, _ = self.scan(a, a, a, a, self.second)
        self.assertIs(page, self.second)
        self.assertEqual(card, self.grids[id(page)][2][0])
        self.assertEqual(self.durations(), [.50, .26, .38])
        swipes = self.device.swipe.call_args_list
        distance=lambda c: c.args[1][1]-c.args[0][1]
        self.assertGreater(distance(swipes[2]), distance(swipes[0]))

    def test_extended_retry_changes_contact_and_preserves_distance(self):
        a = self.page(423, end=513)
        b = self.page(463, (2, 3, 4), end=553, unfinished=True)
        self.device.screenshot.side_effect = [a, a, a, a, b]
        result = self.room._advance(a, 500, iter(((.26, 0), (.38, 8))))
        self.assertIs(result, b)
        self.assertEqual(self.durations(), [.50, .26, .38])
        first, second, third = self.device.swipe.call_args_list
        self.assertEqual(first.args[0], second.args[0])
        start, end, _ = third.args
        self.assertGreater(start[1], round(423*1.2))
        self.assertLess(start[1], first.args[0][1])
        self.assertEqual(end[1] - start[1], round(45*1.2))
        self.assertEqual(self.room.verified_count, 0)

    def test_adjacent_pages_reuse_verified_duration_and_distance_only_in_one_scan(self):
        a = self.first
        b = self.page(292, (2, 3, 4))
        c = self.page(324, (3, 4, 5))
        d = self.page(356, (4, 5, 6), unfinished=True)
        self.assertIs(self.scan(a, a, a, a, b, c, d)[0], d)
        self.assertEqual(self.durations(), [.50, .26, .38, .38, .38])
        distances = [s.args[1][1]-s.args[0][1] for s in self.device.swipe.call_args_list]
        self.assertGreater(distances[2], distances[0])
        self.assertEqual(distances[2:], [distances[2]]*3)
        self.assertEqual(self.device.screenshot.call_count, 7)
        self.device.swipe.reset_mock()
        self.assertIs(self.scan(self.second)[0], self.second)
        self.assertEqual(self.durations(), [.50])

    def test_shorter_retry_also_carries_over_but_changed_thumb_size_does_not(self):
        a = self.first
        b = self.page(292, (2, 3, 4))
        c = self.page(324, (3, 4, 5), end=419)
        d = self.page(356, (4, 5, 6), end=451, unfinished=True)
        self.assertIs(self.scan(a, a, b, c, d)[0], d)
        self.assertEqual(self.durations(), [.50, .26, .26, .50])

    def test_one_pixel_rounding_keeps_verified_motion(self):
        a = self.first
        b = self.page(300, (2, 3, 4), end=390)
        c = self.page(340, (3, 4, 5), unfinished=True)
        self.assertIs(self.scan(a, a, a, a, b, c)[0], c)
        self.assertEqual(self.durations(), [.50, .26, .38, .38])
        self.assertIsNone(self.room._grail_ready)

    def test_learned_drag_losing_overlap_rewinds_and_reduces_step_conservatively(self):
        a = self.first
        b = self.page(292, (2, 3, 4))
        gap = self.page(332, (8, 9, 10), unfinished=True)
        c = self.page(308, (3, 4, 5), unfinished=True)
        self.assertIs(self.scan(a, a, a, a, b, gap, b, c)[0], c)
        self.assertEqual(self.durations(), [.50, .26, .38, .38, .50, .50])
        swipes = self.device.swipe.call_args_list
        self.assertLess(swipes[-2].args[1][1], swipes[-2].args[0][1])
        self.assertLess(swipes[-1].args[1][1], swipes[-3].args[1][1])

    def test_stalled_learned_drag_still_has_only_two_retries(self):
        a = self.first
        b = self.page(292, (2, 3, 4))
        with self.assertRaisesRegex(RuntimeError, "没有向下滚动"):
            self.scan(a, a, a, a, b, b, b, b, b, b)
        self.assertEqual(self.durations(), [.50, .26, .38, .38, .26, .38])
        self.assertEqual(self.room.verified_count, 0)

    def test_failed_short_hint_falls_back_without_repeating_the_same_gesture(self):
        a = self.first
        b = self.page(292, (2, 3, 4))
        c = self.page(324, (3, 4, 5), unfinished=True)
        self.assertIs(self.scan(a, a, b, b, b, c)[0], c)
        self.assertEqual(self.durations(), [.50, .26, .26, .50])

    def test_clipped_distance_at_bottom_discards_extended_drag(self):
        # The last source thumb is centred at 836 with its edge at 852.
        # The ordinary 32-pixel target fits, but the extra eight no longer do.
        starts = [*range(260, 805, 32), 821, 830]
        pages = [self.page(y, (i+1, i+2, i+3), end=y+31, unfinished=y==830)
                 for i, y in enumerate(starts)]
        a = self.first = pages[0]
        self.assertIs(self.scan(a, a, a, a, *pages[1:])[0], pages[-1])
        self.assertEqual(self.durations(), [.50, .26] + [.38]*(len(pages)-2) + [.50])

    def test_stuck_stops_after_two_retries_without_counting_a_bottom(self):
        with self.assertRaisesRegex(RuntimeError, "没有向下滚动"):
            self.scan(*([self.first]*5))
        self.assertEqual(self.durations(), [.50, .26, .38])
        self.assertEqual(self.room.verified_count, 0)

    def test_one_pixel_label_jitter_with_identical_cards_permits_bounded_retry(self):
        from dataclasses import replace
        jitter=self.page(260)
        self.grids[id(jitter)][1]=[replace(c,y=c.y-1) for c in self.grids[id(jitter)][1]]
        page,card,_=self.scan(jitter,jitter,self.second)
        self.assertIs(page,self.second)
        self.assertEqual(self.durations(),[.50,.26])

    def test_label_jitter_cannot_hide_level_change_or_real_displacement(self):
        from dataclasses import replace
        changed=self.page(260)
        for diff in (dict(y=326,cap=82),dict(y=327),dict(y=326,np_level=4)):
            self.grids[id(changed)][0][-1]=replace(self.grids[id(self.first)][0][-1],**diff)
            with self.assertRaisesRegex(RuntimeError,"内容已变化"):
                self.scan(changed)
        self.assertEqual(self.durations(),[.50]*3)

    def test_same_thumb_different_cards_are_not_a_missed_drag(self):
        changed = self.page(260, (1, 8, 3))
        with self.assertRaisesRegex(RuntimeError, "内容已变化"):
            self.scan(self.first, changed)
        self.assertEqual(self.durations(), [.50])

    def test_rightmost_card_changed_at_the_same_level(self):
        changed = self.page(260)
        changed[276:304, 1116:1216] = 0
        with self.assertRaisesRegex(RuntimeError, "内容已变化"):
            self.scan(changed)
        self.assertEqual(self.durations(), [.50])

    def test_changed_bar_geometry_and_reverse_are_not_retried(self):
        # Same centre, different endpoints.
        with self.assertRaisesRegex(RuntimeError, "内容已变化"):
            self.scan(self.page(258, end=351))
        self.assertEqual(self.durations(), [.50])
        self.device.swipe.reset_mock()
        with self.assertRaisesRegex(RuntimeError, "没有向下滚动"):
            self.scan(self.page(250))
        self.assertEqual(self.durations(), [.50])

    def test_modal_or_filter_change_before_retry_stops(self):
        changed = self.page(260)
        v.shows.side_effect = lambda a, *keys: a is not changed
        with self.assertRaisesRegex(RuntimeError, "取消筛选"):
            self.scan(self.first, changed)
        self.assertEqual(self.durations(), [.50])

    def test_bottom_is_never_dragged(self):
        page = self.page(260, end=853)
        _, card, high = self.room.scan(page)
        self.assertIsNone(card)
        self.assertEqual(high, [])
        self.assertEqual(self.room.verified_count, 21)
        self.device.swipe.assert_not_called()

    def test_unknown_card_does_not_authorize_embers_or_a_grail(self):
        page = self.page(260, end=853)
        self.grids[id(page)][0][6] = v.Card(1165,325,None,6)
        with self.assertRaisesRegex(RuntimeError, "部分等级无法核对"):
            self.room.scan(page)
        self.assertEqual(self.room.verified_count,0)
        self.device.swipe.assert_not_called()

    def test_verified_empty_capped_preview_is_excluded_from_next_pass(self):
        page = self.page(260,unfinished=True)
        card = self.grids[id(page)][2][0]
        self.assertTrue(self.room.can_feed_card(page,card))
        self.device.screenshot.return_value = page
        with patch.object(v,'screen',return_value='feed'), patch.object(f,'count_embers',return_value=0):
            self.room.skip_capped_preview(page,card,page)
        self.assertFalse(self.room.can_feed_card(page,card))

    def test_preview_must_be_empty_and_verified_twice_before_skipping(self):
        page = self.page(260,unfinished=True)
        card = self.grids[id(page)][2][0]
        self.device.screenshot.return_value = page
        with patch.object(v,'screen',return_value='feed'), patch.object(f,'count_embers',side_effect=[0,1]):
            with self.assertRaisesRegex(RuntimeError,'发生变化'):
                self.room.skip_capped_preview(page,card,page)
        self.assertTrue(self.room.can_feed_card(page,card))

    def test_retry_cannot_skip_rows_or_reset_budget_on_rewind(self):
        a = self.first
        gap = self.page(310, (7, 8, 9), unfinished=True)
        with self.assertRaisesRegex(RuntimeError, "没有向下滚动"):
            self.scan(a, a, gap, a, a, a, a)
        self.assertEqual(self.durations(), [.50, .26, .50, .50, .38])
        rewind = self.device.swipe.call_args_list[2].args
        self.assertLess(rewind[1][1], rewind[0][1])
        self.assertEqual(self.room.verified_count, 0)

    def test_cancel_during_recheck_blocks_next_gesture(self):
        def shot():
            if self.device.screenshot.call_count == 2:
                self.room.loop.cancel.set()
            return self.first
        self.device.screenshot.side_effect = shot
        with self.assertRaises(Cancelled):
            self.room.scan(self.first)
        self.assertEqual(self.durations(), [.50])


@unittest.skipUnless(all((SAMPLES / f"wg_{n}.png").is_file() for n in ("top", "current", "scan1")),
                     "Local CN recordings only")
class RecordedScroll(unittest.TestCase):
    def test_still_then_overlap_with_original_images(self):
        def image(tag):
            return cv.imdecode(np.fromfile(SAMPLES / f"wg_{tag}.png", np.uint8), 1)

        room = replay()
        a, still, moved = (image(n) for n in ("top", "current", "scan1"))
        room.loop.device.screenshot.side_effect = (still, a, moved)
        result = room._advance(a, v.thumb(a)[0]+32, iter(((.26, 0), (.38, 8))))
        self.assertEqual(room.loop.device.swipe.call_count, 2)
        self.assertGreater(v.thumb(result)[0], v.thumb(a)[0])
        marks = lambda frame: [f.signature(frame, row) for row in v.grid(frame)]
        self.assertGreater(f.overlap(marks(a), marks(result)), 0)
        room.loop.device.tap.assert_not_called()
