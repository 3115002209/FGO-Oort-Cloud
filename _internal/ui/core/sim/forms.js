// 战斗模拟 (ui/core/sim.js): A servant's forms: the command card rows and portraits by battle limit, the live form's skills and NP.

import CONSTANTS from '../constants.json' with { type: 'json' };
import { CARD, formRow } from './rules.js';
import { rankCount, startingLimit } from './units.js';

export const TD_CARD = { Arts: 1, Buster: 2, Quick: 3 };

/** The ascension (灵基) picture each limit count shows, as the game numbers them: the 1st and 2nd ascension share one.
 *  core/constants.json's, as witchalice_app/bond.py FORM_STAGE: { 0: 1, 1: 2, 2: 2, 3: 3, 4: 4 }. */
export const STAGE_OF = CONSTANTS.stageOf;

/** Stage numbers as one label's number part: a run of two or more as "1–2", else "1, 3". */
export function stagesText(stages) {
  const list = [...new Set(stages)].filter(Number.isInteger).sort((a, b) => a - b);
  if (list.length >= 2 && list[list.length - 1] - list[0] === list.length - 1) return `${list[0]}–${list[list.length - 1]}`;
  return list.join(', ');
}

function liveTdChanges(unit) {
  return (unit?.buffs ?? []).filter((b) => /^tdTypeChange(Arts|Buster|Quick)$/.test(b.type) && b.turns !== 0 && b.count !== 0);
}

/**
 * 1-based face/art index for a battle limit. Local files are the four ascension pictures
 * first (灵基1–4: limit 0 → 1, 1–2 → 2, 3 → 3, 4 → 4, STAGE_OF), then costumes. null is the
 * base picture (灵基1). A costume limit with no row returns null.
 */
export function faceIndex(faces, limit) {
  const list = Array.isArray(faces) ? faces : [];
  if (limit == null) return 1;
  const costume = list.find((f) => f.costume && f.limit === limit);
  if (costume && Number.isInteger(costume.index) && costume.index > 0) return costume.index;
  return STAGE_OF[limit] ?? null;
}

/** The game's battle forms have three pictures (指令卡, sprite, status): limit 0, 1–2 and 3–4
 *  (Chaldea limitCountToDispLimitCount); the trim keeps them as the rows of limit 0, 1 and 3. */
const COMMAND_OF = { 0: 0, 1: 1, 2: 1, 3: 3, 4: 3 };

/** The 指令卡 row for a battle limit. null is limit 0 (灵基1–2, card 1). 灵基3 and 灵基4 share
 *  one card in the game (there is no fourth); a costume is its own row. */
export function commandRow(commands, limit) {
  const list = Array.isArray(commands) ? commands : [];
  const key = limit == null ? 0 : COMMAND_OF[limit] ?? limit;
  const hit = list.find((c) => c && c.limit === key && Number.isInteger(c.index) && c.index > 0);
  return hit || null;
}

/** A battle limit as the pictures know it: a costume a Laplace share names by its battleCharaId (403430) by its id (11). */
export function pictureLimit(svt, limit) {
  const row = formRow(svt, limit);
  return row && row.battle === limit ? row.limit : limit;
}

/** The picture of a live form (formAt's, the battle's own numbers) of `svt`: {limit, face} as formArt takes them, or null
 *  when none is known. */
export function formPicture(svt, live) {
  if (live?.limit == null) return null;
  const limit = pictureLimit(svt, live.limit);
  const face = live.face ?? faceIndex(svt?.faces, limit);
  return face == null ? null : { limit, face };
}

/** One form of a servant whose game-data faces are `faces`: {limit, face: its portrait's number, costume, name}. */
function formShown(faces, limit) {
  const face = faces.find((f) => f.limit === limit) ?? null;
  return {
    limit,
    face: faceIndex(faces, limit),
    costume: Boolean(face?.costume) || (limit != null && limit >= 11),
    name: typeof face?.name === 'string' && face.name ? face.name : null,
  };
}

/** The form a place starts the battle in, for a page that shows a party with no battle of it at hand (组队): `svt` its
 *  game data, `set` its settings.  formShown's, and `kit`: whether its skills or NP are others in some ascension or costume
 *  (U－奥尔加玛丽's from 灵基3 on), so that the form has to be said. */
export function startForm(svt, set) {
  const limit = battleLimit(svt,set);
  return { ...formShown(Array.isArray(svt?.faces) ? svt.faces : [], pictureLimit(svt, limit)),
    kit: [...(svt?.skills ?? []), ...(svt?.nps ?? [])].some((x) => (x?.limits ?? []).length > 0) };
}

/** Starting forms a servant can stand in: base (null), then each ascension and costume limit. */
export function formChoices(svt) {
  const faces = Array.isArray(svt?.faces) ? svt.faces : [];
  const limits = new Set();
  for (const item of [...(svt?.skills ?? []), ...(svt?.nps ?? [])]) {
    for (const n of item?.limits ?? []) {
      if (Number.isInteger(n) && n >= 0) limits.add(n);
    }
  }
  for (const f of faces) {
    if (Number.isInteger(f?.limit) && f.limit > 0) limits.add(f.limit);
  }
  return [null, ...[...limits].sort((a, b) => a - b)].map((limit) => formShown(faces, limit));
}

/** Team file `sim` with place `index`'s starting limit set, or cleared back to base. */
/** The ascension a place starts in when neither the team file nor the roster says: 灵基3. */
export const DEFAULT_LIMIT = 3;

/** Ascensions a servant can start in, one per picture (limits 0, 1, 3, 4: 灵基1–4), then its other
 *  forms (costumes, a limit a skill or NP is tied to); a limit sharing a picture already offered is left out. */
export function ascensionChoices(svt) {
  if (!svt) return [];
  const rows = formChoices(svt).filter((o) => o.limit != null);
  const shown = new Set();
  const out = [];
  for (const limit of [0, 1, 3, 4, ...rows.map((o) => o.limit)]) {
    const row = rows.find((o) => o.limit === limit)
      ?? { limit, face: faceIndex(svt.faces, limit), costume: false, name: null };
    const key = row.costume ? `c${limit}` : `a${STAGE_OF[limit] ?? limit}`;
    if (shown.has(key)) continue;
    shown.add(key);
    out.push(row);
  }
  return out.sort((a, b) => Number(a.costume) - Number(b.costume) || a.limit - b.limit);
}

/** Team `team`'s sim with place `index` starting in ascension `limit`; none: back to the default. */
export function withLimit(team, index, limit) {
  return withUnit(team, index, { limit: Number.isInteger(limit) && limit >= 0 ? limit : null });
}

/** Team `team`'s sim with place `index`'s own settings changed by `patch` ({level, np, skills,
 * appends ...}; a null or undefined value takes that one back to the default).  Places at the
 * end with nothing of their own are left off; undefined when nothing is left. */
export function withUnit(team, index, patch) {
  const units = team?.sim?.units ?? [];
  const next = Array.from({ length: 6 }, (_, k) => (units[k] && typeof units[k] === 'object' ? { ...units[k] } : null));
  const own = { ...(next[index] ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete own[key];
    else own[key] = value;
  }
  next[index] = Object.keys(own).length ? own : null;
  while (next.length && next[next.length - 1] == null) next.pop();
  const sim = { ...(team?.sim ?? {}) };
  if (!next.some(Boolean)) {
    delete sim.units;
    return Object.keys(sim).length ? sim : undefined;
  }
  sim.units = next;
  return sim;
}

export function unitForms(b) {
  return b.field.map((u) => (u ? {
    limit: u.limit ?? null, face: faceIndex(u.svt?.faces, u.limit),
    // the skills 1-3 it has now (its form's, ranked up) and their levels: the battle page's tooltips
    skills: [1, 2, 3].map((n) => skillOf(u, n)), skillLv: (u.skillLv ?? []).slice(),
  } : null));
}

/** The screen number of field place i (0-5): deck 1-3 show as 3, 2, 1 from the left (the plan's
 *  enemy 1-3); a big wave's back row, deck 4-6, as 6, 5, 4. */
export function screenOf(i) {
  return i < 3 ? 3 - i : 9 - i;
}

/**
 * The form a battle limit (limitCount 0-4, or a costume's id) takes in a skill's or NP's `limits`
 * (equipWithTargetCostume condNum): a display limit there (Chaldea limitCountToDispLimitCount:
 * 0→1, 1-2→2, 3-4→3: 托勒密 at limit 4 is his ascension-3 form), a costume as itself.
 */
function formOf(limit) {
  return limit == null ? null : ({ 0: 1, 1: 2, 2: 2, 3: 3, 4: 3 })[limit] ?? limit;
}

/**
 * An imported ascension count bounds the unlocked appearances. It does not
 * say which one was equipped. Keep the starting choice first and group by
 * the actual three skill slots and NP, not by artwork or character name.
 * A quest lock or an explicitly selected costume is a single fixed choice.
 */
export function battleKits(svt,maxLimit=4) {
  if (!svt) return [];
  const locked=Number.isInteger(svt.lockLimit) && svt.lockLimit>=0;
  const top=locked ? svt.lockLimit : maxLimit;
  if (!Number.isInteger(top) || top<0) return [];
  if (!locked && top>4 && !formRow(svt,top) && !svt.faces?.some(f=>f.limit===top)) return [];
  const limits=locked || top>4 ? [top] : Array.from({length:top+1},(_,k)=>k);
  const groups=new Map();
  for (const limit of limits) {
    const unit={svt,limit};
    const slots=[1,2,3].map(n=>skillOf(unit,n));
    const skillIds=slots.map((x,k)=>x?.num===k+1 ? x.id ?? null:null);
    const td=baseNp(unit)?.id ?? null;
    const key=JSON.stringify([skillIds,td]);
    if (!groups.has(key)) groups.set(key,{limit,limits:[],skillIds,skills:slots.map(s=>s?.name ?? null),td});
    const group=groups.get(key);
    group.limits.push(limit);
    if (limit===top) group.limit=top;
  }
  return [...groups.values()].sort((a,b)=>Number(b.limit===top)-Number(a.limit===top));
}

/** Only complete battle skill IDs identify a kit. Skill levels, a picture
 * alone, and ambiguous NP variants cannot establish a different form. */
export function battleLimitFromSkills(svt,maxLimit,ids) {
  if (!Array.isArray(ids) || ids.length!==3 || !ids.every(id=>Number.isSafeInteger(id) && id>0)) return null;
  const hits=battleKits(svt,maxLimit).filter(k=>k.skillIds.every((id,i)=>id===ids[i]));
  return hits.length===1 ? hits[0].limit : null;
}

export function battleLimit(svt,set) {
  if (Number.isInteger(svt?.lockLimit) && svt.lockLimit>=0) return svt.lockLimit;
  const limit=startingLimit(set);
  if (!set?.skillIds || limit==null || limit>4) return limit;
  const resolved=battleLimitFromSkills(svt,limit,set.skillIds);
  if (resolved==null || (set.td!=null && set.td!==baseNp({svt,limit:resolved})?.id)) return limit;
  return resolved;
}

/** The skill of this num for the live form: a `limits` hit, else the form with no costume limit. */
export function skillOf(unit, num) {
  const skills = (unit?.svt?.skills ?? []).filter((x) => x.num === num);
  const limit = formOf(unit?.limit);
  // the skill the team names (settings.skillIds: a Laplace share's), when this servant has it, until it
  // changes form: マシュ's 2476450 / 2550 among her many versions, which her form (800210) doesn't pick
  const named = !unit?.transformed ? unit?.set?.skillIds?.[num - 1] : null;
  // an earlier version of the slot (svt.versions: アルトリア's カリスマ B, which 理想郷の騎士 EX replaced) when it names one
  let base = named ? skills.find((x) => x.id === named) ?? (unit?.svt?.versions ?? []).find((x) => x.id === named && x.num === num) ?? null : null;
  if (!base && limit != null) base = skills.find((x) => (x.limits ?? []).includes(limit)) ?? null;
  if (!base) base = skills.find((x) => !(x.limits ?? []).length) ?? skills[0] ?? unit?.svt?.skills?.[num - 1] ?? null;
  // skillRankUp: one rank per buff on this servant, the same skill level, the rank-up skill (Mash, 紅閻魔, 祈荒).
  const rank = rankCount(unit);
  if (!base || rank <= 0) return base;
  const list = unit.svt?.rankUp?.[base.id] ?? unit.svt?.rankUp?.[String(base.id)];
  if (!list?.length) return base;
  const id = list[Math.min(rank, list.length) - 1];
  return unit.svt?.rankSkills?.[id] ?? unit.svt?.rankSkills?.[String(id)] ?? base;
}

function baseNp(unit) {
  const nps = unit?.svt?.nps ?? [];
  // the NP the team names (settings.td: a Laplace share's tdId), when this servant has it, until it
  // changes form (托勒密's skill 3: then the new form's)
  const named = unit?.set?.td != null && !unit.transformed ? nps.find((x) => x.id === unit.set.td) : null;
  if (named) return named;
  const limit = formOf(unit?.limit);
  // Ascension-3 NP (higher priority, listed first) only while that form is live.
  if (limit != null) {
    const formed = nps.find((x) => (x.limits ?? []).includes(limit));
    if (formed) return formed;
  }
  return nps.find((x) => x.num === 1 && !(x.limits ?? []).length)
    ?? nps.find((x) => x.num === 1)
    ?? nps[0]
    ?? null;
}

/**
 * The NP fired now. The latest live tdTypeChangeArts|Buster|Quick picks a variant:
 * base NP's tdChange list is Arts, Buster, Quick (Chaldea tdTypeChangeIDs), else an NP
 * whose card is that colour. With none, the NP of the live form: transformServant's
 * SetLimitCount against NP `limits` (equipWithTargetCostume), else the NP with no
 * costume limit (num 1 — a strengthening, when several share that form).
 */
export function npOfUnit(unit) {
  const nps = unit?.svt?.nps ?? [];
  const base = baseNp(unit);
  const changes = liveTdChanges(unit);
  const change = changes.length ? changes[changes.length - 1] : null;
  if (!change) return base;
  const index = TD_CARD[change.type.slice(12)];
  const ids = base?.tdChange;
  if (Array.isArray(ids) && index >= 1 && index <= ids.length) {
    const id = ids[index - 1];
    let linked = null;
    for (let i = nps.length - 1; i >= 0; i--) if (nps[i].id === id) { linked = nps[i]; break; }
    if (linked) return linked;
  }
  return nps.find((x) => Number(x.card) === index) ?? base;
}

export function npColourOf(unit) {
  return CARD[Number(npOfUnit(unit)?.card)] ?? null;
}
