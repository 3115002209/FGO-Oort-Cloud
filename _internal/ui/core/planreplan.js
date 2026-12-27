// Official certification only: when a written plan has a rare hand-deal miss
// (fewer than 10 of 60 deals fail the original order, and those deals clear when
// the planned cards are forced), re-plan the card play order on the deals the
// original order would fail. Already-passing deals keep the original order.
// Auto plan / Party Finder search must not call this (Type 18 and the finder
// search stay unchanged). The trigger is "the original order fails this deal",
// not a hardcoded seed list and not "a named planned card is missing".
import { run, runAt } from './sim/run.js';
import { mulberry32, planRollOf, RANDOM } from './sim/rules.js';
import { chainOf, withChain } from './team.js';

export const PLAY_ORDER_REPLAN_LIMIT = 10;
const COLOURS = ['arts', 'quick', 'buster'];

const clone = (x) => JSON.parse(JSON.stringify(x));
const withPlan = (input, waves, hand) => ({ ...input, hand, team: { ...input.team, plan: { waves } } });

function isCardTok(x) {
  return typeof x === 'string' && (x === 'card' || x.startsWith('card:'));
}

function cardToken(place, colour, crit) {
  const base = `card:${place}:${colour}`;
  return crit === 'crit' ? `${base}:crit` : crit === 'stars' ? `${base}:stars` : base;
}

function slotCrit(tok) {
  if (typeof tok !== 'string' || !tok.startsWith('card:')) return null;
  const flag = tok.split(':')[3];
  return flag === 'crit' || flag === 'stars' ? flag : null;
}

function colourOfHandCard(c) {
  return String(c?.colour ?? c?.card ?? c?.color ?? '').toLowerCase();
}

function handInventory(hand) {
  const counts = new Map();
  const order = [];
  for (const c of hand ?? []) {
    const place = Number(c.place);
    const colour = colourOfHandCard(c);
    if (!place || !COLOURS.includes(colour)) continue;
    const key = `${place}:${colour}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!order.includes(key)) order.push(key);
  }
  order.sort((a, b) => {
    const [pa, ca] = a.split(':');
    const [pb, cb] = b.split(':');
    return Number(pa) - Number(pb) || COLOURS.indexOf(ca) - COLOURS.indexOf(cb);
  });
  return { counts, order };
}

function canBuild(chain, inventory) {
  const used = new Map();
  for (const tok of chain) {
    if (typeof tok !== 'string' || !tok.startsWith('card:')) continue;
    const parts = tok.split(':');
    const key = `${parts[1]}:${parts[2]}`;
    if (!inventory.counts.has(key)) return false;
    used.set(key, (used.get(key) ?? 0) + 1);
    if (used.get(key) > inventory.counts.get(key)) return false;
  }
  return true;
}

/** Named chains that keep the planned NPs in their slots and fill command-card slots from the dealt hand. One-slot changes first, then the full product of card slots. */
function replanCardChains(planned, hand) {
  const chain0 = Array.isArray(planned) ? planned.slice() : [];
  const inv = handInventory(hand);
  const cardIdx = chain0.map((x, i) => (isCardTok(x) ? i : -1)).filter((i) => i >= 0);
  const seen = new Set();
  const out = [];
  const add = (chain) => {
    if (!canBuild(chain, inv)) return;
    const key = JSON.stringify(chain);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(chain);
  };
  for (const i of cardIdx) {
    const crit = slotCrit(chain0[i]);
    for (const key of inv.order) {
      const [place, colour] = key.split(':');
      const tok = cardToken(Number(place), colour, crit);
      if (tok === chain0[i]) continue;
      const chain = chain0.slice();
      chain[i] = tok;
      add(chain);
    }
  }
  if (cardIdx.length >= 2) {
    const options = cardIdx.map((i) => {
      const crit = slotCrit(chain0[i]);
      return inv.order.map((key) => {
        const [place, colour] = key.split(':');
        return cardToken(Number(place), colour, crit);
      });
    });
    const walk = (k, acc) => {
      if (k === cardIdx.length) {
        const chain = chain0.slice();
        cardIdx.forEach((idx, j) => { chain[idx] = acc[j]; });
        add(chain);
        return;
      }
      for (const tok of options[k]) walk(k + 1, acc.concat(tok));
    };
    walk(0, []);
  }
  return out;
}

function runWrittenDeal(input, waves, { seed, roll = 'avg', dealt = true } = {}) {
  const at = roll === 'low' && input.planRoll != null ? planRollOf(input) : RANDOM[roll] ?? RANDOM.avg;
  return run(
    {
      ...withPlan(input, waves, true),
      hand: true,
      dealt,
      crits: input.crits === 'all' ? 'all' : 'roll',
      critSeed: 7919 + seed * 104729,
      rngFactory: () => mulberry32(seed),
    },
    at,
  );
}

function questCleared(result) {
  const waves = result?.waves ?? [];
  return waves.length > 0 && waves.every((w) => w.cleared);
}

function firstFailWave(result) {
  const i = (result?.waves ?? []).findIndex((w) => !w.cleared);
  return i;
}

function summarizeDeals(results) {
  const deals = results.length;
  const count = [];
  const turns = [];
  const byDeal = [];
  let all = 0;
  for (const r of results) {
    const waves = r?.waves ?? [];
    waves.forEach((x, w) => {
      count[w] = (count[w] ?? 0) + (x.cleared ? 1 : 0);
      turns[w] = (turns[w] ?? 0) + (x.cleared ? (x.turns?.length ?? 0) : 0);
    });
    const row = waves.map((x) => Boolean(x.cleared));
    byDeal.push(row);
    if (row.length && row.every(Boolean)) all += 1;
  }
  return {
    deals,
    all: deals ? all / deals : 0,
    byDeal,
    waves: count.map((n, w) => ({ w, cleared: n / deals, turns: n ? Math.round((turns[w] / n) * 100) / 100 : null })),
  };
}

function failSeedsOf(odds) {
  const out = [];
  (odds?.byDeal ?? []).forEach((row, i) => {
    if (!row?.length || !row.every(Boolean)) out.push(i + 1);
  });
  return out;
}

function withReplannedTurn(waves, w, k, chain) {
  const next = clone(waves);
  const turn = withChain(next[w].turns[k], chain);
  delete turn.cards;
  next[w].turns[k] = turn;
  return next;
}

function turnHand(result, w, k) {
  return result?.waves?.[w]?.turns?.[k]?.hand ?? [];
}

function plannedChain(waves, w, k) {
  return chainOf(waves?.[w]?.turns?.[k] ?? {});
}

function rateOf(odds) {
  return {
    all: odds.all,
    fail: failSeedsOf(odds).length,
    fail_seeds: failSeedsOf(odds),
    waves: (odds.waves ?? []).map((x) => x.cleared),
  };
}

function sureOf(input, waves) {
  const low = runAt(withPlan(input, waves, false), 'low');
  const npFlags = waves.map((w) => (w.turns ?? []).some((turn) => {
    const nps = turn?.np ?? (turn?.chain ?? []).filter((x) => typeof x === 'number');
    return (Array.isArray(nps) ? nps : []).length > 0;
  }));
  const npWaves = npFlags.filter(Boolean).length;
  const sure = (low.waves ?? []).filter((w, i) => w.cleared && npFlags[i]).length;
  return { sure, npWaves, waves: (low.waves ?? []).map((w, i) => ({ w: i + 1, cleared: Boolean(w.cleared), is_np_wave: Boolean(npFlags[i]) })) };
}

/**
 * Whether a written plan qualifies for play-order replan: fewer than 10 of 60 deals
 * fail at both the average and the lowest roll, those fails are hand-deal misses
 * (they clear when planned cards are forced), and the plan is already sure.
 */
function qualifiesPlayOrderReplan(input, waves, avgOdds, lowOdds, { deals = 60, sureInfo = null } = {}) {
  const avgFails = failSeedsOf(avgOdds);
  const lowFails = failSeedsOf(lowOdds);
  const sure = sureInfo ?? sureOf(input, waves);
  const reasons = [];
  if (sure.sure !== sure.npWaves) {
    reasons.push(`sure ${sure.sure}/${sure.npWaves} is not a qualifying plan`);
  }
  if (avgFails.length >= PLAY_ORDER_REPLAN_LIMIT) {
    reasons.push(`avg fail count ${avgFails.length}/${deals} is >= ${PLAY_ORDER_REPLAN_LIMIT}`);
  }
  if (lowFails.length >= PLAY_ORDER_REPLAN_LIMIT) {
    reasons.push(`low fail count ${lowFails.length}/${deals} is >= ${PLAY_ORDER_REPLAN_LIMIT}`);
  }
  if (avgFails.length === 0 && lowFails.length === 0) {
    return { ok: false, reason: 'original order already clears every deal', sure, avgFails, lowFails, avgHandDeal: [], lowHandDeal: [], runs: 0 };
  }
  if (reasons.length) {
    return { ok: false, reason: reasons.join('; '), sure, avgFails, lowFails, avgHandDeal: [], lowHandDeal: [], runs: 0 };
  }
  let runs = 0;
  const isHandDeal = (seed, roll) => {
    const r = runWrittenDeal(input, waves, { seed, roll, dealt: false });
    runs += 1;
    return questCleared(r);
  };
  const avgHandDeal = avgFails.filter((seed) => isHandDeal(seed, 'avg'));
  const lowHandDeal = lowFails.filter((seed) => isHandDeal(seed, 'low'));
  if (avgFails.length && avgHandDeal.length < avgFails.length) {
    reasons.push(`${avgFails.length - avgHandDeal.length} avg fail(s) still fail with planned cards forced`);
  }
  if (lowFails.length && lowHandDeal.length < lowFails.length) {
    reasons.push(`${lowFails.length - lowHandDeal.length} low fail(s) still fail with planned cards forced`);
  }
  if (reasons.length) {
    return { ok: false, reason: reasons.join('; '), sure, avgFails, lowFails, avgHandDeal, lowHandDeal, runs };
  }
  return {
    ok: true,
    reason: `fewer than ${PLAY_ORDER_REPLAN_LIMIT} of ${deals} deals fail the original order, and they are hand-deal misses`,
    sure,
    avgFails,
    lowFails,
    avgHandDeal,
    lowHandDeal,
    runs,
  };
}

/**
 * Search a new card play order for one failing deal. Skills, NPs, mystic code and targets stay.
 * Tries the first failing wave's turns in order; the first chain that clears the quest is kept.
 * -> {found, runs}: the chain and how it played, or null, and how many plays the search took.
 */
function replanFailingDeal(input, waves, { seed, roll, original }) {
  const failW = firstFailWave(original);
  if (failW < 0) return { found: null, runs: 0 };
  const turns = waves[failW]?.turns ?? [];
  let runs = 0;
  for (let k = 0; k < turns.length; k++) {
    const planned = plannedChain(waves, failW, k);
    const hand = turnHand(original, failW, k);
    if (!hand.length) continue;
    for (const chain of replanCardChains(planned, hand)) {
      const trial = withReplannedTurn(waves, failW, k, chain);
      const result = runWrittenDeal(input, trial, { seed, roll, dealt: true });
      runs += 1;
      if (questCleared(result)) {
        return { found: { seed, roll, wave: failW, turn: k, chain, planned, result }, runs };
      }
    }
  }
  return { found: null, runs, failW };
}

/**
 * Official-style shuffle counts for a written plan, with play-order replan on
 * qualifying rare hand-deal misses. Returns {avg, low, originalAvg, originalLow, replan, runs}.
 * `known` {avg, low}: by seed, 1 for a deal already played that clears; it isn't played again (its Waves' turns
 * aren't counted then: the shares are the same).
 */
export function officialOddsWithReplan(input, waves, { deals = 60, known = null } = {}) {
  const originalResultsAvg = [];
  const originalResultsLow = [];
  let runs = 0;
  const cleared = { waves: Array.from({ length: Math.max(waves.length, input.data?.quest?.waves?.length ?? 0) }, () => ({ cleared: true, turns: [] })) };
  const play = (seed, roll) => {
    if (known?.[roll]?.[seed] === 1) return cleared;
    runs += 1;
    return runWrittenDeal(input, waves, { seed, roll, dealt: true });
  };
  for (let seed = 1; seed <= deals; seed++) {
    originalResultsAvg.push(play(seed, 'avg'));
    originalResultsLow.push(play(seed, 'low'));
  }
  const originalAvg = summarizeDeals(originalResultsAvg);
  const originalLow = summarizeDeals(originalResultsLow);
  const sureInfo = sureOf(input, waves);
  runs += 1;
  const qual = qualifiesPlayOrderReplan(input, waves, originalAvg, originalLow, { deals, sureInfo });
  runs += qual.runs;
  const baseMeta = {
    applied: false,
    reason: qual.reason,
    original: { avg: rateOf(originalAvg), low: rateOf(originalLow), sure: sureInfo },
    avg: [],
    low: [],
    passing_kept: {
      avg: deals - qual.avgFails.length,
      low: deals - qual.lowFails.length,
    },
  };
  if (!qual.ok) {
    return { avg: originalAvg, low: originalLow, originalAvg, originalLow, replan: baseMeta, runs };
  }

  const apply = (originalResults, roll, failSeeds) => {
    const results = originalResults.slice();
    const used = [];
    for (const seed of failSeeds) {
      const { found, runs: tried } = replanFailingDeal(input, waves, { seed, roll, original: results[seed - 1] });
      runs += tried;
      if (found && questCleared(found.result)) {
        results[seed - 1] = found.result;
        used.push({
          seed,
          roll,
          wave: found.wave + 1,
          turn: found.turn + 1,
          planned: found.planned,
          chain: found.chain,
          cleared: true,
        });
      } else {
        used.push({
          seed,
          roll,
          wave: found?.wave != null ? found.wave + 1 : (firstFailWave(results[seed - 1]) + 1 || null),
          turn: null,
          planned: found?.planned ?? plannedChain(waves, firstFailWave(results[seed - 1]), 0),
          chain: null,
          cleared: false,
        });
      }
    }
    return { odds: summarizeDeals(results), used };
  };

  const avgGot = apply(originalResultsAvg, 'avg', qual.avgFails);
  const lowGot = apply(originalResultsLow, 'low', qual.lowFails);
  return {
    avg: avgGot.odds,
    low: lowGot.odds,
    originalAvg,
    originalLow,
    replan: {
      ...baseMeta,
      applied: true,
      avg: avgGot.used,
      low: lowGot.used,
    },
    runs,
  };
}
