// 抽卡概率: the chance of a pickup in n draws, as Chaldea's gacha probability
// calculator works it out (binomial, P(=x), P(<x), P(≥x); its rate presets and
// its draw count, 10 for 11), with each term worked in logs so a large number
// of draws doesn't run out of precision.

/** Chaldea's pickup rates (%). */
export const PRESETS = [
  { key: 'svt5', rate: 0.8 },
  { key: 'svt4', rate: 2.1 },
  { key: 'svt5old', rate: 0.7 },
  { key: 'svt4old', rate: 1.5 },
  { key: 'ce5', rate: 2.8 },
  { key: 'ce4', rate: 4.0 },
  { key: 'ce3', rate: 8.0 },
];

const QUARTZ_PER_DRAW = 3;
const PACK = 168;              // quartz in the largest paid pack, Chaldea's "单"
const MAX_DRAWS = 200000;

/** Draws from quartz (every 30 quartz an 11-draw) and summon tickets (one each). */
export function draws(quartz, tickets = 0) {
  const units = Math.floor(Math.max(0, quartz) / QUARTZ_PER_DRAW);
  const x11 = Math.floor(units / 10);
  const left = units - x11 * 10;
  const singles = Math.max(0, Math.floor(tickets));
  return { x11, left, tickets: singles, total: x11 * 11 + left + singles, quartz: units * QUARTZ_PER_DRAW,
    packs: (units * QUARTZ_PER_DRAW) / PACK };
}

/** P(exactly k) for k = 0..n at `rate` (0 < rate < 1), each from the last in logs. */
function distribution(n, rate) {
  const p = new Float64Array(n + 1);
  const odds = Math.log(rate) - Math.log1p(-rate);
  let log = n * Math.log1p(-rate);
  p[0] = Math.exp(log);
  for (let k = 1; k <= n; k += 1) {
    log += Math.log((n - k + 1) / k) + odds;
    p[k] = Math.exp(log);
  }
  return p;
}

/**
 * Rows x = 0..upTo of {x, eq, lt, ge} in percent: P(=x), P(<x), P(≥x).
 * P(≥x) is summed from the top rather than taken as 100 − P(<x), so a small
 * tail keeps its digits.
 */
export function odds(n, ratePct, upTo) {
  if (!(n > 0) || !(ratePct > 0 && ratePct < 100)) return [];
  n = Math.min(Math.floor(n), MAX_DRAWS);
  const p = distribution(n, ratePct / 100);
  const ge = new Float64Array(n + 2);
  for (let k = n; k >= 0; k -= 1) ge[k] = ge[k + 1] + p[k];
  const rows = [];
  let lt = 0;
  for (let x = 0; x <= Math.min(upTo, n); x += 1) {
    rows.push({ x, eq: p[x] * 100, lt: lt * 100, ge: Math.min(1, ge[x]) * 100 });
    lt += p[x];
  }
  return rows;
}

/** Expected copies. */
export const expectation = (n, ratePct) => (n * ratePct) / 100;

/** Chaldea's number format: 4 significant digits, tiny values as exponents, "~100.0" when not quite 100. */
export function fmt(x) {
  if (x === 0) return '0';
  if (x >= 0.01) {
    const s = x.toPrecision(4);
    return s === '100.0' && x !== 100 ? '~' + s : s;
  }
  return x.toExponential(3);
}

/**
 * How an account's own rate reads against the banner rate, for its styling:
 * 'blessed' at 1.5× or more, 'lucky' from 1.1×, 'par' within ±10%,
 * 'unlucky' down to 0.6×, 'cursed' below. null when there is nothing to compare.
 */
const TIERS = [[1.5, 'blessed'], [1.1, 'lucky'], [0.9, 'par'], [0.6, 'unlucky'], [0, 'cursed']];
export function rateTier(ratePct, basePct) {
  if (!(basePct > 0) || !Number.isFinite(ratePct) || ratePct < 0) return null;
  const r = Math.round((ratePct / basePct) * 1e9) / 1e9;   // 1.2 / 0.8 is 1.4999… in doubles
  return TIERS.find(([at]) => r >= at)[1];
}
