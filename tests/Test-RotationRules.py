"""Source-only regression tests. Native parser, COST and screen I/O are test doubles.

Run with python -I -B tests/Test-RotationRules.py, without the bundled runtime.
All catalogs, imports, account settings and files are synthetic and temporary.
"""
from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
import json
from pathlib import Path
import sys
import tempfile
from types import MethodType, SimpleNamespace as NS
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "Care")]

from care import settings, integration


class Invalid(Exception):
    pass


@dataclass
class Team:
    name: str
    servants: tuple
    support: object
    plan: object
    quest: object
    support_place: int | None = 2
    server = "CH"
    party = master = 1
    ces = grand_ces = ()
    swap_on = swap_auto = swap = swap_skip = swap_first = edit_party = False
    lanterns: tuple = ()
    bond_ignore: tuple = ()
    bond_stop: bool = True


def parse(data):
    names = tuple(data["servants"])
    raw = data["plan"]["waves"][0]["turns"][0]
    turn = NS(np=True, conditions=False, exits=False, branches=False, wait=False, picks=False, do=(),
              used=raw.get("used", ()))
    return Team(data["name"], names, NS(servant=names[1], first=False, ce_only=False),
                NS(waves=[[turn]]), NS(war=1, id=2))


def passengers(team):
    return tuple(i for i in (5, 6) if i not in team.plan.waves[0][0].used)


class Loop:
    """Native-like generic MAX reports even permanent max. Hook must filter only allowed SSRs."""
    def __init__(self, team):
        self.team = team
        self.to_feed, self.bond_full, self.max_seen = set(), [], set()
        self._known_capped([1, 2], [1, 2])

    def _name(self, p):
        return self.team.servants[p-1]

    def _own_places(self):
        return (1, 3, 4, 5, 6)

    def _known_capped(self, places, seen):
        self._generic_max(places)

    def _generic_max(self, places):
        for p in places:
            if self.lanterns[p-1]:
                self.to_feed.add(p)
            else:
                self.bond_full.append(p)

    def _bond_max(self, screen):
        self._generic_max([self._own_places()[i] for i in self.max_seen])

    def _note_results(self, kind, read):
        pass

    def forbidden(self, *args, **kw):
        raise AssertionError("device or spend")

    _handle = _feed = _make_room = _read_bond = _note_max = run = forbidden


class App:
    def known_bond(self, team):
        return [dict(place=p, name=n, level=self.levels[n], cap=15 if self.levels[n] >= 10 else 10,
                     max=self.levels[n] == 15)
                for p, n in enumerate(team.servants, 1) if p != team.support_place and n in self.levels]


class RotationRules(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(cls.enterClassContext(tempfile.TemporaryDirectory())).resolve()
        # The safety module imports both the action module and its classes.
        actions = NS(Actor=object, CommandSpell=object)
        modules = {
            "witchalice": NS(__version__="0.5.3"),
            "witchalice.files.team": NS(TeamError=Invalid, parse=parse, passengers=passengers),
            "witchalice.flows.quest": NS(REFRESH_WAIT=1, TaskError=Invalid, BOX_ROOMS=(), QuestLoop=Loop),
            "witchalice.waiting": NS(Cancelled=Invalid),
            "witchalice.battle": NS(act=actions),
            "witchalice.battle.act": actions,
            "witchalice_app.app": NS(App=App),
            "witchalice_app.api_error": NS(ApiError=Invalid),
            "witchalice_app.tasks_api": NS(TasksApi=object),
            "Campaign.campaign": NS(_NAMES=(), _figures=lambda root, sid: True),
            "care.bondbanner": NS(install=lambda: None, guard=lambda loop,read:read),
            "care.grail_vision": NS(), "care.max_face": NS(capped_id=None),
            "cv2": NS(), "numpy": NS(), "care.vision": NS(),
            "care.faces": NS(identify_card=None, match_card=None, match_coin=None, match_portrait=None),
            "care.materials": NS(count_embers=None, has_embers=None),
        }
        cls.enterClassContext(patch.dict(sys.modules, modules))
        from Campaign import rotation, substitution
        cls.rotation, cls.substitution = rotation, substitution
        integration.install(cls.root)

    def save(self, path, value):
        f = self.root / path
        f.parent.mkdir(exist_ok=True, parents=True)
        f.write_text(json.dumps(value), "utf-8")

    def setUp(self):
        # A/B/C are SSRs. S is support. R is a low star in both saved teams.
        stars = dict(A=5, S=4, B=5, C=5, R=4, K=2, E=4, F=1, G=2, H=5)
        self.ids = {n: 101 + i for i, n in enumerate(stars)}
        self.save("assets/atlas/support/CN/servants.json", [[sid,n,"saber",stars[n]] for n,sid in self.ids.items()])
        self.save("assets/data/servant_info_CH.json",
                  {n:{"SN":sid, "class":"saber", "star":stars[n]} for n,sid in self.ids.items()})
        self.save("assets/atlas/userdata/CN/servants.json",
                  {sid:[n,"saber",stars[n]] for n,sid in self.ids.items()})
        key = self._testMethodName
        self.save("config/accounts.json", dict(activeId=key))
        self.folder = self.root / "config/accounts" / key
        self.source = self.folder / "sniffs/toplogin-20250101-101010.parsed.json"
        bonds = dict(A=15, S=15, R=8, K=1, E=8, F=7, G=6, H=8)
        cards = [dict(id=sid,svtId=sid,lv=70,np=3,limitCount=4,status=0,storage=False)
                 for n,sid in self.ids.items()]
        self.save(self.source, dict(summary=dict(servants=len(cards),salvaged=False), servants=cards,
                                    collection=[dict(svtId=self.ids[n],friendshipRank=v) for n,v in bonds.items()]))
        app = self.app = App()
        app.data_dir = self.root / "config"
        app.accounts = NS(active_id=key, account_dir=lambda k:self.root/"config/accounts"/k,
                          get=lambda k:{"server":"CH"})
        self.files = {n+".json":dict(name=n, servants=list("ASBCRK"), ces=["ce"]*6,
                                    plan=dict(waves=[dict(turns=[{}])])) for n in "xy"}
        app.QUEUE_MAX, app._queues = 4, {}
        app.teams = NS(stamp=lambda f:1, read=lambda f:deepcopy(self.files[f]), get=self.files.get)
        app.store = NS(device=lambda d:{})
        app._known = app.store.device
        app._idle = lambda s:None
        def validate(file,data):
            self.assertEqual(len(data["servants"]),6)
            self.assertTrue(all(data["servants"]))
            return parse(data)
        app._asked_team = validate
        app.levels = {}
        app.workers = {"offline":NS()}
        app._worker = app.workers.get
        self.limit = 120
        app.cost_limit = lambda *args:(self.limit, "level")
        app._cost = lambda d:dict(unknown=[] if len(d["servants"])==6 and all(d["servants"]) else ["missing"],
                                  total=100+sum({"R":12,"K":4,"E":12,"F":3,"G":4}.get(n,0)
                                                         for n in d["servants"][4:]))
        self.started = []
        app.start_task = lambda *a, **kw:self.started.append(kw)

    def start(self, single=True, **updates):
        files = list(self.files)[:1 if single else 2]
        args = dict(id="offline", single=single, entries=[dict(team=f,times=5) for f in files],
                    expectedAccount=self.app.accounts.active_id,allowEdit=True,
                    expectedScope=self.rotation.context(self.app,"offline")[2], expectedStamps=dict.fromkeys(files,1))
        return self.rotation.dispatch(self.app, "era.rotation.start", {**args,**updates})

    def test_saved_team_quartz_blocked_before_rotation(self):
        self.files["y.json"]["run"] = {"apples": ["quartz"]}
        with self.assertRaises(Invalid) as issue:
            self.start(single=False)
        self.assertIn("era.quartz", issue.exception.args)
        self.assertFalse(self.started)

    def test_default_fifteen_can_run_but_never_spend(self):
        settings.update_settings({"lanterns":True}, app=self.app)
        team = parse(self.files["x.json"])
        self.app.known_bond(team)
        loop = Loop(team)
        self.assertFalse(loop.bond_full or loop.to_feed or loop.lanterns[0])
        top = dict(level=15,cap=15,max=True)
        loop._note_results("bond", ([None]*5, [top,top,None,dict(level=9),None]))
        loop._bond_max(None)
        self.assertEqual(set(loop.bond_full), {5})
        self.assertEqual(loop._era_nine, {5})
        self.assertFalse(loop.to_feed or loop.lanterns[0] or loop.lanterns[2])
        self.assertNotIn(2,loop._care_ids)

    def test_fresh_explicit_pause_persists_and_cannot_be_overridden_by_other_switch(self):
        settings.update_settings({"post":{"nine":"pause", "at15":"replace"}}, app=self.app)
        self.assertEqual(settings.status(self.app)["post"]["nine"], "pause")
        self.app.levels["R"] = 9
        self.assertFalse(self.substitution.enabled(NS(allow_edit=True, stopped=False, app=self.app,
                         account=self.app.accounts.active_id, candidates=[]), {"nine"}))
        with self.assertRaises(Invalid):
            self.start()
        self.assertFalse(self.started)

    def test_final_cap_banner_never_opens_a_lantern_or_makes_a_permanent_record(self):
        settings.update_settings({"lanterns":True}, app=self.app)
        self.app.levels["B"] = 14
        team = parse(self.files["x.json"])
        self.app.known_bond(team)
        loop = Loop(team)
        self.assertFalse(loop.lanterns[2])
        loop._note_results("bond", ([None]*5, [None,dict(max=True),None,None,None]))
        loop._bond_max(None)
        self.assertFalse(loop.to_feed or loop.bond_full)
        self.assertEqual(loop._care_latest_ids[self.ids["B"]],14)
        self.assertNotIn(self.ids["B"],settings._scope(self.app).known(integration._catalog(self.root)))
        loop._note_results("bond", ([None]*5, [None,dict(level=14,cap=14,max=True),None,None,None]))
        self.assertIn(3,loop.bond_full)
        self.assertFalse(loop.to_feed)

    def test_five_star_explicit_pause_and_high_star_only_replace(self):
        settings.update_settings({"post":{"at15":"pause"}}, app=self.app)
        with self.assertRaises(Invalid):
            self.start()
        self.files["x.json"]["servants"] = list("RSBCAK")
        settings.update_settings({"post":{"at15":"replace", "nine":"pause"}}, app=self.app)
        self.start()
        self.assertEqual(self.started[0]["data"]["servants"], list("RSBCEK"))

    def test_same_name_borrowed_in_other_team_is_untouched(self):
        self.app.levels["R"] = 9
        self.files["y.json"]["servants"] = list("ARBCEK")
        status = self.start(single=False)
        self.assertEqual(len(status["replacements"]),1)
        self.assertEqual(status["replacements"][0]["file"],"x.json")
        r = self.app.workers["offline"]._era_rotation
        self.assertNotIn("y.json",r.reserve_data)
        self.assertEqual(r.candidates[1].team.servants[1],"R")

    def test_fill_two_vacancies_with_cost_fallback(self):
        original = self.files["x.json"]
        original["servants"] = original["servants"][:4]
        self.limit = 107
        status = self.start()
        self.assertTrue(status["single"])
        self.assertEqual(self.started[0]["data"]["servants"], list("ASBCFG"))
        self.assertTrue(self.started[0]["data"].edit)
        self.assertEqual(status["replacements"][0]["cost"], 107)
        self.assertEqual(len(original["servants"]), 4)
        self.assertEqual(self.started[0]["data"]["ces"], original["ces"])

    def test_shared_low_stars_all_teams_and_preserve_existing_reserve(self):
        self.app.levels["R"] = 9
        self.files["y.json"]["servants"][5] = None
        status = self.start(single=False)
        self.assertEqual(len(status["replacements"]), 2)
        r = self.app.workers["offline"]._era_rotation
        self.assertEqual(r.reserve_data["x.json"]["servants"], list("ASBCEK"))
        self.assertEqual(r.reserve_data["y.json"]["servants"], list("ASBCEF"))
        self.assertEqual(self.files["x.json"]["servants"], list("ASBCRK"))
        self.assertEqual(self.files["y.json"]["servants"][4:], ["R", None])

    def test_decline_without_permission_or_cost_and_reject_combat_slots(self):
        self.app.levels["R"] = 9
        data = self.files["x.json"]
        with self.assertRaises(Invalid):
            self.start(allowEdit=False)
        self.limit = 101
        with self.assertRaises(Invalid):
            self.start()
        self.limit = 120
        data["plan"]["waves"][0]["turns"][0]["used"] = [5]
        with self.assertRaises(Invalid):
            self.start()
        data["servants"][0], data["servants"][4] = "R", "A"
        with self.assertRaises(Invalid):
            self.start()
        self.assertFalse(self.started)

    def result(self, r, *, revoke=False):
        team = parse(self.started[-1]["data"])
        self.app.known_bond(team)
        q = Loop(team)
        q._note_results("bond", ([None]*5, [None,None,None,dict(level=9,cap=10,max=False),None]))
        self.app.levels[team.servants[4]] = 9
        r.worker._task_state = {"team": r.candidate.file}
        q.log = MethodType(lambda worker, *args, **kwargs:None, r.worker)
        q.result, q.to_swap, q.ended_early = NS(runs=2), {}, False
        q.cancel, q.clock = NS(check=lambda:None), NS(sleep=lambda *args:None)
        q.classifier = NS(classify=lambda frame:("quest.list",1))
        q.templates = NS(present=lambda f,name:name=="quest.last")
        shots = []
        def capture():
            shots.append(None)
            if len(shots)==2 and revoke:
                settings.update_settings({"post":{"nine":"pause", "at15":"replace"}}, app=self.app)
            return object()
        q.device = NS(screenshot=capture)
        answer = self.substitution.after_results(q)
        self.assertEqual(len(shots),2)
        return answer

    def test_revocation_after_settlement_cannot_relaunch_even_with_other_rule_enabled(self):
        self.start()
        r = self.app.workers["offline"]._era_rotation
        self.assertFalse(self.result(r,revoke=True))
        self.assertIsNone(r.pending_nine)
        self.assertEqual(len(self.started),1)

    def test_shared_result_can_replace_again_without_touching_saved_teams(self):
        self.app.levels["R"] = 9
        self.start(single=False)
        r = self.app.workers["offline"]._era_rotation
        self.assertTrue(self.result(r))
        self.assertEqual(r.pending_nine,(r.candidate.file,2,{"E":"nine"}))
        r.advance({"team":r.candidate.file,"runs":2})
        self.assertEqual(self.started[-1]["times"], 3)
        for file in self.files:
            self.assertEqual(r.reserve_data[file]["servants"], list("ASBCFK"))
            self.assertEqual(self.files[file]["servants"], list("ASBCRK"))

    def test_single_changes_after_result_with_original_budget(self):
        self.start()
        r = self.app.workers["offline"]._era_rotation
        self.assertTrue(self.result(r))
        r.advance({"team":r.candidate.file,"runs":2})
        self.assertEqual(self.started[-1]["times"],3)
        self.assertEqual(self.started[-1]["data"]["servants"],list("ASBCEK"))
        self.assertEqual(self.files["x.json"]["servants"],list("ASBCRK"))


if __name__ == "__main__":
    unittest.main()
