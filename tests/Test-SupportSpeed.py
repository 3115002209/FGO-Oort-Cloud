"""Offline support search regression tests. No emulator, accounts or I/O."""
from dataclasses import replace
from pathlib import Path
from types import FunctionType, MethodType, SimpleNamespace
from unittest.mock import patch
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import engine
engine.prepare(ROOT)

import numpy as np
from witchalice.flows import quest, scroll, support
from witchalice.waiting import FakeClock, Cancel, Cancelled
from Campaign.support_speed import install_speed, visible_page, _Recheck

Q = quest.QuestLoop
texture = np.random.default_rng(4).integers(0, 256, (4400,1920,3), dtype=np.uint8)


def bind(loop, fn, **changes):
    local = FunctionType(fn.__code__, {**fn.__globals__, **changes}, fn.__name__,
                         fn.__defaults__, fn.__closure__)
    return MethodType(local, loop)


class FakeDisplay:
    def __init__(self, clock, cancel):
        self.clock, self.cancel = clock, cancel
        self.last = None
        self.shots = self.y = 0
        self.gestures = []
        self.frozen = False
        self.overshoot = False

    def screenshot(self):
        self.shots += 1
        self.last = texture[self.y:self.y+1080].copy()
        return self.last

    def swipe(self, start, end, duration):
        dy = start[1] - end[1]
        self.gestures.append(dy)
        self.clock.sleep(duration, self.cancel)
        if not self.frozen:
            if self.overshoot:
                dy = 520
                self.overshoot = False
            # Use integral pixels in the native half-resolution shift estimator.
            self.y = min(3300, max(0, self.y + 2 * round(dy / 2)))


def make(*, fast=True, campaign=True, target=2):
    clock, cancel = FakeClock(0), Cancel()
    device = FakeDisplay(clock, cancel)
    obj = SimpleNamespace(clock=clock, cancel=cancel, device=device, templates=None,
        classifier=SimpleNamespace(classify=lambda frame: ("support.list",1.0)),
        support=SimpleNamespace(skills=(),appends=(),cls=None,refresh=1,
                                name="synthetic",otherwise="stop"),
        search=None, support_scroll=None, readers=SimpleNamespace(spec={"support":{}}),
        _level_order=lambda frame: frame, log=lambda *args,**kw: None,
        seen=[], selected=[], refreshes=[])
    obj._leave_point = lambda point,*a,**kw:obj.selected.append(point)
    obj._refresh = lambda:obj.refreshes.append(True) or True

    def find(frame, *args):
        assert frame is device.last
        obj.seen.append(device.y)
        if len(device.gestures) == target:
            return (923, 466)

    obj._choose_support = bind(obj, Q._choose_support, SCROLLS=24 if campaign else 16,
        find_support=find, support_pictures=lambda readers:{}, row_levels=lambda *args:{})
    obj._support_swipe = bind(obj, Q._support_swipe, SUPPORT_SWIPE_TIME=.5)
    obj._support_scroller = bind(obj, Q._support_scroller,
        **(dict(SUPPORT_STEP=315,SUPPORT_SAFE=420,SUPPORT_DRAG=(90,385)) if campaign else {}))
    if fast:
        install_speed(obj, campaign=campaign)
        obj._era_support_speed.tab = lambda frame: "saber"
        once = obj._choose_support
        install_speed(obj, campaign=campaign)
        assert obj._choose_support is once
        assert obj._choose_support.__func__.__globals__["find_support"] is find
    return obj


def tick(loop):
    return loop._choose_support(loop.device.screenshot())


def test_batch():
    for campaign in [True,False]:
        native = make(fast=False, campaign=campaign)
        assert tick(native) == tick(native) == "busy" and tick(native) is None
        fast = make(campaign=campaign)
        assert tick(fast) is None
        assert fast.selected == native.selected == [(923,466)]
        assert fast.seen == native.seen+[native.seen[-1]] and fast.device.gestures == native.device.gestures
        assert fast.device.shots == 7 and native.device.shots == 9
        assert abs(fast.clock.now() - 1.40) < 0.001
        assert abs(native.clock.now() - 1.60) < 0.001
        assert fast._era_support_speed.before is fast._era_support_speed.after is None
        assert fast._support_scroller() is fast.support_scroll
        assert native.support_scroll.look.__func__ is scroll.Scroller.look
    print("OK | campaign and stock | 2 moves + independent match: 9 -> 7 reads, 1.60 -> 1.40 fake seconds")


def test_invalidations():
    for change in ["screen","tab","age","newer","cancel"]:
        obj = make(target=1)
        if change == "tab":
            obj._era_support_speed.tab = lambda frame: "caster" if frame is obj.device.last else "saber"
        def classify(frame):
            if change == "age":
                obj.clock.sleep(.35, obj.cancel)
            elif change == "newer":
                obj.device.screenshot()
            elif change == "cancel":
                obj.cancel.set()
            return ("unknown" if change == "screen" else "support.list",1)
        obj.classifier.classify = classify
        try:
            assert tick(obj) == "busy" and change != "cancel"
        except Cancelled:
            assert change == "cancel"
        assert len(obj.seen) == 1 and not obj.selected
        assert obj._era_support_speed.before is obj._era_support_speed.after is None
    print("OK | changed screen or class tab, stale read, replaced frame, cancellation")


def test_end_and_overshoot():
    obj = make(target=None)
    obj.device.frozen = True
    assert tick(obj) == "busy" and not obj.search["end"]
    assert tick(obj) == "busy" and obj.search["end"]
    assert len(obj.device.gestures) == 2
    assert tick(obj) == "busy" and obj.refreshes == [True] and not obj.search["end"]
    assert obj.search["refreshes"] == 1 and obj.search["scrolls"] == 0
    obj.device.frozen = False
    obj.device.overshoot = True
    assert tick(obj) == "busy" and obj.device.gestures[-1] < 0
    assert obj.device.y <= 420 and obj._era_support_speed.slow
    print("OK | bounded end retry, native refresh, native overshoot correction")


def test_conservative_paths():
    obj = make(target=None)
    assert tick(obj) == "busy" and len(obj.device.gestures) == 4
    assert obj._era_support_speed.before is obj._era_support_speed.after is None
    # The remaining allowance is one. A failed move cannot extend it.
    obj.search["scrolls"] = 23
    obj.device.frozen = True
    assert tick(obj) == "busy" and obj.search["scrolls"] == 24 and obj.search["end"]
    assert tick(obj) == "busy" and obj.refreshes == [True]
    # No reliable latest-frame association. Re-enter the outer loop normally.
    obj = make(target=None)
    capture = obj.device.screenshot
    def untracked():
        frame = capture()
        obj.device.last = frame.view()
        return frame
    obj.device.screenshot = untracked
    obj._choose_support.__func__.__globals__["find_support"] = lambda *args: None
    assert tick(obj) == "busy" and len(obj.device.gestures) == 1
    assert obj.device.shots == 4
    # Simulate a slow read that takes the entire settling deadline. The
    # normal look() retries and the timed-out picture never enters selection.
    obj = make(target=None)
    capture = obj.device.screenshot
    def slow_read():
        obj.clock.sleep(1.6, obj.cancel)
        return capture()
    obj.device.screenshot = slow_read
    assert tick(obj) == "busy" and len(obj.seen) == 1
    assert obj.device.shots == 4 and obj._era_support_speed.after is None
    print("OK | batch limit, scroll budget, untracked device, settling timeout")


def named(*, grand=False, minimum=4, with_appends=False, servant='face'):
    q = make(campaign=False)
    q.support = support.SupportPick("synthetic", servant=servant, level=120, np=minimum,
        grand=support.GrandPick() if grand else None, ce=None if grand else "ce",
        skills=(10,10,10), appends=(10,0,0,0,0) if with_appends else (0,)*5)
    q.readers.spec["support"] = dict(tap=(900,110), margin=1, threshold=1)
    q.templates = SimpleNamespace(present=lambda *_:False)
    q._display = lambda *args:q.device.screenshot()
    pictures = dict.fromkeys(("npLabel","digits","levelDigits","grandLabel","bondInitial","bondNp50"))
    q._era_support_speed.original.__func__.__globals__.update(
        find_support=support.find, support_pictures=lambda _:pictures, list_display=lambda *_:"skills")
    return q


def test_same_page_power():
    # Keep native find, _asks, _conditions_ok and the complete select/tap path.
    # Simulate only per-row image measurements. Two rows share the same face.
    rows = {300:4, 570:5}
    def display(screen, other, templates, spec, y, kind):
        if kind == "skills":
            return screen,y
        return (other,y) if other is not None else None
    def gear(y):
        return y != excluded
    excluded = None
    with patch.multiple(support, rows=lambda *_:list(rows), _box=lambda spec,key,y:y,
            _visible=lambda *_:True, _match_part=lambda frame,pic,y,*_:pic!="ce" or gear(y),
            _found=lambda *_:True, is_grand=lambda *_:True, _grand_ok=lambda frame,spec,y,*_:gear(y),
            np_level=lambda frame,spec,y,*_:rows[y], servant_level=lambda *_:120,
            _shown_as=display, skill_levels=lambda *_:(10,10,10), append_levels=lambda *_:(10,0,0,0,0)):
        for grand in (False,True):
            for page in (False,True):
                for excluded in (None,570):
                    q = named(grand=grand)
                    if page:
                        visible_page(q)(q.device.screenshot())
                    else:
                        tick(q)
                    assert q.selected == [(900,680 if excluded is None else 410)]
                    assert q.support.np == 4 and not q.device.gestures and q.device.shots == 2
        excluded = None
        # An NP5 below 120 is not a preferred match, even if the team's
        # original thresholds would accept it.
        q = named()
        q.support = replace(q.support, level=100)
        with patch.object(support,'servant_level',lambda frame,spec,y,*_:110 if y==570 else 120):
            tick(q)
        assert q.selected == [(900,410)]
        # Team-specific selectors must not receive stricter or repeated probes.
        q = named()
        seen = []
        def custom(frame, templates, spec, pick, *args):
            seen.append(pick.np)
            return 900,410
        q._era_support_speed.original.__func__.__globals__['find_support'] = custom
        tick(q)
        assert seen == [4,4] and q.selected == [(900,410)]
        with patch.object(support,'rows',wraps=support.rows) as calls:
            q = named(with_appends=True)
            tick(q)
            assert q.selected == [(900,680)] and q.device.shots == 4
            assert calls.call_count == 6  # one defer + two complete checks on each pair
            calls.reset_mock()
            q = named(with_appends=True)
            with patch.object(support,'append_levels',lambda frame,spec,y:(9 if y==570 else 10,0,0,0,0)):
                tick(q)
            assert q.selected == [(900,410)]
            for params, point in ((dict(minimum=5),680), (dict(servant=None),410)):
                calls.reset_mock()
                q = named(**params)
                tick(q)
                assert q.selected == [(900,point)] and calls.call_count == 2
            calls.reset_mock()
            rows.update({300:3,570:3})
            q = named()
            visible_page(q)(q.device.screenshot())
            assert not q.selected and calls.call_count == 1
        rows.clear()
        rows[300] = 5
        # A stable coordinate alone cannot confirm a 5 -> 4 downgrade.
        q = named()
        with patch.object(support,'np_level',side_effect=lambda *_:5 if q.device.shots==1 else 4):
            tick(q)
        assert q.selected == [(900,410)] and q.device.shots == 4
        q = named()
        def swallowed(point, *args, **kw):
            q.selected.append(point)
            rows[300] = 4
            raise _Recheck()
        q._leave_point = swallowed
        try:
            tick(q)
            raise AssertionError("changed candidate on retry")
        except quest.TaskError as exc:
            assert exc.code == 'wait.timeout'
        assert q.selected == [(900,410)]
    print("OK | native same-page 120 NP5, gear, appends, fallback, miss cost and retry proof")


def proof_loop(grand=True, appends=False, np=2, normal=None):
    from witchalice.files.team import parse
    from witchalice_app.teams import Teams

    obj = named(grand=grand, minimum=np, with_appends=appends)
    obj.team = parse({
        'format':'witchalice.team', 'version':1, 'name':'Offline', 'server':'CH', 'party':1,
        'servants':['A','B','C','D','E','F'], 'supportPlace':2,
        'support':{'servant':'B', 'otherwise':'stop', 'checkLevel':True, 'checkNp':True,
                   'checkSkills':True, 'checkAppends':appends,
                   **({'grand':({'normal':normal} if normal else {})} if grand else {})},
        'sim':{'units':[{}, {'level':100, 'np':np, 'skills':[10,10,10],
                             'appends':[10 if appends else 0,0,0,0,0]}, {}, {}, {}, {}]},
        'plan':{'waves':[{'turns':[{'do':[], 'chain':[1]}]}]},
        'run':{'times':1, 'apples':[]},
        'supportProof':{'version':1, 'verified':True, 'turns':1, 'classScore':50,
                        'grandScore':12 if grand else 0, 'attackBonus':75},
    })
    # Exercise native rank normalization. Stub only art and party lookups.
    art = SimpleNamespace(atlas=None, path=lambda *a:None, _atlas=lambda *a:('face',),
                          _ce=lambda *a:'ce-picture', _party_look=lambda *a:{})
    obj.support = Teams.pick(art, obj.team, spec=obj.readers.spec['support'])
    obj._handle = lambda *args:None
    return obj


def test_proof_binding():
    from Campaign.support_proof import bind as bind_proof

    def rejected(obj):
        try:
            bind_proof(obj, ROOT)
            raise AssertionError('missing or inconsistent simulated rank accepted')
        except quest.TaskError as exc:
            assert exc.code == 'support.none'
        assert not hasattr(obj, '_era_requirements') and not obj.selected

    for grand in (False, True):
        for np in range(1,6):
            q = proof_loop(grand, np=np)
            assert q.support.np == (0 if np==1 else np)
            bind_proof(q, ROOT)
            assert q._era_requirements.np == np and not q._era_support_checked
    for key, invalid in [('np',[None, False, True, 0, -1, 6, '1', 1.0]),
                         ('level',[None, 0, 99, 121, 100.0]),
                         ('skills',[None, [10,10], [10,10,0], [11,10,10], [10,10,True]])]:
        for value in invalid:
            q = proof_loop(np=1)
            unit = q.team.extra['sim']['units'][1]
            if value is None:
                del unit[key]
            else:
                unit[key] = value
            rejected(q)
    for sim in (None, {}, {'units':[{}]}, {'units':[{},None]}):
        q = proof_loop(np=1)
        q.team.extra['sim'] = sim
        rejected(q)
    for wrong in ({'np':0}, {'np':3}, {'np':False}, {'level':99}, {'skills':(10,9,10)}, {'grand':None}):
        q = proof_loop(np=2)
        q.support = replace(q.support, **wrong)
        rejected(q)
    q = proof_loop(np=1)
    q.support = replace(q.support, np=False)
    rejected(q)
    q = proof_loop(normal='CE')
    q.support = replace(q.support, grand=support.GrandPick(slots=((),(),('face',))))
    rejected(q)
    # An ordinary saved team predating proofs still uses the native flow.
    q = proof_loop(np=1)
    q.team.extra.clear()
    bind_proof(q, ROOT)
    assert not hasattr(q, '_era_requirements')
    print("OK | native NP1 normalization, NP2-5, missing and mismatched simulated ranks")


def test_observed_conditions():
    from Campaign.support_proof import bind as bind_proof
    from Launcher import support_equipment
    import Launcher

    live = {300: (50, 12, 75), 570: (62, 16, 100)}
    ranks = {300: (100, 2), 570: (120, 5)}
    levels = {300: (10, 10, 10), 570: (10, 10, 10)}
    def read(frame, y, spec, root):
        cls, grand, _ = live[y]
        return dict(classScore=cls, grandScore=grand)

    def setup(grand=True, appends=False, np=2):
        obj = proof_loop(grand, appends, np)
        bind_proof(obj, ROOT)
        return obj

    def display(frame, other, templates, spec, y, kind):
        if kind == 'skills':
            return frame, y
        return (other, y) if other is not None else None

    with patch.multiple(support, rows=lambda *_:list(ranks),
            _box=lambda spec,key,y,*args:y, _visible=lambda *_:True,
            _match_part=lambda *_:True, _found=lambda *_:True, is_grand=lambda *_:True,
            _grand_ok=lambda *_:True, _shown_as=display,
            np_level=lambda frame,spec,y,*_:ranks[y][1], servant_level=lambda frame,spec,y,*_:ranks[y][0],
            skill_levels=lambda frame,spec,y,*_:levels[y], append_levels=lambda *_:(10,0,0,0,0)), \
            patch.object(Launcher,'support_boards',SimpleNamespace(inspect=read),create=True), \
            patch.object(support_equipment,'_attack_bonus',lambda frame,y,root:live[y][2]):
        # A 100/NP2 servant that passes the proof should be chosen without
        # looking for another row merely because it has level 120/NP5.
        for appends in (False, True):
            q = setup(appends=appends)
            tick(q)
            assert q.selected == [(900,410)] and q._era_support_checked
            assert not q.device.gestures and q.device.shots == (4 if appends else 2)
        for first in ((49,12,75),(50,11,75),(50,12,60),(None,12,75),(50,None,75),
                      (50,12,None),(63,16,100),(62,17,100),(62,16,80)):
            live[300] = first
            q = setup()
            visible_page(q)(q.device.screenshot())
            assert q.selected == [(900,680)] and not q.device.gestures
        live[300] = (50, None, 75)
        q = setup(grand=False)
        tick(q)
        assert q.selected == [(900,410)]
        live[300] = (50,12,75)
        for bad in ((99,2), (100,1)):
            ranks[300] = bad
            q = setup()
            tick(q)
            assert q.selected == [(900,680)]
        ranks[300] = (100,1)
        q = setup(np=1)
        tick(q)
        assert q.selected == [(900,410)] and q._era_support_checked
        ranks[300] = (100,2)
        levels[300] = (10,9,10)
        q = setup()
        tick(q)
        assert q.selected == [(900,680)]
        levels[300] = (10,10,10)
        q = setup()
        q._era_requirements = replace(q._era_requirements,grand_mlb=True)
        q.support = replace(q.support,grand=support.GrandPick(slots=(('known',),(),())))
        q.readers.spec['support'].update(grandSlots=[(),(),()],grandTrim=())
        q._era_support_speed.original.__func__.__globals__['support_pictures'](
            q.readers)['star']='star'
        with patch.object(support_equipment,'_mlb',lambda frame,y,*a,**k:y==570):
            tick(q)
            assert q.selected == [(900,680)]
        # The native matcher would accept a CE in the reward slot. Only
        # the second friend actually equips it in the simulated normal slot.
        q = proof_loop(normal='CE')
        bind_proof(q, ROOT)
        assert q._era_requirements.grand_normal and not q._era_requirements.grand_mlb
        q.readers.spec['support'].update(grandSlots=[(),(),()],grandTrim=())
        with patch.object(support, '_match_part', lambda frame,pic,box,*a:pic!='ce-picture' or box==570), \
                patch.object(support_equipment,'_mlb',side_effect=AssertionError('unneeded star')):
            tick(q)
            assert q.selected == [(900,680)] and q._era_support_checked
        # A different star count on the same row must force two fresh reads,
        # even when both counts separately clear the team's requirements.
        q = setup()
        with patch.object(Launcher.support_boards,'inspect',side_effect=lambda *a:
                          dict(classScore=50 if q.device.shots==1 else 55,grandScore=12)):
            tick(q)
            assert q.selected == [(900,410)] and q.device.shots==4
        q = setup()
        def swallowed(point,*args,**kwargs):
            q.selected.append(point)
            live[300]=(50,12,90)
            raise _Recheck()
        q._leave_point = swallowed
        try:
            tick(q)
            raise AssertionError('different event boost during retry')
        except quest.TaskError as exc:
            assert exc.code == 'wait.timeout'
        assert q.selected == [(900,410)]
        # No qualifying support remains. Do not click an underpowered row.
        live.update({300:(None,None,100),570:(62,16,None)})
        q = setup()
        visible_page(q)(q.device.screenshot())
        assert not q.selected and not q.device.gestures
    print("OK | per-row proof, independent score readouts, bonus, Grand MLB, append, retry and no fallback tap")


def test_threshold_probe():
    from Campaign import support_proof, support_speed
    from Launcher import support_equipment
    import Launcher

    def forbidden(*_):
        raise AssertionError('unexpected alternate scan')

    def setup(appends=False):
        q = proof_loop(np=5, appends=appends)
        q.support = replace(q.support, refresh=0)
        support_proof.bind(q, ROOT)
        q._era_probe = forbidden
        return q

    def miss(q):
        try:
            visible_page(q)(q.device.screenshot())
            raise AssertionError('an alternate hint changed the native miss')
        except quest.TaskError as exc:
            assert exc.code == 'support.none' and exc.detail == f'{q.support.name} not found after 0 refreshes'
        assert q.search is None and not q._era_support_checked
        assert not q.selected and not q.refreshes and not q.device.gestures

    # Row 1 hits 120/4, row 2 has the better boards, neither matches 100/5.
    rows = {300:(120,4,50,12,75),570:(100,3,62,16,100)}
    def boards(frame, y, spec, root):
        return dict(classScore=rows[y][2],grandScore=rows[y][3])

    with patch.multiple(support,rows=lambda *_:list(rows),_box=lambda spec,key,y,*args:y,
            _visible=lambda *_:True,_match_part=lambda *_:True,_found=lambda *_:True,
            is_grand=lambda *_:True,_grand_ok=lambda *_:True,
            _shown_as=lambda f,o,t,s,y,k:(f,y) if k=='skills' else ((o,y) if o is not None else None),
            servant_level=lambda f,s,y,*_:rows[y][0],np_level=lambda f,s,y,*_:rows[y][1],
            skill_levels=lambda *_:(10,10,10),append_levels=lambda *_:(10,0,0,0,0)), \
            patch.object(Launcher,'support_boards',SimpleNamespace(inspect=boards),create=True), \
            patch.object(support_equipment,'_attack_bonus',lambda f,y,root:rows[y][4]):
        q = setup()
        original = q.support
        alt = replace(q._era_requirements,level=120,np=4)
        saved = []
        def probe(finder):
            saved.append(finder)
            assert finder(alt) is True
            for patch_ in (dict(class_score=62),dict(grand_score=16),dict(attack=90)):
                assert finder(replace(alt,**patch_)) is False
            assert finder(replace(alt,np=1)) is True
        q._era_probe = probe
        with patch.object(support_proof,'find_row',wraps=support_proof.find_row) as reads:
            miss(q)
            assert len(saved)==1 and q.device.shots==1 and q.support is original
            assert [c.args[3].np for c in reads.call_args_list]==[5,4,4,4,4,0]
            assert all(c.args[0] is q.device.last for c in reads.call_args_list)
        try:
            saved[0](alt)
            raise AssertionError('an expired hint reused the frame')
        except quest.TaskError:
            pass
        # The active team finds a row further down the page. Its two reads
        # take precedence over any alternate, even one on the first row.
        rows[570]=(100,5,62,16,100)
        q=setup()
        visible_page(q)(q.device.screenshot())
        assert q.selected==[(900,680)] and q._era_support_checked and q.device.shots==2
        rows[570]=(100,3,62,16,100)
        miss(setup(appends=True))
        # A preliminary display match cannot serve as a complete page read.
        q=setup()
        fn=q._era_support_speed.original
        selector=support_speed._Selector(q,fn,page=True)
        pictures=fn.__func__.__globals__['support_pictures'](q.readers)
        frame=q.device.screenshot()
        for defer in (True,False):
            selector.measure(frame,q.templates,q.readers.spec['support'],q.support,pictures,None,defer)
        assert not q.selected

    for invalidate in ('stale','slow'):
        q=setup()
        def stale(*a,**kw):
            if invalidate=='stale':
                q.device.screenshot()
            else:
                q.clock.sleep(1,q.cancel)
            return None,None
        with patch.object(support_proof,'find_row',side_effect=stale):
            miss(q)
    # A failed optional read is not evidence of an empty list.
    q=setup()
    q._era_probe=lambda finder:finder(alt)
    with patch.object(support_proof,'find_row',side_effect=[(None,None),RuntimeError('probe failed')]):
        try:
            visible_page(q)(q.device.screenshot())
            raise AssertionError('probe failure became a miss')
        except RuntimeError as exc:
            assert str(exc)=='probe failed'
    assert not q.selected and not q._era_support_checked and not q.device.gestures
    print("OK | same-frame alternate hints, native priority, no cross-row proof, stale, deferred and error paths")


if __name__ == "__main__":
    original = Q._choose_support, Q._support_scroller, Q._support_swipe, scroll.Scroller.move
    test_batch()
    test_invalidations()
    test_end_and_overshoot()
    test_conservative_paths()
    test_same_page_power()
    test_proof_binding()
    test_observed_conditions()
    test_threshold_probe()
    assert original == (Q._choose_support, Q._support_scroller, Q._support_swipe, scroll.Scroller.move)
    print("PASS | offline support speed")
