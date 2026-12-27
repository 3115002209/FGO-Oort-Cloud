"""CN level-cap result and returned EXP. No live device or player data."""
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

import numpy as np

from care import flow, vision as v
from care.flow import Room
from witchalice.waiting import Cancel, Cancelled, FakeClock


def frame(*keys):
    image = np.zeros((900, 1600, 3), np.uint8)
    for key in keys:
        x, y, right, bottom = v.COORDS[key]
        image[y:bottom, x:right] = v.REFS[key]
    return image


def stock(count, row=7):
    """Synthetic CH inventory with a single lit cell. No saved captures."""
    from test_materials import inventory
    from test_grail import digits
    a=inventory()
    for key in ("choose","feedTitle","allClasses","filterOff","status"):
        x,y,r,b=v.COORDS[key]
        a[y:b,x:r]=v.REFS[key]
    if count:
        x,y=1370,round(369+68.75*row)
        a[y-14:y+14,x-22:x+22]=0
        a[y-25:y-18,x-15:x+15]=(120,150,230)
        width=sum(11 if d=="1" else 17 for d in str(count))-3
        digits(a,count,x-width//2,y-9)
    return a


class EmberResult(unittest.TestCase):
    def setUp(self):
        self.device = Mock()
        self.loop = SimpleNamespace(device=self.device, clock=FakeClock(), cancel=Cancel(), log=Mock())
        self.room = Room(self.loop, Path('.'), True)
        self.refund = frame('refundTitle', 'refundClose')
        self.done = frame('stats', 'limit', 'tap')
        self.feed = frame('feedTitle', 'again')
        # Keep only the white lettering, replacing the chromatic background.
        x,y,r,b = v.COORDS['tap']
        glyphs = self.done[y:b,x:r].min(axis=2)
        self.done[y:b,x:r] = np.stack((glyphs, glyphs, np.full_like(glyphs, 255)), axis=2)

    def test_close_refund_once_then_advance_without_resubmitting(self):
        self.assertIsNone(v.find(self.done, 'tap'))
        self.assertEqual(v.screen(self.done), 'result')
        self.device.screenshot.side_effect = [self.refund]*4 + [self.done]*2 + [self.feed]
        self.assertIs(self.room.result(), self.feed)
        self.assertEqual([c.args for c in self.device.tap.call_args_list],
                         [(961, 844), (954, 1010)])
        self.assertEqual(self.room._refund_pending,1)

    def test_two_submissions_one_refund_keeps_full_budget_and_reports_net(self):
        from test_materials import sample
        def screen(n,confirm=False):
            a=sample(n,confirm)
            for key in (("feedDlg","ok") if confirm else ("feedTitle","again","ready","go","gain")):
                x,y,r,b=v.COORDS[key]
                a[y:b,x:r]=v.REFS[key]
            return a
        before,after=stock(88),stock(56)
        preview,dialog,empty=screen(20),screen(20,True),screen(0)
        room=self.room
        room.returned=3
        target=SimpleNamespace(servant=SimpleNamespace(svt_id=101))
        room.scan=Mock(return_value=(before,SimpleNamespace(x=164,y=325,cap=None),None))
        room._unchanged_card=Mock(return_value=before.copy())
        room._unfinished=Mock(return_value=True)
        room._feed_target=Mock(return_value=target)
        room._main_copies=Mock(return_value={101:target})
        room._verify_feed_target=Mock()
        room._within_budget=Mock(side_effect=[True,True,True,False])
        room.back=Mock()
        self.device.screenshot.side_effect=[
            preview,preview,dialog,dialog,self.done,self.done,preview,
            preview,dialog,dialog,self.refund,self.refund,self.refund,self.done,self.done,empty,
            after,after.copy()]
        with patch.object(flow,"switches",return_value={"embers":True}), \
             patch.object(flow,"match_card",return_value=True), \
             patch.object(flow,"spend",wraps=flow.spend) as charges, \
             patch.object(flow,"report") as report:
            room._run_list(before)
        self.assertEqual(charges.call_args_list,[call(None,"embers",20)]*2)
        self.assertEqual((room.used,room.returned,room._refund_pending),(40,3,0))
        record=self.loop.log.call_args.kwargs
        self.assertEqual((record["embers"],record["emberRefunded"],record["emberNet"]),(40,8,32))
        texts=[c.args[1] for c in report.call_args_list]
        self.assertIn("出现退回，净消耗未核实",texts[-2])
        self.assertIn("已提交种火 40 张，已核实退回 8 张，净消耗 32 张",texts[-1])
        self.assertEqual(self.device.tap.call_count,9)
        room.back.assert_called_once()

    def test_unreadable_stale_or_impossible_counts_do_not_claim_a_refund(self):
        after=stock(56)
        bad=after.copy()
        bad[838:864,1348:1392]=0
        self.assertIsNone(flow._ember_stock(bad))
        self.assertIsNone(flow._ember_stock(after//2))
        self.assertEqual(sum(flow._ember_stock(stock(0))),0)
        for first,second in ((after,after),(after,stock(55)),(bad,None),(stock(56,6),None),
                             (stock(68),None),(stock(48),None),(stock(47),None)):
            room=self.room
            room.used=room._refund_at=40
            room._last_batch=20
            room._refund_pending=1
            room._stock_before=flow._ember_stock(stock(88))
            self.device.screenshot.reset_mock()
            self.device.screenshot.return_value=second
            with patch.object(flow,"switches",return_value={"embers":True}):
                room._reconcile_refund(first,0,0)
            self.assertEqual(self.device.screenshot.call_count,int(second is not None))
            self.assertEqual((room.used,room._ember_refunded,room._refund_pending),(40,0,1))
            self.assertIsNone(room._ember_net)
            self.device.tap.assert_not_called()

    def test_pending_refund_never_allows_an_extra_tap_or_bypasses_revocation(self):
        room=self.room
        room.used=room._refund_at=40
        room._last_batch=20
        room._refund_pending=1
        room._stock_before=flow._ember_stock(stock(88))
        with patch.object(flow,"switches",return_value={"embers":False}), \
             self.assertRaisesRegex(RuntimeError,"已关闭自动养成"):
            room._reconcile_refund(stock(56),0,0)
        self.device.screenshot.assert_not_called()
        self.device.tap.assert_not_called()
        self.assertEqual((room.used,room._refund_pending,room._ember_net),(40,1,None))

    def test_fallback_requires_all_anchors(self):
        for key in ('limit','stats','tap'):
            a = self.done.copy()
            x,y,r,b = v.COORDS[key]
            a[y:b,x:r] = 0
            self.assertIsNone(v.result_tap(a), key)
        self.assertIsNone(v.result_tap(self.done // 2))
        self.assertIsNone(v.refund_close(frame('refundClose')))
        self.assertIsNone(v.refund_close(frame('refundTitle')))

    def test_portrait_under_left_of_title_does_not_hide_prompt(self):
        x,y,r,b = v.COORDS['limit']
        self.done[y:b,x:x+270] = 0
        self.assertEqual(v.result_tap(self.done), (795,842))
        self.done[y:b,x+295:r] = 0
        self.assertIsNone(v.result_tap(self.done))

    def test_transition_to_confirmation_or_cancel_never_taps(self):
        for first in (self.refund,self.done):
            self.device.screenshot.side_effect = [first,frame('feedDlg','ok'),Cancelled()]
            with self.assertRaises(Cancelled):
                self.room.result()
            self.device.tap.assert_not_called()

    def test_fast_prompt_once_then_new_result(self):
        self.room.used=12
        prompt=frame('tap')
        self.device.screenshot.side_effect=[prompt]*4+[self.done]*2+[self.feed]
        start=self.loop.clock.now()
        self.assertIs(self.room.result(),self.feed)
        self.assertLess(self.loop.clock.now()-start,1.5)
        self.assertEqual([t.args for t in self.device.tap.call_args_list],[(954,1010)]*2)

    def test_prompt_requires_bright_consecutive_frames_without_modal(self):
        self.room.used=12
        prompt=frame('tap')
        for middle in (frame(),frame('tap','feedDlg'),frame('tap','grailOk'),prompt//2,
                       frame('tap','refundClose'),frame('tap','limit'),frame('feedDlg','ok')):
            self.device.screenshot.side_effect=[prompt,middle,middle,prompt,Cancelled()]
            with self.assertRaises(Cancelled):
                self.room.result()
            self.device.tap.assert_not_called()

    def test_slow_loading_still_rechecks_prompt_rapidly(self):
        self.room.used=12
        shots=iter([frame(),frame('tap'),frame('tap'),frame('tap'),self.done,self.done,self.feed])
        times=[]
        def read():
            if not times:
                self.room.wait(25)
            times.append(self.loop.clock.now())
            return next(shots)
        self.device.screenshot.side_effect=read
        self.assertIs(self.room.result(),self.feed)
        self.assertLess(times[2]-times[1],.2)
        self.assertEqual([t.args for t in self.device.tap.call_args_list],[(954,1010)]*2)

    def test_confirmation_timeout_retains_wait_and_never_retries(self):
        self.room.used=12
        self.device.screenshot.return_value=frame('feedDlg','ok')
        start=self.loop.clock.now()
        with self.assertRaisesRegex(RuntimeError,'不会再次提交'):
            self.room.result()
        self.assertGreaterEqual(self.loop.clock.now()-start,96*.55)
        self.device.tap.assert_not_called()

    def test_grail_requires_two_matching_new_caps_even_after_animation(self):
        from test_grail import digits
        self.room.after_cup=SimpleNamespace(level=100)
        gold=(0,220,255)
        result=frame('tap')
        result[650:795,490:1110]=255
        for x in (37,77,121,165):
            result[653:698,678+x:678+x+35]=gold
        digits(result,102,904,734,49,gold)
        grail=frame('grailTitle','again')
        self.device.screenshot.side_effect=[frame(),frame('tap'),self.done,grail,result,Cancelled()]
        with self.assertRaises(Cancelled):
            self.room.result(cup=True)
        self.device.tap.assert_not_called()
        self.room.after_cup.level=102
        self.device.screenshot.side_effect=[result,result,Cancelled()]
        with self.assertRaises(Cancelled):
            self.room.result(cup=True)
        self.device.tap.assert_not_called()
        self.room.after_cup.level=100
        self.device.screenshot.side_effect=[result,result,grail]
        self.assertIs(self.room.result(cup=True),grail)
        self.device.tap.assert_called_once_with(954,1010)

    def test_final_grail_clears_its_slot_only_after_a_verified_120(self):
        from test_grail import digits
        gold=(0,220,255)
        result=frame('tap')
        result[650:795,490:1110]=255
        for x in (37,77,121,165):
            result[653:698,678+x:678+x+35]=gold
        digits(result,120,904,734,49,gold)
        empty=frame("grailTitle","grailEmpty","empty","close")
        self.room.after_cup=SimpleNamespace(level=118)
        self.device.screenshot.side_effect=[empty,empty.copy(),Cancelled()]
        with self.assertRaises(Cancelled):
            self.room.result(cup=True)
        self.device.tap.assert_not_called()
        fresh=empty.copy()
        self.device.screenshot.side_effect=[result,result.copy(),empty,fresh]
        self.assertIs(self.room.result(cup=True),fresh)
        self.device.tap.assert_called_once_with(954,1010)

    def test_reject_reused_or_changed_empty_slot(self):
        empty=frame("grailTitle","grailEmpty","empty","close")
        for changed in (empty, frame("grailTitle","again"), frame("grailTitle","grailEmpty","empty")):
            self.device.screenshot.side_effect=[changed]
            with self.assertRaises(RuntimeError):
                self.room._empty_after_last_cup(empty)
        self.device.tap.assert_not_called()
