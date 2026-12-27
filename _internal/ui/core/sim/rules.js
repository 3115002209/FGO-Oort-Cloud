// 战斗模拟 (ui/core/sim.js): The game's numbers and the rolls: card values, chain bonuses, star and NP rates, the effects' formulas (POWER_ACT,
// HEAL_*), the Grand bonus; a servant's settings and its cards' and forms' rows (sim.js has the formulas in full).



export const RANDOM = { low: 0.9, avg: 1.0, high: 1.099 };
// the damage roll the battle page shows and judges a clear by (simulate's `avg`): the team's ⚙ 伤害随机数
// (team.sim.roll), 0.9 when unset, as Chaldea's Laplace plays a share (随机数 0.900)
export const DEFAULT_ROLL = 0.9;
export const ROLLS = [0.9, 1.0, 1.099];
/** Auto plan's roll for "sure" (input.planRoll), held to the game's range; 0.9 unless chosen. */
export function planRollOf(input) {
  const v = Number(input?.planRoll ?? DEFAULT_ROLL);
  return Number.isFinite(v) ? clamp(v, RANDOM.low, RANDOM.high) : DEFAULT_ROLL;
}
/** The roll simulate() shows: input.roll, else the team's sim.roll, else DEFAULT_ROLL; held to the game's range. */
export function rollOf(input) {
  const v = Number(input?.roll ?? input?.team?.sim?.roll ?? DEFAULT_ROLL);
  return Number.isFinite(v) ? clamp(v, RANDOM.low, RANDOM.high) : DEFAULT_ROLL;
}
/** The mystic code's level (1-10) its skills are cast at: the team's master.level (a share's), 10 when unset. */
export function mcLevelOf(team) {
  const v = team?.master?.level;
  return Number.isInteger(v) ? clamp(v, 1, 10) : 10;
}
export const CARD = { 1: 'arts', 2: 'buster', 3: 'quick', 4: 'extra' };
export const CARD_TRAIT = { arts: 4001, buster: 4002, quick: 4003, extra: 4004 };
export const NP_TRAIT = 4007;
// a command card's (and Extra's) own trait beside its colour (NiceCard individuality: faceCard); an NP's is 4007
// (クロエ〔アヴェンジャー〕's 完成原稿 hook after a command card asks for it: ckSelfIndv 4008)
export const FACE_TRAIT = 4008;
// Card-attack hooks, in the order Chaldea activates them. commandcode* is the command
// code on this card (an NP has none). commandattack* is command cards and Extra only;
// attack* also runs on an NP of that colour. MainOnly runs for the aimed enemy.
export const TRIGGER_BEFORE = [
  'commandcodeattackBeforeFunctionMainOnly', 'commandcodeattackBeforeFunction',
  'commandattackBeforeFunctionMainOnly', 'commandattackBeforeFunction',
  'attackBeforeFunctionMainOnly', 'attackBeforeFunction',
];
export const TRIGGER_AFTER = [
  'commandcodeattackAfterFunctionMainOnly', 'commandcodeattackAfterFunction',
  'commandattackAfterFunctionMainOnly', 'commandattackAfterFunction',
  'attackAfterFunctionMainOnly', 'attackAfterFunction',
];
export const COMMAND_TRIGGER = new Set([
  'commandattackBeforeFunctionMainOnly', 'commandattackBeforeFunction',
  'commandattackAfterFunctionMainOnly', 'commandattackAfterFunction',
]);
// Triggers that are not tied to one card colour. Fired from the skill, the wave, a kill, or the field.
export const OPEN_TRIGGER = [
  'wavestartFunction', 'skillBeforeFunction', 'skillAfterFunction', 'skillAfterFunctionMainOnly',
  'skillTargetedBeforeFunction', 'deadattackFunction', 'fieldIndividualityChangedFunction',
  'functionedFunction', 'treasureDeviceAfterFunctionMainOnly', 'reflectionFunction',
];
export const NP_VALUE = { arts: 1.0, buster: 1.5, quick: 0.8 };
export const CARD_VALUE = { ...NP_VALUE, extra: 1.0 }; // Extra Atk card value (Atlas NiceCard)
export const NP_GAIN_VALUE = { arts: 3, buster: 0, quick: 1, extra: 1 }; // NPs: position-1 adjustTdGauge
// Command-card NP multipliers by chain slot 0/1/2 (NiceCard adjustTdGauge / 1000). Extra is its own row.
export const NP_CARD_VALUE = { arts: [3, 4.5, 6], buster: [0, 0, 0], quick: [1, 1.5, 2], extra: [1] };
// Star drop per hit, same slots (NiceCard adjustCritical / 1000). 1 is one star.
export const STAR_CARD_VALUE = { arts: [0, 0, 0], buster: [0.1, 0.15, 0.2], quick: [0.8, 1.3, 1.8], extra: [1] };
export const POS_MOD = [1.0, 1.2, 1.4];              // chain position 0/1/2; Extra uses 1
export const FIRST_BUSTER_ATK = 0.5;                 // Buster addAtk: added to every card's card term when the first card is Buster (or Mighty)
export const FIRST_ARTS_NP = 1;                      // Arts addTdGauge: added to the NP coefficient
export const FIRST_QUICK_STAR = 0.2;                 // Quick addCritical: added to each hit's star drop
export const BUSTER_CHAIN = 0.2;                     // chainbonusBusterRate: ATK × 0.2 added flat to each Buster card of a Buster chain
export const CRIT_MOD = 2;                           // Atlas CRITICAL_ATTACK_RATE when crit is on
const CRIT_STAR = 0.2;                        // CRITICAL_STAR_RATE, added on a critical hit
const CRIT_NP = 2;                            // CRITICAL_TD_POINT_RATE: a critical hit's NP gain
// what a master skill's value-up (masterSkillValueUp) leaves as it is: Chaldea's constData funcTypeDetail /
// buffTypeDetail (ignoreValueUp), the game's mstFuncTypeDetail / mstBuffTypeDetail
const VALUE_UP_FUNC_IGNORED = new Set(['subState', 'shortenSkill', 'instantDeath', 'delayNpturn', 'cardReset',
  'replaceMember', 'forceInstantDeath', 'movePosition']);
const VALUE_UP_BUFF_IGNORED = new Set(['avoidance', 'breakAvoidance', 'invincible', 'avoidState', 'donotAct',
  'donotSkill', 'donotNoble', 'pierceInvincible', 'avoidInstantdeath', 'upChagetd']);
const ADD_STATE_FUNCS = new Set(['addState', 'addStateShort', 'addStateUserEquipSkillAvailable', 'addStateShortUserEquipSkillAvailable']);
export const valueUpReaches = (f) => (ADD_STATE_FUNCS.has(f.type) ? !VALUE_UP_BUFF_IGNORED.has(f.buff?.type) : !VALUE_UP_FUNC_IGNORED.has(f.type));
const STAR_HIT_MAX = 3;                       // STAR_RATE_MAX: at most 3 stars' worth per hit
const OVERKILL_STAR_ADD = 0.3;                // OVER_KILL_STAR_ADD (stars are not multiplied on overkill)
export const EXTRA_MOD_SINGLE = 2;                   // Atlas EXTRA_ATTACK_RATE_SINGLE (brave)
export const EXTRA_MOD_GRAND = 3.5;                  // Atlas EXTRA_ATTACK_RATE_GRAND (same-colour brave)
export const CARD_NUM = { arts: 1, buster: 2, quick: 3, extra: 4 };
export const ARTS_CHAIN_NP = 20;                       // % NP, once per servant who plays in an all-Arts chain
export const WAITS = 3;                                // turns a condition is waited for, at most
export const HAND_SIZE = 5;                            // command cards dealt each turn
// Power terms are capped per buff action, from the buffs that counted (Laplace capBuffValue /
// getBuffValue): baseParam is added, the lower bound applied, baseValue taken off, then the
// highest maxRate among those buffs is the ceiling. damage / crit / NP / special use base 1000
// on both sides, so the returned value is the buff sum itself, limited by that maxRate.
// limit 'upper' has no floor; 'lower' has no ceiling; 'normal' has both.
export const POWER_ACT = {
  damage: { limit: 'upper', baseParam: 1000, baseValue: 1000, plus: ['upDamage'], minus: ['downDamage'] },
  damageIndividuality: { limit: 'upper', baseParam: 1000, baseValue: 1000, plus: ['upDamageIndividuality'], minus: ['downDamageIndividuality'] },
  damageIndividualityActiveonly: { limit: 'upper', baseParam: 1000, baseValue: 1000, plus: ['upDamageIndividualityActiveonly'], minus: ['downDamageIndividualityActiveonly'] },
  damageDef: { limit: 'lower', baseParam: 1000, baseValue: 1000, plus: ['upSelfdamage'], minus: ['downSelfdamage'] },
  criticalDamage: { limit: 'upper', baseParam: 1000, baseValue: 1000, plus: ['upCriticaldamage'], minus: ['downCriticaldamage'] },
  criticalDamageDef: { limit: 'lower', baseParam: 1000, baseValue: 1000, plus: ['upDefenceCriticaldamage'], minus: ['downDefenceCriticaldamage'] },
  npdamage: { limit: 'upper', baseParam: 1000, baseValue: 1000, plus: ['upNpdamage'], minus: ['downNpdamage'] },
  npdamageDef: { limit: 'lower', baseParam: 1000, baseValue: 1000, plus: ['upDefenceNpdamage'], minus: ['downDefenceNpdamage'] },
  damageSpecial: { limit: 'upper', baseParam: 1000, baseValue: 1000, plus: ['upDamageSpecial'], minus: [] },
  // card up (commandAtk, normal) and the enemy's card resistance (commandDef, upper), 1000-based as Chaldea's
  // cardBuff / cardResist: the highest maxRate among the buffs is the ceiling (5000 for most, 50000 for the Grand
  // boards': 兰斯洛特's Extra at +700% in share 70940), and the term is 1 + up - resist, held at 0 from below only
  commandAtk: { limit: 'normal', baseParam: 1000, baseValue: 0, plus: ['upCommandall', 'upCommandatk'], minus: ['downCommandall', 'downCommandatk'] },
  commandDef: { limit: 'upper', baseParam: 1000, baseValue: 0, plus: ['upDefencecommandall', 'upDefenceCommanddamage'], minus: ['downDefencecommandall', 'downDefenceCommanddamage'] },
  // ATK and DEF (Chaldea attackBuff / defenseBuff, 1000-based): ATK up is held at 0 from below and its buffs'
  // maxRate above (+400% for most); DEF has a floor only, at 0 (DEF down at most 100%) unless a buff's
  // extendLowerLimit pulls it lower (the Berserker Grand board's 狂戦士の試練: DEF down to 120% in share 101958).
  // An anti-defence attack reads defencePierce: DEF down alone.
  atk: { limit: 'normal', baseParam: 1000, baseValue: 0, plus: ['upAtk'], minus: ['downAtk'] },
  defence: { limit: 'lower', baseParam: 1000, baseValue: 0, plus: ['upDefence'], minus: ['downDefence'] },
  defencePierce: { limit: 'lower', baseParam: 1000, baseValue: 0, plus: [], minus: ['downDefence'] },
  // a hit's stars (Chaldea StarParameters): card up for stars (commandStarAtk; downCommanstar the old spelling of
  // downCommandstar) and the enemy's resistance to it (commandStarDef), 1000-based; star drop up (criticalPoint) and
  // the enemy's star drop taken (criticalStarDamageTaken), each as its buffs' sum
  commandStarAtk: { limit: 'normal', baseParam: 1000, baseValue: 0, plus: ['upCommandall', 'upCommandstar'], minus: ['downCommandall', 'downCommandstar', 'downCommanstar'] },
  commandStarDef: { limit: 'upper', baseParam: 1000, baseValue: 0, plus: ['upDefencecommandall', 'upDefenceCommandstar'], minus: ['downDefencecommandall', 'downDefenceCommandstar'] },
  criticalPoint: { limit: 'normal', baseParam: 1000, baseValue: 1000, plus: ['upCriticalpoint'], minus: ['downCriticalpoint'] },
  criticalStarDamageTaken: { limit: 'normal', baseParam: 1000, baseValue: 1000, plus: ['upCriticalStarDamageTaken'], minus: ['downCriticalStarDamageTaken'] },
};
// Heal, guts HP and the state success rates are BuffActions (NiceBuffList.ActionList). A missing
// buff leaves the base: heal and guts HP stay ×1, grant and resist stay 0. Flat HP and the
// fixed damage taken are absolute, not permille.
export const HEAL_RECEIVE = { limit: 'normal', baseParam: 1000, baseValue: 0, plus: ['upGainHp'], minus: ['downGainHp'] };
export const HEAL_GRANT = { limit: 'normal', baseParam: 1000, baseValue: 0, plus: ['upGivegainHp'], minus: ['downGivegainHp'] };
export const GUTS_HP = { limit: 'normal', baseParam: 1000, baseValue: 0, plus: ['upGutsHp'], minus: ['downGutsHp'] };
export const HP_RATE = { limit: 'normal', baseParam: 1000, baseValue: 1000, plus: ['upMaxhp'], minus: ['downMaxhp'] };
export const BASE_HP_RATE = { limit: 'none', baseParam: 1000, baseValue: 1000, plus: ['upBaseHp'], minus: [] };
export const HP_FLAT = { limit: 'none', baseParam: 0, baseValue: 0, plus: ['addMaxhp', 'addBaseHp'], minus: ['subMaxhp'] };
export const GRANT_STATE = { limit: 'normal', baseParam: 1000, baseValue: 1000, plus: ['upGrantstate'], minus: ['downGrantstate'] };
export const RESIST_STATE = { limit: 'normal', baseParam: 1000, baseValue: 1000, plus: ['upTolerance'], minus: ['downTolerance'] };
export const DELAY_NP_RESIST = { limit: 'none', baseParam: 1000, baseValue: 1000, plus: ['upResistanceDelayNpturn'], minus: ['downResistanceDelayNpturn'] };
export const DOT_RATE = { limit: 'none', baseParam: 1000, baseValue: 0, plus: ['upFuncHpReduce'], minus: ['downFuncHpReduce'] };
export const DOT_FLAT = { limit: 'none', baseParam: 0, baseValue: 0, plus: ['addFuncHpReduce'], minus: ['subFuncHpReduce'] };
export const REGEN = { limit: 'none', baseParam: 0, baseValue: 0, plus: ['regainHp'], minus: [] };
export const SPECIAL_TAKEN = { limit: 'none', baseParam: 0, baseValue: 0, plus: ['addSpecialdamage'], minus: ['subSpecialdamage'] };
export const MAX_HP_BUFFS = new Set(['upMaxhp', 'downMaxhp', 'addMaxhp', 'subMaxhp', 'upBaseHp', 'addBaseHp']);
export const GRAND_ATK = 1000;                         // a Grand servant's ATK (and HP) bonus
export const GRAND_CONNECT_NP = 50;                    // Grand Connect, in the bond slot in place of the bond CE's effect
export const STAT_ALL = 10000;                         // a class statistic when every square is taken as lit (Chaldea's)
// the chain a card plays in, as the cards' traits say it (Chaldea BattleChainType.individuality)
export const CHAIN_TRAIT = { quick: 4104, arts: 4105, buster: 4106, mighty: 4107, brave: 4108 };
export const CRIT_TRAIT = 4100;
// Crit stars (CRITICAL_RATE_PER_STAR 100: 10% a star): at most 10 on a card, 50 dealt to a hand,
// 99 held (Chaldea kValidStarMax / kValidTotalStarMax).  Each card draws them by its servant's
// star absorption × (1 + absorption buffs that hold for the card, its command code's too), plus a
// random bonus of 0, 20 or 50 (50/30/20%): the community's model (Atlas's docs have only the
// drops).  STAR_DEALS hands of stars are dealt, with a fixed seed, for each turn's crit chances.
export const STAR_CARD_MAX = 10;
export const STAR_DEAL_MAX = 50;
export const STAR_HOLD_MAX = 99;
// Class ids a battle-class overwrite names (Atlas className). Kazuradrop copies the enemy's class by name.
export const CLASS_NAME = {
  1: 'saber', 2: 'archer', 3: 'lancer', 4: 'rider', 5: 'caster', 6: 'assassin', 7: 'berserker',
  8: 'shielder', 9: 'ruler', 10: 'alterEgo', 11: 'avenger', 23: 'moonCancer', 25: 'foreigner',
  28: 'pretender', 33: 'beast',
};
// overwriteSubattribute Value (ServantSubAttribute). default (-1) and none (0) do not replace.
export const SUB_ATTR = { 1: 'human', 2: 'sky', 3: 'earth', 4: 'star', 5: 'beast', 10: 'void' };
export const STAR_BONUS = [[0, 0.5], [20, 0.3], [50, 0.2]];
export const STAR_DEALS = 400;
// which crits a run counts when a card's crit is left to the stars (`:stars`): 'sure' only those
// the stars make certain (the lowest roll), 'likely' the even-or-better ones, 'all' any that can
export const CRIT_AT = { sure: 0.995, likely: 0.5, all: 1e-9 };
export const AOE_CARD = 100;                           // overwriteSvtCardType: 104 = Extra (4) as an AoE card
export const CHAIN_LEN = 3;

/** Seeded 0..1 generator. The three damage rolls each start from the same seed, so the hand matches. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // a generator that goes on from here, this one untouched (Battle.copy)
  next.clone = () => mulberry32(a);
  return next;
}

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const has = (list, traits) => (list ?? []).some((x) => traits.has(x));
/**
 * Signed traits (sim_trim.py: -id, the holder must not have it) against `traits` (a Set): none of the
 * negative ones held, and any of the positive ones (every one with `all`: checkIndvType 1 / 3; `all` 'or': type 4), or
 * none named.  Chaldea checkSignedIndivPartialMatch / AllMatch.
 */
export function signedOk(list, traits, all = false) {
  // 'or' (checkIndvType 4, Chaldea checkSignedIndividualitiesPartialMatch): any positive one held, or else, when it
  // names negative ones, none of them held (BBドバイ's 人理査定（攻）: evil, or not a servant)
  if (all === 'or') {
    if (!(list ?? []).length) return true;
    if (!traits?.size) return false;
    const neg = list.filter((x) => x < 0);
    if (list.some((x) => x > 0 && traits.has(x))) return true;
    return neg.length > 0 && !neg.some((x) => traits.has(-x));
  }
  let positive = false;
  let hit = false;
  for (const x of list ?? []) {
    if (x < 0) { if (traits?.has(-x)) return false; continue; }
    positive = true;
    const held = Boolean(traits?.has(x));
    if (all && !held) return false;
    if (held) hit = true;
  }
  return !positive || hit;
}
export const round2 = (x) => Math.round(x * 100) / 100;

/** NiceCard row for this colour. Extra ignores chain slot; other cards use slot 0/1/2. */
export function cardTable(table, card, slot) {
  const row = table[card];
  if (!row) return 0;
  if (card === 'extra') return row[0] ?? 0;
  return row[slot] ?? 0;
}

/** Hit split for a command card: Atlas hitsDistribution keys "1"–"4", else one hit. */
export function cardHits(unit, card) {
  const num = CARD_NUM[card];
  const hits = unit?.svt?.hits;
  const dist = hits?.[num] ?? hits?.[String(num)] ?? hits?.[card];
  return dist?.length ? dist : [100];
}

/**
 * The ascension row for this battle limit. null is limit 0 (灵基1–2).  A costume is found by its id (11) or its
 * battleCharaId (`battle`, 702830: a Laplace share's limitCount, 保罗·班扬's マッド・バニー and its 〔ケモノ科〕).
 */
export function formRow(svt, limit) {
  const key = limit == null ? 0 : limit;
  return (svt?.forms ?? []).find((f) => f && (f.limit === key || f.battle === key)) ?? null;
}

/**
 * Live attribute and traits follow the form (U-奥尔加玛丽 灵基1–2 / 灵基3), as Laplace's
 * getBasicSvtTraits builds them: the traits Atlas adds outside them (traitAdd) for this ascension
 * or every one (limit -1) and for no event or the quest's (カ星伊丽莎白's 〔エリザベート〕 10010); an
 * ascension's own attribute in place of the servant's attribute trait; and, with the trait rules
 * (data.rules.traits), the support's and every player servant's trait, and a Grand servant's class's.
 */
export function applyForm(unit) {
  if (!unit) return;
  const row = formRow(unit.svt, unit.limit);
  unit.traits = new Set(row?.traits ?? unit.svt?.traits ?? []);
  const limit = unit.limit == null ? 0 : unit.limit;
  for (const a of unit.svt?.traitAdd ?? []) {
    if ((a.limit === -1 || a.limit === limit) && (!a.event || a.event === unit.questEvent)) for (const id of a.traits ?? []) unit.traits.add(id);
  }
  unit.attribute = row?.attribute ?? unit.svt?.attribute ?? null;
  const rules = unit.traitRules;
  if (!rules) return;
  const attrs = rules.attributes ?? {};
  if (row?.attribute && row.attribute !== unit.svt?.attribute && attrs[row.attribute] != null) {
    if (attrs[unit.svt?.attribute] != null) unit.traits.delete(attrs[unit.svt.attribute]);
    unit.traits.add(attrs[row.attribute]);
  }
  if (unit.isSupport && rules.support != null) unit.traits.add(rules.support);
  if (rules.player != null) unit.traits.add(rules.player);
  if (unit.set?.grand) for (const id of rules.grand?.[String(unit.svt?.classId)] ?? []) unit.traits.add(id);
}

const NP_ALL_TARGETS = new Set(['enemyAll', 'enemyFull', 'enemyOtherFull', 'enemyOther']);
/** An NP's kind for its traits (Laplace NiceTd.damageType): its id overwritten, else its first damage function's target. */
export function npKind(np, rules) {
  if (!np) return null;
  if ((rules.npOverwrite?.one ?? []).includes(np.id)) return 'one';
  if ((rules.npOverwrite?.all ?? []).includes(np.id)) return 'all';
  const f = (np.functions ?? []).find((x) => typeof x.type === 'string' && x.type.startsWith('damageNp'));
  if (!f) return 'support';
  return NP_ALL_TARGETS.has(f.target) ? 'all' : 'one';
}

/** Percent of NP a skill refuses to fire below (script.NP_HIGHER), or null when it has no gate. */
export function npNeed(skill, level) {
  const list = skill?.npHigher;
  if (!Array.isArray(list) || !list.length) return null;
  const n = list[clamp(level, 1, list.length) - 1] ?? list[0];
  return typeof n === 'number' && n > 0 ? n : null;
}

/**
 * The script gate (`conds`: STAR_HIGHER, HP_PER_LOWER, ...; Chaldea checkSkillScript) a skill or NP fails at `level`,
 * its name, or null when it may be used.  `now`: {gauge (percent), stars, hp, maxHp}; an HP gate passes with no HP.
 */
export function condUnmet(conds, level, { gauge = 0, stars = 0, hp = null, maxHp = null } = {}) {
  if (!conds) return null;
  const at = (list) => (Array.isArray(list) && list.length ? list[clamp(level, 1, list.length) - 1] ?? list[0] : null);
  const tests = {
    npLower: (v) => gauge <= v, starHigher: (v) => stars >= v, starLower: (v) => stars <= v,
    hpValHigher: (v) => hp == null || hp >= v, hpValLower: (v) => hp == null || hp <= v,
    hpPerHigher: (v) => hp == null || !maxHp || hp * 1000 >= v * maxHp, hpPerLower: (v) => hp == null || !maxHp || hp * 1000 <= v * maxHp,
  };
  for (const [name, test] of Object.entries(tests)) {
    const v = at(conds[name]);
    if (typeof v === 'number' && !test(v)) return name;
  }
  return null;
}

/** The settings a place starts from: what the roster knows, else the servant's usual (support: NP1, skills 10). */
export function defaultsFor(svt, known = null) {
  return {
    level: known?.level ?? svt?.lvMax ?? 90,
    np: known?.np ?? 1,
    // Fou ATK and HP: the roster's (the login data's), else 1000 (the ★4 Fous' cap)
    fou: Number.isInteger(known?.fou) ? known.fou : 1000,
    ...(Number.isInteger(known?.hpFou) ? { hpFou: known.hpFou } : {}),
    skills: Array.isArray(known?.skills) && known.skills.length === 3 ? known.skills.map((x) => x ?? 10) : [10, 10, 10],
    appends: Array.isArray(known?.appends) ? known.appends.slice(0, 5) : [],
    ceMlb: true,
    // the bond level (the roster's bondLevel): a bond bonus (extraPassive condFriendshipRank: 终章's 流星の絆, more
    // damage on its raid quests) counts only once it is reached; unknown (a support's), none counts
    ...(Number.isInteger(known?.bondLevel) && known.bondLevel >= 0 ? { bond: known.bondLevel } : {}),
    // the battle limit the game was seen to field it in (its command cards' art: 玛修's 奥特瑙斯), else the one
    // its name stands for (sim.team's startLimit: the old program's 玛修·基列莱特(奥特瑙斯))
    ...(Number.isInteger(known?.limit) && known.limit >= 0 ? { limit: known.limit }
      : Number.isInteger(svt?.startLimit) && svt.startLimit >= 0 ? { limit: svt.startLimit } : {}),
  };
}

/**
 * NP gain of one hit in %, Chaldea calculateAttackNpGain: NP rate × crit (2) × enemy NP rate
 * × card coefficient × (1 + NP gain up), floored to 0.01%, then × 1.5 on an overkill and floored again.
 */
/**
 * Stars one hit drops (1 = one star), Chaldea calculateStar in its 32-bit floats: the servant's star rate + the first
 * card's bonus + the card's at its place × (1 + card up − the enemy's resistance, held at 0) + the enemy's own star
 * rate + star drop up − the enemy's star drop taken + 200 on a crit, all per mille; × the card type's drop rate, +300
 * on an overkill, truncated and held to 0..3000.  `correction` and `first` are per mille (adjustCritical, addCritical);
 * `raw` mods()'s (starAtk, starDef, starGen, starTaken); `dropRate` the card type's (1 = 1000).
 */
export function starHit({ starGen = 0, first = 0, correction = 0, raw, enemyRate = 0, crit = false, dropRate = 1, over = false }) {
  const f = Math.fround;
  const mod = (v) => f(0.001 * v);
  const term = f(Math.max(0, f(f(f(1) + mod(raw.starAtk)) - mod(raw.starDef))));
  let rate = f(starGen + first);
  rate = f(rate + f(correction * term));
  rate = f(rate + enemyRate);
  rate = f(rate + raw.starGen);
  rate = f(rate - raw.starTaken);
  rate = f(rate + (crit ? Math.round(CRIT_STAR * 1000) : 0));
  const drop = f(f(rate * f(dropRate)) + (over ? Math.round(OVERKILL_STAR_ADD * 1000) : 0));
  return clamp(Math.trunc(drop), 0, Math.round(STAR_HIT_MAX * 1000)) / 1000;
}

export function npHit(rate, coeff, enemy, gainUp, over, crit) {
  if (!rate || !coeff) return 0;
  const before = Math.floor(rate * (crit ? CRIT_NP : 1) * ((enemy.tdRate ?? 1000) / 1000) * coeff * clamp(1 + gainUp, 0, 5) + 1e-9);
  return Math.floor(before * (over ? 1.5 : 1)) / 100;
}
