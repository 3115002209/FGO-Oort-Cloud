"""Synthetic CH overlays. Uses engine templates, no account, images or device."""
from itertools import chain, repeat
from dataclasses import replace
from pathlib import Path
import sys
from types import MethodType, SimpleNamespace
from unittest import TestCase, main
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "Care")]
import engine
engine.prepare()

import numpy as np
from care import integration, bondbanner
from witchalice.files.team import Team
from witchalice.flows import quest
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.vision.readers import Readers
from witchalice.waiting import Cancel, FakeClock


def number(frame, box):
    # Synthetic NEXT values at the real column locations. No system OCR.
    x, y = box[:2]
    a, b, c = map(int, frame[y, x])
    return (a*65536 + b*256 + c) or None


class Banner(TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cl = Classifier.load("CH")
        cls.layout = Layout.load("CH")
        cls.rd = Readers.load("CH")
        integration.install(ROOT)

    def setUp(self):
        self.enterContext(patch.object(integration, "_catalog", return_value={
            name: (str(i), 5 if i < 5 else 4) for i, name in enumerate("甲乙丙丁戊己", 1)}))
        self.enterContext(patch.object(bondbanner, "_growth", return_value={5: 365000, 6: 315000}))
        self.enterContext(patch.object(self.rd, "_number", side_effect=number))

    def frame(self, mode="banner", rank=9, points=362000, *, half=False, other=7, rest=94000):
        a = np.zeros((1080, 1920, 3), dtype=np.uint8)
        for key in ({"banner": ["bond.banner"], "panel": ["results.bond.title", "tap.continue"],
                     "both": ["bond.banner", "results.bond.title"], "blank": []}[mode]):
            template = self.cl.templates[key]
            x, y = template.region[:2]
            h, w = template.image.shape[:2]
            a[y:y+h, x:x+w] = template.image
        spec = self.rd.spec["results"]["columns"]
        for col, level in enumerate([3, 4, 5, rank, other]):
            x0 = spec["first"] + col*spec["pitch"]
            for i in range(10):
                x, y = round(x0 + 46 + (i % 5)*48.5), (654, 706)[i//5]
                a[y-6:y+7, x-6:x+7] = 210 if i < level else 70
                if half and i == 8 and col == 3:
                    a[y-6:y+7, x+1:x+7] = 70
            n = points if col == 3 else rest
            a[786, round(x0)+126] = (n >> 16, n >> 8 & 255, n & 255)
        return a

    def loop(self, *extra, before=3000, support=2):
        team = Team("offline", "CH", "grand", None, 5, support_place=support, servants=tuple("甲乙丙丁戊己"))
        # An obscured column causes the original engine to poll for MAX.
        frames = chain(extra, repeat(self.frame("blank")))
        device = SimpleNamespace(tap=Mock(), screenshot=Mock(side_effect=frames))
        q = quest.QuestLoop(device, self.layout, self.cl, self.rd, team, Cancel(), FakeClock(), Mock())
        q.uncapped = True
        q._care_progress = {4: (5, 100000), 5: (8, before)}
        q._care_post["nine"] = "replace"
        return q

    def show(self, q, a):
        found = self.cl.classify(a)[0]
        self.assertIn(found, ("results", "bond"))
        q._handle(found, a, True, False)
        self.assertEqual(q.result.runs, 0)

    def drops(self, q):
        q._handle("drops", self.frame("blank"), True, False)
        self.assertEqual(q.result.runs, 1)
        self.assertIsNone(getattr(q, "_care_banner", None))
        self.assertFalse(q.to_feed)
        self.assertFalse(q.result.lanterns)
        for action in q.device.tap.call_args_list:
            self.assertIn(action.args, [self.layout.rect(s).center for s in ("results.next", "drops.next")])

    def uncertain(self, q):
        self.assertIn(5, q.bond_full)
        self.assertNotIn(5, getattr(q, "_era_nine", ()))
        self.assertIn("核对", q._care_reasons[5])
        with patch.object(q, "_leave") as leave, patch.object(q, "_again_ap"):
            with self.assertRaises(quest.TaskError) as exc:
                q._handle("run.again", self.frame("blank"), True, False)
            self.assertEqual(exc.exception.code, "bond.care")
            leave.assert_called_once_with("run.again.no", "run.again")

    def tower_panel(self, points=120000, *, full=False):
        a = self.frame("panel", points=points, other=9, rest=110000)
        spec = self.rd.spec["results"]["columns"]
        grid = spec["gems"]["grid"]
        for col in (3, 4):
            start = spec["first"] + col * spec["pitch"]
            for i in (2, 3, 4):
                x = round(start + grid["dx"] + i * grid["pitch"])
                y = grid["rows"][1]
                a[y-3:y+4, x-14:x+15] = (57, 57, 57)
                if i < 4:
                    a[y-3:y+4, x-14:x+(15 if i == 2 or full else 7)] = (20, 190, 240)
        return a

    def test_panel_two_different_gains_honour_two_visible_partial_gems(self):
        with patch.object(bondbanner.bondprogress, "growth",
                          return_value={5: (600000,900000,1265000),6: (700000,960000,1275000)}):
            a = self.tower_panel()
            self.assertEqual([x["level"] for x in self.rd.bond_levels(a,self.cl.templates)[3:]], [9,9])
            for previous in (True,False):
                q = self.loop(a.copy(), before=128000)
                q._care_progress[6] = (8,117000)
                if not previous:
                    q._care_known_eights = {5,6}
                    q._care_progress = {}
                self.show(q,a)
                self.drops(q)
                self.assertFalse(q.bond_full)
                self.assertEqual([q._care_progress[p] for p in (5,6)], [(8,120000),(8,110000)])
                logged = next(c.kwargs for c in q.log.call_args_list if c.args[0]=="bond")
                self.assertEqual([r["level"] for r in logged["levels"][-2:]],[8,8])

    def test_panel_partial_gem_needs_both_frames_and_tier_evidence(self):
        with patch.object(bondbanner.bondprogress, "growth", return_value={5:(600000,900000,1265000)}):
            for case in ("digit", "bright", "no-edge", "increase", "alias", "miss", "late"):
                first=self.tower_panel(full=case=="no-edge")
                second=self.tower_panel(points=119999 if case=="digit" else 120000,
                                        full=case in ("no-edge","bright"))
                q=self.loop(second, before=119000 if case=="increase" else 128000)
                if case=="miss":
                    bondbanner._begin(q)
                    q._care_unread_nines[5]=1
                if case=="alias":
                    q._care_ids[6]=5
                if case=="late":
                    first=second=self.tower_panel(points=12000)
                    second=first.copy()
                    q._care_progress[5]=(8,19000)
                with self.subTest(case=case):
                    self.show(q,first)
                    self.drops(q)
                    self.uncertain(q)

    def gain_panel(self, points=12000, base=5436, bonus=2760):
        a = self.tower_panel(points=points, full=True)
        spec = self.rd.spec["results"]["columns"]
        x = round(spec["first"] + 3 * spec["pitch"])
        # Synthetic sign, four digits with comma and a parenthesis per part.
        for dx, amount in ((0, base), (156, bonus)):
            for left, width, height in ((0,22,27), (32,19,39), (54,6,16), (65,19,39),
                                        (89,19,39), (111,19,39), (135,10,45)):
                start = x + dx + left
                a[736:736+height, start:start+width] = (20,190,240)
            a[728, x+dx+24] = (amount >> 16, amount >> 8 & 255, amount & 255)
        return a

    def short_panel(self, *, points=4800, bonus=1600, trailing=False):
        # A valid four-digit NEXT that the fixed native crop misses. A second
        # column has a different personal gain and may request the paired read.
        frame = self.gain_panel(points=0, base=5100, bonus=bonus)
        spec = self.rd.spec["results"]["columns"]
        x, y = (round(spec["first"] + i*spec["pitch"]) for i in (3, 4))
        band = frame[786:846, x:x+300]
        gold = (20, 190, 240)
        for left, right in ((5,37), (40,72), (75,111), (158,186), (197,225), (228,255), (258,285)):
            band[8:46, left:right] = gold
        band[8:13, 114:145] = gold
        band[13:46, 126:133] = gold
        band[38:54, 188:195] = gold
        band[0,151] = (0, points >> 8, points & 255)
        if trailing:
            frame[:,y:y+300] = frame[:,x:x+300]
            frame[:,x:x+300] = self.frame("panel", rank=7, points=94000)[:,x:x+300]
        else:
            frame[728:786,y:y+300] = self.gain_panel(base=5100,bonus=2100)[728:786,x:x+300]
        return frame

    def test_paired_short_ninth_needs_no_vote_from_another_servant(self):
        limits={5:(600000,900000,1265000),6:(700000,1000000,1315000)}
        with patch.object(bondbanner.bondprogress,"growth",return_value=limits):
            for trailing in (False,True):
                a=self.short_panel(trailing=trailing)
                pos=6 if trailing else 5
                q=self.loop(a.copy(),before=11500)
                q._care_progress={pos:(8,11500)}
                if not trailing:
                    q._care_progress[6]=(8,117200)
                self.assertEqual(self.rd.bond_next(a,self.cl.templates)[3:],
                                 [94000] if trailing else [None,110000])
                self.show(q,a)
                self.assertEqual(q._care_banner.short_eights,{pos:4800})
                self.drops(q)
                self.assertEqual(q._care_progress[pos],(8,4800))
                if not trailing:
                    self.assertEqual(q._care_progress[6],(8,110000))
                self.assertFalse(q.bond_full or getattr(q,"_era_nine",None))
                logged=next(c.kwargs for c in q.log.call_args_list if c.args[0]=="bond")
                self.assertEqual(logged["next"][pos-2],4800)
                self.assertEqual(logged["levels"][pos-2]["level"],8)

    def test_short_ninth_rejects_malformed_and_conflicting_votes(self):
        limits={6:(700000,1000000,1315000)}
        with patch.object(bondbanner.bondprogress,"growth",return_value=limits):
            for issue in ("points","gain","aliased","bright","badge","early-badge","identity","stale","off-by-one"):
                with self.subTest(issue=issue):
                    a=self.short_panel(trailing=True)
                    b=a.copy()
                    if issue=="points": b=self.short_panel(trailing=True,points=4801)
                    if issue=="gain": b=self.short_panel(trailing=True,bonus=1601)
                    if issue=="aliased": b=a.view()
                    q=self.loop(b)
                    q._care_progress={6:(8,11500+int(issue=="off-by-one"))}
                    if issue=="identity": q._care_ids[4]=6
                    state=bondbanner._begin(q)
                    if issue=="stale": q._care_unread_nines[6]=1
                    if issue=="early-badge": state.badge_mask=1<<4
                    if issue=="bright":
                        spec=self.rd.spec["results"]["columns"]
                        grid=spec["gems"]["grid"]
                        x=round(spec["first"]+4*spec["pitch"]+grid["dx"]+4*grid["pitch"])
                        y=grid["rows"][1]
                        b[y-2:y+3,x-3:x+4]=(20,190,240)
                    with patch.object(bondbanner,"_moving_badge",
                                      side_effect=lambda loop,img,col: issue=="badge" and img is b):
                        read=q._read_bond(a)
                    self.assertEqual(len(read[0]),4)
                    self.assertFalse(state.short_eights or state.confirmed)
                    if issue=="points": self.assertIn(6,state.conflicts)

    def mixed_eights(self, *, offset=25, rest=312000):
        # One half-lit ninth next to a bouncing 7 -> 8 badge. The engine
        # had already counted the nearly full eighth on the previous run.
        a = self.tower_panel()
        overlay = self.frame("banner", other=8, rest=rest)
        a[:640] = overlay[:640]
        x, y = (round(150+i*333.3) for i in (3, 4))
        a[510+offset, y+41] = 255
        for i in range(10):
            px = round(150+4*333.3+46+i%5*48.5)
            py = (654, 706)[i//5]
            a[py-11:py+11, px-13:px+14] = (20, 190, 240) if i < 8 else 60
        line = self.gain_panel(base=5400, bonus=1700)[728:786, x:x+302]
        for start in (x, y):
            a[728:786, start:start+302] = line
        a[786, y+126] = overlay[786, y+126]
        return a

    def mixed_loop(self, second, *, old=127100):
        limits = {5: (600000,900000,1265000), 6: (700000,1015000,1380000)}
        self.enterContext(patch.object(bondbanner.bondprogress, "growth", return_value=limits))
        def badge(loop, frame, col, *, offset=0):
            return bool(frame[510+offset, bondbanner._column(loop, col)+41, 0])
        self.enterContext(patch.object(bondbanner, "_badge", side_effect=badge))
        q = self.loop(second, before=old)
        q._care_progress[6] = (8, 38000)
        return q

    def test_partial_ninth_and_new_eight_have_independent_proof_and_one_roster_event(self):
        q = self.mixed_loop(self.mixed_eights(offset=20))
        self.show(q, self.mixed_eights())
        self.drops(q)
        self.assertFalse(q.bond_full)
        self.assertFalse(getattr(q, "_era_nine", ()))
        self.assertEqual([q._care_progress[i] for i in (5, 6)], [(8, 120000), (8, 312000)])
        logs = [c.kwargs for c in q.log.call_args_list if c.args[0] == "bond"]
        self.assertEqual(len(logs), 1)
        self.assertEqual(logs[0]["next"], [None]*3+[120000,312000])
        self.assertEqual([r["level"] for r in logs[0]["levels"][-2:]], [8,8])

    def test_reset_needs_two_complete_columns_and_the_local_badge(self):
        for case in ("badge", "gain", "ninth", "eighth", "changed", "range", "later"):
            rest = 304000 if case == "range" else 312000
            a = self.mixed_eights(rest=rest)
            b = self.mixed_eights(rest=rest-(case=="changed"))
            y = round(150+4*333.3)
            if case == "badge":
                b[510:560,y:y+300] = 0
            if case == "gain":
                b[728:786,y:y+300] = 0
            if case == "ninth":
                b[703:709,y+201:y+206] = (20,190,240)
            if case == "eighth":
                b[703:709,y+152:y+157] = 60
            with self.subTest(case=case):
                q = self.mixed_loop(b)
                self.show(q, a)
                if case == "later":
                    self.assertEqual(q._care_banner.raised_eight, {6:312000})
                    q._note_results("bond", ([None]*4+[312000],
                        [None]*4+[dict(level=9,cap=10,max=False)]))
                self.drops(q)
                self.assertEqual(q.bond_full, [6])
                self.assertNotIn(6, getattr(q, "_era_nine", ()))
                self.assertEqual(q._care_progress[5], (8,120000))

    def test_native_event_does_not_get_recorded_twice(self):
        q = self.mixed_loop(self.mixed_eights())
        self.show(q, self.mixed_eights())
        q._note_results("bond", ([None]*3+[120000,312000],
            [None]*3+[dict(level=n,cap=10,max=False) for n in (9,8)]))
        self.drops(q)
        logs = [c.kwargs for c in q.log.call_args_list if c.args[0] == "bond"]
        self.assertEqual(len(logs), 1)
        self.assertEqual([r["level"] for r in logs[0]["levels"][-2:]], [8,8])
        self.assertFalse(q.bond_full)

    def test_banner_partial_needs_an_exact_local_decrease(self):
        q = self.mixed_loop(self.mixed_eights(), old=127101)
        self.show(q, self.mixed_eights())
        self.drops(q)
        self.uncertain(q)
        self.assertEqual(q._care_progress[6], (8,312000))

    def test_new_eight_must_not_also_fit_a_ninth_reset(self):
        q = self.mixed_loop(self.mixed_eights())
        q._care_progress[6] = (8, 1100)
        # Both 315000 - 312000 and 318000 - 312000 fit a gain of 7100.
        with patch.object(bondbanner.bondprogress, "growth",
                          return_value={5:(600000,900000,1265000), 6:(700000,1015000,1333000)}):
            self.show(q, self.mixed_eights())
            self.drops(q)
        self.assertEqual(q.bond_full, [6])
        self.assertNotIn(6, getattr(q, "_era_nine", ()))

    def test_later_full_grid_contradicts_partial_even_with_identical_next(self):
        a = self.mixed_eights()
        q = self.mixed_loop(a.copy())
        state = bondbanner._begin(q)
        state.banner = True
        bondbanner._pair(q, state, a, Mock())
        self.assertEqual(state.banner_partial, {5:120000})
        for i in range(10):
            px = round(150+3*333.3+46+i%5*48.5)
            py = (654, 706)[i//5]
            a[py-11:py+11, px-13:px+14] = (20, 190, 240) if i < 9 else 60
        q.device.screenshot.side_effect = [a.copy()]
        bondbanner._pair(q, state, a, Mock())
        self.assertIn(5, state.conflicts)
        self.drops(q)
        self.uncertain(q)

    def test_missing_next_does_not_refresh_the_old_eight_in_the_roster(self):
        q = self.loop()
        q._care_progress = {6:(8,38000)}
        bondbanner._begin(q)
        q._note_results("bond", ([None]*4, [None]*4+[dict(level=8,cap=10,max=False)]))
        for event in q.log.call_args_list:
            if event.args[0] == "bond":
                self.assertFalse(any(event.kwargs["levels"]))
        self.assertEqual(q._care_progress[6], (8,38000))

    def simultaneous(self, *, mode="banner", promoted=6, base=5400, bonus=1700, old=13000):
        # Slot 5 has a visually full ninth gem but still has 5,900 points
        # to go. Slot 6 earns 8,200 instead of 7,100 and really reaches nine.
        a = self.gain_panel(points=old-base-bonus, base=base, bonus=bonus)
        overlay = self.frame(mode, other=9, rest=309800)
        a[:640] = overlay[:640]
        spec = self.rd.spec["results"]["columns"]
        x = round(spec["first"] + 3 * spec["pitch"])
        y = round(spec["first"] + 4 * spec["pitch"])
        a[786,y+126] = overlay[786,y+126]
        if promoted == 5:
            span = y-x
            a[640:816,x:x+2*span] = np.roll(a[640:816,x:x+2*span],span,axis=1)
        return a

    def test_banner_separates_a_real_upgrade_from_a_different_gain_near_nine(self):
        for promoted in (5,6):
            for mode in ("banner", "both"):
                other = 11-promoted
                limits={promoted:(700000,960000,1275000),other:(600000,900000,1265000)}
                with self.subTest(promoted=promoted,mode=mode), \
                     patch.object(bondbanner.bondprogress,"growth",return_value=limits), \
                     patch.object(bondbanner,"_growth",return_value={promoted:315000,other:365000}):
                    a = self.simultaneous(mode=mode,promoted=promoted)
                    q = self.loop(a.copy())
                    q._care_progress[promoted] = (8,3000)
                    q._care_progress[other] = (8,13000)
                    self.assertTrue(self.cl.templates.present(a, "bond.banner"))
                    self.assertEqual(bondbanner._displayed_gain(q,a,other-2),(5400,1700))
                    self.show(q,a)
                    self.drops(q)
                    self.assertEqual(q.bond_full,[promoted])
                    self.assertEqual(q._era_nine,{promoted})
                    self.assertEqual(q._care_progress[other],(8,5900))

    def separate_upgrade(self, *, points, source, entering=False, before=50000, bad=None):
        # A different column's rank-up can cover the title for one poll.
        # The reserve still needs its own two readings of both gain parts.
        def panel(show_banner, column):
            image = self.gain_panel(points=points, base=5500, bonus=2500)
            image[:640] = self.frame("banner" if show_banner else "blank")[:640]
            x = round(150 + column*333.3)
            image[510,x+41] = 255
            return image
        first = panel(not entering, source)
        second = panel(bad!="no-title", source if bad!="changed-badge" else 0)
        x = round(150 + 3*333.3)
        if bad=="unreadable":
            second[728:786,x:x+300] = 0
        if bad=="components":
            second[728,x+24,2] += 1
            second[728,x+180,2] -= 1
        if bad=="next":
            second[786,x+126,2] += 1
        if bad=="tenth":
            second[704:709,x+237:x+245] = (20,190,240)
        if bad=="local":
            second[510,x+41] = 255
        if bad=="alias":
            second=first.view()
        q = self.loop(second,before=before)
        def badge(loop, frame, col):
            return bool(frame[510,bondbanner._column(loop,col)+41,0])
        with patch.object(bondbanner, "_moving_badge", side_effect=badge), \
             patch.object(bondbanner.bondprogress, "growth", return_value={5:(645000,865000,1090000)}):
            state = bondbanner._begin(q)
            if bad=="miss":
                q._care_unread_nines[5] = 1
            if bad=="duplicate":
                q._care_ids[4] = q._care_ids[5]
            if entering:
                q._note_max(first)
            else:
                self.show(q,first)
            return q,state

    def test_unrelated_badge_and_local_exact_gain(self):
        for source, entering, before, value in ((4,False,50000,42000),(1,True,42000,34000),
                                                (4,True,34000,26000)):
            with self.subTest(source=source):
                q,state = self.separate_upgrade(source=source,entering=entering,before=before,points=value)
                self.assertEqual(state.banner_partial,{5:value})
                self.assertFalse(state.confirmed)
                self.drops(q)
                self.assertFalse(q.bond_full)
                self.assertEqual(q._care_progress[5],(8,value))
                logs = [c.kwargs for c in q.log.call_args_list if c.args[0]=="bond"]
                self.assertEqual(len(logs),1)
                self.assertEqual(logs[0]["next"], [None]*3+[value,None])

    def test_title_vote_survives_a_portrait_covering_the_second_badge(self):
        for initial, problem in ((1,None),(None,"absent"),(0,"different"),(1,"delta"),
                                 (1,"local"),(1,"missing"),(1,"boundary"),(1,"MAX")):
            with self.subTest(problem=problem):
                first = self.gain_panel(points=62000, base=5500, bonus=2500)
                first[:640] = self.frame("banner")[:640]
                second = first.copy()
                title = self.frame("panel")
                def mark(image, col):
                    image[510, round(150+col*333.3)+41] = 255
                if initial is not None:
                    mark(title, initial)
                mark(first, 1)
                if problem == "local":
                    mark(second, 3)
                if problem == "missing":
                    second[728:786] = 0
                q = self.loop(second, before=70001 if problem=="delta" else 70000)
                def badge(loop, image, col):
                    return bool(image[510, bondbanner._column(loop,col)+41, 0])
                with patch.object(bondbanner, "_moving_badge", side_effect=badge), \
                     patch.object(bondbanner.bondprogress, "growth", return_value={5:(645000,865000,1090000)}), \
                     patch.object(q, "_max_wanted", return_value=False):
                    state = bondbanner._begin(q)
                    self.assertTrue(q._panel(title,"bond"))
                    if problem == "boundary":
                        q._care_banner = None
                        state = bondbanner._begin(q)
                    if problem == "MAX":
                        q.max_seen.add(3)
                    q._panel(first,"bond")
                    if problem:
                        self.assertNotIn(5, state.unchanged)
                    else:
                        self.assertEqual(state.banner_partial,{5:62000})
                        self.assertFalse(state.confirmed)
                        self.drops(q)
                        self.assertFalse(q.bond_full)
                        self.assertEqual(q._care_progress[5], (8,62000))

    def test_low_contrast_recheck_is_limited_to_previous_badge(self):
        q = self.loop()
        a = self.frame("banner")
        b = self.frame("banner")
        def badge(loop, frame, col, *, offset=0, contrast=25):
            if frame is a:
                return col==4 and offset==-20 and contrast==25
            return col in (0,4) and offset==5 and contrast==20
        with patch.object(bondbanner, "_badge_ink",side_effect=badge):
            self.assertEqual(bondbanner._other_badges(q,a,b,None),({4},{4}))
            self.assertEqual(bondbanner._other_badges(q,b,b,None),(set(),set()))
            self.assertFalse(bondbanner._moving_badge(q,b,4))

    def test_unrelated_badge_cannot_override_missing_or_contradictory_local_evidence(self):
        for bad in ("unreadable","components","next","tenth","local","alias","miss","duplicate",
                    "changed-badge","two-gains","off-by-one","conflict","no-title"):
            before = {"two-gains":50000,"off-by-one":42001}.get(bad,42000)
            with self.subTest(bad=bad):
                q,state = self.separate_upgrade(points=34000,source=1,entering=bad=="no-title",
                                                before=before,bad=bad)
                if bad=="no-title":
                    self.assertFalse(state.banner or state.confirmed or state.unchanged)
                    continue
                if bad=="conflict":
                    self.assertEqual(state.banner_partial,{5:34000})
                    bondbanner.guard(q,([None]*3+[34001],[None]*3+[dict(level=8,cap=10,max=False)]))
                else:
                    self.assertNotIn(5,state.unchanged)
                self.drops(q)
                self.uncertain(q)

    def test_banner_different_gains_reject_ambiguous_near_nine(self):
        limits = {5: (600000,900000,1265000), 6: (700000,960000,1275000)}
        spec = self.rd.spec["results"]["columns"]
        grid = spec["gems"]["grid"]
        px = round(spec["first"] + 3 * spec["pitch"] + grid["dx"] + 4 * grid["pitch"])
        y = grid["rows"][1]
        for bad in ("wrong-sum", "components", "double", "tenth", "shared", "stale",
                    "unconfirmed", "large", "missing", "later-eight", "later-nine"):
            a = self.simultaneous(old=117100 if bad=="large" else 13000)
            b = a.copy()
            if bad == "components":
                b = self.simultaneous(base=5401,bonus=1699)
            if bad == "tenth":
                b[y-2:y+3,px-3:px+4] = (20,190,240)
            if bad == "shared":
                b = a.view()
            if bad == "missing":
                b[728:786] = 0
            before = {"wrong-sum": 12999, "double": 20100, "large": 117100}.get(bad,13000)
            q = self.loop(b, before=before)
            q._care_progress[6] = (8, 90000 if bad=="unconfirmed" else 3000)
            if bad == "stale":
                bondbanner._begin(q)
                q._care_unread_nines[5] = 1
            with self.subTest(case=bad), patch.object(bondbanner.bondprogress,"growth",return_value=limits):
                self.show(q, a)
                if bad.startswith("later"):
                    self.assertEqual(q._care_banner.banner_partial, {5:5900})
                    panel = self.frame("panel", rank=8 if bad=="later-eight" else 9,
                                       points=5899, other=9, rest=309800)
                    self.show(q, panel)
                    self.assertIn(5, q._care_banner.conflicts)
                self.drops(q)
                self.uncertain(q)

    def test_conflicting_last_next_with_truncated_levels_still_pauses(self):
        for count in (4, 0):
            with self.subTest(level_columns=count):
                q = self.loop()
                q._care_progress = {6: (8, 13000)}
                state = bondbanner._begin(q)
                state.banner = True
                state.banner_partial[6] = state.unchanged[6] = 5900
                levels = [dict(level=4, cap=10, max=False) for _ in range(count)]
                read = ([3100, 3200, 3300, 3400, 5899], levels)
                filtered = bondbanner.guard(q, bondbanner.bondprogress.resolve(q, read))
                self.assertEqual(filtered, ([3100, 3200, 3300, 3400, None], levels))
                self.assertIn(6, state.conflicts)
                self.assertIn(6, state.suspect)
                self.assertNotIn(6, q._care_progress)
                self.drops(q)
                self.assertIn(6, q.bond_full)
                self.assertIn("核对", q._care_reasons[6])
                self.assertNotIn(6, getattr(q, "_era_nine", ()))

    def test_banner_cannot_borrow_a_rollover_from_a_different_pair(self):
        a = self.simultaneous()
        spec = self.rd.spec["results"]["columns"]
        x = round(spec["first"] + 4 * spec["pitch"])
        a[786, x+126] = 0  # the promoted member is obscured on this pair
        q = self.loop(a.copy(), before=13000)
        q._care_progress[6] = (8,3000)
        state = bondbanner._begin(q)
        state.confirmed[6] = 309800
        limits = {5: (600000,900000,1265000), 6: (700000,960000,1275000)}
        with patch.object(bondbanner.bondprogress, "growth", return_value=limits):
            self.show(q, a)
            self.assertFalse(state.banner_partial)
            self.drops(q)
            self.uncertain(q)

    def test_near_full_ninth_needs_own_exact_twice_read_gain(self):
        with patch.object(bondbanner.bondprogress, "growth", return_value={5:(600000,900000,1265000)}):
            a = self.gain_panel()
            q = self.loop(a.copy(), before=20196)
            self.show(q,a)
            self.drops(q)
            self.assertNotIn(5, q.bond_full)
            self.assertEqual(q._care_progress[5], (8,12000))
            logged = next(c.kwargs for c in q.log.call_args_list if c.args[0]=="bond")
            self.assertEqual(logged["levels"][3]["level"], 8)

    def test_gain_digits_joined_only_by_a_dim_fringe(self):
        x = round(150 + 3*333.3)
        with patch.object(bondbanner.bondprogress, "growth", return_value={5:(600000,900000,1265000)}):
            for offset in (0,156):
                with self.subTest(offset=offset):
                    a = self.gain_panel(base=5400, bonus=1700)
                    a[751:753,x+offset+108:x+offset+111] = (12,100,130)
                    q = self.loop(a.copy(), before=19100)
                    self.assertEqual(bondbanner._displayed_gain(q,a,3),(5400,1700))
                    self.show(q,a)
                    self.drops(q)
                    self.assertNotIn(5,q.bond_full)
                    self.assertEqual(q._care_progress[5],(8,12000))

    def test_joined_gain_digits_never_override_bad_evidence(self):
        x = round(150 + 3*333.3) + 156
        with patch.object(bondbanner.bondprogress, "growth", return_value={5:(600000,900000,1265000)}):
            for case in ("bright", "missing", "gain", "next", "stale"):
                with self.subTest(case=case):
                    a = self.gain_panel(base=5400, bonus=1700)
                    a[751:753,x+108:x+111] = (12,100,130)
                    b = a.copy()
                    if case=="bright": b[751:753,x+108:x+111] = (20,190,240)
                    if case=="missing": b[736:775,x+111:x+130] = 0
                    if case=="gain": b[728,x+24,2] += 1
                    if case=="next": b[786,x-156+126,2] += 1
                    q = self.loop(b,before=19101 if case=="stale" else 19100)
                    self.show(q,a)
                    self.drops(q)
                    self.uncertain(q)

    def test_login_only_eight_requires_one_gain_and_two_clear_frames(self):
        self.enterContext(patch.object(bondbanner.bondprogress, "growth",
                                       return_value={5: (600000, 900000, 1265000)}))
        old = self.enterContext(patch.object(bondbanner.bondprogress, "login_eight_for_comparison"))
        for case in ("ok", "off by one", "two gains", "next changed", "gain changed",
                     "lit tenth", "miss", "no eight", "unreadable"):
            with self.subTest(case=case):
                a = self.gain_panel()
                b = a.copy()
                if case == "next changed":
                    b = self.gain_panel(points=12001)
                if case == "gain changed":
                    b = self.gain_panel(base=5437, bonus=2759)
                if case == "lit tenth":
                    spec = self.rd.spec["results"]["columns"]
                    grid = spec["gems"]["grid"]
                    x = round(spec["first"] + 3*spec["pitch"] + grid["dx"] + 4*grid["pitch"])
                    y = grid["rows"][1]
                    b[y-2:y+3, x-3:x+4] = (50, 50, 105)
                old.return_value = {"off by one": 20195, "two gains": 28392,
                                    "unreadable": None}.get(case, 20196)
                q = self.loop(b, before=None)
                q._care_known_eights = {5}
                if case == "no eight":
                    q._care_known_eights.clear()
                bondbanner._begin(q)
                if case == "miss":
                    q._care_unread_nines[5] = 1
                self.show(q, a)
                self.drops(q)
                if case == "ok":
                    self.assertNotIn(5, q.bond_full)
                    self.assertEqual(q._care_progress[5], (8, 12000))
                else:
                    self.uncertain(q)

    def test_near_full_gem_rejects_mismatch_reused_or_unreadable_evidence(self):
        with patch.object(bondbanner.bondprogress, "growth", return_value={5:(600000,900000,1265000)}):
            a = self.gain_panel()
            for why, second, old in (("other gain",a.copy(),20195),
                                      ("same sum",self.gain_panel(base=5435,bonus=2761),20196),
                                      ("missing",self.tower_panel(points=12000,full=True),20196),
                                      ("invalid digits",self.gain_panel(bonus=0),20196),
                                      ("aliased",a,20196), ("digit",self.gain_panel(points=12001),20196)):
                with self.subTest(case=why):
                    q=self.loop(second,before=old)
                    self.show(q,a)
                    self.drops(q)
                    self.uncertain(q)

    def test_missed_middle_panel_needs_two_edges_and_exact_number_of_gains(self):
        with patch.object(bondbanner.bondprogress, "growth", return_value={5:(600000,900000,1265000)}):
            def partial():
                a = self.tower_panel(points=155000)
                a[728:786] = self.gain_panel()[728:786]
                return a
            for case in ("exact", "two", "one-off", "missing-edge", "other-gain", "extra-run"):
                first, second = partial(), partial()
                count = 3 if case in ("two", "extra-run") else 2
                if case == "missing-edge":
                    second = self.gain_panel(points=155000)
                if case == "other-gain":
                    second[728:786] = self.gain_panel(bonus=1500)[728:786]
                q = self.loop(second, before=155000 + count * 8196 + int(case == "one-off"))
                bondbanner._begin(q)
                q._care_unread_nines[5] = 2 if case == "two" else 1
                with self.subTest(case=case):
                    self.show(q, first)
                    self.drops(q)
                    if case in ("exact", "two"):
                        self.assertNotIn(5, q.bond_full)
                        self.assertEqual(q._care_progress[5], (8, 155000))
                        self.assertNotIn(5, q._care_unread_nines)
                    else:
                        self.uncertain(q)

    def test_missed_panels_need_exact_multiple_and_a_dark_tenth_on_both_frames(self):
        with patch.object(bondbanner.bondprogress, "growth", return_value={5:(600000,900000,1265000)}):
            for count, misses, changed, ok in ((2,1,False,True), (3,2,False,True), (4,0,False,True),
                                              (5,0,False,False), (2,2,False,False), (3,2,True,False)):
                a=self.gain_panel()
                b=a.copy()
                if changed:
                    spec=self.rd.spec["results"]["columns"]
                    grid=spec["gems"]["grid"]
                    x=round(spec["first"]+3*spec["pitch"]+grid["dx"]+4*grid["pitch"])
                    y=grid["rows"][1]
                    b[y-2:y+3,x-3:x+4]=(50,50,105)
                with self.subTest(count=count,misses=misses,changed=changed):
                    q=self.loop(b,before=12000+count*8196)
                    bondbanner._begin(q)
                    q._care_unread_nines[5]=misses
                    self.show(q,a)
                    self.drops(q)
                    if ok:
                        self.assertNotIn(5,q.bond_full)
                        self.assertEqual(q._care_progress[5],(8,12000))
                        self.assertNotIn(5,q._care_unread_nines)
                    else:
                        self.uncertain(q)

    def test_ambiguous_identity_cannot_authorize_rollover(self):
        a = self.frame()
        q = self.loop(a.copy())
        q._care_ids[3] = q._care_ids[5]
        self.show(q,a)
        self.drops(q)
        self.uncertain(q)

    def test_engine_banner_hides_title_but_two_stable_frames_confirm(self):
        a = self.frame()
        self.assertEqual(self.cl.classify(a)[0], "bond")
        self.assertEqual(self.rd.bond_levels(a, self.cl.templates), [])
        q = self.loop(a.copy())
        self.show(q, a)
        self.assertFalse(q.bond_full)
        self.drops(q)
        self.assertEqual(q.bond_full, [5])
        self.assertEqual(q._era_nine, {5})
        self.assertEqual(q._care_progress[5], (9, 362000))
        self.assertEqual(q._care_progress[4], (5, 100000))
        self.assertEqual(q.device.screenshot.call_count, 1)
        self.assertEqual(sum(c.args[0] == "bond" for c in q.log.call_args_list), 1)

    def test_banner_seen_during_max_poll_only_and_ordinary_hook_preserved(self):
        a = self.frame()
        q = self.loop(self.frame("panel"))
        q._note_max(a)
        q._note_max(a)
        self.drops(q)
        self.assertEqual(q._era_nine, {5})
        self.assertEqual(q.device.screenshot.call_count, 1)

    def reset_panel(self, points):
        a = self.frame("panel", rank=8, points=points)
        x = bondbanner._column(SimpleNamespace(readers=self.rd), 3)
        a[728:786] = self.gain_panel()[728:786]
        for i in range(10):
            px = round(x+46+i%5*48.5)
            py = (654, 706)[i//5]
            a[py-11:py+11, px-13:px+14] = (20, 190, 240) if i < 8 else 60
        return a

    def test_stale_small_next_revalidated_after_unseen_promotion(self):
        with patch.object(bondbanner.bondprogress, "growth", return_value={5:(715000,960000,1210000)}):
            for old, clears, misses in ((9009,3,0), (813,2,0), (9009,4,1)):
                points = old+245000-8196*clears
                a = self.reset_panel(points)
                q = self.loop(a.copy(), before=old)
                bondbanner._begin(q)
                q._care_unread_nines[5] = misses
                self.show(q,a)
                self.assertEqual(q._care_banner.raised_eight, {5:points})
                self.drops(q)
                self.assertFalse(q.bond_full)
                self.assertEqual(q._care_progress[5], (8,points))
                self.assertNotIn(5, q._care_unread_nines)
                self.assertEqual(sum(c.args[0]=="bond" for c in q.log.call_args_list),1)
                self.assertEqual(q.device.screenshot.call_count,1)
                q._handle("results", self.reset_panel(points-8196), True, False)
                q._handle("drops", self.frame("blank"), True, False)
                self.assertEqual(q._care_progress[5], (8,points-8196))
                self.assertEqual(q.device.screenshot.call_count,1)

    def test_reset_evidence_cannot_override_nine_or_clear_uncertainty(self):
        for case in ("next", "gain", "badge", "grid", "count", "old", "equal", "other", "later", "max"):
            with self.subTest(case=case):
                points = 229421 if case != "count" else 213029
                a = self.reset_panel(points)
                b = self.reset_panel(points + (case=="next"))
                if case=="gain":
                    b[728:786] = self.gain_panel(bonus=2761)[728:786]
                if case=="badge":
                    b[:640] = self.frame("both")[:640]
                if case=="grid":
                    x = round(150+3*333.3+46+3*48.5)
                    b[702:710,x-4:x+4] = (20,190,240)
                span = {"equal":245000, "other":245000+8196}.get(case,250000)
                with patch.object(bondbanner.bondprogress, "growth",
                                  return_value={5:(715000,960000,960000+span)}):
                    q = self.loop(b,before=9009+(case=="old"))
                    bondbanner._begin(q)
                    q._care_unread_nines[5] = 2
                    if case=="max":
                        q.max_seen.add(3)
                    self.show(q,a)
                    if case=="later":
                        self.assertEqual(q._care_banner.raised_eight, {5:points})
                        q._note_results("bond", ([None]*3+[points,None],
                            [None]*3+[dict(level=9,cap=10,max=False),None]))
                    else:
                        self.assertFalse(q._care_banner.raised_eight)
                    self.drops(q)
                    self.uncertain(q)

    def test_ordinary_rollover_is_independently_rechecked(self):
        panel = self.frame("panel")
        q = self.loop(panel.copy())
        self.show(q, panel)
        self.drops(q)
        self.assertEqual(q._era_nine, {5})
        self.assertEqual(q.device.screenshot.call_count, 1)
        self.assertEqual(sum(c.args[0] == "bond" for c in q.log.call_args_list), 1)

    def test_ordinary_unstable_rollover_not_written_to_roster(self):
        panel = self.frame("panel")
        q = self.loop(self.frame("panel", points=361999))
        self.show(q, panel)
        self.drops(q)
        self.uncertain(q)
        for event in q.log.call_args_list:
            if event.args[0] == "bond":
                self.assertIsNone(event.kwargs["levels"][3])
                self.assertIsNone(event.kwargs["next"][3])

    def test_half_filled_gem_is_nine_to_engine_but_never_enough_to_replace(self):
        for mode in ("banner", "panel"):
            a = self.frame(mode, half=True)
            if mode == "panel":
                self.assertEqual(self.rd.bond_levels(a, self.cl.templates)[3]["level"], 9)
            q = self.loop(a.copy())
            self.show(q, a)
            self.drops(q)
            self.uncertain(q)

    def test_other_rank_up_does_not_stop_confirmed_eights(self):
        q = self.loop(self.frame("blank"), before=160000)
        self.show(q, self.frame("panel", half=True, points=154000))
        self.assertEqual(q._care_progress[5], (8, 154000))
        self.show(q, self.frame("banner", points=154000, half=True))
        self.drops(q)
        self.assertFalse(q.bond_full)

    def test_one_upgrade_and_one_known_unchanged_in_same_overlay(self):
        a = self.frame("both", other=8)
        q = self.loop(a.copy())
        q._care_progress[6] = (8, 100000)
        self.show(q, a)
        self.drops(q)
        self.assertEqual(q.bond_full, [5])
        self.assertEqual(q._era_nine, {5})

    def test_confirmed_nine_corroborates_another_half_gem_in_either_order(self):
        for promoted,mode in ((6, "banner"), (6, "panel"), (5, "banner"), (5, "panel")):
            a = self.frame(mode, half=True, points=83000, other=9, rest=311000)
            if promoted == 5:
                # Exchange the two columns, including the synthetic NEXT digits.
                grid = self.rd.spec["results"]["columns"]
                x = round(grid["first"] + 3*grid["pitch"])
                pitch = round(grid["pitch"])
                a[640:810,x:x+2*pitch] = np.roll(a[640:810,x:x+2*pitch], pitch, axis=1)
            q = self.loop(a.copy(), before=3000 if promoted == 5 else 90000)
            q._care_progress[6] = (8, 90000 if promoted == 5 else 3000)
            with self.subTest(promoted=promoted,mode=mode), patch.object(
                    bondbanner, "_growth", return_value={promoted: 315000, 11-promoted: 365000}):
                self.show(q, a)
                self.drops(q)
            self.assertEqual(q.bond_full, [promoted])
            self.assertEqual(q._era_nine, {promoted})
            self.assertEqual(q._care_progress[11-promoted], (8, 83000))

    def test_ordinary_panel_can_complete_a_partly_obscured_banner(self):
        for half in (True, False):
            a = self.frame("banner", points=0, other=9, rest=311000)
            panel = self.frame("panel", half=half, points=83000 if half else 361000,
                               other=9, rest=311000)
            q = self.loop(a.copy(), a.copy(), panel.copy(), panel.copy(), before=90000 if half else 3000)
            q._care_progress[6] = (8, 3000)
            self.show(q, a)
            self.show(q, panel)
            self.assertTrue(q._care_banner.ordinary)
            self.assertLessEqual(q._care_banner.banner_pairs, 2)
            self.drops(q)
            expected = {6} if half else {5, 6}
            self.assertEqual(set(q.bond_full), expected)
            self.assertEqual(q._era_nine, expected)

    def test_animation_eight_cannot_hide_later_unverified_nine(self):
        a = self.frame("banner", rank=8, points=1200)
        p = self.frame("panel", rank=9, points=362000)
        q = self.loop(a.copy(), self.frame("blank"), before=3000)
        self.show(q, a)
        self.show(q, p)
        self.drops(q)
        self.uncertain(q)

    def test_stale_or_inconsistent_rollover_cannot_clear_the_other_column(self):
        a = self.frame(half=True, points=83000, other=9, rest=311000)
        for bad in ("different", "stale", "one-frame", "duplicate"):
            b = a.copy() if bad != "one-frame" else self.frame(half=True, points=83000, other=9, rest=311001)
            q = self.loop(b, before=90000)
            q._care_progress[6] = (8, 3001 if bad == "different" else 3000)
            if bad == "stale":
                bondbanner._begin(q)
                q._care_unread_nines[6] = 1
            if bad == "duplicate":
                q._care_ids[5] = q._care_ids[6]
            with self.subTest(bad=bad):
                self.show(q, a)
                self.drops(q)
                self.uncertain(q)

    def test_other_member_hits_max_and_title_never_appears(self):
        for half in (True, False):
            a = self.frame(half=half, points=83000, other=8, rest=183000)
            q = self.loop(a.copy(), before=90000)
            q._care_progress[6] = (8, 190000)
            q.max_seen.add(0)  # different, five-star owner
            self.show(q, a)
            self.drops(q)
            # The fixture has no spending permission. Only the five-star MAX
            # must block it, never a false nine in either reserve slot.
            self.assertEqual(q.bond_full, [1])
            self.assertFalse(getattr(q, "_era_nine", None))
            self.assertEqual([q._care_progress[p] for p in (5, 6)], [(8, 83000), (8, 183000)])
            self.assertEqual(q.device.screenshot.call_count, 1)

    def max_transition(self):
        first = self.mixed_eights(rest=280000)
        first[:640] = 0
        second = first.copy()
        second[:640] = self.frame("banner")[:640]
        second[640:785] //= 2
        badge = self.cl.templates["results.bond.max"].image
        h, w = badge.shape[:2]
        for frame in (first, second):
            frame[742:742+h, 900:900+w] = badge
        return first, second

    def test_max_transition_uses_two_local_grids_and_confirmed_next(self):
        for hide in (False, True):
            with self.subTest(hide=hide):
                a, b = self.max_transition()
                if hide:
                    b[786, round(150 + 3*333.3)+126] = 0
                q = self.mixed_loop(b)
                q._care_progress[6] = (8, 287100)
                q._note_max(a)
                self.assertEqual(q._care_banner.unchanged, {5:120000, 6:280000})
                self.drops(q)
                self.assertFalse(set(q.bond_full) & {5,6})
                self.assertEqual([q._care_progress[i] for i in (5,6)], [(8,120000),(8,280000)])
                self.assertEqual(q.device.screenshot.call_count, 1)

    def test_max_transition_rejects_contradictions_and_possible_nine(self):
        for case in ("changed", "badge", "full", "unread", "gain", "miss", "stale", "later", "rollover"):
            with self.subTest(case=case):
                a, b = self.max_transition()
                x = round(150 + 3*333.3)
                if case == "changed":
                    b[786,x+126,2] += 1
                if case == "badge":
                    b[535,x+41] = 255
                if case == "full":
                    px = round(150 + 3*333.3 + 46 + 3*48.5)
                    b[703:710,px-14:px+15] = (10,95,120)
                if case == "unread":
                    b[786] = 0
                if case == "gain":
                    a[729:786,x:x+302] = 0
                q = self.mixed_loop(b, old={"stale":127101,"rollover":3000}.get(case,127100))
                q._care_progress[6] = (8, 287100)
                if case == "miss":
                    bondbanner._begin(q)
                    q._care_unread_nines[5] = 1
                q._note_max(a)
                if case == "later":
                    self.assertIn(5, q._care_banner.unchanged)
                    b[535,x+41] = 255
                    q._note_max(b)
                self.drops(q)
                self.uncertain(q)

    def test_half_gem_requires_matching_independent_stable_decrease(self):
        a = self.frame(half=True, points=83000, other=8, rest=183000)
        for failure in ('other-delta','one-frame','already-max','duplicate','missed','wrong-rank'):
            b = a.copy()
            if failure == 'one-frame':
                b = self.frame(half=True, points=83000, other=8, rest=183001)
            if failure == 'wrong-rank':
                b = self.frame(half=True, points=83000, other=9, rest=183000)
            q = self.loop(b, before=90000)
            q._care_progress[6] = (8, 190001 if failure == 'other-delta' else 190000)
            if failure == 'already-max':
                q.max_seen.add(4)
            if failure == 'duplicate':
                q._care_ids[5] = q._care_ids[6]
            if failure == 'missed':
                bondbanner._begin(q)
                q._care_unread_nines[6] = 1
            with self.subTest(failure=failure):
                self.show(q, a)
                self.drops(q)
                self.uncertain(q)

    def test_unchanged_member_same_decrease_preserves_half_gem_as_eight(self):
        # A nearly full ninth gem reads as nine. Another member still at the
        # same bond tier with the same NEXT decrease proves the level did not
        # reset, so the whole results path must keep the eight and count the
        # run without flagging a bond care stop.
        a = self.frame("panel", half=True, points=83000, other=8, rest=183000)
        q = self.loop(a.copy(), before=90000)
        q._care_progress[6] = (8, 190000)
        self.show(q, a)
        self.drops(q)
        self.assertFalse(q.bond_full)
        self.assertFalse(getattr(q, "_era_nine", ()))
        self.assertEqual(q._care_progress[5], (8, 83000))
        self.assertEqual(q._care_progress[6], (8, 183000))

    def test_another_native_banner_sample_can_recover_obscured_pair_only_once(self):
        a = self.frame(half=True, points=83000, other=8, rest=183000)
        q = self.loop(self.frame('blank'), a.copy(), before=90000)
        q._care_progress[6] = (8, 190000)
        q._note_max(a)
        q._note_max(a.copy())
        q._note_max(a.copy())
        self.drops(q)
        self.assertEqual(q.device.screenshot.call_count, 2)
        self.assertFalse(q.bond_full)
        self.assertEqual(q._care_progress[5], (8, 83000))
        q = self.loop(self.frame('blank'), self.frame('blank'), a.copy(), before=90000)
        for _ in range(4):
            q._note_max(a.copy())
        self.drops(q)
        self.assertEqual(q.device.screenshot.call_count, 2)
        self.uncertain(q)

    def test_reused_frame_missing_ocr_changed_digits_or_hidden_column_fails_closed(self):
        a = self.frame()
        for b in (a, a.view(), self.frame("blank"), self.frame(points=0), self.frame(points=360000),
                  self.frame(rank=8), self.frame(half=True)):
            q = self.loop(b)
            self.show(q, a)
            self.drops(q)
            self.uncertain(q)

    def test_no_known_growth_or_implausible_next_never_confirms(self):
        for before, points, sid in ((50000, 360000, 5), (3000, 150000, 5), (3000, 365001, 5),
                                    (3000, 316000, 5), (3000, 362000, 17), (None, 362000, 5)):
            with self.subTest(before=before, points=points, sid=sid):
                a = self.frame(points=points)
                q = self.loop(a.copy(), before=before)
                q._care_ids[5] = sid
                self.show(q, a)
                self.drops(q)
                self.uncertain(q)

    def test_known_eight_without_recent_next_falls_back_to_manual_review(self):
        q = self.loop(self.frame())
        q._care_progress.pop(5)
        q._care_known_eights = {5}
        self.show(q, self.frame())
        self.drops(q)
        self.uncertain(q)

    def test_first_single_nine_with_no_eight_is_never_authority(self):
        q = self.loop()
        q._care_progress.clear()
        self.show(q, self.frame("panel"))
        self.drops(q)
        self.uncertain(q)

    def test_trailing_next_missing_twice_retains_last_trusted_baseline(self):
        # Position 6 is the last column. Native bond_next removes trailing
        # unreadable values, so no zero or inferred gain can be trusted.
        banner = self.frame(rank=5, points=100000, other=9, rest=314356)
        q = self.loop(banner.copy())
        q._care_progress = {6: (8, 18356)}
        for i, level in enumerate((8, 9), 1):
            a = self.frame("panel", rank=5, other=level, rest=0)
            self.assertEqual(len(self.rd.bond_next(a, self.cl.templates)), 4)
            q.results_read.add("max")  # bypass unrelated MAX polling
            q._handle("results", a, True, False)
            q._handle("drops", a, True, False)
            self.assertEqual(q.result.runs, i)
            self.assertEqual(q._care_progress[6], (8, 18356))
            self.assertFalse(q.bond_full)
            self.assertFalse(getattr(q, "_era_nine", ()))
        q.uncapped = True
        q._handle("bond", banner, True, False)
        q._handle("drops", banner, True, False)
        self.assertEqual(q.result.runs, 3)
        self.assertEqual(q.bond_full, [6])
        self.assertEqual(q._era_nine, {6})
        self.assertEqual(q._care_progress[6], (9, 314356))

    def test_unreadable_followup_screenshot_still_counts_and_declines(self):
        q = self.loop(TimeoutError("offline"))
        self.show(q, self.frame())
        self.drops(q)
        self.uncertain(q)

    def test_repeated_unreadable_nines_cannot_continue_forever(self):
        q = self.loop(before=18356)
        panel = self.frame("panel", points=0)
        for i in range(3):
            q.results_read.add("max")
            q._handle("results", panel, True, False)
            q._handle("drops", panel, True, False)
            self.assertEqual(q.result.runs, i+1)
            if i < 2:
                self.assertFalse(q.bond_full)
                self.assertEqual(q._care_progress[5], (8, 18356))
        self.uncertain(q)

    def test_conflicting_banner_and_ordinary_nine_have_no_authority(self):
        a = self.frame()
        q = self.loop(a.copy())
        self.show(q, a)
        self.show(q, self.frame("panel", points=360000))
        self.drops(q)
        self.uncertain(q)

    def test_unknown_foreign_or_changed_identity_does_not_reuse_confirmation(self):
        a = self.frame()
        q = self.loop(a.copy())
        self.show(q, a)
        q._care_ids[5] = 123
        self.drops(q)
        self.uncertain(q)

    def test_explicit_pause_and_suggest_policy_do_not_become_replace(self):
        for policy in ("pause", "suggest"):
            a = self.frame()
            q = self.loop(a.copy())
            q._care_post["nine"] = policy
            self.show(q, a)
            self.drops(q)
            self.assertEqual(q.bond_full, [5])
            self.assertFalse(getattr(q, "_era_nine", ()))
            self.assertEqual(5 in q._care_replacements, policy == "suggest")

    def test_support_and_non_low_star_never_trigger_extra_capture(self):
        for support in (2, 5):
            q = self.loop(support=support)
            if support == 2:
                q._care_stars[5] = 5
            self.show(q, self.frame())
            self.drops(q)
            self.assertFalse(q.bond_full)
            q.device.screenshot.assert_not_called()

    def test_install_is_idempotent(self):
        original = quest.QuestLoop._handle
        bondbanner.install()
        self.assertIs(quest.QuestLoop._handle, original)

    def rotation(self):
        worker = SimpleNamespace(device=object(), _task_state={})
        session = SimpleNamespace(account="local", worker=worker, stopped=False,
                                  app=SimpleNamespace(accounts=object()))
        worker._era_rotation = session
        return session

    def rotating_loop(self, session, *extra, before=None, swap=False, stamp=1):
        q = self.loop(*extra)
        if swap:
            q.team = replace(q.team, name="B", servants=tuple("甲乙丙丁己戊"))
            q._care_ids.update({5:6, 6:5})
        session.candidate = SimpleNamespace(file=q.team.name+".json", team=q.team)
        session.worker._task_state["team"] = session.candidate.file
        q.log = MethodType(lambda worker, *a, **kw: None, session.worker)
        q._care_history = SimpleNamespace(folder=Path("local"), manager=session.app.accounts,
                                          _stamp=(stamp,), check=lambda: None)
        q._care_progress = {} if before is None else {6 if swap else 5: (8, before)}
        q.results_read.add("max")
        return q

    def test_misses_apply_per_servant_across_new_loops_and_changed_slots(self):
        session = self.rotation()
        for i, swap in enumerate((False, True, True), 1):
            q = self.rotating_loop(session, before=18356 if i == 1 else None, swap=swap)
            pos = 6 if swap else 5
            a = (self.frame("panel", rank=7, other=9, rest=0) if swap
                 else self.frame("panel", points=0))
            self.show(q, a)
            self.drops(q)
            self.assertEqual(q._care_unread_nines.get(pos), i)
            if i < 3:
                self.assertEqual(q._care_progress[pos], (8, 18356))
                self.assertFalse(q.bond_full)
            else:
                self.assertEqual(q.bond_full, [pos])
                self.assertNotIn(pos, getattr(q, "_era_nine", ()))

    def test_complete_panel_misses_count_once_even_with_repeated_drops(self):
        r = self.rotation()
        blank = self.frame("blank")
        for i in (1, 2, 3):
            q = self.rotating_loop(r, before=18356)
            q._handle("drops", blank, True, False)
            q._handle("drops", blank, False, False)
            self.assertEqual(q.result.runs, 1)
            self.assertEqual(q._care_unread_nines[5], i)
            self.assertEqual(q.bond_full, [5] if i == 3 else [])
            self.assertFalse(getattr(q, "_era_nine", ()))

    def test_missing_twice_then_confirmed_rollover_for_same_servant_in_new_slot(self):
        r = self.rotation()
        for i in range(2):
            q = self.rotating_loop(r, before=18356 if not i else None)
            self.show(q, self.frame("panel", points=0))
            self.drops(q)
            self.assertFalse(q.bond_full)
        banner = self.frame(rank=7, points=100000, other=9, rest=364356)
        q = self.rotating_loop(r, banner.copy(), swap=True)
        self.show(q, banner)
        self.drops(q)
        self.assertEqual(q._care_progress[6], (9, 364356))
        self.assertEqual(q._era_nine, {6})
        self.assertEqual(q.bond_full, [6])

    def test_valid_eight_resets_cross_loop_misses_and_replaces_stale_next(self):
        r = self.rotation()
        for i in (1, 2):
            q = self.rotating_loop(r, before=18356)
            self.drops(q)
            self.assertEqual(q._care_unread_nines[5], i)
        q = self.rotating_loop(r)
        self.show(q, self.frame("panel", rank=8, points=10356))
        self.drops(q)
        self.assertFalse(q.bond_full)
        q = self.rotating_loop(r, before=18356)
        self.drops(q)
        self.assertEqual(q._care_progress[5], (8, 10356))
        self.assertEqual(q._care_unread_nines[5], 1)

    def test_new_rotation_import_device_or_replacement_cannot_inherit_readings(self):
        for change in ("rotation", "import", "device", "replacement"):
            with self.subTest(change=change):
                r = self.rotation()
                self.drops(self.rotating_loop(r, before=3000))
                if change == "rotation":
                    r = self.rotation()
                if change == "device":
                    r.worker.device = object()
                a = self.frame()
                q = self.rotating_loop(r, a.copy(), stamp=2 if change == "import" else 1)
                if change == "replacement":
                    q._care_ids[5] = 15
                self.show(q, a)
                self.drops(q)
                self.assertFalse(getattr(q, "_era_nine", ()))
                self.assertFalse(q._care_unread_nines)
                self.assertNotIn(5, q._care_progress)


if __name__ == "__main__":
    main()
