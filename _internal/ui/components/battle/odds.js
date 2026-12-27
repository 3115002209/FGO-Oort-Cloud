// 战斗计划 (components/battle.js): an NP and the odds, as the plan shows them.  An NP's colour and gauge,
// what 战斗模拟 says of a place's NP, the crit stars and the enemies after the chain; the card rules the
// shuffles try, and a Wave's verdict over them.  (useOdds, which runs the shuffles, stays in battle.js: its
// worker's URL is relative to that file.)
import { FormulaDialog, showFormula } from '../formula.js';
import { useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { t } from '../../core/app.js';
import { fmt, pct } from '../sim.js';
import { killChance } from '../../core/sim.js';
import { servantOf } from '../../core/resources.js';
import { isCard } from '../../core/team.js';

const COLOURS = { B: 'buster', A: 'arts', Q: 'quick' };
export const NP_CARD = { 1: 'arts', 2: 'buster', 3: 'quick' };     // an NP's card as Atlas numbers it

/** NP frame colour at a field place: the live NP's card (tdTypeChange or the transform form), else the static letter. */
export function shownNp(servant, place, live) {
  return live?.[place - 1] ?? COLOURS[servant?.np] ?? null;
}

// What 战斗模拟 says of one place's NP: damage per enemy hit, kills and refund, or that it won't fire.
export function SlotSim({ r }) {
  const [formulaOf, setFormulaOf] = useState(null);       // the formula dialog, open on this enemy's hit (显示伤害公式)
  const it = r?.avg;
  if (!it) return null;
  if (it.unknown) return null;                 // bare auto card: hand unknown, no damage row
  if (it.barred) return html`<span class="bt-slot-sim is-low">${t('sim.npBarred')}</span>`;
  if (it.low) return html`<span class="bt-slot-sim is-low">${t('sim.npLow', { n: pct(it.gauge) })}</span>`;
  if (it.sealed) {
    const key = it.sealed === 'donotNoble' ? 'sim.npSealed.donotNoble' : 'sim.npSealed.donotAct';
    return html`<span class="bt-slot-sim is-low">${t(key)}</span>`;
  }
  if (it.missing || it.noData) return null;
  // the wave was already cleared: the NP isn't fired and keeps its gauge (Laplace)
  if (it.kept) return html`<span class="bt-slot-sim is-low">${t('sim.ov.npKept', { n: Math.round(it.gauge ?? 0) })}</span>`;
  const targets = it.targets ?? [];
  if (it.noTarget && !targets.length && !(it.deaths ?? []).length) {
    return html`<span class="bt-slot-sim"><b>${t('sim.noTarget')}</b></span>`;
  }
  const byN = (roll, n) => (roll?.targets ?? []).find((y) => y.n === n);
  const kills = targets.map((x) => killChance(byN(r.low, x.n), byN(r.high, x.n)));
  const shortName = (name) => {
    const s = (name ?? '').trim();
    if (!s) return '';
    return [...s].length > 4 ? [...s].slice(0, 4).join('') : s;
  };
  const rows = targets.length
    ? targets.map((x) => {
        const lo = byN(r.low, x.n)?.damage;
        const hi = byN(r.high, x.n)?.damage;
        const range = lo != null && hi != null ? `${fmt(lo)}～${fmt(hi)}` : '';
        const label = shortName(x.name) ? `${x.n}.${shortName(x.name)}` : String(x.n);
        const tip = [x.name, range].filter(Boolean).join(' · ') || undefined;
        return html`<span class="bt-slot-sim-row" title=${tip}>
          <em>${label}</em><b>${fmt(x.damage)}</b>
        </span>`;
      })
    : html`<b class="bt-slot-sim-empty">—</b>`;
  const isCard = it.kind === 'card';
  const killTxt = kills.length ? ` · ${kills.filter((k) => k === 'sure').length}${kills.some((k) => k === 'maybe') ? '~' : ''}/${kills.length} ${t('sim.killsShort')}` : '';
  const isExtra = it.kind === 'extra' || it.card === 'extra';
  const starTxt = it.stars > 0 ? ` · ${t('sim.stars', { n: it.stars })}` : '';
  const meta = isCard || isExtra
    ? `${isExtra ? t('battle.extra') : (it.card ? t('crit.colour:' + it.card) : '')}${it.critChance != null ? ' · ' + t('battle.critChance', { p: Math.round(it.critChance * 100) })
      : it.crit ? ' · ' + t('battle.critOn') : ''}${it.code ? ' · ' + it.code : ''}${it.refund > 0 ? ' · +' + pct(it.refund) : ''}${starTxt}${killTxt}`
    : `OC${it.oc}${it.refund > 0 ? ' · +' + pct(it.refund) : ''}${killTxt}${(it.deaths ?? []).length ? ' · ' + t('sim.ov.deaths', { n: it.deaths.length }) : ''}`;
  return html`
    <span class="bt-slot-sim ${isCard || isExtra ? 'is-card' : ''} ${it.crit ? 'is-crit' : ''} ${isExtra ? 'is-extra' : ''}">
      ${rows}
      <small class="bt-slot-sim-meta">${meta}</small>
      ${showFormula.value && targets.some((x) => x.formula) && html`<button type="button" class="bt-formula-btn" title=${t('sim.formula.open')}
        onClick=${(e) => { e.stopPropagation(); setFormulaOf({ n: targets[0].n }); }}><i>ƒ</i>${t('sim.formula.short')}</button>`}
      ${formulaOf && html`<${FormulaDialog} r=${r} n=${formulaOf.n} who=${it.name ?? ''} onClose=${() => setFormulaOf(null)} />`}
    </span>`;
}

// The crit stars this turn's cards are chosen with (after its skills, as the game's ★ counter shows
// them), as 战斗模拟 works them out: the middle roll's, the lowest and highest roll's in the hint.
export function StarsNow({ st }) {
  const n = st?.avg?.stars;
  if (n == null) return null;
  const one = (x) => Math.round(x * 10) / 10;
  const lo = st.low?.stars ?? n;
  const hi = st.high?.stars ?? n;
  const range = one(lo) !== one(hi) ? t('battle.starsNowRange', { lo: one(lo), hi: one(hi) }) : '';
  return html`<span class=${'k-pill pl-stars' + (n > 0 ? '' : ' is-none')} title=${t('battle.starsNowHint') + range}>
    ★ ${t('battle.starsNow', { n: one(n) })}</span>`;
}

// The enemies once the chain is over, as 战斗模拟 sees them.
export function ChainAfter({ st }) {
  if (!st) return null;
  if (!st.avg) return html`<p class="sim-after is-none">${t('sim.notReached')}</p>`;
  const verdict = st.low?.cleared ? 'sure' : st.lucky?.cleared ? 'crits' : st.high?.cleared ? 'maybe' : 'no';
  const p = Math.round((st.lucky?.critOdds ?? 0) * 100);
  return html`
    <div class="sim-after">
      <span class="sim-after-verdict is-${verdict}">${t('sim.turn.' + verdict, { p })}</span>
      ${st.avg.end.hp.map((e) => {
        const lo = st.low?.end?.hp?.find((x) => x.n === e.n);
        const hi = st.high?.end?.hp?.find((x) => x.n === e.n);
        const kill = lo && lo.hp <= 0 ? 'sure' : hi && hi.hp <= 0 ? 'maybe' : 'no';
        return html`<span class="sim-after-foe is-${kill}" title=${`${e.name} · ${fmt(lo?.hp)}–${fmt(hi?.hp)}`}>
          ${e.n}. ${e.name} <b>${kill === 'no' ? fmt(e.hp) : kill === 'sure' ? '✓' : '~'}</b></span>`;
      })}
      ${(st.avg.came ?? []).length > 0 && html`<span class="sim-after-came">${t('sim.came', { n: st.avg.came.length })}</span>`}
      ${st.avg.artsChain && html`<span class="sim-after-chain">${t('sim.artsChain')}</span>`}
      ${(st.avg.hand ?? []).length > 0 && html`
        <span class="sim-after-hand ${st.avg.handLock ? 'is-lock' : ''}" title=${st.avg.handLock ? t('sim.handLock') : t('sim.hand')}>
          ${st.avg.hand.map((c) => html`<i class=${'is-' + (c.colour ?? 'arts')}></i>`)}
          ${st.avg.handLock && html`<b>${t('sim.handLockShort')}</b>`}
        </span>`}
    </div>`;
}

// A servant's NP gauge as the game draws it under the HP: NP at the bar's left, the per cent over
// its right end, and past 100% the gauge filling again in the next layer's colour (to 300%).
export function Gauge({ value, low }) {
  if (value == null) return null;
  const layers = [0, 1, 2].map((n) => Math.max(0, Math.min(100, value - n * 100)));
  return html`
    <span class="bt-gauge ${value >= 100 ? 'is-full' : ''} ${value > 100 ? 'is-over' : ''} ${low ? 'is-low' : ''}" title=${t('sim.gauge', { n: pct(value) })}>
      <b class="bt-lab">NP</b><em class="bt-num">${Math.floor(value)}%</em>
      <span class="bt-gauge-bar">${layers.map((w, n) => w > 0 && html`<i class=${`is-l${n + 1}`} style=${`width: ${w}%`}></i>`)}</span>
    </span>`;
}

export function chainKind(places, front, data, np = null) {
  const colours = places.map((p) => (p.kind === 'np' ? shownNp(servantOf(data, front[p.servant - 1]), p.servant, np) : p.colour));
  const owners = places.map((p) => (p.kind === 'np' ? p.servant : p.owner));
  if (colours.every((c) => c && c === colours[0])) return { kind: colours[0], label: t('battle.chainKind.' + colours[0]) };
  if (owners.every((o) => o && o === owners[0])) return { kind: 'brave', label: t('battle.chainKind.brave') };
  return null;
}

// the four the free slots offer first (the rest under "More rules"), and every rule the shuffles try
export const MAIN_RULES = [['auto', 'auto'], ['np-first', 'damage'], ['goal:charge', 'charge'], ['goal:stars', 'stars']];
export const ODDS_RULES = ['auto', 'np-first', 'goal:charge', 'goal:stars', 'brave-chain', 'colour:buster', 'colour:arts', 'colour:quick', 'spread'];
export const ODDS_DEALS = 60;
export const TRY_RULES = ['colour:buster', 'colour:arts', 'colour:quick', 'brave-chain'];      // the chains a fallback list may try

/** A Wave's verdict from the plan's runs over many shuffles, where they are in: ✓ at 90%+, ✗ at 10% or less. */
export function shuffled(verdict, share) {
  if (!verdict || share == null || verdict.kind === 'unknown') return verdict;
  return { ...verdict, kind: share >= 0.9 ? 'sure' : share <= 0.1 ? 'no' : 'maybe', share };
}
