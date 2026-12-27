import { useSummary, bondPolicy } from '../../pages/era.js';
// 出击: the right column: the runs, apples, 满羁绊, shutting down, the queue and the start or stop button.
import { useEffect, useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { call } from '../../core/api.js';
import { run, store, t } from '../../core/app.js';
import { chooseTeam } from '../../core/current.js';
import { addToQueue, clearQueue, editRotation, moveInQueue, queue, queueRotation, removeFromQueue, rotationArgs, rotationFruit,
  rotationRefill, setQueueRotation, setSortieSwitch, setSortieTimes, sortie, toggleSortieApple } from '../../core/sortie.js';
import { unsavedTeam } from '../../core/teamfile.js';
import { APPLES } from '../../core/team.js';
import { Pop } from '../pop.js';
import { AtlasUpdate, NOT_DOWNLOADED } from '../atlas.js';
import { uiUrl } from '../../core/resources.js';
import { FRUIT, fruitSrc, busy, medusaTeam, replaysParty, supportMissing, queueTimes, rotationIssue, rotationBudget } from './view.js';
import { lanternsLeft } from './bond.js';
import { rotationScan, setRotationScan } from '../../core/sortie.js';
import { ScanMode } from './rotation.js';

// 动态效果: Da Vinci runs while a task does, and looks around while connecting.
function Sprite({ kind }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => { const timer = setInterval(() => setFrame((f) => f + 1), 180); return () => clearInterval(timer); }, []);
  return html`<img class="effect-sprite" src=${uiUrl(kind === 'run' ? `DavinciRun${frame % 4}` : `DavinciLily${frame % 2}`)} alt="" />`;
}

function QueueButton({ device, running, byFile, current = null, budget = null, issue = '' }) {
  const [dragged, setDragged] = useState(null);
  const [over, setOver] = useState(null);
  const list = queue.value;
  const live = running ? device?.queue : null;
  if (!live && (running || !list.length)) return null;
  const rotate = Boolean(budget);
  const fruit = rotate && !budget.times ? rotationFruit(list) : [];
  const items = live
    ? live.teams.map((e, k) => ({ ...e, state: k < live.at ? 'is-done' : k === live.at ? 'is-on' : '' }))
    : list.map((e, k) => {
      const team = byFile.get(e.team);
      return { ...e, name: team?.name ?? e.name, support: team?.support?.servant,
        state: !team ? 'is-missing' : !rotate && k > 0 && replaysParty(team) ? 'is-warn' : '' };
    });
  const warn = issue || items.some((e) => e.state === 'is-missing' || e.state === 'is-warn');
  const label = live ? t('run.queueAt', { at: live.at + 1, n: live.teams.length }) : t('run.queueCount', { n: list.length });
  const drop = (k) => { if (dragged !== null) moveInQueue(dragged, k); setDragged(null); setOver(null); };
  return html`
    <${Pop} label=${html`${label} <i aria-hidden="true">▴</i>`} cls=${'k-btn hm-queue-btn' + (warn ? ' is-warn' : '')}
            boxCls="is-up hm-queue-box" align="right" title=${t(rotate ? 'run.rotationHint' : 'run.queueHint')}>
      ${(close) => html`
        <div class=${'hm-queue' + (rotate ? ' is-rotation' : '')}>
          ${!live && html`
            <div class="k-seg hm-queue-mode" role="group" aria-label=${t('run.queueMode')}>
              <button type="button" class=${'hm-mode-sequence' + (!rotate ? ' is-on' : '')} aria-pressed=${String(!rotate)}
                      onClick=${() => setQueueRotation(false)}>${t('run.queueSequence')}</button>
              <button type="button" class=${'hm-mode-rotate' + (rotate ? ' is-on' : '')} aria-pressed=${String(rotate)}
                      onClick=${() => setQueueRotation(true)}>${t('run.rotation')}</button>
            </div>`}
          <p class="hint">${t(rotate ? 'run.rotationHint' : live ? 'run.queueHint' : 'run.queuePanelHint')}</p>
          ${rotate && html`
            <p class="hint is-warn">${t('run.rotationEdit')}</p>
            <${ScanMode} scan=${rotationScan.value} change=${setRotationScan} />
            ${!budget.times && html`<label class="hm-rotation-refill">
              <input type="checkbox" checked=${rotationRefill.value} onChange=${(ev) => { rotationRefill.value = ev.currentTarget.checked; }} />
              ${t('run.rotationRefill', { fruit: fruit.map((a) => t('apple.' + a)).join(' → ') || t('run.rotationPickFruit') })}</label>`}
            <b class="hm-rotation-budget">${rotationBudget(budget)}</b>`}
          <ol>
            ${items.map((e, k) => html`
              <li class=${[e.state, e.team === current && !live ? 'is-current' : '', over === k && dragged !== k ? 'is-over' : ''].join(' ')}
                  draggable=${live ? 'false' : 'true'}
                  title=${e.state === 'is-missing' ? t('run.queueMissing') : e.state === 'is-warn' ? t('run.queueGrandEdit', { name: e.name }) : e.name}
                  onDragStart=${(ev) => { setDragged(k); ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', String(k)); }}
                  onDragOver=${(ev) => { if (dragged === null) return; ev.preventDefault(); if (over !== k) setOver(k); }}
                  onDrop=${(ev) => { ev.preventDefault(); drop(k); }}
                  onDragEnd=${() => { setDragged(null); setOver(null); }}>
                <button type="button" class="hm-queue-pick" disabled=${Boolean(live) || e.state === 'is-missing'}
                        onClick=${() => { close(); chooseTeam(e.team); }}>
                  <b>${k + 1}</b><span>${e.name}
                    ${rotate && html`<small class="hm-queue-support">${t('task.support')} · ${e.support || t('run.needSupport')}</small>`}
                  </span>
                  ${!rotate && html`<small>${queueTimes(e.times)}</small>`}
                </button>
                ${!live && html`<button type="button" class="hm-queue-x" aria-label=${t('run.queueRemove')} title=${t('run.queueRemove')}
                                        onClick=${() => removeFromQueue(k)}>✕</button>`}
              </li>`)}
          </ol>
          ${issue && html`<p class="hint is-warn hm-rotation-issue" role="status">${issue}</p>`}
          ${!live && html`<button type="button" class="k-link" onClick=${() => { close(); clearQueue(); }}>${t('run.queueClear')}</button>`}
        </div>`}
    </${Pop}>`;
}

// The engine keeps pages and seconds cumulative across passes. While returning
// to the top it may still have row counts from the previous screen.
function sweepText(p, details = false) {
  const rewind = p.coverage === 'rewinding';
  const pass = p.attempt === 2 ? (p.direction === 'up' ? '向上补查' : '减速重查') : '逐屏补查';
  const step = rewind ? '正在回顶' : p.coverage === 'checking' ? pass + '中' :
    p.coverage === 'continuous' ? (p.direction === 'up' ? '已核对到列表顶部' : '已核对到列表底部') :
    p.coverage === 'uncertain' ? '覆盖不确定' :
    p.coverage === 'hit' ? '发现候选' : '待核对';
  const reason = p.rejectReason === 'slow' ? '匹配耗时过长' : p.rejectReason === 'moved' ? '候选位置变动' :
    p.rejectReason === 'stale' ? '画面已过期' : '';
  return [
    Number.isInteger(p.attempt) && p.attempt > 0 && '第 ' + p.attempt + ' 次',
    step,
    rewind && Number.isInteger(p.rewindMoves) && '已滑动 ' + p.rewindMoves + ' 次',
    !rewind && Number.isInteger(p.pages) && '累计 ' + p.pages + ' 屏',
    details && !rewind && p.distinctRows > 0 && p.distinctRows + ' 个列表位置',
    Number.isFinite(p.seconds) && '用时 ' + p.seconds + ' 秒',
    details && !rewind && p.gaps > 0 && p.gaps + ' 处未确认',
    p.rejected > 0 && '已丢弃 ' + p.rejected + ' 次',
    reason && '上次丢弃原因：' + reason,
  ].filter(Boolean).join(' · ');
}

function CurrentSweep({page}) {
  // Repeated identical poll responses must not restart the timer. This is
  // advisory only: never infer a failed task or trigger another action.
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (page.coverage !== 'checking' && page.coverage !== 'rewinding') return;
    const timer = setTimeout(() => setWaiting(true), 12000);
    return () => clearTimeout(timer);
  }, []);
  return html`<div class="hm-sweep-progress">${sweepText(page)}
    ${waiting && html`<div class="is-warn">超过 12 秒未收到新进度，请检查助战页</div>`}
  </div>`;
}

// The sortie dock under the 编队: 次数, 回复 AP and the AP it takes, the less-used settings
// behind 出击设置 (what is set shows as chips), and 出击; while a task runs, its progress,
// where it is, and 停止.
// The start bar: 次数, fruit and AP, then the run's own settings in plain view (满羁绊,
// 完成后关电脑), the state, and 出击.  here: 不前往关卡 (TaskCard).
export function Dock({ device, team, teams, rotation, presets, edit, locked, onStart, shutdown, setShutdown, here, open }) {
  const policy = bondPolicy(useSummary());
  const isCH = team?.server==='CH';
  const task = device?.task;
  const running = busy(task) || Boolean(rotation);
  const connected = device?.status === 'connected';
  const pictures = Boolean(store.state.value.resources?.ok);
  const [zip, setZip] = useState(null);
  // Rotation edits the first queued entry. Ordinary starts and additions use the page settings.
  const queued = queue.value;
  const byFile = new Map((teams ?? []).map((x) => [x.file, x]));
  const rotate = !running && queued.length > 0 && queueRotation.value;
  const budget = rotate ? rotationArgs(queued)[0] : null;
  const focus = rotate ? queued.some((e) => medusaTeam(byFile.get(e.team))) : medusaTeam(team);
  const { times, apples, leftoverAp, teapot, stormpod } = budget ?? sortie.value;
  const nine = policy.replace && !rotate && queued.length ? '9 绊暂停' :
    policy.replace && leftoverAp ? '9 绊战后暂停' : policy.short;
  const hint = policy.ready ? '五星以下达 9 绊 · '+policy.nine+'。'+policy.hint+
    (policy.replace&&!rotate?'已保存的单队可在出击确认时授权，顺序队列到 9 绊暂停。':
     policy.replace&&leftoverAp?'清空剩余 AP 时，战后到 9 绊暂停。':'')+policy.exceptions+policy.scope+'。' : policy.nine;
  const canEat = Boolean(times || (rotate && rotationRefill.value));
  const toggleApple = rotate ? (a) => editRotation('apple', a) : toggleSortieApple;
  const setTimes = rotate ? (n) => editRotation('times', n) : setSortieTimes;
  const readTimes = (e) => {
    const input = e.currentTarget;
    if (!input.validity.valid) { input.value = times || ''; return; }
    setTimes(input.value === '' ? 0 : Number(input.value));
  };
  const setSwitch = rotate ? editRotation : setSortieSwitch;
  const issue = !rotate ? '' : unsavedTeam() ? t('run.rotationSave')
    : !times && canEat && !apples.length ? t('run.rotationPickFruit') : rotationIssue(queued, byFile, budget,presets?.catalog)
    || (!presets?.catalog ? (presets?.error || '正在核对轮换队伍…') : '');
  const replays = !rotate && queued.find((e, k) => k > 0 && replaysParty(byFile.get(e.team)));
  const why = queued.length
    ? issue || (queued.some((e) => !byFile.has(e.team)) ? t('run.queueMissing') : replays ? t('run.queueGrandEdit', { name: replays.name })
      : !device ? t('run.noDevice') : !connected ? t('run.notConnected') : '')
    : !team ? t('task.noTeams') : !device ? t('run.noDevice')
      : !connected ? t('run.notConnected') : '';
  // a team joins the queue as 出击 would start it: it needs its support
  const whyAdd = !team ? t('task.noTeams') : supportMissing(team) ? t('run.needSupport') : queued.length >= 20 ? t('run.queueFull')
    : rotate && queued.some((e) => e.team === team.file) ? t('run.rotationDuplicate')
    : !rotate && queued.length && replaysParty(team) ? t('run.queueGrandEdit', { name: team.name }) : '';
  const ended = task && !running && (task.status === 'done' || task.status === 'stopped' || task.error);
  const effect = store.state.value.settings?.effect !== false && pictures && (running ? 'run' : device?.status === 'connecting' ? 'search' : null);
  const ap = (budget ? byFile.get(budget.team) : team)?.quest?.ap;
  // 满羁绊 on the bar, two lines as the AP icons' rows: the 梦火 still to feed, then end or go on at the cap
  const lanterns = team ? lanternsLeft(team).reduce((a, b) => a + b, 0) : 0;
  const status = html`
    <small class=${'hm-status' + (task?.error && !running ? ' is-error' : '')} role="status" title=${task?.error?.detail ?? why}>
      ${effect && html`<${Sprite} kind=${effect} />`}
      ${task?.status === 'preparing' ? t('task.preparing.' + (task.step || 'support'))
        : rotation && task.ended === 'rotation.next' ? t('task.ended.rotation.next')
        : running && task.screen ? t('screen.' + task.screen)
        : rotation ? t('run.rotation')
        : ended ? html`${task.error ? t(task.error.key) : t('task.ended.' + task.ended)}
            ${task.error?.key === NOT_DOWNLOADED && html`<${AtlasUpdate} server=${team?.server ?? 'CH'} primary=${true} />`}
            <button type="button" class="k-link" onClick=${() => run(call('task.diagnostics', { id: device.id }).then((r) => setZip(r.file)))}
                    title=${zip ? t('task.diagnosticsDone', { file: zip }) : t('task.diagnosticsHint')}>${t('task.diagnostics')}</button>`
        : why}
    </small>`;
  if (running) {
    const done = rotation?.runs ?? task.runs ?? 0;
    const all = rotation?.times ?? task.times ?? 0;
    const target = rotation && (rotation.support ?? byFile.get(rotation.file)?.support?.servant ?? team?.support?.servant);
    const checked = rotation?.searched?.join('、');
    const n = rotation?.candidates?.length || 0;
    const next = n && (rotation.searched?.length ?? 0)+1 < n &&
      rotation.candidates[(rotation.index+1)%n]?.support;
    const hybrid = rotation?.scan==='hybrid';
    const sweep = hybrid && rotation.phase==='sweep';
    const page = sweep && task.screen === 'support.list' && rotation.candidates?.[rotation.index]?.lastPage;
    const current = page?.phase === 'sweep' && (page.cycle == null || page.cycle === rotation.cycle);
    const visible = rotation?.scan==='page' || (hybrid && rotation.phase==='page');
    const stage = hybrid ? sweep ? '滚动补查' : '先查首屏' :
      rotation?.scan==='page' ? '只查首屏' : rotation?.scan==='full' ? '完整列表' : t('task.support');
    const detail = [checked && (visible?'当前屏未找到 ':'未找到 ')+checked,
      next ? '下一位 '+next : hybrid && !sweep ? '首屏都未命中时滚动补查' : '本轮都未命中时刷新'].filter(Boolean).join(' · ');
    return html`
      <section class="k-card hm-dock is-running">
        <div class="hm-dfield hm-progress">
          <span>${t('run.progress')}</span>
          <b class="k-num">${done}<em> / ${all || '—'}</em></b>
          <span class="k-track"><i style=${`width: ${all ? Math.min(100, (done / all) * 100) : 0}%`}></i></span>
        </div>
        ${status}
        ${rotation ? html`
          <div class="hm-rotation-live" role="status">
            <div class="hm-live-title"><b>${t('run.rotationLive', { cycle: rotation.cycle, at: rotation.index + 1, n: rotation.total })}</b>
              ${n>0 && html`<${Pop} label="候选队 ▴" cls="k-btn small hm-live-choices" boxCls="is-up" align="right">
                <div class="hm-live-pool">
                  ${rotation.candidates.map((c,i)=>html`<div class=${i===rotation.index?'active':''}>
                    <b>${i+1} · ${c.support}</b><span>${rotation.searched?.includes(c.support)?'未命中':
                      i===rotation.index ? '当前队伍':'候补'}</span><small>${c.team}</small>
                    ${rotation.replacements?.filter(r=>r.file===c.file).map(r=>html`<small>本次替补 · COST ${r.cost}/${r.limit}
                      ${r.changes.map(s=>html`<br/>${s.position} 号位 · ${s.old} → ${s.new}（${s.bond} 绊）`)}
                    </small>`)}
                    ${c.lastPage && c.lastPage.coverage!=='rewinding' && Number.isInteger(c.lastPage.visible)
                      && Number.isInteger(c.lastPage.partial) && html`<small>第 ${c.lastPage.cycle} 轮 · 完整可见 ${c.lastPage.visible} 行 · 遮挡 ${c.lastPage.partial} 行
                      ${c.lastPage.strict?' · 专队模板':''} · ${c.lastPage.matched?'发现候选':
                        c.lastPage.unstable ? '本屏未确认' : '当前屏未命中'}</small>`}
                    ${c.lastPage?.phase==='sweep'&&html`<small>第 ${c.lastPage.cycle} 轮 · ${sweepText(c.lastPage,true)}</small>`}
                    ${c.lastSweep&&c.lastSweep.cycle!==c.lastPage?.cycle&&html`<small>
                      第 ${c.lastSweep.cycle} 轮补查 ${c.lastSweep.pages} 屏 ·
                      ${({continuous:'首尾已确认，行间连续',uncertain:'覆盖不确定',hit:'发现候选'})[c.lastSweep.coverage]||'待核对'}
                      ${c.lastSweep.distinctRows?' · '+c.lastSweep.distinctRows+' 个列表位置':''}
                      ${c.lastSweep.seconds!=null?' · '+c.lastSweep.seconds+' 秒':''}
                    </small>`}</div>`)}
                  <small>${hybrid ? sweep ? '各队首屏未命中，正在逐队滚动补查。' : '先查各队首屏，全部未命中再滚动补查。'
                    : rotation.scan==='page'?'仅检查当前可见行，下方助战未查。':'逐屏翻找，受识别和滚动精度影响。'}</small>
                </div>
              </${Pop}>`}
            </div>
            <span title=${rotation.team}>${rotation.team}</span>
            <strong title=${target}>${stage} · ${target || '—'}</strong>
            ${current && html`<${CurrentSweep} key=${JSON.stringify([device.id,task.started,rotation.cycle,rotation.index,
              page.coverage,page.attempt,page.direction,page.pages,page.rewindMoves,page.seconds,page.rejected,page.rejectReason])} page=${page}/>`}
            ${rotation.candidates?.length && task.screen === 'support.list' && html`<span title=${detail}>${detail}</span>`}
          </div>` : html`
          <span class="k-grow"></span>
          <${QueueButton} device=${device} running=${true} byFile=${byFile} />`}
        <button type="button" class=${'k-btn big hm-stop' + (task.status === 'stopping' ? ' is-stopping' : '')} disabled=${task.status === 'stopping'}
                onClick=${() => run(call('task.stop', { id: device.id }))}>
          ■ ${t(task.status === 'stopping' ? 'run.stopping' : task.status === 'preparing' ? 'run.preparing' : 'run.stop')}
        </button>
      </section>`;
  }
  return html`
    <section class="k-card hm-dock">
      <div class="hm-dfield">
        <span>${t(rotate ? 'run.rotationTimes' : 'task.times')}
          ${!queued.length && !rotate && html`<button type="button" class="chip-btn" disabled=${locked || !team}
            title="设置为 1 次，不补充 AP，不使用茶壶与风暴罐，取消关机。点击出击才会启动。"
            onClick=${()=>{sortie.value={times:1,apples:[],teapot:false,stormpod:false,leftoverAp:false};setShutdown(false);}}>单场不补给</button>`}
        </span>
        <div class="hm-times-row">
          <div class="hm-times-box">
            <input type="number" class=${'plain hm-times k-num' + (times ? '' : ' is-ap')} min="0" max="999" value=${times || ''}
                   placeholder=${canEat ? '∞' : t('run.untilAp')} title=${canEat ? '' : t('run.untilApHint')} disabled=${locked} aria-label=${t('task.times')}
                   onInput=${rotate ? readTimes : undefined} onChange=${rotate ? undefined : readTimes} />
            <span class="k-stepper">
              <button type="button" disabled=${locked || times <= 0} aria-label=${t('bond.fewer')} onClick=${() => setTimes(times - 1)}>−</button>
              <button type="button" disabled=${locked || times >= 999} aria-label=${t('bond.more')} onClick=${() => setTimes(times + 1)}>+</button>
            </span>
          </div>
          <div class="hm-apples" role="group" aria-label=${t('task.apples')}>
            ${APPLES.filter(a=>a!=="quartz").map((a) => {
              const on = canEat && apples.includes(a);
              return html`
              <button type="button" class=${(on ? 'is-on' : '') + (a === 'quartz' ? ' is-quartz' : '')} aria-pressed=${String(on)}
                      disabled=${locked || !canEat || (focus && a!=='gold' && !on)} title=${focus && a!=='gold' ? t('run.rotationGold') : !canEat ? t('run.untilApHint') : t('apple.' + a)}
                      style=${`--fruit: ${FRUIT[a]}`} onClick=${() => toggleApple(a)}>
                ${pictures || a === 'quartz' ? html`<img src=${fruitSrc(a)} alt=${t('apple.' + a)} />` : html`<i></i>`}
                ${on && html`<b>${apples.indexOf(a) + 1}</b>`}
              </button>`;
            })}
          </div>
          <div class="hm-pills" role="group" aria-label=${t('run.options')}>
            ${[
              { label: t('run.leftoverAp'), on: Boolean(times && leftoverAp), disabled: locked || !times || (rotate && focus && !leftoverAp),
                title: times ? t('run.leftoverApHint') : t('run.untilApHint'), set: (v) => setSwitch('leftoverAp', v) },
              { label: t('run.teapot'), on: teapot, disabled: locked || (focus && !teapot), title: t('run.teapotHint'), set: (v) => setSwitch('teapot', v) },
              { label: t('run.stormpod'), on: stormpod, disabled: locked || (focus && !stormpod), title: t('run.stormpodHint'), set: (v) => setSwitch('stormpod', v) },
              { label: t('run.shutdownShort'), on: shutdown, disabled: false, title: t('run.shutdown'), set: setShutdown, danger: true },
            ].map((o) => html`
              <button type="button" class=${'hm-pill' + (o.on ? ' is-on' : '') + (o.on && o.danger ? ' is-danger' : '')}
                      aria-pressed=${String(o.on)} disabled=${o.disabled} title=${o.title} onClick=${() => o.set(!o.on)}>
                <i aria-hidden="true"></i>${o.label}
              </button>`)}
          </div>
        </div>
        ${ap != null && times > 0 && html`
          <small class="hm-need-line" title=${t('run.apNeedHint', { ap, n: times })}>
            ${t('run.apNeedLabel')} <b class="k-num">${(ap * times).toLocaleString()}</b> AP</small>`}
      </div>
      <div class="hm-dend">
        ${isCH ? html`<div class="hm-dfield hm-bond"><span>国服养成</span>
        <a class="hm-dval hm-bond-val en-hm" href="#/care" title=${hint}>
        <span>${policy.capShort}</span><span>${nine}</span><i>›</i></a></div>`
        :html`<div class="hm-dfield hm-bond">
          <span>${t('run.bond')}</span>
          <button type="button" class="hm-dval hm-bond-val" disabled=${!team || locked} title=${t('run.bondHint')}
                  onClick=${() => open({ kind: 'bond' })}>
            <span class=${lanterns ? '' : 'is-none'}>${t('run.bondSet', { n: lanterns })}</span>
            <span class=${team?.bondStop ? '' : 'is-none'}>${t(team?.bondStop ? 'run.bondStopShort' : 'run.bondOnShort')}</span>
            <i aria-hidden="true">›</i>
          </button>
        </div>`}
        <div class="hm-dmain">
          <div class="hm-dside">
            ${queued.length > 0 && html`<small class="hm-status hm-queue-note">
              ${issue || (rotate ? rotationBudget(budget) : t('run.rotationTip'))}</small>`}
            ${!issue && status}
          </div>
          <div class="hm-goes">
            <button type="button" class="k-btn hm-enqueue" disabled=${Boolean(whyAdd) || locked} title=${whyAdd || t(rotate ? 'run.rotationHint' : 'run.queueAddHint')}
                    onClick=${() => addToQueue(team.file, team.name, here)}>＋ ${t('run.queueAdd')}</button>
            <${QueueButton} device=${device} running=${false} byFile=${byFile} current=${team?.file ?? null} budget=${budget} issue=${issue} />
            <button type="button" class="k-btn primary big hm-go" disabled=${Boolean(why) || (locked && !queued.length)}
                    title=${why || t(rotate ? 'run.rotationHint' : queued.length ? 'run.queueHint' : 'task.startHint')}
                    onClick=${() => onStart({ shutdown, here, queue: queued.length > 0, rotate })}>
              ▶ ${queued.length ? t(rotate ? 'run.rotationStart' : 'run.queueStart', { n: queued.length }) : times ? t('run.startN', { n: times }) : t('run.startAp')}
            </button>
          </div>
        </div>
      </div>
    </section>`;
}
