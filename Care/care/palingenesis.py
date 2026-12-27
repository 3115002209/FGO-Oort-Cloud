"""Reach the CH grail preview when a maxed servant cannot open EXP details."""
from . import vision as v
from .faces import match_card
from .max_face import capped_id


def _require(ok, message):
    if not ok:
        raise RuntimeError(message)


def _entry(menu):
    if v.screen(menu) != "menu" or not v.menu_close(menu):
        return None
    return v.find(menu, "palingenesis", rect=(1050, 105, 1470, 864), threshold=.88)


def _header(a):
    _require(v.screen(a) == "grail_list" and v.shows(a, "grailChoose",
             "allClasses", "filterOff", "close"), "请在圣杯转临列表显示全部职阶，取消筛选并按等级降序排列")


def _list(a):
    _header(a)
    return v.thumb(a)


def _ready(room, page):
    """The picker title can appear before its scrollbar during the transition."""
    for attempt in range(6):
        _header(page)
        try:
            v.thumb(page)
        except RuntimeError:
            if attempt == 5:
                raise
            room.wait(.32)
            room.allow(True)
            page = room.read()
        else:
            return page


def _open(room, a, card, target):
    room.allow(True)
    fresh = room._unchanged_card(a, card)
    _require(capped_id(room.root, fresh, card) == target.sid and card.cap == target.level,
             "满级目标在强化列表中有变化，未打开圣杯转临")
    room.press(fresh, "close")
    room.expect("empty", "feed", delay=1.1)
    room.allow(True)
    room.tap(114, 48)
    menu = room.expect("menu", delay=1.25)
    for attempt in range(6):
        point = _entry(menu)
        if point:
            room.wait(.35)
            _require(_entry(room.read()) == point, "圣杯转临入口尚未稳定")
            room.allow(True)
            room.tap(*point)
            first = room.expect("grail_empty", "grail", "grail_list", delay=1.45)
            if v.screen(first) == "grail_list":
                return first
            room.allow(True)
            room.press(first, "empty" if v.screen(first) == "grail_empty" else "again")
            return room.expect("grail_list", delay=1.15)
        _require(attempt < 5 and v.menu_close(menu), "未能核对圣杯转临入口")
        room.allow(True)
        room.swipe(1210, 708, 346, .75)
        menu = room.expect("menu", delay=.42)


def direct_preview(room, a, card, target):
    """Navigation only. Never submit materials or inherit grid coordinates."""
    from .flow import signature, overlap
    room.log("已满级且强化达到最大，改从圣杯转临菜单核对目标")
    current = _ready(room, _open(room, a, card, target))
    for attempt in range(3):
        pos, top, _ = _list(current)
        if top <= 263:
            break
        room.allow(True)
        room.swipe(1265, pos, 220, .55)
        current = room.expect("grail_list", delay=.3)
    previous = []
    for page in range(100):
        pos, top, bottom = _list(current)
        _require(page or top <= 263, "未能返回圣杯转临列表顶部")
        rows = v.grid(current)
        marks = [signature(current, r) for r in rows]
        _require(rows and overlap(previous, marks) >= 0, "圣杯转临列表翻页不连续")
        hits = [c for row in rows for c in row if 290 <= c.y <= 830 and c.cap == target.level
                and c.np_level in (None, target.np)
                and match_card(room.root, current, c.x, c.y, target.sid)]
        if hits:
            _require(len(hits) == 1, "无法唯一核实圣杯转临列表目标")
            selected, = hits
            room.wait(.32)
            now = room.read()
            _require(_list(now) == (pos, top, bottom) and
                     any(selected in row for row in v.grid(now)) and
                     match_card(room.root, now, selected.x, selected.y, target.sid),
                     "圣杯转临目标在选择前发生变化")
            room.allow(True)
            room.tap(selected.x, selected.y-15)
            return room.expect("grail", delay=1.35)
        if bottom >= 853:
            break
        previous = marks
        room.allow(True)
        room.swipe(1265, pos, min(pos+45, 881), .38)
        current = room.expect("grail_list", delay=.4)
        _require(_list(current)[0] > pos, "圣杯转临列表未移动")
    raise RuntimeError("圣杯转临列表未能核实目标，请核对转临条件与列表筛选")
