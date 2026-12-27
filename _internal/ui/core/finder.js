// 组队, the party finder (AUTOPLAN.md §11): parties from the quest alone.  From the
// player's own servants and the supports they can borrow, it proposes parties (a damage
// dealer, the servants that help it most, a mystic code), drops those the charge check
// says can't work, and lets Auto plan (planner.js) judge the best few.  Plain JS, no side
// effects; the page runs it in a Worker (finderworker.js).
import { certifyExactPlan, certifyQuick, chargeCheck, clearsReally, clearsSure, finalRank, KIND_WEIGHT, npFacts, planQuest, realRate, skillFacts } from './planner.js';
import { DEFAULT_LIMIT, defaultsFor, fieldStart, runAt, simulate } from './sim.js';
import { shareSeeds } from './sharefind.js';
import { pillarMinN } from './sim/pillar.js';

/** Finder 终章砍树: only 空想別離 (special resist / AoE NP def). Openings stay 未削弱: N 0, or the quest's lowest
 *  (Ｍ・スペクトラム: 4, never played lower). */
export function finderPillarSim(data) {
  const n = data?.finderPillarCut;
  if (!Number.isInteger(n) || n < 0 || n > 7) return null;
  const min = pillarMinN(data?.quest);
  return { pillarN: min, pillarWeakenN: Math.max(n, min), pillarCutOnly: true };
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** The choices the page offers for the supports' build: levels (grailed past the max), NP. */
export const LEVELS = [90, 100, 110, 120];
export const NPS = [1, 2, 3, 4, 5];
export const SUPPORT_FOUS = [1000, 2000];     // a support's Fou (ATK and HP): the ★4 Fous' cap, or gold ones too

/**
 * A servant's settings for the finder: the roster's (`known`: its Fou too), else the usual (max level,
 * NP1, skills 10, no appends, Fou 1000); then a support's `support` {level, np, appends, fou} (that level, that NP,
 * appends: five on/off, on at 10, Fou ATK and HP: one of SUPPORT_FOUS; unset: the usual).  Only LEVELS / NPS count (an old typed value doesn't).
 * The ascension as 战斗模拟 starts the place (components/sim.js settingsOf): the roster's, else the servant's own
 * start, else DEFAULT_LIMIT (灵基3), never unset: the sim reads no limit as the base form, and a party judged there
 * (妖精骑士兰斯洛特's 灵基1–2 kit) played otherwise once saved.
 */
export function settingsFor(svt, known = null, support = null) {
  const s = { limit: DEFAULT_LIMIT, ...defaultsFor(svt, known), ceMlb: true };
  if (LEVELS.includes(support?.level)) s.level = support.level;
  if (NPS.includes(support?.np)) s.np = support.np;
  if (Array.isArray(support?.appends) && support.appends.length === 5) s.appends = support.appends.map((x) => (x ? 10 : 0));
  if (SUPPORT_FOUS.includes(support?.fou)) { s.fou = support.fou; s.hpFou = support.fou; }
  return s;
}

/**
 * The servants the finder may use: [{key, name, own, settings}], own ones first.  `roster`
 * {name: known}; `supports` names; `exclude` names (both copies);
 * `supportSettings` the supports' {level, np, appends} (settingsFor's `support`).
 * A servant without game data is left out (listed in `missing`).
 */
export function poolOf(data, { roster = {}, supports = [], exclude = [], supportSettings = null, noSupport = false } = {}) {
  const out = [];
  const missing = [];
  const skip = new Set(exclude);
  for (const [name, known] of Object.entries(roster)) {
    if (skip.has(name)) continue;
    const svt = data.servants?.[name];
    if (!svt) { missing.push(name); continue; }
    out.push({ key: `own:${name}`, name, own: true, settings: settingsFor(svt, known) });
  }
  if (!noSupport) {
    for (const name of supports) {
      if (skip.has(name)) continue;
      const svt = data.servants?.[name];
      if (!svt) { missing.push(name); continue; }
      out.push({ key: `sup:${name}`, name, own: false, settings: settingsFor(svt, null, supportSettings) });
    }
  }
  return { pool: out, missing };
}

/**
 * The empty-result copy: when the search pool has fewer than two of the player's own servants
 * and at least two supports, proposeParties cannot form a party (a front may hold only one
 * support, and a short front is only used when there are fewer than two helpers to pick from).
 * Other empty results keep the generic word.
 */
export function emptyFinderKey(pool) {
  const own = (pool ?? []).filter((c) => c.own).length;
  const supports = (pool ?? []).filter((c) => !c.own).length;
  return own <= 1 && supports >= 2 ? 'finder.fewOwn' : 'finder.nothing';
}

/**
 * The empty-result line: the dedicated word, in red (bad), only when this search's pool had the
 * gap, no parties were found, and the pool as it is now still has the gap.  Other empty results
 * keep the generic word, not as an error.  `liveKey` omitted or null is taken as the search's key.
 */
export function emptyFinderView({ searchKey, liveKey, parties } = {}) {
  const few = (parties?.length ?? 0) === 0
    && (searchKey ?? 'finder.nothing') === 'finder.fewOwn'
    && (liveKey ?? searchKey ?? 'finder.nothing') === 'finder.fewOwn';
  return { key: few ? 'finder.fewOwn' : 'finder.nothing', bad: few };
}

/**
 * The servants on the most of a server's teams (store.state.teams: {server, servants, error}; a team counts each
 * servant once, a team without a server is CH's): at most `n` names, most teams first, then by name.  `known(name)`
 * gives the servant table's name for a team's name, or null to leave it out.
 */
export function frequentServants(teams, server, known = (name) => name, n = 10) {
  const count = new Map();
  for (const team of teams ?? []) {
    if (!team || team.error || (team.server ?? 'CH') !== server) continue;
    for (const name of new Set((team.servants ?? []).map((x) => (x ? known(x) : null)).filter(Boolean))) {
      count.set(name, (count.get(name) ?? 0) + 1);
    }
  }
  return [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, n).map(([name]) => name);
}

/**
 * 编辑常用: `name` clicked in a servant picker, of the 常用 list `frequent` and the servants `chosen` there, as
 * {frequent, chosen}.  One made 常用 is chosen too (it would stay gray when the editing ends); one taken off stays as
 * it was.
 */
export function starServant(frequent, chosen, name) {
  if (frequent.includes(name)) return { frequent: frequent.filter((n) => n !== name), chosen };
  return { frequent: [...frequent, name], chosen: chosen.includes(name) ? chosen : [...chosen, name] };
}

// a mystic code's skills at level 10, one function at a time with its chance (Rate, ‰; 二十八怪物's are 50%), less
// buffs to the Extra card only (no help to an NP): [{facts, chance}]; and whether it has Order Change
const EXTRA = 4004;
function mcFactsOf(data, name) {
  const parts = [];
  let swap = false;
  for (const skill of data.mcs?.[name]?.skills ?? []) {
    swap = swap || Boolean(skillFacts(skill, 10)?.swap);
    for (const f of skill.functions ?? []) {
      if ((f.buff?.self ?? []).includes(EXTRA)) continue;
      const rate = Math.abs(Number((f.svals?.[9] ?? f.svals?.at?.(-1))?.Rate ?? 1000));
      const stars = f.type === 'gainStar' ? Number((f.svals?.[9] ?? f.svals?.at?.(-1))?.Value ?? 0) : 0;
      parts.push({ facts: skillFacts({ ...skill, functions: [f] }, 10), chance: Math.min(1, (rate || 1000) / 1000), stars });
    }
  }
  return { parts, swap };
}
// what a mystic code gives a dealer of this NP colour, scored as a helper is (helperScore), each part by its chance
const mcScore = (got, colour) => got.parts.reduce((v, p) => v + p.chance * helperScore({ skills: [p.facts], np: { charge: [] } }, colour), 0);
// what it gives crit cards of that colour (B10): the card buff and crit damage (%), and stars (gainStar, a star as 3%:
// 金色庆典's Buster +60% and 20 stars 120, 夏日街头's Arts +30% and crit damage +30% 30 for a Buster dealer)
const mcCritScore = (got, colour) => got.parts.reduce((v, p) => v + p.chance * (3 * p.stars + (p.facts?.buffs ?? []).reduce((n, b) =>
  n + ((b.kind === 'card' && (!b.colour || b.colour === colour)) || b.kind === 'crit' ? b.value : 0), 0)), 0);

// a one-servant input for the sim (fieldStart, the dealer's score)
function alone(data, c, extra = {}) {
  const pillar = finderPillarSim(data);
  return {
    team: { servants: [c.name], plan: { waves: [] }, ...(pillar ? { sim: pillar } : {}) },
    data: { ...data, mc: null, ...extra.data },
    settings: [{ ...c.settings, ...(extra.ce ? { ce: extra.ce } : {}) }],
    hand: false,
  };
}

/** What a candidate brings, read once: {np: npFacts, skills: [skillFacts]} from the sim's own reading (live form). */
function factsOf(data, c) {
  const u = fieldStart(alone(data, c))[0];
  if (!u) return null;
  return { np: npFacts(u.np, u.npLevel), skills: u.skills.map((s, j) => skillFacts(s, u.skillLv[j])) };
}

/**
 * How much of each Wave a dealer takes alone (0-1 each): its own skills, a full gauge, its NP at
 * the lowest roll, that Wave on its own.  Its score is the mean.
 */
function dealerScore(data, c, facts, ce) {
  const waves = data.quest?.waves ?? [];
  if (!waves.length || facts.np.area === 'none') return 0;
  const steps = [{ spell: 'np', target: 1 }];
  facts.skills.forEach((s, j) => {
    // not a skill that empties its own gauge (U-奥尔加玛丽's skill 3): the NP wouldn't fire
    if (!s || s.charge.some((x) => x.np < 0 && x.to === 'self')) return;
    steps.push({ skill: [1, j + 1], ...(s.target ? { target: 1 } : {}) });
  });
  let sum = 0;
  for (const wave of waves) {
    const hp = (wave.enemies ?? []).reduce((n, e) => n + (e.hp ?? 0), 0);
    if (!hp) { sum += 1; continue; }
    const one = alone(data, c, { ce, data: { quest: { ...data.quest, waves: [wave] } } });
    one.team.plan = { waves: [{ turns: [{ do: steps, np: [1] }] }] };
    const r = runAt(one, 'low').waves[0];
    const left = (r?.left ?? []).reduce((n, e) => n + Math.max(0, e.hp ?? 0), 0);
    sum += r?.cleared ? 1 : Math.max(0, 1 - left / hp);
  }
  return sum / waves.length;
}

/** What a helper gives a dealer whose NP is `colour`: NP that reaches it, buffs that reach it, debuffs, as the planner weighs them. */
function helperScore(facts, colour) {
  if (!facts) return 0;
  const reaches = (to) => to === 'ally' || to === 'all' || to === 'others';
  let v = 0;
  for (const s of facts.skills) {
    if (!s) continue;
    for (const c of s.charge) if (c.np > 0 && reaches(c.to)) v += c.np;
    for (const r of s.regen) if (r.np > 0 && reaches(r.to)) v += r.np * Math.max(1, Math.min(3, r.turns > 0 ? r.turns : 3));
    for (const b of s.buffs) {
      if (!reaches(b.to)) continue;
      if (b.kind === 'card' && b.colour && b.colour !== colour) continue;
      // A matching-colour card buff is a specialist buffer for this NP, not a
      // generic small bonus. Without this, Merlin's 50% Buster buff scored
      // below generic charge units and he fell outside the six-helper list.
      v += b.kind === 'overcharge' ? b.value * 200 : b.kind === 'card' && b.colour === colour ? b.value * 2.5 : (KIND_WEIGHT[b.kind] ?? 0) * b.value;
    }
    for (const d of s.debuffs) v += (KIND_WEIGHT[d.kind] ?? 0) * d.value;
  }
  for (const c of facts.np.charge) if (c.np > 0 && reaches(c.to)) v += c.np / 2;
  return v;
}

/**
 * 冠位战: the pool as the party search scores it, every Grand candidate (grand: as grandVariants) as if it were the Grand
 * one (1000 more ATK, its CEs, its Grand board, Lv100 and skills 10 at least), so a line-up that works only with its
 * Grand servant is proposed; each keeps its own settings (`plain`), which grandVariants goes back to.
 */
export function grandPool(pool, grand) {
  if (!grand) return pool;
  return pool.map((c) => {
    const ways = grandVariants({ members: [c] }, grand);
    const got = ways[0]?.members[0];
    return got && got.settings?.grand ? { ...got, plain: c.settings } : c;
  });
}

export const GRAND_TRIES = 8;
const GRAND_LEVEL = 100;      // the level (and skills 10) a servant needs to be chosen Grand         // the most ways one party is judged with its Grand servants (grandVariants)

/**
 * 冠位战 (a quest whose Grand board is in use): a party with its Grand servants, each way to have them, to be judged
 * in turn (the best kept).  `grand`: {own, support: candidate names (the player may make any one of theirs Grand in
 * the game, one at a time), bonds: {name: its own bond CE as loaded, or null}, ownReward, supportReward: the reward
 * CE (or null), ownNormal, supportNormal: the normal CE (or null: the party's)}.  One of the party's own candidates is Grand (each tried, the dealer first), and the support when it is
 * a candidate: 1000 more ATK (their own at Lv100 and skills 10 at least: the bar to be chosen Grand), the bond and reward CEs (sim settings grand, grandCes [bond, reward], grandBond), the bond
 * slot as the bond CE's own effect and as Grand Connect (np50; only that without a bond CE).  At most GRAND_TRIES ways;
 * a party with no candidate as it is.  The party's other own servants (not candidates) are never Grand.
 *
 * 终章柱子战 (`grand.pillar`): up to PILLAR_GRANDS Grand servants in all, the support's included, any class; not one
 * needed, the other places regular servants.  Every own candidate in the party is Grand at once, one per class (the
 * account has one Grand a class: the first place's), with its own CEs: `grand.loadouts` {name: {normal, bond, reward}:
 * each {name, copy} (the copy's id) or null}, the account's saved ones, else the page's (ownNormal, ownReward, bonds).
 * One CE copy is never on two Grands: a copy an earlier place has already is left off (the page's picks count as one
 * copy each).  `grand.cls` {name: class}.  The bond slot: the first Grand's both ways, the others' its CE's effect
 * (Grand Connect without one), the support's both ways.
 */
const PILLAR_GRANDS = 6;

export function grandVariants(party, grand) {
  if (!grand) return [party];
  // as proposed (grandPool: every candidate scored as Grand), back to their own settings first
  party = { ...party, members: party.members.map((m) => (m?.plain ? { ...m, settings: m.plain } : m)) };
  const own = new Set(grand.own ?? []);
  const sup = new Set(grand.support ?? []);
  // their own: at least Lv100 and skills 10, the game's bar to be chosen Grand (as it will be, once raised); `trained`
  // (组队's 自己冠位练度, grand.train: one own Grand, the strongest) also its level, NP, Fou and appends as picked, never
  // below the roster's
  const raisedOf = (m, trained = false) => {
    if (!m.own) return {};
    const s = m.settings;
    const t = trained ? grand.train ?? null : null;
    return {
      level: Math.max(s.level ?? 0, GRAND_LEVEL, t?.level ?? 0), skills: (s.skills ?? [10, 10, 10]).map(() => 10),
      ...(t?.np ? { np: Math.max(s.np ?? 1, t.np) } : {}),
      ...(t?.fou ? { fou: Math.max(s.fou ?? 0, t.fou), hpFou: Math.max(s.hpFou ?? s.fou ?? 0, t.fou) } : {}),
      ...(t?.appends ? { appends: Array.from({ length: 5 }, (_, i) => (t.appends[i] ? 10 : s.appends?.[i] ?? 0)) } : {}),
    };
  };
  // the normal CE on it (none: the party's; `clear`: none at all, its copy is on another Grand); `trained`: raisedOf's
  const setOf = (m, bond, reward, normal, grandBond, clear = false, trained = true) => ({ ...raisedOf(m, trained),
    ...(normal ? { ce: normal } : clear ? { ce: null } : {}), grand: true, grandCes: [bond, reward ?? null], grandBond });
  const ways = (i, reward, normal) => {
    const m = party.members[i];
    const bond = grand.bonds?.[m.name] ?? null;
    return (bond ? ['initial', 'np50'] : ['np50']).map((grandBond) => ({ i, set: setOf(m, bond, reward, normal, grandBond) }));
  };
  const s = party.members.findIndex((m) => m && !m.own && sup.has(m.name));
  const supWays = s >= 0 ? ways(s, grand.supportReward, grand.supportNormal) : [null];
  const apply = (picked) => {
    const at = new Map(picked.filter(Boolean).map((w) => [w.i, w.set]));
    return { ...party, members: party.members.map((m, i) => (at.has(i) ? { ...m, settings: { ...m.settings, ...at.get(i) } } : m)) };
  };
  if (grand.pillar) {
    // their own Grands: each candidate in the party, one a class, as many as the cap leaves beside the support
    const classes = new Set();
    const mine = [];
    party.members.forEach((m, i) => {
      if (!m?.own || !own.has(m.name)) return;
      const cls = grand.cls?.[m.name] ?? null;
      if (cls && classes.has(cls)) return;
      if (cls) classes.add(cls);
      mine.push(i);
    });
    mine.splice(PILLAR_GRANDS - (s >= 0 ? 1 : 0));
    if (!mine.length && s < 0) return [party];
    // each one's CEs, in place order: a copy already worn by an earlier one is left off
    const worn = new Set();
    const take = (x, key) => {
      if (!x?.name) return null;
      if (worn.has(key)) return null;
      worn.add(key);
      return x.name;
    };
    const slots = mine.map((i) => {
      const m = party.members[i];
      const lo = grand.loadouts?.[m.name] ?? null;
      if (lo) {
        const copy = (x, slot) => take(x, x?.copy ? `copy:${x.copy}` : `${slot}:${m.name}`);
        return { i, normal: copy(lo.normal, 'normal'), bond: lo.bond?.name ?? null, reward: copy(lo.reward, 'reward') };
      }
      return { i, normal: take(grand.ownNormal ? { name: grand.ownNormal } : null, 'page:normal'),
        bond: grand.bonds?.[m.name] ?? null, reward: take(grand.ownReward ? { name: grand.ownReward } : null, 'page:reward') };
    });
    const others = slots.slice(1).map((x) => ({ i: x.i, set: setOf(party.members[x.i], x.bond, x.reward, x.normal, x.bond ? 'initial' : 'np50', true, false) }));
    const first = slots[0];
    const firstWays = first ? (first.bond ? ['initial', 'np50'] : ['np50'])
      .map((grandBond) => ({ i: first.i, set: setOf(party.members[first.i], first.bond, first.reward, first.normal, grandBond, true) })) : [null];
    const out = [];
    for (const a of firstWays) for (const b of supWays) out.push(apply([a, ...others, b]));
    return out.slice(0, GRAND_TRIES);
  }
  const mine = party.members.map((m, i) => (m?.own && own.has(m.name) ? i : -1)).filter((i) => i >= 0);
  const ownWays = mine.length ? mine.flatMap((i) => ways(i, grand.ownReward, grand.ownNormal)) : [null];
  if (!mine.length && s < 0) return [party];
  const out = [];
  for (const a of ownWays) for (const b of supWays) out.push(apply([a, b]));
  return out.slice(0, GRAND_TRIES);
}

/** The planner's input for a party: team places 1-6 (null where empty), the support's place, the CE on the dealer
 * (place 1, their own) and the support's (`supportCe`, when the player lets it have one). */
export function inputOf(data, party) {
  const servants = Array.from({ length: 6 }, (_, i) => party.members[i]?.name ?? null);
  const settings = Array.from({ length: 6 }, (_, i) => {
    const m = party.members[i];
    if (!m) return {};
    // a share's party: each place's CE as the share has it (§63.11); else the dealer's CE and the support's
    if (party.ces) return { ...m.settings, ...ceOf(party.ces[i]) };
    // Give the own CE to the servant who actually deals the damage. When the
    // dealer is borrowed, the own CE is not silently put on position 1.
    const ownDealer = party.members.findIndex((x) => x?.own && x.name === party.dealer);
    const ce = !m.own ? party.supportCe : i === ownDealer ? party.ce : null;
    return { ...m.settings, ...(ce ? { ce } : {}) };
  });
  const supportPlace = party.members.findIndex((m) => m && !m.own) + 1 || null;
  const pillar = finderPillarSim(data);
  const sim = {
    ...(data.account ? { boards: 'account' } : {}),
    ...(pillar ?? {}),
  };
  return {
    // the class boards as the account has them (data.account, its login data), else every square lit
    // finderPillarCut: 空想別離 only (pillarWeakenN + pillarCutOnly); openings stay at pillarN 0
    team: { servants, plan: { waves: [] }, ...(supportPlace ? { supportPlace } : {}),
      ...(Object.keys(sim).length ? { sim } : {}) },
    data: { quest: data.quest, rules: data.rules, servants: data.servants, ces: data.ces ?? {}, mc: party.mc ? data.mcs?.[party.mc] ?? null : null,
      ...(data.boards ? { boards: data.boards } : {}), ...(data.codes ? { codes: data.codes } : {}),
      ...(data.account ? { account: data.account } : {}),
      ...(Number.isInteger(data.finderPillarCut) ? { finderPillarCut: data.finderPillarCut } : {}) },
    settings,
  };
}

// a share's CE settings at a place (its name and how it is had), none: no CE
const ceOf = (x) => (x?.ce ? Object.fromEntries(Object.entries(x).filter(([k]) => k.startsWith('ce'))) : { ce: null });

/**
 * A share's team as a party of the player's (docs/autoplan-crit-plan.md §63.11): each of its places the player's
 * own copy of that servant, or the support copy (the share's support place first, one support at most), in the
 * share's order, its CEs.  The mystic code: the share's when the player uses it (`mcs`, names), else each of
 * theirs and then none, the first its plan holds with (§63.12: judgeParty tries them, `mcTry`).  `found` {share,
 * team, settings} (shareFound); `pool` poolOf's.  Null when the pool can't field it.
 */
export function shareParty(found, pool, mcs = []) {
  const names = Array.from({ length: 6 }, (_, i) => found.team.servants?.[i] ?? null);
  const used = new Set();
  const members = Array(6).fill(null);
  const sup = (found.team.supportPlace ?? 0) - 1;
  const take = (key) => { const m = pool.find((c) => c.key === key && !used.has(c.key)); if (m) used.add(m.key); return m ?? null; };
  const order = [0, 1, 2, 3, 4, 5].sort((a, b) => (b === sup) - (a === sup));
  for (const i of order) {
    const name = names[i];
    if (!name) continue;
    const borrowed = members.some((m) => m && !m.own);
    const m = (i === sup && !borrowed ? take(`sup:${name}`) : null) ?? take(`own:${name}`) ?? (borrowed ? null : take(`sup:${name}`));
    if (!m) return null;
    // the share's ascension (its kit: 妖精骑士兰斯洛特's skills and NP differ from 灵基3 on), no limit its base form
    const limit = found.settings?.[i]?.limit;
    members[i] = { ...m, settings: { ...m.settings, limit: Number.isInteger(limit) && limit >= 0 ? limit : 0 } };
  }
  // the places as the party finder keeps them: front first, the empty ones left out at the end only
  while (members.length && !members[members.length - 1]) members.pop();
  const ces = found.settings.map((x) => (x?.ce ? ceOf(x) : null));
  const theirs = found.team.master?.equip ?? null;
  const mcTry = [...new Set([...(theirs && mcs.includes(theirs) ? [theirs] : []), ...mcs, null])];
  return { members, mc: mcTry[0], mcTry, ce: null, ces, dealer: null, prior: Infinity, found,
    share: found.share, ceIds: found.team.sim?.ceIds ?? {} };
}

/**
 * Parties for the quest in `data` ({quest, rules, servants, ces, mcs}): {parties, scanned, missing}.
 * `pool` from poolOf.  Options: `mcs` (names to try; none: no mystic code), `ce` (the dealer's,
 * or null: their own dealer's), `supportCe` (the support's, or null), `supportDealers` (3: supports tried as dealers, apart from
 * their own `dealers`), `ceIds` ({CE name: Atlas id}, kept for the team file), `needSupport` (a party carries one support when the pool has any), `dealers` (6),
 * `helpers` (5), `candidates` (40), `judged` (8), `keep` (5), `seconds` (60 in all), `mustHave` (pool keys: each party carries
 * one of them, 冠位研鑽戦's own Grand servant), `perParty`
 * (Auto plan's time for one party, s), `progress(share)`.  Each party: {members: [{key, name,
 * own, settings}] in team places (dealer first), mc, ce, supportCe, dealer, check: {verdict, refund, cards},
 * plan (Auto plan's best, finished), input (the planner's input, for saving)}.  Best first, as
 * Auto plan ranks plans (finalRank); one party per front line and mystic code.
 */
export function findParties(data, pool, options = {}) {
  const { judged = 8, more = 4, keep = 5, seconds = 60, perParty = 6, progress = null, colourOf = null } = options;
  const until = now() + seconds * 1000;
  const say = (x) => progress?.(Math.min(1, x));
  const { checked, scanned } = proposeParties(data, pool, { ...options, until, progress: (x) => say(x * 0.35) });
  // B6: Auto plan on the best few
  const done = [];
  const toJudge = mixDealers(checked, judged);
  for (let i = 0; i < toJudge.length; i++) {
    const p = toJudge[i];
    const left = (until - now()) / 1000;
    if (left <= 0) break;
    const got = judgeParty(data, p, { seconds: Math.min(perParty, left), colourOf });
    scanned.judged += 1;
    say(0.35 + (0.65 * (i + 1)) / toJudge.length);
    if (got) done.push(got);
    if (i === judged - 1 && worthMore(done, keep)) toJudge.push(...moreParties(checked, toJudge, more));
    if (i >= judged - 1 && unlikeClear(done, keep) >= keep) break;
  }
  say(1);
  return { parties: rankParties(done, keep), scanned };
}

/**
 * B2-B5 (AUTOPLAN.md §11): the parties worth judging, best first, each with what the charge check
 * said: {checked, scanned}.  Options as findParties; `until` (performance.now() ms) ends it early.
 */
export function proposeParties(data, pool, options = {}) {
  const { mcs = [], ce = null, supportCe = null, ceIds = null, needSupport = true, dealers = 12, supportDealers = 6, helpers = 8,
    candidates = 120, mcsEach = 2, progress = null, mustHave = null } = options;
  // 冠位研鑽戦 (myGrandSvt): each party carries one of these (pool keys: their own Grand candidates)
  const must = mustHave?.length ? new Set(mustHave) : null;
  const until = options.until ?? now() + (options.seconds ?? 60) * 1000;
  const say = (x) => progress?.(Math.min(1, x));
  const scanned = { pool: pool.length, dealers: 0, candidates: 0, checked: 0, judged: 0 };

  // what each candidate brings
  const facts = new Map();
  for (const c of pool) facts.set(c.key, factsOf(data, c));
  say(0.05);
  // B2: damage dealers, by how much of each Wave they take alone, each with the CE it would carry (their own: the main
  // servant's; a support: the support's): the best `dealers` of their own and, apart, the best `supportDealers` supports
  // (a borrowed event servant often deals best; kept apart, supports at skills 10 don't crowd out their own)
  const scored = pool.filter((c) => facts.get(c.key) && facts.get(c.key).np.area !== 'none')
    .map((c, i, all) => {
      const s = dealerScore(data, c, facts.get(c.key), c.own ? ce : supportCe);
      say(0.05 + (0.1 * (i + 1)) / all.length);
      return { c, s };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s);
  const ranked = [...scored.filter((x) => x.c.own).slice(0, dealers), ...scored.filter((x) => !x.c.own).slice(0, supportDealers)]
    .sort((a, b) => b.s - a.s);
  scanned.dealers = ranked.length;
  const supportsAll = pool.filter((c) => !c.own);
  const wantSupport = needSupport && supportsAll.length > 0;

  // B3-B4: helpers for each dealer, and the parties they make
  const parties = [];
  const seen = new Set();
  // the mystic codes a dealer's parties try (with many allowed: AUTOPLAN.md §11 B4): the `mcsEach` (2) that help it
  // most, as a helper is scored, and the best with Order Change; all of them when there are few
  const mcList = mcs.length ? mcs.filter((m) => data.mcs?.[m]) : [];
  const mcFacts = new Map(mcList.map((m) => [m, mcFactsOf(data, m)]));
  const mcsFor = (colour) => {
    if (!mcList.length) return [{ mc: null, v: 0, swap: false }];
    const scored = mcList.map((mc) => ({ mc, v: mcScore(mcFacts.get(mc), colour), swap: mcFacts.get(mc).swap }))
      .sort((a, b) => b.v - a.v);
    if (scored.length <= mcsEach + 1) return scored;
    const out = scored.slice(0, mcsEach);
    const swap = scored.find((x) => x.swap);
    return swap && !out.includes(swap) ? [...out, swap] : out;
  };
  // B10: the code that helps crit cards most for a colour (金色庆典 for Buster: its Buster up and stars), which judging
  // tries when the party's own fails with crit cards too
  const critMcFor = (colour) => {
    const best = mcList.map((mc) => ({ mc, v: mcCritScore(mcFacts.get(mc), colour) })).sort((a, b) => b.v - a.v)[0];
    return best && best.v > 0 ? best : null;
  };
  for (const { c: dealer, s: dealt } of ranked) {
    const colour = facts.get(dealer.key).np.colour;
    const codes = mcsFor(colour);
    const crit = critMcFor(colour);
    // a servant may come twice only when one copy is the support (double Castoria)
    const helpersFor = pool.filter((h) => h.key !== dealer.key && !(h.own && dealer.own && h.name === dealer.name))
      .map((h) => ({ h, v: helperScore(facts.get(h.key), colour) }))
      .sort((a, b) => b.v - a.v);
    // the best `helpers` own servants and the best `helpers` supports (a pair holds one support at most: with many
    // supports, at their usual settings, the best five overall could all be supports and make no party)
    const top = [...helpersFor.filter((x) => x.h.own).slice(0, helpers), ...helpersFor.filter((x) => !x.h.own).slice(0, helpers)]
      .sort((a, b) => b.v - a.v);
    // the front's helper pairs; with fewer than two to pick from (a small pool: 冠位战's candidates only), the few there
    // are (the game takes a party with places empty)
    const combos = [];
    for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) combos.push([i, j]);
    if (!combos.length) combos.push(top.length ? [0] : []);
    for (const pick of combos) {
      {
        const front = [dealer, ...pick.map((k) => top[k].h)];
        if (front.filter((m) => !m.own).length > 1) continue;
        if (front.filter((m) => m.own).some((m, k, own) => own.findIndex((x) => x.name === m.name) !== k)) continue;
        const back = [];
        const used = new Set(front.map((m) => m.key));
        const supportIn = front.some((m) => !m.own);
        if (wantSupport && !supportIn) {
          const sup = helpersFor.find((x) => !x.h.own && !used.has(x.h.key));
          if (!sup) continue;
          back.push(sup.h);
          used.add(sup.h.key);
        }
        for (const x of helpersFor) {
          if (back.length >= 3) break;
          if (used.has(x.h.key) || !x.h.own) continue;
          if ([...front, ...back].some((m) => m.own && m.name === x.h.name)) continue;
          back.push(x.h);
          used.add(x.h.key);
        }
        if (must && ![...front, ...back].some((m) => must.has(m.key))) {
          // none in it: the best of them goes in the back row, in place of the last of their own there
          const add = helpersFor.find((x) => must.has(x.h.key) && !used.has(x.h.key) && ![...front, ...back].some((m) => m.own && m.name === x.h.name));
          const k = back.map((m) => m.own).lastIndexOf(true);
          if (!add || (back.length >= 3 && k < 0)) continue;
          if (back.length >= 3) back.splice(k, 1, add.h); else back.push(add.h);
          used.add(add.h.key);
        }
        const members = [...front, ...back];
        const key = `${front.map((m) => m.key).join('|')}#${back.map((m) => m.key).sort().join('|')}`;
        if (seen.has(key)) continue;
        seen.add(key);
        for (const { mc, v, swap } of codes) {
          parties.push({ members, mc, ...(swap ? { swap: true } : {}), ...(crit && crit.mc !== mc ? { critMc: crit.mc, ...(mcFacts.get(crit.mc).swap ? { critSwap: true } : {}) } : {}), ce, ...(supportCe ? { supportCe } : {}), ...(ceIds ? { ceIds } : {}), dealer: dealer.name,
            prior: dealt * 1000 + pick.reduce((n, k) => n + top[k].v, 0) + v });
        }
      }
    }
  }
  // B5: the charge check on the best few by score
  parties.sort((a, b) => b.prior - a.prior);
  // B13: the codes of one front each checked (loose), so the judging after picks the one that works
  const tried = mixDealers(parties, candidates, { loose: true });
  scanned.candidates = tried.length;
  const checked = [];
  tried.forEach((p, i) => {
    if (now() > until) return;
    const check = chargeCheck(inputOf(data, p), { spells: 0, brief: true });
    scanned.checked += 1;
    say(0.15 + (0.2 * (i + 1)) / tried.length);
    if (check.verdict === 'no') return;
    checked.push({ ...p, check: { verdict: check.verdict, refund: check.refund, cards: check.cards } });
  });
  const order = { ok: 0, refund: 1, cards: 2 };
  checked.sort((a, b) => order[a.check.verdict] - order[b.check.verdict] || (a.check.refund ?? 0) - (b.check.refund ?? 0)
    || (a.check.cards ?? 0) - (b.check.cards ?? 0) || b.prior - a.prior);
  say(1);
  return { checked, scanned };
}

// B11: the deals a judged party's plans are finished over (Auto plan's button: 60); finishing is most of the time
const JUDGE_DEALS = 30;
// B11: the crit-code retry (B10) only for a party its crit cards already clear at least this often
const CRIT_MC_NEAR = 0.5;

/**
 * B6: Auto plan on one party (no command spell, `seconds` at most): the party with its best plan, or null.  A share's
 * party whose plan doesn't hold for the player's servants: missOf's word on it added to `misses` (§63.17).
 */
export function judgeParty(data, party, { seconds = 6, colourOf = null, turns = null, misses = null, deals = JUDGE_DEALS, roll = null } = {}) {
  // `roll`: the damage roll "sure" is judged at (组队's 伤害随机数; Auto plan's options.roll), 0.9 unless given
  const at0 = roll != null ? { roll } : {};
  const input = { ...inputOf(data, party), ...(colourOf ? { colourOf } : {}) };
  if (party.found) {
    // a share's party (§63.11): its plan, moved onto the player's settings, when it holds; no search.  Each of the
    // mystic codes it may take in turn (§63.12): the first its plan holds with
    const { found, mcTry = [party.mc], ...rest } = party;
    for (const mc of mcTry) {
      const at = { ...rest, mc };
      const one = { ...inputOf(data, at), ...(colourOf ? { colourOf } : {}) };
      if (mc && !one.data.mc) continue;
      const shares = shareSeeds(one, [found], { want: 1, misses });
      if (!shares.length) continue;
      // crit cards as Auto plan's button finishes a share's plan: a share's last turn may be its crits (§63.12)
      const r = planQuest(one, { spells: 0, seconds, wide: false, critCards: true, shares, ...(turns ? { turns } : {}), ...at0 });
      const plan = r.plans?.[0];
      if (plan?.share) return { ...at, dealer: (plan.nps ?? []).flat()[0] ?? null, plan, input: one };
    }
    return null;
  }
  const r = planQuest(input, { spells: 0, seconds, wide: false, nearLow: true, deals, ...(turns ? { turns } : {}), ...at0 });
  let plan = r.plans?.[0];
  // B9: NP plans first (fast); one that doesn't pass is searched again with crit cards, left to the stars as Auto
  // plan's button does (a card-sealing skill and the stars make them certain: share 82293, Ciel's skill 3 and
  // 金色庆典's stars, NP-only 32% → every shuffle), the better kept
  let at = party;
  let atInput = input;
  if (!plan || !clearsReally(plan)) {
    const crit = planQuest(input, { spells: 0, seconds, wide: false, nearLow: true, critCards: true, deals, ...(turns ? { turns } : {}), ...at0 }).plans?.[0];
    if (crit && (!plan || finalRank(crit, plan) < 0)) plan = crit;
  }
  // B10: still short but near (B11: clearing at least CRIT_MC_NEAR of the deals): with crit cards again on the code
  // that helps them most (`critMc`, when the data has it)
  if (plan && !clearsReally(plan) && realRate(plan) >= CRIT_MC_NEAR && party.critMc && data.mcs?.[party.critMc]) {
    const { critMc, critSwap, swap, ...rest } = party;
    const other = { ...rest, mc: critMc, ...(critSwap ? { swap: true } : {}) };
    const otherInput = { ...inputOf(data, other), ...(colourOf ? { colourOf } : {}) };
    const crit = planQuest(otherInput, { spells: 0, seconds, wide: false, nearLow: true, critCards: true, deals, ...(turns ? { turns } : {}), ...at0 }).plans?.[0];
    if (crit && (!plan || finalRank(crit, plan) < 0)) { plan = crit; at = other; atInput = otherInput; }
  }
  return plan ? trimParty(data, { ...at, plan, input: atInput }) : null;
}

// the steps a plan's runs skip (every roll): a step of a servant no longer there is one ('empty')
function skippedSteps(input, waves) {
  const r = simulate({ ...input, team: { ...input.team, plan: { waves } } });
  let n = 0;
  for (const run of [r.low, r.avg, r.high]) {
    for (const w of run?.waves ?? []) for (const t of w.turns ?? []) for (const x of t.steps ?? []) if (x?.skipped) n += 1;
  }
  return n;
}

// a fixed plan's scores no worse than another's: passes if it did, as many Waves sure, as many shuffles, crits and low roll
const notWorse = (a, b) => (!clearsReally(b) || clearsReally(a)) && a.sure >= b.sure && a.odds.all >= b.odds.all - 1e-9
  && realRate(a) >= realRate(b) - 1e-9 && (a.low ?? 1) >= (b.low ?? 1) - 1e-9;

/**
 * A judged party with only the servants its plan needs (AUTOPLAN.md §11 B7): a member is left out, place 6 first, when
 * the plan, played without it, skips no more steps and is no worse (certifyExactPlan's scores).  A front
 * member only once the back row is empty (no gap before a sub).  The plan stays as Auto plan scored it.  Only a plan
 * that clears; never a Grand member (冠位战).
 */
export function trimParty(data, party, { deals = 60 } = {}) {
  // a plan that doesn't clear proves nothing about who it needs (left as it is: every one of them gone, it was as short)
  if (!clearsReally(party.plan)) return party;
  const extra = party.input.colourOf ? { colourOf: party.input.colourOf } : {};
  const waves = party.plan.waves;
  // the party's own full count, only when a trial misses some deals (B15: one that clears them all is no worse)
  let own;
  const base = () => (own === undefined ? (own = certifyExactPlan(party.input, party.plan, { deals }).finished ?? null) : own);
  const baseSkips = skippedSteps(party.input, waves);
  let members = Array.from({ length: 6 }, (_, i) => party.members[i] ?? null);
  let input = party.input;
  const hard = { avg: [], low: [] };
  // the party without the members at `gone`, when the plan needs none of them
  const without = (gone) => {
    const trial = members.map((m, j) => (gone.includes(j) ? null : m));
    if (!trial.some(Boolean)) return null;
    const one = { ...inputOf(data, { ...party, members: trial }), ...extra };
    if (skippedSteps(one, waves) > baseSkips) return null;
    const known = { avg: [], low: [] };
    const quick = certifyQuick(one, party.plan, { sure: party.plan.sure, odds: { all: 1 }, low: 1 }, { deals, hard, known });
    if (quick === 'worse') return null;
    if (quick !== 'clears') {
      const got = certifyExactPlan(one, party.plan, { deals, known }).finished;
      if (!got || !base() || !notWorse(got, base())) return null;
    }
    return { trial, one };
  };
  // 冠位战: its Grand servants stay (the quest may need one)
  const may = (i) => Boolean(members[i]) && !members[i].settings?.grand;
  // the back row in one go: the most of it that can go, place 6 going first (B15: as one by one, place 6 first, but only
  // the set that goes is played through every deal; the others fall short in a few)
  const [d, e, f] = [3, 4, 5];
  for (const gone of [[f, e, d], [f, e], [f, d], [f], [e, d], [e], [d]]) {
    if (!gone.every(may)) continue;
    const got = without(gone);
    if (got) { members = got.trial; input = got.one; break; }
  }
  for (let i = 2; i >= 0; i--) {
    if (!may(i) || members.slice(3).some(Boolean)) continue;
    const got = without([i]);
    if (got) { members = got.trial; input = got.one; }
  }
  if (input === party.input) return party;
  return { ...party, members, input, ...(members.some((m) => m?.name === party.dealer) ? {} : { dealer: null }) };
}

/**
 * How one search on the 组队 page ends (findForAgent): resolves with the page's `job` (a signal: {state, progress, ...})
 * once it is done; fails at once when it failed, when it was stopped on the page (`idle` again), or when another search
 * took its place (`live()` says whether the job is still this one's).  `report`: told how far it is while it runs.
 */
export function searchEnd(job, live = () => true, report = null) {
  return new Promise((resolve, reject) => {
    let ended = false;
    let off = null;
    const end = (how, value) => { ended = true; off?.(); how(value); };
    off = job.subscribe((j) => {
      if (ended) return;
      if (j.state === 'idle') end(reject, new Error('the search was stopped on the 组队 page'));
      else if (!live()) end(reject, new Error('another search on the 组队 page took its place'));
      else if (j.state === 'failed') end(reject, new Error(String(j.error ?? 'failed')));
      else if (j.state === 'done') end(resolve, j);
      else if (j.state === 'running') report?.(j.progress);
    });
    if (ended) off();                 // it had ended already (subscribe calls at once, before there is an `off`)
  });
}

/**
 * The judged parties to show, at most `keep`, best first (as Auto plan ranks plans; the shares' before: each passed as it
 * is), as unlike each other as they can be: first of those that clear, then of the others, and only then the near copies
 * (spreadParties).  So one that doesn't clear never takes the place of an unlike one that does (B18).
 */
export function rankParties(done, keep = 5) {
  const list = done.slice().sort((a, b) => Boolean(b.share) - Boolean(a.share) || finalRank(a.plan, b.plan) || b.prior - a.prior);
  const clears = (p) => clearsReally(p.plan);
  const taken = spreadParties(list.filter(clears), keep, [], { only: true });
  taken.push(...spreadParties(list.filter((p) => !clears(p)), keep - taken.length, taken, { only: true }));
  taken.push(...spreadParties(list.filter((p) => !taken.includes(p)), keep - taken.length, taken));
  return list.filter((p) => taken.includes(p));
}

/** How many of `done` clear and aren't near the same line-up as another that does (rankParties shows those), up to `keep`:
 * with `keep` no more have to be judged. */
function unlikeClear(done, keep = 5) {
  return spreadParties(done.filter((p) => clearsReally(p.plan)), keep, [], { only: true }).length;
}

/** Up to `n` more of `list` to judge: none near the same line-up as one judged (`before`) or another of them, else nearly the
 * best first (B18: chosen for being unlike as well, they cleared less often). */
export const moreParties = (list, before, n) => spreadParties(list.filter((p) => !before.includes(p)), n, before, { only: true, repeat: REPEAT_MORE });

/** Whether more are worth judging after `done`: some deal clears for one of them, but fewer than `keep` clear and are
 * unlike each other.  With no deal for any, the quest is beyond these servants (none of 4 more cleared either, twice). */
export function worthMore(done, keep = 5) {
  return done.some((p) => p.plan && realRate(p.plan) > 0) && unlikeClear(done, keep) < keep;
}

/**
 * What the workers judge next (组队's page): the `first` items {party, g}, then `more` when they are worth it
 * (worthMore).  Items with the same `g` are one line-up's ways to have its Grand servants (grandVariants): once one
 * clears for sure the others count as judged.
 * {done: the results so far; judged, total: counts; take(): the next item, null when there is none now; give(item, result);
 * over(): nothing left to wait for: the first all judged and enough that clear, or every one judged}.
 */
export function judgeQueue(first, more = [], keep = 5) {
  const firsts = new Set(first);
  const queue = [...first];
  const cleared = new Set();
  let extra = more;
  let left = first.length;
  const q = {
    done: [], judged: 0, total: first.length,
    take() {
      for (;;) {
        if (!queue.length && extra.length && worthMore(q.done, keep)) { queue.push(...extra); q.total += extra.length; extra = []; }
        const item = queue.shift() ?? null;
        if (!item || !cleared.has(item.g)) return item;
        count(item);
      }
    },
    give(item, result) {
      count(item);
      if (!result) return;
      q.done.push(result);
      if (partyClears(result)) cleared.add(item.g);
    },
    over: () => q.judged === q.total || (!left && unlikeClear(q.done, keep) >= keep),
  };
  const count = (item) => { q.judged += 1; if (firsts.has(item)) left -= 1; };
  return q;
}

// a party's front line, by servant name
const frontOf = (p) => new Set((p.members ?? []).slice(0, 3).filter(Boolean).map((m) => m.name));
const ownFront = (p) => (p.members ?? []).slice(0, 3).filter(Boolean).every((m) => m.own !== false);

/** Two parties near the same line-up: their front lines share two servants or more (differ by one at most), or are the
 * same; both or neither have a mystic code with Order Change (`swap`: its back row comes in, another way to play); and
 * both or neither have a support in front (B10). */
export function sameLineup(a, b) {
  if (Boolean(a.swap) !== Boolean(b.swap)) return false;
  // B10: a front of their own only and one with a support: another way to play (no support needed)
  if (ownFront(a) !== ownFront(b)) return false;
  return closeLineup(a, b);
}

/** B13: two parties near the same line-up whatever their mystic codes: the same three in front (an own copy and a
 * support's count as one servant), or two shared with both or neither having a support in front.  What spreading looks
 * at first, sameLineup only after: else one front came back with each code, with and without Order Change, own or borrowed
 * (淘金热, every servant: 4 of the 5 shown were 贞德〔Alter〕 and 光之高扬斯卡娅). */
export function closeLineup(a, b) {
  const x = frontOf(a);
  const y = frontOf(b);
  let shared = 0;
  for (const n of x) if (y.has(n)) shared += 1;
  if (shared === x.size && shared === y.size) return true;
  // B10: a front of their own only and one with a support, unlike: another way to play (no support needed); the same
  // three, the dealer theirs or borrowed, aren't
  if (ownFront(a) !== ownFront(b)) return false;
  return shared >= 2;
}

/**
 * At most `n` of `list` (best first), spread (spreadParties), up to a third of them dealt by a support and the rest by
 * one of their own; when either has too few, the others fill.  In `list`'s order.  So the few support dealers
 * (`supportDealers`) aren't lost among their own's many parties, nor the other way round (AUTOPLAN.md §11 B2); and of
 * their own's, up to a quarter of `n` with no support in front (B10).
 */
export function mixDealers(list, n, { loose = false } = {}) {
  const bySupport = (p) => Boolean(p.members?.[0] && !p.members[0].own && p.members[0].name === p.dealer);
  // B13: each part only unlike the parts taken before it (closeLineup), the rest filled after from all of them (else a
  // part short of unlike fronts filled up with its own near copies first); the candidates as before B13
  const spread = (l, k, before) => (loose ? spreadParties(l, k, [], { loose }) : spreadParties(l, k, before, { only: true }));
  const theirs = spread(list.filter(bySupport), Math.ceil(n / 3));
  // B10: up to a quarter with only their own in front (a support in the back row at most): else the fronts with a
  // support, scored higher, took every place (share 82293's C.I.E.L, 伊丽莎白 and 梅林 never judged)
  const alone = spread(list.filter((p) => !bySupport(p) && ownFront(p)), Math.min(Math.ceil(n / 4), n - theirs.length), theirs);
  const own = spread(list.filter((p) => !bySupport(p) && !ownFront(p)), n - theirs.length - alone.length, [...theirs, ...alone]);
  const taken = new Set([...theirs, ...alone, ...own]);
  for (const p of spreadParties(list.filter((x) => !taken.has(x)), n - taken.size, loose ? [] : [...taken], { loose })) taken.add(p);
  return list.filter((p) => taken.has(p));
}

// B18: how many places down the list (best first) a party may lie for each time it repeats a servant already in front of
// one taken; its dealer counts twice.  Told on real results (docs/autoplan-crit-plan.md §65)
const REPEAT = 25;
const REPEAT_MORE = 5;      // the few judged after the first ones (moreParties): nearly the best first

/** How often `p` repeats the parties taken: each servant in front of it once for every one of them it stands in front of,
 * its dealer once more for each it deals the damage of. */
function repeats(p, taken) {
  let n = 0;
  for (const q of taken) {
    const theirs = frontOf(q);
    for (const name of frontOf(p)) if (theirs.has(name)) n += 1;
    if (p.dealer && p.dealer === q.dealer) n += 1;
  }
  return n;
}

/**
 * At most `n` of `list` (best first), as unlike each other and the `before` already taken as it can (AUTOPLAN.md §11 B8,
 * B13, B18): first of the parties not near the same line-up as one taken whatever the codes (closeLineup), then, while
 * there are too few, of those not near one taken with the same Order Change or not (sameLineup), then of those that
 * aren't the same front line and mystic code as one taken: each time the one that repeats those taken least for its
 * place in the list (REPEAT, `repeat`; 0: the best).  The first one taken is the best whatever it repeats: a servant in
 * the parts taken before it (mixDealers) kept out the list's second best, the only one of デモンズガーデン that cleared.
 * In `list`'s order.  `loose`: sameLineup from the start and the best first (the candidates for the charge check: each
 * front's codes, with and without Order Change).  `only`: the first step alone.
 */
export function spreadParties(list, n, before = [], { loose = false, only = false, repeat = loose ? 0 : REPEAT } = {}) {
  const taken = new Set();
  const chosen = [...before];
  const exact = (p) => `${[...frontOf(p)].sort().join('|')}#${p.mc ?? ''}`;
  const keys = new Set(before.map(exact));
  // the best of those `may` lets in, by its place in the list and what it repeats; -1: none.  One not let in once isn't
  // later either (`chosen` only grows): `out`
  const next = (may, out) => {
    let at = -1;
    let least = Infinity;
    for (let i = 0; i < list.length && i < least; i++) {        // from there on even one that repeats nothing is behind
      if (taken.has(i) || out.has(i)) continue;
      if (!may(list[i])) { out.add(i); continue; }
      const cost = i + (repeat && taken.size ? repeat * repeats(list[i], chosen) : 0);
      if (cost < least) { least = cost; at = i; }
    }
    return at;
  };
  const steps = [...(loose ? [sameLineup] : [closeLineup, sameLineup]).map((near) => (p) => !chosen.some((q) => near(p, q))),
    (p) => !keys.has(exact(p))];
  for (const may of only ? steps.slice(0, 1) : steps) {
    const out = new Set();
    for (let i = next(may, out); taken.size < n && i >= 0; i = next(may, out)) {
      taken.add(i);
      chosen.push(list[i]);
      keys.add(exact(list[i]));
    }
  }
  return list.filter((_, i) => taken.has(i));
}

/** Whether a found party clears for sure (every NP Wave at the lowest roll, every shuffle). */
export const partyClears = (p) => Boolean(p?.plan && clearsSure(p.plan));

/**
 * A team file for a found party (witchalice/files/team.py): the party, the support (its CE, when it has one), the CE
 * on the dealer, the mystic code, the quest, Auto plan's Waves, and the settings as the finder
 * used them (sim.units), so 战斗 shows the same.
 */
export function teamOf(party, { server = 'CH', quest = null, name = '', grand = false, accountBoards = false, pillarCut = null, roll = null } = {}) {
  const members = Array.from({ length: 6 }, (_, i) => party.members[i] ?? null);
  const supportAt = members.findIndex((m) => m && !m.own);
  // the place the support takes: its own, else (a party of one's own servants, judged without
  // one) the first the party leaves empty; the quest still has one picked, and without a place
  // the run left it where the game's preset had it, in a place the party needs (video19: 奥伯龙's)
  const supportPlace = supportAt >= 0 ? supportAt + 1 : members.findIndex((m) => !m) + 1 || null;
  const ces = party.ces ? members.map((m, i) => (m ? party.ces[i]?.ce ?? null : null))
    : members.map((m, i) => (i === 0 && party.ce && m?.own ? party.ce : null));
  const supCe = supportAt >= 0 ? (party.ces ? ces[supportAt] : party.supportCe ?? null) : null;
  // a Grand servant (冠位战, withGrand): its three CEs, the bond slot's effect as judged
  const grandOf = (m, normal) => {
    if (!m?.settings?.grand) return null;
    const [bond = null, reward = null] = m.settings.grandCes ?? [];
    return { normal, bond, reward, bondType: m.settings.grandBond === 'np50' ? 'np50' : 'initial' };
  };
  const supGrand = supportAt >= 0 ? grandOf(members[supportAt], supCe ?? members[supportAt].settings?.ce ?? null) : null;
  const placeCes = ces.map((c, i) => {
    const g = i === supportAt ? null : grandOf(members[i], c ?? members[i]?.settings?.ce ?? null);
    if (!g) return c;
    const { bondType, ...slots } = g;
    return { ...slots, ...(bondType === 'np50' ? { bondType } : {}) };
  });
  const slots = (g) => Object.fromEntries(Object.entries(g).filter(([, v]) => v));
  // the Atlas ids of the CEs this team has (the search's are every candidate's: 冠位战's bond CEs, too many for 战斗模拟)
  const worn = new Set([...placeCes.flatMap((c) => (c && typeof c === 'object' ? [c.normal, c.bond, c.reward] : [c])),
    ...(supGrand ? [supGrand.normal, supGrand.bond, supGrand.reward] : [supCe])].filter(Boolean));
  const usedIds = Object.fromEntries(Object.entries(party.ceIds ?? {}).filter(([n]) => worn.has(n)));
  return {
    format: 'witchalice.team', version: 1, name, server, ...(grand ? { party: 'grand' } : {}),
    support: supportAt >= 0
      ? { servant: members[supportAt].name, ...(supGrand ? { grand: slots(supGrand) } : supCe ? { ce: supCe } : {}), refresh: 3, otherwise: 'stop' }
      : { pick: 'first' },
    plan: { waves: party.plan.waves },
    run: { times: 1, apples: [] },
    servants: members.map((m) => m?.name ?? null),
    ...(party.mc ? { master: { equip: party.mc, look: 0 } } : {}),
    ...(supportPlace ? { supportPlace } : {}),
    ces: placeCes.map((c, i) => (i === supportAt ? null : c)),
    ...(quest ? { quest } : {}),
    sim: { units: members.map((m, i) => (m ? { level: m.settings.level, np: m.settings.np, fou: m.settings.fou,
      ...(Number.isInteger(m.settings.hpFou) ? { hpFou: m.settings.hpFou } : {}), skills: m.settings.skills, appends: m.settings.appends ?? [],
      // the ascension it was judged in (else 战斗模拟 starts it in 灵基3)
      ...(Number.isInteger(m.settings.limit) && m.settings.limit >= 0 ? { limit: m.settings.limit } : {}),
      ceMlb: party.ces?.[i]?.ceMlb ?? true, ...(party.ces?.[i]?.ceLevel != null ? { ceLevel: party.ces[i].ceLevel } : {}) } : null)),
    ...(Object.keys(usedIds).length ? { ceIds: usedIds } : {}),
    ...(accountBoards ? { boards: 'account' } : {}),
    // the roll it was judged at (组队's 伤害随机数): 战斗模拟 shows and judges the team at it
    ...(Number.isFinite(roll) && roll !== 0.9 ? { roll } : {}),
    ...(Number.isInteger(pillarCut) && pillarCut >= 0 && pillarCut <= 7
      ? { pillarN: pillarMinN(quest), pillarWeakenN: Math.max(pillarCut, pillarMinN(quest)), pillarCutOnly: true } : {}) },
  };
}
