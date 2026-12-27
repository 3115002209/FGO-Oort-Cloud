// 战斗模拟 (ui/core/sim.js): What the sim models: the function and buff types it plays (done), leaves out as unable to change a result (quiet)
// and notes on the rest (tools/sim_census.mjs, the battle page's notes).

import { OPEN_TRIGGER, TRIGGER_AFTER, TRIGGER_BEFORE } from './rules.js';

// Buff and function types the simulator does not model; a plan that uses them is told so.
const UNMODELLED_BUFFS = new Set();
const UNMODELLED_FUNCS = new Set();
// The target types Battle.targets knows; any other leaves the function out.
// Laplace also treats ptselectSub as the caster (or the first ally). It still logs
// ptSelfAnotherRandom and the other "not implemented" targets, so those stay out.
const TARGET_KINDS = new Set(['self', 'commandTypeSelfTreasureDevice', 'ptOne', 'ptselectOneSub', 'ptselectSub', 'ptAll', 'ptFull', 'ptOther',
  'ptOtherFull', 'ptOneOther', 'ptOneHpLowestValue', 'ptOneHpLowestRate', 'ptSelfAnotherFirst', 'ptSelfAnotherLast',
  'fieldOther', 'fieldAll', 'noTarget', 'enemy', 'enemyAll', 'enemyFull', 'enemyOther', 'enemyOtherFull',
  'enemyOneNoTargetNoAction', 'playerAttackPreselectTargetPtOne']);

/**
 * What the sim says about one function of a skill, NP, passive or CE when it is used, as
 * [code, args] notes (without `what`): 'target' (a target type it doesn't know: the function
 * is left out), 'chance' (Rate is below 1000, Laplace's default bar, so the sim does not apply
 * it), 'random' (one of
 * a weighted set of options, which the game picks: none of them is counted), 'unsupported'
 * (an effect that isn't on the list of those it models or those that can't change damage,
 * NP or the cards).  The card lock and the card reshuffle act on the hand, so
 * neither has a target to check.  Battle.apply makes its notes with this (an effect not
 * modelled only when it reaches someone), and the auto planner lists them before planning
 * (core/planner.js partyNotes), as they would be when the effect is used.
 */
export function functionNotes(f, val = {}) {
  if (!f || f.team === 'enemy') return [];                // used only when an enemy has the skill
  if (f.type === 'fixCommandcard' || f.type === 'cardReset') return [];
  if (!TARGET_KINDS.has(f.target)) return f.type === 'none' || QUIET_FUNCS.has(f.type) ? [] : [['target', { target: f.target }]];
  const out = [];
  if (val.Rate != null && val.Rate < 1000 && val.Rate > 0 && f.type !== 'none') out.push(['chance', { rate: val.Rate / 10 }]);
  if (val.TriggeredTargetBattlePointRateRange != null) out.push(['unsupported', { type: 'battlePoints' }]);   // AUTOPLAN A1, B10
  else if (val.ActSetWeight != null) out.push(['random', {}]);     // the game picks one option by weight (AUTOPLAN A1)
  if (!knownFunction(f)) out.push(['unsupported', { type: f.type }]);
  if (f.buff && !knownBuff(f.buff.type)) out.push(['unsupported', { type: f.buff.type }]);
  return out;
}

// What the sim does (B8 in AUTOPLAN.md): a function or buff outside these lists, or in the
// quiet ones, is noted as not modelled.  The quiet ones can't change damage, NP, HP or the cards
// (stars, event bonuses), so they say nothing. Ally survival is modelled. Enemy charge cells
// are written by player-side functions; they do not tick on their own (there is no enemy turn).
const DONE_FUNCS = new Set([
  'none', 'addState', 'addStateShort', 'subState', 'transformServant', 'gainNp', 'lossNp', 'shortenSkill',
  'gainNpIndividualSum', 'gainNpBuffIndividualSum', 'gainNpTargetSum', 'gainMultiplyNp', 'lossMultiplyNp',
  'fixCommandcard', 'cardReset', 'forceInstantDeath', 'instantDeath',
  'damageNp', 'damageNpPierce', 'damageNpIndividual', 'damageNpStateIndividualFix', 'damageNpIndividualSum',
  'damageNpHpratioLow', 'damageNpHpratioHigh', 'damageNpRare', 'damageNpSafe', 'damageNpAndOrCheckIndividuality',
  'damageNpCounter', 'damageNpBattlePointPhase',
  'extendBuffcount', 'shortenBuffcount', 'extendBuffturn', 'shortenBuffturn', 'moveState', 'gainNpFromTargets', 'addFieldChangeToField',
  'addBattlePoint', 'subBattlePoint', 'gainNpCriticalstarSum', 'gainNpFromOtherUsedNpValue',
  'gainHp', 'gainHpPer', 'gainHpFromTargets', 'lossHp', 'lossHpSafe', 'lossHpPer', 'lossHpPerSafe',
  'damage', 'damageValue', 'damageValueSafe',
  // priority 3: cooldowns, the field, the party, transform, break bars, enemy call / shift / change
  'extendSkill', 'shortenUserEquipSkill', 'extendUserEquipSkill',
  'addStateUserEquipSkillAvailable', 'addStateShortUserEquipSkillAvailable',
  'subFieldBuff', 'addStateToField', 'addStateShortToField',
  'replaceMember', 'moveToLastSubmember', 'updateEntryPositions',
  'breakGaugeUp', 'breakGaugeDown', 'callServant', 'changeServant', 'shiftServant',
  // priority 4: enemy charge cells
  'hastenNpturn', 'delayNpturn', 'absorbNpturn', 'hastenNpturnFromOtherUsedNpturn',
  // stars: dealt to the cards at the turn's end (they decide the crits a plan leaves to the stars)
  'gainStar', 'lossStar',
]);
const QUIET_FUNCS = new Set([
  'displayBuffstring', 'subStateWithoutRelease',
  'eventDropUp', 'eventDropRateUp', 'eventPointUp', 'eventPointRateUp', 'eventFortificationPointUp',
  'expUp', 'qpUp', 'qpDropUp', 'friendPointUp', 'friendPointUpDuplicate', 'servantFriendshipUp', 'userEquipExpUp',
  'enemyEncountCopyRateUp', 'enemyEncountRateUp', 'enemyProbDown', 'classDropUp',
]);
const DONE_BUFFS = new Set([
  'upAtk', 'downAtk', 'upCommandall', 'downCommandall', 'upCommandatk', 'downCommandatk', 'upCommandnp', 'downCommandnp',
  'upCommandstar', 'downCommandstar', 'downCommanstar', 'upDefence', 'downDefence', 'upDefencecommandall', 'downDefencecommandall',
  'upDefenceCommanddamage', 'downDefenceCommanddamage', 'upDefenceCommandnp', 'downDefenceCommandnp',
  'upDefenceCommandstar', 'downDefenceCommandstar', 'upDamage', 'downDamage', 'upDamageIndividuality',
  'downDamageIndividuality', 'upDamageIndividualityActiveonly', 'downDamageIndividualityActiveonly',
  'upSelfdamage', 'downSelfdamage', 'upCriticaldamage', 'downCriticaldamage', 'upDefenceCriticaldamage',
  'downDefenceCriticaldamage', 'upNpdamage', 'downNpdamage', 'upDefenceNpdamage', 'downDefenceNpdamage',
  'upDamageSpecial', 'upSpecialdefence', 'downSpecialdefence', 'addDamage', 'subDamage', 'addSelfdamage', 'subSelfdamage',
  'upDropnp', 'downDropnp', 'upCriticalpoint', 'downCriticalpoint', 'multiattack', 'pierceDefence', 'regainNp',
  'upChagetd', 'addIndividuality', 'subIndividuality', 'fieldIndividuality', 'subFieldIndividuality',
  'changeCommandCardType', 'overwriteSvtCardType',
  'donotSelectCommandcard', 'fixCommandcard', 'shortenSkillAfterUseSkill',
  'tdTypeChange', 'tdTypeChangeArts', 'tdTypeChangeBuster', 'tdTypeChangeQuick', 'overwriteClassRelation',
  'overwriteBattleclass', 'overwriteSubattribute', 'skillRankUp', 'buffConvert',
  'addMaxBattlePoint', 'subMaxBattlePoint',
  ...TRIGGER_BEFORE, ...TRIGGER_AFTER, ...OPEN_TRIGGER,
  'delayFunction', 'entryFunction', 'selfturnstartFunction', 'selfturnendFunction',
  'treasureDeviceBeforeFunction', 'treasureDeviceAfterFunction', 'npattackPrevBuff',
  'buffRate', 'masterSkillValueUp', 'confirmCommandFunction', 'regainStar',
  'deadFunction', 'toFieldChangeField', 'treasureDevicePostAfterFunction',
  // priority 2: heals, max HP, ally survival, end-of-turn NP drain, fixed damage taken
  'upGainHp', 'downGainHp', 'upGivegainHp', 'downGivegainHp', 'donotRecovery', 'regainHp', 'reduceHp',
  'upFuncHpReduce', 'downFuncHpReduce', 'addFuncHpReduce', 'subFuncHpReduce', 'hpReduceToRegain',
  'upMaxhp', 'downMaxhp', 'addMaxhp', 'subMaxhp', 'upBaseHp', 'addBaseHp', 'reduceNp',
  'addSpecialdamage', 'subSpecialdamage', 'overwriteFixedDefenceDamage',
  'invincible', 'specialInvincible', 'avoidance', 'avoidanceIndividuality', 'avoidanceAttackDeathDamage',
  'guts', 'gutsRatio', 'shiftGuts', 'shiftGutsRatio', 'upGutsHp', 'downGutsHp', 'preventDeathByDamage',
  'breakAvoidance', 'pierceInvincible', 'pierceSpecialInvincible',
  'gutsFunction', 'gutsBeforeFunction', 'multiGutsBeforeFunction', 'damageFunction',
  'upTolerance', 'downTolerance', 'avoidState', 'upGrantstate', 'downGrantstate', 'avoidFunctionExecuteSelf',
  'donotAct', 'donotActCommandtype', 'donotSkill', 'donotNoble', 'donotNobleCondMismatch',
  'donotReplace', 'donotSkillSelect',
  'avoidInstantdeath', 'upResistInstantdeath', 'upNonresistInstantdeath',
  'upGrantInstantdeath', 'downGrantInstantdeath',
  'upResistanceDelayNpturn', 'downResistanceDelayNpturn',
  // Phase 2 (docs/sim-optimization-plan.md)
  'shortenUserEquipSkill', 'overwriteBuffUseRate', 'pierceSubdamage',
  // star absorption: how the stars fall on the cards (HandMethods.starPull)
  'upStarweight', 'downStarweight',
]);
const QUIET_BUFFS = new Set([
  'upToleranceSubstate', 'downToleranceSubstate',
  'upHate', 'upCriticalrate', 'downCriticalrate',
  'upCriticalRateDamageTaken', 'downCriticalRateDamageTaken', 'upCriticalStarDamageTaken', 'downCriticalStarDamageTaken',
  // fires before an enemy's attack NP (the グランドアーチャー board): there is no enemy turn
  'otherTreasureDevicePreBeforeFunction',
  // not this batch: attack-to-heal, the music, NP gained from being hit
  'counterFunction', 'reactiveDamageGainHp', 'changeBgm',
  'upDamagedropnp', 'downDamagedropnp', 'upHpReduce',
  // a continued battle (久遠寺有珠, 玉兎); the end of the holder's own turn, an enemy's (ハサン 474's
  // 死の渇き: instant death by chance); damage up by event points the sim doesn't know (Value 0 in
  // Atlas: Laplace asks for them)
  'continueFunction', 'lastSelfturnprogressFunction', 'upDamageEventPoint',
]);
const knownFunction = (f) => !UNMODELLED_FUNCS.has(f.type) && (DONE_FUNCS.has(f.type) || QUIET_FUNCS.has(f.type));
const knownBuff = (type) => !UNMODELLED_BUFFS.has(type) && (DONE_BUFFS.has(type) || QUIET_BUFFS.has(type));
/** How the sim takes a function or buff type: 'done' (modelled), 'quiet' (can't change the result) or null
 *  (not modelled: noted as unsupported).  For tools/sim_census.mjs. */
export function modelled(kind, type) {
  if (kind === 'func') return UNMODELLED_FUNCS.has(type) ? null : DONE_FUNCS.has(type) ? 'done' : QUIET_FUNCS.has(type) ? 'quiet' : null;
  return UNMODELLED_BUFFS.has(type) ? null : DONE_BUFFS.has(type) ? 'done' : QUIET_BUFFS.has(type) ? 'quiet' : null;
}
