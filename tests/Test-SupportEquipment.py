"""Generated support rows. Optional local replays are read only, never copied."""
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT/"Care")]
import engine
engine.prepare(ROOT)
from Launcher import support_equipment as gear
from Launcher import support_finder as finder
from witchalice import pictures
from witchalice.device import to_design
from witchalice.flows import support
import cv2 as cv
from witchalice.vision.readers import Readers
import numpy as np


class Equipment(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.readers = Readers.load("CH")
        cls.spec = cls.readers.spec["support"]
        cls.icons = support.support_pictures(cls.readers)
        cls.base = ROOT/"assets/atlas/support/CN"

    def setUp(self):
        self.y = 316
        self.frame = np.zeros((1080,1920,3), dtype=np.uint8)

    def put(self, image, x, offset):
        y = self.y+offset
        h,w = image.shape[:2]
        self.frame[y:y+h,x:x+w] = image

    def strip(self, sid, grand=False, *, slot=0, star=False):
        original = pictures.read(str(self.base/"ces"/f"{sid}.webp"), "unchanged")
        strip = support.from_atlas(original, "ce", self.spec)
        if grand:
            x,t,_,_ = self.spec["grandSlots"][slot]
            self.put(strip,x+1,t-1)
            if star:
                self.put(self.icons["star"],527,t+36)
        else:
            self.put(strip,76,173)
            if star:
                self.put(self.icons["star"],272,209)

    def read(self, grand=False, owner=None):
        return gear.inspect(self.frame, self.y, dict(grand=grand), self.spec, self.icons, ROOT, owner)

    def bonus(self, value):
        # All geometry is synthetic. Exercise the real detector and CRNN,
        # including the two small rings that surround the percent slash.
        chart = np.full((50,174,3),35,np.uint8)
        gold,white = (10,196,247),(245,245,245)
        cv.line(chart,(6,45),(42,8),gold,6)
        cv.line(chart,(11,8),(43,43),gold,4)
        cv.ellipse(chart,(24,13),(15,10),0,0,360,gold,-1)
        band = chart[:,50:]
        cv.line(band,(11,27),(23,27),white,2)
        cv.line(band,(17,21),(17,33),white,2)
        x = 26
        for c in str(value):
            tile = np.zeros((48,48),np.uint8)
            cv.putText(tile,c,(5,35),cv.FONT_HERSHEY_DUPLEX,1,255,2,cv.LINE_AA)
            l,t,w,h = cv.boundingRect(tile)
            width = 10 if c == "1" else 18
            digit = cv.resize(tile[t:t+h,l:l+w],(width,23),interpolation=cv.INTER_AREA)
            band[16:39,x:x+width] = 35+digit[:,:,None]*.83
            x += width+4
        cv.circle(band,(x+5,21),4,white,1,cv.LINE_AA)
        cv.line(band,(x+7,37),(x+18,16),white,2)
        cv.circle(band,(x+21,33),4,white,1,cv.LINE_AA)
        self.put(chart,70,217)
        return chart

    def test_normal_star_and_sanitized_response(self):
        self.strip(9400480, star=True)
        # Columns to the right of CE and portrait are not evidence.
        self.frame[:,580:] = 212
        result = self.read()
        self.assertEqual(result["ce"], dict(id=9400480,name="黑之圣杯"))
        self.assertIs(result["ceMlb"], True)
        self.assertIsNone(result["bondCe"])
        self.assertIsNone(result["attackBonus"])
        self.assertEqual(set(result), {"ce","ceMlb","bondCe","bondType","attackBonus","pillarBondFloor"})

    def test_star_does_not_identify_a_missing_strip(self):
        self.put(self.icons["star"],272,209)
        result = self.read()
        self.assertIsNone(result["ce"])
        self.assertIsNone(result["ceMlb"])
        self.assertEqual(gear.inspect(self.frame,self.y,dict(grand=False,partial=True),
                         self.spec,self.icons,ROOT,None), {})

    def test_visual_star_uncertain_if_crop_missing(self):
        self.strip(9400340)
        self.frame[self.y+198:self.y+241,262:310]=0
        self.assertIsNone(gear._mlb(self.frame,self.y,self.spec,self.icons["star"],False))
        self.assertIsNone(gear._mlb(self.frame,845,self.spec,self.icons["star"],False))

    def test_grand_first_and_bound_slots_both_modes(self):
        self.strip(9400340,True,star=True)
        self.strip(9300220,True,slot=1,star=True)
        self.strip(9400480,True,slot=2,star=True)
        for mark,mode in (("bondInitial","initial"),("bondNp50","np50")):
            self.put(np.zeros((35,32,3),np.uint8),330,98)
            self.put(self.icons[mark],332,100)
            data = self.read(True,700600)
            self.assertEqual(data["ce"],dict(name="万华镜", id=9400340))
            self.assertIs(data["ceMlb"],True)
            self.assertEqual(data["bondCe"],dict(name="黄金眼镜",id=9300220,owner=700600,ceMlb=True))
            self.assertEqual(data["bondType"], mode)
            for other in (None,105600):
                wrong=self.read(True,other)
                self.assertIsNone(wrong["bondCe"])
                self.assertIsNone(wrong["bondType"])

    def test_grand_no_implicit_np_or_star_from_other_slot(self):
        self.strip(9400480,True)
        self.strip(9400340,True,slot=1,star=True)
        self.put(self.icons["bondNp50"],332,100)
        result=self.read(True,700600)
        self.assertIsNot(result["ceMlb"],True)
        self.assertIsNone(result["bondType"])
        self.assertIsNone(result["bondCe"])

    def test_coarse_candidate_requires_native_match_and_no_ambiguity(self):
        self.strip(9400480,star=True)
        with patch.object(support,"_match_part",return_value=False):
            self.assertIsNone(self.read()["ce"])
        items,bank=gear._bank(self.base,(self.base/"ces.json").stat().st_mtime_ns)
        ix=next(i for i,r in enumerate(items) if r[0]==9400480)
        with patch.object(gear,"_bank",return_value=([items[ix],items[ix]],bank[[ix,ix]])):
            self.assertIsNone(self.read()["ce"])

    def test_page_legacy_and_equipment_shape_are_separate(self):
        self.strip(9400340, star=True)
        with patch.object(finder,"_identify",return_value=""), \
                patch.object(support,"row_levels",return_value=dict(level=110,np=3,skills=[10]*3)):
            read=(self.frame,(None,None,self.readers),ROOT,lambda:True,"saber",[self.y])
            simple=finder._read_rows(*read)[0]
            self.assertNotIn("ce",simple)
            detail=finder._read_rows(*read,equipment=True)[0]
            self.assertEqual(detail["ce"]["id"],9400340)
            self.assertIs(detail["ceMlb"],True)
            self.assertEqual({k:detail[k] for k in simple},simple)

    def test_screen_number_and_static_tier_require_separate_proofs(self):
        for percent,tier in ((20,5),(40,6),(60,7),(75,8),(90,9),(100,10),(80,None)):
            self.assertEqual(gear._bond_tier(ROOT,700600,percent),tier)
            with self.subTest(percent=percent):
                self.bonus(percent)
                self.assertEqual(gear._attack_bonus(self.frame,self.y,ROOT),percent if tier else None)
        self.assertIsNone(gear._bond_tier(ROOT,None,100))

    def test_bonus_fails_closed_without_the_icon_and_both_symbols(self):
        chart = self.bonus(100)
        with patch.object(gear,"_ocr",side_effect=AssertionError("unexpected OCR")):
            for label,box in (("icon",(0,0,50,50)),("plus",(56,17,75,38)),
                              ("horizontal stroke",(56,25,75,30)),("upper ring",(132,15,143,27)),
                              ("lower ring",(148,27,161,39)),("percent",(131,0,174,50))):
                with self.subTest(label=label):
                    x,y,r,b = box
                    incomplete = chart.copy()
                    incomplete[y:b,x:r] = 35
                    self.put(incomplete,70,217)
                    self.assertIsNone(gear._attack_bonus(self.frame,self.y,ROOT))
            self.frame.fill(204)
            self.put(chart,720,15)  # Right-hand player label
            self.put(chart,620,217)  # Event points in another column
            self.assertIsNone(gear._attack_bonus(self.frame,self.y,ROOT))
            self.frame.fill(0)
            self.put(chart,70,217)
            self.assertIsNone(gear._attack_bonus(self.frame[:self.y+255],self.y,ROOT))
            self.assertIsNone(gear._attack_bonus(self.frame[:,:230],self.y,ROOT))

    def test_bonus_rejects_unconfirmed_or_low_confidence_digits(self):
        self.bonus(100)
        with patch.object(gear,"_ocr") as model:
            model.return_value.read.return_value=("100",.97)
            model.return_value.choose.return_value=("100",.999)
            self.assertEqual(gear._attack_bonus(self.frame,self.y,ROOT),100)
            model.return_value.choose.return_value=("90",.999)
            self.assertIsNone(gear._attack_bonus(self.frame,self.y,ROOT))
            model.return_value.read.return_value=("90",.99)
            self.assertIsNone(gear._attack_bonus(self.frame,self.y,ROOT))
            model.return_value.choose.return_value=("100",.999)
            model.return_value.read.return_value=("100",.65)
            self.assertIsNone(gear._attack_bonus(self.frame,self.y,ROOT))
            self.assertIsNone(gear._attack_bonus(self.frame,845,ROOT))

    def test_attack_bonus_silver_and_ordinary_ce_frame(self):
        silver = self.bonus(90)
        emblem = silver[:,:50]
        emblem[emblem[:,:,2] > 150] = (218,198,188)
        self.put(silver,70,217)
        self.assertEqual(gear._attack_bonus(self.frame,self.y,ROOT),90)
        ordinary = self.bonus(100)
        # Gold border behind the crossed weapons and artwork visible in
        # the counters of the two zeroes and at the right-hand crop edge.
        ordinary[:30,:5] = (10,196,247)
        ordinary[23:30,98:100] = 235
        ordinary[23:30,120:122] = 235
        ordinary[14:24,-7:] = 235
        self.put(ordinary,70,217)
        self.assertEqual(gear._attack_bonus(self.frame,self.y,ROOT),100)

    def test_attack_bonus_separate_from_drop_and_adjacent_rows(self):
        chart = self.bonus(100)
        with patch.object(gear,"_ocr",side_effect=AssertionError("unexpected OCR")):
            for colour in ((220,210,195),(10,196,247)):
                other = chart.copy()
                other[:,:50] = 35
                cv.circle(other,(25,25),19,colour,-1)
                self.put(other,70,217)
                self.assertIsNone(gear._attack_bonus(self.frame,self.y,ROOT))
            self.frame.fill(35)
            self.put(chart,70,217-300)
            self.put(chart,70,217+300)
            self.put(chart,330,217)
            self.assertIsNone(gear._attack_bonus(self.frame,self.y,ROOT))
            self.put(chart[:,50:],120,217)
            self.assertIsNone(gear._attack_bonus(self.frame,self.y,ROOT))
            self.frame.fill(35)
            self.put(chart[:,:50],70,217)
            self.put(chart[:,50:],120,217+300)
            self.assertIsNone(gear._attack_bonus(self.frame,self.y,ROOT))

    @unittest.skipUnless(os.getenv("FGO_SUPPORT_BONUS_FRAMES"), "local support replays not available")
    def test_grand_support_replays(self):
        """Optional pair of CH support frames, each with two full +100% rows."""
        from witchalice.layout import Layout
        from witchalice.screens.classify import Classifier
        resources = (Layout.load("CH"),Classifier.load("CH"),self.readers)
        files = os.environ["FGO_SUPPORT_BONUS_FRAMES"].split(os.pathsep)
        self.assertEqual(len(files),2)
        for file in files:
            raw = cv.imdecode(np.fromfile(file,np.uint8),cv.IMREAD_COLOR)
            page = finder._visible_page(to_design(raw),resources,ROOT,lambda:True,equipment=True)
            self.assertEqual(page["state"],"ok")
            self.assertEqual([(r["partial"],r["grand"],r.get("attackBonus"),r.get("pillarBondFloor"))
                              for r in page["rows"]],
                             [(False,True,100,10),(False,True,100,10),(True,True,None,None)])


if __name__ == "__main__":
    unittest.main()
