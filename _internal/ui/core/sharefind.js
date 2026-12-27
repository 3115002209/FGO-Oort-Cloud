// 自动规划 from other players' plans (docs/autoplan-crit-plan.md §63): the Laplace shares of this quest whose team
// is this one (the same servants and mystic code: the app's chaldea.sameTeam) are tried before Auto plan searches.
// A share counts only when its own plan holds on its own team (the strict bar, its crits left to the stars, its
// written cards to random deals: §62), and then only its plan moved onto this team's places and played with this
// team's own levels, skills, CEs and roll that passes the same bar.  Those plans go to planQuest as `shares`.
// Plain JS, no side effects.
import { applyShareSteps, regroupWaves, rollOf, runAt } from './sim.js';
import { choiceOf, colourOfPick } from './choices.js';
import { certifyExactPlan } from './planner.js';

/**
 * Where each of the share's places is on this team: {1: p, 2: p, 3: p} for the front row, or null when the plan
 * can't be moved: the front row isn't the same servants (in any order), or the back row isn't the same servants in
 * the same order (who comes in when a front servant leaves).  A servant on the team twice: the support to the
 * support first.
 */
export function placesFor(team, share) {
  const names = (t) => Array.from({ length: 6 }, (_, i) => t?.servants?.[i] ?? null);
  const mine = names(team);
  const theirs = names(share);
  for (let i = 3; i < 6; i++) if (mine[i] !== theirs[i]) return null;
  const used = new Set();
  const map = {};
  const order = [0, 1, 2].sort((a, b) => (share.supportPlace === b + 1) - (share.supportPlace === a + 1));
  for (const i of order) {
    const name = theirs[i];
    if (name == null) {
      if (mine[i] != null) return null;
      map[i + 1] = i + 1;
      used.add(i);
      continue;
    }
    const free = [0, 1, 2].filter((j) => !used.has(j) && mine[j] === name);
    if (!free.length) return null;
    const j = share.supportPlace === i + 1 && free.includes((team.supportPlace ?? 0) - 1) ? team.supportPlace - 1
      : free.find((j) => team.supportPlace !== j + 1) ?? free[0];
    used.add(j);
    map[i + 1] = j + 1;
  }
  return map;
}

/** A plan with its front places moved by `map` ({share's place: this team's}): every field that names a place. */
export function movePlan(plan, map) {
  const at = (p) => (typeof p === 'number' && p >= 1 && p <= 3 ? map[p] ?? p : p);
  const hand = (h) => (Array.isArray(h) ? h.map(hand)
    : typeof h !== 'string' ? h
    : /^(deal|order):/.test(h) ? h.replace(/(^deal:|^order:|,)([1-3]):/g, (_, lead, p) => `${lead}${at(Number(p))}:`)
    : h.replace(/^place:([1-3]):/, (_, p) => `place:${at(Number(p))}:`));
  const cond = (c) => {
    if (Array.isArray(c)) return c.map(cond);
    if (!c || typeof c !== 'object') return c;
    const out = { ...c };
    if (Array.isArray(c.np)) out.np = [at(c.np[0]), ...c.np.slice(1)];
    if (c.cards != null) out.cards = hand(c.cards);
    return out;
  };
  const step = (s) => {
    const out = { ...s };
    if (Array.isArray(s.skill)) out.skill = [at(s.skill[0]), s.skill[1]];
    if (Array.isArray(s.swap)) out.swap = [at(s.swap[0]), s.swap[1]];
    if (s.target != null) out.target = at(s.target);
    if (s.selected != null) out.selected = at(s.selected);
    if (s.if != null) out.if = cond(s.if);
    if (s.unless != null) out.unless = cond(s.unless);
    return out;
  };
  const link = (x) => (typeof x === 'number' ? at(x)
    : typeof x === 'string' ? x.replace(/^card:([1-3])/, (_, p) => `card:${at(Number(p))}`) : x);
  const turn = (t) => {
    const out = { ...t };
    if (Array.isArray(t.do)) out.do = t.do.map(step);
    if (Array.isArray(t.np)) out.np = t.np.map(at);
    if (Array.isArray(t.chain)) out.chain = t.chain.map(link);
    if (Array.isArray(t.exits)) out.exits = t.exits.map(at);
    if (t.if != null) out.if = cond(t.if);
    if (Array.isArray(t.branches)) out.branches = t.branches.map(turn);
    return out;
  };
  return { ...plan, waves: (plan?.waves ?? []).map((w) => ({ ...w, turns: (w.turns ?? []).map(turn) })) };
}

/**
 * A share's plan as its own team plays it (its turns regrouped into Waves, its choices on the steps), or null when a
 * choice can't be written on a step (its dialog isn't known) and so can't go with the plan.  `input` {team, data,
 * settings}: the share's.
 */
function playablePlan(input) {
  const base = { ...input, colourOf: colourOfPick };
  const grouped = regroupWaves(base);
  const { plan, choices } = applyShareSteps({ ...base, team: { ...input.team, plan: grouped } }, choiceOf, colourOfPick);
  if (choices || !plan?.waves?.length) return null;
  return plan;
}

/** Whether a plan passes the strict bar for `input`'s team (as the planner and §62 judge: crits to the stars, written cards to random deals). */
export function holds(input, waves, roll) {
  const stars = JSON.parse(JSON.stringify(waves).replace(/:crit"/g, ':stars"'));
  const sim = { ...(input.team?.sim ?? {}) };
  delete sim.choices;
  const team = { ...input.team, sim, plan: { waves: stars } };
  const got = certifyExactPlan({ ...input, team, colourOf: colourOfPick, crits: 'all', planRoll: roll }, { waves: stars }, { drawnSure: true });
  return Boolean(got.clears_really);
}

/**
 * A mystic code skill aimed at one ally that a step names no ally for (组队 put this team's code in the share's
 * place, §63.12: the share's skill there needed none) gets the ally the sim takes then, the first in the front row,
 * written as its target (the game asks for one).  In place.
 */
export function aimMaster(waves, mc) {
  const one = (n) => (mc?.skills?.[n - 1]?.functions ?? []).some((f) => f.target === 'ptOne' || f.target === 'ptselectOneSub');
  for (const w of waves) {
    for (const t of w.turns ?? []) {
      for (const s of t.do ?? []) if (s.master && !s.swap && s.target == null && s.selected == null && one(s.master)) s.target = 1;
    }
  }
}

/**
 * The share's ascension at each of this team's places whose own nothing sets (its settings' `limitKnown` false:
 * components/sim.js settingsOf), where it differs from the one played: {this team's place (1-6): limit}.  No limit in
 * the share is its base form (0), as 组队 takes it (finder.js shareParty: 妖精骑士兰斯洛特's 灵基1–2 kit differs from
 * 灵基3 on, and share 16158's plan holds only there).  `map` placesFor's.
 */
export function shareLimits(input, s, map) {
  const out = {};
  for (let i = 0; i < 6; i++) {
    const p = i < 3 ? map[i + 1] : i + 1;
    const mine = input.settings?.[p - 1];
    if (!s.team?.servants?.[i] || !mine || mine.limitKnown !== false) continue;
    const theirs = s.settings?.[i]?.limit;
    const limit = Number.isInteger(theirs) && theirs >= 0 ? theirs : 0;
    if (limit !== mine.limit) out[p] = limit;
  }
  return out;
}

/** `settings` with the ascensions of `limits` ({place: limit}) put in, those places' now set. */
export function withLimits(settings, limits) {
  return (settings ?? []).map((x, i) => (limits?.[i + 1] != null && x ? { ...x, limit: limits[i + 1], limitKnown: true } : x));
}

/**
 * The shares' plans that hold for this team, as planQuest's `shares` ([{share, waves}], in the shares' order, at
 * most `want`).  `input` {team, data, settings, planRoll}: this team's; `found` [{share, team, data, settings}]: each
 * share's team (with its plan and sim), the data and settings 战斗模拟 has for it.  `progress(x)` 0-1.  `misses`
 * (an array): each share whose plan holds on its own team but not on this one is added to it, as missOf says (§63.16).
 * `ascensions`: when none holds, each share again in its own ascension at the places this team sets none for
 * (shareLimits), as 组队 plays a share; those that then hold come with `limits` ({place: limit}), all with the first's
 * (the planner runs in them, and the team takes them with the plan).
 */
export function shareSeeds(input, found, { want = 3, progress = null, misses = null, ascensions = false } = {}) {
  const out = [];
  const roll = input.planRoll ?? rollOf({ team: input.team });
  const missed = [];
  for (const [i, s] of found.entries()) {
    if (out.length >= want) break;
    progress?.(i / found.length);
    try {
      const map = placesFor(input.team, s.team);
      if (!map) continue;
      const own = { team: s.team, data: s.data, settings: s.settings };
      const plan = playablePlan(own);
      if (!plan) continue;
      // the share only cleared by luck (its crits, the cards it was dealt): no plan to take (§62)
      if (!holds(own, plan.waves, rollOf({ team: s.team }))) continue;
      const moved = movePlan(plan, map);
      // at this team's roll, not the share's per-turn ones; its crits left to the stars (Auto plan never writes a forced crit)
      const waves = JSON.parse(JSON.stringify(moved.waves.map((w) => ({ ...w, turns: w.turns.map(({ roll: _, ...t }) => t) }))).replace(/:crit"/g, ':stars"'));
      aimMaster(waves, input.data?.mc);
      if (holds(input, waves, roll)) out.push({ share: s.share, waves });
      else {
        misses?.push(missOf(input, waves, roll, s, map));
        missed.push({ s, map, waves });
      }
    } catch (error) {
      console.error('auto plan: share', s?.share?.id, error);
    }
  }
  if (ascensions && !out.length) {
    let first = null;
    for (const { s, map, waves } of missed) {
      if (out.length >= want) break;
      try {
        const limits = shareLimits(input, s, map);
        if (!Object.keys(limits).length || (first && JSON.stringify(limits) !== first)) continue;
        if (!holds({ ...input, settings: withLimits(input.settings, limits) }, waves, roll)) continue;
        first = JSON.stringify(limits);
        out.push({ share: s.share, waves, limits });
      } catch (error) {
        console.error('auto plan: share in its ascension', s?.share?.id, error);
      }
    }
  }
  progress?.(1);
  return out;
}

const SETTINGS = ['level', 'np', 'skills', 'appends', 'fou', 'ce', 'ceMlb'];

// whether the share's setting `a` is more than this team's `b`: a number higher, a level of a skill (or an append)
// higher, another CE, a CE at its max limit break where this one isn't (the same CE)
function more(what, a, b, theirs, mine) {
  if (what === 'ce') return a != null && a !== b;
  if (what === 'ceMlb') return a === true && b !== true && theirs.ce != null && theirs.ce === mine.ce;
  if (Array.isArray(a)) return a.some((x, i) => (x ?? 0) > ((b ?? [])[i] ?? 0));
  return typeof a === 'number' && a > (typeof b === 'number' ? b : 0);
}

/**
 * How a share's plan that holds on its own team misses on this one (docs/autoplan-crit-plan.md §63.16): {share,
 * wave, left (0-1 of that Wave's HP, one run at the lowest roll with every crit), diff: [{place, name, what,
 * theirs, mine}]}, what the share's servants have that this team's don't (`map` its places to this team's).
 */
function missOf(input, waves, roll, s, map) {
  const got = runAt({ ...input, team: { ...input.team, plan: { waves } }, crits: 'all', planRoll: roll }, 'low');
  const w = got.waves.findIndex((x) => !x.cleared);
  const hp = (list) => (list ?? []).reduce((n, e) => n + Math.max(0, e.hp ?? 0), 0);
  const full = hp(input.data?.quest?.waves?.[w]?.enemies);
  const left = w < 0 ? 0 : full ? Math.min(1, hp(got.waves[w].left) / full) : 1;
  const theirsAt = (p) => { const q = Object.entries(map).find(([, v]) => v === p + 1)?.[0]; return q ? Number(q) - 1 : p; };
  const diff = [];
  for (let p = 0; p < 6; p++) {
    const name = input.team?.servants?.[p];
    if (!name) continue;
    const mine = input.settings?.[p] ?? {};
    const theirs = s.settings?.[theirsAt(p)] ?? {};
    for (const what of SETTINGS) {
      const a = theirs[what] ?? null;
      const b = mine[what] ?? null;
      if (more(what, a, b, theirs, mine)) diff.push({ place: p + 1, name, what, theirs: a, mine: b });
    }
  }
  return { share: s.share, wave: w < 0 ? null : w + 1, left, diff };
}

/** The miss closest to clearing: the one that gets furthest (the latest Wave it misses), then the least HP left there. */
export function closestMiss(misses) {
  return (misses ?? []).filter((m) => m && m.wave).sort((a, b) => b.wave - a.wave || a.left - b.left || a.diff.length - b.diff.length)[0] ?? null;
}
