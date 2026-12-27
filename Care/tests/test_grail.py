"""Offline high-level grail checks. No device, login data, or writes to accounts."""
from dataclasses import replace
import json
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import cv2 as cv
import numpy as np

from care import flow, grail, grail_vision as gv, settings, vision as v
from care.planner import Servant, Snapshot, next_action, preview
from test_policy import Account

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = Path(os.environ.get("FGO_CARE_FIXTURES", ROOT / "Care/samples"))
HIGH = Servant(1, 100100, "A", 5, 100, 100, 4, np_level=5, bond=10, class_name="saber")
LOW = replace(HIGH, instance_id=2, svt_id=201300, name="B", level=98, cap=98,
              np_level=4, bond=14, class_name="archer")


class Rules(Account):
    def test_old_account_and_partial_updates(self):
        self.update(embers=True, grails=True)
        policy = self.folder / "care-policy-CH.json"
        old = json.loads(policy.read_text("utf8"))
        old.pop("grailRules")
        self.save(policy, old)
        token = self.get()["careRevision"]
        self.assertEqual(self.get()["grailRules"], grail.defaults())
        self.assertFalse(settings.grail_rules(self.scope)["returnLowStars"])
        self.assertNotIn("grailRules", json.loads(policy.read_text("utf8")))
        draft = dict(priority=["level", "bond", "np"], np5Cap=112)
        self.update(expectedAccount="one", expectedRevision=token, grailRules=draft)
        draft["priority"].reverse()
        self.update(grailRules={"returnLowStars": True, "otherCap": 96})
        self.update(limits={"grails": 1})
        state = self.get()
        self.assertEqual(state["grailRules"], dict(priority=["level", "bond", "np"], np5Cap=112,
                                                otherCap=96, returnLowStars=True))
        self.assertEqual(settings.grail_rules(self.scope), state["grailRules"])
        self.assertTrue(state["switches"]["grails"])
        self.assertNotEqual(state["careRevision"], token)
        with self.assertRaises(settings.PolicyConflict):
            self.update(expectedAccount="one", expectedRevision=token, grailRules=grail.defaults())
        (self.base / "two").mkdir()
        self.manager.active_id = "two"
        self.assertEqual(self.get()["grailRules"], grail.defaults())
        with self.assertRaises(RuntimeError):
            settings.grail_rules(self.scope)

    def test_invalid_and_corrupt_rules_do_not_enable_spending(self):
        self.update(embers=True, grails=True)
        path = self.folder / "care-policy-CH.json"
        before = path.read_bytes()
        for draft in (None, {}, [], {"unknown": 0}, {"priority": "np"}, {"priority": ["np", "np", "bond"]},
                      {"priority": ["np", "level", "name"]}, {"priority": []}, {"otherCap": 102},
                      {"np5Cap": 98}, {"np5Cap": 119}, {"np5Cap": 122}, {"np5Cap": True},
                      {"otherCap": "92"}, {"returnLowStars": 1}, {"returnLowStars": "true"}):
            with self.subTest(draft=draft), self.assertRaises(ValueError):
                self.update(grailRules=draft)
            self.assertEqual(path.read_bytes(), before)
        self.save(path, {**json.loads(before), "grailRules": {"otherCap": 120}})
        self.assertFalse(self.get()["careReady"])
        self.assertFalse(any(self.get()["switches"].values()))
        with self.assertRaises(RuntimeError):
            settings.grail_rules(self.scope)

    def test_mid_scan_policy_change_blocks_confirmation(self):
        self.update(embers=True, grails=True)
        room = flow.Room(SimpleNamespace(_care_history=self.scope, cancel=Mock()), self.root, True)
        room.allow(True)
        self.update(grailRules=dict(np5Cap=100))
        with self.assertRaisesRegex(RuntimeError, "规则已变更"):
            room.allow(True)


class Plan(unittest.TestCase):
    def test_all_boundaries_and_no_chained_cup_before_feed(self):
        for lv in range(90, 121, 2):
            for np_level in range(1, 6):
                unit = replace(HIGH, level=lv, cap=lv, np_level=np_level)
                data = Snapshot((unit,))
                eligible = lv < (120 if np_level == 5 else 100)
                with self.subTest(lv=lv, np_level=np_level):
                    self.assertEqual(bool(flow.candidates(data)), eligible)
                    step = next_action(data)
                    self.assertEqual(step.kind, "grail" if eligible else "stop")
                    if eligible:
                        self.assertEqual(step.next_cap, lv+2)
                        self.assertEqual(next_action(Snapshot((replace(unit, cap=lv+2),))).kind, "feed")

    def test_priority_works_in_live_and_preview_queues(self):
        third = replace(HIGH, instance_id=3, svt_id=405000, name="C", level=116, cap=116,
                        class_name="rider", bond=2)
        snap = Snapshot((LOW, third, HIGH))
        live = [flow.Target(s.svt_id, s.level, 310, s.name, s.np_level, s.bond) for s in snap.servants]
        for rules, ids in ((None, [3, 1, 2]), (dict(priority=["bond", "np", "level"]), [2, 1, 3]),
                           (dict(np5Cap=106), [1, 2]), (dict(np5Cap=100, otherCap=96), [])):
            order = [s["instance_id"] for s in preview(snap, grail_rules=rules)["grail_queue"]]
            self.assertEqual(order, ids)
            act, target = next_action(snap, grail_rules=rules), flow.choose(live, rules)
            if ids:
                self.assertEqual(act.target.svt_id, target.sid)
                self.assertEqual(act.target.instance_id, ids[0])
            else:
                self.assertEqual(act.kind, "stop")
                self.assertIsNone(target)

    def test_duplicates_and_missing_evidence(self):
        weaker = replace(HIGH, instance_id=3, level=90, cap=100)
        pending = replace(LOW, level=97)
        self.assertEqual(next_action(Snapshot((HIGH, weaker, pending))).target, pending)
        self.assertEqual(next_action(Snapshot((HIGH, weaker, LOW))).target, HIGH)
        for changed in (dict(bond=16), dict(bond=None), dict(np_level=None), dict(cap_exact=False)):
            self.assertEqual(next_action(Snapshot((replace(HIGH, **changed), LOW))).kind, "stop")
        self.assertEqual(next_action(Snapshot((replace(HIGH, rarity=4),))).kind, "stop")

    def test_stale_100_export_can_finish_at_120_only_with_np5(self):
        room = flow.Room(SimpleNamespace(cancel=Mock()), ROOT, True)
        room.verified_count = 1
        for level, expected in ((100, True), (118, True), (120, False)):
            card = v.Card(164, 328, level, 0)
            with patch.object(room, "_snapshot", return_value=Snapshot((HIGH,))), \
                    patch.object(flow, "match_card", return_value=True):
                self.assertEqual(bool(room.target([(None, card, 311)])), expected)
            with patch.object(room, "_snapshot", return_value=Snapshot((replace(HIGH, np_level=4),))):
                self.assertIsNone(room.target([(None, card, 311)]))

    def test_from_menu_never_touches_full_box_close(self):
        loop = SimpleNamespace(cancel=Mock(), device=Mock(), clock=Mock(), classifier=Mock())
        loop.classifier.classify.return_value = ("quest.list",)
        room = flow.Room(loop, ROOT, False)
        with patch.object(room, "allow"), patch.object(v, "normal"), patch.object(v, "shows", return_value=True), \
                patch.object(room, "press") as press, patch.object(room, "expect"), \
                patch.object(room, "open_list", return_value="list"), patch.object(room, "_run_list") as run:
            room.run(from_menu=True)
        loop.device.tap.assert_not_called()
        self.assertEqual([call.args[1] for call in press.call_args_list], ["menu", "synthesis"])
        run.assert_called_once_with("list")


def stamp(frame, *keys):
    for key in keys:
        x, y, r, b = v.COORDS[key]
        frame[y:b, x:r] = v.REFS[key]


def digits(frame, text, x, y, height=20, color=(255, 255, 255)):
    """Render isolated font shapes on blank geometry, without any player data."""
    for ch in str(text):
        if ch == ",":
            frame[y+15:y+22, x:x+3] = color
            x += 6
            continue
        glyph = np.unpackbits(np.frombuffer(bytes.fromhex(gv._FONT[int(ch)]), np.uint8)).reshape(20, 12)
        width = round(height*(.4 if ch == "1" else .7))
        mask = cv.resize(glyph, (width, height), interpolation=cv.INTER_NEAREST_EXACT)
        frame[y:y+height, x:x+width][mask != 0] = color
        x += width + 3


def pair(level=100):
    frame = np.zeros((900, 1600, 3), np.uint8)
    frame[160:750, 40:200, 1] = np.arange(160, dtype=np.uint8)
    stamp(frame, "grailTitle", "again", "ready", "go", "finalAscended", "required", "singleCup", "one")
    cv.circle(frame, (811, 638), 83, (230, 130, 10), 5)
    cv.circle(frame, (811, 638), 89, (20, 185, 210), 4)
    frame[677:706, 717:773] = v.REFS["required"]
    digits(frame, level, 540, 273, 34)
    digits(frame, level, 1091, 275, 34)
    digits(frame, level, 653, 273, 35, (10, 5, 220))
    digits(frame, level+2, 1198, 264, 46, (0, 230, 255))
    digits(frame, 50, 649, 712)
    digits(frame, 30, 871, 680)
    digits(frame, 60, 871, 712)
    digits(frame, "15,000,000", 952, 801)
    digits(frame, "90,000,000", 946, 856)
    dialog = np.zeros_like(frame)
    stamp(dialog, "grailDlg", "grailAsk", "grailOk")
    dialog[160:750, 40:200] = frame[160:750, 40:200]
    dialog[280:507, 590:1020] = frame[532:759, 485:915]
    digits(dialog, "15,000,000", 889, 538)
    digits(dialog, "90,000,000", 883, 570)
    return frame, dialog


class Vision(unittest.TestCase):
    def test_100_to_120_every_step_checks_both_materials_and_qp(self):
        for level in range(100, 120, 2):
            with self.subTest(level=level):
                frame, dlg = pair(level)
                offer = gv.read_offer(frame, level)
                self.assertEqual(offer, gv.Offer(level, level+2, (1, 50), (30, 60), (15_000_000, 90_000_000)))
                self.assertTrue(gv.confirmed(dlg, frame, offer))
                self.assertIsNone(gv.read_offer(frame, level+2))

    def test_insufficient_or_changed_preview_blocks_confirmation(self):
        frame, dlg = pair()
        for x, y, r, b in ((539, 261, 624, 317), (650, 261, 741, 320), (1090, 261, 1171, 317),
                           (1192, 255, 1310, 319), (655, 675, 685, 703), (560, 706, 686, 736),
                           (716, 540, 905, 674), (855, 675, 908, 704), (855, 707, 908, 735),
                           (940, 795, 1097, 829), (940, 850, 1097, 883)):
            broken = frame.copy()
            broken[y:b, x:r] = 0
            self.assertIsNone(gv.read_offer(broken, 100), (x, y))
        for x, y, text in ((871, 712, 20), (871, 680, 60), (952, 801, "12,000,000"),
                           (963, 856, "5,000,000")):
            changed = frame.copy()
            changed[y:y+24, x-18:x+153] = 0
            digits(changed, text, x, y)
            self.assertIsNone(gv.read_offer(changed, 100))
        offer = gv.read_offer(frame, 100)
        self.assertIsNotNone(offer)
        for x, y, r, b in ((40, 160, 200, 750), (598, 290, 790, 418), (820, 290, 1012, 418),
                           (766, 424, 790, 451), (970, 424, 1013, 451), (970, 454, 1013, 485),
                           (825, 530, 1034, 565), (825, 565, 1034, 600)):
            broken = dlg.copy()
            broken[y:b, x:r] = 0
            self.assertFalse(gv.confirmed(broken, frame, offer), (x, y))
        changing = dlg.copy()
        changing[458:482, 966:1013] = 0
        digits(changing, 50, 976, 460)
        self.assertFalse(gv.confirmed(changing, frame, offer))

    @unittest.skipUnless((SAMPLES / "wg_g100.png").exists(), "Private CN previews not installed")
    def test_original_and_scaled_cn_previews(self):
        for lv, cost in ((90, 9), (94, 11), (100, 15)):
            original = cv.imdecode(np.fromfile(SAMPLES / f"wg_g{lv}.png", np.uint8), 1)
            for frame in (original, cv.resize(cv.resize(original, (1920, 1080)), (1600, 900))):
                offer = gv.read_offer(frame, lv)
                self.assertIsNotNone(offer)
                self.assertEqual(offer.next_cap, lv+2)
                self.assertEqual(offer.qp[0], cost * 1_000_000)
                self.assertEqual(offer.coins is not None, lv >= 100)
                self.assertIsNone(gv.read_offer(frame, lv-2))
                if lv == 100:
                    self.assertTrue(flow.match_coin(ROOT, frame, 505300))
                    self.assertFalse(flow.match_coin(ROOT, frame, 100100))
                    changed = frame.copy()
                    changed[708:736, 783:908] = 0
                    self.assertIsNone(gv.read_offer(changed, lv))


class Execution(unittest.TestCase):
    """Exercise Room.grail with actual recognition of simulated forms."""
    def setUp(self):
        self.loop = SimpleNamespace(cancel=Mock(), device=Mock(), clock=Mock(), log=Mock())
        self.room = room = flow.Room(self.loop, ROOT, True)
        self.frame, self.dlg = pair()
        feed = np.zeros_like(self.frame)
        stamp(feed, "toCup")
        self.card = v.Card(164, 328, 100, 0)
        self.enterContext(patch.object(flow, "switches", return_value=dict(grails=True, embers=True)))
        self.enterContext(patch.object(flow, "match_card", return_value=True))
        self.enterContext(patch.object(flow, "match_portrait", return_value=True))
        self.coin = self.enterContext(patch.object(flow, "match_coin", return_value=True))
        self.enterContext(patch.object(flow, "identify_card", return_value=HIGH.svt_id))
        self.enterContext(patch.object(v, "grid", return_value=[[self.card]]))
        room.verified_count = 1
        room._snapshot = Mock(return_value=Snapshot((HIGH,)))
        room._detail_np = Mock(return_value=5)
        room.move = Mock()
        room.check_list = Mock(return_value=True)
        room.select = Mock(return_value=feed)
        room.expect = Mock(side_effect=[self.frame, self.dlg, "menu"])
        room.read = Mock(side_effect=[self.frame, self.dlg])
        room.result = Mock(return_value=self.frame)
        room.open_list = Mock(return_value="list")
        self.target = room.target([(None, self.card, 312)])

    def _masked_route(self):
        self.enterContext(patch.object(flow, "match_card", return_value=False))
        self.enterContext(patch.object(flow, "capped_id", return_value=HIGH.svt_id))
        self.room.expect.side_effect = [self.dlg, "menu"]  # direct_preview supplies the first frame
        return self.enterContext(patch.object(flow, "direct_preview", return_value=self.frame))

    def test_masked_grail_uses_direct_preview_then_normal_spend_checks(self):
        direct = self._masked_route()
        with patch.object(flow, "spend", wraps=flow.spend) as reserve:
            self.assertEqual(self.room.grail(None, self.target), "list")
        self.room._detail_np.assert_called_once_with(self.room.move.return_value, self.card, HIGH.svt_id)
        direct.assert_called_once_with(self.room, self.room.move.return_value, self.card, self.target)
        self.room.select.assert_not_called()
        self.assertEqual(self.coin.call_count, 2)
        reserve.assert_called_once_with(None, "grails", 1)
        self.assertEqual(self.room.cups, 1)
        self.assertEqual(self.room.after_cup, self.target)
        self.assertEqual([c.args for c in self.loop.device.tap.call_args_list].count((1262, 878)), 1)

    def test_masked_grail_requires_live_np5_before_navigation(self):
        direct = self._masked_route()
        self.room._detail_np.return_value = 4
        with self.assertRaisesRegex(RuntimeError, "宝具等级"):
            self.room.grail(None, self.target)
        direct.assert_not_called()
        self.room.select.assert_not_called()
        self.loop.device.tap.assert_not_called()

    def test_masked_grail_rejects_coin_mismatch_before_opening_dialog(self):
        direct = self._masked_route()
        self.coin.return_value = False
        with patch.object(flow, "spend") as reserve, self.assertRaisesRegex(RuntimeError, "从者币"):
            self.room.grail(None, self.target)
        direct.assert_called_once()
        self.room.select.assert_not_called()
        reserve.assert_not_called()
        self.loop.device.tap.assert_not_called()

    def test_masked_duplicate_cannot_transfer_copy_proof_to_a_different_list(self):
        direct = self._masked_route()
        weaker = replace(HIGH, instance_id=2, level=90, cap=90, np_level=1)
        snapshot = Snapshot((HIGH, weaker))
        self.room._snapshot.return_value = snapshot
        self.room.verified_count = 2
        self.room._copy_proofs = {HIGH.svt_id: (flow.copy_groups(snapshot)[HIGH.svt_id], HIGH.cap)}
        target = self.room.target([(None, self.card, 312)])
        self.assertEqual(target, self.target)
        with self.assertRaisesRegex(RuntimeError, "重复主本"):
            self.room.grail(None, target)
        direct.assert_not_called()
        self.room.select.assert_not_called()
        self.loop.device.tap.assert_not_called()

    def test_navigation_short_drag_reacquires_before_selecting(self):
        v.grid.side_effect = [[], [[self.card]]]
        with patch.object(v, "thumb", return_value=(410,375,446)):
            self.assertEqual(self.room.grail(None,self.target),"list")
        self.assertEqual(self.room.move.call_count,2)
        self.room.select.assert_called_once()
        self.assertEqual(self.room.cups,1)

    def test_navigation_never_confirms_an_unresolved_position(self):
        v.grid.return_value = []
        with patch.object(v, "thumb", return_value=(410,375,446)):
            with self.assertRaisesRegex(RuntimeError,"唯一复核"):
                self.room.grail(None,self.target)
        self.assertEqual(self.room.move.call_count,4)
        self.room.select.assert_not_called()
        self.loop.device.tap.assert_not_called()

    def test_one_confirm_then_exact_opened_cap_before_embers(self):
        self.assertEqual(self.room.grail(None, self.target), "list")
        self.assertEqual(self.room.cups, 1)
        self.room._detail_np.assert_called_once()
        self.assertNotIn(HIGH.svt_id, self.room.finished)
        self.assertEqual(self.room.after_cup, self.target)
        self.assertEqual([c.args for c in self.loop.device.tap.call_args_list].count((1262, 878)), 1)
        self.room.result.assert_called_once_with(cup=True)
        with self.assertRaisesRegex(RuntimeError, "完整扫描"):
            self.room.grail(None, self.target)
        for opened, eligible in (((100, 102), True), ((101, 102), False), ((100, 104), False)):
            card = replace(self.card, cap=None, unfinished=opened)
            self.assertEqual(self.room.can_feed_card(self.frame, card), eligible)

    def test_wrong_or_unknown_live_np_never_selects_or_confirms(self):
        for np in (4, None):
            self.room._detail_np.return_value = np
            target = self.room.target([(None, self.card, 312)])
            with self.assertRaisesRegex(RuntimeError, "宝具等级"):
                self.room.grail(None, target)
        self.room.select.assert_not_called()
        self.loop.device.tap.assert_not_called()

    def test_coin_belongs_to_another_servant(self):
        self.coin.return_value = False
        with self.assertRaisesRegex(RuntimeError, "从者币与五星主本"):
            self.room.grail(None, self.target)
        self.assertEqual(self.loop.device.tap.call_count, 1)  # only the navigation button
        self.room.result.assert_not_called()
        self.assertEqual(self.room.cups, 0)

    def test_114_to_120_requires_embers_between_each_pair_of_caps(self):
        room = self.room
        room._snapshot.return_value = Snapshot((replace(HIGH, level=114, cap=114),))
        for lv in (114, 116, 118):
            frame, dlg = pair(lv)
            room.expect.side_effect = [frame, dlg, "menu"]
            room.read.side_effect = [frame, dlg]
            room.result.return_value = frame
            capped = replace(self.card, cap=lv)
            with patch.object(v, "grid", return_value=[[capped]]):
                target = room.target([(None, capped, 312)])
                self.assertEqual(target.level, lv)
                room.grail(None, target)
            self.assertEqual(room.after_cup, target)
            self.assertEqual(target.sid in room.finished, lv == 118)
            opened = replace(capped, cap=None, unfinished=(lv, lv+2))
            room._selected = room._feed_target(frame, opened)
            self.assertEqual(room._selected.servant.svt_id, target.sid)
            room.expect.side_effect = ["feed_confirm"]
            room.read.side_effect = ["feed", "feed_confirm"]
            room.result.return_value = "feed"
            with patch.object(v, "screen", side_effect=lambda a: a), \
                    patch.object(v, "feed_fading", return_value=False), \
                    patch.object(v, "shows", side_effect=lambda a, *k: "ready" in k), \
                    patch.object(flow, "count_embers", side_effect=[20, 20, 20, 20, 0]), \
                    patch.object(room, "press"):
                room.feed("feed")
            self.assertIsNone(room.after_cup)
        self.assertIsNone(room.target([(None, replace(self.card, cap=120), 312)]))
        self.assertEqual((room.cups, room.used), (3, 60))

    def test_insufficient_materials_stop_before_dialog(self):
        self.frame[707:736, 783:908] = 0
        digits(self.frame, "20", 871, 712)
        with self.assertRaisesRegex(RuntimeError, "从者币"):
            self.room.grail(None, self.target)
        self.assertEqual(self.loop.device.tap.call_count, 1)
        self.room.result.assert_not_called()
        self.assertEqual(self.room.cups, 0)

    def test_changed_preview_or_modal_never_submits(self):
        altered = self.dlg.copy()
        altered[454:485, 965:1014] = 0
        self.room.read = Mock(side_effect=[self.frame, altered])
        with self.assertRaisesRegex(RuntimeError, "确认页发生变化"):
            self.room.grail(None, self.target)
        self.assertEqual(self.loop.device.tap.call_count, 2)  # open preview and modal only
        self.room.result.assert_not_called()
        self.assertEqual(self.room.cups, 0)

    def test_last_frame_after_reservation_is_authoritative(self):
        self.room.history = Mock()
        self.room._check_batch = Mock()
        self.room.read = Mock(side_effect=[self.frame, self.dlg, np.zeros_like(self.dlg)])
        with patch.object(flow, "grail_rules", return_value=grail.defaults()), \
                patch.object(flow, "check_enhancement_budget"), patch.object(flow, "spend") as reserve, \
                self.assertRaisesRegex(RuntimeError, "预留额度后"):
            self.room.grail(None, self.target)
        reserve.return_value.__enter__.return_value.verify.assert_called_once()
        self.assertEqual(self.loop.device.tap.call_count, 2)
        self.room.result.assert_not_called()
        self.assertEqual(self.room.cups, 0)
