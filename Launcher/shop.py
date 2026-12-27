"""CN servant return. The last possible action is opening the game's review.

Every emulator action runs on the device worker. The client receives opaque
one-time keys, never tap coordinates. No game confirmation action exists here.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
import json
from pathlib import Path
import re
import secrets
import threading
import time

import cv2 as cv
import numpy as np

from care import vision as v
from care.faces import identify_card, match_portrait
from care.numbers import pair, under_cap

# Thresholded 12x16 glyphs of the CN "selected /999" counter, 0..9 and slash.
# The native space reader lacks 4, 6 and 8. Check the entire counter on every tap.
_GLYPHS = [int(bits, 16) for bits in (
    "1fc3fe70ef07e07e07e07e07e07e07e07e07f0770f3fe1fc",
    "01f03f0ff3fffffe1f01f01f01f01f01f01f01f01f01f01f",
    "1fc3fe70fe0760700700f01e03c0781e03c0780f00ffffff",
    "3fc7fee0fc0700700f07e1fc0fe00f007007007e0ffff3fc",
    "01c03c03e07e0fe1de18e38e70ee0ee1effffff01e00e00c",
    "ffffffe00e00e00e00ffcffe00f007007007007c1fffe7fc",
    "1fc3fe707f02e00e00ffcffef0fe07e07e07e0770f7fe3fc",
    "fff00f00f00e01c01c03c0380700700f00e00e01e01c01c0",
    "3fc7fef0fe07e07f0f7fe3fc7fef0fe07e07e07e07fff7fe",
    "3fc7fe70fe07e07e07e07f0f7ff3ff007007007e1f7fe3fc",
    "00f01f01f03f07e07c0f80f81f01f03e07e07c0fc0f80f00",
)]
_LEVEL = int("0000000000001ef37c6fc1c01fe26c7b0ff80523ec7fcbf01fe76e7fc9b00303667dc9b0"
             "3ff2767fcff800e7f47fc8d81ff05c7fc8c80c43dcfb98c004c2b6bed1c0000000000000", 16)
_LOCK = int("0f01f831830c30c7feffef9ef1e79ef9e79e79e5be7fe000", 16)
_BUSY = "请连接国服设备，并在其他任务结束后重新扫描。"
_CHANGED = "预览已失效或游戏页面有变化，请清空已选项后重新扫描。"
_MANUAL = "请检查游戏中的实际选择，若有出入请取消。"
_STOPPED = "已停止商店操作。"
_STATE = threading.Lock()
_ACTIVE = None
_RETIRED = {}


class Stop(Exception):
    pass


def require(ok, message=_CHANGED):
    if not ok:
        raise Stop(message)


class _Request:
    """A single-use browser request. The worker can outlive app.look's timeout."""
    def __init__(self, key):
        self.key = key
        self.stop = threading.Event()
        # A cancellation never waits behind the whole selection loop. It may
        # wait for a single gesture already dispatched to the Android device.
        self.touch = threading.RLock()


def _retire(key):
    # An unmount/cancel POST can reach the server before the original POST.
    # Remember its exact key beyond both HTTP deadlines, without keeping frames.
    _RETIRED[key] = time.monotonic()+180


def bits(area, size=(12, 16)):
    small = cv.resize(area, size, interpolation=cv.INTER_AREA)
    return int.from_bytes(np.packbits(small > 110).tobytes(), "big")


def counter(a):
    panel = a[139:183, 1000:1140].min(2)
    xs = np.flatnonzero(panel.max(0) > 165)
    parts = np.split(xs, np.where(np.diff(xs) > 1)[0]+1)
    if len(parts) not in (5, 6):
        return None
    result = []
    for ix in parts:
        d = panel[:, ix]
        h = np.flatnonzero(d.max(1) > 165)
        if not 21 <= len(h) <= 34 or not 6 <= len(ix) <= 23:
            return None
        mask = bits(d[h[0]:h[-1]+1])
        scores = sorted(((mask ^ p).bit_count(), i) for i, p in enumerate(_GLYPHS))
        if scores[0][0] > 22 or scores[1][0] - scores[0][0] < 7:
            return None
        result.append(scores[0][1])
    if result[-4:] != [10, 9, 9, 9] or 10 in result[:-4] or (len(result) == 6 and not result[0]):
        return None
    return result[0] if len(result) == 5 else result[0]*10 + result[1]


def listing(frame, classifier, count):
    has = lambda key: classifier.templates.present(frame, key)
    require(all(has(k) for k in ("box.sell.title", "box.sell.list", "box.grid7"))
            and not any(has(k) for k in ("box.sell.confirm", "box.sell.done", "dialog.mark", "connecting")),
            "请打开「商店 → 灵基变还 → 从者」，切换七列显示并关闭弹窗。")
    a = v.normal(frame)
    # Active servant tab, active select mode, inactive mass-lock button.
    require(a[143, 43, 2] > 190 and a[143, 43, 0] < 90 and
            a[301, 9, 2] > 175 and a[301, 9, 0] < 90 and
            a[463, 11, 0] > 120 and a[463, 11, 2] < 75 and
            (bits(a[145:180, 1335:1486].min(2), (48, 12)) ^ _LEVEL).bit_count() < 50,
            "请使用「从者」「选择对象」和「等级顺序」，不要开启统一锁定或标记模式。")
    require(counter(a) == count, "请清空游戏中的已选项再扫描。" if not count else "游戏已选数量不一致。")
    return a


def check_review(frame, classifier, readers, picked):
    """Two independent checks on the 27 visible confirmation slots, never a tap."""
    has = lambda key: classifier.templates.present(frame, key)
    require(has("box.sell.title") and has("box.sell.confirm") and
            not any(has(k) for k in ("box.sell.list", "box.sell.done", "dialog.mark", "connecting")),
            "未能核对游戏确认页。")
    spec = readers.spec["boxCards"]["confirm"]
    require((spec["columns"], spec["rows"]) == (9, 3))
    # None means either blank OR unreadable. One blank after the requested
    # count must not conceal more cards in the rest of the confirmation.
    stars = readers.box_confirm_stars(frame, 27)
    require(isinstance(stars, list) and len(stars) == 27 and
            all(type(rank) is int and rank == card.stars for rank, card in zip(stars, picked)) and
            all(rank is None for rank in stars[len(picked):]),
            "确认页的星级或数量不一致。")
    # Use the engine's small 经验 badge template as an independent veto. A
    # same-rarity ember can pass the star count, including in a mixed batch.
    x, y = spec["first"]
    dx, dy = spec["pitch"]
    for i in range(27):
        score = readers._near(frame, spec["file"], x+i%9*dx, y+i//9*dy, spec["near"])
        require(np.isfinite(score) and score < (spec["threshold"] if i < len(picked) else spec["empty"]),
                "确认页疑似含种火或额外卡片，请在游戏中取消并重新核对。")


def slider(a):
    bar = a[205:863, 1270:1284].min(2).mean(1) > 185
    spans = np.flatnonzero(np.diff(np.r_[False, bar, False].astype(int))).reshape(-1, 2)
    spans = [(int(i+205), int(j+205)) for i, j in spans if j-i > 24]
    require(len(spans) <= 1)
    return spans[0] if spans else None


def _grid(a):
    """Return (level-label y, occupied columns) for complete shop rows only.

    The enhancement scanner needs three labels per row. Here the final row
    can consist of a single card. Search each column in its own label band
    and require left-aligned, contiguous rows at the observed 178 px pitch.
    This locates slots only. Selection still requires the independent checks
    in candidate(), the details screen and the exact selection counter.
    """
    hits = []
    for col, (x, _) in enumerate(centers([250])):
        band = a[224:757, x-48:x+35]
        scores = cv.matchTemplate(band, v.REFS["level"], cv.TM_CCOEFF_NORMED).max(axis=1)
        peaks = cv.dilate(scores, np.ones((33, 1), np.uint8)).ravel()
        for y in np.flatnonzero((scores >= peaks) & (scores > .52)):
            hits.append((232+int(y), col))
    groups = []
    for y, col in sorted(hits):
        if not groups or y-groups[-1][0][0] > 3:
            groups.append([])
        groups[-1].append((y, col))

    error = "从者卡片排列不连续，请等列表停止滚动后重新扫描。"
    require(len(groups) <= 3 and (groups or slider(a) is None), error)
    grid = []
    for group in groups:
        y = int(np.median([h for h, _ in group]))
        cols = {c for _, c in group}
        # A dark overlay may weaken one label. A positive lock icon or a
        # complete numeric level pair still establishes that the slot exists.
        for c, (x, cy) in enumerate(centers([y])):
            if c not in cols and (padlock(a, x, cy) or pair(a, x+62, y) or under_cap(a, x+62, y)):
                cols.add(c)
        require(232 <= y <= 748 and cols == set(range(len(cols))), error)
        if grid:
            require(grid[-1][1] == 7 and abs(y-grid[-1][0]-177.78) <= 3, error)
        grid.append((y, len(cols)))
    return grid


def rows(a):
    return [h for h, _ in _grid(a)]


def locations(a):
    return tuple(point for h, n in _grid(a)
                 for i, point in enumerate(centers([h])) if i < n)


def centers(levels):
    for h in levels:
        for c in range(7):
            yield round(170+166.667*c), h+59


def marked(a, x, y):
    # After selection a bright cyan border replaces the frame on BOTH sides.
    def green(s):
        b, g, r = cv.split(s)
        return np.count_nonzero((r < 135) & (g > 199) & (b > 128))
    return all(green(a[y-52:y+40, i-5:i+5]) > 245 for i in (x-72, x+72))


def fingerprint(a, x, y):
    return cv.resize(a[y-68:y+68, x-67:x+67], (34, 34), interpolation=cv.INTER_AREA)


def padlock(a, x, y):
    mask = a[y-30:y+10, x-89:x-56].min(2)
    return any((bits(mask[j:j+32, i:i+25]) ^ _LOCK).bit_count() < 46
               for i in range(2, 7, 2) for j in range(2, 7, 2))


@lru_cache(maxsize=2)
def atlas(root):
    path = root / "assets/atlas/support/CN/servants.json"
    return {int(sid): (name, cls, stars)
            for sid, name, cls, stars in json.loads(path.read_text("utf-8-sig"))}


@dataclass(frozen=True)
class Card:
    x: int
    y: int
    sid: int
    name: str
    cls: str
    stars: int
    level: int

    def public(self, key):
        return dict(key=key, name=self.name, cls="beast" if "beast" in self.cls.lower() else self.cls, stars=self.stars, level=self.level, locked=False)

    @property
    def point(self):
        return round(1.2*self.x), round(1.2*self.y)


def assigned(a, x, y):
    """Green 编队 on an unselected card, including its faded animation."""
    b, g, r = cv.split(a[y+56:y+83, x-32:x+32].astype(np.int16))
    if np.count_nonzero((g > 75) & (g > b+20) & (g > r+20)) >= 100:
        return True
    # A faded label can have just 14 bright pixels. Test the weaker green
    # only on the neutral badge strip, below any green hair or clothing.
    faint = (g > 50) & (g > b+8) & (g > r+8)
    return np.count_nonzero(faint[9:24]) >= 100


def candidate(root, readers, frame, a, x, y, stars):
    if padlock(a, x, y) or marked(a, x, y) or assigned(a, x, y):
        return None
    h = y-59
    # Layout anchors use 1920 x 1080, while care vision uses 1600 x 900.
    bx, by = round(1.2*x)-18, round(1.2*h)+148
    spec = readers.spec["boxCards"]
    def match(kind, dx=0, dy=0):
        return readers._near(frame, spec[kind]["file"], bx+dx, by+dy, 5)
    badge, exp, level_tag = match("servant"), match("exp"), match("level", 52, -160)
    if (not np.isfinite([badge, exp, level_tag]).all()
            or badge < .60 or badge < exp+.085 or level_tag >= .50):
        return None
    rarity = readers._stars(frame, spec["stars"], bx, by)
    if type(rarity) is not int or rarity not in range(1, 6) or rarity not in stars:
        return None
    level = pair(a, x+62, h) or (under_cap(a, x+62, h) or (None,))[0]
    if type(level) is not int or level not in range(1, 121):
        return None
    # Absolute colour error in identify_card rejects disabled/dimmed portraits
    # (locked, assigned, recommended, etc.). A missing padlock alone is insufficient.
    sid = identify_card(root, a, x, y)
    info = atlas(root).get(sid) if sid else None
    if (type(sid) is not int or sid <= 0 or not info or type(info[2]) is not int
            or rarity != info[2] or not all(isinstance(n, str) and n.strip() for n in info[:2])):
        return None
    return Card(x, y, sid, info[0], info[1], rarity, level)


def is_open_lock(a):
    # On a servant's ability page: blue button AND the white open shackle.
    # A closed lock has a red background and a connected left leg.
    b, g, r = cv.split(a[186:247, 4:72])
    if np.mean((b > 120) & (r < 90)) < .23 or np.mean((r > 150) & (b < 90)) > .10:
        return False
    white = a[184:235, 5:74].min(2) > 175
    for j in range(1, 10):
        for i in range(13, 23):
            p = white[j:j+40, i:i+30]
            if (p[0:3, 10:19].mean() > .45 and p[7:16, 20:24].mean() > .5
                    and p[10:16, 5:9].mean() < .24 and p[17:35, 2:8].mean() > .68
                    and p[17:35, 22:28].mean() > .68 and p[22:34, 13:17].mean() < .48):
                return True
    return False


@dataclass
class Page:
    token: str
    expires: float
    manager: object = field(repr=False)
    account: tuple = field(repr=False)
    device: object
    started: object
    stars: tuple
    bar: tuple | None
    prints: dict
    cards: dict

    @property
    def bottom(self):
        return self.bar is None or self.bar[1] >= 837

    def public(self):
        return dict(state="ready", token=self.token, bottom=self.bottom,
                    items=[card.public(key) for key, card in self.cards.items()],
                    skipped=len(self.prints)-len(self.cards))

    def check(self, frame, classifier, picked=()):
        a = listing(frame, classifier, len(picked))
        require(slider(a) == self.bar and locations(a) == tuple(self.prints))
        chosen = {(c.x, c.y) for c in picked}
        for (x, y), sample in self.prints.items():
            selected = (x, y) in chosen
            require(marked(a, x, y) == selected, "实际勾选位置与复核名单不一致。")
            delta = cv.absdiff(sample, fingerprint(a, x, y))
            # The cyan frame and selection number cover the edges only.
            require((delta[4:28, 4:30] if selected else delta).mean() < 5)
        return a


class Session:
    """Bind reads to one connected idle worker. Do not run after a queued call expires."""
    def __init__(self, app, ident, root, name, args, request):
        self.request = request
        self.app, self.ident, self.root = app, ident, Path(root)
        self.worker = app._worker(ident)
        self.previous = getattr(self.worker, "_era_shop", None)
        # A delayed submission from an older preview must not invalidate the
        # next one. Consume a matching token even if a later guard fails.
        if name != "era.shop.scan":
            require(self.previous and isinstance(args["token"], str)
                    and args["token"] == self.previous.token)
        self.worker._era_shop = None
        self.manager = app.accounts
        self.account = self.account_stamp(app.store.snapshot())
        self.device = self.worker.device
        self.started = ((app.store.device(ident) or {}).get("task") or {}).get("started")
        self.limit = time.monotonic() + (112 if name == "era.shop.select" else 35)
        self.deadline = self.limit
        self.guard()
        self.layout, self.classifier, self.readers = app._resources_for("CH")

    def account_stamp(self, state):
        require(self.app.accounts is self.manager, _BUSY)
        key = self.manager.active_id
        require(isinstance(key, str) and key.strip(), _BUSY)
        meta = self.manager.get(key)
        require(isinstance(meta, dict) and meta.get("server") == "CH" and meta.get("id", key) == key, _BUSY)
        if "accounts" in state:
            require((state["accounts"] or {}).get("activeId") == key, _BUSY)
        roster = (state.get("roster") or {}).get("meta") or {}
        # Same slot can be re-imported for a different player. Keep the stamp
        # in this process only, never include it in previews, reports or logs.
        return (key, meta.get("userId"), meta.get("createdAt"), meta.get("updatedAt"),
                (meta.get("lastImport") or {}).get("at"), roster.get("importedAt"), roster.get("revision"))

    def guard(self):
        info = self.app.store.device(self.ident) or {}
        state = self.app.store.snapshot()
        task = info.get("task") or {}
        w = self.worker
        require(time.monotonic() < min(self.limit, self.deadline), "操作超时，已停止发送指令。")
        require(self.device is not None and w.device is self.device and self.app.workers.get(self.ident) is w
                and info.get("status") == "connected" and not info.get("queue")
                and not info.get("route") and not info.get("busy")
                and (info.get("entering") or {}).get("status") != "running"
                and task.get("status") not in ("preparing", "running", "stopping")
                and task.get("started") == self.started and task.get("ended") != "rotation.next"
                and self.ident not in getattr(self.app, "_preparing", {})
                and self.ident not in getattr(self.app, "_queues", {})
                and getattr(w, "_era_rotation", None) is None
                and not getattr(w, "_preparing", False) and w._task is None
                and w._watched is None and w._route is None
                and self.account_stamp(state) == self.account
                and (state.get("acquisition") or {}).get("status") != "running", _BUSY)
        require(not self.request.stop.is_set(), _STOPPED)

    def gesture(self, action, *args):
        with self.request.touch:
            self.guard()
            action(*args)

    def wait(self, seconds):
        # Bound cancellation latency between gestures without slowing down
        # normal operation or touching the game again on cancellation.
        while seconds > 0:
            require(not self.request.stop.is_set(), _STOPPED)
            duration = min(seconds, .10)
            time.sleep(duration)
            seconds -= duration
        self.guard()

    def step(self, action):
        self.deadline = time.monotonic()+12
        # Never replay a callback with an old frame (especially 决定 once the
        # review is open). A subsequent valid step has its own one-use read.
        claimed = False
        def read(frame):
            nonlocal claimed
            try:
                with self.request.touch:
                    require(not claimed)
                    claimed = True
                    self.guard()
                return action(frame)
            except Stop as exc:
                return exc
        result = self.app.look(self.ident, read, keep=True)
        require(claimed)
        if isinstance(result, Stop):
            raise result
        self.guard()
        return result

    def scan(self, frame, stars, previous):
        if previous:
            previous.check(frame, self.classifier)
            require(not previous.bottom, "已经到达末页。")
            self.gesture(self.device.swipe, (1400, 931), (1400, 470), .84)
            self.wait(.95)
            frame = self.device.screenshot()
        a = listing(frame, self.classifier, 0)
        bar = slider(a)
        if previous:
            require(bar and bar[0] > previous.bar[0]+1, "列表没有向下移动，请手动滚动后重新扫描。")
        prints = {(x, y): fingerprint(a, x, y) for x, y in locations(a)}
        page = Page(secrets.token_hex(16), 0, self.manager, self.account, self.device,
                    self.started, stars, bar, prints, {})
        self.wait(.18)
        frame = self.device.screenshot()
        a = page.check(frame, self.classifier)
        for x, y in prints:
            require(not self.request.stop.is_set(), _STOPPED)
            card = candidate(self.root, self.readers, frame, a, x, y, stars)
            if card:
                require(isinstance(card, Card) and (card.x, card.y) == (x, y)
                        and type(card.stars) is int and card.stars in stars)
                page.cards[secrets.token_hex(12)] = card
        page.expires = time.monotonic()+180
        return page

    def pick(self, frame, page, picked, card):
        def check_target(f):
            a = page.check(f, self.classifier, picked)
            require(candidate(self.root, self.readers, f, a, card.x, card.y, page.stars) == card)
        check_target(frame)
        self.gesture(self.device.swipe, card.point, card.point, 1.45)
        self.wait(.73)
        detail = v.normal(self.device.screenshot())
        require(v.screen(detail) == "servant_detail", "未能打开从者详情。")
        opened = is_open_lock(detail) and match_portrait(self.root, detail, card.sid, detail=True)
        portrait = detail[90:735, 104:586]
        self.wait(.14)
        detail = v.normal(self.device.screenshot())
        require(v.screen(detail) == "servant_detail")
        opened = (opened and is_open_lock(detail)
                  and match_portrait(self.root, detail, card.sid, detail=True)
                  and cv.absdiff(portrait, detail[90:735, 104:586]).mean() < 5)
        self.gesture(self.device.tap, 56, 61)  # Close details, never touch the lock.
        require(opened, "未能确认从者身份和开锁图标，已停止勾选。")
        self.wait(.96)
        check_target(self.device.screenshot())
        self.gesture(self.device.tap, *card.point)
        self.wait(.44)
        # A fading touch effect can obscure the portrait in the first frame.
        # Only re-read a list with the right counter and all expected borders.
        # Never replay the tap or relax the original fingerprint check.
        chosen = picked + [card]
        for attempt in range(3):
            frame = self.device.screenshot()
            try:
                page.check(frame, self.classifier, chosen)
                return
            except Stop as exc:
                if attempt == 2 or str(exc) != _CHANGED:
                    raise
                a = listing(frame, self.classifier, len(chosen))
                require(slider(a) == page.bar and
                        all(marked(a, c.x, c.y) for c in chosen))
                self.wait(.28)

    def review(self, frame, page, picked):
        page.check(frame, self.classifier, picked)
        require(self.layout.rect("box.decide").center == (1733, 1009))
        self.gesture(self.device.tap, 1733, 1009)  # 决定, only on the selection list.
        for delay in (.84, .18):
            self.wait(delay)
            check_review(self.device.screenshot(), self.classifier, self.readers, picked)
        return dict(state="review", count=len(picked))

    def run(self, name, args):
        page = self.previous
        if name == "era.shop.scan":
            stars = args["stars"]
            require(isinstance(stars, list) and 1 <= len(stars) <= 5
                    and all(type(i) is int and i in range(1, 6) for i in stars)
                    and len(set(stars)) == len(stars), "请勾选 1 至 5 星中的至少一项。")
            page, stars = None, tuple(stars)
        else:
            require(page and page.expires > time.monotonic()
                    and page.manager is self.manager and page.account == self.account
                    and page.device is self.device and page.started == self.started)
            # The worker queue and long-press checks can outlive a preview
            # that was valid when the HTTP request first arrived.
            self.limit = min(self.limit, page.expires)
            stars = page.stars
        if name != "era.shop.select":
            fresh = self.step(lambda f: self.scan(f, stars, page))
            self.worker._era_shop = fresh
            return fresh.public()
        keys = args["keys"]
        require(isinstance(keys, list) and 1 <= len(keys) <= 21
                and all(isinstance(k, str) and k in page.cards for k in keys)
                and len(set(keys)) == len(keys))
        require(all(type(page.cards[k].stars) is int and page.cards[k].stars in page.stars for k in keys))
        picked = []
        for key in keys:
            card = page.cards[key]
            self.step(lambda f: self.pick(f, page, picked, card))
            picked.append(card)
        return self.step(lambda f: self.review(f, page, picked))


def dispatch(app, name, args, root):
    global _ACTIVE
    fields = {"era.shop.scan": {"stars"}, "era.shop.next": {"token"},
              "era.shop.select": {"token", "keys"}, "era.shop.cancel": set()}
    if (not isinstance(args, dict) or name not in fields or set(args) != fields[name] | {"id", "requestId"}
            or not isinstance(args.get("id"), str) or not 1 <= len(args["id"]) <= 256
            or not isinstance(args.get("requestId"), str)
            or not re.fullmatch(r"[0-9a-f]{32}", args["requestId"])):
        return dict(state="error", detail="请求不完整，请重新扫描。")
    key = id(app), args["id"], args["requestId"]
    with _STATE:
        now = time.monotonic()
        for old in [k for k, end in _RETIRED.items() if end <= now]:
            del _RETIRED[old]
        if key in _RETIRED:
            return dict(state="cancelled")
        if name == "era.shop.cancel":
            current = _ACTIVE if _ACTIVE and _ACTIVE.key == key else None
            if current:
                current.stop.set()
            elif len(_RETIRED) < 1024:
                _retire(key)
            else:
                return dict(state="error", detail=_BUSY)
        else:
            if _ACTIVE is not None or len(_RETIRED) >= 1024:
                return dict(state="error", detail=_BUSY)
            request = _ACTIVE = _Request(key)
    if name == "era.shop.cancel":
        if current:
            with current.touch:
                pass  # Do not acknowledge a stop until the current gesture returns.
        return dict(state="cancelled")
    selecting = name == "era.shop.select"
    result = None
    try:
        require((app.store.device(args["id"]) or {}).get("status") == "connected", _BUSY)
        result = Session(app, args["id"], root, name, args, request).run(name, args)
    except Stop as exc:
        message = str(exc)
    except Exception:
        message = "无法核对设备或游戏画面，请重新扫描。"
    finally:
        with request.touch, _STATE:
            cancelled = request.stop.is_set()
            request.stop.set()  # Invalidate every queued callback, including timed-out app.look calls.
            _retire(key)
            _ACTIVE = None
    if cancelled:
        return dict(state="cancelled")
    if result is not None:
        return result
    return dict(state="error", detail=message+(_MANUAL if selecting else ""))
