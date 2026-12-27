"""Keep the native continue button without borrowing the previous party's approval."""
from witchalice.flows.quest import TaskError


class ChangeParty(Exception):
    """A different core appeared on a direct-repeat support page. No row tapped."""


def reset_party(loop):
    loop.support_listed = loop.support_recheck = False
    loop.party_switched = loop.party_checked = loop.cards_read = False
    loop.party_retried = None
    loop._rotation_verified = False


class Repeat:
    """State belongs to one rotation, not the device, process or next task."""
    def __init__(self, rotation, loop):
        self.rotation = rotation
        self.loop = loop
        self.file = rotation.candidate.file
        self.leaving = False
        self.picked = False
        self.yes_at = None
        self.retries = 0
        self.native_leave = loop._leave
        self.native_point = loop._leave_point
        loop._leave_point = self.point
        loop._leave = self.leave

    def validate(self):
        r,q = self.rotation,self.loop
        q.cancel.check()
        if (r.app.accounts.active_id != r.account or r.candidate.file != self.file
                or r.stopped or r.app._worker(r.id) is not r.worker):
            raise TaskError('bond.care','账号、设备或队伍已变化，取消连续出击。')
        try:
            if hasattr(r,'check_files'):
                r.check_files()
            elif any(r.app.teams.read(c.file)!=c.data for c in r.candidates):
                raise ValueError('team')
        except Exception as exc:
            raise TaskError('party.stuck','轮换配置已更改，取消连续出击。') from exc
        q.cancel.check()

    def leave(self, button, screen_id, *args, **kwargs):
        r,q = self.rotation,self.loop
        if screen_id!='run.again' or button!='run.again.yes':
            result=self.native_leave(button,screen_id,*args,**kwargs)
            if screen_id=='run.again' and button=='run.again.no':
                r.repeat_file=None
                reset_party(q)
            return result

        # Only the native handler decides whether another run is due. It
        # checks remaining runs, bond, pending care, AP and optional items.
        self.validate()
        if (not q._rotation_verified and r.repeat_file!=self.file) or self.leaving:
            raise TaskError('party.stuck','未核实上一场编队，未点击连续出击。')
        if q.bond_full or q.to_feed or q.to_swap or q.ended_early:
            raise TaskError('bond.care','仍有羁绊或队伍操作，取消连续出击。')
        fresh=q.classifier.classify(q.device.screenshot())[0]
        pending = (r.repeat_file == self.file and self.yes_at is not None
                   and not q._rotation_verified and not self.picked)
        # The refill animation can fade to an unclassified black frame
        # before the game shows its loading indicator. Never tap that frame.
        if pending and fresh == 'unknown':
            for _ in range(20):
                q.clock.sleep(.25,q.cancel)
                self.validate()
                fresh=q.classifier.classify(q.device.screenshot())[0]
                if fresh != 'unknown':
                    break
            self.validate()
            q.log('rotation.continueTransition',screen=fresh)
            if fresh == 'run.again':
                return  # let the native handler read AP and guards again
        if pending and fresh in ('support.list','support.loading','loading'):
            # After refilling, the old settlement can flash underneath the
            # closing dialog. The earlier verified YES already took effect.
            self.validate()
            q.log('rotation.continuePending',screen=fresh)
            return
        if fresh!='run.again' or (self.picked and r.repeat_file is not None):
            raise TaskError('wait.timeout','结算画面已变化，取消本次点击。')
        if r.repeat_file==self.file and not q._rotation_verified and self.yes_at is not None:
            if q.clock.now()-self.yes_at<10:
                q.clock.sleep(.35,q.cancel)
                return
            if self.retries>=3:
                raise TaskError('wait.timeout','连续出击补点三次仍未离开结算画面，已停止。')
            self.retries+=1
            q.log('rotation.continueRetry',attempt=self.retries)
        else:
            self.retries=0
        q.cancel.check()
        result=self.native_leave(button,screen_id,*args,**kwargs)
        self.yes_at=q.clock.now()
        r.repeat_file=self.file
        self.picked=False
        q.reenter=False
        reset_party(q)
        q.log('rotation.continue', button=button)
        return result

    def point(self, point, screen_id, what, *args, **kwargs):
        r=self.rotation
        selected=(screen_id=='support.list' and what.startswith('the support '))
        if selected:
            self.validate()
            if r.repeat_file is not None and r.repeat_file!=self.file:
                raise ChangeParty()
        result=self.native_point(point,screen_id,what,*args,**kwargs)
        if selected:
            self.picked=True
        return result

    def matched(self):
        r,q=self.rotation,self.loop
        if r.repeat_file is None:
            return
        self.validate()
        if not self.picked or r.repeat_file!=self.file or q.search is not None:
            raise TaskError('party.stuck','连续出击未核实本队助战，已停止。')
        # A real party/party.edit page invalidates this one-time proof in
        # rotation_party.bind_party. A skipped page keeps the verified team.
        r.repeat_file=None
        q._rotation_verified=True
        self.picked=False

    def change_party(self):
        """Exit repeat before touching the other core. Keep the candidate."""
        self.validate()
        q,r=self.loop,self.rotation
        fresh=q.device.screenshot()
        if (self.leaving or not r.repeat_file or r.repeat_file==self.file
                or q.classifier.classify(fresh)[0]!='support.list'
                or q.templates.present(fresh,'dialog.mark')):
            raise TaskError('party.stuck','不能确认连战助战页，未点击其他队伍的助战。')
        self.leaving=True
        self.picked=False
        reset_party(q)
        q.search=None
        q.support_scroll=None
        q.reenter=False
        q.again=True
        r.rewind=False
        self.native_leave('nav.back','support.list')
        q.log('rotation.changeParty')
        return 'busy'

    def outside(self, found, screen):
        self.validate()
        q,r=self.loop,self.rotation
        if found in ('loading','support.loading','unknown'):
            return 'busy'
        if found!='quest.list' or not q.templates.present(screen,'quest.last'):
            raise TaskError('party.stuck','退出连战后未确认上次执行入口，未选择助战。')
        q.again=q.reenter=q.back_in=False
        result=q._last_quest(screen)
        self.leaving=False
        r.repeat_file=None
        return result
