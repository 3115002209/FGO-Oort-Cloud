"""Offline tests. Call run(root, samples) after engine.prepare() and Care install.
The optional samples directory only supplies local read-only fixtures.
"""
from dataclasses import replace
from types import SimpleNamespace
from pathlib import Path
import numpy as np
import cv2 as cv

from witchalice.battle import act
from witchalice.device import to_design
from witchalice.flows import quest
from witchalice.flows.support import SupportPick
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.vision.readers import Readers
from witchalice.waiting import Cancel, Cancelled, FakeClock
from Campaign import campaign as c


def refuse(fn):
    try:
        fn()
    except quest.TaskError:
        return
    raise AssertionError("unsafe operation allowed")


def _check_refresh(team):
    assert not team.support.limit_refresh and team.support.otherwise == "stop"
    legacy = replace(team, support=replace(team.support, limit_refresh=True, refresh=4))
    c._validate(legacy)
    refuse(lambda: c._validate(replace(legacy, support=replace(legacy.support, otherwise="first"))))
    pick = SupportPick("美杜莎(Saber) + Lv90+ + skills 10/10/10", refresh=4, otherwise="stop")
    loop = SimpleNamespace(team=legacy, support=pick)
    c._until_found(loop, campaign=True)
    assert loop.support == replace(pick, refresh=None)
    assert not loop.team.support.limit_refresh and legacy.support.limit_refresh
    assert legacy.support.refresh == pick.refresh == 4
    for unsafe in (None, SupportPick("first"), SupportPick("U－奥尔加玛丽"),
                   replace(pick, otherwise="first")):
        refuse(lambda: c._until_found(SimpleNamespace(team=legacy, support=unsafe), campaign=True))

    other = SimpleNamespace(team=replace(legacy, name="finite"), support=pick)
    c._until_found(other)
    assert other.support is pick and other.team.support.limit_refresh
    other.team = replace(team, name="unlimited", server="JP")
    c._until_found(other)
    assert other.support is pick
    other.team = replace(other.team, server="CH")
    c._until_found(other)
    assert other.support.refresh is None and other.support.otherwise == "stop"

    # Exercise the exact engine path at the old refresh cap, without images
    # or input. A refused update waits, a successful one resumes searching,
    # and a real timeout or manual cancellation still propagates.
    loop.search = dict(scrolls=24, refreshes=4, refused=0, wait=None, end=True)
    loop.clock, loop.cancel = FakeClock(), Cancel()
    loop.readers = SimpleNamespace(spec={"support": {}})
    loop.templates = None
    loop.log = lambda *args, **kw: None
    loop._support_scroller = lambda: None
    attempts = []
    loop._refresh = lambda: attempts.append(True) or len(attempts) > 1
    loop._choose_support = c._private_method(loop, "_choose_support", SCROLLS=24,
        support_pictures=lambda readers: {}, find_support=lambda *args: None)
    c.install_speed(loop, campaign=True)
    start = loop.clock.now()
    assert loop._choose_support(None) == "busy"
    assert loop.search["wait"] == start + quest.REFRESH_WAIT
    assert loop._choose_support(None) == "busy" and len(attempts) == 1
    loop.clock.sleep(quest.REFRESH_WAIT, loop.cancel)
    assert loop._choose_support(None) == "busy"
    assert len(attempts) == 2 and loop.search["refreshes"] == 5 and not loop.search["end"]
    loop.search["end"] = True
    def timeout():
        raise quest.TaskError("wait.timeout", "simulated")
    loop._refresh = timeout
    refuse(lambda: loop._choose_support(None))
    loop.cancel.set()
    try:
        loop._choose_support(None)
    except Cancelled:
        pass
    else:
        raise AssertionError("ignored manual cancellation")
    print("OK: unlimited refresh, old template, finite teams, cooldown, timeout and cancellation")


def run(root, samples=None):
    c.install(root)
    native = act.Actor.run
    c.install(root)
    assert act.Actor.run is native
    team = c._expected()
    c._validate(team)
    _check_refresh(team)
    api = SimpleNamespace(teams=SimpleNamespace(get=lambda file: team))
    assert c.TasksApi._asked_team(api, c.TEAM_FILE) == team
    wrong = replace(team, quest=replace(team.quest, id=4000841))
    api.teams.get = lambda file: wrong
    try:
        c.TasksApi._asked_team(api, c.TEAM_FILE)
    except c.ApiError:
        pass
    else:
        raise AssertionError("wrong campaign accepted")
    assert team.apples == ("gold",)
    for other in (replace(team, apples=("quartz",)), replace(team, swap_auto=True),
                  replace(team, edit_party=True), replace(team, servants=("U－奥尔加玛丽",) + c.TEAM[1:])):
        refuse(lambda: c._validate(other))
    b = c._Battle(None, root)
    actor = SimpleNamespace()
    def invoke(seq):
        return b.run_actions(actor, seq, (True,) * 3, lambda a, s, v: True)
    refuse(lambda: invoke([act.NP(1), act.Cards((1, 2))]))
    refuse(lambda: invoke([act.NP(1), act.NP(3), act.NP(2), act.Cards(())]))
    refuse(lambda: invoke([object.__new__(act.CommandSpell)]))
    assert invoke([act.NP(1), act.NP(2), act.NP(3), act.Cards(())])
    assert actor.np_pause == 1.1
    assert invoke([])  # an empty polling result isn't a second turn
    refuse(lambda: invoke([act.Attack()]))
    def timeout(*args):
        raise act.TimedOut("test")
    actor._wait = timeout
    refuse(lambda: actor._played(set()))
    assert c._CURRENT.get() is None
    print("OK: profile, item policy, NP order, timeout and 1T stop")
    if samples is None:
        return

    def load(name):
        a = np.fromfile(Path(samples) / (name + ".png"), dtype=np.uint8)
        return to_design(cv.imdecode(a, cv.IMREAD_COLOR))

    classifier = Classifier.load("CH")
    layout, readers = Layout.load("CH"), Readers.load("CH")
    original = quest.find_support
    others = (quest.SUPPORT_STEP, quest.SUPPORT_SAFE, quest.SCROLLS)
    frame = load("go_mparty")
    dev = SimpleNamespace(screenshot=lambda: frame.copy())
    pick = SupportPick("美杜莎(Saber)", otherwise="stop", cls="Saber")
    loop = quest.QuestLoop(dev, layout, classifier, readers, team, Cancel(),
                           clock=FakeClock(), support=pick)
    c._Battle(loop, root).attach()
    here = quest.QuestLoop(dev, layout, classifier, readers, replace(team, quest=None), Cancel(),
                           clock=FakeClock(), support=pick, pillar=True)
    c._Battle(here, root).attach()
    assert here.team.quest is None
    assert quest.find_support is original
    assert (quest.SUPPORT_STEP, quest.SUPPORT_SAFE, quest.SCROLLS) == others
    assert loop._choose_support.__func__.__globals__["SCROLLS"] == 24
    select = loop._choose_support.__func__.__globals__["find_support"]
    for name in ("go_med1", "go_med6", "go_med7", "go_med_full"):
        assert select(load(name), classifier.templates, readers.spec["support"], pick), name
    a = load("go_med6")
    a[749:805, 580:736] = 0
    assert not select(a, classifier.templates, readers.spec["support"], pick)
    refuse(lambda: loop._pick_apple("quartz", None))
    frame = load("go_party_pre")
    assert c._check_party(loop, root) is not None
    frame[840:890, 488:620] = 0
    refuse(lambda: c._check_party(loop, root))
    frame = load("go_mparty")
    frame[302:539, 100:296] = 0
    refuse(lambda: c._check_party(loop, root))
    frame = load("go_med6")
    refuse(lambda: c._check_party(loop, root))
    _check_visible_selector(loop, load, dev)
    print("OK: live party, both ascensions, four support frames, mismatch and per-loop isolation")


def _check_visible_selector(loop, load, device):
    """Use only the fake QuestLoop created by run, never a connected device."""
    from Campaign.support_speed import visible_page
    assert type(device) is SimpleNamespace and not hasattr(device,'tap')
    loop.support = replace(loop.support, refresh=0, otherwise='stop')
    loop._class_tab = lambda *args: None
    loop._level_order = lambda frame: frame
    taps, reports = [], []
    loop._leave_point = lambda point, *args, **kw: taps.append(point)
    inspect = visible_page(loop, reports.append)
    for name in ("go_med1", "go_med6", "go_med7", "go_med_full"):
        frame = load(name)
        device.screenshot = lambda: frame.copy()
        loop.search = None
        before = len(taps)
        inspect(frame)
        assert len(taps) == before+1 and reports[-1]["matched"]
        assert not reports[-1]["entireList"]
    frame = load("go_med6")
    frame[749:805, 580:736] = 0
    loop.search = None
    try:
        inspect(frame)
    except quest.TaskError as exc:
        assert exc.code == "support.none"
    else:
        raise AssertionError("A modified support was not rejected")
    assert len(taps) == 4 and not reports[-1]["matched"]
    print("OK: visible-page wrapper, four accepted views and one rejected mismatch")
    from Campaign.coverage import Sweep
    rotation=SimpleNamespace(account='test',app=SimpleNamespace(accounts=SimpleNamespace(active_id='test')))
    def read():
        device.last=frame.copy()
        return device.last
    device.screenshot=read
    for name in ("go_med1", "go_med6", "go_med7", "go_med_full"):
        frame=load(name)
        loop.search=None
        scan=Sweep(loop,rotation,reports.append)
        # The fixture is already positioned at the target. Exercise the
        # real tab, class, selector and repeated confirmation on this view.
        scan.rewind=lambda page:(page,False)
        assert scan.run(read())==(True,None)
        assert reports[-1]['coverage']=='hit' and scan.view is None and scan.checked is None
    assert len(taps)==8
    print("OK: four positive support rows rechecked on independent sweep captures")


def check_desktop(root, app, samples):
    """Replay the app's actual teams.read -> _asked_team -> here path offline."""
    from witchalice.battle.state import TurnState, Card
    from witchalice.battle.decide import Memory, decide
    from witchalice.battle.decide import swap

    assert not app.store.snapshot()["devices"]
    file = c.TEAM_NAME + ".json"
    shown = app.call("teams.read", {"file": file})["data"]
    team = app._asked_team(file, shown)
    assert team.name in c._NAMES and team.quest.id == 4000842
    try:
        app._asked_team(file, dict(shown, name="other"))
    except c.ApiError:
        pass
    else:
        raise AssertionError("renamed special profile bypassed the guard")
    team = replace(team, quest=None, times=7)
    app.known_bond(team)
    frame = to_design(cv.imdecode(np.fromfile(Path(samples)/"go_mparty.png", np.uint8), 1))
    device = SimpleNamespace(screenshot=lambda: frame.copy())
    pick = SupportPick("美杜莎(Saber)", otherwise="stop", cls="Saber")
    loop = quest.QuestLoop(device, Layout.load("CH"), Classifier.load("CH"), Readers.load("CH"),
                           team, Cancel(), clock=FakeClock(), support=pick, pillar=True)
    b = c._Battle(loop, root)
    b.attach()
    assert not loop.bond_full and list(loop._own_places()) == [1, 3, 4, 5, 6]
    memory = Memory(spare=loop.spare, np_switch=loop.np_switch, lineup=list(range(1, 7)))
    state = TurnState(wave=(1, 1), turn=1, alive=(True,)*3, np=(100, 110, 30),
                      skills_ready=(True,)*12)
    commands = decide(state, loop.team.plan, memory)
    actor = SimpleNamespace()
    driver = lambda actor, seq, alive: seq
    assert b.run_actions(actor, commands, state.alive, driver) == commands
    assert any(isinstance(x, act.Swap) for x in commands)
    swap(memory.lineup, 3, 1, memory.marks)
    assert memory.lineup[:3] == [1, 2, 4]
    hand = tuple(Card(i+1, owner=v, colour="quick") for i, v in enumerate((1, 1, 3, 1, 3)))
    cards = decide(replace(state, cards=hand, np=(100, 300, 100)), loop.team.plan, memory)
    assert b.run_actions(actor, cards, state.alive, driver) == cards and b.fired

    def bond(fifth, sixth, capped=False):
        levels = [dict(level=v, max=0) for v in (9, 10, 14, fifth, sixth)]
        levels[4]["max"] = int(capped)
        loop._note_results("bond", ([100]*5, levels))

    bond(8, 7)
    assert not loop.bond_full
    bond(9, 7)
    bond(7, None, True)
    assert set(loop.bond_full) == {5, 6} and not loop.to_feed
    assert not app.store.snapshot()["devices"]
    print("OK: desktop payload, start-here, swap, triple NP, bond 9 and MAX")
