"""A moving, textured list with real list_shift, cancellation and no device."""
from pathlib import Path
import sys,unittest,runpy
from types import SimpleNamespace as NS
from unittest.mock import patch
root=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(root),str(root/"Care")]
make=runpy.run_path(str(root/'tests/Test-SupportSpeed.py'))['make']
from Campaign import coverage as cov
from witchalice.flows.quest import TaskError
from witchalice.waiting import Cancelled

class Continuous(unittest.TestCase):
    def setup(self, at=None, *, prepare=None):
        q=make(target=at,fast=prepare is None)
        if prepare is not None:
            prepare(q)
        self.q=q
        self.states=[]
        q.support.refresh=0
        q.support.cls='saber'
        q._class_tab=lambda *a:None
        q.templates=NS(present=lambda *a:False)
        q.layout=None
        rot=NS(app=NS(accounts=NS(active_id='demo')),account='demo')
        self.scan=cov.Sweep(q,rot,self.states.append)
        self.enterContext(patch.object(cov.support,'selected_tab',return_value='saber'))
        def scope(*args,**kw):
            ys=[y-q.device.y for y in range(316,4200,300) if 280<=y-q.device.y<=823]
            return dict(visible=len(ys),partial=1,_positions=ys)
        self.enterContext(patch('Campaign.support_speed.row_scope',side_effect=scope))
        def pos(frame):
            return 'top' if q.device.y==0 else 'bottom' if q.device.y==3300 else 'middle'
        self.enterContext(patch.object(cov,'_edge',pos))
        self.frame=q.device.screenshot()

    def test_goes_to_bottom(self):
        self.setup()
        self.assertEqual(self.scan.run(self.frame),(False,None))
        self.assertEqual(self.q.device.y,3300)
        self.assertEqual(self.states[-1]['coverage'],'continuous')
        self.assertTrue(self.states[-1]['bottom'] and self.states[-1]['top'])
        self.assertFalse(self.states[-1]['entireList'])
        self.assertEqual(self.states[-1]['distinctRows'],13)
        self.assertGreater(self.states[-1]['rowsChecked'],13)
        self.assertTrue(all(s['distinctRows'] is None for s in self.states[:-1]))
        self.assertGreater(self.states[-1]['seconds'],0)
        self.assertFalse(self.q.refreshes)
        self.assertTrue(all(0<=b-a<=cov.MAX_STEP for a,b in zip(self.q.seen,self.q.seen[1:])))

    def test_deep_hit(self):
        self.setup(3)
        self.assertEqual(self.scan.run(self.frame),(True,None))
        self.assertEqual(self.states[-1]['coverage'],'hit')
        self.assertEqual(len(self.q.selected),1)
        self.assertEqual(len(self.q.device.gestures),3)

    def share(self, match=None, skip=None):
        from Campaign.shared_sweep import Alternatives
        group = Alternatives(NS(independent=True,candidate=None))
        group.options = {1:'alternate'}
        self.scan.alternatives = group
        native = self.scan.matcher
        def select(frame):
            if self.scan.visits != skip:
                self.q._era_probe(lambda _: self.scan.visits == match)
            return native(frame)
        self.scan.matcher = select
        return group

    def test_alternate_is_only_a_hint_and_never_taps(self):
        self.setup()
        group = self.share(match=4)
        self.assertEqual(self.scan.run(self.frame),(False,None))
        self.assertEqual((group.hint,group.scanned),(1,()))
        self.assertEqual(len(self.q.device.gestures),3)
        self.assertFalse(self.q.selected)
        self.assertFalse(hasattr(self.q,'_era_probe'))

    def test_sharing_requires_every_page_and_verified_edges(self):
        for skip in (None, 2):
            self.setup()
            group = self.share(skip=skip)
            self.assertEqual(self.scan.run(self.frame),(False,None))
            self.assertEqual(self.states[-1]['coverage'],'continuous')
            self.assertEqual(group.scanned,() if skip else (1,))
            self.assertFalse(self.q.selected)
            self.assertFalse(hasattr(self.q,'_era_probe'))

    def test_discard_probe_at_cancel(self):
        self.setup()
        self.share()
        def cancelled(frame):
            self.assertTrue(hasattr(self.q,'_era_probe'))
            self.q.cancel.set()
            self.q.cancel.check()
        self.scan.matcher = cancelled
        with self.assertRaises(Cancelled):
            self.scan.run(self.frame)
        self.assertFalse(hasattr(self.q,'_era_probe'))

    def one_gap(self):
        observed=self.scan._observed
        def observed_with_gap(row):
            if self.scan.attempt==1 and self.scan.visits==4:
                row.update(unstable=True,rejected=3,rejectReason='slow')
            observed(row)
        self.scan.matcher=cov.visible_page(self.q,observed_with_gap,inspected=self.scan._inspected,
                                           guard=self.scan.check,reuse=self.scan.reuse)

    def test_rescan_reuses_return_trip_with_independent_edges(self):
        self.setup()
        self.one_gap()
        self.assertEqual(self.scan.run(self.frame),(False,None))
        last=self.states[-1]
        self.assertEqual((last['coverage'],last['attempt'],last['direction']),('continuous',2,'up'))
        self.assertEqual((last['distinctRows'],last['gaps'],last['rewindMoves']),(13,0,0))
        self.assertEqual((last['rejected'],last['rejectReason']),(3,'slow'))
        self.assertTrue(last['bottom'] and last['top'])
        self.assertEqual(self.q.device.y,0)
        self.assertTrue(all(a>=b for a,b in zip(self.q.seen[12:],self.q.seen[13:])))
        self.assertLess(len(self.q.device.gestures),30)

    def test_hit_on_return_never_travels_back_to_top(self):
        self.setup()
        q=self.q
        def find(frame,*a,**kw):
            q.seen.append(q.device.y)
            if self.scan.attempt==2 and q.device.y<3060:
                return (923,422)
        q._era_support_speed.original.__func__.__globals__['find_support']=find
        self.one_gap()
        self.assertEqual(self.scan.run(self.frame),(True,None))
        self.assertEqual(q.selected,[(923,422)])
        self.assertEqual(q.seen[-2:],[q.device.y]*2)
        self.assertGreater(q.device.y,2600)
        self.assertEqual(self.states[-1]['coverage'],'hit')
        self.assertFalse(self.states[-1]['top'])
        self.assertLess(len(q.device.gestures),16)

    def test_rewind_reports_advancing_steps_and_stops_on_account_change(self):
        self.setup()
        self.q.device.y=1800
        def observe(row):
            self.states.append(row)
            if row['rewindMoves']==2:
                self.scan.rotation.app.accounts.active_id='switched'
        self.scan.report=observe
        with self.assertRaises(TaskError):
            self.scan.run(self.q.device.screenshot())
        self.assertEqual([r['coverage'] for r in self.states],['rewinding']*3)
        self.assertEqual([r['rewindMoves'] for r in self.states],[0,1,2])
        self.assertGreater(self.states[-1]['seconds'],0)
        self.assertFalse(self.q.selected)
        self.assertEqual(len(self.q.device.gestures),2)

    def test_nonessential_page_counts_do_not_expire_confirmation(self):
        self.setup(0)
        q=self.q
        def expensive(*args,**kw):
            self.assertEqual(q.selected,[(923,466)])
            q.clock.sleep(.90,q.cancel)
            return dict(visible=2,partial=1,_positions=[316,616])
        with patch('Campaign.support_speed.row_scope',side_effect=expensive):
            self.assertEqual(self.scan.run(self.frame),(True,None))
        self.assertEqual(q.seen,[0,0])
        self.assertEqual(self.states[-1]['visible'],2)
        self.assertFalse(q.device.gestures)

    def test_slow_match_never_authorizes_a_tap(self):
        self.setup()
        q=self.q
        def slow(*args,**kwargs):
            q.clock.sleep(.75,q.cancel)
            return (923,460)
        with self.assertRaises(TaskError):
            self.selector('page',slow)(self.frame)
        self.assertEqual(self.states[-1]['rejectReason'],'slow')
        self.assertEqual(self.states[-1]['rejected'],3)
        self.assertFalse(q.selected or q.device.gestures)

    def test_settled_frames_are_shared_without_skipping_any_row(self):
        self.setup()
        q=self.q
        q.support.cls='saber'
        original=q.device.screenshot
        def read():
            q.clock.sleep(.105,q.cancel)
            return original()
        q.device.screenshot=read
        count=0
        def classify(frame):
            nonlocal count
            count+=1
            q.clock.sleep(.014,q.cancel)
            return 'support.list',1.
        q.classifier.classify=classify
        self.scan.run(self.frame)
        last=self.states[-1]
        self.assertEqual((last['coverage'],last['pages'],last['gaps']),('continuous',13,0))
        self.assertEqual(len(q.seen),13)
        self.assertLessEqual(q.device.shots-1,28)
        self.assertLessEqual(count,16)
        self.assertLess(q.clock.now(),12.)
        self.assertEqual(q.seen[-1],3300)
        self.assertIsNone(self.scan.view)
        self.assertIsNone(self.scan.checked)
        self.assertFalse(q._era_support_speed.active)

    def test_hit_requires_independent_repeat_and_never_taps_a_changed_row(self):
        for change in ('ok','mismatch','dialog','account','cancel','class'):
            with self.subTest(change=change):
                self.setup(0)
                q=self.q
                q.support.cls='saber'
                original=q.device.screenshot
                def read():
                    if len(q.seen)==1:
                        if change=='mismatch':
                            q.device.gestures.append(0)
                        elif change=='dialog':
                            q.templates.present=lambda *a:True
                        elif change=='account':
                            self.scan.rotation.app.accounts.active_id='different'
                        elif change=='cancel':
                            q.cancel.set()
                        elif change=='class':
                            self.scan.target='rider'
                    return original()
                q.device.screenshot=read
                if change=='ok':
                    self.assertEqual(self.scan.run(self.frame),(True,None))
                    self.assertEqual(len(q.seen),2)
                    self.assertEqual(len(q.selected),1)
                elif change=='mismatch':
                    self.assertEqual(self.scan.run(self.frame),(False,None))
                    self.assertTrue(q.device.gestures)
                    self.assertFalse(q.selected)
                else:
                    with self.assertRaises(Cancelled if change=='cancel' else TaskError):
                        self.scan.run(self.frame)
                    self.assertFalse(q.selected)
                self.assertIsNone(self.scan.view)
                self.assertIsNone(self.scan.checked)

    def selector(self, mode, fn):
        q=self.q
        q._era_support_speed.original.__func__.__globals__['find_support']=fn
        if mode=='full':
            return q._choose_support
        if mode=='page':
            return cov.visible_page(q,self.states.append)
        return self.scan.run

    def test_drift_discards_both_frames_and_reconfirms_new_point_twice(self):
        for mode in ('full','page','sweep'):
            with self.subTest(mode=mode):
                self.setup()
                q=self.q
                frames=[]
                def find(frame,*args,**kwargs):
                    self.assertIs(frame,q.device.last)
                    frames.append(frame)
                    return (923,[460,463,466,466][len(frames)-1])
                self.selector(mode,find)(self.frame)
                self.assertEqual(len({id(f) for f in frames}),4)
                self.assertEqual(q.selected,[(923,466)])
                self.assertFalse(q.device.gestures or q.refreshes)

    def test_motion_is_a_bounded_miss_not_an_unverified_click(self):
        for mode in ('full','page','sweep'):
            with self.subTest(mode=mode):
                self.setup()
                q=self.q
                def find(frame,*args,**kwargs):
                    if q.device.gestures:
                        return None
                    q.seen.append(frame)
                    return 923,450+len(q.seen)
                select=self.selector(mode,find)
                if mode=='page':
                    with self.assertRaises(TaskError) as exc:
                        select(self.frame)
                    self.assertTrue(cov.missed(q,exc.exception))
                    self.assertTrue(self.states[-1]['unstable'])
                    self.assertFalse(q.device.gestures)
                else:
                    self.assertEqual(select(self.frame),'busy' if mode=='full' else (False,None))
                    self.assertTrue(q.device.gestures)
                self.assertEqual(len(q.seen),6)
                self.assertFalse(q.selected)

    def test_cancel_or_superseded_frame_before_tap(self):
        for mode in ('full','page','sweep'):
            for change in ('cancel','superseded'):
                with self.subTest(mode=mode,change=change):
                    self.setup()
                    q=self.q
                    def find(frame,*args,**kwargs):
                        q.seen.append(frame)
                        return 923,460 if len(q.seen)<=2 else 468
                    def intervene(*a,**kw):
                        if len(q.seen)==2:
                            if change=='cancel':
                                q.cancel.set()
                            else:
                                q.device.screenshot()
                    q.log=intervene
                    select=self.selector(mode,find)
                    if change=='cancel':
                        with self.assertRaises(Cancelled):
                            select(self.frame)
                        self.assertFalse(q.selected)
                    else:
                        select(self.frame)
                        self.assertEqual(q.selected,[(923,468)])
                        self.assertEqual(len(q.seen),4)
                    self.assertFalse(q.device.gestures)

    def test_swallowed_tap_must_match_new_position_again(self):
        from Campaign.support_speed import _single_tap
        from types import MethodType
        self.setup()
        q=self.q
        q._leave_point = MethodType(cov.quest.QuestLoop._leave_point,q)
        _single_tap(q)
        q.device.tap=lambda x,y:q.selected.append((x,y))
        q._left=lambda key:len(q.selected)>1
        def find(frame,*args):
            q.seen.append(frame)
            return 923,480 if q.selected else 464
        self.selector('page',find)(self.frame)
        self.assertEqual(q.selected,[(923,464),(923,480)])
        self.assertEqual(len(q.seen),4)

    def test_mixed_skills_and_appends_are_read_as_two_complete_pairs(self):
        self.setup()
        q=self.q
        q.support.skills=q.support.appends=[10,10,10]
        q._era_support_speed.original.__func__.__globals__['list_display']=lambda *args:'skills'
        q._display=lambda *args:q.device.screenshot()
        pairs=[]
        def find(frame,templates,spec,pick,pictures,other=None,defer=False):
            if defer:
                return True
            self.assertIs(other,q.device.last)
            pairs.append((frame,other))
            return 923,462
        self.selector('sweep',find)(self.frame)
        self.assertEqual(len(pairs),2)
        self.assertEqual(len({id(f) for p in pairs for f in p}),4)
        self.assertEqual(q.selected,[(923,462)])

    def test_slow_or_superseded_origin_needs_a_fresh_check_before_swiping(self):
        for change in ('delayed','superseded','cancel','switch'):
            with self.subTest(change=change):
                self.setup()
                q=self.q
                def intervene(state):
                    if change=='delayed':
                        q.clock.sleep(.35,q.cancel)
                    elif change=='superseded':
                        q.device.screenshot()
                    elif change=='cancel':
                        q.cancel.set()
                    else:
                        self.scan.rotation.app.accounts.active_id='elsewhere'
                    q.classifier.classify=lambda frame: ('party',1)
                self.scan.report=intervene
                with self.assertRaises(Cancelled if change=='cancel' else TaskError):
                    self.scan.run(self.frame)
                self.assertFalse(q.device.gestures)
                self.assertFalse(q.selected)

    def test_camera_loss_during_settling_drops_cached_image(self):
        self.setup()
        q=self.q
        original=q.device.screenshot
        def camera():
            if q.device.gestures:
                raise OSError('offline capture failure')
            return original()
        q.device.screenshot=camera
        with self.assertRaises(OSError):
            self.scan.run(self.frame)
        self.assertIsNone(self.scan.view)
        self.assertIsNone(self.scan.checked)
        self.assertFalse(q._era_support_speed.active)
        self.assertFalse(q.selected)

    def test_a_hidden_row_is_not_covered_by_pixel_overlap(self):
        self.assertTrue(cov.adjacent([316,616],[301,601],315))
        self.assertFalse(cov.adjacent([316],[601],315))
        self.assertFalse(cov.adjacent([316,616],[320,620],315))
        self.assertFalse(cov.adjacent([316,616],[],315))
        self.assertFalse(cov.adjacent([316,616],[316,616],None))

    def test_stock_selector_uses_reduced_steps(self):
        self.setup()
        s=self.q._support_scroller()
        s.drag=s.step=480
        self.scan.run(self.frame)
        self.assertLessEqual(max(self.q.device.gestures),360)
        self.assertGreater(self.states[-1]['rowsChecked'],10)
        self.assertEqual(self.states[-1]['coverage'],'continuous')
        self.assertNotIn('_positions',self.states[-1])

    def measured(self):
        from Campaign.campaign import _private_method
        from Campaign.support_speed import install_speed
        def prepare(q):
            raw=type('MuMuDevice',(),{})()
            raw.kind,raw.display,raw.handle='mumu',0,1
            raw._point=lambda x,y:(x,y)
            raw.api=NS(touch_down=self.fail,touch_up=self.fail)
            scaled=NS(device=raw,_to_device=lambda point:point)
            q.device.device=scaled
            def drag(device,driver,pixels,cancel):
                self.assertIs(device,scaled)
                self.assertIs(driver,raw)
                self.assertIs(cancel,q.cancel)
                self.assertTrue(180<=pixels<=427)
                q.device.swipe((960,969),(960,969-pixels),.416)
            self.enterContext(patch.object(cov.mumu_scroll,'drag',side_effect=drag))
            self.assertTrue(cov.mumu_scroll.setup(q,_private_method))
            install_speed(q,campaign=True)
        self.setup(prepare=prepare)
        return self.q,self.q._support_scroller()

    def test_real_worker_chain_records_design_coordinates_and_guarded_touch(self):
        from Campaign.campaign import _private_method
        from witchalice_app.worker import _Watched, RecordingDevice, ScaledDevice
        from unittest.mock import Mock
        q=make(fast=False)
        raw=type('MuMuDevice',(),{})()
        raw.kind,raw.handle,raw.display,raw.size='mumu',7,1,(1600,900)
        raw.api=Mock()
        raw._point=lambda x,y:(x,y)
        raw.swipe=Mock()
        recorder=Mock()
        recorded=RecordingDevice(ScaledDevice(raw),recorder)
        q.device=_Watched(recorded,lambda _:None)
        self.assertTrue(cov.mumu_scroll.setup(q,_private_method))
        scroller=q._support_scroller()
        self.assertTrue(q._era_measured_drag(scroller))
        with patch.object(cov.mumu_scroll,'sleep'):
            scroller.swipe(420)
        recorder.swipe.assert_called_once_with((960,969),(960,549),cov.mumu_scroll.DRAG_TIME)
        self.assertEqual(raw.api.touch_down.call_count,22)
        xy=recorded.device._to_device((960,969))
        self.assertEqual(raw.api.touch_down.call_args_list[0].args,(7,1,*xy))
        raw.api.touch_up.assert_called_once_with(7,1)
        self.assertEqual(q._era_measured_moves,1)
        raw.swipe.assert_not_called()
        scroller.swipe(-230)
        self.assertEqual(recorder.swipe.call_count,2)
        raw.swipe.assert_called_once()
        recorded.recorder=Mock()
        self.assertFalse(q._era_measured_drag(scroller))
        with self.assertRaises(TaskError):
            scroller.swipe(400)
        recorded.recorder.swipe.assert_not_called()
        recorded.recorder=recorder
        recorder.swipe.side_effect=lambda *args:q.cancel.set()
        with self.assertRaises(Cancelled):
            scroller.swipe(400)
        self.assertEqual(raw.api.touch_down.call_count,22)
        raw.swipe.assert_called_once()

    def test_measured_full_sweep_checks_all_rows_with_fewer_gestures(self):
        q,s=self.measured()
        self.assertEqual(self.scan.run(self.frame),(False,None))
        seen={y for y in range(316,4200,300) if any(280<=y-offset<=823 for offset in q.seen)}
        self.assertEqual(len(seen),13)
        self.assertEqual(self.states[-1]['distinctRows'],len(seen))
        self.assertEqual(self.states[-1]['coverage'],'continuous')
        self.assertEqual(max(q.device.gestures),420)
        self.assertEqual(self.states[-1]['measuredMoves'],len(q.device.gestures))
        self.assertLessEqual(len(q.device.gestures),9)

    def test_measured_each_row_is_matchable_with_real_scroller(self):
        for target in range(316,4200,300):
            with self.subTest(target=target):
                q,_=self.measured()
                def find(frame,*args,**kw):
                    self.assertIs(q.device.last,frame)
                    q.seen.append(q.device.y)
                    y=target-q.device.y
                    return (923,y+150) if 280<=y<=823 else None
                q._era_support_speed.original.__func__.__globals__['find_support']=find
                self.assertEqual(self.scan.run(self.frame),(True,None))
                self.assertEqual(q.selected,[(923,target-q.device.y+150)])
                self.assertEqual(q.seen[-2:],[q.device.y]*2)
                self.assertEqual(self.states[-1]['gaps'],0)

    def test_drift_margin_keeps_next_unseen_anchor_visible(self):
        for y in range(280,824):
            limit=cov.forward_limit([y] if y<580 else [y-300,y])
            self.assertTrue(180<=limit<=420)
            self.assertGreaterEqual(y+297-limit-60,280)
        for wrong in [[],[300,610],[316,616,916],[279],[500,200]]:
            self.assertEqual(cov.forward_limit(wrong),315)

    def test_measured_disabled_after_gap_or_driver_change(self):
        for change in ('driver','gap'):
            q,s=self.measured()
            if change=='gap':
                self.one_gap()
            else:
                def report(row):
                    self.states.append(row)
                    if len(q.device.gestures)==3:
                        q.device.device=NS()
                self.scan.report=report
            self.scan.run(self.frame)
            self.assertEqual(max(q.device.gestures[:3]),420)
            self.assertLessEqual(max(map(abs,q.device.gestures[3:])),360)
            self.assertEqual(self.states[-1]['coverage'],'continuous')
            self.assertEqual(self.states[-1]['distinctRows'],13)

    def test_shared_camera_buffer_is_not_an_independent_confirmation(self):
        self.setup(0)
        q=self.q
        capture=q.device.screenshot
        cached=self.frame.copy()
        def alias():
            if q.device.gestures:
                return capture()
            q.device.last=cached.view()
            return q.device.last
        q.device.screenshot=alias
        self.assertEqual(self.scan.run(self.frame),(False,None))
        self.assertFalse(q.selected)
        self.assertTrue(self.states[-1]['rejected']>=3)

    def test_no_motion_does_not_claim_completion(self):
        self.setup()
        self.q.device.frozen=True
        self.assertEqual(self.scan.run(self.frame),(False,None))
        self.assertEqual(self.states[-1]['coverage'],'uncertain')
        self.assertFalse(self.states[-1]['bottom'])
        self.assertIsNone(self.states[-1]['distinctRows'])

    def test_last_row_partially_hidden_never_claims_continuity(self):
        self.setup()
        observed=self.scan._observed
        # Fill the positions from the real moving fixture, but leave a
        # clipped final badge on both attempts at the bottom.
        def read(row):
            row['_trailing']=self.q.device.y==3300
            observed(row)
        self.scan.matcher=cov.visible_page(self.q,read,inspected=self.scan._inspected,
                                           guard=self.scan.check,reuse=self.scan.reuse)
        self.scan.run(self.frame)
        last=self.states[-1]
        self.assertEqual((last['attempt'],last['coverage']),(2,'uncertain'))
        self.assertTrue(last['bottom'])
        self.assertIsNone(last['distinctRows'])
        self.assertNotIn('_trailing',last)

    def test_unknown_movement_is_not_complete(self):
        self.setup()
        orig=cov.scroll.list_shift
        def shift(a,b,*args,**kwargs):
            return None if len(args)==1 and a is not b else orig(a,b,*args,**kwargs)
        with patch.object(cov.scroll,'list_shift',shift):
            self.scan.run(self.frame)
        self.assertEqual(self.states[-1]['coverage'],'uncertain')
        self.assertGreater(self.states[-1]['gaps'],0)

    def test_stops_without_input(self):
        self.setup()
        self.scan.target='rider'
        with self.assertRaises(TaskError):
            self.scan.run(self.frame)
        self.scan.rotation.app.accounts.active_id='another'
        with self.assertRaises(TaskError):
            self.scan.run(self.frame)
        self.q.cancel.set()
        with self.assertRaises(Cancelled):
            self.scan.run(self.frame)
        self.assertFalse(self.q.device.gestures)
        self.assertFalse(self.q.selected)

if __name__=='__main__':
    unittest.main(verbosity=2)
