"""Disk-backed rotation bookmark tests with an isolated server and synthetic data."""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]
import Preview
import Start

entry = Start.prepare()
from witchalice_app.api_error import ApiError
from Launcher import rotation_presets


class Tests(unittest.TestCase):
    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for sub in ("config", "teams", "Care", "captures", "runs"):
            (self.base/sub).mkdir()
        self.app = Start.offline(entry,self.base)
        self.addCleanup(self.app.close)
        self.owner = self.app.accounts.active_id
        self.ids = ("demo:first", "demo:second")
        for device in self.ids:
            self.app.store.put_device(dict(id=device,status="connected",kind="demo",name="Synthetic"))
        self.request = {"id":self.ids[0], "expectedAccount":self.owner}
        teams = []
        for i in range(3):
            team = Preview._team()
            team["quest"] = dict(war=10, id=101 if i<2 else 102, name="Test",ap=40)
            team["party"] = i+1
            team["supportPlace"] = i+2
            team["support"]["servant"] = team["servants"][i+1]
            teams.append(self.app.create_team(team, "Demo"+str(i)))
        self.teams = [t["file"] for t in teams]
        self.stamps = {t["file"]:t["stamp"] for t in teams}
        self.options = dict(times=7, apples=["blue","gold"], here=True, teapot=False, stormpod=False,
                            leftoverAp=False)
        self.value = dict(name="本机预设", operation="create", teams=self.teams[:2], scan="page",
                          expectedScope=self.read()["scope"],
                          stamps={f:self.stamps[f] for f in self.teams[:2]}, budget=self.options, revision="")
        self.enterContext(patch.object(self.app,"start_task", side_effect=AssertionError("unexpected start")))
        self.enterContext(patch.object(self.app,"look", side_effect=AssertionError("unexpected device access")))

    def read(self, **extra):
        return self.app.call("era.rotation.presets", {**self.request,**extra})

    def save(self, **extra):
        return self.app.call("era.rotation.save", {**self.request, **self.value, **extra})

    def test_explicit_revision_and_persistent_order(self):
        self.assertEqual(self.read()["items"], [])
        saved = self.save()
        self.assertEqual(self.read(), saved)
        self.assertTrue(saved["revision"])
        self.assertEqual(saved["items"], [{k:self.value[k] for k in ("name","teams","stamps","budget","scan")}])
        for args in (dict(operation="replace"), dict(revision=saved["revision"])):
            with self.assertRaises(ApiError):
                self.save(**args)
        new = self.save(operation="replace", revision=saved["revision"], scan="full",
                        teams=self.teams[1::-1], budget={**self.options,"times":0})
        item = new["items"][0]
        self.assertEqual(item["teams"], self.teams[1::-1])
        self.assertEqual(item["budget"]["apples"],["blue","gold"])
        self.assertEqual(item["scan"],"full")
        self.assertFalse({"allowEdit","shutdown","refill","rotationRefill"} & item.keys())
        self.assertEqual(self.read(),new)
        self.assertEqual(self.app.call("era.rotation.save",dict(self.request,operation="remove",
            expectedScope=new["scope"],revision=new["revision"],name=item["name"]))["items"],[])
        self.assertTrue(all((self.base/"teams"/f).exists() for f in self.teams))

    def test_local_device_and_account_scope(self):
        saved = self.save()
        self.assertEqual(self.read(id=self.ids[1])["items"],[])
        folder = Path(self.app.accounts.account_dir(self.owner))
        files = list(folder.glob("rotation-*.json"))
        self.assertEqual(len(files),1)
        text = files[0].read_text(encoding="utf8")
        for private in [self.owner, *self.ids, str(self.base), "servants", "allowEdit", "shutdown"]:
            self.assertNotIn(private, text)
        other = self.app.accounts.create("Another")["id"]
        self.app.accounts.switch(other)
        with self.assertRaises(ApiError):
            self.read()
        self.assertEqual(self.read(expectedAccount=other)["items"],[])
        self.app.accounts.switch(self.owner)
        self.assertEqual(self.read(),saved)

    def test_same_slot_different_player_cannot_read_or_overwrite_bookmarks(self):
        synthetic_user = '4' * 8
        stored=self.save()
        row=self.app.accounts.get(self.owner)
        with patch.object(self.app.accounts,'get',return_value=dict(row,userId=synthetic_user)):
            current=self.read()
            self.assertFalse(current['items'])
            self.assertNotEqual(current['scope'],stored['scope'])
            with self.assertRaises(ApiError):
                self.save()
            result=self.save(expectedScope=current['scope'],name='new')
            self.assertNotIn(synthetic_user,json.dumps(result))
            self.assertEqual(len(result['items']),1)
        self.assertEqual(self.read(),stored)

    def test_legacy_presets_remain_private_and_are_never_assigned_on_guess(self):
        import hashlib
        root=Path(self.app.accounts.account_dir(self.owner))
        old=hashlib.sha256(json.dumps([self.owner,'CH',self.ids[0]]).encode()).hexdigest()
        archive=root/('rotation-'+old+'.json')
        archive.write_bytes(b'legacy account data, never parsed')
        current=self.read()
        self.assertTrue(current['legacy'])
        self.assertEqual(current['items'],[])
        self.assertNotIn('legacy account data',json.dumps(current))
        self.assertFalse(self.save()['legacy'])
        self.assertEqual(archive.read_bytes(),b'legacy account data, never parsed')

    def test_new_import_same_player_keeps_preset_but_invalidates_preflight(self):
        stored=self.save()
        row=self.app.accounts.get(self.owner)
        with patch.object(self.app.accounts,'get',return_value=dict(row,lastImport={'at':'new-import'})):
            current=self.read()
            self.assertEqual(current['items'],stored['items'])
            self.assertNotEqual(current['scope'],stored['scope'])
            with self.assertRaises(ApiError):
                self.save(operation='replace',revision=stored['revision'])
            self.assertEqual(self.read(),current)

    def test_reimport_during_save_never_replaces_original(self):
        prior=self.save()
        row=dict(self.app.accounts.get(self.owner))
        real=rotation_presets.rotation.plan
        def change(*args):
            result=real(*args)
            row['lastImport']={'at':'changed'}
            return result
        with patch.object(self.app.accounts,'get',return_value=row),patch.object(rotation_presets.rotation,'plan',change):
            with self.assertRaises(ApiError):
                self.save(operation='replace',revision=prior['revision'])
        self.assertEqual(self.read(),prior)

    def test_fresh_app_context_can_read_order_without_starting_any_task(self):
        saved = self.save(scan="hybrid")
        self.assertEqual(saved["items"][0]["scan"],"hybrid")
        reopened = Start.offline(entry,self.base)
        try:
            self.assertEqual(reopened.accounts.active_id,self.owner)
            reopened.store.put_device(dict(id=self.ids[0],status="connected",kind="demo",name="Synthetic"))
            loaded = reopened.call("era.rotation.presets",self.request)
            self.assertEqual(loaded["items"],saved["items"])
            self.assertEqual(loaded["revision"],saved["revision"])
            self.assertFalse(reopened.store.device(self.ids[0]).get("task"))
        finally:
            reopened.close()

    def test_unknown_keys_invalid_budget_quest_and_scan_are_rejected(self):
        other = [self.teams[0],self.teams[2]]
        for args in (dict(allowEdit=True),dict(shutdown=True),dict(expectedAccount=".."),
                     dict(id="missing"),dict(name=" "),dict(scan="fast"),dict(name="a"*49),
                     dict(teams=other,stamps={k:self.stamps[k] for k in other}),
                     dict(teams=self.teams[:1]*2),dict(stamps={self.teams[0]:1}),
                     dict(stamps={k:1 for k in self.teams[:2]})):
            with self.subTest(args=args), self.assertRaises(ApiError):
                self.save(**args)
        for field in ({"apples":["quartz"]},{"apples":["blue","blue"]},{"times":True},{"times":1000},
                      {"teapot":1},{"times":0,"leftoverAp":True},{"refill":True},{"apples":["rainbow"]}):
            with self.subTest(field=field), self.assertRaises(ApiError):
                self.save(budget={**self.options,**field})
        self.assertEqual(self.read()["items"], [])

    def test_authorized_five_star_fifteen_is_not_a_banned_preset(self):
        excluded = Preview._team()["servants"][0]
        record = dict(accountId=self.owner, server="CH", names=[excluded])
        with patch.object(Start,"bond15",return_value=record):
            current = self.read()
            self.assertTrue(current["knownBond"])
            self.assertEqual(current["catalog"][self.teams[0]]["reason"], "")
            self.assertEqual(current["catalog"][self.teams[1]]["reason"], "")
            self.save()

    def test_preflight_marks_vacancies_for_fresh_edit_authorization(self):
        data = Preview._team()
        data["quest"] = dict(war=10,id=101,name="Test",ap=40)
        data["servants"][4:] = [None,None]
        row = self.app.create_team(data, "Vacant")
        file = row["file"]
        current = self.read()["catalog"][file]
        self.assertEqual(current["reason"], "")
        self.assertTrue(current["edit"])
        other = self.teams[0]
        saved = self.save(teams=[file,other],stamps={file:row["stamp"],other:self.stamps[other]})
        self.assertNotIn("allowEdit",saved["items"][0])
        self.assertEqual(self.app.teams.read(file)["servants"][4:],[None,None])

    def test_known_bond15_only_excludes_own_slots(self):
        excluded = Preview._team()["servants"][1]
        record = dict(accountId=self.owner,server="CH",names=[excluded])
        with patch.object(Start,"bond15",return_value=record):
            current = self.read()
            self.assertTrue(current["knownBond"])
            self.assertEqual(current["catalog"][self.teams[0]]["reason"],"")
            self.assertIn("15 绊",current["catalog"][self.teams[1]]["reason"])
            with self.assertRaises(ApiError):
                self.save()

    def test_edited_or_missing_file_cannot_replace_a_preset(self):
        saved = self.save()
        with patch.object(self.app.teams, "stamp", return_value=1):
            self.assertIn("变更",self.read()["catalog"][self.teams[0]]["reason"])
            with self.assertRaises(ApiError):
                self.save(operation="replace",revision=saved["revision"])
        with patch.object(self.app.teams,"get",return_value=None):
            self.assertFalse(self.read()["catalog"])
            with self.assertRaises(ApiError):
                self.save(operation="replace",revision=saved["revision"])
        self.assertEqual(self.read(),saved)

    def test_unreviewed_smart_draft_cannot_join_a_rotation_even_after_rename(self):
        team = Preview._team()
        team.update(eraReviewRequired=True, quest=dict(war=10,id=101,name="Test",ap=40))
        draft = self.app.create_team(team, "Any new title")
        file = draft["file"]
        self.assertIn("复核", self.read()["catalog"][file]["reason"])
        other = self.teams[1]
        with self.assertRaises(ApiError):
            self.save(teams=[file,other],stamps={file:draft["stamp"],other:self.stamps[other]})
        self.assertFalse(self.read()["items"])

    def test_corruption_and_interrupted_write_never_replace_prior_data(self):
        saved = self.save()
        folder = Path(self.app.accounts.account_dir(self.owner))
        with patch.object(rotation_presets.os, "replace", side_effect=OSError("test")):
            with self.assertRaises(ApiError):
                self.save(operation="replace",revision=saved["revision"],scan="full")
        self.assertEqual(self.read(),saved)
        self.assertFalse(list(folder.glob(".rotation-*")))
        path = next(folder.glob("rotation-*.json"))
        bad = json.loads(path.read_bytes())
        bad["items"][0]["allowEdit"] = True
        raw = json.dumps(bad).encode()
        path.write_bytes(raw)
        with self.assertRaises(ApiError):
            self.read()
        with self.assertRaises(ApiError):
            self.save()
        self.assertEqual(path.read_bytes(),raw)


if __name__ == "__main__":
    unittest.main()
