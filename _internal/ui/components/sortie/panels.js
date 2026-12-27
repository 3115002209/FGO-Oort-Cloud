// 出击: under the 编队: 御主 with AP, the quest and the 战斗 plan in a line each.
import { useEffect, useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { call } from '../../core/api.js';
import { run, store, t } from '../../core/app.js';
import { GRAND_PARTY, PARTIES, cardRule, handCondition, npsOf, planLineups, stepMark, stepText, supportWithoutPlace } from '../../core/team.js';
import { isPillarQuest } from '../../core/sim/pillar.js';
import { questName, questText } from '../quest.js';
import { picturesFor } from '../support.js';
import { masterFaceUrl, masterSkills, skillUrl, stepIcon } from '../../core/resources.js';
import { busy, partyText } from './view.js';

const AP_SECONDS = 300;
const SGT = 8 * 3600;

// ------------------------------------------------------------- the deck
function apNow(r, now) {
  if (!r) return null;
  const gained = Math.floor((now / 1000 - r.at) / AP_SECONDS);
  const ap = Math.min(r.max, r.ap + Math.max(0, gained));
  const full = ap >= r.max ? 0 : r.at + (r.max - r.ap) * AP_SECONDS;
  return { ap, max: r.max, full };
}

// Times are shown in Singapore time (UTC+8), as the old program did.
function sgtTime(epoch) {
  const d = new Date((epoch + SGT) * 1000);
  const day = Math.floor((epoch + SGT) / 86400) - Math.floor((Date.now() / 1000 + SGT) / 86400);
  const when = day === 0 ? t('run.today') : day === 1 ? t('run.tomorrow') : `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
  return `${when} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** The AP reading to count on: the device's own (read this session, or kept from before a restart when the
 *  device was found); else, with no device found (the emulator not running), the newest one kept in
 *  devices.json (lastAp): the estimate needs no connection, only a reading.  {reading, kept} or null. */
function apReading(device) {
  if (device?.ap) return { reading: device.ap, kept: false };
  const last = store.state.value.connections?.lastAp ?? {};
  if (device) return last[device.id] ? { reading: last[device.id], kept: true } : null;
  const newest = Object.values(last).filter((v) => v && v.at).sort((a, b) => b.at - a.at)[0];
  return newest ? { reading: newest, kept: true } : null;
}

function ApStrip({ device }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const running = busy(device?.task);
  const can = device?.status === 'connected' && !running;
  const got = apReading(device);
  const read = got?.reading ?? null;
  const r = apNow(read, now);
  const master = Object.values(store.state.value.roster?.master ?? {})[0] ?? null;     // from the last results
  const lv = read?.level ?? master?.level;
  const next = master && (!read?.level || master.level === read.level) ? master.next : null;
  return html`
    <div class="hm-apmini">
      <div title=${[t('run.levelTitle'), next != null && t('run.masterNext', { n: next.toLocaleString() })].filter(Boolean).join('\n')}>
        <span>Lv</span><b class=${'k-num' + (lv ? '' : ' is-none')}>${lv ?? '—'}</b>
      </div>
      <div title=${r ? [t('run.apTitle'), t('run.apReadAt', { when: sgtTime(read.at) }), got.kept && device?.status !== 'connected' && t('run.apKept')].filter(Boolean).join('\n')
                     : t(device?.status === 'connected' ? 'run.apEmpty' : 'run.apNotConnected')}>
        <span>AP</span>${r ? html`<b class="k-num">${r.ap}<em>/${r.max}</em></b>` : html`<b class="is-none">—</b>`}
        <button type="button" class="k-link hm-read" disabled=${!can} aria-label=${t('run.apRead')}
                title=${t(running ? 'run.apReadRunning' : can ? 'run.apReadHint' : 'run.notConnected')}
                onClick=${() => run(call('device.readAp', { id: device.id }))}>↻</button>
      </div>
      ${r && html`<span class="k-track"><i style=${`width: ${Math.min(100, (r.ap / r.max) * 100)}%`}></i></span>
        <small>${r.full ? t('run.apFull', { when: sgtTime(r.full) }) : t('run.apIsFull')}</small>`}
    </div>`;
}

export function MasterPanel({ team, edit, locked, open, device }) {
  const data = picturesFor(team);
  const master = team?.master;
  const look = master?.look ?? 0;
  const skills = masterSkills(data, master?.equip) ?? [];
  const codes = Object.keys(data?.masters ?? {});
  // Picture set _1 is the male master, _0 the female one (as in the old program).
  const setLook = (v) => edit((x) => { x.master = { ...x.master, equip: x.master?.equip ?? codes[0], look: v }; });
  return html`
    <aside class="hm-mpanel" aria-label=${t('teams.master')}>
      <small class="hm-mtitle">MASTER</small>
      <button type="button" class="hm-mface" disabled=${locked || !codes.length} title=${t('run.pickMaster')} onClick=${() => open({ kind: 'master' })}>
        ${master?.equip && data ? html`<img src=${masterFaceUrl(master.equip, look)} alt=${master.equip} />` : html`<i>+</i>`}
      </button>
      <div class="k-seg hm-mlook" role="group" aria-label=${t('teams.masterLook')}>
        <button type="button" class=${look === 1 ? 'is-on' : ''} aria-pressed=${String(look === 1)} disabled=${locked || !codes.length} onClick=${() => setLook(1)}>M</button>
        <button type="button" class=${look === 0 ? 'is-on' : ''} aria-pressed=${String(look === 0)} disabled=${locked || !codes.length} onClick=${() => setLook(0)}>F</button>
      </div>
      <select class="plain k-field hm-mcode" value=${master?.equip ?? ''} disabled=${locked} aria-label=${t('teams.master')} title=${master?.equip ?? ''}
              onChange=${(e) => { const v = e.currentTarget.value; edit((x) => { x.master = v ? { equip: v, look } : undefined; }); }}>
        <option value="">${t('teams.masterNone')}</option>
        ${codes.map((c) => html`<option value=${c}>${c}</option>`)}
        ${master?.equip && !codes.includes(master.equip) && html`<option value=${master.equip}>${master.equip}</option>`}
      </select>
      ${skills.length > 0
        ? html`<span class="hm-mskills" title=${t('run.masterSkills')}>${skills.map((icon) => html`<img src=${skillUrl(icon)} alt=${icon} title=${icon} />`)}</span>`
        : html`<small class="is-none">${t('run.noMasterSkills')}</small>`}
      <${ApStrip} device=${device} />
    </aside>`;
}

// The quest the task goes to, the battle type, the game's party, and the 战斗 plan in a line.
export function TaskCard({ team, edit, locked, open, here = false, setHere = null }) {
  const waves = team?.plan?.waves ?? [];
  const turns = waves.reduce((n, w) => n + (w.turns?.length ?? 0), 0);
  const nps = waves.reduce((n, w) => n + (w.turns ?? []).reduce((m, turn) => m + npsOf(turn).length, 0), 0);
  const toPlan = () => { location.hash = '#/teams'; };       // 战斗 shows the same team
  const q = team?.quest;
  return html`
    <section class="k-card hm-task">
      <div class="hm-field is-quest">
        <span>${t('quest.label')}</span>
        <button type="button" class="hm-fval" disabled=${locked || !team} title=${q ? `${questText(q)}\n${t('quest.edit')}` : t('quest.edit')} onClick=${() => open({ kind: 'quest' })}>
          <b class=${'ell' + (q ? '' : ' is-none') + (here ? ' is-skipped' : '')}>${q ? [q.spot, questName(q)].filter(Boolean).join(' · ') || q.warName || q.route : t('quest.none')}</b>
          ${q?.ap != null && html`<em class="hm-ap">AP ${q.ap}</em>`}<i aria-hidden="true">›</i>
        </button>
      </div>
      <label class="hm-field is-edit is-here" title=${t('run.hereHint')}>
        <span>${t('run.here')}</span>
        <span class="k-sw">
          <input type="checkbox" checked=${here} disabled=${locked || !team || !setHere} onChange=${(e) => setHere(e.currentTarget.checked)} /><i></i>
        </span>
      </label>
      <label class="hm-field is-party">
        <span>${t('task.party')}</span>
        <select class="plain k-field" value=${team?.party ?? ''} disabled=${locked} aria-label=${t('task.party')}
                onChange=${(e) => { const v = e.currentTarget.value; edit((x) => { x.party = v === GRAND_PARTY ? v : v ? Number(v) : undefined; if (!v) x.editParty = undefined; }); }}>
          <option value="">${t('task.partyShownShort')}</option>
          <option value=${GRAND_PARTY}>${t('task.partyGrand')}</option>
          ${!isPillarQuest(team?.quest) && Array.from({ length: PARTIES }, (_, k) => html`<option value=${k + 1}>${t('task.partyN', { party: k + 1 })}</option>`)}
        </select>
      </label>
      <label class=${'hm-field is-edit' + (supportWithoutPlace(team) ? ' is-warn' : '')}
             title=${supportWithoutPlace(team) ? t('run.supportNoPlace') : team?.party ? t('run.editPartyHint', { party: partyText(team.party) }) : t('run.editPartyNeedsParty')}>
        <span>${supportWithoutPlace(team) ? '⚠ ' : ''}${t('run.editParty')}</span>
        <span class="k-sw">
          <input type="checkbox" checked=${Boolean(team?.editParty)} disabled=${locked || !team || (!team.party && !team.editParty)}
                 onChange=${() => edit((x) => { x.editParty = x.editParty ? undefined : true; })} /><i></i>
        </span>
      </label>
      <div class="hm-field">
        <span>${t('run.sequence')}</span>
        <button type="button" class="hm-fval" disabled=${!team} title=${t('run.edit')} onClick=${toPlan}>
          <b class=${'ell' + (turns ? '' : ' is-none')}>${turns ? t('run.planSummary', { waves: waves.length, turns, nps }) : t('run.noPlan')}</b><i aria-hidden="true">›</i>
        </button>
      </div>
    </section>`;
}


/** A plan as the old 操作序列 rows: one per turn, at least three waves, each turn's
 * skills as icons, its tags, and whose NP.  导入 Chaldea's preview shows one (出击
 * itself no longer lists the turns; 战斗 does). */
export function PlanList({ waves, names, data, master, onPick = null }) {
  const rows = [];
  const at = planLineups(waves, names);           // who is in each place after the Order Changes so far
  const count = Math.max(3, waves.length);
  for (let w = 0; w < count; w++) {
    const turns = waves[w]?.turns ?? [];
    (turns.length ? turns : [null]).forEach((turn, k) => rows.push({ w, k, turn }));
  }
  return html`
    <div class="seq-list">
      ${rows.map(({ w, k, turn }) => {
        const steps = turn?.do ?? [];
        const nps = turn ? npsOf(turn) : [];
        const waitHand = turn && handCondition(turn);
        const strategy = turn && cardRule(turn) !== 'np-first';
        return html`
          <button type="button" class="seq-row" title=${t('run.waveN', { n: w + 1 })} onClick=${onPick}>
            <span class="seq-no">${k === 0 ? w + 1 : ''}</span>
            <div class="seq-skills">
              ${!turn ? html`<span class="seq-empty">${t('run.notSet')}</span>`
                : steps.length === 0 ? html`<span class="seq-empty">${t('run.noSkills')}</span>`
                : steps.map((step, i) => {
                  const text = stepText(step, at(w, k, i));
                  const icon = stepIcon(step, at(w, k, i), data, master);
                  return icon
                    ? html`<img class=${'seq-icon' + ('master' in step ? ' is-master' : '')} src=${icon} alt=${t(text.key, text.args)} title=${t(text.key, text.args)} />`
                    : html`<span class="seq-mark" title=${t(text.key, text.args)}>${stepMark(step)}</span>`;
                })}
            </div>
            ${waitHand && html`<span class="seq-tag" title=${t('run.ifHand')}>${t('run.condition')}</span>`}
            ${strategy && html`<span class="seq-tag" title=${t('run.strategyHint')}>${t('run.strategy')}</span>`}
            <span class=${'seq-np' + (nps.length ? ' is-on' : '')}>NP ${nps.length ? nps.join(' ') : '—'}</span>
          </button>`;
      })}
    </div>`;
}
