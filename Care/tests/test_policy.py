"""Offline, account-bound policy tests. All device calls are synthetic."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import tempfile
from types import MethodType, SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np
from care import flow, imports, integration, lanterns, settings
from care.bond15 import History
from witchalice.device import ReplayDevice
from witchalice.files.team import Team
from witchalice.flows import quest, lantern
from witchalice.flows.lantern import Fed
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.vision.readers import Readers
from witchalice.waiting import Cancel, Cancelled, FakeClock
from witchalice_app.app import App


class Account(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.base = self.root / "config/accounts"
        self.folder = self.base / "one"
        self.folder.mkdir(parents=True)
        self.enterContext(patch.object(settings, "SETTINGS", self.root / "care-settings.json"))
        self.enterContext(patch.object(settings, "_scoped", {}))
        self.manager = SimpleNamespace(active_id="one", get=lambda _: {"server": "CH"},
                                       account_dir=lambda key: self.base / key)
        self.rows = {}
        self.app = SimpleNamespace(data_dir=self.base.parent, accounts=self.manager,
                                   bond_states=lambda *_: self.rows)
        self.scope = History.bind(self.root, self.manager, "one", "CH")

    @staticmethod
    def save(path, value):
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(json.dumps(value), encoding="utf-8")
        return path

    def get(self):
        return settings.status(self.app)

    def update(self, **changes):
        return settings.update_settings(changes, app=self.app)

    def add_snapshot(self, *, when=None, suffix="", **updates):
        when = when or datetime.now()
        filename = f"toplogin-{when:%Y%m%d-%H%M%S}{suffix}.parsed.json"
        self.save(self.root / "assets/atlas/userdata/CN/servants.json",
                  {"101": ["甲", "saber", 5], "106": ["己", "archer", 4]})
        cards = [dict(id=1, svtId=101, lv=70, limitCount=4, np=1, status=0, storage=False),
                 dict(id=2, svtId=106, lv=70, limitCount=4, np=2, status=16, storage=False)]
        data = dict(summary=dict(salvaged=False, servants=2), servants=cards, collection=[])
        return self.save(self.folder / "sniffs" / filename, {**data, **updates})


class Routes(Account):
    def test_lantern_targets_and_exemptions_are_atomic_and_account_local(self):
        before = self.get()
        self.assertEqual(before["lanternRules"], {"mode":"five","target":15,"targets":{}})
        self.assertEqual(before["at15Exempt"], [])
        self.update(expectedAccount="one", expectedRevision=before["careRevision"], lanterns=True,
                    lanternRules=dict(mode="selected", targets={"101":11,"106":14}), at15Exempt=[6,1,3])
        saved = self.get()
        self.assertNotEqual(saved["careRevision"], before["careRevision"])
        self.assertEqual(saved["at15Exempt"], [1,3,6])
        self.assertEqual(saved["lanternRules"]["targets"], {"101":11,"106":14})
        with self.assertRaises(settings.PolicyConflict):
            self.update(expectedAccount="one", expectedRevision=before["careRevision"], at15Exempt=[])
        for value in (True, [0], [7], [1,1], ["2"], [True], None, {}):
            with self.assertRaises(ValueError):
                self.update(at15Exempt=value)
        for values in ({}, {"mode":"all"}, {"target":10}, {"target":16}, {"target":True},
                       {"targets":{"101":"15"}}, {"targets":{"101":16}}, {"targets":{"01":11}},
                       {"targets":{"甲":14}}, {"targets":[]}, {"targets":None}, {"malformed":1}):
            with self.assertRaises(ValueError):
                self.update(lanternRules=values, at15Exempt=[])
        self.assertEqual(self.get()["careRevision"], saved["careRevision"])
        (self.base / "two").mkdir()
        self.manager.active_id = "two"
        self.assertEqual(self.get()["lanternRules"], lanterns.defaults())
        self.assertEqual(self.get()["at15Exempt"], [])
        self.manager.active_id = "one"
        self.update(at15Exempt=[], lanternRules=dict(targets={}))
        self.assertEqual(self.get()["at15Exempt"], [])
        self.assertEqual(self.get()["lanternRules"]["targets"], {})

    def test_preview_obeys_own_target_cap_and_only_exact_fifteen(self):
        rules = dict(mode="selected", target=15, targets={"106":13})
        def preview(level, place=6, rarity=4, sid=106, own=True, capped=False, active=True):
            post = dict(nine="replace", at15="pause", cap="lantern" if active else "pause")
            return settings.dry_run(post, level=level, place=place, servantId=sid, own=own, capped=capped,
                                    rarity=rarity, lantern_rules=rules, exempt=[1,6])["action"]
        self.assertEqual(preview(9), "continue")
        self.assertEqual(preview(9, active=False), "replace")
        self.assertEqual(preview(12, capped=True), "lantern")
        self.assertEqual(preview(12, rarity=0, capped=True), "lantern")
        self.assertEqual(preview(13, capped=True), "replace")
        self.assertEqual(preview(15, capped=True), "allow")
        self.assertEqual(preview(15, place=3), "replace")
        self.assertEqual(preview(14, place=1, rarity=5, sid=101, capped=True), "pause")
        self.assertEqual(preview(15, place=1, rarity=5, sid=101), "allow")
        self.assertEqual(preview(15, place=3, rarity=5, sid=101), "pause")
        self.assertEqual(preview(12, own=False, capped=True), "continue")

    def test_concurrent_policy_updates_and_legacy_clients(self):
        token = self.get()["careRevision"]
        self.assertEqual(token, self.get()["careRevision"])
        self.assertFalse(list(self.folder.iterdir()))

        def write(key):
            try:
                self.update(expectedAccount="one", expectedRevision=token, post={key: "suggest"})
            except settings.PolicyConflict:
                return False
            return True

        with ThreadPoolExecutor(max_workers=2) as pool:
            winners = list(pool.map(write, ("nine", "at15")))
        self.assertEqual(sum(winners), 1)
        view = self.get()
        self.assertEqual([view["post"][k] == "suggest" for k in ("nine", "at15")], winners)
        self.assertNotEqual(view["careRevision"], token)
        # Old clients can still save, but cannot silently invalidate the draft
        # even if they toggle an option back to its original value.
        self.update(embers=True)
        self.update(embers=False)
        self.assertEqual(view["post"], self.get()["post"])
        self.assertNotEqual(view["careRevision"], self.get()["careRevision"])
        path = self.folder / "care-policy-CH.json"
        unchanged = path.read_bytes()
        for args in (dict(expectedRevision=self.get()["careRevision"]),
                     dict(expectedRevision=None, expectedAccount="one"),
                     dict(expectedRevision=view["careRevision"], expectedAccount="one"),
                     dict(expectedRevision=self.get()["careRevision"], expectedAccount="two")):
            with self.assertRaises(ValueError):
                self.update(**args, grails=True)
            self.assertEqual(path.read_bytes(), unchanged)
        (self.base / "two").mkdir()
        self.manager.active_id = "two"
        with self.assertRaises(ValueError):
            self.update(expectedAccount="one", expectedRevision=token, grails=True)
        self.assertFalse((self.base / "two/care-policy-CH.json").exists())

    def test_scope_paths_and_per_account_changes(self):
        view = self.get()
        self.assertTrue(view["careReady"])
        self.assertEqual(view["careAccount"], "one")
        self.assertFalse(any(view["switches"].values()))
        self.update(expectedAccount="one", post={"box": "feed", "cap": "lantern"},
                    limits={"grails": 1, "embers": 200}, grails=True)
        self.assertTrue(all(self.get()["switches"].values()))
        self.assertEqual(self.get()["limits"], dict(embers=200, grails=1, lanterns=0))
        self.update(embers=False)
        self.assertEqual(self.get()["post"]["box"], "native")
        self.update(post={"box": "pause", "cap": "suggest"})
        self.update(embers=False, lanterns=False)
        self.assertEqual(self.get()["post"], dict(box="pause", cap="suggest", nine="replace", at15="allow"))
        settings.report("stopped", "账号一的暂停", self.scope)
        (self.base / "two").mkdir()
        self.manager.active_id = "two"
        self.assertFalse(any(self.get()["switches"].values()))
        self.assertNotEqual(self.get()["message"], "账号一的暂停")
        self.assertFalse(any(self.get()["limits"].values()))
        with self.assertRaises(ValueError):
            self.update(embers=True, expectedAccount="one")
        with self.assertRaises(RuntimeError):
            settings.switches(self.scope)
        self.assertFalse((self.base / "two/care-policy-CH.json").exists())
        self.manager.active_id = "one"
        self.assertEqual(self.get()["message"], "账号一的暂停")
        self.assertEqual(self.get()["post"]["cap"], "suggest")
        self.manager.get = lambda _: {"server": "JP"}
        self.assertFalse(self.get()["careReady"])
        self.assertFalse(any(self.get()["switches"].values()))
        with self.assertRaises(ValueError):
            self.update(embers=True)

    def test_invalid_policy_update_never_changes_disk(self):
        self.update(post={"box": "pause"})
        path = self.folder / "care-policy-CH.json"
        old = path.read_bytes()
        for args in (dict(post={"box": "sell"}), dict(post={"nine": "continue"}), dict(post={}),
                     dict(post={"cap": "lantern"}, lanterns=False), dict(post={"x": "pause"}),
                     dict(limits={"embers": True}), dict(limits={"grails": -1}),
                     dict(limits={"lanterns": 100000}), dict(limits={}), dict(limits={"quartz": 1}),
                     dict(embers="false"), dict(expectedAccount="one"), dict()):
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.update(**args)
            self.assertEqual(path.read_bytes(), old)
        self.save(path, dict(json.loads(old), owner="two"))
        self.assertFalse(self.get()["careReady"])
        with self.assertRaises(RuntimeError):
            settings.switches(self.scope)

    def test_replace_only_applies_to_owned_low_rarity_at_nine(self):
        original = self.get()
        self.assertEqual(original["post"]["nine"], "replace")
        self.update(post={"nine": "replace"}, expectedAccount="one", expectedRevision=original["careRevision"])
        changed = self.get()
        self.assertEqual(changed["post"], dict(original["post"], nine="replace"))
        self.assertEqual(changed["switches"], original["switches"])
        self.assertEqual(changed["limits"], original["limits"])
        path = self.folder / "care-policy-CH.json"
        saved = path.read_bytes()
        for key in ("box", "cap"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.update(post={key: "replace"})
        self.assertEqual(saved, path.read_bytes())
        self.update(post={"at15": "replace"})
        self.assertEqual(self.get()["post"]["at15"], "replace")
        self.assertEqual(settings.dry_run({"at15": "replace"}, level=15, rarity=5, capped=True)["action"], "replace")
        plan = changed["post"]
        for star in range(1, 5):
            for level in (9, 10, 14):
                result = settings.dry_run(plan, level=level, rarity=star)
                self.assertEqual(result["action"], "replace")
                self.assertIn("羁绊最高", result["reason"])
                self.assertIn("暂停", result["reason"])
        for fields, expected in (
                (dict(level=8, rarity=4), "continue"),
                (dict(level=9, rarity=5), "continue"),
                (dict(level=9, rarity=4, own=False), "continue"),
                (dict(level=9, rarity=None), "pause"),
                (dict(level=None, rarity=4, capped=True), "pause"),
                (dict(level=15, rarity=4, capped=True), "replace"),
                (dict(level=15, rarity=5, capped=True), "allow"),
                (dict(level=15, rarity=0, capped=True), "pause"),
                (dict(level=10, rarity=5, capped=True), "pause")):
            self.assertEqual(settings.dry_run(plan, **fields)["action"], expected)
        (self.base / "two").mkdir()
        self.manager.active_id = "two"
        self.assertEqual(self.get()["post"]["nine"], "replace")

    def test_bond_rule_upgrade_does_not_override_new_explicit_pauses(self):
        self.update(post={"nine": "pause", "at15": "pause"})
        path = self.folder / "care-policy-CH.json"
        saved = json.loads(path.read_bytes())
        self.assertIs(saved.pop("bondRulesV2"), True)
        self.assertEqual(self.get()["post"], saved["post"])
        self.save(path, saved)
        self.assertEqual(self.get()["post"], dict(saved["post"], nine="replace", at15="allow"))
        self.update(post={"nine": "pause", "at15": "pause"})
        self.assertEqual(self.get()["post"], saved["post"])

    def test_post_decision_and_preview_are_pure(self):
        post = dict(box="feed", nine="suggest", cap="lantern", at15="pause")
        def outcome(**kw):
            return settings.dry_run(post, **kw)["action"]
        self.assertEqual(outcome(event="box"), "feed")
        self.assertEqual(outcome(level=15, rarity=3, capped=True, own=False), "continue")
        self.assertEqual(outcome(level=9, rarity=5), "continue")
        self.assertEqual(outcome(level=7, rarity=4, capped=True), "pause")
        self.assertEqual(outcome(level=10, rarity=5, capped=False), "continue")
        for level in range(10, 15):
            self.assertEqual(outcome(level=level, rarity=5, capped=True), "lantern")
        for star in range(1, 5):
            for level in range(9, 16):
                self.assertEqual(outcome(level=level, rarity=star, capped=True), "suggest")
        for level, rarity in ((15, 5), (15, 0), (10, None), (None, 5), (9, 5), (11, 6), (True, 5)):
            self.assertEqual(outcome(level=level, rarity=rarity, capped=True), "pause")
        for values in (dict(own=0), dict(capped="false"), dict(event="buy")):
            with self.assertRaises(ValueError):
                outcome(**values)
        self.assertFalse(list(self.folder.iterdir()))

    def test_migration_is_only_for_existing_sole_account(self):
        self.add_snapshot()
        self.save(settings.SETTINGS, dict(embers=True))
        self.assertTrue(self.get()["switches"]["embers"])
        (self.base / "two").mkdir()
        self.assertFalse(self.get()["switches"]["embers"])
        self.manager.active_id = "two"
        self.assertFalse(self.get()["switches"]["embers"])
        self.assertFalse(any(settings.switches(None).values()))


class DailyLimits(Account):
    def test_same_slot_after_reimport_cannot_display_previous_stop_or_replacements(self):
        settings.report("stopped", "旧账号", self.scope, replacements=[{"place":5}], team="旧队伍")
        self.assertEqual(self.get()["replacementTeam"], "旧队伍")
        self.manager.get = lambda _: {"server":"CH", "lastImport":{"at":"changed"}}
        state = self.get()
        self.assertNotIn("旧账号", state["message"])
        self.assertIsNone(state["replacementTeam"])
        self.assertFalse(state["replacementSlots"])

    def test_reimport_or_changed_player_does_not_authorize_previous_job(self):
        meta = dict(server="CH", id="one", userId="player-A", lastImport={"at":"first"})
        self.manager.get = lambda _: meta
        self.update(embers=True)
        bound = History.bind(self.root, self.manager, "one", "CH")
        for changes in (dict(id="two"), dict(server=None), dict(userId="player-B"),
                        dict(lastImport={"at":"later"})):
            with self.subTest(changes=changes), patch.dict(meta, changes):
                with self.assertRaises(RuntimeError), settings.spend(bound, "embers", 1):
                    self.fail("old job could have spent on the new import")
        self.assertFalse((self.folder / "care-spend-CH.json").exists())
        self.assertNotIn("player-A", str(self.get()))

    def test_recheck_blocks_lower_limit_disabled_and_midnight(self):
        self.update(embers=True, grails=True, limits={"embers": 8})
        with self.assertRaisesRegex(RuntimeError, "上限已变化"), settings.spend(self.scope, "embers", 5) as charge:
            self.update(limits={"embers": 4})
            charge.verify()
        self.assertEqual(self.get()["spentToday"]["embers"], 5)
        # Restore a feasible EXP allowance before testing a switch change
        # that occurs specifically after the grail reservation.
        self.update(limits={"embers": 8})
        with self.assertRaisesRegex(RuntimeError, "开关已关闭"), settings.spend(self.scope, "grails", 1) as charge:
            self.update(embers=False)
            charge.verify()
        self.update(embers=True)
        class Tomorrow(datetime):
            @classmethod
            def now(cls):
                return datetime.now() + timedelta(days=1)
        with self.assertRaisesRegex(RuntimeError, "跨日"), settings.spend(self.scope, "grails", 1) as charge:
            with patch.object(settings, "datetime", Tomorrow):
                charge.verify()
        self.assertEqual(self.get()["spentToday"]["grails"], 2)

    def test_interruption_after_input_and_failed_settlement_cannot_free_budget(self):
        self.update(embers=True, limits={"embers": 2})
        with self.assertRaises(KeyboardInterrupt), settings.spend(self.scope, "embers", 1) as charge:
            charge.verify()
            raise KeyboardInterrupt
        self.assertEqual(self.get()["recentSpend"][0]["state"], "uncertain")
        replace_file = settings.os.replace
        with patch.object(settings.os, "replace", wraps=replace_file) as write:
            with self.assertRaisesRegex(RuntimeError, "已预留"), settings.spend(self.scope, "embers", 1) as charge:
                charge.verify()
                write.side_effect = OSError("offline")
        self.assertEqual(self.get()["recentSpend"][0]["state"], "reserved")
        with self.assertRaisesRegex(RuntimeError, "今日上限"), settings.spend(self.scope, "embers", 1):
            self.fail("replayed an uncertain input")

    def test_ambiguous_json_and_linked_ledgers_never_authorize_spending(self):
        self.update(embers=True, limits={"embers": 1})
        with settings.spend(self.scope, "embers", 1):
            pass
        path = self.folder / "care-spend-CH.json"
        raw = path.read_text("utf-8")
        path.write_text(raw.rstrip()[:-1]+', "days":{}, "events":[]}', "utf-8")
        self.assertFalse(self.get()["careReady"])
        with self.assertRaises(RuntimeError), settings.spend(self.scope, "embers", 1):
            self.fail("duplicate fields reset the budget")
        path.write_text(raw, "utf-8")
        try:
            os.link(path, self.base / "linked.json")
        except OSError:
            self.skipTest("hardlinks unsupported")
        self.assertFalse(self.get()["careReady"])

    def test_budget_counts_batches_atomically_per_day_and_account(self):
        self.update(embers=True, grails=True, limits={"embers": 20, "grails": 1})
        with settings.spend(self.scope, "embers", 15):
            self.assertEqual(self.get()["recentSpend"][0]["state"], "reserved")
        self.assertEqual(self.get()["recentSpend"][0]["state"], "submitted")
        with self.assertRaisesRegex(RuntimeError, "今日上限"), settings.spend(self.scope, "embers", 6):
            self.fail("overspending allowed")
        with settings.spend(self.scope, "embers", 5):
            pass
        self.assertEqual(self.get()["spentToday"]["embers"], 20)
        with self.assertRaisesRegex(settings.DailyLimitReached, "种火"), settings.spend(self.scope, "grails", 1):
            self.fail("a grail must not be spent after reaching the EXP daily limit")
        self.assertEqual(self.get()["spentToday"]["grails"], 0)
        self.update(limits={"embers": 21})
        with self.assertRaisesRegex(RuntimeError, "画面未确认"), settings.spend(self.scope, "grails", 1):
            raise RuntimeError("画面未确认")
        state = self.get()
        self.assertEqual(state["recentSpend"][0]["state"], "uncertain")
        self.assertEqual(set(state["recentSpend"][0]), {"at", "kind", "count", "state"})
        with self.assertRaisesRegex(RuntimeError, "今日上限"), settings.spend(self.scope, "grails", 1):
            self.fail("ambiguous transaction retried")

        class Tomorrow(datetime):
            @classmethod
            def now(cls):
                return datetime.now() + timedelta(days=1)
        with patch.object(settings, "datetime", Tomorrow):
            self.assertFalse(any(self.get()["spentToday"].values()))
            with settings.spend(self.scope, "grails", 1):
                pass
            self.assertEqual(self.get()["spentToday"]["grails"], 1)
        (self.base / "two").mkdir()
        self.manager.active_id = "two"
        self.assertEqual(self.get()["recentSpend"], [])
        with self.assertRaises(RuntimeError), settings.spend(self.scope, "embers", 1):
            self.fail("wrong account")

    def test_release_only_for_unneeded_lantern(self):
        self.update(lanterns=True, grails=True, limits=dict(lanterns=1))
        with settings.spend(self.scope, "lanterns", 1) as result:
            result["state"] = None
        self.assertEqual(self.get()["recentSpend"], [])
        with settings.spend(self.scope, "lanterns", 1):
            pass
        self.update(lanterns=False)
        for key in ("grails", "embers", "lanterns"):
            with self.assertRaises(RuntimeError), settings.spend(self.scope, key, 1):
                self.fail("disabled policy ignored")
        self.assertEqual(self.get()["spentToday"]["lanterns"], 1)

    def test_competing_reservations_and_interrupted_write(self):
        self.update(embers=True, limits=dict(embers=6))
        def worker(_):
            try:
                with settings.spend(self.scope, "embers", 2):
                    return True
            except RuntimeError:
                return False
        with ThreadPoolExecutor(max_workers=5) as pool:
            self.assertEqual(sum(pool.map(worker, range(12))), 3)
        self.assertEqual(self.get()["spentToday"]["embers"], 6)
        self.update(limits=dict(embers=0))
        with patch.object(settings.os, "replace", side_effect=OSError("offline")):
            with self.assertRaises(RuntimeError), settings.spend(self.scope, "embers", 1):
                self.fail("a failed reservation authorized spending")
        self.assertEqual(self.get()["spentToday"]["embers"], 6)
        self.assertFalse(list(self.folder.glob("*.tmp")))
        # A process exit after a reservation must leave the amount charged.
        settings._reserve(self.scope, "embers", 1)
        self.assertEqual(self.get()["spentToday"]["embers"], 7)
        self.assertEqual(self.get()["recentSpend"][0]["state"], "reserved")
        path = self.folder / "care-spend-CH.json"
        data = json.loads(path.read_text("utf-8"))
        next(iter(data["days"].values()))["embers"] = 0
        self.save(path, data)
        self.assertFalse(self.get()["careReady"])
        with self.assertRaises(RuntimeError), settings.spend(self.scope, "embers", 1):
            self.fail("inconsistent budget accepted")


class Snapshots(Account):
    def test_lantern_roster_only_owned_servant_ids_with_latest_bond(self):
        self.add_snapshot(collection=[dict(svtId=101, friendshipRank=9, friendshipExceedCount=0),
                                     dict(svtId=106, friendshipRank=8), dict(svtId=102, friendshipRank=14)])
        self.save(self.root/"assets/data/servant_info_CH.json",
                  {"甲":{"class":"Saber"}, "乙":{"class":"Caster"}, "己":{"class":"Archer"}})
        self.save(self.folder/"roster.json", dict(servants=dict(CH={"甲":{"bondLevel":10,"bondCap":12},
                                                                  "乙":{"bondLevel":14}})))
        self.scope.remember({106})
        catalog = {"甲":("101",5), "乙":("102",5), "己":("106",4), "甲别名":("101",5)}
        with patch.object(integration, "_catalog", return_value=catalog):
            self.assertEqual(lanterns.roster(self.app, "one", self.root)["rows"], [
                dict(id=101,name="甲",level=10,cap=12,className="Saber",rarity=5),
                dict(id=106,name="己",level=15,cap=15,className="Archer",rarity=4)])
            with self.assertRaises(ValueError):
                lanterns.roster(self.app, "other", self.root)

    def test_import_timestamp_wins_and_unfinished_newer_batch_blocks(self):
        self.assertEqual(self.get()["snapshot"]["reason"], "missing")
        when = datetime.now()
        ninth = self.add_snapshot(when=when, suffix="-9")
        tenth = self.add_snapshot(when=when, suffix="-10")
        os.utime(ninth, (when.timestamp()+600,) * 2)
        self.assertEqual(imports.latest_parsed(self.folder), tenth)
        self.assertEqual(self.get()["snapshot"]["reason"], "ok")
        self.assertTrue(self.get()["snapshot"]["ready"])
        raw = tenth.parent / f"toplogin-{when:%Y%m%d-%H%M%S}-11.txt"
        raw.touch()
        self.assertIsNone(imports.latest_parsed(self.folder))
        self.assertFalse(self.get()["snapshot"]["ready"])
        self.add_snapshot(when=when, suffix="-11", region="JP")
        self.assertEqual(self.get()["snapshot"]["reason"], "incomplete")

    def test_old_and_future_batches_and_changes_during_enhancement(self):
        self.add_snapshot(when=datetime.now()-timedelta(days=2))
        self.assertEqual(self.get()["snapshot"]["reason"], "stale")
        self.add_snapshot()
        self.save(self.base.parent / "accounts.json", {"activeId": "one"})
        room = flow.Room(SimpleNamespace(_care_history=self.scope), self.root, False)
        self.assertEqual(set(room._main_copies()), {101, 106})
        self.add_snapshot(when=datetime.now()+timedelta(minutes=1))
        with self.assertRaisesRegex(RuntimeError, "批次"):
            room._main_copies(refresh=True)
        self.add_snapshot(when=datetime.now()+timedelta(hours=2))
        self.assertEqual(self.get()["snapshot"]["reason"], "future")
        with self.assertRaises(ValueError):
            flow.active_snapshot(self.root, self.scope)


class BoundLoop(Account):
    """Drive the installed quest hooks with real policies and a non-ADB device."""
    @classmethod
    def setUpClass(cls):
        cls.layout = Layout.load("CH")
        cls.classifier = Classifier.load("CH")
        cls.readers = Readers.load("CH")
        cls.frame = np.zeros((1080, 1920, 3), np.uint8)
        integration.install(Path(__file__).resolve().parents[2])

    def setUp(self):
        super().setUp()
        bind = History.bind
        self.enterContext(patch.object(History, "bind", side_effect=lambda _, *args: bind(self.root, *args)))
        self.team = Team("offline", "CH", "grand", None, 5,
                         servants=tuple("甲乙丙丁戊己"), support_place=2)
        catalog = {name: (str(101+i), 5 if i != 5 else 4) for i, name in enumerate(self.team.servants)}
        self.enterContext(patch.object(integration, "_catalog", return_value=catalog))

    def loop(self, **kwargs):
        team = replace(self.team)
        App.known_bond(self.app, team)
        device = ReplayDevice([(self.frame, None)], limit=4)
        return quest.QuestLoop(device, self.layout, self.classifier, self.readers, team,
                               Cancel(), FakeClock(), lambda *a, **kw: None, **kwargs)

    def bind_rotation(self, loop, rotation=None):
        if rotation is None:
            worker = SimpleNamespace(device=object(), _task_state={"team":"offline"})
            rotation = worker._era_rotation = SimpleNamespace(
                account="one", app=self.app, worker=worker, stopped=False, guard=Mock(), check_files=Mock(),
                candidate=SimpleNamespace(file="offline", team=loop.team))
        loop.log = MethodType(lambda worker, *args, **kw: None, rotation.worker)
        loop._rotation_verified = False  # Native checked_feed resets this before opening detail.
        return rotation

    def test_resolution_preserves_nine_and_lantern_stop_reason_without_spending(self):
        self.update(post={"cap":"lantern", "nine":"replace"})
        loop = self.loop()
        self.bind_rotation(loop)
        loop._note_results("bond", ([None]*5, [dict(level=13, cap=13, max=True),
                            None, None, None, dict(level=9, cap=10, max=False)]))
        loop._bond_max(self.frame)
        self.assertEqual(loop.to_feed, {1})
        self.assertEqual(loop.bond_full, [6])
        self.assertEqual(loop._era_nine, {6})
        with patch.object(loop, "_tap"), patch.object(loop, "_leave") as leave, \
             patch.object(loop, "_again_ap"), patch.object(loop, "_feed") as feed, \
             patch("Campaign.substitution.after_results") as swap:
            loop._handle("drops", self.frame, True, False)
            with self.assertRaises(quest.TaskError) as error:
                loop._handle("run.again", self.frame, True, False)
        self.assertEqual(error.exception.code, "bond.care")
        self.assertEqual(loop.result.runs, 1)
        leave.assert_called_once_with("run.again.no", "run.again")
        feed.assert_not_called()
        swap.assert_not_called()
        self.assertEqual(self.get()["phase"], "stopped")
        self.assertIn("九绊换人和五星梦火", self.get()["message"])
        self.assertFalse(self.get()["recentSpend"])

    def test_preflight_avoids_partial_lifts_and_unnecessary_apple(self):
        self.update(post={"cap":"lantern"}, limits={"lanterns":1})
        self.rows = {name:dict(level=10, cap=10, max=True) for name in ("甲","丙")}
        q = self.loop()
        self.assertEqual(q.to_feed, {1,3})
        with patch.object(quest, "feed_lantern") as feed, patch.object(q, "_fruit") as fruit:
            with self.assertRaises(quest.TaskError):
                q._feed()
            with self.assertRaises(quest.TaskError):
                q._handle("ap.short", self.frame, True, False)
        feed.assert_not_called()
        fruit.assert_not_called()
        self.assertFalse(self.get()["recentSpend"])

    def test_same_lift_cannot_repeat_after_rebuilding_loop_or_changing_slot(self):
        self.update(post={"cap":"lantern"})
        self.rows = {"甲":dict(level=12, cap=12, max=True)}
        first = self.loop()
        rotation = self.bind_rotation(first)
        with patch.object(integration, "_identity", return_value=True), \
             patch.object(quest, "feed_lantern", return_value=Fed("fed", None, None)) as submit:
            self.assertFalse(first._feed())
            self.team = replace(self.team, servants=tuple("丙乙甲丁戊己"))
            again = self.loop()
            self.bind_rotation(again, rotation)
            self.assertEqual(again.to_feed, {3})
            with self.assertRaises(quest.TaskError) as error:
                again._feed()
            self.assertIn("禁止重复", error.exception.detail)
            self.assertEqual(submit.call_count, 1)
            self.rows["甲"] = dict(level=13, cap=13, max=True)
            higher = self.loop()
            self.bind_rotation(higher, rotation)
            self.assertFalse(higher._feed())
            self.assertEqual(submit.call_count, 2)
        self.assertEqual(self.get()["spentToday"]["lanterns"], 2)

    def test_uncertain_lift_is_blocked_in_next_rotation_loop(self):
        self.update(post={"cap":"lantern"})
        self.rows = {"甲":dict(level=12, cap=12, max=True)}
        first = self.loop()
        rotation = self.bind_rotation(first)
        def uncertain(received, *_args, **_kwargs):
            received.tap(*self.layout.rect("lantern.decide").center)
            raise quest.TaskError("wait.timeout", "missing result")
        with patch.object(integration, "_identity", return_value=True), \
             patch.object(quest, "feed_lantern", side_effect=uncertain) as submit, \
             patch.object(self.classifier.templates, "present", return_value=(1,1,3,3)), \
             patch.object(first.device, "tap") as tap:
            with self.assertRaises(quest.TaskError):
                first._feed()
            again = self.loop()
            self.bind_rotation(again, rotation)
            with self.assertRaises(quest.TaskError):
                again._feed()
        tap.assert_called_once()
        self.assertEqual(submit.call_count, 1)
        self.assertEqual(self.get()["spentToday"]["lanterns"], 1)
        self.assertEqual(self.get()["recentSpend"][0]["state"], "uncertain")

    def test_rotation_change_before_confirmation_blocks_all_care_input(self):
        self.update(post={"cap":"lantern", "box":"feed"})
        self.rows = {"甲":dict(level=12, cap=12, max=True)}
        for reason in ("stop", "detach", "device", "team", "cancel"):
            q = self.loop()
            rotation = self.bind_rotation(q)
            room = flow.Room(q, self.root, False)
            def change():
                if reason == "stop":
                    rotation.stopped = True
                elif reason == "detach":
                    rotation.worker._era_rotation = None
                elif reason == "team":
                    rotation.worker._task_state["team"] = "other"
                elif reason == "cancel":
                    q.cancel.set()
                else:
                    rotation.worker.device = object()
                return self.frame
            def submit(received, *_args, **_kwargs):
                received.tap(*self.layout.rect("lantern.decide").center)
            with self.subTest(reason=reason), patch.object(integration, "_identity", return_value=True), \
                 patch.object(quest, "feed_lantern", side_effect=submit), \
                 patch.object(self.classifier.templates, "present", return_value=(1,1,3,3)), \
                 patch.object(q.device, "screenshot", side_effect=change), patch.object(q.device, "tap") as tap:
                with self.assertRaises(Cancelled if reason == "cancel" else quest.TaskError):
                    q._feed()
                with self.assertRaises(Cancelled if reason == "cancel" else (RuntimeError, quest.TaskError)):
                    room.tap(100, 100)
                tap.assert_not_called()

    def test_longpress_requires_fresh_party_identity(self):
        self.update(post={"cap":"lantern"})
        self.rows = {"甲":dict(level=12, cap=12, max=True)}
        q = self.loop()
        def open_detail(received, *_args, **_kwargs):
            left, right = self.readers.spec["partyCards"]["places"][0]
            point = ((left+right)//2, lantern.CARD_Y)
            received.swipe(point, point, 1.0)
        with patch.object(integration, "_identity", side_effect=[True,False]) as check, \
             patch.object(quest, "feed_lantern", side_effect=open_detail), \
             patch.object(q.device, "swipe") as swipe, self.assertRaises(quest.TaskError):
            q._feed()
        self.assertEqual(check.call_count, 2)
        swipe.assert_not_called()

    def test_final_cap_marker_does_not_offer_lantern_or_clear_other_stop(self):
        self.update(post={"cap":"lantern"})
        self.rows = {"甲":dict(level=14, cap=15, max=False)}
        q = self.loop()
        self.assertEqual(q.lanterns[0], 0)
        q.max_seen.add(0)
        q._bond_max(self.frame)
        self.assertFalse(q.to_feed or q.bond_full or q.ended_early)
        self.assertEqual(q._care_latest_ids[101], 14)
        self.assertFalse(q._care_history.path.exists())
        q._note_results("bond", ([None]*5, [dict(level=15,cap=15,max=True),
                          None,None,None,dict(level=9,cap=10,max=False)]))
        q._bond_max(self.frame)
        # A single nine without a verified NEXT rollover is held until drops.
        # The allowed SSR at the top must not suppress the other slot's stop.
        with patch.object(q, "_tap"):
            q._handle("drops",self.frame,True,False)
        self.assertEqual(q.bond_full, [6])
        self.assertFalse(getattr(q, "_era_nine", ()))
        self.assertFalse(q.to_feed)
        self.assertEqual(q._care_history.known({}), {101})
        self.assertFalse(self.get()["recentSpend"])

    def test_verified_top_instead_of_old_capped_row_can_continue_without_spending(self):
        self.update(post={"cap":"lantern"})
        self.rows = {"甲":dict(level=14, cap=14, max=True)}
        q = self.loop()
        r = self.bind_rotation(q)
        events = []
        q.log = MethodType(lambda worker,event,**fields:events.append((event,fields)),r.worker)
        callback = q.log
        with patch.object(integration, "_identity", side_effect=[True, True]) as identify, \
             patch.object(quest, "feed_lantern", return_value=Fed("top",15,15)) as feed:
            self.assertFalse(q._feed())
        self.assertIs(q.log, callback)
        self.assertIs(q.log.__self__, r.worker)
        self.assertEqual([fields["level"] for event,fields in events if event=="lantern.top"], [15])
        self.assertEqual(identify.call_count, 2)
        feed.assert_called_once()
        self.assertFalse(q.to_feed or q.bond_full or q.lanterns[0] or q.result.lanterns)
        self.assertEqual(q._care_history.known({}), {101})
        self.assertFalse(self.get()["recentSpend"])
        self.assertFalse(q.device.actions)

    def test_missing_or_mismatched_top_cannot_make_a_permanent_record(self):
        self.update(post={"cap":"lantern"})
        self.rows = {"甲":dict(level=14, cap=14, max=True)}
        for row in (Fed("top",None,None),Fed("top",15,None),Fed("top",14,15),Fed("top",15,15)):
            q = self.loop()
            q.log = Mock()
            with self.subTest(row=row), patch.object(integration, "_identity", side_effect=[True,False]), \
                 patch.object(quest, "feed_lantern", return_value=row), self.assertRaises(quest.TaskError):
                q._feed()
            self.assertFalse(q._care_history.path.exists())
            self.assertFalse(any(call.args[0] == "lantern.top" for call in q.log.call_args_list))
            self.assertFalse(q.result.lanterns or self.get()["recentSpend"] or q.device.actions)

    def test_max_only_overlay_needs_two_matching_full_detail_readings(self):
        self.update(post={"cap":"lantern"})
        self.rows = {"甲":dict(level=12, cap=13, max=False)}
        good = dict(level=13, cap=13, left=False)
        stale = good.copy()
        for second in (dict(good, level=12), dict(good, cap=14), dict(good,left=True),
                       dict(good,left=None), None, stale, good):
            q = self.loop()
            captures = [self.frame, self.frame.view() if second is stale else self.frame.copy(), self.frame]
            q.max_seen.add(0)
            q._bond_max(self.frame)
            self.assertEqual(q.to_feed, {1})
            with patch.object(q, "_tap"), patch.object(q, "_leave") as leave, patch.object(q, "_again_ap"):
                q._handle("drops", self.frame, True, False)
                self.assertIsNone(q._handle("run.again", self.frame, True, False))
                self.assertTrue(q.reenter)
                leave.assert_called_once_with("run.again.no", "run.again")
            def present(frame, key):
                if key in ("lantern.button","servant.detail","lantern.dialog"):
                    return (1650,900,1750,1000)
            def submit(received, *_args, **_kwargs):
                received.screenshot()
                received.tap(1700,950)
                received.tap(*self.layout.rect("lantern.decide").center)
                return Fed("fed",None,None)
            with self.subTest(second=second), patch.object(integration, "_identity", return_value=True), \
                 patch.object(quest, "feed_lantern", side_effect=submit), \
                 patch.object(self.classifier.templates, "present", side_effect=present), \
                 patch.object(q.readers, "bond_page", side_effect=[good, second]), \
                 patch.object(q.device, "screenshot", side_effect=captures), \
                 patch.object(q.device, "tap") as tap:
                if second is good:
                    self.assertFalse(q._feed())
                    self.assertEqual(q.result.lanterns, {1:1})
                    self.assertEqual(q._care_latest_ids[101], 13)
                    self.assertEqual(tap.call_count, 2)
                else:
                    with self.assertRaises(quest.TaskError):
                        q._feed()
                    tap.assert_not_called()

    def test_native_max_to_party_lantern_and_return_with_real_local_ocr(self):
        """No mocked classifier, portrait reader, OCR, feed, layout or confirmation."""
        self.native_lift()

    def test_selected_last_allowed_lift_with_real_local_ocr(self):
        self.update(lanternRules=dict(mode="selected",targets={"100100":14}))
        self.native_lift()

    def native_lift(self):
        import cv2 as cv
        from witchalice import pictures
        from witchalice.flows import party
        from witchalice_app.tasks_api import DigitOCR, MODEL_FILE
        assets = Path(__file__).resolve().parents[2] / "assets"
        model = assets / "data/ocr" / MODEL_FILE
        if not model.is_file():
            self.skipTest("optional local OCR model unavailable; never fetch it from tests")
        self.update(post={"cap":"lantern"}, limits={"lanterns":1})
        self.rows = {"甲":dict(level=12, cap=13, max=False)}
        integration._catalog.return_value["甲"] = ("100100",5)
        q = self.loop()
        self.bind_rotation(q)
        q.readers = Readers.load("CH")
        q.readers.use_ocr(DigitOCR(str(model)))

        def frame(*names):
            a = self.frame.copy()
            for name in names:
                t = q.templates[name]
                x, y = t.region[:2]
                h, w = t.image.shape[:2]
                if name == "party.support.tag":
                    x = q.layout.rect("party.place.2").center[0] - w//2
                if name == "results.bond.max":
                    x, y = 190, 725
                y = {"servant.bond.label":740, "servant.bond.left":820, "lantern.button":955}.get(name, y)
                a[y:y+h,x:x+w] = t.image
            return a

        # Use only the shipped public figure template, never a player screenshot.
        team = frame("party.title","party.start","party.support.tag")
        picture = pictures.read(str(assets/"atlas/support/CN/figures/100100/ascension_1.webp"), "unchanged")
        t = cv.resize(picture, None, fx=party.FIGURE_SCALE, fy=party.FIGURE_SCALE, interpolation=cv.INTER_AREA)
        h, w = t.shape[:2]
        t = t[int(h*.15):int(h*.55), int(w*.1):int(w*.9), :3]
        h, w = t.shape[:2]
        x, y = q.layout.rect("party.place.1").x1, party.FIGURE_AREA[0]+15
        team[y:y+h,x:x+w] = t
        detail = frame("servant.detail","servant.bond.label","servant.bond.left","lantern.button")
        for x, size, thickness in ((1200,2.1,3), (1308,1.15,2)):
            cv.putText(detail, "13", (x,765), cv.FONT_HERSHEY_SIMPLEX, size,
                       (255,255,255), thickness, cv.LINE_AA)
        read = q.readers.bond_page(detail, q.templates)
        self.assertEqual(read, dict(level=13,cap=13,left=False))
        self.assertIs(read["left"], False)
        positive = detail.copy()
        positive[820:844,1620:1680] = 255
        self.assertIs(q.readers.bond_page(positive, q.templates)["left"], True)
        no_label = detail.copy()
        no_label[820:844,1390:1460] = 0
        self.assertIsNone(q.readers.bond_page(no_label, q.templates)["left"])

        full = frame("bond.banner","results.bond.max")
        q._bond_max(full)
        self.assertEqual(q.to_feed, {1})
        with patch.object(q, "_tap"), patch.object(q, "_leave") as leave, patch.object(q, "_again_ap"):
            q._handle("drops", self.frame, True, False)
            self.assertIsNone(q._handle("run.again", self.frame, True, False))
            leave.assert_called_once_with("run.again.no", "run.again")
        self.assertEqual(q._care_lantern_pending, {1:(100100,13)})
        self.assertEqual(q._care_latest_ids[100100], 12)
        scenes = dict(party=team, detail=detail, title=frame("lantern.title"),
                      confirm=frame("lantern.dialog"), animation=self.frame,
                      back=frame("servant.detail"))
        phase, shots, inputs = "party", 0, []
        def shot():
            nonlocal phase, shots
            if phase == "animation":
                shots += 1
                if shots > 2:
                    phase = "title"
            return scenes[phase].copy()
        def swipe(start, end, duration):
            nonlocal phase
            self.assertEqual((phase, start, end), ("party", (201,lantern.CARD_Y), (201,lantern.CARD_Y)))
            inputs.append("press")
            phase = "detail"
        def tap(x, y):
            nonlocal phase
            transitions = {
                ("detail",(1650,971)):("button","title"),
                ("title",q.layout.rect("lantern.open").center):("open","confirm"),
                ("confirm",q.layout.rect("lantern.decide").center):("decide","animation"),
                ("title",q.layout.rect("lantern.back").center):("back","back"),
                ("back",q.layout.rect(lantern.CLOSE).center):("close","party")}
            self.assertIn((phase,(x,y)), transitions)
            name, phase = transitions[phase,(x,y)]
            inputs.append(name)
        q.device = SimpleNamespace(screenshot=shot, swipe=swipe, tap=tap)
        self.assertFalse(q._feed())
        self.assertEqual(phase, "party")
        self.assertEqual(inputs, ["press","button","open","decide","back","close"])
        self.assertEqual(q.result.lanterns, {1:1})
        self.assertEqual(q._care_latest_ids[100100], 13)
        self.assertEqual(self.get()["spentToday"]["lanterns"], 1)
        self.assertEqual(self.get()["recentSpend"][0]["state"], "submitted")

    def test_stale_level_and_cap_without_max_cannot_submit(self):
        self.update(post={"cap":"lantern"})
        self.rows = {"甲":dict(level=12, cap=13, max=False)}
        q = self.loop(capped=(1,))
        with patch.object(quest, "feed_lantern") as feed, self.assertRaises(quest.TaskError):
            q._feed()
        feed.assert_not_called()
        self.assertFalse(self.get()["recentSpend"])

    def test_suggest_pauses_account_bound_and_never_reuses_slots(self):
        self.update(post=dict(nine="suggest", at15="suggest", cap="suggest"))
        self.rows = {"乙": dict(level=15, cap=15, max=True)}  # borrowed
        loop = self.loop()
        levels = [dict(level=14, cap=14, max=True), None, None,
                  dict(level=15, cap=15, max=True), dict(level=9, cap=10, max=False)]
        loop._note_results("bond", ([None]*5, levels))
        with self.assertRaises(quest.TaskError):
            loop.run()
        self.assertFalse(loop.device.actions)
        self.assertFalse(loop.to_feed)
        status = self.get()
        self.assertEqual(status["phase"], "stopped")
        self.assertIn("建议换人", status["message"])
        self.assertEqual(status["replacementTeam"], "offline")
        self.assertEqual(status["replacementSlots"], [
            dict(name="甲", place=1, level=14, rarity=5),
            dict(name="戊", place=5, level=15, rarity=5),
            dict(name="己", place=6, level=9, rarity=4)])
        status["replacementSlots"][0]["place"] = 4
        self.assertEqual(self.get()["replacementSlots"][0]["place"], 1)
        (self.base / "two").mkdir()
        self.manager.active_id = "two"
        self.assertFalse(self.get()["replacementSlots"])
        self.manager.active_id = "one"
        settings.report("watching", "another task", self.scope)
        self.assertFalse(self.get()["replacementSlots"])
        self.assertIsNone(self.get()["replacementTeam"])

    def test_parsed_only_thresholds_exclude_wrong_server_and_inactive_cards(self):
        self.update(post=dict(nine="suggest", cap="pause"))
        self.rows = {"己": dict(level=8, cap=10, max=False)}
        collection = [dict(svtId=106, friendshipRank=9, friendshipExceedCount=0),
                      dict(svtId=101, friendshipRank=12, friendshipExceedCount=2)]
        path = self.add_snapshot(collection=collection, server="CN")
        loop = self.loop()
        self.assertEqual(set(loop.bond_full), {6, 1})
        self.assertFalse(loop.to_feed)
        data = json.loads(path.read_text("utf-8"))
        self.save(path, dict(data, server="JP"))
        self.assertFalse(self.loop().bond_full)
        data["servants"][1]["status"] = 6
        self.save(path, data)
        self.assertEqual(self.loop().bond_full, [1])
        self.rows["甲"] = dict(level=12, cap=13, max=False)
        self.assertFalse(self.loop().bond_full)

    def test_exemptions_apply_to_known_and_new_fifteens_and_survive_max(self):
        self.update(post={"cap":"lantern","at15":"replace"}, at15Exempt=[1,2,6])
        self.rows = {n:dict(level=15,cap=15,max=True) for n in ("甲","乙","己")}
        q = self.loop(capped=(1,2,6), capped_seen=(1,2,6))
        q.max_seen.update({0,4})
        q._bond_max(self.frame)
        self.assertFalse(q.bond_full or q.to_feed or q.ended_early or q.lanterns[1])
        self.assertEqual(self.scope.known({}), {101,106})
        q._note_results("bond", ([None]*5, [dict(level=15,cap=15,max=True),
                          dict(level=15,cap=15,max=True),None,None,dict(level=15,cap=15,max=True)]))
        q._bond_max(self.frame)
        self.assertEqual(q.bond_full, [3])
        self.assertFalse(q.to_feed)
        self.assertFalse(self.get()["recentSpend"])
        self.update(at15Exempt=[])
        blocked = self.loop()
        self.assertEqual(set(blocked.bond_full), {1,3,6})

    def test_custom_five_star_ceiling_and_outside_selection_never_feed(self):
        self.update(lanterns=True, lanternRules=dict(target=12))
        self.rows = {"甲":dict(level=11,cap=11,max=True), "丙":dict(level=12,cap=12,max=True)}
        q = self.loop()
        self.assertEqual(q.to_feed, {1})
        self.assertEqual(q.bond_full, [3])
        self.assertEqual(q.lanterns[0], 1)
        self.assertIn("12", q._care_reasons[3])
        self.update(lanternRules=dict(mode="selected",targets={"102":15}))
        q = self.loop(capped=(1,2,3))
        self.assertFalse(q.to_feed or any(q.lanterns))
        self.assertEqual(set(q.bond_full), {1,3})
        self.assertFalse(self.get()["recentSpend"])

    def test_selected_low_star_stays_at_nine_then_stops_at_target(self):
        self.update(lanterns=True, lanternRules=dict(mode="selected",targets={"106":12}))
        self.rows = {"己":dict(level=9,cap=10,max=False)}
        q = self.loop()
        self.assertFalse(q.bond_full or q.to_feed)
        self.assertEqual(q.lanterns, [0,0,0,0,0,2])
        q._note_results("bond", ([None]*5, [None]*4+[dict(level=10,cap=10,max=True)]))
        q._bond_max(self.frame)
        self.assertEqual(q.to_feed, {6})
        self.assertFalse(q.bond_full)
        self.rows["己"] = dict(level=12,cap=12,max=True)
        q = self.loop()
        self.assertFalse(q.to_feed)
        self.assertEqual(q.bond_full, [6])
        self.assertEqual(q._era_nine, {6})
        self.rows["己"] = dict(level=9,cap=10,max=False)
        self.update(lanterns=False)
        self.assertEqual(self.loop().bond_full, [6])

    def test_selected_lift_checks_detail_and_revalidates_current_target_before_submission(self):
        self.rows = {"己":dict(level=11,cap=11,max=True)}
        for case in ("changed", "wrong-cap", "valid"):
            self.update(lanterns=True, lanternRules=dict(mode="selected",targets={"106":12}))
            q = self.loop()
            self.assertEqual(q.to_feed, {6})
            def present(frame, key):
                if key in ("lantern.button","servant.detail","lantern.dialog"):
                    return (1650,900,1750,1000)
            def submit(received, *_args, **_kwargs):
                received.screenshot()
                received.tap(1700,950)
                if case == "changed":
                    self.update(lanternRules=dict(targets={"106":11}))
                received.tap(*self.layout.rect("lantern.decide").center)
                return Fed("fed",None,None)
            reading = dict(level=11,cap=11,left=False)
            other = dict(reading, cap=12) if case=="wrong-cap" else reading
            with self.subTest(case=case), patch.object(integration, "_identity", return_value=True), \
                 patch.object(quest, "feed_lantern", side_effect=submit), \
                 patch.object(self.classifier.templates, "present", side_effect=present), \
                 patch.object(q.readers, "bond_page", side_effect=[reading, other]), \
                 patch.object(q.device, "screenshot", side_effect=lambda:self.frame.copy()), \
                 patch.object(q.device, "tap") as tap:
                if case == "valid":
                    self.assertFalse(q._feed())
                    self.assertEqual(q.result.lanterns, {6:1})
                    self.assertEqual(tap.call_count, 2)
                else:
                    with self.assertRaises(quest.TaskError):
                        q._feed()
                    self.assertFalse(q.result.lanterns)
                    self.assertEqual(tap.call_count, int(case=="changed"))

    def test_known_lantern_budget_and_actual_result(self):
        self.update(post={"cap": "lantern"}, limits={"lanterns": 1})
        self.rows = {"甲": dict(level=10, cap=10, max=True)}
        with patch.object(integration, "_identity", return_value=True), \
             patch.object(quest, "feed_lantern", side_effect=[
                 Fed("notCapped", 10, 11), Fed("fed", None, None)]) as feed:
            self.assertFalse(self.loop(capped=(1,))._feed())
            self.assertEqual(self.get()["recentSpend"], [])
            loop = self.loop(capped=(1,))
            self.assertFalse(loop._feed())
            self.assertEqual(loop.result.lanterns, {1: 1})
            self.assertEqual(self.get()["spentToday"]["lanterns"], 1)
            self.assertEqual(self.get()["recentSpend"][0]["state"], "submitted")
            with self.assertRaises(quest.TaskError) as error:
                self.loop(capped=(1,))._feed()
            self.assertEqual(error.exception.code, "bond.care")
            self.assertIn("今日上限", error.exception.detail)
            self.assertEqual(feed.call_count, 2)

    def test_lantern_stuck_dialog_or_ambiguous_reply_never_frees_or_retries(self):
        self.update(post={"cap": "lantern"}, limits={"lanterns": 2})
        self.rows = {"甲": dict(level=10, cap=10, max=True)}
        pos = self.layout.rect("lantern.decide").center
        for retry in (True, False):
            loop = self.loop(capped=(1,))
            device = loop.device
            def submit(received, *_args, **_kwargs):
                received.tap(*pos)
                if retry:
                    received.tap(*pos)
                return Fed("notCapped", 10, 11)
            with patch.object(integration, "_identity", return_value=True), \
                 patch.object(quest, "feed_lantern", side_effect=submit), \
                 patch.object(loop.classifier.templates, "present", return_value=(0, 0, 20, 20)), \
                 patch.object(device, "tap") as tap, self.assertRaises(quest.TaskError):
                loop._feed()
            tap.assert_called_once_with(*pos)
            self.assertIs(loop.device, device)
            self.assertEqual(self.get()["recentSpend"][0]["state"], "uncertain")
        self.assertEqual(self.get()["spentToday"]["lanterns"], 2)

    def test_native_lantern_tap_until_cannot_resubmit_a_stuck_confirmation(self):
        self.update(post={"cap": "lantern"}, limits={"lanterns": 2})
        self.rows = {"甲": dict(level=10, cap=10, max=True)}
        decide = self.layout.rect("lantern.decide").center
        for stuck in (False, True):
            loop = self.loop(capped=(1,))
            screen, touches = ["lantern.title"], []
            def tap(x, y):
                touches.append((x, y))
                if (x, y) == self.layout.rect("lantern.open").center:
                    screen[0] = "lantern.dialog"
                elif (x, y) == decide and not stuck:
                    screen[0] = "servant.detail"
            def lift(received, layout, classifier, readers, place, cancel, clock):
                lantern._lift(received, layout, classifier.templates, place, cancel, clock)
                return Fed("fed", None, None)
            loop.device = SimpleNamespace(tap=tap, screenshot=lambda: screen[0])
            with patch.object(integration, "_identity", return_value=True), \
                 patch.object(quest, "feed_lantern", side_effect=lift), \
                 patch.object(loop.classifier.templates, "present",
                              side_effect=lambda f, k: (1, 1, 5, 5) if f == k else None):
                if stuck:
                    with self.assertRaises(quest.TaskError):
                        loop._feed()
                else:
                    self.assertFalse(loop._feed())
            self.assertEqual(touches.count(decide), 1)
            self.assertEqual(self.get()["recentSpend"][0]["state"], "uncertain" if stuck else "submitted")

    def test_lantern_changed_dialog_or_legacy_decide_does_not_submit(self):
        self.update(post={"cap": "lantern"})
        self.rows = {"甲": dict(level=10, cap=10, max=True)}
        for modern in (True, False):
            loop = self.loop(capped=(1,))
            device = loop.device
            def submit(received, *_args, **_kwargs):
                received.screenshot()
                received.tap(*(self.layout.rect("lantern.decide").center if modern else (10, 10)))
            with patch.object(integration, "_identity", return_value=True), \
                 patch.object(quest, "feed_lantern", side_effect=submit), \
                 patch.object(loop.classifier.templates, "present", return_value=None if modern else (0, 0, 20, 20)), \
                 patch.object(device, "tap") as tap, self.assertRaises(quest.TaskError):
                loop._feed()
            tap.assert_not_called()
            self.assertIs(loop.device, device)

    def test_unreadable_and_switched_accounts_do_not_submit(self):
        self.update(post={"cap": "lantern"})
        with patch.object(integration, "_identity", return_value=True), \
             patch.object(quest, "feed_lantern") as feed:
            for row in (dict(level=None, max=True), dict(level=14, cap=13, max=True),
                        dict(level=10, cap=11, max=True), dict(level=9, cap=9, max=True)):
                self.rows = {"甲": row}
                with self.assertRaises(quest.TaskError):
                    self.loop(capped=(1,))._feed()
            self.rows = {"甲": dict(level=10, cap=10, max=True)}
            loop = self.loop(capped=(1,))
            (self.base / "two").mkdir()
            self.manager.active_id = "two"
            with self.assertRaises(quest.TaskError):
                loop._feed()
            feed.assert_not_called()
        self.assertFalse(list(self.base.glob("*/care-spend-*.json")))

    def test_box_pause_always_takes_priority_over_native_sale(self):
        self.update(post={"box": "pause"})
        loop = self.loop(box_full="sell")
        with patch.object(quest, "make_room") as native, patch.object(flow, "make_room") as feed:
            with self.assertRaises(quest.TaskError) as error:
                loop._make_room()
            native.assert_not_called()
            feed.assert_not_called()
            self.assertEqual(error.exception.code, "box.paused")
            self.assertIn("暂停", error.exception.detail)
            self.update(post={"box": "feed"}, grails=True)
            self.assertEqual(loop._make_room(), "busy")
            feed.assert_called_once()
            self.assertTrue(feed.call_args.args[-1])
            native.assert_not_called()
        self.assertFalse(loop.device.actions)

    def test_empty_budget_preserves_full_box_and_never_opens_enhancement(self):
        self.update(post={"box":"feed"}, grails=True, limits={"embers":4})
        with settings.spend(self.scope, "embers", 4):
            pass
        q = self.loop()
        with patch.object(flow.Room, "enter") as enter, self.assertRaises(quest.TaskError) as issue:
            q._make_room()
        self.assertEqual(issue.exception.code, "box.budget")
        self.assertIn("种火", issue.exception.detail)
        enter.assert_not_called()
        self.assertEqual(len(self.get()["recentSpend"]), 1)
        self.assertFalse(q.device.actions)

    def test_out_of_budget_after_success_returns_to_quest_without_another_batch(self):
        for cap, next_count in ((4, 0), (4, 4), (7, 4)):
            with self.subTest(cap=cap, next_count=next_count):
                self._batch_limit(cap, next_count)

    def _batch_limit(self, cap, next_count):
        previous = self.get()["spentToday"]["embers"]
        self.update(post={"box":"feed"}, grails=True, limits={"embers":previous+cap})
        if not previous:
            self.add_snapshot()
            self.save(self.base.parent / "accounts.json", {"activeId":"one"})
        q = self.loop()
        room = flow.Room(q, self.root, True)
        room._selected = room._main_copies()[101]
        room.scan = Mock(return_value=("list", "target", None))
        room.select = Mock(return_value="preview")
        room.back = Mock()
        room.grail = Mock()
        room.read = Mock(side_effect=["preview", "dialog", "dialog", "next"])
        room._verify_feed_target = Mock()
        room.press = Mock()
        room.expect = Mock(side_effect=["dialog"])
        room._wait_picker = Mock(return_value="list")
        room.result = Mock(return_value="next")
        def screen(a):
            return "feed_confirm" if a=="dialog" else "feed"
        def count(a, **kw):
            return next_count if a=="next" else 4
        with patch.object(flow.v,"screen",side_effect=screen), patch.object(flow.v,"feed_fading",return_value=False), \
             patch.object(flow.v,"shows",side_effect=lambda a,*keys: keys[0]=="ready"), \
             patch.object(flow.v,"small_exp",return_value=None), patch.object(flow,"count_embers",side_effect=count):
            room._run_list("list")
        self.assertEqual([c.args[1] for c in room.press.call_args_list], ["go","ok","again"])
        room.scan.assert_called_once()
        room.grail.assert_not_called()
        room.back.assert_called_once_with("list")
        room._wait_picker.assert_called_once_with()
        row = self.get()
        self.assertEqual(row["spentToday"]["embers"],previous+4)
        self.assertEqual(row["recentSpend"][0]["state"],"submitted")

    def test_budget_failure_after_grail_reservation_blocks_final_input(self):
        self.update(embers=True, grails=True, limits={"embers":1,"grails":1})
        with self.assertRaisesRegex(settings.DailyLimitReached,"种火"):
            with settings.spend(self.scope, "grails", 1) as grail:
                with settings.spend(self.scope, "embers", 1):
                    pass
                grail.verify()
        self.assertEqual(self.get()["recentSpend"][1]["state"],"uncertain")

    def test_unreadable_budget_after_success_does_not_authorize_navigation(self):
        self.update(post={"box":"feed"})
        room = flow.Room(self.loop(), self.root, True)
        room.used = 4
        room.scan, room.back = Mock(), Mock()
        with patch.object(settings, "_ledger", side_effect=ValueError("corrupt")), \
             self.assertRaisesRegex(RuntimeError,"无法核对"):
            room._run_list("list")
        room.scan.assert_not_called()
        room.back.assert_not_called()

    def test_live_feed_budget_checked_before_only_confirmation(self):
        self.update(post={"box": "feed"}, limits={"embers": 3})
        self.add_snapshot()
        self.save(self.base.parent / "accounts.json", {"activeId": "one"})
        loop = self.loop()
        room = flow.Room(loop, self.root, False)
        target = room._main_copies()[101]
        room._selected = target
        room.read = Mock(side_effect=["preview", "confirm"])
        room.press, room.expect = Mock(), Mock(return_value="confirm")
        room._verify_feed_target = Mock()
        self.enterContext(patch.object(flow.v, "screen", side_effect=lambda a: {
            "preview": "feed", "confirm": "feed_confirm", "after": "feed"}[a]))
        self.enterContext(patch.object(flow.v, "feed_fading", return_value=False))
        self.enterContext(patch.object(flow.v, "shows", side_effect=lambda a, *args: args[0] == "ready"))
        self.enterContext(patch.object(flow.v, "small_exp", return_value=None))
        self.enterContext(patch.object(flow, "count_embers", side_effect=lambda a, **kw: 0 if a == "after" else 4))
        with self.assertRaisesRegex(RuntimeError, "今日上限"):
            room.feed("preview")
        room.press.assert_not_called()
        self.assertEqual(self.get()["recentSpend"], [])
        self.update(limits={"embers": 4})
        room._selected = target
        room.read = Mock(side_effect=["preview", "confirm", "confirm"])
        room.result = Mock(return_value="after")
        room.press.reset_mock()
        self.assertEqual(room.feed("preview"), "after")
        self.assertEqual([c.args[1] for c in room.press.call_args_list], ["go", "ok"])
        self.assertEqual(room.used, 4)
        self.assertEqual(self.get()["spentToday"]["embers"], 4)
        self.assertEqual(self.get()["recentSpend"][0]["state"], "submitted")
        self.update(limits={"embers": 8})
        room._selected = target
        room.read = Mock(side_effect=["preview", "confirm", "after"])
        room.press.reset_mock()
        with self.assertRaisesRegex(RuntimeError, "预留额度后"):
            room.feed("preview")
        room.press.assert_called_once_with("preview", "go")
        self.assertEqual(room.used, 4)
        self.assertEqual(self.get()["recentSpend"][0]["state"], "uncertain")
