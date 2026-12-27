"""Synthetic short NEXT rows on ordinary CH results. No player fixtures."""
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

import numpy as np
from care import bondbanner as bb
from witchalice.vision.readers import Readers


class ShortSettlement(TestCase):
    def setUp(self):
        reader = Readers.load("CH")
        self.number = self.enterContext(patch.object(reader, "_number"))
        self.gain = self.enterContext(patch.object(bb, "_displayed_gain", return_value=(3000, 1400)))
        templates = Mock()
        templates.present.side_effect = lambda _, key: key == "results.bond.title"
        self.loop = SimpleNamespace(
            readers=reader, templates=templates, team=SimpleNamespace(server="CH", support_place=3),
            _own_places=lambda: (1, 2, 4, 5, 6), _care_bond=True, max_seen=set(), bond_full=set(),
            _care_ids={1: 11, 2: 22, 4: 44, 5: 55, 6: 66}, _care_progress={1: (6, 16800)},
            _care_unread_nines={}, device=Mock())
        self.frame = np.zeros((1080, 1920, 3), dtype=np.uint8)
        self.row = dict(level=6, cap=10, max=False, fill=None)
        self.read = ([None, 7, 8, 9, 10], [self.row, None, None, None, None])
        self.draw(0, 5)

    def draw(self, col, size):
        left = bb._column(self.loop, col)
        band = self.frame[786:846, left:left+300]
        band[:] = 0
        gold = (20, 190, 240)
        if size == 5:
            bars = ((2, 32), (35, 66), (68, 100), (145, 163), (167, 193),
                    (204, 231), (234, 259), (261, 287))
            tx, comma = 103, 195
        else:
            bars = ((5, 37), (40, 72), (75, 111), (158, 186),
                    (197, 225), (228, 255), (258, 285))
            tx, comma = 114, 188
        for a, b in bars:
            band[8:46, a:b] = gold
        band[8:13, tx:tx+31] = gold
        band[13:46, tx+12:tx+19] = gold
        band[38:54, comma:comma+7] = gold
        return band

    def recover(self):
        return bb._recover_short_next(self.loop, self.frame, self.read)

    def tearDown(self):
        self.loop.device.tap.assert_not_called()
        self.loop.device.screenshot.assert_not_called()

    def test_both_layouts_and_trimmed_last_column(self):
        self.draw(4, 4)
        self.loop._care_progress[6] = (11, 9300)
        self.read[1][4] = dict(level=11, cap=12, max=False, fill=None)
        self.read[0].pop()
        self.number.side_effect = [12400, 12400, 4900, 4900]
        recovered, levels = self.recover()
        self.assertIs(levels, self.read[1])
        self.assertEqual(recovered, [12400, 7, 8, 9, 4900])
        self.assertEqual(self.read[0], [None, 7, 8, 9])
        self.assertEqual([call.args[-1] for call in self.gain.call_args_list], [0, 4])
        x = bb._column(self.loop, 0)
        self.assertEqual([call.args[1] for call in self.number.call_args_list[:2]],
                         [[x+139, 786, x+291, 846], [x+139, 786, x+293, 846]])

    def test_each_gain_is_local_and_the_previous_rank_must_match(self):
        self.draw(2, 4)
        self.read[0][2] = None
        self.read[1][2] = dict(self.row)
        self.loop._care_progress[4] = (6, 9300)
        self.number.side_effect = [12400, 12400, 4900, 4900]
        self.gain.side_effect = [(3000, 1401), (3000, 1400)]
        self.assertEqual(self.recover()[0], [None, 7, 4900, 9, 10])
        self.loop._care_progress = {1: (5, 16800)}
        self.assertIs(self.recover(), self.read)

    def test_disagreeing_votes_bad_lengths_missing_values_and_no_gain(self):
        for pair in ((12400, 12300), (12400, None), (True, True), (None, None), (4900, 4900)):
            self.number.side_effect = pair
            self.assertIs(self.recover(), self.read)
        self.number.side_effect = [12400, 12400]
        self.gain.return_value = None
        self.assertIs(self.recover(), self.read)

    def test_extra_one_only_on_a_proven_four_digit_same_rank_increase(self):
        # The fourth result belongs to place 5, across the support slot.
        self.draw(3, 4)
        self.loop._care_progress = {5: (8, 17911)}
        self.loop._care_stars = {5: 5}
        self.row["level"] = 8
        self.read = ([29, 7, 8, 19486, 10], [None, None, None, self.row, None])
        self.gain.return_value = (5436, 2989)
        self.number.side_effect = [9486, 9486]
        values, levels = self.recover()
        self.assertEqual(values, [29, 7, 8, 9486, 10])
        self.assertIs(levels, self.read[1])
        self.assertEqual(self.read[0][3], 19486)
        self.assertEqual(self.loop._care_progress, {5: (8, 17911)})
        self.gain.assert_called_once_with(self.loop, self.frame, 3)
        x = bb._column(self.loop, 3)
        self.assertEqual([c.args[1] for c in self.number.call_args_list],
                         [[x+151, 786, x+289, 846], [x+151, 786, x+291, 846]])

    def test_no_overwrite_for_another_prefix_bad_votes_or_wrong_gain(self):
        self.draw(0, 4)
        self.loop._care_progress = {1: (6, 17911)}
        self.read[0][0] = 19486
        self.gain.return_value = (5436, 2989)
        for votes in ((9486, 9485), (9486, None), (9485, 9485), (None, None)):
            self.number.side_effect = votes
            self.assertIs(self.recover(), self.read)
        self.number.side_effect = None
        self.number.return_value = 9486
        for gain in (None, (5436, 2988), (5436, 2990)):
            self.gain.return_value = gain
            self.assertIs(self.recover(), self.read)
        self.gain.return_value = (3000, 1212)
        self.loop._care_progress[1] = (6, 17910)  # exactly two gains
        self.assertIs(self.recover(), self.read)
        self.loop._care_progress[1] = (6, 17911)
        self.gain.return_value = (5436, 2989)
        for native in (19485, 29486, 194860, 19486.0, True):
            self.read[0][0] = native
            self.assertIs(self.recover(), self.read)
        self.read[0][0] = 19486
        self.draw(0, 5)
        self.assertIs(self.recover(), self.read)

    def test_extra_one_does_not_bypass_normal_read_or_protection(self):
        self.draw(0, 4)
        self.read[0][0] = 19486
        self.number.return_value = 9486
        for old in (19486, 20000):
            self.loop._care_progress[1] = (6, old)
            self.gain.return_value = (7000, old-9486-7000)
            self.assertIs(self.recover(), self.read)
        self.loop._care_progress[1] = (6, 17911)
        self.gain.return_value = (5436, 2989)
        for change in ({"level": 7}, {"level": 5}, {"max": True}, {"cap": 6}):
            with patch.dict(self.row, change):
                self.assertIs(self.recover(), self.read)
        with patch.object(bb, "_moving_badge", return_value=True):
            self.assertIs(self.recover(), self.read)
        for changes in (dict(max_seen={0}), dict(bond_full={1}), dict(_care_unread_nines={1: 1}),
                        dict(_care_progress={2: (6, 17911)})):
            with patch.dict(vars(self.loop), changes):
                self.assertIs(self.recover(), self.read)
        self.number.assert_not_called()
        self.gain.assert_not_called()

    def test_same_progression_before_a_true_promotion(self):
        self.loop._care_stars = {1: 5}
        self.loop._care_progress = {1: (5, 16800)}
        self.number.return_value = 12400
        values, rows = self.recover()
        self.assertEqual((values[0], rows[0]["level"]), (12400, 5))
        self.assertEqual(self.row["level"], 6)
        self.read[0][0] = 12400
        self.assertEqual(self.recover()[1][0]["level"], 5)
        self.read[0][0] = 300000
        self.assertIs(self.recover(), self.read)
        self.read[0][0] = 12400
        with patch.object(bb, "_moving_badge", return_value=True):
            self.assertIs(self.recover(), self.read)
        self.loop._care_progress = {1: (8, 16800)}
        with patch.dict(self.row, level=9):
            self.assertIs(self.recover(), self.read)

    def test_missing_settlement_requires_a_half_filled_gem_for_two_gains(self):
        self.loop._care_stars = {1: 4}
        self.loop._care_progress = {1: (7, 185000)}
        self.row["level"] = 8
        self.read[0][0] = 176200
        self.assertIs(self.recover(), self.read)
        grid = self.loop.readers.spec["results"]["columns"]["gems"]["grid"]
        x = round(bb._column(self.loop, 0) + grid["dx"] + 2 * grid["pitch"])
        y = grid["rows"][1]
        self.frame[y-2:y+3, x-10:x+1] = (15, 175, 20)
        self.frame[y-2:y+3, x+1:x+12] = (45, 45, 45)
        self.assertEqual(self.recover()[1][0]["level"], 7)
        self.read[0][0] = 176199
        self.assertIs(self.recover(), self.read)
        self.read[0][0] = 176200
        self.frame[y-2:y+3, x+1:x+12] = (15, 175, 20)
        self.assertIs(self.recover(), self.read)

    def test_gap_is_excluded_from_roster_and_recovered_for_one_same_servant(self):
        self.loop._care_stars = {1: 4}
        self.loop._care_progress = {1: (7, 180000)}
        self.read[1][0] = None
        self.read[0][0] = 175600
        values, rows = bb.bondprogress.resolve(self.loop, self.read)
        self.assertIsNone(values[0])
        self.assertIsNone(rows[0])
        self.assertNotIn(1, self.loop._care_progress)
        self.assertEqual(self.read[0][0], 175600)
        self.read[1][0] = dict(level=8, cap=10, max=False)
        self.read[0][0] = 171200
        with patch.object(bb, "_half_gem", return_value=False):
            self.assertIs(self.recover(), self.read)
        with patch.object(bb, "_half_gem", return_value=True):
            for changes in (dict(_care_ids={1:12}), dict(_care_stars={1:5}),
                            dict(_care_known_eights={1}), dict(_care_unread_nines={1:1}),
                            dict(max_seen={0}), dict(bond_full={1})):
                with self.subTest(changes=changes), patch.dict(vars(self.loop), changes):
                    self.assertIs(self.recover(), self.read)
            for value in (175600, 171201, 320000, None):
                self.read[0][0] = value
                self.assertIs(self.recover(), self.read)
            self.read[0][0] = 171200
            with patch.object(bb, "_moving_badge", return_value=True):
                self.assertIs(self.recover(), self.read)
            with patch.dict(self.read[1][0], level=9):
                self.assertIs(self.recover(), self.read)
            with patch.dict(self.read[1][0], level=15, cap=15, max=True):
                self.assertIs(self.recover(), self.read)
            values, rows = bb.bondprogress.resolve(self.loop, self.recover())
        self.assertEqual((values[0], rows[0]["level"]), (171200, 7))
        self.assertEqual(self.loop._care_progress, {1: (7, 171200)})
        self.assertEqual(self.loop._care_early_gap, {})

    def test_trimmed_next_drops_both_fields_and_expires_after_one_panel(self):
        self.loop._care_stars = {6: 5}
        self.loop._care_progress = {6: (6, 94000)}
        self.read[1][4] = dict(level=7, cap=10, max=False)
        self.read[0].pop()
        values, rows = bb.bondprogress.resolve(self.loop, self.read)
        self.assertEqual(len(values), 4)
        self.assertIsNone(rows[4])
        self.assertEqual(self.read[1][4]["level"], 7)
        self.assertEqual(self.loop._care_early_gap[6], (66, 5, 6, 94000))
        bb.bondprogress.resolve(self.loop, self.read)
        self.assertEqual(self.loop._care_early_gap, {})

    def test_empty_next_and_supplemental_event_keep_only_the_real_gap(self):
        self.loop._care_stars = {1: 4, 2: 4}
        self.loop._care_progress = {1: (7, 180000), 2: (8, 3000)}
        self.row["level"] = 8
        _, rows = bb.bondprogress.resolve(self.loop, ([], self.read[1]))
        self.assertIsNone(rows[0])
        self.assertEqual(self.loop._care_progress, {2: (8, 3000)})
        self.loop._care_banner = bb._Round(self.loop._own_places(), {2: 3000}, {2: 22},
                                           confirmed={2: 330000})
        self.loop._note_results = lambda kind, read: bb.bondprogress.resolve(self.loop, read)
        bb._finish(self.loop)
        self.assertEqual(self.loop._care_early_gap, {1: (11, 4, 7, 180000)})
        self.assertEqual(self.loop._care_progress, {2: (9, 330000)})

    def test_uncertain_first_panel_has_neither_rank_nor_points(self):
        self.loop._care_stars = {1: 2}
        self.loop._care_progress = {}
        self.row["level"] = 8
        self.read[0][0] = 89000
        with patch.object(bb, "_half_gem", return_value=True):
            values, rows = self.recover()
            self.assertEqual((values[0], rows[0]), (None, None))
            with patch.dict(vars(self.loop), _care_known_eights={1}):
                self.assertIs(self.recover(), self.read)
            with patch.object(bb, "_moving_badge", return_value=True):
                self.assertIs(self.recover(), self.read)
            self.row["level"] = 9
            self.assertIs(self.recover(), self.read)

    def test_five_star_eight_needs_local_gain_and_edge_for_missing_rank(self):
        self.loop._care_progress = {1: (8, 172000)}
        self.loop._care_stars = {1: 5}
        self.loop._care_known_eights = {1}
        self.read[1][0] = None
        self.read[0][0] = 163200
        with patch.object(bb, "_partial_ninth", return_value=False):
            self.assertIs(self.recover(), self.read)
        with patch.object(bb, "_partial_ninth", return_value=True):
            with patch.dict(self.loop._care_stars, {1: 4}):
                self.assertIs(self.recover(), self.read)
            self.read[0][0] += 1
            self.assertIs(self.recover(), self.read)
            self.read[0][0] -= 1
            self.assertEqual(self.recover()[1][0]["level"], 8)
            self.read[1][0] = dict(level=9, cap=10, max=False)
            self.read[0][0] = 167600
            self.assertEqual(self.recover()[1][0]["level"], 8)
            with patch.dict(self.loop._care_stars, {1: 4}):
                self.assertIs(self.recover(), self.read)
            with patch.dict(self.loop._care_progress, {1: (9, 172000)}):
                self.assertIs(self.recover(), self.read)
            self.read[0][0] = 325000
            self.assertIs(self.recover(), self.read)

    def test_positive_promotion_and_protected_ranks_do_not_enter_gap(self):
        self.loop._care_stars = {1: 4}
        for level, rank, cap, value in ((7, 8, 10, 350000), (7, 9, 10, None),
                                         (8, 9, 10, None), (7, 15, 15, None)):
            self.loop._care_progress = {1: (level, 16000)}
            self.read[1][0] = dict(level=rank, cap=cap, max=rank == 15)
            self.read[0][0] = value
            _, rows = bb.bondprogress.resolve(self.loop, self.read)
            self.assertEqual(rows[0]["level"], rank)
            self.assertEqual(self.loop._care_early_gap, {})

    def test_three_digit_next_requires_a_complete_label_and_visible_decrease(self):
        band = self.draw(0, 5)
        band[:] = 0
        gold = (20, 190, 240)
        for l, r in ((30,63), (67,97), (99,135), (182,210), (212,230), (235,263)):
            band[8:46,l:r] = gold
        band[8:13,137:170] = gold
        band[13:46,150:157] = gold
        self.loop._care_progress[1] = (6, 5123)
        self.number.return_value = 723
        self.assertEqual(self.recover()[0][0], 723)
        x = bb._column(self.loop, 0)
        hsv = bb.cv.cvtColor(self.frame, bb.cv.COLOR_BGR2HSV)
        self.assertIsNone(bb._short_bounds(self.loop,hsv,x))
        self.number.return_value = 722
        self.assertIs(self.recover(), self.read)
        self.number.return_value = 723
        band[:,212:230] = 0
        self.assertIs(self.recover(), self.read)

    def test_proportional_five_digits_check_both_crops_and_eighth_rank(self):
        band = self.draw(0, 5)
        band[:] = 0
        gold = (20,190,240)
        for l, r in ((3,36),(39,69),(72,106),(153,180),(182,200),(213,242),(244,262),(266,284)):
            band[8:46,l:r] = gold
        band[8:13,108:141] = gold
        band[13:46,121:128] = gold
        band[38:54,204:211] = gold
        self.loop._care_stars = {1:5}
        self.loop._care_known_eights = {1}
        self.row.update(level=9)
        self.loop._care_progress = {1:(8,55511)}
        limits = {11:(710000,1050000,1390000)}
        self.number.return_value = 51111
        with patch.object(bb.bondprogress,"growth",return_value=limits), patch.object(
                bb,"_dark_tenth",return_value=True) as dark:
            values, rows = self.recover()
            self.assertEqual((values[0],rows[0]["level"]),(51111,8))
            self.assertEqual(self.number.call_count,2)
            dark.return_value = False
            self.assertIs(self.recover(),self.read)
            self.loop._care_progress = {1:(9,55511)}
            values, rows = self.recover()
            self.assertEqual((values[0],rows[0]["level"]),(51111,9))
            self.number.side_effect = [51111,51112]
            self.assertIs(self.recover(),self.read)

    def test_unreadable_five_star_next_cannot_update_the_rank(self):
        self.loop._care_stars = {1:5}
        self.loop._care_known_eights = {1}
        self.row.update(level=9)
        for old in (8,9):
            self.loop._care_progress = {1:(old,52500)}
            values, rows = bb.bondprogress.resolve(self.loop, self.read)
            self.assertEqual((values[0],rows[0]),(None,None))
            self.assertEqual(self.loop._care_early_gap[1],(11,5,old,52500))
            self.assertNotIn(1,self.loop._care_progress)
            with patch.object(bb.bondprogress,"growth",return_value={11:(710000,1050000,1390000)}), patch.object(
                    bb,"_dark_tenth",return_value=True):
                self.read[0][0] = 43700
                self.assertEqual(self.recover()[1][0]["level"],old)
                self.read[0][0] = None
        self.loop._care_progress = {1:(9,52500)}
        self.row.update(level=10, max=True)
        self.assertTrue(bb.bondprogress.resolve(self.loop,self.read)[1][0]["max"])

    def test_reject_clipped_label_stem_comma_or_missing_digit(self):
        for a, b in ((2, 32), (115, 122), (195, 202), (204, 231)):
            self.draw(0, 5)[:, a:b] = 0
            self.assertIs(self.recover(), self.read)
        self.number.assert_not_called()

    def test_never_change_a_native_value_cap_or_ambiguous_identity(self):
        for value in (0, 12345):
            self.read[0][0] = value
            self.assertIs(self.recover(), self.read)
        self.read[0][0] = None
        for change in ({"max": True}, {"max": None}, {"level": 7}, {"cap": 6}):
            with patch.dict(self.row, change):
                self.assertIs(self.recover(), self.read)
        with patch.dict(self.loop._care_ids, {2: 11}):
            self.assertIs(self.recover(), self.read)
        for changes in (dict(max_seen={0}), dict(bond_full={1}), dict(_care_bond=False),
                        dict(_care_unread_nines={1: 1}), dict(_care_progress={})):
            with patch.dict(vars(self.loop), changes):
                self.assertIs(self.recover(), self.read)
        for changes in (dict(server="JP"), dict(support_place=1)):
            with patch.dict(vars(self.loop.team), changes):
                self.assertIs(self.recover(), self.read)
        for visible in (True, False):
            self.loop.templates.present.side_effect = None
            self.loop.templates.present.return_value = visible
            self.assertIs(self.recover(), self.read)
        self.number.assert_not_called()
