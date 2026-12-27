"""Rotation confirmation tests. Optional --fixtures points at private CH screenshots."""
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch
import argparse
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start
entry = Start.prepare()
from Campaign import campaign, rotation_party
from witchalice.flows import party
from witchalice.flows.quest import QuestLoop, TaskError
from witchalice.flows.support import SupportPick
from witchalice.waiting import FakeClock, Cancel, Cancelled


def make_loop(team):
    # Use real QuestLoop methods without binding an account, session or worker.
    loop = object.__new__(QuestLoop)
    loop.team, loop.clock, loop.cancel = team, FakeClock(), Cancel()
    loop.device, loop.log, loop.layout, loop.readers = Mock(), Mock(), Mock(), Mock()
    loop.classifier = Mock()
    loop.classifier.classify.return_value = ("party", 1)
    loop.templates = loop.classifier.templates
    loop._handle, loop._read_cards, loop._feed, loop._teapot = Mock(), Mock(), Mock(), Mock()
    return loop


class TestParty(unittest.TestCase):
    def setUp(self):
        team = replace(campaign._expected(), party=3)
        q = self.loop = make_loop(team)
        q.readers.party.return_value = 3
        q.support = SupportPick(team.support.servant, figures=(1,))
        q._support_wrong = Mock(return_value=(None, 2))
        q._rotation_formation = [
            None if i == 2 else party.Place(servant=name, figures=(1,), ce=ce, ce_strips=(1,) if ce else ())
            for i, (name, ce) in enumerate(zip(team.servants, team.ces), 1)]
        self.read, self.feed, self.teapot = q._read_cards, q._feed, q._teapot
        self.slot = self.enterContext(patch.object(party, "support_place", return_value=2))
        self.figure = self.enterContext(patch.object(party, "figure_shown", return_value=.94))
        self.strip = self.enterContext(patch.object(party, "strip_shown", return_value=True))
        self.enterContext(patch.object(party, "strip_picture", side_effect=lambda picture: picture))
        rotation_party.bind_party(q, ROOT)

    def denied(self, fn):
        with self.assertRaises(TaskError) as stop:
            fn()
        self.assertEqual(stop.exception.code, "party.stuck")
        self.assertFalse(self.loop._rotation_verified)
        self.teapot.assert_not_called()

    def test_new_support_invalidates_previous_confirmation(self):
        q = self.loop
        q._read_cards()
        q._teapot("party")
        self.assertTrue(q._rotation_verified)
        self.assertEqual(self.figure.call_count, 5)
        self.assertEqual(self.strip.call_count, 4)
        self.assertEqual(q._support_wrong.call_count, 1)
        q._handle("support.list", None, True, False)
        self.teapot.reset_mock()
        q._support_wrong.return_value = ("servant", 2)
        self.denied(lambda: q._teapot("party"))

    def test_wrong_preset_or_borrowed_slot(self):
        q = self.loop
        q.readers.party.return_value = None
        self.denied(q._read_cards)
        q.readers.party.return_value = 4
        self.denied(q._read_cards)
        q.readers.party.return_value = 3
        self.slot.return_value = 4
        self.denied(q._read_cards)
        self.read.assert_not_called()

    def test_mismatch_blocks_feeding_and_launch(self):
        q = self.loop
        self.figure.side_effect = lambda _, layout, i, pictures: .2 if i == 6 else .98
        self.denied(q._feed)
        self.feed.assert_not_called()
        self.figure.side_effect = None
        q._feed()
        self.feed.assert_called_once()
        self.strip.return_value = False
        self.denied(lambda: q._teapot("party"))

    def test_missing_templates(self):
        q = self.loop
        q._rotation_formation[4] = replace(q._rotation_formation[4], ce_strips=())
        self.denied(q._read_cards)
        q.device.screenshot.assert_not_called()

    def test_grand_slots_and_missing_support_ce(self):
        q = self.loop
        ce = q.team.ces[0]
        q.team = replace(q.team, party="grand", grand_ces=((ce, None, "reward"),))
        q._rotation_formation[0] = replace(q._rotation_formation[0], grand_slots=((1,), (), (3,)))
        q._grand_ces_seen = Mock(return_value=False)
        self.denied(q._read_cards)
        self.assertEqual(q._grand_ces_seen.call_args.args[1:], (1, [(1,), (3,)]))
        q.team = replace(q.team, support=replace(q.team.support, ce="missing"))
        self.denied(q._read_cards)
        self.assertEqual(q._grand_ces_seen.call_count, 1)

    def test_unsettled_then_ready_or_cancelled(self):
        q = self.loop
        q.classifier.classify.side_effect = [("party.edit", 1), ("party", 1)]
        q._read_cards()
        self.assertTrue(q._rotation_verified)
        q.cancel.set()
        with self.assertRaises(Cancelled):
            q._teapot("party")
        self.teapot.assert_not_called()


def replay(folder):
    import numpy as np
    import cv2 as cv
    from witchalice.device import to_design
    from witchalice.layout import Layout
    from witchalice.screens.classify import Classifier
    from witchalice.vision.readers import Readers

    with TemporaryDirectory() as tmp:
        app = Start.offline(entry, Path(tmp))
        try:
            assert not app.store.snapshot()["devices"]
            app.atlas.fetch = Mock(side_effect=AssertionError("Offline fixture needs cached images"))
            team = campaign._expected()
            layout, classifier, readers = Layout.load("CH"), Classifier.load("CH"), Readers.load("CH")
            places = app._formation(team)
            support = app.teams.pick(team, spec=readers.spec["support"])
            for name, medusa in [("go_mparty.png", False), ("go_party_pre.png", True)]:
                frame = to_design(cv.imdecode(np.fromfile(folder / name, np.uint8), 1))
                loop = make_loop(team)
                loop._rotation_formation, loop.support = places, support
                loop.layout, loop.classifier, loop.templates, loop.readers = layout, classifier, classifier.templates, readers
                loop.device.screenshot.side_effect = lambda: frame.copy()
                rotation_party.bind_party(loop, ROOT, medusa=medusa)
                loop._teapot("party")
                assert loop._rotation_verified
                loop._handle("support.list", None, True, False)
                if medusa:
                    frame[840:890, 488:620] = 0  # Campaign-specific attack panel
                else:
                    x1, y1, x2, y2 = layout.rect("party.ce.5").scaled(1)
                    frame[y1:y2, x1:x2] = 0
                try:
                    loop._teapot("party")
                except TaskError as exc:
                    assert exc.code == "party.stuck" and not loop._rotation_verified
                else:
                    raise AssertionError("Invalidated frame passed")
                print("OK | CH party, positive and negative checks |", name)
            app.atlas.fetch.assert_not_called()
        finally:
            app.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixtures", type=Path)
    args, remaining = parser.parse_known_args()
    tests = unittest.main(argv=[sys.argv[0], *remaining], exit=False)
    if not tests.result.wasSuccessful():
        raise SystemExit(1)
    if args.fixtures:
        replay(args.fixtures)
