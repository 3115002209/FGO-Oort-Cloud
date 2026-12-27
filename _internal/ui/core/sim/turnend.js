// 战斗模拟 (ui/core/sim.js): A turn's start and end: guts, NP and stars each turn, turn-end triggers, buffs and cooldowns running down,
// delayed effects, the back row coming in.

import { STAR_HOLD_MAX } from './rules.js';
import { gainGauge, growBuff, setLive, sumBuffs } from './units.js';

export class TurnEndMethods {
  /** The start of a turn, before its skills: selfturnstartFunction casts its skill (ビショーネ). */
  startTurn() {
    setLive(this);
    this.stars = Math.min(STAR_HOLD_MAX, this.starsNext ?? 0);
    this.starsNext = 0;
    for (const u of this.front().filter(Boolean)) {
      for (const b of u.buffs.filter((x) => x.type === 'selfturnstartFunction' && x.turns !== 0 && x.count !== 0)) this.fireOnce(u, b);
    }
  }

  /**
   * The enemies' own turn end, which Chaldea plays even when they take no action (Laplace without simulateEnemy:
   * _startEnemyTurn, then _endEnemyTurn, each enemy's endOfMyTurn): each one standing heals and takes its damage
   * over time (lethal), then guts or its next bar (摩根's NP curse, 1,000 a turn, finishes 変異データTYPEⅢＡ at 743 HP
   * in share 38078).  Before the turn's buffs run down, so a one-turn curse still ticks once.  The rest of an enemy's
   * turn (its skills, NP, turn-end triggers) isn't played.
   */
  enemyTurnEnd() {
    setLive(this);
    for (const e of this.alive()) this.endHp(e);
    this.resolveEnemyBreaks();
  }

  // the end of a turn: buffs and cooldowns run down, NP over time, exits
  endTurn(exits) {
    setLive(this);
    this.allyReport = null;
    const all = [...this.units.filter(Boolean), ...this.enemies];
    for (const u of this.front().filter(Boolean)) {
      // A skill that emptied HP guts here, before the end-of-turn heal and the DoT (Laplace's first check).
      this.confirmDeath(u);
      this.endHp(u);
      this.confirmDeath(u);
      const per = sumBuffs(u, ['regainNp']) - sumBuffs(u, ['reduceNp']);
      if (per) gainGauge(u, per / 100);
      // stars each turn (幼体／提亚马特's skill 3): the next turn's, as the attacks' drops are
      const stars = sumBuffs(u, ['regainStar']);
      if (stars) this.starsNext = Math.min(STAR_HOLD_MAX, (this.starsNext ?? 0) + stars);
    }
    // selfturnendFunction: its skill is cast at the end of the servant's turn
    for (const u of this.front().filter(Boolean)) {
      // a Count 1 one fires once (奥伯龙's skill 2: NP -20% at the end of that turn alone)
      for (const b of u.buffs.filter((x) => x.type === 'selfturnendFunction' && x.turns !== 0 && x.count !== 0)) this.fireOnce(u, b);
      this.confirmDeath(u);
    }
    // a buff a delay casts on another as this turn ends (伊什塔尔's skill 3 on the others) is for the
    // next turn: only the buffs held as the turn ended run down, whoever's end comes first
    const held = new Set(all.flatMap((u) => u.buffs));
    for (const u of all) {
      // each side's turn end starts its damage reckoning over (Chaldea endOfYourTurn clearReducedHp): a command card
      // is overkill by the damage taken since the last NP within this turn only (share 87402: turn 2's NPs on
      // インドラ made turn 3's Buster card overkill on every hit)
      u.reducedHp = 0;
      for (const b of u.buffs) if (b.turns > 0 && b.type !== 'delayFunction' && held.has(b)) b.turns -= 1;
      for (const b of u.buffs) if (b.resting > 0) b.resting -= 1;          // IntervalTurn (Chaldea selfTurnPass)
      if (u.buffs.some((b) => b.type === 'delayFunction')) this.tickDelays(u);
      // Chaldea selfTurnPass runs after the turn's delays, so a buff they just granted
      // grows before the next turn's cards. A buff that expires this turn is removed after.
      for (const b of u.buffs) if (b.type !== 'delayFunction') growBuff(b, b.paramAdd);
      const removed = u.buffs.filter((b) => b.turns === 0 || b.count === 0);
      u.buffs = u.buffs.filter((b) => b.turns !== 0 && b.count !== 0);
      this.retuneHp(u, removed);
      if (u.deck) this.syncDeck(u);
      // A stun or a skill seal freezes that servant's cooldowns (Laplace canSkillCoolDown). Back line still ticks.
      const frozen = this.front().includes(u) && (!this.canAct(u) || this.holding(u, 'donotSkill'));
      if (u.cd && !frozen) u.cd = u.cd.map((c) => Math.max(0, c - 1));
    }
    for (const b of this.fieldBuffs ?? []) if (b.turns > 0) b.turns -= 1;
    this.fieldBuffs = (this.fieldBuffs ?? []).filter((b) => !b.expire && b.turns !== 0 && b.count !== 0);
    this.touchField();
    // Master skills tick down by 1, and more with a Grand board's マスタースキルチャージ速度アップ
    // (shortenUserEquipSkill, Value 1: twice as fast) on a servant on the field: the highest of them
    // (ApplyHighestValueInFieldGroup), not the support's (サポート時は無効)
    const faster = Math.max(0, Math.trunc(this.fieldBest('shortenUserEquipSkill', { support: false })));
    this.mcCd = this.mcCd.map((c) => Math.max(0, c - 1 - faster));
    // The turn's report shows who fought, at the HP guts and damage-over-time left them,
    // before a death swaps in the back line.
    this.allyReport = this.allyView();
    const leaving = new Set(exits ?? []);
    // a fallen servant's place, and one left empty (moveToLastSubmember: クロエ〔アヴェンジャー〕 sent herself
    // to the back), takes the first of the back line
    this.front().forEach((u, i) => { if (u?.dead || (!u && this.field.slice(3).some(Boolean))) leaving.add(i + 1); });
    for (const place of [...leaving].sort()) {
      if (!(place >= 1 && place <= 3)) continue;
      const back = [...this.field.slice(3).filter(Boolean), ...(this.pendingBack ?? [])];
      this.field[place - 1] = back.shift() ?? null;
      this.pendingBack = back.splice(3);
      for (let k = 0; k < 3; k++) this.field[k + 3] = back[k] ?? null;
      this.enter(this.field[place - 1]);
    }
  }
}
