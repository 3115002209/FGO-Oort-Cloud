// 战斗模拟 (ui/core/sim.js): The plan through the quest: run (with checkpoints after each Wave and before each turn), and what the app calls:
// simulate (three rolls), runAt, handOdds (shuffles), fieldStart (Auto plan's party summary), turn results.

import { cardCritStateOf } from '../team.js';
import { CARD, clamp, mulberry32, planRollOf, RANDOM, rollOf, round2, WAITS } from './rules.js';
import { funcTable, sumBuffs } from './units.js';
import { Battle } from './battle.js';
import { npColourOf, npOfUnit, skillOf, unitForms } from './forms.js';
import { applySteps, playTurn } from './turn.js';
import { panelCacheKey } from './panel.js';

/** The plan through the quest at one random roll. */
/**
 * `from`: a checkpoint {battle, waves} a run left after its first Waves (`save`), to go on from
 * there instead of playing them again (AUTOPLAN D2: the planner's candidates share their earlier
 * Waves); the plan's Waves before it are taken as played.  `save(w, checkpoint)` is called after
 * each Wave with a copy of the battle as it stands.
 */
// The battle as it starts, the front line entered (passives, appends, CEs, class boards), kept by the
// game data and settings, then the party and everything else the start depends on: a run from the start
// goes on from a copy of it (the planner's shuffles start thousands of times from the same).  A start
// that draws from the shuffle or the crit draws isn't kept (false): those differ from run to run.
const STARTS = new WeakMap();
const COLOUR_IDS = new WeakMap();
let colourIds = 0;
const PROBE = () => {
  const f = () => { f.used = true; return 0.5; };
  f.used = false;
  f.clone = () => mulberry32(1);
  return f;
};

function startOf(input, random) {
  const fresh = () => {
    const b = new Battle({ ...input, random });
    for (const u of b.front()) b.enter(u);
    return b;
  };
  const { data, settings, team } = input;
  if (!data || typeof data !== 'object' || !settings || typeof settings !== 'object') return fresh();
  const byData = STARTS.get(data) ?? STARTS.set(data, new WeakMap()).get(data);
  const memo = byData.get(settings) ?? byData.set(settings, new Map()).get(settings);
  let colourId = null;
  if (typeof input.colourOf === 'function') {
    if (!COLOUR_IDS.has(input.colourOf)) COLOUR_IDS.set(input.colourOf, colourIds++);
    colourId = COLOUR_IDS.get(input.colourOf);
  }
  const key = JSON.stringify([team?.servants ?? null, team?.supportPlace ?? null, team?.sim?.boards ?? null, team?.sim?.choices ?? null,
    team?.sim?.pillarN ?? null, team?.sim?.pillarWeakenN ?? null, team?.sim?.pillarCutOnly ?? null, random, input.hand !== false, Boolean(input.explain), Boolean(input.buffs), input.crits ?? null, colourId,
    panelCacheKey(team,data,settings)]);
  let kept = memo.get(key);
  if (kept === false) return fresh();
  if (!kept) {
    const rng = PROBE();
    const b = new Battle({ ...input, random, rngFactory: () => rng });
    const crit = PROBE();
    b.critRng = crit;
    for (const u of b.front()) b.enter(u);
    kept = rng.used || crit.used ? false : b;
    if (memo.size > 200) memo.clear();
    memo.set(key, kept);
    if (!kept) return fresh();
  }
  const b = kept.copy();
  b.plan = team?.plan ?? null;
  b.at = null;
  b.rng = (input.rngFactory ?? (() => mulberry32(1)))();
  b.critRng = mulberry32(input.critSeed ?? 7919);
  return b;
}

/**
 * Each enemy's HP as Wave `w` starts, its passives on ({n, hp}, null when the quest can't be played): what the
 * battle page shows with 战斗模拟 off (the quest lists the HP before 本能の警鐘 and the like raise it).
 */
export function waveStartFoes(data, w) {
  const wave = data?.quest?.waves?.[w];
  if (!wave) return null;
  try {
    const b = new Battle({ team: { servants: [], plan: null }, data, settings: [], random: RANDOM.avg });
    b.startWave(wave);
    return b.enemies.map((e) => ({ n: e.n, hp: e.hp ?? e.maxHp }));
  } catch {
    return null;
  }
}

/** input.force [{w, k, branch}] (or one): the branch (0: the turn itself) plan turn (w, k) plays whatever the deal, else null. */
function forceAt(input, w, k) {
  const f = [].concat(input.force ?? []).find((x) => x && x.w === w && x.k === k);
  return f ? f.branch ?? 0 : null;
}

export function run(input, random, { from = null, save = null, saveTurn = null, quit = null } = {}) {
  // `from`: a checkpoint, after a Wave ({battle, waves}) or before a Wave's turn (`mid`: {w, k, waits, done});
  // `saveTurn(w, k, checkpoint)`: one is kept before each turn after a Wave's first
  // `quit`: once Wave `quit` is played the run ends as soon as a Wave hasn't fallen (handClears: the quest isn't cleared)
  const resumed = from?.battle?.copy() ?? null;
  const b = resumed ?? startOf(input, random);
  // dealt: the shuffles (handOdds), standing for real runs: a named card must be in the hand to play
  b.dealt = Boolean(input.dealt);
  // a plan turn's own roll (turn.roll) is played only in the run at the team's roll (simulate's avg)
  b.turnRolls = Boolean(input.turnRolls);
  const waves = input.team.plan?.waves ?? [];
  const questWaves = input.data.quest?.waves ?? [];
  const count = Math.max(waves.length, questWaves.length);
  const out = resumed ? from.waves.slice() : [];
  const mid = resumed ? from.mid ?? null : null;
  for (let w = out.length; w < count; w++) {
    const resumed = mid && mid.w === w;
    if (!resumed) { b.startWave(questWaves[w]); b.target = null; }
    const turns = waves[w]?.turns?.length ? waves[w].turns : [{}];
    const done = resumed ? { ...mid.done, turns: mid.done.turns.slice() }
      // each foe's HP as the Wave starts, its passives on (Laplace's start: 冠位研鑽戦〔ライダー〕's 本能の警鐘 puts
      // ノア・ゾーハル at 3,152,503, not the quest's 1,682,503)
      : { w, enemies: b.enemies.map((e) => ({ n: e.n, name: e.name, className: e.className, hp: e.hp ?? e.maxHp, face: e.face, figure: e.figure })),
          reserve: b.reserve.length, turns: [], known: Boolean(questWaves[w]) };
    // the planned turns in order, until the Wave is cleared; a turn waiting for a
    // hand plays plain attacks until it is dealt (the plan stays)
    let cleared = false;
    let k = resumed ? mid.k : 0;
    let waits = resumed ? mid.waits : 0;
    while (!cleared && k < turns.length) {
      const turn = turns[k];
      if (saveTurn && k > 0 && !(resumed && k === mid.k)) {
        const copy = b.copy();
        if (copy) saveTurn(w, k, { battle: copy, waves: out.slice(), mid: { w, k, waits, done: { ...done, turns: done.turns.slice() } } });
      }
      // the hand is judged on the turn's deal (playTurn's waitHand)
      b.at = { w, k };
      // input.force [{w, k, branch}] (or one): that turn plays that branch (0: the turn itself) at once, whatever the deal
      const force = forceAt(input, w, k);
      const r = playTurn(b, turn, 0, { waitHand: force == null && waits < WAITS, force });
      const waiting = Boolean(r.waitedHand);
      delete r.waitedHand;
      Object.assign(r, { k, waiting: waiting || undefined });
      done.turns.push(r);
      cleared = questWaves[w] ? r.cleared : false;
      if (waiting) waits += 1;
      else k += 1;
    }
    done.cleared = cleared;
    done.left = cleared ? [] : b.alive().map((e) => ({ n: e.n, name: e.name, hp: e.hp })).concat(b.reserve.map((e) => ({ name: e.name, hp: e.hp, reserve: true })));
    done.skipped = Math.max(0, turns.length - 1 - (done.turns.at(-1)?.k ?? -1));     // planned turns the Wave never needed
    out.push(done);
    if (quit != null && w >= quit && out.some((x) => !x.cleared)) break;
    if (save) { const copy = b.copy(); if (copy) save(w, { battle: copy, waves: out.slice() }); }
  }
  return { waves: out, notes: [...b.notes].map((x) => JSON.parse(x)) };
}

/** The battle played up to the skills of wave `w` turn `k` (`steps` of them): the turns before it whole, that turn's
 *  chain not yet. */
function playTo(input, w, k, steps = Infinity) {
  const b = new Battle({ ...input, random: 1 });
  const waves = input.team?.plan?.waves ?? [];
  const questWaves = input.data?.quest?.waves ?? [];
  for (const u of b.front()) b.enter(u);
  const wave = Math.max(0, w);
  for (let wi = 0; wi <= wave; wi++) {
    b.startWave(questWaves[wi]);
    const turns = waves[wi]?.turns ?? [];
    const end = wi === wave ? Math.min(Math.max(0, k), turns.length - 1) : turns.length - 1;
    for (let ki = 0; ki <= end; ki++) {
      const turn = turns[ki] ?? {};
      if (wi === wave && ki === end) { b.openHand(); applySteps(b, turn, steps); }
      else playTurn(b, turn, 0, { force: forceAt(input, wi, ki) });
    }
  }
  return b;
}

/**
 * NP colour in each of the six places after the skills of wave `w` turn `k`, before that
 * turn ends. The same NP damage would fire: the latest live tdTypeChange, else the NP of
 * the live transform form (SetLimitCount), else their own NP. The colour is that NP's card.
 */
export function npColours(input, w = 0, k = 0) {
  return playTo(input, w, k).field.map((u) => (u ? npColourOf(u) : null));
}

/**
 * Live form in each place after `steps` of wave `w` turn `k` (and every earlier
 * turn). `steps` 0 is the turn before its skills; the turn's step count is after
 * them. Each entry is {limit, face, skills, skillLv} or null. `face` is the 1-based portrait the
 * battle plate uses for that limit (null when a costume has no picture yet); `skills` its skills
 * 1-3 as it has them then (null where none), `skillLv` their levels.
 */
export function formAt(input, w = 0, k = 0, steps = Infinity) {
  const b = playTo(input, w, k, steps);
  // each place's skill cooldowns at that moment (a skill that starts the battle charging counts: 雨之魔女梣's
  // skill 3) and the mystic code's (`mcCd` on the list): the battle page greys a skill still cooling
  const forms = unitForms(b).map((f, i) => (f ? { ...f, cd: b.field[i]?.cd?.slice() ?? null } : f));
  forms.mcCd = b.mcCd?.slice() ?? null;
  return forms;
}

/**
 * The plan through the quest at one roll ('low', 'avg', 'high' or a number), as one of
 * simulate()'s three: {waves, notes}.  `from` / `save`: go on from a checkpoint, keep one after
 * each Wave (run).
 */
export function runAt(input, roll = 'avg', { from = null, save = null } = {}) {
  // crits the stars decide: at the lowest roll only the certain ones, at the highest any that can land
  const crits = input.crits ?? (roll === 'low' ? 'sure' : roll === 'high' ? 'all' : 'likely');
  // 'low' is the roll Auto plan judges "sure" at: its 伤害随机数 (input.planRoll), 0.9 unless chosen
  const at = typeof roll === 'number' ? roll : roll === 'low' && input.planRoll != null ? planRollOf(input) : RANDOM[roll] ?? RANDOM.avg;
  return run({ ...input, crits }, at, { from, save });
}

/** Whether a plan leaves some card's crit to the stars (`:stars`). */
const hasStarCrits = (plan) => (plan?.waves ?? []).some((w) => (w.turns ?? []).some((t) => (t.chain ?? []).some((x) => cardCritStateOf(x) === 'stars')));

/**
 * Each of the six places as it takes the field (for the auto planner):
 * {name, atk, gauge, regen, free, after, np, npLevel, skills, skillLv} or null.  gauge: NP %
 * from passives, appends and CE, and for the front line from its first turn's start
 * (selfturnstartFunction); regen: NP % regained at the end of each turn on the field (regainNp
 * alone); free: [k] the NP % it gets from the end of its k-th turn on the field to the start
 * of the next when nothing is used (regainNp with its turns, a CE's or passive's delayFunction,
 * turn-end and turn-start triggers), for `turns` turns; after: [{skill, level}] the skills cast
 * once its NP is done (treasureDeviceAfterFunction, a CE's refund); aoe: the command cards
 * that hit every enemy ('extra' for U-奥尔加玛丽's); np: the NP it fires;
 * skills: its skills 1-3 in the live form (null where it has none).  The front line enters
 * together; each back-line servant then enters on its own, as an Order Change would.
 */
export function fieldStart(input, { turns = Math.max(3, input.data?.quest?.waves?.length ?? 0) + 1 } = {}) {
  const read = (u, b) => ({
    name: u.name, atk: u.atk, gauge: u.gauge, regen: sumBuffs(u, ['regainNp']) / 100, np: npOfUnit(u) ?? null,
    npLevel: u.npLevel, skills: [1, 2, 3].map((n) => skillOf(u, n)), skillLv: u.skillLv.slice(),
    aoe: [...b.aoeCards(u)].map((n) => CARD[n]),          // command cards that hit every enemy (U-奥尔加玛丽's Extra)
    after: u.buffs.filter((b) => b.type === 'treasureDeviceAfterFunction' && b.turns !== 0 && b.count !== 0)
      .map((b) => ({ skill: { ...funcTable(u), ...(b.from ?? {}) }[b.value] ?? null, level: clamp(b.value2 || 1, 1, 10) }))
      .filter((x) => x.skill),
  });
  // the turns played with nothing used: the NP each unit gets between one turn's start and the next's
  const freeOf = (b, units) => {
    const free = units.map(() => []);
    for (let k = 0; k < turns; k++) {
      const before = units.map((u) => u.gauge);
      b.endTurn([]);
      b.startTurn();
      units.forEach((u, i) => free[i].push(Math.round((u.gauge - before[i]) * 100) / 100));
    }
    return free;
  };
  const fresh = () => {
    const b = new Battle({ ...input, random: 1 });
    for (const u of b.front()) b.enter(u);
    return b;
  };
  const b = fresh();
  b.startTurn();
  const out = b.field.map((u, i) => (u && i < 3 ? read(u, b) : null));
  // master skills cool this much faster each turn (a Grand board's 御主技能冷却速度提升 on one's own Grand
  // servant: the support's doesn't count), as endTurn ticks them
  out.masterFaster = Math.max(0, Math.trunc(b.fieldBest('shortenUserEquipSkill', { support: false })));
  const front = b.field.slice(0, 3).filter(Boolean);
  freeOf(b, front).forEach((free, i) => { out[b.field.indexOf(front[i])].free = free; });
  for (let i = 3; i < 6; i++) {
    const other = fresh();
    const u = other.field[i];
    if (!u) continue;
    other.enter(u);
    out[i] = read(u, other);
    // it comes in mid-turn (Order Change): its first turn ends, then the next starts
    out[i].free = freeOf(other, [u])[0];
  }
  return out;
}

/**
 * The plan worked through at the lowest, middle and highest rolls:
 * {low, avg, high} (each {waves: [{w, enemies, turns: [{k, repeat, steps:
 * [{gauges, skipped?}], start, end, chain: [{slot, place, name, oc, card,
 * gauge, targets: [{n, damage, hpBefore, hpAfter, killed, np, stars}], refund} | {kind:'card', targets, refund, stars} | {kind:'card', unknown} |
 * {low, gauge} | {missing}], cleared}], cleared, skipped}], notes}),
 * with `waves` summed up: [{w, sure, maybe, turns}] (sure: cleared at the
 * lowest roll; maybe: at the highest only; turns: turns taken at the shown roll).  `avg` is played at the
 * shown roll (rollOf: the team's ⚙ 伤害随机数, 0.9 by default), not always the middle one.
 */
export function simulate(input) {
  const low = run({ ...input, crits: 'sure' }, RANDOM.low);
  const avg = run({ ...input, crits: 'likely', turnRolls: true }, rollOf(input));
  const high = run({ ...input, crits: 'all' }, RANDOM.high);
  // crits left to the stars: the lowest roll with every one that can land, and how likely they all are
  // (★ cards in the plan, or cards the rule picks from the hand: kept when some turn had one)
  const tried = hasStarCrits(input.team.plan) || input.hand !== false ? run({ ...input, crits: 'all' }, RANDOM.low) : null;
  const lucky = tried && tried.waves.some((w) => w.turns.some((t) => t.critOdds != null)) ? tried : null;
  const waves = avg.waves.map((x, w) => ({
    w, sure: low.waves[w]?.cleared ?? false, maybe: high.waves[w]?.cleared ?? false,
    turns: x.turns.length, planned: input.team.plan?.waves?.[w]?.turns?.length ?? 0,
    ...(lucky ? { ifCrits: lucky.waves[w]?.cleared ?? false, critOdds: critOddsOf(lucky.waves[w]) } : {}),
  }));
  return { low, avg, high, lucky, waves, notes: avg.notes };
}

/** The chance that every crit a Wave leaves to the stars lands (its turns' together), or null when none. */
export function critOddsOf(wave) {
  const list = (wave?.turns ?? []).map((t) => t.critOdds).filter((x) => x != null);
  return list.length ? round2(list.reduce((a, b) => a * b, 1)) : null;
}

/**
 * How the plan fares over many shuffles of the command deck, at the middle roll:
 * {deals, all, waves: [{w, cleared, turns}], turn}.  `all` is the share of deals
 * (0-1) that clear every Wave; a Wave's `cleared` its own share, `turns` the mean
 * turns it took when it was.
 * With `focus` {w, k}, `turn` is that plan turn the first time it plays:
 * {played (share of deals that reach it), gain: [mean NP % gained, places 1-3],
 * stars (mean)}.  Each deal is the whole quest with one seed, so the hands follow
 * each other as in a run; the free card places take what the hand gives.  `reuse` {w, store}:
 * plans that differ only from Wave w on share a store (a new Map for each w): each deal is
 * played up to Wave w once.
 */
export function handOdds(input, { deals = 100, focus = null, reuse = null, atLeast = 0, dealt = true, roll = 'avg' } = {}) {
  // `roll`: the damage roll each deal plays at ('low': Auto plan's, input.planRoll as runAt takes it)
  const at = roll === 'low' && input.planRoll != null ? planRollOf(input) : RANDOM[roll] ?? RANDOM.avg;
  // `dealt`: a named card plays only when the deal holds it (else the closest dealt card takes its place, as
  // in a run); false plays it as if dealt, the stars alone judged (Auto plan's screen: hand control comes later)
  // `atLeast`: the caller only cares whether this many deals or more clear; once the deals left can't
  // get there it stops, and says so (`short`) with `all` as the most it could still have reached
  const count = [];
  const turns = [];
  // each deal's result, in seed order ([Waves cleared]): a caller can read the first n deals off it
  const byDeal = [];
  let reached = 0;
  let all = 0;
  const gain = [0, 0, 0];
  let stars = 0;
  for (let seed = 1; seed <= deals; seed++) {
    // reuse {w, store}: the plans compared differ only from Wave w on, so each deal goes on from
    // where its Waves before w left it (kept in store by seed: AUTOPLAN D4)
    // (reuse.k > 0: they differ from that turn of Wave w on, and each deal goes on from before it)
    const atTurn = reuse && (reuse.k ?? 0) > 0;
    const kept = reuse && (reuse.w > 0 || atTurn) ? reuse.store.get(seed) : null;
    const save = reuse && reuse.w > 0 && !atTurn && !kept ? (w, c) => { if (w === reuse.w - 1) reuse.store.set(seed, c); } : null;
    const saveTurn = atTurn && !kept ? (w, k, c) => { if (w === reuse.w && k === reuse.k) reuse.store.set(seed, c); } : null;
    // crits the stars decide are drawn in each deal; a caller that counts every crit that can land
    // (Auto plan's critical cards: it tells their odds apart) keeps that
    const crits = input.crits === 'all' ? 'all' : 'roll';
    const r = run({ ...input, hand: true, dealt, crits, critSeed: 7919 + seed * 104729, rngFactory: () => mulberry32(seed) }, at, { from: kept, save, saveTurn });
    r.waves.forEach((x, w) => {
      count[w] = (count[w] ?? 0) + (x.cleared ? 1 : 0);
      turns[w] = (turns[w] ?? 0) + (x.cleared ? x.turns.length : 0);
    });
    byDeal.push(r.waves.map((x) => Boolean(x.cleared)));
    if (r.waves.length && r.waves.every((x) => x.cleared)) all += 1;
    if (atLeast > 0 && all + (deals - seed) < atLeast) {
      return { deals, all: (all + (deals - seed)) / deals, short: true, waves: count.map((n, w) => ({ w, cleared: (n + (deals - seed)) / deals, turns: null })), turn: null };
    }
    const t = focus ? r.waves[focus.w]?.turns?.find((x) => x.k === focus.k && !x.waiting) : null;
    if (t) {
      reached += 1;
      for (let i = 0; i < 3; i++) gain[i] += Math.max(0, (t.end.gauges[i] ?? 0) - (t.start.gauges[i] ?? 0));
      stars += t.chain.reduce((n, x) => n + (x.stars ?? 0), 0);
    }
  }
  const mean = (x) => Math.round((x / reached) * 10) / 10;
  return {
    deals,
    all: all / deals,
    byDeal,
    waves: count.map((n, w) => ({ w, cleared: n / deals, turns: n ? Math.round((turns[w] / n) * 100) / 100 : null })),
    turn: focus ? { played: reached / deals, gain: reached ? gain.map(mean) : null, stars: reached ? mean(stars) : null } : null,
  };
}

/**
 * How many of handOdds' deals clear the quest, for a caller that only takes the plan when enough do (`atLeast`): {all}
 * (and {wave}: how many clear Wave `tie.w`), or null when too few do.  `tie` {w, over}: exactly `atLeast` is enough only
 * when more than `over` of them clear Wave w.  The deals are handOdds' (the same seeds and rolls, `reuse`, `dealt` and
 * `roll` too), but it does only what the answer needs: each deal ends at the first Wave that doesn't fall, those the
 * plans before it missed (`hard`: misses by seed, added to here) come first, and it stops once the rest can't make it.
 * `seen` (by seed: 1 clears, 2 doesn't, 3 only Wave `tie.w` does): this plan's deals played before, added to here (with
 * `tie`, only ones played for the same Wave).  A `reuse` store is this function's own: it also keeps the answer of a deal
 * that never comes to where the plans differ.
 */
export function handClears(input, { deals = 100, reuse = null, atLeast = 0, tie = null, dealt = true, roll = 'avg', hard = null, seen = null } = {}) {
  const at = roll === 'low' && input.planRoll != null ? planRollOf(input) : RANDOM[roll] ?? RANDOM.avg;
  const crits = input.crits === 'all' ? 'all' : 'roll';
  const count = Math.max(input.team.plan?.waves?.length ?? 0, input.data.quest?.waves?.length ?? 0);
  const seeds = Array.from({ length: deals }, (_, i) => i + 1);
  if (hard) seeds.sort((a, b) => (hard[b] ?? 0) - (hard[a] ?? 0) || a - b);
  const w0 = reuse?.w ?? 0;
  const k0 = reuse?.k ?? 0;
  let all = 0;
  let wave = 0;
  let left = deals;
  if (seen) for (const seed of seeds) if (seen[seed]) { left -= 1; if (seen[seed] === 1) all += 1; if (seen[seed] !== 2) wave += 1; }
  const short = () => all + left < atLeast || Boolean(tie && all + left === atLeast && wave + left <= tie.over);
  if (short()) return null;
  for (const seed of seeds) {
    if (seen?.[seed]) continue;
    let ok;
    let here = false;
    const kept = reuse && (w0 > 0 || k0 > 0) ? reuse.store.get(seed) ?? null : null;
    if (kept && !kept.battle) { ok = kept.all; here = kept.wave; } else {
      let saved = Boolean(kept);
      const keep = (c) => { saved = true; reuse.store.set(seed, c); };
      const save = reuse && w0 > 0 && !k0 && !kept ? (w, c) => { if (w === w0 - 1) keep(c); } : null;
      const saveTurn = reuse && k0 > 0 && !kept ? (w, k, c) => { if (w === w0 && k === k0) keep(c); } : null;
      const r = run({ ...input, hand: true, dealt, crits, critSeed: 7919 + seed * 104729, rngFactory: () => mulberry32(seed) }, at,
        { from: kept, save, saveTurn, quit: tie ? tie.w : 0 });
      ok = count > 0 && r.waves.length === count && r.waves.every((x) => x.cleared);
      here = Boolean(tie && r.waves[tie.w]?.cleared);
      // never came to where the plans differ (a Wave before didn't fall, or fell before that turn): the same for each
      if (!saved && (w0 > 0 || k0 > 0) && reuse) reuse.store.set(seed, { all: ok, wave: here });
    }
    left -= 1;
    if (ok) all += 1; else if (hard) hard[seed] = (hard[seed] ?? 0) + 1;
    if (here) wave += 1;
    if (seen) seen[seed] = ok ? 1 : here ? 3 : 2;
    if (short()) return null;
  }
  return tie ? { all, wave } : { all };
}

/** The team with plan turn k of Wave w set to card rule `rule` (for comparing rules). */
export function withRule(team, w, k, rule) {
  const waves = (team.plan?.waves ?? []).map((wave, wi) => (wi !== w ? wave : {
    ...wave, turns: (wave.turns ?? []).map((turn, ki) => (ki !== k ? turn : { ...turn, cards: rule })),
  }));
  return { ...team, plan: { ...team.plan, waves } };
}

/** One turn's result at each roll: {low, avg, high} of the first time the plan's turn k of Wave w is played. */
export function turnResult(result, w, k) {
  const pick = (r) => {
    const list = r?.waves?.[w]?.turns ?? [];
    return list.find((x) => x.k === k && !x.repeat && !x.waiting) ?? list.find((x) => x.k === k) ?? null;
  };
  return result ? { low: pick(result.low), avg: pick(result.avg), high: pick(result.high), lucky: pick(result.lucky) } : null;
}

/** How a kill reads across the rolls: 'sure', 'maybe' or 'no'. */
export function killChance(low, high) {
  if (low?.killed || (low && low.hpAfter <= 0)) return 'sure';
  if (high?.killed || (high && high.hpAfter <= 0)) return 'maybe';
  return 'no';
}
