"""Synthetic negative cases and optional local, unmodified CN screenshots."""
from pathlib import Path
import os

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = Path(os.environ.get("FGO_CARE_FIXTURES", ROOT / "Care" / "samples"))
import json
import tempfile
import unittest
from unittest.mock import patch

import cv2 as cv
import numpy as np

from care.faces import _bank, _read, identify_card, match_card, match_portrait


class TestIdentity(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.addCleanup(_bank.cache_clear)
        self.root = Path(folder.name)
        self.base = self.root / "assets" / "atlas" / "support" / "CN"
        self.base.mkdir(parents=True)
        self.screen = np.zeros((900, 1600, 3), np.uint8)
        self.rng = np.random.default_rng(42)

    def references(self, section, ambiguous=False):
        # IDs 1 and 3 share a display name. ID 2 is a lower rarity rival.
        records = [[1, "Example", "saber", 5],
                   [2, "Other", "saber", 3],
                   [3, "Example", "saber", 5]]
        (self.base / "servants.json").write_text(json.dumps(records), encoding="utf-8")
        shape = (148, 375) if section == "figures" else (128, 128)
        first = None
        for sid, *_ in records:
            path = self.base / section / str(sid)
            path.mkdir(parents=True)
            ref = cv.resize(self.rng.integers(0, 256, (19, 14, 3), dtype=np.uint8), shape)
            if first is None:
                first = ref
            elif ambiguous == sid:
                ref = cv.addWeighted(first, .9, ref, .1, 0)
            (path / "faces.json").write_text('["ascension_1"]', encoding="utf-8")
            ok, encoded = cv.imencode(".webp", ref)
            self.assertTrue(ok)
            (path / "ascension_1.webp").write_bytes(encoded.tobytes())
        return first

    def put_card(self, rival=None):
        ref = self.references("faces", rival)
        card = self.screen[242:382, 95:235]
        card[:] = cv.resize(ref, (140, 140))
        card[0:28] = 255
        card[64:85, 32:111] = 0
        card[90:, 64:] = 0

    def put_figure(self, rival=None):
        ref = self.references("figures", rival)
        self.screen[167:542, 190:338] = ref

    def test_card_ignores_badges_but_rejects_overlay_and_wrong_id(self):
        self.put_card()
        self.assertTrue(match_card(self.root, self.screen, 165, 317, 1))
        self.assertTrue(match_card(self.root, self.screen, 167, 321, 1))
        self.assertFalse(match_card(self.root, self.screen, 165, 317, 3))
        self.assertFalse(match_card(self.root, self.screen, 165, 317, 999))
        self.assertFalse(match_card(self.root, self.screen // 2, 165, 317, 1))
        self.assertFalse(match_card(self.root, self.screen, 332, 317, 1))

    def max_label(self, rival=None):
        self.put_card(rival)
        self.screen[:] = np.rint(self.screen * .407).astype(np.uint8)
        for top in (299,319):
            self.screen[top:top+16,120:210:4] = 209

    def test_max_label_only_on_full_cap_with_two_lines(self):
        from care.max_face import capped_id
        from care.vision import Card
        self.max_label()
        full = Card(165,317,114,0)
        self.assertEqual(capped_id(self.root,self.screen,full),1)
        self.assertIsNone(identify_card(self.root,self.screen,165,317))
        self.assertIsNone(capped_id(self.root,self.screen,Card(165,317,None,0,(113,114))))
        self.assertIsNone(capped_id(self.root,self.screen,Card(165,317,114,0,(113,114))))
        self.assertIsNone(capped_id(self.root,self.screen // 2,full))
        self.assertIsNone(capped_id(self.root,self.screen[:580],full))
        wrong = self.screen.copy()
        wrong[270:290,120:211] = 0
        self.assertIsNone(capped_id(self.root,wrong,full))
        self.screen[319:335,120:210] = 0
        self.assertIsNone(capped_id(self.root,self.screen,full))

    def test_max_label_cannot_promote_ambiguous_art(self):
        from care.max_face import capped_id
        from care.vision import Card
        self.max_label(3)
        self.assertIsNone(capped_id(self.root,self.screen,Card(165,317,100,0)))

    def selected_max(self, rival=None):
        from care import max_face, vision
        self.addCleanup(max_face._references.cache_clear)
        self.addCleanup(max_face._remove_letters.cache_clear)
        self.max_label(rival)
        card = vision.Card(165, 317, 114, 0)
        self.page = self.enterContext(patch.object(vision, "screen", return_value="list"))
        self.shown = self.enterContext(patch.object(vision, "shows", return_value=True))
        self.rows = self.enterContext(patch.object(vision, "grid", return_value=[[card]]))
        return card

    def draw_button(self, card, text="卸除"):
        # Synthetic white button and generic system glyphs. No captured tiles.
        from Campaign.raid_closed import _render
        x, y = card.x, card.y
        self.screen[y+38:y+74, x-66:x+66] = 222
        for start, glyph in zip((x-25, x+3), _render(text)):
            l, t, w, h = cv.boundingRect(glyph)
            ink = cv.resize(glyph[t:t+h, l:l+w].astype(np.float32), (21,25), interpolation=cv.INTER_AREA)
            tone = np.rint(222 - 200 * cv.GaussianBlur(ink, (5,5), .8)).astype(np.uint8)
            self.screen[y+44:y+69, start:start+21] = tone[:, :, None]

    @unittest.skipUnless(os.name == "nt", "Windows system font")
    def test_selected_max_requires_both_glyphs_and_grid(self):
        from care import max_face
        card = self.selected_max()
        def read():
            return max_face.capped_id(self.root, self.screen, card)
        for text in ("取消", "解除", "卸下", "除卸"):
            with self.subTest(text=text):
                self.draw_button(card, text)
                self.assertIsNone(read())
        self.draw_button(card)
        self.assertEqual(read(), 1)
        with patch.object(max_face, "_remove_letters", return_value=None):
            self.assertIsNone(read())
        self.page.return_value = "feed_confirm"
        self.assertIsNone(read())
        self.page.return_value = "list"
        self.shown.return_value = False
        self.assertIsNone(read())
        self.shown.return_value = True
        self.rows.return_value = [[]]
        self.assertIsNone(read())
        self.rows.side_effect = RuntimeError("unstable rows")
        self.assertIsNone(read())

    @unittest.skipUnless(os.name == "nt", "Windows system font")
    def test_selected_max_requires_intact_strips_label_and_cap(self):
        from care.max_face import capped_id
        from care.vision import Card
        card = self.selected_max()
        self.draw_button(card)
        self.assertEqual(capped_id(self.root, self.screen, card), 1)
        for top, bottom, left, right in [
                (-42,-23,-42,52), (21,33,-58,-14),  # remaining face strips
                (-18,-2,-45,45), (2,18,-45,45),     # both MAX lines
                (43,69,-60,-34), (43,69,34,60)]:    # white sides
            bad = self.screen.copy()
            bad[card.y+top:card.y+bottom, card.x+left:card.x+right] = 0
            self.assertIsNone(capped_id(self.root, bad, card))
        dark = self.screen.copy()
        dark[card.y-42:card.y-23, card.x-42:card.x+52] //= 2
        self.assertIsNone(capped_id(self.root, dark, card))
        unfinished = Card(card.x, card.y, card.cap, 0, (113,114))
        self.rows.return_value = [[unfinished]]
        self.assertIsNone(capped_id(self.root, self.screen, unfinished))

    @unittest.skipUnless(os.name == "nt", "Windows system font")
    def test_selected_max_ambiguous_rival(self):
        from care.max_face import capped_id
        card = self.selected_max(3)
        self.draw_button(card)
        self.assertIsNone(capped_id(self.root, self.screen, card))

    @unittest.skipUnless(os.name == "nt", "Windows system font")
    def test_selected_max_incomplete_bank(self):
        from care.max_face import capped_id
        card = self.selected_max()
        self.draw_button(card)
        (self.base / "faces" / "2" / "faces.json").write_text('["missing"]', encoding="utf-8")
        self.assertIsNone(capped_id(self.root, self.screen, card))

    def test_competing_lower_rarity_card(self):
        self.put_card(2)
        self.assertFalse(match_card(self.root, self.screen, 165, 317, 1))

    def test_competing_same_name_card(self):
        self.put_card(3)
        self.assertFalse(match_card(self.root, self.screen, 165, 317, 1))

    def test_competing_portrait(self):
        self.put_figure(2)
        self.assertFalse(match_portrait(self.root, self.screen, 1))

    def test_portrait(self):
        self.put_figure()
        self.assertTrue(match_portrait(self.root, self.screen, 1))
        self.assertFalse(match_portrait(self.root, self.screen, 3))
        self.assertFalse(match_portrait(self.root, self.screen // 2, 1))

    def test_incomplete_catalog_and_bad_shape(self):
        self.put_card()
        (self.base / "faces" / "2" / "faces.json").write_text('["missing"]', encoding="utf-8")
        self.assertFalse(match_card(self.root, self.screen, 165, 317, 1))
        self.assertFalse(match_card(self.root, self.screen[:600], 165, 317, 1))
        self.assertFalse(match_portrait(self.root, self.screen.astype(float), 1))
        self.assertFalse(match_portrait(self.root, None, 1))


@unittest.skipUnless((ROOT / "assets/atlas/support/CN/servants.json").is_file(),
                     "Requires the public CN catalogue")
class TestPublicCard(unittest.TestCase):
    def test_pale_portrait_with_upper_left_badge(self):
        # A public ascension icon with a synthetic badge tip. No game capture.
        icon = _read(ROOT / "assets/atlas/support/CN/faces/602800/ascension_1.webp")
        screen = np.zeros((900, 1600, 3), np.uint8)
        card = screen[242:382, 95:235]
        card[:] = cv.resize(icon, (140, 140))
        card[32:36, 12:24] = 100
        card[36:40, 16:20] = 150
        self.assertEqual(identify_card(ROOT, screen, 165, 317), 602800)
        self.assertTrue(match_card(ROOT, screen, 165, 317, 602800))
        self.assertFalse(match_card(ROOT, screen, 165, 317, 100100))
        self.assertIsNone(identify_card(ROOT, screen // 2, 165, 317))
        self.assertFalse(match_card(ROOT, screen // 2, 165, 317, 602800))


_ROOT = ROOT
_LOCAL = SAMPLES
_CAPTURES = ("glist", "top", "scan1", "scan13", "bottom", "g90", "g94", "g100", "g90dlg")


@unittest.skipUnless((_ROOT / "assets/atlas/support/CN/servants.json").is_file() and
                     all((_LOCAL / f"wg_{s}.png").is_file() for s in _CAPTURES),
                     "Optional local CN captures are unavailable")
class TestLocalIdentity(unittest.TestCase):
    def test_card_samples(self):
        for name, x, y, sid in [
            ("glist", 1165, 317, 100100), ("glist", 665, 317, 603700),
            ("top", 165, 317, 601200), ("scan1", 665, 503, 3300100),
            ("bottom", 831, 689, 2801200), ("scan13", 831, 749, 2801200),
        ]:
            with self.subTest(name=name, sid=sid):
                screen = _read(_LOCAL / f"wg_{name}.png")
                self.assertTrue(match_card(_ROOT, screen, x, y, sid))
                self.assertFalse(match_card(_ROOT, screen, x, y, 100200))
                self.assertFalse(match_card(_ROOT, screen, x+166, y, sid))

    def test_portrait_samples(self):
        for name, sid in [("g90", 100100), ("g94", 603700), ("g100", 505300)]:
            with self.subTest(name=name):
                screen = _read(_LOCAL / f"wg_{name}.png")
                self.assertTrue(match_portrait(_ROOT, screen, sid))
                self.assertFalse(match_portrait(_ROOT, screen, 100200))
        self.assertFalse(match_portrait(_ROOT, _read(_LOCAL / "wg_g90dlg.png"), 100100))


if __name__ == "__main__":
    unittest.main()
