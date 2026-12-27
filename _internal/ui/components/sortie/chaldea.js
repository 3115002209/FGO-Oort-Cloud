// 出击: a team read from Chaldea, and the servant list brought up to date (检测新从者).
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { call } from '../../core/api.js';
import { notice, store, t } from '../../core/app.js';
import { grandSettings, simCeAt, simCesAt } from '../../core/team.js';
import { applyShareSteps, defaultsFor, regroupWaves } from '../../core/sim.js';
import { choiceOf, colourOfPick } from '../../core/choices.js';
import { Modal } from '../modal.js';
import { picturesFor } from '../support.js';
import { faceUrl, formArt, servantOf } from '../../core/resources.js';
import { PlanList } from './panels.js';

// 导入 Chaldea: a Laplace share's 编队, support CEs, mystic code and plan,
// shown before they replace the team's (witchalice_app/chaldea.py).
const CHALDEA_WAIT = 30000;

/**
 * A share's turns put into waves by the battle simulator (core/sim.js regroupWaves): the share doesn't
 * say where each wave ends, and the import gives one turn to each wave but the last.  Only when it has
 * more turns than waves; the import's plan stays when the data can't be had.  Returns the preview,
 * its plan regrouped and the warning saying so.  The share's choices (a skill's option, an NP colour)
 * go into the plan as the steps' options, and its selected ally as a step's target where the skill aims
 * at one (applyShareSteps), so a run answers those dialogs; a choice whose dialog isn't known stays in
 * sim.choices, for 战斗模拟.
 */
async function regroupShare(got, server) {
  const parts = got?.team;
  const warn = got?.preview?.warnings?.find((m) => m.code === 'moreTurns');
  const selected = (parts?.plan?.waves ?? []).some((w) => (w.turns ?? []).some((x) => (x.do ?? []).some((s) => s?.selected)));
  if (!parts?.plan || (!warn && !parts.choices && !selected)) return got;
  const team = { ...parts, server, sim: { units: parts.units ?? [], ceIds: parts.ceIds ?? {}, ...(parts.choices ? { choices: parts.choices } : {}),
    ...(typeof parts.roll === 'number' ? { roll: parts.roll } : {}) } };
  const names = Array.from({ length: 6 }, (_, i) => team.servants?.[i] ?? null);
  try {
    const data = await call('sim.team', {
      server, quest: team.quest?.id ?? null, war: team.quest?.war ?? null, servants: names.filter(Boolean),
      ces: [...new Set(names.flatMap((_, i) => simCesAt(team, i)))], mc: team.master?.equip ?? null, ceIds: team.sim.ceIds,
    });
    if (!data?.quest) return got;
    const settings = names.map((name, i) => (name && data.servants?.[name]
      ? { ...defaultsFor(data.servants[name], null), ...grandSettings(team, i), ce: simCeAt(team, i), ...(team.sim.units[i] ?? {}) } : {}));
    const grouped = warn ? regroupWaves({ team, data, settings, colourOf: colourOfPick }) : parts.plan;
    const counts = grouped.waves.map((w) => w.turns.length);
    const warnings = got.preview.warnings.map((m) => (m === warn ? { code: 'regrouped', turns: warn.turns, waves: warn.waves, split: counts.join('/') } : m));
    const { plan, choices } = applyShareSteps({ team: { ...team, plan: grouped }, data, settings, colourOf: colourOfPick }, choiceOf, colourOfPick);
    const next = { ...parts, plan };
    if (choices) next.choices = choices; else delete next.choices;
    // a choice no option could say (its dialog isn't in choices.js): 战斗模拟 has it, a run will meet the dialog
    if (choices) warnings.push({ code: 'choicesLeft', n: (choices.acts?.length ?? 0) + (choices.tds?.length ?? 0) });
    return { ...got, team: next, preview: { ...got.preview, warnings } };
  } catch {
    return got;
  }
}

export function ChaldeaDialog({ team, onApply, onClose }) {
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [got, setGot] = useState(null);
  const data = picturesFor(team);
  const read = async () => {
    const text = link.trim();
    if (!text || busy) return;
    setBusy(true);
    setGot(null);
    try {
      // the program gives up on the Chaldea server in 12 s; this is for an answer that never comes back at all
      const pv = await call('chaldea.preview', { link: text, server: team.server }, { timeout: CHALDEA_WAIT });
      setGot({ ...(await regroupShare(pv, team.server ?? 'CH')), link: text });
    } catch (e) {
      setGot({ failed: e.key === 'error.api.timeout' ? { code: 'timeout', s: CHALDEA_WAIT / 1000 } : { code: 'call', reason: e.message }, link: text });
    } finally {
      setBusy(false);
    }
  };
  const pv = got?.preview;
  const fresh = got && got.link === link.trim();
  const msg = (m, kind) => t(`chaldea.${kind}.${m.code}`, m);
  return html`
    <${Modal} title=${t('chaldea.title')} onClose=${onClose} wide=${true}
      actions=${html`<span class="muted hint">${t('chaldea.replaces')}</span><span class="grow"></span>
        <button class="btn" onClick=${onClose}>${t('run.cancel')}</button>
        <button class="btn primary" disabled=${busy || !fresh || !got?.team} onClick=${() => onApply(got)}>${t('chaldea.apply')}</button>`}>
      <form class="picker-search" onSubmit=${(e) => { e.preventDefault(); read(); }}>
        <input value=${link} spellcheck="false" autofocus placeholder=${t('chaldea.placeholder')} aria-label=${t('chaldea.link')}
               onInput=${(e) => setLink(e.currentTarget.value)} />
        <button class="btn" type="submit" disabled=${busy || !link.trim()}>${t(busy ? 'chaldea.reading' : 'chaldea.read')}</button>
      </form>
      <p class="muted hint">${t('chaldea.hint')}</p>
      ${got?.failed && html`<ul class="cd-msgs is-error"><li>${msg(got.failed, 'fail')}</li></ul>`}
      ${pv && html`
        <div class="cd">
          <div class="cd-quest">
            <b>${pv.quest.name || (pv.quest.id ? t('chaldea.questId', { id: pv.quest.id }) : t('chaldea.noQuest'))}</b>
            <span class="muted">${[pv.quest.warName, pv.quest.waves && t('chaldea.waves', { n: pv.quest.waves }),
              pv.source.author && t('chaldea.author', { name: pv.source.author }),
              pv.source.up != null && t('chaldea.votes', { up: pv.source.up, down: pv.source.down || 0 })].filter(Boolean).join(' · ')}</span>
          </div>
          ${pv.errors.length > 0 && html`<ul class="cd-msgs is-error">${pv.errors.map((m) => html`<li>${msg(m, 'error')}</li>`)}</ul>`}
          <div class="cd-team">
            ${pv.servants.map((s, i) => {
              if (!s) return html`<div class="cd-svt is-empty"><span class="cd-no">${i + 1}</span><span class="muted">${t('run.emptyPlace')}</span></div>`;
              const sv = servantOf(data, s.name);
              return html`
                <div class=${'cd-svt' + (s.support ? ' is-support' : '') + (s.name ? '' : ' is-missing')}>
                  <span class="cd-no">${i + 1}</span>
                  ${sv ? html`<img src=${faceUrl(sv, formArt(sv, s.limit))} alt="" loading="lazy" />` : html`<span class="cd-face-none">?</span>`}
                  <div class="cd-svt-text">
                    <b title=${s.name ?? ''}>${s.name ?? t('chaldea.gameId', { id: s.id })}</b>
                    <span class="cd-tags">
                      ${s.support && html`<span class="tag gold">${t('bond.support')}</span>`}
                      ${s.grand && html`<span class="tag">${t('chaldea.grand')}</span>`}
                    </span>
                    ${[[s.level && `Lv${s.level}`, s.np && t('chaldea.np', { n: s.np }), s.fou != null && s.fou !== 1000 && t('chaldea.fou', { n: s.fou })],
                       [s.skills.length && t('chaldea.skills', { v: s.skills.join('/') })],
                       [s.appends?.some(Boolean) && t('chaldea.appends', { v: s.appends.map((n) => n || 0).join('/') })],
                       [s.ces.join('、')],
                       [s.ces.length && s.ceLevel && `Lv${s.ceLevel}`, s.ces.length && s.ceMlb && t('chaldea.ceMlb')]]
                      .map((line) => line.filter(Boolean).join(' · ')).filter(Boolean)
                      .map((line) => html`<span class="muted" title=${line}>${line}</span>`)}
                  </div>
                </div>`;
            })}
          </div>
          <dl class="kv">
            <dt>${t('run.master')}</dt>
            <dd>${pv.master.known ? `${pv.master.name}${pv.master.level ? ` Lv${pv.master.level}` : ''}` : t('chaldea.keepMaster')}</dd>
            <dt>${t('bond.support')}</dt>
            <dd>${pv.servants.find((s) => s?.support)?.name ?? t('support.first')}
              ${pv.support.ces.map((c) => html` <span class=${'tag ' + (c.ok ? 'gold' : 'is-bad')} title=${t(c.ok ? 'chaldea.ceOk' : 'chaldea.ceMissing')}>
                ${c.slot && t('run.grand.' + c.slot) + '：'}${c.name}</span>`)}</dd>
          </dl>
          <h3 class="cd-head">${t('run.sequence')}</h3>
          ${pv.plan && got.team?.plan
            ? html`<${PlanList} waves=${got.team.plan.waves} names=${got.team.servants} data=${data} master=${got.team.master} />`
            : html`<p class="muted hint">${t('chaldea.noPlan')}</p>`}
          ${pv.warnings.length > 0 && html`<ul class="cd-msgs">${pv.warnings.map((m) => html`<li>${msg(m, 'warn')}</li>`)}</ul>`}
        </div>`}
    </${Modal}>`;
}

// 检测新从者: servants on the JP server the data doesn't know yet, added with
// their pictures to WitchGO's own folder (witchalice_app/servant_update.py).
export function ServantsDialog({ onClose }) {
  const [found, setFound] = useState(null);         // {known, new} or {failed}
  const [names, setNames] = useState({});
  const [chosen, setChosen] = useState({});
  const [started, setStarted] = useState(false);
  const before = useRef(null);                      // the last update before this dialog's install
  const update = store.state.value.servantUpdate;
  const check = async () => {
    setFound(null);
    try {
      const got = await call('servants.check');
      setFound(got);
      if (got.new) {
        setNames(Object.fromEntries(got.new.map((x) => [x.id, x.name])));
        setChosen(Object.fromEntries(got.new.map((x) => [x.id, true])));
      }
    } catch (e) {
      setFound({ failed: { code: 'call', reason: e.message } });
    }
  };
  useEffect(() => { check(); }, []);
  const done = started && update?.done && update !== before.current ? update.results : null;
  const working = started && !done;
  const items = (found?.new ?? []).filter((x) => chosen[x.id]).map((x) => ({ id: x.id, name: (names[x.id] ?? '').trim() }));
  const install = async () => {
    before.current = update;
    setStarted(true);
    try { await call('servants.install', { items }); } catch (e) { setStarted(false); notice.value = { key: e.key, detail: e.detail }; }
  };
  const msg = (m) => t('servants.' + m.code, m);
  return html`
    <${Modal} title=${t('servants.title')} onClose=${() => { if (!working) onClose(); }} wide=${true}
      actions=${html`<span class="muted hint">${t('servants.where')}</span><span class="grow"></span>
        ${done
          ? html`<button class="btn primary" onClick=${onClose}>${t('bond.close')}</button>`
          : html`<button class="btn" disabled=${working} onClick=${onClose}>${t('run.cancel')}</button>
              <button class="btn primary" disabled=${working || !items.length || items.some((x) => !x.name)} onClick=${install}>
                ${t('servants.add', { n: items.length })}</button>`}`}>
      <p class="muted hint">${t('servants.hint')}</p>
      ${!found && html`<p class="muted">${t('servants.checking')}</p>`}
      ${found?.failed && html`<ul class="cd-msgs is-error"><li>${msg(found.failed)}</li></ul>
        <button class="btn small" onClick=${check}>${t('servants.again')}</button>`}
      ${found?.new && found.new.length === 0 && html`<p>${t('servants.none', { known: found.known })}</p>`}
      ${found?.new?.length > 0 && !done && html`
        <p>${t('servants.found', { n: found.new.length, known: found.known })}</p>
        <table class="servant-new">
          <thead><tr><th></th><th>No.</th><th>${t('servants.jpName')}</th><th>${t('servants.name')}</th><th>${t('servants.cls')}</th></tr></thead>
          <tbody>
            ${found.new.map((x) => html`
              <tr>
                <td><input type="checkbox" checked=${Boolean(chosen[x.id])} disabled=${working} aria-label=${x.jpName}
                           onChange=${(e) => { const on = e.currentTarget.checked; setChosen((c) => ({ ...c, [x.id]: on })); }} /></td>
                <td>${x.no}</td>
                <td>${x.jpName}</td>
                <td><input class="servant-name" value=${names[x.id] ?? ''} disabled=${working} maxlength="40" aria-label=${t('servants.name')}
                           onInput=${(e) => { const v = e.currentTarget.value; setNames((n) => ({ ...n, [x.id]: v })); }} />
                    <small class="muted">${t('servants.source.' + x.nameSource)}</small></td>
                <td>${x.cls} ${'★'.repeat(x.star || 0)}</td>
              </tr>`)}
          </tbody>
        </table>`}
      ${working && html`<p class="muted">${update && !update.done
        ? t('servants.progress', { i: update.index + 1, total: update.total, name: update.name, step: t('servants.step.' + update.step, update) })
        : t('servants.starting')}</p>`}
      ${done && html`
        <ul class="cd-msgs servant-results">
          ${done.map((r) => html`<li class=${r.ok ? 'ok' : 'is-error'}>${r.ok ? t('servants.added', { name: r.name }) : `${r.name ?? r.id ?? ''} ${msg(r.error)}`}</li>`)}
        </ul>`}
    </${Modal}>`;
}
