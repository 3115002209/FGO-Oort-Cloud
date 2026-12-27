"""Offline CH support-edge tests. No reference image or profile is stored."""
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import engine
engine.prepare(ROOT)
import numpy as np
from Campaign import list_edge
from witchalice import pictures
from witchalice.device import to_design

SAMPLES = Path(os.environ.get("FGO_CARE_FIXTURES", ROOT / "Care/samples"))


def rail(*starts):
    # Artificial rail geometry, not a recorded game or account image.
    frame = np.full((1080, 1920, 3), (70, 58, 40), dtype=np.uint8)
    for y in starts:
        frame[y:y+99, 1867:1897] = (244, 236, 231)
        frame[y:y+99, 1862:1867] = (112, 160, 206)
        frame[y:y+99, 1897:1903] = (100, 189, 221)
    return frame


class Edges(unittest.TestCase):
    def test_synthetic_rail_geometry_and_alignment(self):
        for y, anchors, expected in (
                (263, [316, 616, 916], "top"), (263, [290, 590, 890], None),
                (263, [316, 616], None), (267, [316, 616, 916], None),
                (640, [536, 836], "middle"), (640, [536, 845], None),
                (640, [520], None), (956, [539, 839], None),
                (961, [410, 710], "bottom"), (961, [539, 839], "bottom"), (961, [290, 590, 890], None)):
            with self.subTest(y=y, anchors=anchors), patch.object(list_edge, "_anchors", return_value=anchors):
                self.assertEqual(list_edge.edge(rail(y)), expected)

    def test_position_needs_pixel_overlap(self):
        data=np.random.default_rng(4).integers(0,256,size=(1500,500,3),dtype=np.uint8)
        a,b=rail(263),rail(302)
        a[:,80:580]=data[:1080]
        b[:,80:580]=data[320:1400]
        with patch.object(list_edge,"_anchors",side_effect=[[316,616,916],[296,596,896]]):
            self.assertEqual(list_edge.displacement(a,b),320)
        b[:,80:580]=data[70:1150]
        with patch.object(list_edge,"_anchors",side_effect=[[316,616,916],[296,596,896]]):
            self.assertIsNone(list_edge.displacement(a,b))

    def test_wrong_format_two_thumbs_overlay_and_missing_gold(self):
        frame = rail(263)
        flat = frame.copy()
        flat[:, 1860:1867] = (210, 210, 210)
        covered = frame.copy()
        covered[450:630, 1878:1886] = (134, 134, 134)
        with patch.object(list_edge, "_anchors", return_value=[316, 616, 916]):
            for image in (None, [], frame[:, :, 0], frame[::2, ::2], frame.astype(np.float32),
                          flat, covered, rail(263, 441), rail(), frame//2, np.full_like(frame, 255)):
                self.assertIsNone(list_edge.edge(image))

    def test_rail_without_native_support_header_or_dialog_free_rows_is_rejected(self):
        self.assertIsNone(list_edge.edge(rail(263)))
        with patch.object(list_edge, "_templates") as items:
            for forbidden in ("dialog.mark", "connecting", "support.sort.dialog", "apple.title", "apple.decide"):
                items.return_value.present.side_effect = lambda _, key: key in ("support.title", forbidden)
                self.assertIsNone(list_edge.edge(rail(263)))
        with patch.object(list_edge, "_templates", side_effect=OSError("missing assets")):
            self.assertIsNone(list_edge.edge(rail(263)))

    @unittest.skipUnless((SAMPLES / "go_med_top.png").exists(), "Optional local CH reference frames")
    def test_real_top_middle_faded_loading_and_non_list(self):
        groups = {
            "top": ("go_med_top", "go_re1", "go_saber1", "go_saberref1", "gun_sup_a"),
            "middle": ("go_med_full", "go_med1", "go_med6", "go_med7", "go_medContinue",
                       "go_medContinue2", "go_medcont3", "go_re2", "go_saber2",
                       "go_saberref2", "go_saberref3"),
            None: ("go_supportnew", "go_saber3", "go_med8", "go_med1stage", "go_med2",
                   "go_med3", "go_med4", "go_med5", "go_medWin", "go_confirmap",
                   "go_filter", "go_cefilter", "gun_support_new"),
        }
        hits = {key: 0 for key in groups}
        for expected, stems in groups.items():
            for stem in stems:
                path = SAMPLES / (stem + ".png")
                if not path.is_file():
                    continue
                with self.subTest(frame=stem):
                    frame = to_design(pictures.read(str(path)))
                    frame.flags.writeable = False
                    self.assertEqual(list_edge.edge(frame), expected)
                    hits[expected] += 1
        self.assertTrue(all(hits.values()))


if __name__ == "__main__":
    unittest.main(verbosity=2)
