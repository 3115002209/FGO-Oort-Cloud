"""CH Grand CE editor. Verify the three actual thumbnails for each own place."""
from __future__ import annotations

from dataclasses import dataclass
from functools import wraps

from witchalice.flows import party, quest
from witchalice_app.api_error import ApiError
from witchalice_app.app import App
from witchalice_app.atlas_support import AtlasError
from witchalice_app.tasks_api import TasksApi


@dataclass(frozen=True)
class _Grand(party.Place):
    names: tuple = ()
    personal: party.Place | None = None


def _prepare(app, team, places):
    """Keep the engine's normal and reward picks. Add only the owner's bond CE."""
    if team.server != "CH" or team.party != quest.GRAND_PARTY:
        return places
    for n, names in enumerate(team.grand_ces, 1):
        if not names or n == team.support_place or not any(names):
            continue
        place = places[n-1]
        if not place or not place.servant or len(place.grand_slots) != 3:
            raise ApiError(409, "error.team.invalid", f"第 {n} 位冠位礼装缺少从者或槽位资料。")
        normal, bond, reward = names
        if not bond and not reward:
            continue
        personal = None
        if bond:
            check = app.team_bond_ces("CH", [dict(servant=place.servant, bond=bond)])["places"][0]
            if not check or check.get("ok") is not True or not check.get("id"):
                raise ApiError(409, "error.team.invalid", f"第 {n} 位「{bond}」未核实为「{place.servant}」的专属羁绊礼装。")
            if bond in (normal, reward):
                raise ApiError(409, "error.team.invalid", f"第 {n} 位专属羁绊礼装被重复指定。")
            try:
                square = app.atlas.ce_square("CH", bond)
            except AtlasError:
                square = None  # A matching thumbnail still proves an already equipped CE.
            if square is not None:
                personal = party.Place(ce=bond, ce_faces=(square,), ce_strips=place.grand_slots[1],
                                       ce_filter=app.atlas.ce_filter("CH", bond))
        places[n-1] = _Grand(**vars(place), names=names, personal=personal)
    return places


def _stop(n, why):
    raise party.PartyError("party.stuck", f"第 {n} 位冠位礼装，{why}。")


def _check_person(editor, n, place):
    editor.cancel.check()
    frame = editor._still(editor.shot)
    support = party.support_place(frame, editor.templates, editor.layout)
    if (support is None or n == support or support != editor.support_at
            or not place.figures or editor.classifier.classify(frame)[0] not in party.PARTY
            or not party.figure_shown(frame, editor.layout, n, place.figures) >= party.FIGURE_THRESHOLD):
        _stop(n, f"无法核对「{place.servant}」和助战位置，未选择礼装")


def _slots(editor, n, place):
    """One dialog, one servant. A strip seen once cannot fill two identical slots."""
    _check_person(editor, n, place)
    editor._open_kind(n)
    boxes = [editor.layout.rect(k).scaled(1) for k in party.KIND_SLOTS]
    for attempt in range(party.KIND_LOOKS):
        if attempt:
            editor.clock.sleep(party.POLL, editor.cancel)
            editor._look()
        if not editor.templates.present(editor.shot, "party.ce.kind"):
            _stop(n, "未看到三槽选择窗口")
        seen = tuple(not name or bool(group and party.kind_shown(editor.shot, group, box))
                     for name, group, box in zip(place.names, place.grand_slots, boxes))
        if all(seen):
            break
    editor._cancel_kind(n)
    return seen


def _fill_personal(app, team):
    """The bond optimiser selects normal/reward only. Restore each saved owner CE."""
    if not isinstance(team, dict) or team.get("server") != "CH":
        return
    ces, names = team.get("ces") or [], team.get("servants") or []
    slots = [(i, names[i], ce) for i, ce in enumerate(ces[:6])
             if isinstance(ce, dict) and not ce.get("bond") and i < len(names)
             and names[i] and i+1 != team.get("supportPlace")]
    if not slots:
        return
    active = app.accounts.active_id
    if not active:
        return
    try:
        grands = app.finder_grands("CH").get("grands") or []
        owners = app.team_bond_ces("CH", [dict(servant=name, bond=None) for _, name, _ in slots])["places"]
    except (ApiError, AtlasError, OSError, ValueError):
        return
    if active != app.accounts.active_id:
        return
    additions = []
    for (i, name, ce), owner in zip(slots, owners):
        if not owner or not owner.get("ce") or not owner.get("id"):
            continue
        sid = app.atlas.servant_id("CH", name)
        rows = [g for g in grands if isinstance(g, dict) and g.get("id") == sid]
        if (not sid or len(rows) != 1 or len(rows[0].get("ces") or []) != 3
                or rows[0].get("name") not in (None, "", name)):
            continue
        personal = rows[0]["ces"][1]
        if (not isinstance(personal, dict) or personal.get("id") != owner["id"] or personal.get("limit") != 4
                or type(personal.get("lv")) is not int or not 1 <= personal["lv"] <= 100
                or sum(n == name for j, n in enumerate(names) if j+1 != team.get("supportPlace")) != 1
                or any(owner["ce"] in ((c.get("normal"), c.get("bond"), c.get("reward"))
                                       if isinstance(c, dict) else (c,))
                       for j, c in enumerate(ces) if j+1 != team.get("supportPlace"))):
            continue
        additions.append((i, ce, owner["ce"], personal["lv"]))
    if not additions or active != app.accounts.active_id:
        return
    # A team imported from an earlier release can explicitly store null
    # instead of omitting either optional simulation field.
    if team.get("sim") is None:
        team["sim"] = {}
    sim = team["sim"]
    if not isinstance(sim, dict):
        return
    if sim.get("units") is None:
        sim["units"] = []
    units = sim["units"]
    if not isinstance(units, list):
        return
    for i, ce, name, level in additions:
        if i < len(units) and units[i] is not None and not isinstance(units[i], dict):
            continue
        ce["bond"] = name
        while len(units) <= i:
            units.append(None)
        # An old sim override would otherwise hide the new equipment.
        unit = units[i] = units[i] or {}
        for key in ("grandCes", "grandBond"):
            unit.pop(key, None)
        unit["grandCeLevels"] = [level, 1]


def verify_worn(loop, places, first=None):
    """Read all requested own Grand strips in one rotation on the confirmation page."""
    wanted = {}
    for n, names in enumerate(loop.team.grand_ces, 1):
        if not names or not any(names) or n == loop.team.support_place:
            continue
        p = places[n-1] if n <= len(places) else None
        if (not p or not p.figures or n > len(loop.team.servants) or loop.team.servants[n-1] != p.servant
                or len(p.grand_slots) != 3):
            return f"第 {n} 位冠位从者或礼装资料不全。"
        if (names[0] and names[0] == names[2]
                and not (isinstance(p, _Grand) and loop.team.edit_party and loop.party_checked)):
            return f"第 {n} 位通常与报酬礼装同名，需开启改编队以分槽核实。"
        for label, name, group in zip(("通常", "羁绊", "报酬"), names, p.grand_slots):
            if name:
                if not group:
                    return f"第 {n} 位缺少{label}礼装「{name}」图片。"
                wanted[n, label, name] = [party.strip_picture(raw) for raw in group]
    if not wanted:
        return None
    positions = {key[0] for key in wanted}
    deadline = loop.clock.now() + quest.GRAND_WATCH
    frame = first
    while wanted:
        loop.cancel.check()
        if frame is None:
            frame = loop.device.screenshot()
        if loop.classifier.classify(frame)[0] != "party":
            return "冠位礼装轮播期间离开了队伍确认页。"
        support = party.support_place(frame, loop.templates, loop.layout)
        if support is None or (loop.team.support_place and support != loop.team.support_place):
            return "冠位礼装轮播期间无法核实助战位置。"
        for n in positions:
            if (n == support or not party.figure_shown(frame, loop.layout, n, places[n-1].figures)
                    >= party.FIGURE_THRESHOLD):
                return f"第 {n} 位「{places[n-1].servant}」未能核实，已暂停。"
        for key, pictures in list(wanted.items()):
            if party.strip_shown(frame, pictures, loop.layout.rect(f"party.ce.{key[0]}").scaled(1)):
                del wanted[key]
        if not wanted:
            return None
        if loop.clock.now() >= deadline:
            missing = "、".join(f"第 {n} 位{label}「{name}」" for n, label, name in wanted)
            return f"冠位礼装轮播中未核实{missing}，已暂停。"
        loop.clock.sleep(quest.GRAND_POLL, loop.cancel)
        frame = None


def install():
    if getattr(TasksApi._formation, "_oort_grand", False):
        return
    formation = TasksApi._formation
    transfer = App.bond_to_team
    original_due = party.PartyEditor._grand_due
    original_ces = party.PartyEditor._ces
    original_open = party.PartyEditor._open_ces
    original_choose = party.PartyEditor._choose

    @wraps(formation)
    def prepare(app, team):
        return _prepare(app, team, formation(app, team))

    @wraps(transfer)
    def to_team(app, team, data=None):
        active = app.accounts.active_id
        result = transfer(app, team, data)
        if data is not None and active == app.accounts.active_id:
            _fill_personal(app, result.get("data"))
        return result

    @wraps(original_open)
    def open_ces(editor, n, faces=(), take=False, slot=None):
        opened = original_open(editor, n, faces, take, slot)
        # A direct CE list is possible when a Grand setting has not taken
        # effect. Never put a personal CE in a normal slot in that case.
        if opened and slot == party.KIND_SLOTS[1] and not editor.kind_due:
            _stop(n, "未确认羁绊槽，未在普通列表选择")
        return opened

    @wraps(original_due)
    def due(editor, n, place, again=False):
        if not isinstance(place, _Grand) or not hasattr(editor, "_oort_seen"):
            return original_due(editor, n, place, again)
        seen = editor._oort_seen[n] = _slots(editor, n, place)
        return [(party.KIND_SLOTS[i], pick) for i, pick in ((0, place), (2, place.reward))
                if not seen[i] and pick and pick.ce_faces]

    @wraps(original_choose)
    def choose(editor, n, part, place, slot=None, worn=False):
        # The native editor protects copies required by *other* places.
        # Two same-name slots on the same owner also require distinct copies.
        if (part == "ce" and slot in (party.KIND_SLOTS[0], party.KIND_SLOTS[2])
                and place.ce in getattr(editor, "_oort_repeated", ())):
            worn = False
        return original_choose(editor, n, part, place, slot, worn)

    @wraps(original_ces)
    def ces(editor, places, target, again):
        # Trial edits have a separate no-commit contract and verify all
        # rotating strips before any edit. Do not expand their tap surface.
        own = {n: p for n, p in enumerate(places, 1)
               if isinstance(p, _Grand) and n != editor.support_at and n != target}
        if (not editor.grand or not own or getattr(editor, "_oort_read_only_grands", False)):
            return original_ces(editor, places, target, again)
        editor._oort_seen = {}
        editor._oort_repeated = {p.names[0] for p in own.values() if p.names[0] and p.names[0] == p.names[2]}
        try:
            changed = original_ces(editor, places, target, again)
            for n, place in own.items():
                # The native pass skips an otherwise empty bond-only place.
                seen = editor._oort_seen.get(n) or _slots(editor, n, place)
                if not seen[1]:
                    if not place.personal:
                        _stop(n, f"缺少「{place.names[1]}」的选卡图片")
                    _check_person(editor, n, place)
                    changed |= editor._choose(n, "ce", place.personal, party.KIND_SLOTS[1], worn=False)
                if not all(seen):
                    seen = _slots(editor, n, place)
                    missing = [f"{label}「{name}」" for label, name, ok in
                               zip(("通常", "羁绊", "报酬"), place.names, seen) if not ok]
                    if missing:
                        _stop(n, "未核实" + "、".join(missing))
            return changed
        finally:
            del editor._oort_seen
            del editor._oort_repeated

    prepare._oort_grand = True
    TasksApi._formation = prepare
    App.bond_to_team = to_team
    party.PartyEditor._open_ces = open_ces
    party.PartyEditor._grand_due = due
    party.PartyEditor._choose = choose
    party.PartyEditor._ces = ces
