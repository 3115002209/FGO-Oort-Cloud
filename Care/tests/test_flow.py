"""No connected device. Replay original, unmodified screens through the real game loop."""
from pathlib import Path
import os

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = Path(os.environ.get("FGO_CARE_FIXTURES", ROOT / "Care" / "samples"))
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
import cv2 as cv
import numpy as np
from care import flow as f
from care import vision as v
from care.planner import Servant, Snapshot, feed_targets
from witchalice.device import to_design
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.waiting import FakeClock, Cancel, Cancelled


BASE=SAMPLES

def image(tag):
    return cv.imdecode(np.fromfile(BASE/f"wg_{tag}.png",np.uint8),1)

def loop(device):
    cl=Classifier.load('CH')
    return SimpleNamespace(device=device,classifier=cl,layout=Layout.load('CH'),templates=cl.templates,
                           cancel=Cancel(),clock=FakeClock(),log=Mock())

class Replay:
    def __init__(self,*steps):
        self.steps=list(steps)
        self.taps=[]
        self.changed()
    def changed(self):
        self.state=self.steps.pop(0)
        self.frame=to_design(image(self.state)) if self.state!="end" else None
    def screenshot(self):
        return self.frame
    def tap(self,x,y):
        self.taps.append((self.state,x,y))
        self.changed()
    def swipe(self,*args):
        raise AssertionError("Unexpected swipe")

class Logic(unittest.TestCase):
    def test_only_np5_can_cross_100_and_must_stop_at_120(self):
        self.assertIsNone(f.choose(iter(())))
        self.assertIsNone(f.choose(f.Target(i, lv, 300, "a", 4, 15)
                                   for i,lv in enumerate((89,91,99,100,102,120))))
        wanted=f.Target(2,98,300,"b",1,4)
        self.assertIs(f.choose([f.Target(1,100,300,"a",4,15),wanted]),wanted)
        self.assertIs(f.choose([f.Target(1,120,300,"a",5,15),wanted]),wanted)
        high=f.Target(1,118,300,"a",5,15)
        self.assertIs(f.choose([high,wanted]),high)

    def test_grail_candidates_require_complete_and_unique(self):
        from dataclasses import replace
        unit=Servant(1,100100,"a",5,90,90,4,bond=10,np_level=5,class_name="saber")
        copy=replace(unit, instance_id=2, level=100,cap=100)
        with self.assertRaisesRegex(RuntimeError,"多个本体"):
            f.candidates(Snapshot((unit,copy)))
        with self.assertRaisesRegex(RuntimeError,"不完整"):
            f.candidates(Snapshot((unit,),source="parsed",servants_complete=False))
        valid=Snapshot((unit,replace(copy,storage=True)),source="parsed",
                       servants_complete=False,parsed_roster_complete=True)
        self.assertEqual(f.candidates(valid),{})
        self.assertEqual(f.candidates(Snapshot((replace(unit,rarity=4),))),{})
        with self.assertRaisesRegex(RuntimeError,"宝具或羁绊"):
            f.candidates(Snapshot((replace(unit,np_level=None),)))

    def test_order(self):
        a=f.Target(1,90,300,"a",5,1)
        b=f.Target(2,98,300,"b",4,14)
        c=f.Target(3,90,300,"c",5,6)
        d=f.Target(4,92,300,"d",5,1)
        self.assertEqual(f.choose([b,a]),a)
        self.assertEqual(f.choose([b,a,c]),c)
        self.assertEqual(f.choose([c,a,b,d]),d)
        self.assertIsNone(f.choose([]))

    def test_stop_on_wrong_box(self):
        proc=loop(Mock())
        proc.device.screenshot.return_value=np.zeros((1080,1920,3),np.uint8)
        with self.assertRaises(RuntimeError):
            f.Room(proc,ROOT,True).enter()
        proc.device.tap.assert_not_called()

    def test_no_spend_without_full_scan(self):
        proc=loop(Mock())
        for lv in (89,91,99,100,102,120):
            with self.assertRaises(RuntimeError):
                f.Room(proc,ROOT,True).grail(None,f.Target(1,lv,304,"a",5,9))
        proc.device.tap.assert_not_called()

@unittest.skipUnless((BASE/"wg_current.png").exists(),"Local CN recordings only")
class Screens(unittest.TestCase):
    def setUp(self):
        self.flags=patch.object(f,'switches',return_value={"embers":True,"grails":True})
        self.flags.start()
        self.addCleanup(self.flags.stop)
        self.snapshot=Snapshot((Servant(1,601200,"Sample",2,1,25,0,
                                         np_level=5,class_name="assassin"),))
        self.enterContext(patch.object(f,"active_snapshot",return_value=self.snapshot))

    def confirmed_preview(self,room):
        # These dialog-only replays begin after a different card was selected.
        room._selected=feed_targets(self.snapshot)[601200]
        self.enterContext(patch.object(room,"_verify_feed_target"))

    def test_full_route(self):
        device=Replay("main","main","mainbar","entry","starter","current","feed",
                      "confirm3","after","max2","current","starter","entry","main")
        proc=loop(device)
        room=f.Room(proc,ROOT,True)
        # Legacy recording lacks the long press. Its full replay is in test_copies.
        room._detail_np=Mock(return_value=5)
        with patch.object(proc.classifier,'shows',return_value=True), \
             patch.object(proc.templates,'present',return_value=True), \
             patch.object(f,'has_embers',side_effect=[True,True,False]):
            room.run()
        self.assertEqual(room.used,3)
        self.assertEqual(room.cups,0)
        self.assertEqual(device.state,"main")
        self.assertEqual(len([t for t in device.taps if t[0]=="confirm3"]),1)
        self.assertEqual(device.taps[0][1:],(960,845))

    def test_grail_to_feed_one_step(self):
        device=Replay("last","over","g90","g90dlg","after","g90","entry","starter","current")
        room=f.Room(loop(device),ROOT,True)
        target=f.Target(100100,90,811,"saber",2,5)
        room._grail_ready=target  # This fixture begins after the verified full-list pass.
        sample=Servant(1,100100,"saber",5,90,90,4,bond=5,np_level=2,class_name="saber")
        with patch.object(f,"active_snapshot",return_value=Snapshot((sample,))):
            room.grail(room.read(),target)
        self.assertEqual(room.cups,1)
        self.assertIs(room.after_cup,target)
        self.assertEqual(device.state,"current")
        self.assertEqual(len([t for t in device.taps if t[0]=="g90dlg"]),1)

    def test_stronger_stored_copy_appears_before_grail_confirm(self):
        from dataclasses import replace
        device=Replay("last","over","g90","g90dlg","end")
        room=f.Room(loop(device),ROOT,True)
        target=f.Target(100100,90,811,"saber",2,5)
        room._grail_ready=target
        unit=Servant(1,100100,"saber",5,90,90,4,bond=5,np_level=2,class_name="saber")
        stronger=replace(unit,instance_id=2,np_level=5,storage=True)
        with patch.object(f,"active_snapshot",side_effect=(Snapshot((unit,)),Snapshot((unit,stronger)))):
            with self.assertRaisesRegex(RuntimeError,"主本"):
                room.grail(room.read(),target)
        self.assertEqual(room.cups,0)
        self.assertEqual(device.state,"g90dlg")
        self.assertFalse(any(t[0]=="g90dlg" for t in device.taps))

    def test_quantity_changed(self):
        device=Replay("init","confirm3","end")
        room=f.Room(loop(device),ROOT,True)
        self.confirmed_preview(room)
        with self.assertRaisesRegex(RuntimeError,"数量"):
            room.feed(room.read())
        self.assertEqual(len(device.taps),1)
        self.assertEqual(room.used,0)

    def test_disable_while_in_dialog(self):
        device=Replay("init","confirm","end")
        room=f.Room(loop(device),ROOT,True)
        self.confirmed_preview(room)
        with patch.object(f,"switches",side_effect=[{"embers":True},{"embers":False}]):
            with self.assertRaisesRegex(RuntimeError,"关闭"):
                room.feed(room.read())
        self.assertEqual(len(device.taps),1)
        self.assertEqual(room.used,0)

    def test_cancel_while_in_dialog(self):
        device=Replay("init","confirm","end")
        proc=loop(device)
        room=f.Room(proc,ROOT,True)
        self.confirmed_preview(room)
        original=device.tap
        def tap(x,y):
            original(x,y)
            proc.cancel.set()
        device.tap=tap
        with self.assertRaises(Cancelled):
            room.feed(room.read())
        self.assertEqual(len(device.taps),1)

    def test_independent_100_barrier(self):
        for tag,want in (("g90",True),("g94",True),("g100",False),("g90dlg",False),("init",False)):
            self.assertEqual(v.grail_preview(v.normal(to_design(image(tag)))),want)
        self.assertFalse(v.grail_confirm(image("confirm")))
        self.assertTrue(v.grail_confirm(image("g90dlg")))

    def test_ambiguous_swipe(self):
        def marks(tag):
            a=image(tag)
            return [f.signature(a,row) for row in v.grid(a)]
        self.assertGreater(f.overlap(marks('top'),marks('scan1')),0)
        self.assertEqual(f.overlap(marks('top'),marks('last')),-1)

    def test_full_scan_count_gate(self):
        room=f.Room(loop(Mock()),ROOT,True)
        s=Servant(1,100100,"example",5,90,90,4,bond=5,np_level=2,class_name="saber")
        data=Snapshot((s,))
        a=image("last")
        high=[(a,v.grid(a)[-1][1],811)]
        with patch.object(f,'active_snapshot',return_value=data):
            with self.assertRaisesRegex(RuntimeError,"总数"):
                room.target(high)
            room.verified_count=1
            self.assertEqual(room.target(high).sid,s.svt_id)
            room.loop._care_latest={s.name:10}
            self.assertEqual(room.target(high).bond,10)
            with self.assertRaisesRegex(RuntimeError,"不完整"):
                room.target([(a,v.grid(a)[-1][2],811)])
        with self.assertRaisesRegex(RuntimeError,"多个本体"):
            f.candidates(Snapshot((s,s)))

    def test_non_full_level(self):
        a=image("scan1")
        rows=v.grid(a)
        self.assertIsNone(rows[1][3].cap)
        self.assertEqual(rows[1][4].cap,120)
        self.assertEqual(v.grid(image("last"))[2][1].cap,90)

if __name__=="__main__":
    unittest.main()
