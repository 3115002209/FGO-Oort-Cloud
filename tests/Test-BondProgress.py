"""Synthetic checks for the partially filled ninth gem."""
from hashlib import sha256
import os
import sys
import json
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "Care"))
from care import bondprogress as bp


class Growth(TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "growth.json"
        self.enterContext(patch.object(bp, "_GROWTH_PATH", self.path))

    def write(self, sid, limits):
        self.path.write_text(json.dumps({str(sid):list(range(1,8))+limits}), encoding="utf-8")

    def test_missing_file_matches_all_448_public_triples(self):
        table = bp.growth()
        self.assertEqual(len(table),448)
        self.assertEqual(sum(map(len,bp._GROUPS.values())),448)
        self.assertEqual(len(bp._GROUPS),65)
        # Digest calculated independently from the original 15-value CN export.
        canonical = json.dumps(dict(table), sort_keys=True, separators=(",",":")).encode("ascii")
        self.assertEqual(sha256(canonical).hexdigest(),
                         "018f56c1e69e058f79be69847eaf8cbbad500863a5b2b02ad9ce9a243842a8be")
        self.assertTrue(all(0 < a < b < c for a,b,c in table.values()))

    def test_conflict_removes_only_that_id_even_if_deltas_agree(self):
        self.write(1102200, [775000,1090000,1455000])
        self.assertEqual(len(bp.growth()),448)
        stat = self.path.stat()
        for change in ([775001,1090001,1455001],[775001,1090000,1455000],
                       [775000,1090001,1455000],[775000,1090000,1455001]):
            self.write(1102200, change)
            os.utime(self.path,ns=(stat.st_atime_ns,stat.st_mtime_ns))
            self.assertEqual(self.path.stat().st_size,stat.st_size)
            self.assertNotIn(1102200,bp.growth())
            self.assertEqual(bp.growth()[100200],(880000,1190000,1540000))
        self.write(1102200,[775000,1090000,1455000])
        self.assertIn(1102200,bp.growth())

    def test_local_addition_update_and_removal(self):
        sid = 9900123
        self.assertNotIn(sid,bp.growth())
        self.write(sid,[800000,1120000,1510000])
        self.assertEqual(bp.growth()[sid],(800000,1120000,1510000))
        self.write(sid,[800000,1120000,1520000])
        self.assertEqual(bp.growth()[sid],(800000,1120000,1520000))
        self.path.unlink()
        self.assertNotIn(sid,bp.growth())

    def test_offline_next_for_all_early_bond_thresholds(self):
        table = bp.growth()
        self.assertEqual(set(bp._EARLY), set(table))
        self.assertEqual(sum(map(len, bp._EARLY_GROUPS.values())), 448)
        payload = json.dumps(dict(bp._EARLY), sort_keys=True, separators=(",", ":"))
        self.assertEqual(sha256(payload.encode("ascii")).hexdigest(),
                         "b98cde98f7936aebf6ed7d4cc8dab5dcab11f6efd18bf6cf2ffd1a50d7b9c1e8")
        for sid, costs in bp._EARLY.items():
            limits = costs + (table[sid][0],)
            for rank, (lo, hi) in enumerate(zip(limits, limits[1:]), 5):
                self.assertEqual(bp._next_points(sid, rank, lo, table), (rank, hi-lo))
                self.assertEqual(bp._next_points(sid, rank, hi-1, table), (rank, 1))
                self.assertIsNone(bp._next_points(sid, rank, lo-1, table))
                self.assertIsNone(bp._next_points(sid, rank, hi, table))

    def test_early_public_conflict_blocks_local_rank(self):
        sid = 1102200
        row = list(range(1, 5)) + list(bp._EARLY[sid]) + list(bp._PUBLIC[sid])
        row.extend(row[9] + n for n in bp._AFTER_TEN[1:])
        points = row[6] + 100
        for conflict in (False, True):
            row[5] += int(conflict)
            self.path.write_text(json.dumps({str(sid): row}), encoding="utf-8")
            expected = None if conflict else (7, row[7]-points)
            self.assertEqual(bp._next_points(sid, 7, points, bp.growth()), expected)

    def test_offline_next_at_all_high_rank_boundaries(self):
        table = bp.growth()
        for sid, (_, nine, ten) in table.items():
            lo = nine
            for rank, cost in enumerate((ten-nine,1090000,1230000,1360000,1500000,1640000), 9):
                hi = lo + cost
                self.assertEqual(bp._next_points(sid,rank,lo,table),(rank,cost))
                self.assertEqual(bp._next_points(sid,rank,hi-1,table),(rank,1))
                self.assertIsNone(bp._next_points(sid,rank,hi,table))
                self.assertIsNone(bp._next_points(sid,rank,lo-1,table))
                lo = hi
            self.assertIsNone(bp._next_points(sid,15,lo,table))

    def test_offline_next_distinguishes_missing_from_conflicting_rows(self):
        sid = 1102200
        row = [775000,1090000,1455000,2545000,3775000,5135000,6635000,8275000]
        for data in ({},{'9999999':list(range(1,8))+row}):
            self.path.write_text(json.dumps(data),encoding='utf-8')
            self.assertEqual(bp._next_points(sid,14,8100000,bp.growth()),(14,175000))
        self.write(sid,row)
        self.assertEqual(bp._next_points(sid,14,8100000,bp.growth()),(14,175000))
        for bad in (row[:-1], row[:-1]+[8275001]):
            self.write(sid,bad)
            self.assertIsNone(bp._next_points(sid,14,8100000,bp.growth()))
        self.path.unlink()
        self.assertIsNone(bp._next_points(9999999,14,8100000,{9999999:tuple(row[:3])}))

    def test_invalid_rows_are_not_replaced_by_public_guesses(self):
        for sid in (1102200,9900123):
            for bad in ([775000,1090000], [True,1090000,1455000], [775000,1090000,1455000.0],
                        [775000,775000,1455000], [775000,1090000,1000000], [775000,1090000,9900000]):
                self.write(sid,bad)
                self.assertNotIn(sid,bp.growth())
        for data in ('{"1102200":', '{"1102200": [], "1102200": []}', '{"01102200": []}', '[]'):
            self.path.write_text(data,encoding="utf-8")
            self.assertFalse(bp.growth())


class Progress(TestCase):
    def setUp(self):
        self.loop = SimpleNamespace(_own_places=lambda: [1, 3, 4, 5, 6], bond_full=[],
                                    _care_stars={1:5, 3:5, 4:5, 5:4, 6:3},
                                    _care_ids={1:1, 3:3, 4:4, 5:5, 6:6},
                                    _care_progress={4:(14, 500000), 5:(8, 160000), 6:(8, 300000)})
        self.values = [90000, 200000, 494000, 154000, 294000]
        self.rows = [dict(level=i, cap=10 if i<10 else 15, max=False) for i in (12,14,14,9,8)]

    def check_level(self, expected):
        _, rows = bp.resolve(self.loop, (self.values, self.rows))
        self.assertEqual(rows[3]["level"], expected)
        self.assertEqual(self.rows[3]["level"], 9)

    def test_same_decrement(self):
        self.check_level(8)
        self.assertEqual(self.loop._care_progress[5], (8, 154000))

    def test_untrusted_other_column_cannot_confirm_same_decrement(self):
        self.values[4] += 1
        for changes in ({"max_seen":{2}}, {"bond_full":[4]}, {"_care_unread_nines":{4:1}},
                        {"_care_ids":{4:5,5:5}}, {"_care_ids":{4:4}}, {"_care_ids":{5:5}}):
            with self.subTest(changes=changes), patch.dict(vars(self.loop),changes):
                self.check_level(9)
        self.rows[2]["max"] = True
        self.check_level(9)

    def test_rank_up(self):
        self.loop._care_progress[5] = (8, 3000)
        self.values[3] = 330000
        self.check_level(9)

    def test_unconfirmed(self):
        self.values[3] = 155000
        self.check_level(9)

    def test_five_star(self):
        self.loop._care_stars[5] = 5
        self.check_level(9)

    def test_bond_full(self):
        self.loop.bond_full = [5]
        self.check_level(9)

    def test_missing(self):
        self.values[3] = None
        self.check_level(9)

    def test_known_nine(self):
        self.loop._care_progress[5] = (9, 160000)
        self.check_level(9)


class ProgressSource(TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.object(bp, "_GROWTH_PATH", self.root/"growth.json"))
        self.scope = SimpleNamespace(folder=self.root, check=Mock())
        self.loop = SimpleNamespace(_name=lambda p: "甲", _care_ids={5:1102200}, _care_stars={5:4})
        self.rows = [dict(place=5, name="甲", level=8)]
        (self.root/"sniffs").mkdir()
        self.data = dict(summary=dict(servants=1), server="CH",
                         servants=[dict(svtId=1102200, storage=False, status=0)],
                         collection=[dict(svtId=1102200, friendship=1087000, friendshipRank=8)])

    def read(self, age=10):
        at = (datetime.now() - timedelta(seconds=age)).strftime("%Y%m%d-%H%M%S")
        path = self.root/"sniffs"/f"toplogin-{at}.parsed.json"
        path.write_text(json.dumps(self.data), encoding="utf-8")
        bp.begin(self.loop, self.scope, self.rows)
        return self.loop._care_progress

    def test_fresh_parsed_only_next(self):
        self.assertEqual(self.read(), {5:(8,3000)})
        self.assertEqual(self.scope.check.call_count, 2)

    def test_import_uses_new_public_id_and_rechecks_conflicts(self):
        path = self.root/"growth.json"
        self.loop._care_ids[5] = 100200
        self.data["servants"][0]["svtId"] = 100200
        self.data["collection"][0].update(svtId=100200, friendship=1187000)
        self.rows = []
        with patch.object(bp, "_GROWTH_PATH",path):
            self.assertEqual(self.read(), {5:(8,3000)})
            path.write_text('{"100200":[1,2,3,4,5,6,7,880000,1190000,1540001]}',encoding="utf-8")
            self.assertEqual(self.read(), {})
            self.assertEqual(self.loop._care_known_eights,{5})
            path.write_text('{}',encoding="utf-8")
            self.assertEqual(self.read(), {5:(8,3000)})
            for points in (879999,1190000,True,1187000.0):
                self.data["collection"][0]["friendship"] = points
                self.assertEqual(self.read(), {})
                self.assertEqual(self.loop._care_known_eights,{5})

    def test_no_native_rows_uses_recent_complete_import_only(self):
        self.rows = []
        self.assertEqual(self.read(), {5:(8,3000)})
        self.assertEqual(self.loop._care_known_eights, {5})
        row = {"bondFrom": "results", "bondLevel": 9}
        (self.root/"roster.json").write_text(json.dumps({"servants":{"CH":{"甲":row}}}), encoding="utf-8")
        self.assertEqual(self.read(), {})
        self.assertEqual(self.loop._care_known_eights, set())

    def test_import_with_unknown_points_is_stop_evidence_only(self):
        self.rows = []
        self.data["collection"][0]["friendship"] = None
        self.assertEqual(self.read(), {})
        self.assertEqual(self.loop._care_known_eights, {5})

    def test_no_native_rows_never_falls_back_to_partial_or_stored_copies(self):
        self.rows = []
        for changed in (dict(summary=dict(servants=True)), dict(complete=0),
                        dict(userSvtStorage=self.data["servants"]),
                        dict(servants=[dict(svtId=1102200, storage=False)]),
                        dict(servants=[dict(svtId=1102200, storage=True, status=0)])):
            with patch.dict(self.data, changed):
                self.assertEqual(self.read(), {})
                self.assertEqual(self.loop._care_known_eights, set())

    def test_stale_import(self):
        self.assertEqual(self.read(2000), {})

    def test_old_login_is_only_a_comparison_for_the_same_known_eight(self):
        self.loop._care_history = self.scope
        row = dict(bondLevel=8, bondMax=False)
        path = self.root/"roster.json"
        def write(value):
            path.write_text(json.dumps(dict(servants=dict(CH={"甲":value}))), encoding="utf-8")
        write(row)
        self.assertEqual(self.read(7200), {})
        compare = lambda: bp.login_eight_for_comparison(self.loop, 5)
        self.assertEqual(compare(), 3000)
        self.assertEqual(self.loop._care_progress, {})
        for changes in (dict(bondFrom="results"), dict(bondMax=True), dict(bondLevel=9),
                        dict(bondNext=2000)):
            write(dict(row, **changes))
            self.assertIsNone(compare())
        write(row)
        self.scope.check.side_effect = RuntimeError("account changed")
        self.assertIsNone(compare())
        self.scope.check.side_effect = None
        fresh = datetime.now().strftime("%Y%m%d-%H%M%S")
        (self.root/"sniffs"/f"toplogin-{fresh}.parsed.json").write_text(json.dumps(self.data))
        self.assertIsNone(compare())

    def test_old_login_rejects_expired_or_duplicate_cards(self):
        self.loop._care_history = self.scope
        (self.root/"roster.json").write_text(json.dumps(
            {"servants":{"CH":{"甲":{"bondLevel":8, "bondMax":False}}}}), encoding="utf-8")
        self.assertEqual(self.read(90000), {})
        self.assertIsNone(bp.login_eight_for_comparison(self.loop, 5))
        self.data["summary"]["servants"] = 2
        self.data["servants"] *= 2
        self.assertEqual(self.read(7200), {})
        self.assertIsNone(bp.login_eight_for_comparison(self.loop, 5))

    def test_bad_source(self):
        for change in (dict(server="JP"), dict(summary=dict(servants=2)),
                       dict(collection=self.data["collection"]*2), dict(complete=False),
                       dict(servants=[dict(svtId=1102200,storage=True)])):
            with patch.dict(self.data, change):
                self.assertEqual(self.read(), {})

    def test_no_native_rows_early_rank_requires_matching_fresh_login(self):
        self.rows = []
        self.data["collection"][0].update(friendshipRank=7, friendship=590000)
        self.write_growth_for_early()
        path = self.root / "roster.json"
        for star in (2, 5):
            self.loop._care_stars[5] = star
            for card, expected in (({}, True), (dict(bondLevel=7), True),
                                   (dict(bondLevel=6), False), (dict(bondLevel=8), False),
                                   (dict(bondLevel=7, bondFrom="results"), False),
                                   (dict(bondLevel=7, bondFrom="lantern"), False),
                                   (dict(bondLevel=7, bondMax=True), False)):
                path.write_text(json.dumps({"servants":{"CH":{"甲":card}}}), encoding="utf-8")
                with self.subTest(star=star, card=card):
                    self.assertEqual(self.read(), {5: (7, 185000)} if expected else {})
                    self.assertFalse(self.loop._care_known_eights)

    def write_growth_for_early(self):
        # A separate synthetic ID keeps these login tests independent of
        # the public catalog and its conflict checks.
        sid = 9900123
        self.loop._care_ids[5] = sid
        self.data["servants"][0]["svtId"] = sid
        self.data["collection"][0]["svtId"] = sid
        row = [300, 900, 2000, 3500, 5000, 260000, 560000, 775000, 1090000, 1455000,
               2545000, 3775000, 5135000, 6635000, 8275000]
        (self.root / "growth.json").write_text(json.dumps({str(sid):row}), encoding="utf-8")

    def test_duplicate_slot_never_seeds_early_progress(self):
        self.rows = []
        self.data["collection"][0].update(friendshipRank=7, friendship=590000)
        self.write_growth_for_early()
        self.loop._care_ids[6] = self.loop._care_ids[5]
        self.loop._care_stars[6] = 4
        self.assertEqual(self.read(), {})

    def test_result_takes_precedence(self):
        row = dict(bondAt=datetime.now().isoformat(), bondLevel=8, bondFrom="results",
                   bondMax=False, bondNext=1500)
        value = dict(servants=dict(CH={"甲":row}))
        (self.root/"roster.json").write_text(json.dumps(value), encoding="utf-8")
        self.assertEqual(self.read(), {5:(8,1500)})

    def test_login_eight_cannot_undo_an_established_nine_with_missing_next(self):
        self.rows[0].update(level=9)
        self.loop._care_stars[5] = 5
        row = dict(bondAt=datetime.now().isoformat(),bondLevel=9,bondFrom="results",bondMax=False)
        (self.root/"roster.json").write_text(json.dumps({"servants":{"CH":{"甲":row}}}),encoding="utf-8")
        self.assertEqual(self.read(), {})
        self.assertNotIn(5,self.loop._care_known_eights)

    def test_recent_import_refreshes_old_results_row_for_a_known_eight(self):
        # After a long unattended pause the native roster still names the
        # servant, but its old NEXT is outside the settlement window. A
        # complete import from today has the actual points; it must be used
        # instead of treating the old result as the only evidence.
        old = (datetime.now() - timedelta(hours=8)).isoformat()
        row = dict(bondAt=old, bondLevel=8, bondFrom="results",
                   bondMax=False, bondNext=1500)
        (self.root/"roster.json").write_text(json.dumps({"servants":{"CH":{"甲":row}}}), encoding="utf-8")
        self.assertEqual(self.read(), {5:(8,3000)})

    def test_recent_import_recovers_higher_rank_baselines_for_false_nine_cross_check(self):
        # Another party member at rank 13 or 14 usually supplies the equal
        # NEXT decrease that exposes a nearly full ninth gem as still eight.
        # A long pause must not leave the high-rarity members without a
        # baseline, otherwise that cross-check has nothing to compare.
        self.data["collection"][0].update(friendship=8_100_000, friendshipRank=14)
        self.assertEqual(self.read(), {5:(14,175000)})

    def test_higher_rank_baseline_rejects_conflicting_public_growth(self):
        self.data["collection"][0].update(friendship=8_100_000, friendshipRank=14)
        rows={"1102200": list(range(1,8)) + [775000,1090000,1455000,2545000,
                                                3775000,5135000,6635000,8275000]}
        rows["1102200"][8]+=1
        bad=self.root/"bad-growth.json"
        bad.write_text(json.dumps(rows),encoding="utf-8")
        with patch.object(bp,"_GROWTH_PATH",bad):
            self.assertEqual(self.read(), {})

    def test_missing_old_result_still_gets_fresh_import_points(self):
        # The failed settlement above could not persist a low-rarity NEXT
        # while its name already came from the login snapshot.
        row = dict(bondAt="2026-12-25T08:13:37", bondLevel=8, bondFrom="results",
                   bondMax=False, bondNext=61492)
        (self.root/"roster.json").write_text(json.dumps({"servants":{"CH":{"甲":row}}}), encoding="utf-8")
        self.rows = [dict(place=5, name="甲", level=8, cap=10, max=False)]
        self.assertEqual(self.read(), {5:(8,3000)})

    def test_stale_results_row_is_still_a_lower_priority_baseline(self):
        # When the user disabled acquisition or no recent import exists, the
        # last settlement still gives the last trusted NEXT. NEXT only goes
        # down while the same tier holds; a gap too large to explain by one
        # battle will be rejected by the existing decrease checks.
        old = (datetime.now() - timedelta(hours=8)).isoformat()
        row = dict(bondAt=old, bondLevel=8, bondFrom="results",
                   bondMax=False, bondNext=1500)
        (self.root/"roster.json").write_text(json.dumps({"servants":{"CH":{"甲":row}}}), encoding="utf-8")
        self.assertEqual(self.read(age=7200), {5:(8,1500)})


if __name__ == "__main__":
    main()
