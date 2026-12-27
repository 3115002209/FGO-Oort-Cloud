// 自动规划 (AUTOPLAN.md §2 D-E, §6-7): ranking plans, their odds over deals, rebalancing and tidying them, the
// cards, polishing crits and low rolls, finishing a plan, merging the results, and the verdicts on them
// (clearsSure, clearsReally, certifyExactPlan) and the plan's record.
// Moved verbatim from ui/core/planner.js, which re-exports what it exported.
import { PLAY_ORDER_REPLAN_LIMIT, officialOddsWithReplan } from '../planreplan.js';
import { critOddsOf, handClears, handOdds, runAt } from '../sim.js';
import { cardCritStateOf } from '../team.js';
import { CARD, CRIT_BAR, POOL_DEALS, at, now, npsOf, uniqueWaves } from './base.js';
import { partyFacts } from './facts.js';
import { biggestEnemy } from './waves.js';

// the beam's second order: as rank on the Waves so far, then the most gauge for the next NP, then rank
export function aheadRank(a, b) {
  // (a state whose crit cards, dealt, land at least CRIT_BAR of the time before one under it: B6b)
  const bar = (x) => ((x.crit ?? 1) >= CRIT_BAR ? 1 : 0);
  return halfSure(b) - halfSure(a) || bar(b) - bar(a) || a.left - b.left || a.spells - b.spells
    || (b.ahead ?? 0) - (a.ahead ?? 0) || rank(a, b);
}

// the most Waves sure (card Waves count half: the odds come later), then maybe, least HP left, fewest spells,
// the least worth spent (worthOf), fewest skills
// a Wave left to the cards half sure: the shuffles judge it (§26's named-card Waves too were reverted in §29: they ranked
// above a Wave that clears only at the high roll, and 70546's two-NP plan, 0.98 over the shuffles, was cut for one at 0.37)
const halfSure = (x) => x.sure + x.cards / 2;

export function rank(a, b) {
  return halfSure(b) - halfSure(a) || (b.crit ?? 1) - (a.crit ?? 1) || (b.maybe + b.cards / 2) - (a.maybe + a.cards / 2)
    || a.left - b.left || (b.hand ?? 0) - (a.hand ?? 0) || a.spells - b.spells || (a.spent ?? 0) - (b.spent ?? 0) || a.skills - b.skills;
}

// ------------------------------------------------------------- finishing a plan (step 3)
// Each plan the search keeps is tidied (steps that change nothing dropped), given the card
// rule that clears most often over the same shuffles (handOdds), measured (damage margin at
// the lowest roll) and explained (why each step is there).

// Whole-plan shuffle counts, kept: finishing scores the same Waves more than once (a plan finished,
// then polished; its crits drawn again).  By the battle's data and settings, then the plan, the crit
// mode and the deals; the party and choices as the key's prefix.
const ODDS_SEEN = new WeakMap();
function oddsOf(input, waves, opts = {}) {
  const { deals } = opts;
  const crits = 'crits' in opts ? opts.crits : input.crits;        // an explicit undefined: the crits drawn
  const box = input.data && input.settings ? (ODDS_SEEN.get(input.data) ?? ODDS_SEEN.set(input.data, new WeakMap()).get(input.data)) : null;
  const memo = box ? (box.get(input.settings) ?? box.set(input.settings, new Map()).get(input.settings)) : null;
  const roll = opts.roll ?? 'avg';
  const key = JSON.stringify([input.team?.servants, input.team?.supportPlace ?? null, input.npColours ?? null, crits ?? null, deals, roll, waves]);
  if (memo?.has(key)) return memo.get(key);
  const seen = seenDeals(input, waves, crits, roll);
  const W = Math.max(waves.length, input.data?.quest?.waves?.length ?? 0);
  // every deal known to clear (clearsOf counted them): nothing left to play
  const every = W > 0 && Array.from({ length: deals }, (_, i) => seen[i + 1]).every((x) => x === 1);
  const got = every ? { deals, all: 1, byDeal: Array.from({ length: deals }, () => Array(W).fill(true)), waves: Array.from({ length: W }, (_, w) => ({ w, cleared: 1, turns: null })) }
    : handOdds({ ...withPlan(input, waves, true), crits }, { deals, roll });
  if (!every) got.byDeal.forEach((x, i) => { seen[i + 1] = x.length && x.every(Boolean) ? 1 : 2; });
  if (memo) { if (memo.size > 2000) memo.clear(); memo.set(key, got); }
  return got;
}

// Each plan's deals played so far, by seed (1: it clears, 2: it doesn't), kept as ODDS_SEEN: a plan is tried again and
// again (a turn's base plan for each of its turns, a trial in a later round or a later pass, its first SCREEN deals and
// then all of them), and most of those tries only need to know whether enough deals clear (handClears).
const DEALS_SEEN = new WeakMap();
function seenDeals(input, waves, crits, roll) {
  if (!input.data || !input.settings) return [];
  const box = DEALS_SEEN.get(input.data) ?? DEALS_SEEN.set(input.data, new WeakMap()).get(input.data);
  const memo = box.get(input.settings) ?? box.set(input.settings, new Map()).get(input.settings);
  const who = `${roll}|${crits === 'all' ? 'all' : 'roll'}|${JSON.stringify([input.team?.servants, input.team?.supportPlace ?? null, input.npColours ?? null, input.planRoll ?? null])}`;
  const plans = memo.get(who) ?? memo.set(who, new Map()).get(who);
  const key = JSON.stringify(waves);
  let got = plans.get(key);
  if (!got) { if (plans.size > 4000) plans.clear(); plans.set(key, got = []); }
  return got;
}

/** The share of `deals` a plan clears, or null when fewer than `atLeast` of them do (then it is stopped early: handClears).
 * `hard`: the deals to try first (hardest); `crits` and `roll` as oddsOf's, `reuse` as handClears'. */
function clearsOf(input, waves, { deals, atLeast = 0, reuse = null, hard = null, roll = 'avg', ...opts }) {
  const crits = 'crits' in opts ? opts.crits : input.crits;
  const got = handClears({ ...withPlan(input, waves, true), crits }, { deals, atLeast, reuse, hard, roll, seen: seenDeals(input, waves, crits, roll) });
  return got ? got.all / deals : null;
}
/** Misses by seed to start from: the deals a plan (whose full count is `odds`) misses first, so a trial that clears none of
 * them is given up after those. */
const hardest = (odds) => [0, ...(odds.byDeal ?? []).map((x) => (x.length && x.every(Boolean) ? 0 : 1000))];
// the fewest deals out of n that beat share x by more than `by`; and the fewest that are no worse than it
const beat = (x, n, by = 0) => Math.floor((x + by) * n + 1e-9) + 1;
const tieing = (x, n) => Math.ceil(x * n - 1e-6);
// each Wave's checkpoints of a plan played with NPs alone at one roll ([Wave]: the battle after it): a trial that differs
// from Wave w on goes on from Wave w - 1's
function checkpointsOf(input, waves, roll) {
  const out = [];
  runAt(withPlan(input, waves, false), roll, { save: (w, c) => { out[w] = c; } });
  return out;
}
const skippedIn = (r) => r.waves.reduce((n, x) => n + x.turns.reduce((m, t) => m + t.steps.filter((st) => st.skipped).length, 0), 0);

/** A count's first `n` deals as a count of their own ({all, waves}), or null when it didn't keep them. */
function firstDeals(o, n) {
  const list = o?.byDeal;
  if (!Array.isArray(list) || list.length < n) return null;
  const head = list.slice(0, n);
  const W = Math.max(0, ...head.map((x) => x.length));
  return {
    deals: n, all: head.filter((x) => x.length && x.every(Boolean)).length / n, byDeal: head,
    waves: Array.from({ length: W }, (_, w) => ({ w, cleared: head.filter((x) => x[w]).length / n, turns: null })),
  };
}

const TRY_RULES = ['np-first', 'auto', 'brave-chain', 'colour:buster', 'colour:arts', 'colour:quick', 'spread'];

export const withPlan = (input, waves, hand) => ({ ...input, hand, team: { ...input.team, plan: { waves } } });
export const clone = (x) => JSON.parse(JSON.stringify(x));

/** NPs only, lowest and highest rolls: per Wave cleared (sure / maybe), HP left, NPs fired.  `from` {low, high}: checkpoints to go on from. */
export function outcome(input, waves, from = null) {
  const low = runAt(withPlan(input, waves, false), 'low', { from: from?.low ?? null });
  const high = runAt(withPlan(input, waves, false), 'high', { from: from?.high ?? null });
  const fired = (r) => r.waves.reduce((n, w) => n + w.turns.reduce((m, t) => m + t.chain.filter((x) => x.kind === 'np' && !x.low && !x.missing).length, 0), 0);
  return {
    sure: low.waves.map((w) => Boolean(w.cleared)), maybe: high.waves.map((w) => Boolean(w.cleared)),
    // every Wave: one the run didn't reach (one before it didn't fall) has all its HP left
    left: (input.data?.quest?.waves ?? []).slice(0, waves.length).map((qw, w) => (low.waves[w]
      ? (low.waves[w].left ?? []).reduce((n, e) => n + (e.hp ?? 0), 0) : (qw.enemies ?? []).reduce((n, e) => n + (e.hp ?? 0), 0))),
    fired: fired(low), low,
    // the chance every crit left to the stars lands (a star skill keeps it up)
    crits: low.waves.reduce((p, w) => p * (critOddsOf(w) ?? 1), 1),
  };
}

/**
 * A plan with an NP Wave that doesn't clear at the lowest roll, its skills moved between turns: each skill
 * (or Mystic Code) step of a turn from `from` on may go to another turn (at its end), one move or two
 * together, the best kept while more Waves clear at the lowest roll (or as many with less HP left); up to
 * REBALANCE_ROUNDS rounds.  The beam spends each turn greedily: 除災招福 (one turn of NP gain) on Wave 1
 * where Wave 2's refund needed it, and the charges for Waves 2 and 3 the other way round (share 26838).
 * Returns {waves, runs} when it found better, else null.  Pinned steps and Order Changes stay.
 */
const REBALANCE_ROUNDS = 3;
export const REBALANCE_PLANS = 3;         // the search's best near misses rebalanced
const REBALANCE_RUNS = 400;
export function rebalance(input, waves, from = 0, pinned = []) {
  // `w0`: the first Wave the plan differs from `base` in: played on from the battle before it (`at`: base's, by Wave)
  const score = (ws, w0 = 0, at = []) => {
    const cps = at.slice(0, w0);
    const r = runAt(withPlan(input, ws, false), 'low', { from: cps[w0 - 1] ?? null, save: (w, c) => { cps[w] = c; } });
    const W = input.data?.quest?.waves?.length ?? 0;
    // the Waves cleared from the first on (a later one clearing while an earlier stands is no use), then all
    const prefix = r.waves.findIndex((w) => !w.cleared);
    const run = prefix < 0 ? r.waves.length : prefix;
    const cleared = r.waves.filter((w) => w.cleared).length;
    const skipped = r.waves.reduce((n, w) => n + w.turns.reduce((m, t) => m + (t.steps ?? []).filter((x) => x.skipped).length, 0), 0);
    const left = (input.data?.quest?.waves ?? []).reduce((n, qw, w) => n + (r.waves[w]
      ? (r.waves[w].left ?? []).reduce((m, e) => m + (e.hp ?? 0), 0) : (qw.enemies ?? []).reduce((m, e) => m + (e.hp ?? 0), 0)), 0);
    return { run, cleared, left, skipped, all: run === W, cps };
  };
  const better = (a, b) => a.skipped <= b.skipped && (a.run > b.run || (a.run === b.run && (a.cleared > b.cleared || (a.cleared === b.cleared && a.left < b.left - 1))));
  let plan = clone(waves);
  let base = score(plan);
  let runs = 1;
  if (base.all) return null;
  const turns = [];
  plan.forEach((w, wi) => (w.turns ?? []).forEach((_, k) => { if (wi >= from) turns.push([wi, k]); }));
  const pin = (wi, i, step) => (pinned[wi] ?? []).includes(JSON.stringify(step));
  const movesOf = (p) => {
    const out = [];
    for (const [wi, k] of turns) {
      (p[wi].turns[k].do ?? []).forEach((step, i) => {
        if (!(Array.isArray(step.skill) || ('master' in step && !Array.isArray(step.swap))) || pin(wi, i, step)) return;
        for (const [w2, k2] of turns) if (w2 !== wi || k2 !== k) out.push({ wi, k, i, w2, k2 });
      });
    }
    return out;
  };
  // a move: the step taken out of its turn and put at the end of the other's (before the turn's own seal and
  // order: turnOf's rules don't run here, the sim plays it as written)
  const apply = (p, m) => {
    const q = clone(p);
    const [step] = q[m.wi].turns[m.k].do.splice(m.i, 1);
    const t2 = q[m.w2].turns[m.k2];
    t2.do = [...(t2.do ?? []), step];
    return q;
  };
  let found = false;
  for (let round = 0; round < REBALANCE_ROUNDS && runs < REBALANCE_RUNS && !base.all; round++) {
    let pick = null;
    const singles = movesOf(plan).map((m) => {
      if (runs >= REBALANCE_RUNS) return null;
      const q = apply(plan, m);
      runs += 1;
      return { q, s: score(q, Math.min(m.wi, m.w2), base.cps) };
    }).filter(Boolean);
    for (const x of singles) if (better(x.s, pick?.s ?? base)) pick = x;
    // two together: the singles that don't lose a Wave, each with a second move
    if (!pick?.s.all) {
      const firsts = singles.filter((x) => x.s.run >= base.run - 1 && x.s.skipped <= base.skipped).sort((a, b) => b.s.run - a.s.run || b.s.cleared - a.s.cleared || a.s.left - b.s.left).slice(0, 6);
      for (const f of firsts) {
        for (const m of movesOf(f.q)) {
          if (runs >= REBALANCE_RUNS) break;
          const q = apply(f.q, m);
          runs += 1;
          const s2 = score(q, Math.min(m.wi, m.w2), f.s.cps);
          if (better(s2, pick?.s ?? base)) pick = { q, s: s2 };
          if (pick?.s.all) break;
        }
        if (pick?.s.all || runs >= REBALANCE_RUNS) break;
      }
    }
    if (!pick) break;
    plan = pick.q;
    base = pick.s;
    found = true;
  }
  return found ? { waves: plan, runs } : null;
}

const notWorse = (o, base) => o.fired >= base.fired && o.crits >= base.crits - 0.005
  && base.sure.every((x, w) => !x || o.sure[w]) && base.maybe.every((x, w) => !x || o.maybe[w])
  && o.left.every((x, w) => x <= base.left[w] + 1e-9);

/**
 * Who (team place 1-6) stands at field place `place` before step `i` of Wave w's turn `k` (its
 * first by default): Order Change followed, and the turns before it that end with a place leaving (its
 * planned exits; with `facts`, an NP that kills its own servant too: AUTOPLAN A10), the first
 * back-line servant coming in and the back row closing up, as the sim does it.
 */
export function whoAt(waves, w, i, place, facts = null, k = 0) {
  const field = [1, 2, 3, 4, 5, 6].map((p) => (!facts || facts.units[p - 1] ? p : null));
  waves.forEach((wave, wi) => (wave.turns ?? []).forEach((turn, ki) => {
    // the turns wholly before turn k of Wave w, then that turn's steps before step i
    const before = wi < w || (wi === w && ki < k);
    const here = wi === w && ki === k;
    (turn.do ?? []).forEach((step, si) => {
      if (!before && !(here && si < i)) return;
      if (Array.isArray(step.swap)) {
        const [f, b] = step.swap;
        [field[f - 1], field[b + 2]] = [field[b + 2], field[f - 1]];
      }
    });
    if (!before) return;
    const dies = (p) => Boolean(facts?.units[field[p - 1] - 1]?.np?.dies);
    // 陈宫's NP: the first (last) other ally on the field leaves too
    const killed = npsOf(turn).flatMap((p) => {
      const kills = facts?.units[field[p - 1] - 1]?.np?.kills;
      if (!kills) return [];
      const others = [1, 2, 3].filter((q) => q !== p && field[q - 1]);
      return others.length ? [kills === 'first' ? others[0] : others.at(-1)] : [];
    });
    const leave = [...new Set([...(turn.exits ?? []), ...npsOf(turn).filter(dies), ...killed])].filter((p) => p >= 1 && p <= 3).sort();
    for (const p of leave) {
      const back = field.slice(3).filter(Boolean);
      field[p - 1] = back.shift() ?? null;
      for (let k = 0; k < 3; k++) field[k + 3] = back[k] ?? null;
    }
  }));
  return field[place - 1] ?? null;
}

/** Whether nothing after the swap at Wave w turn k step i uses its front place (so leaving it out changes no one's place). */
function swapUnused(waves, w, i, k = 0) {
  const [f] = waves[w].turns[k].do[i].swap;
  let used = false;
  waves.forEach((wave, wi) => (wave.turns ?? []).forEach((turn, ki) => {
    if (wi < w || (wi === w && ki < k)) return;
    (turn.do ?? []).forEach((step, si) => {
      if (wi === w && ki === k && si <= i) return;
      if ((Array.isArray(step.skill) && step.skill[0] === f) || step.target === f) used = true;
      if (Array.isArray(step.swap)) used = true;          // a later swap: leave the order alone
    });
    if (npsOf(turn).includes(f)) used = true;
  }));
  return !used;
}

/**
 * The plan with every step that changes nothing taken out (last first): no Wave less sure or
 * maybe, no NP that doesn't fire, no more HP left.  An Order Change goes only when nothing after
 * it uses its place; enemy targets stay, and so do the Waves before `from` and the steps in
 * `pinned` ([Wave][the step as JSON]).  Returns {waves, runs}.
 */
export function tidyPlan(input, waves, { from = 0, pinned = [], facts = null, deals = 60 } = {}) {
  let plan = clone(waves);
  const base = outcome(input, plan);
  let runs = 2;
  // a step that acts on the hand changes nothing with NPs alone: the hand odds judge it (AUTOPLAN A9)
  let party = facts;
  const handStep = (w, k, i, step) => {
    if (!Array.isArray(step.skill) && !('master' in step)) return false;
    party = party ?? partyFacts(input);
    const by = Array.isArray(step.skill) ? whoAt(plan, w, i, step.skill[0], party, k) : null;
    const s = by ? party.units[by - 1]?.skills?.[step.skill[1] - 1] : party.mc[(step.master ?? 0) - 1];
    // a delayed skill that acts on the next turn's hand (伊什塔尔's skill 3) is one too
    return Boolean(s?.cards?.length || s?.later?.facts?.cards?.length);
  };
  let odds = null;
  for (let w = plan.length - 1; w >= from; w--) {
    // the Waves before w stay as they are while w is tidied: each trial goes on from there (AUTOPLAN D4)
    let cps = null;
    if (w > 0 && plan[w].turns.some((x) => (x.do ?? []).length)) {
      cps = {};
      for (const roll of ['low', 'high']) runAt(withPlan(input, plan, false), roll, { save: (x, c) => { if (x === w - 1) cps[roll] = c; } });
      runs += 2;
    }
    // every turn of the Wave, the last first (A11)
    for (let k = plan[w].turns.length - 1; k >= 0; k--) for (let i = (plan[w].turns[k].do ?? []).length - 1; i >= 0; i--) {
      const step = plan[w].turns[k].do[i];
      if ('enemy' in step || (k === 0 && (pinned[w] ?? []).includes(JSON.stringify(step)))) continue;
      if (Array.isArray(step.swap) && !swapUnused(plan, w, i, k)) continue;
      const trial = clone(plan);
      trial[w].turns[k].do.splice(i, 1);
      if (!trial[w].turns[k].do.length) delete trial[w].turns[k].do;
      runs += 2;
      if (!notWorse(outcome(input, trial, cps), base)) continue;
      if (handStep(w, k, i, step)) {
        odds = odds ?? oddsOf(input, plan, { deals });
        runs += deals * 2;
        if (clearsOf(input, trial, { deals, atLeast: tieing(odds.all, deals), hard: hardest(odds) }) == null) continue;
        odds = oddsOf(input, trial, { deals });
      }
      plan = trial;
    }
  }
  return { waves: plan, runs };
}

/**
 * Crits a plan doesn't need, dropped (docs/autoplan-crit-plan.md A2): each turn whose chain leaves crits to
 * the stars around an NP, the last Wave first, played as the NP alone, then as the NP and one of its crits;
 * the first that is no worse at either roll (every Wave as sure, as many NPs fired, no more HP left: as
 * tidyPlan judges a step) and clears as many shuffles, both with every crit that can land and with the crits drawn, is kept.  The NP alone, the card rule picks the
 * rest of the chain.  Returns {waves, runs, changed, odds, rolled} (the kept plan's shuffles, both ways, once it changed).
 */
function decrit(input, waves, { from = 0, deals = 60 } = {}) {
  let plan = clone(waves);
  let base = null;
  let odds = null;
  let rolled = null;
  let runs = 0;
  for (let w = plan.length - 1; w >= from; w--) {
    for (let k = (plan[w].turns ?? []).length - 1; k >= 0; k--) {
      const turn = plan[w].turns[k];
      const chain = turn.chain ?? [];
      const stars = chain.map((x, i) => (cardCritStateOf(x) === 'stars' ? i : -1)).filter((i) => i >= 0);
      const nps = chain.filter((x) => typeof x === 'number');
      if (!stars.length || !nps.length) continue;
      if (!base) { base = outcome(input, plan); runs += 2; }
      const { chain: _, only: _only, ...rest } = turn;
      const shapes = [{ ...rest, np: nps }, { ...rest, np: nps, only: true }];
      if (stars.length > 1) for (const i of stars) shapes.push({ ...turn, chain: chain.filter((x, j) => !stars.includes(j) || j === i) });
      for (const shape of shapes) {
        const trial = clone(plan);
        trial[w].turns[k] = shape;
        const o = outcome(input, trial);
        runs += 2;
        if (!notWorse(o, base)) continue;
        if (!odds) { odds = oddsOf(input, plan, { deals }); runs += deals; }
        runs += deals;
        if (clearsOf(input, trial, { deals, atLeast: tieing(odds.all, deals), hard: hardest(odds) }) == null) continue;
        // and as often with the crits drawn as a run goes: a crit that lands only now and then may still be what
        // clears (the shuffles above count every crit that can land, so they can't tell)
        if (!rolled) { rolled = oddsOf(input, plan, { deals, crits: undefined }); runs += deals; }
        runs += deals;
        if (clearsOf(input, trial, { deals, atLeast: tieing(rolled.all, deals), hard: hardest(rolled), crits: undefined }) == null) continue;
        plan = trial;
        base = o;
        odds = oddsOf(input, trial, { deals });
        rolled = oddsOf(input, trial, { deals, crits: undefined });
        break;
      }
    }
  }
  return { waves: plan, runs, changed: Boolean(odds) && plan !== waves && JSON.stringify(plan) !== JSON.stringify(waves), odds, rolled };
}

const SCREEN = 20;          // deals a card rule is screened over before the full count (AUTOPLAN D4)

/**
 * The card rule of each turn that clears the quest most often over the same `deals` shuffles
 * (`search`: try the others, else only the odds).  Each rule is screened over the first SCREEN
 * deals and counted over all of them only when it does better there; a colour no one in
 * the party has a card of isn't tried; each Wave's trials replay only from that Wave (handOdds
 * reuse); it stops once every deal clears.
 */
function pickCards(input, waves, deals, search = true, from = 0) {
  let plan = clone(waves);
  let best = oddsOf(input, plan, { deals });
  let runs = deals;
  // clearly worse: a plan none of whose shuffles clears isn't searched (another rule on one turn made none
  // clear in 294 such searches on the saved shares, 60% of this search's time; hand control still tries)
  if (best.all >= 1 || best.all <= 0 || !search) return { waves: plan, odds: best, runs };
  const colours = new Set((input.team?.servants ?? []).flatMap((name) => input.data?.servants?.[name]?.cards ?? [])
    .map((c) => ({ 1: 'arts', 2: 'buster', 3: 'quick' })[Number(c)]).filter(Boolean));
  const rules = TRY_RULES.filter((r) => !r.startsWith('colour:') || !colours.size || colours.has(r.slice(7)));
  // a turn whose chain names three cards with their colours (a card finisher's, the stars before it) leaves
  // the rule nothing to pick.  Not one with an NP: its gauge may fall short in some deals (the refund
  // before it varies), and the rule picks the card that takes its place
  const fullyPlanned = (w, k) => {
    const chain = plan[w].turns[k].chain;
    return Array.isArray(chain) && chain.length >= 3 && chain.every((x) => /^card:\d:(arts|buster|quick)(:|$)/.test(String(x)));
  };
  for (let w = from; w < plan.length && best.all < 1; w++) for (let k = 0; k < plan[w].turns.length && best.all < 1; k++) {
    if (fullyPlanned(w, k)) continue;
    const now = plan[w].turns[k].cards ?? 'np-first';
    // the trials differ from turn k of Wave w on: each deal goes on from before that turn
    const reuse = { w, k, store: new Map() };
    for (const rule of rules) {
      if (rule === now || best.all >= 1) continue;
      const trial = clone(plan);
      trial[w].turns[k].cards = rule;
      // better: more deals clear the quest, or as many and more clear Wave w; on the plan's first SCREEN deals first, then
      // on all of them (those played once).  Stopped as soon as the deals left can't make it (handClears)
      const seen = [];
      const over = (o, n) => {
        const got = handClears(withPlan(input, trial, true), { deals: n, reuse, seen, hard: hardest(best), atLeast: Math.round(o.all * n), tie: { w, over: Math.round((o.waves[w]?.cleared ?? 0) * n) } });
        runs += n;
        return Boolean(got);
      };
      if (deals > SCREEN && !over(firstDeals(best, SCREEN), SCREEN)) continue;
      if (!over(best, deals)) continue;
      plan = trial;
      best = oddsOf(input, plan, { deals });
    }
  }
  return { waves: plan, odds: best, runs };
}

/**
 * The least share of its HP any enemy of a cleared Wave is dealt beyond what kills it, at the
 * lowest roll (0.25: 25% to spare).  An enemy that comes in where one fell (from the reserve) is
 * measured on its own: damage to a place counts for whoever stands there at the time.
 */
export function marginOf(low) {
  let least = null;
  const done = (e) => { if (e.hp > 0) { const m = e.dealt / e.hp - 1; least = least == null ? m : Math.min(least, m); } };
  for (const wave of low.waves) {
    if (!wave.cleared) continue;
    const at = new Map(wave.enemies.map((e) => [e.n, { hp: e.hp ?? 0, dealt: 0 }]));
    for (const turn of wave.turns) {
      for (const x of turn.chain) {
        for (const t of x.targets ?? []) {
          if (!at.has(t.n)) at.set(t.n, { hp: t.hpBefore ?? 0, dealt: 0 });
          at.get(t.n).dealt += t.damage ?? 0;
        }
      }
      for (const c of turn.came ?? []) {             // a reinforcement takes the place of the one that fell
        if (at.has(c.n)) done(at.get(c.n));
        at.set(c.n, { hp: c.hp ?? 0, dealt: 0 });
      }
    }
    for (const e of at.values()) done(e);
  }
  return least == null ? 0 : Math.round(least * 1000) / 1000;
}

/**
 * Why each step of each Wave is there: [Wave][{step, k, kind, by?, for?, gauge?, turn?}], every turn
 * of the Wave in order (k: the turn in the Wave, step: the step in that turn).  kind is
 * 'charge' (NP to `for`, who fires on Wave `turn`; gauge: theirs after it), 'buff' / 'debuff'
 * (for this Wave's NP), 'hand' (what it does to the hand: lock, reset, exclude ...), 'spell', 'swap' (`in` comes in for `out`), 'target' (`most`: the enemy with
 * the most HP, else one aimed at to die first), or 'other'.  by / for / in / out are servant names; by is 'mc' for the mystic code,
 * skill its skill number.  `low`: the plan's run at the lowest roll with only NPs, if made already.
 */
export function explainPlan(input, waves, facts = partyFacts(input), low = null) {
  const run = low ?? runAt(withPlan(input, waves, false), 'low');
  const name = (who) => facts.units[who - 1]?.name ?? null;
  // who fires on each Wave, in any of its turns (A11); on a turn with no NP, whoever plays all three of
  // its planned cards (a card finisher: its brave chain is the attack the buffs are for)
  const cardsBy = (turn) => {
    const places = (turn.chain ?? []).map((x) => (typeof x === 'string' ? Number((x.match(/^card:(\d):/) ?? [])[1]) || null : null));
    return !npsOf(turn).length && places.length >= 3 && places.every((p) => p && p === places[0]) ? [places[0]] : [];
  };
  const firesOn = waves.map((wave, w) => [...new Set(wave.turns.flatMap((turn, k) => [...npsOf(turn), ...cardsBy(turn)].map((p) => whoAt(waves, w, Infinity, p, facts, k))))]);
  // each turn's steps in order, each said with its turn `k` (0 on a Wave of one turn)
  return waves.map((wave, w) => wave.turns.flatMap((turn, k) => (turn.do ?? []).map((step, i) => {
    const gauges = run.waves[w]?.turns?.find((x) => x.k === k && !x.waiting)?.steps?.[i]?.gauges ?? [];
    const at = (place, j = i) => whoAt(waves, w, j, place, facts, k);
    // most: the enemy with the most HP (a single-target NP's usual aim); else one aimed at to die first
    if ('enemy' in step) return { step: i, k, kind: 'target', enemy: step.enemy, most: step.enemy === biggestEnemy(input.data?.quest?.waves?.[w]) };
    if (Array.isArray(step.swap)) return { step: i, k, kind: 'swap', out: name(at(step.swap[0])), in: name(at(step.swap[1] + 3)) };
    const target = step.target ? at(step.target) : null;
    if ('spell' in step) return { step: i, k, kind: 'spell', for: name(target), gauge: gauges[step.target - 1] ?? null };
    const by = Array.isArray(step.skill) ? at(step.skill[0]) : null;
    const s = by ? facts.units[by - 1]?.skills?.[step.skill[1] - 1] : facts.mc[(step.master ?? 0) - 1];
    const out = { step: i, k, by: by ? name(by) : 'mc', skill: by ? step.skill[1] : step.master };
    // charge: to whom it reaches that fires now or later, the first such
    const field = () => [1, 2, 3].map((p) => at(p, i + 1));
    const reach = (to) => (to === 'self' ? [by] : to === 'ally' ? [target] : to === 'all' ? field()
      : to === 'others' ? field().filter((x) => x !== by) : []);
    for (let n = w; n < waves.length; n++) {
      const who = (s?.charge ?? []).filter((c) => c.np > 0).flatMap((c) => reach(c.to)).find((x) => x && firesOn[n].includes(x));
      if (who) {
        const place = [1, 2, 3].find((p) => at(p, i + 1) === who);
        return { ...out, kind: 'charge', for: name(who), turn: n, gauge: place ? gauges[place - 1] ?? null : null };
      }
    }
    // a step for the hand (AUTOPLAN A9): kept because more shuffles clear with it
    if (s?.cards?.length && !(s.buffs?.length || s.debuffs?.length)) return { ...out, kind: 'hand', what: s.cards[0] };
    if (s?.buffs?.length) {
      // a buff only for its own servant helps only when that servant fires this Wave
      if (!target && s.buffs.every((x) => x.to === 'self')) return firesOn[w].includes(by) ? { ...out, kind: 'buff', for: name(by) } : { ...out, kind: 'other' };
      return { ...out, kind: 'buff', for: name(target ?? firesOn[w][0]) };
    }
    if (s?.debuffs?.length) return { ...out, kind: 'debuff', for: name(firesOn[w][0]) };
    return { ...out, kind: 'other' };
  })));
}

/**
 * On each Wave left to the cards that some shuffles fail, each hand-control skill that is ready
 * (a new deal of one servant's cards, the lock, a recolour: AUTOPLAN A9) is tried in that Wave's
 * turn, with the card rule it has and with brave chain, and kept when more shuffles clear.
 * The lock ends at an Order Change or a reset, as in the sim, so the odds already say when a
 * later step undoes it.  Returns {waves, odds, runs}.
 */
function handControl(input, waves, facts, deals, from, odds) {
  let plan = clone(waves);
  let best = odds;
  let runs = 0;
  const control = [];
  facts.units.forEach((u) => u?.skills?.forEach((s) => { if (s?.cards?.length) control.push({ who: u.who, num: s.num }); }));
  facts.mc.forEach((s, i) => { if (s?.cards?.length) control.push({ who: 'mc', num: i + 1 }); });
  if (!control.length) return { waves: plan, odds: best, runs };
  // a Wave left to the cards, or a turn whose crits are left to the stars (Ciel's skill 3: only her cards,
  // dealt again, so her Busters are there to crit), when the shuffles don't all clear it
  const starTurn = (turn) => (turn.chain ?? []).some((x) => cardCritStateOf(x) === 'stars');
  for (let w = from; w < plan.length; w++) {
    if ((best.waves[w]?.cleared ?? 1) >= 1) continue;
    let cps = null;
    for (let k = 0; k < (plan[w].turns ?? []).length; k++) {
      const turn = plan[w].turns[k];
      if (npsOf(turn).length && !starTurn(turn)) continue;
      const steps = turn.do ?? [];
      const end = steps.length;
      const reuse = { w, k, store: new Map() };           // the trials differ from this turn on
      // at the turn's end, or at its start (one who leaves by its Order Change: Ciel's skill 3 before 阿周那〔Alter〕
      // comes in for his card finish, share 56811)
      for (const [c, at, early] of control.flatMap((c) => [[c, end, false], ...(c.who !== 'mc' && end > 0 ? [[c, 0, true]] : [])])) {
        let step;
        if (c.who === 'mc') step = { master: c.num };
        else {
          const place = [1, 2, 3].find((p) => whoAt(plan, w, at, p, facts, k) === c.who);
          if (!place) continue;
          if (early && [1, 2, 3].some((p) => whoAt(plan, w, end, p, facts, k) === c.who)) continue;   // there at the end: tried there
          step = { skill: [place, c.num] };
        }
        if (steps.some((x) => JSON.stringify(x) === JSON.stringify(step))) continue;
        // a crit turn keeps its chain; a card Wave tries the card rules
        for (const rule of starTurn(turn) ? [null] : [turn.cards ?? 'np-first', 'brave-chain']) {
          const trial = clone(plan);
          trial[w].turns[k].do = early ? [step, ...steps] : [...steps, step];
          if (rule) trial[w].turns[k].cards = rule;
          // a skill still cooling down (the sim skips it) is no use here
          cps = cps ?? checkpointsOf(input, plan, 'low');
          const low = runAt(withPlan(input, trial, false), 'low', { from: cps[w - 1] ?? null });
          runs += 1;
          if (low.waves[w]?.turns?.find((x) => x.k === k)?.steps?.[at]?.skipped) break;
          runs += deals;
          if (clearsOf(input, trial, { deals, reuse, atLeast: beat(best.all, deals), hard: hardest(best) }) != null) { plan = trial; best = oddsOf(input, trial, { deals }); }
        }
      }
    }
  }
  return { waves: plan, odds: best, runs };
}

/**
 * A crit-card plan polished on the real shuffles (the deal and the crits drawn as a run goes): on each
 * turn whose crits are left to the stars, a skill still unused there is added when it raises the share
 * that clears (梅林's skill 2: more stars for the next Wave; a star absorption, a hand control, a crit
 * damage up), the best one at a time, while one does.  The search judged the crits as if their cards
 * were dealt and each turn alone, so these looked worth nothing there.  `rolled`: the plan's share now.
 */
function polishCrits(input, waves, facts, deals, rolled, rounds = 3) {
  // a trial differs from the plan only from turn `reuse.k` of Wave `reuse.w` on: each deal goes on from
  // where the plan stood before that turn (AUTOPLAN D4); screened over the first SCREEN deals before the full count
  // (null: fewer than `atLeast` of them clear, the deals the plan misses tried first)
  let hard = [];
  const draw = (w, opts = {}) => clearsOf(input, w, { deals, hard, crits: undefined, ...opts });
  let plan = clone(waves);
  let best = rolled;
  let runs = 0;
  const starTurn = (turn) => (turn.chain ?? []).some((x) => cardCritStateOf(x) === 'stars');
  let cps = null;                     // the plan's checkpoints at the lowest roll, NPs only
  let skipped = skippedIn(runAt(withPlan(input, plan, false), 'low'));
  runs += 1;
  for (let round = 0; round < rounds && best < 1; round++) {
    let pick = null;
    cps = null;
    hard = hardest(oddsOf(input, plan, { deals, crits: undefined }));
    for (let w = 0; w < plan.length; w++) {
      for (let k = 0; k < (plan[w].turns ?? []).length; k++) {
        // the trials differ from turn k of Wave w on: each deal goes on from before that turn
        const reuse = { w, k, store: new Map() };
        const screen = deals > SCREEN ? { deals: SCREEN, reuse } : null;
        let baseScreen = null;
        const turn = plan[w].turns[k];
        if (!starTurn(turn)) continue;
        const steps = turn.do ?? [];
        const end = steps.length;
        const firer = npsOf(turn)[0] ?? null;
        const tries = [];
        facts.units.forEach((u) => u?.skills?.forEach((sk) => {
          if (!sk) return;
          const place = [1, 2, 3].find((p) => whoAt(plan, w, end, p, facts, k) === u.who);
          if (place) tries.push({ skill: [place, sk.num], ...(sk.target && firer ? { target: firer } : {}) });
        }));
        facts.mc.forEach((sk, i) => sk && !sk.swap && tries.push({ master: i + 1, ...(sk.target && firer ? { target: firer } : {}) }));
        for (const step of tries) {
          const same = (x) => (step.skill ? JSON.stringify(x.skill) === JSON.stringify(step.skill) : x.master === step.master && !x.swap);
          if (steps.some(same)) continue;
          const trial = clone(plan);
          trial[w].turns[k].do = [...steps, step];
          cps = cps ?? checkpointsOf(input, plan, 'low');
          const low = runAt(withPlan(input, trial, false), 'low', { from: cps[w - 1] ?? null });
          runs += 1;
          // cooling down, or it puts a later step of the plan on cooldown (a skill used again later)
          const now = skippedIn(low);
          if (now > skipped) continue;
          let first = null;
          if (screen) {
            if (baseScreen == null) { baseScreen = draw(plan, screen); runs += SCREEN; }
            first = draw(trial, { ...screen, atLeast: beat(Math.max(baseScreen, pick?.screen ?? 0), SCREEN) });
            runs += SCREEN;
            if (first == null) continue;           // no better on the first deals
          }
          const share = draw(trial, { reuse, atLeast: beat(pick?.share ?? best, deals, 0.01) });
          runs += deals;
          if (share != null) pick = { share, trial, now, ...(screen ? { screen: first } : {}) };
        }
      }
    }
    if (!pick) break;
    plan = pick.trial;
    best = pick.share;
    skipped = pick.now;
  }
  // a hand lock at the end of the turn before a crit turn (BB's skill 3, 無貌の月, after 谜之代行者C.I.E.L's
  // skill 3 dealt her five: they stay for the next turn, her crit cards in them; share 51422 65% → every shuffle):
  // kept when more shuffles clear with the crits drawn
  const locks = facts.units.flatMap((u) => (u?.skills ?? []).filter((sk) => sk && (sk.cards ?? []).includes('lock')).map((sk) => ({ who: u.who, num: sk.num })));
  const turnsOf = () => plan.flatMap((w, wi) => (w.turns ?? []).map((t, k) => ({ w: wi, k })));
  if (locks.length && best < 1) hard = hardest(oddsOf(input, plan, { deals, crits: undefined }));
  for (const at of locks.length && best < 1 ? turnsOf() : []) {
    const turn = plan[at.w].turns[at.k];
    if (!starTurn(turn)) continue;
    const list = turnsOf();
    const prev = list[list.findIndex((x) => x.w === at.w && x.k === at.k) - 1];
    if (!prev) continue;
    const steps = plan[prev.w].turns[prev.k].do ?? [];
    const end = steps.length;
    for (const c of locks) {
      const place = [1, 2, 3].find((p) => whoAt(plan, prev.w, end, p, facts, prev.k) === c.who);
      if (!place || steps.some((x) => JSON.stringify(x.skill) === JSON.stringify([place, c.num]))) continue;
      const trial = clone(plan);
      trial[prev.w].turns[prev.k].do = [...steps, { skill: [place, c.num] }];
      const low = runAt(withPlan(input, trial, false), 'low');
      runs += 1;
      if (skippedIn(low) > skipped) continue;
      const share = draw(trial, { reuse: { w: prev.w, k: prev.k, store: new Map() }, atLeast: beat(best, deals, 0.01) });
      runs += deals;
      if (share != null) { plan = trial; best = share; skipped = skippedIn(low); }
    }
  }
  return { waves: plan, rolled: best, runs };
}

/**
 * When a plan is already sure with planned crits assumed, but the official 60-deal
 * low-roll count (crits drawn) is still under CRIT_BAR: add an unused skill, or set a
 * card rule, if that raises the low-roll count without losing sure or dropping the
 * average-roll drawn-crit share below the bar.  pickCards / polishCrits / rebalance
 * stop once assumed-crit sure and average-roll odds are high, so they never try this.
 */
const LOW_SEEN = new WeakMap();
function polishLow(input, waves, facts, deals, lowAll, rounds = 3) {
  // the same plan polished again (a later pass, or polishing a finished plan whose steps didn't change): the same
  // answer, as oddsOf keeps its counts
  const box = input.data && input.settings ? (LOW_SEEN.get(input.data) ?? LOW_SEEN.set(input.data, new WeakMap()).get(input.data)) : null;
  const memo = box ? (box.get(input.settings) ?? box.set(input.settings, new Map()).get(input.settings)) : null;
  const key = JSON.stringify([input.team?.servants, input.team?.supportPlace ?? null, input.npColours ?? null, input.crits ?? null, deals, lowAll, rounds, waves]);
  if (memo?.has(key)) { const hit = memo.get(key); return { ...hit, waves: clone(hit.waves), runs: 0 }; }
  const got = polishLowRun(input, waves, facts, deals, lowAll, rounds);
  if (memo) { if (memo.size > 500) memo.clear(); memo.set(key, { ...got, waves: clone(got.waves) }); }
  return got;
}
function polishLowRun(input, waves, facts, deals, lowAll, rounds) {
  // (null: fewer than `atLeast` of the deals clear, those the plan misses tried first)
  let hardLow = [];
  let hardAvg = [];
  const lowDraw = (w, opts = {}) => clearsOf(input, w, { deals, hard: hardLow, crits: undefined, roll: 'low', ...opts });
  let plan = clone(waves);
  let best = lowAll;
  let runs = 0;
  let base = outcome(input, plan);
  runs += 2;
  let rolled = oddsOf(input, plan, { deals, crits: undefined }).all;
  runs += deals;
  let skipped = skippedIn(runAt(withPlan(input, plan, false), 'low'));
  runs += 1;
  let cps = null;                     // the plan's checkpoints with NPs alone, {low, high}: a trial goes on from its Wave
  const from = (w) => (w > 0 ? { low: cps.low[w - 1] ?? null, high: cps.high[w - 1] ?? null } : null);
  const useful = (turn) => npsOf(turn).length > 0 || (turn.chain ?? []).some((x) => cardCritStateOf(x) === 'stars');
  const keep = (trial, share, now, w) => {
    const o = outcome(input, trial, from(w));
    runs += 2;
    if (!notWorse(o, base)) return false;
    if (now > skipped) return false;
    // as often at the middle roll as the plan, or at CRIT_BAR of the deals
    const real = clearsOf(input, trial, { deals, hard: hardAvg, crits: undefined, atLeast: tieing(Math.min(rolled, CRIT_BAR), deals) });
    runs += deals;
    if (real == null) return false;
    return { o, real, now };
  };
  for (let round = 0; round < rounds && best < CRIT_BAR; round++) {
    let pick = null;
    cps = { low: checkpointsOf(input, plan, 'low'), high: checkpointsOf(input, plan, 'high') };
    hardLow = hardest(oddsOf(input, plan, { deals, crits: undefined, roll: 'low' }));
    hardAvg = hardest(oddsOf(input, plan, { deals, crits: undefined }));
    for (let w = 0; w < plan.length; w++) {
      for (let k = 0; k < (plan[w].turns ?? []).length; k++) {
        const turn = plan[w].turns[k];
        if (!useful(turn)) continue;
        const reuse = { w, k, store: new Map() };
        const screen = deals > SCREEN ? { deals: SCREEN, reuse } : null;
        let baseScreen = null;
        const steps = turn.do ?? [];
        const end = steps.length;
        const firer = npsOf(turn)[0] ?? null;
        const tries = [];
        facts.units.forEach((u) => u?.skills?.forEach((sk) => {
          if (!sk) return;
          const place = [1, 2, 3].find((p) => whoAt(plan, w, end, p, facts, k) === u.who);
          if (!place) return;
          const step = { skill: [place, sk.num], ...(sk.target && firer ? { target: firer } : {}) };
          tries.push(step);
          if (step.target) tries.push({ skill: [place, sk.num] });
        }));
        facts.mc.forEach((sk, i) => {
          if (!sk || sk.swap) return;
          tries.push({ master: i + 1, ...(sk.target && firer ? { target: firer } : {}) });
          tries.push({ master: i + 1 });
        });
        for (const step of tries) {
          const same = (x) => (step.skill ? JSON.stringify(x.skill) === JSON.stringify(step.skill) : x.master === step.master && !x.swap);
          if (steps.some(same)) continue;
          const trial = clone(plan);
          trial[w].turns[k].do = [...steps, step];
          const now = skippedIn(runAt(withPlan(input, trial, false), 'low', { from: from(w)?.low ?? null }));
          runs += 1;
          if (now > skipped) continue;
          if (screen) {
            if (baseScreen == null) { baseScreen = lowDraw(plan, screen); runs += SCREEN; }
            runs += SCREEN;
            if (lowDraw(trial, { ...screen, atLeast: beat(Math.max(baseScreen, pick?.screen ?? best), SCREEN) }) == null) continue;
          }
          const share = lowDraw(trial, { reuse, atLeast: beat(pick?.share ?? best, deals) });
          runs += deals;
          if (share == null) continue;             // it can't beat the pick: not judged further
          const ok = keep(trial, share, now, w);
          if (ok) pick = { share, trial, now, screen: screen ? baseScreen : null, o: ok.o, real: ok.real };
        }
        // a card rule, the planned chain kept: only the substitution when a named card is missing
        const nowRule = turn.cards ?? 'np-first';
        for (const rule of TRY_RULES) {
          if (rule === nowRule) continue;
          const trial = clone(plan);
          trial[w].turns[k] = { ...trial[w].turns[k], cards: rule };
          const now = skippedIn(runAt(withPlan(input, trial, false), 'low', { from: from(w)?.low ?? null }));
          runs += 1;
          if (now > skipped) continue;
          // (from the same saved turn as the skills', and stopped once it can't beat the best)
          const share = lowDraw(trial, { reuse, atLeast: beat(pick?.share ?? best, deals) });
          runs += deals;
          if (share == null) continue;
          const ok = keep(trial, share, now, w);
          if (ok) pick = { share, trial, now, o: ok.o, real: ok.real };
        }
      }
    }
    if (!pick) break;
    plan = pick.trial;
    best = pick.share;
    skipped = pick.now;
    if (pick.o) base = pick.o;
    if (pick.real != null) rolled = pick.real;
  }
  return { waves: plan, low: best, rolled, runs, changed: JSON.stringify(plan) !== JSON.stringify(waves) };
}

/** A searched plan finished: tidied, card rules picked (`search`: other rules tried), odds, margin, the why; skills counted again. */
/**
 * H2, bounded: named remaining-deck indices for a turn whose chain already pins servant and colour.
 * Each card slot is assigned an unused index of that servant's deck in that colour. The product is
 * capped (DECK_ASSIGN_CAP), not an enumeration of all 15-card pile permutations.
 */
const DECK_ASSIGN_CAP = 8;
const namedCardOf = (x) => {
  const m = String(x ?? '').match(/^card:(\d+):(buster|arts|quick)(?::crit|:stars)?$/);
  return m ? { place: Number(m[1]), colour: m[2] } : null;
};
function deckAssignmentsForTurn(turn, data, facts, whoAtTurn) {
  const chain = turn.chain;
  if (!Array.isArray(chain) || !chain.some((x) => namedCardOf(x))) return [turn];
  const slots = chain.map((x) => namedCardOf(x));
  const options = slots.map((s) => {
    if (!s) return [null];
    const who = whoAtTurn(s.place);
    const cards = (data?.servants?.[facts.units[who - 1]?.name]?.cards ?? []).map((c) => CARD[Number(c)]);
    const idxs = cards.map((c, i) => (c === s.colour ? i : -1)).filter((i) => i >= 0);
    return idxs.length ? idxs : [null];
  });
  const out = [];
  const walk = (i, acc, taken) => {
    if (out.length >= DECK_ASSIGN_CAP) return;
    if (i === slots.length) {
      if (acc.some((x) => x != null)) out.push({ ...turn, deck: acc.slice() });
      return;
    }
    const place = slots[i]?.place ?? 0;
    const used = taken.get(place) ?? new Set();
    for (const idx of options[i]) {
      if (idx != null && used.has(idx)) continue;
      const next = new Map(taken);
      if (idx != null) next.set(place, new Set(used).add(idx));
      acc[i] = idx;
      walk(i + 1, acc, next);
    }
  };
  walk(0, Array(slots.length).fill(null), new Map());
  return out.length ? out : [turn];
}

function pinNamedDecks(input, waves, facts, deals) {
  let plan = clone(waves);
  let odds = oddsOf(input, plan, { deals });
  let rolled = oddsOf(input, plan, { deals, crits: undefined });
  let low = oddsOf(input, plan, { deals, crits: undefined, roll: 'low' });
  let runs = deals * 3;
  const drawn = { crits: undefined };
  for (let w = plan.length - 1; w >= 0; w--) {
    for (let k = (plan[w].turns ?? []).length - 1; k >= 0; k--) {
      const turn = plan[w].turns[k];
      // every deal clears at both rolls and with every crit landing: no assignment can do better
      if (low.all >= 1 && rolled.all >= 1 && odds.all >= 1) continue;
      const alts = deckAssignmentsForTurn(turn, input.data, facts, (place) => whoAt(plan, w, Infinity, place, facts, k));
      if (alts.length <= 1 && alts[0] === turn) continue;
      const store = () => ({ w, k, store: new Map() });        // the trials differ from this turn on
      const [lowFrom, rolledFrom, oddsFrom] = [store(), store(), store()];
      for (const alt of alts) {
        if (JSON.stringify(alt.deck ?? null) === JSON.stringify(turn.deck ?? null)) continue;
        const trial = clone(plan);
        trial[w].turns[k] = alt;
        // the lowest roll first, the crits drawn next, every crit last: a count is only taken when the ones before
        // it tie, and stopped once it can't
        const l = clearsOf(input, trial, { deals, ...drawn, roll: 'low', reuse: lowFrom, atLeast: tieing(low.all, deals), hard: hardest(low) });
        runs += deals;
        if (l == null) continue;
        if (l <= low.all + 1e-9) {
          const r = clearsOf(input, trial, { deals, ...drawn, reuse: rolledFrom, atLeast: tieing(rolled.all, deals), hard: hardest(rolled) });
          runs += deals;
          if (r == null) continue;
          runs += deals;
          if (r <= rolled.all + 1e-9 && clearsOf(input, trial, { deals, reuse: oddsFrom, atLeast: beat(odds.all, deals), hard: hardest(odds) }) == null) continue;
        }
        plan = trial;
        odds = oddsOf(input, plan, { deals });
        rolled = oddsOf(input, plan, { deals, ...drawn });
        low = oddsOf(input, plan, { deals, ...drawn, roll: 'low' });
      }
    }
  }
  return { waves: plan, odds, rolled, low, runs, changed: JSON.stringify(plan) !== JSON.stringify(waves) };
}

export function finishPlan(input, plan, facts, deals, search = false, nearLow = false) {
  // an NP Wave that doesn't clear at the lowest roll: a skill or two moved to another turn first (rebalance)
  const moved = search ? null : rebalance(input, plan.waves, plan.from ?? 0, plan.pinned ?? []);
  const start = moved ? { ...plan, waves: moved.waves } : plan;
  // (polishing starts from the plan as it was before its needless crits were dropped: polishCrits may make them pay)
  const tidy = search ? { waves: plan.crited ?? plan.waves, runs: 0 } : tidyPlan(input, start.waves, { from: plan.from ?? 0, pinned: plan.pinned ?? [], facts, deals });
  if (moved) tidy.runs += moved.runs;
  let cards = pickCards(input, tidy.waves, deals, search, plan.from ?? 0);
  if (search && cards.odds.all < 1) {
    const hand = handControl(input, cards.waves, facts, deals, plan.from ?? 0, cards.odds);
    cards = { waves: hand.waves, odds: hand.odds, runs: cards.runs + hand.runs };
  }
  let o = outcome(input, cards.waves);
  // crits left to the stars: how often the plan clears with the deal and the crits both drawn, as a
  // run goes (a crit card the deal doesn't give can't crit: 伊什塔尔's skill 3 keeps the others' cards
  // out, so hers are there); the shuffles above count every crit that can land
  const starCrits = o.low.waves.some((w) => critOddsOf(w) != null);
  let rolled = starCrits ? oddsOf(input, cards.waves, { deals, crits: undefined }) : null;
  // the plans worth it (search: the best few) polished on those shuffles
  if (search && rolled && rolled.all < 1) {
    const polished = polishCrits(input, cards.waves, facts, deals, rolled.all);
    cards = { ...cards, runs: cards.runs + polished.runs };
    if (polished.rolled > rolled.all) {
      cards = { ...cards, waves: polished.waves, odds: oddsOf(input, polished.waves, { deals }) };
      rolled = { all: polished.rolled };
      o = outcome(input, cards.waves);
    }
  }
  // the crits it doesn't need dropped (A2), last: the NP alone, or with one crit, where the finished plan clears as
  // well (every Wave as sure, as many shuffles with every crit that can land and with the crits drawn)
  let crited = null;
  if (starCrits) {
    const lean = decrit(input, cards.waves, { from: plan.from ?? 0, deals });
    cards = { ...cards, runs: cards.runs + lean.runs };
    if (lean.changed) {
      crited = cards.waves;
      cards = { ...cards, waves: lean.waves, odds: lean.odds };
      o = outcome(input, cards.waves);
      rolled = o.low.waves.some((w) => critOddsOf(w) != null) ? lean.rolled : null;
    }
  }
  let steps = cards.waves.flatMap((w) => w.turns.flatMap((turn) => turn.do ?? []));
  let npWaves = cards.waves.map((w) => w.turns.some((turn) => npsOf(turn).length));
  // how often the plan clears at the lowest roll, the crits drawn (every plan, not only a Wave left
  // to cards).  If that is still under the bar while the plan is sure with planned crits assumed,
  // add an unused skill or a card rule that raises the low-roll count (polishLow).
  let lowOdds = oddsOf(input, cards.waves, { deals, crits: undefined, roll: 'low' });
  const sureNow = o.sure.filter((x, w) => x && npWaves[w]).length === npWaves.filter(Boolean).length;
  // (`nearLow`, the party finder's: only a plan that clears at least CRIT_BAR of the shuffles, every crit landing; on
  // 淘金热 / 94151105's judged parties polishLow made a plan pass only from there, and the others were 90% of its time)
  if (lowOdds && lowOdds.all < CRIT_BAR && sureNow && !(nearLow && cards.odds.all < CRIT_BAR)) {
    const lift = polishLow(input, cards.waves, facts, deals, lowOdds.all);
    cards = { ...cards, runs: cards.runs + lift.runs };
    if (lift.changed && lift.low > lowOdds.all + 1e-9) {
      cards = { ...cards, waves: lift.waves, odds: oddsOf(input, lift.waves, { deals }) };
      o = outcome(input, cards.waves);
      rolled = o.low.waves.some((w) => critOddsOf(w) != null)
        ? (lift.rolled != null ? { all: lift.rolled } : oddsOf(input, cards.waves, { deals, crits: undefined }))
        : null;
      lowOdds = oddsOf(input, cards.waves, { deals, crits: undefined, roll: 'low' });
    }
  }
  // H2: once the chain is chosen, a bounded set of named deck indices, judged through oddsOf / handOdds.
  // (`nearLow`: as polishLow, only a plan at CRIT_BAR of the shuffles; on the four judged queues it changed no plan)
  if (search && !(nearLow && cards.odds.all < CRIT_BAR)) {
    const pinned = pinNamedDecks(input, cards.waves, facts, deals);
    cards = { ...cards, runs: cards.runs + pinned.runs };
    if (pinned.changed) {
      cards = { ...cards, waves: pinned.waves, odds: pinned.odds };
      o = outcome(input, cards.waves);
      rolled = o.low.waves.some((w) => critOddsOf(w) != null) ? pinned.rolled : null;
      lowOdds = pinned.low;
    }
  }
  steps = cards.waves.flatMap((w) => w.turns.flatMap((turn) => turn.do ?? []));
  npWaves = cards.waves.map((w) => w.turns.some((turn) => npsOf(turn).length));
  return {
    ...plan,
    waves: cards.waves,
    crited,
    npWaves: npWaves.filter(Boolean).length,
    sure: o.sure.filter((x, w) => x && npWaves[w]).length,
    maybe: o.maybe.filter((x, w) => x && npWaves[w]).length,
    left: o.left.reduce((n, x, w) => n + (npWaves[w] && !o.sure[w] ? x : 0), 0),
    skills: steps.filter((x) => Array.isArray(x.skill) || ('master' in x && !Array.isArray(x.swap))).length,
    spells: steps.filter((x) => 'spell' in x).length,
    odds: { all: cards.odds.all, waves: cards.odds.waves.map((x) => x.cleared) },
    // the chance every crit left to the stars lands (null: none are): the plan is sure only then
    crits: rolled ? Math.round(rolled.all * 100) / 100 : null,
    // the share of shuffles that clear at the lowest roll, the crits drawn
    low: lowOdds ? Math.round(lowOdds.all * 100) / 100 : null,
    margin: marginOf(o.low),
    turns: cards.waves.reduce((n, w) => n + w.turns.length, 0),
    why: explainPlan(input, cards.waves, facts, o.low),
    // who fires on each turn of each Wave ([Wave][turn] names), for a Wave of several turns (A11)
    npTurns: cards.waves.map((w, i) => w.turns.map((turn, k) => npsOf(turn).map((p) => facts.units[whoAt(cards.waves, i, Infinity, p, facts, k) - 1]?.name ?? null))),
    nps: cards.waves.map((w, i) => [...new Set(w.turns.flatMap((turn, k) => npsOf(turn).map((p) => facts.units[whoAt(cards.waves, i, Infinity, p, facts, k) - 1]?.name ?? null)))]),
    runs: tidy.runs + cards.runs + 2 + (rolled ? deals : 0) + (lowOdds ? deals : 0),
  };
}

/**
 * planQuest's answers from several workers, each with a `share` of the line-ups (D5), as one:
 * the plans once each, best first (finalRank, or rank when not finished), the first `keep`; the
 * charge check of the first; the runs added up.
 */
export function mergePlans(results, keep = 5) {
  const got = results.filter(Boolean);
  const plans = uniqueWaves(got.flatMap((r) => r.plans ?? []));
  const finished = plans.every((p) => p.odds);
  plans.sort(finished ? finalRank : rank);
  return {
    check: got[0]?.check ?? null, plans: plans.slice(0, keep),
    runs: got.reduce((n, r) => n + (r.runs ?? 0), 0), finishRuns: got.reduce((n, r) => n + (r.finishRuns ?? 0), 0),
  };
}

/** A finished plan that clears for sure: every NP Wave at the lowest roll, and every shuffle (so the card Waves too). */
export function clearsSure(p) {
  return p.sure === p.npWaves && p.odds.all >= 1;
}

// finished plans: those that clear for sure first (a card Wave that every shuffle clears is as
// good as an NP), then the fewest turns (A11), then the share of shuffles that clear, how often the crits and deal let it
// clear (crits left to the stars), the most NP Waves sure (the nearest of
// those that don't clear), fewest command spells, the most damage to spare, fewest skills
export function finalRank(a, b) {
  // plans that pass first (sure, and clearing at least CRIT_BAR of the time with the crits and the deal drawn);
  // among them the higher official low-roll share (p.low), so a pass that is only barely at the
  // bar at low does not evict one that holds more often there; then the fewest turns, then the fewest
  // NPs fired (a Wave left to crits plays faster: docs/autoplan-crit-plan.md B5), then the real rate.
  // Of the others, the official real rate and official low-roll share first, so an assumed-crit sure
  // plan that is weaker on both official scores does not evict a better official sibling still under the bar;
  // then assumed-crit sure, then fewer turns (one that clears in most shuffles beats a shorter one that never does)
  const pa = clearsReally(a);
  const pb = clearsReally(b);
  const officialLow = (p) => p.low ?? 0;
  return Number(pb) - Number(pa)
    || (pa && pb ? officialLow(b) - officialLow(a) || (a.turns ?? 0) - (b.turns ?? 0) || npCount(a) - npCount(b) || realRate(b) - realRate(a)
      : realRate(b) - realRate(a) || officialLow(b) - officialLow(a) || Number(clearsSure(b)) - Number(clearsSure(a)) || (a.turns ?? 0) - (b.turns ?? 0))
    || b.odds.all - a.odds.all || b.sure - a.sure
    || a.spells - b.spells || b.margin - a.margin || a.skills - b.skills;
}

/** How often a finished plan clears: with the crits and the deal drawn where it leaves crits to the stars, else its shuffles' share. */
export function realRate(p) {
  return p.crits ?? p.odds.all;
}

/**
 * A finished plan that passes: sure (clearsSure), and clearing at least CRIT_BAR of the time, its crits drawn; one
 * with a Wave left to cards at least CRIT_BAR of the time at the lowest roll too (p.low), so it beats an NP plan
 * only when it holds at the roll the NP Waves are judged at.
 */
/**
 * The lenient bar (docs/autoplan-crit-plan.md §52), for reports only: clears at least CRIT_BAR of the time at the plan's
 * roll, its crits and deal drawn, as a share is judged at its own roll; no lowest-roll check.  The search and finalRank
 * still go by clearsReally.
 */
export function clearsAtRoll(p) {
  return realRate(p) >= CRIT_BAR;
}

export function clearsReally(p) {
  return clearsSure(p) && realRate(p) >= CRIT_BAR && (p.low == null || p.low >= CRIT_BAR);
}

// the NPs a finished plan fires (each turn's, support NPs too)
const npCount = (p) => (p.npTurns ?? []).reduce((n, w) => n + w.reduce((m, t) => m + t.length, 0), 0);

/**
 * Recording only: seeds the current engine already uses. Does not change search or battle math.
 * Search and simulate() start mulberry32(1); each handOdds deal d uses mulberry32(d) and
 * critSeed 7919 + d * 104729 (ui/core/sim/run.js). Star-crit probes use mulberry32(20240613).
 */

/**
 * Official clearsReally labels for a plan as written, with the recorded deal count
 * and seed policy already used by oddsOf / handOdds. Does not tidy, polish, or
 * otherwise rewrite the waves, and does not change Auto plan search.
 * Rare hand-deal misses (fewer than 10 of 60 deals fail the original written
 * order, and those deals clear when the planned cards are forced) may re-plan
 * the card play order on the deals the original would fail; already-passing
 * deals keep the original order. Skills, NPs, CE, party, mystic code and targets
 * stay. Auto plan / Party Finder search does not use this path.
 */
// `drawnSure` (§57, for a share's plan): a Wave sure only by its written cards ("card:..." in a turn's chain) counts as
// sure only if it also clears in every deal at the lowest roll where the Waves before it did (the cards drawn,
// `counted.low.byDeal`): a written card is one deal of many, not a certain one.
export function certifyExactPlan(input, plan, { deals = 60, drawnSure = false, known = null } = {}) {
  const waves = plan?.waves;
  if (!Array.isArray(waves) || !waves.length) {
    return { clears_really: false, finished: null, runs: 0, error: 'plan has no waves' };
  }
  try {
    const o = outcome(input, waves);
    const counted = officialOddsWithReplan(input, waves, { deals, known });
    const odds = counted.avg;
    const starCrits = (o.low?.waves ?? []).some((w) => critOddsOf(w) != null);
    const rolled = starCrits ? counted.avg : null;
    const lowOdds = counted.low;
    const npFlags = waves.map((w) => (w.turns ?? []).some((turn) => npsOf(turn).length));
    const npWaves = npFlags.filter(Boolean).length;
    const written = (w) => (waves[w]?.turns ?? []).some((turn) => (turn.chain ?? []).some((x) => typeof x === 'string' && x.startsWith('card:')));
    const holds = (w) => {
      const reach = (lowOdds?.byDeal ?? []).filter((row) => row.slice(0, w).every(Boolean));
      return reach.length > 0 && reach.every((row) => row[w]);
    };
    const sure = (o.sure ?? []).filter((x, w) => x && npFlags[w] && (!drawnSure || !written(w) || holds(w))).length;
    const finished = {
      waves,
      npWaves,
      sure,
      odds: { all: odds?.all ?? 0, waves: (odds?.waves ?? []).map((x) => x.cleared) },
      crits: rolled ? Math.round(rolled.all * 100) / 100 : null,
      low: lowOdds ? Math.round(lowOdds.all * 100) / 100 : null,
      runs: 2 + counted.runs,
      replan: counted.replan,
    };
    return { clears_really: clearsReally(finished), finished, runs: finished.runs };
  } catch (error) {
    return { clears_really: false, finished: null, runs: 0, error: String(error?.message ?? error) };
  }
}

/**
 * What certifyExactPlan's scores can't fall short of `base` (another certifyExactPlan's `finished`, over the same deals)
 * for, known without its two full counts (组队's trimParty, AUTOPLAN.md §11 B15): 'worse' when a Wave less is sure, or
 * more deals miss at one roll than `base` misses and than a re-planned card order may mend (PLAY_ORDER_REPLAN_LIMIT);
 * 'clears' when every deal clears at both rolls; null when it takes the full count.  `hard` {avg, low}: misses by seed,
 * the deals the trials before it missed come first; `known` {avg, low}: filled with the deals played (certifyExactPlan's).
 */
export function certifyQuick(input, plan, base, { deals = 60, hard = { avg: [], low: [] }, known = { avg: [], low: [] } } = {}) {
  const waves = plan.waves;
  const o = outcome(input, waves);                 // (what a party can't be played with throws: the caller's full count says so)
  if (waves.filter((w, i) => o.sure[i] && (w.turns ?? []).some((turn) => npsOf(turn).length)).length < base.sure) return 'worse';
  const missed = (share) => deals - Math.round((share ?? 0) * deals);
  let every = true;
  for (const [roll, share] of [['low', base.low], ['avg', base.odds.all]]) {
    const got = handClears(withPlan(input, waves, true), { deals, roll, hard: hard[roll], seen: known[roll], atLeast: deals - Math.max(PLAY_ORDER_REPLAN_LIMIT - 1, missed(share)) });
    if (!got) return 'worse';
    if (got.all < deals) every = false;
  }
  return every ? 'clears' : null;
}

export function planningSeeds(options = {}) {
  const deals = options.deals ?? 60;
  const hand = (n) => ({ generator: 'mulberry32', first: 1, last: n, deals: n, critSeed: { base: 7919, stride: 104729 } });
  return {
    battle: { generator: 'mulberry32', seed: 1 },
    hand: hand(deals),
    screen: hand(POOL_DEALS),
    stars: { generator: 'mulberry32', seed: 20240613 },
    roll: options.roll ?? null,
  };
}

/**
 * Recording only: sim counts, returned-candidate size, and first passing plan rank
 * (1-based in the finished list, by clearsReally / finalRank). Does not change search.
 */
export function planRecord(result, options = {}) {
  const plans = result?.plans ?? [];
  const searchRuns = result?.runs ?? 0;
  const finishRuns = result?.finishRuns ?? 0;
  const idx = plans.findIndex((p) => p?.odds && clearsReally(p));
  const firstPassingRank = idx >= 0 ? idx + 1 : null;
  return {
    searchRuns,
    finishRuns,
    simCount: searchRuns + finishRuns,
    candidateCount: plans.length,
    firstPassingRank,
    candidateSetSolvable: firstPassingRank != null,
    firstPassSimCount: result?.firstPassSimCount ?? null,
    seeds: planningSeeds(options),
    ...(Array.isArray(result?.finishLog) ? { finishLog: result.finishLog } : {}),
  };
}
