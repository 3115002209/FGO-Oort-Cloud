"""CH trial safety with one isolated temporary profile and synthetic screens only."""
from __future__ import annotations

import json
from pathlib import Path
import secrets
import sys
import tempfile
import threading
import unittest
from types import SimpleNamespace as NS
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start

entry = Start.prepare()
import numpy as np
from Campaign import campaign, trial
from witchalice.flows import party, quest
from witchalice.files.team import parse
from witchalice.waiting import FakeClock
from witchalice_app.api_error import ApiError
from witchalice_app.worker import Worker

ID = "offline:trial"
FILE = "trial.json"


class Cases(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        td = tempfile.TemporaryDirectory()
        cls.addClassCleanup(td.cleanup)
        base = Path(td.name)
        (base / "teams").mkdir()
        data = json.loads((campaign.BASE / campaign.TEAM_FILE).read_text(encoding="utf-8-sig"))
        data["name"] = "trial"
        data["ces"] = [None]*6
        cls.original = json.dumps(data)
        cls.team = base / "teams" / FILE
        cls.team.write_text(cls.original, encoding="utf-8")
        app = cls.app = Start.offline(entry, base)
        cls.addClassCleanup(app.close)
        app.store.put_device(dict(id=ID, status="connected", kind="demo", name="fixture"))
        cls.worker = app.workers[ID] = Worker(ID, None, app.store, on_finished=app._finished,
                                              on_ended=app._task_ended)
        cls.layout, cls.classifier, cls.readers = app._resources_for("CH")

    def setUp(self):
        self.page = "party"
        self.slot = 2
        self.inputs = []
        self.data = dict(json.loads(self.original), eraTrial="formation")
        self.key = dict(id=ID, requestId=secrets.token_hex(16))
        self.args = dict(self.key, team=FILE, data=self.data)
        self.frame = np.zeros((1080, 1920, 3), dtype=np.uint8)
        self.device = self.worker.device = NS(device=NS(close=lambda: None),
                                             tap=lambda x, y:self.inputs.append((x,y)),
                                             swipe=lambda *args:self.inputs.append(args))
        self.look = self.enterContext(patch.object(self.app, "look",
                            side_effect=lambda ident, read, keep:read(self.frame)))
        self.enterContext(patch.object(trial, "CLOCK", FakeClock()))
        self.enterContext(patch.object(self.classifier, "classify", side_effect=lambda _: (self.page, {})))
        self.enterContext(patch.object(self.classifier, "shows", side_effect=lambda _, name: self.page == name))
        self.enterContext(patch.object(self.classifier.templates, "present", return_value=None))
        self.enterContext(patch.object(self.readers, "party", return_value=None))
        self.enterContext(patch.object(party, "support_place", side_effect=lambda *_:self.slot))
        self.enterContext(patch.object(quest, "support_place", party.support_place))
        self.enterContext(patch.object(party, "arrangement", return_value=[]))
        self.figure = self.enterContext(patch.object(party, "figure_shown", return_value=1.0))
        self.enterContext(patch.object(quest, "figure_shown", self.figure))
        self.task = self.enterContext(patch.object(self.worker, "_start_task",
                                                   side_effect=AssertionError("battle")))

    def tearDown(self):
        self.task.assert_not_called()
        self.assertFalse(self.app._preparing)
        self.assertEqual(self.original, self.team.read_text(encoding="utf-8"))
        self.assertIsNone(trial._ACTIVE)

    def preview(self):
        return self.app.call("era.party.preview", self.args)

    def test_ready_on_correct_party_preserves_existing_ces(self):
        out = self.preview()
        self.assertEqual("ready", out["state"], out)
        self.assertFalse(out["needsDecision"] or out["changed"])
        self.assertEqual([], self.inputs)

    def test_native_worker_owns_all_screens_and_inputs(self):
        seen = []
        def screenshot():
            seen.append(threading.current_thread())
            return self.frame
        def tap(*point):
            self.inputs.append((threading.current_thread(), point))
            self.page = "party.edit"
        self.device.screenshot, self.device.tap = screenshot, tap
        self.look.side_effect = lambda *args,**kw:trial.DevicesApi.look(self.app, *args, **kw)
        def move(editor, *args):
            with self.assertRaises(ApiError):
                self.app.look(ID, lambda _:None, keep=True)
            with self.assertRaises(ApiError):
                self.app._idle(self.app.store.device(ID))
            if self.page == "party":
                editor._open_edit([(4,5,"own")])
                return True
            return False
        with patch.object(party.PartyEditor, "_arrange", move):
            out = self.preview()
        self.assertEqual("ready", out["state"],out)
        self.assertTrue(out["needsDecision"])
        self.assertEqual({self.worker.thread}, set(seen))
        self.assertEqual([(self.worker.thread,self.layout.rect("party.edit.open").center)],self.inputs)
        self.app._idle(self.app.store.device(ID))
        self.assertIs(self.app.look(ID, lambda image:image, keep=True), self.frame)

    def test_actual_editor_stops_before_decide(self):
        def move(editor, *args):
            if self.page == "party":
                editor.device.tap(*self.layout.rect("party.edit.open").center)
                self.page = "party.edit"
                editor.shot = self.frame
                return True
            return False
        with patch.object(party.PartyEditor, "_arrange", move):
            out = self.preview()
        self.assertEqual("ready", out["state"], out)
        self.assertTrue(out["changed"] and out["needsDecision"])
        self.assertTrue(out["needsRecheck"])
        self.assertIn("重新核对全部礼装",out["detail"])
        self.assertEqual([self.layout.rect("party.edit.open").center], self.inputs)

    def grand(self):
        v = trial._View.__new__(trial._View)
        v.support_checked = False
        v.confirmed_grands = set()
        v.layout, v.templates = self.layout, self.classifier.templates
        v.team = NS(support_place=2, support=NS(grand=NS(normal=("main",), bond=("hidden",))),
                    grand_ces=[("main", "bond", "reward")])
        v.support = NS(figures=("support",), party_ces=(), party_grand=(("main",), ("bond",)))
        v._rotation_formation = [party.Place(figures=("own",), ce="main", ce_strips=("main",),
                                grand_slots=(("main",),("bond",),("reward",))), None]
        self.enterContext(patch.object(party,"strip_picture",side_effect=lambda raw:raw))
        self.strips = self.enterContext(patch.object(party,"strip_shown",
                                       side_effect=lambda shot, groups, box:groups == ["main"]))
        return v

    def test_edit_keeps_full_initial_proof_and_only_visible_normal(self):
        v = self.grand()
        with patch.object(v,"_support_wrong",return_value=(None,2)) as full:
            v.verify_support(self.frame)
            v.verify_support(self.frame,editing=True)
            self.assertEqual(1,full.call_count)
        self.assertEqual(1,self.strips.call_count)
        with patch.object(v,"_grand_ces_seen",return_value=True) as watch:
            v._check_owned(self.frame,before=True)
            self.assertEqual({1},v.confirmed_grands)
            v._check_owned(self.frame,editing=True)
            self.assertEqual(1,watch.call_count)
            self.assertEqual([("main",),("bond",),("reward",)],watch.call_args.args[2])
            v._check_owned(self.frame)
            self.assertEqual(2,watch.call_count)
        self.assertEqual(2,self.strips.call_count)
        ed = trial._Editor.__new__(trial._Editor)
        ed.device = NS(view=v)
        self.assertEqual([],ed._grand_due(1, v._rotation_formation[0], False))
        self.assertEqual([],self.inputs)

    def test_edit_never_substitutes_for_full_check_or_wrong_visible_ce(self):
        v = self.grand()
        with self.assertRaises(trial.Stop):
            v.verify_support(self.frame,editing=True)
        with self.assertRaises(trial.Stop):
            v._check_owned(self.frame,editing=True)
        with patch.object(v,"_grand_ces_seen",return_value=False),self.assertRaises(trial.Stop):
            v._check_owned(self.frame,before=True)
        self.assertFalse(v.confirmed_grands)
        v.support_checked = True
        v.confirmed_grands.add(1)
        self.strips.side_effect = lambda *_:False
        with self.assertRaises(trial.Stop):
            v.verify_support(self.frame,editing=True)
        with self.assertRaises(trial.Stop):
            v._check_owned(self.frame,editing=True)
        self.assertEqual([],self.inputs)

    def test_bond_only_is_not_normal_even_when_first_nonempty_group(self):
        v = self.grand()
        v.team.support.grand.normal = ()
        v.support.party_grand = (("bond",),)
        v.support_checked = True
        v.verify_support(self.frame,editing=True)
        self.strips.assert_not_called()
        self.figure.return_value=0.25
        with self.assertRaises(trial.Stop):
            v.verify_support(self.frame,editing=True)
        self.assertEqual([],self.inputs)

    def test_must_start_on_party(self):
        for page in ("party.edit", "support.list", "quest.list", "run.again", "apple.list",
                     "apple.confirm", "battle.command", "box.full", "unknown"):
            self.page = page
            self.args["requestId"] = secrets.token_hex(16)
            self.assertEqual("error", self.preview()["state"])
        self.assertEqual([],self.inputs)

    def test_never_move_support_or_switch_team(self):
        self.slot = 4
        self.assertEqual("error", self.preview()["state"])
        self.slot = 2
        self.args["requestId"] = secrets.token_hex(16)
        with patch.object(self.readers, "party", return_value=3):
            self.assertEqual("error", self.preview()["state"])
        self.assertEqual([], self.inputs)

    def test_wrong_support_figure(self):
        self.figure.return_value=0.0
        out = self.preview()
        self.assertEqual("error", out["state"])
        self.assertIn("第 2 位助战立绘", out["detail"])
        self.assertEqual([], self.inputs)

    def test_support_ce_distinguished_from_figure(self):
        with patch.object(trial._View, "_support_wrong", return_value=("ce", 2)):
            out = self.preview()
        self.assertEqual("error", out["state"])
        self.assertIn("第 2 位助战礼装", out["detail"])
        self.assertEqual([], self.inputs)

    def test_real_native_servant_selector_missing_target_leaves_list_open(self):
        self.figure.side_effect = lambda shot,layout,n,figs:0 if n==3 else 1
        def tap(*xy):
            self.inputs.append(xy)
            self.page="party.servants"
        self.device.tap = tap
        with patch.object(party.PartyEditor,"_as_searched"), patch.object(
                party.PartyEditor,"_filter",return_value=True), patch.object(
                party.PartyEditor,"_search",return_value=None):
            out = self.preview()
        self.assertEqual("error", out["state"],out)
        self.assertEqual([self.layout.rect("party.place.3").center],self.inputs)
        self.assertIn("第 3 位从者", out["detail"])
        self.assertEqual("party.servants",self.page)

    def test_exception_only_exposes_controlled_slot_label(self):
        def fail(editor):
            editor.device.target(5,True)
            raise party.PartyError("party.filter", "secret name in engine diagnostic")
        with patch.object(trial._Editor,"run",fail):
            out = self.preview()
        self.assertIn("第 5 位礼装",out["detail"])
        self.assertIn("筛选",out["detail"])
        self.assertNotIn("secret",out["detail"])

    def test_all_unsafe_taps_blocked_even_if_editor_asks(self):
        for page, name in (("party", "party.start"), ("party.edit", "party.edit.decide"),
                           ("support.list", "support.first"), ("apple.confirm", "apple.confirm"),
                           ("party", "party.place.2"), ("party", "party.3"),
                           ("party", "party.master"), ("party", "party.edit.cancel"),
                           ("party.servants", "party.place.4")):
            self.page = "party"
            self.args["requestId"] = secrets.token_hex(16)
            point = self.layout.rect(name).center
            def attempt(editor):
                self.page = page
                editor.device.slot = 2
                editor.device.tap(*point)
            with self.subTest(page=page, target=name), patch.object(trial._Editor, "run", attempt):
                self.assertEqual("error", self.preview()["state"])
        self.assertEqual([], self.inputs)

    def test_ce_art_requires_both_visible_regions(self):
        # The bottom right is covered by rarity and enhancement symbols.
        import cv2
        rng = np.random.default_rng(23)
        faces = [rng.integers(0, 256, (128,128,4), dtype=np.uint8)]
        image = np.zeros((1080,1920,3),np.uint8)
        tile = image[795:973,568:746]
        tile[:] = cv2.resize(faces[0][:,:,:3], (178,178))
        tile[90:,90:] = 220
        self.assertTrue(trial._ce_art(image, (657,884), faces))
        self.assertFalse(trial._ce_art(image, (657,890), faces))
        self.assertFalse(trial._ce_art(image, (657,518), faces))
        self.assertFalse(trial._ce_art(image, (657,884), [255-faces[0]]))
        tile[100:122, 16:90] = 0
        self.assertFalse(trial._ce_art(image, (657,884), faces))
        self.assertFalse(trial._ce_art(image*0, (657,884), [faces[0]*0]))

    def test_ce_art_rechecks_after_an_obstructed_match(self):
        point = (657,884)
        candidate = (point,False,.805)
        for result in (True,False):
            editor = trial._Editor.__new__(trial._Editor)
            editor.device = NS(target=lambda *a:None,slot=2)
            editor.shot,editor.templates = object(),object()
            with patch.object(party.PartyEditor, "_search",return_value=candidate), patch.object(
                    trial,"_ce_art",side_effect=[True,result]) as art, patch.object(
                    party,"find_face",return_value=candidate):
                self.assertEqual(candidate,editor._search("party.ces",((),()),(),()))
                armed,check = editor.device.armed
                self.assertEqual(armed,point)
                self.assertEqual(check(object()),result)
                self.assertEqual(art.call_count,2)

    def test_list_requires_second_fresh_match(self):
        original = ((940, 673), False, .95)
        def choose(editor):
            self.page = "party.servants"
            editor.device.slot = 4
            editor._search(self.page, ((),()), (), ())
            editor.device.tap(*original[0])
            self.page = "party.edit"
        for second in [None, ((615, 673), False, .95), ((940, 673), True, .95),
                       ((940, 673), False, .79), original]:
            self.page = "party"
            self.args["requestId"] = secrets.token_hex(16)
            with patch.object(trial._Editor, "run", choose), patch.object(
                    party.PartyEditor, "_search", return_value=original), patch.object(
                    party,"find_face",return_value=second):
                out = self.preview()
            self.assertEqual("ready" if second == original else "error", out["state"], out)
        self.assertEqual([original[0]], self.inputs)

    def test_cancel_before_preview_and_duplicate_id(self):
        self.assertEqual("cancelled", self.app.call("era.party.cancel", self.key)["state"])
        self.assertEqual("cancelled", self.preview()["state"])
        self.look.assert_not_called()
        self.args["requestId"] = secrets.token_hex(16)
        self.assertEqual("ready", self.preview()["state"])
        self.assertEqual("cancelled", self.preview()["state"])

    def test_cancel_while_editor_running(self):
        def attempt(editor):
            self.app.call("era.party.cancel", self.key)
            editor.device.tap(*self.layout.rect("party.edit.open").center)
        with patch.object(trial._Editor, "run", attempt):
            self.assertEqual("cancelled", self.preview()["state"])
        self.assertEqual([], self.inputs)

    def test_no_target_stays_on_list_and_no_ce_transfer(self):
        for action in ("_back","_moved","_take_off","_move_support"):
            self.page = "party"
            self.args["requestId"] = secrets.token_hex(16)
            def missing(editor):
                self.page = "party.servants"
                editor.device.slot = 3
                getattr(editor, action)("party.servants")
            with patch.object(trial._Editor, "run", missing):
                out = self.preview()
            self.assertEqual("error",out["state"])
            self.assertEqual("party.servants",self.page)
        self.assertEqual([],self.inputs)

    def test_account_change_cancels_tap(self):
        def stale(editor):
            with patch.object(trial,"context",return_value=("changed","CH","revision")):
                editor.device.tap(*self.layout.rect("party.edit.open").center)
        with patch.object(trial._Editor, "run", stale):
            self.assertEqual("error", self.preview()["state"])
        self.assertEqual([],self.inputs)

    def test_wrong_account_or_worker(self):
        def attempt(editor):
            self.worker.device = NS(device=NS(close=lambda:None))
            editor.device.tap(*self.layout.rect("party.edit.open").center)
        with patch.object(trial._Editor,"run",attempt):
            self.assertEqual("error", self.preview()["state"])
        self.assertEqual([],self.inputs)

    def test_callback_that_outlives_request_is_inert(self):
        late = []
        def attempt(editor):
            def delay(ident, read, keep):
                late.append(read)
                raise TimeoutError()
            with patch.object(self.app, "look", side_effect=delay):
                editor.device.tap(*self.layout.rect("party.edit.open").center)
        with patch.object(trial._Editor, "run", attempt):
            self.assertEqual("error", self.preview()["state"])
        self.assertEqual(1, len(late))
        self.assertIsInstance(late[0](self.frame), Exception)
        self.assertEqual([], self.inputs)

    def test_not_a_real_task(self):
        with self.assertRaises(ApiError):
            self.app.call("task.start", dict(id=ID, team=FILE, data=self.data))
        with self.assertRaises(ApiError):
            self.app.call("task.startQueue", dict(id=ID,entries=[dict(team=FILE,data=self.data)]))
        with patch.object(self.app.teams, "get", return_value=parse(self.data)):
            with self.assertRaises(ApiError):
                self.app._asked_team(FILE)
        self.assertEqual([], self.inputs)
        self.look.assert_not_called()

    def test_missing_consent_or_unrelated_flags(self):
        for extra in [dict(data={}), dict(data=dict(eraTrial="other")), dict(times=1),
                      dict(apples=[]), dict(team="../trial.json")]:
            result = self.app.call("era.party.preview", dict(self.args, requestId=secrets.token_hex(16), **extra))
            self.assertEqual("error", result["state"])
        self.look.assert_not_called()


if __name__ == "__main__":
    unittest.main()
