// 出击, the home page, in the new look (styles/kit.css, styles/home.css): a tool
// bar (the team, saving it, the servant list, Chaldea), the 编队 as six cards
// edited in place (click to change, ⋯ for support, CE, portrait and removal,
// drag to swap), 御主 with AP, the quest and
// the 战斗 plan in a line each. The 编队 and 运行日志 share a panel above
// the persistent dock for run settings, progress and stopping the task.
// Every edit is saved to the team file, but for 次数 and 回复 AP: those are the page's
// own (core/sortie.js), kept until the program restarts.  The task itself runs in the program.
//
// The old program's battle types; only the first runs here so far, the others
// need screens of their own (爬塔, 幕间物语, 自由本, 主线) that aren't recognised yet.
// 刷本类型 (continuous, towerPlan, towerAuto, interlude, free, mainLike, mainOoku: run.type.*) is left out
// of the page while 连续出击 is the only one there is; its texts stay in ui/i18n.
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { run, store, t, toast } from '../core/app.js';
import { chooseTeam, chosenTeam, currentDevice } from '../core/current.js';
import { editRotation, followRuns, queue, queueArgs, queueRotation, queueScope, rotationArgs, rotationScan, sortieArgs } from '../core/sortie.js';
import { createTeam, deleteTeam, deleteTeamFile, editTeam, showTeam, teamFileOf, teamState, unsavedTeam } from '../core/teamfile.js';
import { RotationButton, RotationDialog, usePresets } from '../components/sortie/rotation.js';
import { recoveryPending } from '../components/recovery.js';
import { useSummary } from './era.js';
import { TeamNameDialog, TeamSaveState } from '../components/teamstate.js';
import { GRAND_PARTY, maxGrand, maxOwnGrand, blankTeam, grandCount, isGrandPlace, placeCe, withServant } from '../core/team.js';
import { isPillarQuest } from '../core/sim/pillar.js';
import { Modal, askConfirm } from '../components/modal.js';
import { battleAdvice } from '../core/battle-advice.js';
import { PartyTrial } from '../components/sortie/trial.js';
import { DeleteTeamDialog, TeamPicker } from '../components/teampicker.js';
import { OldTeamsDialog } from '../components/oldteams.js';
import { QuestDialog } from '../components/quest.js';
import { CeDialog, SupportPanel, picturesFor } from '../components/support.js';
import { placeArt, servantOf } from '../core/resources.js';
import { busy, trim, sixOf, viewOf, supportMissing, canManageBench, rotationEdit, rotationIssue } from '../components/sortie/view.js';
import { RunLog, failureKey, FailureDialog } from '../components/sortie/log.js';
import { SupportLine, CostPill, Squad, supportUnit, supportAscension, useAscensions } from '../components/sortie/squad.js';
import { MasterPanel, TaskCard } from '../components/sortie/panels.js';
import { Dock } from '../components/sortie/dock.js';
import { BondDialog } from '../components/sortie/bond.js';
import { ServantDialog, ArtDialog, MasterDialog, ConfirmDialog, QueueConfirm, CostDialog } from '../components/sortie/dialogs.js';
import { ChaldeaDialog, ServantsDialog } from '../components/sortie/chaldea.js';

// Probe a running task once on entry (including after a reload). Only an active rotation needs
// polling. Never let a late response update a different device or a subsequently started task.
function useRotation(device) {
  const [live, setLive] = useState(null);
  const id = device?.id;
  const task = device?.task;
  const check = !device?.queue && (busy(task) || task?.ended === 'rotation.next');
  useEffect(() => {
    if (!check) { setLive(null); return; }
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    const poll = async () => {
      try {
        const status = await call('era.rotation.status', { id }, { signal, timeout: 4000 });
        if (signal.aborted) return;
        setLive(status.active ? { ...status, id, started: task.started } : null);
        if (!status.active) return;
      } catch (err) {
        if (signal.aborted || (err.status >= 400 && err.status < 500)) return;
      }
      timer = setTimeout(poll, 1500);
    };
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [id, check, task?.started]);
  return check && live?.id === id && live?.started === task.started ? live : null;
}

// ------------------------------------------------------------- the page
export function RunPage() {
  return html`<${ScopedRunPage} key=${queueScope() ?? store.state.value.accounts?.activeId ?? ''}/>`;
}

function ScopedRunPage() {
  const device = currentDevice.value;
  const teams = (store.state.value.teams ?? []).filter((x) => !x.error);
  const task = device?.task;
  const rotation = useRotation(device);
  const rotationHead = queueRotation.value && queue.value[0];
  const running = busy(task) || Boolean(rotation);
  const policy = useSummary();
  const presets = usePresets(device,teams,running,policy);
  // 次数 counts down as runs finish: a task stopped part way leaves what is left of its count
  // (a queue's teams run their own counts: 次数 is left as it is)
  useEffect(() => { if (!device?.queue && !rotationHead && !rotation && task?.ended !== 'rotation.next') followRuns(task); },
    [task?.started, task?.times, task?.runs, task?.status]);
  const opened = teamState.value;
  // the chosen team (followed through a rename; one just made shows before the list has it)
  const file = running ? rotation?.file ?? task.team : teamFileOf(teams, chosenTeam.value);
  const summary = teams.find((x) => x.file === file) ?? (file && opened.file === file && opened.data ? { file, name: opened.data.name } : null)
    ?? teams[0] ?? null;
  const dialogKey = useRef(null);
  dialogKey.current = presets.key;
  const [cost, setCost] = useState(null);            // the party's COST (teams.cost), against the limit in 设置
  const [failure, setFailure] = useState(null);      // the failed task shown in FailureDialog
  const seenFailure = useRef(failureKey(device?.task));     // one failed before the page opened isn't shown
  useEffect(() => {
    const key = failureKey(device?.task);
    if (key && key !== seenFailure.current) {
      seenFailure.current = key;
      setFailure(device.task);
    }
  }, [failureKey(device?.task)]);
  const [dialog, setDialog] = useState(null);
  const checking = useRef(false);
  useEffect(() => {
    if ((dialog?.scope && dialog.scope!==presets.key) ||
        (running && ['rotation','queue','confirm'].includes(dialog?.kind))) setDialog(null);
  },[running,presets.key,dialog]);
  const [showLog, setShowLog] = useState(false);
  const [shutdown, setShutdown] = useState(false);
  // the team file's own JSON, shared with 战斗 and saved after each change (core/teamfile.js)
  useEffect(() => { showTeam(summary?.file ?? null); }, [summary?.file]);
  const own = summary && opened.file === summary.file ? opened.data : null;
  const costLimit = store.state.value.settings?.costLimit ?? null;
  useEffect(() => {
    if (!summary) return;
    call('teams.cost', { file: summary.file, id: device?.id ?? null }).then(setCost).catch(() => setCost(null));
  }, [summary?.file, summary?.stamp, costLimit, device?.ap?.level, device?.ap?.max]);
  const team = viewOf(summary, own);
  const choicesOf = useAscensions(team);              // the support modal's ascensions (cached with the cards')
  const locked = running || !own;
  // 导入 Chaldea: replace the 编队, support CEs, mystic code, plan and quest (when the
  // share names one this knows); keep the rest.  The support servant is the servant in the support's place (found by
  // a saved picture of that name, else by Atlas Academy's pictures).
  const applyChaldea = ({ team: parts, preview }) => edit((x) => {
    x.servants = trim(parts.servants);
    x.supportPlace = parts.supportPlace ?? undefined;
    x.art = undefined;
    const supportName = parts.supportPlace ? parts.servants[parts.supportPlace - 1] : null;
    x.support = supportName ? withServant(parts.support, supportName) : parts.support;
    if (parts.master) x.master = { equip: parts.master.equip, look: x.master?.look ?? 0 };
    if (parts.plan) x.plan = parts.plan;
    if (parts.quest) x.quest = parts.quest;       // 关卡, and the 战斗 page's enemies
    // the servants' own CEs, and each place's levels / NP / Fou / skills / appends / 满破 / ascension
    // as 战斗模拟 keeps them; the old ones were for the 编队 this replaces
    x.ces = trim(parts.ces ?? []);
    const units = trim((parts.units ?? []).map((u) => (u && Object.keys(u).length ? u : null)));
    const sim = { ...(x.sim ?? {}) };
    if (units) sim.units = units; else delete sim.units;
    // the share's CEs by their Atlas ids, for 战斗模拟 (a name two CEs share, another server's CE)
    if (parts.ceIds && Object.keys(parts.ceIds).length) sim.ceIds = parts.ceIds; else delete sim.ceIds;
    // the choices the share made as its skills asked (a skill's option, an NP colour), for 战斗模拟
    if (parts.choices) sim.choices = parts.choices; else delete sim.choices;
    // the damage roll the share was played at (伤害随机数: Laplace's 0.9), which its clears are judged at
    if (typeof parts.roll === 'number') sim.roll = parts.roll;
    x.sim = Object.keys(sim).length ? sim : undefined;
  });
  const edit = (fn) => {
    if (locked) return;
    editTeam(fn);
  };
  const settings = store.state.value.settings;
  // 不前往关卡: the team's quest left out, the task starts where the game is.  The program keeps it: the window's
  // own storage is lost each start
  const here = rotationHead ? Boolean(rotationArgs()[0]?.here) : settings.startHere === true;
  const setHere = (v) => rotationHead ? editRotation('here', v) : run(call('settings.update', { startHere: v }));
  const start = (opts) => {
    if (opts.queue) {
      // Both modes use saved teams. Freeze the entries shown in the confirmation until it closes.
      const list = queue.peek();
      const entries = opts.rotate ? rotationArgs(list) : queueArgs(list);
      const catalog = presets.catalog;
      const expectedAccount = store.state.peek().accounts?.activeId;
      const stamps = Object.fromEntries(list.map(e=>[e.team,catalog?.[e.team]?.stamp]));
      const scan = rotationScan.peek();
      const needsEdit = opts.rotate && rotationEdit(list,catalog);
      const go = (allowEdit=false) => {
        setDialog(null);
        const state = store.state.peek(), selected = currentDevice.peek();
        if (selected?.id!==device.id || selected.status!=='connected' || busy(selected.task)
            || state.accounts?.activeId!==expectedAccount || list!==queue.peek() || opts.rotate!==queueRotation.peek()
            || (opts.rotate && (!catalog || unsavedTeam() || (needsEdit && !allowEdit) || scan!==rotationScan.peek()
              || JSON.stringify(entries)!==JSON.stringify(rotationArgs())
              || rotationIssue(list,new Map(state.teams.filter(t=>!t.error).map(t=>[t.file,t])),entries[0],catalog)))) {
          toast('设备、队伍或授权已变化，请重新核对轮换。');
          return;
        }
        const auth = opts.rotate ? {allowEdit:allowEdit===true,expectedAccount,expectedScope:presets.scope,expectedStamps:stamps,scan} : {};
        run(call(opts.rotate ? 'era.rotation.start' : 'task.startQueue', { id: device.id, entries, shutdown: opts.shutdown,...auth }),
          { server: team?.server ?? 'CH' });
      };
      const quartz = entries.some((e) => e.apples.includes('quartz'));
      if (opts.rotate || settings.confirmStart !== false || quartz) setDialog({ kind: 'queue', go, quartz, list,
        needsEdit, shutdown:opts.shutdown, scan, scope:opts.rotate ? presets.key : null,
        budget: opts.rotate ? entries[0] : null, asked: settings.confirmStart !== false });
      else go();
      return;
    }
    if (checking.current) return;
    const recovering = recoveryPending(device.id, team.file);
    const expectedData = teamState.peek().data;
    const expectedBudget = JSON.stringify(sortieArgs());
    // the task runs the team as this page shows it, saved or not (data: its JSON); only 保存 writes the file
    const expectedAccount = store.state.peek().accounts?.activeId;
    const stamp = summary?.stamp;
    const manageBench = !recovering && policy?.careReady && expectedAccount && policy.careAccount===expectedAccount
      && Number.isFinite(stamp) && canManageBench(team) && !unsavedTeam() && expectedData
      && (policy.post?.nine==='replace' || policy.post?.at15==='replace' || !team.servants[4] || !team.servants[5]);
    const launch = (allowEdit=false) => {
      if (allowEdit === true) {
        // A saved squad, import and device are bound to this confirmation only.
        const unchanged = () => {
          const state=store.state.peek(), dev=currentDevice.peek(), shown=teamState.peek();
          return manageBench && state.accounts?.activeId===expectedAccount && dev?.id===device.id
            && dev.status==='connected' && !busy(dev.task) && !queue.peek().length && !unsavedTeam()
            && shown.file===team.file && shown.data===expectedData && JSON.stringify(sortieArgs())===expectedBudget
            && state.teams.some(t=>!t.error && t.file===team.file && t.stamp===stamp) && presets.key===dialogKey.current;
        };
        return run((async()=>{
          if (!unchanged()) return toast('队伍、设备或补给已变化，请重新确认。');
          const {scope}=await call('era.rotation.context',{id:device.id,expectedAccount});
          if (!scope || !unchanged()) return toast('账号或队伍已变化，请重新确认。');
          return call('era.rotation.start',{id:device.id,single:true,allowEdit:true,expectedAccount,expectedScope:scope,
            expectedStamps:{[team.file]:stamp},scan:'hybrid',shutdown:!!opts.shutdown,
            entries:[{team:team.file,...sortieArgs(),here:!!opts.here}]});
        })(), {server:team.server});
      }
      const shown = teamState.peek();
      if (recovering && (!recoveryPending(device.id, team.file) || queue.peek().length ||
          currentDevice.peek()?.status !== 'connected' || busy(currentDevice.peek()?.task) ||
          shown.file !== team.file || shown.data !== expectedData || expectedBudget !== JSON.stringify(sortieArgs()))) {
        toast('任务、队伍或补给已变化，请重新确认。');
        return;
      }
      const data = shown.file === team.file && shown.data ? shown.data : undefined;
      return run(call('task.start', { id: device.id, team: team.file, data, ...sortieArgs(), shutdown: opts.shutdown, here: Boolean(opts.here) }),
          { server: team.server ?? 'CH' });       // the server: for 下载关卡数据 in the banner
    };
    const go = (allowEdit=false) => {
      setDialog(null);
      if (checking.current) return;
      checking.current=true;
      run((async()=>{
        const current=()=>{
          const dev=currentDevice.peek(), shown=teamState.peek();
          return store.state.peek().accounts?.activeId===expectedAccount && dev?.id===device.id
            && dev.status==='connected' && !busy(dev.task) && !queue.peek().length
            && shown.file===team.file && shown.data===expectedData && expectedBudget===JSON.stringify(sortieArgs());
        };
        if (!current()) return toast('队伍、设备或补给已变化，请重新确认。');
        const request={id:device.id,team:team.file,data:expectedData,...sortieArgs(),shutdown:opts.shutdown,here:Boolean(opts.here)};
        const {warnings}=await call('era.sortie.check',request);
        if (!current()) return toast('出击设置已变化，请重新确认。');
        const notes=new Set([...warnings,...battleAdvice(team.file,expectedData,expectedAccount)]);
        if (cost?.limit && cost.total>cost.limit) notes.add('队伍 COST '+cost.total+' 超出上限 '+cost.limit+'，可能无法完成编队。');
        if (supportMissing(team)) notes.add('未指定助战从者，实际人选将取决于当前助战设置。');
        if (!notes.size) return launch(allowEdit);
        if (warnings.length && allowEdit) notes.add('这次按单队尝试，不自动改写后排。');
        const proceed=await askConfirm({
          title:'部分条件未满足，仍要出击吗？',width:535,
          text:html`<strong>${team.name}</strong>${[...notes].map(note=>html`<span style="display:block;margin-top:8px;overflow-wrap:anywhere">· ${note}</span>`)}`,
          note:(request.times?request.times+' 场':'刷到体力用完')+' · '+(request.apples.length?'按所选苹果补充体力':'不补体力')+
            (request.leftoverAp?' · 清空剩余 AP':'')+'。本次确认只对当前任务有效，战败不续关。',go:'仍然出击'});
        if (!proceed) return;
        if (!current() || location.hash!=='#/run') return toast('出击设置或页面已变化，请重新确认。');
        if (!warnings.length) return launch(allowEdit);
        return call('era.sortie.try',{request,warnings,expectedAccount});
      })().finally(()=>{checking.current=false;}), {server:team.server ?? 'CH'});
    };
    // 圣晶石 among the refills (a paid item): asked every time, whatever 出击前确认 says
    const quartz = sortieArgs().apples.includes('quartz');
    if (settings.confirmStart !== false || quartz || recovering || manageBench) setDialog({ kind: 'confirm', opts, go, quartz,
      manageBench:!!manageBench, scope:manageBench ? presets.key : null, asked: !recovering && !manageBench && settings.confirmStart !== false });
    else go();
  };
  // a new team (the server of the one shown, else CH) and the one shown deleted, as on 战斗
  const newTeam = () => run(createTeam(blankTeam(team?.server ?? summary?.server ?? 'CH'), t('teams.untitled')));
  const removeTeam = () => { if (summary) setDialog({ kind: 'delete' }); };      // asked in DeleteTeamDialog
  // a row's delete in the team picker (asked there): any team, the one shown too (then the next is shown)
  const removeFile = (file) => run(file === summary?.file ? deleteTeam() : deleteTeamFile(file));
  const place = dialog?.place;
  const data = picturesFor(team);
  const servantAt = place ? servantOf(data, (team?.servants ?? [])[place - 1]) : null;
  const setArt = (n) => edit((x) => {
    const art = sixOf(x.art);
    // the one its ascension shows is kept as none picked: it goes on following the ascension
    art[place - 1] = n === placeArt({ ...x, art: null }, place - 1, servantAt, choicesOf((x.servants ?? [])[place - 1])) ? null : n;
    x.art = trim(art);
  });
  // the team's own actions (重命名, 另存为, 删除) sit at its menu's foot, as 战斗 keeps them in ⋯: the bar was crowded
  return html`
    <section class="page k-page hm is-enter">
      <header class="k-bar">
        <h1>${t('nav.run')}</h1>
        <${TeamPicker} label=${team?.name ?? t('run.noTeam')} selected=${summary?.file ?? null} disabled=${running} title=${t('run.readTeam')}
          near=${team?.quest ?? null}
          onPick=${chooseTeam} onDelete=${removeFile} foot=${[
            { label: `+ ${t('teams.new')}`, onClick: newTeam },
            { label: t('run.rename'), title: t('run.renameHint'), disabled: !own || running, onClick: () => setDialog({ kind: 'name', mode: 'rename' }) },
            { label: t('run.saveTeam'), title: t('run.saveTeamHint'), disabled: !own, onClick: () => setDialog({ kind: 'name', mode: 'saveAs' }) },
            { label: t('teams.delete'), danger: true, disabled: !own || running, onClick: removeTeam },
          ]} />
        <${TeamSaveState} disabled=${locked} />
        <span class="k-grow"></span>
        <${RotationButton} team=${team} teams=${teams} book=${presets} running=${running} rotation=${rotation} open=${setDialog}/>
        <button type="button" class="k-btn plain" disabled=${running} title=${t('oldTeams.tip')} onClick=${() => setDialog({ kind: 'oldTeams' })}>${t('oldTeams.button')}</button>
        <button type="button" class="k-btn plain" disabled=${locked} title=${t('chaldea.hint')} onClick=${() => setDialog({ kind: 'chaldea' })}>${t('chaldea.button')}</button>
      </header>
      <div class="hm-body">
        ${team?.name==='枪柱α·双斯卡蒂·助战剑美杜莎' && !running && html`<a class="en-safety" href="#/care"><b>枪柱 α　1T</b><span>从队伍确认页开始 · 借 120 级宝五剑美杜莎 · 攻击 18,538 · 仅金苹果补充 · 漏卡或进入第 2 回合暂停</span></a>`}
        <${TaskCard} team=${team} edit=${edit} locked=${locked} open=${setDialog} here=${here} setHere=${setHere} />
        <section class="k-card hm-lineup">
          <header>
            <div class="k-seg hm-views" role="group" aria-label=${t('nav.run')}>
              <button type="button" class=${!showLog ? 'is-on' : ''} aria-pressed=${String(!showLog)}
                      onClick=${() => setShowLog(false)}>${t('run.lineup')}</button>
              <button type="button" class=${showLog ? 'is-on' : ''} aria-pressed=${String(showLog)}
                      onClick=${() => setShowLog(true)}>${t('run.log')}</button>
            </div>
            ${team && !showLog && own?.server==='CH' && html`<${PartyTrial} data=${own} file=${summary?.file} device=${device} locked=${locked}/>`}
            ${team && !showLog && html`<${CostPill} cost=${cost} open=${setDialog} />`}
            ${team && !showLog && html`<${SupportLine} team=${team} locked=${locked} open=${setDialog} />`}
            ${team && !showLog && grandCount(team) > 0 && html`
              <span class=${'k-pill hm-grands' + (grandCount(team) - (team.support?.grand ? 1 : 0) > maxOwnGrand(team) ? ' bad' : '')}
                    title=${t(maxGrand(team) > 2 ? 'run.grandRulePillar' : 'run.grandRule')}>
                ${t('run.grandMark')} ${grandCount(team)} / ${maxGrand(team)}</span>`}
          </header>
          ${showLog
            ? html`<${RunLog} key=${device?.id} task=${task} />`
            : team
              ? html`<div class="hm-row">
                  <${Squad} team=${team} edit=${edit} locked=${locked} open=${setDialog} />
                  <${MasterPanel} team=${team} edit=${edit} locked=${locked} open=${setDialog} device=${device} />
                </div>`
              : html`<p class="hm-none">${t('task.noTeams')}
                  <button type="button" class="k-btn" disabled=${running} onClick=${newTeam}>+ ${t('teams.new')}</button></p>`}
        </section>
        <${Dock} device=${device} team=${team} teams=${teams} rotation=${rotation} presets=${presets} edit=${edit} locked=${locked} onStart=${start}
          shutdown=${shutdown} setShutdown=${setShutdown} here=${here} open=${setDialog} />
      </div>
      ${dialog?.kind === 'oldTeams' && html`<${OldTeamsDialog} onClose=${() => setDialog(null)} />`}
      ${dialog?.kind === 'bond' && team && html`<${BondDialog} team=${team} edit=${edit} onClose=${() => setDialog(null)} />`}
      ${dialog?.kind === 'delete' && summary && html`<${DeleteTeamDialog} team=${summary} onDelete=${() => run(deleteTeam())} onClose=${() => setDialog(null)} />`}
      ${dialog?.kind === 'servant' && html`<${ServantDialog} team=${team} place=${place} onClose=${() => setDialog(null)}
          onDetect=${() => setDialog({ kind: 'servants', back: dialog })}
          onPick=${(name) => { setDialog(null); edit((x) => {
            const names = sixOf(x.servants);
            const art = sixOf(x.art);
            if (names[place - 1] !== name) art[place - 1] = null;
            if (x.supportPlace === place && x.support?.servant && x.support.servant === names[place - 1]) x.support = withServant(x.support, name);
            names[place - 1] = name;
            x.servants = trim(names);
            x.art = trim(art);
          }); }} />`}
      ${dialog?.kind === 'art' && servantAt && html`<${ArtDialog} servant=${servantAt} value=${placeArt(team, place - 1, servantAt, choicesOf((team.servants ?? [])[place - 1]))}
          onPick=${(n) => { setDialog(null); setArt(n); }} onClose=${() => setDialog(null)} />`}
      ${dialog?.kind === 'support' && team && html`
        <${Modal} title=${t('support.title')} onClose=${() => setDialog(null)} width=${760}
          actions=${html`<span class="muted hint">${t('support.autosave')}</span><span class="grow"></span><button type="button" class="btn" onClick=${() => setDialog(null)}>${t('bond.close')}</button>`}>
          <${SupportPanel} team=${team} support=${own?.support} locked=${locked}
            laneServant=${team.supportPlace ? (team.servants ?? [])[team.supportPlace - 1] ?? null : null}
            ascension=${supportAscension(team, data, choicesOf, edit)} unit=${supportUnit(team, edit)}
            onChange=${(next) => edit((x) => { x.support = next; })} />
        </${Modal}>`}
      ${dialog?.kind === 'quest' && team && html`<${QuestDialog} team=${team} device=${device} onClose=${() => setDialog(null)}
          onPick=${(q) => { edit((x) => {
            x.quest = q ?? undefined;
            if (typeof x.party === 'number' && isPillarQuest(q)) x.party = GRAND_PARTY;     // 柱子战: no presets
          }); }} />`}
      ${dialog?.kind === 'ce' && team && html`<${CeDialog} team=${team}
          current=${dialog.slot ? (team.ces ?? [])[place - 1]?.[dialog.slot] ?? null : placeCe((team.ces ?? [])[place - 1])}
          used=${[]} title=${t('run.pickPlaceCe', { n: place }) + (dialog.slot ? ` · ${t('run.grand.' + dialog.slot)}` : '')} onClose=${() => setDialog(null)}
          onPick=${(name) => { setDialog(null); edit((x) => {
            const c = sixOf(x.ces);
            const was = c[place - 1];
            if (isGrandPlace(was)) c[place - 1] = { ...was, [dialog.slot ?? 'normal']: name ?? null };
            else c[place - 1] = name;
            x.ces = trim(c);
          }); }} />`}
      ${failure && html`<${FailureDialog} device=${device} task=${failure} server=${team?.server ?? 'CH'} onClose=${() => setFailure(null)} />`}
      ${dialog?.kind === 'cost' && html`<${CostDialog} cost=${cost} device=${device} onClose=${() => setDialog(null)} />`}
      ${dialog?.kind === 'servants' && html`<${ServantsDialog} onClose=${() => setDialog(dialog.back ?? null)} />`}
      ${dialog?.kind === 'chaldea' && html`<${ChaldeaDialog} team=${team} onClose=${() => setDialog(null)}
          onApply=${(got) => { setDialog(null); applyChaldea(got); }} />`}
      ${dialog?.kind === 'master' && html`<${MasterDialog} team=${team} onClose=${() => setDialog(null)}
          onPick=${(name) => { setDialog(null); edit((x) => { x.master = { equip: name, look: x.master?.look ?? 0 }; }); }} />`}
      ${dialog?.kind === 'name' && own && html`<${TeamNameDialog} mode=${dialog.mode} file=${summary.file}
          name=${own.name || summary.file.replace(/\.json$/i, '')} onClose=${() => setDialog(null)} />`}
      ${dialog?.kind === 'rotation' && !running && html`<${RotationDialog} key=${presets.key} book=${presets} teams=${teams} team=${team}
          here=${here} onClose=${()=>setDialog(null)}/>`}
      ${dialog?.kind === 'queue' && (!dialog.scope || dialog.scope===presets.key) && !running && html`<${QueueConfirm} device=${device} list=${dialog.list} budget=${dialog.budget}
          needsEdit=${dialog.needsEdit} shutdown=${dialog.shutdown} scan=${dialog.scan}
          quartz=${Boolean(dialog.quartz)} asked=${dialog.asked !== false}
          onDone=${dialog.go} onClose=${() => setDialog(null)} />`}
      ${dialog?.kind === 'confirm' && !running && html`<${ConfirmDialog} manageBench=${dialog.manageBench} team=${team} device=${device} here=${Boolean(dialog.opts.here)}
          quartz=${Boolean(dialog.quartz)} asked=${dialog.asked !== false} onDone=${dialog.go} onClose=${() => setDialog(null)} />`}
    </section>`;
}
