// 战斗模拟 (ui/core/sim.js): Units and their buffs: a servant or enemy as the battle holds it (makeUnit), how a buff is given, stacked, capped and
// used up, the conditions it works under (cards, traits, the field, its giver on the field), and HP.

import { applyForm, BASE_HP_RATE, clamp, CLASS_NAME, GRAND_ATK, HP_FLAT, HP_RATE, npKind, signedOk, SUB_ATTR } from './rules.js';
import { battleLimit, npOfUnit, skillOf } from './forms.js';
import { measuredAttack } from './panel.js';

// ------------------------------------------------------------- units and buffs
/**
 * What a battle limit changes of the servant (ascensionAdd, trimmed as `overrides`): rarity, ATK and HP on
 * its own curve, class passives.  玛修's 圣骑士 (17, 19) is ★5 with two more passives.  null for none.
 */
function overrideOf(svt, limit) {
  return limit == null ? null : svt?.overrides?.[String(limit)] ?? null;
}

/** ATK (or HP) growth for the limit the servant stands in. */
function growthOf(svt, limit, stat) {
  return overrideOf(svt, limit)?.[stat] ?? svt?.[stat];
}

/** The class passives for the limit: a costume's list (by id, from the servant's own and its funcSkills), else its own. */
export function passivesOf(svt, limit) {
  const ids = overrideOf(svt, limit)?.passives;
  if (!Array.isArray(ids)) return svt?.passives ?? [];
  return ids.map((id) => (svt?.passives ?? []).find((p) => p?.id === id) ?? svt?.funcSkills?.[String(id)] ?? null).filter(Boolean);
}

/**
 * A CE's ATK or HP: at its level by the CE's growth when the team names one (a Laplace share's equip1.lv,
 * as Chaldea takes it: a level-15 CE adds its level-15 ATK), else at its highest level when limit broken
 * and at level 1 when not.
 */
function ceStat(ce, set, stat) {
  if (!ce) return 0;
  const growth = ce[stat + 'Growth'];
  if (Number.isInteger(set?.ceLevel) && Array.isArray(growth) && growth.length) {
    return growth[clamp(set.ceLevel, 1, growth.length) - 1] ?? 0;
  }
  return (set?.ceMlb ? ce[stat + 'Max'] : ce[stat + 'Base']) ?? 0;
}

/** ATK from growth, fou, the CE and a Grand servant's bonus. */
export function attackOf(svt, set, ce, grandCes = [], limit = startingLimit(set)) {
  const growth = growthOf(svt, limit, 'atkGrowth');
  const level = clamp(set?.level ?? svt?.lvMax ?? 90, 1, growth?.length || 120);
  return (growth?.[level - 1] ?? 0) + (set?.fou ?? 1000) + ceStat(ce, set, 'atk')
    + (set?.grand ? GRAND_ATK : 0) + (grandCes ?? []).reduce((n, c) => n + ceStat(c, { ceLevel: c.level, ceMlb: true }, 'atk'), 0);
}

/**
 * Max HP from the servant's data, as the game adds it up: HP growth at the level, HP Fou (1000 by
 * default, as ATK), the CE's (at its level, ceStat), a Grand servant's 1000 and its bond and reward
 * CEs'.  Null when the data has no HP growth (a trim from before it was kept).
 */
function hpOf(svt, set, ce, grandCes = [], limit = startingLimit(set)) {
  const growth = growthOf(svt, limit, 'hpGrowth');
  if (!Array.isArray(growth) || !growth.length) return null;
  const level = clamp(set?.level ?? svt?.lvMax ?? 90, 1, growth.length);
  return (growth[level - 1] ?? 0) + (set?.hpFou ?? 1000) + ceStat(ce, set, 'hp')
    + (set?.grand ? GRAND_ATK : 0) + (grandCes ?? []).reduce((n, c) => n + ceStat(c, { ceLevel: c.level, ceMlb: true }, 'hp'), 0);
}

/** A servant already loaded for this battle, by Atlas id. */
export function findServant(data, id) {
  if (!data || typeof id !== 'number') return null;
  for (const svt of Object.values(data.servants ?? {})) if (svt && svt.id === id) return svt;
  // the servants a team member turns into (sim.team's forms: ハイド, 600710)
  return data.forms?.[String(id)] ?? data.roster?.[id] ?? data.roster?.[String(id)] ?? null;
}

export function makeUnit(place, name, svt, set, ce, grandCes = [], { event = 0, rules = null, support = false, team = null, data = null } = {}) {
  // Explicit battle skills may belong to an earlier unlocked appearance.
  // Its traits, passives and stats must change along with the skill names.
  const limit = battleLimit(svt, set);
  if (limit !== startingLimit(set)) set = { ...set, limit };
  // a Grand servant (set.grand: the team's Grand place) has 1000 more ATK, and on a quest that uses
  // the Grand board its second and third CEs (bond and reward, limit broken) count too (Chaldea)
  // A panel already includes the servant, Fou, Grand bonus and all CEs.
  // Only the starting support may use it. A transformation uses attackOf.
  const measured = support && set?.panelAtk ? measuredAttack(team,data,place,name,svt,set) : null;
  const atk = measured ?? attackOf(svt, set, ce, grandCes);
  const unit = {
    place, name, svt, set, ce, grandCes, atk, npLevel: clamp(set.np ?? 1, 1, 5),
    skillLv: (set.skills ?? [10, 10, 10]).map((x) => clamp(x ?? 10, 1, 10)),
    traits: new Set(svt.traits ?? []), gauge: 0, buffs: [], cd: [0, 0, 0], entered: false,
    ally: true,
    rarity: overrideOf(svt, startingLimit(set))?.rarity ?? svt.rarity ?? null,     // TargetRarityList
    questEvent: event || 0,                 // the quest's event: traitAdd for it counts (applyForm)
    traitRules: rules,                      // data.rules.traits: the traits a servant has beside its own
    isSupport: Boolean(support),
    // Command deck (Atlas cards: "1" Arts, "2" Buster, "3" Quick). baseDeck is the
    // servant's own; deck is that list, or every card rewritten while changeCommandCardType holds.
    baseDeck: (svt.cards ?? []).map((c) => String(c)),
    deck: (svt.cards ?? []).map((c) => String(c)),
    // Battle ascension / costume. null is the form whose NP has no costume limit
    // (梅柳齐娜 and 托勒密 ascension 1–2). A starting choice (settings.limit) or
    // transformServant's SetLimitCount replaces it; the face follows that limit.
    limit: startingLimit(set),
    attribute: svt.attribute ?? null,
    // optional, for target types that compare HP (ptOneHpLowest*) and HP-ratio NPs. Unset means a full bar.
    // baseHp is the unbuffed max; max-HP buffs are added on top and do not rewrite this.
    ...((typeof set.maxHp === 'number' || typeof set.hp === 'number') ? {
      baseHp: typeof set.maxHp === 'number' ? set.maxHp : set.hp,
      hp: typeof set.hp === 'number' ? set.hp : set.maxHp,
      maxHp: typeof set.maxHp === 'number' ? set.maxHp : set.hp,
    } : hpOf(svt, set, ce, grandCes) != null ? {
      // from the data: a full bar at the start (no enemy turn is run, so only the team's own
      // effects change it: HP costs, demerits, heals, max HP up)
      baseHp: hpOf(svt, set, ce, grandCes), hp: hpOf(svt, set, ce, grandCes), maxHp: hpOf(svt, set, ce, grandCes),
    } : {}),
    // damage taken since the last reflection (Bazett). A test or a later hit can set it; attacks do not damage allies.
    accumulation: typeof set.accumulation === 'number' ? set.accumulation : 0,
    points: {},
    received: [],
  };
  applyForm(unit);
  // a skill that starts the battle charging (start: script.battleStartRemainingTurn, 雨之魔女梣's skill 3, 5 turns):
  // its cooldown at its level, as Chaldea's chargeTurn when the servant is made
  unit.cd = unit.cd.map((c, i) => {
    const start = skillOf(unit, i + 1)?.start;
    return Math.max(c, start?.[unit.skillLv[i] - 1] ?? start?.[0] ?? 0);
  });
  return unit;
}

/** A chosen starting battle limit, or null (ascension 1–2, the form with no costume limit). */
export function startingLimit(set) {
  const n = set?.limit;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * A player servant's NP gauge changed by `delta` (%), as Chaldea's changeNP: held between 0 and its NP
 * level's cap (NP1 100%, NP2-4 200%, NP5 300%: getNPCap), and a gain that leaves it at 99% or more made
 * at least 100% (npPityThreshold 9900: skills, regen, attacks and defence alike, hit by hit; never a
 * loss, and only up to 100%: 199% stays).
 */
export const NP_PITY = 99;
export function npCapOf(unit) {
  const lv = unit?.npLevel ?? 5;
  return lv <= 1 ? 100 : lv < 5 ? 200 : 300;
}
export function gainGauge(unit, delta) {
  if (!unit || unit.gauge == null || !delta) return;
  unit.gauge = clamp(unit.gauge + delta, 0, npCapOf(unit));
  if (delta > 0 && unit.gauge >= NP_PITY - 1e-9 && unit.gauge < 100) unit.gauge = Math.min(100, npCapOf(unit));
}

/** The skills a unit's triggers may cast: its servant's funcSkills and its CE's (ids are Atlas's, so they don't clash). */
export function funcTable(unit) {
  if (!unit) return {};
  // kept on the unit (a buff names its caster's table when it is added); castBoards sets it again
  if (!unit.funcs) {
    unit.funcs = { ...(unit.svt?.funcSkills ?? {}), ...(unit.ce?.funcSkills ?? {}),
      ...Object.assign({}, ...(unit.grandCes ?? []).map((c) => c.funcSkills ?? {})), ...(unit.boardSkills ?? {}) };
  }
  return unit.funcs;
}

/**
 * The class board skill of `board` with `lit` squares (a Set, or null: all of them): each skill
 * its squares give once, at the level their upSkillLv add up to (Chaldea ClassBoard.toSkill).
 */
export function boardSkill(board, lit) {
  const lv = new Map();
  const skills = new Map();
  for (const sq of board?.squares ?? []) {
    if (lit && !lit.has(sq.id)) continue;
    const id = sq.skill?.id;
    if (id == null) continue;
    skills.set(id, sq.skill);
    lv.set(id, (lv.get(id) ?? 0) + (sq.lv ?? 0));
  }
  return [...skills.entries()].filter(([id]) => lv.get(id) > 0).map(([id, skill]) => ({ skill, level: lv.get(id) }));
}

/**
 * A servant's event and bond bonuses (extraPassive, the trim's `extras`) that count: the bond
 * level reached (`set.bond`; a bonus that asks one isn't counted without it), and, for one that
 * names no quests, as Chaldea counts it (shouldActiveSvtEventSkill): one of an event only on that
 * event's quest (`event`, the quest's), whatever the date; one of none only when it lasts (90 days
 * or more and never closing: 妖精眼).  A campaign's (威力アップ【全世界1億DL突破記念】, 巡霊の祝祭)
 * is the one servant a player picked for it, so none counts.  One that names its
 * event's quests (qtvals) counts on those whatever the date: the quest is the event's, so an
 * ended event (往期), one not started (即将), or one the data dates later on this server (Atlas's
 * CN rows put events CN hasn't had at 2037) is judged as while it runs.  Of those sharing a slot
 * (num) on the same quests, the highest priority (the best rank reached).
 */
export function extrasOf(svt, set, event = 0) {
  const best = new Map();
  for (const s of svt?.extras ?? []) {
    const w = s.when ?? {};
    const gated = (s.functions ?? []).some((f) => f.qtvals?.length);
    if (!gated && (w.event ? w.event !== event : !lasting(w))) continue;
    if (w.bond && !((set?.bond ?? 0) >= w.bond)) continue;
    const key = `${w.num}|${JSON.stringify(s.functions?.[0]?.qtvals ?? [])}`;
    const cur = best.get(key);
    if (!cur || (w.priority ?? 0) > (cur.when?.priority ?? 0)) best.set(key, s);
  }
  return [...best.values()];
}

// Chaldea's kNeverClosedTimestamp: a passive ending on or after it never closes
const NEVER_CLOSED = 1800000000;
const lasting = (w) => (w.to ?? 0) >= NEVER_CLOSED && (w.to ?? 0) - (w.from ?? 0) >= 90 * 86400;

/** Whether a bonus works on a quest with these field traits: every function that names quests names one of them. */
export function bonusOn(s, fields) {
  const gated = (s.functions ?? []).filter((f) => f.qtvals?.length);
  return gated.length > 0 && gated.every((f) => f.qtvals.some((x) => fields.has(x)));
}

const numOr = (value, fallback = null) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

/**
 * Permille added after each of the owner's cards and NPs.
 * DataVals ProgressSelfTurn is that step. On the buff script the field is only
 * 0 or 1 (shared templates; Chaldea never reads it), so those two are not a step.
 */
function actionStep(f, val) {
  const fromVal = numOr(val.ProgressSelfTurn);
  if (fromVal != null) return fromVal;
  const flag = numOr(f.buff?.progress);
  if (flag != null && Math.abs(flag) > 1) return flag;
  return 0;
}

/** Raise a buff's value by `amount` permille, capped at ParamMax the way Chaldea clamps ParamAdd. */
export function growBuff(buff, amount) {
  if (!amount) return;
  let next = buff.value + amount;
  if (buff.paramMax != null) next = Math.min(next, buff.paramMax);
  buff.value = Math.max(0, next);
}

export function addBuff(holder, f, val, source, caster = null, origin = null, passive = false) {
  if (!f.buff) return;
  const delay = f.buff.type === 'delayFunction';
  // (fields set one by one in this order, not spread from conditional objects: a buff is made many times a run)
  const o = {
    type: f.buff.type, self: f.buff.self ?? [], op: f.buff.op ?? [], vals: f.buff.vals ?? [], value: val.Value ?? 0,
    and: f.buff.and ? true : f.buff.or ? 'or' : false, rateOf: f.buff.rateOf ?? null,
  };
  // AddIndividualty / AddIndividualtyList (Atlas spelling): traits on the buff (终章 空想別離 10018–10024).
  {
    const extra = [];
    if (typeof val.AddIndividualty === 'number') extra.push(val.AddIndividualty);
    if (Array.isArray(val.AddIndividualtyList)) {
      for (const id of val.AddIndividualtyList) if (typeof id === 'number') extra.push(id);
    }
    if (extra.length) o.vals = [...new Set([...(o.vals ?? []), ...extra])];
  }
  // ApplyHighestValueInFieldGroup: of the buffs in one group on the field, the highest counts (fieldBest)
  if (val.ApplyHighestValueInFieldGroup != null) o.group = val.ApplyHighestValueInFieldGroup;
  o.value2 = val.Value2 ?? 0;
  // IntervalTurn: once it has cast its skill, it rests that many of its holder's turn ends (Chaldea intervalTurn:
  // the Grand boards' 道具作成, once a turn however many skills)
  if (val.IntervalTurn > 0) o.interval = val.IntervalTurn;
  // FunctionTriggerActorTargetFlag: who may fire this trigger (Chaldea FuncTriggerActorTargetFlag:
  // ソロモン's 指輪 PostAfter is PartyOtherAll = 8, not Self)
  if (val.FunctionTriggerActorTargetFlag != null) o.actorFlag = val.FunctionTriggerActorTargetFlag;
  // delayFunction counts half-turns (player end + the gap before the next player turn): Turn 1
  // comes due at the end of the turn it was used, so the payload is active on the next turn.
  o.turns = delay ? -1 : (val.Turn ?? -1);
  o.logicTurn = delay ? (val.Turn ?? 0) * 2 : undefined;
  o.count = val.Count ?? -1;
  o.source = source;
  if (f.buff.type === 'substituteInstantDeath') {
    o.substituteSkill = val.SubstituteSkillId ?? null; o.substituteLv = val.SubstituteSkillLv ?? 1;
    o.substituteRate = val.SubstituteRate ?? null; o.substituteResist = val.SubstituteResist ?? 0;
    o.resistSkill = val.ResistSkillId ?? null; o.resistLv = val.ResistSkillLv ?? 1;
  }
  o.paramAdd = numOr(val.ParamAdd, 0);
  o.paramMax = numOr(val.ParamMax);
  // its value grown by traits counted as it is used (ParamAddValue: ネモ／ノア, キングプロテア, カーマ)
  if (typeof val.ParamAddValue === 'number') o.grow = {
    value: val.ParamAddValue, maxCount: val.ParamAddMaxCount ?? null, maxValue: val.ParamAddMaxValue ?? null,
    self: val.ParamAddSelfIndividuality ?? null, op: val.ParamAddOpIndividuality ?? null, field: val.ParamAddFieldIndividuality ?? null,
    selfAnd: val.ParamAddSelfIndividualityAndCheck ?? null, opAnd: val.ParamAddOpIndividualityAndCheck ?? null,
    fieldAnd: val.ParamAddFieldIndividualityAndCheck ?? null,
  };
  // its value by its holder's HP (RatioHPHigh at full, RatioHPLow at the range's bottom: クー・フーリン)
  if (val.RatioHPHigh != null || val.RatioHPLow != null) o.ratioHp = {
    high: val.RatioHPHigh ?? 0, low: val.RatioHPLow ?? 0, top: val.RatioHPRangeHigh ?? 1000, bottom: val.RatioHPRangeLow ?? 0,
  };
  o.step = actionStep(f, val);
  o.relation = f.buff.relation ?? null;     // overwriteClassRelation's class-affinity table
  o.id = typeof f.buff.id === 'number' ? f.buff.id : null;
  // its icon and name, for the battle page's buff row
  if (f.buff.icon) o.icon = f.buff.icon;
  if (f.buff.name) o.label = f.buff.name;
  o.convert = f.buff.convert ?? null;       // buffConvert: {type, from, buffs}
  o.pointId = typeof val.BattlePointId === 'number' ? val.BattlePointId : null;
  o.className = f.buff.className ?? null;   // overwriteBattleclass, when it copies a named class
  o.targetFuncs = Array.isArray(val.TargetFunctionIndividuality) ? val.TargetFunctionIndividuality.slice() : null;
  o.targetBuffs = Array.isArray(val.TargetBuffIndividuality) ? val.TargetBuffIndividuality.slice() : null;
  o.perSkill = Array.isArray(val.ShortenMaxCountEachSkill) ? val.ShortenMaxCountEachSkill.slice() : null;
  // its chance to act each time it is used (UseRate), and, on an overwriteBuffUseRate, the buffs it
  // names (ApplyBuffIndividuality: any of the lists, each all of its traits)
  if (typeof val.UseRate === 'number') o.useRate = val.UseRate;
  if (Array.isArray(val.ApplyBuffIndividuality)) o.applyTo = val.ApplyBuffIndividuality;
  // a trigger's skill is in the caster's data (奥伯龙's end-of-turn skill on an ally), or its CE's
  o.from = caster ? funcTable(caster) : null;
  // Atlas maxRate, permille. Missing on older trims: that buff adds no ceiling of its own.
  if (typeof f.buff.maxRate === 'number') o.maxRate = f.buff.maxRate;
  if (typeof f.buff.lower === 'number') o.lower = f.buff.lower;
  // UnSubState: no removal but a forced one takes it off (Chaldea BuffData.irremovable)
  if (f.buff.irremovable || val?.UnSubState === 1) o.irremovable = true;
  if (Array.isArray(f.buff.notPierce)) o.notPierce = f.buff.notPierce;
  // the condition it acts under (its holder's traits, HP): usable() reads it
  if (f.buff.cond) o.cond = withOthers(f.buff.cond, val);
  // OnField: it acts only while the servant who gave it is on the field (its team place)
  if (val.OnField === 1 && caster?.ally && caster.place != null) o.giverPlace = caster.place;
  if (typeof val.DefenceDamageHigher === 'number') o.higher = val.DefenceDamageHigher;
  // subFieldIndividuality names the traits it takes off the field
  if (Array.isArray(val.TargetList)) o.list = val.TargetList.slice();
  if (origin) o.origin = origin;
  // from a passive skill (Chaldea's passive list): a subState doesn't take it off
  if (passive) o.passive = true;
  holder.buffs.push(o);
}

/**
 * The success bar a chance is held to: Laplace's probability threshold (default 1000; with tailored
 * execution off), not rolled.  A share can set it lower for an action (81274: 200), so the step or
 * turn being played carries it as `bar` (Chaldea BattleData.canActivate: rate > 0 and bar <= rate).
 */
export function lands(rate) {
  return rate > 0 && rate >= (LIVE?.bar ?? 1000);
}

/**
 * A function's Rate against the bar. A missing Rate is 1000, so it lands.
 * addState is the exception: a negative Rate lands only when the previous function did, and
 * then the absolute value is the bar (a buff that follows a hit).
 */
export function rateLands(val) {
  const rate = val?.Rate;
  return lands(typeof rate === 'number' ? rate : 1000);
}

/**
 * Whether an addState goes on: a negative Rate only after the function before it worked; `rate`
 * false leaves its chance to buffLands, which adds the caster's success-rate ups (upGrantstate) and
 * takes the target's resistance first (Chaldea AddState.shouldAddState).
 */
export function addStateLands(val, prior, { rate: check = true } = {}) {
  let rate = typeof val?.Rate === 'number' ? val.Rate : 1000;
  if (rate < 0) {
    if (!prior) return false;
    rate = -rate;
  }
  return !check || lands(rate);
}

/** Laplace capBuffValue: the action's base, then the buffs' own maxRate as the ceiling. */
function capBuffValue(spec, totalVal, maxRate, minRate) {
  let adjust = spec.baseParam + totalVal;
  if (spec.limit === 'normal' || spec.limit === 'lower') {
    const lower = minRate ?? 0;
    if (adjust < lower) adjust = lower;
  }
  adjust -= spec.baseValue;
  if ((spec.limit === 'normal' || spec.limit === 'upper') && maxRate != null && maxRate < adjust) adjust = maxRate;
  return adjust;
}

/** subState: drop buffs that carry any of `traits` (Chaldea partial match on buff.vals). */
/**
 * Take off `holder`'s buffs whose traits meet `traits` (signed, any of them; none named: every
 * buff), as Chaldea SubState: a passive's buffs (class, append, CE, board: its passive list) stay,
 * and an irremovable one unless `force` (ForceSubState: 弓兵の試練's 弾幕交錯 clears the enemies).
 */
export function removeBuffs(holder, traits, { force = false } = {}) {
  if (!holder?.buffs) return [];
  const removed = [];
  holder.buffs = holder.buffs.filter((b) => {
    const hit = !b.passive && (force || !b.irremovable) && signedOk(traits, new Set(b.vals ?? []));
    if (hit) removed.push(b);
    return !hit;
  });
  return removed;
}

/** The sum of `holder`'s buffs of `types` that apply (card and opponent traits), marking those used. */
/**
 * A buff's chance to act each time it is used (UseRate, permille), after an overwriteBuffUseRate of
 * its holder that names it (the グランドエクストラⅡ board: 〔対極共生〕's conversions at 100%);
 * null: it always acts (Laplace BuffData.probabilityCheck / applyChangeBuffUseRate).
 */
export function useRateOf(holder, b) {
  if (b?.useRate == null) return null;
  for (const o of holder?.buffs ?? []) {
    if (o === b || o.type !== 'overwriteBuffUseRate' || o.turns === 0 || o.count === 0) continue;
    const vals = b.vals ?? [];
    if ((o.applyTo ?? []).some((l) => (Array.isArray(l) ? l : [l]).every((id) => vals.includes(id)))) return o.value;
  }
  return b.useRate;
}
/** Laplace's default bar (1000, not rolled): a buff with a chance acts only at 100%. */
/** A buff's own conditions (its `cond`, its giver on the field), without its chance. */
export function condOk(holder, b) {
  if (b?.cond && !condHolds(holder, b.cond)) return false;
  return !(b?.giverPlace != null && !giverOnField(b.giverPlace));
}

export function usable(holder, b) {
  if (b?.cond && !condHolds(holder, b.cond)) return false;
  if (b?.giverPlace != null && !giverOnField(b.giverPlace)) return false;
  const rate = useRateOf(holder, b);
  return rate == null || lands(rate);
}

/**
 * Whom a buff condition's `target` reads (Chaldea BuffConditionTargetType): 1 ptAll, 2 enemyAll, 3 fieldAll,
 * 4 ptFull, 5 enemyFull, 6 ptOtherAll, 7 ptOtherFull, 8 fieldOtherAll; the holder's side is its own.  Null
 * (the holder's own traits) outside a battle or for one not modelled (9, a position relative to the giver).
 */
function condTargets(holder, target) {
  if (!LIVE || !(target >= 1 && target <= 8)) return null;
  const standing = (u) => u && !u.dead && !(typeof u.hp === 'number' && u.hp <= 0);
  const allies = (full) => (full ? (LIVE.field ?? []) : LIVE.front()).filter(standing);
  const foes = (full) => [...LIVE.alive(), ...(full ? LIVE.reserve ?? [] : [])];
  const mine = !(LIVE.enemies ?? []).includes(holder) && !(LIVE.reserve ?? []).includes(holder);
  const pt = (full) => (mine ? allies(full) : foes(full));
  const op = (full) => (mine ? foes(full) : allies(full));
  const list = { 1: pt(false), 2: op(false), 3: [...pt(false), ...op(false)], 4: pt(true), 5: op(true),
    6: pt(false), 7: pt(true), 8: [...pt(false), ...op(false)] }[target];
  return target >= 6 ? list.filter((u) => u !== holder) : list;
}

/** Whether `n` meets range text as Atlas writes it ("<750", ">=500", or a list of them, all to hold). */
export function inRangeText(n, ranges) {
  for (const text of Array.isArray(ranges) ? ranges : [ranges]) {
    const m = /^\s*(<=|>=|<|>|==|=)?\s*(-?\d+)\s*$/.exec(String(text));
    if (!m) continue;
    const v = Number(m[2]);
    const op = m[1] ?? '==';
    if (!({ '<': n < v, '<=': n <= v, '>': n > v, '>=': n >= v, '==': n === v, '=': n === v })[op]) return false;
  }
  return true;
}

/** Whether the servant in team place `place` stands on the live battle's front line, alive (OnField). */
function giverOnField(place) {
  if (!LIVE) return true;
  const g = (LIVE.units ?? []).find((u) => u?.place === place);
  return Boolean(g) && LIVE.front().includes(g) && !g.dead && !(typeof g.hp === 'number' && g.hp <= 0);
}

// the battle whose field the buffs' own conditions read (set as each of its steps starts: one battle
// plays at a time)
let LIVE = null;
/** The battle whose turn is being played (each Battle method that acts sets it). */
export function setLive(b) { LIVE = b; }

/**
 * Whether a buff's own condition holds for its holder (Chaldea BuffData._checkActState): its traits
 * with its buffs' and the field's (`one` signed: 3086 a guts block, `or` any, `and` all), and its HP
 * permille (`hpHigher` / `hpLower`; a holder with no HP to read passes).
 */
/** A buff's condition as it is given: `others` (script.TargetIndiv) holds only with svals OnFieldCount -1. */
function withOthers(cond, val) {
  if (cond.others == null || val?.OnFieldCount === -1) return cond;
  const { others, ...rest } = cond;
  return Object.keys(rest).length ? rest : null;
}

/** A trait count condition (cond.count {ids, above, below}) against the holder's trait list, copies kept. */
function countHolds(list, { ids = [], above = 0, below = 0 }) {
  const inRange = (n) => {
    if (above < 1) return below >= 1 && n <= below;
    if (below < 1) return n >= above;
    return n >= above && n <= below;
  };
  const any = (group) => !group.length || group.some((id) => inRange(list.filter((x) => x === id).length));
  return any(ids.filter((id) => id > 0)) && any(ids.filter((id) => id < 0));
}

/**
 * cond.buffValue (script condBuffValue, Chaldea BuffData._checkActState): any one entry whose sum holds.  Its sum:
 * the values of every buff of its type carrying its traits (partial match, or all with `and`) on the servants its
 * target names (none: the holder; pt*: the holder's side on the field, *Full with the reserve, *Other without the
 * holder), each buff counted whether it acts or not (validBuffs).  An entry naming a side we don't keep is passed over.
 */
function buffValueHolds(holder, rows) {
  const side = (target) => {
    if (target === 'none' || !LIVE) return target === 'none' ? [holder] : null;
    const alive = (u) => u && !u.dead && !(typeof u.hp === 'number' && u.hp <= 0);
    const front = LIVE.front().filter(alive);
    const full = (LIVE.units ?? []).filter(alive);
    return ({ ptAll: front, ptFull: full, ptOtherAll: front.filter((u) => u !== holder),
      ptOtherFull: full.filter((u) => u !== holder) })[target] ?? null;
  };
  for (const row of rows) {
    const who = side(row.target);
    if (!who) continue;
    let sum = 0;
    for (const u of who) {
      for (const b of u.buffs ?? []) {
        if (b.turns === 0 || b.count === 0) continue;
        if (row.type && b.type !== row.type) continue;
        if (row.ids?.length && !signedOk(row.ids, new Set(b.vals ?? []), row.and ? true : 'or')) continue;
        sum += Number(b.value) || 0;
      }
    }
    if (inRangeText(sum, row.value)) return true;
  }
  return false;
}

// the holder's traits and the field's together, as signedOk reads them (size, has), without copying either
function withField(own) {
  const field = LIVE?.fieldTraits();
  if (!field?.size) return own;
  if (!own.size) return field;
  return { size: own.size + field.size, has: (x) => own.has(x) || field.has(x) };
}

function condHolds(holder, c, own = null) {
  // OnFieldCount -1: no other ally on the field may have this trait (陳宮's NP seal while one he could
  // sacrifice stands with him: none without cantBeSacrificed)
  if (c.others != null && LIVE) {
    const mates = LIVE.front().filter((u) => u && u !== holder && !u.dead && !(typeof u.hp === 'number' && u.hp <= 0));
    if (mates.some((u) => signedOk([c.others], allTraits(u)))) return false;
  }
  if (c.hpHigher != null || c.hpLower != null) {
    const max = liveMax(holder);
    if (typeof holder?.hp === 'number' && max > 0) {
      const ratio = Math.trunc((holder.hp / max) * 1000);
      if (c.hpHigher != null && ratio < c.hpHigher) return false;
      if (c.hpLower != null && ratio > c.hpLower) return false;
    }
  }
  // how many times the holder carries a trait, one for each buff giving it (Chaldea
  // isPartialMatchArrayCount: any of the ids in range, the unsigned and the signed ones each)
  if (c.count && !countHolds(traitList(holder), c.count)) return false;
  if (c.buffValue && !buffValueHolds(holder, c.buffValue)) return false;
  if (c.one == null && !c.or && !c.and) return true;
  // `target` (individualityCondTargetType): another's traits are read, not the holder's (Chaldea
  // getBuffConditionTargets): `or` on all theirs together, `and` / `one` on any one of them
  const others = c.target ? condTargets(holder, c.target) : null;
  if (others) {
    // a condition read inside another's reads each one's traits without its conditional buffs (no loop: two
    // 尼莫／诺亚 whose 〔動物がいる間〕 each read the other's)
    const nested = READING;
    READING = true;
    let sets;
    try {
      sets = others.map((u) => (u === holder && own ? own : nested ? liveTraits(u) : allTraits(u)));
    } finally {
      READING = nested;
    }
    if (c.one != null && !sets.some((t) => signedOk([c.one], t))) return false;
    if (c.or && !signedOk(c.or, new Set(sets.flatMap((t) => [...t])))) return false;
    if (c.and && !sets.some((t) => signedOk(c.and, t, true))) return false;
    return true;
  }
  // `own`: the holder's traits as traitsNow has them so far (a conditional buff's own traits not yet in)
  const traits = withField(own ?? allTraits(holder));
  if (c.one != null && !signedOk([c.one], traits)) return false;
  if (c.or && !signedOk(c.or, traits)) return false;
  if (c.and && !signedOk(c.and, traits, true)) return false;
  return true;
}

/** Whether the holder has a buff of `types` that holds (one with no value, as pierceDefence's). */
export function anyBuff(holder, types, { self = null, op = null, used = null } = {}) {
  const b = (holder?.buffs ?? []).find((x) => types.includes(x.type) && x.turns !== 0 && x.count !== 0
    && (!x.self.length || signedOk(x.self, self, x.and)) && (!x.op.length || signedOk(x.op, op, x.and)) && usable(holder, x));
  if (b && used && b.count > 0) used.add(b);
  return Boolean(b);
}

function growthBonus(g, count) {
  if (g.maxCount != null) count = Math.min(count, g.maxCount);
  const bonus = count * g.value;
  return g.maxValue == null ? bonus : Math.min(bonus, g.maxValue);
}

// Grand Extra II, 对立共生 (5077000). These two effects explicitly count
// removable debuffs, independently on the enemy and on the attacker.
// A trait set collapses repeated states and includes permanent field effects.
// Leave every other ParamAdd rule on its normal trait matching path.
export function boardDebuffValue(holder, b, opponent) {
  const g = b.grow;
  const ids = b.id === 30156 ? g?.op : b.id === 30157 ? g?.self : null;
  if (ids?.length !== 1 || ids[0] !== 3005) return null;
  const target = b.id === 30156 ? opponent : holder;
  let count = 0;
  for (const state of target?.buffs ?? []) {
    if (state.count === 0 || state.turns === 0 || state.passive || state.irremovable) continue;
    if (state.vals?.includes(3005) && condOk(target, state)) count++;
  }
  return b.value + growthBonus(g, count);
}

/**
 * A buff's value as it is used (Chaldea BuffData.getValue): its Value, plus ParamAddValue for each
 * trait counted (on its holder, the opponent's traits `op`, the field; each AndCheck list met counts
 * one), capped by ParamAddMaxCount and ParamAddMaxValue; plus the HP part (RatioHP*).
 */
function valueOf(holder, b, op = null, opponent = null) {
  let v = b.value;
  const g = b.grow;
  if (g) {
    const board = boardDebuffValue(holder, b, opponent);
    if (board != null) return board;
    const opSet = typeof op === 'function' ? op() : op;
    const field = LIVE?.fieldTraits() ?? new Set();
    // the holder's traits with each acting buff's own, a copy per buff (Chaldea getValue: getTraits(addTraits:
    // getBuffTraits()), counted by getMatchedTotalCount): 哈贝特洛特's 南海の大決戦, +10% NP for each of her
    // buffs of a kind (3041 / 3043), up to five (share 108795)
    const list = [...traitList(holder), ...(holder?.buffs ?? []).filter((x) => x !== b && x.vals?.length && condOk(holder, x)).flatMap((x) => x.vals)];
    let n = 0;
    if (g.self) n += list.filter((id) => g.self.includes(id)).length;
    if (g.op && opSet) n += g.op.filter((id) => opSet.has(id)).length;
    if (g.field) n += g.field.filter((id) => field.has(id)).length;
    const lists = (x) => (Array.isArray(x) ? x.filter(Array.isArray) : []);
    const mine = new Set(list);
    n += lists(g.selfAnd).filter((l) => signedOk(l, mine, true)).length;
    if (opSet) n += lists(g.opAnd).filter((l) => signedOk(l, opSet, true)).length;
    n += lists(g.fieldAnd).filter((l) => signedOk(l, field, true)).length;
    v += growthBonus(g, n);
  }
  const r = b.ratioHp;
  const max = r ? liveMax(holder) : null;
  if (r && typeof holder?.hp === 'number' && max > 0) {
    const ratio = Math.trunc((holder.hp / max) * 1000);
    const base = ratio > r.top ? 0 : r.high;
    const part = r.top > r.bottom ? (r.top - clamp(ratio, r.bottom, r.top)) / (r.top - r.bottom) : 0;
    v += base + Math.trunc((r.low - r.high) * part);
  }
  return v;
}

/**
 * The holder's buffs and the field buffs that reach its side (Chaldea getAllBuffs: getFieldBuffs by
 * FieldBuffApplyTarget, 1 the party, 2 the enemies, 3 both; none set: neither).  The Grand Caster
 * board's chain triggers lower the enemies' card resistance this way.  An OnField one acts while its
 * giver stands on the field.
 */
function buffsOf(holder) {
  const own = holder?.buffs ?? [];
  const field = LIVE?.fieldBuffs;
  if (!field?.length || !holder) return own;
  const side = (LIVE.units ?? []).includes(holder) ? 1 : 2;
  const reach = field.filter((b) => (b.side & side) && b.count !== 0 && !(b.turns === 0 && !b.expire)
    && (b.giverPlace == null || giverOnField(b.giverPlace)));
  return reach.length ? [...own, ...reach] : own;
}

export function sumBuffs(holder, types, { self = null, op = null, opponent = null, used = null } = {}) {
  let total = 0;
  let rated = null;                   // whether a buffRate is held, looked at once a buff counts
  for (const b of buffsOf(holder)) {
    if (!types.includes(b.type)) continue;
    // its uses spent by an earlier action this turn (薔薇の眠り's DEF down, once: share 108795's NP took it, the
    // card after doesn't get it; Chaldea checkUsedBuff drops it after the action): gone, though still listed
    if (b.count === 0) continue;
    if ((b.useRate != null || b.cond || b.giverPlace != null) && !usable(holder, b)) continue;
    if (b.self.length && !signedOk(b.self, self, b.and)) continue;
    if (b.op.length && !signedOk(b.op, op, b.and)) continue;
    if (rated == null) rated = holder.buffs.some((x) => x.type === 'buffRate');
    const v = b.grow || b.ratioHp ? valueOf(holder, b, op, opponent) : b.value;
    total += rated ? v * rateOf(holder, b) : v;
    if (used && b.count > 0) used.add(b);
  }
  return total;
}

/**
 * One buff action's modifier (1000 = +100%), summed like sumBuffs and then capped at the highest
 * maxRate of the buffs that counted. No recorded maxRate means no ceiling (older trims).
 * extendLowerLimit (`lower`) pulls the floor down; Laplace stores it as a negative minRate.
 */
// each spec's buff types as sets, made once
const SPEC_SETS = new WeakMap();
function specSets(spec) {
  let x = SPEC_SETS.get(spec);
  if (!x) { x = { plus: new Set(spec.plus), minus: new Set(spec.minus) }; SPEC_SETS.set(spec, x); }
  return x;
}

/**
 * The action's capped total, in the buff's own units (permille, or HP when the action is flat).
 * `self` / `op` may be functions that make the trait set: made only once a buff of the spec needs it.
 */
export function actionValue(holder, spec, { self = null, op = null, opponent = null, used = null } = {}) {
  const { plus, minus } = specSets(spec);
  let selfSet = typeof self === 'function' ? undefined : self;
  let opSet = typeof op === 'function' ? undefined : op;
  let total = 0;
  let maxRate = null;
  let minRate = null;
  let rated = null;
  for (const b of buffsOf(holder)) {
    const sign = plus.has(b.type) ? 1 : minus.has(b.type) ? -1 : 0;
    if (!sign || b.count === 0) continue;                // its uses spent this turn (sumBuffs)
    if ((b.useRate != null || b.cond || b.giverPlace != null) && !usable(holder, b)) continue;
    if (b.self.length) {
      if (selfSet === undefined) selfSet = self();
      if (!signedOk(b.self, selfSet, b.and)) continue;
    }
    if (b.op.length) {
      if (opSet === undefined) opSet = op();
      if (!signedOk(b.op, opSet, b.and)) continue;
    }
    if (rated == null) rated = holder.buffs.some((x) => x.type === 'buffRate');
    const v = b.grow || b.ratioHp ? valueOf(holder, b, op, opponent) : b.value;
    total += sign * (rated ? v * rateOf(holder, b) : v);
    if (typeof b.maxRate === 'number') maxRate = maxRate == null ? b.maxRate : Math.max(maxRate, b.maxRate);
    if (typeof b.lower === 'number') {
      const floor = -b.lower;
      minRate = minRate == null ? floor : Math.min(minRate, floor);
    }
    if (used && b.count > 0) used.add(b);
  }
  return capBuffValue(spec, total, maxRate, minRate);
}

export function actionMod(holder, spec, ctx) {
  return actionValue(holder, spec, ctx) / 1000;
}

/**
 * buffRate (a Grand board's ブースト): a buff carrying one of its traits (rateOf) is that much
 * stronger, as a factor (Chaldea getBuffRateValue).
 */
export function rateOf(holder, buff) {
  let up = 0;
  for (const r of holder?.buffs ?? []) {
    if (r.type !== 'buffRate' || r === buff || r.turns === 0 || r.count === 0 || !r.rateOf?.length) continue;
    if ((buff.vals ?? []).some((id) => r.rateOf.includes(id))) up += r.value;
  }
  return up ? 1 + up / 1000 : 1;
}

export const buffTraits = (holder) => {
  const out = new Set();
  for (const b of holder?.buffs ?? []) for (const id of b.vals ?? []) out.add(id);
  return out;
};
/**
 * The holder's traits now, a trait once for each way it has it (Laplace getTraits, a list): its
 * own, one per addIndividuality buff giving one; for a player servant, under a class overwrite its
 * class's traits in place of its own class's, and its current NP's kind (support / AoE / single
 * target); then what a subIndividuality takes away, every copy.
 */
// set while a conditional addIndividuality is judged: the traits read for it leave such buffs out (no loop
// between two holders whose conditions read each other's traits)
let JUDGING = false;
// set while a condition's `target` reads the others' traits (condHolds)
let READING = false;
// traitList's unconditional part, kept per holder as allTraits keeps its sets (its buff list and own traits):
// `all` (own traits, unconditional grants, the class and NP rules), the conditional grants to judge each time,
// the removals; `own` the set a condition reads
const PARTS_SEEN = new WeakMap();
function traitParts(holder) {
  const keep = holder && typeof holder === 'object';
  const buffs = holder?.buffs;
  const n = buffs?.length ?? 0;
  const last = n ? buffs[n - 1] : null;
  const seen = keep ? PARTS_SEEN.get(holder) : null;
  if (seen && seen.buffs === buffs && seen.traits === holder.traits && seen.n === n && seen.last === last) return seen.parts;
  const all = [...(holder?.traits ?? [])];
  const drop = [];
  const judged = [];
  for (const b of buffs ?? []) {
    if (b.type === 'addIndividuality' && b.value) {
      if (b.cond || b.giverPlace != null) judged.push(b);
      else all.push(b.value);
    } else if (b.type === 'subIndividuality' && b.value) drop.push(b.value);
  }
  const rules = holder?.ally ? holder.traitRules : null;
  if (rules) {
    const base = holder.svt?.className;
    const logical = classOf(holder);
    if (base && logical && base !== logical) {
      const servant = rules.servant != null && all.includes(rules.servant);
      const from = rules.classes?.[base];
      const to = rules.classes?.[logical];
      if (from) {
        const gone = new Set([from.trait, ...(servant ? from.relation ?? [] : [])]);
        for (let i = all.length - 1; i >= 0; i--) if (gone.has(all[i])) all.splice(i, 1);
      }
      if (to) all.push(to.trait, ...(servant ? to.relation ?? [] : []));
    }
    const kind = rules.np ? npKind(npOfUnit(holder), rules) : null;
    if (kind) all.push(...(rules.np[kind] ?? []));
  }
  const gone = drop.length ? new Set(drop) : null;
  const parts = { all, judged, gone, own: judged.length ? new Set(all) : null, kept: gone ? all.filter((id) => !gone.has(id)) : all };
  if (keep) PARTS_SEEN.set(holder, { buffs, n, last, traits: holder.traits, parts });
  return parts;
}
// the conditional grants that hold now (none while one is being judged: JUDGING)
// a trait given by a buff with a condition counts only while that buff acts (Chaldea getBuffTraits: the
// active buffs; _checkActState): 彷徨える神秘の島にて's 2732 only on a waterside or imaginary-space field,
// so its Arts up (4001 and 2732) doesn't count elsewhere (share 88533)
function judgedNow(holder, parts) {
  if (!parts.judged.length || JUDGING) return null;
  let got = null;
  JUDGING = true;
  try {
    for (const b of parts.judged) {
      if (b.giverPlace != null && !giverOnField(b.giverPlace)) continue;
      if (b.cond && !condHolds(holder, b.cond, parts.own)) continue;
      if (parts.gone?.has(b.value)) continue;
      (got ??= []).push(b.value);
    }
  } finally {
    JUDGING = false;
  }
  return got;
}
// (read-only: it may be the kept list itself)
function traitList(holder) {
  const parts = traitParts(holder);
  const got = judgedNow(holder, parts);
  return got ? [...parts.kept, ...got] : parts.kept;
}
/** The holder's traits now, as a set. */
export function liveTraits(holder) {
  return new Set(traitList(holder));
}
/**
 * Traits and buff traits together, as Chaldea's getTraits(addTraits: getBuffTraits) checks them.
 * Kept per holder until its buff list or own traits change (a buff list only grows by push, or is
 * replaced), as the sim asks for them many times a step.  Read-only: copy it before adding to it.
 */
const TRAITS_SEEN = new WeakMap();
// buffs that change a player servant's traits by changing its class or NP (traitList)
const TRAIT_CHANGING = /^(overwriteBattleclass|tdTypeChange)/;
/**
 * A buff's own traits count only while it acts (Chaldea getBuffTraits: the valid buffs): one whose condition
 * doesn't hold (インドラ's 金剛の護り, 3007 buffIncreaseDefence, once no ヴァジュラ・マーヤー stands: the Grand
 * Lancer board's 一刺にて城を穿つ then finds no defence to break and gives its +50%) or whose giver is off the
 * field adds none.  Its condition is read against the traits without the conditional buffs' own.
 */
// (an addIndividuality with a condition too: the trait it gives comes and goes with it)
const condBuff = (b) => (b.cond || b.giverPlace != null) && (b.vals?.length || (b.type === 'addIndividuality' && b.value));
// the traits with every unconditional buff's own (traitsNow before the conditional buffs), kept per holder as
// allTraits keeps its sets; the conditional grants (traitList's judged) added on a copy each time
const BASE_SEEN = new WeakMap();
function baseTraits(holder) {
  const keep = holder && typeof holder === 'object';
  const buffs = holder?.buffs;
  const n = buffs?.length ?? 0;
  const last = n ? buffs[n - 1] : null;
  const parts = traitParts(holder);
  const seen = keep ? BASE_SEEN.get(holder) : null;
  let set;
  if (seen && seen.buffs === buffs && seen.traits === holder.traits && seen.n === n && seen.last === last) set = seen.set;
  else {
    set = new Set(parts.kept);
    for (const b of buffs ?? []) if (!condBuff(b)) for (const id of b.vals ?? []) set.add(id);
    if (keep) BASE_SEEN.set(holder, { buffs, n, last, traits: holder.traits, set });
  }
  // the conditional grants that hold now, on a copy
  const got = judgedNow(holder, parts)?.filter((id) => !set.has(id));
  if (!got?.length) return set;
  const out = new Set(set);
  for (const id of got) out.add(id);
  return out;
}
// (read-only, as allTraits' sets: it may be the kept base itself)
function traitsNow(holder) {
  const own = baseTraits(holder);
  let out = null;
  for (const b of holder?.buffs ?? []) {
    if (!condBuff(b)) continue;
    if (b.cond && !condHolds(holder, b.cond, own)) continue;
    if (b.giverPlace != null && !giverOnField(b.giverPlace)) continue;
    out ??= new Set(own);
    for (const id of b.vals ?? []) out.add(id);
  }
  return out ?? own;
}
export function allTraits(holder) {
  if (!holder || typeof holder !== 'object') return traitsNow(holder);
  // a conditional buff's traits come and go with its condition (HP, the field, who stands): not kept
  if (holder.buffs?.some(condBuff)) return traitsNow(holder);
  const buffs = holder.buffs;
  const n = buffs?.length ?? 0;
  const last = n ? buffs[n - 1] : null;
  const seen = TRAITS_SEEN.get(holder);
  if (seen && seen.buffs === buffs && seen.traits === holder.traits) {
    if (seen.n === n && seen.last === last) return seen.set;
    // buffs pushed since (the ones before untouched): the new ones' traits added to a copy, unless one
    // gives or takes a trait (add/subIndividuality: a removal wins over a grant, so counted from the start)
    if (n > seen.n && (seen.n === 0 || buffs[seen.n - 1] === seen.last)) {
      let set = null;
      for (let i = seen.n; i < n; i++) {
        const b = buffs[i];
        if (((b.type === 'subIndividuality' || b.type === 'addIndividuality') && b.value) || TRAIT_CHANGING.test(b.type ?? '')) { set = false; break; }
        if (!set) set = new Set(seen.set);
        for (const id of b.vals ?? []) set.add(id);
      }
      if (set) { TRAITS_SEEN.set(holder, { buffs, n, last, traits: holder.traits, set }); return set; }
    }
  }
  const set = traitsNow(holder);
  TRAITS_SEEN.set(holder, { buffs, n, last, traits: holder.traits, set });
  return set;
}
/** Buffs whose own traits include any of `traits` (Chaldea countBuffWithTrait: each buff counts, so stacks add up). */
export const countBuffs = (holder, traits) => (holder?.buffs ?? []).filter((b) => (b.vals ?? []).some((id) => traits.includes(id))).length;
/**
 * How many of `traits` the holder has, each copy counted (Chaldea countTrait over getTraits, a list):
 * its own traits once each, and once more for each addIndividuality buff giving one; one that a
 * subIndividuality takes away isn't counted at all.  カ星伊丽莎白 (10010 of her own, and again from her
 * skill 3) counts 2 for her skill 2, as Laplace's shared team 80117 does.
 */
export const countTraits = (holder, traits) => {
  const want = new Set(traits);
  return traitList(holder).filter((id) => want.has(id)).length;
};
/** Unbuffed max HP. Unset means the bar is unknown (HP-ratio NPs stay at a full bar). */
export function baseHpOf(unit) {
  if (!unit) return null;
  if (typeof unit.baseHp === 'number') return unit.baseHp;
  if (typeof unit.maxHp === 'number') return unit.maxHp;
  if (typeof unit.hp === 'number') return unit.hp;
  return null;
}

/** Max HP after max-HP and base-HP buffs. Null when no base was recorded. */
export function liveMax(unit) {
  const base = baseHpOf(unit);
  if (base == null) return null;
  const flat = actionValue(unit, HP_FLAT);
  const pct = actionValue(unit, HP_RATE) + actionValue(unit, BASE_HP_RATE);
  return Math.max(1, base + flat + Math.floor((base * pct) / 1000));
}

export const hasHp = (unit) => typeof unit?.hp === 'number';

/** What a skill or NP's script gate reads (rules.condUnmet): the servant's gauge and HP, the battle's stars. */
export const condNow = (battle, unit) => ({
  gauge: unit?.gauge ?? 0, stars: Math.floor(battle?.stars ?? 0),
  hp: hasHp(unit) ? unit.hp : null, maxHp: hasHp(unit) ? liveMax(unit) : null,
});
const FIELD_BUFFS = new Set(['fieldIndividuality', 'toFieldChangeField', 'subFieldIndividuality']);
export const holdsFieldBuff = (units) => (units ?? []).some((u) => (u?.buffs ?? []).some((b) => FIELD_BUFFS.has(b.type)));

/** Attacker's HP / max HP. No HP recorded is a full bar (the same reading as the lowest-HP target). */
export function hpRatio(unit) {
  if (!hasHp(unit)) return 1;
  const max = liveMax(unit);
  if (max == null || max <= 0) return 1;
  return unit.hp / max;
}
/** Active skillRankUp buffs on this servant. Each one is one rank (Laplace setRankUp). */
export const rankCount = (unit) => (unit?.buffs ?? []).filter((b) => b.type === 'skillRankUp' && b.turns !== 0 && b.count !== 0).length;
/** Class the holder fights as: the latest overwriteBattleclass, else their own. */
export function classOf(holder) {
  const over = (holder?.buffs ?? []).filter((b) => b.type === 'overwriteBattleclass' && b.turns !== 0 && b.count !== 0 && (b.className || b.value));
  const last = over.length ? over[over.length - 1] : null;
  if (last?.className) return last.className;
  if (last?.value && CLASS_NAME[last.value]) return CLASS_NAME[last.value];
  return holder?.className ?? holder?.svt?.className ?? null;
}
/** Sub-attribute: the first overwriteSubattribute, else the holder's own. */
export function attributeOf(holder) {
  const buff = (holder?.buffs ?? []).find((b) => b.type === 'overwriteSubattribute' && b.turns !== 0 && b.count !== 0 && SUB_ATTR[b.value]);
  if (buff) return SUB_ATTR[buff.value];
  return holder?.attribute ?? holder?.svt?.attribute ?? null;
}
