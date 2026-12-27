// 战斗模拟 (ui/core/sim.js): HP: heals, damage outside attacks, max HP buffs, what stops an attack (evade, invincible, guts), death and revival.

import { CARD_TRAIT, CARD_VALUE, clamp, DOT_FLAT, DOT_RATE, GUTS_HP, HEAL_RECEIVE, MAX_HP_BUFFS, REGEN, signedOk } from './rules.js';
import { actionMod, actionValue, allTraits, baseHpOf, hasHp, liveMax, usable } from './units.js';

export class HpMethods {
  /** Heal, capped at the live max. donotRecovery blocks it. No recorded HP: nothing to change. */
  heal(unit, amount) {
    if (!hasHp(unit) || unit.hp <= 0 || !(amount > 0)) return 0;
    if (this.holding(unit, 'donotRecovery')) return 0;
    const before = unit.hp;
    const max = liveMax(unit) ?? unit.hp;
    unit.hp = Math.min(max, unit.hp + Math.floor(amount));
    // Healing never lowers the damage taken that a counter (damageNpCounter) settles.
    return unit.hp - before;
  }

  /**
   * Drop HP. `lethal` false leaves the target at 1 when they were alive (lossHpSafe, and the
   * intended reading of damageValueSafe). A cleared wave also refuses a kill unless EvenIfWinDie.
   */
  loseHp(target, amount, { lethal = false, killer = null } = {}) {
    if (!hasHp(target) || target.hp <= 0 || !(amount > 0)) return 0;
    const before = target.hp;
    target.hp = before - Math.floor(amount);
    if (before > 0 && target.hp <= 0 && !lethal) target.hp = 1;
    if (killer && killer !== target) this.noteAccum(target, before);
    if (killer) target.lastFoe = killer;
    if (target.hp <= 0 && !this.units.includes(target)) this.noteKill(killer, target);
    return Math.max(0, before - target.hp);
  }

  /**
   * Max or base HP just landed: current HP moves by the same amount, and never past the new max.
   * upMaxhp and downMaxhp are the max-HP rate (permille of base HP). addMaxhp / subMaxhp are flat.
   */
  noteMaxHp(unit, buff) {
    // the dead stay dead: a max-HP buff (or its leaving) moves no HP of a unit at 0 or below
    if (!hasHp(unit) || unit.hp <= 0 || !buff || !MAX_HP_BUFFS.has(buff.type)) return;
    const base = baseHpOf(unit) ?? 0;
    const v = buff.value || 0;
    const amount = buff.type === 'upMaxhp' || buff.type === 'downMaxhp' || buff.type === 'upBaseHp'
      ? Math.floor((base * v) / 1000) : v;
    if (buff.type === 'addMaxhp' || buff.type === 'addBaseHp' || buff.type === 'upMaxhp' || buff.type === 'upBaseHp') this.heal(unit, amount);
    else this.loseHp(unit, amount, { lethal: false });
    const max = liveMax(unit);
    if (max != null && unit.hp > max) unit.hp = max;
    if (unit.hp < 1) unit.hp = 1;
  }

  /** Base-HP buffs leaving take their HP with them (not below 1); anything above the new max is cut. */
  retuneHp(unit, removed) {
    // a dead unit's buffs coming off (a killed enemy's at the turn's end) don't bring it back at 1 HP
    if (!hasHp(unit) || unit.hp <= 0 || !removed?.length) return;
    const base = baseHpOf(unit) ?? 0;
    let loss = 0;
    for (const b of removed) {
      if (b.type === 'addBaseHp') loss += b.value || 0;
      else if (b.type === 'upBaseHp') loss += Math.floor((base * (b.value || 0)) / 1000);
    }
    if (loss > 0) this.loseHp(unit, loss, { lethal: false });
    const max = liveMax(unit);
    if (max != null) unit.hp = clamp(unit.hp, 1, max);
  }

  /** overwriteFixedDefenceDamage replaces the hit when it is at least DefenceDamageHigher. */
  fixedTaken(target, total) {
    const buff = (target?.buffs ?? []).find((b) => b.type === 'overwriteFixedDefenceDamage' && b.turns !== 0 && b.count !== 0
      && (!(b.self?.length) || signedOk(b.self, allTraits(target), b.and))
      && (!(b.op?.length) || signedOk(b.op, allTraits(target), b.and))
      && (b.higher == null || total >= b.higher));
    if (!buff) return total;
    if (buff.count > 0) buff.count -= 1;
    return buff.value;
  }

  /** Pierce-special's NotPierceIndividuality: every trait in one list is on the defensive buff. */
  notPierced(pierceBuff, defense) {
    const lists = pierceBuff?.notPierce;
    if (!lists?.length || !defense) return false;
    const traits = new Set(defense.vals ?? []);
    return lists.some((need) => Array.isArray(need) && need.length && need.every((id) => traits.has(id)));
  }

  /**
   * Invincible / evade / pierce, on an ally or an enemy. Trait evade (avoidanceIndividuality)
   * ignores pierce, the way Laplace does. True means the hit deals nothing.
   */
  attackStopped(attacker, target, card) {
    const ally = this.units.includes(target);
    if (!ally && !(this.enemies ?? []).includes(target)) return false;
    const cardTraits = new Set([CARD_TRAIT[card], ...allTraits(attacker ?? {})].filter((x) => x != null));
    const hold = allTraits(target);
    const take = (who, type, self, op, use = true) => {
      const b = (who?.buffs ?? []).find((x) => x.type === type && x.turns !== 0 && x.count !== 0
        && (!(x.self?.length) || signedOk(x.self, self, x.and))
        && (!(x.op?.length) || signedOk(x.op, op, x.and)) && usable(who, x));
      if (b && use && b.count > 0) b.count -= 1;
      return b ?? null;
    };
    const def = (type, use = true) => take(target, type, hold, cardTraits, use);
    const off = (type, use = true) => take(attacker, type, cardTraits, hold, use);
    if (def('avoidanceIndividuality')) return true;
    const pierceSpecial = off('pierceSpecialInvincible', false);
    if (pierceSpecial) {
      const spec = def('specialInvincible', false);
      const inv = def('invincible', false);
      const eva = def('avoidance', false);
      if (spec && this.notPierced(pierceSpecial, spec)) {
        if (spec.count > 0) spec.count -= 1;
        if (pierceSpecial.count > 0) pierceSpecial.count -= 1;
        return true;
      }
      if (inv && this.notPierced(pierceSpecial, inv) && !off('pierceInvincible')) {
        if (inv.count > 0) inv.count -= 1;
        return true;
      }
      if (eva && this.notPierced(pierceSpecial, eva) && !off('pierceInvincible') && !off('breakAvoidance')) {
        if (eva.count > 0) eva.count -= 1;
        return true;
      }
      if (pierceSpecial.count > 0) pierceSpecial.count -= 1;
      const spent = spec || inv || eva;
      if (spent && spent.count > 0) spent.count -= 1;
      return false;
    }
    if (def('specialInvincible')) {
      off('pierceInvincible') || off('breakAvoidance');
      return true;
    }
    if (off('pierceInvincible')) {
      def('invincible') || def('avoidance');
      return false;
    }
    if (def('invincible')) {
      off('breakAvoidance');
      return true;
    }
    if (off('breakAvoidance')) {
      def('avoidance');
      return false;
    }
    return Boolean(def('avoidance'));
  }

  /** avoidanceAttackDeathDamage undoes a hit that would kill, unless it is pierced. */
  lethalStopped(attacker, target, card, lethal = target.hp <= 0) {
    const onField = this.units.includes(target) || (this.enemies ?? []).includes(target);
    if (!onField || !lethal) return false;
    const cardTraits = new Set([CARD_TRAIT[card], ...allTraits(attacker ?? {})].filter((x) => x != null));
    const hold = allTraits(target);
    const buff = (target.buffs ?? []).find((b) => b.type === 'avoidanceAttackDeathDamage' && b.turns !== 0 && b.count !== 0
      && (!(b.self?.length) || signedOk(b.self, hold, b.and))
      && (!(b.op?.length) || signedOk(b.op, cardTraits, b.and)));
    if (!buff) return false;
    const pierced = (attacker?.buffs ?? []).some((b) => (b.type === 'pierceInvincible' || b.type === 'breakAvoidance' || b.type === 'pierceSpecialInvincible')
      && b.turns !== 0 && b.count !== 0
      && (!(b.self?.length) || signedOk(b.self, cardTraits, b.and))
      && (!(b.notPierce?.length) || !this.notPierced(b, buff)));
    if (pierced) return false;
    if (buff.count > 0) buff.count -= 1;
    return true;
  }

  /** damageFunction on whoever was just struck. The attacker's card is an opponent trait. */
  fireDamage(target, attacker, card) {
    if (!target || this._firingDamage) return;
    // within an NP or a card: noted, fired once when it is over (battle.js inAttack)
    if (this.attackedBy) {
      if (!this.attackedBy.has(target)) this.attackedBy.set(target, { attacker, card });
      return;
    }
    target.attacked = true;
    const extra = new Set([CARD_TRAIT[card]].filter((x) => x != null));
    this._firingDamage = true;
    try {
      this.fireSimple([target], 'damageFunction', attacker, extra);
    } finally {
      this._firingDamage = false;
    }
  }

  /**
   * Skill `damage`: an attack, not a flat loss. With no command card on a skill, Value is the
   * damage rate (1000 = 100%) of a Buster hit at chain position 1. Invincible applies to both sides.
   */
  skillStrike(caster, target, val) {
    if (!caster || !target || typeof caster.atk !== 'number' || !hasHp(target) || target.hp <= 0) return 0;
    const used = new Set();
    const card = 'buster';
    const m = this.mods(caster, target, card, used, {});
    const rate = (val?.Value ?? 1000) / 1000;
    let total = this.damageOf(caster, m, { value: CARD_VALUE[card], rate, cardCap: [0, 5] });
    total = this.fixedTaken(target, total);
    if (this.attackStopped(caster, target, card)) total = 0;
    // A lethal hit that avoidanceAttackDeathDamage stops never lands, so no kill is noted for it.
    else if (total > 0 && total >= target.hp && this.lethalStopped(caster, target, card, true)) total = 0;
    else if (total > 0) this.loseHp(target, total, { lethal: true, killer: caster });
    for (const b of used) if (b.count > 0) b.count -= 1;
    this.fireDamage(target, caster, card);
    return total;
  }

  /**
   * Guts on an ally, or on an enemy. `shift` selects shift guts, which is what a break bar checks.
   * The first removable guts wins over an earlier irremovable one.
   */
  revive(unit, opts = null) {
    const ally = this.units.includes(unit);
    const foe = (this.enemies ?? []).includes(unit);
    if ((!ally && !foe) || !hasHp(unit) || unit.hp > 0) return false;
    const shift = Boolean(opts?.shift);
    const types = shift ? ['shiftGuts', 'shiftGutsRatio'] : ['guts', 'gutsRatio'];
    let pick = null;
    const foeTraits = unit.lastFoe ? allTraits(unit.lastFoe) : new Set();
    for (const b of unit.buffs ?? []) {
      if (!types.includes(b.type) || b.turns === 0 || b.count === 0 || !usable(unit, b)) continue;
      if ((b.self?.length) && !signedOk(b.self, allTraits(unit), b.and)) continue;
      if ((b.op?.length) && !signedOk(b.op, foeTraits, b.and)) continue;
      if (!pick || (pick.irremovable && !b.irremovable)) pick = b;
    }
    if (!pick) return false;
    this.fireSimple([unit], 'gutsBeforeFunction', unit.lastFoe);
    this.fireSimple([...this.front().filter(Boolean), ...this.alive()], 'multiGutsBeforeFunction', unit);
    if (pick.count > 0) pick.count -= 1;
    const max = liveMax(unit) ?? 1;
    const base = pick.type === 'gutsRatio' || pick.type === 'shiftGutsRatio' ? Math.floor((pick.value / 1000) * max) : pick.value;
    const mod = actionMod(unit, GUTS_HP);
    unit.hp = clamp(Math.floor(base * mod), 1, max);
    unit.reducedHp = 0;                    // guts starts its damage reckoning over (Chaldea clearReducedHp)
    unit.dead = false;
    unit.killNoted = false;
    // a guts trigger that acts starts every actor's reckoning over (Chaldea gutsFunction: 静希草十郎's NP kills him,
    // his guts' trigger fires, and the enemy's damage from his NP no longer makes his next cards overkill, share 104123)
    if (this.fireSimple([unit], 'gutsFunction', unit.lastFoe)) this.clearReducedAll();
    return true;
  }

  /** Mark an ally whose HP is still 0, once guts has refused. */
  confirmDeath(unit) {
    if (!this.units.includes(unit) || !hasHp(unit) || unit.hp > 0 || unit.dead) return;
    if (this.revive(unit)) return;
    unit.dead = true;
    unit.hp = 0;
    this.died(unit);
    this.onKill(unit.lastFoe, unit);
  }

  /** End-of-turn heal and damage-over-time. preventDeathByDamage keeps a matching DoT from killing. */
  endHp(unit) {
    if (!hasHp(unit) || unit.hp <= 0) return;
    const dots = (unit.buffs ?? []).filter((b) => b.type === 'reduceHp' && b.turns !== 0 && b.count !== 0);
    let asHeal = 0;
    let preventable = 0;
    let plain = 0;
    const prevents = [];
    for (const dot of dots) {
      const traits = new Set(dot.vals ?? []);
      const converted = (unit.buffs ?? []).some((b) => b.type === 'hpReduceToRegain' && b.turns !== 0 && b.count !== 0
        && (!(b.self?.length) || signedOk(b.self, traits, b.and)));
      const scale = actionValue(unit, DOT_RATE, { self: traits }) / 1000;
      const flat = actionValue(unit, DOT_FLAT, { self: traits });
      const amount = Math.max(0, Math.floor(dot.value * scale) + flat);
      if (converted) { asHeal += amount; continue; }
      const stop = (unit.buffs ?? []).find((b) => b.type === 'preventDeathByDamage' && b.turns !== 0 && b.count !== 0
        && (!(b.self?.length) || signedOk(b.self, new Set(), b.and))
        && (!(b.op?.length) || signedOk(b.op, traits, b.and)));
      if (stop) { preventable += amount; prevents.push(stop); }
      else plain += amount;
    }
    const healBase = actionValue(unit, REGEN) + asHeal;
    if (healBase > 0) this.heal(unit, Math.floor(healBase * actionMod(unit, HEAL_RECEIVE)));
    let dmg = plain + preventable;
    if (dmg > 0) {
      if (unit.hp <= dmg && unit.hp > plain && preventable > 0) {
        dmg = unit.hp - 1;
        for (const b of prevents) if (b.count > 0) b.count -= 1;
      }
      this.loseHp(unit, dmg, { lethal: true });
    }
  }
}
