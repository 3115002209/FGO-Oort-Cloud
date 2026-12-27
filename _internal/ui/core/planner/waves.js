// 自动规划 (AUTOPLAN.md §2 B): the quest's Waves as the planner sees them: where the enemies stand, the
// biggest one, and how a Wave's enemies are spread over NPs and cards.
// Moved verbatim from ui/core/planner.js, which re-exports what it exported.
import { at } from './base.js';

/**
 * The enemies on the field as Wave `wave` starts, [{n (screen place, as a plan's enemy step), hp}], placed as the sim
 * places them (Battle's wave start): each at its deck position (deck 1-3 the screen's places 3, 2, 1; a 6-place
 * Wave's 4-6 the places 5, 4, 3... as sim.js screenOf), a wave without deck positions in order into the places left.
 * A lone enemy at deck 2 is place 2, not 3; 冠位研鑽戦〔ランサー〕's decks 1, 3, 5 are places 3, 1, 5.
 */
const screenPlace = (i) => (i < 3 ? 3 - i : 9 - i);
export function enemyPlaces(wave) {
  const slots = wave?.slots ?? 3;
  const all = (wave?.enemies ?? []).slice().sort((a, b) => (a.deckId ?? 0) - (b.deckId ?? 0));
  const taken = new Set();
  const out = [];
  const rest = all.filter((e) => {
    const at = Number.isInteger(e.deckId) && e.deckId >= 1 && e.deckId <= slots && !taken.has(e.deckId - 1) ? e.deckId - 1 : null;
    if (at == null) return true;
    taken.add(at);
    out.push({ n: screenPlace(at), hp: e.hp ?? 0 });
    return false;
  });
  for (const e of rest) {
    if (Number.isInteger(e.deckId) && e.deckId >= 1) continue;          // one past the places: the reserve
    const free = Array.from({ length: slots }, (_, i) => i).find((i) => !taken.has(i));
    if (free == null) break;
    taken.add(free);
    out.push({ n: screenPlace(free), hp: e.hp ?? 0 });
  }
  return out.sort((a, b) => a.n - b.n);
}

/** The screen place of the enemy with the most HP as Wave `wave` starts. */
export function biggestEnemy(wave) {
  let best = null;
  for (const e of enemyPlaces(wave)) if (!best || e.hp > best.hp) best = e;
  return best?.n ?? null;
}

/**
 * Plans that clear the quest one Wave a turn: {check, plans, runs}.  `check` is chargeCheck's
 * answer; each plan is {waves (plan.waves to write), lineup, sure, maybe, left, cards, skills,
 * spells}: sure / maybe the NP Waves cleared at the lowest / highest roll, left the HP the
 * failing ones keep, cards the Waves left to the cards (judged by the hand odds, step 3),
 * skills the skill uses.  With `finish` (the default) each is then finished (step 3): tidied,
 * card rules picked over `deals` shuffles, and given odds {all, waves} (share of shuffles that
 * clear the quest, each Wave), turns (in all), margin (damage to spare at the lowest roll), why
 * (explainPlan) and nps (the names that fire on each Wave); `progress(share)` is called as it goes (0-1).  `from` keeps the Waves before it as the
 * plan has them (plans start from where they leave the battle); `keepSteps` keeps the steps
 * already in each later Wave's first turn (Order Changes planned again), and tidying leaves
 * them; each plan says `from` and `pinned` ([Wave][step as JSON]); crits it doesn't need are dropped (decrit).  Best first
 * (finalRank): those that pass (clearsReally: every NP Wave at the lowest roll, every shuffle, and at least CRIT_BAR of
 * them with the crits and the deal drawn) by fewest turns, fewest NPs fired, then the real rate; then those sure but under
 * the bar; then the rest by the real rate; then most NP Waves sure, fewest command spells, margin, fewest skills;
 * command spells are tried only when no plan without passes; each says npWaves (the Waves an NP clears); `finishRuns` counts the sim runs that took (the
 * budget is the search's).  Unfinished: most Waves sure (a card Wave a half),
 * then maybe, least HP left, fewest command spells, fewest skills.  `runs` counts the sim runs made (at most `budget`).
 */
export const MAX_EXTRA = 2;      // more turns than Waves, at most (A11)
export const CARD_FINISH = 0.3;  // an NP and two cards are tried when the NP leaves at most this share of the Wave's HP

/**
 * The ways to put `e` more turns on the Waves from `start` on: [extra per Wave], the Waves with the
 * most HP first (the boss is where a second turn usually goes).
 */
export function spreadsOf(questWaves, start, e) {
  const W = questWaves.length;
  const hp = questWaves.map((x) => (x?.enemies ?? []).reduce((n, en) => n + (en.hp ?? 0), 0));
  const out = [];
  const walk = (w, left, extra) => {
    if (left === 0) { out.push(extra.slice()); return; }
    for (let i = w; i < W; i++) { extra[i] += 1; walk(i, left - 1, extra); extra[i] -= 1; }
  };
  walk(start, e, Array(W).fill(0));
  const weight = (extra) => extra.reduce((n, x, w) => n + x * hp[w], 0);
  return out.sort((a, b) => weight(b) - weight(a));
}
