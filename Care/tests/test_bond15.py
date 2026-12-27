"""Isolated bond-15 regressions. No real accounts, screenshots or devices."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
from care import integration as care
from care.bond15 import History
from care.settings import post_defaults
from witchalice.device import ReplayDevice
from witchalice.files.team import Team
from witchalice.flows.quest import QuestLoop, TaskError
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.vision.readers import Readers
from witchalice.waiting import Cancel, FakeClock
from witchalice_app.app import App

ROOT = Path(__file__).resolve().parents[2]
NAMES = ("甲", "乙", "丙", "丁", "戊", "己")
CATALOG = {name: (str(101+i), 4 if i == 5 else 5) for i, name in enumerate(NAMES)}
TEAM = Team("offline", "CH", "grand", None, 5, servants=NAMES, support_place=2)
TOP = {"level": 15, "cap": 15, "max": True}


class Bond15(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.layout = Layout.load("CH")
        cls.classifier = Classifier.load("CH")
        cls.readers = Readers.load("CH")
        cls.frame = np.zeros((1080, 1920, 3), np.uint8)
        care.install(ROOT)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.base = self.root / "config/accounts"
        for key in ("one", "two"):
            (self.base / key).mkdir(parents=True)
        self.manager = SimpleNamespace(active_id="one", account_dir=lambda key: self.base / key,
                                       get=lambda key: {"server": "CH"})
        self.rows = {}
        self.app = SimpleNamespace(accounts=self.manager, bond_states=lambda *_: self.rows)
        self.flags = {"lanterns": True}
        bind = History.bind
        self.enterContext(patch.object(History, "bind", side_effect=lambda _, *args: bind(self.root, *args)))
        self.enterContext(patch.object(care, "switches", return_value=self.flags))
        self.top_action = "pause"
        self.enterContext(patch.object(care, "post_rules",
            side_effect=lambda _, flags: dict(post_defaults(flags), at15=self.top_action)))
        self.enterContext(patch.object(care, "_catalog", return_value=CATALOG))

    @property
    def path(self):
        return self.base / self.manager.active_id / "care-bond15-CH.json"

    def seed(self, *ids):
        self.path.write_text(json.dumps({"version": 1, "server": "CH", "ids": ids}), encoding="utf-8")

    def ids(self):
        return json.loads(self.path.read_text("utf-8"))["ids"]

    def loop(self, team=TEAM, *, known=True, **options):
        if known:
            team = replace(team)
            App.known_bond(self.app, team)
        device = ReplayDevice([(self.frame, None)], limit=4)
        return QuestLoop(device, self.layout, self.classifier, self.readers, team,
                         Cancel(), FakeClock(), lambda *args, **kw: None, **options)

    def test_approved_five_star_continues_at_fifteen_but_not_low_rarity(self):
        self.top_action = "allow"
        self.seed(101, 102)
        self.rows = {"甲": {"level": 14, "cap": 14, "max": True}}
        loop = self.loop(capped=(1, 2))
        self.assertFalse(loop.bond_full or loop.to_feed or loop.ended_early)
        loop._note_results("bond", ([None]*5, [TOP, TOP, None, None, TOP]))
        loop._bond_max(self.frame)
        self.assertEqual(set(loop.bond_full), {6})
        self.assertEqual(loop._era_nine, {6})
        self.assertFalse(loop.to_feed or loop.lanterns[0] or loop.lanterns[2])
        self.assertEqual(set(self.ids()), {101, 102, 103, 106})

    def test_manual_seed_beats_stale_rows_both_lines_without_feeding(self):
        self.seed(101, 102, 105)
        self.rows = {"甲": {"level": 14, "cap": 14, "max": True}}
        for auto in (False, True):
            self.flags["lanterns"] = auto
            loop = self.loop(replace(TEAM, bond_ignore=(1, 5)), capped=(1, 2))
            self.assertEqual(set(loop.bond_full), {1, 5})
            self.assertEqual(loop._care_latest_ids[101], 15)
            self.assertFalse(loop.to_feed)
            with self.assertRaises(TaskError) as caught:
                loop.run()
            self.assertEqual(caught.exception.code, "bond.care")
            self.assertFalse(loop.device.actions)

    def test_results_persist_and_follow_id_after_reorder(self):
        loop = self.loop()
        loop._note_results("bond", ([None]*5, [None, TOP, None, TOP, None]))
        self.assertEqual(set(loop.bond_full), {3, 5})
        self.assertEqual(self.ids(), [103, 105])
        moved = replace(TEAM, servants=("戊", "丙", "甲", "乙", "丁", "己"))
        self.assertEqual(self.loop(moved).bond_full, [1])
        self.assertEqual(self.ids(), [103, 105])

    def test_only_own_positions_even_when_support_moves(self):
        for support in range(1, 7):
            self.seed(100+support)
            team = replace(TEAM, support_place=support)
            loop = self.loop(team)
            self.assertFalse(loop.bond_full)
            loop._note_results("bond", ([None]*5, [None, None, None, None, TOP]))
            own = 6 if support != 6 else 5
            self.assertEqual(self.ids(), sorted([100+support, 100+own]))

    def test_native_max_at_14_and_low_star_9_keep_previous_policy(self):
        self.rows = {"甲": {"level": 14, "cap": 14, "max": True},
                     "戊": {"level": 14, "cap": 15, "max": False},
                     "己": {"level": 9, "cap": 10, "max": False}}
        loop = self.loop(capped=(1,))
        self.assertEqual(loop.bond_full, [6])
        self.assertEqual(loop.to_feed, {1})
        self.assertEqual(loop.lanterns[0], 1)
        self.assertFalse(self.path.exists())

    def test_records_are_scoped_to_the_bound_account_and_server(self):
        self.seed(101)
        self.assertEqual(self.loop().bond_full, [1])
        self.assertFalse(self.loop(replace(TEAM, server="JP"))._care_bond)
        self.manager.active_id = "two"
        self.path.with_name("care-bond15-JP.json").write_text('{"version":1,"server":"JP","ids":[101]}')
        self.assertFalse(self.loop().bond_full)
        self.rows = {"甲": TOP, "乙": TOP}
        self.assertEqual(self.loop().bond_full, [1])
        self.assertEqual(self.ids(), [101])

    def test_switch_before_start_or_result_does_not_redirect_write(self):
        team = replace(TEAM)
        App.known_bond(self.app, team)
        self.manager.active_id = "two"
        with self.assertRaises(TaskError):
            self.loop(team, known=False)
        loop = self.loop()
        self.manager.active_id = "one"
        loop._note_results("bond", ([None]*5, [TOP, None, None, None, None]))
        self.assertIn(1, loop.bond_full)
        self.assertFalse(list(self.base.glob("*/care-bond15-*.json")))

    def test_roster_and_owned_parsed_cards_survive_older_import(self):
        folder = self.path.parent
        top = {"bondFrom":"results", "bondLevel":15, "bondCap":15}
        roster = {"servants":{"CH":{"戊":top}, "JP":{"丁":top}}}
        (folder / "roster.json").write_text(json.dumps(roster))
        export = {"servants":[{"svtId":101}], "collection":[{"svtId":101, "friendshipRank":15},
                                                            {"svtId":103, "friendshipRank":15}]}
        path = folder / "sniffs/toplogin-20250101-000000.parsed.json"
        path.parent.mkdir()
        path.write_text(json.dumps(export))
        self.assertEqual(set(self.loop().bond_full), {1, 5})
        self.assertEqual(self.ids(), [101, 105])
        export["collection"][0]["friendshipRank"] = 14
        path.write_text(json.dumps(export))
        self.assertEqual(set(self.loop().bond_full), {1, 5})

    def test_malformed_ledger_stops_and_is_never_replaced(self):
        for text in ("{", "{}", '{"version":1,"server":"CH","ids":[true]}',
                     '{"version":1,"server":"JP","ids":[103]}'):
            self.path.write_text(text)
            with self.assertRaises(TaskError) as caught:
                self.loop()
            self.assertEqual(caught.exception.code, "bond.care")
            self.assertEqual(self.path.read_text(), text)

    def test_no_unreliable_or_misaligned_permanent_ids(self):
        bad = [{"level": True}, {"level": 15, "cap": 12}, {"level": 14, "cap": 15}, None, None]
        self.loop()._note_results("bond", ([None]*5, bad))
        self.loop()._note_results("bond", ([None]*5, [TOP]))
        self.assertFalse(self.path.exists())

    def test_standalone_one_time_hook_cannot_clear_other_places_or_ledger(self):
        self.seed(101, 105)
        base = care._consider

        def one_place(loop, place, reading):
            if place != 1:
                base(loop, place, reading)
            else:
                loop.lanterns[0] = 0

        with patch.object(care, "_consider", side_effect=one_place):
            loop = self.loop()
            self.assertEqual(loop.bond_full, [5])
            self.assertEqual(loop.lanterns[0], 0)
        self.assertEqual(set(self.loop().bond_full), {1, 5})
        self.assertEqual(self.ids(), [101, 105])

    def test_reused_team_is_protected_for_each_worker_even_after_read_failure(self):
        self.seed(105)
        team = replace(TEAM)
        with patch.object(self.app, "bond_states", side_effect=OSError("unavailable roster")):
            with self.assertRaises(OSError):
                App.known_bond(self.app, team)
        for _ in range(2):
            self.assertEqual(self.loop(team, known=False).bond_full, [5])

    def test_parallel_and_interrupted_updates_preserve_all_ids(self):
        history = self.loop()._care_history
        with ThreadPoolExecutor(max_workers=4) as workers:
            list(workers.map(history.remember, [{101}, {105}, {103}, {106}]))
        self.assertEqual(self.ids(), [101, 103, 105, 106])
        with patch("care.bond15.os.replace", side_effect=OSError("offline test")):
            with self.assertRaises(OSError):
                history.remember({104})
        self.assertEqual(self.ids(), [101, 103, 105, 106])
        self.assertFalse(list(self.path.parent.glob("*.tmp")))
