"""Offline synthetic native teams. Run runtime/python.exe -B tests/Test-LoanGroup.py."""
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'Care')]
import engine
engine.prepare(ROOT)

from witchalice.files.team import parse
from Campaign.campaign import _NAMES, TEAM_FILE
from Campaign.loan_group import compatible
from Campaign.reserves import _replace
from Campaign.rotation import Candidate, _Draft
from Campaign.shared_sweep import Alternatives


def draft(name='A', *, level=100, np=5, cls=62, score=16, mlb=True):
    loan = dict(level=level, np=np, skills=[10,10,10], appends=[0]*5, limit=4,
                ceLevel=1, ceMlb=mlb, bond=10, fou=0,
                board=dict(squares=[1,2], grand=[1], stats=[[7,1,cls]]))
    proof = dict(version=1, turns=1, verified=True, classScore=cls, grandScore=score, attackBonus=100)
    if mlb:
        proof['grandMlb'] = True
    return _Draft(format='witchalice.team', version=1, name=name, server='CH',
                  quest=dict(war=407, id=4000842), party='grand', supportPlace=2,
                  servants=['A','B','C','D','E','F'], ces=['CE',None,None,None,None,None],
                  support=dict(servant='B', otherwise='stop', checkLevel=True, checkNp=True,
                               checkSkills=True, grand=dict(normal='CE'), limitRefresh=False),
                  sim=dict(units=[{}, loan, {}, {}, {}, {}], boards='account', known=[None]*6),
                  supportProof=proof, master=dict(equip='MC', level=1),
                  plan=dict(waves=[dict(turns=[dict(do=[dict(skill=[2,1])], np=[2])])]),
                  run=dict(times=1, apples=[]))


def candidate(data):
    return Candidate(data['name']+'.json', data, parse(data), True)


class Cases(unittest.TestCase):
    def setUp(self):
        self.a = draft()
        self.b = draft('B', level=120, np=4, cls=61, score=13)

    def compare(self, expected, *, left=None, right=None, first=None, second=None):
        left = left or candidate(self.a)
        right = right or candidate(self.b)
        first = self.a if first is None else first
        second = self.b if second is None else second
        self.assertIs(compatible(left, right, first, second), expected)
        self.assertIs(compatible(right, left, second, first), expected)

    def test_only_allowed_differences(self):
        self.b['sim']['units'][1].update(bond=9, ceMlb=False)
        self.b['supportProof']['attackBonus'] = 90
        del self.b['supportProof']['grandMlb']
        before = deepcopy((self.a, self.b))
        self.compare(True)
        self.assertEqual((self.a, self.b), before)
        self.a.edit = True
        self.compare(False)
        self.b.edit = True
        self.compare(True)
        self.compare(False, first=dict(self.a), second=dict(self.b))

    def test_effective_reserves(self):
        def changed(source, name):
            new = deepcopy(source)
            new.edit = True
            new['servants'][4] = name
            new['sim']['known'][4] = dict(name=name, level=20)
            new['sim']['units'][4] = None
            return new
        first = changed(self.a, 'G')
        second = changed(self.b, 'G')
        self.compare(False, first=first)
        self.compare(True, first=first, second=second)
        self.compare(False, first=first, second=changed(self.b, 'H'))
        second['sim']['known'][4]['level'] = 21
        self.compare(False, first=first, second=second)
        second['sim']['known'][4]['level'] = 20
        # Even coordinated edits cannot change the approved battle core.
        first['servants'][0] = second['servants'][0] = 'H'
        self.compare(False, first=first, second=second)

    def test_five_loan_thresholds_keep_shared_scan_after_reserve_padding(self):
        card = SimpleNamespace(level=55, np_level=3, ascension=2)
        for initial in (None, [], [dict(name='A', level=90)]):
            with self.subTest(known=initial):
                teams = [draft(str(i), level=100+i*5, np=5-i) for i in range(5)]
                for team in teams:
                    if initial is None:
                        del team['sim']['known']
                    else:
                        team['sim']['known'] = deepcopy(initial)
                saved = deepcopy(teams)
                items = [candidate(team) for team in teams]
                rotation = SimpleNamespace(candidate=items[0], candidates=items, index=0,
                                           swept=set(), independent=False, reserve_data={})
                def options():
                    return {k: (v.level, v.np) for k, v in Alternatives(rotation).options.items()}

                expected = {i: (100+i*5, 5-i) for i in range(1, 5)}
                self.assertEqual(options(), expected)
                for pos, name in ((5, 'G'), (6, 'H')):
                    for item in items:
                        current = rotation.reserve_data.get(item.file, item.data)
                        updated = _Draft(_replace(current, [pos], [(name, card, 8)]))
                        updated.edit = True
                        rotation.reserve_data[item.file] = updated
                    self.assertEqual(options(), expected)
                self.assertEqual(teams, saved)
                # One divergent reserve must not block the other loans.
                rotation.reserve_data[items[4].file]['servants'][5] = 'I'
                self.assertEqual(options(), {k: v for k, v in expected.items() if k != 4})
                # Even the same unapproved front-row change in *all* drafts
                # must fail comparison against each originally saved team.
                for updated in rotation.reserve_data.values():
                    updated['sim']['known'][0] = dict(name='A', level=91)
                self.assertFalse(options())

    def test_other_fields_must_match(self):
        for path, value in [
            (('support','grand','normal'), 'CE2'), (('support','grand','reward'), 'CE2'),
            (('support','friendsOnly'), True), (('sim','units',1,'skills',0), 8),
            (('sim','units',1,'ceLevel'), 2), (('sim','units',1,'limit'), 3),
            (('sim','units',1,'fou'), False), (('sim','units',0,'np'), 3),
            (('sim','pillarN'), 3), (('master','level'), 2), (('ces',0), 'CE2'),
            (('servants',5), 'G'), (('quest','id'), 4000843), (('editParty',), True),
            (('run','times'), 3), (('plan','waves',0,'turns',0,'np'), [1]),
            (('plan','waves',0,'turns',0,'do',0,'skill'), [2,2]),
            (('futureExtension',), {'unrecognised':True}),
        ]:
            with self.subTest(path=path):
                altered = deepcopy(self.b)
                target = altered
                for key in path[:-1]:
                    target = target[key]
                target[path[-1]] = value
                self.compare(False, right=candidate(altered), second=altered)

    def test_independent_proofs(self):
        for change in (
            lambda d: d.pop('supportProof'),
            lambda d: d['supportProof'].update(verified=False),
            lambda d: d['supportProof'].update(turns=2),
            lambda d: d['supportProof'].update(classScore=True),
            lambda d: d['supportProof'].update(grandScore=17),
            lambda d: d['supportProof'].update(unknown=1),
            lambda d: d['supportProof'].pop('grandMlb'),
            lambda d: d['sim']['units'][1].update(ceMlb=False),
            lambda d: d['sim']['units'][1].update(level=99),
            lambda d: d['sim']['units'][1].update(np=0),
            lambda d: d['sim']['units'][1].update(board={'extra':1}),
            lambda d: d['sim']['units'][1].update(bond=True),
            lambda d: d['sim']['units'][1].update(appends=[0,10,0,0,0]),
            lambda d: d['sim']['units'][1].update(panelAtk={'value':10000}),
            lambda d: d['support'].update(checkAppends=True),
            lambda d: d['support'].update(checkSkills=False),
            lambda d: d.update(server='JP'),
            lambda d: d.update(eraReviewRequired=True),
        ):
            a, b = deepcopy(self.a), deepcopy(self.b)
            # Same invalid setting on both sides must not pass by equality.
            for data in (a,b):
                change(data)
            with self.subTest(line=change.__code__.co_firstlineno):
                self.compare(False, left=candidate(a), right=candidate(b), first=a, second=b)

    def test_ordinary_ce(self):
        for data in (self.a,self.b):
            del data['support']['grand'], data['supportProof']['grandMlb']
            data['support'].update(ce='CE', maxLimitBreak=True)
            data['supportProof']['grandScore'] = 0
            data['sim']['units'][1]['board'].update(grand=[], stats=[])
            data['party'] = 1
        self.compare(True)
        self.b['sim']['units'][1]['ceMlb'] = False
        self.compare(False)
        self.b['support']['maxLimitBreak'] = False
        self.compare(False)  # native pick must still be identical

    def test_stale_or_special_candidate(self):
        right = candidate(self.b)
        self.compare(False, right=replace(right, one_turn=False))
        self.compare(False, right=replace(right, file=TEAM_FILE))
        stale = deepcopy(self.b)
        stale['sim']['units'][1]['level'] = 110
        self.compare(False, right=right, second=stale)
        self.compare(False, right=right, second={})
        for name in _NAMES:
            self.b['name'] = name
            self.compare(False)


if __name__ == '__main__':
    unittest.main()
