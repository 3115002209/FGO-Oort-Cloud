"""CH party strip tests. Optional --fixtures DIR reads only two local party images."""
import argparse
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import engine
engine.prepare(ROOT)
import cv2 as cv
import numpy as np
from witchalice.device import to_design
from witchalice.flows import party
from witchalice.flows.quest import QuestLoop, TaskError
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from Campaign import safety
from Campaign.party_gear import empty_slots

parser = argparse.ArgumentParser(add_help=False)
parser.add_argument("--fixtures", type=Path)
options, args = parser.parse_known_args()


def recorded(filename):
    return cv.imdecode(np.frombuffer((options.fixtures / filename).read_bytes(), np.uint8),
                       cv.IMREAD_COLOR)


def draw(frame, x, *, occupied=True, emblem=True, offset=0):
    # Draw in full-screen coordinates, without accessing the detector's mask.
    frame[656:780, x-135:x+135] = 84
    if emblem:
        for y, ink in ((703, 115), (729, 132)):
            pts = [(x+offset, y-27), (x+offset+22, y), (x+offset, y+27),
                   (x+offset-22, y), (x+offset, y-27)]
            for a, b in zip(pts, pts[1:]):
                cv.line(frame, a, b, (ink,)*3, 5, cv.LINE_AA)
    if occupied:
        cv.putText(frame, "90", (x-120,814), cv.FONT_HERSHEY_SIMPLEX, .9, (250,)*3, 2)
        for i in range(5):
            left = x - 19 + 31*i
            frame[787:823, left:left+27] = (20, 190, 40) if not i else (160, 35, 15)


class Gear(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.layout = Layout.load("CH")

    def setUp(self):
        self.frame = np.zeros((1080,1920,3), np.uint8)

    def test_all_places_with_unequal_gap_and_no_input_mutation(self):
        for x in (201,501,801,1123,1423,1723):
            draw(self.frame, x)
        self.frame.flags.writeable = False
        self.assertEqual(empty_slots(self.frame, self.layout), (1,2,3,4,5,6))

    def test_ambiguous_cards_vacant_positions_and_hidden_icons_are_ignored(self):
        draw(self.frame, 201, occupied=False)
        draw(self.frame, 501, emblem=False)
        draw(self.frame, 801, offset=15)
        draw(self.frame, 1123)
        self.frame[785:826,982:1097] = 0
        draw(self.frame, 1423)
        self.frame[785:826,1402:1433] = 0
        draw(self.frame, 1723)
        self.frame[656:780,1582:1864,2] += 60
        self.assertEqual(empty_slots(self.frame, self.layout), ())

    def test_unsupported_layout_shapes_and_server(self):
        draw(self.frame, 501)
        bad = SimpleNamespace(server="CH", rect=lambda key: SimpleNamespace(scaled=lambda n: (0,0,1,1)))
        for layout in (None, bad, SimpleNamespace(server="JP")):
            self.assertEqual(empty_slots(self.frame, layout), ())
        for frame in (None, self.frame[20:], self.frame[:,:,0], self.frame.astype(np.int16)):
            self.assertEqual(empty_slots(frame, self.layout), ())

    @unittest.skipUnless(options.fixtures, "optional local CH recording")
    def test_recorded_empty_and_equipped_slots(self):
        for filename, expected in (("partyverified.png", (2,6)), ("realparty.png", (6,))):
            raw = recorded(filename)
            for frame in (raw, to_design(raw)):
                self.assertEqual(empty_slots(frame, self.layout), expected)
                # An equipped CE with dark art must still count as occupied.
                full = to_design(raw).copy()
                for slot in expected:
                    left, top, right, bottom = self.layout.rect(f"party.ce.{slot}").scaled(1)
                    full[top:bottom, left:right] = full[top:bottom, 60:342]
                self.assertEqual(empty_slots(full, self.layout), ())


class StartGuard(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        safety.install()
        cls.layout = Layout.load("CH")

    def setUp(self):
        self.empty = np.zeros((1080,1920,3), np.uint8)
        draw(self.empty, 501)
        draw(self.empty, 1723)

    def loop(self, *frames, edit=False):
        # Run the actual party branch and _leave, replacing all game I/O.
        loop = QuestLoop.__new__(QuestLoop)
        loop.team = SimpleNamespace(server="CH", party=3, edit_party=edit, support_place=1,
                                    servants=("助战","乙","丙","丁","戊","己"),
                                    ces=("助战礼装","羁绊礼装",None,None,None,"后排礼装"),
                                    grand_ces=())
        loop.layout = self.layout
        loop.device = SimpleNamespace(screenshot=Mock(side_effect=frames))
        loop.cancel, loop.clock = Mock(), Mock()
        loop.templates = Mock()
        loop.classifier = Mock()
        loop.classifier.classify.return_value = ("party", 1.)
        loop.leave = loop.party_fixed = False
        loop.party_switched = loop.party_checked = loop.cards_read = True
        loop.search = loop.mystic = loop.support = loop.party_retried = None
        loop.to_feed, loop.to_swap = [], {}
        loop.formation = (object(),) if edit else None
        loop._edit_party = Mock(return_value=True)
        loop._started, loop._teapot, loop._leave_point = Mock(), Mock(), Mock()
        return loop

    def blocked(self, loop, *positions):
        with self.assertRaises(TaskError) as error:
            loop._handle("party", self.empty, False, False)
        self.assertEqual(error.exception.code, "party.stuck")
        for i in range(1,7):
            self.assertEqual(f"第 {i} 位" in error.exception.detail, i in positions)
        self.assertEqual(loop.device.screenshot.call_count, 2)
        loop.clock.sleep.assert_called_once_with(.30, loop.cancel)
        loop._leave_point.assert_not_called()
        loop._started.assert_not_called()

    @patch.object(party, "support_place", return_value=1)
    def test_both_edit_modes_check_only_after_party_setup(self, _):
        for edit in (True, False):
            loop = self.loop(self.empty, self.empty.copy(), edit=edit)
            loop.party_checked = False
            self.blocked(loop, 2, 6)
            self.assertEqual(loop._edit_party.called, edit)
            loop._teapot.assert_called_once_with("party")

    def test_initial_vacancy_filled_by_editor_and_retry_before_start(self):
        for done in (True, False):
            loop = self.loop(np.zeros_like(self.empty), edit=True)
            loop.party_checked = False
            loop._edit_party.return_value = done
            loop._handle("party", self.empty, False, False)
            loop._edit_party.assert_called_once()
            self.assertEqual(loop.device.screenshot.call_count, int(done))
            self.assertEqual(loop._leave_point.called, done)
            self.assertEqual(loop._started.called, done)

    def test_no_sampling_for_other_actions_or_unspecified_and_grand_slots(self):
        loop = self.loop()
        for button, page in (("party.edit.decide","party.edit"), ("nav.back","party"),
                             ("party.start","party.edit")):
            loop._leave(button, page, every=6)
        loop.team.ces = ("助战礼装",None,"  ","冠位礼装","无从者",None)
        loop.team.servants = ("助战","乙","丙","丁",None,"己")
        loop.team.grand_ces = (None,None,None,("冠位礼装","羁绊",None))
        loop._leave("party.start", "party", 8)
        loop.team.ces = ("助战礼装","乙")
        loop.party_fixed = True
        loop._leave("party.start", "party")
        loop.party_fixed = False
        loop.team.server = "JP"
        loop._leave("party.start", "party")
        loop.device.screenshot.assert_not_called()
        self.assertEqual(loop._leave_point.call_count, 6)

    @patch.object(party, "support_place", return_value=2)
    def test_excludes_configured_and_actual_support(self, _):
        loop = self.loop(self.empty, self.empty)
        self.blocked(loop, 6)
        loop = self.loop(self.empty)
        loop.team.support_place = 6
        loop._leave("party.start", "party", 7)
        loop._leave_point.assert_called_once_with(self.layout.rect("party.start").center,
                                                  "party", what="party.start", every=7)

    def test_transitions_disappearing_vacancies_swaps_and_unknown_support(self):
        swapped = self.empty.copy()
        swapped[340:520,660:942] = 230
        for frame, page, support in ((self.empty,"party.edit",1), (self.empty,"party",None),
                                     (self.empty,"party",3), (swapped,"party",1),
                                     (np.zeros_like(self.empty),"party",1)):
            loop = self.loop(self.empty, frame)
            loop.classifier.classify.side_effect = [("party",1.), (page,1.)]
            with patch.object(party, "support_place", side_effect=[1,support]):
                loop._leave("party.start", "party")
            loop._leave_point.assert_called_once()

    @unittest.skipUnless(options.fixtures, "optional local CH recording")
    def test_native_party_and_support_recognition_before_start(self):
        classifier = Classifier.load("CH")
        a, b = recorded("partyverified.png"), recorded("realparty.png")
        for first, second, missing in ((a,a,(2,6)), (b,b,(6,)), (a,b,())):
            loop = self.loop(first, second)
            loop.classifier, loop.templates = classifier, classifier.templates
            if missing:
                self.blocked(loop, *missing)
            else:
                loop.team.ces = (None,)*5 + ("后排礼装",)
                loop._leave("party.start", "party")
                loop._leave_point.assert_called_once()


if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0], *args])
