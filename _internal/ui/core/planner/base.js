// 自动规划 (ui/core/planner.js): the planner's constants and small helpers, shared by its modules.


export const EACH_MAX = 3;                    // the most matches a per-match charge counts (three on a side)
export const WHO = {
  self: 'self', commandTypeSelfTreasureDevice: 'self',
  ptOne: 'ally', ptselectOneSub: 'ally',
  ptAll: 'all', ptFull: 'all',
  ptOther: 'others', ptOtherFull: 'others', ptOneOther: 'others',
  enemy: 'enemy', enemyAll: 'enemies',
};
// buffs that raise our damage or NP, by what they do (sim.js mods())
export const BUFFS = {
  upAtk: 'atk', upCommandall: 'card', upCommandatk: 'card', upNpdamage: 'np',
  upDamage: 'power', upDamageIndividuality: 'power', upDamageIndividualityActiveonly: 'power',
  upDamageSpecial: 'special', addDamage: 'plus', upChagetd: 'overcharge', upDropnp: 'gain',
  upCriticaldamage: 'crit',
  // crit stars made, and drawn to the servant: a card finisher's crits need them (the sim counts them)
  upCriticalpoint: 'star', upStarweight: 'star', upCriticalrate: 'star',
};
// debuffs on enemies that raise our damage
export const DEBUFFS = { downDefence: 'def', downDefencecommandall: 'cardDef', addSelfdamage: 'plus', upNonresistInstantdeath: 'death', downResistInstantdeath: 'death' };
export const COLOUR_TRAIT = { 4001: 'arts', 4002: 'buster', 4003: 'quick' };
export const NP_DAMAGE_TRAIT = 3030;        // buffUpNpdamage: what an NP damage boost (buffRate) raises
export const CARD = { 1: 'arts', 2: 'buster', 3: 'quick' };
export const REFUNDS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
export const MAX_GAUGE = 300;
export const MAX_SPELLS = 3;                // command spells in a battle
// (§61 trial: payFor tries each charge used now before kept, so the schedule it finds is the earliest, not the latest)
export const EARLY_CHARGE = (globalThis.process?.env?.AUTOPLAN_EARLY_CHARGE ?? '0') === '1';
export const EARLY_SELF = (globalThis.process?.env?.AUTOPLAN_EARLY_SELF ?? '0') === '1';
export const NODES = 20000;                 // charge search per line-up and refund, at most
// The most a turn of cards can do, as a multiple of the best ATK (generous): a Buster brave
// chain with the first-card bonus, every card a crit (13.8) and its extra (5.25), x 0.23,
// class and affinity x 2.42, buffs x 3.  A Wave over that, or with more enemies than the
// four attacks, needs an NP.
export const CARD_REACH = 30;
export const CARD_HITS = 4;
export const SCREEN_POOL = 20;              // candidates a search pass hands on to be screened (AUTOPLAN, Speed)
export const POOL_DEALS = 12;               // deals each candidate is screened over
export const FINISHED_TOP = 3;              // the best by the screen that are finished (the sheet shows three)
export const WIDE_TOP = 9;                  // finished when none of those is perfect (sure, its crits landing)
export const FINISH_SKIP = 0.95;
export const CRIT_BAR = 0.9;                // a plan passes when it is sure and clears at least this often (crits and deal drawn)            // card finishers aren't tried once a plan clears this share of shuffles (crits drawn)

export const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
/** The places whose NP a turn fires: its `np`, or the numbers in its `chain` (a chain with cards). */
export const npsOf = (turn) => turn?.np ?? (turn?.chain ?? []).filter((x) => typeof x === 'number');
export const at = (list, level) => (Array.isArray(list) && list.length ? list[clamp(level, 1, list.length) - 1] ?? list[0] : null);

/** Plans with the same Waves once (the first kept). */
export function uniqueWaves(plans) {
  const seen = new Set();
  return plans.filter((p) => { const k = JSON.stringify(p.waves); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** `fn` called with a progress (0-1) at most once in `every` ms, and never with less than it was given before; none: nothing. */
export function paced(fn, every = 1000, clock = () => now()) {
  let last = -Infinity;
  let most = -Infinity;
  return (x) => {
    if (!fn || !Number.isFinite(x) || x < most || clock() - last < every) return;
    last = clock();
    most = x;
    fn(x);
  };
}
export const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
