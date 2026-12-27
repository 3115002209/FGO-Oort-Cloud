"""Native worker integration with two saved teams, no emulator or account access."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import json
import sys
import tempfile
import threading
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start

entry = Start.prepare()
from Campaign import rotation, rotation_party, campaign
from witchalice.flows import quest
from witchalice.waiting import FakeClock, Cancel, Cancelled
from witchalice_app import worker
from witchalice_app.api_error import ApiError

ID = 'offline:rotation'


class Cases(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.base = base = Path(temp)
        (base/'teams').mkdir()
        self.files = ['A.json', 'B.json']
        self.entries = []
        self.originals = []
        for i, file in enumerate(self.files):
            data = json.loads((campaign.BASE/campaign.TEAM_FILE).read_text(encoding='utf-8-sig'))
            data['name'] = file[:-5]
            if not i:
                data['support']['servant'] = data['servants'][1] = '坂田金时'
                data['servants'][0] = '光之高扬斯卡娅'
                data['plan']['waves'][0]['turns'][0]['do'].pop(0)
            text = json.dumps(data, ensure_ascii=False)
            (base/'teams'/file).write_text(text, encoding='utf-8')
            self.originals.append(text)
            self.entries.append(dict(team=file, here=True, times=4, apples=['gold']))
        self.app = app = Start.offline(entry, base)
        self.addCleanup(app.close)
        app.store.put_device(dict(id=ID, status='connected', kind='demo', name='fixture'))
        self.device = worker.Worker(ID, None, app.store,
                                    on_finished=app._finished, on_ended=app._task_ended)
        app.workers[ID] = self.device
        self.device.device = SimpleNamespace(size=(1920,1080), device=SimpleNamespace(close=lambda:None))
        self.hit = False
        self.buttons = []
        self.handles = []
        self.started = []
        self.moves = []
        self.reloads = []
        self.held = threading.Event()
        self.release = threading.Event()
        self.addCleanup(self.release.set)
        self.enterContext(patch.object(worker, 'run_quest', self.simulate))
        self.enterContext(patch.object(app, '_fetch_growth'))
        self.enterContext(patch.object(app, '_note_sortied'))
        self.enterContext(patch.object(app, 'known_bond', return_value=[]))
        self.enterContext(patch.object(app, 'cost_limit', return_value=(None, None)))
        # No live roster/history, gestures, classifier or care spending.
        self.enterContext(patch.object(quest.QuestLoop, '_known_capped', lambda *args:None))
        self.enterContext(patch.object(app, '_bond_calculated'))
        self.payload = dict(id=ID, entries=self.entries, shutdown=False,allowEdit=True,
                            expectedAccount=app.accounts.active_id,
                            expectedScope=rotation.context(app, ID)[2],
                            expectedStamps={f:app.teams.stamp(f) for f in self.files})

    def test_reject_changed_inputs(self):
        for changes in (dict(allowEdit=False),dict(allowEdit=1),dict(expectedStamps={}),
                        dict(expectedAccount='different'),dict(expectedStamps=dict.fromkeys(self.files, -1))):
            with self.assertRaises(ApiError):
                self.app.call('era.rotation.start',dict(self.payload,**changes))
        def badges(app):
            return dict(accountId=app.accounts.active_id,server='CH',names=['光之高扬斯卡娅'])
        run=rotation.Rotation(self.app, ID, self.entries, False)
        run.authorize(self.payload,badges)
        self.assertEqual(run.known_top, {'光之高扬斯卡娅'})
        self.assertFalse(self.started)

    def test_shared_budget_cannot_silently_override_second_team(self):
        for mismatched in (dict(times=0), dict(times=4.0), dict(times=True), dict(times=3),
                           dict(here=False), dict(teapot=True), dict(stormpod=True),
                           dict(leftoverAp=True), dict(apples=[]), dict(apples=['blue'])):
            with self.subTest(mismatch=mismatched), self.assertRaises(ApiError):
                self.app.call('era.rotation.start',dict(self.payload,entries=[
                    self.entries[0], dict(self.entries[1], **mismatched)]))
        with self.assertRaises(ApiError):
            rotation.plan(self.app,[dict(e, times=0, leftoverAp=True) for e in self.entries])
        self.assertFalse(self.started)

    def test_confirmation_rejects_reimport_same_account_even_before_first_task(self):
        row = self.app.accounts.get(self.app.accounts.active_id)
        for change in (dict(userId=101),dict(createdAt='recreated'),
                       dict(lastImport={'at':'2026-05-03T05:30:00'})):
            with self.subTest(change=change),patch.object(self.app.accounts,'get',return_value={**row,**change}):
                with self.assertRaises(ApiError):
                    self.app.call('era.rotation.start', self.payload)
        for token in (None, 1, '', 'other'):
            with self.assertRaises(ApiError):
                self.app.call('era.rotation.start',dict(self.payload,expectedScope=token))
        self.assertFalse(self.started)
        self.assertFalse(self.status()['active'])

    def test_unchanged_key_cannot_transfer_handoff_to_another_profile_or_device(self):
        r=rotation.Rotation(self.app,ID,self.entries,False)
        r.authorize(self.payload)
        row = self.app.accounts.get(self.app.accounts.active_id)
        with patch.object(self.app.accounts, 'get', return_value=dict(row,userId='5' * 6)):
            with self.assertRaises(ApiError): r.advance(dict(runs=1))
            with self.assertRaises(quest.TaskError): r.guard()
        with patch.object(self.device, 'device', SimpleNamespace()):
            with self.assertRaises(ApiError): r.advance(dict(runs=1))
        self.assertEqual((r.runs,r.index), (0,0))
        self.assertFalse(self.started)

    def test_final_segment_never_falls_back_to_unlimited_ap(self):
        r=rotation.Rotation(self.app,ID,self.entries,False)
        r.authorize(self.payload)
        r.runs=3
        for count in (1, 2, -1, False, None):
            with self.assertRaises(ApiError):
                r.advance(dict(runs=count))
        self.assertEqual((r.runs,r.index),(3,0))
        self.assertFalse(self.started)

    def status(self):
        return self.app.call('era.rotation.status', dict(id=ID))

    def wait_done(self):
        until = time.monotonic()+12
        while time.monotonic() < until:
            task = self.app.store.device(ID).get('task') or {}
            if not self.status()['active'] and task.get('status') not in rotation.BUSY:
                return task
            time.sleep(.015)
        self.fail(str(self.app.store.device(ID).get('task'))[:700])

    def simulate(self, *args, **kw):
        loop = quest.QuestLoop(*args, **kw)
        self.started.append((loop.team.name, loop.team.times, loop.support.name,
                             loop.team.edit_party, loop.team.plan))
        self.handles.append(loop)
        loop.device = SimpleNamespace(screenshot=lambda: object())
        loop.templates = SimpleNamespace(present=lambda *a:False)
        loop.classifier = SimpleNamespace(classify=lambda frame:('support.list', 1.0))
        loop.readers = SimpleNamespace(spec={'support': {}}, ap=lambda frame: None)
        loop.clock = FakeClock(0)
        loop._level_order = lambda frame: frame
        loop._class_tab = lambda *a: None
        loop._support_scroller = lambda: SimpleNamespace(
            move=lambda direction:(self.moves.append(direction) is None,None))
        loop._refresh = lambda: self.reloads.append(True) or len(self.reloads) > 1
        loop._choose_support = campaign._private_method(loop, '_choose_support',
            find_support=lambda *a, **k:None, support_pictures=lambda *a:None,
            list_display=lambda *a:None)
        if self.hit and loop.team.name == 'B':
            scene = 'support.list'
            loop.classifier.classify = lambda frame: (scene,1.0)
            loop._choose_support = campaign._private_method(loop, '_choose_support',
                find_support=lambda *a, **k:(900,400), support_pictures=lambda *a:None,
                list_display=lambda *a:None, row_levels=lambda *a:{})
            def select(point, *args, **kw):
                nonlocal scene
                self.buttons.append('B.match')
                scene = 'party'
            def leave(button,*a,**kw):
                nonlocal scene
                self.buttons.append(button)
                if button == 'party.start':
                    scene = 'drops'
                elif button == 'run.again.no':
                    scene = 'quest.list'
                else:
                    raise AssertionError(button)
            def tap(key,*a):
                nonlocal scene
                assert key == 'drops.next'
                scene = 'run.again'
            def verify(loop, *args):
                self.buttons.append('B.verified')
                loop._rotation_verified = True
            loop._leave_point, loop._leave, loop._tap = select, leave, tap
            loop._team_party = lambda s:s
            loop._party = lambda s:True
            loop._read_cards = lambda:None
            loop._teapot = lambda *a:None
            loop._again_ap = lambda *a:None
            with patch.object(rotation_party,'_verify',verify):
                return loop.run()
        # Hold the last candidate until the real task.stop signal arrives.
        if len(self.started) == getattr(self,'pause_at',3):
            self.held.set()
            self.release.wait(8)
            loop.cancel.check()
            raise quest.TaskError('wait.timeout', 'simulated timeout')
        if len(self.started) == 1:
            loop.log('run', runs=1, of=loop.team.times)
            loop.result.runs = 1
        return loop.run()

    def test_status_vector_requires_current_task_and_explicit_binding(self):
        self.pause_at = 1
        self.app.call('era.rotation.start', self.payload)
        self.assertTrue(self.held.wait(6))
        try:
            log = self.handles[0].log
            request = dict(id=ID, includeVector=True,
                           expectedAccount=self.payload['expectedAccount'],
                           expectedScope=self.payload['expectedScope'])
            def status(**changes):
                return self.app.call('era.rotation.status', dict(request, **changes))
            self.assertNotIn('lastRunVector', status())
            log('support', name='private', level=108, np=4, skills=[8, 10, 9], refreshes=0)
            log('screen', id='party')
            log('battle', screen='battle.cards', turn=1, wave=(1, 1))
            log('screen', id='results')
            log('bond', levels=[dict(level=6)] + [None]*4, next=[723] + [None]*4)
            log('screen', id='drops')
            self.assertNotIn('lastRunVector', status())
            log('run', runs=1, of=4)
            self.assertNotIn('lastRunVector', self.status())
            record = self.device._era_record
            expected = [1, 1, 108, 4, 8, 10, 9, 0, 6] + [None]*4 + [723] + [None]*4
            self.assertEqual(status()['lastRunVector'], expected)
            self.assertNotIn('lastRunVector', record.row)
            saved = json.loads(record.path.read_text(encoding='utf8'))
            self.assertTrue(saved)
            self.assertFalse(any('lastRunVector' in item or 'last_vector' in item for item in saved))
            status()['lastRunVector'][2] = 0
            self.assertEqual(status()['lastRunVector'], expected)
            for changes in (dict(expectedAccount='other'), dict(expectedScope='other'),
                            dict(includeVector=1), dict(extra=True)):
                with self.assertRaises(ApiError):
                    status(**changes)
            with patch.object(self.device, 'device', object()):
                with self.assertRaises(ApiError):
                    status()
            log('run', runs=3, of=4)
            self.assertNotIn('lastRunVector', status())
        finally:
            self.app.call('task.stop', dict(id=ID))
            self.release.set()
            self.wait_done()
        self.assertEqual(status(), {'active': False})

    def test_page_then_sweep_before_refresh(self):
        self.pause_at=5
        visited=[]
        def fake_scan(job,frame):
            visited.append(job.loop.team.name)
            self.assertFalse(self.reloads)
            job.report(dict(phase='sweep',pages=30,gaps=0,top=True,bottom=True,coverage='continuous'))
            return False,None
        with patch('Campaign.coverage.Sweep.run',fake_scan):
            response=self.app.call('era.rotation.start',dict(self.payload,scan='hybrid'))
            self.assertEqual(response['phase'],'page')
            self.assertTrue(self.held.wait(10),self.app.store.device(ID).get('task'))
            self.assertEqual([s[0] for s in self.started],['A','B','A','B','A'])
            self.assertEqual(visited,['A','B'])
            self.assertEqual(self.reloads,[True,True])
            self.assertEqual(self.status()['phase'],'page')
            self.assertEqual(self.status()['cycle'],2)
            for item in self.status()['candidates']:
                self.assertEqual(item['lastSweep']['cycle'],1)
                self.assertEqual(item['lastSweep']['coverage'],'continuous')
            self.app.call('task.stop',dict(id=ID))
            self.release.set()
            self.wait_done()

    def test_worker_changes_entire_team(self):
        self.payload['scan']='full'
        response = self.app.call('era.rotation.start', self.payload)
        self.assertEqual(response['file'], 'A.json')
        self.assertEqual([i['support'] for i in response['candidates']],['坂田金时','美杜莎(Saber)'])
        if not self.held.wait(10):
            self.fail(str(self.app.store.device(ID).get('task'))[:800])
        status = self.status()
        self.assertEqual((status['index'],status['cycle'],status['runs']), (0,2,1))
        self.assertEqual([(a,b,d) for a,b,c,d,e in self.started],
                         [('A',4,True),('B',3,True),('A',3,True)])
        self.assertTrue(self.started[0][2].startswith('坂田金时'))
        self.assertTrue(self.started[1][2].startswith('美杜莎(Saber)'))
        self.assertNotEqual(self.started[0][4],self.started[1][4])
        self.assertIn(-1, self.moves)
        self.assertEqual(self.reloads, [True,True])
        self.app.call('task.stop', dict(id=ID))
        for _ in range(100):
            if self.app.store.device(ID)['task']['status'] == 'stopping':
                break
            time.sleep(.01)
        self.release.set()
        self.assertEqual(self.wait_done()['status'], 'stopped')
        self.assertEqual(len(self.started),3)
        self.assertEqual(self.app._queues, {})
        for file, text in zip(self.files, self.originals):
            self.assertEqual((self.base/'teams'/file).read_text('utf-8'),text)

    def test_match_uses_remaining_budget_and_stops(self):
        self.enterContext(patch.object(campaign.support, 'selected_tab',
                                      side_effect=lambda *a:self.handles[-1].support.cls))
        self.hit = True
        for item in self.entries:
            item['times'] = 2
        self.app.call('era.rotation.start',self.payload)
        task = self.wait_done()
        self.assertEqual((task['status'],task['ended'],task['team'],task['runs']),
                         ('done','done','B.json',1), task.get('error'))
        self.assertEqual(self.buttons,['B.match','B.verified','party.start','run.again.no'])
        visible = Start.history(self.app)
        self.assertEqual([(r['team'],r['runs']) for r in visible if r['team']=='B.json'], [('B.json',1)])
        self.assertFalse(Start.history(self.app,legacy=True))
        self.assertTrue(self.app.recent_runs(ID, task['started'])['tasks'])
        self.assertNotIn('eraOwner',self.app.recent_runs(ID,task['started'])['tasks'][0])
        self.assertEqual(len(self.started),2)
        self.assertEqual(self.moves,[])
        self.assertFalse(self.reloads)

    def test_both_miss_refresh_once_without_scrolling(self):
        self.payload["scan"]="page"
        state=self.app.call('era.rotation.start',self.payload)
        self.assertEqual(state['scan'],'page')
        self.assertTrue(self.held.wait(10),self.app.store.device(ID).get('task'))
        self.assertEqual([x[0] for x in self.started],['A','B','A'])
        self.assertEqual(self.moves,[])
        self.assertEqual(self.reloads,[True,True])  # cooldown, then a single successful update
        self.assertEqual(self.status()['cycle'],2)
        self.assertEqual(self.status()['searched'],[])
        self.app.call('task.stop',dict(id=ID))
        self.release.set()
        self.wait_done()

    def test_alternative_hint_hands_off_before_any_tap(self):
        r=rotation.Rotation(self.app,ID,self.entries,False)
        r.authorize(self.payload)
        r.phase='sweep'
        loop=SimpleNamespace(cancel=Cancel(),device=SimpleNamespace(screenshot=lambda:None),
            classifier=SimpleNamespace(classify=lambda frame:('support.list',1)),
            bond_full=False,to_feed=False,to_swap=False,ended_early=False)
        self.assertEqual(r.miss(loop,SimpleNamespace(hint=1)),rotation.NEXT)
        self.assertEqual((r.index,r.pending_index,r.phase,r.independent),(0,1,'page',True))
        with patch.object(r,'launch') as launch:
            r.advance(dict(runs=1))
            launch.assert_called_once()
            self.assertEqual((r.index,r.runs,r.pending_index),(1,1,None))
        self.assertFalse(self.started)
        self.assertFalse(self.buttons)
        self.assertFalse(self.reloads)

    def test_shared_sweep_does_not_skip_an_interleaved_different_core(self):
        r=rotation.Rotation(self.app,ID,self.entries,False)
        r.authorize(self.payload)
        r.phase='sweep'
        r.candidates.append(r.candidates[0])
        loop=SimpleNamespace(cancel=Cancel(),device=SimpleNamespace(screenshot=lambda:None),
            classifier=SimpleNamespace(classify=lambda frame:('support.list',1)),log=lambda *a,**k:None,
            bond_full=False,to_feed=False,to_swap=False,ended_early=False,
            support=SimpleNamespace(name='B'),_refresh=lambda:self.reloads.append(True) or True)
        self.assertEqual(r.miss(loop,SimpleNamespace(hint=None,scanned=(2,))),rotation.NEXT)
        self.assertEqual((r.swept,r.misses,r.pending_index),({0,2},2,1))
        self.assertFalse(self.reloads)
        with patch.object(r,'launch'):
            r.advance(dict(runs=0))
            self.assertEqual(r.index,1)
            self.assertEqual(r.miss(loop),rotation.NEXT)
            self.assertEqual(self.reloads,[True])
            self.assertEqual((r.swept,r.misses,r.phase),(set(),0,'page'))

    def test_refill_and_fallback_guard(self):
        for item in self.entries:
            item['times'] = 0
        rotation_session = rotation.Rotation(self.app,ID,self.entries,False)
        self.assertEqual(rotation_session.options['apples'],['gold'])
        loop = SimpleNamespace(cancel=Cancel(),device=SimpleNamespace(screenshot=lambda:None),
            classifier=SimpleNamespace(classify=lambda frame:('support.list',1)),bond_full=[1])
        with self.assertRaises(quest.TaskError) as caught:
            rotation_session.miss(loop)
        self.assertEqual(caught.exception.code,'bond.care')
        loop.cancel.set()
        with self.assertRaises(Cancelled):
            rotation_session.miss(loop)
        self.assertEqual(rotation_session.misses,0)

    def test_validate(self):
        for changes in (dict(team='A.json'), dict(apples=['quartz']), dict(apples=['gold','gold']),
                        dict(here=1), dict(team='../b.json'), dict(data={})):
            with self.assertRaises(ApiError):
                self.app.call('era.rotation.start', dict(self.payload,
                    entries=[self.entries[0],dict(self.entries[1], **changes)]))
        with self.assertRaises(ApiError):
            self.app.call('era.rotation.start', dict(self.payload,entries=self.entries[:1]))
        with self.assertRaises(ApiError):
            self.app.call('era.rotation.start', dict(self.payload,entries=[dict(self.entries[0], times=True), self.entries[1]]))
        self.assertFalse(self.status()['active'])
        self.assertFalse(self.started)

    def test_no_rotation_for_other_failure(self):
        def fail(*a, **kw):
            raise quest.TaskError('support.none','party mismatch')
        with patch.object(worker,'run_quest',fail):
            self.app.call('era.rotation.start', self.payload)
            task=self.wait_done()
            self.assertEqual((task['status'],task['ended']), ('failed','support.none'))
            self.assertEqual(task['team'],'A.json')
            self.assertEqual(self.status(),{'active':False})


if __name__ == '__main__':
    unittest.main(verbosity=2)
