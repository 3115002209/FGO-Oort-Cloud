"""Synthetic CH NEXT rows. No player data, screenshots or OCR models."""
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

import numpy as np

from care import bondbanner as bb
from witchalice.vision.readers import Readers


GOLD = (20, 190, 240)


class ShortNext(TestCase):
    def setUp(self):
        reader = Readers.load("CH")
        self.number = self.enterContext(patch.object(reader, "_number"))
        self.loop = SimpleNamespace(
            readers=reader, team=SimpleNamespace(support_place=1), templates=Mock(),
            _own_places=lambda: (2, 3, 4, 5, 6), max_seen=set(), bond_full=[],
            _care_ids={5: 51, 6: 61}, _care_unread_nines={},
            device=Mock(), cancel=Mock(), clock=Mock())
        self.frame = np.zeros((1080, 1920, 3), dtype=np.uint8)
        spec = reader.spec["results"]["columns"]
        for col in (3, 4):
            left = spec["first"] + col * spec["pitch"]
            for i in range(10):
                x = round(left + 46 + (i % 5) * 48.5)
                y = (654, 706)[i // 5]
                self.frame[y-6:y+7, x-6:x+7] = GOLD if i < 9 else 70
        self.x = round(left)
        band = self.frame[786:846, self.x:self.x+300]
        # Three letter boxes, a complete T, digit, low comma and three digits.
        for a, b in ((4, 38), (41, 72), (75, 111), (158, 186),
                     (197, 226), (227, 255), (258, 285)):
            band[8:46, a:b] = GOLD
        band[8:13, 113:146] = GOLD
        band[13:46, 126:133] = GOLD
        band[38:54, 187:195] = GOLD
        self.state = bb._Round(self.loop._own_places(), {6: 9800}, {6: 61}, banner=True)

    def test_only_retry_missing_value_and_keep_right_edge(self):
        for original in (12345, 123456, 0):
            self.number.side_effect = [original]
            result = bb._read(self.loop, self.state, self.frame)
            self.assertEqual(result, {6: (9, original, True)} if original else {})
        self.number.side_effect = [None, 4600]
        self.assertEqual(bb._read(self.loop, self.state, self.frame), {6: (9, 4600, True)})
        self.assertEqual(self.number.call_args.args[1], [self.x+152, 786, self.x+294, 846])

    def test_reject_bad_ocr_length(self):
        for value in (None, 999, 10000, True):
            self.number.side_effect = [None, value]
            self.assertFalse(bb._read(self.loop, self.state, self.frame))

    def test_never_crop_an_ambiguous_row(self):
        for reason, y, x in (
            ("missing label", slice(None), slice(4, 38)),
            ("broken top", slice(8, 13), slice(113, 125)),
            ("damaged stem", slice(23, 26), slice(126, 132)),
            ("large gap", slice(None), slice(158, 166)),
            ("missing comma", slice(None), slice(187, 195)),
            ("five digits", slice(None), slice(171, 173)),
            ("last digit clipped", slice(None), slice(278, 285)),
        ):
            with self.subTest(reason=reason):
                frame = self.frame.copy()
                frame[786:846, self.x:self.x+300][y, x] = 0
                self.number.side_effect = [None, 4600]
                self.number.reset_mock()
                self.assertFalse(bb._read(self.loop, self.state, frame))
                self.number.assert_called_once()

    def test_banner_still_needs_stable_pair_and_exact_gain(self):
        limits = {51: (700000, 980000, 1320000), 61: (600000, 900000, 1215000)}
        self.enterContext(patch.object(bb.bondprogress, "growth", return_value=limits))
        gain = self.enterContext(patch.object(bb, "_displayed_gain"))
        for second, bonus, expected in ((4601, 1200, {}), (4600, 1201, {}), (4600, 1200, {6: 4600})):
            with self.subTest(second=second, bonus=bonus):
                state = bb._Round(self.loop._own_places(), {5: 3000, 6: 9800},
                                  self.loop._care_ids.copy(), banner=True)
                self.loop.device.screenshot.return_value = self.frame.copy()
                self.number.side_effect = [335000, None, 4600, 335000, None, second]
                gain.return_value = (4000, bonus)
                bb._pair(self.loop, state, self.frame, Mock())
                self.assertEqual(state.confirmed, {5: 335000})
                self.assertEqual(state.unchanged, expected)
                self.assertEqual(state.banner_partial, expected)
