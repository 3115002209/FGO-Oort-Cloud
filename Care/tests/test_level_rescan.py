"""Synthetic list replay. No device, account, confirmation or private image."""
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np

from care import flow as f, vision as v
from care.planner import Servant, Snapshot
from witchalice.waiting import Cancel, FakeClock


class LevelRescan(unittest.TestCase):
    def setUp(self):
        self.device=Mock()
        loop=SimpleNamespace(device=self.device,log=Mock(),clock=FakeClock(),cancel=Cancel())
        self.room=f.Room(loop,Path(__file__).resolve().parents[2],True)
        self.room.log=Mock()
        self.flags=dict(embers=True,grails=True)
        self.units=[Servant(i+1,1000+i,f"Unit {i}",4,80,80,4,bond=5,np_level=2,
                            class_name="caster") for i in range(49)]
        self.units[0]=replace(self.units[0],rarity=5,level=90,cap=90)
        self.rows={}
        self.indices={}
        self.enterContext(patch.object(f,"active_snapshot",side_effect=lambda *_:Snapshot(tuple(self.units))))
        self.enterContext(patch.object(f,"switches",return_value=self.flags))
        self.enterContext(patch.object(f,"has_embers",return_value=True))
        self.enterContext(patch.object(v,"grid",side_effect=lambda a:self.rows[id(a)]))
        self.enterContext(patch.object(v,"screen",return_value="list"))
        self.enterContext(patch.object(v,"shows",return_value=True))
        self.enterContext(patch.object(v,"find",return_value=None))
        def identify(root,a,x,y):
            return self.units[self.indices[id(a),x,y]].svt_id
        self.enterContext(patch.object(f,"identify_card",side_effect=identify))
        self.enterContext(patch.object(f,"match_card",side_effect=lambda *a:identify(*a[:-1])==a[-1]))
        self.budget=self.enterContext(patch.object(f,"check_enhancement_budget"))
        self.spend=self.enterContext(patch.object(f,"spend"))
        self.top=self.page(0,0)
        self.middle=self.page(32,2,unknown=(22,))
        self.bottom=self.page(64,4)
        self.check=self.page(64,4)
        self.start=self.page(0,0)
        self.down=self.page(23,1)
        self.lower=self.page(46,3)
        self.end=self.page(64,4)

    def page(self,offset,start,*,unknown=()):
        # Seven logical rows. Use actual thumb pixels and row signatures.
        a=np.zeros((900,1600,3),np.uint8)
        a[252+offset:789+offset,1258:1271]=255
        rows=self.rows[id(a)]=[]
        for k in range(3):
            number=start+k
            y=325+178*k
            a[y-49:y-21,99:1224]=np.random.default_rng(number).integers(
                0,255,size=(28,1125,3),dtype=np.uint8)
            row=[]
            for col in range(7):
                i=number*7+col
                x=164+167*col
                self.indices[id(a),x,y]=i
                row.append(v.Card(x,y,None if i in unknown else self.units[i].cap,col))
            rows.append(row)
        return a

    def scan(self,*after):
        self.device.screenshot.side_effect=[self.middle,self.bottom,*after]
        return self.room.scan(self.top)

    def full(self):
        return self.scan(self.check,self.start,self.down,self.lower,self.end)

    def tearDown(self):
        self.device.tap.assert_not_called()
        self.spend.assert_not_called()
        self.assertEqual(self.room.cups,0)

    def test_only_fresh_pass_can_supply_grail_proofs(self):
        self.middle=self.page(32,2,unknown=(22,23))
        self.room._targets=self.room._selected=self.room._grail_ready=object()
        with patch.object(self.room,"_audit_copies",wraps=self.room._audit_copies) as audit:
            page,card,high=self.full()
        self.assertEqual(audit.call_count,2)
        self.assertIs(page,self.end)
        self.assertIsNone(card)
        self.assertIsNone(self.room._selected)
        self.assertIsNone(self.room._targets)
        self.assertIsNone(self.room._grail_ready)
        self.assertEqual(self.room.verified_count,49)
        self.assertEqual(len(high),1)
        self.assertIs(high[0][0],self.start)
        self.assertEqual(self.room.target(high).sid,self.units[0].svt_id)
        self.budget.assert_called_once_with(None,"grails",1)
        moves=[call.args for call in self.device.swipe.call_args_list]
        self.assertEqual(len(moves),6)
        self.assertLess(moves[2][1][1],moves[2][0][1])
        self.assertEqual(moves[0][0],moves[3][0])
        self.assertLess(moves[3][1][1],moves[0][1][1])

    def test_short_rescan_drag_below_touch_threshold(self):
        # Both short drags land on the original page, including their
        # settled reads. The last retry must move and still overlap.
        page,card,high=self.scan(self.check,self.start,*([self.start]*4),
                                 self.down,self.lower,self.end)
        self.assertIs(page,self.end)
        self.assertIsNone(card)
        self.assertEqual(self.room.verified_count,49)
        moves=[call.args for call in self.device.swipe.call_args_list][3:]
        self.assertEqual(len(moves),5)
        for (start,end,duration),delta in zip(moves,[28,28,43,43,43]):
            self.assertAlmostEqual(end[1]-start[1],1.2*delta,delta=1)

    def test_remaining_unknown_after_one_rescan_stops_without_a_grail(self):
        self.lower=self.page(46,3,unknown=(24,))
        self.down=self.page(23,1,unknown=(24,))
        with self.assertRaisesRegex(RuntimeError,"等级不明 1"):
            self.full()
        self.assertEqual(self.device.swipe.call_count,6)
        self.assertEqual(self.room.verified_count,0)
        self.assertIsNone(self.room._grail_ready)

    def test_newly_read_unfinished_main_returns_for_ordinary_feed_checks(self):
        self.units[22]=replace(self.units[22],level=15,cap=40)
        row=self.rows[id(self.down)][2]
        row[1]=replace(row[1],cap=None,unfinished=(15,40),np_level=2)
        page,card,high=self.scan(self.check,self.start,self.down)
        self.assertIs(page,self.down)
        self.assertEqual(card,row[1])
        self.assertIsNone(high)
        self.assertIsNone(self.room._selected)
        self.assertEqual(self.room.verified_count,0)

    def test_several_unknowns_do_not_trigger_a_rescan(self):
        self.middle=self.page(32,2,unknown=(22,23,24))
        with self.assertRaisesRegex(RuntimeError,"等级不明 3"):
            self.scan()
        self.assertEqual(self.device.swipe.call_count,2)

    def test_unverified_main_is_not_an_ocr_retry(self):
        row=self.rows[id(self.middle)][1]
        row[2]=replace(row[2],cap=None,unfinished=(1,40))
        with self.assertRaisesRegex(RuntimeError,"未确认主本 1"):
            self.scan()
        self.assertEqual(self.device.swipe.call_count,2)

    def test_capped_duplicate_with_no_unique_main_blocks_rescan(self):
        self.units[1]=replace(self.units[0],instance_id=2)
        row=self.rows[id(self.top)][0]
        row[1]=replace(row[1],cap=90)
        with self.assertRaisesRegex(RuntimeError,"等级不明 1"):
            self.scan()
        self.assertEqual(self.device.swipe.call_count,2)
        self.budget.assert_not_called()

    def test_verified_lower_copy_requires_a_second_complete_proof(self):
        self.units[1]=replace(self.units[0],instance_id=2,level=1,cap=40,ascension=0)
        for a in (self.top,self.start):
            row=self.rows[id(a)][0]
            row[1]=replace(row[1],cap=None,unfinished=(1,40))
        with patch.object(f,"_copy_cap",wraps=f._copy_cap) as proof:
            _,_,high=self.full()
        self.assertEqual(proof.call_count,2)
        self.assertEqual(self.room.target(high).sid,self.units[0].svt_id)

    def test_conflicting_preview_is_not_an_ocr_retry(self):
        self.room.capped_previews=[object()]
        with self.assertRaisesRegex(RuntimeError,"预览冲突 1"):
            self.scan()
        self.assertEqual(self.device.swipe.call_count,2)

    def test_disabled_grails_keep_the_previous_skip_after_feed(self):
        self.flags["grails"]=False
        self.room.used=1
        page,card,high=self.scan()
        self.assertIs(page,self.bottom)
        self.assertIsNone(card)
        self.assertIsNone(high)
        self.assertEqual(self.room.verified_count,0)
        self.budget.assert_not_called()

    def test_spent_budget_does_not_start_another_scan(self):
        self.room.used=1
        self.budget.side_effect=f.DailyLimitReached("limit")
        page,card,high=self.scan()
        self.assertIs(page,self.bottom)
        self.assertIsNone(card)
        self.assertIsNone(high)
        self.assertTrue(self.room._budget_stop)
        self.assertEqual(self.device.swipe.call_count,2)

    def test_moved_list_before_restart_blocks_the_rewind(self):
        with self.assertRaisesRegex(RuntimeError,"底部已变化"):
            self.scan(self.page(62,4))
        self.assertEqual(self.device.swipe.call_count,2)

    def test_batch_change_blocks_the_next_drag(self):
        def guard():
            if self.device.swipe.call_count==3:
                raise RuntimeError("导入批次已变化")
        with patch.object(self.room,"_check_batch",side_effect=guard), \
             self.assertRaisesRegex(RuntimeError,"批次已变化"):
            self.scan(self.check,self.start)
        self.assertEqual(self.device.swipe.call_count,3)

    def test_gap_then_wrong_rewind_fails_closed(self):
        gap=self.page(23,4)
        with self.assertRaisesRegex(RuntimeError,"回退后位置或内容已变化"):
            self.scan(self.check,self.start,gap,self.page(0,1))
        self.assertEqual(self.room.verified_count,0)
        self.assertEqual(self.device.swipe.call_count,5)

    def test_changed_overlap_still_vetoes_a_grail(self):
        row=self.rows[id(self.down)][0]
        row[6]=replace(row[6],cap=90)
        with self.assertRaisesRegex(RuntimeError,"重叠行"):
            self.scan(self.check,self.start,self.down)
        self.assertEqual(self.room.verified_count,0)
        self.assertIsNone(self.room._grail_ready)
