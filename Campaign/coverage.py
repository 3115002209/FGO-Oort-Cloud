"""Visible rows first, then a bounded, overlapping scan of each class.

No Android memory, network requests, friend names or image persistence. The
coverage report describes viewport continuity, not the accuracy of OCR.
"""
from __future__ import annotations
from witchalice.flows import quest, support, scroll
from witchalice.flows.quest import TaskError
from .support_speed import visible_page
from . import mumu_scroll

MAX_PAGES = 84
MAX_STEP = 480
FRESH_SECONDS = .20


def forward_limit(positions):
    """Keep the next unseen row below the header even with modest drift.

    The last complete anchor is at y. The next one is near y + 300,
    visible from 280 through 823. The extra 60 pixels allow for the
    largest overshoot from a 420-pixel move within the 480-pixel gate.
    """
    if (not positions or any(not 280 <= y <= 823 for y in positions)
            or any(abs(b-a-300)>3 for a,b in zip(positions,positions[1:]))):
        return 315
    return min(mumu_scroll.STEP, max(180, positions[-1] + 300 - 280 - 65))


def adjacent(previous, current, shift):
    """Every fully legible row must follow or overlap a previously read row."""
    if shift is None or not -8 <= shift <= MAX_STEP or not previous or not current:
        return False
    gap = current[0] + shift - previous[-1]
    return (gap <= 305 and abs(gap - round(gap / 300) * 300) <= 5
            and all(abs(b-a-300) <= 3 for group in (previous,current)
                    for a,b in zip(group,group[1:])))


def offset(before, after):
    shift = scroll.list_shift(before,after,quest.SUPPORT_LIST)
    if shift is None:
        from .list_edge import displacement
        shift=displacement(before, after)
    return shift


def missed(loop, exc):
    return (exc.code == 'support.none' and loop.search is None and
            exc.detail == f'{loop.support.name} not found after 0 refreshes')


def _edge(frame):
    from .list_edge import edge
    return edge(frame)


class Sweep:
    """Class-local view, discarded on every candidate or successful hit."""
    def __init__(self, loop, rotation, report):
        self.loop = loop
        self.rotation = rotation
        self.report = report
        self.target = loop.support.cls
        self.matcher = visible_page(loop, self._observed, inspected=self._inspected,
                                    guard=self.check, reuse=self.reuse)
        self.view = None
        self.positions = ()
        self.counts = {}
        self.visits = 0
        self.gaps = 0
        self.top = self.bottom = False
        self.account = rotation.account
        self.checked = None
        self.checked_at = float('-inf')
        self.direction = 1
        self.rewind_moves = self.rejected = 0
        self.reason = None
        self.alternatives = None

    def _observed(self, row):
        self.trailing = row.pop('_trailing',False)
        if row.get('rejected'):
            self.rejected += row['rejected']
            self.reason = row['rejectReason']
        self.counts = row

    def _inspected(self, frame, positions):
        self.view = frame
        self.positions = positions

    def record(self, state):
        diagnostics = dict(rejected=self.rejected,rejectReason=self.reason) if self.rejected else {}
        diagnostics['measuredMoves']=getattr(self.loop,'_era_measured_moves',0)-self.initial_moves
        self.report({**self.counts,**diagnostics,'phase':'sweep','pages':self.visits,'gaps':self.gaps,
                     'top':self.top,'bottom':self.bottom,'coverage':state,'entireList':False,
                     'direction':'up' if self.direction<0 else 'down','rewindMoves':self.rewind_moves,
                     'attempt':self.attempt,'rowsChecked':self.rows_checked,
                     'distinctRows':self.ordinal if state=='continuous' else None,
                     'seconds':round(max(0,self.loop.clock.now()-self.started),1)})

    def guard(self):
        q=self.loop
        q.cancel.check()
        if hasattr(self.rotation, 'guard'):
            self.rotation.guard()
        if self.rotation.app.accounts.active_id != self.account:
            raise TaskError('bond.care','账号已切换，已停止补查。')

    def fresh(self, frame):
        q=self.loop
        return (frame is not None and frame is self.checked and
                getattr(q.device, 'last', None) is frame and
                0 <= q.clock.now()-self.checked_at <= FRESH_SECONDS)

    def reuse(self, frame):
        self.guard()
        return self.attempt==1 and not self.gaps and self.fresh(frame)

    def check(self, frame):
        self.guard()
        if self.fresh(frame):
            return frame
        q=self.loop
        checked_at=q.clock.now()
        if q.classifier.classify(frame)[0] != 'support.list' or q.templates.present(frame,'dialog.mark'):
            raise TaskError('support.none','助战页发生变化，已停止补查。')
        tab = support.selected_tab(frame, q.layout)
        if not tab or (self.target and str(tab).casefold()!=str(self.target).casefold()):
            raise TaskError('support.none','无法确认补查的助战职阶。')
        if not self.target:
            self.target=tab
        self.checked,self.checked_at=frame,checked_at
        self.guard()
        return frame

    def capture(self):
        self.guard()
        return self.check(self.loop.device.screenshot())

    def advance(self, scroller, current):
        self.guard()
        if not self.fresh(current):
            current=self.capture()
        speed=getattr(self.loop,'_era_support_speed',None)
        if (speed is not None and scroller is speed.scroller and not speed.active
                and self.attempt == 1 and not self.gaps):
            reached,reuse=speed.sweep_move(current)
            self.check(reached)
            if reuse and speed._current(reached) and self.fresh(reached):
                return reached
        else:
            _,reached=scroller.move(self.direction,before=current)
            self.check(reached)
        return self.capture()

    def rewind(self, frame):
        q=self.loop
        if _edge(frame)=='top':
            return frame, True
        scroller=q._support_scroller()
        self.record('rewinding')
        for _ in range(MAX_PAGES):
            self.check(frame)
            end,reached=scroller.move(-1,before=frame)
            self.check(reached)
            frame=self.capture()
            self.rewind_moves+=1
            self.record('rewinding')
            self.guard()
            if _edge(reached)=='top' or _edge(frame)=='top':
                return frame,True
            if end:
                return frame,False
        raise TaskError('wait.timeout','助战列表未能回到顶部，已停止补查。')

    def run(self, frame):
        self.guard()
        self.initial_moves=getattr(self.loop,'_era_measured_moves',0)
        self.started = self.loop.clock.now()
        shared = self.alternatives
        if shared:
            self.loop._era_probe = shared.probe
        try:
            return self._scan(frame)
        finally:
            if shared:
                del self.loop._era_probe
            # The selector has bound callbacks. Drop images immediately
            # rather than waiting for the next garbage collection.
            self.view = self.checked = None

    def _scan(self, frame):
        q=self.loop
        frame=q._level_order(frame)
        if self.target:
            q._class_tab(frame,self.target)
        self.attempt=1
        self.rows_checked=self.ordinal=0
        frame,self.top=self.rewind(self.capture())
        # A known gap gets one slower rescan. At a confirmed bottom, read
        # the list on the way up instead of doing an empty return journey.
        scroller=q._support_scroller()
        # Only the measured MuMu gesture has controlled release. Other
        # adapters and second passes keep the original shorter steps.
        measured=getattr(q,'_era_measured_drag',None)
        fast=bool(measured and self.top and measured(scroller))
        step=mumu_scroll.STEP if fast else 315
        scroller.step=min(scroller.step,step)
        scroller.safe=min(scroller.safe,MAX_STEP)
        scroller.drag=min(scroller.drag,step)
        self.counts={}
        previous=None
        positions=()
        still=0
        start=0
        for _ in range(MAX_PAGES*2):
            self.check(frame)
            self.visits+=1
            self.counts={}
            self.view=None
            self.positions=()
            self.trailing=False
            try:
                result=self.matcher(frame)
            except TaskError as exc:
                if not missed(q,exc):
                    raise
                if self.alternatives and self.alternatives.missed_page(self.counts):
                    self.guard()
                    self.record('checking')
                    return False,None
            else:
                self.record('hit' if result is None else 'checking')
                return True,result
            # Compare the actual images passed to the two native matchers.
            # The class/display checks may take newer screenshots en route.
            if self.counts.get('unstable'):
                self.gaps+=1
            seen = self.view if self.view is not None else frame
            self.guard()
            if previous is None:
                if self.direction>0:
                    self.top = self.top and _edge(seen)=='top'
                else:
                    self.bottom = self.bottom and _edge(seen)=='bottom'
                    if self.trailing or not self.bottom:
                        self.gaps+=1
                self.ordinal=len(self.positions)
            else:
                # Keep the displacement estimator in its calibrated forward
                # direction. Exchange the two images AND the row anchors.
                first,second=(positions,self.positions) if self.direction>0 else (self.positions,positions)
                shift=offset(previous,seen) if self.direction>0 else offset(seen,previous)
                if not adjacent(first,second,shift):
                    self.gaps+=1
                    scroller.drag=min(scroller.drag,275)
                else:
                    # Count list slots, never identities. A stationary
                    # confirmation adds zero even for a one-row viewport.
                    edge_index=-1 if self.direction>0 else 0
                    step=round((second[edge_index]+shift-first[edge_index])/300)
                    self.ordinal+=step
                still=still+1 if shift is not None and abs(shift)<=8 else 0
            self.rows_checked+=len(self.positions)
            previous,positions=seen,self.positions
            if not positions:
                self.gaps+=1
            # A stopped thumb requires an independent second read. In the
            # middle, the validated frame can also be the swipe's origin.
            if still:
                current=self.capture()
            else:
                current=seen
            if self.direction>0:
                arrived=self.bottom=(still>0 and _edge(seen)=='bottom' and _edge(current)=='bottom')
                if self.bottom and self.trailing:
                    self.gaps+=1
            else:
                arrived=self.top=(still>0 and _edge(seen)=='top' and _edge(current)=='top')
            self.record('checking')
            if arrived or still>=2 or self.visits-start>=MAX_PAGES:
                if self.gaps and self.attempt==1 and self.visits<MAX_PAGES:
                    self.attempt+=1
                    previous=None
                    positions=()
                    start=self.visits
                    self.gaps=still=0
                    reverse=self.bottom
                    self.top=False
                    self.counts={}
                    scroller.drag=min(scroller.drag,260)
                    # Scroller binds its swipe at construction. Replacing
                    # q._support_swipe alone would leave the fast one bound.
                    if getattr(scroller.swipe,'__func__',None) is quest.QuestLoop._support_swipe:
                        from .campaign import _private_method
                        scroller.swipe=_private_method(q,'_support_swipe',SUPPORT_SWIPE_TIME=.68)
                    if reverse:
                        self.direction=-1
                        frame=self.capture()
                    else:
                        frame,self.top=self.rewind(current)
                    continue
                break
            if fast and (self.attempt!=1 or self.gaps or still or not measured(scroller)):
                fast=False
                scroller.step=min(scroller.step,315)
                scroller.drag=min(scroller.drag,315)
            limit=forward_limit(positions) if fast else (360 if self.attempt==1 else 280)
            scroller.drag=min(scroller.drag,limit)
            frame=self.advance(scroller,current)
        state = 'continuous' if self.top and self.bottom and not self.gaps else 'uncertain'
        self.record(state)
        if self.alternatives:
            self.alternatives.finish(state, self.visits)
        return False,None
