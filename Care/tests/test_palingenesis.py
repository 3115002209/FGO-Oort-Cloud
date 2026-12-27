"""Navigation checks without a device, taps or an account."""
from pathlib import Path
from types import SimpleNamespace
import os
import unittest
from unittest.mock import Mock, patch

from care import faces, palingenesis as p, vision as v

ROOT = Path(__file__).resolve().parents[2]
FOLDER = Path(os.environ.get("FGO_CARE_FIXTURES", ROOT / "Care" / "samples"))


class PickerReady(unittest.TestCase):
    def setUp(self):
        self.room = Mock()
        self.kind = self.enterContext(patch.object(v, "screen", return_value="grail_list"))
        self.enterContext(patch.object(v, "shows", return_value=True))
        self.thumb = self.enterContext(patch.object(v, "thumb"))

    def tearDown(self):
        for name in ("tap", "press", "swipe"):
            getattr(self.room, name).assert_not_called()

    def test_late_scrollbar(self):
        self.thumb.side_effect = [RuntimeError(), (304, 260, 349)]
        self.assertIs(p._ready(self.room, object()), self.room.read.return_value)
        self.room.allow.assert_called_once_with(True)

    def test_wrong_page_read_or_changed_permissions(self):
        self.kind.side_effect = ["grail_list", "feed"]
        self.thumb.side_effect = RuntimeError()
        with self.assertRaisesRegex(RuntimeError, "圣杯转临列表"):
            p._ready(self.room, object())
        self.room.read.assert_called_once()
        self.kind.side_effect = None
        self.room.allow.side_effect = RuntimeError("stopped")
        with self.assertRaisesRegex(RuntimeError, "stopped"):
            p._ready(self.room, object())
        self.room.read.assert_called_once()

    def test_missing_scrollbar_stops(self):
        self.thumb.side_effect = RuntimeError("no bar")
        with self.assertRaisesRegex(RuntimeError, "no bar"):
            p._ready(self.room, object())
        self.assertEqual(self.room.read.call_count, 5)


@unittest.skipUnless((FOLDER / "wg_glist.png").exists(), "Optional CN list images")
class Direct(unittest.TestCase):
    def setUp(self):
        self.room = room = Mock(root=ROOT)
        self.menu = faces._read(FOLDER / "wg_menu2.png")
        self.page = faces._read(FOLDER / "wg_glist.png")
        self.empty = faces._read(FOLDER / "wg_gpick.png")
        self.card = v.grid(self.page)[0][0]
        self.target = SimpleNamespace(level=self.card.cap, np=5, sid=505300)
        self.assertEqual(v.screen(self.empty), "grail_empty")
        self.assertIsNotNone(p._entry(self.menu))
        room.expect.side_effect = [None, self.menu, self.empty, self.page, "preview"]
        room.read.side_effect = [self.menu, self.page]
        self.enterContext(patch.object(p, "capped_id", return_value=505300))

    def test_switch_to_new_grid_selects_only_verified_card(self):
        result = p.direct_preview(self.room, self.page, self.card, self.target)
        self.assertEqual(result, "preview")
        self.assertEqual(self.room.press.call_args.args[1], "empty")
        self.room.tap.assert_called_with(self.card.x, self.card.y-15)
        self.assertEqual(self.room.tap.call_count, 3)

    def test_changed_card_stops_before_selection(self):
        swapped = self.page.copy()
        swapped[255:380,107:214] = 0
        self.room.read.side_effect = [self.menu, swapped]
        with self.assertRaises(RuntimeError):
            p.direct_preview(self.room, self.page, self.card, self.target)
        self.assertEqual(self.room.tap.call_count, 2)
