// 战斗模拟 (ui/core/sim.js): Effects: whether a unit can act or a buff lands, each function type a skill, NP or trigger applies (apply), instant
// death, points, counters, and the triggers that fire on a kill, an attack or a card.

import { CARD, CARD_TRAIT, clamp, CLASS_NAME, COMMAND_TRIGGER, CRIT_TRAIT, DELAY_NP_RESIST, FACE_TRAIT, GRANT_STATE, has, HEAL_GRANT, HEAL_RECEIVE, NP_TRAIT, RESIST_STATE, signedOk, STAR_HOLD_MAX, TRIGGER_AFTER, TRIGGER_BEFORE } from './rules.js';
import { actionMod, actionValue, addBuff, addStateLands, allTraits, buffTraits, classOf, condOk, countBuffs, countTraits, funcTable, gainGauge, hasHp, holdsFieldBuff, inRangeText, lands, liveMax, liveTraits, rateLands, removeBuffs, sumBuffs, usable, useRateOf } from './units.js';
import { functionNotes } from './coverage.js';
import { skillOf } from './forms.js';

/** 夢見る大人: the sleep of セイファート's opening メリー・バッドエンド (svt AI 404460 reactionWavestart). */
const SEYFERT_SLEEP_BUFF = 94152213;

export class EffectMethods {
  /** True when this ally can still act. Unset HP is alive. Enemy invincible is not read here. */
  canAct(unit) {
    if (!unit || unit.dead) return false;
    if (hasHp(unit) && unit.hp <= 0) return false;
    return !this.holding(unit, 'donotAct');
  }

  /** Stun, skill seal, NP seal, heal seal, cannot swap: on, and its traits match the holder. */
  holding(unit, type) {
    const traits = allTraits(unit);
    return (unit?.buffs ?? []).some((b) => b.type === type && b.turns !== 0 && b.count !== 0
      && (!(b.self?.length) || signedOk(b.self, traits, b.and))
      && (!(b.op?.length) || signedOk(b.op, traits, b.and))
      && (!b.cond && b.giverPlace == null || condOk(unit, b)));
  }

  /** donotSkillSelect Value is the skill's place in the list, counting from 0 (Laplace skillIndex). */
  skillSelectBlocked(unit, num) {
    return (unit?.buffs ?? []).some((b) => b.type === 'donotSkillSelect' && b.turns !== 0 && b.count !== 0 && b.value === num - 1);
  }

  /** NP seal, or a conditional seal whose traits match the NP card. */
  npSealed(unit) {
    if (this.holding(unit, 'donotNoble')) return true;
    const np = this.npOf?.(unit);
    const card = np ? new Set([CARD_TRAIT[CARD[Number(np.card)]] ?? -1, ...(np.traits ?? [])]) : new Set();
    return (unit?.buffs ?? []).some((b) => b.type === 'donotNobleCondMismatch' && b.turns !== 0 && b.count !== 0
      && (!(b.self?.length) || signedOk(b.self, card, b.and)) && (!b.cond || condOk(unit, b)));
  }

  /** donotActCommandtype: the card colour (or Extra) is one this buff names. */
  cardSealed(unit, colour) {
    const traits = new Set([CARD_TRAIT[colour]].filter((x) => x != null));
    return (unit?.buffs ?? []).some((b) => b.type === 'donotActCommandtype' && b.turns !== 0 && b.count !== 0
      && (!(b.self?.length) || signedOk(b.self, traits, b.and))
      && (!(b.op?.length) || signedOk(b.op, allTraits(unit), b.and)));
  }

  /** avoidFunctionExecuteSelf: the caster does not run a function whose traits the buff names. */
  blocksOwnFunc(caster, f) {
    const traits = new Set(f?.traitVals ?? []);
    return (caster?.buffs ?? []).some((b) => b.type === 'avoidFunctionExecuteSelf' && b.turns !== 0 && b.count !== 0
      && (!(b.self?.length) || signedOk(b.self, new Set([...allTraits(caster), ...traits]), b.and)));
  }

  /**
   * addState on one target. Passives ignore avoid and the grant/resist shift (Laplace).
   * A buff that cleared the function's Rate can still miss when resist, net of grant, drops it under 1000.
   */
  buffLands(caster, target, f, val, passive) {
    // one a support mustn't give (ApplySupportSvt 0: a Grand support's board squares for master skills)
    if (val?.ApplySupportSvt === 0 && caster?.isSupport) return false;
    // a passive's always does (Chaldea isPassiveSkillInfo), whatever its Rate
    if (passive || val?.ForceAddState === 1) return true;
    const traits = new Set(f?.buff?.vals ?? []);
    const avoid = (target?.buffs ?? []).find((b) => b.type === 'avoidState' && b.turns !== 0 && b.count !== 0
      && (!(b.self?.length) || signedOk(b.self, allTraits(target), b.and))
      && (!(b.op?.length) || signedOk(b.op, traits, b.and)));
    if (avoid) {
      if (avoid.count > 0) avoid.count -= 1;
      return false;
    }
    // 终章 セイファート opening 夢見る大人 (buff 94152213, donotAct): the sim always lands it on an eligible slot 1
    // (the skill's tvals already drop fairy-tale 2810 / child 2667, and an avoidState above still blocks it),
    // ignoring 対魔力-style debuff resistance, for a stable damage sim. The game rolls that resistance.
    if (f?.buff?.id === SEYFERT_SLEEP_BUFF && f.buff.type === 'donotAct') return true;
    // 终章 pillar openings' attack down (オロチ フリーズエンド, スパイラル, Ｍ・スペクトラム: buff 127 downAtk):
    // while the opening itself is cast (aiWaveStart sets pillarOpening), the sim always lands it,
    // ignoring 対魔力-style debuff resistance, for a stable damage sim. The game rolls that resistance.
    // Only downAtk: defence down, NP seal and other effects keep their normal roll; an avoidState
    // above still blocks it.
    if (this.pillarOpening && f?.buff?.type === 'downAtk') return true;
    const rate = Math.abs(typeof val?.Rate === 'number' ? val.Rate : 1000);
    const used = new Set();
    // Chaldea fetchSelfTraits / fetchOpponentTraits: grantState reads the caster's own traits and the buff's,
    // not the caster's buffs' (its success up for positive buffs, 3004, isn't lifted by a buff it holds:
    // 兰斯洛特's +40% on his NP's damage up against 空位・宮本武蔵's 対魔力, share 70940); resistanceState its
    // holder's with its buffs', against the caster's own and the buff's
    const given = () => new Set([...(caster ? liveTraits(caster) : []), ...traits]);
    const grant = caster ? actionValue(caster, GRANT_STATE, { self: given, op: () => allTraits(target), used }) : 0;
    const resist = actionValue(target, RESIST_STATE, { self: allTraits(target), op: given, used });
    for (const b of used) if (b.count > 0) b.count -= 1;
    return lands(rate + grant - resist);
  }

  noteAccum(unit, before) {
    if (!hasHp(unit)) return;
    const floorHp = 0;
    const lost = Math.max(floorHp, before) - Math.max(floorHp, unit.hp);
    if (!(lost > 0)) return;
    const cap = liveMax(unit) ?? before;
    unit.accumulation = Math.min(cap, Math.max(0, (unit.accumulation ?? 0) + lost));
  }

  apply(caster, f, val, chosen, source, field = false, prior = false, passive = false, origin = null) {
    // The hand is the field's, not one servant's. Both run once even when the target list is empty.
    if (f.type === 'fixCommandcard') { this.fixHand(); return true; }
    if (f.type === 'cardReset') { this.cardReset(); return true; }
    // stars are the field's: once, whoever the target; those an NP or a card's trigger gives
    // while the chain plays are the next turn's (the cards were dealt their stars already).
    // The same Rate bar as every other function: below 1000 the stars are not gained.
    if (f.type === 'gainStar' || f.type === 'lossStar') {
      if (!rateLands(val)) return false;
      const by = (f.type === 'gainStar' ? 1 : -1) * (val.Value ?? 0);
      if (this.inChain) this.starsNext = clamp((this.starsNext ?? 0) + by, 0, STAR_HOLD_MAX);
      else this.stars = clamp(this.stars + by, 0, STAR_HOLD_MAX);
      return true;
    }
    if (caster && this.blocksOwnFunc(caster, f)) return false;
    // the notes as functionNotes has them: an unknown target or a chance whenever it is used,
    // an effect not modelled only when it reaches someone
    const notes = functionNotes(f, val);
    const say = (code) => { for (const [c, args] of notes) if (c === code) this.note(c, { what: source, ...args }); };
    say('target');
    // a function that needs this many crit stars held (StarHigher: 灾星简's skill 3; Chaldea, before targets)
    if (val.StarHigher != null && this.stars < val.StarHigher) return false;
    // the quest's own skill (a field AI) works from the enemy side: its "enemyAll" is the stage's enemies.
    // 终章 空想別離 (applyPillarWeaken sets pillarWeakening) aims "enemy" too: every pillar enemy gets its
    // traits, even with aimed() unset at wave start.  Other field AIs keep "enemy" as one target.
    let list = field && (f.target === 'enemyAll' || (f.target === 'enemy' && this.pillarWeakening))
      ? this.alive()
      : this.targets(f.target, caster, chosen);
    if (list == null) return false;
    // only targets in an HP range (TriggeredTargetHpRange / TriggeredTargetHpRateRange: 静希草十郎)
    if (val.TriggeredTargetHpRange != null || val.TriggeredTargetHpRateRange != null) {
      list = list.filter((t) => {
        if (typeof t?.hp !== 'number') return true;
        if (val.TriggeredTargetHpRange != null && !inRangeText(t.hp, val.TriggeredTargetHpRange)) return false;
        const max = liveMax(t);
        return val.TriggeredTargetHpRateRange == null || !(max > 0) || inRangeText(Math.trunc((t.hp / max) * 1000), val.TriggeredTargetHpRateRange);
      });
    }
    // CheckDuplicate: within one action (an NP, a card, a skill), not again on a target it already worked on
    // (Chaldea checkDuplicateFuncData: the Grand Lancer board's 一刺にて城を穿つ, its 50% once however many
    // enemies the NP hits, share 77429)
    const dupes = val.CheckDuplicate === 1 && this.dupes ? (this.dupes.get(f) ?? this.dupes.set(f, new Map()).get(f)) : null;
    if (dupes) list = list.filter((t) => dupes.get(t) !== true);
    // only a function that adds or removes a field-trait buff can change the field
    const fieldHeld = holdsFieldBuff(list);
    say('chance');
    const stacking = f.type === 'addStateUserEquipSkillAvailable' || f.type === 'addStateShortUserEquipSkillAvailable';
    const state = f.type === 'addState' || f.type === 'addStateShort' || stacking;
    const death = f.type === 'forceInstantDeath' || f.type === 'instantDeath';
    const fieldRate = f.type === 'subFieldBuff';
    // Instant death uses the computed rate (death resist included), not the raw Rate gate.
    // subFieldBuff applies ForceSubState inside, so a low Rate is not refused here.
    if (!(state ? addStateLands(val, prior, { rate: false }) : death || fieldRate ? true : rateLands(val))) return false;
    if (f.type === 'shortenUserEquipSkill' || f.type === 'extendUserEquipSkill') {
      this.chargeMaster(f.type === 'shortenUserEquipSkill', val);
      return true;
    }
    if (f.type === 'updateEntryPositions') { this.entryPositions(val); return true; }
    if (f.type === 'callServant') return this.callEnemy(caster, val);
    if (f.type === 'changeServant') return this.changeEnemy(caster, val);
    if (f.type === 'replaceMember') return this.orderChange(this.swapChoice);
    if (f.type === 'addStateToField' || f.type === 'addStateShortToField') {
      this.addFieldState(f, val, source, f.type === 'addStateShortToField', caster);
      this.touchField();
      return true;
    }
    if (f.type === 'subFieldBuff') {
      if (val.ForceSubState !== 1 && !rateLands(val)) return false;
      const removed = this.subField(f.traitVals ?? [], val, caster);
      this.touchField();
      return removed;
    }
    let reached = false;
    let deathHit = false;
    // the trait condition checked once, on whom FuncCheckTargetIndividualityTargetType names (0: the caster),
    // with every field effect's traits when IsFuncCheckFieldIndividuality (Chaldea
    // funcCheckTargetIndividualityTargetType, all of them to hold): the Grand Caster board's 道具作成, party
    // damage +20% while its Quick field effect (3135) stands (share 96117's second turn)
    const once = f.tvals?.length && val.FuncCheckTargetIndividualityTargetType != null;
    if (once) {
      const who = val.FuncCheckTargetIndividualityTargetType === 0 ? caster : null;
      const traits = new Set([...(who ? allTraits(who) : []),
        ...(val.IsFuncCheckFieldIndividuality === 1 ? (this.fieldBuffs ?? []).flatMap((b) => b.vals ?? []) : [])]);
      if (!signedOk(f.tvals, traits, true)) return false;
    }
    for (const t of list) {
      if (!once && f.tvals?.length && !signedOk(f.tvals, allTraits(t))) continue;
      say('unsupported');
      reached = true;
      switch (f.type) {
        // a count-limited buff's count (a Grand board's 鈍の矢弾): the buffs carrying a trait in
        // TargetList; it worked when one was there (Chaldea BuffTurnCount)
        // a buff's turns (ケイト's skill): those carrying a trait in TargetList
        case 'extendBuffturn': case 'shortenBuffturn': {
          const ids = val.TargetList ?? [];
          const by = (f.type === 'shortenBuffturn' ? -1 : 1) * (val.Value ?? 0);
          let changed = false;
          for (const b of t.buffs ?? []) {
            if (b.turns > 0 && (b.vals ?? []).some((id) => ids.includes(id))) { b.turns = Math.max(b.turns + by, val.AllowRemoveBuff === 1 ? 0 : 1); changed = true; }
          }
          t.buffs = (t.buffs ?? []).filter((b) => b.turns !== 0);
          if (!changed) reached = false;
          break;
        }
        case 'extendBuffcount': case 'shortenBuffcount': {
          const ids = val.TargetList ?? [];
          const by = (f.type === 'shortenBuffcount' ? -1 : 1) * (val.Value ?? 0);
          const floor = val.AllowRemoveBuff === 1 ? 0 : 1;
          let changed = false;
          for (const b of t.buffs ?? []) {
            if (b.count > 0 && (b.vals ?? []).some((id) => ids.includes(id))) { b.count = Math.max(b.count + by, floor); changed = true; }
          }
          t.buffs = (t.buffs ?? []).filter((b) => b.count !== 0);
          if (!changed) reached = false;
          break;
        }
        case 'addState': case 'addStateShort':
        case 'addStateUserEquipSkillAvailable': case 'addStateShortUserEquipSkillAvailable': {
          const stacks = stacking ? this.masterReady(val) : 1;
          const shortStack = f.type === 'addStateShortUserEquipSkillAvailable';
          if (stacks <= 0) { reached = false; break; }
          let landed = false;
          for (let n = 0; n < stacks; n++) {
            if (!this.buffLands(caster, t, f, val, passive)) continue;
            const body = this.converted(t, f, caster);
            if (body.buff?.type === 'overwriteBattleclass' && val.TargetEnemyClass === 1) {
              const foe = this.aimed();
              const next = foe ? classOf(foe) : null;
              const own = classOf(t);
              if (!next || next === own) continue;
              addBuff(t, body, val, source, caster, origin, passive);
              const buff = t.buffs.at(-1);
              if (buff) buff.className = next;
              landed = true;
              continue;
            }
            addBuff(t, body, val, source, caster, origin, passive);
            const buff = t.buffs.at(-1);
            if (buff?.type === 'overwriteBattleclass' && !buff.className && CLASS_NAME[buff.value]) buff.className = CLASS_NAME[buff.value];
            if (shortStack && buff && buff.turns > 0) buff.turns -= 1;
            if (buff) this.noteMaxHp(t, buff);
            // a buff that acts by chance (UseRate under 100%) isn't counted on, as Laplace's default bar
            if (buff?.useRate != null && buff.useRate < 1000) this.note('chance', { what: source, rate: buff.useRate / 10 });
            landed = true;
          }
          if (!landed) reached = false;
          break;
        }
        case 'subState': {
          const removed = removeBuffs(t, f.traitVals ?? [], { force: val.ForceSubState === 1 });
          this.retuneHp(t, removed);
          // it worked only where it took a buff off (Chaldea subState: setFuncResult when removeCount > 0): 特拉洛克's
          // 花の戦争 casts DEF down only after it cleared an enemy's buff (TriggeredFuncPosition 4; share 39282)
          if (!removed.length) reached = false;
          break;
        }
        // Same-servant SetLimitCount, or another servant by id, or an enemy's transform row.
        case 'transformServant':
          if (!this.transformOne(t, val)) reached = false;
          break;
        case 'gainNp': if (t.gauge != null) gainGauge(t, (val.Value ?? 0) / 100); break;
        case 'lossNp':
          if (!this.units.includes(t)) this.changeNpLine(t, -(val.Value ?? 0));
          else if (t.gauge != null) {
            // 终章 オロチ opening: note what the NP −30% did, so a gauge already at 0 (or refilled by a
            // later charge skill, which the battle page shows by default) doesn't read as "not applied"
            const before = t.gauge;
            gainGauge(t, -(val.Value ?? 0) / 100);
            if (this.pillarOpening) {
              this.note('pillarNpLoss', { who: t.name, want: (val.Value ?? 0) / 100,
                before: Math.round(before * 100) / 100, after: Math.round(t.gauge * 100) / 100 });
            }
          }
          break;
        // hasten / delay only change an enemy's cells (Laplace). Delay checks
        // upResistanceDelayNpturn / downResistanceDelayNpturn against Rate (default 1000).
        case 'hastenNpturn': case 'delayNpturn': {
          if (this.units.includes(t)) { reached = false; break; }
          if (f.type === 'delayNpturn') {
            const rate = typeof val.Rate === 'number' ? val.Rate : 1000;
            const resist = actionValue(t, DELAY_NP_RESIST, { self: allTraits(t), op: caster ? allTraits(caster) : new Set() });
            if (!lands(rate - resist)) { reached = false; break; }
          }
          this.changeNpLine(t, (f.type === 'delayNpturn' ? -1 : 1) * (val.Value ?? 0));
          break;
        }
        // A share of the NP or cells just spent (the same consumedNp as gainNpFromOtherUsedNpValue).
        // lineChange = trunc(consumed × Value/1000), only when consumed > 0, only on enemies.
        case 'hastenNpturnFromOtherUsedNpturn': {
          if (this.units.includes(t)) { reached = false; break; }
          const consumed = this.consumedNp ?? 0;
          if (!(consumed > 0)) { reached = false; break; }
          this.changeNpLine(t, Math.trunc(consumed * ((val.Value ?? 0) / 1000)));
          break;
        }
        case 'shortenSkill': case 'extendSkill': {
          if (!t.cd) break;
          const which = (val.Value2 ?? 0) - 1;
          const by = f.type === 'extendSkill' ? (val.Value ?? 0) : (val.Value ?? 1);
          const sign = f.type === 'extendSkill' ? 1 : -1;
          t.cd = t.cd.map((c, i) => {
            if (which >= 0 && which !== i) return c;
            const next = c + sign * by;
            return f.type === 'extendSkill' ? Math.min(999, next) : Math.max(0, next);
          });
          break;
        }
        case 'breakGaugeUp': case 'breakGaugeDown':
          this.breakGauge(t, f.type === 'breakGaugeUp', val);
          break;
        case 'shiftServant':
          if (!this.skillShift(t, val)) reached = false;
          break;
        case 'moveToLastSubmember':
          if (!this.moveLast(t)) reached = false;
          break;
        // Instant death, ally or enemy. Force (and ForceSelfInstantDeath on oneself) always lands.
        // Otherwise Rate × death rate × (1 + grant − resist), against the same 1000 bar as other functions.
        case 'forceInstantDeath': case 'instantDeath':
          if (this.tryDeath(caster, t, f, val)) deathHit = true;
          else reached = false;
          break;
        // the buffs carrying DependFunc's traits on its targets are copied to the caster, then
        // DependFunc runs (a subState: they leave them).  阿瓦隆女士's skill 1 takes each enemy's
        // charge block, then charges per block (Chaldea MoveState)
        case 'moveState': {
          const dep = val.DependFunc;
          if (!dep) break;
          const from = this.targets(dep.target, t, null) ?? [];
          const ids = dep.traitVals ?? [];
          for (const x of from) for (const b of x.buffs ?? []) if ((b.vals ?? []).some((id) => ids.includes(id))) t.buffs.push({ ...b });
          for (const x of from) if (dep.type === 'subState') this.retuneHp(x, removeBuffs(x, ids));
          break;
        }
        // NP taken from DependFunc's targets. An ally gives its gauge (or all they have left, below
        // the value). An enemy gives one drain of their charge cells when they have at least Value
        // cells; a player receiver gets Value2, or Value when that is omitted, and an enemy
        // receiver gets one cell. absorbNpturn uses this same path (Laplace). DependFunc then
        // runs (delayNpturn or lossNp actually takes the cells off, with delay resist).
        case 'gainNpFromTargets': case 'absorbNpturn': {
          const dep = val.DependFunc;
          const dv = val.DependFuncVals ?? {};
          const player = t.gauge != null;
          if (!dep || (!player && this.units.includes(t))) { reached = false; break; }
          const from = this.targets(dep.target, t, null) ?? [];
          let gain = 0;
          const need = dv.Value ?? 0;
          for (const x of from) {
            if (this.units.includes(x)) {
              const has = (x.gauge ?? 0) * 100;
              if (has >= need) gain += player ? (dv.Value2 ?? need) : 1;
              else if (player) gain += has;
            } else if ((x.npLine ?? 0) >= need) {
              gain += player ? (dv.Value2 ?? need) : 1;
            }
          }
          if (player) gainGauge(t, gain / 100);
          else this.changeNpLine(t, gain);
          this.apply(t, { type: dep.type, target: dep.target, tvals: [], qtvals: [], traitVals: dep.traitVals ?? [], buff: null }, dv, chosen, source, false, true);
          break;
        }
        // a field change (キングプロテア's NP): the field has its traits while it lasts
        case 'addFieldChangeToField':
          for (const id of val.FieldIndividuality ?? []) {
            t.buffs.push({ type: 'fieldIndividuality', self: [], op: [], vals: [], value: id, value2: 0, turns: val.Turn ?? -1, count: val.Count ?? -1,
              source, paramAdd: 0, paramMax: null, step: 0 });
          }
          break;
        // NP for each matching trait or buff (Chaldea GainNp.gainNpPerIndividual / PerBuffIndividual / GainNpTargetSum)
        case 'gainNpIndividualSum': case 'gainNpBuffIndividualSum': case 'gainNpTargetSum': {
          if (t.gauge == null) break;
          const traits = f.traitVals ?? [];
          let count = 0;
          if (f.type === 'gainNpBuffIndividualSum') count = countBuffs(t, traits);
          else if (f.type === 'gainNpIndividualSum') {
            for (const x of this.countTargets(t, val.Value2 ?? 0)) count += countBuffs(x, traits) + countTraits(x, traits);
          } else count = this.countTargets(t, val.Value2 ?? 0).filter((x) => has(traits, allTraits(x))).length;
          if (count > 0) gainGauge(t, ((val.Value ?? 0) * count) / 100);
          // nothing counted: the function didn't work (Laplace sets its result only when count > 0), so
          // one that follows only a failure runs (カズラドロップ's skill 2: cooldown -1, TriggeredFuncPosition -2)
          else reached = false;
          break;
        }
        case 'gainMultiplyNp': case 'lossMultiplyNp':
          if (t.gauge != null) {
            const sign = f.type === 'lossMultiplyNp' ? -1 : 1;
            gainGauge(t, Math.trunc(t.gauge * 100 * sign * (val.Value ?? 0) / 1000) / 100);
          }
          break;
        // Value per star, up to Value2 stars (or the star cap). Stars held now, not this turn's drops.
        case 'gainNpCriticalstarSum':
          if (t.gauge != null) {
            const cap = val.Value2 ?? STAR_HOLD_MAX;
            const stars = Math.min(Math.floor(this.stars), cap);
            gainGauge(t, ((val.Value ?? 0) * Math.max(0, stars)) / 100);
          }
          break;
        // A share of the NP just spent (gauge percent × 100, the same units changeNP uses).
        case 'gainNpFromOtherUsedNpValue':
          if (t.gauge != null && (this.consumedNp ?? 0) > 0) {
            const change = Math.trunc(this.consumedNp * ((val.Value ?? 0) / 1000));
            gainGauge(t, change / 100);
          }
          break;
        case 'addBattlePoint': case 'subBattlePoint':
          if (!this.changePoints(t, val.BattlePointId ?? 0, (f.type === 'subBattlePoint' ? -1 : 1) * (val.BattlePointValue ?? val.Value ?? 0))) reached = false;
          break;
        // Flat or percent heal. Receive and grant modifiers stack (1000 = ×1). No HP recorded: nothing changes.
        case 'gainHp': case 'gainHpPer': {
          // No HP recorded: the bar stays full, and the function still counts as having reached
          // its target (a later TriggeredFuncPosition keeps the priority-1 reading).
          if (!hasHp(t)) break;
          if (t.hp <= 0) { reached = false; break; }
          const base = f.type === 'gainHpPer' ? Math.floor(((liveMax(t) ?? 0) * (val.Value ?? 0)) / 1000) : (val.Value ?? 0);
          const grant = caster ? actionMod(caster, HEAL_GRANT, { self: allTraits(caster), op: allTraits(t) }) : 1;
          const receive = actionMod(t, HEAL_RECEIVE);
          this.heal(t, Math.floor(base * receive * grant));
          break;
        }
        // Absorb up to Value from each depend target, leaving them at least 1, then run that function.
        // The absorb itself is not multiplied by heal buffs (Laplace heal(), not gainHP()).
        case 'gainHpFromTargets': {
          const dep = val.DependFunc;
          const dv = val.DependFuncVals ?? {};
          if (!dep || !hasHp(t)) break;
          if (t.hp <= 0) { reached = false; break; }
          const from = this.targets(dep.target, t, chosen) ?? [];
          let gain = 0;
          for (const x of from) {
            if (!hasHp(x) || x.hp <= 0) continue;
            gain += Math.min(x.hp - 1, dv.Value ?? 0);
          }
          this.heal(t, gain);
          this.apply(t, { type: dep.type, target: dep.target, tvals: [], qtvals: [], traitVals: dep.traitVals ?? [], buff: null }, dv, chosen, source, false, true);
          break;
        }
        // lossHp / lossHpPer can kill. The Safe pair leaves 1 HP. damageValue can kill; damageValueSafe
        // does not. Chaldea sets isLethal = (funcType == damageValueSafe), the opposite of the names.
        case 'lossHp': case 'lossHpSafe': case 'lossHpPer': case 'lossHpPerSafe':
        case 'damageValue': case 'damageValueSafe': {
          if (!hasHp(t)) break;
          if (t.hp <= 0) { reached = false; break; }
          const percent = f.type === 'lossHpPer' || f.type === 'lossHpPerSafe';
          const amount = percent ? Math.floor(((liveMax(t) ?? 0) * (val.Value ?? 0)) / 1000) : (val.Value ?? 0);
          const namedLethal = f.type === 'lossHp' || f.type === 'lossHpPer' || f.type === 'damageValue';
          const waveClear = this.alive().length === 0 && val.EvenIfWinDie !== 1;
          this.loseHp(t, amount, { lethal: namedLethal && !waveClear, killer: caster });
          break;
        }
        case 'damage':
          this.skillStrike(caster, t, val);
          break;
        // Direct damage: accumulated damage × Value. Not a normal NP (no class, no random).
        case 'damageNpCounter':
          this.counterHit(caster, t, val);
          break;
        default:                     // stars, HP, debuff removal, ... don't change damage or NP (functionNotes says which it can't)
          break;
      }
      if (dupes) dupes.set(t, reached);
      // what reached it, for its functionedFunction (Chaldea receivedFunctionsList: only a function that worked on
      // it: ステンノ's charm resisted sets off no アズライール 境界に入る, share 91703)
      if (reached) this.receive(t, f);
    }
    if (list.some((t) => (t.buffs ?? []).some((b) => b.type === 'changeCommandCardType'))) {
      for (const t of list) this.syncDeck(t);
    }
    if (fieldHeld || holdsFieldBuff(list)) this.touchField();
    return death ? deathHit : reached;
  }

  /** A function that landed on `target`, for functionedFunction's trait filter. */
  receive(target, f) {
    if (!target || !f) return;
    if (!target.received) target.received = [];
    target.received.push({
      traits: [...(f.traitVals ?? []), ...(f.buff?.vals ?? [])],
      buffTraits: f.buff?.vals ?? [],
    });
  }

  /**
   * buffConvert, before the state is applied (Kukulkan, Aozaki Touko). The first matching
   * convert replaces the buff; its count is spent. The function's own values stay.
   */
  converted(holder, f, caster) {
    if (!f?.buff) return f;
    for (const b of holder?.buffs ?? []) {
      if (b.type !== 'buffConvert' || b.turns === 0 || b.count === 0 || !b.convert) continue;
      if ((b.self ?? []).length && !signedOk(b.self, allTraits(holder), b.and)) continue;
      if ((b.op ?? []).length && caster && !signedOk(b.op, allTraits(caster), b.and)) continue;
      const conv = b.convert;
      const incoming = f.buff;
      let index = -1;
      if (conv.type === 'buff') index = (conv.from ?? []).findIndex((id) => id === incoming.id);
      else if (conv.type === 'individuality') index = (conv.from ?? []).findIndex((id) => (incoming.vals ?? []).includes(id));
      if (index < 0) continue;
      const next = conv.buffs?.[index];
      if (!next) continue;
      if (b.count > 0) b.count -= 1;
      return { ...f, buff: { ...incoming, ...next, type: next.type } };
    }
    return f;
  }

  /** A substituteInstantDeath's skill, cast by its holder at whoever tried the death. */
  castSubstitute(holder, caster, id, lv) {
    const table = { ...funcTable(holder), ...(this.data?.quest?.funcSkills ?? {}) };
    const skill = table[id] ?? table[String(id)] ?? null;
    if (!skill) { this.note('unsupported', { what: holder.name ?? '', type: 'substituteSkill', skill: id }); return; }
    const aim = this.target;
    if (caster && !this.units.includes(holder)) holder.lastFoe = caster;
    this.cast(holder, skill, lv ?? 1, { label: skill.name });
    this.target = aim;
  }

  /** True when instant death kills `target`. */
  tryDeath(caster, target, f, val) {
    const force = f.type === 'forceInstantDeath' || (caster === target && val.ForceSelfInstantDeath === 1);
    // substituteInstantDeath (アズライール's 夜の死): its rates in the death's, and a skill cast in its place
    // (朝の死: her guts off) or when it is resisted (Chaldea instant_death.dart)
    const sub = force ? null : (target.buffs ?? []).find((b) => b.type === 'substituteInstantDeath' && b.turns !== 0 && b.count !== 0 && condOk(target, b)) ?? null;
    if (!force) {
      // an immunity under a condition (オルガナイザー's: not while 夜の死's trait 6031 is on) acts only then
      if ((target.buffs ?? []).some((b) => b.type === 'avoidInstantdeath' && b.turns !== 0 && b.count !== 0 && condOk(target, b))) return false;
      const deathRate = sub?.substituteRate ?? (val.IgnoreDeathRate === 1 ? 1000 : (typeof target.deathRate === 'number' ? target.deathRate : 1000));
      const functionRate = typeof val.Rate === 'number' ? val.Rate : 1000;
      const resist = sumBuffs(target, ['upResistInstantdeath']) - sumBuffs(target, ['upNonresistInstantdeath']);
      const grant = caster ? sumBuffs(caster, ['upGrantInstantdeath']) - sumBuffs(caster, ['downGrantInstantdeath']) : 0;
      const activation = Math.trunc(functionRate * (deathRate / 1000) * ((1000 + grant - resist - (sub?.substituteResist ?? 0)) / 1000));
      if (!lands(activation)) {
        if (sub?.resistSkill) this.castSubstitute(target, caster, sub.resistSkill, sub.resistLv);
        else if ((val.Rate ?? 1000) >= 1000) this.note('chance', { what: target.name ?? '', rate: activation / 10 });
        return false;
      }
      if (sub?.substituteSkill) {
        this.castSubstitute(target, caster, sub.substituteSkill, sub.substituteLv);
        return false;
      }
    }
    if (this.units.includes(target)) {
      if (!target.dead && hasHp(target)) {
        // HP on record: 0 HP, then guts gets its chance, as for any other death
        target.hp = 0;
        if (caster && caster !== target) target.lastFoe = caster;
        this.confirmDeath(target);
        return true;
      }
      if (!target.dead) {
        target.dead = true;
        this.died(target);
      }
    } else if (typeof target.hp === 'number' && target.hp > 0) {
      target.hp = 0;
      // an NP's instant-death kills, for its chain entry (the page shows them: no damage says it)
      this.deaths?.push(target);
    }
    this.noteKill(caster, target);
    return true;
  }

  /**
   * Battle-point cap: script.defaultMax (`max`), replaced by the first matching maxChange,
   * plus addMaxBattlePoint, minus subMaxBattlePoint, then held to maxLimit.
   */
  pointMax(unit, id) {
    const defs = unit?.svt?.battlePoints ?? unit?.battlePoints ?? [];
    const def = defs.find((p) => p.id === id);
    let max = typeof def?.max === 'number' ? def.max : null;
    const own = liveTraits(unit);
    for (const change of def?.maxChange ?? []) {
      const traits = change.traits ?? [];
      if (typeof change.value !== 'number' || !traits.some((t) => own.has(t))) continue;
      max = change.value;
      break;
    }
    for (const b of unit?.buffs ?? []) {
      if (b.turns === 0 || b.count === 0) continue;
      if (b.pointId != null && b.pointId !== id) continue;
      if (b.type === 'addMaxBattlePoint') max = (max ?? 0) + b.value;
      if (b.type === 'subMaxBattlePoint') max = (max ?? 0) - Math.abs(b.value);
    }
    if (max != null && typeof def?.maxLimit === 'number' && def.maxLimit > 0) max = Math.min(max, def.maxLimit);
    return max;
  }

  pointPhase(unit, id) {
    const defs = unit?.svt?.battlePoints ?? unit?.battlePoints ?? [];
    const def = defs.find((p) => p.id === id);
    const phases = def?.phases ?? [];
    const cur = unit?.points?.[id] ?? 0;
    let phase = 0;
    if (def?.percent) {
      const max = this.pointMax(unit, id) ?? 0;
      const pct = max > 0 ? Math.trunc((cur * 1000) / max) : 0;
      for (const p of phases) if ((p.value ?? 0) <= pct) phase = Math.max(phase, p.phase ?? 0);
    } else {
      for (const p of phases) if ((p.value ?? 0) <= cur) phase = Math.max(phase, p.phase ?? 0);
    }
    const maxPhase = phases.reduce((m, p) => Math.max(m, p.phase ?? 0), 0);
    return { phase: clamp(phase, 0, maxPhase || phase), maxPhase };
  }

  changePoints(unit, id, delta) {
    if (!unit || !id) return false;
    if (!unit.points) unit.points = {};
    const cur = unit.points[id] ?? 0;
    let next = cur + delta;
    const max = this.pointMax(unit, id);
    next = max == null ? (delta < 0 ? Math.max(next, 0) : next) : clamp(next, 0, max);
    unit.points[id] = next;
    return true;
  }

  /** damageNpCounter: floor(accumulation × Value / 1000) straight off HP. */
  counterHit(caster, target, val) {
    if (!target || typeof target.hp !== 'number') return;
    const damage = Math.trunc((caster?.accumulation ?? 0) * ((val.Value ?? 0) / 1000));
    const before = target.hp;
    target.hp -= damage;
    if (caster && target !== caster) {
      const floorHp = 0;
      const lost = Math.max(floorHp, before) - Math.max(floorHp, target.hp);
      const cap = target.maxHp ?? before;
      target.accumulation = Math.min(cap, Math.max(0, (target.accumulation ?? 0) + Math.max(0, lost)));
    }
    if (before > 0 && target.hp <= 0) this.noteKill(caster, target);
  }

  /** The killer's deadattackFunction, once per victim. */
  onKill(attacker, victim) {
    if (!victim || victim.killNoted) return;
    const gone = victim.dead || (typeof victim.hp === 'number' && victim.hp <= 0);
    if (!gone) return;
    victim.killNoted = true;
    if (attacker) this.fireSimple([attacker], 'deadattackFunction', victim);
  }

  /**
   * Cast one trigger type on `units`. No card-colour requirement. `opponent` is checked
   * against the buff's opponent traits. functionedFunction also needs its function traits.
   */
  fireSimple(units, type, opponent = null, extraOp = null) {
    let fired = false;                  // whether any trigger acted (Chaldea activateBuff's result)
    for (const unit of units ?? []) {
      if (!unit?.buffs) continue;
      // most units hold no trigger of this type: skip the trait sets for them
      if (!unit.buffs.some((b) => b.type === type && b.turns !== 0 && b.count !== 0)) continue;
      const selfTraits = new Set(allTraits(unit));
      if (type === 'damageFunction') {
        const np = this.npOf?.(unit);
        if (np) for (const id of [NP_TRAIT, ...(np.traits ?? [])]) if (id != null) selfTraits.add(id);
      }
      const opTraits = new Set([...(opponent ? allTraits(opponent) : []), ...(extraOp ?? [])]);
      const due = [];
      for (const b of unit.buffs) {
        if (b.type !== type || b.turns === 0 || b.count === 0) continue;
        if ((b.self ?? []).length && !signedOk(b.self, selfTraits, b.and)) continue;
        if ((b.op ?? []).length && !signedOk(b.op, opTraits, b.and)) continue;
        if (type === 'functionedFunction' && !this.functionedOk(unit, b)) continue;
        due.push(b);
      }
      for (const b of due) {
        this.castTrigger(unit, b);
        if (b.count > 0) b.count -= 1;
        fired = true;
      }
    }
    return fired;
  }

  /** Every actor's damage reckoning started over (Chaldea: each of nonnullActors clearReducedHp). */
  clearReducedAll() {
    for (const u of [...(this.units ?? []), ...(this.enemies ?? [])]) if (u) u.reducedHp = 0;
  }

  functionedOk(unit, buff) {
    const need = buff.targetFuncs;
    if (!need?.length) return true;
    return (unit.received ?? []).some((fn) => {
      if (!signedOk(need, new Set(fn.traits ?? []))) return false;
      if (buff.targetBuffs?.length) return signedOk(buff.targetBuffs, new Set(fn.buffTraits ?? []));
      return true;
    });
  }

  /** After an active skill or an NP: functionedFunction, then the received list is cleared. */
  fireFunctioned() {
    this.fireSimple([...this.front().filter(Boolean), ...this.alive()], 'functionedFunction');
    for (const u of [...this.units, ...this.enemies]) if (u) u.received = [];
  }

  /** Targets a skill's functions name, before it runs (skillTargetedBeforeFunction). */
  previewTargets(caster, skill, chosen) {
    const out = [];
    const seen = new Set();
    for (const f of skill?.functions ?? []) {
      if (f.team === 'enemy') continue;
      for (const t of this.targets(f.target, caster, chosen) ?? []) {
        if (t && !seen.has(t)) { seen.add(t); out.push(t); }
      }
    }
    return out;
  }

  /** An active skill: before, targeted-before, the skill, after, then functionedFunction.
   *  skillBefore can grant skillRankUp, so the skill is read again after that. */
  activeCast(caster, skill, level, opts) {
    if (caster) this.fireSimple([caster], 'skillBeforeFunction');
    const live = caster && skill?.num ? (skillOf(caster, skill.num) ?? skill) : skill;
    this.fireSimple(this.previewTargets(caster, live, opts?.chosen), 'skillTargetedBeforeFunction');
    this.cast(caster, live, level, opts);
    if (caster) {
      this.fireSimple([caster], 'skillAfterFunction');
      this.fireSimple([caster], 'skillAfterFunctionMainOnly');
    }
    this.fireFunctioned();
    return live;
  }

  /** reflectionFunction at the end of the player's turn, then the accumulated damage is cleared. */
  reflect() {
    for (const u of this.front().filter(Boolean)) {
      if (!(u.buffs ?? []).some((b) => b.type === 'reflectionFunction' && b.turns !== 0 && b.count !== 0)) continue;
      this.fireSimple([u], 'reflectionFunction');
      u.accumulation = 0;
    }
  }

  /** Command deck follows the first live changeCommandCardType, else the servant's own cards. */
  syncDeck(unit) {
    if (!unit?.baseDeck) return;
    const buff = (unit.buffs ?? []).find((b) => b.type === 'changeCommandCardType' && b.turns !== 0 && b.count !== 0);
    const type = buff ? String(buff.value) : null;
    unit.deck = type && CARD[Number(type)] ? unit.baseDeck.map(() => type) : unit.baseDeck.slice();
  }

  /**
   * Colour a command card actually is. While changeCommandCardType holds, the deck is that
   * one colour (Value 1/2/3 = Arts/Buster/Quick) and it replaces the colour written on the chain.
   * Extra is not a deck card.
   */
  commandColour(unit, colour) {
    if (colour === 'extra') return 'extra';
    if (!unit) return colour ?? null;
    this.syncDeck(unit);
    const buff = (unit.buffs ?? []).find((b) => b.type === 'changeCommandCardType' && b.turns !== 0 && b.count !== 0);
    if (!buff) return colour ?? null;
    return CARD[Number(unit.deck?.[0])] ?? CARD[Number(buff.value)] ?? colour ?? null;
  }

  /** Cast the skill id stored on a trigger buff (svt.funcSkills). Value2 is the skill level. */
  /** castTrigger, the buff's count taken by one when it acts (Chaldea BuffData.setUsed). */
  fireOnce(unit, buff) {
    if (this.castTrigger(unit, buff) && buff.count > 0) buff.count -= 1;
  }

  castTrigger(unit, buff) {
    if (buff.resting > 0) return false;             // IntervalTurn: resting since it last cast
    if (!usable(unit, buff)) {
      this.note('chance', { what: buff.source || unit?.name, rate: useRateOf(unit, buff) / 10 });
      return false;
    }
    const own = funcTable(unit);
    const table = buff.from && buff.from !== own ? { ...own, ...buff.from } : own;
    // the quest's own (its field AIs' triggers, on every servant) after the unit's
    const skill = table[buff.value] ?? table[String(buff.value)] ?? this.data.quest?.funcSkills?.[String(buff.value)] ?? null;
    if (!skill) {
      this.note('unsupported', { what: buff.source || unit?.name, type: buff.type, skill: buff.value });
      return false;
    }
    this.cast(unit, skill, clamp(buff.value2 || 1, 1, 10), {});
    if (buff.interval > 0) buff.resting = buff.interval;
    return true;
  }

  /**
   * The enemies' AI as the player's attack starts, after the chain is confirmed (Chaldea
   * SvtAiManager.reactionPlayerActionStart, which Laplace plays only for 冠位研鑽戦〔アサシン〕's アズライール:
   * the quest's svtAis).  Its target is the ally at (turn - 1) % 3; its rules by priority, then probability,
   * then idx; the first whose condition holds acts, a skill cast at that ally (any other act does nothing).
   * Turn 1 on that quest: 鷹の巣の洗礼, an instant death on the ally, ATK +30% when it doesn't land.
   */
  aiPlayerActionStart() {
    const ais = this.data.quest?.svtAis;
    if (!ais) return;
    for (const actor of this.alive()) {
      const ai = actor.ai != null ? ais[String(actor.ai)] : null;
      if (!ai) continue;
      const target = this.front()[((this.turnNo ?? 1) - 1) % 3] ?? null;
      const rules = (ai.rules ?? []).slice().sort((a, b) => b.priority - a.priority || b.probability - a.probability || a.idx - b.idx);
      for (const rule of rules) {
        if (!this.aiCondHolds(rule, actor, target)) continue;
        if (rule.act === 'skillId' && rule.skill) {
          this.aiFoe = target;
          try {
            this.cast(actor, rule.skill, rule.level ?? 1, { label: actor.name });
          } finally {
            this.aiFoe = undefined;
          }
        }
        break;
      }
    }
  }

  /** An AI rule's condition (Chaldea AiCondEvaluator): its traits all held, by whom it names; negative flips it. */
  aiCondHolds(rule, actor, target) {
    const vals = rule.vals ?? [];
    // no one there to check: holds (Chaldea checkSignedIndividualities2 with no traits to read)
    const held = (who, traits) => (who ? signedOk(vals, traits(who), true) : true);
    const front = this.front();
    let ok;
    switch (rule.cond) {
      // commonReleaseId holds: no enemy AI uses it.  终章's 砍树 releases are only in the field AIs' relatedAis
      // (the 空想別離 ladder, applyPillarWeaken); the nine pillar enemy AIs (404350, 404430–404500) gate their
      // openings on 空想別離's traits 10018–10024, every rule at probability 100 (Atlas JP, 2026-12-08)
      case 'none': case 'commonReleaseId': ok = true; break;
      case 'turn': ok = (this.turnNo ?? 1) === vals[0]; break;
      case 'checkSelfIndividuality': ok = held(actor, allTraits); break;
      case 'checkSelfBuffIndividuality': ok = held(actor, buffTraits); break;
      // 终章 openings: traits from 空想別離 buffs (AddIndividualty 10018–10024)
      case 'checkSelfBuffActiveAndPassiveIndividuality': ok = held(actor, buffTraits); break;
      case 'existIndividualityOpponentFront': ok = held(target ?? front[0], allTraits); break;
      case 'existIndividualityOpponentCenter': ok = held(target ?? front[1], allTraits); break;
      case 'existIndividualityOpponentBack': ok = held(target ?? front[2], allTraits); break;
      default: ok = false;
    }
    return rule.negative ? !ok : ok;
  }

  /**
   * Card-attack hooks whose ckSelfIndv this card and its servant meet (a colour, an NP card, a crit, or none asked).
   * `command` false skips commandattack* (those do not run on an NP). Once per card, not per hit.
   */
  fireAttackTriggers(unit, colour, when, enemy, { command = true, np = null, crit = false, main = true, used = null } = {}) {
    const trait = CARD_TRAIT[colour];
    if (!unit || trait == null) return;
    const types = when === 'before' ? TRIGGER_BEFORE : TRIGGER_AFTER;
    if (!unit.buffs.some((b) => types.includes(b.type))) return;
    // the card's traits as Chaldea's card has them: its colour, an NP's own (4007, 7021 one enemy,
    // 7022 every enemy...), a crit, the chain it plays in; and the servant's own and its buffs'
    const cardTraits = new Set([trait, ...(np ? [NP_TRAIT, ...(np.traits ?? [])] : [FACE_TRAIT]), ...(crit ? [CRIT_TRAIT] : []),
      ...(this.chainTraits ?? []), ...allTraits(unit)]);
    const opTraits = enemy ? new Set([...enemy.traits, ...buffTraits(enemy)]) : null;
    const due = [];
    for (const type of types) {
      if (!command && COMMAND_TRIGGER.has(type)) continue;
      if (!main && type.endsWith('MainOnly')) continue;
      for (const b of unit.buffs) {
        if (b.type !== type || b.turns === 0 || b.count === 0) continue;
        const selfIds = b.self ?? [];
        // its condition on the card and the servant (Chaldea checks these alone: a hook asking for an NP
        // card, 4007, and none for a colour fires on every NP, as 弓兵の試練's 弾幕交錯 does)
        if (!signedOk(selfIds, cardTraits, b.and)) continue;
        const opIds = b.op ?? [];
        if (opIds.length && !signedOk(opIds, opTraits, b.and)) continue;
        due.push(b);
      }
    }
    // the skills they cast aim at this enemy (Chaldea passes it as the opponent)
    const aim = this.target;
    if (enemy?.n != null && due.length) this.target = enemy.n;
    // `used`: the action's (an NP's) hooks, which take one count each once it is done, however many
    // enemies they fired on (Chaldea setUsed, then useBuffOnce as the action ends)
    for (const b of due) {
      this.castTrigger(unit, b);
      if (used) used.add(b);
      else if (b.count > 0) b.count -= 1;
    }
    this.target = aim;
  }

  /**
   * delayFunction uses logicTurn = Turn×2 and loses one per half-turn. Both half-turns fall at
   * the player's end of turn here (there is no enemy phase), so Turn 1 fires now and the skill
   * it casts is still up on the next turn.
   */
  tickDelays(unit) {
    // Only delays already on the servant tick this end of turn. A skill they cast
    // (changeCommandCardType, another delay) starts its own count afterwards.
    const mine = new Set(unit.buffs.filter((b) => b.type === 'delayFunction'));
    const fire = () => {
      const due = unit.buffs.filter((b) => mine.has(b) && b.logicTurn === 0);
      if (!due.length) return;
      unit.buffs = unit.buffs.filter((b) => !due.includes(b));
      for (const b of due) this.castTrigger(unit, b);
    };
    fire();
    for (let step = 0; step < 2; step += 1) {
      for (const b of mine) {
        if (b.logicTurn > 0) b.logicTurn -= 1;
      }
    }
    fire();
    this.syncDeck(unit);
  }
}
