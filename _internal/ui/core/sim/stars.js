// 战斗模拟 (ui/core/sim.js): Crit stars and command codes: how many stars a turn deals and how likely each crit is to land.

import { mulberry32, STAR_BONUS, STAR_CARD_MAX, STAR_DEAL_MAX, STAR_DEALS } from './rules.js';

// ------------------------------------------------------------- crit stars, command codes
/** A command code's functions (its one skill's), each with its value. */
export const codeFuncs = (code) => (code?.skills ?? []).flatMap((s) => s.functions ?? []);
// buffs on a card that raise its damage: the code worth playing last when two cards of a colour are planned
const CODE_DAMAGE = new Set(['upCriticaldamage', 'upCommandall', 'upCommandatk', 'upDamage', 'upAtk', 'upDamageIndividualityActiveonly']);
export function codeWorth(code) {
  let v = 0;
  for (const f of codeFuncs(code)) if (CODE_DAMAGE.has(f.buff?.type)) v += f.svals?.[0]?.Value ?? 0;
  return v;
}
/** The NP a code's attack trigger gives its own servant (花の魔術師: 10%, ×100 as the data has it): with equal
 *  damage, the card of a colour to play (a later NP fires on its refund, share 50361) */
export function codeCharge(code) {
  let v = 0;
  for (const s of Object.values(code?.funcSkills ?? {})) {
    for (const f of s.functions ?? []) if (f.type === 'gainNp' && f.target === 'self') v += f.svals?.[0]?.Value ?? 0;
  }
  return v;
}

// crit chances by stars held and the hand's pulls, kept between runs (the planner asks the same many times)
const STAR_MEMO = new Map();

/**
 * Deal `stars` (expected: a fraction is a chance of one more) to cards with `pulls` (before the
 * random bonus), STAR_DEALS times with a fixed seed: each card's mean crit chance, and the mean
 * chance that all of `want` (indexes into pulls) crit together.  A fraction weighs the deals of the
 * whole stars below and above it (what a coin for the one more comes to, without its noise), so the
 * deals are kept by whole stars and the planner's many fractions find them.
 */
export function dealStars(stars, pulls, want) {
  const whole = Math.min(STAR_DEAL_MAX, Math.floor(stars));
  const frac = whole >= STAR_DEAL_MAX ? 0 : stars - Math.floor(stars);
  const pullKey = pulls.map((x) => Math.round(x)).join(',');
  const lo = dealWhole(whole, pullKey, pulls, want);
  if (frac < 0.005) return lo;
  const hi = dealWhole(whole + 1, pullKey, pulls, want);
  if (frac > 0.995) return hi;
  return { chance: lo.chance.map((x, i) => x * (1 - frac) + hi.chance[i] * frac), all: lo.all * (1 - frac) + hi.all * frac };
}

/** dealStars for a whole number of stars `n`, kept (STAR_MEMO). */
function dealWhole(n, pullKey, pulls, want) {
  const key = `${n}|${pullKey}|${want.join(',')}`;
  if (STAR_MEMO.has(key)) return STAR_MEMO.get(key);
  // the same draws in the same order every time, with the per-deal arrays reused
  const rng = mulberry32(20240613);
  const m = pulls.length;
  const mean = new Array(m).fill(0);
  const weight = new Array(m).fill(0);
  const got = new Array(m).fill(0);
  let all = 0;
  for (let d = 0; d < STAR_DEALS; d++) {
    for (let i = 0; i < m; i++) {
      const x = pulls[i];
      let r = rng();
      let w = x;
      for (let j = 0; j < STAR_BONUS.length; j++) {
        const p = STAR_BONUS[j][1];
        if (r < p) { w = x + STAR_BONUS[j][0]; break; }
        r -= p;
      }
      weight[i] = w;
      got[i] = 0;
    }
    for (let k = 0; k < n; k++) {
      let total = 0;
      for (let i = 0; i < m; i++) if (got[i] < STAR_CARD_MAX) total += weight[i];
      if (total <= 0) break;
      let r = rng() * total;
      let i = 0;
      for (; i < m; i++) {
        if (got[i] >= STAR_CARD_MAX) continue;
        if (r < weight[i]) break;
        r -= weight[i];
      }
      if (i >= m) { i = 0; while (i < m && got[i] >= STAR_CARD_MAX) i += 1; if (i >= m) i = -1; }
      got[i] += 1;
    }
    let together = 1;
    for (let i = 0; i < m; i++) mean[i] += Math.min(1, got[i] / STAR_CARD_MAX);
    for (const i of want) together *= Math.min(1, got[i] / STAR_CARD_MAX);
    all += together;
  }
  const out = { chance: mean.map((x) => x / STAR_DEALS), all: all / STAR_DEALS };
  if (STAR_MEMO.size > 5000) STAR_MEMO.clear();
  STAR_MEMO.set(key, out);
  return out;
}
