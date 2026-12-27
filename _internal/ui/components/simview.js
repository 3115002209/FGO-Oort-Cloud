// 模拟总览: the battle page's third view (styles/plan.css, so-*).  The whole
// plan as 战斗模拟 works it through the team's quest, one card per Wave:
// whether it is cleared (sure at the lowest roll, luck only at the highest),
// each enemy's HP against the damage it takes at the lowest and highest
// roll, and each turn the simulation plays with its NPs, their NP refund and
// the steps it skips.  Beside it the quest, each place's settings and what
// the simulation leaves out.  It reads only sim.result (core/sim.js): there is
// no breakdown of buffs, so none is shown.
import { useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { t } from '../core/app.js';
import { faceUrl, servantOf } from '../core/resources.js';
import { AtlasUpdate, SimSettings, enemyClassUrl, fmt, pct, waveVerdict } from './sim.js';
import { QuestDialog, questText } from './quest.js';
import { Pop } from './pop.js';

/** Damage each enemy takes over the Wave at one roll, and whether it dies: Map n -> {dealt, killed}. */
function dealtIn(run, w) {
  const out = new Map();
  for (const turn of run?.waves?.[w]?.turns ?? []) {
    for (const hit of turn.chain ?? []) {
      for (const x of hit.targets ?? []) {
        const now = out.get(x.n) ?? { dealt: 0, killed: false };
        now.dealt += Math.max(0, x.damage ?? 0);
        now.killed ||= Boolean(x.killed) || (x.hpAfter != null && x.hpAfter <= 0);
        out.set(x.n, now);
      }
      // an NP's instant death kills with no damage (芦屋道满's)
      for (const x of hit.deaths ?? []) {
        const now = out.get(x.n) ?? { dealt: 0, killed: false };
        now.killed = true;
        now.death = true;
        out.set(x.n, now);
      }
    }
  }
  // the HP each is left with as the Wave's last turn played ends: more than its HP less the damage can go
  // (a minion falling takes its 本能の警鐘 HP off ノア・ゾーハル, a support NP strips it)
  for (const e of run?.waves?.[w]?.turns?.at(-1)?.end?.hp ?? []) {
    const now = out.get(e.n) ?? { dealt: 0, killed: false };
    now.left = e.hp;
    out.set(e.n, now);
  }
  return out;
}

function Pill({ v, cleared }) {
  if (!v) return null;
  const cls = { sure: 'ok', crits: 'warn', maybe: 'warn', no: 'bad', unknown: '' }[v.kind];
  const p = Math.round((v.odds ?? 0) * 100);
  const text = v.kind === 'sure' ? t('sim.ov.pill.sure', { k: cleared ?? v.turns })
    : v.kind === 'unknown' ? t('sim.ov.pill.unknown')
      : t('sim.ov.pill.' + v.kind, { hp: fmt(v.left), p });
  return html`<span class=${'k-pill so-pill ' + cls} title=${t('sim.wave.' + v.kind, { p })}>${text}</span>`;
}

function Foe({ e, low, high }) {
  const lo = low?.dealt ?? 0;
  const hi = high?.dealt ?? 0;
  const hp = Math.max(1, e.hp ?? 0);
  // the bar is the HP lost, which a falling minion's 本能の警鐘 adds to beyond the damage (ノア・ゾーハル)
  const lost = (x, dealt) => (x?.left != null ? hp - Math.max(0, x.left) : dealt);
  const state = low?.killed ? 'sure' : high?.killed ? 'maybe' : 'no';
  return html`
    <div class=${'so-foe is-' + state}>
      <span class="so-foe-who">
        ${e.className && html`<img src=${enemyClassUrl(e.className)} alt="" onError=${(ev) => { ev.currentTarget.hidden = true; }} />`}
        <b title=${e.name}>${e.name}</b>
        <small class="k-num">HP ${fmt(e.hp)}</small>
      </span>
      <span class="so-dmg" style=${`--lo: ${Math.min(1, lost(low, lo) / hp) * 100}%; --hi: ${Math.min(1, lost(high, hi) / hp) * 100}%`} aria-hidden="true"><i></i><i></i></span>
      <span class="so-foe-end">
        <small class="k-num">${lo === hi ? fmt(lo) : `${fmt(lo)} – ${fmt(hi)}`}</small>
        <small class="so-kill">${state === 'sure' ? t(low?.death ? 'sim.ov.killedDeath' : 'sim.ov.killed') : state === 'maybe' ? t('sim.ov.killMaybe') : t('sim.ov.leftLow', { hp: fmt(Math.max(0, low?.left ?? hp - lo)) })}</small>
      </span>
    </div>`;
}

function Turn({ x, data, art }) {
  const nps = (x.chain ?? []).filter((c) => c.kind === 'np' && !c.missing);
  const cards = (x.chain ?? []).filter((c) => c.kind === 'card' && !c.unknown && !c.missing);
  const refund = cards.reduce((n, c) => n + (c.refund ?? 0), 0);
  const skipped = (x.steps ?? []).filter((s) => s.skipped);
  const why = [...new Set(skipped.map((s) => t('sim.skipped.' + s.skipped, { n: s.left ?? '' })))].join('\n');
  return html`
    <li class="so-turn">
      <span class="so-turn-k">${t('sim.ov.turn', { k: x.k + 1 })}${x.repeat ? html`<small>${t('sim.ov.repeat')}</small>` : ''}${x.waiting ? html`<small>${t('sim.ov.waiting')}</small>` : ''}</span>
      <span class="so-turn-nps">
        ${nps.length === 0 && html`<small class="so-none">${t('sim.ov.noNp')}</small>`}
        ${nps.map((c) => {
          const svt = servantOf(data, c.name);
          return html`
            <span class=${'so-np' + (c.low ? ' is-low' : '')}>
              ${svt && html`<img src=${faceUrl(svt, art(c.name))} alt="" loading="lazy" />`}
              <span>${c.barred ? t('sim.ov.npBarred', { name: c.name }) : c.low ? t('sim.ov.npLow', { name: c.name, n: Math.round(c.gauge ?? 0) }) : t('sim.ov.np', { name: c.name })}</span>
              ${!c.low && c.refund > 0 && html`<small class="k-num">${t('sim.ov.refund', { n: pct(c.refund) })}</small>`}
              ${(c.deaths ?? []).length > 0 && html`<small class="so-death" title=${c.deaths.map((e) => e.name).join('\n')}>${t('sim.ov.deaths', { n: c.deaths.length })}</small>`}
              ${c.kept && html`<small>${t('sim.ov.npKept', { n: Math.round(c.gauge ?? 0) })}</small>`}
            </span>`;
        })}
        ${refund > 0 && html`<small class="so-cards k-num">${t('sim.ov.cardRefund', { n: cards.length, r: pct(refund) })}</small>`}
      </span>
      ${skipped.length > 0 && html`<small class="so-skips" title=${why}>${t('sim.ov.skips', { n: skipped.length })}</small>`}
    </li>`;
}

function WaveCard({ sim, w, data, art, onGo }) {
  const avg = sim.result.avg.waves[w];
  const v = waveVerdict(sim, w);
  const low = dealtIn(sim.result.low, w);
  const high = dealtIn(sim.result.high, w);
  const cleared = avg.cleared ? (avg.turns.at(-1)?.k ?? 0) + 1 : null;
  const planned = sim.result.waves[w]?.planned ?? 0;
  const unreached = planned > 0 && cleared != null && cleared < planned;
  return html`
    <section class="k-card so-wave">
      <header>
        <button type="button" class="so-go" title=${t('sim.ov.open')} onClick=${() => onGo(w, 0)}><h2>${t('teams.wave', { n: w + 1 })}</h2><span aria-hidden="true">›</span></button>
        <small class="k-grow">${t('sim.ov.turns', { planned: planned || 1, used: avg.turns.length })}</small>
        <${Pill} v=${v} cleared=${cleared} />
      </header>
      ${avg.known
        ? html`
          <div class="so-foes">${avg.enemies.map((e) => html`<${Foe} e=${e} low=${low.get(e.n)} high=${high.get(e.n)} />`)}</div>
          ${avg.reserve > 0 && html`<small class="so-reserve">${t('sim.ov.reserve', { n: avg.reserve })}</small>`}`
        : html`<p class="k-note">${t('sim.wave.unknown')}</p>`}
      <ul class="so-turns">${avg.turns.map((x) => html`<${Turn} x=${x} data=${data} art=${art} />`)}</ul>
      ${unreached && html`<small class="so-unreached">${planned - cleared === 1
        ? t('sim.ov.unreachedOne', { k: planned })
        : t('sim.ov.unreached', { from: cleared + 1, to: planned })}</small>`}
    </section>`;
}

function Side({ sim, team, set, data, art }) {
  const [picking, setPicking] = useState(false);
  const waves = sim.result?.avg?.waves ?? [];
  const foes = waves.reduce((n, x) => n + (x.enemies?.length ?? 0) + (x.reserve ?? 0), 0);
  const notes = sim.result?.notes ?? [];
  const missing = [...(sim.data?.missing ?? []), ...(sim.data?.failed ?? [])];
  return html`
    <aside class="so-col" aria-label=${t('sim.settings')}>
      <section class="k-card">
        <div class="so-line">
          <span class="k-grow"><b>${team.quest?.id ? questText(team.quest) : t('sim.pickQuest')}</b>
            ${waves.length > 0 && html`<small>${t('sim.ov.questMeta', { waves: waves.length, foes })}</small>`}</span>
          <button type="button" class="k-btn small" onClick=${() => setPicking(true)}>${t('sim.ov.change')}</button>
        </div>
      </section>
      <section class="k-card">
        <header><h2 class="k-grow">${t('sim.settings')}</h2>
          <${Pop} label=${t('sim.ov.adjust')} cls="k-btn small plain" title=${t('sim.settingsHint')}>
            <${SimSettings} sim=${sim} team=${team} set=${set} />
          </${Pop}></header>
        ${sim.settings.map((s, i) => {
          if (!s) return null;
          const name = team.servants[i];
          const svt = servantOf(data, name);
          return html`
            <div class="so-line so-unit">
              ${svt ? html`<img src=${faceUrl(svt, art(name))} alt="" loading="lazy" />` : html`<i></i>`}
              <span class="k-grow">${name}
                <small>${t('sim.ov.unit', { level: s.level, np: s.np, fou: fmt(s.fou) })}</small>
                <small>${t('sim.ov.unit2', { skills: (s.skills ?? []).join('/'), ce: s.ce ? s.ce + (s.ceMlb !== false ? ` · ${t('sim.mlb')}` : '') : t('sim.noCe') })}</small></span>
              ${s.support && html`<span class="so-from is-support">${t('sim.from.support')}</span>`}
              ${s.from !== 'support' && html`<span class=${'so-from is-' + s.from}>${t('sim.from.' + s.from)}</span>`}
            </div>`;
        })}
      </section>
      <section class="k-card">
        <header><h2>${t('sim.notes')}</h2></header>
        <ul class="so-notes">
          <li>${t('sim.cardsNote')}</li>
          ${missing.map((m) => html`<li class="is-bad">${t('sim.missing', { name: m.name ?? (m.kind === 'quest' ? questText(team.quest) : m.kind) })}</li>`)}
          ${(sim.data?.stale ?? []).map((m) => html`<li class="is-bad">${t('sim.stale', { name: m.name ?? (m.kind === 'quest' ? questText(team.quest) : m.kind) })}</li>`)}
          ${notes.map(([code, args]) => html`<li>${t('sim.note.' + code, args)}</li>`)}
        </ul>
      </section>
      ${picking && html`<${QuestDialog} team=${team} device=${null} onClose=${() => setPicking(false)}
        onPick=${(q) => { set(['quest'], q ?? undefined); setPicking(false); }} />`}
    </aside>`;
}

/** The overview, or what it needs first: the simulation on, a quest, the game data. */
export function SimOverview({ sim, team, set, data, art, onGo }) {
  const [picking, setPicking] = useState(false);
  const ask = (text, action) => html`
    <div class="so-ask">
      <p>${text}</p>${action}
      ${picking && html`<${QuestDialog} team=${team} device=${null} onClose=${() => setPicking(false)}
        onPick=${(q) => { set(['quest'], q ?? undefined); setPicking(false); }} />`}
    </div>`;
  if (!sim?.on) return ask(t('sim.ov.off'), html`<button type="button" class="k-btn primary" onClick=${() => sim.setOn(true)}>${t('sim.ov.turnOn')}</button>`);
  if (!team.quest?.id) return ask(t('sim.ov.noQuest'), html`<button type="button" class="k-btn primary" onClick=${() => setPicking(true)}>${t('sim.pickQuest')}</button>`);
  const server = team.server ?? 'CH';
  if (sim.error) return ask(t(sim.error.key ?? 'sim.failed'), html`<button type="button" class="k-btn" onClick=${sim.retry}>${t('sim.retry')}</button>
    <${AtlasUpdate} server=${server} />`);
  // the team's data is there but not the quest's (not downloaded yet: tools/atlas.py, or the button)
  if (sim.data && !sim.data.quest && [...(sim.data.missing ?? []), ...(sim.data.failed ?? [])].some((m) => m.kind === 'quest')) {
    return ask(t('sim.ov.noQuestData'), html`<${AtlasUpdate} server=${server} primary=${true} />`);
  }
  if (!sim.result) return ask(t('sim.loading'), null);
  const waves = sim.result.avg.waves;
  return html`
    <div class="so-body">
      <div class="so-main">${waves.map((_, w) => html`<${WaveCard} sim=${sim} w=${w} data=${data} art=${art} onGo=${onGo} />`)}</div>
      <${Side} sim=${sim} team=${team} set=${set} data=${data} art=${art} />
    </div>`;
}
