"""All examples are synthetic. No game installation or personal data required."""

from dataclasses import replace
import gzip
import json
from pathlib import Path
import tempfile
import unittest

from care.planner import Servant, Snapshot, from_gameplay, load_local, next_action, preview


def unit(i, **changes):
    base = Servant(i, 1000 + i, f"Test {i}", 5, 90, 90, 4,
                   grails=0, np_level=1, bond=3, class_name="saber")
    return replace(base, **changes)


class TestPlanner(unittest.TestCase):
    def test_feed_before_grail_even_above_100(self):
        ready = unit(1, np_level=5)
        high = unit(2, level=119, cap=120, grails=15)
        low = unit(3, level=1, cap=20, rarity=1, ascension=0)
        snap = Snapshot((ready, low, high))
        self.assertEqual(next_action(snap).kind, "feed")
        self.assertEqual(next_action(snap).target, high)
        for priority in ([low.svt_id], [low.name], [str(low.instance_id)]):
            self.assertEqual(next_action(snap, priority).target, low)
        self.assertEqual(next_action(Snapshot((replace(high, level=120),))).kind, "stop")

    def test_feed_tie_break_and_storage(self):
        a, b = unit(1, level=80), unit(2, level=80, np_level=2)
        copy = replace(b, instance_id=5, np_level=1)
        skip = unit(3, level=89, storage=True)
        excluded = unit(4, level=88, can_enhance=False)
        result = preview(Snapshot((copy, skip, excluded, b, a)))
        self.assertEqual([s["instance_id"] for s in result["feed_queue"]], [2, 1])

    def test_grails_np_level_bond_then_id(self):
        a = unit(1, np_level=4, level=98, cap=98, grails=4, bond=15)
        b = unit(2, np_level=5, bond=15)
        c = unit(3, np_level=5, level=92, cap=92, grails=1, bond=11)
        d = unit(4, np_level=5, level=92, cap=92, grails=1, bond=12)
        e = unit(6, np_level=5, level=92, cap=92, grails=1, bond=12)
        snap = Snapshot((e, a, b, c, d))
        result = preview(snap, [a.name])
        self.assertEqual([s["instance_id"] for s in result["grail_queue"]], [4, 6, 3, 2, 1])
        self.assertEqual(next_action(snap).target, d)
        self.assertEqual(next_action(snap).next_cap, 94)

    def test_one_grail_then_feed_then_stop_at_100(self):
        current = unit(1, level=98, cap=98, grails=4)
        action = next_action(Snapshot((current,)))
        self.assertEqual((action.kind, action.next_cap), ("grail", 100))
        opened = replace(current, cap=100, grails=5)
        self.assertEqual(next_action(Snapshot((opened,))).kind, "feed")
        full = replace(opened, level=100)
        self.assertEqual(next_action(Snapshot((full,))).kind, "stop")

    def test_never_grail_exclusions(self):
        for changed in (dict(ascension=3), dict(storage=True), dict(rarity=4),
                        dict(can_enhance=False), dict(can_grail=False), dict(bond=None),
                        dict(np_level=None), dict(cap_exact=False),
                        dict(level=99, cap=99), dict(level=102, cap=102)):
            with self.subTest(changed=changed):
                self.assertEqual(next_action(Snapshot((unit(1, **changed),))).kind, "stop")
        self.assertEqual(next_action(Snapshot(())).kind, "stop")

    def test_incomplete_blocks_grails(self):
        snap = Snapshot((unit(1), unit(2, rarity=3, cap_exact=False)))
        self.assertEqual(next_action(snap).kind, "stop")
        self.assertEqual(next_action(Snapshot((unit(1),), servants_complete=False)).kind, "stop")


class TestGameplay(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.masters = {
            11: dict(type=1, rarity=5, name="Test A", className="saber"),
            12: dict(type="normal", rarity=1, name="Test B", className="caster"),
            13: dict(type=3, rarity=5, name="Test EXP", classId=8),
            14: dict(type="combineMaterial", rarity=4, name="Test EXP"),
            15: dict(type=7, name="Test Fou"),
            16: dict(type=6, name="Test CE"),
            17: dict(type=8, name="Test CE EXP"),
            18: dict(type=12, name="Test NP"),
        }

    def read(self, *rows, **more):
        return from_gameplay(dict(userSvt=rows, **more), self.masters, root=self.root)

    def test_separate_archive_is_ranked_but_never_spent(self):
        own = dict(id=1, svtId=11, lv=12, limitCount=0, np=3)
        stored = dict(own, id=2, np=4)
        fire = dict(id=3, svtId=13, isLock=0)
        snap = self.read(own, userSvtStorage=[stored, fire])
        self.assertTrue(snap.roster_complete)
        self.assertTrue(snap.servants[1].storage)
        self.assertFalse(snap.embers[0].usable)
        self.assertEqual(next_action(snap).kind, "stop")
        weaker = self.read(own, userSvtStorage={"2":dict(stored, np=2)})
        self.assertEqual(next_action(weaker).target.instance_id, 1)
        with self.assertRaises(ValueError):
            self.read(own, userSvtStorage=[own])

    def test_ambiguous_archive_and_status_do_not_authorize_any_feed(self):
        own = dict(id=1, svtId=11, lv=12, limitCount=0, np=3)
        for invalid in (self.read(own, userSvtStorage=[dict(own, id=2, storage=False)]),
                        self.read(own, dict(own, id=2, storage=False, isStorage=True)),
                        self.read(own, dict(own, id=2, status=None))):
            self.assertFalse(invalid.roster_complete)
            self.assertEqual(next_action(invalid).kind, "stop")

    def test_classify_only_ember_types(self):
        s = self.read(*[dict(id=i, svtId=sid, isLock=lock, storage=stored)
                        for i, (sid, lock, stored) in enumerate(
                            [(13, False, False), (14, 1, False), (13, 0, True),
                             (14, None, False), (15, 0, False), (16, 0, False),
                             (17, 0, False), (18, 0, False)], 1)])
        self.assertEqual(len(s.embers), 4)
        self.assertTrue(s.embers_complete)
        self.assertEqual([e.instance_id for e in s.embers if e.usable], [1])
        self.assertEqual(preview(s)["usable_ember_count"], 1)
        self.assertFalse(s.servants)

    def test_full_dictionary_and_real_cap(self):
        row = dict(svtId=11, lv=92, limitCount=4, exceedCount=1,
                   exp=123, treasureDeviceLv=5, isLock=True)
        data = dict(userSvt={"100": row}, master_svt=self.masters,
                    userSvtCollection={"11": dict(friendshipRank=13, maxLv=120)})
        s = from_gameplay(data, root=self.root)
        self.assertEqual((s.servants[0].bond, s.servants[0].exp, s.servants[0].cap), (13, 123, 92))
        self.assertEqual(next_action(s).kind, "grail")
        row.update(exceedCount=2)
        s = from_gameplay(data, root=self.root)
        self.assertEqual((next_action(s).kind, next_action(s).next_cap), ("feed", 94))

    def test_ascension_and_low_rarity_grails(self):
        for rarity, first, final in [(0, 25, 65), (1, 20, 60), (2, 25, 65), (3, 30, 70),
                                     (4, 40, 80), (5, 50, 90)]:
            self.masters[12]["rarity"] = rarity
            for asc in range(5):
                s = self.read(dict(id=1, svtId=12, lv=1, limitCount=asc))
                self.assertEqual(s.servants[0].cap, first + 10 * asc)
            s = self.read(dict(id=1, svtId=12, lv=final, limitCount=4, exceedCount=1))
            self.assertEqual(s.servants[0].cap, [70, 70, 70, 75, 85, 92][rarity])

    def test_unknown_cap_only_best_copy(self):
        s = self.read(dict(id=1, svtId=11, lv=90, limitCount=4, np=5, bondLevel=12),
                      dict(id=2, svtId=11, lv=113, limitCount=4),
                      dict(id=3, svtId=11, lv=119, limitCount=4, np=2),
                      dict(id=4, svtId=11, lv=1, limitCount=0, storage=True))
        self.assertEqual([(v.cap, v.cap_exact) for v in s.servants],
                         [(90, False), (114, True), (120, True), (50, True)])
        self.assertEqual(next_action(s).target.instance_id, 3)
        self.assertEqual(preview(s)["feed_count"], 1)

    def test_conflicts_never_authorize_grails(self):
        valid = dict(id=1, svtId=11, lv=90, limitCount=4, exceedCount=0, np=5, bondLevel=3)
        for bad in [dict(id=2, svtId=99999), dict(valid, id=2, lvMax=92),
                    dict(valid, id=2, lv=119), dict(valid, id=2, exceedCount=-1),
                    dict(valid, id=2, storage=None), dict(valid, id=2, canEnhance="??")]:
            s = self.read(valid, bad)
            self.assertFalse(s.servants_complete)
            self.assertEqual(next_action(s).kind, "stop")
        with self.assertRaises(ValueError):
            self.read(valid, valid)
        self.assertEqual(next_action(self.read(valid, complete=False)).kind, "stop")

    def test_offline_file_filters_static_limits_and_preview(self):
        atlas = self.root / "assets" / "atlas"
        index = atlas / "userdata" / "CN" / "servants.json"
        index.parent.mkdir(parents=True)
        index.write_text(json.dumps({"11": ["Test", "saber", 5, 10]}), encoding="utf-8")
        static = atlas / "sim" / "raw" / "CN" / "svt" / "11.json.gz"
        static.parent.mkdir(parents=True)
        limits = [dict(limitCount=i, lvMax=l) for i, l in enumerate([45, 55, 65, 80, 90])]
        with gzip.open(static, "wt", encoding="utf-8") as stream:
            json.dump({"data": {"id": 11, "limits": limits}}, stream)
        folder = self.root / "config" / "accounts" / "test" / "sniffs"
        folder.mkdir(parents=True)
        path = folder / "toplogin-20260101-000000.parsed.json"
        record = dict(id=1, svtId=11, limitCount=0, lv=20, np=2, status=0, storage=False)
        game = dict(servants=[record, dict(record, id=2, lv=90, limitCount=4)],
                    summary=dict(servants=2, salvaged=False),
                    collection=[dict(svtId=11, friendshipRank=9, maxLv=120)])
        path.write_text(json.dumps(game), encoding="utf-8")
        snap = load_local(self.root)
        result = preview(snap)
        self.assertEqual((result["servant_count"], result["feed_count"], result["grail_count"]),
                         (2, 0, 1))
        self.assertEqual(result["action"]["kind"], "stop")
        self.assertEqual((snap.servants[0].cap, snap.servants[0].bond), (45, 9))
        self.assertFalse(result["embers_complete"])
        self.assertIsNone(result["ember_count"])
        self.assertFalse(result["grail_queue"][0]["cap_exact"])
        self.assertEqual(json.loads(json.dumps(result)), result)
        with self.assertRaises(ValueError):
            load_local(self.root, roster_path=folder / "some-other-file.txt")
        other = folder.parent.parent / "other" / "sniffs" / path.name
        other.parent.mkdir(parents=True)
        other.write_text("invalid", encoding="utf-8")
        with self.assertRaises(ValueError):
            load_local(self.root)
        self.assertEqual(load_local(self.root, roster_path=path), snap)


if __name__ == "__main__":
    unittest.main()
