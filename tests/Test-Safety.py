"""Exercise native dispatch and failure screens with a tap-free test double."""
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import Start
sys.path.insert(0, str(Path(__file__).resolve().parent))
from Preview import _team, preview


def mayall(*turns, quest=4000818, **sim):
    default = {"do":[{"skill":[2,1]}],"np":[1]}
    return dict(_team(), quest=dict(war=407,id=quest,name="Raid",ap=40),
                sim=sim, plan={"waves":[{"turns":list(turns or (default,))}]})


class Safety(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ctx = preview()
        _, cls.app, cls.base = cls.ctx.__enter__()
        from Campaign import safety
        cls.guard = safety

    @classmethod
    def tearDownClass(cls):
        cls.ctx.__exit__(None, None, None)

    def progress(self, cut, **override):
        cleared = list(range(4000751, 4000751 + cut)) if type(cut) is int else []
        return { "accountId":self.app.accounts.active_id, "dump":{"server":"CH"},
                 "pillarProgress":{"cut":cut, "cleared":cleared}, **override }

    def test_pillar_preflight_matches_simulator_evidence(self):
        from witchalice.files.team import parse
        team = parse(mayall(pillarN=3))
        with patch.object(self.app, "get_userdata") as read:
            for bad in (self.progress(3,parsedOnly=True), self.progress(3,accountId="switched"),
                        self.progress(3,dump={"server":"JP"}), self.progress(3,dump=None),
                        self.progress(3,pillarProgress={"cut":3}),
                        self.progress(3,pillarProgress={"cut":3,"cleared":[4000751,4000751,4000752]}),
                        self.progress(3,pillarProgress={"cut":3,"cleared":[4000751,4000752,4000818]}),
                        self.progress(3,pillarProgress={"cut":3,"cleared":[4000751,4000752]})):
                read.return_value = bad
                with self.assertRaises(self.guard.ApiError) as issue:
                    self.guard.check_pillar_group([team],app=self.app)
                self.assertIn("未确认",issue.exception.detail)
            read.return_value = self.progress(7,pillarProgress={"cut":7,"cleared":list(range(4000751,4000759))})
            self.guard.check_pillar_group([parse(mayall(pillarN=7))],app=self.app)

    def test_pillar_damage_and_opening_are_checked_before_launch(self):
        from witchalice.files.team import parse
        with patch.object(self.app, "get_userdata",return_value=self.progress(2)) as read:
            for data in (mayall(pillarN=3), mayall({"np":[1]},pillarN=3),
                         mayall({"np":[1]},pillarN=0,pillarWeakenN=3,pillarCutOnly=True),
                         mayall(quest=4000757,pillarN=3), mayall(quest=4000804,pillarWeakenN=3),
                         mayall(quest=4000758), mayall(quest=4000848)):
                with self.subTest(data=data), self.assertRaises(self.guard.ApiError) as issue:
                    self.guard.check_pillar_group([parse(mayall(pillarN=2)),parse(data)],app=self.app)
                self.assertIn("当前个人决断为 2 档",issue.exception.detail)
                read.assert_called_once_with(refresh=False)
                read.reset_mock()
            self.guard.check_pillar_group([parse(_team()),parse(mayall({"np":[1]}))],app=self.app)
            read.assert_not_called()

    def test_no_device(self):
        self.assertEqual(self.app.store.snapshot()["devices"], [])
        team = _team()
        team["run"]["apples"] = ["gold", "silver", "blue", "copper"]
        self.assertEqual(self.app.call("era.plan.check", {"data": team}), {"valid": True, "server": "CH"})

    def test_advisory_plan_inspection_preserves_executable_format_and_resource_guards(self):
        data = dict(mayall(), eraSimulationFailed=True, eraReviewRequired=True,
                    eraSortieWarnings=["按低乱数伤害不足", "按低乱数伤害不足"])
        with patch.object(self.app, "_worker", side_effect=AssertionError("device")):
            result = self.app.call("era.plan.check", dict(data=data,allowWarnings=True))
            self.assertTrue(result["valid"])
            self.assertEqual(result["server"], "CH")
            self.assertEqual(len(result["warnings"]), 4)
            self.assertIn("按低乱数伤害不足", result["warnings"])
            self.assertTrue(any("宝具" in w for w in result["warnings"]))
            for bad in (dict(data,plan="not a plan"), dict(data,eraTrial=True),
                        dict(data,eraSortieWarnings=[""]),dict(data,eraSortieWarnings="x"),
                        dict(data,eraSimulationFailed="no"),dict(data,eraReviewRequired=1),
                        dict(data,run={"apples":["quartz"]}),dict(data,revive="seal")):
                with self.subTest(bad=bad), self.assertRaises(self.guard.ApiError):
                    self.app.call("era.plan.check",dict(data=bad,allowWarnings=True))
            self.assertFalse(self.app.call("era.plan.check",dict(data=_team(),allowWarnings=True))["warnings"])
            with self.assertRaises(self.guard.ApiError):
                self.app.call("era.plan.check",dict(data=data,allowWarnings=1))

    def test_one_use_confirmation_reaches_real_task_worker_and_never_changes_saved_flags(self):
        from contextlib import ExitStack
        import threading
        data = dict(mayall(), eraSimulationFailed=True, eraReviewRequired=True, eraSortieWarnings=["预计伤害不足"])
        file = self.app.create_team(data,"one explicit trial")["file"]
        before = (self.base/"teams"/file).read_bytes()
        req = dict(id="trial", team=file, here=True, times=1, apples=[], teapot=False, stormpod=False,
                   leftoverAp=False, shutdown=False)
        worker, pending = Mock(), []
        with ExitStack() as patches:
            for name, result in [("_known",{"status":"connected"}), ("_idle",None), ("_worker",worker),
                                 ("_fetch_growth",None), ("_portraits",[]), ("_use_codes",False),
                                 ("_note_sortied",None)]:
                patches.enter_context(patch.object(self.app,name,return_value=result))
            update = patches.enter_context(patch.object(self.app.store,"update_device"))
            patches.enter_context(patch.object(self.app.teams,"pick",return_value=None))
            patches.enter_context(patch.object(threading.Thread,"start",lambda thread:pending.append(thread)))
            patches.enter_context(patch.object(self.app.atlas,"fetch",side_effect=AssertionError("network")))
            notes = self.app.call("era.sortie.check",req)["warnings"]
            self.assertEqual(len(notes),4)
            approval = dict(request=req, warnings=notes, expectedAccount=self.app.accounts.active_id)
            self.assertFalse(pending or update.called or worker.send.called)
            self.app.call("era.sortie.try",approval)
            self.assertEqual([t.name for t in pending],["prepare-task-trial"])
            pending[0].run()
            worker.send.assert_called_once()
            self.assertEqual(worker.send.call_args.args, ("start",))
            load = worker.send.call_args.kwargs
            self.assertEqual(load["file"],file)
            self.assertTrue(load["team"].extra["eraSimulationFailed"])
            self.assertTrue(load["team"].extra["eraReviewRequired"])
            self.assertEqual(load["team"].times,1)
            self.assertFalse(load["team"].apples)
            self.assertEqual(before,(self.base/"teams"/file).read_bytes())
            with self.assertRaises(self.guard.ApiError):
                self.app.call("era.sortie.try",approval)
            with self.assertRaises(self.guard.ApiError):
                self.app.call("task.start",req)
            with self.assertRaises(self.guard.ApiError):
                self.app.start_queue(req["id"],[dict(team=file)])
            self.assertEqual(len(pending),1)

    def test_try_needs_the_same_device_account_request_team_and_nonempty_warning_list(self):
        file = self.app.create_team(_team(),"no warning")["file"]
        plain = dict(id="offline",team=file,times=1)
        req = dict(plain,data=dict(_team(),eraSortieWarnings=["请核对助战"]))
        account = self.app.accounts.active_id
        self.assertEqual(self.app.call("era.sortie.check",plain),dict(warnings=[]))
        attempt = dict(request=req,warnings=["请核对助战"],expectedAccount=account)
        with patch.object(self.app,"_known",side_effect=AssertionError("device")):
            with self.assertRaises(self.guard.ApiError):
                self.app.call("era.sortie.try",attempt)
            for change in (dict(warnings=[]),dict(expectedAccount="someone"),dict(warnings=["别的提示"]),
                           dict(request=dict(req,id="elsewhere")),dict(request=dict(req,times=2)),
                           dict(request=dict(req,apples=["gold"])),dict(request=dict(req,data=_team())),
                           dict(request=dict(req,queued=True)),dict(request=dict(req,again=True)),
                           dict(request=dict(req,apples=["quartz"])),dict(request=dict(req,revive="seals"))):
                self.assertEqual(self.app.call("era.sortie.check",req)["warnings"],attempt["warnings"])
                with self.subTest(change=change),self.assertRaises(self.guard.ApiError):
                    self.app.call("era.sortie.try",dict(attempt,**change))
            self.app.call("era.sortie.check",req)
            with self.assertRaises(self.guard.ApiError):
                self.app.call("task.start",req)
            with self.assertRaises(self.guard.ApiError):
                self.app.start_queue("offline",[dict(team=file,data=req["data"])])
            from Campaign import rotation
            with patch.object(rotation,"context",return_value=("owner","CH","changed-import")), \
                 self.assertRaises(self.guard.ApiError):
                self.app.call("era.sortie.try",attempt)

    def test_decision_warning_is_revalidated_when_native_launch_parses_the_team(self):
        file = self.app.create_team(mayall(pillarN=4),"verify cut")["file"]
        request = dict(id="offline",team=file,times=1)
        with patch.object(self.app,"_known",return_value={"status":"connected"}), patch.object(self.app,"_idle"), \
             patch.object(self.app,"_resources_for",side_effect=LookupError("native resource boundary")), \
             patch.object(self.app,"get_userdata",return_value=self.progress(2)) as read:
            notes = self.app.call("era.sortie.check",request)["warnings"]
            self.assertIn("当前个人决断为 2 档",notes[0])
            attempt = dict(request=request,warnings=notes,expectedAccount=self.app.accounts.active_id)
            read.return_value=self.progress(1)
            with self.assertRaises(self.guard.ApiError):
                self.app.call("era.sortie.try",attempt)
            attempt["warnings"]=self.app.call("era.sortie.check",request)["warnings"]
            self.assertTrue(any("宝具" in w for w in attempt["warnings"]))
            with self.assertRaisesRegex(LookupError,"native resource"):
                self.app.call("era.sortie.try",attempt)
            with self.assertRaises(self.guard.ApiError):
                self.app.start_task("offline",file)

    def test_warning_acknowledgement_cannot_hide_file_edits_or_missing_task_checks(self):
        import json
        file = self.app.create_team(dict(_team(),eraReviewRequired=True),"changed review")["file"]
        req = dict(id="offline",team=file,data=_team())
        notes = self.app.call("era.sortie.check",req)["warnings"]
        self.assertTrue(notes)
        before = self.app.teams.read(file)
        path = self.base/"teams"/file
        path.write_text(json.dumps(dict(before,party=3)),encoding="utf8")
        with patch.object(self.app,"_known",side_effect=AssertionError("device")):
            with self.assertRaises(self.guard.ApiError):
                self.app.call("era.sortie.try",dict(request=req,warnings=notes,expectedAccount=self.app.accounts.active_id))
        for change in (dict(apples=["quartz"]),dict(times=True),dict(times=1000),dict(unknown=True),
                       dict(data={"eraTrial":True}),dict(data=dict(_team(),revive=True))):
            with self.assertRaises(self.guard.ApiError):
                self.app.call("era.sortie.check",dict(req,**change))

    def test_no_override(self):
        for name in ("task.start", "task.startQueue", "era.rotation.start", "era.plan.check"):
            for field, value in (("apples", ["quartz"]), ("apples", ["unknown"]), ("apples", [1]),
                                 ("revive", True), ("continue_battle", "seals"), ("onDefeat", "quartz"),
                                 ("spell", "revive"), ("commandSealRevive", True)):
                team = _team()
                team["run"][field] = value
                with self.subTest(name=name, field=field, value=value), self.assertRaises(self.guard.ApiError) as exc:
                    self.app.call(name, {"data": team} if name == "era.plan.check" else {"entries": [{"data": team}]})
                self.assertIn(exc.exception.key, ("era.revive", "era.quartz"))
        with self.assertRaises(self.guard.ApiError):
            self.app.start_queue("none", [{"apples": ["quartz"]}])

    def test_saved_file(self):
        import json
        team = _team()
        team["run"]["apples"] = ["quartz"]
        (self.base / "teams" / "unsafe.json").write_text(json.dumps(team), encoding="utf8")
        self.app.reload_teams()
        with self.assertRaises(self.guard.ApiError) as exc:
            self.app._asked_team("unsafe.json")
        self.assertEqual(exc.exception.key, "era.quartz")

    def test_unreviewed_copy_cannot_start(self):
        data=dict(_team(), eraReviewRequired=True)
        self.assertTrue(self.app.call("era.plan.check", {"data": data})["valid"])
        file=self.app.call("teams.create",{"name":"Review","data":data})["file"]
        self.assertTrue(self.app.read_team(file)["data"]["eraReviewRequired"])
        for fn in (lambda:self.app.start_task("demo",file),
                   lambda:self.app.start_task("demo",file,data=_team()),
                   lambda:self.app.start_queue("demo",[{"team":file}])):
            with self.assertRaises(self.guard.ApiError) as exc:
                fn()
            self.assertEqual(exc.exception.key,"era.review")

    def test_failed_simulation_cannot_be_approved_by_review(self):
        data=dict(_team(), eraReviewRequired=True, eraSimulationFailed=True)
        self.assertTrue(self.app.call("era.plan.check", {"data": data})["valid"])
        file=self.app.call("teams.create",{"name":"Failed simulation","data":data})["file"]
        # Even a copy with the ordinary review flag removed is still blocked.
        approved=dict(_team(), eraSimulationFailed=True)
        for fn in (lambda:self.app.start_task("demo",file),
                   lambda:self.app.start_task("demo",file,data=approved),
                   lambda:self.app.start_queue("demo",[{"team":file}])):
            with self.assertRaises(self.guard.ApiError) as exc:
                fn()
            self.assertEqual(exc.exception.key,"era.simulationFailed")

    def test_failed_battle_and_invalid_confirm(self):
        q = self.guard.QuestLoop
        loop = SimpleNamespace(apple_picked="quartz", tap=Mock())
        for screen in ("defeat", "battle.revive", "battle.unknown", "battle.lost", "continue.confirm",
                       "battle.command.seal", "apple.confirm", "quest.failed", "revival.confirm"):
            with self.subTest(screen=screen), self.assertRaises(self.guard.TaskError):
                q._handle(loop, screen, None, False, False)
        with self.assertRaises(self.guard.TaskError):
            q._pick_apple(loop, "quartz", None)
        with self.assertRaises(self.guard.TaskError):
            self.guard.Actor.run(loop, [self.guard.CommandSpell("revive", 1)])
        loop.tap.assert_not_called()

    def test_np_chain_never_fills_a_missing_np_with_another_card(self):
        from witchalice.battle import act
        from witchalice.layout import Layout
        from witchalice.waiting import Cancel, FakeClock
        layout=Layout.load("CH")
        for pending, pause in ((True, None), (False, None), (False, 2.0)):
            clock=FakeClock()
            stamps=[]
            device=SimpleNamespace(tap=lambda x,y:stamps.append((clock.now(),(x,y))))
            actor=act.Actor(device,layout,Mock(),Cancel(),clock,np_pause=pause)
            actor._on=lambda screen:pending
            plan=[act.NP(2),act.NP(1),act.Cards((4,))]
            with self.subTest(pending=pending,pause=pause):
                if pending:
                    with self.assertRaises(self.guard.TaskError) as exc:
                        actor.run(plan)
                    self.assertEqual(exc.exception.code,"battle.timeout")
                else:
                    actor.run(plan)
                self.assertEqual([xy for _,xy in stamps], [layout.rect(name).center for name in
                                 ("battle.np.2", "battle.np.1", "battle.card.4")])
                for i in (1,2):
                    self.assertGreaterEqual(stamps[i][0]-stamps[i-1][0],(pause or 1.15)-1e-6)
                self.assertEqual(actor.np_pause,pause)
                self.assertNotIn("_played",vars(actor))

    def test_opening_stays_scoped_to_one_loop(self):
        from Campaign.campaign import _private_method
        from witchalice.flows import quest
        from witchalice.waiting import Cancel, FakeClock, Cancelled
        original=quest.OPENING_EVERY
        loop=SimpleNamespace(opening_due=None, clock=FakeClock(), cancel=Cancel(), log=Mock(), _tap=Mock())
        opening=_private_method(loop,'_skip_opening',OPENING_EVERY=.15)
        opening()
        self.assertAlmostEqual(loop.opening_due-loop.clock.now(),.15)
        self.assertEqual(quest.OPENING_EVERY,original)
        loop._tap.assert_called_once_with(quest.HURRY,0)
        loop.cancel.set()
        with self.assertRaises(Cancelled):
            opening()
        loop._tap.assert_called_once()

    def test_skill_animation_acceleration_stays_in_its_own_wait(self):
        from witchalice.battle import act
        from witchalice.layout import Layout
        from witchalice.waiting import Cancel, FakeClock, Cancelled
        actor = act.Actor(Mock(), Layout.load("CH"), Mock(), Cancel(), FakeClock())
        actor.classifier.shows.side_effect = [False, False, False, True]
        actor.device.screenshot.return_value = object()
        actor._back_to_command()
        self.assertEqual(actor.device.tap.call_count,2)
        self.assertEqual(actor.device.tap.call_args.args,actor.layout.rect("battle.hurry").center)
        actor.device.tap.reset_mock()
        poll=actor.hurrying(lambda:None)
        poll()
        actor.clock.sleep(.2,actor.cancel)
        poll()
        self.assertEqual(actor.device.tap.call_count,1)
        actor.device.tap.reset_mock()
        actor.classifier.shows.side_effect=None
        actor.classifier.shows.return_value=False
        actor.cancel.set()
        with self.assertRaises(Cancelled):
            actor._back_to_command()
        actor.device.tap.assert_not_called()

    def test_no_hurry_tap_between_cards_and_settlement(self):
        from witchalice.battle import act
        from witchalice.layout import Layout
        from witchalice.waiting import Cancel, FakeClock
        layout = Layout.load("CH")
        actor = act.Actor(Mock(), layout, Mock(), Cancel(), FakeClock())
        actor._on = lambda screen: False
        for plan in ([act.NP(1),act.Cards((4,5))], [act.Cards((1,2,3))]):
            actor.run(plan)
            actor.device.tap.reset_mock()
            poll = actor.hurrying(Mock(side_effect=[None,None,"results"]))
            self.assertEqual([poll(),poll(),poll()],[None,None,"results"])
            actor.device.tap.assert_not_called()
            actor.run([])
            actor.hurrying(lambda:None)()
            actor.device.tap.assert_called_once_with(*layout.rect("battle.hurry").center)
            actor.device.tap.reset_mock()

    def test_raid_skips_repeat_prompt_at_limit(self):
        q = self.guard.QuestLoop
        loop = SimpleNamespace(team=SimpleNamespace(times=1, leftover_ap=False),
                               result=SimpleNamespace(runs=1), _go_to_quest=Mock(),
                               _leave=Mock(), _tap=Mock(), _pick_apple=Mock())
        for screen in ("loading", "home", "quest.list", "quest.map", "quest.start",
                       "support.loading", "support.list", "party", "ap.short", "apple.list",
                       "apple.confirm", "box.full"):
            with self.subTest(screen=screen):
                self.assertEqual("done", q._handle(loop, screen, None, True, False))
        for action in (loop._go_to_quest, loop._leave, loop._tap, loop._pick_apple):
            action.assert_not_called()
        for runs, times, leftover, done in [(1, 2, False, False), (2, 2, False, True),
                                            (2, 1, False, True), (1, 1, True, False),
                                            (4, None, False, False), (4, 0, False, False)]:
            with self.subTest(runs=runs,times=times,leftover=leftover):
                loop.result.runs, loop.team.times, loop.team.leftover_ap = runs, times, leftover
                self.assertEqual(done, self.guard.run_limit_reached(loop))

    def check_opening(self, data, *, safe=False):
        if safe:
            self.assertTrue(self.app.call("era.plan.check", {"data":data})["valid"])
            return
        with self.assertRaises(self.guard.ApiError) as issue:
            self.app.call("era.plan.check", {"data":data})
        self.assertIn("术柱马亚尔", issue.exception.detail)
        return issue.exception.detail

    def test_mayall_identity_tiers_and_cut_only(self):
        with patch.object(self.app,"get_userdata",side_effect=AssertionError("preview read account")):
            for q in (4000753,*range(4000813,4000819)):
                self.check_opening(mayall(quest=q))
            for q in (4000752,4000754,4000812,4000819,4000842):
                self.check_opening(mayall(quest=q),safe=True)
            for cut in (None,-1,0,1,True,2.0,"2",8):
                self.check_opening(mayall(pillarN=cut,pillarCutOnly=True,pillarWeakenN=7))
            for cut in range(2,8):
                self.check_opening(mayall(pillarN=cut,pillarCutOnly=True,pillarWeakenN=0),safe=True)
            self.check_opening(mayall(pillarWeakenN=6))
            route = dict(mayall(),quest=dict(route="demo",name="马亚尔·永恒 追忆战α"))
            self.check_opening(route)
            self.check_opening(dict(route,quest=dict(route="demo",name="其他")),safe=True)
            self.check_opening(dict(route,quest=dict(war=407,id=4000819,name="马亚尔·永恒")),safe=True)

    def test_mayall_skill_owner_not_master_target_or_front_index(self):
        first = {"skill":[2,1],"target":1}
        swap = {"master":3,"swap":[2,1]}
        self.check_opening(mayall({"do":[{"master":1},{"enemy":1}],"np":[1,2]}),safe=True)
        self.check_opening(mayall({"do":[first,{"skill":[1,2]}],"np":[2]}),safe=True)
        self.check_opening(mayall({"do":[first],"chain":[2,"card",1]}))
        self.check_opening(mayall({"do":[first,swap],"np":[2]}))
        self.check_opening(mayall({"do":[swap,first],"np":[2]}),safe=True)
        self.check_opening(mayall({"do":[first],"exits":[2]}, {"np":[2]}))
        self.check_opening(mayall({"do":[first,swap]},
                                  {"do":[{"master":3,"swap":[3,1]}],"np":[3]}),safe=True)
        same = mayall({"do":[first,swap],"np":[2]})
        same["servants"][3] = same["servants"][1]
        self.check_opening(same)

    def test_mayall_five_turn_window_starts_on_first_skill(self):
        opener = {"do":[{"skill":[1,1]}],"np":[1]}
        later = {"do":[{"skill":[3,1]}],"np":[3]}
        blocked = self.check_opening(mayall({},opener,{},{},{},later))
        self.assertIn("第 6 回合",blocked)
        self.assertIn("第 7 回合",blocked)
        self.check_opening(mayall({},opener,{},{},{},{},later),safe=True)
        self.check_opening(mayall({"np":[1,2,3]},opener),safe=True)

    def test_mayall_optional_steps_branches_and_auto_np(self):
        for condition in ({"if":{"np":[1,"<",100]}},{"unless":{"cards":"deal:1:arts"}}):
            self.check_opening(mayall({"do":[{"skill":[2,1],**condition},{"skill":[1,1]}],"np":[2]}))
            self.check_opening(mayall({"do":[{"skill":[2,1]},{"master":3,"swap":[2,1],**condition}],"np":[2]}))
        branch = {"if":{"cards":"deal:1:arts"},"do":[{"skill":[2,1]}],"np":[2]}
        default = {"do":[{"skill":[1,1]}],"np":[1],"branches":[branch]}
        self.check_opening(mayall(default),safe=True)
        self.check_opening(mayall(default,{"np":[1]}))
        self.check_opening(mayall(dict(default,otherwise="wait"),{"np":[2]}),safe=True)
        self.check_opening(mayall({"do":[{"skill":[1,1]}],"chain":[1,"card"],"picks":[None,["np"]]}))
        self.check_opening(mayall({"do":[{"skill":[1,1]}],"chain":[1,"card:2"],"picks":[None,["np"]]}),safe=True)

    def test_mayall_run_rechecks_inline_saved_and_every_queue_entry_before_resources(self):
        good = mayall({"do":[{"skill":[1,1]}],"np":[1]})
        saved = self.app.create_team(good,"safe raid")["file"]
        bad = self.app.create_team(mayall(),"old raid")["file"]
        self.assertTrue(self.app.read_team(bad)["data"])
        self.assertIsInstance(self.app.call("teams.cost",{"file":bad}),dict)
        self.assertIsInstance(self.app.call("teams.swapPreview",{"file":bad}),dict)
        with patch.object(self.app,"_known",return_value={"status":"connected"}), patch.object(self.app,"_idle"), \
             patch.object(self.app,"_resources_for",side_effect=AssertionError("resources")) as resources, \
             patch.object(self.app,"_queue_start",side_effect=AssertionError("started queue")), \
             patch.object(self.app,"get_userdata",side_effect=AssertionError("low tier needs no account")):
            for fn in (lambda:self.app.start_task("demo",bad,here=True),
                       lambda:self.app.start_task("demo",saved,data=mayall()),
                       lambda:self.app.start_queue("demo",[dict(team=saved),dict(team=bad)])):
                with self.assertRaises(self.guard.ApiError) as issue:
                    fn()
                self.assertIn("术柱马亚尔",issue.exception.detail)
            resources.assert_not_called()
            self.assertNotIn("demo",self.app._queues)

    def test_mayall_high_claim_cannot_override_confirmed_low_account(self):
        data = mayall(pillarN=2)
        file = self.app.create_team(data,"claimed tier")["file"]
        with patch.object(self.app,"_known",return_value={"status":"connected"}), patch.object(self.app,"_idle"), \
             patch.object(self.app,"_resources_for",side_effect=LookupError("resource boundary")), \
             patch.object(self.app,"get_userdata") as read:
            for tier in (0,1,True,"2",8):
                read.return_value = self.progress(tier)
                with self.assertRaises(self.guard.ApiError) as issue:
                    self.app.start_task("demo",file,here=True)
                self.assertIn("术柱马亚尔",issue.exception.detail)
                read.assert_called_once_with(refresh=False)
                read.reset_mock()
            self.check_opening(data,safe=True)
            read.assert_not_called()
            read.return_value = {}
            with self.assertRaises(self.guard.ApiError) as unknown:
                self.app.start_task("demo",file,here=True)
            self.assertIn("个人决断进度未确认",unknown.exception.detail)
            read.return_value = self.progress(3)
            with self.assertRaisesRegex(LookupError,"resource boundary"):
                self.app.start_task("demo",file,here=True)
            read.reset_mock()
            with self.assertRaises(self.guard.ApiError):
                self.app.start_task("demo",file,data=mayall(pillarN=0))
            with self.assertRaisesRegex(LookupError,"resource boundary"):
                self.app.start_task("demo",file,data=mayall({"np":[1]},pillarN=3))
            read.assert_called_once_with(refresh=False)

    def test_mayall_rotation_checks_all_candidates_before_first_worker(self):
        from Campaign import rotation
        safe = mayall({"do":[{"skill":[2,1]}],"np":[2]}, pillarN=3)
        rows = [self.app.create_team(data,"rotation raid "+str(i))
                for i,data in enumerate((safe,mayall(pillarN=3)))]
        device = "offline"
        args = dict(id=device,expectedAccount=self.app.accounts.active_id,allowEdit=True,
                    expectedScope=rotation.context(self.app,device)[2])
        worker = SimpleNamespace(device=object())
        with patch.dict(self.app.workers,{device:worker}), patch.object(self.app,"_worker",return_value=worker), \
             patch.object(self.app,"_known",return_value={}),patch.object(self.app,"_idle"), \
             patch.object(self.app,"get_userdata",return_value=self.progress(1)), \
             patch.object(self.app,"start_task",side_effect=AssertionError("should not start")) as start:
            for selected in (rows,rows[1:]):
                with self.assertRaises(self.guard.ApiError) as issue:
                    rotation.dispatch(self.app,"era.rotation.start",dict(args,
                        single=len(selected)==1,entries=[dict(team=t["file"],times=1) for t in selected],
                        expectedStamps={t["file"]:t["stamp"] for t in selected}))
                self.assertIn("术柱马亚尔",issue.exception.detail)
            start.assert_not_called()

    def test_mayall_batch_lookup_is_lazy_scoped_and_expires(self):
        from witchalice.files.team import parse
        team = parse(mayall(pillarN=2))
        with patch.object(self.app,"get_userdata",return_value=self.progress(5)) as read:
            self.guard.check_pillar_group([team,team,team],app=self.app)
            read.assert_called_once_with(refresh=False)
            with self.assertRaises(self.guard.ApiError):
                self.guard.check_pillar_group([team,parse(mayall())],app=self.app)
            read.return_value = self.progress(1)
            with self.assertRaises(self.guard.ApiError):
                self.guard.check_pillar_group([team],app=self.app)
            read.return_value = self.progress(6,accountId="other")
            with self.assertRaises(self.guard.ApiError):
                self.guard.check_pillar_group([team],app=self.app)

    def test_mayall_external_edit_cannot_reuse_cached_high_tier(self):
        import json
        file = self.app.create_team(mayall(pillarN=2),"external edit")["file"]
        path = self.base / "teams" / file
        saved = self.app.teams.read(file)
        saved["sim"]["pillarN"] = 0
        path.write_text(json.dumps(saved),encoding="utf-8")
        self.assertEqual(self.app.teams.get(file).extra["sim"]["pillarN"],2)
        with self.assertRaises(self.guard.ApiError) as issue:
            self.app.start_task("demo",file)
        self.assertIn("重新加载",issue.exception.detail)
        self.app.reload_teams()
        with patch.object(self.app,"_known",return_value={"status":"connected"}), patch.object(self.app,"_idle"), \
             self.assertRaises(self.guard.ApiError) as issue:
            self.app.start_task("demo",file)
        self.assertIn("封印",issue.exception.detail)


if __name__ == "__main__":
    unittest.main()
