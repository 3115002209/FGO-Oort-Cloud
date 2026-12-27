"""Offline rotation -> party -> actions -> drops -> recovery integration.

Run runtime/python.exe -I -S -B -X utf8 tests/Test-FarmCycle.py. Optionally
pass --fixtures FOLDER for real CH support, party and apple screenshots.
All accounts, teams and records live in a disposable directory. No live input.
"""
from __future__ import annotations

import argparse
import inspect
import json
from pathlib import Path
import shutil
import sys
import tempfile
from types import MethodType, SimpleNamespace
import time
import traceback
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def offline(event, args):
    if event in {"socket.connect", "socket.bind", "subprocess.Popen", "os.system", "os.startfile"}:
        raise AssertionError("offline replay blocked " + event)


sys.addaudithook(offline)
import Start
entry = Start.prepare()
import cv2 as cv
import numpy as np
from Campaign import campaign, recovery, rotation
from care import integration, settings
from witchalice.battle import act
from witchalice.device import to_design
from witchalice.flows import quest, party
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.waiting import FakeClock
from witchalice_app import worker
from witchalice_app.api_error import ApiError

ID = "offline:cycle"
FRAMES = None


class Replay:
    """Consume native taps. A wrong transition is a test failure, never a real input."""

    def __init__(self, case, frames, failure=None):
        self.case, self.frames, self.failure = case, frames, failure
        self.clock = FakeClock()
        self.screen = "apple.list"
        self.blank = np.full((1080, 1920, 3), 240, np.uint8)
        if case.cross or case.nine:
            import runpy
            self.last_row = runpy.run_path(str(ROOT/"tests/Test-RaidAlpha.py"))["row"](4000842)
        self.layout = Layout.load("CH")
        self.buttons = {self.layout.rect(key).center: key for key in (
            "apple.confirm", "apple.cancel", "party.start", "battle.attack", "battle.np.1", "battle.np.2",
            "battle.np.3", "battle.swap.confirm", "drops.next", "run.again.yes",
            "run.again.no", "ap.short.recover", "nav.back")}
        self.events, self.actions, self.starts, self.records = [], [], [], []
        self.turns = []
        self.preparation_state = None
        self.inputs = []
        self.turn = 1
        self.repeat = False
        self.own_first = "光之高扬斯卡娅"
        self.own_fifth = "徐福"
        self.hits = []
        self.loops = []
        self.shots = 0
        self.bad = None
        self.templates = self

    def screenshot(self):
        self.shots += 1
        if self.shots > 500:
            raise AssertionError("replay stalled on " + self.screen)
        # Consecutive frames must have independent pixel storage even when
        # the replay is parked on the same list.
        if self.screen == "quest.list" and (self.case.cross or self.case.nine):
            return self.last_row.copy()
        return self.frames.get(self.screen, self.blank).copy()

    def classify(self, frame):
        return self.screen, 1.0

    def shows(self, frame, key):
        return self.screen == key

    def __getitem__(self, key):
        return self.real[key]

    def present(self, frame, key, *args, **kwargs):
        mismatch = self.failure == "wrong-fruit" or self.failure == "wrong-repeat-fruit" and self.repeat
        if mismatch and self.screen == "apple.confirm" and key.startswith("apple.dialog."):
            return [1, 1, 2, 2] if key == "apple.dialog.quartz" else None
        if self.screen in self.frames:
            return self.real.present(frame, key, *args, **kwargs)
        if key == "apple.gold" and self.screen == "apple.list":
            return [500, 420, 630, 550]
        if key == "apple.dialog.gold" and self.screen == "apple.confirm":
            return [1, 1, 2, 2]
        if key == "quest.last" and self.screen == "quest.list" and self.failure != "missing-last":
            return [936, 254, 1030, 288]
        return None

    def tap(self, x, y, *args, **kwargs):
        pos = (x, y)
        button = self.buttons.get(pos)
        current = self.screen
        self.inputs.append((current, pos))
        if current == "ap.short" and button == "ap.short.recover":
            self.screen = "apple.list"
        elif current == "apple.list":
            self.case.assertEqual(pos, (960, 485))
            button, self.screen = "gold", "apple.confirm"
        elif current == "apple.confirm" and button == "apple.confirm":
            self.screen = "support.list"
        elif current == "apple.confirm" and button == "apple.cancel":
            self.screen = "apple.list"
        elif current == "support.list":
            target = self.loops[-1].team.support.servant
            if self.case.cross and self.repeat:
                self.case.assertEqual(target, "坂田金时")
                self.case.assertEqual(self.hits[-1], target)
                if button == "nav.back":
                    self.case.assertNotIn("last.quest", self.events)
                    self.screen = "quest.list"
                else:
                    self.case.assertIn("last.quest", self.events, "wrong support tapped before leaving repeat mode")
                    button, self.screen = "kintoki.match", "party"
            else:
                self.case.assertEqual(target, "美杜莎(Saber)")
                button = "saber.match"
                if self.failure == "unverified" or self.repeat and not self.case.repeat_party:
                    self.screen = "battle.command"
                else:
                    self.screen = "party"
        elif current == "quest.list" and self.case.cross:
            self.case.assertNotEqual(self.failure, "missing-last")
            self.case.assertEqual(pos, (1336,314))
            button, self.screen = "last.quest", "support.list"
        elif current == "quest.list" and self.case.nine:
            self.case.assertEqual(pos, (1336,314))
            button, self.screen = "last.quest", "ap.short"
        elif current == "party" and button == "party.start":
            self.case.assertTrue(self.loops[-1]._rotation_verified)
            self.starts.append(self.clock.now())
            # First tap is swallowed. Retry must wait >= 10 s on a stable screen.
            if len(self.starts) > 1:
                self.screen = self.failure if self.failure == "battle.revive" else "battle.command"
        elif current == "battle.command":
            if button == "battle.attack":
                self.screen = "battle.cards"
        elif current == "battle.cards":
            self.case.assertIn(button, ("battle.np.1", "battle.np.2", "battle.np.3"))
            if button == "battle.np.3":
                if self.turn == 1 and self.case.extra_turn:
                    self.turn, self.screen = 2, "battle.command"
                else:
                    self.screen = "drops"
        elif current == "drops" and button == "drops.next":
            if self.case.nine and self.events.count("drops.next") == 0:
                # Synthetic new settlement, delivered before the native
                # run.again decision. Use real policy, planner and callbacks.
                self.case.roster(9)
                loop = self.loops[-1]
                loop._care_post = settings.status(self.case.app)["post"]
                integration._consider(loop, 5, dict(level=9, cap=10, max=False))
            self.screen = "quest.list" if self.failure == "direct-list" and not self.events.count("drops.next") else "run.again"
        elif current == "run.again" and button == "run.again.yes":
            # This is the actual device input, not the loop's intention.
            self.case.assertFalse(self.repeat, "duplicate repeat, or exceeded the two-run budget")
            self.repeat = True
            self.turn = None if self.case.extra_turn else 1
            self.screen = "ap.short" if self.case.repeat_refill else "support.list"
        elif current == "run.again" and button == "run.again.no":
            if not self.case.nine:
                self.case.assertEqual(self.events.count("drops.next"), 2, "script declined continuous sortie")
            self.screen = "quest.list"
        else:
            raise AssertionError(f"unexpected input on {current} {button} {pos}")
        if button:
            self.events.append(button)

    def editor(self):
        # Only slot 1 differs from the Kintoki team's own cards. The real
        # PartyEditor must request this change and run its second pass.
        def card(editor, n, place):
            if n == 1 and self.own_first != place.servant:
                return .1
            if n == 5 and self.case.nine and self.own_fifth != place.servant:
                return .1
            return .98
        def choose(editor, n, part, place, *args, **kw):
            if n == 5 and self.case.nine:
                self.case.assertEqual((part, place.servant), ("servant","阿拉什"))
                self.own_fifth = place.servant
                self.events.append("reserve.edit")
                return True
            self.case.assertEqual((n, part, place.servant), (1, "servant", self.loops[-1].team.servants[0]))
            self.own_first = place.servant
            self.case.assertEqual(editor.support_at, 2)
            self.case.assertTrue(self.loops[-1].team.edit_party)
            self.events.append("party.edit")
            return True
        for name, fn in (("_card", card), ("_choose", choose), ("_ces", lambda *a:False),
                         ("_arrange", lambda *a:False)):
            self.case.enterContext(patch.object(party.PartyEditor, name, fn))

    def read_cards(self):
        self.case.assertTrue(self.loops[-1]._rotation_verified)
        self.case.assertEqual(self.own_first, self.loops[-1].team.servants[0])
        if self.case.nine:
            self.case.assertEqual(self.own_fifth, self.loops[-1].team.servants[4])
        self.loops[-1].cards_read = True
        self.events.append("party.verified")

    def match(self, *args, **kwargs):
        target = self.loops[-1].team.support.servant
        if target == ("坂田金时" if self.case.cross and self.repeat else "美杜莎(Saber)"):
            self.hits.append(target)
            return 900, 400
        return None

    def play(self, *args, **kw):
        # Keep the real Worker, parsed teams, task callbacks, QuestLoop and all
        # campaign/rotation/safety/recovery wrappers. Only swap the display.
        try:
            params = inspect.signature(worker_native).bind(*args, **kw).arguments
            params.update(device=self, clock=self.clock)
            loop = quest.QuestLoop(**params)
            self.loops.append(loop)
            self.case.assertEqual(tuple(loop.team.apples), ("gold",))
            self.case.assertEqual(loop.team.times, 2 - self.events.count("drops.next"))
            self.case.assertFalse(loop.team.teapot or loop.team.stormpod)
            self.real = loop.templates
            loop.templates = self
            loop.classifier = self
            loop._class_tab = lambda *a: None
            loop._level_order = lambda frame: frame
            loop._read_cards = self.read_cards
            loop._teapot = loop._again_ap = lambda *a: None
            loop._stormpod = lambda *a: False
            if not self.frames:
                # No private images are needed in CI. Stub only the image
                # matcher, not the list traversal or the miss/rotation logic.
                loop._choose_support = campaign._private_method(loop, "_choose_support",
                    find_support=self.match,
                    row_levels=lambda *a, **k: {}, support_pictures=lambda *a: None, list_display=lambda *a: None)
                loop._support_wrong = lambda *a: (None, 2)
            self.events.append(loop.team.support.servant)
            result = loop.run()
            self.records.append((result.ended, result.runs, dict(result.apples)))
            return result
        except Exception:
            self.bad = traceback.format_exc()
            raise


worker_native = worker.run_quest


class Cycle(unittest.TestCase):
    extra_turn = False
    repeat_party = False
    repeat_refill = False

    @classmethod
    def setUpClass(cls):
        cls.frames = {}
        if FRAMES:
            reader = Classifier.load("CH")
            for name, label in (("go_med1", "support.list"), ("go_party_pre", "party"),
                                ("go_resumeap", "apple.list"), ("go_confirmap", "apple.confirm")):
                raw = np.fromfile(FRAMES / (name + ".png"), np.uint8)
                frame = to_design(cv.imdecode(raw, cv.IMREAD_COLOR))
                if reader.classify(frame)[0] != label:
                    raise AssertionError("wrong fixture: " + name)
                cls.frames[label] = frame

    def setUp(self):
        self.cross = self._testMethodName.startswith("test_cross")
        self.nine = self._testMethodName.startswith("test_nine")
        if self.cross or self.nine:
            # No Kintoki party photo is needed. Both sides use synthetic cards.
            self.frames = {}
        self.base = base = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for d in ("teams", "config", "runs", "captures", "Care"):
            (base/d).mkdir()
        files = ["演习金时.json", (campaign._expected().name if self.frames else "演习剑阶")+".json"]
        for file in files:
            team = json.loads((campaign.BASE/campaign.TEAM_FILE).read_text("utf-8-sig"))
            if file == files[0]:
                team["name"] = "演习金时"
                team["servants"][0] = "光之高扬斯卡娅"
                team["servants"][1] = team["support"]["servant"] = "坂田金时"
                team["plan"]["waves"][0]["turns"][0]["do"].pop(0)
            elif not self.frames:
                team["name"] = "演习剑阶"
            (base/"teams"/file).write_text(json.dumps(team), encoding="utf-8")
        self.enterContext(patch.object(entry, "program_dir", lambda: str(base)))
        self.enterContext(patch.object(settings, "SETTINGS", base/"Care"/"care-settings.json"))
        app = self.app = entry.App(str(base/"config"), (), captures_dir=str(base/"captures"),
            teams_dir=str(base/"teams"), runs_dir=str(base/"runs"), assets_dir=str(ROOT/"assets"), program_dir=str(base))
        self.addCleanup(app.close)
        self.assertFalse(app.store.snapshot()["devices"])
        app.store.put_device(dict(id=ID, status="connected", kind="demo", name="offline"))
        machine = worker.Worker(ID, None, app.store, on_finished=app._finished, on_ended=app._task_ended)
        app.workers[ID] = machine
        machine.device = SimpleNamespace(size=(1920, 1080), device=SimpleNamespace(close=lambda: None))
        self.payload = dict(id=ID, entries=[dict(team=f, here=True, times=2, apples=["gold"]) for f in files],
            shutdown=False, allowEdit=True, expectedAccount=app.accounts.active_id,
            expectedScope=app.call('era.rotation.context',dict(id=ID,expectedAccount=app.accounts.active_id))['scope'],
            expectedStamps={f: app.teams.stamp(f) for f in files})
        for attr in ("_fetch_growth", "_note_sortied", "_bond_calculated"):
            self.enterContext(patch.object(app, attr))
        self.enterContext(patch.object(app, "known_bond", return_value=[]))
        self.enterContext(patch.object(app, "cost_limit", return_value=(None, None)))
        self.enterContext(patch.object(app, "_portraits", return_value={}))
        self.enterContext(patch.object(app.atlas, "fetch", side_effect=AssertionError("network blocked")))
        if self.nine:
            for item in ("data/servant_info_CH.json", "atlas/support/CN/servants.json",
                         "atlas/userdata/CN/servants.json", "atlas/support/CN/figures/201300/ascension_1.webp"):
                target = base/"assets"/item
                target.parent.mkdir(exist_ok=True, parents=True)
                shutil.copyfile(ROOT/"assets"/item, target)
            self.roster(8)
            app.cost_limit.return_value = (140, "level")
            settings.update_settings({"expectedAccount":app.accounts.active_id, "post":{"nine":"replace"}}, app=app)
        if self.frames:
            catalog = campaign._catalog(ROOT)
            profile = SimpleNamespace(servants=[SimpleNamespace(svt_id=int(catalog[n][0]), storage=False, bond=4)
                                               for n in campaign.TEAM])
            self.enterContext(patch.object(campaign, "active_snapshot", return_value=profile))
        else:
            for attr, result in (("support_place", 2), ("figure_shown", .98), ("strip_shown", True)):
                self.enterContext(patch.object(party, attr, return_value=result))
            self.enterContext(patch.object(party, "strip_picture", side_effect=lambda x:x))

    def roster(self, bond):
        source = Path(self.app.accounts.sniffs_dir())/"toplogin-20250101-101010.parsed.json"
        source.parent.mkdir(parents=True, exist_ok=True)
        data = dict(servants=[dict(id=sid, svtId=sid, lv=70, np=3, limitCount=4, storage=False, status=0)
                              for sid in (1001400,201300)],
                    collection=[dict(svtId=1001400,friendshipRank=bond),dict(svtId=201300,friendshipRank=8)],
                    summary=dict(servants=2, salvaged=False))
        source.write_text(json.dumps(data), encoding="utf8")

    def battle(self, replay):
        # The battle reads a synthetic command frame and a fully charged hand.
        # Keep fight/decide/Actor.run, action order and the exact NP confirmation.
        f = quest.fight.__globals__
        cards = tuple(f["Card"](i, i%3+1, "quick") for i in range(1, 6))
        def read(frame, readers, on_cards=False):
            return f["TurnState"]((1, 1), replay.turn, (True,)*3, (100,)*3, (True,)*12, cards if on_cards else None)
        def nothing(*a, **kw):
            pass
        self.enterContext(patch.dict(f, read=read, set_options=nothing, _portraits=nothing,
            full_speed=nothing, _cards_landed=lambda *a: replay.screenshot(), _forms=nothing,
            owners=lambda frame, readers, lineup, arts, state, marks=None:state))
        cls = act.Actor
        original, wait = cls.run, cls._wait
        def run(actor, actions, alive=(True,)*3):
            replay.actions.append(list(actions))
            return original(actor, actions, alive)
        def waiting(actor, check, timeout, what):
            if what != "the order-change dialog":
                return wait(actor, check, timeout, what)
        def np_read(actor, alive):
            actor.np_seen = [100]*3
        for attr, fn in (("run", run), ("_wait", waiting), ("_np", np_read), ("_open_master", lambda *a:True),
                         ("_used", nothing), ("_target", nothing), ("_back_to_command", nothing),
                         ("_skill_done", nothing), ("_still_cooling", lambda *a:False)):
            self.enterContext(patch.object(cls, attr, fn))

    def execute(self, failure=None):
        replay = Replay(self, self.frames, failure)
        if failure == "prepare":
            original = self.app._formation
            def prepare(team):
                if replay.repeat:
                    replay.preparation_state = recovery.summary(self.app)["records"][0]["status"]
                    raise ApiError(400, "error.task.team", "offline")
                return original(team)
            self.enterContext(patch.object(self.app, "_formation", prepare))
        if failure in ("cancel-handoff", "revoke-nine"):
            machine = self.app.workers[ID]
            original = machine.on_ended
            def finish(app, record):
                if record["ended"] == rotation.NEXT and record["runs"]:
                    if failure == "cancel-handoff":
                        machine._era_rotation.stopped = True
                    else:
                        settings.update_settings({"expectedAccount":self.app.accounts.active_id,
                                                  "post":{"nine":"pause"}}, app=self.app)
                return original(record)
            self.enterContext(patch.object(machine,"on_ended",MethodType(finish,self.app)))
        if not self.frames:
            self.enterContext(patch.object(campaign.support,'selected_tab',
                                           side_effect=lambda *a:replay.loops[-1].support.cls))
        if failure == "repeat-mismatch":
            strips = party.strip_shown
            self.enterContext(patch.object(party, "strip_shown", side_effect=lambda *a:not replay.repeat and strips(*a)))
        native_event = worker.Worker._task_event
        def watch(machine, event, **fields):
            if event == "battle":
                replay.turns.append((fields["screen"],fields["wave"],fields["turn"]))
            return native_event(machine, event, **fields)
        self.enterContext(patch.object(worker.Worker, "_task_event", watch))
        self.enterContext(patch.object(worker, "run_quest", replay.play))
        self.enterContext(patch.object(quest, "equip_master", lambda *a, **k:None))
        replay.editor()
        self.battle(replay)
        self.app.call("era.rotation.start", self.payload)
        until = time.monotonic()+25
        while time.monotonic() < until:
            task = self.app.store.device(ID).get("task") or {}
            record = getattr(self.app.workers[ID], "_era_record", None)
            if (not self.app.call("era.rotation.status", {"id":ID})["active"]
                    and task.get("status") not in rotation.BUSY and not getattr(record,"handoff",False)):
                break
            time.sleep(.01)
        else:
            self.app.call("task.stop", {"id": ID})
            self.fail(str(replay.events))
        if not failure and task.get("ended") != "done" and not (FRAMES and self.extra_turn):
            self.fail(f"{replay.events}\n{task.get('error')} {replay.bad}")
        for file, stamp in self.payload["expectedStamps"].items():
            self.assertEqual(self.app.teams.stamp(file), stamp)
        return replay, task

    def record(self, runs, ended, retries=1, gold=1, previous=False):
        summary = recovery.summary(self.app)
        self.assertTrue(summary["ready"])
        self.assertEqual(len(summary["records"]), 1)
        row = summary["records"][0]
        target = self.payload["entries"][0 if self.cross and not previous else 1]["team"]
        self.assertEqual((row["device"], row["team"], row["mode"]), (ID, target, "rotation"))
        self.assertEqual((row["runs"], row["times"], row["remaining"]), (runs, 2, 2-runs))
        self.assertEqual(row["canResume"], False)
        self.assertEqual(row["ended"], ended)
        self.assertEqual(row["retries"], retries)
        self.assertEqual(row["apples"], {"gold":gold, "silver":0, "blue":0, "copper":0})
        self.assertFalse(self.app.call("era.rotation.status", {"id": ID})["active"])
        return row

    def test_cycle(self):
        replay, task = self.execute()
        self.assertEqual(replay.turns, [("battle.command", (1, 1), 1), ("battle.cards", (1, 1), 1)]*2)
        self.assertEqual((task["status"], task["runs"], task["team"]), ("done", 2, self.payload["entries"][1]["team"]))
        self.assertEqual(replay.records, [(rotation.NEXT, 0, {"gold":1}), ("done", 2, {})])
        self.assertGreaterEqual(replay.starts[1] - replay.starts[0], 10)
        self.assertEqual(len(replay.loops), 2)
        self.assertNotEqual(replay.loops[0].team.plan, replay.loops[1].team.plan)
        self.assertEqual(replay.loops[1].team.plan, campaign._expected().plan)
        finish = ["battle.swap.confirm", "battle.attack", "battle.np.1", "battle.np.2", "battle.np.3", "drops.next"]
        self.assertEqual(replay.events, [
            "坂田金时", "gold", "apple.confirm", "美杜莎(Saber)", "saber.match",
            "party.edit", "party.verified", "party.start", "party.start", *finish,
            "run.again.yes", "saber.match", *finish, "run.again.no"])
        self.assertEqual([pos for screen, pos in replay.inputs if screen == "run.again"],
                         [replay.layout.rect("run.again.yes").center, replay.layout.rect("run.again.no").center])
        commands, cards = replay.actions[:2]
        self.assertEqual(replay.actions, [commands, cards]*2)
        self.assertEqual([(s.servant, s.skill, s.target) for s in commands if isinstance(s, act.Skill)], [
            (2,2,None), (1,1,2), (1,2,None), (1,3,2), (3,1,2), (3,2,None), (3,3,2),
            (3,1,None), (3,2,2), (3,3,2)])
        self.assertEqual([s for s in commands if not isinstance(s, act.Skill)],
                         [act.MasterSkill(3), act.Swap(3, 1), act.MasterSkill(1), act.Attack()])
        self.assertEqual(cards, [act.NP(1), act.NP(2), act.NP(3), act.Cards(())])
        row = self.record(2, "done")
        self.assertEqual((row["oneTurn"], row["multiTurn"], row["unconfirmedTurns"]), (2, 0, 0))

    def test_repeat_asks_for_ap_and_preserves_gold_only(self):
        self.repeat_refill = True
        replay, task = self.execute()
        start = replay.events.index("run.again.yes")
        self.assertEqual(replay.events[start:start+6],
                         ["run.again.yes", "ap.short.recover", "gold", "apple.confirm", "saber.match", "battle.swap.confirm"])
        self.assertEqual(replay.records, [(rotation.NEXT, 0, {"gold":1}), ("done", 2, {"gold":1})])
        self.assertEqual(task["runs"], 2)
        self.record(2, "done", gold=2)

    def test_repeat_must_cancel_quartz_dialog(self):
        self.repeat_refill = True
        replay, task = self.execute("wrong-repeat-fruit")
        self.assertEqual((task["status"],task["ended"]), ("failed","apple.wrong"), replay.bad)
        start = replay.events.index("run.again.yes")
        self.assertEqual(replay.events[start:start+4], ["run.again.yes", "ap.short.recover", "gold", "apple.cancel"])
        self.assertNotIn("apple.confirm", replay.events[start:])
        self.assertNotIn("saber.match", replay.events[start:])
        self.record(1, "apple.wrong")

    def test_repeat_with_party_screen_must_verify_again(self):
        self.repeat_party = True
        replay, task = self.execute()
        start = replay.events.index("run.again.yes")
        self.assertEqual(replay.events[start:start+4],
                         ["run.again.yes", "saber.match", "party.verified", "party.start"])
        self.assertEqual(task["runs"], 2)
        self.record(2, "done")

    def test_new_candidate_without_verified_party_is_blocked(self):
        replay, task = self.execute("unverified")
        self.assertEqual((task["status"],task["ended"]), ("failed","battle.timeout"), replay.bad)
        self.assertFalse(replay.actions)
        self.assertEqual(replay.events[-1], "saber.match")
        self.assertFalse(any(s.startswith("battle.") for s,_ in replay.inputs))
        self.record(0, "battle.timeout", retries=0)

    def test_repeat_party_disagreement_revokes_previous_check(self):
        self.repeat_party = True
        replay, task = self.execute("repeat-mismatch")
        self.assertEqual((task["status"],task["ended"]), ("failed","party.stuck"), replay.bad)
        self.assertEqual(replay.events[-2:], ["run.again.yes", "saber.match"])
        self.assertEqual(replay.events.count("party.verified"), 1)
        self.assertEqual(replay.events.count("battle.attack"), 1)
        self.record(1, "party.stuck")

    def test_cross_team_reenters_before_picking_new_support(self):
        replay, task = self.execute()
        again = replay.events.index("run.again.yes")
        self.assertEqual(replay.events[again:again+8], [
            "run.again.yes","坂田金时","nav.back","last.quest","kintoki.match","party.edit","party.verified","party.start"])
        self.assertEqual(replay.hits, ["美杜莎(Saber)"]*2 + ["坂田金时"]*4)
        self.assertEqual(replay.own_first, "光之高扬斯卡娅")
        self.assertEqual(replay.records, [(rotation.NEXT,0,{"gold":1}), (rotation.NEXT,1,{}), ("done",1,{})])
        self.assertEqual(task["runs"], 1)
        self.assertEqual(self.record(2, "done")["oneTurn"], 2)

    def test_cross_team_missing_last_quest_does_not_select_or_start(self):
        replay, task = self.execute("missing-last")
        self.assertEqual((task["status"], task["ended"]), ("failed", "party.stuck"), replay.bad)
        self.assertEqual(replay.events[-1], "nav.back")
        self.assertEqual(replay.screen, "quest.list")
        self.assertNotIn("kintoki.match", replay.events)
        self.assertFalse(any(screen == "quest.list" for screen, _ in replay.inputs))
        self.assertEqual(replay.events.count("battle.attack"), 1)
        self.record(1, "party.stuck")

    def test_cross_async_preparation_failure_keeps_progress(self):
        self.repeat_refill = True
        replay, task = self.execute("prepare")
        self.assertEqual(replay.preparation_state, "running")
        self.assertEqual((task["status"],task["ended"]), ("failed","prepare"))
        self.assertEqual(replay.events.count("apple.confirm"), 2)
        row = self.record(1,"prepare",gold=2,previous=True)
        self.assertEqual((row["status"],row["oneTurn"]), ("failed",1))

    def test_cross_stopped_between_workers_does_not_resume(self):
        replay, task = self.execute("cancel-handoff")
        self.assertEqual((task["status"],task["ended"]), ("stopped","stopped"))
        self.assertNotIn("nav.back",replay.events)
        row = self.record(1,"stopped",previous=True)
        self.assertEqual((row["status"],row["oneTurn"]), ("stopped",1))

    def test_nine_relaunch_reuses_budget_and_gold_counts(self):
        replay, task = self.execute()
        self.assertEqual(replay.records, [(rotation.NEXT,0,{"gold":1}),(rotation.NEXT,1,{}),("done",1,{"gold":1})])
        self.assertEqual([q.team.times for q in replay.loops], [2,2,1])
        self.assertEqual(task["runs"],1)
        self.assertEqual(replay.own_fifth, "阿拉什")
        self.assertNotIn("run.again.yes",replay.events)
        start = replay.events.index("run.again.no")
        self.assertEqual(replay.events[start:start+9],["run.again.no","美杜莎(Saber)","last.quest",
                         "ap.short.recover","gold","apple.confirm","saber.match","reserve.edit","party.verified"])
        row = self.record(2,"done",gold=2)
        self.assertEqual((row["oneTurn"],row["unconfirmedTurns"]), (2,0))

    def test_nine_direct_list_replaces_after_drops_without_repeat_button(self):
        replay, task = self.execute("direct-list")
        self.assertEqual(replay.records, [(rotation.NEXT,0,{"gold":1}),(rotation.NEXT,1,{}),("done",1,{"gold":1})])
        self.assertEqual([q.team.times for q in replay.loops], [2,2,1])
        self.assertEqual(replay.own_fifth, "阿拉什")
        self.assertEqual(replay.events.count("reserve.edit"), 1)
        self.assertNotIn("run.again.yes",replay.events)
        self.assertEqual(replay.events.count("run.again.no"), 1)
        self.record(2,"done",gold=2)

    def test_nine_revoked_before_launch_reports_failed_without_replay(self):
        replay, task = self.execute("revoke-nine")
        self.assertEqual((task["status"],task["ended"]), ("failed","prepare"),replay.bad)
        self.assertEqual(replay.events[-1],"run.again.no")
        row = self.record(1,"prepare")
        self.assertEqual((row["status"],row["oneTurn"]), ("failed",1))

    def test_defeat_never_replays_input(self):
        replay, task = self.execute("battle.revive")
        self.assertEqual((task["status"],task["ended"]), ("failed","battle.timeout"), replay.bad)
        self.assertIn("禁止圣晶石、令咒续关",task["error"]["detail"])
        self.assertEqual(replay.events[-1], "party.start")
        self.assertFalse(any(s == "battle.revive" for s, _ in replay.inputs))
        self.assertFalse(replay.actions)
        row = self.record(0, "battle.timeout")
        self.assertEqual((row["oneTurn"], row["multiTurn"], row["unconfirmedTurns"]), (0,0,0))

    def test_extra_turn_uses_team_policy(self):
        self.extra_turn = True
        replay, task = self.execute()
        if FRAMES:
            # The dedicated Medusa plan must not replay its opening sequence.
            self.assertEqual(task["ended"], "battle.timeout", replay.bad)
            self.assertIn("首回合未击杀", task["error"]["detail"])
            self.assertEqual(replay.events[-1], "battle.np.3")
            self.record(0, "battle.timeout")
        else:
            # A generic plan permits another turn. The next quest has no
            # readable turn digit and must never be credited as one-turn.
            self.assertEqual(replay.events.count("battle.np.3"), 3)
            self.assertEqual([n for s, _, n in replay.turns if s == "battle.cards"], [1,2,None])
            row = self.record(2, "done")
            self.assertEqual((row["oneTurn"], row["multiTurn"], row["unconfirmedTurns"]), (0,1,1))

    def test_wrong_party_never_launches(self):
        if self.frames:
            self.enterContext(patch.object(party, "strip_shown", return_value=False))
        else:
            self.enterContext(patch.object(party, "figure_shown", return_value=.01))
        replay, task = self.execute("wrong-party")
        self.assertEqual((task["status"], task["ended"]), ("failed","party.stuck"), replay.bad)
        self.assertNotIn("party.start", replay.events)
        self.assertFalse(replay.actions)
        self.record(0, "party.stuck", retries=0)

    def test_unexpected_quartz_dialog_is_cancelled(self):
        replay, task = self.execute("wrong-fruit")
        self.assertEqual((task["status"], task["ended"]), ("failed", "apple.wrong"), replay.bad)
        self.assertIn("apple.cancel", replay.events)
        self.assertNotIn("apple.confirm", replay.events)
        self.assertNotIn("saber.match", replay.events)
        self.assertFalse(any(recovery.summary(self.app)["records"][0]["apples"].values()))

    def test_unsafe_inputs_blocked_before_worker(self):
        for value, reason in (({"apples":["gold","quartz"]}, "era.quartz"),
                              ({"revive":"quartz"}, "era.revive"),
                              ({"continueBattle":"command-spell"}, "era.revive"),
                              ({"onDefeat":{"spell":"revive"}}, "era.revive")):
            with self.subTest(reason=reason), self.assertRaises(ApiError) as rejected:
                entries = [dict(self.payload["entries"][0], **value), self.payload["entries"][1]]
                self.app.call("era.rotation.start", dict(self.payload, entries=entries))
            self.assertEqual(rejected.exception.key, reason)
        self.assertFalse(self.app.store.device(ID).get("task"))
        self.assertFalse(recovery.summary(self.app)["records"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixtures", type=Path)
    args, remaining = parser.parse_known_args()
    FRAMES = args.fixtures.resolve() if args.fixtures else None
    unittest.main(argv=[sys.argv[0], *remaining])
