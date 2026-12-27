"""Offline reserve-selection tests using synthetic accounts and public game tables."""
from copy import deepcopy
from dataclasses import replace
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT/"Care")]
import engine
engine.prepare()
from Campaign import campaign, reserves
from witchalice_app import __main__ as entry
from witchalice.files.team import parse, passengers


def dump(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")


def card(sid, bond, level=70, np=3, **kw):
    return dict(id=sid, svtId=sid, lv=level, np=np, limitCount=4, storage=False,
                status=0, friendshipRank=bond) | kw


class Reserves(unittest.TestCase):
    def setUp(self):
        self.root = root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        for rel in ("data/servant_info_CH.json", "atlas/support/CN/servants.json", "atlas/userdata/CN/servants.json",
                    "atlas/support/CN/figures/1102200/ascension_1.webp",
                    "atlas/support/CN/figures/201300/ascension_1.webp",
                    "atlas/support/CN/figures/700500/ascension_1.webp",
                    "atlas/support/CN/figures/400100/ascension_1.webp"):
            dst = root/"assets"/rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT/"assets"/rel, dst)
        self.file = campaign.TEAM_NAME + ".json"
        self.data = json.loads((campaign.BASE/campaign.TEAM_FILE).read_bytes())
        self.data["sim"] = dict(known=[{"name": n, "level": 1} for n in self.data["servants"]],
                                units=[None]*4 + [dict(np=2, ce="迦勒底晚餐时光", ceMlb=True), dict(fou=100)])
        dump(root/"teams"/self.file, self.data)
        self.enterContext(patch.object(entry, "program_dir", return_value=str(root)))
        self.app = app = entry.App(str(root/"config"), (), captures_dir=str(root/"captures"),
            teams_dir=str(root/"teams"), runs_dir=str(root/"runs"), assets_dir=str(ROOT/"assets"), program_dir=str(root))
        self.addCleanup(app.close)
        self.assertFalse(app.store.snapshot()["devices"])
        self.assertEqual(app.teams.read(self.file), self.data)
        self.source = Path(app.accounts.sniffs_dir())/"toplogin-20250101-101010.parsed.json"
        self.rows = [card(1001400, 8), card(402500, 9), card(1102200, 8, 85, 2),
                     card(201300, 8, 80, 5), card(700500, 6, 100, 5), card(400100, 4)]
        self.save()
        self.bonds = {"徐福": dict(bondLevel=9, bondCap=10, bondMax=False, bondFrom="results")}
        self.enterContext(patch.object(app.roster, "snapshot", side_effect=lambda: {"servants": {"CH": self.bonds}}))
        self.limit = self.enterContext(patch.object(app, "cost_limit", return_value=(140, "level")))
        self.enterContext(patch.object(type(app.atlas), "_download_list", side_effect=AssertionError("network")))
        self.enterContext(patch.object(type(app), "_login_profile", side_effect=AssertionError("raw login")))

    def save(self):
        # Status and storage as in the 0.1-r6 servant import. No CE status required.
        units = [{k: v for k, v in row.items() if k != "friendshipRank"} for row in self.rows]
        levels = [{k: row[k] for k in ("svtId", "friendshipRank")} for row in self.rows]
        dump(self.source, dict(servants=units, collection=levels, summary=dict(servants=len(units), salvaged=False)))

    def run_plan(self, slots=(5,), data=None, base=None):
        return reserves.plan(self.app, self.root, self.file, self.data if data is None else data,
                             slots, device="offline", base_data=base)

    def test_native_id_alias_priority_cost_and_preserved_formation(self):
        original = deepcopy(self.data)
        result = self.run_plan()
        self.assertEqual(result["swaps"], [dict(position=5, old="徐福", new="终结之伊丽莎白",
                                                bond=8, level=85, np=2)])
        self.assertEqual(result["cost"], 115)
        changed = result["data"]
        self.assertEqual(changed["servants"][:4], original["servants"][:4])
        self.assertEqual(passengers(parse(changed)), (5, 6))
        for key in ("name", "support", "plan", "ces", "master", "quest", "party", "run"):
            self.assertEqual(changed[key], original[key])
        self.assertEqual(changed["sim"]["known"][4]["name"], "终结之伊丽莎白")
        self.assertEqual(changed["sim"]["units"][4], dict(ce="迦勒底晚餐时光", ceMlb=True))
        self.assertTrue(self.limit.called)
        self.limit.assert_called_with("CH", "offline")
        self.assertEqual(self.data, original)
        self.assertEqual(self.app.teams.read(self.file), original)

    def test_bond_is_primary_even_over_level_120_and_np5(self):
        self.rows[2].update(lv=1, np=1)
        self.rows[3].update(friendshipRank=7, lv=120, np=5)
        self.save()
        pick = self.run_plan()["swaps"][0]
        self.assertEqual((pick["bond"], pick["level"], pick["np"]), (8, 1, 1))
        self.rows[2]["friendshipRank"] = 9
        self.save()
        pick = self.run_plan()["swaps"][0]
        self.assertEqual((pick["bond"], pick["new"]), (7, "阿拉什"))

    def test_latest_results_override_import_but_never_lower_it(self):
        self.bonds["终结之伊丽莎白"] = dict(bondLevel=9, bondCap=10)
        self.bonds["阿拉什"] = dict(bondLevel=7, bondCap=10)
        result = self.run_plan()
        self.assertEqual((result["swaps"][0]["new"], result["swaps"][0]["bond"]), ("阿拉什", 8))
        self.bonds["阿拉什"] = dict(bondLevel=8, bondCap=10, bondMax=True)
        self.bonds["美杜莎"] = dict(bondLevel=8, bondCap=10)
        self.assertEqual(self.run_plan()["swaps"][0]["new"], "美杜莎")
        self.bonds.clear()
        with self.assertRaises(ValueError):
            self.run_plan()

    def test_pair_selection_all_or_nothing_budget_and_np_tiebreak(self):
        self.rows[2]["lv"] = 80
        self.save()
        both = self.run_plan((6, 5))
        self.assertEqual([s["new"] for s in both["swaps"]], ["阿拉什", "终结之伊丽莎白"])
        self.limit.return_value = (both["cost"]-1, "ap")
        cheaper = self.run_plan((5, 6))
        self.assertEqual([s["new"] for s in cheaper["swaps"]], ["阿拉什", "斯巴达克斯"])
        self.assertLessEqual(cheaper["cost"], self.limit.return_value[0])
        for limit in (None, 0, False, 5):
            self.limit.return_value = (limit, "ap")
            with self.assertRaises(ValueError):
                self.run_plan((5, 6))

    def test_duplicates_storage_inactive_invalid_or_missing_figure_are_not_eligible(self):
        original = deepcopy(self.rows)
        for changes in (dict(storage=True), dict(status=6), dict(canEnhance=False), dict(np=0), dict(friendshipRank=9)):
            self.rows = deepcopy(original)
            self.rows[2].update(changes)
            self.save()
            self.assertEqual(self.run_plan()["swaps"][0]["new"], "阿拉什")
        self.rows = deepcopy(original)
        self.rows.append(self.rows[2] | dict(id=99999))
        self.save()
        self.assertEqual(self.run_plan()["swaps"][0]["new"], "阿拉什")
        self.rows = original
        self.save()
        with patch.object(campaign, "_figures", side_effect=lambda root, sid: () if str(sid)=="1102200" else (1,)):
            self.assertEqual(self.run_plan()["swaps"][0]["new"], "阿拉什")
        with patch.object(campaign, "_figures", return_value=()):
            with self.assertRaises(ValueError):
                self.run_plan()

    def test_fixed_two_turns_recheck_all_slots_and_original_cost(self):
        turns = self.data["plan"]["waves"][0]["turns"]
        turns.append({"do":[{"skill":[2,1],"target":2}], "chain":[2], "cards":"brave-chain"})
        dump(self.root/"teams"/self.file,self.data)
        changed = self.run_plan()
        self.assertEqual(changed["swaps"][0]["new"], "终结之伊丽莎白")
        self.assertEqual(changed["data"]["ces"], self.data["ces"])
        self.assertEqual(changed["data"]["plan"], self.data["plan"])
        self.assertLessEqual(changed["cost"],changed["limit"])
        self.assertEqual(passengers(parse(changed["data"])), (5,6))

    def test_disallow_uncertain_turn_or_any_reserve_swap_even_on_second_turn(self):
        action = {"skill":[1,2]}
        normal = {"do":[action], "chain":[2]}
        for index in (0,1):
            for change in ({"do":[]},{"do":[{"enemy":1}]},{"do":[action,{"master":3,"swap":[2,2]}]},
                           {"do":[action,{"master":3,"swap":[2,3]}]},{"exits":[2]},
                           {"do":[action,{"spell":"np","target":1}]},{"branches":[]},
                           {"do":[{"skill":[1,1],"transform":True}]}):
                data = deepcopy(self.data)
                data["plan"]["waves"][0]["turns"] = turns = [normal.copy(),normal.copy()]
                turns[index].update(change)
                with self.subTest(index=index,change=change), self.assertRaises(ValueError):
                    reserves._static(data, (5,))
        data = deepcopy(self.data)
        data["plan"]["waves"][0]["turns"] = [normal]*3
        with self.assertRaises(ValueError):
            reserves._static(data, (5,6))

    def test_no_implicit_second_turn_conditional_skill_exit_or_used_reserve(self):
        for key, value in (("exits", [1]), ("branches", [{"if": {"cards": []}}]),
                           ("do", [{"master": 3, "swap": [2, 2]}]), ("do", [{"master": 3, "swap": [2, 3]}]),
                           ("do", [{"spell": "np", "target": 2}]), ("do", [{"skill": [2, 1], "transform": True}])):
            data = deepcopy(self.data)
            data["plan"]["waves"][0]["turns"][0][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                reserves._static(data, (5, 6))
        data = deepcopy(self.data)
        data["plan"]["waves"][0]["turns"].append({"np": [1]})
        with self.assertRaises(ValueError):
            reserves._static(data, (5,))
        for pos in ([], [4], [5, 5], [1, 5], [True], [5.0], "5"):
            with self.assertRaises(ValueError):
                self.run_plan(pos)

    def test_ephemeral_replacement_only_accepts_edits_reproduced_from_original(self):
        first = self.run_plan()["data"]
        second = self.run_plan((6,), first, self.data)["data"]
        self.assertEqual(second["servants"][4:], ["终结之伊丽莎白", "阿拉什"])
        self.assertEqual(self.app.teams.read(self.file), self.data)
        for key, index in (("servants", 0), ("ces", 4), ("servants", 3)):
            dirty = deepcopy(first)
            dirty[key][index] = "其他"
            with self.assertRaises(ValueError):
                self.run_plan((6,), dirty, self.data)
        dirty = deepcopy(first)
        dirty["sim"]["units"][4]["ceMlb"] = False
        with self.assertRaises(ValueError):
            self.run_plan((6,), dirty, self.data)

    def test_unknown_cost_incomplete_import_and_races_fail_closed(self):
        with patch.object(self.app, "_cost", return_value={"total": 0, "unknown": ["未知"]}):
            with self.assertRaises(ValueError):
                self.run_plan()
        with patch.object(self.app.teams, "stamp", side_effect=[1, 2]):
            with self.assertRaises(ValueError):
                self.run_plan()
        self.limit.side_effect = [(140, "manual"), (139, "ap")]
        with self.assertRaises(ValueError):
            self.run_plan()
        self.limit.side_effect = None
        self.rows[0].pop("status")
        self.save()
        with self.assertRaises(ValueError):
            self.run_plan()

    def test_same_name_wrong_class_rarity_and_existing_slots_are_not_candidates(self):
        history = reserves.History.bind(self.root, self.app.accounts, self.app.accounts.active_id, "CH")
        snapshot = reserves.active_snapshot(self.root, history)
        for delta in (dict(rarity=3), dict(class_name="saber"), dict(name="相似名字")):
            cards = tuple(replace(s, **delta) if s.svt_id == 1102200 else s for s in snapshot.servants)
            with patch.object(reserves, "active_snapshot", return_value=replace(snapshot, servants=cards)):
                self.assertEqual(self.run_plan()["swaps"][0]["new"], "阿拉什")
        self.rows[1].update(friendshipRank=8, lv=120, np=5)
        self.save()
        self.assertEqual(self.run_plan()["swaps"][0]["new"], "终结之伊丽莎白")

    def test_new_settlement_during_selection_is_rechecked(self):
        native = reserves._choose
        def race(*args):
            result = native(*args)
            self.bonds[result["swaps"][0]["new"]] = dict(bondLevel=9, bondCap=10)
            return result
        with patch.object(reserves, "_choose", side_effect=race):
            with self.assertRaisesRegex(ValueError, "结算羁绊"):
                self.run_plan()
        self.assertEqual(self.app.teams.read(self.file), self.data)


if __name__ == "__main__":
    unittest.main(verbosity=2)
