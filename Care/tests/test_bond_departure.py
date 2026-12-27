"""CH short-lived bond-up overlay. Synthetic frames plus optional local replay."""
from itertools import chain, repeat
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import cv2 as cv
import numpy as np
from care import bondbanner as bb, integration
from witchalice.device import to_design
from witchalice.files.team import Team
from witchalice.flows import quest
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.vision.ocr import DigitOCR, MODEL_FILE
from witchalice.vision.readers import Readers
from witchalice.waiting import Cancel, FakeClock


ROOT = Path(__file__).resolve().parents[2]
SAMPLES = Path(os.environ.get("FGO_CARE_FIXTURES", ROOT / "Care/samples"))
CAPTURE = Path(os.environ.get("FGO_BOND_REPLAY", SAMPLES / "bond-replay"))
MODEL = ROOT / "assets/data/ocr" / MODEL_FILE


class Departure(unittest.TestCase):
    def setUp(self):
        self.own = (1, 3, 4, 5, 6)
        self.loop = SimpleNamespace(
            readers=Readers.load("CH"), team=SimpleNamespace(support_place=2),
            _own_places=lambda: self.own, max_seen=set(), bond_full=[], _care_ids={5: 51},
            _care_stars={5: 4}, _care_known_eights={5}, _care_unread_nines={},
            device=Mock(), cancel=Mock(), clock=Mock(), templates=Mock())
        self.loop.templates.present.side_effect = lambda a, key: key == "bond.banner"
        self.state = bb._Round(self.own, {5: None}, {5: 51}, banner=True)
        self.first = np.zeros((1080, 1920, 3), np.uint8)
        self.second = self.first.copy()
        self.second[630:845, :, 0] = np.arange(215, dtype=np.uint8)[:, None]
        self.loop.device.screenshot.return_value = self.second
        spec = self.loop.readers.spec["results"]["columns"]
        grid = spec["gems"]["grid"]
        self.x = x = round(spec["first"] + 3*spec["pitch"])
        for i in range(10):
            px = round(x + grid["dx"] + (i%5)*grid["pitch"])
            y = grid["rows"][i//5]
            self.first[y-11:y+11, px-13:px+14] = (20, 190, 240) if i < 9 else 60
        self.enterContext(patch.object(bb.bondprogress, "growth", return_value={51: (700000, 980000, 1320000)}))
        self.badge = self.enterContext(patch.object(bb, "_badge", return_value=True))
        self.gain = self.enterContext(patch.object(bb, "_displayed_gain", return_value=(4000, 1500)))
        self.number = self.enterContext(patch.object(self.loop.readers, "_number", return_value=339000))

    def check(self, expected):
        bb._pair(self.loop, self.state, self.first, Mock())
        self.assertEqual(self.state.confirmed, expected)
        self.assertEqual(self.state.unchanged, {})
        self.loop.device.tap.assert_not_called()

    def test_unknown_next_needs_known_eight_and_exact_growth(self):
        self.check({5: 339000})
        self.state.confirmed.clear()
        self.loop._care_known_eights.clear()
        self.check({})
        self.state.before[5] = 4501
        self.check({})
        self.state.before[5] = 4500
        self.check({5: 339000})

    def test_reject_missing_badge_or_incomplete_ninth_or_lit_tenth(self):
        self.badge.return_value = False
        self.check({})
        self.badge.return_value = True
        original = self.first.copy()
        for x, y, color in ((46, 654, 70), (202, 706, 70), (240, 706, (20, 190, 240))):
            self.first[:] = original
            self.first[y-3:y+4, self.x+x-3:self.x+x+4] = color
            self.check({})

    def test_reject_unreadable_gain_implausible_next_alias_and_missed_panels(self):
        self.gain.return_value = None
        self.check({})
        self.gain.return_value = (4000, 1500)
        for value in (None, 344000, 334500, 275000):
            self.number.return_value = value
            self.check({})
        self.number.return_value = 339000
        self.loop._care_ids[6] = 51
        self.check({})
        del self.loop._care_ids[6]
        self.loop._care_unread_nines[5] = 1
        self.check({})

    def test_second_frame_must_be_an_independent_match_or_verified_departure(self):
        for frame in (self.first, self.first.view(), np.zeros_like(self.first)):
            self.loop.device.screenshot.return_value = frame
            self.check({})
        self.loop.device.screenshot.return_value = self.first.copy()
        self.number.side_effect = [339000, 339001]
        self.check({})
        self.number.side_effect = None
        self.check({5: 339000})


@unittest.skipUnless((CAPTURE / "s047.png").is_file() and MODEL.is_file(), "Private CH result replay")
class Capture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cl = Classifier.load("CH")
        cls.reader = Readers.load("CH")
        cls.reader.ocr = DigitOCR(str(MODEL))
        cls.layout = Layout.load("CH")
        integration.install(ROOT)

    @staticmethod
    def shot(i):
        data = np.fromfile(CAPTURE / f"s{i:03d}.png", np.uint8)
        return to_design(cv.imdecode(data, cv.IMREAD_COLOR))

    def replay(self, frame, old=None):
        team = Team("offline", "CH", "grand", None, 5, support_place=2, servants=tuple("甲乙丙丁戊己"))
        frames = chain([self.shot(48)], repeat(self.shot(49)))
        device = SimpleNamespace(tap=Mock(), screenshot=Mock(side_effect=frames))
        ids = {name: (str(1102200 if i == 5 else i), 4 if i == 5 else 5)
               for i, name in enumerate("甲乙丙丁戊己", 1)}
        with patch.object(integration, "_catalog", return_value=ids):
            q = quest.QuestLoop(device, self.layout, self.cl, self.reader, team, Cancel(), FakeClock(), Mock())
            q.uncapped = True
            q._care_known_eights = {5}
            q._care_progress = {5: (8, old)} if old is not None else {}
            q._care_post["nine"] = "replace"
            q._handle(self.cl.classify(frame)[0], frame, True, False)
            q._handle("drops", self.shot(49), True, False)
        self.assertEqual(q.result.runs, 1)
        self.assertFalse(q.to_feed)
        self.assertEqual(q.bond_full, [5])
        return q

    def test_read_badge_before_it_disappears(self):
        frame = self.shot(47)
        q = self.replay(frame)
        self.assertEqual([i for i in range(5) if bb._badge(q, frame, i)], [3])
        self.assertEqual(q._era_nine, {5})
        self.assertEqual(q._care_progress[5][0], 9)
        self.assertEqual(sum(c.args[0] == "bond" for c in q.log.call_args_list), 1)
        self.assertNotIn("未能确认", q._care_reasons[5])

    def test_incomplete_badge_or_disagreeing_previous_next_never_grants_a_swap(self):
        frame = self.shot(47)
        masked = frame.copy()
        masked[510:555, 1190:1243] = 0
        for q in (self.replay(masked), self.replay(frame, old=1)):
            self.assertFalse(getattr(q, "_era_nine", None))
            self.assertIn("核对", q._care_reasons[5])
