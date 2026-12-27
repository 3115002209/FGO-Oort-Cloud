"""Bounded list traversal and two full support matches before each tap.

Bind per QuestLoop after team-specific matchers, before rotation hooks.
"""
from __future__ import annotations

from contextvars import ContextVar
from dataclasses import replace
from functools import wraps
from types import FunctionType, MethodType

import numpy as np

from witchalice.flows import scroll, support
from witchalice.flows.quest import TaskError


_POLL = 0.10
_FRESH = 0.25
_BATCH = 4
_PAIRS = 3
_MAX_MATCH = .60
_PROOF = ContextVar('support_confirmation',default=None)


def row_scope(frame, templates, spec, *, positions=False):
    """Measure visible readout bands only. Never infer total list size."""
    from witchalice.flows.quest import SUPPORT_LIST
    if not isinstance(spec,dict) or not spec or not hasattr(frame,'shape'):
        return None
    top, bottom = SUPPORT_LIST[1], min(SUPPORT_LIST[3],frame.shape[0])
    bands = (spec["levelBand"],spec["npBand"],spec["face"],spec["grandLabelBox"],*spec["skillBoxes"])
    anchors = set(support.rows(frame,templates,spec))
    # The strict selector reads sharpened digits and other badges down to
    # the bottom of its crop. A visible skill box alone isn't enough.
    full = sorted(int(y) for y in anchors if 280 <= y <= 823
                  and all(y+b[1]>=top and y+b[3]<=bottom for b in bands))
    counts = dict(visible=len(full), partial=len(anchors)-len(full), entireList=False)
    if positions:
        counts['_positions'] = full
        counts['_trailing'] = bool(anchors and (not full or max(anchors)>full[-1]))
    return counts


class _TabRead:
    """Allow one read to share a verified, already selected class tab.

    The native selector asks for a new screenshot even when _class_tab
    finds the requested tab already selected. This view is private to its
    invocation. No method on the actual device or loop is replaced.
    """
    def __init__(self, loop, reuse):
        self.loop = loop
        self.reuse = reuse
        self.frame = None

    def __getattr__(self, name):
        return getattr(self.loop.device, name)

    def screenshot(self):
        frame, self.frame = self.frame, None
        if frame is not None and self.reuse(frame):
            return frame
        return self.loop.device.screenshot()


class _Moved(Exception):
    """The two reads disagreed. This is not a task failure."""


class _First(Exception):
    """First complete match. Interrupt the selector before logging or tapping."""


class _Recheck(Exception):
    """An entry tap timed out. Start two new full reads before any retry."""


class _Selector:
    """One native page selection. Nothing survives a scroll or class change."""
    def __init__(self, loop, method, *, page, observe=None, inspected=None, guard=None, reuse=None):
        self.loop, self.guard = loop, guard
        self.observe, self.inspected = observe, inspected
        self.reuse = reuse
        self.device = _TabRead(loop,self._reuse)
        fn = method.__func__
        if 'SCROLLS' not in fn.__code__.co_names or 'find_support' not in fn.__code__.co_names:
            raise TaskError('support.none','助战引擎不支持独立确认，已停止。')
        self.matcher = fn.__globals__['find_support']
        self.needed = getattr(loop, '_era_requirements', None)
        if self.needed and self.matcher is not support.find:
            raise TaskError('support.none','当前助战匹配器无法核验已模拟的星图条件。')
        self.evidence = None
        env = {**fn.__globals__,'find_support':self.measure}
        if page:
            env['SCROLLS'] = 0
        self.local = FunctionType(fn.__code__,env,fn.__name__,fn.__defaults__,fn.__closure__)
        self.local.__kwdefaults__ = fn.__kwdefaults__
        self.target = getattr(loop.support,'cls',None)
        self.probe = getattr(loop, '_era_probe', None) if page else None
        self.second = self.again = self.discard = self.tapped = False
        self.rejected = 0
        self.entry_retries = 0
        self.entry_match = None
        self.preferred = False
        self.reason = None
        self.pending_scope = None
        self.point = self.first = self.latest = None
        self.checked = None
        self.checked_at = float('-inf')
        self.at = float('-inf')

    def __getattr__(self, name):
        return getattr(self.loop, name)

    @property
    def search(self):
        return self.loop.search

    @search.setter
    def search(self, state):
        self.loop.search = state

    def _reuse(self, frame):
        if self.again:
            self.check(frame)
            return True
        return self.reuse is not None and self.reuse(frame)

    def _level_order(self, frame):
        return frame if self.again else self.loop._level_order(frame)

    def _class_tab(self, frame, tab):
        self.device.frame = None
        if self.again or (self._reuse(frame) and
                str(support.selected_tab(frame,self.loop.layout)).casefold()==str(tab).casefold()):
            self.device.frame = frame
            return
        return self.loop._class_tab(frame,tab)

    def active(self):
        q = self.loop
        q.cancel.check()
        worker = getattr(getattr(q,'log',None),'__self__',None)
        rotation = getattr(worker,'_era_rotation',None)
        if rotation is not None and (rotation.stopped or rotation.app.accounts.active_id!=rotation.account):
            raise TaskError('bond.care','账号或任务已切换，已取消助战选择。')

    def check(self, frame):
        self.active()
        if self.guard is not None:
            self.guard(frame)
        else:
            q = self.loop
            if frame is self.checked and self.current(frame) and 0<=q.clock.now()-self.checked_at<=.20:
                return
            at = q.clock.now()
            if (q.classifier.classify(frame)[0]!='support.list' or
                    (q.templates is not None and q.templates.present(frame,'dialog.mark'))):
                raise TaskError('support.none','助战页发生变化，已取消选择。')
            if self.target:
                tab = support.selected_tab(frame,q.layout)
                if not tab or str(tab).casefold()!=str(self.target).casefold():
                    raise TaskError('support.none','助战职阶已变化，已取消选择。')
            self.checked,self.checked_at = frame,at
        self.active()

    def capture(self):
        self.active()
        frame=self.loop.device.screenshot()
        self.check(frame)
        return frame

    def current(self, frame):
        return frame is not None and getattr(self.loop.device,'last',frame) is frame

    def probe_miss(self, frame, templates, spec, args, kwargs, started):
        """Read-only hint for an equivalent team. A hint never authorizes a tap."""
        from .support_proof import Requirements, find_row

        pick = args[0] if args else None
        if (self.again or self.second or self.discard or self.entry_retries or
                self.matcher is not support.find or not isinstance(self.needed, Requirements) or
                not isinstance(pick, support.SupportPick) or pick is not self.loop.support or
                self.loop.team.support.check_appends or any(pick.appends) or frame is None or
                getattr(self.loop.device, 'last', None) is not frame or
                not 0 <= self.loop.clock.now()-started <= _MAX_MATCH):
            return
        self.check(frame)
        if not self.current(frame) or not 0 <= self.loop.clock.now()-started <= _MAX_MATCH:
            return

        def finder(needed):
            # The rotation groups the same servant, CE and party. Keep the
            # native portrait, skills and equipment, and test one whole proof.
            if (frame is None or not self.current(frame) or not isinstance(needed, Requirements)
                    or type(needed.level) is not int or not (100 if pick.grand else 1) <= needed.level <= 120
                    or type(needed.np) is not int or not 1 <= needed.np <= 5
                    or needed != replace(self.needed,level=needed.level,np=needed.np,
                                         class_score=needed.class_score,grand_score=needed.grand_score,
                                         attack=needed.attack)):
                raise TaskError('support.none','备选助战条件与当前扫描不一致，已取消探测。')
            self.active()
            alternative = replace(pick, level=needed.level, np=needed.np if needed.np>1 else 0)
            point, _ = find_row(frame, templates, spec, alternative, *args[1:], **kwargs,
                                needed=needed, root=self.loop._era_support_root)
            self.active()
            if not self.current(frame):
                raise TaskError('support.none','助战页发生变化，已取消探测。')
            return point is not None

        try:
            self.probe(finder)
        finally:
            frame = None  # A retained callback cannot reuse a previous frame.

    def measure(self, frame, templates, spec, *args, **kwargs):
        # The engine may switch skills/appends between two images. Always
        # rerun that entire native sequence, never pair new digits with old.
        other = args[2] if len(args)>2 else kwargs.get('other')
        shown = other if other is not None else frame
        self.active()
        if self.guard is not None:
            self.guard(shown)
        started = self.loop.clock.now()
        deferred = kwargs.get('defer') or (len(args)>3 and args[3])
        evidence = None
        if self.discard:
            found = None
        elif self.needed and not deferred:
            from .support_proof import find_row
            found, evidence = find_row(frame, templates, spec, *args, **kwargs,
                                       needed=self.needed, root=self.loop._era_support_root)
        else:
            found = self.matcher(frame,templates,spec,*args,**kwargs)
        self.active()
        if deferred:
            self.probe = None
            return found
        if self.probe is not None and self.needed and found is None and other is None:
            self.probe_miss(frame, templates, spec, args, kwargs, started)
        self.probe = None
        # Native find returns the first row meeting the configured minimum.
        # Only a real hit warrants a second pass over this same page. Keep
        # both skill displays and every non-level constraint in that pass.
        preferred = False
        if not self.needed and found is not None and self.matcher is support.find and args:
            pick = args[0]
            if (isinstance(pick, support.SupportPick) and pick.servant is not None
                    and (pick.level < 120 or pick.np < 5)):
                strict = replace(pick, level=max(120, pick.level), np=max(5, pick.np))
                best = self.matcher(frame, templates, spec, strict, *args[1:], **kwargs)
                self.active()
                if best is not None:
                    found, preferred = best, True
        if self.entry_retries and (found is None or (found, preferred, evidence) != self.entry_match):
            raise TaskError('wait.timeout','助战确认已变化，未重放上一次点击。')
        if found is not None:
            self.check(shown)
            if not self.current(shown):
                raise _Moved('stale')
            if not 0 <= self.loop.clock.now()-started <= _MAX_MATCH:
                raise _Moved('slow')
            if not self.second:
                self.first, self.point, self.preferred = shown, found, preferred
                self.evidence = evidence
                raise _First()
            if (self.first is shown or found!=self.point or preferred != self.preferred or evidence != self.evidence or
                    (isinstance(self.first,np.ndarray) and isinstance(shown,np.ndarray)
                     and np.shares_memory(self.first,shown))):
                raise _Moved()
            self.latest,self.at = shown,started
        elif self.second:
            raise _Moved()
        if self.observe is not None:
            if found is None:
                self.report(shown, templates, spec, False)
            else:
                # Counting visible badges can repeat an expensive row search.
                # It is only for the progress UI. Do it outside the interval
                # between the last full match and the actual tap.
                self.pending_scope = (shown, templates, spec)
        return found

    def report(self, shown, templates, spec, matched):
        try:
            counts = row_scope(shown, templates, spec, positions=self.inspected is not None)
        except Exception:
            counts = None
        if counts is not None:
            if self.inspected is not None:
                self.inspected(shown,counts.pop('_positions',()))
            if self.rejected:
                counts.update(rejected=self.rejected, rejectReason=self.reason)
            if matched and self.evidence is not None:
                cls, grand, attack = self.evidence
                counts.update(classScore=cls or None, grandScore=grand or None, attackBonus=attack or None)
            self.observe(dict(**counts,matched=matched,unstable=self.again and not matched))

    def permit(self):
        self.active()
        if self.guard is not None:
            self.guard(self.latest)
        if not self.current(self.latest):
            raise _Moved('stale')
        if not 0<=self.loop.clock.now()-self.at<=_MAX_MATCH:
            raise _Moved('slow')

    def _leave_point(self, point, screen_id, *args, **kwargs):
        if not self.second or point!=self.point:
            raise _Moved()
        self.permit()
        token = _PROOF.set(self)
        try:
            result = self.loop._leave_point(point,screen_id,*args,**kwargs)
            self.tapped = True
            if self.needed:
                self.loop._era_support_checked = True
            if self.pending_scope is not None:
                self.report(*self.pending_scope, True)
                self.pending_scope = None
            return result
        finally:
            _PROOF.reset(token)

    def _leave(self, button, *args, **kwargs):
        if button=='support.first' and self.again:
            raise TaskError('support.none','候选未确认，已禁止点击首行。')
        return self.loop._leave(button,*args,**kwargs)

    def run(self, frame):
        # Pause only on disagreement. Never use the mismatching image as
        # the first half of a new pair, even if its coordinate looks right.
        owner = getattr(self.matcher,'__self__',None)
        dedicated = getattr(owner,'loop',None) is self.loop and hasattr(owner,'authorized')
        try:
            while self.rejected < _PAIRS:
                self.first = self.latest = self.point = None
                self.second = False
                if self.again:
                    self.loop.clock.sleep(_POLL,self.loop.cancel)
                    frame = self.capture()
                try:
                    try:
                        return self.local(self,frame)
                    except _First:
                        self.again = self.second = True
                    other = self.capture()
                    if other is self.first:
                        raise _Moved()
                    return self.local(self,other)
                except _Recheck:
                    # Only recovery._enter can request another input after
                    # waiting ten seconds on the same verified support list.
                    self.entry_retries += 1
                    self.entry_match = (self.point, self.preferred, self.evidence)
                    self.pending_scope = None
                    self.again = True
                    if dedicated:
                        owner.authorized = False
                except _Moved as exc:
                    self.pending_scope = None
                    self.rejected += 1
                    self.reason = exc.args[0] if exc.args else 'moved'
                    self.again = True
                    if dedicated:
                        owner.authorized=False
            if self.entry_retries:
                raise TaskError('wait.timeout','补点前无法复核同一助战，已停止。')
            # A bounded unstable page becomes an ordinary native miss.
            # The native selector alone decides whether to scroll or rotate.
            self.second,self.discard = False,True
            self.point = self.first = self.latest = None
            return self.local(self,self.capture())
        finally:
            if dedicated and not self.tapped:
                owner.authorized=False
            self.first = self.latest = self.device.frame = self.checked = self.pending_scope = None
            self.local = self.device.reuse = None


def visible_page(loop, observe=None, *, inspected=None, guard=None, reuse=None):
    """Run the unmodified full matcher with native scrolling disabled."""
    speed = getattr(loop,'_era_support_speed',None)
    method = speed.original if speed is not None else loop._choose_support
    def select(frame):
        return _Selector(loop,method,page=True,observe=observe,inspected=inspected,
                         guard=guard,reuse=reuse).run(frame)
    return select


def _single_tap(loop):
    """If the game swallowed a tap, never retry the same stale coordinate."""
    original = getattr(loop,'_leave_point',None)
    fn = getattr(original,'__func__',None)
    if fn is None or 'tap_until' not in fn.__code__.co_names:
        return
    until = fn.__globals__['tap_until']
    def once(tap, *args, **kwargs):
        proof = _PROOF.get()
        if proof is None or proof.loop is not loop:
            return until(tap,*args,**kwargs)
        used = False
        def verified():
            nonlocal used
            if used:
                raise _Moved()
            proof.permit()
            used = True
            return tap()
        return until(verified,*args,**kwargs)
    local = FunctionType(fn.__code__,{**fn.__globals__,'tap_until':once},
                         fn.__name__,fn.__defaults__,fn.__closure__)
    local.__kwdefaults__ = fn.__kwdefaults__
    loop._leave_point = MethodType(local,loop)


class _Search:
    def __init__(self, loop, campaign):
        self.loop = loop
        self.original = loop._choose_support
        self.factory = loop._support_scroller
        self.limit = self.original.__func__.__globals__.get("SCROLLS", 24 if campaign else 16)
        self.scroller = None
        self.active = self.slow = False
        self.looks = 0
        self.captured = float("-inf")
        self.before = self.after = None
        self.retried = None

    def tab(self, frame):
        layout = getattr(self.loop, "layout", None)
        return support.selected_tab(frame, layout) if layout is not None else None

    def _current(self, frame):
        # The engine's _Watched records the identity of its last actual read.
        # A display/tab change, another capture or a slow check invalidates it.
        return (frame is not None and getattr(self.loop.device, "last", None) is frame
                and 0 <= self.loop.clock.now() - self.captured <= _FRESH)

    def get_scroller(self):
        scroller = self.factory()
        if scroller is not self.scroller and isinstance(scroller, scroll.Scroller):
            self.scroller = scroller
            self.move_original, self.look_original = scroller.move, scroller.look
            scroller.move, scroller.look = self.move, self.look
        return scroller

    def look(self):
        if not self.active:
            return self.look_original()
        scroller = self.scroller
        self.looks += 1
        if self.slow or self.looks > 1 or scroller.blind:
            return self.look_original()
        start = scroller.clock.now()
        frame = scroll.settled(scroller.device, scroller.area, scroller.clock,
                               scroller.cancel, poll=_POLL, most=scroller.most)
        self.captured = scroller.clock.now()
        if self.captured - start >= scroller.most:
            # settled also returns on timeout. Never trust that as a stable pair.
            self.slow = True
            return self.look_original()
        return frame

    def sweep_move(self, before):
        """A single native move, plus proof of a recent, settled final read."""
        self.loop.cancel.check()
        self.active, self.looks = True, 0
        self.captured = float('-inf')
        try:
            end, frame = self.move_original(1, before=before)
            # End markers, overshoot corrections and blind moves always
            # get an independent capture. Never reuse a settling timeout.
            moving = self.looks != 1 or self.scroller.blind
            reuse = not (end or moving or self.slow) and self._current(frame)
            self.slow = bool(moving)
            return frame, reuse
        finally:
            self.active = False

    def move(self, direction=1, before=None, found=None):
        if not self.active or direction != 1 or before is not None or found is not None:
            return self.move_original(direction, before=before, found=found)
        self.loop.cancel.check()
        self.looks = 0
        if not self.slow and self._current(self.before):
            before = self.before
        self.before = None
        end, frame = self.move_original(direction, before=before)
        search = self.loop.search
        if end:
            # One independent retry per refresh, within the stock scroll limit.
            # Let the caller inspect the apparent last row before another move.
            key = (id(search), search["refreshes"])
            if self.retried != key and search["scrolls"] < self.limit:
                self.retried = key
                self.slow = True
                return False, frame
            self.slow = False
        elif self.looks != 1 or self.scroller.blind:
            # Native overshoot correction and blind tracking already ran.
            self.slow = True
        elif self.slow:
            self.slow = False
        elif self._current(frame):
            self.after = frame
        return end, frame

    def choose(self, frame):
        if self.active:
            raise TaskError('support.none','正在核对助战，已阻止重复选择。')
        if self.loop.search is None:
            self.retried, self.slow = None, False
        self.active = True
        try:
            for number in range(_BATCH):
                self.loop.cancel.check()
                self.after = None
                result = _Selector(self.loop,self.original,page=False).run(frame)
                state = self.loop.search
                if (result != "busy" or number + 1 == _BATCH or not state
                        or state["end"] or state["wait"] is not None
                        or state["scrolls"] >= self.limit or not self._current(self.after)):
                    return result
                self.loop.cancel.check()
                if frame is self.after or self.loop.classifier.classify(self.after)[0] != "support.list":
                    return result
                tab = self.tab(self.after)
                if not tab or tab != self.tab(frame) or not self._current(self.after):
                    return result
                frame = self.after
                # Only a measured move can supply the next input. The next
                # call still uses the full native selector and confirmation.
                self.before = frame
        finally:
            self.active = False
            self.before = self.after = None


def install_speed(loop, *, campaign: bool):
    """Install once on this QuestLoop, leaving the engine's global methods intact."""
    if getattr(loop, "_era_support_speed", None) is not None:
        return
    search = _Search(loop, campaign)
    _single_tap(loop)
    original = search.original.__func__

    def choose(self, screen):
        return search.choose(screen)

    # Preserve the private method's namespace for the team's selector and
    # SCROLLS diagnostics. The wrapper itself only uses its closure.
    wrapped = FunctionType(choose.__code__, original.__globals__, closure=choose.__closure__)
    loop._choose_support = MethodType(wraps(original)(wrapped), loop)
    loop._support_scroller = search.get_scroller
    loop._era_support_speed = search
