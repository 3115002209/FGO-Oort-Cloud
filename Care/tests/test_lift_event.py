"""Synthetic, offline checks for the 0.5.3 lantern event and roster projection."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from care import bondprogress, integration
from witchalice_app.roster import Roster


class LiftEvent(unittest.TestCase):
    def loop(self, rank=11):
        q = SimpleNamespace(
            _name=lambda p: {1: "助战", 2: "甲", 3: "乙"}.get(p),
            _own_places=lambda: (2, 3), team=SimpleNamespace(support_place=1),
            _care_ids={2: 101, 3: 102}, _care_stars={2: 5, 3: 4},
            _care_post={"cap": "lantern"}, _care_lantern_caps={2: (101, rank)},
            _care_progress={2: (rank-1, 500), 3: (8, 200)}, log=Mock())
        dev = q.device = object.__new__(integration._LanternInput)
        dev._loop, dev._place, dev._proof = q, 2, (101, rank)
        dev.submitted, dev._lifted = True, {101: rank}
        return q

    def emit(self, loop, event="lantern", **extra):
        original = loop.log
        fields = dict(place=2, left=1, servant="甲")
        fields.update(extra)
        def feed(q):
            q.log(event, **fields)
            return False
        self.assertEqual(integration._native_lift(loop, feed), (False, []))
        self.assertIs(loop.log, original)
        original.assert_called_once()
        self.assertEqual(original.call_args.args, (event,))
        return original.call_args.kwargs

    def test_success_uses_one_native_write_and_keeps_rank_at_previous_cap(self):
        for level in (10, 11, 14):
            with self.subTest(level=level):
                loop = self.loop(level)
                fields = self.emit(loop)
                self.assertEqual(fields, dict(place=2, left=1, servant="甲",
                                              level=level, cap=level+1))
                self.assertEqual(loop._care_progress, {3: (8, 200)})
                self.assertEqual(loop.device._lifted, {101: level})
                card = dict(bondLevel=level-1, bondCap=level, bondMax=False, bondNext=500)
                roster = object.__new__(Roster)
                roster._lock = threading.Lock()
                roster.path = "unused"
                roster.data = {"servants": {"CH": {"甲": card}}}
                with patch("witchalice_app.roster.write_json_atomic") as write:
                    self.assertTrue(roster.fed("CH", fields["servant"], lifted=True,
                                               level=fields["level"], cap=fields["cap"]))
                    write.assert_called_once()
                self.assertEqual((card["bondLevel"], card["bondCap"], card["bondMax"],
                                  card["bondFrom"]), (level, level+1, False, "lantern"))

    def test_unproven_or_different_lifts_never_infer_digits(self):
        for change in (lambda q: setattr(q.device, "submitted", False),
                       lambda q: q.device._lifted.clear(),
                       lambda q: q._care_ids.update({2: 102}),
                       lambda q: q._care_lantern_caps.clear(),
                       lambda q: setattr(q.team, "support_place", 2),
                       lambda q: setattr(q.device, "_place", 3),
                       lambda q: setattr(q.device, "_proof", (101, 15)),
                       lambda q: setattr(q, "_name", lambda p: "乙")):
            q = self.loop()
            change(q)
            self.assertEqual(self.emit(q), dict(place=2, left=1, servant="甲"))
            self.assertIn(2, q._care_progress)

    def test_detail_and_unread_events_pass_through(self):
        for event in ("lantern.notCapped", "lantern.unread", "lantern"):
            q = self.loop()
            self.assertEqual(self.emit(q, event, level=10, cap=11),
                             dict(place=2, left=1, servant="甲", level=10, cap=11))
            self.assertIn(2, q._care_progress)

    def test_prior_login_cannot_reseed_lifted_slot(self):
        q = self.loop()
        with TemporaryDirectory() as folder:
            history = SimpleNamespace(folder=Path(folder).resolve(), check=Mock())
            records = {"甲": dict(bondLevel=11, bondCap=12, bondFrom="lantern",
                                 bondMax=False, bondNext=500)}
            (history.folder / "roster.json").write_text(
                json.dumps({"servants": {"CH": records}}), encoding="utf-8")
            rows = [dict(place=2, name="甲", level=11), dict(place=3, name="乙", level=7)]
            with patch.object(bondprogress, "_recent_import", return_value={3: (7, 600)}) as load:
                bondprogress.begin(q, history, rows)
            self.assertEqual(load.call_args.args[2], {3})
            self.assertEqual(q._care_progress, {3: (7, 600)})
