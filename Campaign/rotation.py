"""Optional party rotation for one native worker. Ordinary queues keep their own policy."""
from __future__ import annotations

from dataclasses import dataclass, replace
from functools import wraps
import threading

from witchalice.flows.quest import REFRESH_WAIT, TaskError
from witchalice_app.api_error import ApiError
from witchalice_app.tasks_api import TasksApi
from .support_proof import requirements

NEXT = 'rotation.next'
BUSY = ('preparing', 'running', 'stopping')
FRUIT = ('gold', 'silver', 'blue', 'copper')
BOOL = ('teapot', 'stormpod', 'here', 'leftoverAp')
_lock = threading.RLock()


def invalid(reason):
    raise ApiError(400, 'error.task.team', reason)


def context(app, device):
    """Separate the persistent owner of a preset from a single import's consent."""
    from .recovery import _scope, _tag
    try:
        manager = app.accounts
        scope = _scope(app)
        key = scope[0].name
        row = manager.get(key)
        imported = (row.get('lastImport') or {}).get('at')
        user = row.get('userId')
        # An incomplete profile may have no numeric game id yet. Never share
        # its presets or preflight with the account imported into it later.
        owner = _tag(scope, 'rotation', [device, str(user) if user is not None else None])
        revision = _tag(scope, 'rotation-import', [owner, imported])
        if (not isinstance(device, str) or not device or manager is not app.accounts
                or manager.active_id != key or _scope(app) != scope):
            raise ValueError('account')
        return owner, scope[2], revision
    except (AttributeError, KeyError, TypeError, ValueError, OSError, RuntimeError):
        invalid('无法核对轮换账号及导入状态，请重新打开轮换。')


class _Draft(dict):
    """An in-process request. Never serialize the temporary edit flag into a team."""
    edit = False


@dataclass
class Candidate:
    file: str
    data: _Draft
    team: object
    one_turn: bool = False


def _own(team):
    def own(values):
        return tuple(x if i != team.support_place else None for i, x in enumerate(values, 1))
    return (team.support_place, own(team.servants), own(team.ces), own(team.grand_ces), team.master)


def plan(app, entries, *, single=False):
    from .campaign import _NAMES
    if single and (not isinstance(entries,list) or len(entries)!=1):
        invalid('单队自动编成仅接受一个已保存的队伍。')
    if not single and (not isinstance(entries, list) or not 2 <= len(entries) <= app.QUEUE_MAX):
        invalid(f'轮换需要 2 至 {app.QUEUE_MAX} 支队伍。')
    candidates = []
    files = set()
    quest = None
    for item in entries:
        if not isinstance(item, dict) or set(item) - {'team', 'times', 'apples', *BOOL}:
            invalid('轮换仅支持已保存的队伍。')
        file = item.get('team')
        if not isinstance(file, str) or file.casefold() in files or not app.teams.get(file):
            invalid('请选择不同的已保存队伍。')
        files.add(file.casefold())
        if any(type(item.get(k, False)) is not bool for k in BOOL):
            invalid('请检查轮换补给和出击开关。')
        apples = item.get('apples', [])
        if (not isinstance(apples, list) or any(a not in FRUIT for a in apples)
                or len(set(apples)) != len(apples)):
            invalid('仅支持不重复的苹果选项，不允许圣晶石。')
        try:
            data = _Draft(app.teams.read(file))
        except (OSError, ValueError, TypeError) as exc:
            raise ApiError(400, 'error.task.team', file) from exc
        from .safety import reviewed
        reviewed(app, file, data)
        names = data.get('servants')
        blank = (isinstance(names,list) and 4 <= len(names) <= 6 and all(names[:4])
                 and (len(names)<6 or not all(names)))
        if blank:
            # The native editor (and a dedicated party's class guard) needs
            # a complete lineup. Inspect the saved plan now. _replace will
            # run _asked_team against the complete draft before any launch.
            from .reserves import _static
            from witchalice.files.team import TeamError
            try:
                slots = {p for p in (5,6) if len(names)<p or names[p-1] in (None,'')}
                team = _static(data, slots)
            except (TeamError,ValueError,TypeError,KeyError,AttributeError,IndexError):
                invalid('只能补齐单波固定 1T 或 2T 队伍的非战斗后排。')
        else:
            team = app._asked_team(file, data)
        target = team.quest
        key = (team.server, target.war, target.id) if target and target.id else None
        if key is None or (quest is not None and quest != key):
            invalid('轮换队伍须指定同一区服和同一关卡。')
        quest = key
        s = team.support
        place = team.support_place
        if (not s or s.first or s.ce_only or not s.servant or not place or
                place > len(team.servants) or team.servants[place-1] != s.servant):
            invalid(f'{team.name} 请指定助战从者，并核对助战位置。')
        if single and (team.server!='CH' or place not in (1,2,3)):
            invalid('单队自动编成需要国服队伍，并在前排指定助战核心。')
        if not 4<=len(team.servants)<=6 or not all(team.servants[:4]):
            invalid(f'{team.name} 请填齐前四个战斗位置。')
        if blank and (not slots or len(team.servants)==6 and all(team.servants)):
            invalid(f'{team.name} 无法核对待补齐的后排空位。')
        if not blank and (len(team.servants)!=6 or not all(team.servants)):
            invalid(f'{team.name} 无法核对原始编队。')
        if team.swap_on or team.swap_auto:
            invalid(f'{team.name} 请先关闭动态替补，避免切队后编成变化。')
        try:
            proof = requirements(team)
        except ValueError as exc:
            invalid(str(exc))
        if 'supportProof' in data and (proof is None or team.extra['supportProof'] != data['supportProof']):
            invalid('助战星图要求与保存的队伍不一致，请重新核对。')
        candidates.append(Candidate(file, data, team, bool(proof and proof.turns == 1)))
    options = {k: entries[0].get(k, False) for k in BOOL}
    options.update(times=entries[0].get('times'), apples=list(entries[0].get('apples', [])))
    times = options['times']
    if type(times) is not int or not 0 <= times <= 999:
        invalid('总场数须为 0 至 999。')
    if times == 0 and options['leftoverAp']:
        invalid('不限次数时不能再选择清空剩余 AP。')
    # The UI and MCP send the same shared budget for every team. A second
    # team's stricter AP policy must never silently inherit the first one's.
    for item in entries[1:]:
        if (type(item.get('times')) is not int or item['times'] != times
                or item.get('apples', []) != options['apples']
                or any(item.get(k, False) != options[k] for k in BOOL)):
            invalid('各队的场次、补给或关卡入口设置不一致，请重新确认共享设置。')
    if any(c.team.name in _NAMES for c in candidates) and (
            options['teapot'] or options['stormpod'] or options['leftoverAp']
            or any(a != 'gold' for a in options['apples'])):
        invalid('剑美杜莎专队只支持金苹果，请关闭其他补给和清空剩余 AP。')
    for c in candidates:
        # Different numbered presets already have a native switch. Grand/pillar
        # fights share one party, so load the native editor for differing lineups.
        c.data.edit = single or len(c.team.servants)!=6 or not all(c.team.servants) or any(_own(c.team) != _own(other.team) and not (
            type(c.team.party) is int and type(other.team.party) is int and
            c.team.party != other.team.party) for other in candidates)
    # Stable within each group. Never infer a reliable 1T from a team name.
    candidates.sort(key=lambda c: not c.one_turn)
    return candidates, options


def _list(loop):
    loop.cancel.check()
    frame = loop.device.screenshot()
    if loop.classifier.classify(frame)[0] != 'support.list':
        raise TaskError('support.none', '助战页已变化，已停止轮换。')
    return frame


def _rewind(loop):
    """Do not reuse a bottom-of-list cursor for a different core."""
    scroller = loop._support_scroller()
    for _ in range(26):
        _list(loop)
        end, _ = scroller.move(-1)
        if end:
            loop.support_scroll = None
            return _list(loop)
    raise TaskError('wait.timeout', '无法确认助战列表顶部，已停止轮换。')


class Rotation:
    def __init__(self, app, device, entries, shutdown, *, single=False):
        self.app, self.id = app, device
        self.account = app.accounts.active_id
        self.manager = app.accounts
        self.binding = context(app, device)
        self.single = single
        self.candidates, self.options = plan(app, entries, single=single)
        if any(c.team.server != self.binding[1] for c in self.candidates):
            invalid('轮换队伍与当前账号区服不符。')
        self.worker = app._worker(device)
        self.device = getattr(self.worker, 'device', None)
        self.shutdown = shutdown
        self.index = self.runs = self.misses = 0
        self.restart_priority = False
        self.cycle = 1
        self.rewind = False
        self.stopped = False
        self.searched = []
        self.stamps = {}
        self.scan = 'hybrid'
        self.repeat_file = None
        self.pending_nine = None
        self.reserve_data = {}
        self.reserve_updates = {}
        self.allow_edit = False
        self.phase = 'page'
        self.readouts = {}
        self.last_sweep = {}
        self.swept = set()
        self.independent = False
        self.pending_index = None

    def authorize(self, args, bonds=None):
        # The order is authorized for this run only. Never transfer it to a
        # replacement file, another account, or a subsequently edited squad.
        self.scan = args.get('scan','hybrid')
        if self.scan not in ('page','full','hybrid'):
            invalid('未知的助战查找模式。')
        if type(args.get('allowEdit', False)) is not bool:
            invalid('无效的编队授权。')
        if any(c.data.edit or c.team.edit_party for c in self.candidates) and args.get('allowEdit') is not True:
            invalid('切换助战需要改写游戏编队，请先确认。')
        if (not self.account or args.get('expectedAccount') != self.account
                or args.get('expectedScope') != self.binding[2]):
            invalid('账号已变更，请重新确认轮换。')
        stamps = args.get('expectedStamps')
        if not isinstance(stamps, dict) or set(stamps) != {c.file for c in self.candidates}:
            invalid('请刷新并重新确认轮换名单。')
        self.stamps = dict(stamps)
        self.allow_edit = args.get('allowEdit') is True
        self.check_files()
        # Check every candidate before the first one can consume AP. Native
        # start_task checks the final in-memory draft again on each switch.
        from .safety import check_pillar_group
        check_pillar_group((candidate.team for candidate in self.candidates), app=self.app)
        known=bonds(self.app) if bonds and self.binding[1]=='CH' else None
        self.known_top=set()
        if (known and known.get('accountId')==self.account and known.get('server')=='CH'
                and isinstance(known.get('names'),(list,tuple))):
            self.known_top.update(known['names'])

    def check_context(self):
        if (self.stopped or self.app.accounts is not self.manager or self.manager.active_id != self.account
                or self.app.workers.get(self.id) is not self.worker
                or getattr(self.worker, 'device', None) is not self.device
                or context(self.app, self.id) != self.binding):
            invalid('账号、导入记录或设备发生变化，请重新确认轮换。')

    def guard(self):
        try:
            self.check_context()
        except ApiError as exc:
            raise TaskError('bond.care', '轮换授权已失效，请核对账号、导入记录和设备。') from exc

    def check_files(self):
        self.check_context()
        for c in self.candidates:
            try:
                stamp = self.stamps[c.file]
                if (type(stamp) in (int, float) and self.app.teams.stamp(c.file) == stamp
                        and self.app.teams.read(c.file) == c.data and self.app.teams.stamp(c.file) == stamp):
                    continue
            except (OSError, ValueError, KeyError):
                pass
            invalid(f'{c.team.name} 已变化，请重新核对助战与编队。')

    @property
    def candidate(self):
        return self.candidates[self.index]

    def status(self):
        task = (self.app.store.device(self.id) or {}).get('task') or {}
        now = task.get('runs', 0) if task.get('team') == self.candidate.file else 0
        return dict(active=True, single=self.single, index=self.index, total=len(self.candidates),
                    cycle=self.cycle, team=self.candidate.team.name, file=self.candidate.file,
                    runs=self.runs + (now or 0), times=self.options['times'], mode='support',scan=self.scan,
                    support=self.candidate.team.support.servant, searched=list(self.searched),
                    replacements=list(self.reserve_updates.values()),
                    phase='sweep' if self.scan=='full' else self.phase,
                    candidates=[dict(file=c.file,team=c.team.name,support=c.team.support.servant,
                                     lastPage=self.readouts.get(c.file),lastSweep=self.last_sweep.get(c.file))
                                for c in self.candidates])

    def launch(self, first=False):
        self.check_files()
        if self.app.accounts.active_id != self.account or self.app._worker(self.id) is not self.worker:
            invalid('账号或设备已变化，已停止轮换。')
        opts = self.options.copy()
        if opts['times']:
            opts['times'] = max(0, opts['times'] - self.runs)
            if not opts['times']:
                # The counted part ended. Spend only leftover AP, never another apple.
                opts.update(apples=[], leftoverAp=False)
        if first:
            from .substitution import before_first
            before_first(self)
        self.check_context()
        c = self.candidate
        if (len(c.team.servants)!=6 or not all(c.team.servants)) and c.file not in self.reserve_data:
            invalid('后排未通过自动编成复核，已停止出击。')
        self.app.start_task(self.id, c.file, **opts, shutdown=self.shutdown, data=self.reserve_data.get(c.file,c.data),
                            queued=not first, again=not first)

    def advance(self, record):
        self.check_context()
        if (type(record.get('runs')) is not int or record['runs'] < 0
                or (self.options['times'] and not self.options['leftoverAp']
                    and self.runs + record['runs'] >= self.options['times'])):
            invalid('结算已到达目标场次或记录无效，未启动下一支队伍。')
        self.runs += record['runs']
        if self.pending_nine:
            from .substitution import apply_pending
            apply_pending(self,record)
            self.reset_search()
            self.launch()
            return
        self.index = (0 if self.restart_priority else self.pending_index
                      if self.pending_index is not None else (self.index + 1) % len(self.candidates))
        self.pending_index = None
        self.restart_priority = False
        self.launch()

    def reset_search(self):
        self.misses = 0
        self.searched.clear()
        self.swept.clear()
        self.independent = False
        self.pending_index = None
        self.phase = 'page'

    def miss(self, loop, alternatives=None):
        """Only the exhausted native selector may hand a task to another team."""
        _list(loop)
        if loop.bond_full or loop.to_feed or loop.to_swap or loop.ended_early:
            raise TaskError('bond.care', '羁绊或队伍操作尚未完成，已停止轮换。')
        self.rewind = self.scan == 'full'
        if alternatives is not None and alternatives.hint is not None:
            # No tap, row or authorization is transferred. Start the other
            # file with its native visible-page selector. If the hint goes
            # stale, finish this cycle independently to prevent ping-pong.
            self.guard()
            self.check_files()
            self.reset_search()
            self.pending_index = alternatives.hint
            self.independent = True
            loop.cancel.check()
            return NEXT
        if self.scan == 'hybrid' and self.phase == 'sweep':
            visited = (self.index,) + (alternatives.scanned if alternatives else ())
            for i in visited:
                if i in self.swept:
                    continue
                self.swept.add(i)
                file = self.candidates[i].file
                self.searched.append(self.candidates[i].team.support.servant)
                if i != self.index and self.candidate.file in self.last_sweep:
                    details = dict(self.last_sweep[self.candidate.file], shared=True)
                    self.readouts[file] = self.last_sweep[file] = details
            total = len(self.candidates)
            self.misses = len(self.swept)
            self.pending_index = next((i for i in ((self.index+k) % total for k in range(1,total))
                                       if i not in self.swept),None)
        else:
            self.misses += 1
            self.searched.append(self.candidate.team.support.servant)
        if self.misses >= len(self.candidates):
            if self.scan == 'hybrid' and self.phase == 'page':
                self.phase='sweep'
                self.swept.clear()
                self.misses=0
                self.searched.clear()
                loop.cancel.check()
                return NEXT
            self.guard()
            while not loop._refresh():
                loop.clock.sleep(REFRESH_WAIT, loop.cancel)
                _list(loop)
                self.guard()
            loop.log('support.refresh', name=loop.support.name, refreshes=self.cycle)
            self.reset_search()
            self.cycle += 1
            self.rewind = False
        loop.cancel.check()
        return NEXT

    def bind(self, loop, root, *, medusa):
        from .rotation_party import bind_party
        if getattr(loop, '_era_requirements', None) != requirements(self.candidate.team):
            raise TaskError('support.none', '当前助战星图要求与轮换队伍不一致。')
        pick = loop.support
        if not pick or not pick.figures or pick.name == 'first':
            raise TaskError('support.none', '无法核对指定助战核心，已停止轮换。')
        loop.support = replace(pick, refresh=0, otherwise='stop')
        loop._rotation_formation = loop.formation or self.app._formation(loop.team)
        loop._rotation_verified = False
        bind_party(loop, root, medusa=medusa)
        from .repeat import ChangeParty, Repeat
        repeat = Repeat(self,loop)
        choose, handle = loop._choose_support, loop._handle
        if self.scan in ('page','hybrid'):
            from .support_speed import visible_page
            file = self.candidate.file
            def report(details):
                self.readouts[file] = dict(details,cycle=self.cycle,strict=medusa)
                if details.get('coverage') in ('continuous','uncertain','hit'):
                    self.last_sweep[file] = self.readouts[file]
            choose = visible_page(loop, report)
        if not self.options['times'] and self.options['apples']:
            # A non-empty apple order with times=0 is an explicit opt-in.
            loop._fruit = lambda: tuple(self.options['apples'])

        def search(screen):
            # A slower fallback that completed a run must not permanently
            # displace the verified 1T teams. Pass control before any tap.
            # Repeat.point will exit direct-repeat if a different core wins.
            if (self.candidates[0].one_turn and not self.candidate.one_turn
                    and loop.result.runs > 0 and not self.misses and loop.search is None
                    and not (loop.bond_full or loop.to_feed or loop.to_swap or loop.ended_early)):
                self.guard()
                _list(loop)
                self.restart_priority = True
                return NEXT
            if self.rewind:
                if loop.support.cls:
                    loop._class_tab(screen, loop.support.cls)
                screen = _rewind(loop)
                self.rewind = False
            try:
                if self.scan == 'hybrid' and self.phase == 'sweep':
                    from .coverage import Sweep
                    from .shared_sweep import Alternatives
                    sweep = Sweep(loop,self,report)
                    alternatives = Alternatives(self)
                    if alternatives.options:
                        sweep.alternatives = alternatives
                    hit,result=sweep.run(screen)
                    if not hit:
                        return self.miss(loop, sweep.alternatives)
                else:
                    result = choose(screen)
            except ChangeParty:
                return repeat.change_party()
            except TaskError as exc:
                # No campaign validation, network, or party error is a miss.
                if (exc.code != 'support.none' or loop.search is not None or
                        exc.detail != f'{loop.support.name} not found after 0 refreshes'):
                    raise
                return self.miss(loop)
            if result is None:
                repeat.matched()
                self.reset_search()
            return result

        def guarded(found, screen, first, scrolled):
            loop.cancel.check()
            self.guard()
            if repeat.leaving:
                return repeat.outside(found,screen)
            if found in ('battle.command', 'battle.cards') and not loop._rotation_verified:
                raise TaskError('battle.timeout', '未经过本队编成确认，已停止操作。')
            if found == 'party' and not loop.support_listed:
                loop._leave('nav.back', found)
                return None
            return handle(found, screen, first, scrolled)

        loop._choose_support, loop._handle = search, guarded


def current(loop):
    worker = getattr(getattr(loop, 'log', None), '__self__', None)
    rotation = getattr(worker, '_era_rotation', None)
    if rotation and (worker._task_state.get('team') != rotation.candidate.file or
                     rotation.candidate.team.name != loop.team.name):
        raise TaskError('support.none', '当前队伍与轮换任务不一致。')
    return rotation


def _session(app, device):
    return getattr(app.workers.get(device), '_era_rotation', None)


def dispatch(app, name, args, *, bonds=None):
    if not isinstance(args, dict) or not isinstance(args.get('id'), str):
        raise ApiError(400, 'error.api.args')
    device = args['id']
    with _lock:
        rotation = _session(app, device)
        state = app._known(device)
        task = state.get('task') or {}
        if name == 'era.rotation.status':
            if rotation and (task.get('status') in BUSY or task.get('ended') == NEXT):
                if 'includeVector' not in args:
                    return rotation.status()
                if (set(args) != {'id', 'includeVector', 'expectedAccount', 'expectedScope'}
                        or args['includeVector'] is not True
                        or args['expectedAccount'] != rotation.account
                        or args['expectedScope'] != rotation.binding[2]):
                    raise ApiError(400, 'error.api.args')
                rotation.check_context()
                status = rotation.status()
                record = getattr(rotation, '_era_record', None)
                vector = getattr(record, 'last_vector', None)
                if (vector is not None and record is getattr(rotation.worker, '_era_record', None)
                        and record.worker is rotation.worker and record.current()
                        and vector[0] == status['runs'] == record.row['runs']
                        and task.get('team') == rotation.candidate.file):
                    status['lastRunVector'] = list(vector)
                rotation.check_context()
                return status
            return {'active': False}
        if name == 'era.rotation.context':
            if set(args) != {'id','expectedAccount'} or args['expectedAccount'] != app.accounts.active_id:
                invalid('账号已变更，请重新确认轮换。')
            return dict(scope=context(app, device)[2])
        if (name != 'era.rotation.start' or set(args) - {'id', 'entries', 'shutdown', 'expectedAccount', 'expectedScope', 'expectedStamps', 'allowEdit', 'scan', 'single'}
                or type(args.get('single',False)) is not bool
                or type(args.get('shutdown', False)) is not bool):
            raise ApiError(400, 'error.api.args')
        app._idle(state)
        if device in app._queues or rotation:
            raise ApiError(409, 'error.task.running', device)
        rotation = Rotation(app, device, args.get('entries'), args.get('shutdown', False),
                            single=args.get('single',False))
        rotation.authorize(args, bonds)
        rotation.worker._era_rotation = rotation
        try:
            rotation.launch(first=True)
        except Exception:
            rotation.worker._era_rotation = None
            raise
        return rotation.status()


def install():
    if getattr(TasksApi, '_era_rotation_installed', False):
        return
    asked, finished, ended = TasksApi._asked_team, TasksApi._finished, TasksApi._task_ended
    stop, failed, end_queue = TasksApi.stop_task, TasksApi._queue_failed, TasksApi._queue_end

    @wraps(asked)
    def asked_team(app, file, data=None):
        team = asked(app, file, data)
        return replace(team, edit_party=True) if isinstance(data, _Draft) and data.edit else team

    @wraps(finished)
    def on_finished(app, record, recorder):
        if record.get('ended') == NEXT and _session(app, record['device']):
            # Do not schedule shutdown, save a failure video or add an empty
            # history record while another candidate will run on this device.
            if not any(record.get(k) for k in ('runs', 'apples', 'lanterns')):
                return None
            return finished(app, dict(record, shutdown=False), recorder)
        return finished(app, record, recorder)

    @wraps(ended)
    def on_ended(app, record):
        device = record['device']
        with _lock:
            rotation = _session(app, device)
            if rotation is None:
                return ended(app, record)
            if (record.get('ended') != NEXT or record.get('status') != 'done'
                    or record.get('team') != rotation.candidate.file):
                rotation.worker._era_rotation = None
                return ended(app, record)
            task = app.store.device(device).get('task') or {}
            if rotation.stopped:
                rotation.worker._era_rotation = None
                app.store.update_device(device, task=dict(task, status='stopped', ended='stopped'))
                return
            try:
                rotation.advance(record)
            except Exception as exc:
                rotation.worker._era_rotation = None
                detail = getattr(exc, 'detail', None) or '下一支队伍未能启动，已停止轮换。'
                error = dict(key=getattr(exc, 'key', 'error.task.team'), detail=detail)
                app.store.update_device(device, task=dict(task, status='failed', ended='prepare', error=error))

    @wraps(stop)
    def stop_task(app, id):
        with _lock:
            rotation = _session(app, id)
            if rotation:
                rotation.stopped = True
            return stop(app, id)

    def clean_prepare(original):
        @wraps(original)
        def clean(app, id):
            with _lock:
                rotation = _session(app, id)
                if rotation:
                    rotation.worker._era_rotation = None
            return original(app, id)
        return clean

    TasksApi._asked_team = asked_team
    TasksApi._finished = on_finished
    TasksApi._task_ended = on_ended
    TasksApi.stop_task = stop_task
    TasksApi._queue_failed = clean_prepare(failed)
    TasksApi._queue_end = clean_prepare(end_queue)
    TasksApi._era_rotation_installed = True
