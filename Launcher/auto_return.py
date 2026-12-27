"""CH full-box servant returns on the bound care worker. No RPC or device discovery."""
from pathlib import Path

import cv2 as cv
import numpy as np

from care.settings import check_task
from witchalice.flows import box
from . import shop
from .shop import require


_LOW = (1, 2, 3)
_FILTER = "无法核对商店的从者类型或星级筛选。"
_LIST = "无法核实变还列表或滚动位置。"
_REVIEW = "变还确认页与逐张核对的低星从者不一致，未提交。"


def _near_top_thumb(frame):
    """Return the vertical centre of the CH filter thumb just below the top."""
    if (not isinstance(frame, np.ndarray) or frame.shape != (1080, 1920, 3)
            or frame.dtype != np.uint8):
        return None
    # Only the narrow right-hand track. Reject overlays, clipped thumbs
    # and multiple highlights. Never search inside the filter buttons.
    strip = frame[150:861, 1697:1712]
    bright = strip.min(axis=2).mean(axis=1) > 192
    ends = np.flatnonzero(np.diff(np.r_[0, bright, 0])) + 150
    if len(ends) != 2:
        return None
    start, end = map(int, ends)
    if 165 <= start <= 223 and 84 <= end - start <= 102:
        return (start + end) // 2
    return None


def _same_face(area, sample):
    # 1600x900 confirmation cards have smaller portraits and no level label.
    # Keep the centre of the original, before selection, clear of stars and badges.
    tile = sample[7:24, 4:30]
    small = cv.resize(area, (36, 36), interpolation=cv.INTER_AREA)
    _, score, _, (x, y) = cv.minMaxLoc(cv.matchTemplate(small, tile, cv.TM_CCOEFF_NORMED))
    return (.91 <= score <= 1.001 and abs(x-5) <= 2 and abs(y-8) <= 2
            and cv.absdiff(small[y:y+17, x:x+26], tile).mean() < 16)


def _review(frame, classifier, readers, page, picked):
    """Require all 27 slots, including genuinely empty trailing slots."""
    require(1 <= len(picked) <= 21 and len({c.point for c in picked}) == len(picked)
            and all(type(c.stars) is int and c.stars in _LOW
                    and page.cards.get((c.x, c.y)) == c for c in picked), _REVIEW)
    shop.check_review(frame, classifier, readers, picked)
    require(readers.box_rare_none(frame, classifier.templates) is True, _REVIEW)
    a = shop.v.normal(frame)
    # A red warning (including an item of at least four stars) vetoes the batch.
    blue, green, red = cv.split(a[535:736, 300:1300])
    require(np.count_nonzero((red > 165) & (blue < 90) & (green < 90)) < 20, _REVIEW)
    for i in range(27):
        x, y = 289 + i%9*125, 172 + i//9*135
        area = a[y-50:y+50, x-50:x+50]
        if i < len(picked):
            card = picked[i]
            require(_same_face(area, page.prints[card.x, card.y]), _REVIEW)
        else:
            require(area[5:-5, 5:-5].std(axis=(0, 1)).max() < 8, _REVIEW)


def _overlap(previous, current):
    """The next page must still include at least the last complete row."""
    require(previous.bar and current.bar and previous.bar[0] < current.bar[0], _LIST)
    last = list(previous.prints.values())[-7:]
    now = list(current.prints.values())
    require(len(last) == 7 and any(
        all(cv.absdiff(a, b).mean() < 14 for a, b in zip(last, now[start:start+7]))
        for start in range(0, len(now)-6, 7)), "变还列表滚动跨度异常，无法核实是否漏行。")


def _check_tail(a):
    # A missing scrollbar alone cannot establish the end of a long list.
    # The scanner accepts only level labels with centres at y <= 748.
    for x, _ in shop.centers([250]):
        score = cv.matchTemplate(a[741:852, x-48:x+35], shop.v.REFS["level"], cv.TM_CCOEFF_NORMED)
        require(score.max() < .52, "列表底部仍有未显示完整的从者，无法确认末页。")


class _Return:
    # Share the manual shop's two detail reads, open lock, portrait, position,
    # counter, and before/after page checks. All gestures use the care worker.
    pick = shop.Session.pick

    def __init__(self, loop, root, enabled):
        self.loop, self.root, self.enabled = loop, Path(root), enabled
        self.device, self.history = loop.device, getattr(loop, "_care_history", None)
        self.layout, self.classifier, self.readers = loop.layout, loop.classifier, loop.readers
        self.templates = self.classifier.templates

    def guard(self, *, final=False):
        check_task(self.loop, final=final)
        require(self.history is not None and self.history is self.loop._care_history
                and self.device is self.loop.device and self.loop.team.server == "CH"
                and self.enabled() is True, "自动变还已关闭，或养成任务、设备已变更。")
        self.loop.cancel.check()

    def gesture(self, action, *args):
        self.guard()
        action(*args)

    def wait(self, seconds):
        self.loop.clock.sleep(seconds, self.loop.cancel)

    def shot(self, delay=0):
        if delay:
            self.wait(delay)
        self.loop.cancel.check()
        return self.device.screenshot()

    def tap(self, key):
        self.gesture(self.device.tap, *self.layout.rect(key).center)

    def has(self, frame, *keys):
        return all(self.templates.present(frame, key) for key in keys)

    def until(self, predicate, why, tries=40):
        for _ in range(tries):
            frame = self.shot(.35)
            if predicate(frame):
                return frame
        raise shop.Stop(why)

    def listing(self):
        self.until(lambda f: self.has(f, "box.sell.list", "box.sell.title", "box.grid7")
                   and not self.has(f, "filter.title"), _LIST)
        frame = self.shot(.3)
        shop.listing(frame, self.classifier, 0)
        return frame

    def open(self):
        self.guard()
        for _ in range(2):
            f = self.shot(.2)
            require(self.classifier.shows(f, "box.full")
                    and self.has(f, "box.full.servants", "box.full.sell"),
                    "未确认是从者满仓提示，未进入灵基变还。")
        self.tap("box.full.sell")
        self.listing()
        self.tap("party.ce.filter")
        self.until(lambda f: self.has(f, "filter.title"), _FILTER)
        self.filters()
        frame = self.listing()
        require(box._orange(frame, self.layout.rect("party.ce.filter")), _FILTER)

    def _filter(self, delay=.4):
        f = self.shot(delay)
        require(self.has(f, "filter.title", "box.sell.title", "box.grid7"), _FILTER)
        return f

    def _buttons(self, f, names, dy):
        rects = [box._moved(self.layout.rect(name), dy) for name in names]
        return rects, [box.filter_button(f, rect) for rect in rects]

    def _stars(self, f, expected):
        label = self.templates.present(f, "box.filter.rarity")
        require(label, _FILTER)
        dy = label[1] - box.RARITY_AT
        names = [box._star(i) for i in range(1, 6)]
        names.extend(k for k in self.layout.buttons if k.startswith("filter.servant.class."))
        rects, states = self._buttons(f, names, dy)
        require(states == [i in expected for i in range(1, 6)] + [False]*15, _FILTER)
        return rects

    def filters(self):
        previous = None
        recovered = False
        for _ in range(box.FILTER_SCROLLS):
            f = self._filter(.88)
            if self.has(f, "box.filter.rarity"):
                break
            # On MuMu a fast list drag can settle just below the heading.
            # Only after two stationary reads, drag the thumb itself once.
            # The native rarity heading must still be read before any tap.
            y = _near_top_thumb(f)
            if y is not None and previous is not None and abs(y - previous) <= 2:
                require(not recovered, _FILTER)
                self.gesture(self.device.swipe, (1704, y), (1704, 150), .5)
                recovered = True
            else:
                self.gesture(self.device.swipe, *box.FILTER_DRAG)
            previous = y
        else:
            raise shop.Stop(_FILTER)
        self.tap("filter.reset")
        rects = self._stars(self._filter(), ())
        for star in _LOW:
            self.gesture(self.device.tap, *rects[star-1].center)
            rects = self._stars(self._filter(), _LOW[:star])
        for _ in range(box.KIND_DRAGS):
            self.gesture(self.device.swipe, *box.KIND_DRAG)
            f = self._filter(1.)
            title = self.templates.present(f, "box.filter.kind")
            if not title or title[1] > box.KIND_SEEN[1]:
                continue
            require(title[1] >= box.KIND_SEEN[0], _FILTER)
            keys = ("box.filter.servant", "box.filter.exp", "box.filter.fou")
            dy = title[1] - box.KIND_AT
            rects, states = self._buttons(f, keys, dy)
            require(states in ([False, False, False], [True, False, False]), _FILTER)
            if not states[0]:
                self.gesture(self.device.tap, *rects[0].center)
            f = self._filter()
            require(self.templates.present(f, "box.filter.kind") == title
                    and self._buttons(f, keys, dy)[1] == [True, False, False], _FILTER)
            self.tap("filter.decide")
            return
        raise shop.Stop(_FILTER)

    def scan(self):
        frame = self.shot(.28)
        a = shop.listing(frame, self.classifier, 0)
        require(box._orange(frame, self.layout.rect("party.ce.filter")), _FILTER)
        prints = {(x, y): shop.fingerprint(a, x, y) for x, y in shop.locations(a)}
        require(not any(shop.marked(a, *p) for p in prints), _LIST)
        page = shop.Page("", 0, None, (), self.device, None, _LOW, shop.slider(a), prints, {})
        frame = self.shot(.24)
        a = page.check(frame, self.classifier)
        if page.bottom:
            _check_tail(a)
        for x, y in prints:
            self.loop.cancel.check()
            card = shop.candidate(self.root, self.readers, frame, a, x, y, _LOW)
            if card is None:
                continue
            require(isinstance(card, shop.Card) and (card.x, card.y) == (x, y)
                    and type(card.stars) is int and card.stars in _LOW
                    and shop.atlas(self.root).get(card.sid) == (card.name, card.cls, card.stars), _LIST)
            page.cards[x, y] = card
        return page

    def first_page(self):
        for _ in range(box.TO_TOP_TRIES):
            page = self.scan()
            if not page.bar or page.bar[0] <= 218:
                return page
            self.gesture(self.device.swipe, *box.TO_TOP)
            self.wait(1.25)
        raise shop.Stop(_LIST)

    def sell(self, page):
        picked = []
        for card in page.cards.values():
            self.pick(self.shot(), page, picked, card)
            picked.append(card)
        require(picked, _REVIEW)
        before = page.check(self.shot(), self.classifier, picked)[167:192, 35:222].copy()
        require(self.layout.rect("box.decide").center == (1733, 1009), _REVIEW)
        self.tap("box.decide")
        for delay in (.9, .25):
            _review(self.shot(delay), self.classifier, self.readers, page, picked)
        self.guard(final=True)
        _review(self.shot(), self.classifier, self.readers, page, picked)
        require(self.layout.rect("box.sell.yes").center == (1260, 941), _REVIEW)
        # Commit exactly once. Never infer success from lag or tap again.
        self.guard(final=True)
        self.device.tap(1260, 941)
        reason = "已提交变还但未能核实完成页，请检查游戏，没有重试。"
        def done(f):
            return (self.has(f, "box.sell.done", "box.sell.title")
                    and not any(self.has(f, k) for k in
                                ("box.sell.confirm", "box.sell.list", "connecting", "dialog.mark")))
        self.until(done, reason, tries=90)
        require(done(self.shot(.25)), reason)
        self.tap("box.sell.close")
        after = shop.v.normal(self.listing())[167:192, 35:222]
        require(cv.absdiff(before, after).mean() > 1., "已显示变还成功，但从者持有数未变，已停止。")
        return len(picked)

    def leave(self):
        shop.listing(self.shot(), self.classifier, 0)
        self.tap("nav.back")
        closed = set()
        stable = 0
        for _ in range(60):
            f = self.shot(.4)
            if any(self.has(f, k) for k in ("dialog.mark", "connecting", "box.sell.confirm")):
                stable = 0
                continue
            if self.classifier.classify(f)[0] in box.OUTSIDE and shop.v.shows(shop.v.normal(f), "menu"):
                stable += 1
                if stable == 2:
                    return
                continue
            stable = 0
            for key in ("box.shop.title", "box.formation.title"):
                if key not in closed and self.has(f, key) and not self.has(f, "box.sell.title"):
                    closed.add(key)
                    self.tap("nav.back")
                    break
        raise shop.Stop("变还后无法核实关卡或主菜单，未进入强化。")

    def run(self):
        self.open()
        total = 0
        page = self.first_page()
        while True:
            self.guard()
            if page.cards:
                require(total + len(page.cards) <= 1000, _LIST)
                total += self.sell(page)
                # The list compacts after a sale. Old coordinates are invalid.
                page = self.first_page()
            elif page.bottom:
                self.leave()
                return total
            else:
                page.check(self.shot(), self.classifier)
                self.gesture(self.device.swipe, (1400, 890), (1400, 670), .65)
                self.wait(.7)
                following = self.scan()
                _overlap(page, following)
                page = following


def return_servants(loop, root, *, enabled):
    """From box.full to the quest menu, then hand off to make_room(from_menu=True)."""
    try:
        return _Return(loop, root, enabled).run()
    except shop.Stop as exc:
        raise RuntimeError(str(exc)) from exc
    except (OSError, KeyError, TypeError, ValueError, IndexError, AttributeError, cv.error) as exc:
        raise RuntimeError("无法核对自动变还所需的画面或本地图鉴，已停止。") from exc
