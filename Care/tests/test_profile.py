"""Exercise the profile page with synthetic gameplay rows and no game client."""
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from care import profile
from witchalice_app.api_error import ApiError
from witchalice_app.app import App
from witchalice_app.userdata import UserData, UserDataError


class DecisionProgress(unittest.TestCase):
    def test_unique_clears_ignore_raids_retries_and_story(self):
        rows = [
            {"questId": "4000752", "clearNum": "2", "userId": "private"},
            {"questId": 4000752, "clearNum": 1},
            {"questId": 4000754, "clearNum": 1},
            {"questId": 4000755, "clearNum": 0, "challengeNum": 15},
            {"questId": 4000818, "clearNum": 500}, {"questId": 4000748, "clearNum": 1},
        ]
        self.assertEqual(profile._pillar_progress({"userQuest": rows}),
                         {"cut": 2, "cleared": [4000752, 4000754]})

    def test_unknown_and_conflicting_data(self):
        done = {"questId": 4000753, "clearNum": 1}
        for rows in [None, [], {}, [{"questId": 4000818}], [done, None],
                     [done, dict(done, clearNum=0)], [dict(done, clearNum=True)],
                     [{"questId": 4000751, "challengeNum": 1}]]:
            self.assertIsNone(profile._pillar_progress({"userQuest": rows}))

    def test_zero_and_limit(self):
        for n in range(9):
            rows = [{"questId": i, "clearNum": int(i < 4000751 + n)} for i in range(4000751, 4000759)]
            self.assertEqual(profile._pillar_progress({"userQuest": rows})["cut"], min(n, 7))
        self.assertEqual(profile._pillar_progress({"userQuest": [{"questId": 4000747, "clearNum": 1}]}),
                         {"cut": 0, "cleared": []})

    def test_native_adapter_does_not_reuse_other_profiles(self):
        native = SimpleNamespace(build=lambda data: {"servants": []}, sniff_login=SimpleNamespace(tables=lambda d: d))
        profile._install_progress(native)
        profile._install_progress(native)
        view = {"userQuest": [{"questId": 4000756, "clearNum": 1}]}
        self.assertEqual(native.build(view)["pillarProgress"]["cut"], 1)
        for data in ({}, dict(view, salvaged=True), dict(view, summary={"salvaged": True})):
            self.assertNotIn("pillarProgress", native.build(data))

    def test_master_table_is_all_or_nothing_and_independent_of_decisions(self):
        tables = Mock(side_effect=lambda d: d)
        native = SimpleNamespace(build=lambda data: {}, sniff_login=SimpleNamespace(tables=tables))
        profile._install_progress(native)
        profile._install_progress(native)
        row = dict(equipId="20", lv=10, userId="private", id="private-instance")
        equipment = [row, dict(equipId=430, lv="1")]
        view = native.build({"userEquip": equipment})
        self.assertEqual(view, {"_pendingMasterLevels": {"20": 10, "430": 1}})
        self.assertEqual(tables.call_count, 1)
        quest = [{"questId": 4000751, "clearNum": 1}]
        for bad in (None, {}, [], [None], [row, {}], [dict(row, salvaged=True)],
                    [row, dict(row, equipId=20)],
                    [row, dict(row, equipId="020", lv=3)], [row, dict(row, equipId=1, userId="other")]):
            with self.subTest(bad=bad):
                self.assertEqual(native.build(dict(userQuest=quest, userEquip=bad)),
                                 {"pillarProgress": {"cut": 1, "cleared": [4000751]}})
        for key, invalid in (("equipId", (0, -1, 10000, "1.2", "1 ", "３", True, 1.0, None)),
                             ("lv", (0, 11, -1, False, "0", "11", "1e0", " 1", 1.0, {}))):
            for value in invalid:
                with self.subTest(key=key, value=value):
                    self.assertEqual(native.build(dict(userEquip=[row, {"equipId": 1, "lv": 1, key: value}])), {})
        for flags in (dict(salvaged=True), dict(_salvaged=True), dict(complete=False), dict(cache={"complete": False}),
                      dict(summary={"salvaged": True}), dict(summary={"complete": False})):
            self.assertEqual(native.build(dict(flags, userEquip=equipment)), {})


class ParsedProfile(unittest.TestCase):
    def save(self, path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data), encoding="utf-8")

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.folder = self.root / "config/accounts/local/sniffs"
        self.path = self.folder / "toplogin-20261224-202035.parsed.json"
        self.roster = self.folder.parent / "roster.json"
        self.history = {"bondFrom": "results", "bondAt": "2026-12-24T21:59:08",
                        "bondLevel": 8, "bondCap": 10}
        self.record = {"servants": {"CH": {"徐福": self.history}}}
        self.save(self.roster, self.record)
        self.snapshot = {
            "servants": [{"svtId": 1001400, "lv": 70, "skills": [1, 2, 3], "np": 5}],
            "collection": [{"svtId": 1001400, "friendshipRank": 7, "friendship": 123,
                            "friendshipExceedCount": 0}],
            "craft_essences": [{"svtId": 9400110, "lv": 20, "limitCount": 4}],
            "summary": {"servants": 1, "craftEssences": 1, "salvaged": False},
        }
        self.save(self.path, self.snapshot)
        self.save(self.root / "assets/data/servant_info_CH.json", {"徐福": {"SN": "1001400"}})
        lists = self.root / "assets/atlas/userdata"
        self.save(lists / "CN/servants.json", {"1001400": ["方巿", "alterEgo", 3, 352, None]})
        self.save(lists / "CN/ces.json", {"9400110": ["测试礼装", 3, 11, None]})
        accounts = SimpleNamespace(active_id="local", get=lambda key: {"server": "CH"},
                                   sniffs_dir=lambda: self.folder)
        self.app = SimpleNamespace(accounts=accounts, userdata=UserData(lists))
        self.addCleanup(setattr, App, "get_userdata", App.get_userdata)
        profile.install(self.root)

    def test_fallback_uses_native_cards_and_only_reads(self):
        old = {f: f.read_bytes() for f in self.root.rglob("*") if f.is_file()}
        get = App.get_userdata
        profile.install(self.root)
        self.assertIs(get, App.get_userdata)
        view = get(self.app)
        self.assertTrue(view["parsedOnly"])
        self.assertEqual(["servants", "ces"], view["availableViews"])
        self.assertEqual("2026-12-24T20:20:35", view["dump"]["at"])
        card = view["servants"][0]
        self.assertEqual((1001400, 70, 5, 8, None),
                         (card["id"], card["lv"], card["np"], card["bond"], card["bondPoints"]))
        self.assertEqual(1, view["ces"][0]["mlb"])
        self.assertEqual(view, get(self.app, refresh=True))
        self.assertEqual(old, {f: f.read_bytes() for f in self.root.rglob("*") if f.is_file()})

    def test_newer_export_on_refresh_overrides_old_result(self):
        self.assertEqual(8, App.get_userdata(self.app)["servants"][0]["bond"])
        self.snapshot["collection"][0]["friendshipRank"] = 9
        self.save(self.folder / "toplogin-20261224-223000.parsed.json", self.snapshot)
        view = App.get_userdata(self.app, refresh=True)
        self.assertEqual(9, view["servants"][0]["bond"])
        self.assertEqual("2026-12-24T22:30:00", view["dump"]["at"])

    def test_hidden_rows_do_not_create_phantom_copies(self):
        from witchalice_app import sniff_login as login
        example = dict(self.snapshot["servants"][0], id=10, storage=False, status=16,
                       limitCount=4, isLock=True)
        self.snapshot["servants"] = [example, dict(example, id=11, lv=1, np=1, status="6")]
        self.snapshot["summary"]["servants"] = 2
        self.save(self.path, self.snapshot)
        data = App.get_userdata(self.app)
        self.assertEqual([], data["copyGroups"])
        self.assertEqual(1, data["servants"][0]["copies"])
        row = login._parse_svt_row(dict(svtId=1001400, id=12, status="6"), {}, "servant")
        self.assertEqual(row["status"], 6)
        self.snapshot["servants"].append(dict(example, id=12, lv=1, np=1, status=0,
                                               storage=True, limitCount=0))
        self.snapshot["summary"]["servants"] = 3
        self.save(self.path, self.snapshot)
        data = App.get_userdata(self.app)
        self.assertEqual(2, data["servants"][0]["copies"])
        self.assertEqual([dict(name="方巿", cls="alterEgo", rarity=3, cards=[
            dict(lv=70, np=5, storage=False, locked=True), dict(lv=1, np=1, storage=True, locked=True)
        ])], data["copyGroups"])
        del self.snapshot["servants"][0]["status"]
        self.save(self.path, self.snapshot)
        self.assertNotIn("copyGroups", App.get_userdata(self.app))

    def test_no_untrusted_or_lower_readings(self):
        for patch in ({"bondLevel": 6}, {"bondFrom": "guess"}, {"bondCap": 16},
                      {"bondLevel": 15}, {"bondAt": "2026-12-24T20:19:35"}):
            with self.subTest(patch=patch):
                self.save(self.roster, {"servants": {"CH": {"徐福": dict(self.history, **patch)}}})
                card = App.get_userdata(self.app)["servants"][0]
                self.assertEqual((7, 123), (card["bond"], card["bondPoints"]))

    def test_planning_uses_best_available_copy_not_stored_or_hidden(self):
        example = dict(self.snapshot["servants"][0], id=2020, lv=70, np=3,
                       storage=False, status=16, limitCount=4, isLock=True,
                       skills=[5, 6, 7], appends=[0, 10], fou=123, hpFou=456)
        self.snapshot["servants"] = [
            dict(example, id=2021, lv=80, storage=True, fou=999, skills=[10] * 3),
            dict(example, id=2022, lv=70, np=2, fou=666),
            dict(example, id=2023, lv=90, status=6), example,
        ]
        self.snapshot["summary"]["servants"] = 4
        self.save(self.path, self.snapshot)
        data = App.get_userdata(self.app)
        self.assertEqual(data["servants"][0]["copies"], 3)
        self.assertEqual(len(data["battleServants"]), 1)
        card = data["battleServants"][0]
        self.assertEqual((card["id"], card["lv"], card["np"], card["copies"]), (1001400, 70, 3, 2))
        self.assertEqual((card["skills"], card["appends"]), ([5, 6, 7], [0, 10]))
        self.assertEqual((card["fou"], card["hpFou"], card["storage"]), (123, 456, False))
        self.assertNotIn("instance_id", card)
        for row in self.snapshot["servants"]:
            row["storage"] = True
        self.save(self.path, self.snapshot)
        self.assertEqual(App.get_userdata(self.app)["battleServants"], [])

    def test_native_older_filename_does_not_override_newer_parsed_batch(self):
        self.app.userdata = SimpleNamespace(profile=Mock(return_value={
            "dump": {"region": "CN", "file": "toplogin-20261224-202035-9.txt"},
            "servants": [{"id": 1001400, "lv": 1}]}))
        self.save(self.folder / "toplogin-20261224-202035-10.parsed.json", self.snapshot)
        view = App.get_userdata(self.app)
        self.assertEqual(view["servants"][0]["lv"], 70)
        self.assertTrue(view["parsedOnly"])
        self.assertTrue(view["dump"]["file"].endswith("-10.parsed.json"))

    def test_master_levels_follow_the_same_verified_battle_snapshot_only(self):
        self.snapshot["servants"][0].update(id=100, storage=False, status=16, limitCount=4)
        self.snapshot["summary"]["userId"] = "1001"
        self.save(self.path, self.snapshot)
        base = dict(accountId="local", account={"userId": "1001"},
                    dump={"region": "CN", "file": "toplogin-20261224-202035.txt"},
                    servants=[dict(id=1001400, lv=70, np=5)])
        native = SimpleNamespace(build=lambda data: base, sniff_login=SimpleNamespace(tables=lambda d: d))
        profile._install_progress(native)
        cached = native.build(dict(userEquip=[dict(userId=1001, equipId=20, lv="10", id="private")]))

        def project(view):
            result = profile._with_copies(self.root, self.app.accounts, "local", view)
            self.assertNotIn("_pendingMasterLevels", result)
            return result

        ready = project(cached)
        self.assertTrue(ready["battleRevision"])
        self.assertEqual(ready["battleMasterLevels"], {"20": 10})
        ready["battleMasterLevels"]["20"] = 3
        self.assertEqual(project(cached)["battleMasterLevels"], {"20": 10})
        for changed in (dict(accountId="other"), dict(account={"userId": 1002}),
                        dict(_pendingMasterLevels={"20": 10, "userId": "private"}),
                        dict(parsedOnly=True), dict(dump={"region": "CN", "file": self.path.name})):
            self.assertNotIn("battleMasterLevels", project(dict(cached, **changed)))
        self.assertNotIn("battleMasterLevels", App.get_userdata(self.app))
        self.snapshot["summary"]["salvaged"] = True
        self.save(self.path, self.snapshot)
        self.assertNotIn("battleMasterLevels", project(cached))
        self.snapshot["summary"]["salvaged"] = False
        self.save(self.path, self.snapshot)
        self.save(self.folder / "toplogin-20261224-202036.parsed.json", self.snapshot)
        self.assertNotIn("battleMasterLevels", project(cached))

    def test_planning_filters_stored_and_hidden_ces_before_counting(self):
        from witchalice_app import sniff_login as login
        from care.imports import snapshot_status
        self.snapshot["servants"][0].update(id=100, storage=False, status=16, limitCount=4)
        base = dict(self.snapshot["craft_essences"][0], id=200, lv=18, storage=False, limitCount=0)
        self.snapshot["craft_essences"] = [
            base, dict(base, id=201, storage=True, lv=100, limitCount=4),
            dict(base, id=202, status=6, lv=95, limitCount=4),
        ]
        self.snapshot["summary"]["craftEssences"] = 3
        import datetime
        current = datetime.datetime.now().strftime("toplogin-%Y%m%d-%H%M%S")
        old = self.folder / (current + "-9.parsed.json")
        self.path.unlink()
        self.save(old, self.snapshot)
        history = SimpleNamespace(folder=self.folder.parent, check=lambda: None)
        data = App.get_userdata(self.app)
        self.assertEqual(data["ces"][0]["n"], 3)
        self.assertEqual(data["battleCes"], [dict(id=9400110, name="测试礼装", rarity=3, n=1, mlb=0, lv=18)])
        self.assertEqual(data["battleRevision"], snapshot_status(history)["revision"])
        self.assertEqual(data["battleAt"], snapshot_status(history)["at"])
        self.assertEqual(login._parse_svt_row(dict(base, status="6"), {}, "ce")["status"], 6)
        latest = self.folder / (current + "-10.parsed.json")
        self.save(latest, self.snapshot)
        newer = App.get_userdata(self.app)
        self.assertEqual(newer["battleAt"], data["battleAt"])
        self.assertNotEqual(newer["battleRevision"], data["battleRevision"])
        self.assertEqual(newer["battleRevision"], snapshot_status(history)["revision"])
        base["storage"] = True
        self.save(latest, self.snapshot)
        self.assertEqual(App.get_userdata(self.app)["battleCes"], [])
        del base["storage"]
        self.save(latest, self.snapshot)
        self.assertIsNone(App.get_userdata(self.app)["battleCes"])

    def test_native_data_and_native_errors_take_priority(self):
        native = Mock(return_value={"account": {"name": "完整资料"}})
        self.app.userdata = SimpleNamespace(profile=native)
        self.assertEqual({"accountId": "local", "account": {"name": "完整资料"}},
                         App.get_userdata(self.app, refresh=True))
        native.assert_called_once_with(self.folder, server="CH", refresh=True)
        native.side_effect = UserDataError("read")
        with self.assertRaises(ApiError) as error:
            App.get_userdata(self.app)
        self.assertEqual("error.userdata.read", error.exception.key)

    def test_bad_snapshot_or_account_switch_does_not_leak(self):
        self.app.accounts.active_id = "other"
        with self.assertRaises(ApiError):
            App.get_userdata(self.app)
        self.app.accounts.active_id = "local"
        for patch in ({"salvaged": True}, {"servants": 2}):
            self.snapshot["summary"] = patch
            self.save(self.path, self.snapshot)
            with self.assertRaises(ApiError) as error:
                App.get_userdata(self.app)
            self.assertEqual("error.userdata.none", error.exception.key)


if __name__ == "__main__":
    unittest.main()
