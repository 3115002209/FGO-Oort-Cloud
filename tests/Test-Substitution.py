"""Offline CH nine-bond substitutions using isolated teams and a synthetic roster.

Run runtime/python.exe -I -S -B -X utf8 tests/Test-Substitution.py.
No native worker thread, player account, emulator, network or saved screenshot.
"""
from __future__ import annotations

from copy import deepcopy
from dataclasses import replace
import json
from pathlib import Path
import shutil
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


def offline(event, args):
    if event in {"socket.connect", "socket.bind", "subprocess.Popen", "os.system", "os.startfile"}:
        raise AssertionError("offline replay blocked " + event)


sys.addaudithook(offline)
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start

entry = Start.prepare()
from Campaign import campaign, rotation, substitution
from Campaign.repeat import Repeat
from care import integration, settings
from witchalice.flows.quest import QuestLoop, TaskError
from witchalice.waiting import Cancel, Cancelled, FakeClock
from witchalice_app.api_error import ApiError


ID = "offline:substitution"
OLD, OTHER = "徐福", "克里斯托弗·哥伦布"
TOP, NEXT = "终结之伊丽莎白", "阿拉什"


def dump(path, data):
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


class NoDevice:
    """Accept only a parsed in-memory team and the worker's structured log."""

    def __init__(self, app):
        self.app, self.started, self.events = app, [], []
        self._era_rotation = self._task_state = None

    def log(self, event, **args):
        self.events.append((event, args))

    def start(self, device, file, *, data, times, **options):
        if device != ID:
            raise AssertionError("unexpected device")
        team = replace(self.app._asked_team(file, data), times=times, apples=tuple(options["apples"]))
        self.started.append((file, team, times, options))
        self._task_state = dict(status="running", team=file, runs=0, times=times)
        self.app.store.update_device(device, task=self._task_state)


class Substitution(unittest.TestCase):
    def setUp(self):
        base = self.base = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        # Only the public CH tables and three ordinary figure templates are needed.
        for item in ("data/servant_info_CH.json", "atlas/support/CN/servants.json",
                     "atlas/userdata/CN/servants.json", "atlas/support/CN/figures/201300/ascension_1.webp",
                     "atlas/support/CN/figures/1102200/ascension_1.webp",
                     "atlas/support/CN/figures/700500/ascension_1.webp"):
            target = base/"assets"/item
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT/"assets"/item, target)
        self.files = ["演习甲.json", "演习乙.json"]
        self.originals = {}
        for i, file in enumerate(self.files):
            team = json.loads((campaign.BASE/campaign.TEAM_FILE).read_bytes())
            team["name"] = Path(file).stem
            if i == 0:
                team["servants"][0] = "光之高扬斯卡娅"
                team["servants"][1] = team["support"]["servant"] = "坂田金时"
            self.originals[file] = deepcopy(team)
            dump(base/"teams"/file, team)
        self.enterContext(patch.object(entry, "program_dir", return_value=str(base)))
        self.enterContext(patch.object(settings, "SETTINGS", base/"Care"/"care-settings.json"))
        app = self.app = entry.App(str(base/"config"), (), captures_dir=str(base/"captures"),
            teams_dir=str(base/"teams"), runs_dir=str(base/"runs"), assets_dir=str(ROOT/"assets"), program_dir=str(base))
        self.addCleanup(app.close)
        self.assertFalse(app.store.snapshot()["devices"])
        self.machine = NoDevice(app)
        self.started = self.machine.started
        app.workers[ID] = self.machine
        self.addCleanup(app.workers.clear)
        app.store.put_device(dict(id=ID, kind="demo", name="offline", status="connected"))
        self.enterContext(patch.object(app, "start_task", self.machine.start))
        self.enterContext(patch.object(app, "_login_profile", return_value=None))
        self.enterContext(patch.object(type(app.atlas), "_download_list", side_effect=AssertionError("download")))
        self.cost = self.enterContext(patch.object(app, "cost_limit", return_value=(140, "level")))
        self.bonds = {}
        self.enterContext(patch.object(app.roster, "snapshot", side_effect=lambda: {"servants": {"CH": self.bonds}}))
        roster = [(1001400, 8, 70), (402500, 8, 70), (1102200, 8, 85), (201300, 8, 80), (700500, 7, 100)]
        self.source = Path(app.accounts.sniffs_dir())/"toplogin-20250101-101010.parsed.json"
        dump(self.source, dict(
            servants=[dict(id=sid, svtId=sid, lv=lv, np=3, limitCount=4, storage=False, status=0)
                      for sid, _, lv in roster],
            collection=[dict(svtId=sid, friendshipRank=level) for sid, level, _ in roster],
            summary=dict(servants=len(roster), salvaged=False)))
        self.args = dict(id=ID, entries=[dict(team=f, times=5, here=True, apples=["gold"]) for f in self.files],
                         shutdown=False, allowEdit=True, expectedAccount=app.accounts.active_id,
                         expectedScope=rotation.context(app, ID)[2],
                         expectedStamps={f:app.teams.stamp(f) for f in self.files})
        self.policy("replace")

    def policy(self, action):
        settings.update_settings({"expectedAccount":self.args["expectedAccount"], "post":{"nine":action}}, app=self.app)

    def mark(self, name=OLD, level=9):
        self.bonds[name] = dict(bondLevel=level, bondCap=10, bondMax=False, bondFrom="results")

    def start(self, **updates):
        status = rotation.dispatch(self.app, "era.rotation.start", dict(self.args, **updates))
        self.r = self.machine._era_rotation
        return status

    def original(self):
        self.r.check_files()
        for file, team in self.originals.items():
            self.assertEqual(self.app.teams.read(file), team)
            self.assertEqual(self.app.teams.stamp(file), self.args["expectedStamps"][file])

    def loop(self, places=(5,), runs=1, screens=(), blocked=()):
        """Feed the real care hook a settled bond reading with a scripted return page."""
        q = object.__new__(QuestLoop)
        q.team = self.started[-1][1]
        q.log = self.machine.log
        q._care_bond, q._care_history = True, settings._scope(self.app)
        q._care_post = settings.status(self.app)["post"]
        catalog = integration._catalog(self.base)
        q._care_stars = {p:catalog[q._name(p)][1] for p in q._own_places()}
        q._care_ids = {p:int(catalog[q._name(p)][0]) for p in q._own_places()}
        q._care_reasons, q._care_replacements, q._care_latest, q._care_latest_ids = {}, {}, {}, {}
        q.max_seen = set()
        q._care_lantern_caps, q._care_lantern_next, q._care_lantern_pending = {}, {}, {}
        q.to_feed, q.to_swap, q.bond_full = set(), {}, []
        q.lanterns = [0]*6
        q._era_nine = set()
        q.ended_early = q.leave = False
        q.result = SimpleNamespace(runs=runs)
        q.cancel, q.clock = Cancel(), FakeClock()
        for pos in places:
            self.mark(q._name(pos))
            integration._consider(q, pos, dict(level=9, cap=10, max=False))
        sequence = iter(screens)
        q.device = SimpleNamespace(screenshot=Mock(side_effect=lambda:next(sequence,"quest.list")))
        q.classifier = SimpleNamespace(classify=lambda value:(value,1.0))
        q.templates = SimpleNamespace(present=lambda frame, name: name not in blocked if name=="quest.last" else name in blocked)
        q._leave = self.leave = Mock()
        q._rotation_verified = True
        Repeat(self.r, q)
        return q

    def settle(self, runs=1, **kwargs):
        q = self.loop(runs=runs, **kwargs)
        self.assertEqual(q._handle("run.again", None, False, False), rotation.NEXT)
        self.leave.assert_called_once_with("run.again.no", "run.again")
        self.assertIsNone(self.r.repeat_file)
        self.assertFalse(q._rotation_verified)
        self.assertGreaterEqual(q.device.screenshot.call_count, 2)
        self.assertIsNotNone(self.r.pending_nine)
        return q

    def ended(self, runs=1):
        record = dict(device=ID, team=self.r.candidate.file, status="done", ended=rotation.NEXT, runs=runs)
        self.app.store.update_device(ID, task=record)
        self.app._task_ended(record)
        return self.app.store.device(ID)["task"]

    def synchronized(self, names):
        self.assertEqual(set(self.r.reserve_data), set(self.files))
        self.assertEqual(len(self.r.status()["replacements"]), 2)
        for file, data in self.r.reserve_data.items():
            base = self.originals[file]
            self.assertTrue(data.edit)
            self.assertEqual(data["servants"][4:], names)
            self.assertEqual(data["servants"][:4], base["servants"][:4])
            for field in ("support","plan","ces","quest","master","run"):
                self.assertEqual(data[field], base[field])
        self.original()

    def test_mixed_fixed_turn_counts_rotate_with_updated_bench(self):
        file = self.files[1]
        entry = self.originals[file]
        entry["plan"]["waves"][0]["turns"].append({"do":[{"skill":[2,1]}],"chain":[2]})
        dump(self.base/"teams"/file, entry)
        self.app.reload_teams()
        self.args["expectedStamps"][file] = self.app.teams.stamp(file)
        self.start()
        self.settle(places=(5,))
        self.ended()
        self.synchronized([TOP, OTHER])
        self.ended(runs=0)
        selected, team, left, options = self.started[-1]
        self.assertEqual((selected, len(team.plan.waves[0]), team.servants[4]), (file, 2, TOP))
        self.assertEqual((left,options["apples"]), (4,["gold"]))
        self.settle(places=(6,))
        self.ended()
        self.synchronized([TOP,NEXT])
        self.assertEqual(self.started[-1][2],3)

    def test_known_nine_before_first_launch(self):
        self.mark()
        status = self.start()
        self.assertEqual(len(status["replacements"]), 2)
        self.synchronized([TOP, OTHER])
        file, team, times, opts = self.started[0]
        self.assertEqual((file, team.servants[4], team.edit_party, times), (self.files[0], TOP, True, 5))
        self.assertEqual((opts["apples"], opts["queued"], opts["again"]), (["gold"],False,False))
        self.ended(runs=0)  # a later support miss must launch the other edited draft
        self.assertEqual(self.started[-1][1].servants[4], TOP)
        self.assertEqual(self.started[-1][0], self.files[1])

    def test_verified_banner_to_two_drafts_and_next_launch(self):
        # A single path from two frames through the native event, release of
        # the last-quest screen and selection in both original rosters.
        from witchalice.vision.readers import Readers
        from care import bondbanner
        import numpy as np
        self.start()
        q = self.loop(places=())
        q._care_progress = {5:(8, 1500)}
        q.readers = Readers.load("CH")
        img = np.zeros((1080, 1920, 3), dtype=np.uint8)
        spec = q.readers.spec["results"]["columns"]
        grid = spec["gems"]["grid"]
        x0 = spec["first"] + 3*spec["pitch"] + grid["dx"]
        for i in range(10):
            x, y = round(x0 + (i % 5)*grid["pitch"]), grid["rows"][i//5]
            img[y-7:y+8, x-7:x+8] = 210 if i < 9 else 70
        total = bondbanner._growth()[q._care_ids[5]]
        def record(machine, event, **fields):
            if event == "bond":
                self.assertEqual(fields["next"][3], total - 4500)
                self.mark(q._name(5), fields["levels"][3]["level"])
        self.enterContext(patch.object(NoDevice, "log", record))
        q.log = self.machine.log
        prior = q.templates.present
        q.templates.present = lambda f, k: k == "bond.banner" if isinstance(f, np.ndarray) else prior(f,k)
        with patch.object(q.device, "screenshot", return_value=img.copy()), \
                patch.object(q.readers, "_number", return_value=total - 4500) as number, \
                patch.object(q.readers, "bond_max", return_value=[False]*5):
            q._note_max(img)
            self.assertEqual(number.call_count, 2)
        self.assertNotIn(OLD, self.bonds)
        self.assertEqual(q._handle("run.again", None, False, False), rotation.NEXT)
        self.leave.assert_called_once_with("run.again.no", "run.again")
        self.assertEqual(self.ended()["status"], "running")
        self.synchronized([TOP, OTHER])
        self.assertEqual(self.started[-1][2], 4)

    def test_parsed_only_nine_before_first_launch(self):
        self.assertEqual(self.bonds, {})
        parsed = json.loads(self.source.read_bytes())
        parsed["collection"][0]["friendshipRank"] = 9
        dump(self.source, parsed)
        self.start()
        self.synchronized([TOP, OTHER])
        self.assertEqual(self.started[0][1].servants[4], TOP)

    def test_native_settlement_advances_same_candidate_only_after_two_stable_reads(self):
        self.start()
        self.assertFalse(self.r.reserve_data)
        self.r.phase, self.r.misses, self.r.rewind = "sweep", 1, True
        self.r.searched.append("fixture")
        self.r.readouts["old"] = self.r.last_sweep["old"] = {}
        q = self.settle(runs=2, screens=["loading","quest.list","unknown","quest.list","quest.list"])
        self.assertEqual(q.device.screenshot.call_count, 5)
        self.assertEqual(len(self.started), 1)
        self.assertFalse(self.r.reserve_data)
        task = self.ended(2)
        self.assertEqual(task["status"], "running", task.get("error"))
        self.assertEqual((self.r.runs, self.r.index, self.r.cycle), (2, 0, 2))
        self.assertEqual((self.r.phase, self.r.misses, self.r.rewind), ("page",0,False))
        self.assertFalse(self.r.searched or self.r.readouts or self.r.last_sweep)
        self.synchronized([TOP, OTHER])
        file, team, times, opts = self.started[-1]
        self.assertEqual((file,team.servants[4],times), (self.files[0], TOP, 3))
        self.assertTrue(opts["again"] and opts["queued"] and opts["here"])
        self.assertEqual(opts["apples"], ["gold"])
        self.assertFalse(opts["teapot"] or opts["stormpod"] or opts["leftoverAp"])

    def test_two_consecutive_substitutions_use_original_stamps(self):
        self.mark()
        self.start()
        self.synchronized([TOP, OTHER])
        self.settle(places=(6,))
        self.assertEqual(self.ended()["status"], "running")
        self.synchronized([TOP, NEXT])
        self.assertEqual(self.started[-1][2], 4)

    def test_both_reserves_replaced_together(self):
        self.start()
        self.settle(places=(5,6))
        self.assertEqual(self.ended()["status"], "running")
        self.synchronized([TOP, NEXT])
        self.assertEqual(self.started[-1][2], 4)

    def test_low_rarity_fifteen_still_replaced_under_nine_rule(self):
        self.mark()
        settings._scope(self.app).remember({1001400})
        self.start()
        self.synchronized([TOP, OTHER])

    def test_active_account_roster_preview_and_selected_nine_through_dispatch(self):
        account = self.args["expectedAccount"]
        mine = self.app.call("era.care.roster", {"expectedAccount":account})
        owned = {row["id"]:row for row in mine["rows"]}
        self.assertEqual(owned[1001400]["name"], OLD)
        self.assertEqual(owned[1001400]["level"], 8)
        self.assertEqual(set(owned[1001400]), {"id","name","rarity","level","cap","className"})
        with self.assertRaises(ApiError):
            self.app.call("era.care.roster", {"expectedAccount":"other"})
        token = settings.status(self.app)["careRevision"]
        policy = self.app.call("era.care", dict(expectedAccount=account, expectedRevision=token,
            lanterns=True, lanternRules=dict(mode="selected",targets={"1001400":13}), at15Exempt=[2,5]))
        self.assertEqual(policy["at15Exempt"], [2,5])
        self.assertEqual(policy["lanternRules"]["targets"], {"1001400":13})
        preview = dict(post=policy["post"], event="bond", place=5, servantId=1001400,
                       rarity=3, level=9, expectedAccount=account)
        self.assertEqual(self.app.call("era.care.preview", preview)["action"], "continue")
        for level, decision in ((12,"lantern"), (13,"replace"), (15,"allow")):
            self.assertEqual(self.app.call("era.care.preview",
                                            dict(preview,level=level,capped=True))["action"], decision)
        with self.assertRaises(ApiError):
            self.app.call("era.care.preview", dict(preview,expectedAccount="other"))
        self.mark()
        self.start()
        self.assertFalse(self.r.reserve_data)
        self.original()

    def test_multi_team_fifteen_exemption_is_a_position_not_a_servant(self):
        self.vacancies([OLD,OTHER], [OTHER,OLD])
        settings._scope(self.app).remember({1001400})
        settings.update_settings(dict(at15Exempt=[1,5]),app=self.app)
        self.start()
        self.assertNotIn(self.files[0], self.r.reserve_data)
        self.assertEqual(self.r.reserve_data[self.files[1]]["servants"][4:], [OTHER,TOP])
        self.original()

    def test_multi_team_exemptions_never_skip_a_nine(self):
        self.mark()
        settings.update_settings(dict(at15Exempt=[1,2,3,4,5,6]),app=self.app)
        self.start()
        self.synchronized([TOP, OTHER])

    def test_selected_low_star_returns_to_replacement_at_personal_target(self):
        self.mark(level=12)
        settings.update_settings(dict(lanterns=True,lanternRules=dict(mode="selected",
                                 targets={"1001400":12})),app=self.app)
        self.bonds[OLD].update(bondCap=12,bondMax=True)
        self.start()
        self.synchronized([TOP, OTHER])

    def test_single_needs_edit_consent_and_uses_no_second_team(self):
        self.mark()
        file = self.files[0]
        args = dict(single=True, entries=self.args["entries"][:1],
                    expectedStamps={file:self.args["expectedStamps"][file]})
        for changes in ({"allowEdit":False}, {"single":False}, {"single":1}):
            with self.assertRaises(ApiError):
                self.start(**{**args,**changes})
        self.assertFalse(self.started)
        status = self.start(**args)
        self.assertTrue(status["single"])
        self.assertEqual(status["total"], 1)
        self.assertEqual(self.started[0][1].servants[4], TOP)
        self.assertEqual(list(self.r.reserve_data), [file])
        self.original()

    def vacancies(self, *tails):
        for file, tail in zip(self.files, tails):
            self.originals[file]["servants"][4:] = tail
            dump(self.base/"teams"/file, self.originals[file])
        self.app.reload_teams()
        self.args["expectedStamps"] = {f:self.app.teams.stamp(f) for f in self.files}

    def test_single_truncated_roster_uses_actual_ce_cost_and_preserves_budget_after_next_nine(self):
        self.vacancies([])
        file = self.files[0]
        args = dict(single=True, entries=self.args["entries"][:1],
                    expectedStamps={file:self.args["expectedStamps"][file]})
        with self.assertRaises(ApiError):
            self.start(**args, allowEdit=False)
        self.assertFalse(self.started)
        status = self.start(**args)
        self.assertEqual(status["replacements"][0]["cost"], 111)
        self.assertEqual(self.started[0][1].servants[4:], (TOP, NEXT))
        self.assertEqual(self.r.reserve_data[file]["ces"], self.originals[file]["ces"])
        self.settle(places=(5,), runs=2)
        self.assertEqual(self.ended(2)["status"], "running")
        self.assertEqual(self.started[-1][1].servants[4:], ("斯巴达克斯", NEXT))
        self.assertEqual(self.started[-1][2], 3)
        self.original()

    def test_double_null_uses_cheaper_combination_and_cannot_commit_partial_party(self):
        self.vacancies([None, None])
        self.cost.return_value = (101, "level")
        with self.assertRaises(ApiError):
            self.start()
        self.assertFalse(self.started)
        self.cost.return_value = (110, "level")
        status = self.start()
        self.assertEqual(status["replacements"][0]["cost"], 102)
        self.assertEqual(self.started[0][1].servants[4:], (NEXT,"斯巴达克斯"))
        self.assertNotIn(self.files[1], self.r.reserve_data)
        self.original()

    def test_different_vacancies_only_fill_missing_slots_in_each_party(self):
        self.vacancies([None, OTHER], [OLD, None])
        status = self.start()
        self.assertEqual([row["cost"] for row in status["replacements"]], [115, 115])
        for file, pair in zip(self.files, ([TOP, OTHER], [OLD, TOP])):
            self.assertEqual(self.r.reserve_data[file]["servants"][4:], pair)
            self.assertEqual(self.r.reserve_data[file]["ces"], self.originals[file]["ces"])
        self.original()

    def test_five_star_switch_cannot_enable_disabled_low_star_rule(self):
        self.mark()
        settings.update_settings({"post":{"nine":"pause", "at15":"replace"}}, app=self.app)
        with self.assertRaises(ApiError):
            self.start()
        self.assertFalse(self.started)

    def test_original_budget_is_final_even_on_nine(self):
        self.start()
        q = self.loop(runs=5)
        with self.assertRaises(TaskError) as exc:
            q._handle("run.again", None, False, False)
        self.assertEqual(exc.exception.code, "bond.care")
        self.leave.assert_called_once_with("run.again.no", "run.again")
        q.device.screenshot.assert_not_called()
        self.assertIsNone(self.r.pending_nine)
        self.assertFalse(self.r.reserve_data)

    def test_authorization_policy_and_account(self):
        self.mark()
        for field, val in (("allowEdit",False), ("allowEdit",1), ("expectedAccount","other"),
                           ("expectedStamps",{})):
            with self.subTest(field=field), self.assertRaises(ApiError):
                self.start(**{field:val})
        self.assertFalse(self.started)
        self.start()
        self.r.allow_edit = False
        self.assertFalse(substitution.enabled(self.r))
        self.r.allow_edit = True
        for action in ("pause", "suggest"):
            self.policy(action)
            self.assertFalse(substitution.enabled(self.r))
        self.policy("replace")
        self.r.account = "other"
        self.assertFalse(substitution.enabled(self.r))

    def test_insufficient_cost_or_missing_templates_cannot_commit_half_a_rotation(self):
        self.mark()
        self.cost.return_value = (1, "ap")
        with self.assertRaises(ApiError):
            self.start()
        self.assertFalse(self.started)
        self.assertIsNone(self.machine._era_rotation)
        self.cost.return_value = (140, "level")
        with patch.object(campaign, "_figures", return_value=()):
            with self.assertRaises(ApiError):
                self.start()
        self.assertFalse(self.started)

    def test_second_team_cost_failure_rolls_back_all_drafts(self):
        self.start()
        self.settle()
        # The first candidate passes both budget checks. The other loses
        # permission to spend even a single COST point before admission.
        self.cost.side_effect = [(140, "level"), (140, "level"), (0, "ap")]
        self.assertEqual(self.ended()["status"], "failed")
        self.assertEqual(self.cost.call_count, 3)
        self.assertFalse(self.r.reserve_data or self.r.reserve_updates)
        self.assertEqual(len(self.started), 1)
        self.original()

    def test_cancellation_during_second_stable_read(self):
        self.start()
        q = self.loop()
        def read():
            if q.device.screenshot.call_count == 2:
                q.cancel.set()
            return "quest.list"
        q.device.screenshot.side_effect = read
        with self.assertRaises(Cancelled):
            substitution.after_results(q)
        self.assertIsNone(self.r.pending_nine)
        self.assertEqual(len(self.started), 1)

    def test_policy_revoked_during_second_stable_read(self):
        self.start()
        q = self.loop()
        def read():
            if q.device.screenshot.call_count == 2:
                self.policy("pause")
            return "quest.list"
        q.device.screenshot.side_effect = read
        self.assertFalse(substitution.after_results(q))
        self.assertIsNone(self.r.pending_nine)
        self.assertEqual(len(self.started), 1)

    def test_reject_frontline_unfinished_bonds_and_completed_budget(self):
        self.start()
        for changes in (dict(bond_full=[1], _era_nine={1}), dict(bond_full=[4], _era_nine={4}),
                        dict(bond_full=[5,6]), dict(to_feed={1}), dict(to_swap={5:object()}),
                        dict(ended_early=True), dict(result=SimpleNamespace(runs=0)),
                        dict(result=SimpleNamespace(runs=5))):
            q = self.loop()
            vars(q).update(changes)
            self.assertFalse(substitution.after_results(q), changes.keys())
            q.device.screenshot.assert_not_called()
        self.r.runs = 3
        self.assertFalse(substitution.after_results(self.loop(runs=2)))
        self.r.runs = 0
        self.r.options["leftoverAp"] = True
        self.assertFalse(substitution.after_results(self.loop()))
        self.r.options["leftoverAp"] = False
        self.r.repeat_file = self.files[0]
        self.assertFalse(substitution.after_results(self.loop()))
        self.assertIsNone(self.r.pending_nine)
        self.assertEqual(len(self.started), 1)

    def test_pillar_black_transition_requires_two_stable_list_frames(self):
        self.start()
        q = self.settle(screens=["unknown"]*43+["quest.list","loading","quest.list","quest.list"])
        self.assertEqual(q.device.screenshot.call_count, 47)
        self.assertEqual(len(self.started), 1)

    def test_direct_map_without_this_runs_drop_or_last_quest_is_not_consent(self):
        self.start()
        for counted, blocked in ((None,()), (0,()), (2,()), (1,("quest.last",)),
                                 (1,("connecting",)), (1,("dialog.mark",))):
            with self.subTest(counted=counted, blocked=blocked):
                q = self.loop(blocked=blocked)
                q._care_drop_run = counted
                with self.assertRaises(TaskError) as exc:
                    q._handle("quest.list", None, True, False)
                self.assertEqual(exc.exception.code, "bond.care")
                self.leave.assert_not_called()
                self.assertIsNone(self.r.pending_nine)
        self.assertEqual(len(self.started), 1)

    def test_cancelled_or_ambiguous_screen_no_relaunch(self):
        self.start()
        q = self.loop()
        q.cancel.set()
        with self.assertRaises(Cancelled):
            substitution.after_results(q)
        for screens, blocked in ((["battle.command"],()), (["party"],()), (["support.list"],()),
                                 (["unknown"]*81,()), ([],("quest.last",)), ([],("dialog.mark",)),
                                 ([],("connecting",))):
            q = self.loop(screens=screens, blocked=blocked)
            with self.assertRaises(TaskError) as exc:
                q._handle("run.again", None, False, False)
            self.assertEqual(exc.exception.code, "bond.care")
            self.assertIsNone(self.r.pending_nine)
        self.assertEqual(len(self.started), 1)

    def test_stop_after_settlement_cannot_start_another_task(self):
        self.start()
        self.settle()
        self.r.stopped = True
        self.assertEqual(self.ended()["status"], "stopped")
        self.assertEqual(len(self.started), 1)
        self.assertFalse(self.r.reserve_data)

    def test_revoked_policy_at_callback(self):
        self.start()
        self.settle()
        self.policy("pause")
        self.assertEqual(self.ended()["status"], "failed")
        self.assertEqual(len(self.started), 1)
        self.assertFalse(self.r.reserve_data)

    def test_changed_saved_file_at_callback(self):
        self.start()
        self.settle()
        path = self.base/"teams"/self.files[1]
        changed = deepcopy(self.originals[self.files[1]])
        changed["run"]["times"] = 37
        dump(path, changed)
        self.assertEqual(self.ended()["status"], "failed")
        self.assertFalse(self.r.reserve_data)
        self.assertEqual(len(self.started), 1)
        self.assertEqual(json.loads(path.read_bytes()), changed)

    def test_changed_run_count_at_callback(self):
        self.start()
        self.settle()
        self.assertEqual(self.ended(2)["status"], "failed")
        self.assertEqual(len(self.started), 1)
        self.assertFalse(self.r.reserve_data)


if __name__ == "__main__":
    unittest.main()
