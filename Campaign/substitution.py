"""Rotate unused, low-rarity reserves after the native settlement and return.

Substitutions belong to the running rotation. Saved team files and their
stamps stay unchanged. Never continue a task just because a stop was logged.
"""
from pathlib import Path


def enabled(r, required=None):
    if not r.allow_edit or r.stopped or r.account!=r.app.accounts.active_id:
        return False
    if any(c.team.server!='CH' for c in r.candidates):
        return False
    try:
        from care.settings import _scope,post_rules,switches
        history=_scope(r.app)
        rules=post_rules(history,switches(history))
        active={key for key in ('nine','at15') if rules.get(key)=='replace'}
        return bool(active) if required is None else set(required)<=active
    except (OSError,ValueError,RuntimeError,AttributeError,KeyError,TypeError):
        return False


def _guard(r, required):
    if not enabled(r,required) or r.worker is not r.app._worker(r.id):
        raise ValueError('账号、设备或自动换人设置发生变化。')
    r.check_files()


def _draft(r,c):
    return r.reserve_data.get(c.file,c.data)


def _replace(r, flagged):
    from . import reserves
    from .rotation import _Draft
    from care.settings import _scope, bond_choices
    required=set(flagged.values())
    _guard(r,required)
    history=_scope(r.app)
    choices=bond_choices(history)
    exempt=choices[1]
    top=getattr(r,'known_top',set())
    root=Path(r.app.data_dir).absolute().parent
    updates={}
    drafts={}
    for c in r.candidates:
        current=_draft(r,c)
        # The same servant may occupy an exempt place in another candidate.
        # Keep that copy of the formation untouched, even for a low-star 15.
        positions=[i for i,name in enumerate(current['servants'],1)
                   if name in flagged and i!=c.team.support_place
                   and not (i in exempt and (flagged[name]=='at15' or name in top))]
        positions.extend(p for p in (5,6) if p!=c.team.support_place and
                         (len(current['servants'])<p or current['servants'][p-1] in (None,'')))
        if not positions:
            continue
        if any(i not in (5,6) for i in positions):
            raise ValueError(f'{c.team.name} 的固定战斗位置不能自动替换，请手动调整。')
        result=reserves.plan(r.app,root,c.file,current,positions,device=r.id,base_data=c.data,
                             allow_at15='at15' in required)
        data=_Draft(result['data'])
        if (len(result['swaps'])!=len(positions) or result['cost']>result['limit']
                or result['data'].get('ces')!=current.get('ces')
                or any(data['servants'][i-1] in flagged for i in positions)):
            raise ValueError('替补无法通过羁绊、费用或原礼装复核。')
        # Check the same native class, quest, action and support guards as
        # at initial launch before authorizing this particular in-memory edit.
        team=r.app._asked_team(c.file,data)
        if team.support!=c.team.support or team.plan!=c.team.plan or team.quest!=c.team.quest:
            raise ValueError('替补不能更改关卡、助战或战斗指令。')
        data.edit=True
        drafts[c.file]=data
        updates[c.file]=dict(file=c.file,team=team.name,changes=result['swaps'],
                             cost=result['cost'],limit=result['limit'])
    if not updates:
        raise ValueError('没有可核对的九绊后排。')
    _guard(r,required)
    if bond_choices(history)!=choices:
        raise ValueError('梦火名单或 15 绊豁免位置已更改，请重新核对。')
    r.reserve_data.update(drafts)
    r.reserve_updates.update(updates)


def route(team,pos,star,level,rules,*,exempt=(),target=0):
    """Shared preflight for presets and the rotation. Support is never ours."""
    if pos==team.support_place or level<9 or (star==5 and level<15) or (level==15 and pos in exempt):
        return None
    if rules.get('cap')=='lantern' and level<target and type(star) is int and star in range(6):
        return None
    if type(star) is not int or star not in range(1,6):
        raise ValueError(f'第 {pos} 位从者星级不明，请手动核对。')
    key='at15' if star==5 else 'nine'
    if key=='at15' and rules.get(key)=='allow':
        return None
    if rules.get(key)!='replace':
        raise ValueError(f'第 {pos} 位已达 {level} 绊，当前设置要求暂停。')
    if pos not in (5,6):
        raise ValueError(f'第 {pos} 位已达 {level} 绊，固定战斗位置不能自动替换。')
    from witchalice.files.team import passengers
    if pos not in passengers(team):
        raise ValueError(f'第 {pos} 位涉及战斗指令，不能自动替换。')
    return key


def before_first(r):
    """Check all candidates before starting, including teams without edit consent."""
    if any(c.team.server!='CH' for c in r.candidates):
        return
    from care.integration import _catalog
    from care.settings import _scope,post_rules,switches,bond_choices
    from care.lanterns import target
    from .rotation import invalid
    try:
        root=Path(r.app.data_dir).absolute().parent
        catalog=_catalog(root if (root/'assets/data/servant_info_CH.json').is_file()
                         else Path(__file__).resolve().parents[1])
        history=_scope(r.app)
        rules=post_rules(history,switches(history))
        lantern_rules,exempt=bond_choices(history)
        thresholds={}
        capped=history.known(catalog,thresholds=thresholds)
        flagged={}
        for c in r.candidates:
            team=c.team
            levels={}
            for v in r.app.known_bond(team):
                pos,name,level=v.get('place'),v.get('name'),v.get('level')
                if (type(pos) is int and 1<=pos<=len(team.servants) and pos!=team.support_place
                        and team.servants[pos-1]==name and type(level) is int and 9<=level<=15):
                    levels[pos]=max(levels.get(pos,0),level)
            for pos,name in enumerate(team.servants,1):
                if pos==team.support_place:
                    continue
                sid,star=catalog.get(name,(0,None))
                level=max(levels.get(pos,0),thresholds.get(int(sid),{}).get("level",0))
                if int(sid) in capped or name in getattr(r,'known_top',()):
                    level=15
                if level==15:
                    r.known_top.add(name)
                key=route(team,pos,star,level,rules,exempt=exempt,target=target(lantern_rules,int(sid),star))
                if key:
                    if not r.allow_edit:
                        raise ValueError(f'第 {pos} 位已达 {level} 绊，本次未授权修改编队。')
                    flagged[name]=key
        from .reserves import vacancies
        if flagged or any(vacancies(c.team) for c in r.candidates):
            _replace(r,flagged)
    except (OSError,ValueError,RuntimeError,TypeError,KeyError,AttributeError) as exc:
        invalid('羁绊预检未通过，已暂停。'+(str(exc) if isinstance(exc,ValueError) else '请核对账号和队伍。'))


def after_results(loop):
    """After a declined repeat or counted drops returning directly to the quest list."""
    from .rotation import current
    r=current(loop)
    if not r or not enabled(r) or r.pending_nine is not None:
        return False
    places=set(loop.bond_full)
    nine=set(getattr(loop, '_era_nine', ()))
    fifteen=set(getattr(loop, '_era_at15', ()))
    runs=loop.result.runs
    total=r.options['times']
    if (not places or places!=nine|fifteen or not places<={5,6}
            or not places.issubset(loop._own_places()) or loop.to_feed or loop.to_swap
            or loop.ended_early or runs<1 or (total and r.runs+runs>=total)
            or r.repeat_file is not None or r.options.get('leftoverAp')):
        return False
    names={loop._name(p):'nine' if p in nine else 'at15' for p in places}
    r.known_top.update(loop._name(p) for p in places
                       if loop._care_latest_ids.get(loop._care_ids.get(p))==15)
    if (nine & fifteen or not all(names) or len(names)!=len(places)
            or not enabled(r,names.values())):
        return False
    stable=0
    # Returning to the pillar map may include a 20+ second black transition.
    # Wait without touching the screen until two consecutive list readings.
    for _ in range(80):
        loop.cancel.check()
        if r.stopped or r.account!=r.app.accounts.active_id:
            return False
        frame=loop.device.screenshot()
        screen=loop.classifier.classify(frame)[0]
        if screen not in ('run.again','loading','unknown','quest.list','quest.map','home'):
            return False
        ready=(screen=='quest.list' and loop.templates.present(frame,'quest.last')
               and not loop.templates.present(frame,'connecting')
               and not loop.templates.present(frame,'dialog.mark'))
        stable=stable+1 if ready else 0
        if stable==2:
            loop.cancel.check()
            if not enabled(r,names.values()) or r.worker is not r.app._worker(r.id):
                return False
            r.pending_nine=(r.candidate.file,runs,names)
            loop.log('rotation.bondReplace',places=sorted(places),nine=sorted(nine),fifteen=sorted(fifteen))
            return True
        loop.clock.sleep(.5,loop.cancel)
    return False


def apply_pending(r,record):
    file,runs,names=r.pending_nine
    r.pending_nine=None
    try:
        if (r.candidate.file!=file or record.get('team')!=file or record['runs']!=runs
                or (r.options['times'] and r.runs>=r.options['times'])):
            raise ValueError('本段任务已结束或结算场次变化。')
        _replace(r,names)
    except (OSError,ValueError,RuntimeError,TypeError,KeyError) as exc:
        from .rotation import invalid
        invalid('九绊后排未能安全替换，已暂停。'+(str(exc) if isinstance(exc,ValueError) else ''))
    r.misses=0
    r.rewind=False
    r.phase='page'
    r.searched.clear()
    r.readouts.clear()
    r.last_sweep.clear()
    r.cycle+=1
