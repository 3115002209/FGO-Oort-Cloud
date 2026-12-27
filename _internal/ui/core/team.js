// Team files as the Teams page edits them: plain functions on the file's own
// JSON (witchalice/files/team.py), so fields the editor doesn't know are kept.
// Every change returns a new object; the program checks the result on save.

import CONSTANTS from './constants.json' with { type: 'json' };
import { isPillarQuest } from './sim/pillar.js';

/** 终章 (war 407: its story, 柱子战, 决断战, 追忆战): the battle limit the game fields `name` in whatever is set, 玛修
 *  in 圣骑士 (17); else null (witchalice/flows/battle_form.py locked_limit; sim.team gives the sim lockLimit). */
export function lockedLimit(name, quest) {
  return typeof name === 'string' && name.startsWith('玛修·基列莱特') && isPillarQuest(quest) ? 17 : null;
}

/** As lockedLimit: the 宝具 level the game fields `name` at whatever its own, 玛修 at 5; else null
 *  (battle_form.py locked_np; sim.team gives the sim lockNp).  tests/fixtures/locked_form.json checks both pairs. */
export function lockedNp(name, quest) {
  return lockedLimit(name, quest) != null ? 5 : null;
}

export const APPLES = ['gold', 'silver', 'blue', 'copper'];
// a user card rule, {"order": [...]}: criteria in priority order (witchalice/battle/cards.py)
// (in this order in the editor's add list: 克制 last)
export const CRITERIA = ['np', 'crit', 'colour:buster', 'colour:arts', 'colour:quick', 'servant:1', 'servant:2', 'servant:3', 'code', 'weak'];
// a new custom order's start: 宝具卡 fourth (the battle's own tie order is cards.py DEFAULT_ORDER, 克制 first)
export const DEFAULT_ORDER = ['colour:buster', 'colour:arts', 'colour:quick', 'np', 'crit'];
export const OPS = ['>=', '>', '<=', '<', '=='];
export const PARTIES = 15;
export const GRAND_PARTY = 'grand';   // a team's party in a Grand Battle (冠位战): its own one party, no presets

export function blankTeam(server = 'CH') {
  return {
    format: 'witchalice.team', version: 1, name: '', server,
    support: { pick: 'first' },
    plan: { waves: [{ turns: [{}] }] },
    run: { times: 0, apples: [] },                 // 0: until AP runs out
  };
}

/** Whether two JSON values are the same, whatever their keys' order. */
export function sameJson(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameJson(a[k], b[k]));
}

/** A copy of `obj` with the value at `path` (keys and indexes) set; undefined removes it. */
export function setIn(obj, path, value) {
  if (!path.length) return value;
  const [key, ...rest] = path;
  const copy = Array.isArray(obj) ? obj.slice() : { ...(obj ?? {}) };
  const next = setIn(copy[key] ?? (typeof rest[0] === 'number' ? [] : {}), rest, value);
  if (next === undefined) {
    if (Array.isArray(copy)) copy.splice(key, 1);
    else delete copy[key];
  } else copy[key] = next;
  return copy;
}

/** A copy of `list` with item `i` moved by `by` places (kept inside the list). */
export function move(list, i, by) {
  const j = Math.max(0, Math.min(list.length - 1, i + by));
  const copy = list.slice();
  const [item] = copy.splice(i, 1);
  copy.splice(j, 0, item);
  return copy;
}

/** `item` added at the end, or removed if it is there (keeps the order of choosing). */
export function toggle(list, item) {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

// ------------------------------------------------------------- support
// The support as the editor works on it (components/support.js): what is
// filled in says what is looked for; nothing asked is {pick: "first"}.
export const GRAND_SLOTS = ['normal', 'bond', 'reward'];       // a Grand servant's CE column, top down
const MAX_CES = 4;

/** A CE choice as a list of names (a name, a list, or none). */
export function ceList(ce) {
  if (!ce) return [];
  return Array.isArray(ce) ? ce : [ce];
}

/** A place's own entry in the team's `ces` is a CE name, or a Grand servant's three by slot. */
export function isGrandPlace(entry) {
  return Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry);
}

/** Grand servants in one party (冠位战): at most two and, with two, one is the support:
 * so one place of one's own at most (MAX_OWN_GRAND).  constants.json's maxOwnGrand is witchalice/files/team.py
 * MAX_GRAND, the places of one's own; this one counts the support too. */
export const MAX_OWN_GRAND = CONSTANTS.maxOwnGrand;
export const MAX_GRAND = MAX_OWN_GRAND + 1;
/** 终章柱子战: up to six Grand servants in all, the support's included, any class (team.py MAX_PILLAR_GRAND). */
export const MAX_PILLAR_GRAND = CONSTANTS.maxPillarGrand;

/** The most Grand servants the team's party may have: six in all on 终章柱子战, else two (one of its own). */
export function maxGrand(team) {
  return isPillarQuest(team?.quest) ? MAX_PILLAR_GRAND : MAX_GRAND;
}

/** How many Grand places of its own the team may have: 终章柱子战 six less a Grand support, else one. */
export function maxOwnGrand(team) {
  return isPillarQuest(team?.quest) ? MAX_PILLAR_GRAND - (team?.support?.grand ? 1 : 0) : MAX_OWN_GRAND;
}

/** The team JSON `x` with no more Grand places of its own than maxOwnGrand: `keep` (0-5) stays one, then the
 * first ones; the others go back to one CE (their normal one).  The support's place isn't counted. */
export function oneOwnGrand(x, keep = null) {
  const ces = x.ces ?? [];
  const own = ces.map((e, i) => (isGrandPlace(e) && x.supportPlace !== i + 1 ? i : -1)).filter((i) => i >= 0);
  const stays = new Set((own.includes(keep) ? [keep, ...own.filter((i) => i !== keep)] : own).slice(0, maxOwnGrand(x)));
  for (const i of own) if (!stays.has(i)) ces[i] = placeCe(ces[i]);
}

/** The place (0-5) whose Grand mark a new one of one's own takes (oneOwnGrand gives it up: the last one it would
 * otherwise keep), or -1 while there is room under maxOwnGrand.  The 出击 card's “取代第 N 位”. */
export function grandGivenUp(x) {
  const own = (x?.ces ?? []).map((e, i) => (isGrandPlace(e) && x.supportPlace !== i + 1 ? i : -1)).filter((i) => i >= 0);
  const max = maxOwnGrand(x);
  return own.length >= max ? own[max - 1] : -1;
}

/** How many Grand servants the team's party has: its own Grand places (not the support's place) and a Grand support. */
export function grandCount(team) {
  const own = (team?.ces ?? []).filter((e, i) => isGrandPlace(e) && team.supportPlace !== i + 1).length;
  return own + (team?.support?.grand ? 1 : 0);
}

/** A place's own CE: its name, or a Grand servant's normal one. */
export function placeCe(entry) {
  return isGrandPlace(entry) ? entry.normal ?? null : entry ?? null;
}

/** A Grand support's slots, as lists, and its bond CE type. */
export function grandOf(support) {
  const g = support?.grand ?? {};
  return { normal: ceList(g.normal), bond: ceList(g.bond), reward: ceList(g.reward), bondType: g.bondType ?? 'any' };
}

/**
 * Whether the run would have nowhere to put the support: the team edits the party, gives the support
 * no place (supportPlace) and names all six (a servant or a CE: tasks_api.py _formation).  The quest still
 * has one picked, and the party editor stops before touching the party (party.supportNoPlace).
 */
export function supportWithoutPlace(team) {
  if (!team?.editParty || team.supportPlace) return false;
  return Array.from({ length: 6 }, (_, i) => Boolean(team.servants?.[i] || placeCe(team.ces?.[i]))).every(Boolean);
}

/**
 * A place's Grand settings for the battle simulator: {} for a place that isn't Grand, else
 * { grand: true, grandCes: [its bond CE, its reward CE], grandBond } (the support's when it is a
 * Grand one).  grandBond, the bond slot's two exclusive options: "initial" (the bond CE's effect) or
 * "np50" (Grand Connect: 50% NP at the start instead); a support asked as "any" goes as initial.
 */
export function grandSettings(team, i) {
  const first = (x) => ceList(x)[0] ?? null;
  const support = team?.supportPlace === i + 1;
  const g = support ? team?.support?.grand : isGrandPlace(team?.ces?.[i]) ? team.ces[i] : null;
  if (!g) return {};
  return { grand: true, grandCes: [first(g.bond), first(g.reward)], grandBond: g.bondType === 'np50' ? 'np50' : 'initial' };
}

/**
 * The team with place i's (0-5) Grand bond slot set to `bond`: "initial" (the bond CE's effect) or "np50"
 * (Grand Connect), the setting the 出击 page's menu and the support picker write: an own Grand servant's
 * ces[i].bondType (the default left unwritten), a Grand support's support.grand.bondType.  The team as it
 * was for a place that isn't Grand.
 */
export function withGrandBond(team, i, bond) {
  const next = bond === 'np50' ? 'np50' : 'initial';
  if (team?.supportPlace === i + 1) {
    if (!team.support?.grand) return team;
    return { ...team, support: { ...team.support, grand: { ...team.support.grand, bondType: next } } };
  }
  const ces = [...(team?.ces ?? [])];
  if (!isGrandPlace(ces[i])) return team;
  const entry = { ...ces[i], bondType: next };
  if (next === 'initial') delete entry.bondType;
  ces[i] = entry;
  return { ...team, ces };
}

/**
 * The CE at place i (0-5) as the battle simulator counts it: the place's own (a Grand one's normal
 * CE), the support's (a Grand support's normal one), else what the team's sim.units names for it (a
 * share's CE the support can't be picked by: no picture of it here).
 */
export function simCeAt(team, i) {
  const own = team?.sim?.units?.[i]?.ce ?? null;
  if (team?.supportPlace === i + 1) {
    const g = team.support?.grand;
    return (g ? ceList(g.normal)[0] : ceList(team.support?.ce)[0]) ?? own;
  }
  return placeCe(team?.ces?.[i]) ?? own;
}

/** Every CE name the simulator loads for place i: its CE and a Grand place's bond and reward CEs
 *  (sim.units' grandCes over the team's). */
export function simCesAt(team, i) {
  const grand = team?.sim?.units?.[i]?.grandCes ?? grandSettings(team, i).grandCes ?? [];
  return [simCeAt(team, i), ...grand].filter(Boolean);
}

/** Every CE the support asks for, for banners. */
export function supportCes(support) {
  if (!support?.grand) return ceList(support?.ce);
  const g = grandOf(support);
  return [...new Set([...g.normal, ...g.bond, ...g.reward])];
}

/** The support's parts as the editor works on them. */
export function partsOf(support) {
  const s = support ?? {};
  const skills = Array.isArray(s.skills) && s.skills.length === 3 ? s.skills.map((n) => (n >= 10 ? 10 : 0)) : [0, 0, 0];
  return {
    servant: s.servant ?? null, ces: ceList(s.ce), grand: s.grand ? grandOf(s) : null,
    friendsOnly: Boolean(s.friendsOnly), maxLimitBreak: Boolean(s.maxLimitBreak), skills, checkAppends: Boolean(s.checkAppends),
    checkSkills: s.checkSkills !== false, checkNp: Boolean(s.checkNp), checkLevel: Boolean(s.checkLevel), ceOnly: Boolean(s.ceOnly),
    limitRefresh: Boolean(s.limitRefresh), refresh: s.refresh ?? 3, otherwise: s.otherwise ?? 'stop', cls: s.class ?? null,
  };
}

/** Whether a Wave has nothing in it: at most one turn, and that turn empty (what 清空本面 leaves). */
export function blankWave(wave) {
  const turns = wave?.turns ?? [];
  return turns.length <= 1 && turns.every((turn) => !turn || Object.keys(turn).length === 0);
}

/** What the team sets for its support (⚙ 从者设置: sim.units at supportPlace), as the battle
 * sim takes it and the task checks on 助战选择: {skills, appends, np, level}, or null without a support
 * place (level null: unset, the sim takes the servant's natural max).
 * `team` is the file's JSON (sim.units) or the 编队 page's view of it (units). */
export function supportLevels(team) {
  const place = team?.supportPlace;
  if (!place) return null;
  const unit = (team.sim?.units ?? team.units)?.[place - 1] ?? {};
  const level = (v, unset) => (Number.isInteger(v) && v >= 0 && v <= 10 ? v : unset);
  const skills = Array.isArray(unit.skills) && unit.skills.length === 3 ? unit.skills.map((v) => level(v, 10)) : [10, 10, 10];
  const appends = [0, 1, 2, 3, 4].map((i) => level(Array.isArray(unit.appends) ? unit.appends[i] : null, 0));
  const np = Number.isInteger(unit.np) && unit.np >= 1 && unit.np <= 5 ? unit.np : 1;
  const lv = Number.isInteger(unit.level) && unit.level >= 1 && unit.level <= 120 ? unit.level : null;
  return { skills, appends, np, level: lv };
}

/** The team file's support object for these parts: only what is asked, and
 * {pick: "first"} when nothing is.  A Grand support has no strip, so no 满破. */
export function supportOf(p) {
  const out = {};
  if (p.servant) out.servant = p.servant;
  if (p.grand) {
    const g = {};
    for (const slot of GRAND_SLOTS) {
      const list = [...new Set(p.grand[slot].filter(Boolean))].slice(0, MAX_CES);
      if (list.length) g[slot] = list;
    }
    if (p.grand.bondType && p.grand.bondType !== 'any') g.bondType = p.grand.bondType;
    out.grand = g;
  } else {
    const list = [...new Set(p.ces.filter(Boolean))].slice(0, MAX_CES);
    if (list.length) out.ce = list.length === 1 ? list[0] : list;
    if (p.maxLimitBreak) out.maxLimitBreak = true;
  }
  if (p.friendsOnly) out.friendsOnly = true;
  // skills and NP follow the team's own settings for the support (supportLevels); the older
  // per-support skills rule isn't written again
  if (p.checkAppends) out.checkAppends = true;
  if (p.servant && p.checkSkills === false) out.checkSkills = false;   // on unless turned off; levels are
  if (p.servant && p.checkNp) out.checkNp = true;                      // a named servant's only
  if (p.servant && p.checkLevel) out.checkLevel = true;
  // 只认礼装: by the CE alone, any servant; only with a CE to go by (a Grand support's slots or the CEs)
  if (p.ceOnly && (p.grand ? GRAND_SLOTS.some((slot) => p.grand[slot].some(Boolean)) : p.ces.some(Boolean))) out.ceOnly = true;
  if (!Object.keys(out).length) return p.cls ? { pick: 'first', class: p.cls } : { pick: 'first' };
  return { ...out, ...(p.limitRefresh ? { limitRefresh: true } : {}), refresh: p.refresh, otherwise: p.otherwise,
    ...(p.cls ? { class: p.cls } : {}) };
}

/** The support without CE `name` in `slot` (null: its own CEs; a Grand support's normal /
 * bond / reward), the CE strip's ✕ on the 出击 card: the next one it lists takes its place. */
export function withoutSupportCe(support, name, slot = null) {
  const p = partsOf(support);
  if (p.grand && slot) return supportOf({ ...p, grand: { ...p.grand, [slot]: p.grand[slot].filter((c) => c !== name) } });
  return supportOf({ ...p, ces: p.ces.filter((c) => c !== name) });
}

/** The support with `name` as its servant (marking a lane 助战); null: any servant. */
/**
 * Places a and b (0-5) of team file `x` swapped, in place: their servants, arts, CEs and the 战斗模拟 settings each
 * place keeps (sim.units: its ascension, levels, CEs; sim.known: the roster's as last saved), its 满羁绊 settings
 * (run.lanterns: 梦火 to feed; run.stop.ignoreBond: places 1-6), and the support's place if it is one of them.
 * What a place keeps goes with its servant: its ascension and its picture stay one.
 */
export function swapPlaces(x, a, b) {
  const swapIn = (list) => {
    if (!Array.isArray(list) && list == null) return list;
    const six = Array.from({ length: 6 }, (_, k) => (Array.isArray(list) ? list[k] ?? null : null));
    [six[a], six[b]] = [six[b], six[a]];
    while (six.length && (six[six.length - 1] == null)) six.pop();
    return six;
  };
  for (const key of ['servants', 'art', 'ces']) {
    if (x[key] == null && key !== 'servants') continue;
    const got = swapIn(x[key] ?? []);
    if (got.length) x[key] = got; else delete x[key];
  }
  if (x.sim && typeof x.sim === 'object') {
    const sim = { ...x.sim };
    for (const key of ['units', 'known']) {
      if (!Array.isArray(sim[key])) continue;
      const got = swapIn(sim[key]);
      if (got.length) sim[key] = got; else delete sim[key];
    }
    x.sim = sim;
  }
  const other = (place) => (place === a + 1 ? b + 1 : place === b + 1 ? a + 1 : place);
  if (x.run && typeof x.run === 'object') {
    const run = { ...x.run };
    if (Array.isArray(run.lanterns)) {
      const got = swapIn(run.lanterns.map((n) => n || null)).map((n) => n ?? 0);
      if (got.length) run.lanterns = got; else delete run.lanterns;
    }
    if (run.stop && Array.isArray(run.stop.ignoreBond)) {
      run.stop = { ...run.stop, ignoreBond: run.stop.ignoreBond.map(other).sort((p, q) => p - q) };
    }
    x.run = run;
  }
  if (typeof x.supportPlace === 'number') x.supportPlace = other(x.supportPlace);
  return x;
}

/** The team's places (4-6) whose servants never fight: back-row places, not the support's, that no Order Change
 * (a step's swap) or exit (a turn's exits) of the plan brings to the front, in any branch.  As
 * witchalice/files/team.py passengers: at their bond cap they may give their place to a run.swap servant. */
export function passengerPlaces(plan, servants, supportPlace = null) {
  const names = Array.from({ length: 6 }, (_, k) => servants?.[k] ?? null);
  const forward = new Set([1, 2, 3]);
  const play = (turn, now) => {
    for (const step of turn?.do ?? []) {
      if (!Array.isArray(step?.swap)) continue;
      const [front, back] = step.swap;
      if (front >= 1 && front <= 3 && back >= 1 && back <= 3) {
        [now[front - 1], now[back + 2]] = [now[back + 2], now[front - 1]];
        forward.add(now[front - 1]);
      }
    }
    for (const place of [...(turn?.exits ?? [])].sort()) {
      if (!(place >= 1 && place <= 3)) continue;
      const back = now.slice(3).filter((p) => p && names[p - 1]);
      now[place - 1] = back.shift() ?? null;
      for (let k = 0; k < 3; k++) now[k + 3] = back[k] ?? null;
      if (now[place - 1]) forward.add(now[place - 1]);
    }
  };
  const now = [1, 2, 3, 4, 5, 6];
  for (const wave of plan?.waves ?? []) {
    for (const turn of wave?.turns ?? []) {
      for (const branch of turn?.branches ?? []) play(branch, now.slice());
      play(turn, now);
    }
  }
  return [4, 5, 6].filter((p) => names[p - 1] && p !== supportPlace && !forward.has(p));
}

/** Each place's 梦火 count: its servant's (`counts`, {name: n}: one count per servant, every team with her shares
 * it, config/lanterns.json), none for the support's place `supportPlace`.  As witchalice_app/tasks_api.py. */
export function lanternCounts(counts, servants, supportPlace = null) {
  return Array.from({ length: 6 }, (_, k) => {
    const name = servants?.[k] ?? null;
    return name && k + 1 !== supportPlace ? counts?.[name] ?? 0 : 0;
  });
}

/** The 梦火 still to feed per place for counts set `set` (six) and servants `servants` (six), `fed` being the
 * 梦火 each servant of the account was fed already ({name: n}, config/lanterns.json, by any team): a place's count
 * is how many its servant gets in all, so teams sharing her share it.  As witchalice_app/tasks_api.py _lanterns_left. */
export function lanternsAfter(fed, set, servants) {
  return set.map((c, k) => {
    const name = servants[k] ?? null;
    return name && c ? Math.max(0, c - (fed?.[name] ?? 0)) : c;
  });
}

export function withServant(support, name) {
  return supportOf({ ...partsOf(support), servant: name || null });
}

// ------------------------------------------------------------- plan steps
// A step in the file (witchalice/battle/plan.py) is one of
//   {"skill": [servant, skill], "target"?, "option"?: {"pick", "dialog"}}
//   {"master": n, "target"?}   {"master": n, "swap": [front, back]}
//   {"enemy": n}               {"spell": "np" | "heal", "target": servant}
export const MAX_SPELLS = 3;

export function stepKind(step) {
  if ('skill' in step) return 'skill';
  if ('enemy' in step) return 'enemy';
  if ('spell' in step) return 'spell';
  return 'swap' in step ? 'swap' : 'master';
}

/** Command spells in the whole plan (the battle allows MAX_SPELLS); a turn with branches, its branch with the most. */
export function spellsIn(waves) {
  const own = (turn) => (turn?.do ?? []).filter((step) => step && 'spell' in step).length;
  return (waves ?? []).reduce((n, wave) => n + (wave?.turns ?? []).reduce(
    (m, turn) => m + Math.max(own(turn), ...(Array.isArray(turn?.branches) ? turn.branches : []).map(own)), 0), 0);
}

/** The enemy targeted before step `i` of `steps` (the last {"enemy"} step), or null: the game's own pick. */
export function enemyAt(steps, i = steps?.length ?? 0) {
  for (let k = Math.min(i, steps?.length ?? 0) - 1; k >= 0; k--) if (steps[k] && 'enemy' in steps[k]) return steps[k].enemy;
  return null;
}

// ------------------------------------------------------------- the chain
// A turn's chain (witchalice/battle/plan.py): servants (their NPs), 'card'
// (any command card, by the card rule), 'card:<n>' / 'card:<n>:<colour>'
// (optional ':crit' for the sim), in play order, up to 3; places left over are cards.  Files write
// {"np": [...]} when only NPs are asked, else {"chain": [...]}; the older
// {"cardsBefore": n} reads as n cards first.
export const CHAIN = 3;

/** Whether a chain entry is a command card ('card', 'card:<n>', 'card:<n>:<colour>', or '...:crit'). */
export function isCard(entry) {
  return typeof entry === 'string' && /^card(:[1-3](:(arts|buster|quick)(:crit|:stars)?)?)?$/.test(entry);
}

/** The servant a 'card:<n>' / 'card:<n>:<colour>' entry asks for, else null. */
export function cardOwnerOf(entry) {
  if (!isCard(entry) || !entry.includes(':')) return null;
  return Number(entry.split(':')[1]);
}

/** The colour a 'card:<n>:<colour>' entry asks for, else null. */
export function cardColourOf(entry) {
  if (!isCard(entry)) return null;
  const parts = entry.split(':');
  return parts.length >= 3 ? parts[2] : null;
}

/** Whether a coloured command-card entry is marked critical (`...:crit`). */
export function cardCritOf(entry) {
  if (!isCard(entry)) return false;
  const parts = entry.split(':');
  return parts.length >= 4 && parts[3] === 'crit';
}

/** A coloured card's crit: 'crit' (it crits), 'stars' (the crit stars decide), or null (no crit). */
export function cardCritStateOf(entry) {
  if (!isCard(entry)) return null;
  const parts = entry.split(':');
  return parts.length >= 4 && (parts[3] === 'crit' || parts[3] === 'stars') ? parts[3] : null;
}

/** `card:<n>:<colour>` without a trailing `:crit` (for matching the hand card). */
export function cardBaseOf(entry) {
  if (!isCard(entry) || !cardColourOf(entry)) return entry;
  return `card:${cardOwnerOf(entry)}:${cardColourOf(entry)}`;
}

/** The same coloured card with crit on or off. */
export function withCardCrit(entry, on) {
  const base = cardBaseOf(entry);
  if (!isCard(base) || !cardColourOf(base)) return entry;
  // on: true / 'crit' a crit, 'stars' left to the stars, false / null none
  const state = on === true ? 'crit' : on || null;
  return state === 'crit' || state === 'stars' ? `${base}:${state}` : base;
}

/** The next crit state when a chain card is tapped: none → the stars decide → crit → none. */
export function nextCardCrit(entry) {
  const now = cardCritStateOf(entry);
  return withCardCrit(entry, now === null ? 'stars' : now === 'stars' ? 'crit' : null);
}

/** The turn's chain as written: NPs and cards in play order, without the cards left over at the end. */
export function chainOf(turn) {
  if (Array.isArray(turn?.chain)) return turn.chain.slice(0, CHAIN);
  const nps = turn?.np ?? [];
  return [...Array(nps.length ? Math.min(turn?.cardsBefore ?? 0, 2) : 0).fill('card'), ...nps];
}

/** The servants whose NPs the turn fires, in order. */
export function npsOf(turn) {
  return chainOf(turn).filter((c) => !isCard(c));
}

/**
 * The turn with `chain` written the shortest way: np when only NPs are asked, else chain.  Its deck cards
 * (`deck`, a Laplace share's) stay only while the chain is the same.
 */
export function withChain(turn, chain) {
  const items = chain.slice(0, CHAIN);
  while (items.length && items[items.length - 1] === 'card') items.pop();
  const { np, chain: _old, cardsBefore, deck, ...rest } = turn ?? {};
  const same = JSON.stringify(items) === JSON.stringify(_old ?? null);
  if (items.some(isCard)) return { ...rest, chain: items, ...(same && deck ? { deck } : {}) };
  return items.length ? { ...rest, np: items } : rest;
}

/** A turn's chain as its three places, each set on its own: an entry, or null where the card rule picks. */
export function chainSlots(turn) {
  const chain = chainOf(turn);
  return [0, 1, 2].map((i) => (chain[i] === undefined || chain[i] === 'card' ? null : chain[i]));
}

/** The turn with its three places `slots` (chainSlots); an empty place before a set one is a plain card. */
export function withSlots(turn, slots) {
  return withChain(turn, slots.map((x) => x ?? 'card'));
}

/**
 * The three places of a chain as the battle will fill them, for drawing:
 * {kind: 'np', servant} or {kind: 'card', owner, colour, asked, same}.
 * `asked`: the place was put there by hand.  A card's owner is the asked
 * servant (card:<n>), else whom the rule goes for: the NP servant in a brave
 * chain with one NP, the first servant in a custom order; `same`: a brave
 * chain without NP (three cards of one servant, whoever has most).  Its
 * colour is the asked colour on card:<n>:<colour>, else the rule's colour, if it has one.
 */
export function chainPlaces(chain, rule) {
  const nps = chain.filter((c) => !isCard(c));
  const first = typeof rule === 'object' && Array.isArray(rule?.order) ? rule.order[0] : null;
  const colour = typeof rule === 'string' && rule.startsWith('colour:') ? rule.slice(7)
    : first?.startsWith('colour:') ? first.slice(7) : null;
  const ruled = rule === 'brave-chain' && nps.length === 1 ? nps[0]
    : first?.startsWith('servant:') ? Number(first.slice(8)) : null;
  return [...chain, ...Array(Math.max(0, CHAIN - chain.length)).fill(null)].slice(0, CHAIN).map((c, i) => {
    if (c !== null && !isCard(c)) return { kind: 'np', servant: c };
    const asked = cardOwnerOf(c);
    return {
      kind: 'card', asked: i < chain.length, owner: asked ?? ruled, colour: cardColourOf(c) ?? colour,
      crit: cardCritOf(c),
      same: asked == null && rule === 'brave-chain' && nps.length === 0,
    };
  });
}

/** The hand a turn waits for (its `if: {cards: hand}`), or null.  An NP condition there (the old 等到宝具) isn't used. */
export function handCondition(turn) {
  const cond = turn?.if;
  if (!cond) return null;
  return (Array.isArray(cond) ? cond : [cond]).find((c) => c?.cards != null)?.cards ?? null;
}

/** A turn's `if` for the hand it waits for (null: none); an old NP condition goes with it. */
export function withHandCondition(hand) {
  return hand != null ? { cards: hand } : undefined;
}

/** The turn's card rule without its fallbacks: a built-in name, or 'custom' (a priority list). */
export function cardRule(turn) {
  const rule = fallbacksOf(turn).base;
  return typeof rule === 'string' ? rule : 'custom';
}

/** A turn's fallbacks ({try, else}) split up: {tries: [chain rules], base: the else rule}. */
export function fallbacksOf(turn) {
  const rule = turn?.cards ?? 'np-first';
  if (rule && typeof rule === 'object' && Array.isArray(rule.try)) return { tries: rule.try.slice(), base: rule.else ?? 'np-first' };
  return { tries: [], base: rule };
}

/** The `cards` value for a base rule and the chains tried before it (undefined: the default). */
export function withFallbacks(base, tries = []) {
  const plain = base === 'np-first' ? undefined : base;
  if (!tries.length) return plain;
  return plain === undefined ? { try: tries.slice() } : { try: tries.slice(), else: plain };
}

/**
 * Who is in each place at every step of a plan: a step names a front-line place
 * (the battle taps the place), so after an Order Change ({"swap": [front, back]})
 * the place holds the servant swapped in, for the rest of the battle.  Returns
 * at(wave, turn, step) -> the six names before that step; step = the turn's
 * step count gives them after its steps (for its NP); a turn's `exits` then
 * leave (the next turn starts without them).  Places the plan never
 * reaches (a wave not set yet) get the lineup after the last step.
 */
export function planLineups(waves, names = []) {
  const now = Array.from({ length: 6 }, (_, k) => names?.[k] ?? '');
  const seen = new Map();
  (waves ?? []).forEach((wave, w) => (wave?.turns ?? []).forEach((turn, k) => {
    const steps = turn?.do ?? [];
    steps.forEach((step, i) => {
      seen.set(`${w}.${k}.${i}`, now.slice());
      if (Array.isArray(step?.swap)) {
        const [front, back] = step.swap;
        if (front >= 1 && front <= 3 && back >= 1 && back <= 3) [now[front - 1], now[back + 2]] = [now[back + 2], now[front - 1]];
      }
    });
    seen.set(`${w}.${k}.${steps.length}`, now.slice());
    leave(now, turn?.exits);
  }));
  const last = now.slice();
  return (w, k, i) => seen.get(`${w}.${k}.${i}`) ?? last;
}

/**
 * planLineups, with the places a simulated battle reports where it played the turn: `placesAt(w, k, i)`
 * -> the six team places standing before step i (null empty), or null for the plan's own reckoning.  A
 * servant who fell is gone there and the back row's first stands in her place (万圣节2's 终结之伊丽莎白),
 * which the plan alone doesn't know.  `names` by team place (names, or unitTokens).
 */
export function fieldLineups(waves, names = [], placesAt = null) {
  const plan = planLineups(waves, names);
  if (!placesAt) return plan;
  return (w, k, i) => placesAt(w, k, i)?.map((p) => (p ? names?.[p - 1] ?? '' : '')) ?? plan(w, k, i);
}

/** The six names after `exits` (front places) leave at the end of a turn. */
export function afterExits(names, exits) {
  const now = Array.from({ length: 6 }, (_, k) => names?.[k] ?? '');
  leave(now, exits);
  return now;
}

/** `exits` (front places) leave at the end of a turn: the first back-row
 * servant takes each place, left to right, and the back row closes up. */
function leave(now, exits) {
  for (const place of [...(exits ?? [])].sort()) {
    if (!(place >= 1 && place <= 3)) continue;
    const back = now.slice(3).filter(Boolean);
    now[place - 1] = back.shift() ?? '';
    for (let k = 0; k < 3; k++) now[k + 3] = back[k] ?? '';
  }
}

/**
 * How often each skill is used in a turn's steps, for the battle screen's
 * marks: "s<who>.<skill>" (who: the servant's name before that step, from
 * namesAt(i), or "#place") and "m<skill>" for the mystic code -> count.
 */
export function skillUses(steps, namesAt = () => []) {
  const uses = new Map();
  const add = (key) => uses.set(key, (uses.get(key) ?? 0) + 1);
  (steps ?? []).forEach((step, i) => {
    if (Array.isArray(step?.skill)) {
      const [place, skill] = step.skill;
      add(`s${namesAt(i)[place - 1] || `#${place}`}.${skill}`);
    } else if (step && 'master' in step) add(`m${step.master}`);
  });
  return uses;
}

/**
 * The team's servants as tokens of their team place ("@1".."@6", '' for an
 * empty place), for planLineups: a servant is then followed as itself, not by
 * name, so the same servant twice (a support that is also in the party) is
 * told apart.  The battle screen keys skill use by these (skillUses).
 */
/**
 * The levels the team file kept for place i's servant (sim.known: what the account's roster had
 * when the team was last saved, witchalice_app/teams_api.py with_known), or null when it kept none or
 * another servant stands there now.  The live roster comes first; this is for a PC that hasn't read it.
 */
export function keptLevels(team, i) {
  const k = team?.sim?.known?.[i] ?? team?.known?.[i] ?? null;
  return k && k.name && k.name === team?.servants?.[i] ? k : null;
}

// the settings the roster (用户数据) gives a servant (defaultsFor reads them): taken out of a place's own
// settings so the roster's show through; the rest (CE limit break, codes, 强化) stay as the team has them
const ROSTER_FIELDS = ['level', 'np', 'fou', 'hpFou', 'skills', 'appends', 'bond'];

/**
 * 导入本地数据 (⚙ 从者设置): the team's own servants (the support's place left alone) set as the roster
 * knows them, their edited levels, NP, Fou, skills and appends dropped (and the ascension too, where the
 * roster has one).  -> { sim: the team's next `sim` (undefined: none left), used: [place], missing: [place] }
 * (places are 1-6; missing: the roster doesn't have that servant, left as it was).
 */
export function withRoster(team, roster = {}) {
  const units = team?.sim?.units ?? [];
  const next = Array.from({ length: 6 }, (_, k) => (units[k] && typeof units[k] === 'object' ? { ...units[k] } : null));
  const used = [];
  const missing = [];
  (team?.servants ?? []).slice(0, 6).forEach((name, i) => {
    if (!name || team.supportPlace === i + 1) return;
    const known = roster?.[name];
    if (!known) { missing.push(i + 1); return; }
    used.push(i + 1);
    if (!next[i]) return;
    for (const f of ROSTER_FIELDS) delete next[i][f];
    if (Number.isInteger(known.limit) && known.limit >= 0) delete next[i].limit;
    if (!Object.keys(next[i]).length) next[i] = null;
  });
  while (next.length && next[next.length - 1] == null) next.pop();
  const sim = { ...(team?.sim ?? {}) };
  if (next.length) sim.units = next; else delete sim.units;
  return { sim: Object.keys(sim).length ? sim : undefined, used, missing };
}

export function unitTokens(servants = []) {
  return Array.from({ length: 6 }, (_, k) => (servants?.[k] ? `@${k + 1}` : ''));
}

/**
 * Where the support stands at each moment of the plan: at(w, k, i) -> its
 * place (1-6) before step i of turn k of wave w, or null.  It is followed
 * as a servant, not by name, so a support that is also in the party (the
 * same servant twice) is told apart: the team's places are tracked through
 * 换人 and exits as tokens (planLineups).
 */
export function supportTracker(waves, servants = [], supportPlace = null) {
  if (!(supportPlace >= 1 && supportPlace <= 6) || !servants?.[supportPlace - 1]) return () => null;
  const at = planLineups(waves, unitTokens(servants));
  return (w, k, i) => {
    const p = at(w, k, i).indexOf(`@${supportPlace}`);
    return p >= 0 ? p + 1 : null;
  };
}

/** `steps` with `step` put in before index `at` (null or past the end: at the end). */
export function insertStep(steps, at, step) {
  const list = (steps ?? []).slice();
  const i = at == null || at > list.length ? list.length : Math.max(0, at);
  list.splice(i, 0, step);
  return list;
}

// ------------------------------------------------------------- the battle across turns
/** The game's 回合数 at plan turn k of wave w, when every earlier wave ends on its plan's last turn. */
export function battleTurn(waves, w, k) {
  let n = k + 1;
  for (let i = 0; i < w; i++) n += Math.max(1, (waves?.[i]?.turns ?? []).length);
  return n;
}

/**
 * When each skill was last used before plan turn (w, k): at(w, k) -> Map of
 * "s<name>.<skill>" / "m<skill>" (as skillUses) -> {w, k, turn} (turn: the
 * battle turn, battleTurn).  Names follow 换人 and exits (planLineups); pass
 * unitTokens(servants) as `names` to tell the same servant twice apart.
 */
export function skillHistory(waves, names = [], placesAt = null) {
  const lineups = fieldLineups(waves, names, placesAt);
  const last = new Map();
  const seen = new Map();
  (waves ?? []).forEach((wave, w) => (wave?.turns ?? []).forEach((turn, k) => {
    seen.set(`${w}.${k}`, new Map(last));
    const turnNo = battleTurn(waves, w, k);
    for (const [key] of skillUses(turn?.do ?? [], (i) => lineups(w, k, i))) last.set(key, { w, k, turn: turnNo });
  }));
  return (w, k) => seen.get(`${w}.${k}`) ?? new Map(last);
}

/** The enemy targeted when plan turn (w, k) starts: the last enemy step of the wave's earlier turns
 * (the game keeps a target while that enemy stands), as {enemy, k}; null: the game's own pick. */
export function carriedEnemy(waves, w, k) {
  const turns = waves?.[w]?.turns ?? [];
  for (let j = Math.min(k, turns.length) - 1; j >= 0; j--) {
    const enemy = enemyAt(turns[j]?.do ?? []);
    if (enemy) return { enemy, k: j };
  }
  return null;
}

/**
 * What doesn't fit in plan turn (w, k), for the editor's warnings.  `kindOf(name, skill)` and
 * `masterKind(skill)` give what a skill asks for: 'none', 'ally', 'swap' or null (unknown).
 * Returns {steps: [[codes] per step], turn: [codes]}; codes:
 *   noServant    a skill of a place nobody stands in
 *   noTarget     a skill that asks for an ally, with none set
 *   extraTarget  a target on a skill that asks for none
 *   emptyTarget  a target place nobody stands in
 *   again        the same skill earlier in the turn (still cooling down)
 *   notSwap      换人 on a mystic-code skill that isn't Order Change
 *   swapEmpty    换人 with a place nobody stands in
 *   npEmpty      (turn) an NP of a place nobody stands in
 */
export function problems(waves, names, w, k, kindOf = () => null, masterKind = () => null, placesAt = null) {
  const lineups = fieldLineups(waves, names, placesAt);
  const units = fieldLineups(waves, unitTokens(names), placesAt);       // "again": the same servant, not the same name
  const turn = waves?.[w]?.turns?.[k] ?? {};
  const used = new Set();
  const steps = (turn.do ?? []).map((step, i) => {
    const at = lineups(w, k, i);
    const who = units(w, k, i);
    const codes = [];
    const kind = stepKind(step);
    const empty = (n) => !at[n - 1];
    if (step.target && empty(step.target)) codes.push('emptyTarget');
    if (kind === 'skill') {
      const [place, skill] = step.skill;
      if (empty(place)) codes.push('noServant');
      const asks = at[place - 1] ? kindOf(at[place - 1], skill) : null;
      if (asks === 'ally' && !step.target) codes.push('noTarget');
      if (asks === 'none' && step.target) codes.push('extraTarget');
      const key = `s${who[place - 1] || `#${place}`}.${skill}`;
      if (used.has(key)) codes.push('again');
      used.add(key);
    } else if (kind === 'master' || kind === 'swap') {
      const asks = masterKind(step.master);
      if (kind === 'master' && asks === 'ally' && !step.target) codes.push('noTarget');
      if (kind === 'master' && asks === 'none' && step.target) codes.push('extraTarget');
      if (kind === 'swap' && asks && asks !== 'swap') codes.push('notSwap');
      if (kind === 'swap' && (empty(step.swap[0]) || !at[step.swap[1] + 2])) codes.push('swapEmpty');
      const key = `m${step.master}`;
      if (used.has(key)) codes.push('again');
      used.add(key);
    }
    return codes;
  });
  const end = lineups(w, k, (turn.do ?? []).length);
  const turnCodes = npsOf(turn).some((n) => !end[n - 1]) ? ['npEmpty'] : [];
  return { steps, turn: turnCodes };
}

// ------------------------------------------------------------- showing a team
/** The six places of a team summary: {place 1-6, name or '', back}. */
export function lanes(team) {
  const names = team?.servants ?? [];
  return Array.from({ length: 6 }, (_, i) => ({ place: i + 1, name: names[i] ?? '', back: i >= 3 }));
}

/** A plan step as a text key, its values and its kind, with servant names where the team has them. */
export function stepText(step, names = []) {
  const who = (n) => names[n - 1] || `#${n}`;
  const kind = stepKind(step);
  if (kind === 'skill') {
    const [servant, skill] = step.skill;
    const option = step.option?.pick ? { option: step.option.pick } : {};
    return step.target
      ? { kind, ...option, key: 'seq.skillOn', args: { who: who(servant), skill, target: who(step.target) } }
      : { kind, ...option, key: 'seq.skill', args: { who: who(servant), skill } };
  }
  if (kind === 'enemy') return { kind, key: 'seq.enemy', args: { n: step.enemy } };
  if (kind === 'spell') return { kind, key: step.spell === 'heal' ? 'seq.spellHeal' : 'seq.spellNp', args: { target: who(step.target) } };
  if (kind === 'swap') {
    return { kind, key: 'seq.swap', args: { front: who(step.swap[0]), back: who(step.swap[1] + 3) } };
  }
  return step.target
    ? { kind, key: 'seq.masterOn', args: { skill: step.master, target: who(step.target) } }
    : { kind, key: 'seq.master', args: { skill: step.master } };
}

/** A step in a few characters, where it has no picture: 1-2, M3, ◎2, 令. */
export function stepMark(step) {
  const kind = stepKind(step);
  if (kind === 'skill') return step.skill.join('-');
  if (kind === 'enemy') return `◎${step.enemy}`;
  if (kind === 'spell') return '令';
  return `M${step.master}`;
}


// ------------------------------------------------------------- the "auto" card rule
/**
 * What the "auto" card rule goes for on turn k (0-based) of Wave w (0-based), as plan.py
 * auto_goal: 'damage' on the Wave's last planned turn (it must clear), 'charge' when the next
 * turn fires an NP, 'stars' when the next turn leaves crits to the stars, else 'damage'.
 * tests/fixtures/auto_goal.json checks both.
 */
export function autoGoal(plan, w, k) {
  const turns = plan?.waves?.[w]?.turns ?? [];
  if (k >= turns.length - 1) return 'damage';
  const next = turns[k + 1] ?? {};
  const chain = chainOf(next);
  if ((next.np ?? []).length || chain.some((x) => x != null && !isCard(x))) return 'charge';
  if (chain.some((x) => cardCritStateOf(x) === 'stars')) return 'stars';
  return 'damage';
}

const AUTO_RULES = { damage: 'np-first', charge: 'goal:charge', stars: 'goal:stars' };

/** The rule with "auto" (alone, or a fallback list's else) made the goal's rule. */
export function resolveAuto(rule, goal) {
  if (rule === 'auto') return AUTO_RULES[goal];
  if (rule && typeof rule === 'object' && Array.isArray(rule.try) && rule.else === 'auto') return { ...rule, else: AUTO_RULES[goal] };
  return rule;
}
