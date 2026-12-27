"""Confirm the selected rotation team before recording cards, feeding or launching."""
from __future__ import annotations

from witchalice.flows import party
from witchalice.flows.quest import TaskError


def _stop(detail):
    # A wrong formation is never a support-list miss. Leave the game on the
    # confirmation screen for inspection, without advancing the rotation.
    raise TaskError("party.stuck", "轮换队伍核验失败，" + detail)


def _at(values, number):
    return values[number - 1] if number <= len(values) else None


def _check_templates(loop):
    team, pick = loop.team, loop.support
    slot = team.support_place
    places = getattr(loop, "_rotation_formation", None)
    if type(slot) is not int or not 1 <= slot <= 6 or not places or len(places) != 6:
        _stop("缺少助战位置或六个位置的编队资料。")
    target = team.support
    if (not target or not target.servant or not pick or not pick.figures
            or pick.name.split(" + ", 1)[0] != target.servant
            or _at(team.servants, slot) not in (None, target.servant)):
        _stop(f"无法核对第 {slot} 位指定助战，请检查助战设置和立绘。")
    if target.ce and not pick.party_ces:
        _stop("缺少指定助战礼装图片。")
    if target.grand:
        groups = (target.grand.normal, target.grand.bond, target.grand.reward)
        if len(pick.party_grand) != sum(bool(names) for names in groups) or not all(pick.party_grand):
            _stop("缺少指定助战冠位礼装图片。")

    for i, place in enumerate(places, 1):
        if i == slot:
            continue
        servant = _at(team.servants, i)
        if not servant or not place or place.servant != servant or not place.figures:
            _stop(f"无法核对第 {i} 位从者，请检查队伍和立绘。")
        ce = _at(team.ces, i)
        if ce and (ce != place.ce or not place.ce_strips):
            _stop(f"缺少第 {i} 位礼装「{ce}」的图片。")
        grand = _at(team.grand_ces, i)
        if grand and any(name and not _at(place.grand_slots, k) for k, name in enumerate(grand, 1)):
            _stop(f"缺少第 {i} 位冠位礼装图片。")


def _mismatch(loop, frame, medusa):
    team = loop.team
    if loop.classifier.classify(frame)[0] != "party":
        return "未看到队伍确认画面。"
    if type(team.party) is int and loop.readers.party(frame) != team.party:
        return f"未能确认已切换到第 {team.party} 队。"
    if party.support_place(frame, loop.templates, loop.layout) != team.support_place:
        return f"助战不在指定的第 {team.support_place} 位。"

    for i, place in enumerate(loop._rotation_formation, 1):
        if i == team.support_place:
            continue
        loop.cancel.check()
        # The Medusa campaign already verified all six figures on this frame.
        if not medusa and not party.figure_shown(frame, loop.layout, i, place.figures) >= party.FIGURE_THRESHOLD:
            return f"第 {i} 位与「{place.servant}」不符。"
        if place.ce and not any(place.grand_slots):
            box = loop.layout.rect(f"party.ce.{i}").scaled(1)
            if not party.strip_shown(frame, [party.strip_picture(c) for c in place.ce_strips], box):
                return f"第 {i} 位礼装与「{place.ce}」不符。"
    return None


def _verify(loop, root, medusa):
    loop.cancel.check()
    _check_templates(loop)
    # A preset switch or the editor's confirmation can leave sliding cards.
    # Re-read the whole frame together, never combine slots across presets.
    for attempt in range(3):
        if attempt:
            loop.clock.sleep(.45, loop.cancel)
        if medusa:
            from . import campaign
            try:
                frame = campaign._check_party(loop, root)
            except TaskError as exc:
                if exc.code != "support.none":
                    raise
                _stop(exc.detail)
        else:
            frame = loop.device.screenshot()
        mismatch = _mismatch(loop, frame, medusa)
        if not mismatch:
            break
    else:
        _stop(mismatch)

    # The native loop ordinarily skips this when coming from support.list.
    # It knows how to watch rotating Grand CE strips and recheck the figure.
    if not medusa:
        wrong, slot = loop._support_wrong(frame)
        if wrong or slot != loop.team.support_place:
            _stop(f"请核对助战「{loop.team.support.servant}」的位置、立绘和礼装。")
    rotating = [i for i, p in enumerate(loop._rotation_formation, 1)
                if i != loop.team.support_place and p and any(p.grand_slots)]
    if (loop.team.server == "CH" and (len(rotating) > 1 or any(
            names and names[0] and names[0] == names[2] for names in loop.team.grand_ces))):
        from .grand_gear import verify_worn
        reason = verify_worn(loop, loop._rotation_formation, frame)
        if reason:
            _stop(reason)
        rotating = []
    for i in rotating:
        place = loop._rotation_formation[i-1]
        slots = [s for s in place.grand_slots if s]
        if place.ce and place.ce not in (_at(loop.team.grand_ces, i) or ()):
            slots.append(place.ce_strips)
        if not loop._grand_ces_seen(frame, i, slots):
            _stop(f"第 {i} 位冠位礼装与队伍不符。")
    loop.cancel.check()
    loop._rotation_verified = True


def bind_party(loop, root, *, medusa=False):
    """Install on a fresh QuestLoop only. Native preset switching/editing runs first."""
    handle, read, feed, teapot = loop._handle, loop._read_cards, loop._feed, loop._teapot
    loop._rotation_verified = False

    def verify():
        loop.cancel.check()
        if not loop._rotation_verified:
            _verify(loop, root, medusa)

    def guarded(found, screen, first, scrolled):
        if found in ("support.list", "party", "party.edit"):
            loop._rotation_verified = False
        return handle(found, screen, first, scrolled)

    def cards():
        verify()
        return read()

    def checked_feed():
        verify()
        # Feeding opens another page. Check the team again on returning.
        loop._rotation_verified = False
        return feed()

    def checked_teapot(screen_id, screen=None):
        if screen_id == "party":
            verify()
        return teapot(screen_id, screen)

    loop._handle = guarded
    loop._read_cards = cards
    loop._feed = checked_feed
    loop._teapot = checked_teapot
