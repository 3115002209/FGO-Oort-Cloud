"""Local replay of the installed worker. No emulator, network, taps or credentials."""
from __future__ import annotations

from dataclasses import replace
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start


def offline(event, args):
    if event in {"subprocess.Popen", "socket.connect", "socket.bind", "os.startfile", "os.system"}:
        raise RuntimeError("external interaction forbidden in this test")


sys.addaudithook(offline)
entry = Start.prepare()
from Campaign import recovery as r
from platforms.windows.mumu import MuMuDevice
from witchalice.device import ScaledDevice
from witchalice.flows import quest
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.vision.readers import Readers
from witchalice.waiting import Cancel, Cancelled, FakeClock
from witchalice_app import worker
import numpy as np

r.install(ROOT)


def fake_raw():
    # No native connect. Even MuMu's own internal capture retry runs on this fake.
    raw = MuMuDevice.__new__(MuMuDevice)
    raw.index, raw.display, raw.handle = 4, 2, 23
    raw.size = (32, 18)
    raw.buffer = np.zeros(32 * 18 * 4, dtype=np.uint8)
    raw.api = Mock()
    raw.api.display_id.return_value = 2
    raw.api.capture.return_value = (0, *raw.size)
    return raw


SYNTHETIC_USER = '1' * 12


class Recovery(unittest.TestCase):
    def setUp(self):
        self.clock = FakeClock(0)
        self.cancel = Cancel()
        self.raw = fake_raw()
        self.record = Mock()
        self.record.current.return_value = True
        self.owner = SimpleNamespace(_era_record=self.record)
        self.device = SimpleNamespace(device=ScaledDevice(self.raw), last=None)
        self.loop = SimpleNamespace(device=self.device, cancel=self.cancel, clock=self.clock)
        self.session = r._Session(self.loop, self.owner, MuMuDevice)
        token = r._CURRENT.set(self.session)
        self.addCleanup(r._CURRENT.reset, token)

    def tearDown(self):
        self.raw.api.touch_down.assert_not_called()
        self.raw.api.touch_up.assert_not_called()
        self.raw.api.connect.assert_not_called()

    def test_transient_capture_returns_fresh_second_frame(self):
        colors = iter([-1, -1, 17, 47])
        def capture(handle, display, buffer):
            color = next(colors)
            if color < 0:
                return color, 0, 0
            buffer.fill(color)
            return 0, 32, 18
        self.raw.api.capture.side_effect = capture
        self.device.last = object()
        frame = self.raw.screenshot()
        self.assertTrue(np.all(frame == 47))
        self.assertIsNone(self.device.last)
        self.assertEqual(self.raw.api.capture.call_count, 4)
        self.record.publish.assert_called_once_with(retry=True)
        self.assertGreater(self.clock.now(), 0.4)

    def test_bounded_capture_failure_and_cancel(self):
        self.raw.api.capture.return_value = (-1, 0, 0)
        with self.assertRaises(quest.TaskError) as error:
            self.raw.screenshot()
        self.assertEqual(error.exception.code, "device.lost")
        self.assertEqual(self.raw.api.capture.call_count, 8)
        self.assertEqual(sum(c.kwargs.get("retry", False) for c in self.record.publish.call_args_list), 3)
        self.assertIn("3", error.exception.detail)
        self.cancel.set()
        with self.assertRaises(Cancelled):
            self.raw.screenshot()
        self.assertEqual(self.raw.api.capture.call_count, 10)

    def test_never_retry_other_display_size_device_or_account(self):
        other = fake_raw()
        other.api.capture.return_value = (-1, 0, 0)
        with self.assertRaises(ConnectionError):
            other.screenshot()
        self.assertEqual(other.api.capture.call_count, 2)
        self.record.publish.assert_not_called()
        self.raw.api.capture.return_value = (0, 64, 36)
        with self.assertRaises(ConnectionError):
            self.raw.screenshot()
        self.assertEqual(self.raw.api.capture.call_count, 1)
        self.raw.api.capture.return_value = (-1, 0, 0)
        self.record.current.return_value = False
        with self.assertRaises(quest.TaskError):
            self.raw.screenshot()
        self.assertEqual(self.raw.api.capture.call_count, 3)
        self.record.current.return_value = True
        self.raw.api.display_id.return_value = 5
        self.raw.api.capture.side_effect = [(-1, 0, 0), (0, 32, 18)]
        with self.assertRaises(quest.TaskError):
            self.raw.screenshot()
        self.assertEqual(self.raw.api.capture.call_count, 5)

    def scene(self, name="party"):
        self.name = name
        self.frame = np.zeros((1080, 1920, 3), dtype=np.uint8)
        self.taps = []
        self.device.screenshot = Mock(side_effect=lambda: self.frame)
        self.device.tap = lambda *point: self.taps.append((self.clock.now(), *point))
        self.loop.classifier = SimpleNamespace(classify=lambda frame: (self.name, .99))
        self.loop.templates = SimpleNamespace(present=lambda *a: None)
        self.loop._left = lambda source: self.loop.classifier.classify(self.device.screenshot())[0] != source

    def leave(self, what="party.start", screen="party"):
        quest.QuestLoop._leave_point(self.loop, (1760, 980), screen, what, every=3)

    def alpha_list(self):
        import runpy
        samples = runpy.run_path(str(ROOT/"tests/Test-RaidAlpha.py"))
        self.scene("quest.list")
        self.loop.team = SimpleNamespace(server="CH", quest=SimpleNamespace(id=4000812, war=407))
        self.loop.pillar = True
        self.frame = samples["row"]()
        self.device.screenshot.side_effect = lambda: self.frame.copy()
        self.loop.templates.present = lambda f, k: samples["LAST"] if k == "quest.last" else None
        return samples["row"]

    def alpha_enter(self, fixed=False, point=None):
        quest.QuestLoop._leave_point(self.loop, point or ((1390,255) if fixed else (1336,314)),
                                     "quest.list", "quest.list.last" if fixed else "上次执行")

    def test_alpha_last_quest_rechecks_both_frames_and_uses_native_anchor(self):
        row = self.alpha_list()
        self.device.screenshot.side_effect = [row(), row(number="110")]
        with self.assertRaises(quest.TaskError) as exc:
            self.alpha_enter()
        self.assertIn("120", exc.exception.detail)
        self.assertFalse(self.taps)
        self.device.screenshot.side_effect = [row(), row()]
        with self.assertRaises(quest.TaskError):
            self.alpha_enter(point=(1336,315))
        self.assertFalse(self.taps)
        self.device.screenshot.side_effect = lambda: row()
        self.loop.classifier.classify = lambda f: ("loading" if self.taps else "quest.list", 1)
        self.alpha_enter(fixed=True)
        self.assertEqual([t[1:] for t in self.taps], [(1336,314)])

    def test_alpha_retry_rejects_a_new_row_even_when_only_the_small_level_changes(self):
        row = self.alpha_list()
        bad = row(number="110")
        self.assertTrue(r._unchanged(r._sample(self.frame,(1336,314)), r._sample(bad,(1336,314))))
        # The second reading before a ten-second retry changes independently.
        def screenshot():
            if self.taps and self.clock.now() - self.taps[0][0] >= 10.1:
                return bad.copy()
            return self.frame.copy()
        self.device.screenshot.side_effect = screenshot
        with self.assertRaises(quest.TaskError) as exc:
            self.alpha_enter()
        self.assertIn("120", exc.exception.detail)
        self.assertEqual(len(self.taps),1)
        self.assertGreaterEqual(self.clock.now()-self.taps[0][0],10)

    def test_alpha_no_cross_pillar_or_stale_confirmation(self):
        row = self.alpha_list()
        for pair in [(row(4000824),row(4000824)),(row(number="100"),row()),
                     (row(),row(suffix="β")),(self.frame,self.frame)]:
            self.device.screenshot.side_effect = pair
            with self.assertRaises(quest.TaskError):
                self.alpha_enter()
        self.device.screenshot.side_effect = lambda: row()
        self.loop.templates.present = lambda f,k: (936,254,1030,288) if k=="quest.last" else k=="dialog.mark"
        with self.assertRaises(quest.TaskError):
            self.alpha_enter()
        self.session.record = None
        with self.assertRaises(quest.TaskError):
            self.alpha_enter()
        self.assertFalse(self.taps)

    def test_alpha_target_only_from_matching_ch_quest_or_bound_rotation(self):
        self.alpha_list()
        team = self.loop.team
        target = team.quest
        for qid in [4000811,4000810,4000752,4000849,"4000812"]:
            target.id=qid
            self.assertIsNone(r._alpha_quest(self.loop))
        target.id = 4000812
        team.server = "JP"
        self.assertIsNone(r._alpha_quest(self.loop))
        team.server, target.war = "CH", 405
        self.assertIsNone(r._alpha_quest(self.loop))
        target.war, team.quest = 407, None
        self.assertIsNone(r._alpha_quest(self.loop))
        rotation = SimpleNamespace(candidate=SimpleNamespace(team=SimpleNamespace(quest=target)))
        with patch("Campaign.rotation.current",return_value=rotation):
            self.assertEqual(r._alpha_quest(self.loop),4000812)

    def test_entry_tries_only_after_ten_seconds_then_reports(self):
        self.scene()
        with self.assertRaises(quest.TaskError) as error:
            self.leave()
        self.assertIn("3", error.exception.detail)
        self.assertEqual(len(self.taps), 4)
        self.assertTrue(all(b[0]-a[0] >= 10 for a, b in zip(self.taps, self.taps[1:])))
        self.assertTrue(all(point[1:] == (1760, 980) for point in self.taps))
        self.assertGreaterEqual(self.clock.now(), 40)
        self.assertEqual(sum(c.kwargs.get("retry", False) for c in self.record.publish.call_args_list), 3)

    def test_battle_transition_late_page_and_changed_selection_never_replay(self):
        self.scene()
        self.loop.classifier.classify = lambda frame: ("party" if self.clock.now() < 9.9 else "battle.command", 1)
        self.leave()
        self.assertEqual(len(self.taps), 1)
        with self.assertRaises(quest.TaskError):
            self.leave()
        self.assertEqual(len(self.taps), 1)
        self.session.sent = None
        self.scene("support.list")
        def changed():
            if self.clock.now() > 12:
                self.frame[920:, 1570:] = 255
            return self.frame
        self.device.screenshot.side_effect = changed
        with self.assertRaises(quest.TaskError):
            self.leave("the support sample", "support.list")
        self.assertEqual(len(self.taps), 1)

    def test_confirmation_never_retries(self):
        for action, screen in (("apple.confirm", "apple.confirm"), ("run.again.yes", "run.again"),
                               ("quest.start", "quest.confirm"), ("party.edit.decide", "party.edit")):
            self.scene(screen)
            with self.subTest(action=action), self.assertRaises(quest.TaskError):
                self.leave(action, screen)
            self.assertEqual(len(self.taps), 1)

    def support_replay(self, mode):
        import runpy
        from types import MethodType
        from Campaign import support_speed
        make = runpy.run_path(str(ROOT/"tests/Test-SupportSpeed.py"))["make"]
        q = make()
        q.support.cls, q.support.refresh = 'saber', 0
        q.layout = None
        q.templates = SimpleNamespace(present=lambda *args: False)
        q.device.tap = lambda *point: q.selected.append((q.clock.now(), point))
        q.classifier.classify = lambda frame: ('party' if mode=='second' and len(q.selected)>=2 else 'support.list',1)
        q._class_tab = lambda *args: None
        q._leave_point = MethodType(quest.QuestLoop._leave_point, q)
        session = r._Session(q, self.owner, MuMuDevice)
        token = r._CURRENT.set(session)
        self.addCleanup(r._CURRENT.reset, token)
        self.enterContext(patch.object(support_speed.support,'selected_tab',return_value='saber'))
        def find(frame,*args,**kw):
            q.seen.append(frame)
            if q.selected:
                if mode == 'moved':
                    return 923, 469
                if mode == 'gone':
                    return None
                if mode == 'cancel':
                    q.cancel.set()
            return 923, 466
        q._era_support_speed.original.__func__.__globals__['find_support'] = find
        return q, support_speed.visible_page(q)

    def test_verified_support_retry_consumes_two_new_complete_matches(self):
        q, choose = self.support_replay('second')
        choose(q.device.screenshot())
        self.assertEqual(len(q.selected), 2)
        self.assertGreaterEqual(q.selected[1][0]-q.selected[0][0],10)
        self.assertEqual(len({id(f) for f in q.seen}), 4)
        self.assertFalse(q.device.gestures)
        self.assertEqual(sum(c.kwargs.get('retry',False) for c in self.record.publish.call_args_list),1)

    def test_support_cannot_retry_changed_candidate(self):
        for mode in ('moved','gone','cancel'):
            with self.subTest(mode=mode):
                q, choose = self.support_replay(mode)
                with self.assertRaises(Cancelled if mode=='cancel' else quest.TaskError):
                    choose(q.device.screenshot())
                self.assertEqual(len(q.selected),1)
                self.assertFalse(q.device.gestures)

    def test_persistently_swallowed_support_retry_is_bounded(self):
        q, choose = self.support_replay('swallowed')
        with self.assertRaises(quest.TaskError) as error:
            choose(q.device.screenshot())
        self.assertIn('3',error.exception.detail)
        self.assertEqual(len(q.selected),4)
        self.assertTrue(all(b[0]-a[0]>=10 for a,b in zip(q.selected,q.selected[1:])))
        self.assertEqual(len({id(f) for f in q.seen}),8)
        self.assertGreaterEqual(q.clock.now(),40)

    def test_capture_outage_during_entry_cannot_repeat_an_in_flight_tap(self):
        self.scene()
        def lost():
            if self.clock.now() > 3:
                self.session.outages = 1
            return self.frame
        self.device.screenshot.side_effect = lost
        with self.assertRaises(quest.TaskError):
            self.leave()
        self.assertEqual(len(self.taps), 1)
        self.session.sent = None
        self.scene()
        self.owner.device = object()
        with self.assertRaises(quest.TaskError):
            self.leave()
        self.assertFalse(self.taps)


class Checkpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.resources = Layout.load("CH"), Classifier.load("CH"), Readers.load("CH")

    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.file, self.device_id = "fixture-private-team.json", "mumu:fixture-private-device"
        team = json.loads(next((ROOT / "Campaign").glob("*.json")).read_text("utf-8-sig"))
        team["name"] = Path(self.file).stem
        self.filepath = self.base / "teams" / self.file
        self.filepath.parent.mkdir()
        self.filepath.write_text(json.dumps(team), encoding="utf-8")
        self.app = Start.offline(entry, self.base)
        self.addCleanup(self.app.close)
        self.account = self.app.accounts.active_id
        self.folder = Path(self.app.accounts.account_dir(self.account))
        self.user = SYNTHETIC_USER
        self.original_get = self.app.accounts.get
        self.enterContext(patch.object(self.app.accounts, "get",
            side_effect=lambda key: dict(self.original_get(key), userId=self.user)))
        self.app.store.put_device(dict(id=self.device_id, kind="mumu", status="connected", name="fixture"))
        self.worker = worker.Worker(self.device_id, None, self.app.store, on_ended=self.app._task_ended)
        self.app.workers[self.device_id] = self.worker
        self.raw = fake_raw()
        self.worker.device = ScaledDevice(self.raw)
        self.team = replace(self.app.teams.get(self.file), times=5, apples=("blue",), leftover_ap=False)
        self.release = threading.Event()
        self.addCleanup(self.release.set)

    def records(self):
        result = r.summary(self.app)
        json.dumps(result)
        self.assertTrue(result["ready"], result)
        return result["records"]

    def simulate(self, *args, **kw):
        loop = quest.QuestLoop(*args, **kw)
        loop.log("screen", id="support.list")
        loop.log("run", runs=2, of=5)
        loop.log("apple", apple="blue", used=1)
        loop.log("screen", id=self.last)
        self.held.set()
        self.release.wait(6)
        if self.reason == "stopped":
            raise Cancelled()
        raise quest.TaskError(self.reason, "private-exception-location")

    def start(self, last="support.list", reason="stopped", handler=None):
        self.last, self.reason = last, reason
        self.held = threading.Event()
        self.enterContext(patch.object(worker, "run_quest", handler or self.simulate))
        self.enterContext(patch.object(quest.QuestLoop, "_known_capped", lambda *a: None))
        self.enterContext(patch.object(self.worker, "_save_failure"))
        self.worker._start_task(self.team, self.file, self.resources)
        if handler is None:
            self.assertTrue(self.held.wait(6), self.worker._task_state)

    def wait(self):
        self.release.set()
        until = time.monotonic() + 8
        while time.monotonic() < until:
            row = self.app.store.device(self.device_id).get("task") or {}
            if not self.worker._task and row.get("status") in ("done", "stopped", "failed"):
                return row
            time.sleep(.02)
        self.fail("worker did not finish")

    def test_install_idempotent_and_local_resume_is_manual_only(self):
        start = worker.Worker._start_task
        r.install(ROOT)
        self.assertIs(start, worker.Worker._start_task)
        self.assertEqual(self.records(), [])
        self.start()
        live = self.records()[0]
        self.assertFalse(live["canResume"])
        self.assertEqual(live["status"], "running")
        self.assertEqual(live["device"], self.device_id)
        self.assertEqual(live["team"], self.file)
        self.assertEqual((live["runs"], live["times"], live["remaining"]), (2, 5, 3))
        self.assertEqual(live["apples"], dict(gold=0, silver=0, blue=1, copper=0))
        self.wait()
        saved = self.records()[0]
        self.assertEqual(saved["status"], "stopped")
        self.assertTrue(saved["canResume"])
        path = next(self.folder.glob("era-run-*.json"))
        text = path.read_text("utf-8")
        for private in (self.device_id, self.file, self.user, self.account, self.team.name, "private-exception"):
            self.assertNotIn(private, text)
        self.assertFalse(list(self.folder.glob("*.tmp")))
        # Reopening a dashboard performs no task or input.
        with patch.object(self.app, "start_task") as launch:
            again = Start.offline(entry, self.base)
            try:
                original = again.accounts.get
                with patch.object(again.accounts, "get", side_effect=lambda k: dict(original(k), userId=self.user)):
                    reopened = r.summary(again)["records"][0]
                    self.assertEqual(reopened["remaining"], 3)
                    self.assertIsNone(reopened["device"])
                    self.assertFalse(reopened["canResume"])
            finally:
                again.close()
            launch.assert_not_called()
        self.raw.api.touch_down.assert_not_called()
        self.raw.api.connect.assert_not_called()

    def test_crash_unverified_account_and_changed_team_only_report(self):
        self.start()
        with patch.dict(self.app.workers, {self.device_id: None}):
            row = self.records()[0]
            self.assertEqual(row["status"], "interrupted")
            self.assertFalse(row["canResume"])
        self.wait()
        self.user = '2' * 8
        self.assertEqual(self.records(), [])
        self.user = SYNTHETIC_USER
        self.filepath.write_text(json.dumps({"name": "changed"}), encoding="utf-8")
        self.assertFalse(self.records()[0]["canResume"])
        self.assertIsNone(self.records()[0]["team"])
        self.user = None
        self.start()
        self.wait()
        self.assertFalse(self.records()[0]["canResume"])

    def test_turn_evidence_only_counts_after_results_and_a_new_run(self):
        record=r._Record(self.worker,self.team,self.file)
        def cards(turn, wave=(1,1)):
            record.observe('battle',dict(screen='battle.cards',turn=turn,wave=wave))
        def settle(n, result=True):
            if result:
                record.observe('screen',dict(id='drops'))
            record.publish(dict(status='running',screen='drops',runs=n))
        cards(1)
        cards(1)
        settle(0)
        self.assertEqual(self.records()[0]['oneTurn'],0)
        settle(1)
        settle(1)
        self.assertEqual(self.records()[0]['oneTurn'],1)
        record.observe('screen',dict(id='support.list'))
        cards(1)
        record.observe('battle',dict(screen='battle.command',turn=None))
        cards(2)
        settle(2)
        cards(1,None)
        settle(3)
        cards(1)
        settle(4,False)
        cards(1)
        record.observe('battle',dict(screen='battle.command',turn=None))
        settle(5)
        saved=self.records()[0]
        self.assertEqual((saved['oneTurn'],saved['multiTurn'],saved['unconfirmedTurns']),(1,1,3))
        path=record.path
        raw=json.loads(path.read_text('utf8'))
        raw[0].update(oneTurn=5,multiTurn=2)
        path.write_text(json.dumps(raw),encoding='utf8')
        self.assertFalse(r.summary(self.app)['ready'])
        del raw[0]['oneTurn'],raw[0]['multiTurn']
        path.write_text(json.dumps(raw),encoding='utf8')
        self.assertEqual(self.records()[0]['unconfirmedTurns'],5)

    def inventory_fixture(self):
        record = r._Record(self.worker, self.team, self.file)
        self.worker._era_record = record
        first = np.zeros((1080, 1920, 3), np.uint8)
        first[558:602,952:966] = 255
        loop = SimpleNamespace(team=self.team, classifier=Mock(), templates=Mock(), readers=Mock(),
                               device=Mock(), clock=FakeClock(), cancel=Cancel())
        loop.classifier.classify.return_value = ("box.full",1)
        loop.templates.present.return_value = True
        loop.device.screenshot.return_value = first.copy()
        loop.readers._number.side_effect = [1002,1000,1002,1000]
        return SimpleNamespace(record=record,worker=self.worker,device=self.worker.device,loop=loop), first

    def test_worker_keeps_policy_pause_code_and_numeric_report_without_tapping(self):
        from care import integration
        def replay(*args, **kwargs):
            loop = quest.QuestLoop(*args, **kwargs)
            loop.clock = FakeClock()
            loop.device = self.replay_device = Mock()
            frame = np.zeros((1080, 1920, 3), np.uint8)
            frame[558:602,952:966] = 255
            loop.device.screenshot.side_effect = [frame, frame.copy()]
            loop.classifier = Mock()
            loop.classifier.classify.return_value = ("box.full", 1)
            loop.templates = Mock()
            loop.templates.present.return_value = True
            loop.readers = Mock()
            loop.readers._number.side_effect = [507, 500, 507, 500]
            loop.log("screen", id="box.full")
            loop.log("run", runs=2, of=5)
            token = r._CURRENT.set(r._Session(loop, self.worker, MuMuDevice))
            try:
                return loop._handle("box.full", loop.device.screenshot(), False, False)
            finally:
                r._CURRENT.reset(token)

        flags = dict(embers=False, grails=False, lanterns=False)
        rules = dict(box="pause", cap="pause", nine="replace", at15="allow")
        with patch.object(integration, "switches", return_value=flags), \
             patch.object(integration, "post_rules", return_value=rules):
            self.start(handler=replay)
            final = self.wait()
        self.assertEqual(final.get("ended"), "box.paused")
        self.assertEqual(final["error"]["key"], "task.error.box.paused")
        self.assertEqual(self.replay_device.screenshot.call_count, 2)
        self.replay_device.tap.assert_not_called()
        row = self.records()[0]
        self.assertEqual(row["inventory"], {"held": 507, "limit": 500})
        self.assertEqual(row["remaining"], 3)
        self.assertFalse(row["canResume"])

    def test_inventory_report_persists_only_two_verified_counts_on_pause(self):
        session, frame = self.inventory_fixture()
        r._note_inventory(session, frame)
        session.loop.device.tap.assert_not_called()
        rec = session.record
        rec.publish(dict(status="failed", ended="box.paused", screen="box.full", runs=2))
        row = self.records()[0]
        self.assertEqual(row["inventory"],{"held":1002,"limit":1000})
        self.assertEqual(row["remaining"],3)
        self.assertFalse(row["canResume"])
        self.assertTrue(r._valid(rec.row))
        self.assertFalse(r._valid(dict(rec.row, ended="done")))
        self.assertFalse(r._valid(dict(rec.row, inventory=dict(row["inventory"], extra="test"))))

    def test_other_boxes_bad_digits_or_device_changes_cannot_provide_capacity(self):
        for case in ("other", "template", "aliased", "ocr", "bad", "switched", "cancel", "slash", "foreign"):
            session, frame = self.inventory_fixture()
            loop = session.loop
            if case == "other":
                loop.classifier.classify.return_value = ("party",1)
            elif case == "template":
                loop.templates.present.return_value = None
            elif case == "aliased":
                loop.device.screenshot.return_value = frame.view()
            elif case == "ocr":
                loop.readers._number.side_effect = [1002,1000,1003,1000]
            elif case == "bad":
                loop.readers._number.side_effect = [True,1000]
            elif case == "switched":
                session.device = object()
            elif case == "cancel":
                loop.cancel.set()
            elif case == "slash":
                frame.fill(0)
            elif case == "foreign":
                loop.team = replace(loop.team,server="JP")
            with self.subTest(case=case):
                r._note_inventory(session,frame)
                self.assertIsNone(session.record.inventory)
                self.assertIsNone(session.record.reason)
                loop.device.tap.assert_not_called()

    def test_optional_inventory_read_preserves_original_error_and_restores_context(self):
        for mode in ("timeout", "display-change"):
            session, frame = self.inventory_fixture()
            session.raw = fake_raw()
            session.raw.api.capture.side_effect = TimeoutError()
            def capture():
                if mode == "timeout":
                    return session.raw.screenshot()
                session.raw.display += 1
                return frame.copy()
            session.loop.device.screenshot.side_effect = capture
            token = r._CURRENT.set(session)
            try:
                r._note_inventory(session, frame)
                self.assertIs(r._CURRENT.get(), session)
                self.assertIsNone(session.record.inventory)
                self.assertIsNone(session.record.reason)
                self.assertEqual(session.record.row["retries"], 0)
                self.assertEqual(session.loop.device.screenshot.call_count, 1)
                if mode == "timeout":
                    self.assertEqual(session.raw.api.capture.call_count, 1)
            finally:
                r._CURRENT.reset(token)

    def test_replaced_emulator_between_inventory_frames_cancels_read(self):
        session, frame = self.inventory_fixture()
        session.raw = fake_raw()
        session.loop.clock = Mock()
        session.loop.clock.sleep.side_effect = lambda *_: setattr(session.raw, "handle", 49)
        r._note_inventory(session, frame)
        self.assertIsNone(session.record.inventory)
        session.loop.device.screenshot.assert_not_called()

    def test_inventory_scope_rejects_fake_limits_and_unsupported_shapes(self):
        for value in [None, [], {"held":1002}, {"held":False,"limit":1000},
                      {"held":999,"limit":1000}, {"held":1000,"limit":0},
                      {"held":10000,"limit":1000}, {"held":"1000","limit":1000}]:
            self.assertFalse(r._valid_inventory(value))
        self.assertTrue(r._valid_inventory({"held":900,"limit":900}))

    def test_box_policy_pause_preserves_reason_and_remaining_without_replay(self):
        for end, label in (("box.paused", "按战后设置暂停"), ("box.budget", "今日剩余额度"), ("box.enhanceTimeout", "补点三次"),
                           ("box.stuck", "未能确认")):
            record = r._Record(self.worker, self.team, self.file)
            record.publish(dict(status="failed", ended=end, runs=1, screen="box.full"))
            row = self.records()[0]
            self.assertIn(label, row["reason"])
            self.assertEqual(row["remaining"], row["times"] - 1)
            self.assertFalse(row["canResume"])

    def test_dangerous_phases_and_failures_never_offer_replay(self):
        for screen, end in (("battle.command", "stopped"), ("apple.confirm", "device.lost"),
                            ("support.list", "bond.care"), ("support.list", "private-exception")):
            self.start(screen, end)
            self.wait()
            self.assertFalse(self.records()[0]["canResume"])
        self.assertEqual(len(self.records()), 4)
        self.assertEqual(self.records()[0]["ended"], "other")
        self.assertNotIn("private-exception", next(self.folder.glob("era-run-*.json")).read_text("utf-8"))

    def test_unsafe_count_and_mutated_party_do_not_become_resume_pages(self):
        for screen in ("drops", "apple.confirm", "battle.cards", "support.list"):
            record = r._Record(self.worker, self.team, self.file)
            record.publish(dict(status="stopped", ended="stopped", runs=1, screen=screen,
                                swaps=[{"place":5}] if screen=="support.list" else []))
            self.assertFalse(self.records()[0]["canResume"], screen)

    def test_preparing_or_failed_new_job_hides_old_resume_offer(self):
        self.start()
        self.wait()
        self.assertTrue(self.records()[0]["canResume"])
        with patch.dict(self.app._preparing, {self.device_id:threading.Event()}):
            self.assertFalse(self.records()[0]["canResume"])
        self.app.store.update_device(self.device_id, task=dict(team=self.file, status="failed",
                                      ended="prepare", runs=0, times=5))
        self.assertFalse(self.records()[0]["canResume"])

    def test_conflicting_turn_or_wave_reading_never_claims_one_turn(self):
        record = r._Record(self.worker, self.team, self.file)
        for n, (turn, wave) in enumerate(((2,(1,1)), (1,(2,2))),1):
            record.observe("battle", dict(screen="battle.command", turn=turn, wave=wave))
            record.observe("battle", dict(screen="battle.cards", turn=1, wave=(1,1)))
            record.observe("screen", dict(id="drops"))
            record.publish(dict(status="running", screen="drops", runs=n))
        saved = self.records()[0]
        self.assertEqual((saved["oneTurn"],saved["multiTurn"],saved["unconfirmedTurns"]), (0,0,2))

    def test_account_switch_during_task_and_torn_checkpoint(self):
        self.start()
        path = next(self.folder.glob("era-run-*.json"))
        previous = path.read_bytes()
        self.user = '3' * 6
        self.assertEqual(self.records(), [])
        self.wait()
        self.assertEqual(path.read_bytes(), previous)
        self.user = SYNTHETIC_USER
        self.assertEqual(self.records()[0]["status"], "interrupted")
        path.write_text("{", encoding="utf-8")
        self.assertEqual(r.summary(self.app), {"ready": False, "records": []})
        self.assertEqual(path.read_text("utf-8"), "{")

    def test_worker_recovery_during_support_uses_the_same_instance(self):
        self.raw.api.capture.side_effect = [(-1, 0, 0)] * 2 + [(0, 32, 18)] * 2
        def replay(*args, **kwargs):
            loop = quest.QuestLoop(*args, **kwargs)
            loop.team = replace(loop.team, support=None)
            loop.clock = FakeClock()
            loop.classifier = SimpleNamespace(classify=lambda frame: ("support.list", 1))
            loop.readers = SimpleNamespace(ap=lambda frame: None)
            loop._handle = lambda *args: "done"
            return loop.run()
        self.start(handler=replay)
        final = self.wait()
        self.assertEqual(final["ended"], "done", final.get("error"))
        self.assertEqual(self.records()[0]["retries"], 1)
        self.assertFalse(self.records()[0]["canResume"])
        self.assertEqual(self.raw.api.capture.call_count, 4)
        self.raw.api.touch_down.assert_not_called()

    def test_rotation_carries_forward_budget_but_does_not_resume_single_team(self):
        rotation = SimpleNamespace(runs=0, options={"times": 8})
        self.worker._era_rotation = rotation
        try:
            record = r._Record(self.worker, self.team, self.file)
            record.publish(dict(status="done", ended="rotation.next", runs=3,
                                screen="support.list", apples={"blue": 1, "silver": 2}))
            rotation.runs = 3
            second = r._Record(self.worker, self.team, self.file)
            second.publish(dict(status="stopped", ended="stopped", runs=2,
                                screen="support.list", apples={"blue": 1}))
            rows = self.records()
            self.assertEqual(len(rows), 1)
            self.assertEqual((rows[0]["mode"], rows[0]["times"], rows[0]["remaining"]), ("rotation", 8, 3))
            self.assertEqual(rows[0]["apples"], dict(blue=2, silver=2, gold=0, copper=0))
            self.assertFalse(rows[0]["canResume"])
        finally:
            self.worker._era_rotation = None

    def test_queue_unlimited_and_changed_draft_report_only(self):
        self.app._queues[self.device_id] = object()
        try:
            queue = r._Record(self.worker, self.team, self.file)
        finally:
            self.app._queues.pop(self.device_id)
        queue.publish(dict(status="stopped", ended="stopped", runs=1, screen="support.list"))
        self.assertEqual(self.records()[0]["mode"], "queue")
        self.assertFalse(self.records()[0]["canResume"])
        unlimited = r._Record(self.worker, replace(self.team, times=0), self.file)
        unlimited.publish(dict(status="stopped", ended="stopped", runs=11, screen="support.list"))
        self.assertIsNone(self.records()[0]["remaining"])
        self.assertFalse(self.records()[0]["canResume"])
        draft = r._Record(self.worker, replace(self.team, servants=()), self.file)
        draft.publish(dict(status="stopped", ended="stopped", runs=1, screen="support.list"))
        self.assertFalse(self.records()[0]["canResume"])

    def test_late_segment_and_partial_counters_cannot_refund_or_duplicate_gold(self):
        rotation = SimpleNamespace(runs=0, options={"times":5})
        with patch.object(self.worker, "_era_rotation", rotation, create=True):
            first = r._Record(self.worker, self.team, self.file)
            first.observe("battle", dict(screen="battle.cards", turn=1, wave=(1,1)))
            first.observe("screen", dict(id="drops"))
            first.publish(dict(status="done", ended="rotation.next", runs=1,
                               screen="support.list", apples={"gold":1}))
            rotation.runs = 1
            second = r._Record(self.worker, self.team, self.file)
            for count in (1,1,2,1):
                second.publish(dict(status="running", runs=0, screen="support.list", apples={"gold":count}))
            second.observe("battle", dict(screen="battle.cards", turn=2, wave=(1,1)))
            second.observe("screen", dict(id="drops"))
            second.publish(dict(status="running", runs=1, screen="drops"))
            second.publish(dict(status="running", runs=0, screen="support.list", apples={"gold":9}))
            first.publish(dict(status="stopped", ended="stopped", runs=3, screen="support.list"))
            first.publish(retry=True)
            row, = self.records()
            self.assertEqual((row["runs"], row["remaining"], row["oneTurn"], row["multiTurn"]), (2,3,1,1))
            self.assertEqual((row["apples"]["gold"],row["retries"]), (3,0))
            self.assertFalse(row["canResume"])

    def test_complete_native_dispatch_stays_with_original_worker(self):
        for method in ("_fetch_growth", "_note_sortied", "_bond_calculated"):
            self.enterContext(patch.object(self.app, method))
        self.enterContext(patch.object(self.app, "known_bond", return_value=[]))
        self.enterContext(patch.object(self.app, "cost_limit", return_value=(None, None)))
        self.enterContext(patch.object(worker, "run_quest", self.simulate))
        self.enterContext(patch.object(quest.QuestLoop, "_known_capped", lambda *a: None))
        self.last, self.reason = "support.list", "stopped"
        self.held = threading.Event()
        self.app.call("task.start", dict(id=self.device_id, team=self.file, times=7, apples=["blue"],
                                        here=True, shutdown=False, stormpod=False))
        self.assertTrue(self.held.wait(6), self.app.store.device(self.device_id).get("task"))
        self.assertEqual(self.records()[0]["status"], "running")
        self.wait()
        final, = self.records()
        self.assertEqual((final["mode"], final["runs"], final["remaining"]), ("single", 2, 5))
        self.assertTrue(final["canResume"])
        self.raw.api.touch_down.assert_not_called()
        self.raw.api.connect.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
