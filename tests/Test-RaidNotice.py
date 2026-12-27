"""Generated text and a fake party display. No account, emulator or game images."""
from pathlib import Path
import sys
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start
Start.prepare()
sys.path.insert(0, str(ROOT / "tests"))
from Preview import _team
from Campaign import raid_notice as notice
from witchalice.files.team import parse
from witchalice.flows.quest import QuestLoop, TaskError
from witchalice.layout import Layout
from witchalice.vision.readers import Readers
from witchalice.waiting import Cancel, Cancelled, FakeClock
import cv2 as cv
import numpy as np


def party():
    return np.full((1080,1920,3), (50,120,85), np.uint8)


def panel(title="编制限制", first="在本关卡中，", second="可最多选择6骑冠位从者进行编队",
          button="关闭", shift=0):
    image = party()
    image[50:1030,240:1680] = (145,85,40)
    cv.rectangle(image,(770+shift,855),(1150+shift,945),(235,)*3,-1)

    def line(text, mid, color, center=960):
        if not text:
            return
        sizes = [20 if c=="，" else 40 if c.isdigit() else 56 for c in text]
        pos = center - sum(sizes)//2
        for c,glyph,space in zip(text,notice._render(text),sizes):
            x,y,w,h = cv.boundingRect(glyph)
            width = 8 if c=="，" else space-8
            height = 18 if c=="，" else 48
            mask = cv.resize(glyph[y:y+h,x:x+w],(width,height),interpolation=cv.INTER_NEAREST)
            left = pos + (space-width)//2
            image[mid+24-height:mid+24,left:left+width][mask>0] = color
            pos += space

    line(title,145,(55,220,245))
    line(first,510,(240,)*3)
    line(second,570,(240,)*3)
    line(button,900,(5,)*3,960+shift)
    return image


def new_loop(screens, *, conflict=None, server="CH", pillar=True, quest=4000825):
    data = dict(_team(),server=server)
    if quest is not None:
        data["quest"]={"id":quest,"war":407,"name":"Offline","ap":40}
    display = NS(last=None,tap=Mock())
    sequence = iter(screens)
    def read():
        display.last = next(sequence)
        return display.last
    display.screenshot = Mock(side_effect=read)
    templates = NS(present=lambda frame,name: name in ("party.title","party.start",conflict))
    classifier = NS(templates=templates,classify=lambda _:("party",1.))
    loop = QuestLoop(display,Layout.load("CH"),classifier,Readers.load("CH"),parse(data),Cancel(),
                     clock=FakeClock(0),pillar=pillar)
    loop.support_listed = loop._era_support_checked = True
    loop._team_party = Mock(side_effect=AssertionError("native party action"))
    loop._party = Mock(side_effect=AssertionError("master outfit action"))
    return loop


@unittest.skipUnless(sys.platform=="win32", "Windows system font")
class Notice(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.screen = panel()

    def test_exact_text_and_single_button(self):
        self.assertEqual(notice.close_point(self.screen),(960,900))
        extra = self.screen.copy()
        cv.rectangle(extra,(390,860),(720,940),(245,)*3,-1)
        text = self.screen.copy()
        cv.rectangle(text,(650,665),(1150,710),(255,)*3,-1)
        for other in (extra, text, party(), panel(title="编制说明"), panel(first="在该关卡中，"),
                      panel(first="在本关卡中"), panel(second="可最少选择6骑冠位从者进行编队"),
                      panel(button="退出"), panel(button="确认"), panel(button="")):
            self.assertIsNone(notice.close_point(other))
        for count in "012345789":
            self.assertIsNone(notice.close_point(panel(second=f"可最多选择{count}骑冠位从者进行编队")))
        with patch.object(notice,"_font",return_value=None):
            self.assertIsNone(notice.close_point(self.screen))

    def test_native_party_entry_and_start_here(self):
        for quest in (4000825,None):
            q = new_loop([self.screen.copy(),self.screen.copy(),self.screen.copy(),party(),party()],quest=quest)
            self.assertIsNone(q._handle("party",self.screen,True,False))
            q.device.tap.assert_called_once_with(960,900)
            self.assertEqual(q.device.screenshot.call_count,5)
            q._party.assert_not_called()
            self.assertTrue(q._era_support_checked)
            with self.assertRaisesRegex(TaskError,"再次出现"):
                q._handle("party",self.screen,False,False)
            q.device.tap.assert_called_once()
            with self.assertRaisesRegex(AssertionError,"native party action"):
                q._handle("party",party(),False,False)

    def test_confirmation_must_be_fresh_and_unambiguous(self):
        shared = self.screen.copy()
        for screens in ([self.screen], [shared,shared.view()], [shared,panel(shift=6)],
                        [shared,panel(button="退出")], [shared,party()]):
            q = new_loop(screens)
            with self.assertRaises(TaskError) as error:
                q._handle("party",self.screen,True,False)
            self.assertEqual(error.exception.code,"party.stuck")
            q.device.tap.assert_not_called()
        for conflict in ("connecting","dialog.mark","party.cost.title","apple.dialog.quartz"):
            q = new_loop([],conflict=conflict)
            with self.assertRaises(TaskError):
                q._handle("party",self.screen,True,False)
            q.device.tap.assert_not_called()

    def test_no_unverified_support_or_unintended_leave(self):
        for attr in ("support_listed","_era_support_checked"):
            q = new_loop([])
            setattr(q,attr,False)
            q.device.last = self.screen
            with self.assertRaises(TaskError):
                q._handle("party",self.screen,True,False)
            with self.assertRaises(TaskError):
                q._leave("nav.back","party")
            q.device.tap.assert_not_called()
        q = new_loop([])
        q.cancel.set()
        with self.assertRaises(Cancelled):
            q._handle("party",self.screen,True,False)
        q.device.tap.assert_not_called()

    def test_one_input_only_even_on_failed_transition(self):
        q = new_loop(self.screen.copy() for _ in range(16))
        with self.assertRaisesRegex(TaskError,"未能确认"):
            q._handle("party",self.screen,True,False)
        q.device.tap.assert_called_once()
        self.assertLess(q.clock.now(),4)
        q = new_loop([self.screen.copy(),self.screen.copy()])
        q.device.tap.side_effect = OSError("offline")
        with self.assertRaisesRegex(TaskError,"操作结果"):
            q._handle("party",self.screen,True,False)
        q.device.tap.assert_called_once()

    def test_not_other_quests(self):
        for options in (dict(server="JP"),dict(pillar=False),dict(quest=4000756),dict(quest=4000999)):
            q = new_loop([],**options)
            with patch.object(notice,"check") as check, self.assertRaisesRegex(AssertionError,"native party action"):
                q._handle("party",self.screen,True,False)
            check.assert_not_called()
            q.device.tap.assert_not_called()


if __name__=="__main__":
    unittest.main(verbosity=2)
