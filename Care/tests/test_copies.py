"""Main-copy rules, live gates and optional CN recordings. No device is connected."""
from dataclasses import replace
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import cv2 as cv
import numpy as np

from care import faces, flow, numbers, vision as v
from care.planner import (Servant, Snapshot, copy_groups, feed_targets, from_gameplay,
                          load_local, next_action, preview)
from witchalice.device import to_design
from witchalice.waiting import Cancel, FakeClock

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = Path(os.environ.get("FGO_CARE_FIXTURES", ROOT / "Care/samples"))
CALIBRATION = next((p for p in SAMPLES.glob("商店校准-*") if (p / "detail4.png").is_file()), SAMPLES)
MAIN = Servant(3, 405000, "Sample", 4, 12, 40, 0, np_level=2, class_name="rider")


def copies(**edits):
    return Snapshot((replace(MAIN, instance_id=1, **edits), MAIN))


def queue(snapshot, priority=()):
    return [s["instance_id"] for s in preview(snapshot, priority)["feed_queue"]]


def replay():
    loop = SimpleNamespace(device=Mock(), log=Mock(), cancel=Cancel(), clock=FakeClock())
    return flow.Room(loop, ROOT, False)


class Grouping(unittest.TestCase):
    def test_level_then_np_then_identifiable_copy_before_priority(self):
        self.assertEqual(queue(copies(np_level=5, level=11), [1]), [3])
        self.assertEqual(queue(copies(np_level=1)), [3])
        self.assertEqual(queue(copies(np_level=5)), [1])
        self.assertEqual(queue(copies(np_level=5, level=11, svt_id=406000)), [3])
        self.assertEqual(queue(copies(np_level=5, svt_id=406000)), [1])
        self.assertEqual(queue(copies(np_level=2, svt_id=406000)), [1])

    def test_distinct_when_any_one_field_differs(self):
        for change in (dict(rarity=5), dict(class_name="saber"), dict(name="Sample II")):
            with self.subTest(change=change):
                snap = copies(svt_id=406000, **change)
                self.assertEqual(set(queue(snap)), {1, 3})

    def test_never_promote_lower_copy(self):
        for winner in (dict(level=40), dict(level=13, storage=True),
                       dict(level=13, can_enhance=False), dict(np_level=3, storage=True)):
            with self.subTest(winner=winner):
                self.assertEqual(queue(copies(**winner), [3]), [])

    def test_invalid_instance_and_storage_do_not_authorize_a_lower_copy(self):
        for changes in (dict(storage=None), dict(storage=0), dict(can_enhance=1),
                        dict(level=True), dict(svt_id=True), dict(class_name=" ")):
            with self.subTest(changes=changes):
                self.assertEqual(queue(copies(np_level=4, **changes)), [])
        self.assertEqual(queue(Snapshot((MAIN, replace(MAIN, np_level=5)))), [])
        self.assertEqual(queue(copies(level=13, storage=True, name=" Sample ")), [])

    def test_unknown_and_indistinguishable_copies(self):
        self.assertEqual(queue(copies()), [])
        self.assertEqual(queue(copies(np_level=None)), [])
        for change in (dict(name=""), dict(rarity=None), dict(class_name="")):
            self.assertEqual(queue(Snapshot((replace(MAIN, **change),))), [])
        self.assertEqual(queue(Snapshot((MAIN,), servants_complete=False)), [])
        self.assertEqual(queue(copies(level=15, np_level=None)), [])
        self.assertEqual(queue(Snapshot((replace(MAIN, level=1, np_level=None),))), [])

    def test_stronger_copy_in_storage_excludes_outside_grail(self):
        active = replace(MAIN, rarity=5, level=90, cap=90, ascension=4, bond=10)
        stored = replace(active, storage=True, instance_id=4)
        for changes in (dict(level=100, cap=100), dict(np_level=5),
                        dict(svt_id=406000, np_level=5)):
            with self.subTest(changes=changes):
                snap = Snapshot((active, replace(stored, **changes)))
                self.assertEqual(preview(snap)["grail_queue"], [])
                self.assertEqual(flow.candidates(snap), {})
        valid = Snapshot((active, replace(stored, level=80)))
        self.assertEqual(flow.candidates(valid), {active.svt_id: active})

    def test_truncated_or_salvaged_parsed_file(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            path = root / "toplogin-test.parsed.json"
            index = root / "assets/atlas/userdata/CN/servants.json"
            index.parent.mkdir(parents=True)
            index.write_text(json.dumps({"405000": ["Test", "rider", 4]}), encoding="utf-8")
            row = dict(id=3, svtId=405000, lv=12, limitCount=0, np=2, status=0, storage=False)
            valid = dict(servants=1, salvaged=False)
            for unsafe in ({}, dict(summary={}), dict(summary=dict(servants=1)),
                           dict(summary=dict(salvaged=False)),
                           dict(summary=dict(servants=2, salvaged=False)),
                           dict(summary=dict(servants=True, salvaged=False)),
                           dict(summary=dict(servants=1, salvaged=True)),
                           dict(complete=False, summary=valid)):
                path.write_text(json.dumps(dict(servants=[row], **unsafe)), encoding="utf-8")
                snapshot = load_local(root, roster_path=path)
                self.assertFalse(snapshot.roster_complete)
                self.assertEqual(queue(snapshot), [])
            path.write_text(json.dumps(dict(servants=[row], summary=valid)), encoding="utf-8")
            self.assertEqual(queue(load_local(root, roster_path=path)), [3])
            for field in ("status", "storage"):
                old = {k: v for k, v in row.items() if k != field}
                path.write_text(json.dumps(dict(servants=[old], summary=valid)), encoding="utf-8")
                self.assertFalse(load_local(root, roster_path=path).roster_complete)
            rows = [dict(row, id=i, status=status) for i, status in enumerate((0, "6", 16, 128), 1)]
            path.write_text(json.dumps(dict(servants=rows, summary=dict(valid, servants=4))), encoding="utf-8")
            snap = load_local(root, roster_path=path)
            self.assertTrue(snap.roster_complete)
            self.assertEqual([s.instance_id for s in snap.servants], [1, 3, 4])

    @unittest.skipUnless((ROOT / "assets/atlas/userdata/CN/servants.json").exists(),
                         "Requires local CN catalogue")
    def test_two_catalogue_ids_same_name_rarity_class(self):
        snap = from_gameplay({"servants": [
            dict(id=1, svtId=2300700, lv=9, limitCount=0, np=5),
            dict(id=2, svtId=2300800, lv=12, limitCount=0, np=1),
        ]}, root=ROOT)
        self.assertEqual([(s.name, s.class_name, s.rarity) for s in snap.servants],
                         [("岸波白野", "moonCancer", 4)] * 2)
        self.assertEqual(queue(snap), [2])


class CappedMains(unittest.TestCase):
    """Exercise real list/cap/portrait recognition on generated public cards."""

    def setUp(self):
        self.room = replay()
        self.room.grails = True
        self.room.log = Mock()
        self.owner = replace(MAIN, level=80, cap=80, ascension=4)
        self.low = replace(MAIN, instance_id=4, level=1, np_level=5)
        self.ssr = Servant(5,100100,"Other",5,90,90,4,bond=10,np_level=4,class_name="saber")
        self.snapshot = Snapshot((self.owner, self.low, self.ssr))
        self.current = self.enterContext(patch.object(flow, "active_snapshot", return_value=self.snapshot))
        self.enterContext(patch.object(flow, "has_embers", return_value=True))

    def tearDown(self):
        self.room.loop.device.tap.assert_not_called()
        self.room.loop.device.swipe.assert_not_called()
        self.assertEqual((self.room.used, self.room.cups), (0,0))

    @staticmethod
    def page(*cells):
        image = np.zeros((900,1600,3), np.uint8)
        for key in ("choose","feedTitle","allClasses","filterOff","status"):
            x,y,r,t = v.COORDS[key]
            image[y:t,x:r] = v.REFS[key]
        image[252:861,1258:1271] = 255
        with np.load(Path(numbers.__file__).with_name("numbers.npz"), allow_pickle=False) as refs:
            glyphs = [refs[f"t{i}"][0] for i in range(11)]
        for i,(sid,txt) in enumerate(cells):
            end = round(226.5+166.667*i)
            x,y = end-62,328
            file = ROOT/"assets/atlas/support/CN/faces"/str(sid)/"ascension_1.webp"
            image[y-75:y+65,x-70:x+70] = cv.resize(faces._read(file),(140,140))
            yy = y-59
            image[yy-12:yy+13,end-90:end+7] = 0
            image[yy-8:yy+8,end-121:end-95] = v.REFS["level"]
            for j,k in zip(numbers._COLUMNS[-len(txt):],txt):
                value = glyphs[10 if k=="/" else int(k)]
                image[yy-6:yy+7,end-90+j:end-80+j] = value[:,:,None]
        return image

    def test_shared_name_never_overrides_another_class_bond(self):
        low = replace(self.ssr, bond=3)
        high = replace(self.ssr, instance_id=6, svt_id=405000, bond=8, class_name="rider")
        self.current.return_value = Snapshot((low, high))
        self.room.verified_count = 2
        self.room.loop._care_latest = {high.name:12}
        self.room.loop._care_latest_ids = {high.svt_id:12}
        cards = [(None,SimpleNamespace(x=s.svt_id,y=300,cap=90,np_level=4),0) for s in (low,high)]
        with patch.object(flow,"match_card",side_effect=lambda root,a,x,y,sid:x==sid):
            pick = self.room.target(cards)
            self.assertEqual((pick.sid,pick.bond),(high.svt_id,12))
            self.room.loop._care_latest_ids[low.svt_id] = 14
            self.assertEqual(self.room.target(cards).sid,low.svt_id)
            self.current.return_value = Snapshot((low,replace(high,storage=True)))
            self.room.verified_count = 1
            self.room.loop._care_latest_ids = {}
            self.assertEqual(self.room.target(cards[:1]).bond,3)

    def test_real_grid_proves_main_before_disregarding_lower_np5(self):
        page = self.page((405000,"1/40"),(405000,"80/80"),(100100,"90/90"))
        self.assertEqual(v.grid(page)[0][0].unfinished, (1,40))
        self.assertEqual(next_action(self.snapshot).kind, "grail")
        # A stale import can show a main the script has just finished.
        self.current.return_value = Snapshot((replace(self.owner, level=76),self.low,self.ssr))
        _,card,high = self.room.scan(page)
        self.assertIsNone(card)
        self.assertEqual(self.room.verified_count, 3)
        self.assertEqual(self.room.target(high).sid, self.ssr.svt_id)
        self.assertEqual(self.room._copy_proofs[self.owner.svt_id][1], 80)
        self.current.return_value = self.snapshot
        with self.assertRaisesRegex(RuntimeError,"副本"):
            self.room._grail_main(self.room._grail_ready)

    def test_no_main_or_ambiguous_details_still_block_all_grails(self):
        for change in (dict(storage=True),dict(can_enhance=False),dict(class_name="saber"),
                       dict(name="Similar"),dict(rarity=3),dict(np_level=None)):
            changed = Snapshot((replace(self.owner, **change),self.low,self.ssr))
            self.assertNotEqual(next_action(changed).kind,"grail")
            self.assertNotIn(self.low.svt_id,copy_groups(changed))
        self.assertEqual(next_action(Snapshot((replace(self.owner,cap_exact=False),
                                               self.low,self.ssr))).kind, "stop")
        self.assertEqual(next_action(Snapshot((replace(self.owner,level=75),
                                               self.low,self.ssr))).kind, "feed")

    def test_stale_extra_missing_or_unknown_cells_are_not_a_copy(self):
        winner = (405000,"80/80")
        ssr = (100100,"90/90")
        low = (405000,"1/40")
        for cells in ((low, (201300,"80/80"), ssr), (low, (405000,"70/70"), ssr),
                      ((405000,"2/40"), winner, ssr), ((405000,"1/50"), winner, ssr),
                      ((405000,""), winner, ssr), (low, low, winner, ssr),
                      (low, (405000,""), ssr), ((201300,"1/20"), winner, ssr)):
            with self.subTest(cells=cells), self.assertRaisesRegex(RuntimeError,"部分等级"):
                self.room.scan(self.page(*cells))
            self.assertIsNone(self.room._grail_ready)
            self.assertFalse(self.room._copy_proofs)
            self.assertEqual(self.room.verified_count,0)
        self.room.capped_previews.append(np.zeros((74,100,3),np.uint8))
        with self.assertRaisesRegex(RuntimeError,"部分等级"):
            self.room.scan(self.page(low,winner,ssr))

    def test_same_level_must_confirm_both_np_digits_and_instance_counts(self):
        lower = replace(self.low, level=80, cap=85, np_level=1)
        group = copy_groups(Snapshot((self.owner,lower)))[self.owner.svt_id]
        sid = self.owner.svt_id
        high = v.Card(164,328,80,0,np_level=2)
        low = v.Card(331,328,None,1,(80,85),1)
        self.assertEqual(flow._copy_cap(group, [(sid,high),(sid,low)]),80)
        for a,b in ((high,replace(low,np_level=None)),(replace(high,np_level=None),low),
                    (high,replace(low,np_level=2)),(high,replace(low,np_level=3))):
            self.assertIsNone(flow._copy_cap(group, [(sid,a),(sid,b)]))
        self.assertIsNone(flow._copy_cap(group, [(sid,high),(sid,low),(sid,low)]))
        self.assertIsNone(flow._copy_cap(group, [(sid,low)]))
        self.assertEqual(copy_groups(Snapshot((self.owner,replace(lower,np_level=2)))),{})

    def test_missing_singleton_cannot_hide_behind_a_duplicate(self):
        # Eight active cards with seven distinct IDs. Two copies of the same
        # capped servant are visible while a different 10/40 card is missing.
        active=(self.owner,replace(self.owner,instance_id=4,np_level=1),self.ssr,
                *(replace(self.owner,instance_id=i,svt_id=300000+i,name=f"Card {i}")
                  for i in range(6,10)))
        absent=replace(MAIN,instance_id=10,svt_id=300010,name="Missing",level=10)
        self.current.return_value=Snapshot((*active,absent))
        page=self.page(*[(100100,"90/90") if s==self.ssr else (405000,"80/80") for s in active])
        ids={c.x:s.svt_id for c,s in zip(v.grid(page)[0],active)}
        with patch.object(flow,"identify_card",side_effect=lambda root,a,x,y:ids[x]), \
             patch.object(flow,"match_card",side_effect=lambda root,a,x,y,s:ids[x]==s):
            with self.assertRaisesRegex(RuntimeError,"名单不符"):
                self.room.scan(page)
            self.assertEqual(self.room.verified_count,0)
            self.assertIsNone(self.room._grail_ready)
            self.assertFalse(self.room._copy_proofs)
            self.assertIsNone(self.room._grouped_pass)

    def test_partial_final_row_vetoes_a_grail_even_for_known_ids(self):
        # Every ID is visible in the first seven cells. grid() correctly
        # declines to construct an extra row from only one or two labels.
        for tail in (1,2):
            with self.subTest(tail=tail):
                page=self.page((100100,"90/90"), *[(405000,"80/80")]*6)
                extra=self.page(*[(405000,"1/40")]*tail)
                page[431:571,94:444]=extra[253:393,94:444]
                self.assertEqual([len(row) for row in v.grid(page)],[7])
                copies=tuple(replace(self.owner,instance_id=10+i) for i in range(6+tail))
                self.current.return_value=Snapshot((self.ssr,*copies))
                with self.assertRaisesRegex(RuntimeError,"末行"):
                    self.room.scan(page)
                self.assertEqual(self.room.verified_count,0)
                self.assertIsNone(self.room._grail_ready)

    def test_grouped_copies_need_a_current_complete_identity_pass(self):
        other=replace(self.owner,instance_id=7,svt_id=201300,name="Other B",class_name="archer")
        self.current.return_value=Snapshot((*self.snapshot.servants,other))
        page=self.page((100100,"90/90"),(405000,"80/80"),(201300,"80/80"))
        high=self.room.scan(page)[2]
        self.assertEqual(self.room.verified_count,3)
        self.assertEqual(self.room.target(high).sid,self.ssr.svt_id)
        self.current.return_value=Snapshot((self.owner,self.ssr,other))
        with self.assertRaisesRegex(RuntimeError,"名单"):
            self.room.target(high)
        self.current.return_value=Snapshot((*self.snapshot.servants,replace(other,svt_id=201301)))
        with self.assertRaisesRegex(RuntimeError,"名单"):
            self.room.target(high)
        self.assertIsNone(self.room._grail_ready)
        with self.assertRaisesRegex(RuntimeError,"名单不符"):
            self.room.scan(page)
        self.assertIsNone(self.room._grouped_pass)
        self.assertEqual(self.room.verified_count,0)

    def test_grouping_cannot_absorb_an_excess_or_unread_portrait(self):
        # There are three copies of A, one of B, and one SSR. Four visible
        # cards cover all IDs, but the fourth cannot be another B or unknown.
        other=replace(self.owner,instance_id=7,svt_id=201300,name="Other B",class_name="archer")
        self.current.return_value=Snapshot((*self.snapshot.servants,other,
                                            replace(self.low,instance_id=8)))
        page=self.page((100100,"90/90"),(405000,"80/80"),(201300,"80/80"),(201300,"80/80"))
        for extra in (201300,None):
            with self.subTest(extra=extra), \
                 patch.object(flow,"identify_card",side_effect=[100100,405000,201300,extra]), \
                 patch.object(flow,"match_card",return_value=True), \
                 self.assertRaisesRegex(RuntimeError,"名单不符"):
                self.room.scan(page)
            self.assertIsNone(self.room._grouped_pass)
            self.assertEqual(self.room.verified_count,0)

    def test_five_star_copy_requires_verified_pass_and_live_np_before_grail(self):
        low = replace(self.ssr, instance_id=7, level=1, cap=50, np_level=5, ascension=0)
        self.current.return_value = Snapshot((self.owner,low,self.ssr))
        page = self.page((100100,"1/50"),(405000,"80/80"),(100100,"90/90"))
        _,card,high = self.room.scan(page)
        self.assertIsNone(card)
        target = self.room.target(high)
        self.assertEqual((target.sid,target.level,target.np),(100100,90,4))
        with patch.object(self.room,"_detail_np",return_value=1) as read:
            with self.assertRaisesRegex(RuntimeError,"宝具等级"):
                self.room.grail(page,target)
            read.assert_called_once()
            with self.assertRaisesRegex(RuntimeError,"完整扫描"):
                self.room.grail(page,target)
            read.assert_called_once()

    def test_another_unverified_card_cannot_inherit_a_successful_pass(self):
        page = self.page((405000,"1/40"),(405000,"80/80"),(100100,"90/90"))
        target = self.room.target(self.room.scan(page)[2])
        self.assertIsNotNone(target)
        self.current.return_value = Snapshot((*self.snapshot.servants,
                                              replace(self.low,instance_id=7,svt_id=201300,
                                                      name="Third",class_name="archer")))
        bad = self.page((405000,"1/40"),(405000,"80/80"),(100100,"90/90"),(201300,""))
        with self.assertRaisesRegex(RuntimeError,"部分等级"):
            self.room.scan(bad)
        self.assertIsNone(self.room._grail_ready)
        self.assertFalse(self.room._copy_proofs)
        with self.assertRaisesRegex(RuntimeError,"完整扫描"):
            self.room.grail(bad,target)

    def test_238_card_contiguous_pass_distinguishes_a_copy_and_an_unread_card(self):
        room = replay()
        room.log = Mock()
        room.grails = True
        room.used = 142
        others = tuple(replace(self.owner, instance_id=100+i, svt_id=300000+i, name=f"Card {i}")
                       for i in range(235))
        self.current.return_value = Snapshot((self.low, self.owner, self.ssr, *others))
        frames, grids, cells = [], {}, {}
        for k,start in enumerate([*range(0,31,2),31]):
            frame = np.zeros((900,1600,3),np.uint8)
            frame[252+32*k:349+32*k,1258:1271] = 255
            frames.append(frame)
            rows = grids[id(frame)] = []
            for line in range(3):
                index = start+line
                y = 325+178*line
                frame[y-49:y-21,99:1224] = np.random.default_rng(index).integers(
                    0,255,size=(28,1125,3),dtype=np.uint8)
                row = []
                for col in range(7):
                    n = index*7+col
                    x = round(226.5+166.667*col)-62
                    sid = {0:405000,130:405000,237:100100}.get(n,300000+n-(1 if n<=130 else 2))
                    cells[id(frame),x,y] = sid
                    row.append(v.Card(x,y,None,col,(1,40)) if n==0 else
                               v.Card(x,y,90 if n==237 else 80,col))
                rows.append(row)
        self.enterContext(patch.object(v,"grid",side_effect=lambda frame:grids[id(frame)]))
        self.enterContext(patch.object(v,"screen",return_value="list"))
        self.enterContext(patch.object(v,"shows",return_value=True))
        self.enterContext(patch.object(flow,"identify_card",side_effect=lambda root,a,x,y:cells[id(a),x,y]))
        self.enterContext(patch.object(flow,"match_card",side_effect=lambda root,a,x,y,s:cells[id(a),x,y]==s))
        for unknown in (False,True):
            if unknown:
                last = grids[id(frames[-1])][-1]
                last[4] = replace(last[4],cap=None)
            with patch.object(room,"move",side_effect=frames[1:]) as move:
                _,card,high = room.scan(frames[0])
            self.assertEqual(move.call_count,len(frames)-1)
            self.assertIsNone(card)
            if unknown:
                self.assertIsNone(room.target(high))
                self.assertEqual(room.log.call_args.kwargs,dict(unknown=1,unverified=0,previews=0))
                self.assertEqual(room.verified_count,0)
            else:
                self.assertEqual(room.verified_count,238)
                self.assertEqual(room.target(high).sid,self.ssr.svt_id)
            self.assertEqual((room.used,room.cups),(142,0))
            room.loop.device.tap.assert_not_called()


class Gates(unittest.TestCase):
    def setUp(self):
        self.room = replay()
        self.frame = np.zeros((900, 1600, 3), np.uint8)
        self.card = v.Card(498, 390, None, 2, (12, 40))
        self.identify = self.enterContext(patch.object(flow, "identify_card", return_value=405000))
        self.snapshot = self.enterContext(patch.object(flow, "active_snapshot",
                                                       return_value=copies(level=1)))
        self.enterContext(patch.object(flow, "switches", return_value=dict(embers=True)))

    def tearDown(self):
        self.room.loop.device.tap.assert_not_called()
        self.assertEqual((self.room.used, self.room.cups), (0, 0))

    def read_detail(self, ranks, *, moving=False):
        def panel(offset):
            a = self.frame.copy()
            for key in ("copyDetails", "copyClose", "copySlider"):
                x, y, r, b = v.COORDS[key]
                shift = offset if key == "copySlider" else 0
                a[y+shift:b+shift, x:r] = v.REFS[key]
            return a
        start, first, last = panel(0), panel(185), panel(230)
        second = panel(190) if moving else first
        self.room.expect = Mock(side_effect=[start, first, last, self.frame])
        self.room.read = Mock(side_effect=[second, last])
        self.room.press = Mock()
        self.room._unchanged_card = Mock(return_value=self.frame)
        with patch.object(flow, "match_card", return_value=True), \
             patch.object(flow, "match_portrait", return_value=True), \
             patch.object(v, "detail_np", side_effect=ranks):
            return self.room._detail_np(self.frame, self.card, MAIN.svt_id)

    def test_long_panel_needs_a_second_pair(self):
        self.assertEqual(self.read_detail([None, None, 3, 3]), 3)
        drags = self.room.loop.device.swipe.call_args_list
        self.assertEqual(len(drags), 3)
        start, end, _ = drags[-1].args
        self.assertEqual(start[0], end[0])
        self.assertTrue(0 < end[1] - start[1] < 80)

    def test_detail_does_not_retry_a_disagreement(self):
        self.assertIsNone(self.read_detail([2, 3]))
        self.assertEqual(self.room.loop.device.swipe.call_count, 2)

    def test_detail_does_not_follow_moving_slider(self):
        self.assertIsNone(self.read_detail([None, None], moving=True))
        self.assertEqual(self.room.loop.device.swipe.call_count, 2)

    def test_detail_ends_after_one_extra_drag(self):
        self.assertIsNone(self.read_detail([None, None, None, 3]))
        self.assertEqual(self.room.loop.device.swipe.call_count, 3)

    def test_only_exact_duplicate_and_monotone_single(self):
        self.assertTrue(self.room.can_feed_card(self.frame, replace(self.card, np_level=2)))
        for lv, cap in [(1, 40), (11, 40), (12, 50), (13, 40)]:
            other = replace(self.card, unfinished=(lv, cap))
            self.assertFalse(self.room.can_feed_card(self.frame, other))
        self.identify.return_value = None
        self.assertFalse(self.room.can_feed_card(self.frame, self.card))
        self.identify.return_value = 405000
        self.snapshot.return_value = Snapshot((MAIN,))
        self.room._main_copies(refresh=True)
        self.assertTrue(self.room.can_feed_card(self.frame, replace(self.card, unfinished=(20, 40))))
        self.assertFalse(self.room.can_feed_card(self.frame, replace(self.card, unfinished=(1, 40))))

    def test_list_np_or_detail_required_for_same_level(self):
        self.snapshot.return_value = copies(np_level=1)
        with patch.object(self.room, "_detail_np", side_effect=(1, None, 2)) as read:
            for expected in (False, False, True):
                self.assertEqual(self.room.can_feed_card(self.frame, self.card), expected)
            self.assertFalse(self.room.can_feed_card(self.frame, replace(self.card, np_level=1)))
            self.assertTrue(self.room.can_feed_card(self.frame, replace(self.card, np_level=2)))
            self.assertEqual(read.call_count, 3)

    def test_old_snapshot_lower_copy_reaches_main_level(self):
        self.snapshot.return_value = copies(level=1, np_level=1)
        with patch.object(self.room, "_detail_np", return_value=1) as detail:
            self.assertFalse(self.room.can_feed_card(self.frame, self.card))
            detail.assert_called_once()
        self.assertFalse(self.room.can_feed_card(self.frame, replace(self.card, np_level=1)))
        self.assertTrue(self.room.can_feed_card(self.frame, replace(self.card, np_level=2)))

    def test_fresh_level_one_copy_needs_np_but_advanced_single_does_not(self):
        self.snapshot.return_value = Snapshot((replace(MAIN, level=1),))
        low = replace(self.card, unfinished=(1, 40))
        with patch.object(self.room, "_detail_np", side_effect=(1, None, 2)) as detail:
            for expected in (False, False, True):
                self.assertEqual(self.room.can_feed_card(self.frame, low), expected)
            self.assertTrue(self.room.can_feed_card(self.frame, self.card))
            self.assertFalse(self.room.can_feed_card(self.frame, replace(low, np_level=1)))
            self.assertEqual(detail.call_count, 3)

    def test_live_scan_rejects_incomplete_roster(self):
        self.snapshot.return_value = Snapshot((MAIN,), servants_complete=False, source="parsed")
        with self.assertRaisesRegex(RuntimeError, "数据不完整"):
            self.room.can_feed_card(self.frame, self.card)

    def test_only_verified_plus_two_cap_after_grail_with_weaker_stored_copy(self):
        active = replace(MAIN, rarity=5, level=90, cap=90, ascension=4, bond=10)
        stored = replace(active, instance_id=7, level=80, storage=True)
        self.snapshot.return_value = Snapshot((active, stored))
        card = replace(self.card, unfinished=(90, 92), np_level=2)
        self.assertFalse(self.room.can_feed_card(self.frame, card))
        self.room.after_cup = flow.Target(active.svt_id, 90, 304, active.name, 2, 10)
        self.assertTrue(self.room.can_feed_card(self.frame, card))
        for lv, cap in ((91, 92), (90, 94), (80, 90)):
            self.assertFalse(self.room.can_feed_card(self.frame, replace(card, unfinished=(lv, cap))))
        self.assertFalse(self.room.can_feed_card(self.frame, replace(card, np_level=1)))

    def test_skip_when_winner_stored_or_other_id(self):
        for winning in (dict(storage=True), dict(svt_id=406000)):
            self.snapshot.return_value = copies(level=13, **winning)
            self.room._main_copies(refresh=True)
            self.assertFalse(self.room.can_feed_card(self.frame, self.card))

    def test_select_rejects_fast_scan_bypassing_filter(self):
        with patch.object(v, "screen", return_value="list"):
            with self.assertRaisesRegex(RuntimeError, "主本"):
                self.room.select(self.frame, replace(self.card, unfinished=(1, 40)))
        self.room.loop.device.screenshot.assert_not_called()

    def test_feed_requires_one_shot_selection_and_verified_portrait(self):
        with patch.object(self.room, "_settled_feed", return_value=self.frame):
            with self.assertRaisesRegex(RuntimeError, "主本"):
                self.room.feed(self.frame)
            self.room._selected = feed_targets(copies(level=1))[405000]
            with patch.object(flow, "match_portrait", return_value=False):
                with self.assertRaisesRegex(RuntimeError, "预览"):
                    self.room.feed(self.frame)
            self.assertIsNone(self.room._selected)

    def test_resume_refuses_non_list(self):
        self.room.loop.device.screenshot.return_value = self.frame
        with self.assertRaisesRegex(RuntimeError, "强化列表"):
            self.room.resume_list()


@unittest.skipUnless((CALIBRATION / "enhance1.png").is_file(), "Local CN recordings only")
class RecordedCopies(unittest.TestCase):
    def setUp(self):
        self.room = replay()
        self.enterContext(patch.object(flow, "switches", return_value=dict(embers=True)))

    def frame(self, name):
        return v.normal(to_design(faces._read(CALIBRATION / (name + ".png"))))

    def test_np_sorted_list_and_detail_values(self):
        for rank, name in enumerate(("np_one", "detail4", "np3", "np_four", "np_five"), 1):
            self.assertEqual(v.detail_np(self.frame(name)), rank)
        self.assertIsNone(v.detail_np(self.frame("detail1")))
        self.assertIsNone(v.detail_np(self.frame("listnp_top")))
        a = self.frame("listnp2")
        card = v.grid(a)[2][4]
        self.assertEqual((card.y, card.np_level, card.unfinished), (638, 4, (1, 40)))
        self.assertEqual(faces.identify_card(ROOT, a, card.x, card.y), 602600)
        sample = replace(MAIN, svt_id=602600, level=1, np_level=4)
        snap = Snapshot((sample, replace(sample, instance_id=5, np_level=3)))
        with patch.object(flow, "active_snapshot", return_value=snap):
            self.assertTrue(self.room.can_feed_card(a, card))
        self.room.loop.device.swipe.assert_not_called()

    def test_level_order_checks_np_via_detail_and_restores_list(self):
        a, detail, np, back = (self.frame(name) for name in
                               ("enhance1", "detail1", "detail4", "enhance_back"))
        card = v.grid(a)[0][2]
        self.assertEqual(faces.identify_card(ROOT, a, card.x, card.y), 405000)
        sample = replace(MAIN, level=1)
        snap = Snapshot((sample, replace(sample, instance_id=5, np_level=1)))
        device = self.room.loop.device
        device.screenshot.side_effect = (a, detail, np, np, back, back)
        with patch.object(flow, "active_snapshot", return_value=snap):
            self.assertTrue(self.room.can_feed_card(a, card))
            self.assertTrue(self.room.can_feed_card(a, card))
        self.assertEqual(device.swipe.call_count, 2)
        self.assertEqual(device.swipe.call_args_list[0].args[2], 1.4)
        # Keep the rank inside the panel for short NP descriptions.
        start, end, _ = device.swipe.call_args_list[1].args
        self.assertEqual(start[0],end[0])
        self.assertLessEqual(end[1]-start[1],round(215*1.2))
        self.assertGreater(end[1]-start[1],round(185*1.2))
        device.tap.assert_called_once()
        self.assertLess(device.tap.call_args.args[0], 105)  # Close abilities, no lock change.

    def test_resume_rechecks_both_frames_then_scans_for_main_copy(self):
        a = self.frame("enhance1")
        self.room.loop.device.screenshot.return_value = a
        snap = Snapshot((replace(MAIN, level=1),))
        with patch.object(flow, "active_snapshot", return_value=snap), \
                patch.object(self.room, "_detail_np", return_value=2), \
                patch.object(self.room, "select", side_effect=RuntimeError("test stop")) as select:
            with self.assertRaisesRegex(RuntimeError, "test stop"):
                self.room.resume_list()
        self.assertEqual(select.call_args.args[1], v.grid(a)[0][2])
        self.room.loop.device.tap.assert_not_called()
        self.assertEqual(self.room.loop.device.screenshot.call_count, 2)


if __name__ == "__main__":
    unittest.main()
