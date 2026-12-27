// 出击: the dialogs of the 编队 and of a start: a servant, its portrait, the mystic code, the COST limit, and the
// checks before one task or a queue.
import { useEffect, useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { call } from '../../core/api.js';
import { run, store, t } from '../../core/app.js';
import { queueFruit, sortie, sortieArgs } from '../../core/sortie.js';
import { GRAND_SLOTS, ceList, grandOf, supportWithoutPlace } from '../../core/team.js';
import { Modal } from '../modal.js';
import { questText } from '../quest.js';
import { ServantPicker, servantList } from '../servant-picker.js';
import { ceUrl, picturesFor, servantPicUrl, supportWords } from '../support.js';
import { artUrl, masterFaceUrl, placeArt, servantOf } from '../../core/resources.js';
import { partyText, supportPlaceOf, queueTimes, rotationBudget } from './view.js';
import { lanternsLeft, bondWords } from './bond.js';
import { bondPolicy, reserveRule, useSummary } from '../../pages/era.js';

/** 选择从者 for place `place`; 检测新从者 (`onDetect`) beside 关闭: a servant the game added since the data. */
export function ServantDialog({ team, place, onPick, onDetect, onClose }) {
  const data = picturesFor(team);
  const current = (team.servants ?? [])[place - 1];
  const random = () => {
    const all = servantList(data);
    if (all.length) onPick(all[Math.floor(Math.random() * all.length)].name);
  };
  return html`
    <${Modal} title=${t('run.pickServant', { n: place })} onClose=${onClose} width=${860}
      actions=${html`<span class="spacer"></span>
        <button type="button" class="btn" title=${t('servants.hint')} onClick=${onDetect}>${t('servants.button')}</button>
        <button type="button" class="btn" onClick=${onClose}>${t('bond.close')}</button>`}>
      ${data
        ? html`<${ServantPicker} data=${data} isOn=${(x) => x.name === servantOf(data, current)?.name} onPick=${(x) => onPick(x.name)}
            extra=${html`<button type="button" class="btn" title=${t('run.randomHint')} onClick=${random}>${t('run.random')}</button>`} />`
        : html`<p class="muted">${t('run.noData')}</p>`}
    </${Modal}>`;
}

export function ArtDialog({ servant, value, onPick, onClose }) {
  return html`
    <${Modal} title=${t('run.artTitle', { name: servant.name })} onClose=${onClose} wide=${true}
      actions=${html`<span class="grow"></span><button class="btn" onClick=${onClose}>${t('bond.close')}</button>`}>
      <div class="art-grid">
        ${Array.from({ length: servant.arts }, (_, k) => html`
          <button class=${'art-choice' + (k + 1 === (value || 1) ? ' on' : '')} onClick=${() => onPick(k + 1)}>
            <img src=${artUrl(servant, k + 1)} alt="" loading="lazy" /><span>${t('run.artN', { n: k + 1 })}</span>
          </button>`)}
      </div>
    </${Modal}>`;
}

export function MasterDialog({ team, onPick, onClose }) {
  const data = picturesFor(team);
  const look = team.master?.look ?? 0;
  return html`
    <${Modal} title=${t('run.pickMaster')} onClose=${onClose} wide=${true}
      actions=${html`<span class="grow"></span><button class="btn" onClick=${onClose}>${t('bond.close')}</button>`}>
      <div class="picker-grid">
        ${Object.entries(data?.masters ?? {}).map(([name, skills]) => html`
          <button class=${'picker-face' + (name === team.master?.equip ? ' on' : '')} title=${skills.join(' / ')} onClick=${() => onPick(name)}>
            <img src=${masterFaceUrl(name, look)} alt="" loading="lazy" /><span>${name}</span>
          </button>`)}
      </div>
    </${Modal}>`;
}

// `quartz`: 圣晶石 is among the AP refills: shown with a warning, even with the confirmation turned off (`asked`
// false: then its 不再提示 is left out, it would change nothing)
export function ConfirmDialog({ team, device, manageBench = false, here = false, quartz = false, asked = true, onDone, onClose }) {
  const [never, setNever] = useState(false);
  const data = picturesFor(team);
  const place = supportPlaceOf(team, data);
  const sv = servantOf(data, place ? (team.servants ?? [])[place - 1] : team.support?.servant);
  const ces = ceList(team.support?.ce);
  const words = supportWords(team.support);
  const [allow,setAllow] = useState(false);
  const policy = bondPolicy(useSummary());
  const ok = () => { if (never) run(call('settings.update', { confirmStart: false })); onDone(manageBench && allow); };
  // places the roster (last results, 梦火 fed) or the login data know are at their bond cap
  const [capped, setCapped] = useState([]);
  useEffect(() => {
    call('teams.bond', { file: team.file })
      .then((r) => setCapped((r.places ?? []).filter((p) => p.max && p.place!==team.supportPlace &&
        (team.server==='CH'||!(team.bondIgnore ?? []).includes(p.place)))))
      .catch(() => setCapped([]));
  }, [team.file]);
  const left = lanternsLeft(team);
  function cappedText(p){
    if(team.server!=='CH')return p.level===15?p.name+' · 15 绊，按羁绊保护处理，不使用梦火':t(left[p.place-1]>0?'run.bondKnownFeed':team.bondStop?'run.bondKnownStop':'run.bondKnownLost',
      {name:p.name,level:p.level,cap:p.cap});
    const prefix=p.name+' · '+p.level+' 绊，';
    if(!policy.ready)return prefix+'等待核对规则';
    const info=servantOf(data,p.name);
    if(p.level===15){
      if(policy.keep.includes(p.place))return prefix+'按位置保留上场';
      return prefix+(info?.star===5?policy.at15:info?.star===0?'暂停核对':info?.star?policy.nine:'按星级保护规则处理');
    }
    const target=policy.auto&&(policy.rules?.mode==='five'?(info?.star===5&&policy.rules.target)
      :policy.rules?.targets?.[info?.sn]);
    return prefix+(!info?'按梦火规则核对身份':target>p.level&&p.level>=10?'核对后使用梦火，目标 '+target+' 绊':
      info.star===0?'暂停核对':info.star<5?policy.nine:policy.auto?'不使用梦火，满绊暂停':policy.cap);
  }
  const stops = team.server!=='CH'&&capped.some((p) => !(left[p.place - 1] > 0) && team.bondStop);
  return html`
    <${Modal} title=${t('run.confirmTitle')} onClose=${onClose} wide=${true}
      actions=${html`${asked && html`<label class="toggle"><input type="checkbox" checked=${never} onChange=${(e) => setNever(e.currentTarget.checked)} />${t('run.confirmNever')}</label>`}
        <span class="grow"></span><button class="btn" onClick=${onClose}>${t('run.cancel')}</button><button class="btn primary" onClick=${ok}>${t('run.ok')}</button>`}>
      ${quartz && html`<p class="hint is-warn confirm-quartz"><img src="/ui/img/quartz.png" alt="" />${t('run.quartzWarn', { order: sortieArgs().apples.map((a) => t('apple.' + a)).join(' → ') })}</p>`}
      <p class="hint" style="color: var(--warning)">${t('run.confirmHint')}</p>
      ${manageBench && html`<label class="hm-allow-edit"><input type="checkbox" checked=${allow} onChange=${e=>setAllow(e.currentTarget.checked)}/>
        <span>仅本次允许自动编成，可能改写游戏内当前队伍。${reserveRule}按剩余 COST 补齐后排空位。
        ${policy.replace?'低星到 9 绊时优先换入未到 9 绊的高羁绊从者，未勾选时暂停。':''}
        ${policy.replace15?'五星 15 绊自动换人已开启。':''}无法安全换人时暂停。</span></label>`}
      ${supportWithoutPlace(team) && html`<p class="hint is-warn">${t('run.supportNoPlace')}</p>`}
      <div class="confirm-body">
        ${sv ? html`<img class="confirm-art" src=${artUrl(sv, place ? placeArt(team, place - 1, sv) : 1)} alt="" />`
          : html`<div class="confirm-art none">${t('run.noSupportServant')}</div>`}
        <dl class="kv">
          <dt>${t('run.device')}</dt><dd>${device.name}</dd>
          <dt>${t('teams.server')}</dt><dd>${t('server.' + team.server)}</dd>
          <dt>${t('task.team')}</dt><dd>${team.name}</dd>
          <dt>${t('quest.label')}</dt><dd>${here ? t('run.hereQuest') : team.quest ? questText(team.quest) : t('quest.none')}</dd>
          <dt>${t('task.party')}</dt><dd>${partyText(team.party, t('task.partyShown'))}${team.editParty ? ' · ' + t('run.editPartyOnShort') : ''}</dd>
          <dt>${t('task.support')}</dt><dd>${team.support ? (words.length ? words.join(' · ') : '—') : t('support.first')}</dd>
          <dt>${t('support.servant')}</dt>
          <dd>${team.support?.servant ? html`<span class="kv-face"><img class="sv-face" src=${servantPicUrl(team.support.servant, team)} alt="" />${team.support.servant}</span>` : t(team.support ? 'support.anyServant' : 'support.first')}</dd>
          ${team.support?.grand
            ? html`${GRAND_SLOTS.map((slot) => html`
                <dt>${t('run.grand.' + slot)}</dt>
                <dd class="confirm-ces">${grandOf(team.support)[slot].length
                  ? grandOf(team.support)[slot].map((c) => html`<span><img class="pic ce" src=${ceUrl(c, team)} alt="" /> ${c}</span>`) : t('run.grand.anyCe')}</dd>`)}
                <dt>${t('run.bondType')}</dt><dd>${t('run.bondType.' + grandOf(team.support).bondType)}</dd>`
            : html`<dt>${t('run.supportCes')}</dt>
                <dd class="confirm-ces">${ces.length ? ces.map((c) => html`<span><img class="pic ce" src=${ceUrl(c, team)} alt="" /> ${c}</span>`) : '—'}</dd>`}
          <dt>${t('task.times')}</dt><dd>${sortie.value.times || t('run.untilApHint')}</dd>
          ${sortieArgs().leftoverAp && html`<dt>${t('run.leftoverAp')}</dt><dd>${t('run.leftoverApOn')}</dd>`}
          ${team.server==='CH'?html`<dt>国服养成</dt><dd>${policy.ready?policy.scope+'。'+policy.exceptions:policy.nine}</dd>`:
            bondWords(team) && html`<dt>${t('run.bond')}</dt><dd>${bondWords(team)}</dd>`}
          ${capped.length > 0 && html`<dt title=${t('run.bondKnownHint')}>${t('run.bondKnown')}</dt>
            <dd title=${t('run.bondKnownHint')} style=${stops ? 'color: var(--warning)' : ''}>${capped.map(cappedText).join(t('run.bondKnownSep'))}</dd>`}
          <dt>${t('task.apples')}</dt><dd>${sortieArgs().apples.length ? sortieArgs().apples.map((a) => t('apple.' + a)).join(' → ') : t('task.noApples')}</dd>
        </dl>
      </div>
    </${Modal}>`;
}

// Before a queue starts: its teams in order with what each was added with; 圣晶石 among any team's refills is
// asked every time, whatever 出击前确认 says (as ConfirmDialog).
export function QueueConfirm({ device, list, budget, scan, needsEdit = false, shutdown = false, quartz = false, asked = true, onDone, onClose }) {
  const [never, setNever] = useState(false);
  const [allow,setAllow] = useState(false);
  const policy = bondPolicy(useSummary());
  const ok = () => {
    if (needsEdit && !allow) return;
    if (never && !budget) run(call('settings.update', { confirmStart: false }));
    onDone(Boolean(budget) && allow);
  };
  const eaten = queueFruit(list);
  const byFile = new Map(store.state.value.teams.map((x) => [x.file, x]));
  const fruit = (e) => (e.times && eaten.length ? eaten.map((a) => t('apple.' + a)).join(' → ') : t('task.noApples'));
  return html`
    <${Modal} title=${t(budget ? 'run.rotation' : 'run.queueConfirmTitle')} onClose=${onClose}
      actions=${html`${asked && !budget && html`<label class="toggle"><input type="checkbox" checked=${never} onChange=${(e) => setNever(e.currentTarget.checked)} />${t('run.confirmNever')}</label>`}
        <span class="grow"></span><button class="btn" onClick=${onClose}>${t('run.cancel')}</button><button class="btn primary" disabled=${needsEdit && !allow} onClick=${ok}>${t('run.ok')}</button>`}>
      ${quartz && html`<p class="hint is-warn confirm-quartz"><img src="/ui/img/quartz.png" alt="" />${t('run.queueQuartz')}</p>`}
      <p class="hint">${t(budget ? 'run.rotationHint' : 'run.queueHint')}</p>
      ${policy.ready&&list.some(e=>byFile.get(e.team)?.server==='CH')&&html`<p class="hint">国服养成 · ${policy.scope}。${policy.exceptions}</p>`}
      ${budget && html`<p class="hint">先检查本轮各队的助战，找到后使用对应队伍。全部未命中时再刷新。
        ${scan==='hybrid' ? '本次先查各队首屏，全部未命中再滚动补查。'
          : scan==='full' ? '本次会滚动查找完整列表。' : '本次只查首屏，不滚动，会漏掉屏幕下方的合格助战。'}</p>`}
      ${budget && html`<label class="hm-allow-edit"><input type="checkbox" checked=${allow} onChange=${e=>setAllow(e.currentTarget.checked)}/>
        <span>仅本次允许自动编成，可能改写游戏内当前队伍或预设位置。${reserveRule}按剩余 COST 补齐后排空位。${needsEdit?'本次切队需要授权。':'可选。'}
        ${byFile.get(budget.team)?.server==='CH' && (policy.replace
          ? '已设置 9 绊自动更换后排。'+(allow?'本次仅可换不参战的第 5、6 位，无法安全替换时暂停。':'未勾选时到 9 绊暂停。')+
            (budget.leftoverAp?'清空剩余 AP 时，战后到 9 绊暂停。':'')
          : policy.ready?'五星以下达 9 绊时'+policy.nine+'。':'若已启用九绊自动换人，此授权也允许替换不参战的后排。')}</span></label>`}
      ${shutdown && html`<p class="hint is-warn">${t('run.shutdown')}</p>`}
      <dl class="kv">
        <dt>${t('run.device')}</dt><dd>${device.name}</dd>
        ${budget && html`
          <dt>${t('quest.label')}</dt><dd>${questText(byFile.get(budget.team)?.quest)}</dd>
          <dt>${t('run.rotationShared')}</dt><dd>${rotationBudget(budget)}</dd>`}
        ${list.map((e, k) => html`
          <dt>${k + 1}</dt>
          <dd><b>${byFile.get(e.team)?.name ?? e.name}</b>
            ${budget ? html` · ${t('task.support')} · ${byFile.get(e.team)?.support?.servant || '—'}`
              : html` · ${queueTimes(e.times)} · ${fruit(e)}${e.leftoverAp ? ' · ' + t('run.leftoverAp') : ''}${e.here ? ' · ' + t('run.hereQuest') : ''}`}
          </dd>`)}
      </dl>
    </${Modal}>`;
}

export function CostDialog({ cost, device, onClose }) {
  const manual = store.state.value.settings?.costLimit ?? null;
  const [value, setValue] = useState(manual ? String(manual) : '');
  const level = device?.ap?.level;
  const save = (v) => run(call('settings.update', { costLimit: v }).then(onClose));
  const n = Number(value.trim());
  const valid = value.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 999;
  return html`
    <${Modal} title=${t('run.costTitle')} onClose=${onClose}
      actions=${html`
        <button type="button" class="btn" disabled=${!manual} onClick=${() => save(null)}>${t('run.costAuto')}</button>
        <span class="grow"></span>
        <button type="button" class="btn" onClick=${onClose}>${t('run.cancel')}</button>
        <button type="button" class="btn primary" disabled=${!valid} onClick=${() => save(n)}>${t('run.ok')}</button>`}>
      <dl class="kv">
        <dt>COST</dt><dd><b>${cost?.total ?? '—'}</b>${cost?.limit ? ` / ${cost.limit}` : ''}</dd>
        <dt>${t('run.masterLevel')}</dt><dd>${level ? `Lv.${level}` : t('run.levelUnknown')}</dd>
        <dt>${t('run.costLimit')}</dt><dd>${cost?.limit ? `${cost.limit} · ${t('run.costFrom.' + cost.how)}` : t('run.costNoLimit')}</dd>
      </dl>
      <label class="col" style="gap: 6px; margin-top: 12px">
        <span class="hint">${t('run.costManual')}</span>
        <input class="field" type="number" min="1" max="999" value=${value} placeholder=${cost?.how && cost.how !== 'manual' ? String(cost.limit) : '116'}
               onInput=${(e) => setValue(e.currentTarget.value)} />
      </label>
    </${Modal}>`;
}
