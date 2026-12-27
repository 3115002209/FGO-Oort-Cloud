// 战斗模拟 (ui/core/sim.js): The attack: an NP fired (overcharge, its functions before and after), the damage and NP gain formulas, command
// cards, and the damage formula shown on the battle page (explain).

import { AOE_CARD, BUSTER_CHAIN, CARD, CARD_NUM, CARD_TRAIT, CARD_VALUE, cardHits, cardTable, clamp, CRIT_MOD, CRIT_TRAIT, FACE_TRAIT, has, NP_CARD_VALUE, NP_GAIN_VALUE, NP_TRAIT, NP_VALUE, npHit, POS_MOD, POWER_ACT, round2, signedOk, SPECIAL_TAKEN, STAR_CARD_VALUE, starHit } from './rules.js';
import { actionMod, actionValue, allTraits, anyBuff, attributeOf, boardDebuffValue, buffTraits, classOf, condOk, countBuffs, countTraits, gainGauge, growBuff, hpRatio, liveTraits, rateLands, setLive, sumBuffs } from './units.js';
import { npOfUnit } from './forms.js';

const ONE_RATES = { damage: 1, np: 1, star: 1 };
/** A card type's damage / NP / star rate (Atlas cardDetails as trimmed: permille, 1000 left off) on `n` targets: the
 *  first overwriteRates row that matches (Chaldea getOverwriteRate), else the type's own. */
function cardRateOf(row, n) {
  if (!row) return ONE_RATES;
  const hit = (row.by ?? []).find((o) => (o.cond === 'equal' && n === o.n) || (o.cond === 'below' && n <= o.n) || (o.cond === 'above' && n >= o.n));
  const src = hit ?? row;
  return { damage: (src.damage ?? 1000) / 1000, np: (src.np ?? 1000) / 1000, star: (src.star ?? 1000) / 1000 };
}

export class AttackMethods {
  /** The NP `unit` fires now: the latest live tdTypeChange, else the NP of the live transform form. */
  npOf(unit) {
    return npOfUnit(unit);
  }

  /** One NP: its effects in order, the damage among them; returns what it did. */
  fireNp(unit, oc) {
    setLive(this);
    // An NP aims at whoever is still standing. The next command card may too.
    this.streak = null;
    const np = this.npOf(unit);
    const out = { kind: 'np', place: unit.place, name: unit.name, card: CARD[Number(np?.card)] ?? null, td: np?.id, oc, targets: [], refund: 0 };
    if (!this.canAct(unit)) { out.skipped = 'stun'; return out; }
    if (this.npSealed(unit) || this.cardSealed(unit, out.card ?? 'buster')) { out.skipped = 'npSeal'; return out; }
    if (!np) { out.noData = true; return out; }
    const spent = Math.round(unit.gauge * 100);
    unit.gauge = 0;
    // an NP starts the enemies' damage reckoning over (Chaldea clearReducedHp)
    for (const e of this.enemies ?? []) e.reducedHp = 0;
    this.consumedNp = spent;
    const prior = unit.buffs.slice();
    const lv = unit.npLevel;
    const cardName = CARD[Number(np.card)] ?? null;
    // the card hooks run inside the damage (Chaldea Damage.damage): attack-before as the first damage
    // function of a run starts, after the NP's own buffs before it (its 必中 counts: 雕之眼), and
    // attack-after once the last one of the run is done, before the NP's effects after it.  An NP
    // without damage runs none.
    const isDamage = (g) => Boolean(g?.type?.startsWith('damageNp'));
    // once for each enemy the NP hits (Chaldea: each target its turn, the MainOnly ones for the aimed one only)
    // the aimed enemy as the run starts: the after hooks still run on the enemies it killed (Chaldea runs them
    // for each target hit, dead or not: クロエ〔アヴェンジャー〕's 完成原稿 after an NP clears the wave)
    let aimedAtStart = null;
    const hooksUsed = new Set();
    // the once-only buffs its hits use, spent when the NP is done (Chaldea _useBuffOnce after the action):
    // every damage function of it gets them (陳宮's two hits, the Arts chain's NP +20%: share 97596)
    const npUsed = new Set();
    const hooks = (when, hit) => {
      if (when === 'before') aimedAtStart = this.aimed();
      const main = aimedAtStart ?? this.aimed();
      if (!cardName || !main) return;
      for (const foe of hit.includes(main) ? [main, ...hit.filter((e) => e !== main)] : hit) {
        this.fireAttackTriggers(unit, cardName, when, foe, { command: false, np, main: foe === main, used: hooksUsed });
      }
    };
    // an NP trigger's own condition, on the servant and its NP's traits (Chaldea fetchSelfTraits:
    // getCurrentNP().getIndividuality(), its kind among them: 冠位研鑽戦〔ライダー〕's 凪の訪れ, 7020, after a
    // support NP only)
    const npSelf = new Set([...allTraits(unit), NP_TRAIT, ...(np?.traits ?? [])]);
    const npHook = (b) => b.turns !== 0 && b.count !== 0 && (!(b.self?.length) || signedOk(b.self, npSelf, b.and));
    // treasureDeviceBeforeFunction / npattackPrevBuff: their skill is cast as the NP starts
    for (const b of unit.buffs.filter((x) => (x.type === 'treasureDeviceBeforeFunction' || x.type === 'npattackPrevBuff') && npHook(x))) {
      this.castTrigger(unit, b);
      if (b.count > 0) b.count -= 1;
    }
    let landed = false;
    // its one-enemy effects stay on the enemy aimed as it starts, dead or not, until the action is over (Laplace
    // removes the dead after the action: share 68376, 徐福(Avenger)'s instant death after its damage killed カリ・サンガ
    // is hers, not the 亡者 beside her)
    this.npTarget = this.aimed();
    this.deaths = [];
    // each function's result, for a later one that holds only if it worked (TriggeredFuncPosition, as a skill's:
    // 徐福's ATK up after her instant death, 80%, not counted on: share 68376, as Laplace's, where it didn't land)
    const results = [];
    for (const [i, f] of np.functions.entries()) {
      const vals = oc > 1 && f[`svals${oc}`] ? f[`svals${oc}`] : f.svals;
      const val = vals?.[lv - 1] ?? vals?.[0] ?? {};
      results[i] = false;
      // a function for some quests only (funcquestTvals): its field traits, as a skill's (特拉洛克's NP gain +20% and
      // charge on a 2039 field; share 39282's quest has 2038 and 2073, and Laplace leaves both out)
      if (f.qtvals?.length && !has(f.qtvals, this.fieldTraits())) { landed = false; continue; }
      const pos = val.TriggeredFuncPosition ?? (f.svals?.[0] ?? {}).TriggeredFuncPosition;
      if (pos > 0 && !results[pos - 1]) { landed = false; continue; }
      if (pos < 0 && results[-pos - 1]) { landed = false; continue; }
      const all = val.TriggeredFuncPositionAll ?? (f.svals?.[0] ?? {}).TriggeredFuncPositionAll;
      if (all > 0 && !results[all - 1]) { landed = false; continue; }
      if (all < 0 && results[-all - 1]) { landed = false; continue; }
      if (isDamage(f)) {
        if (!rateLands(val)) {
          this.note('chance', { what: np.name, rate: (val.Rate ?? 0) / 10 });
          landed = false;
          continue;
        }
        const hit = f.target === 'enemyAll' ? this.alive() : [this.aimed()].filter(Boolean);
        if (!hit.length) { out.noTarget = true; landed = false; continue; }
        if (!isDamage(np.functions[i - 1])) hooks('before', hit);
        if (f.type === 'damageNpCounter') {
          for (const e of hit) {
            const before = e.hp;
            this.counterHit(unit, e, val);
            out.targets.push({
              n: e.n, name: e.name, damage: Math.max(0, before - e.hp), hpBefore: before, hpAfter: e.hp,
              killed: e.hp <= 0 && before > 0, np: 0,
            });
          }
          landed = true;
          results[i] = true;
          if (!isDamage(np.functions[i + 1])) hooks('after', hit);
          continue;
        }
        if (!['damageNp', 'damageNpPierce', 'damageNpIndividual', 'damageNpStateIndividualFix', 'damageNpIndividualSum',
              'damageNpHpratioLow', 'damageNpHpratioHigh', 'damageNpRare', 'damageNpSafe', 'damageNpAndOrCheckIndividuality',
              'damageNpBattlePointPhase'].includes(f.type)) {
          this.note('unsupported', { what: np.name, type: f.type });
        }
        const from = out.targets.length;
        for (const e of hit) out.targets.push(this.damage(unit, np, f, val, e, npUsed));
        this.takeRefund(unit, out.targets.slice(from));           // each enemy's hits in turn, hit by hit
        out.refund = round2(out.targets.reduce((sum, x) => sum + x.np, 0));
        // its hits' stars, the next turn's as a card's (Chaldea: an NP's hits drop them too)
        out.stars = round2(out.targets.reduce((sum, x) => sum + (x.stars ?? 0), 0));
        landed = true;
        if (!isDamage(np.functions[i + 1])) hooks('after', hit);
      } else {
        landed = this.apply(unit, f, val, null, np.name, false, landed);
      }
      results[i] = !!landed;
    }
    this.npTarget = null;
    if (this.deaths.length) out.deaths = this.deaths.map((e) => ({ n: e.n, name: e.name }));
    this.deaths = null;
    // treasureDeviceAfterFunction / MainOnly: on the NP user once the NP is done (NP back from a CE, リリス)
    for (const b of unit.buffs.filter((x) => (x.type === 'treasureDeviceAfterFunction' || x.type === 'treasureDeviceAfterFunctionMainOnly') && npHook(x))) {
      this.castTrigger(unit, b);
      if (b.count > 0) b.count -= 1;
    }
    // treasureDevicePostAfterFunction: every on-field actor, with FunctionTriggerActorTargetFlag
    // (Chaldea activateBuffs: Self / PartyOtherAll+PartyOther / OpponentsAll+Opponents). ソロモン's
    // 指輪 (PartyOtherAll + ckOpIndv classCaster) refunds NP when another Caster ally NPs.
    const npOpTraits = allTraits(unit);
    const actors = [...this.front().filter(Boolean), ...this.alive()];
    const flagOf = (holder) => (holder === unit ? 1 : ((holder.ally === unit.ally) ? (8 | 2) : (16 | 4)));
    for (const holder of actors) {
      for (const b of holder.buffs) {
        if (b.type !== 'treasureDevicePostAfterFunction' || b.turns === 0 || b.count === 0) continue;
        if (b.self?.length && !signedOk(b.self, allTraits(holder), b.and)) continue;
        if (b.op?.length && !signedOk(b.op, npOpTraits, b.and)) continue;
        // Chaldea: required = first flag bit of FunctionTriggerActorTargetFlag; must be in actorTargetFlag
        if (b.actorFlag != null) {
          const required = b.actorFlag & -b.actorFlag;
          if (!required || !(flagOf(holder) & required)) continue;
        }
        this.castTrigger(holder, b);
        if (b.count > 0) b.count -= 1;
      }
    }
    for (const b of hooksUsed) if (b.count > 0) b.count -= 1;
    for (const b of npUsed) if (b.count > 0) b.count -= 1;
    this.fireFunctioned();
    this.consumedNp = null;
    this.progressSelf(unit, prior);
    return out;
  }

  /**
   * The buff terms of one attack on one enemy, gathered as Chaldea's damage.dart does with the
   * game's action list (NiceBuffList.ActionList: which buff types raise or lower each term).
   * Values are modifiers (1000 = 1.0 → 1). Power, crit, NP, special and card up are each capped by
   * the buffs' own maxRate (actionMod / actionValue); ATK and DEF keep their existing clamps.
   */
  mods(unit, enemy, card, used, { np = false, crit = false, pierce = false, npTraits = null } = {}) {
    // the card's traits (its colour, an NP's, a crit's 4100) count on both sides: an enemy's debuff may name
    // them as its own condition or as the attacker's (カズラドロップ's 迅 / 暴击耐性下降: ckOpIndv 4003 / 4100,
    // share 80224, which the sim missed while the card was only on the enemy's side and a crit nowhere)
    // the NP's own traits too (4101 every enemy / 4102 one enemy): 终章 空想別離's 防御力ダウン〔全体攻撃宝具〕
    // (downDefence, op 4101) only lowers DEF against an AoE NP
    const card3 = [CARD_TRAIT[card], np ? NP_TRAIT : FACE_TRAIT, ...(crit ? [CRIT_TRAIT] : []),
      ...(np ? (npTraits ?? []) : [])];
    const selfTraits = new Set([...card3, ...liveTraits(unit)]);
    const opTraits = allTraits(enemy);
    const mine = { self: selfTraits, op: opTraits, opponent: enemy, used };
    const theirs = { self: new Set([...card3, ...allTraits(enemy)]), op: new Set([...card3, ...liveTraits(unit)]), opponent: unit, used };
    const up = (holder, plus, minus, how) => (sumBuffs(holder, plus, how) - sumBuffs(holder, minus, how)) / 1000;
    // pierceDefence buffs carry no Value (all 22 in Atlas): held, not summed
    const pierces = pierce || anyBuff(unit, ['pierceDefence'], mine);
    // 被ダメージカット貫通 (pierceSubdamage, 静希草十郎): the enemy's damage cut doesn't count, its damage taken up does
    const piercesCut = anyBuff(unit, ['pierceSubdamage'], mine);
    const cardAtk = actionValue(unit, POWER_ACT.commandAtk, mine);
    const cardDef = actionValue(enemy, POWER_ACT.commandDef, theirs);
    const atk = actionValue(unit, POWER_ACT.atk, mine);
    // an anti-defence attack (damageNpPierce, pierceDefence) ignores DEF up, but DEF down still counts
    const def = actionValue(enemy, pierces ? POWER_ACT.defencePierce : POWER_ACT.defence, theirs);
    const powerAtk = actionValue(unit, POWER_ACT.damage, mine) + actionValue(unit, POWER_ACT.damageIndividuality, mine)
      + actionValue(unit, POWER_ACT.damageIndividualityActiveonly, mine);
    const powerDef = actionValue(enemy, POWER_ACT.damageDef, theirs);
    const critAtk = crit ? actionValue(unit, POWER_ACT.criticalDamage, mine) : 0;
    const critDef = crit ? actionValue(enemy, POWER_ACT.criticalDamageDef, theirs) : 0;
    const npAtk = np ? actionValue(unit, POWER_ACT.npdamage, mine) : 0;
    const npDef = np ? actionValue(enemy, POWER_ACT.npdamageDef, theirs) : 0;
    const plusAtk = sumBuffs(unit, ['addDamage'], mine) - sumBuffs(unit, ['subDamage'], mine);
    const plusDef = sumBuffs(enemy, ['addSelfdamage'], theirs) - (piercesCut ? 0 : sumBuffs(enemy, ['subSelfdamage'], theirs))
      + actionValue(enemy, SPECIAL_TAKEN, theirs);
    return {
      // each side's per-mille as Chaldea's DamageParameters keeps it (calculateDamage subtracts them itself)
      raw: { atk, def, cardAtk, cardDef, powerAtk, powerDef, critAtk, critDef, npAtk, npDef, plusAtk, plusDef,
        // a hit's stars (Chaldea StarParameters, starHit)
        starAtk: actionValue(unit, POWER_ACT.commandStarAtk, mine), starDef: actionValue(enemy, POWER_ACT.commandStarDef, theirs),
        starGen: actionValue(unit, POWER_ACT.criticalPoint, mine), starTaken: actionValue(enemy, POWER_ACT.criticalStarDamageTaken, theirs) },
      cardUp: (cardAtk - cardDef) / 1000,
      cardNpUp: up(unit, ['upCommandall', 'upCommandnp'], ['downCommandall', 'downCommandnp'], mine)
        - up(enemy, ['upDefencecommandall', 'upDefenceCommandnp'], ['downDefencecommandall', 'downDefenceCommandnp'], theirs),
      atkUp: (atk - 1000) / 1000,
      defUp: (def - 1000) / 1000,
      // each action is capped on its own, then added (Laplace getSpecificDamage + damageDef)
      power: powerAtk / 1000 - powerDef / 1000,
      critPower: (critAtk - critDef) / 1000,
      npPower: (npAtk - npDef) / 1000,
      special: actionMod(unit, POWER_ACT.damageSpecial, mine),
      specialDef: up(enemy, ['upSpecialdefence'], ['downSpecialdefence'], theirs),
      // flat: the attacker's damage plus, and what the enemy takes more or less
      plus: plusAtk + plusDef,
      gainUp: up(unit, ['upDropnp'], ['downDropnp'], mine),
      hits: Math.max(1, ...(unit.buffs ?? []).filter((b) => b.type === 'multiattack' && b.turns !== 0 && b.count !== 0).map((b) => (used?.add(b), b.value || 1))),
      classRate: (this.rules.rates?.[classOf(unit)] ?? 1000) / 1000,
      affinity: this.affinity(unit, enemy),
      attribute: (this.rules.attributes?.[attributeOf(unit)]?.[attributeOf(enemy)] ?? 1000) / 1000,
    };
  }

  /**
   * Class affinity of `unit` attacking `enemy` (×1): the game's table, then any
   * overwriteClassRelation on either (AUTOPLAN B5): the attacker's atkSide and the defender's
   * defSide, {attacker class: {defender class: {damageRate, type}}}.  overwriteForce sets it;
   * overwriteMoreThanTarget lowers it to the rate when above, overwriteLessThanTarget raises it
   * to the rate when below (Chaldea's reading).
   */
  affinity(unit, enemy) {
    const a = classOf(unit);
    const d = classOf(enemy);
    let rate = this.rules.classes?.[a]?.[d] ?? 1000;
    const over = (x) => {
      if (!x || typeof x.damageRate !== 'number') return;
      if (x.type === 'overwriteForce') rate = x.damageRate;
      else if (x.type === 'overwriteMoreThanTarget') rate = Math.min(rate, x.damageRate);
      else if (x.type === 'overwriteLessThanTarget') rate = Math.max(rate, x.damageRate);
    };
    for (const b of unit.buffs ?? []) if (b.type === 'overwriteClassRelation' && b.turns !== 0 && b.count !== 0) over(b.relation?.atkSide?.[a]?.[d]);
    for (const b of enemy.buffs ?? []) if (b.type === 'overwriteClassRelation' && b.turns !== 0 && b.count !== 0) over(b.relation?.defSide?.[a]?.[d]);
    return rate / 1000;
  }

  /**
   * One attack's damage as Chaldea's calculateDamage (battle_utils.dart) works it out, as the game does: each term
   * a per-mille value made a 32-bit float (0.001 × value), every step rounded to 32 bits in its order (Math.fround),
   * then floored.  `first` the first card's bonus, `value` the card's value at its place (an NP's at place 1),
   * `rate` the NP's damage (or a card's 1 × the AoE rate), `special` its rate against the target, `hits` the
   * hit percentages' sum, `chain` a Buster chain's ATK × 0.2.
   */
  damageOf(unit, m, { first = 0, value = 1, rate = 1, special = 1, crit = false, extraMod = 1, hits = 100, atkPlus = 0, chain = false, cardCap = null } = {}) {
    const f = Math.fround;
    const pm = (x) => Math.round(x * 1000);                       // a modifier back to its per-mille
    const mod = (v) => f(0.001 * v);                              // toModifierFloat
    const mul = (...xs) => xs.reduce((a, b) => f(a * b));
    const r = m.raw;
    const attack = f(unit.atk + atkPlus);
    let cardFactor = f(f(f(1) + mod(r.cardAtk)) - mod(r.cardDef));        // each with its base 1000 (POWER_ACT)
    cardFactor = cardCap ? f(clamp(cardFactor, cardCap[0], cardCap[1])) : f(Math.max(0, cardFactor));
    const cardTerm = f(mod(pm(first)) + f(mod(pm(value)) * cardFactor));
    const atkTerm = f(Math.max(0, f(f(f(1) + mod(r.atk)) - mod(r.def))));
    const specialDefTerm = f(Math.max(0, f(f(1) - mod(pm(clamp(m.specialDef, -4, 1))))));
    const powerTotal = f(mod(r.powerAtk) - mod(r.powerDef));
    const critTotal = crit ? f(mod(r.critAtk) - mod(r.critDef)) : 0;
    const npTotal = f(mod(r.npAtk) - mod(r.npDef));
    const powerTerm = f(Math.max(0.001, f(f(f(f(1) + powerTotal) + critTotal) + npTotal)));
    const specialTerm = f(Math.max(0.001, f(f(1) + mod(pm(m.special)))));
    const total = mul(attack, f(mod(pm(rate)) * mod(1000)), cardTerm, mod(pm(m.classRate)), mod(pm(m.affinity)), mod(pm(m.attribute)),
      mod(pm(this.random)), mod(230), atkTerm, crit ? mod(pm(CRIT_MOD)) : f(1), mod(pm(extraMod)), specialDefTerm, powerTerm, specialTerm,
      mod(pm(special)), f(hits / 100));
    const chainMod = chain ? f(mod(pm(BUSTER_CHAIN)) * attack) : 0;
    return Math.floor(Math.max(0, f(f(f(total + f(r.plusAtk)) + f(r.plusDef)) + chainMod)));
  }

  /** The NP's extra damage rate against this enemy (Chaldea damage.dart: specificAttackRate). */
  specialRate(unit, enemy, f, val, np) {
    const corr = (val.Correction ?? 1000) / 1000;
    switch (f.type) {
      case 'damageNpIndividual':
        return val.Target != null && allTraits(enemy).has(val.Target) ? corr : 1;
      case 'damageNpStateIndividualFix':           // the enemy's buffs (burn, curse, ...), not its own traits
        return val.Target != null && buffTraits(enemy).has(val.Target) ? corr : 1;
      case 'damageNpIndividualSum': {
        // Target 1 counts on the enemy, else on the attacker; each buff counts, so stacks add up.
        // No match: no bonus at all (not Value2).
        const who = val.Target === 1 ? enemy : unit;
        const list = val.TargetList ?? [];
        let count = countBuffs(who, list) + countTraits(who, list);
        if (count <= 0) return 1;
        if (val.ParamAddMaxCount > 0) count = Math.min(count, val.ParamAddMaxCount);
        return ((val.Value2 ?? 1000) + count * (val.Correction ?? 0)) / 1000;
      }
      case 'damageNpRare': {
        const who = val.Target === 1 ? unit.svt : enemy;
        return (val.TargetRarityList ?? []).includes(who?.rarity) ? corr : 1;
      }
      case 'damageNpAndOrCheckIndividuality': {
        const lists = val.AndOrCheckIndividualityList ?? (val.AndCheckIndividualityList ? [val.AndCheckIndividualityList] : null);
        if (!lists) { this.note('unsupported', { what: np.name, type: f.type }); return 1; }      // trimmed before the lists were kept
        if (lists.every((x) => !x?.length)) return corr;
        const own = allTraits(enemy);
        return lists.some((x) => x?.length && x.every((id) => own.has(id))) ? corr : 1;
      }
      case 'damageNpBattlePointPhase': {
        const id = val.Target ?? 0;
        const { phase } = this.pointPhase(unit, id);
        const listed = val.DamageRateBattlePointPhase ?? [];
        const specified = listed.find((p) => (p.battlePointPhase ?? p.phase) === phase);
        if (specified && typeof specified.value === 'number') return specified.value / 1000;
        return ((val.Value2 ?? 1000) + (val.Correction ?? 0) * phase) / 1000;
      }
      default:
        return 1;
    }
  }

  damage(unit, np, f, val, enemy, used) {
    if (unit && enemy) { unit.lastFoe = enemy; enemy.lastFoe = unit; }
    const card = CARD[Number(np.card)] ?? 'buster';
    const m = this.mods(unit, enemy, card, used, { np: true, pierce: f.type === 'damageNpPierce', npTraits: np?.traits });
    const special = this.specialRate(unit, enemy, f, val, np);
    // HP-ratio NPs: High is current/max × Target, Low is the rest. Unset HP is a full bar.
    const ratio = hpRatio(unit);
    const high = f.type === 'damageNpHpratioHigh' ? Math.trunc(ratio * (val.Target ?? 0)) : 0;
    const low = f.type === 'damageNpHpratioLow' ? Math.trunc((1 - ratio) * (val.Target ?? 0)) : 0;
    const rate = ((val.Value ?? 0) + high + low) / 1000;
    const base = np.hits?.length ? np.hits : [100];
    const sum = base.reduce((a, h) => a + h, 0) || 100;
    let total = this.damageOf(unit, m, { value: NP_VALUE[card], rate, special, hits: sum });
    total = this.fixedTaken(enemy, total);
    if (this.attackStopped(unit, enemy, card)) total = 0;
    else if (f.type === 'damageNpSafe' && enemy.hp > 0 && total >= enemy.hp) total = enemy.hp - 1;
    const npRate = Number(np.gain?.np?.[unit.npLevel - 1] ?? np.gain?.np?.[0] ?? 0);
    const formula = this.explain ? this.formulaOf(unit, enemy, m, card, {
      np: true, what: np.name, value: NP_VALUE[card], rate, special, hits: sum / 100, total, type: f.type,
    }) : undefined;
    this.receive(enemy, f);
    // an NP's stars too, as a card's at place 1 with no first-card bonus and no crit (Chaldea calculateStar, isNp)
    const star = { starGen: Number(unit.svt?.starGen ?? 0), correction: Math.round(STAR_CARD_VALUE[card][0] * 1000), raw: m.raw,
      enemyRate: enemy.starRate ?? 0 };
    const r = this.hitAll(enemy, total, base, m.hits, (over) => npHit(npRate, NP_GAIN_VALUE[card] * clamp(1 + m.cardNpUp, 0, 5), enemy, m.gainUp, over, false),
      (over) => starHit({ ...star, over }));
    if (r.killed) this.noteKill(unit, enemy);
    this.fireDamage(enemy, unit, card);
    return { ...r, special: special !== 1 ? special : undefined, ...(formula ? { formula } : {}) };
  }

  /**
   * Deal `total` over the hits (each split repeated `times` for multiattack, the last taking what is
   * left), with the per-hit NP gain from gainOf(overkill). Overkill is HP below 0 after the hit.
   */
  hitAll(enemy, total, base, times, gainOf, starOf = null, { command = false } = {}) {
    const hits = base.flatMap((h) => Array(times).fill(h));
    // a command card's hit is also overkill once the damage the enemy has taken since the last NP
    // started passes the HP it has left (the game's own reckoning: Chaldea isBuggedOverkill, reducedHp)
    const taken = enemy.reducedHp ?? 0;
    const sum = hits.reduce((a, h) => a + h, 0) || 1;
    const before = enemy.hp;
    let left = total;
    let gain = 0;
    const gains = [];
    let stars = 0;
    hits.forEach((h, i) => {
      const part = i === hits.length - 1 ? left : Math.floor((total * h) / sum);
      left -= part;
      enemy.hp -= part;
      const over = enemy.hp < 0 || (command && taken > enemy.hp);
      const g = gainOf(over);
      gain += g;
      gains.push(g);
      if (starOf) stars += starOf(over);
    });
    enemy.reducedHp = taken + total;
    return { n: enemy.n, name: enemy.name, damage: total, hpBefore: before, hpAfter: enemy.hp, killed: enemy.hp <= 0 && before > 0,
             np: round2(gain), gains, stars: starOf ? round2(stars) : undefined };
  }

  /**
   * The attacker's gauge takes each target's hits in turn, hit by hit, as Chaldea's changeNP: held to the NP
   * level's cap (100 / 200 / 300%), a hit that reaches 99% making it 100%.  Each target's `np` becomes what it
   * added (Laplace's npGains: an NP1 servant's refund past 100% isn't counted, share 16883's 卫宫); the refund
   * is their sum.
   */
  takeRefund(unit, targets) {
    for (const x of targets) {
      const gains = x.gains ?? [x.np];
      delete x.gains;
      if (unit?.gauge == null) continue;
      let got = 0;
      for (const g of gains) {
        const before = unit.gauge;
        gainGauge(unit, g);
        got += unit.gauge - before;
      }
      x.np = round2(got);
    }
    return round2(targets.reduce((sum, x) => sum + x.np, 0));
  }

  /** One known command card (or Brave Extra). Extra is AoE while 人理的守护者 holds; otherwise the aimed enemy. */
  fireCard(unit, colour, slot, { firstAtk = 0, busterChain = false, crit = false, extraMod = 1, firstNp = 0, firstStar = 0, index = null } = {}) {
    setLive(this);
    const out = {
      kind: colour === 'extra' ? 'extra' : 'card', place: unit.place, name: unit.name, card: colour, slot,
      crit: crit || undefined, targets: [], refund: 0, stars: 0,
    };
    if (!this.canAct(unit) || this.cardSealed(unit, colour)) { out.skipped = 'stun'; return out; }
    const code = colour === 'extra' ? null : this.codeOf(unit, index);
    if (code) { out.code = code.name; out.index = index; }
    const num = CARD_NUM[colour] ?? -1;
    const turned = this.aoeCards(unit).has(num);
    const own = unit.svt?.cardRates;
    const row = own ? own[String(turned ? AOE_CARD + num : num)] ?? null : null;
    const spread = turned || !!row?.all;
    // An all-enemies card (人理的守护者 Extra) drops the streak and hits the living.
    if (spread) this.streak = null;
    const enemy = spread ? this.aimed() : this.commandTarget(unit);
    const foes = spread ? this.alive() : [enemy].filter(Boolean);
    if (!foes.length) { out.noTarget = true; return out; }
    // The card type's own rates (Chaldea cardDetail, overwriteRates by the number of targets): Phantasmoon's
    // all-enemies Extra (104) is at 500 even on one enemy (share 56732), U-奥尔加玛丽's at 1000 on one and 500 on
    // more (88398).  A trim from before cardRates: half on two or more.
    const rates = own ? cardRateOf(row, foes.length)
      : spread && foes.length > 1 ? { damage: 0.5, np: 0.5, star: 0.5 } : { damage: 1, np: 1, star: 1 };
    // its command code's buffs hold while it attacks
    const coded = code ? this.codeOn(unit, index) : [];
    // Buffs already on the servant when the card starts. Ones this card's triggers grant
    // stay at their base value until a later action.
    const prior = unit.buffs.slice();
    this.fireAttackTriggers(unit, colour, 'before', foes[0], { crit });
    const used = new Set();
    for (const foe of foes) {
      out.targets.push(this.cardDamage(unit, colour, slot, foe, used, { firstAtk, busterChain, crit, extraMod, firstNp, firstStar, rates, index }));
    }
    for (const b of used) b.count -= 1;
    // the card's NP is in the gauge hit by hit before its after-attack triggers act (Chaldea damage: changeNP per
    // hit; 千子村正's 焔 +10% after the card, share 74441: before, it filled the gauge first and the cap cut the refund)
    out.refund = this.takeRefund(unit, out.targets);
    this.fireAttackTriggers(unit, colour, 'after', foes[0], { crit });
    this.progressSelf(unit, prior);
    if (coded.length) unit.buffs = unit.buffs.filter((b) => !coded.includes(b));
    out.stars = round2(out.targets.reduce((sum, x) => sum + (x.stars ?? 0), 0));
    return out;
  }

  /**
   * Command-card / Extra damage, Chaldea's calculateDamage: ATK × (first-card bonus + card value at its
   * position × (1 + card up)) × class, affinity, attribute × random × 0.23 × (1 + ATK − DEF) × crit
   * × Extra × (1 − special DEF) × (1 + power + crit power) + damage plus + Buster chain's ATK × 0.2.
   */
  cardDamage(unit, colour, slot, enemy, used, { firstAtk = 0, busterChain = false, crit = false, extraMod = 1, firstNp = 0, firstStar = 0, rates = ONE_RATES, index = null } = {}) {
    if (unit && enemy) { unit.lastFoe = enemy; enemy.lastFoe = unit; }
    const card = colour;
    const m = this.mods(unit, enemy, card, used, { crit });
    const posMod = card === 'extra' ? 1 : (POS_MOD[slot] ?? 1);
    // the card's own strengthening (Chaldea cardStrengthen: ATK added for this card alone, a Buster chain's 20% of it too)
    const atkPlus = card === 'extra' || index == null ? 0 : Math.max(0, Number(unit.set?.strengthens?.[index]) || 0);
    const chainFlat = busterChain && card === 'buster' ? (unit.atk + atkPlus) * BUSTER_CHAIN : 0;
    const base = cardHits(unit, card);
    const sum = base.reduce((a, h) => a + h, 0) || 100;
    let total = this.damageOf(unit, m, { first: firstAtk, value: CARD_VALUE[card] * posMod, crit, extraMod, rate: rates.damage, hits: sum, atkPlus, chain: chainFlat > 0 });
    total = this.fixedTaken(enemy, total);
    if (this.attackStopped(unit, enemy, card)) total = 0;
    const formula = this.explain ? this.formulaOf(unit, enemy, m, card, {
      value: CARD_VALUE[card], first: firstAtk, pos: posMod, rate: rates.damage, crit, extraMod, hits: sum / 100, chainFlat, total, atkPlus,
    }) : undefined;
    const np = this.npOf(unit);
    const rate = Number(np?.gain?.[card]?.[unit.npLevel - 1] ?? np?.gain?.[card]?.[0] ?? 0);
    // the first-card bonus is added to the card term, then the servant's NP rate multiplies both
    const npCoeff = firstNp + cardTable(NP_CARD_VALUE, card, slot) * clamp(1 + m.cardNpUp, 0, 5);
    const star = { starGen: Number(unit.svt?.starGen ?? 0), first: Math.round(firstStar * 1000),
      correction: Math.round(cardTable(STAR_CARD_VALUE, card, slot) * 1000), raw: m.raw, enemyRate: enemy.starRate ?? 0, crit, dropRate: rates.star };
    // the card type's NP and star rates with its damage rate (Atlas cardDetails: attackNpRate, dropStarRate)
    const hit = this.hitAll(enemy, total, base, m.hits,
      (over) => npHit(rate, npCoeff * rates.np, enemy, m.gainUp, over, crit),
      // expected stars: the drop rate (1 = one star), at most 3 a hit with an overkill's 0.3 (Chaldea calculateStar)
      (over) => starHit({ ...star, over }),
      { command: true });
    if (hit.killed) this.noteKill(unit, enemy);
    this.fireDamage(enemy, unit, card);
    return formula ? { ...hit, formula } : hit;
  }

  /**
   * Every term of one hit's damage, as damageOf() multiplies them (the battle page shows it; in doubles here, so a product of them may be a unit off `total`):
   * {np, what, atk, rate, card: {first, value, pos, up, term}, classRate, affinity, affinityBase,
   * attribute, random, atkUp, defUp, atkDef, crit, extraMod, specialDef, power, critPower, npPower,
   * powerTerm, special, specialTerm, npSpecial, hits, plus, chainFlat, total, buffs: {mine, theirs}}.
   * buffs: the live buffs on the attacker and the enemy that feed a term, with where they came from,
   * and whether each counts for this hit ({counted, why: 'self'|'op', need: the traits it asks for}).
   */
  formulaOf(unit, enemy, m, card, { np = false, what = null, value = 1, first = 0, pos = 1, rate = 1, special = 1, crit = false, extraMod = 1, hits = 1, chainFlat = 0, total = 0, type = null, atkPlus = 0 } = {}) {
    const up = Math.max(0, 1 + m.cardUp);
    const atkDef = Math.max(0, 1 + m.atkUp - m.defUp);
    const critPower = crit ? m.critPower : 0;
    const npPower = np ? m.npPower : 0;
    const terms = new Set(['upAtk', 'downAtk', 'upCommandall', 'downCommandall', 'upCommandatk', 'downCommandatk', 'upDamage', 'downDamage',
      'upDamageIndividuality', 'downDamageIndividuality', 'upDamageIndividualityActiveonly', 'downDamageIndividualityActiveonly',
      'upCriticaldamage', 'downCriticaldamage', 'upNpdamage', 'downNpdamage', 'upDamageSpecial', 'addDamage', 'subDamage', 'pierceDefence',
      'upDefence', 'downDefence', 'upDefencecommandall', 'downDefencecommandall', 'upDefenceCommanddamage', 'downDefenceCommanddamage',
      'upSelfdamage', 'downSelfdamage', 'upDefenceCriticaldamage', 'downDefenceCriticaldamage', 'upDefenceNpdamage', 'downDefenceNpdamage',
      'upSpecialdefence', 'downSpecialdefence', 'addSelfdamage', 'subSelfdamage', 'overwriteClassRelation']);
    // whether each buff counts for this hit: its own condition (cond: its holder's HP, traits, its giver on
    // the field), its card or own-trait condition (self) and its opponent condition (op), checked as sumBuffs
    // does in mods() (一夏之城's NP +30% only at HP 50% or less: not counted at full HP)
    const mineSelf = new Set([CARD_TRAIT[card], np ? NP_TRAIT : FACE_TRAIT, ...liveTraits(unit)]);
    const theirSelf = new Set([CARD_TRAIT[card], np ? NP_TRAIT : FACE_TRAIT, ...allTraits(enemy)]);
    const list = (holder, self, op) => (holder?.buffs ?? []).filter((b) => terms.has(b.type) && b.turns !== 0 && b.count !== 0)
      .map((b) => {
        const why = (b.cond || b.giverPlace != null) && !condOk(holder, b) ? 'cond'
          : b.self?.length && !signedOk(b.self, self, b.and) ? 'self' : b.op?.length && !signedOk(b.op, op, b.and) ? 'op' : null;
        const need = why === 'self' ? b.self : why === 'op' ? b.op : null;
        const cond = why === 'cond' ? { hpLower: b.cond?.hpLower ?? null, hpHigher: b.cond?.hpHigher ?? null } : null;
        const value = boardDebuffValue(holder, b, holder === unit ? enemy : unit) ?? b.value;
        return { type: b.type, ...(b.label ? { label: b.label } : {}), value, source: b.source ?? null, counted: !why, ...(why ? { why, ...(need ? { need } : {}), ...(cond ? { cond } : {}) } : {}) };
      });
    return {
      np, what, type, atk: unit.atk + atkPlus, rate,
      card: { name: card, first, value, pos, up: m.cardUp, term: first + value * pos * up },
      classRate: m.classRate, affinity: m.affinity, affinityBase: (this.rules.classes?.[classOf(unit)]?.[classOf(enemy)] ?? 1000) / 1000,
      attribute: m.attribute, random: this.random,
      atkUp: m.atkUp, defUp: m.defUp, atkDef, crit: crit ? CRIT_MOD : 1, extraMod,
      specialDef: Math.max(0, 1 - clamp(m.specialDef, -4, 1)),
      power: m.power, critPower, npPower, powerTerm: Math.max(0.001, 1 + m.power + critPower + npPower),
      special: m.special, specialTerm: Math.max(0.001, 1 + m.special), npSpecial: special, hits,
      plus: m.plus, chainFlat, total,
      buffs: { mine: list(unit, mineSelf, allTraits(enemy)), theirs: list(enemy, theirSelf, liveTraits(unit)) },
    };
  }

  /** After one of this servant's cards or NPs, grow buffs that stack per action (ProgressSelfTurn). */
  progressSelf(unit, prior) {
    if (!unit || !prior?.length) return;
    for (const b of prior) {
      if (b.step && unit.buffs.includes(b)) growBuff(b, b.step);
    }
  }
}
