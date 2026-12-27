"""Synthetic party cards only. No game, screenshots, profiles or network."""
import os
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

for name in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "OPENCV_FOR_THREADS_NUM"):
    os.environ[name] = "1"

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import engine
engine.prepare(ROOT)
import cv2 as cv
import numpy as np
from Campaign import formation
from witchalice.flows import party, quest
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier

cv.setNumThreads(1)
cv.ocl.setUseOpenCL(False)


def figure(seed):
    # Distinct, bounded colours allow controlled brightness changes without
    # clipping. The alpha channel is deliberately independent of the colour.
    art = np.random.default_rng(seed).integers(20, 211, (375,148,4), dtype=np.uint8)
    art[:,:,3] = 255
    return art


def draw(frame, rect, art, dx=0, dy=0):
    # Draw the whole 1.85x narrowFigure. Do not reuse the production crop,
    # mask, score computation or search boundaries to make the expectation.
    sprite = cv.resize(art, None, fx=1.85, fy=1.85, interpolation=cv.INTER_AREA)
    h,w = sprite.shape[:2]
    x,y = rect.x1+4+dx, 220+dy
    frame[y:y+h, x:x+w] = sprite[:,:,:3]


class Portrait(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.layout = Layout.load("CH")
        cls.places = [cls.layout.rect(f"party.place.{i}") for i in range(1,7)]
        cls.arts = [figure(k) for k in range(1,7)]

    def setUp(self):
        self.frame = np.zeros((1080,1920,3), np.uint8)
        self.rect, self.art = self.places[0], self.arts[0]

    def test_six_slots_and_every_wrong_pair_under_overlay(self):
        for rect, art in zip(self.places,self.arts):
            draw(self.frame,rect,art)
        # Simulate event bonus, skill, and CE overlays on the lower card.
        self.frame[518:902] = (234, 183, 173)
        self.frame.flags.writeable = False
        for n, rect in enumerate(self.places):
            for other, art in enumerate(self.arts):
                with self.subTest(slot=n+1, art=other+1):
                    value = formation.portrait(self.frame, rect, art)
                    if n == other:
                        self.assertGreaterEqual(value, party.FIGURE_SURE)
                        self.assertLessEqual(value, 1.)
                    else:
                        self.assertEqual(value, 0.)

    def test_search_is_local_and_cannot_follow_the_next_place(self):
        for dx,dy,expected in ((-8,-10,True),(8,10,True),(20,0,False),
                               (0,30,False),(300,0,False)):
            with self.subTest(dx=dx,dy=dy):
                self.frame.fill(0)
                draw(self.frame,self.rect,self.art,dx,dy)
                self.assertEqual(formation.portrait(self.frame,self.rect,self.art) >= party.FIGURE_SURE, expected)

    def test_malformed_images_and_rectangles_are_not_candidates(self):
        draw(self.frame,self.rect,self.art)
        for i,invalid in enumerate((None, [], self.frame[:720], self.frame[:,:,0],
                                    self.frame.astype(np.float32), self.frame.astype(np.int16))):
            with self.subTest(frame=i):
                self.assertEqual(formation.portrait(invalid,self.rect,self.art), 0.)
        for i,invalid in enumerate((None, {}, self.art[:,:,:3], self.art[::2], self.art.astype(np.float32))):
            with self.subTest(art=i):
                self.assertEqual(formation.portrait(self.frame,self.rect,invalid), 0.)
        def bad(**kw):
            return SimpleNamespace(**dict(dict(x1=60,y1=300,x2=342,y2=540),**kw))
        # Negative x values would silently wrap to the correct pixels in numpy.
        for i,invalid in enumerate((None, {}, bad(x1=-1860,x2=-1578), bad(x1=61,x2=343),
                                    bad(y1=301,y2=541), bad(x2=343), bad(x1=60.0), bad(x2=342.0))):
            with self.subTest(rect=i):
                self.assertEqual(formation.portrait(self.frame,invalid,self.art), 0.)

    def test_uninformative_and_transparent_art_cannot_confirm(self):
        draw(self.frame,self.rect,self.art)
        for alpha in (0, 170):
            low = self.art.copy()
            low[:,:,3] = alpha
            self.assertEqual(formation.portrait(self.frame,self.rect,low), 0.)
        sparse=self.art.copy()
        sparse[:,:,3]=0
        sparse[:,60:85,3]=255
        self.assertEqual(formation.portrait(self.frame,self.rect,sparse), 0.)
        flat = self.art.copy()
        flat[:,:,:3] = flat[:,:,:3]//8 + 90
        draw(self.frame,self.rect,flat)
        self.assertEqual(formation.portrait(self.frame,self.rect,flat), 0.)
        self.frame.fill(0)
        self.assertEqual(formation.portrait(self.frame,self.rect,self.art), 0.)

    def test_high_correlation_does_not_override_colour_mismatch(self):
        draw(self.frame,self.rect,self.art)
        self.frame += 25
        # Correlation survives an additive offset but mean colour error fails.
        self.assertEqual(formation.portrait(self.frame,self.rect,self.art), 0.)
        draw(self.frame,self.rect,self.art)
        self.frame[:,105:162] += 38
        # Here mean error remains small. Too many individual pixels disagree.
        self.assertEqual(formation.portrait(self.frame,self.rect,self.art), 0.)

    def test_nonfinite_and_subthreshold_peaks_are_rejected(self):
        draw(self.frame,self.rect,self.art)
        for peak in (np.nan, np.inf, -np.inf, 0.879, 1.02):
            with self.subTest(peak=peak):
                scores = np.zeros((21,17), np.float32)
                scores[10,8] = peak
                with patch.object(cv,"matchTemplate",return_value=scores):
                    self.assertEqual(formation.portrait(self.frame,self.rect,self.art), 0.)

    def test_native_thresholds_remain_and_installation_is_idempotent(self):
        self.assertEqual((party.FIGURE_THRESHOLD, party.FIGURE_SURE), (.78,.90))
        draw(self.frame,self.rect,self.art)
        native_calls = []
        def native(screen,layout,n,figures):
            native_calls.append(n)
            return base
        with patch.object(party,"figure_shown",native), patch.object(quest,"figure_shown",native):
            formation.install()
            installed = party.figure_shown
            formation.install()
            self.assertIs(party.figure_shown,installed)
            self.assertIs(quest.figure_shown,installed)
            for base in (0.,.499,.90,.96):
                with patch.object(formation,"portrait",side_effect=AssertionError("unnecessary fallback")):
                    self.assertEqual(installed(self.frame,self.layout,1,[self.art]),base)
            for base in (.50,.71,.78,.899):
                self.assertGreaterEqual(installed(self.frame,self.layout,1,[self.arts[1],self.art]),.90)
                self.assertEqual(installed(self.frame,self.layout,2,[self.art]),base)
                self.assertEqual(installed(self.frame,self.layout,1,[self.arts[1]]),base)
                self.assertEqual(installed(self.frame,self.layout,1,[]),base)
            self.assertEqual(len(native_calls),20)
        self.assertEqual((party.FIGURE_THRESHOLD, party.FIGURE_SURE), (.78,.90))


class Picker(unittest.TestCase):
    """Use the real party search with a pale, synthetic miniature and a COST banner."""
    @classmethod
    def setUpClass(cls):
        formation.install()
        cls.templates = Classifier.load("CH").templates
        cls.native = staticmethod(party.find_face.__wrapped__)

    def setUp(self):
        self.frame = np.zeros((1080, 1920, 3), np.uint8)
        texture = np.random.default_rng(58).integers(150, 254, (16, 16, 4), dtype=np.uint8)
        pixels = cv.resize(texture, (128, 128), interpolation=cv.INTER_LINEAR)
        pixels[:, :, 3] = 255
        self.face = pixels
        self.originals = (pixels,)
        self.tiles = (party.face_picture(pixels, party.SERVANT_CROP),)

    def draw(self, x=774, y=285, banner=True):
        tile = cv.resize(self.face[:, :, :3], (178, 178), interpolation=cv.INTER_AREA)
        if banner:
            cv.rectangle(tile, (94, 115), (167, 138), (14, 20, 24), -1)
            cv.putText(tile, "COST 16", (95, 131), cv.FONT_HERSHEY_PLAIN, .9, (30, 194, 255), 1)
        self.frame[y:y+178, x:x+178] = tile

    def search(self):
        loop = SimpleNamespace(templates=self.templates, _sweep=lambda sid, area, look, sure: look(self.frame))
        return party.PartyEditor._search(loop, 'party.servants', (self.originals, self.tiles),
                                         party.SERVANT_CROP, party.SERVANT_AREA)

    def test_cost_overlay_and_noncentral_columns(self):
        self.draw()
        self.assertIsNone(self.native(self.frame, self.tiles, party.SERVANT_CROP, party.SERVANT_AREA,
                                     self.templates, originals=self.originals))
        for col, y in ((0, 285), (3, 285), (7, 880)):
            self.frame.fill(0)
            self.draw(145 + 210*col, y)
            point, here, score = self.search()
            self.assertEqual(point, (234 + 210*col, y+89))
            self.assertFalse(here)
            self.assertGreaterEqual(score, .90)

    def test_similar_eyes_but_wrong_lower_face(self):
        self.draw()
        self.frame[285+113:285+155, 774+20:774+87] = 0
        self.assertIsNone(self.search())

    def test_incomplete_rows_and_off_grid(self):
        for x, y in ((774, 230), (774, 898), (876, 400)):
            self.frame.fill(0)
            self.draw(x, y)
            self.assertIsNone(self.search())

    def test_native_result_and_ce_path_unchanged(self):
        self.draw(banner=False)
        before = party.find_face
        formation.install()
        self.assertIs(before, party.find_face)
        with patch.object(formation, '_same_face', side_effect=AssertionError('unexpected fallback')):
            self.assertIsNotNone(self.search())
            self.assertEqual(self.search(), self.native(self.frame, self.tiles, party.SERVANT_CROP,
                                                       party.SERVANT_AREA, self.templates, originals=self.originals))
            self.frame.fill(0)
            self.assertIsNone(party.find_face(self.frame, self.tiles, party.CE_CROP, party.CE_AREA,
                                              self.templates, originals=self.originals))


if __name__ == "__main__":
    unittest.main()
