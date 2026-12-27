"""Offline only. Optional --fixtures DIR points to untracked CH full-box frames."""
import argparse
from collections import deque
from dataclasses import replace
from pathlib import Path
import sys
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "Care")]


def isolate(event, args):
    if event in ("socket.connect", "socket.bind", "socket.getaddrinfo", "subprocess.Popen",
                 "os.system", "os.startfile"):
        raise AssertionError(event)
    if event in ("open", "os.listdir", "os.scandir") and isinstance(args[0], str):
        path = Path(args[0]).absolute()
        if any(path.is_relative_to(ROOT / name) for name in ("config", "teams", "runs", "captures")):
            raise AssertionError("private data")


sys.addaudithook(isolate)
import engine
engine.prepare(ROOT)
import cv2 as cv
import numpy as np
from Launcher import auto_return as auto, shop
from witchalice.device import to_design
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.vision.readers import Readers

parser = argparse.ArgumentParser(add_help=False)
parser.add_argument("--fixtures", type=Path)
options, args = parser.parse_known_args()
YES = (1260, 941)
DECIDE = (1733, 1009)
CLOSE = (960, 941)


class Offline(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.layout = Layout.load("CH")
        cls.classifier = Classifier.load("CH")
        cls.readers = Readers.load("CH")

    def setUp(self):
        self.frames, self.inputs = deque(), []
        device = NS(screenshot=self.frames.popleft, tap=lambda *p: self.inputs.append(p),
                    swipe=lambda *p: self.inputs.append(p))
        self.loop = NS(device=device, team=NS(server="CH"), classifier=self.classifier,
                       layout=self.layout, readers=self.readers, cancel=NS(check=lambda: None),
                       clock=NS(sleep=lambda *args: None), _care_history=NS(check=lambda: None))
        self.job = auto._Return(self.loop, ROOT, lambda: True)
        self.card = shop.Card(170, 309, 103800, "A", "saber", 1, 1)
        self.page = NS(cards={(170, 309): self.card}, check=Mock(return_value=np.zeros((900,1600,3),np.uint8)))

    def prepare_submission(self):
        self.job.pick = Mock()
        self.job.shot = Mock(return_value=object())
        self.review = self.enterContext(patch.object(auto, "_review"))


class Protocol(Offline):
    def test_drag_only_the_stalled_thumb_and_require_a_fresh_heading(self):
        f = np.zeros((1080,1920,3),np.uint8)
        f[172:265,1697:1712] = 233
        self.assertEqual(auto._near_top_thumb(f),218)
        self.job._filter = Mock(side_effect=[f.copy() for _ in range(4)])
        self.job.has = Mock(return_value=False)
        with self.assertRaises(shop.Stop):
            self.job.filters()
        self.assertEqual(self.inputs,[auto.box.FILTER_DRAG, ((1704,218),(1704,150),.5)])
        for a,b in ((159,252),(305,398),(171,190),(165,320)):
            other = np.zeros_like(f)
            other[a:b,1697:1712] = 255
            self.assertIsNone(auto._near_top_thumb(other))
        f[402:421,1697:1712] = 255
        self.assertIsNone(auto._near_top_thumb(f))
        self.assertIsNone(auto._near_top_thumb(f[:900]))

    def test_denied_before_first_gesture(self):
        for enabled in (False, None, 1, "on"):
            with self.assertRaises(RuntimeError):
                auto.return_servants(self.loop, ROOT, enabled=lambda: enabled)
        self.loop.team.server = "JP"
        with self.assertRaises(RuntimeError):
            auto.return_servants(self.loop, ROOT, enabled=lambda: True)
        self.loop.team.server = "CH"
        self.loop._care_history = None
        with self.assertRaises(RuntimeError):
            auto.return_servants(self.loop, ROOT, enabled=lambda: True)
        self.assertFalse(self.inputs)

    def test_changed_review_never_submits(self):
        self.prepare_submission()
        self.review.side_effect = (None, None, shop.Stop("changed"))
        with self.assertRaises(shop.Stop):
            self.job.sell(self.page)
        self.assertEqual(self.inputs, [DECIDE])

    def test_switch_and_task_binding_checked_at_submission(self):
        self.prepare_submission()
        for what in ("switch", "device", "history"):
            self.inputs.clear()
            self.loop.device, self.loop._care_history = self.job.device, self.job.history
            self.job.enabled = lambda: True
            def final(*args):
                if what == "switch":
                    self.job.enabled = lambda: False
                elif what == "history":
                    self.loop._care_history = NS(check=lambda: None)
                else:
                    self.loop.device = object()
            def inspect(*args):
                if self.review.call_count % 3 == 0:
                    final()
            self.review.side_effect = inspect
            with self.assertRaises(shop.Stop):
                self.job.sell(self.page)
            self.assertEqual(self.inputs, [DECIDE])

    def test_no_positive_result_never_resubmits(self):
        self.prepare_submission()
        self.job.has = lambda *args: False
        with self.assertRaisesRegex(shop.Stop, "未能核实完成页"):
            self.job.sell(self.page)
        self.assertEqual(self.inputs, [DECIDE, YES])

    def test_high_star_duplicate_unknown_or_extra_card_blocked(self):
        for picked in ([], [self.card]*2, [replace(self.card, stars=4)],
                       [replace(self.card, stars=5)], [replace(self.card, sid=42)]):
            with self.assertRaises(shop.Stop):
                auto._review(None, self.classifier, self.readers, self.page, picked)

    def test_assignment_overlay_is_a_veto(self):
        a = np.zeros((900,1600,3), np.uint8)
        a[365:392,138:202] = [14, 148, 34]
        self.assertIsNone(shop.candidate(ROOT, None, None, a, 170, 309, (1, 2, 3)))
        a[365:392,138:202] = 0
        a[365:374,138:202] = [53, 65, 46]
        self.assertFalse(shop.assigned(a, 170, 309))  # colour above the badge
        a[377:384,148:190] = [53, 65, 46]
        self.assertFalse(shop.padlock(a, 170, 309))
        self.assertTrue(shop.assigned(a, 170, 309))
        self.assertIsNone(shop.candidate(ROOT, None, None, a, 170, 309, (1, 2, 3)))

    def test_scroll_requires_contiguous_rows_and_motion(self):
        def page(top, start):
            return NS(bar=(top, top+50),
                      prints={i: np.full((34,34,3), i, np.uint8) for i in range(start,start+21)})
        previous = page(216, 1)
        auto._overlap(previous, page(234, 15))
        for wrong in (page(216, 15), page(201, 15), page(234, 38)):
            with self.assertRaises(shop.Stop):
                auto._overlap(previous, wrong)

    def test_scan_continues_past_locked_page_and_restarts_after_submission(self):
        self.job.open = Mock()
        empty = NS(cards={}, bottom=False, check=Mock(), bar=(216, 345), prints={})
        last = NS(cards={}, bottom=True)
        self.job.first_page = Mock(side_effect=[empty, last])
        self.job.scan = Mock(return_value=self.page)
        self.job.shot = Mock()
        self.job.sell = Mock(return_value=1)
        self.job.leave = Mock()
        with patch.object(auto, "_overlap") as overlap:
            self.assertEqual(self.job.run(), 1)
            overlap.assert_called_once_with(empty, self.page)
        self.job.sell.assert_called_once_with(self.page)
        self.job.leave.assert_called_once()

    def test_post_pick_animation_only_reads_again(self):
        board, transient, stable = (object() for _ in range(3))
        detail = np.zeros((900,1600,3), np.uint8)
        self.frames.extend([detail, detail, board, transient, stable])
        self.page.stars, self.page.bar = (1,2,3), None
        self.page.check.side_effect = [board, board, shop.Stop(shop._CHANGED), stable]
        with (patch.object(shop, "candidate", return_value=self.card),
              patch.object(shop.v, "screen", return_value="servant_detail"),
              patch.object(shop, "is_open_lock", return_value=True),
              patch.object(shop, "match_portrait", return_value=True),
              patch.object(shop, "listing", return_value=board),
              patch.object(shop, "slider", return_value=None),
              patch.object(shop, "marked", return_value=True)):
            self.job.pick(board, self.page, [], self.card)
        self.assertFalse(self.frames)
        self.assertEqual(self.inputs, [(self.card.point, self.card.point, 1.45), (56,61), self.card.point])


@unittest.skipUnless(options.fixtures, "optional local CH recording")
class Recorded(Offline):
    @classmethod
    def image(cls, name):
        file = options.fixtures / (name + ".png")
        return to_design(cv.imdecode(np.frombuffer(file.read_bytes(), np.uint8), cv.IMREAD_COLOR))

    def scan(self, name):
        self.frames.extend([self.image(name)]*2)
        return self.job.scan()

    def test_full_filter_old_and_new_states(self):
        self.assertTrue(self.classifier.shows(self.image("questtap"), "box.full"))
        self.assertFalse(self.scan("shop1").cards)
        with self.assertRaises(shop.Stop):
            self.job._stars(self.image("shopf3"), (1,2,3))
        self.job._stars(self.image("shopf4"), (1,2,3))
        f = self.image("shopfilter")
        at = self.classifier.templates.present(f, "box.filter.kind")[1]
        keys = ("box.filter.servant", "box.filter.exp", "box.filter.fou")
        self.assertEqual(self.job._buttons(f, keys, at-330)[1], [True, False, False])
        self.assertFalse(self.inputs)

    def test_faint_party_labels_without_using_lock_or_badge_scores(self):
        f = self.image("shopbottom")
        a = shop.v.normal(f)
        expected = {(170,443), (337,621), (503,621), (670,621)}
        self.assertEqual({p for p in shop.locations(a) if shop.assigned(a, *p)}, expected)
        with patch.object(shop, "padlock", return_value=False):
            for x, y in expected:
                # No readers supplied: a missed overlay would reach the
                # servant/EXP comparison, so it can't mask a detection failure.
                self.assertFalse(shop.marked(a, x, y))
                self.assertIsNone(shop.candidate(ROOT, None, f, a, x, y, (1,2,3)))
        page = self.scan("shoplow")
        self.assertEqual(len(page.cards), 6)
        self.assertFalse(self.inputs)

    def test_entry_from_old_filter_and_in_memory_intermediate_buttons(self):
        old, desired = self.image("shopf3"), self.image("shopf4")
        # Reconstruct the four reset/intermediate states from the on and off
        # buttons on these two pages. Do not write any frames to the tree.
        stars = []
        for count in range(4):
            frame = desired.copy()
            for star in range(count+1, 4):
                rect = self.layout.rect(f"filter.servant.rarity.{star}")
                region = np.s_[rect.y1:rect.y2, rect.x1:rect.x2]
                frame[region] = old[region]
            stars.append(frame)
        selected = self.image("shopfilter")
        empty = selected.copy()
        empty[405:489,517:767] = empty[405:489,835:1085]
        self.frames.extend([self.image("questtap")]*2 + [self.image("shop1")]*2)
        self.frames.extend([selected, selected, old, *stars, empty, selected])
        self.frames.extend([self.image("shoplow")]*2)
        self.job.open()
        self.assertFalse(self.frames)
        self.assertEqual(self.inputs, [
            (519,715), (1461,198), auto.box.FILTER_DRAG, (339,956),
            (1524,367), (1242,367), (960,367), auto.box.KIND_DRAG, (642,447), (1583,956)])

    def test_tail_has_no_clipped_row_and_scroll_jump_stops(self):
        first = self.scan("shopafter2")
        tail = self.scan("shopbottom")
        with self.assertRaises(shop.Stop):
            auto._overlap(first, tail)
        with self.assertRaises(shop.Stop):
            auto._check_tail(shop.v.normal(self.image("shopafter2")))
        auto._check_tail(shop.v.normal(self.image("shopbottom")))
        self.assertFalse(self.inputs)
        # Close the list, then the shop. A black transition must never
        # cause another tap before two verified quest-menu observations.
        self.frames.extend([self.image(n) for n in
                            ("shopbottom", "shopexit", "shopback", "questpost", "questpost")])
        self.job.leave()
        self.assertEqual(self.inputs, [(140, 65), (140, 65)])
        self.assertFalse(self.frames)

    def test_real_selection_review_done_and_sparse_tail(self):
        page = self.scan("shoplow")
        picked = list(page.cards.values())
        self.assertEqual([p.stars for p in picked], [1, 2, 1, 3, 2, 1])
        page.check(self.image("shopsel1"), self.classifier, picked[:1])
        review = self.image("shopreview")
        auto._review(review, self.classifier, self.readers, page, picked)
        # A different servant of the same rarity must fail even when all
        # stars, the quantity, the zero rare prisms and every badge match.
        swapped = picked.copy()
        swapped[0], swapped[2] = swapped[2], swapped[0]
        with self.assertRaises(shop.Stop):
            auto._review(review, self.classifier, self.readers, page, swapped)
        for changed in ("occupied", "warning"):
            damaged = review.copy()
            if changed == "occupied":
                damaged[160:215, 1250:1305] = 220
            else:
                damaged[796:808, 890:940] = (2, 2, 220)
            with self.assertRaises(shop.Stop):
                auto._review(damaged, self.classifier, self.readers, page, picked)
        with patch.object(self.readers, "box_rare_none", return_value=False):
            with self.assertRaises(shop.Stop):
                auto._review(review, self.classifier, self.readers, page, picked)
        self.assertFalse(self.scan("shopafter2").cards)
        tail = self.scan("shopbottom")
        self.assertTrue(tail.bottom)
        self.assertEqual((len(tail.prints), len(tail.cards)), (17, 0))
        self.assertTrue(self.job.has(self.image("shopexit"), "box.shop.title"))
        self.assertFalse(self.inputs)
        # Substitute only the missing intermediate selections. Exercise the
        # entire irreversible boundary on the real captured review and result.
        self.job.pick = Mock()
        page.check = Mock(return_value=shop.v.normal(self.image("shoplow")))
        self.frames.extend([self.image("shoplow")]*(len(picked) + 1))
        self.frames.extend([review]*3 + [self.image("shopdone")]*2 + [self.image("shopafter2")]*2)
        self.assertEqual(self.job.sell(page), 6)
        self.assertEqual(self.inputs, [DECIDE, YES, CLOSE])
        self.assertFalse(self.frames)


if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0], *args])
