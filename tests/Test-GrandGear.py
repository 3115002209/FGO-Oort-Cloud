"""CH Grand gear. Isolated account, real Atlas art, synthetic screens, no device."""
from dataclasses import replace
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start
entry = Start.prepare()
import cv2 as cv
import numpy as np
from Campaign import campaign, grand_gear, party_gear, rotation_party
from witchalice.flows import party
from witchalice.waiting import Cancel, FakeClock
from witchalice_app.api_error import ApiError


class GrandGear(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.app = Start.offline(entry, Path(folder.name))
        cls.addClassCleanup(cls.app.close)
        cls.app.atlas.fetch = Mock(side_effect=AssertionError("offline"))
        cls.layout, cls.cl, _ = cls.app._resources_for("CH")
        cls.base = json.loads((campaign.BASE/campaign.TEAM_FILE).read_text(encoding="utf-8-sig"))
        cls.names = ["奥伯龙", "阿尔托莉雅·Caster"]
        cls.personal = ["悼念公主的帕凡舞曲", "约定之刻"]
        cls.grands = [dict(id=sid,name=name,ces=[None,dict(id=ce,copy=i+1,lv=80,limit=4),None])
                      for i,(name,sid,ce) in enumerate(zip(cls.names,(2800100,504500),(9306170,9304750)))]

    def setUp(self):
        normal, reward = "黑之圣杯", "迦勒底午餐时光"
        self.data = dict(self.base,name="offline",party="grand",servants=self.names,supportPlace=3,
                         ces=[dict(normal=normal,bond=self.personal[0],reward=reward,bondType="np50"),
                              dict(normal=reward,bond=self.personal[1],reward=normal)])
        self.team = replace(self.app._asked_team("test.json",self.data),edit_party=True)
        self.places = self.app._formation(self.team)
        self.frame = np.zeros((1080,1920,3),np.uint8)
        self.support = self.enterContext(patch.object(party,"support_place",return_value=3))
        self.figures = self.enterContext(patch.object(party,"figure_shown",return_value=.99))
        self.page = self.enterContext(patch.object(self.cl,"classify",return_value=("party",1.)))

    @staticmethod
    def paint(frame, box, face):
        x,y,r,b = box.scaled(1)
        frame[y:b,x:r] = cv.resize(face[:,:,:3],(r-x,b-y),interpolation=cv.INTER_AREA)

    def editor(self, current):
        editor = party.PartyEditor(Mock(),self.layout,self.cl,self.places,
                                   Cancel(),FakeClock(),Mock(),support_place=3,grand=True)
        editor.support_at = 3
        editor.shot = self.frame
        editor._still = lambda last: self.frame
        def opened(n):
            image = self.frame.copy()
            marker = self.cl.templates["party.ce.kind"]
            x,y = marker.region[:2]
            h,w = marker.image.shape[:2]
            image[y:y+h,x:x+w] = marker.image
            for i, shown in enumerate(current[n]):
                if shown:
                    self.paint(image,self.layout.rect(party.KIND_SLOTS[i]),self.places[n-1].grand_slots[i][0])
            editor.shot = image
        editor._open_kind = opened
        editor._look = lambda: editor.shot
        editor._cancel_kind = lambda n: setattr(editor,"shot",self.frame)
        def choose(n,part,pick,slot,worn=False):
            i = party.KIND_SLOTS.index(slot)
            self.assertEqual(part,"ce")
            self.assertEqual(pick.ce,self.team.grand_ces[n-1][i])
            if i == 1:
                self.assertFalse(worn)
            current[n][i] = True
            return True
        editor._choose = Mock(side_effect=choose)
        return editor

    def test_native_editor_adds_two_distinct_owner_bonds_with_different_empty_slots(self):
        current = {1:[False,False,True], 2:[True,False,False]}
        editor = self.editor(current)
        self.assertTrue(editor._ces(self.places,3,False))
        self.assertEqual(current,{1:[True]*3,2:[True]*3})
        self.assertEqual(editor._choose.call_count,4)
        self.assertFalse(editor._ces(self.places,3,True))
        self.assertEqual(editor._choose.call_count,4)
        editor.device.tap.assert_not_called()

    def test_native_editor_can_supply_a_bond_without_other_gear(self):
        self.data["ces"] = [dict(bond=self.personal[0])]
        team = self.app._asked_team("test.json",self.data)
        self.places = self.app._formation(team)
        current = {1:[False]*3}
        editor = self.editor(current)
        self.assertTrue(editor._ces(self.places,3,False))
        self.assertEqual(current,{1:[False,True,False]})
        self.assertEqual(editor._choose.call_count,1)

    def test_wrong_personal_ce_is_refused_before_an_edit(self):
        self.data["ces"][0]["bond"] = self.personal[1]
        with self.assertRaises(ApiError):
            self.app._formation(self.app._asked_team("test.json",self.data))

    def test_real_choose_opens_the_bond_slot_and_never_a_direct_normal_list(self):
        for mode in ("kind","list"):
            editor = party.PartyEditor(Mock(),self.layout,self.cl,self.places,Cancel(),FakeClock(),
                                       Mock(),support_place=3,grand=True)
            editor.shot = self.frame
            editor._go = Mock(side_effect=[mode,True])
            editor._wait = Mock(return_value=True)
            editor._as_searched = Mock()
            editor._filter = Mock(return_value=True)
            editor._search = Mock(return_value=((233,265),False,1.))
            editor._choose_ce,editor._decide_ce = Mock(),Mock()
            pick = self.places[0].personal
            if mode == "list":
                with self.assertRaises(party.PartyError):
                    editor._choose(1,"ce",pick,party.KIND_SLOTS[1],worn=False)
                editor._choose_ce.assert_not_called()
                editor.device.tap.assert_not_called()
            else:
                self.assertTrue(editor._choose(1,"ce",pick,party.KIND_SLOTS[1],worn=False))
                editor.device.tap.assert_called_once_with(*self.layout.rect(party.KIND_SLOTS[1]).center)
                editor._filter.assert_called_once_with((4,"bond"),"party.ces")
                editor._choose_ce.assert_called_once_with((233,265))

    def test_duplicate_normal_reward_needs_each_thumbnail_and_fails_if_one_is_still_empty(self):
        self.data["ces"][0]["reward"] = self.data["ces"][0]["normal"]
        self.team = replace(self.app._asked_team("test.json",self.data),edit_party=True)
        self.places = self.app._formation(self.team)
        current = {1:[True,True,False],2:[True]*3}
        editor = self.editor(current)
        self.assertTrue(editor._ces(self.places,3,False))
        self.assertEqual(editor._choose.call_count,1)
        self.assertEqual(editor._choose.call_args.args[3],party.KIND_SLOTS[2])
        current[1][2] = False
        editor._choose.side_effect = lambda *a,**kw: True
        with self.assertRaises(party.PartyError) as error:
            editor._ces(self.places,3,False)
        self.assertIn("报酬",str(error.exception.detail))
        q = self.loop()
        q.team = replace(q.team,edit_party=False)
        self.assertIn("同名",grand_gear.verify_worn(q,self.places))

    def test_duplicate_normal_reward_cannot_take_an_already_worn_copy(self):
        self.data["ces"][0]["reward"] = self.data["ces"][0]["normal"]
        self.team = replace(self.app._asked_team("test.json",self.data),edit_party=True)
        self.places = self.app._formation(self.team)
        current = {1:[True,True,False],2:[True]*3}
        editor = self.editor(current)
        del editor._choose
        editor._go = Mock(side_effect=["kind",True])
        editor._wait = Mock(return_value=True)
        editor._as_searched = Mock()
        editor._filter = Mock(return_value=True)
        editor._search = Mock(return_value=((233,265),False,1.))
        editor._choose_ce = Mock()
        editor._decide_ce = lambda what: current[1].__setitem__(2,True)
        self.assertTrue(editor._ces(self.places,3,False))
        editor.device.tap.assert_called_once_with(*self.layout.rect(party.KIND_SLOTS[2]).center)
        self.assertIs(editor._search.call_args.args[-1], False)

    def test_missing_identity_changed_support_or_unconfirmed_choice_stops(self):
        for case in ("identity","support","unconfirmed","overlay"):
            with self.subTest(case=case):
                editor = self.editor({1:[True,False,True],2:[True]*3})
                self.figures.return_value = .1 if case=="identity" else .99
                self.support.return_value = 1 if case=="support" else 3
                editor._choose.side_effect = lambda *a, **kw: True
                if case=="overlay":
                    editor._open_kind = lambda n:None
                with self.assertRaises(party.PartyError):
                    editor._ces(self.places,3,False)
                self.assertEqual(editor._choose.call_count,int(case=="unconfirmed"))

    def test_bond_editor_applies_the_correct_personal_ce_to_each_grand(self):
        settings = self.app.bond.load()
        settings.update(grand=True,pillar=True)
        for row,slot in zip(self.grands,settings["slots"]):
            slot.update(name=row["name"],svtId=row["id"],ce=9400480,ce2=9401970,grand=True)
        self.app.bond.save(settings)
        with patch.object(self.app,"finder_grands",return_value={"grands":self.grands[::-1]}):
            source = dict(self.data,ces=[])
            draft = self.app.bond_to_team("test.json",source)["data"]
            self.assertEqual(source["ces"],[])
            self.assertEqual([c["bond"] for c in draft["ces"]],self.personal)
            self.assertEqual([unit["grandCeLevels"] for unit in draft["sim"]["units"]],[[80,1],[80,1]])
            self.assertEqual(self.app._asked_team("test.json",draft).grand_ces[1][1],self.personal[1])
            self.assertEqual([c["normal"] for c in draft["ces"]],["黑之圣杯"]*2)
            self.assertEqual([c["reward"] for c in draft["ces"]],["迦勒底午餐时光"]*2)
            kept = self.app.bond_to_team("test.json",self.data)["data"]
            self.assertEqual(kept["ces"][0]["bondType"],"np50")

    def test_saved_grands_do_not_move_a_support_or_another_servants_ce(self):
        for rows in (self.grands[:1]*2,[],[dict(self.grands[0],ces=self.grands[1]["ces"])]):
            with patch.object(self.app,"finder_grands",return_value={"grands":rows}):
                data = dict(self.data,ces=[{},{}],supportPlace=2)
                grand_gear._fill_personal(self.app,data)
                self.assertEqual(data["ces"],[{},{}])

    def test_changing_account_does_not_export_saved_equipment(self):
        old = self.app.accounts.active_id
        accounts = Mock(active_id=old)
        def switched(server):
            accounts.active_id = "other"
            return {"grands":self.grands}
        with patch.object(self.app,"accounts",accounts),patch.object(self.app,"finder_grands",switched):
            data = dict(self.data,ces=[{},{}])
            grand_gear._fill_personal(self.app,data)
            self.assertEqual(data["ces"],[{},{}])

    def test_old_drafts_with_explicit_null_sim_fields(self):
        for sim in (None,{"units":None},{"units":[None,None]}):
            with patch.object(self.app,"finder_grands",return_value={"grands":self.grands}):
                data = dict(self.data,ces=[{},{}],sim=sim)
                grand_gear._fill_personal(self.app,data)
                self.assertEqual([c["bond"] for c in data["ces"]],self.personal)
                self.assertEqual(data["sim"]["units"][1]["grandCeLevels"],[80,1])

    def loop(self, missing=None):
        frames = []
        for col in range(3):
            frame = self.frame.copy()
            for n,place in enumerate(self.places[:2],1):
                if missing != (n,col):
                    self.paint(frame,self.layout.rect(f"party.ce.{n}"),place.grand_slots[col][0])
            frames.append(frame)
        return NS(team=self.team,formation=self.places,layout=self.layout,classifier=self.cl,
                  party_checked=True,party_fixed=False,clock=FakeClock(),cancel=Cancel(),
                  templates=self.cl.templates,device=NS(screenshot=Mock(side_effect=iter(frames*12))))

    def test_all_grands_are_verified_during_one_shared_strip_cycle(self):
        q = self.loop()
        self.assertIsNone(party_gear.check_before_start(q))
        self.assertEqual(q.device.screenshot.call_count,3)
        self.assertLessEqual(q.clock.now()-1000,1.0)

    def test_report_individual_missing_slot_and_reject_changing_support(self):
        q = self.loop((2,1))
        self.assertIn("第 2 位羁绊「约定之刻」",party_gear.check_before_start(q))
        q = self.loop()
        self.support.side_effect = [3,1]
        self.assertIn("助战",party_gear.check_before_start(q))

    def test_rotation_uses_one_shared_cycle_and_skips_repeated_launch_check(self):
        q = self.loop()
        q._rotation_formation = self.places
        q._support_wrong = Mock(return_value=(None,3))
        with patch.object(rotation_party,"_check_templates"),patch.object(rotation_party,"_mismatch",return_value=None):
            rotation_party._verify(q,ROOT,False)
        self.assertTrue(q._rotation_verified)
        self.assertIsNone(party_gear.check_before_start(q))
        self.assertEqual(q.device.screenshot.call_count,3)


if __name__ == "__main__":
    unittest.main()
