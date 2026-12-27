"""Offline CH full-box handoff and first-command guards. Only temporary policies."""
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "Care")]


def offline(event, args):
    if event in ("socket.connect", "socket.bind", "socket.getaddrinfo", "subprocess.Popen",
                 "os.system", "os.startfile"):
        raise AssertionError(event)
    if event in ("open", "os.listdir", "os.scandir") and isinstance(args[0], str):
        path = Path(args[0]).absolute()
        if any(path.is_relative_to(ROOT / name) for name in ("config", "teams", "runs", "captures")):
            raise AssertionError("private data")


sys.addaudithook(offline)
import engine
engine.prepare(ROOT)
import numpy as np
from Campaign import battle_form, safety
from Launcher import auto_return
from care import EnhanceEntryError, flow, integration, settings
from care.bond15 import History
from witchalice.flows import quest
from witchalice.waiting import Cancel, Cancelled
from witchalice_app import app


class CareOrder(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        accounts = self.root / "config/accounts"
        (accounts / "one").mkdir(parents=True)
        manager = NS(active_id="one", get=lambda _: {"server": "CH"}, account_dir=lambda k: accounts/k)
        self.app = NS(data_dir=accounts.parent, accounts=manager)
        self.enterContext(patch.object(settings, "SETTINGS", self.root / "care-settings.json"))
        self.enterContext(patch.object(settings, "_scoped", {}))
        scope = History.bind(self.root, manager, "one", "CH")
        self.q = NS(team=NS(server="CH", name="offline"), cancel=Cancel(), _care_history=scope,
                    device=NS(screenshot=Mock(),tap=Mock()), log=Mock(), classifier=NS(classify=Mock()),
                    quest=object(), box_rooms={}, result=NS(runs=0),
                    entering="box.full", navigations=2, back_in=False)
        self.native = Mock(return_value="native")
        # Install the real hook on a private class, including its native fallback.
        class Loop(quest.QuestLoop):
            def _make_room(loop):
                return self.native(loop)
        with patch.object(quest, "QuestLoop", Loop), patch.object(app, "App", type("App", (app.App,), {})):
            integration.install(self.root)
        self.room = lambda: Loop._make_room(self.q)
        self.shop = self.enterContext(patch.object(auto_return, "return_servants", return_value=0))
        self.real_feed = flow.make_room
        self.feed = self.enterContext(patch.object(flow, "make_room"))
        self.update(post={"box": "feed"})

    def update(self, **changes):
        settings.update_settings(changes, app=self.app)

    def enable(self):
        self.update(grailRules={"returnLowStars": True}, grails=True)

    def blocked(self, code):
        with self.assertRaises(quest.TaskError) as error:
            self.room()
        self.assertEqual(error.exception.code, code)
        self.assertEqual(self.q.entering, "box.full")
        self.assertEqual(self.q.navigations, 2)
        self.assertFalse(self.q.back_in)
        self.assertFalse(self.q.box_rooms)
        self.native.assert_not_called()

    def test_default_feeds_from_full_box_and_preserves_resume_and_repeat_limit(self):
        self.assertIs(settings.grail_rules(self.q._care_history)["returnLowStars"], False)
        self.assertEqual(self.room(), "busy")
        self.feed.assert_called_once_with(self.q, self.root, False)
        self.assertIsNone(self.q.entering)
        self.assertEqual(self.q.navigations, 1)
        self.q.result.runs = 1
        self.update(grails=True)
        self.assertEqual(self.room(), "busy")
        self.feed.assert_called_with(self.q, self.root, True)
        self.assertTrue(self.q.back_in)
        self.assertEqual(self.q.box_rooms, {"care": quest.BOX_ROOMS})
        self.enable()
        with self.assertRaises(quest.TaskError) as error:
            self.room()
        self.assertEqual(error.exception.code, "box.again")
        self.assertEqual(self.feed.call_count, 2)
        self.shop.assert_not_called()
        self.native.assert_not_called()

    def test_shop_then_recheck_task_and_policy_then_feed_even_if_nothing_sold(self):
        self.enable()
        for count in (0, 3):
            events = []
            def sell(loop, root, *, enabled):
                self.assertIs(loop, self.q)
                self.assertEqual(root, self.root)
                self.assertIs(enabled(), True)
                events.append("shop")
                return count
            def read(scope):
                events.append("policy")
                return original(scope)
            def check(loop):
                events.append("task")
                return settings.check_task(loop)
            self.shop.side_effect = sell
            self.feed.side_effect = lambda *a, **kw: events.append("feed")
            original = settings.grail_rules
            with patch.object(settings, "grail_rules", read), patch.object(integration, "check_task", check):
                self.assertEqual(self.room(), "busy")
            self.assertEqual(events[events.index("shop"):], ["shop", "task", "policy", "feed"])
            self.feed.assert_called_once_with(self.q, self.root, True, from_menu=True, sold=count)
            self.feed.reset_mock()
        self.assertEqual(self.q.box_rooms, {"care": 2})
        self.native.assert_not_called()

    def test_revocation_at_shop_handoff_prevents_feeding(self):
        for changes in ({"grailRules":{"returnLowStars":False}}, {"embers":False}, {"post":{"box":"pause"}}):
            with self.subTest(changes=changes):
                self.update(post={"box":"feed"})
                self.enable()
                def revoke(loop, root, *, enabled):
                    self.assertIs(enabled(), True)
                    self.update(**changes)
                    self.assertIs(enabled(), False)
                    return 1
                self.shop.side_effect = revoke
                self.blocked("box.stuck")
                self.feed.assert_not_called()

    def test_changed_account_and_cancelled_task_never_enter_enhancement(self):
        self.enable()
        self.shop.side_effect = lambda *a, **kw: setattr(self.app.accounts, "active_id", "other")
        self.blocked("box.stuck")
        self.app.accounts.active_id = "one"
        self.shop.side_effect = lambda *a, **kw: self.q.cancel.set()
        with self.assertRaises(Cancelled):
            self.room()
        self.assertEqual(self.shop.call_count, 2)
        self.feed.assert_not_called()
        self.assertFalse(self.q.box_rooms)

    def test_no_sale_or_feed_fallback_after_failed_shop(self):
        self.enable()
        for error, code in ((RuntimeError("uncertain"), "box.stuck"),
                            (quest.TaskError("box.paused", "stop"), "box.paused")):
            self.shop.side_effect = error
            self.blocked(code)
        self.feed.assert_not_called()
        self.assertEqual(self.shop.call_count, 2)

    def exhausted(self):
        self.enable()
        self.update(limits={"embers":1})
        with settings.spend(self.q._care_history, "embers", 1):
            pass
        self.feed.side_effect = self.real_feed

    def test_ember_budget_after_a_sale_resumes_only_on_a_verified_menu(self):
        self.exhausted()
        self.shop.return_value = 2
        self.q.result.runs = 1
        self.q.classifier.classify.return_value = ("quest.map",)
        with patch.object(flow.Room, "enter") as enter, patch.object(flow.v, "normal"), \
                patch.object(flow.v, "shows",return_value=True):
            self.assertEqual(self.room(), "busy")
        self.assertTrue(self.q.back_in)
        self.assertEqual(self.q.box_rooms, {"care":1})
        self.shop.assert_called_once()
        self.feed.assert_called_once_with(self.q, self.root, True, from_menu=True, sold=2)
        enter.assert_not_called()
        self.q.device.tap.assert_not_called()
        self.assertEqual(settings.status(self.app)["spentToday"]["embers"], 1)
        self.assertIn("种火额度不足", self.q.log.call_args.kwargs["stage"])
        self.assertEqual(self.q.log.call_args.kwargs["embers"], 0)

    def test_ember_budget_cannot_resume_when_no_sale_or_menu_hidden(self):
        self.exhausted()
        with patch.object(flow.Room, "enter") as enter:
            self.blocked("box.budget")
            self.q.device.screenshot.assert_not_called()
            self.shop.return_value = 1
            self.q.classifier.classify.return_value = ("box.full",)
            self.blocked("box.stuck")
            self.q.classifier.classify.return_value = ("home",)
            with patch.object(flow.v, "normal"), patch.object(flow.v, "shows",return_value=False):
                self.blocked("box.stuck")
        enter.assert_not_called()
        self.q.device.tap.assert_not_called()

    def list_replay(self, remaining):
        self.enable()
        self.shop.return_value = 1
        self.feed.side_effect = self.real_feed
        self.frame = np.zeros((900,1600,3),np.uint8)
        self.frame[255:866,1258:1271] = 255
        cards = [flow.v.Card(164+167*j,325,80,j) for j in range(7)]
        self.grid = self.enterContext(patch.object(flow.v,"grid",return_value=[cards]))
        self.enterContext(patch.object(flow.v,"screen",side_effect=lambda a:"list" if a is self.frame else a))
        self.enterContext(patch.object(flow.v,"shows",return_value=True))
        self.enterContext(patch.object(flow.v,"find",return_value=None))
        self.enterContext(patch.object(flow,"has_embers",return_value=remaining))
        self.enterContext(patch.object(flow.Room,"enter",return_value=self.frame))
        self.press = self.enterContext(patch.object(flow.Room,"press"))
        self.enterContext(patch.object(flow.Room,"expect",side_effect=["empty","menu"]))
        self.exit_menu = self.enterContext(patch.object(flow.Room,"_exit_menu"))

    def test_no_embers_and_no_eligible_target_use_the_normal_return_path(self):
        self.list_replay(False)
        self.assertEqual(self.room(), "busy")
        self.grid.assert_not_called()
        self.press.assert_called_once_with(self.frame,"close")
        self.exit_menu.assert_called_once_with("menu")
        self.assertEqual(self.q.navigations,1)
        self.assertEqual(self.q.log.call_args.kwargs["embers"],0)
        self.assertEqual(self.q.log.call_args.kwargs["grails"],0)

    def test_verified_full_list_without_a_target_resumes_after_sale(self):
        self.list_replay(True)
        self.assertEqual(self.room(), "busy")
        self.grid.assert_called_once()
        self.exit_menu.assert_called_once_with("menu")
        self.assertEqual(self.q.box_rooms,{"care":1})
        self.assertEqual(settings.status(self.app)["spentToday"]["embers"],0)

    def test_sale_does_not_certify_an_unknown_inventory_or_incomplete_list(self):
        self.list_replay(None)
        self.q.clock = NS(sleep=Mock())
        with patch.object(flow.Room, "read", side_effect=self.frame.copy) as read, \
                patch.object(flow, "batch", return_value="unchanged"), \
                patch.object(flow.v, "screen", return_value="list"), \
                patch.object(flow.v, "score", return_value=(1., None)):
            self.blocked("box.stuck")
            self.assertEqual(read.call_count, 6)
            self.assertEqual(self.q.clock.sleep.call_count, 6)
        with patch.object(flow,"has_embers",return_value=True):
            self.grid.return_value = []
            self.blocked("box.stuck")
            self.grid.return_value = [[flow.v.Card(164,325,None,0)]]
            self.blocked("box.stuck")
        self.exit_menu.assert_not_called()
        self.press.assert_not_called()
        self.q.device.tap.assert_not_called()

    def test_no_sale_or_uncertain_count_does_not_free_space(self):
        self.list_replay(False)
        for sold in (0,True,-1,None,"1",1001):
            with self.subTest(sold=sold):
                self.shop.return_value = sold
                self.blocked("box.stuck")
        self.press.assert_not_called()
        self.exit_menu.assert_not_called()

    def test_failed_return_or_changed_account_does_not_resume(self):
        self.list_replay(False)
        self.exit_menu.side_effect = RuntimeError("no navigation")
        self.blocked("box.stuck")
        self.exit_menu.side_effect = lambda menu: setattr(self.app.accounts,"active_id","other")
        with patch.object(flow.Room,"expect",side_effect=["empty","menu"]):
            self.blocked("box.stuck")
        self.assertEqual(self.exit_menu.call_count,2)

    def test_sale_cannot_relax_preview_or_post_grail_guards(self):
        self.enable()
        for state in ({"after_cup":object()}, {"cups":1}, {"capped_previews":[object()]}):
            with self.subTest(state=state):
                room=flow.Room(self.q,self.root,True)
                room.returned=1
                vars(room).update(state)
                with patch.object(room,"scan",return_value=("list",None,None)), \
                        patch.object(room,"back") as back, self.assertRaises(RuntimeError):
                    room._run_list("list")
                back.assert_not_called()
                with patch.object(flow,"check_enhancement_budget",side_effect=settings.DailyLimitReached), \
                        self.assertRaises(settings.DailyLimitReached):
                    room._within_budget("embers")

    def test_feed_errors_preserve_specific_stop_codes_and_do_not_retry(self):
        self.enable()
        for error, code in ((settings.DailyLimitReached("limit"), "box.budget"),
                            (EnhanceEntryError("timeout"), "box.enhanceTimeout"),
                            (RuntimeError("uncertain"), "box.stuck")):
            self.feed.side_effect = error
            self.blocked(code)
            self.feed.assert_called_once_with(self.q, self.root, True, from_menu=True, sold=0)
            self.shop.assert_called_once()
            self.feed.reset_mock()
            self.shop.reset_mock()

    def test_pause_cancel_native_and_non_ch_remain_separate(self):
        self.enable()
        self.update(post={"box":"pause"})
        self.blocked("box.paused")
        self.update(post={"box":"native"})
        self.assertEqual(self.room(), "native")
        self.update(post={"box":"feed"})
        self.q.team.server = "JP"
        self.assertEqual(self.room(), "native")
        self.q.team.server = "CH"
        self.q.cancel.set()
        with self.assertRaises(Cancelled):
            self.room()
        self.assertEqual(self.native.call_count, 2)
        self.shop.assert_not_called()
        self.feed.assert_not_called()


class Opening(unittest.TestCase):
    def setUp(self):
        self.native = Mock(return_value="fight")
        class Loop(quest.QuestLoop):
            def _handle(loop, *args):
                return self.native(loop, *args)
        with patch.object(safety, "QuestLoop", Loop), \
             patch.object(safety, "TasksApi", type("Tasks", (safety.TasksApi,), {})), \
             patch.object(safety, "Actor", type("Actor", (safety.Actor,), {})):
            safety.install()
        self.unit = {"limit":0}
        team = NS(server="CH", servants=("甲","U－奥尔加玛丽","乙"), times=1,
                  extra={"sim":{"units":[None,self.unit,None]}})
        readers = NS(spec={"portraits":{"regions":[(),(495,520,955,880)],"scales":[1.65,1.7,1.75]}})
        self.q = NS(team=team, readers=readers, result=NS(runs=0))
        frame = np.zeros((1080,1920,3), np.uint8)
        self.handle = lambda screen="battle.command": Loop._handle(self.q, screen, frame, True, False)
        self.arts = self.enterContext(patch.object(battle_form, "_portraits", return_value=[object()]))
        self.identify = self.enterContext(patch.object(battle_form, "portrait_form"))

    def test_confident_mismatch_stops_before_native_fight_in_both_directions(self):
        for predicted, actual in ((0,3),(2,3),(3,1),(4,0)):
            with self.subTest(predicted=predicted, actual=actual):
                self.unit["limit"] = predicted
                self.identify.return_value = (actual,.94,.65)
                with self.assertRaises(quest.TaskError) as error:
                    self.handle()
                self.assertEqual(error.exception.code, "battle.timeout")
                self.assertIn("第 2 位", error.exception.detail)
                self.assertIn("惊天动地", error.exception.detail)
                self.assertIn("核能设施", error.exception.detail)
                self.arts.assert_called_with(ROOT)
        self.native.assert_not_called()

    def test_matching_unreadable_and_ambiguous_do_not_claim_a_mismatch(self):
        for result in ((1,.94,.65),None,(3,.86,.51),(3,.94,.84),(11,.96,.65)):
            with self.subTest(result=result):
                self.identify.return_value = result
                self.assertEqual(self.handle(), "fight")
        self.assertEqual(self.native.call_count, 5)

    def test_only_initial_command_is_checked_and_run_limit_takes_precedence(self):
        self.assertEqual(self.handle("battle.cards"), "fight")
        self.q.result.runs = 1
        self.assertEqual(self.handle(), "done")
        self.native.assert_called_once()
        self.arts.assert_not_called()
        self.identify.assert_not_called()


if __name__ == "__main__":
    unittest.main()
