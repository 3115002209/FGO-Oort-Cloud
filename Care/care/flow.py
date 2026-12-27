"""CN servant enhancement, entered only from the full servant box dialog."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import json

import cv2 as cv
import numpy as np

from . import EnhanceEntryError, vision as v, grail as ruleset
from .faces import identify_card, match_card, match_coin, match_portrait
from . import grail_vision
from .max_face import capped_id
from .palingenesis import direct_preview
from .materials import count_embers, has_embers
from .planner import copy_groups, feed_targets, load_local
from .imports import batch
from .settings import DailyLimitReached, check_enhancement_budget, switches, report, spend, check_task, grail_rules

GRAIL_LEVELS = ruleset.LEVELS
RETURN = ("home","quest.list","quest.map")
ENTRY_WAIT = 10
ENTRY_RETRIES = 3
ENTRY_TRANSITION_GRACE = 8
_RESCAN_LEVELS = object()


def require(test, message):
    if not test:
        raise RuntimeError(message)


def _stock_number(ink):
    """Read one complete, centred EXP count using the existing CH item font."""
    text=""
    end=None
    for x,y,w,h,glyph in grail_vision._glyphs(ink):
        if y==0 and h<=3:  # A glint on the card above the quantity.
            continue
        if not (5<=w<=16 and 15<=h<=23 and abs(y+h/2-13)<=3 and y>0 and y+h<ink.shape[0]):
            return None
        if end is None:
            start=x
        elif not 0<=x-end<=6:
            return None
        digit=grail_vision._digit(glyph)
        if not digit or (digit=="1")!=(w/h<.48):
            return None
        text+=digit
        end=x+w
    if (not text or text.startswith("0") or abs((start+end)/2-22)>3
            or start==0 or end==ink.shape[1]):
        return None
    return int(text)


def _ember_stock(a):
    """Reporting only. Require all forty cells including independently verified zeros."""
    if (not isinstance(a,np.ndarray) or a.shape!=(900,1600,3) or a.dtype!=np.uint8
            or v.screen(a)!="list" or v.list_fading(a)
            or not v.shows(a,"allClasses","filterOff","status") or has_embers(a) is None):
        return None
    values=[]
    for row in range(8):
        for col in range(5):
            x,y=round(1370+48.5*col),round(369+68.75*row)
            white=a[y-12:y+14,x-22:x+22].min(axis=2)
            if white[:24].max()<=195:  # has_embers already required the dim zero glyph.
                values.append(0)
                continue
            value=_stock_number(white>195)
            if value is None or _stock_number(white>215)!=value:
                return None
            values.append(value)
    return tuple(values)


def _matches(root, frame, card, sid):
    return match_card(root, frame, card.x, card.y, sid) or (
        sid is not None and capped_id(root, frame, card) == sid)


def active_snapshot(root, history=None):
    base=root/"config"
    account=json.loads((base/"accounts.json").read_text("utf-8-sig"))["activeId"]
    folder=(base/"accounts"/account).resolve(strict=True)
    require(folder==base/"accounts"/account and folder.parent==base/"accounts", "账号目录不明确")
    if history is not None:
        history.check()
        require(folder==history.folder,"任务账号和养成账号不匹配")
    source=batch(folder)
    snapshot=load_local(root,roster_path=source[0])
    require(batch(folder)==source,"用户数据正在更新，请重新核对养成目标")
    if history is not None:
        history.check()
    return snapshot


def candidates(snapshot, *, proofs=None, rules=None):
    # The list scan provides actual caps. Never infer a spend from the export alone.
    require(snapshot.roster_complete,
            "本地从者数据不完整，不进行圣杯转临")
    rules=ruleset.effective(rules)
    own=[s for s in snapshot.servants if not s.storage and s.rarity==5
         and s.can_grail is True and s.can_enhance and s.ascension==4
         and 1<=s.level<ruleset.ceiling(rules,s.np_level or 5)]
    pool=[s.svt_id for s in snapshot.servants if not s.storage]
    # Never authorize a duplicated five-star by roster rank alone. Only a
    # complete live pass covering this precise group can disambiguate it.
    verified=proofs or {}
    groups=copy_groups(snapshot) if verified else {}
    require(all(pool.count(s.svt_id)==1 or (
            s.svt_id in verified and verified[s.svt_id][0]==groups.get(s.svt_id))
            for s in own), "同一五星有多个本体，无法唯一核对")
    # Rank the entire group including storage before considering an active
    # grail candidate. Otherwise a newly raised cap could strand a lower copy.
    primary=feed_targets(snapshot)
    own=[s for s in own if s.svt_id in primary and primary[s.svt_id].servant==s]
    require(all(type(s.np_level) is int and s.np_level in range(1,6)
                and type(s.bond) is int and s.bond in range(16) for s in own),
            "缺少宝具或羁绊数据，请更新用户数据")
    return {s.svt_id:s for s in own}


def _copy_cap(group, seen):
    """Return the live main's cap only after accounting for every active copy.

    Every other member must still match an imported, weaker instance. No
    unseen, extra, disabled or ambiguous main can be inferred from a count.
    """
    main=group.main
    remaining=[s for s in group.others if not s.storage]
    if (not remaining or len(seen)!=len(remaining)+1 or
            any(c.np_level is not None and (type(c.np_level) is not int or not 1<=c.np_level<=5)
                for _,c in seen)):
        return None
    owners=[i for i,(sid,c) in enumerate(seen)
            if sid==main.svt_id and type(c.cap) is int and main.cap<=c.cap<=120
            and c.unfinished is None and c.np_level in (None,main.np_level)]
    if len(owners)!=1:
        return None
    owner=seen[owners[0]][1]
    # Resolve visible NP digits first. Only strictly lower levels may
    # match without NP. Never reuse a single import row for two portraits.
    others=[entry for i,entry in enumerate(seen) if i!=owners[0]]
    for sid,card in sorted(others,key=lambda item:item[1].np_level is None):
        if card.cap is not None and card.unfinished is None:
            level=cap=card.cap
        elif card.cap is None and card.unfinished:
            level,cap=card.unfinished
            if not level<cap:
                return None
        else:
            return None
        if level>owner.cap or (level==owner.cap and not (
                card.np_level is not None and owner.np_level is not None
                and card.np_level<owner.np_level)):
            return None
        match=next((s for s in remaining if s.svt_id==sid and (s.level,s.cap)==(level,cap)
                    and card.np_level in (None,s.np_level)),None)
        if match is None:
            return None
        remaining.remove(match)
    return owner.cap if not remaining else None


@dataclass(frozen=True)
class Target:
    sid:int
    level:int
    scroll:int
    name:str
    np:int
    bond:int


def choose(found, rules=None):
    rules=ruleset.effective(rules)
    return min((s for s in found if s.level in GRAIL_LEVELS and s.level<ruleset.ceiling(rules,s.np)),
               key=lambda s:ruleset.sort_key(rules,s.np,s.level,s.bond,s.sid), default=None)


def signature(a,row):
    y=row[0].y-59
    if v.find(a,'copyNP'):
        # The top edge of an NP-sorted row may be behind the menu. Its
        # level labels are at the bottom and remain visible across a scroll.
        y+=97
    return cv.resize(a[y+10:y+38,99:1060],(320,20),interpolation=cv.INTER_AREA)


def overlap(previous,current):
    if not previous: return 0
    for n in range(min(len(previous),len(current)),0,-1):
        if all(v.score(p,q)[0]>.81 for p,q in zip(previous[-n:],current[:n])):
            return n
    return -1


def same_grid(before, after, rows, *, full=True):
    """A pulsing label can move a row's detection by one pixel without a drag."""
    latest = v.grid(after)
    if not rows or len(rows) != len(latest):
        return False
    for original, current in zip(rows, latest):
        if not original or len(original) != len(current) or (full and len(original) != 7):
            return False
        for card, other in zip(original, current):
            if (abs(card.y-other.y)>1 or card.x!=other.x or card.col!=other.col
                    or card.cap!=other.cap or card.unfinished!=other.unfinished
                    or card.np_level!=other.np_level):
                return False
            # Compare the exact same screen coordinates, including column 7.
            x,y=card.x,card.y
            area=np.s_[y-49:y-21,x-50:x+50]
            if not v.score(after[area], before[area])[0]>.97:
                return False
    return True


class Room:
    def __init__(self,loop,root:Path,grails:bool):
        self.loop=loop
        self.root=root
        self.grails=grails
        self.used=0  # Submitted EXP. Never net refunds against authorization or daily limits.
        self.returned=0  # Servants sold in the shop.
        self._stock_before=None
        self._last_batch=0
        self._refund_at=None
        self._refund_pending=0
        self._ember_refunded=0
        self._ember_net=None
        self.cups=0
        self.after_cup=None
        self.finished=set()
        self.capped_previews=[]
        self.verified_count=0
        self._budget_stop=False
        self._targets=None
        self._np_check=None
        self._copy_proofs={}
        self._grouped_pass=None
        self._grail_ready=None
        self._selected=None
        self.history=getattr(loop,"_care_history",None)
        self.rules=grail_rules(self.history)
        self.source=None

    def _check_batch(self):
        if self.history is not None:
            self.history.check()
            current=batch(self.history.folder)
            if self.source is None:
                self.source=current
            require(current==self.source,"导入批次已变化，请重新核对养成目标")

    def _snapshot(self):
        self._check_batch()
        current=active_snapshot(self.root,self.history)
        self._check_batch()
        return current

    def log(self,stage,**fields):
        self.loop.log('box.care',stage=stage,embers=self.used,emberSubmitted=self.used,
                      emberRefunded=self._ember_refunded,emberRefundPending=self._refund_pending,
                      emberNet=self._ember_net,grails=self.cups,**fields)
        name=fields.get("servant","")
        summary=f"已提交种火 {self.used} 张"
        if self._ember_refunded:
            summary+=f"，已核实退回 {self._ember_refunded} 张"
        if self._refund_pending:
            summary+="，出现退回，净消耗未核实"
        elif self._ember_net is not None:
            summary+=f"，净消耗 {self._ember_net} 张"
        report("grails" if "转临" in stage else "embers",
               f"{stage} {name} · {summary}，圣杯 {self.cups} 个",self.history)

    def wait(self,s):
        self.loop.clock.sleep(s,self.loop.cancel)

    def shot(self):
        self.loop.cancel.check()
        return self.loop.device.screenshot()

    def read(self):
        return v.normal(self.shot())

    def tap(self,x,y):
        check_task(self.loop)
        self.loop.device.tap(round(x*1.2),round(y*1.2))

    def swipe(self,x,start,end,duration=.50):
        check_task(self.loop)
        self.loop.device.swipe((round(x*1.2),round(start*1.2)),
                                (round(x*1.2),round(end*1.2)),duration)
        self.wait(.72)

    def expect(self,*wanted,delay=.5,tries=48):
        self.wait(delay)
        kind=None
        for _ in range(tries):
            a=self.read()
            kind=v.screen(a)
            if kind in wanted: return a
            self.wait(.33)
        raise RuntimeError(f"界面未到达 {'/'.join(wanted)}，当前 {kind}，未重试点击")

    def _wait_picker(self):
        # Only wait out a dim transition. No additional tap, material
        # selection, scrollbar assumption or retry on a different page.
        a=self.expect('list',delay=1.0)
        for attempt in range(9):
            if not v.list_fading(a):
                return a
            require(attempt<8,"强化列表持续变暗，未操作")
            self.wait(.30)
            self.allow()
            self._check_batch()
            a=self.read()
            require(v.screen(a)=='list',"强化列表已变化，未操作")

    def press(self,a,key):
        point=v.find(a,key)
        require(point,f"无法核对按钮 {key}")
        self.tap(*point)

    def allow(self,cup=False):
        check_task(self.loop)
        flags=switches(self.history)
        require(flags["embers"] and (not cup or flags["grails"] and self.grails),
                "已关闭自动养成，不确认消耗")
        if cup:
            require(grail_rules(self.history)==self.rules,"圣杯规则已变更，未提交转临")

    def enter(self, *, from_menu=False):
        if from_menu is True:
            # The return-to-shop step has already handled the servant box
            # alert. Still verify a known navigation screen before tapping.
            self.allow()
        else:
            for _ in range(2):
                frame=self.shot()
                require(self.loop.classifier.shows(frame,'box.full') and
                        self.loop.templates.present(frame,'box.full.servants'),
                        "未核实是从者满仓，停止处理")
                self.wait(.20)
            self.allow()
            self.loop.device.tap(*self.loop.layout.rect('box.full.close').center)
        for _ in range(36):
            self.wait(.45)
            frame=self.shot()
            a=v.normal(frame)
            if self.loop.classifier.classify(frame)[0]=="quest.confirm":
                self.allow()
                self.loop.device.tap(*self.loop.layout.rect("quest.cancel").center)
                self.wait(1.0)
                continue
            if self.loop.classifier.classify(frame)[0] in RETURN and v.shows(a,'menu'):
                self.press(a,'menu')
                bar=self.expect('bar')
                self.press(bar,'synthesis')
                return self.open_list(self.expect('menu',delay=1.3))
        raise RuntimeError("关闭满仓提示后未找到关卡菜单")

    def _enter_enhancement(self,menu):
        """Retry only the navigation button, never a material confirmation."""
        now=self.loop.clock.now
        require(v.screen(menu)=='menu',"未能核实强化菜单")
        point,ready=v.enhance_button(menu)
        # The direct grail entry is several menu pages below EXP.
        for _ in range(6):
            if point:
                break
            # Returning from a grail animation can expose the scrolled
            # menu title before its fixed controls have faded in.
            deadline=now()+ENTRY_WAIT
            while not v.menu_close(menu):
                require(now()<deadline,"强化菜单尚未稳定，未滑动")
                self.wait(.25)
                menu=self.read()
                require(v.screen(menu)=='menu',"强化菜单已变化，未滑动")
                point,ready=v.enhance_button(menu)
                if point:
                    break
            if point:
                break
            self.allow()
            self.swipe(1210,305,720)
            menu=self.expect("menu")
            point,ready=v.enhance_button(menu)
        require(point,"没有找到从者强化入口")
        deadline=now()+ENTRY_WAIT
        while not ready:
            require(now()<deadline,"从者强化入口未显示完整，未点击")
            self.wait(.25)
            a=self.read()
            if v.screen(a)=='menu':
                point,ready=v.enhance_button(a)

        self.allow()
        self.tap(*point)
        started=now()
        retries=0
        while True:
            deadline=now()+ENTRY_WAIT
            self.wait(1.1)
            previous=None
            while True:
                # Take a fresh frame at or after the deadline. A late success
                # must win over a retry even if the previous frame was menu.
                due=now()>=deadline
                a=self.read()
                kind=v.screen(a)
                if kind in ('empty','feed'):
                    return a
                if due and retries==ENTRY_RETRIES:
                    self.loop.cancel.check()
                    last="强化主菜单" if kind=='menu' else kind
                    elapsed=now()-started
                    self.log("从者强化入口超时",retries=retries,seconds=round(elapsed,1),screen=kind)
                    raise EnhanceEntryError(
                        f"「从者强化」首次点击后已补点 {retries} 次，每次等待至少 {ENTRY_WAIT} 秒。"
                        f"共等待 {elapsed:.1f} 秒，最后画面为{last}。已停止任务，请检查游戏画面。")
                where,ready=v.enhance_button(a) if kind=='menu' else (None,False)
                current=where if ready and where==point else None
                if due and current and current==previous:
                    break
                # Give an animation time to finish without tapping through a
                # dialog or treating an unverified screen as a missed click.
                remaining=deadline-now()
                require(remaining > -ENTRY_TRANSITION_GRACE,
                        f"未能复核从者强化入口，当前 {kind}，已补点 {retries} 次")
                previous=current
                self.wait(min(.33,remaining) if remaining>0 else .25)
            self.allow()
            self.tap(*current)
            retries+=1
            self.log(f"补点从者强化入口（{retries}/{ENTRY_RETRIES}）",retry=retries)

    def open_list(self,menu):
        a=self._enter_enhancement(menu)
        if v.screen(a)=='empty':
            self.press(a,'empty')
        else:
            self.press(a,'again')
        return self._clear_initial_filter(self._wait_picker())

    def _clear_initial_filter(self,a):
        # List filters persist in the game. Only clear one at entry, before
        # selecting a servant. Changes detected during a scan still abort.
        point=v.active_list_filter(a)
        if not point:
            return a
        self.wait(.32)
        require(v.active_list_filter(self.read())==point,"强化列表筛选状态变化，已停止")
        self.allow()
        self.tap(*point)
        for key in ('filter.reset','filter.decide'):
            for delay in (.85,.3):
                self.wait(delay)
                frame=self.shot()
                require(self.loop.templates.present(frame,'filter.title'),
                        "没有确认筛选设置，未继续点击")
            self.allow()
            check_task(self.loop)
            self.loop.device.tap(*self.loop.layout.rect(key).center)
        a=self.expect('list',delay=1.0)
        require(v.shows(a,'close','allClasses','filterOff','status'),
                "未能取消从者强化列表筛选，已停止")
        self.log("已重置从者强化列表筛选")
        return a

    def back(self,a):
        # Close the picker, then return via the normal game menu stack.
        if v.screen(a)=='list':
            self.press(a,'close')
            a=self.expect('empty','feed',delay=1.05)
        require(v.screen(a) in ('empty','feed','grail'),"未能安全退出强化页面")
        self.tap(114,48)
        self._exit_menu(self.expect('menu',delay=1.1))

    def _exit_menu(self,menu):
        # The menu title can already match behind a dark transition. Only
        # press Close on two fully visible, matching navigation frames.
        now=self.loop.clock.now
        point=v.find(menu,'close')
        require(point and v.screen(menu)=='menu',"未能确认强化菜单关闭按钮")
        previous=None
        attempts=0
        due=now()
        end=due+ENTRY_WAIT
        while True:
            self.loop.cancel.check()
            current=v.menu_close(menu)
            if current==previous==point and now()>=due:
                require(attempts<=ENTRY_RETRIES,
                        f"强化菜单关闭补点 {ENTRY_RETRIES} 次后仍未返回，已停止")
                self.allow()
                self.tap(*point)
                attempts+=1
                if attempts>1:
                    self.log(f"补点关闭强化菜单（{attempts-1}/{ENTRY_RETRIES}）",retry=attempts-1)
                due=now()+ENTRY_WAIT
                # Return from the pillar menu may have a long black loading
                # screen. Never touch the loading screen or a new dialog.
                end=now()+45
                current=None
            require(now()<end,"未回到关卡导航，已停止，未自动选其他关卡")
            previous=current
            self.wait(.3 if not attempts else .5)
            frame=self.shot()
            if self.loop.classifier.classify(frame)[0] in RETURN:
                self.log("已回到关卡导航")
                return
            menu=v.normal(frame)

    def move(self,a,to,*,duration=.50):
        pos,top,bottom=v.thumb(a)
        if abs(pos-to)<=2: return a
        end=max(220,min(885,to+(5 if to>pos else -5)))
        # A held centre can miss repeatedly at the same scroll position.
        # On the extended retry, move the contact point inside the thumb.
        # Preserve travel, including near the bottom; the scan still has
        # to verify the new position and every overlapping row.
        shift=0
        if duration==.38 and end>pos and top+16<=pos<=bottom-16:
            shift=max(0,min(12,pos-top-8,pos-220))
        self.swipe(1265,pos-shift,end-shift,duration)
        return self.expect("list",delay=.2,tries=5)

    def top(self,a,*,move=None):
        move=move or self.move
        if v.thumb(a)[1]<=263: return a
        for _ in range(3):
            a=move(a,220)
            if v.thumb(a)[1]<=263: return a
        raise RuntimeError("列表无法返回开头")

    def check_list(self,a):
        return self._list_inventory(a)[1]

    def _list_inventory(self,a):
        """Wait for the EXP tab only. Never reissue a navigation or spend input."""
        require(v.screen(a)=='list' and v.shows(a,"allClasses","filterOff","status"),
                "请在从者强化列表显示全部职阶、取消筛选并切至经验值统计")
        remaining=has_embers(a)
        if remaining is not None:
            return a,remaining
        # The servant grid can finish loading before the forty inventory
        # counts. Only trust fresh reads of the same page and sort order.
        bar,rows,order=v.thumb(a),v.grid(a),v.find(a,"copyNP")
        prior=None
        for _ in range(6):
            self.wait(.32)
            self.allow()
            self._check_batch()
            now=self.read()
            require(not np.shares_memory(a,now) and v.screen(now)=='list'
                    and v.shows(now,"allClasses","filterOff","status")
                    and v.thumb(now)==bar and v.find(now,"copyNP")==order
                    and same_grid(a,now,rows,full=False)
                    and v.score(a[230:853,96:1236],now[230:853,96:1236])[0]>.97,
                    "等待种火统计时强化列表位置或内容已变化，已停止")
            status=has_embers(now)
            if prior is not None:
                # Check each quantity separately. A changing digit in one
                # cell is almost invisible in a whole-tab similarity score.
                require(status is remaining and not np.shares_memory(prior,now),
                        "种火统计尚未稳定，无法确认剩余种火")
                for r in range(8):
                    for c in range(5):
                        x,y=round(1370+48.5*c),round(369+68.75*r)
                        area=np.s_[y-12:y+12,x-22:x+22]
                        require(v.score(prior[area],now[area])[0]>.97,
                                "种火统计已变化，无法确认剩余种火")
                return now,status
            if status is not None:
                prior,remaining=now,status
        raise RuntimeError("无法确认剩余种火，请检查经验值统计是否加载完整")

    def _advance(self,a,to,retries,*,initial=(.50,0),move=None):
        """Retry only missed forward drags during a verified list scan."""
        move=move or self.move
        bar=v.thumb(a)
        self._last_drag=initial
        duration,extra=self._last_drag
        new=move(a,min(875,to+extra),duration=duration)
        while v.thumb(new)[0]==bar[0]:
            retry=next(retries,None)
            require(retry and bar[2]<853 and to>bar[0]+2,"强化列表没有向下滚动")
            require(self.check_list(a) and self.check_list(new),"强化列表状态变化，停止滚动")
            rows=v.grid(a)

            def unchanged(frame):
                return v.thumb(frame)==bar and same_grid(a,frame,rows)

            require(unchanged(new),"强化列表位置或内容已变化，停止滚动")
            self.wait(.32)
            settled=self.read()
            require(self.check_list(settled),"强化列表状态变化，停止滚动")
            if v.thumb(settled)[0]!=bar[0]:
                # A delayed move still goes through scan's direction and overlap gates.
                return settled
            require(unchanged(settled),"强化列表位置或内容已变化，停止滚动")
            duration,extra=retry
            self._last_drag=retry
            self.loop.cancel.check()
            self.log("重试强化列表滚动",position=bar[0],duration=duration)
            new=move(settled,min(875,to+extra),duration=duration)
        return new

    def _main_copies(self,refresh=False):
        self._check_batch()
        if refresh or self._targets is None:
            snapshot=self._snapshot()
            require(snapshot.roster_complete,"从者数据不完整，请更新用户数据")
            self._targets=feed_targets(snapshot)
        return self._targets

    def _unchanged_card(self,a,card):
        now=self.read()
        require(v.screen(now)=='list' and v.shows(now,"allClasses","filterOff","status")
                and abs(v.thumb(a)[0]-v.thumb(now)[0])<=1
                and card in (c for row in v.grid(now) for c in row)
                and v.score(a[card.y-48:card.y+8,card.x-45:card.x+45],
                            now[card.y-48:card.y+8,card.x-45:card.x+45])[0]>.9,
                "选择前从者位置、等级或宝具发生变化")
        return now

    def _detail_np(self,a,card,sid):
        # Read details only when the list cannot show a required NP rank.
        # Never touch the lock or mark switch.
        if (self._np_check and self._np_check[0] is a and self._np_check[1]==card
                and self._np_check[3]==sid):
            return self._np_check[2]
        self.allow()
        now=self._unchanged_card(a,card)
        require(_matches(self.root,now,card,sid),"长按前从者头像改变")
        self.swipe(card.x,card.y-15,card.y-15,1.4)
        detail=self.expect('servant_detail')
        level=None
        if v.shows(detail,'copySlider') and match_portrait(self.root,detail,sid,detail=True):
            # With short skill descriptions, a 250 px drag can move the
            # NP rank above the visible panel. Aim near the middle instead.
            self.swipe(1564,273,477,.60)
            for attempt in range(2):
                first=self.expect('servant_detail')
                self.wait(.24)
                detail=self.read()
                require(v.screen(detail)=='servant_detail',"从者详情已改变，未进行强化")
                if not all(match_portrait(self.root,img,sid,detail=True) for img in (first,detail)):
                    break
                one,two=v.detail_np(first),v.detail_np(detail)
                if one is not None or two is not None:
                    if one==two:
                        level=one
                    break
                # On longer ability panels the NP row may still be below
                # the fold. Only move a stable scrollbar, never a skill.
                if attempt or any(v.score(img[222:888,945:1074],v.REFS['npLabel'])[0]>=.80
                                  for img in (first,detail)):
                    break
                slider=v.find(first,'copySlider',rect=(1530,380,1599,552))
                if not slider or slider!=v.find(detail,'copySlider',rect=(1530,380,1599,552)):
                    break
                self.allow()
                x,y=slider
                self.swipe(x,y,y+56,.48)
        self.press(detail,'copyClose')
        self.expect('list',delay=1.1)
        now=self._unchanged_card(a,card)
        require(_matches(self.root,now,card,sid),"返回列表后从者头像改变")
        self._np_check=(a,card,level,sid)
        return level

    def _feed_target(self,a,card):
        sid=identify_card(self.root,a,card.x,card.y)
        if not sid or self.after_cup and sid!=self.after_cup.sid:
            return None
        target=self._main_copies().get(sid)
        if target is None:
            return None
        s=target.servant
        level,cap=card.unfinished
        # A sole copy can advance since import. Multiple copies require an
        # exact level match, even if a lower copy is the sole unfinished one.
        if not s.level<=level<cap<=120 or cap<s.cap:
            return None
        if self.after_cup:
            # An immediately preceding verified grail changes the live cap,
            # including when a lower copy is held in storage.
            if (level,cap)!=(self.after_cup.level,self.after_cup.level+2):
                return None
        elif target.duplicate and (level!=s.level or s.cap_exact and cap!=s.cap):
            return None
        rank=card.np_level
        if target.requires_np(level) and rank is None:
            rank=self._detail_np(a,card,sid)
            if rank is None:
                return None
        if rank is not None and s.np_level is not None and rank!=s.np_level:
            return None
        return target

    def _unfinished(self,a,card):
        if not card.unfinished or card.cap is not None:
            return False
        for portrait in self.capped_previews:
            area=a[card.y-40:card.y+34,card.x-50:card.x+50]
            if area.shape==portrait.shape and v.score(area,portrait)[0]>.92:
                return False
        return True

    def can_feed_card(self,a,card):
        return self._unfinished(a,card) and self._feed_target(a,card) is not None

    def skip_capped_preview(self,a,card,preview):
        # A preview may disprove a list reading. It never proves eligibility
        # for a grail. Do not advance past a disabled recommendation or a dialog.
        def capped(frame):
            return (v.screen(frame)=='feed' and v.shows(frame,'again') and
                    (v.shows(frame,'ascend') or v.shows(frame,'toCup')) and
                    count_embers(frame)==0)
        require(not self.after_cup and capped(preview),"等级或自动配合状态不明，已停止")
        self.wait(.3)
        now=self.read()
        require(capped(now),"满级预览发生变化，未提交强化")
        require(self._unfinished(a,card) and len(self.capped_previews)<8,
                "反复出现满级预览，停止清仓")
        self.capped_previews.append(a[card.y-40:card.y+34,card.x-50:card.x+50].copy())
        self.log("跳过已确认满级的预览")
        return now

    def _audit_copies(self,records,count):
        """Inspect the final contiguous pass, never a cache of earlier scans."""
        from collections import Counter
        snapshot=self._snapshot()
        groups=copy_groups(snapshot)
        pool=[s for s in snapshot.servants if not s.storage]
        needed={groups[s.svt_id] for s in pool if s.svt_id in groups and s.rarity==5
                and s.can_grail and s.can_enhance and s.ascension==4
                and s.level<ruleset.ceiling(self.rules,s.np_level or 5)
                and sum(other.svt_id==s.svt_id for other in pool)>1}
        cells=[(frame,c) for frame,row,_ in records for c in row]
        identified={}
        def read(frame,card):
            key=id(frame),card
            if key not in identified:
                self.loop.cancel.check()
                sid=identify_card(self.root,frame,card.x,card.y)
                if sid and not match_card(self.root,frame,card.x,card.y,sid):
                    sid=None
                identified[key]=sid or capped_id(self.root,frame,card)
            return identified[key]
        for frame,card in cells:
            if card.cap is None and card.unfinished:
                group=groups.get(read(frame,card))
                if group:
                    needed.add(group)
        if count>len(pool) or count!=len(cells):
            return None
        grouped=count<len(pool)
        if not needed and not grouped:
            return 0
        observed={group:[] for group in needed}
        visible=Counter()
        for frame,card in cells:
            sid=read(frame,card)
            visible[sid]+=1
            group=groups.get(sid)
            if group in observed:
                observed[group].append((sid,card))
        # Only repetitions of a known ID may be grouped. Every active ID
        # must be present and every visible card identified, even when no
        # unfinished cards were detected. Zero verified copies is a success
        # for an all-capped pass, so use None for a failed roster check.
        if grouped:
            expected=Counter(s.svt_id for s in pool)
            if visible.keys()!=expected.keys() or not visible <= expected:
                return None
        verified=0
        for group,seen in observed.items():
            level=_copy_cap(group,seen)
            if level is None:
                continue
            self._copy_proofs[group.main.svt_id]=(group,level)
            verified+=sum(c.cap is None for _,c in seen)
        self._check_batch()
        if grouped:
            self._grouped_pass=(count,snapshot.servants)
        return verified

    def scan(self,a):
        page,card,high=self._scan_pass(a)
        if high is not _RESCAN_LEVELS:
            return page,card,high
        # The previous pass is evidence only that a second read is useful.
        # Drop its frames and all selection proofs before starting over.
        self._targets=self._selected=self._np_check=None
        self.allow(True)
        self._check_batch()
        if not self._within_budget("grails"):  # Also requires EXP budget.
            return page,None,None
        self.wait(.32)
        now=self.read()
        require(not np.shares_memory(page,now) and self.check_list(now)
                and v.thumb(now)==v.thumb(page) and v.find(now,'copyNP')==v.find(page,'copyNP')
                and same_grid(page,now,v.grid(page),full=False),
                "强化列表底部已变化，未复扫")
        return self._scan_pass(now,rescan=True)

    def _rescan_candidate(self):
        # Two capped copies can be ambiguous even with *no* unfinished
        # secondary copy. Do not classify a main-copy veto as an OCR miss.
        if not switches(self.history).get("grails"):
            return False
        snapshot=self._snapshot()  # Account/import errors must still stop the scan.
        try:
            own=self._verified_candidates(snapshot)
        except RuntimeError as exc:
            self.log(f"无法核实转临主本，未复扫（{exc}）")
            return False
        return any(sid not in self.finished for sid in own)

    def _scan_pass(self,a,*,rescan=False):
        # Every page must overlap the previous one. Reject skipped rows,
        # a stale screen, an incomplete middle row, or an uncertain bottom.
        self._copy_proofs={}
        self._grouped_pass=None
        self.verified_count=0
        self._grail_ready=None
        self._np_check=None
        a,remaining=self._list_inventory(a)
        if not remaining:
            return a,None,None
        # Continue on the current page if it still contains an unfinished unit.
        # A fresh pass from the top is mandatory before every grail.
        if not rescan and self.after_cup is None and v.thumb(a)[1]>263:
            for row in v.grid(a):
                for card in row:
                    if self.can_feed_card(a,card) and card.y<=850:
                        return a,card,None
        move=self.move
        if rescan:
            order=v.find(a,'copyNP')

            def move(frame,to,*,duration=.50):
                # Guard the return to the top, every drag retry and any
                # backtrack necessary to re-establish adjacent row overlap.
                self.allow(True)
                self._check_batch()
                require(v.find(frame,'copyNP')==order,"复扫时强化列表排序已变化")
                new,remaining=self._list_inventory(self.move(frame,to,duration=duration))
                require(remaining and v.find(new,'copyNP')==order,
                        "复扫时强化列表状态已变化")
                if to<v.thumb(frame)[0]:
                    require(v.thumb(new)[0]<v.thumb(frame)[0],"复扫时强化列表未向上滚动")
                return new

        a=self.top(a,move=move)
        previous=[]
        count=0
        records=[]
        declined={}
        def eligible(frame,card,index):
            # One entry per logical cell of this contiguous pass. Only skip
            # another long press on an already rejected cell. Never transfer
            # a positive NP match or use this cache to certify a duplicate.
            key=index,card.col
            old=declined.get(key)
            if (old and old[0]==card.unfinished and card.np_level is None
                    and match_card(self.root,frame,card.x,card.y,old[1])):
                return False
            if self.can_feed_card(frame,card):
                return True
            check=self._np_check
            if check and check[0] is frame and check[1]==card:
                declined[key]=(card.unfinished,check[3])
            return False

        # Change the sampling height, not the overlap or level thresholds.
        step=23 if rescan else 32
        default=(.50,0)
        initial=default
        partial_tail=None
        while True:
            self.loop.cancel.check()
            if rescan:
                self._check_batch()
                require(v.find(a,'copyNP')==order,"复扫时强化列表排序已变化")
            a,remaining=self._list_inventory(a)
            if not remaining:
                return a,None,None
            rows=v.grid(a)
            pos,_,edge=v.thumb(a)
            marks=[signature(a,r) for r in rows]
            if partial_tail is not None:
                last,cols=partial_tail
                require(edge>=853 and rows and len(rows[-1])==cols
                        and v.score(last,marks[-1])[0]>.81,
                        "未在列表底部复核末行，禁止转临")
                partial_tail=None
            elif (844<=edge<853 and len(rows)>1 and 0<len(rows[-1])<7
                  and rows[-1][0].y>812 and not v.find(a,'copyNP')):
                # A short last row may start peeking into view one drag
                # before the bottom. Count it only on the bottom page after
                # verifying both its signature and overlap with full rows.
                partial_tail=marks[-1],len(rows[-1])
                rows,marks=rows[:-1],marks[:-1]
            n=overlap(previous,marks)
            require(n>=0,"列表翻页不连续，禁止转临")
            for k,row in enumerate(rows[:n]):
                if 293<=row[0].y<=812:
                    index=len(records)-n+k
                    prior=records[index][1]
                    # A row signature ends before the seventh cell. Losing a
                    # trailing card or replacing a valid under-cap reading by
                    # a different pair must never pass as a complete scan.
                    require(len(prior)==len(row) and all(
                        old.col==new.col and
                        (old.np_level is None or new.np_level is None or old.np_level==new.np_level) and
                        ((old.cap,old.unfinished)==(None,None) or
                         (new.cap,new.unfinished)==(None,None) or
                         (old.cap,old.unfinished)==(new.cap,new.unfinished))
                        for old,new in zip(prior,row)), "重叠行的从者数量、等级或宝具不一致，禁止转临")
                    records[index]=(a,row,pos)
                    # A row near the previous page edge may only now have a
                    # complete portrait for the main-copy check.
                    for card in row:
                        if eligible(a,card,index):
                            return a,card,None
            for j,row in enumerate(rows[n:],start=n):
                records.append((a,row,pos))
                require(len(row)==7 or edge>=853 and j==len(rows)-1,"从者列表有遗漏")
                count+=len(row)
                for card in row:
                    if eligible(a,card,len(records)-1):
                        return a,card,None

            if edge>=853:
                self.log("已遍历强化列表",count=count)
                require(count>0 and not self.after_cup,"转临后未找到待升级的目标")
                high=[(frame,card,p) for frame,row,p in records for card in row
                      if self.grails and card.cap in GRAIL_LEVELS+(120,)]
                pending=[card for _,row,_ in records for card in row if card.cap is None]
                # grid() requires three matching level labels to establish
                # a row. A last row of one or two cards can be absent even
                # when all IDs are otherwise visible as duplicates. A lone
                # anchor can veto a grail but must never authorize a tap.
                if high and rows:
                    y=rows[-1][0].y-59+178+(113 if v.find(a,'copyNP') else 0)
                    if y+8<=a.shape[0] and any(v.find(a,'level',threshold=.54,
                            rect=(x,y-8,x+26,y+8)) for x in (105,272)):
                        reason="强化列表末行未完整识别，未进行圣杯转临"
                        self.log(reason)
                        require(self.used>0,reason)
                        return a,None,None
                verified=self._audit_copies(records,count) if high and not self.capped_previews else 0
                if verified is None:
                    reason="部分等级无法核对，强化列表与导入的从者名单不符，未进行圣杯转临"
                    self.log(reason)
                    require(self.used>0,reason)
                    return a,None,None
                if verified:
                    self.log(f"已核实并跳过 {verified} 个非主本",duplicates=verified)
                if self.capped_previews or verified!=len(pending):
                    unknown=sum(not c.unfinished for c in pending)
                    unverified=len(pending)-unknown-verified
                    retry=(not rescan and high and previous and 1<=unknown<=2 and unverified==0
                           and not self.capped_previews and not self._budget_stop
                           and self._rescan_candidate())
                    self._copy_proofs={}
                    self._grouped_pass=None
                    if retry:
                        self.log(f"有 {unknown} 个等级不明，调整滚动步长从头复扫一次",unknown=unknown)
                        return a,None,_RESCAN_LEVELS
                    action="未进行圣杯转临" if self.grails else "已跳过未核实的从者"
                    reason=(f"部分等级无法核对，{action}（等级不明 {unknown}，"
                            f"未确认主本 {unverified}，预览冲突 {len(self.capped_previews)}）")
                    self.log(reason,
                             unknown=unknown,unverified=unverified,previews=len(self.capped_previews))
                    require(self.used>0,reason)
                    return a,None,None
                if rescan:
                    self.allow(True)
                    self._check_batch()
                self.verified_count=count
                return a,None,high
            previous=marks
            # Reuse only the preceding verified move of this scan. A
            # shortened drag near the bottom needs its own verification.
            if pos+step+initial[1]>875:
                initial=default
            # Share two retries across all step reductions on the same page.
            # A short rescan may be below the device's drag threshold even
            # after the usual extension. Try 38 px on the final retry only.
            # Keep a different sampling height from the 40 px normal retry
            # and never extend a step reduced after a failed overlap check.
            extra=15 if rescan and step==23 else 8
            retries=iter((default if initial==(.26,0) else (.26,0),(.38,extra)))
            for _ in range(5):
                bar=v.thumb(a)
                to=min(875,pos+step)
                new=self._advance(a,to,retries,initial=initial,move=move)
                initial=default
                newpos,top,bottom=v.thumb(new)
                require(newpos>pos,"强化列表没有向下滚动")
                newmarks=[signature(new,r) for r in v.grid(new)]
                if overlap(previous,newmarks)>=0:
                    # The same thumb can alternate between adjacent pixel
                    # heights when the list stops between scan lines.
                    if (a.shape==new.shape and abs((bar[2]-bar[1])-(bottom-top))<=1
                            and to-bar[0]==step and to+self._last_drag[1]<=875):
                        initial=self._last_drag
                    a=new
                    break
                require(step>9,"无法验证相邻列表重叠")
                step=max(8,step//2)
                prior=a
                a=move(new,pos)
                if rescan:
                    require(v.thumb(a)==bar and same_grid(prior,a,rows),
                            "复扫回退后位置或内容已变化，禁止转临")
            else:
                raise RuntimeError("无法连续翻页")

    def target(self,high):
        self._grail_ready=None
        if not self.grails or not high: return None
        snapshot=self._snapshot()
        pool=[s.svt_id for s in snapshot.servants if not s.storage]
        # The game may group duplicate event units. A count outside this
        # interval means another account, a stale export, or a hidden filter.
        require(len(set(pool))<=self.verified_count<=len(pool),
                "从者总数与最近导入不符，请检查筛选并更新用户数据")
        if self._grouped_pass is not None or self.verified_count<len(pool):
            require(self._grouped_pass==(self.verified_count,snapshot.servants),
                    "未能核实合并显示的从者名单，禁止转临")
        own=self._verified_candidates(snapshot)
        # Old loops only tracked display names. A name is safe to use only
        # when it belongs to a single servant ID across the entire account.
        names={}
        for unit in snapshot.servants:
            names.setdefault(unit.name,set()).add(unit.svt_id)
        latest_ids=getattr(self.loop,"_care_latest_ids",{})
        latest_names=getattr(self.loop,"_care_latest",{})
        # An old import can lag the real cap. Recheck the live level before
        # comparing against the account's NP-specific ceiling.
        found={}
        for a,card,pos in high:
            self.loop.cancel.check()
            for sid,s in own.items():
                if sid in self.finished: continue
                if sid in self._copy_proofs and (card.cap!=self._copy_proofs[sid][1] or
                                                 card.np_level not in (None,s.np_level)):
                    continue
                if _matches(self.root,a,card,sid):
                    require(sid not in found, "同一目标在列表中重复，未喂杯")
                    require(card.cap>=s.cap and card.np_level in (None,s.np_level),
                            "实时等级或宝具与本地用户数据冲突")
                    bond=s.bond
                    if sid in latest_ids:
                        bond=latest_ids[sid]
                    elif len(names[s.name])==1:
                        bond=latest_names.get(s.name,bond)
                    require(type(bond) is int and bond in range(16),"无法核对候选羁绊")
                    found[sid]=Target(sid,card.cap,pos,s.name,s.np_level,bond)
                    break
        require(set(own)-self.finished==set(found),"五星目标不完整，请更新用户数据后再转临")
        self._grail_ready=choose(found.values(),self.rules)
        return self._grail_ready

    def select(self,a,card,*,resume_target=None):
        self.allow()
        self._selected=None
        self._stock_before=None
        require(card.y<=880 and v.screen(a)=='list', "从者卡片不完整")
        target=None
        if card.cap is None:
            require(self._unfinished(a,card),"无法确认待强化从者等级")
            target=self._feed_target(a,card)
            require(target is not None,"不是已核实的主本，禁止强化")
        require(resume_target is None or target==resume_target,"接续的主本已变化，未选择")
        now=self._unchanged_card(a,card)
        if target is not None:
            # Reuse the two existing observations. Never make a missing count
            # an authorization to choose, retry, or spend on a different card.
            stock=_ember_stock(a)
            if stock is not None and not np.shares_memory(a,now) and _ember_stock(now)==stock:
                self._stock_before=stock
            sid=target.servant.svt_id
            require(match_card(self.root,now,card.x,card.y,sid)
                    and self._main_copies(refresh=True).get(sid)==target,
                    "主本或用户数据发生变化，未进行强化")
        self._np_check=None
        self.tap(card.x,card.y-15)
        if resume_target is not None:
            preview=self.expect('feed','empty',delay=1.24)
            if v.screen(preview)=='empty':
                return preview  # Deselecting never authorizes feed().
        else:
            preview=self.expect('feed',delay=1.24)
        self._selected=target
        return preview

    def result(self,cup=False):
        # Advance a bright, stationary EXP prompt once. A loading frame or
        # a partial dialog never authorizes a tap, even after submission.
        def prompt(a):
            point=v.find(a,'tap',threshold=.93)
            if not point or any(v.find(a,k) for k in ('feedDlg','ok','grailDlg','grailOk',
                    'refundTitle','refundClose','feedTitle','grailTitle','go','stats','limit')):
                return None
            x,y,r,b=v.COORDS['tap']
            if (a[y:b,x:r].min(axis=2)>190).mean()>=.15:
                return point

        animation=False
        dismissed=False
        skipped=False
        previous=None
        # A slow loading screen can consume the first ten seconds. Recheck
        # visible prompts immediately, preserving the original timeout.
        now=self.loop.clock.now
        start=now()
        while now()-start<96*.55:
            self.wait(.16 if previous else .22 if now()-start<30 else .55)
            a=self.read()
            kind=v.screen(a)
            point=None
            if kind=='unknown':
                animation=True
            if cup:
                # Only the exact new cap proves the grail result. Neither
                # an ordinary EXP prompt nor a return to the menu suffices.
                if kind in ('unknown','result') and self.after_cup:
                    point=grail_vision.result_point(a,self.after_cup.level)
            elif kind=='ember_refund' and not dismissed:
                point=v.refund_close(a)
            elif kind=='result':
                point=v.result_tap(a)
            elif kind=='unknown' and self.used and not skipped and not dismissed and now()-start<30:
                point=prompt(a)
            elif animation and kind=='feed' and count_embers(a)==0:
                return a
            if not point or previous!=(kind,point):
                previous=(kind,point) if point else None
                continue
            previous=None
            self.tap(*point)
            if cup:
                # Only reachable after two confirmations of the exact new
                # cap. At 120 the game clears the selected servant itself.
                if self.after_cup.level!=118:
                    return self.expect("grail",delay=.28,tries=79)
                page=self.expect("grail","grail_empty",delay=.28,tries=79)
                if v.screen(page)=="grail_empty":
                    return self._empty_after_last_cup(page)
                return page
            if kind=='result':
                return self.expect("feed",delay=.25,tries=80)
            if kind=='ember_refund':
                dismissed=True
                self._refund_pending+=1
                self._refund_at=self.used
                self._ember_net=None
                self.log("已关闭溢出种火退回提示")
            else:
                skipped=True
        raise RuntimeError("已提交一次，未能验证强化结果。请检查游戏，不会再次提交")

    def _empty_after_last_cup(self,page):
        def close(frame):
            require(v.screen(frame)=="grail_empty"
                    and v.shows(frame,"grailTitle","grailEmpty","empty","close")
                    and not any(v.find(frame,k) for k in ("again","grailOk","grailDlg")),
                    "最终转临后的空槽或关闭按钮无法核实，未继续操作")
            return v.find(frame,"close")
        point=close(page)
        self.wait(.32)
        now=self.read()
        require(not np.shares_memory(page,now) and close(now)==point,
                "最终转临界面仍在切换，未继续操作")
        return now

    def _reconcile_refund(self,a,used,pending):
        """Check one final overflow against the *whole* visit to this servant.

        There may have been several submissions without returning to the EXP
        tab. Only the last one can explain a single final refund. Never change
        a charge or reissue an input when a quantity is missing or ambiguous.
        """
        before,self._stock_before=self._stock_before,None
        if (before is None or self._refund_pending!=pending+1 or self._refund_at!=self.used
                or not 1<self._last_batch<=self.used-used):
            return a
        after=_ember_stock(a)
        if after is None or any(b<c for b,c in zip(before,after)):
            return a
        net=sum(before)-sum(after)
        refunded=self.used-used-net
        if not 0<refunded<self._last_batch:
            return a
        self.wait(.24)
        self.allow()
        self._check_batch()
        now=self.read()
        require(v.screen(now)=="list" and not v.list_fading(now)
                and v.shows(now,"allClasses","filterOff","status"),
                "核对退回种火时强化列表已变化，已停止")
        if not np.shares_memory(a,now) and _ember_stock(now)==after:
            self._refund_pending-=1
            self._ember_refunded+=refunded
            if not self._refund_pending:
                self._ember_net=self.used-self._ember_refunded
            self.log("已核对本轮种火退回",batchSubmitted=self.used-used,
                     batchRefunded=refunded,batchNet=net)
        return now

    def _settled_feed(self,a):
        # A nearly black fade-in can already match the feed screen by
        # correlation. Only wait for both fixed headings to brighten. Never
        # retry a rejected material, a changed screen or a confirmation.
        for attempt in range(9):
            require(v.screen(a)=='feed',"强化预览已改变")
            if not v.feed_fading(a):
                return a
            require(attempt<8,"强化预览持续变暗，未提交强化")
            self.wait(.30)
            a=self.read()

    def _empty_after_feed(self, a, target):
        """The last batch can leave a temporary toast over the empty slots."""
        count=count_embers(a)
        if count>=0:
            return a if count==0 else None
        # A negative count is never permission to feed again. Wait only
        # for two *empty* previews on this very same servant, without taps.
        empty=0
        for _ in range(12):
            self.wait(.36)
            a=self.read()
            require(v.screen(a)=="feed" and not v.feed_fading(a),"强化后预览已改变")
            count=count_embers(a)
            require(count<=0,"强化后推荐素材变化，未追加消耗")
            empty=empty+1 if count==0 else 0
            if empty==2:
                self._verify_feed_target(a,target)
                return a
        raise RuntimeError("强化后无法核对剩余种火，未追加消耗")

    def _verify_feed_target(self,a,target):
        require(target is not None,"尚未从列表核实主本，禁止强化")
        require(match_portrait(self.root,a,target.servant.svt_id),
                "强化预览与主本不符，未消耗种火")

    def _within_budget(self,kind,count=1):
        """A confirmed sale also frees space, never credit for an enhancement."""
        try:
            check_enhancement_budget(self.history,kind,count)
        except DailyLimitReached as exc:
            freed=kind=="embers" and self.returned>0 and not self.cups and not self.capped_previews
            if self.after_cup or not (self.used or freed):
                raise
            self._budget_stop=True
            self.log(str(exc))
            return False
        return True

    def feed(self,a):
        target,self._selected=self._selected,None
        a=self._settled_feed(a)
        while True:
            self.allow()
            self._verify_feed_target(a,target)
            if v.shows(a,"ascend") or v.shows(a,"toCup"):
                return a
            n=count_embers(a)
            require(n>0 and v.preview_ready(a,batch=n),
                    "未读到纯种火推荐或无经验增长。需开启推荐选择的自动配合")
            self.wait(.26)
            again=self.read()
            require(v.screen(again)=='feed' and not v.feed_fading(again)
                    and count_embers(again)==n and v.preview_ready(again,batch=n)
                    and (n>4 or v.small_exp(a)==v.small_exp(again)),
                    "强化预览已改变")
            self._verify_feed_target(again,target)
            if not self._within_budget("embers",n):
                return again
            self.press(again,'go')
            dlg=self.expect("feed_confirm")
            for _ in range(2):
                require(v.screen(dlg)=='feed_confirm' and count_embers(dlg,confirm=True)==n,
                        "确认页种火数量或种类不符，未消耗")
                if _==0:
                    self.wait(.26)
                    dlg=self.read()
            self.allow()
            require(self._main_copies(refresh=True).get(target.servant.svt_id)==target,
                    "主本或用户数据发生变化，未消耗种火")
            check_task(self.loop, final=True)
            with spend(self.history,"embers",n) as charge:
                if self.history is not None:
                    # Reserving may wait for another process. Never reuse a
                    # frame captured before that wait as the final authority.
                    charge.verify()
                    dlg=self.read()
                    require(v.screen(dlg)=='feed_confirm' and count_embers(dlg,confirm=True)==n,
                            "预留额度后种火确认页已改变，未提交")
                    self.allow()
                    check_task(self.loop, final=True)
                self._check_batch()
                self.press(dlg,'ok')
                self.used+=n
                self._last_batch=n
                self._ember_net=None
                self.log("已提交强化",batch=n)
                a=self._settled_feed(self.result())
            self.after_cup=None
            finished=self._empty_after_feed(a,target)
            if finished is not None:
                return finished

    def _verified_candidates(self,snapshot):
        if self._copy_proofs:
            groups=copy_groups(snapshot)
            require(all(groups.get(sid)==proof[0] for sid,proof in self._copy_proofs.items()),
                    "主本或副本的导入记录已变化，未消耗圣杯")
        return candidates(snapshot,proofs=self._copy_proofs,rules=self.rules)

    def _grail_main(self,target):
        main=self._verified_candidates(self._snapshot()).get(target.sid)
        require(main and main.level<=target.level and main.np_level==target.np,
                "五星主本已改变或无法核对，未消耗圣杯")
        return main

    def grail(self,a,target):
        ceiling=ruleset.ceiling(self.rules,target.np)
        require(target.level in GRAIL_LEVELS and target.level<ceiling and target.sid not in self.finished,
                "超过该宝具等级的圣杯上限，未转临")
        require(self._grail_ready==target,"未能确认本次完整扫描的转临目标，未消耗圣杯")
        self._grail_ready=None
        main=self._grail_main(target)
        # Long scrollbar drags may undershoot by a full page on MuMu.
        # Re-read the thumb and adjust navigation only. Never retry a tap
        # or use the position from the scan as proof of identity.
        destination=target.scroll
        for attempt in range(4):
            a=self.move(a,destination)
            require(self.check_list(a),"转临前种火已用尽")
            matching=[c for r in v.grid(a) for c in r if c.cap==target.level and c.np_level in (None,target.np) and
                      _matches(self.root,a,c,target.sid)]
            if matching:
                break
            error=target.scroll-v.thumb(a)[0]
            if abs(error)<=2 or attempt==3:
                break
            self.allow(True)
            destination=target.scroll+(1 if error>0 else -1)*min(12,attempt*6)
            self.log("重新定位转临目标",attempt=attempt+1)
        require(len(matching)==1,"无法唯一复核五星目标")
        if (target.sid in self._copy_proofs or target.level>=100) and matching[0].np_level is None:
            require(self._detail_np(a,matching[0],target.sid)==target.np,
                    "无法复核五星主本的宝具等级，未消耗圣杯")
        if capped_id(self.root,a,matching[0])==target.sid:
            require(target.sid not in self._copy_proofs,"转临列表不能唯一核实重复主本，已停止")
            preview=direct_preview(self,a,matching[0],target)
        else:
            feed=self.select(a,matching[0])
            require(v.shows(feed,'toCup') and match_portrait(self.root,feed,target.sid),
                    "强化页未确认该五星可转临")
            self.press(feed,'toCup')
            preview=self.expect('grail',delay=1.3)
        previous=None
        for attempt in range(2):
            offer=grail_vision.read_offer(preview,target.level)
            require(offer is not None and match_portrait(self.root,preview,target.sid),
                    "无法核对五星主本、转临前后等级、圣杯、从者币或量子，未提交")
            require(offer.coins is None or match_coin(self.root,preview,target.sid),
                    "无法核对从者币与五星主本的身份，未提交")
            require(previous is None or previous==offer,"转临预览或持有量发生变化，未提交")
            previous=offer
            if attempt==0:
                self.wait(.25)
                preview=self.read()
        self.allow(True)
        check_enhancement_budget(self.history,"grails")
        self.press(preview,'go')
        confirm=self.expect('grail_confirm')
        require(grail_vision.confirmed(confirm,preview,offer),
                "转临确认页与预览的主本、圣杯、从者币或量子不符")
        self.wait(.25)
        confirm=self.read()
        require(grail_vision.confirmed(confirm,preview,offer),"圣杯确认页发生变化")
        self.allow(True)
        require(self._grail_main(target)==main,"五星主本数据已改变，未消耗圣杯")
        check_task(self.loop, final=True)
        with spend(self.history,"grails",1) as charge:
            if self.history is not None:
                charge.verify()
                confirm=self.read()
                require(grail_vision.confirmed(confirm,preview,offer),"预留额度后圣杯确认页已改变，未提交")
                self.allow(True)
                check_task(self.loop, final=True)
            self._check_batch()
            self.press(confirm,'grailOk')
            self.cups+=1
            self.after_cup=target
            if target.level+2==ceiling: self.finished.add(target.sid)
            self.log("确认五星转临",servant=target.name,level=offer.next_cap,
                     coins=offer.coins[0] if offer.coins else 0,qp=offer.qp[0])
            after=self.result(cup=True)
            empty=target.level==118 and v.screen(after)=="grail_empty"
            require(empty or v.screen(after)=='grail',"未返回圣杯界面")
        if empty:
            self.allow(True)
            self.press(after,"close")
            return self.open_list(self.expect("menu",delay=1.3))
        self.tap(112,53)
        return self.open_list(self.expect("menu",delay=1.3))

    def run(self, *, from_menu=False):
        if self.returned:
            require(from_menu is True and self.history is not None and self.rules["returnLowStars"] is True,
                    "无法核实变还后的强化入口")
            self.allow()
        if self._within_budget("embers"):
            self._run_list(self.enter(from_menu=True) if from_menu is True else self.enter())
        else:
            # The shop already returned to navigation. Do not tap the menu or
            # dismiss a new dialog on the strength of the earlier screen.
            frame=self.shot()
            require(self.loop.classifier.classify(frame)[0] in RETURN and v.shows(v.normal(frame),"menu"),
                    "变还后未能核实关卡菜单，已停止")
        if self.returned:
            self.allow()
            require(grail_rules(self.history)==self.rules,"变还或强化设置已变化，已停止")
            if not self.used:
                reason="种火额度不足" if self._budget_stop else "没有可消费的种火或符合条件的目标"
                self.log(f"已变还 {self.returned} 名从者并腾出空间，{reason}，已返回关卡导航")

    def resume_list(self):
        """Resume a stopped job only on a stable, fully verified enhancement list."""
        self.allow()
        return self._run_list(self._resume_page(self.read()),resuming=True)

    def _resume_page(self,first):
        require(self.check_list(first),"没有可消费的种火")
        self.wait(.35)
        now=self.read()
        require(self.check_list(now) and v.thumb(first)==v.thumb(now)
                and same_grid(first,now,v.grid(first),full=False)
                and v.score(first[230:853,96:1236],now[230:853,96:1236])[0]>.97,
                "强化列表尚未稳定，未接续")
        self._selected=self._np_check=None
        require(self._main_copies(refresh=True),"没有可区分的主本，未接续")
        return now

    def _resume_selection(self,a,card):
        # A list entered from "重新选择从者" may still have the main copy
        # selected. Tapping its "删除" tile clears the slot instead of opening
        # a preview. Only the first resumed selection may reopen the list.
        self.allow()
        require(self._unfinished(a,card),"接续时无法确认待强化从者等级")
        target=self._feed_target(a,card)
        require(target is not None,"接续时未核实主本，未选择")
        preview=self.select(a,card,resume_target=target)
        if v.screen(preview)=='feed':
            return a,card,preview

        def empty_slot(frame):
            require(v.screen(frame)=='empty' and not v.shows(frame,'again'),
                    "未确认强化从者槽为空，未重开列表")
            for key in ('feedTitle','empty'):
                x,y,r,b=v.COORDS[key]
                require(frame[y:b,x:r].mean()>=.90*v.REFS[key].mean(),
                        "强化空页仍在切换，未重开列表")
            return v.find(frame,'empty',threshold=.90)

        point=empty_slot(preview)
        require(self._main_copies(refresh=True).get(target.servant.svt_id)==target,
                "接续的主本已变化，未重开列表")
        self.wait(.35)
        now=self.read()
        require(point and point==empty_slot(now),"强化空位不稳定，未重开列表")
        self.allow()
        self.tap(*point)
        page=self._resume_page(self._wait_picker())
        self.allow()
        require(self._within_budget("embers"),"种火额度不足，未再次选择")
        page,current,_=self.scan(page)
        require(current is not None and current.unfinished==card.unfinished
                and current.np_level==card.np_level,"未再次核实原主本的等级和宝具，已停止")
        preview=self.select(page,current,resume_target=target)
        require(v.screen(preview)=='feed',"再次选择后未进入强化预览，已停止")
        return page,current,preview

    def _run_list(self,a,*,resuming=False):
        while True:
            self.allow()
            if not self._within_budget("embers"):
                return self.back(a)
            recover,resuming=resuming,False
            a,card,high=self.scan(a)
            if card is not None:
                if self.after_cup:
                    require(match_card(self.root,a,card.x,card.y,self.after_cup.sid),
                            "转临后的待强化目标与刚才不符")
                if recover and not self.after_cup and not self.used and not self.cups:
                    a,card,preview=self._resume_selection(a,card)
                else:
                    preview=self.select(a,card)
                used,pending=self.used,self._refund_pending
                after=self.feed(preview)
                if self.used==used and not self._budget_stop:
                    after=self.skip_capped_preview(a,card,after)
                self.press(after,'again')
                a=self._wait_picker()
                a=self._reconcile_refund(a,used,pending)
                if self._budget_stop:
                    return self.back(a)
                continue
            target=self.target(high)
            if target is None:
                # scan() certifies a complete list with verified_count. A
                # no-EXP result instead requires a readable inventory tab.
                if not self.used:
                    require(self.returned>0 and not self.after_cup and not self.cups
                            and not self.capped_previews and (self.verified_count>0 if high is not None
                                                             else self.check_list(a) is False),
                            "没有可消费的种火或符合条件的目标，已停止")
                return self.back(a)
            if not self._within_budget("grails"):
                return self.back(a)
            a=self.grail(a,target)


def make_room(loop,root:Path,grails:bool, *, from_menu=False,sold=0):
    try:
        require(type(sold) is int and 0<=sold<=1000 and (not sold or from_menu is True),
                "无法确认已变还的从者数量")
        room=Room(loop,Path(root),grails)
        room.returned=sold
        if from_menu is True:
            room.run(from_menu=True)
        else:
            room.run()
    except (OSError,ValueError,KeyError,TypeError,cv.error) as exc:
        raise RuntimeError(f"养成中止，数据或画面无法核对（{type(exc).__name__}）") from exc
