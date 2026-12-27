"""Local offline tests. Run after the application loads its task modules."""
from __future__ import annotations

import dataclasses
from pathlib import Path
import os

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = Path(os.environ.get("FGO_CARE_FIXTURES", ROOT / "Care" / "samples"))
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

PROJECT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT))
import numpy as np
from care import integration as care
from witchalice import pictures
from witchalice.device import ReplayDevice, to_design
from witchalice.files.team import Team
from witchalice.flows import quest
from witchalice.flows.lantern import Fed, LanternError
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.tasks import run_task
from witchalice.vision.readers import Readers
from witchalice.waiting import Cancel, Cancelled, FakeClock
from witchalice_app.app import App

NAMES = ("U－奥尔加玛丽", "光之高扬斯卡娅", "奥伯龙", "光之高扬斯卡娅", "尤瑞艾莉", "忒修斯")
TEAM = Team("offline", "CH", "grand", None, 5, servants=NAMES, support_place=2)


class Integration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.layout = Layout.load("CH")
        cls.classifier = Classifier.load("CH")
        cls.readers = Readers.load("CH")
        cls.frame = np.zeros((1080, 1920, 3), np.uint8)
        care.install(ROOT)

    def setUp(self):
        self.flags = dict(lanterns=True, embers=True, grails=False)
        self.events = []
        self.start = patch.object(care, "switches", return_value=self.flags)
        self.start.start()
        self.addCleanup(self.start.stop)

    def loop(self, team=TEAM, image=None, **kwargs):
        device = ReplayDevice([(self.frame if image is None else image, None)], limit=20)
        return quest.QuestLoop(device, self.layout, self.classifier, self.readers, team,
                               Cancel(), FakeClock(), lambda event, **kw: self.events.append((event, kw)),
                               **kwargs)

    def test_flags_strict_and_idempotent(self):
        before = quest.QuestLoop._feed
        care.install(ROOT)
        self.assertIs(quest.QuestLoop._feed, before)
        self.start.stop()
        with patch.object(Path, "read_text", return_value='{"lanterns":1,"grails":true,"embers":"false"}'):
            self.assertEqual(care.switches(), {"lanterns":False, "grails":True, "embers":False})
        with patch.object(Path, "read_text", side_effect=FileNotFoundError):
            self.assertFalse(any(care.switches().values()))

    def test_non_ch_preserves_original_and_ch_without_spending_still_guards(self):
        for server in ("JP", "CH"):
            self.flags.update(lanterns=server != "CH", embers=server != "CH")
            team = dataclasses.replace(TEAM, server=server, lanterns=(0,0,0,0,1,0))
            loop = self.loop(team)
            if server == "JP":
                self.assertIs(loop.team, team)
                self.assertEqual(loop.lanterns, [0,0,0,0,1,0])
            else:
                self.assertTrue(loop.team.bond_stop)
                self.assertEqual(loop.lanterns, [0]*6)
                loop._note_results("bond", ([None]*5, [None,None,None,{"level":9},None]))
                self.assertEqual(loop.bond_full, [5])
            outcome = run_task(loop._make_room, loop.cancel)
            self.assertEqual(outcome["ended"], "box.full")
            self.assertEqual(outcome["error"]["key"], "task.error.box.full")
            self.assertEqual(loop.device.actions, [])

    def test_known_low_star_stops_before_run(self):
        team = dataclasses.replace(TEAM)
        app = SimpleNamespace(bond_states=lambda *_: {NAMES[4]: {"level":9, "cap":10, "max":False}})
        App.known_bond(app, team)
        loop = self.loop(team)
        self.assertEqual(loop.bond_full, [5])
        self.assertEqual(run_task(loop.run, loop.cancel)["ended"], "bond.care")
        self.assertEqual(loop.device.actions, [])
        self.assertFalse(self.loop(dataclasses.replace(team)).bond_full)

    def test_all_six_positions_except_current_support(self):
        names = ("U－奥尔加玛丽", "光之高扬斯卡娅", "奥伯龙", "梅林",
                 "摩根", "阿尔托莉雅·潘德拉贡")
        for support in range(1,7):
            with self.subTest(support=support):
                t = dataclasses.replace(TEAM,servants=names,support_place=support)
                loop = self.loop(t,capped=range(1,7),capped_seen=range(1,7))
                own = set(range(1,7)) - {support}
                self.assertEqual(loop.to_feed,own)
                with patch.object(care,"_identity",return_value=True), \
                     patch.object(quest,"feed_lantern",return_value=Fed("fed",None,None)) as feed:
                    self.assertFalse(loop._feed())
                self.assertEqual([c.args[4] for c in feed.call_args_list],sorted(own))
                self.assertEqual(loop.result.lanterns,{p:1 for p in own})
                self.assertEqual(loop.lanterns[support-1],0)

    def test_permission_revoked_inside_native_lantern(self):
        loop = self.loop(capped=(3,))
        device = loop.device
        def revoke(received, *args):
            self.flags["lanterns"] = False
            received.tap(1000,900)
            self.fail("input passed after disabling lanterns")
        with patch.object(care,"_identity",return_value=True), \
             patch.object(quest,"feed_lantern",side_effect=revoke):
            self.assertEqual(run_task(loop._feed,loop.cancel)["ended"],"bond.care")
        self.assertIs(loop.device,device)
        self.assertFalse(device.actions)
        self.assertFalse(loop.result.lanterns)

    def test_off_disallows_old_allowance(self):
        self.flags["lanterns"] = False
        t = dataclasses.replace(TEAM,lanterns=(5,5,5,5,0,0),bond_ignore=(1,))
        loop = self.loop(t,capped=(1,))
        self.assertFalse(loop.to_feed)
        self.assertEqual(loop.bond_full,[1])
        self.assertEqual(run_task(loop.run,loop.cancel)["ended"],"bond.care")
        self.assertEqual(loop.device.actions,[])

    def test_known_top_no_spend(self):
        team = dataclasses.replace(TEAM)
        app = SimpleNamespace(bond_states=lambda *_: {NAMES[0]: {"level":15, "cap":15, "max":True}})
        App.known_bond(app, team)
        loop = self.loop(team, capped=(1,2), capped_seen=(1,2))
        self.assertFalse(loop.to_feed)
        self.assertEqual(loop.lanterns[0], 0)
        loop.max_seen.add(0)
        loop._bond_max(self.frame)
        self.assertFalse(loop.bond_full or loop.to_feed or loop.ended_early)
        self.assertEqual(loop.device.actions, [])

    def test_first_party_capped_with_one_lantern_feeds_before_start(self):
        team = dataclasses.replace(TEAM, times=1, lanterns=(1,0,0,0,0,0), bond_stop=True)
        app = SimpleNamespace(bond_states=lambda *_: {NAMES[0]: {"level":14, "cap":14, "max":1}})
        App.known_bond(app, team)
        loop = self.loop(team, capped=(1,), capped_seen=(1,))
        self.assertIsNone(loop.ended_early)
        self.assertFalse(loop.bond_full)
        self.assertEqual(loop.to_feed, {1})
        self.assertEqual(loop.lanterns[0], 1)
        loop.party_switched = loop.party_checked = loop.cards_read = True
        with patch.object(care, "_identity", return_value=True), \
             patch.object(quest, "feed_lantern", return_value=Fed("fed",None,None)) as feed, \
             patch.object(loop, "_leave") as leave, patch.object(loop, "_teapot"), \
             patch.object(loop, "_started") as started:
            loop._handle("party", self.frame, True, False)
            feed.assert_called_once()
            self.assertEqual(leave.call_args.args[0], "party.start")
            started.assert_called_once()
        self.assertFalse(loop.bond_full)
        self.assertFalse(loop.to_feed)
        self.assertEqual(loop.result.lanterns, {1:1})
        self.assertEqual(loop.lanterns[0], 0)

    def test_new_max_goes_to_reentry_without_early_stop(self):
        loop = self.loop()
        loop._note_results("bond", ([None]*5, [None,{"level":10,"cap":10,"max":1},None,None,None]))
        loop._bond_max(self.frame)
        self.assertEqual(loop.to_feed, {3})
        self.assertFalse(loop.bond_full)
        with patch.object(loop, "_leave") as leave, patch.object(loop, "_again_ap"):
            self.assertIsNone(loop._handle("run.again", self.frame, True, False))
            leave.assert_called_once_with("run.again.no", "run.again")
        self.assertTrue(loop.reenter)

    def test_own_places_and_low_star_result(self):
        team = dataclasses.replace(TEAM, bond_ignore=(5,), lanterns=(0,5,0,0,5,0))
        loop = self.loop(team, capped=(1,2))
        self.assertEqual(loop._own_places(), [1,3,4,5,6])
        self.assertEqual(loop.to_feed, {1})
        self.assertEqual(loop.lanterns, [5,0,5,5,0,0])
        loop._note_results("bond", ([100]*5, [{"level":14},None,None,{"level":9},{"level":8}]))
        self.assertEqual(loop.lanterns[0], 1)
        self.assertEqual(loop.bond_full, [5])
        with patch.object(loop, "_leave") as leave, patch.object(loop, "_again_ap"):
            loop.result.runs = 5
            with self.assertRaises(quest.TaskError) as caught:
                loop._handle("run.again", self.frame, True, False)
            self.assertEqual(caught.exception.code, "bond.care")
            leave.assert_called_once_with("run.again.no", "run.again")

    def test_15_and_unknown_never_fed(self):
        team = dataclasses.replace(TEAM, servants=NAMES[:3]+("不明从者",)+NAMES[4:])
        loop = self.loop(team, capped=(1,4))
        loop._note_results("bond", ([None]*5, [{"level":15, "max":True},None,None,None,None]))
        self.assertEqual(set(loop.bond_full), {4})
        with patch.object(quest, "feed_lantern") as feed:
            with self.assertRaises(quest.TaskError):
                loop._feed()
            feed.assert_not_called()

    def test_original_accounting_and_remaining(self):
        loop = self.loop(capped=(1,3))
        with patch.object(care, "_identity", return_value=True), \
             patch.object(quest, "feed_lantern", side_effect=[Fed("fed",None,None),
                                                            Fed("notCapped",12,13)]) as fn:
            self.assertFalse(loop._feed())
            self.assertEqual(fn.call_count, 2)
            self.assertEqual(loop.result.lanterns, {1:1})
            self.assertEqual(loop.lanterns, [4,0,5,5,0,0])
            loop._feed()
            self.assertEqual(fn.call_count, 2)
        self.assertEqual([fields for event, fields in self.events if event == "lantern"],
                         [{"place":1, "left":4, "servant":NAMES[0]}])

    def test_missing_unread_top_stop_without_retry(self):
        for outcome, expected in ((LanternError("lantern.none","empty"),"lantern.none"),
                                  (Fed("unread",None,None),"bond.care"), (Fed("top",15,15),"bond.care")):
            loop = self.loop(capped=(1,3))
            with patch.object(care, "_identity", return_value=True), \
                 patch.object(quest, "feed_lantern", side_effect=[outcome]) as feed:
                self.assertEqual(run_task(loop._feed, loop.cancel)["ended"], expected)
                self.assertEqual(feed.call_count, 1)
                self.assertEqual(loop.result.lanterns, {})

    def test_unconfirmed_or_disabled_no_spend(self):
        for enabled in [True, False]:
            self.flags["lanterns"] = True
            loop = self.loop(capped=(1,))
            self.flags["lanterns"] = enabled
            with patch.object(quest, "feed_lantern") as feed:
                self.assertEqual(run_task(loop._feed, loop.cancel)["ended"], "bond.care")
                feed.assert_not_called()
                self.assertFalse(loop.device.actions)

    def test_real_offline_party_image(self):
        path = SAMPLES / "枪柱出击编队.png"
        if not path.is_file():
            self.skipTest("No local party screenshot")
        image = to_design(pictures.read(str(path)))
        loop = self.loop(image=image)
        for p in (1,3,4):
            self.assertTrue(care._identity(loop, ROOT, p))
        for p in (2,5,6):
            self.assertFalse(care._identity(loop, ROOT, p))
        wrong = self.loop(dataclasses.replace(TEAM, servants=(NAMES[2],)+NAMES[1:]), image=image)
        self.assertFalse(care._identity(wrong, ROOT, 1))
        self.assertEqual(loop.device.actions + wrong.device.actions, [])

    def test_room_limit_and_resume(self):
        loop = self.loop(quest=object())
        loop.navigations = 1
        fn = Mock()
        with patch.dict(sys.modules, {"care.flow":SimpleNamespace(make_room=fn)}):
            self.assertEqual(loop._make_room(), "busy")
            self.assertEqual(loop.navigations, 0)
            fn.assert_called_once_with(loop, ROOT, False)
            self.flags["grails"] = True
            loop.result.runs = 2
            self.assertEqual(loop._make_room(), "busy")
            self.assertTrue(loop.back_in)
            fn.assert_called_with(loop, ROOT, True)
            self.assertEqual(run_task(loop._make_room, loop.cancel)["ended"], "box.again")
            self.assertEqual(fn.call_count, 2)

    def test_entry_timeout_has_a_distinct_report_and_no_sell_fallback(self):
        loop = self.loop(box_full="sell")
        msg = "从者强化已补点 3 次"
        with patch("care.flow.make_room", side_effect=care.EnhanceEntryError(msg)):
            result = run_task(loop._make_room, loop.cancel)
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["ended"], "box.enhanceTimeout")
        self.assertEqual(result["error"], {"key": "task.error.box.enhanceTimeout", "detail": msg})
        self.assertEqual(loop.device.actions, [])

    def test_room_failure_or_cancel_never_falls_back(self):
        loop = self.loop(box_full="sell")
        fn = Mock(side_effect=RuntimeError("offline"))
        with patch.dict(sys.modules, {"care.flow":SimpleNamespace(make_room=fn)}):
            self.assertEqual(run_task(loop._make_room, loop.cancel)["ended"], "box.stuck")
            loop.cancel.set()
            with self.assertRaises(Cancelled):
                loop._make_room()
            self.assertEqual(fn.call_count, 1)
            self.assertEqual(loop.device.actions, [])

if __name__ == "__main__":
    unittest.main(verbosity=2)
