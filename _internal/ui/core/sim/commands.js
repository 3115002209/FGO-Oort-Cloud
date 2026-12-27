// 战斗模拟 (ui/core/sim.js): The player's commands: a servant's skill, the mystic code's, the chain confirmed, a command spell.

import { condUnmet, npNeed, signedOk } from './rules.js';
import { condNow, gainGauge, hasHp, rateOf, setLive } from './units.js';
import { skillOf } from './forms.js';

export class CommandMethods {
  skill(place, num, step) {
    setLive(this);
    const unit = this.field[place - 1];
    if (!unit) return { skipped: 'empty' };
    if (!this.canAct(unit)) return { skipped: hasHp(unit) && unit.hp <= 0 ? 'dead' : 'stun' };
    if (this.holding(unit, 'donotSkill') || this.skillSelectBlocked(unit, num)) return { skipped: 'skillSeal' };
    const s = skillOf(unit, num);
    if (!s) return { skipped: 'noData' };
    if (unit.cd[num - 1] > 0 && !this.ready) return { skipped: 'cooldown', left: unit.cd[num - 1] };
    const level = unit.skillLv[num - 1];
    const need = npNeed(s, level);
    if (need != null && unit.gauge < need) return { skipped: 'npLow', need };
    // the stars or HP it is used under (script STAR_HIGHER, HP_PER_LOWER, ...: ジェームズ・モリアーティ's skill 2, 10 stars)
    const unmet = condUnmet(s.conds, level, condNow(this, unit));
    if (unmet) return { skipped: 'scriptCond', cond: unmet };
    let pick = step.option?.pick ?? null;
    // no option named: the share's next choice, when this skill asks one (ActSelectIndex from 0); the step
    // says which it took, and whose skill it was (applyShareSteps writes it into the plan)
    let shared = null;
    if (pick == null && s.select && this.shareActs?.length) {
      pick = this.shareActs.shift() + 1;
      shared = { name: unit.name, num, pick };
    }
    let colour = step.colour ?? this.colourOf?.(unit.name, num, pick) ?? null;
    // an NP colour the skill's dialog asks (a plain tdTypeChange): the share's next, as a card type
    if (colour == null && this.shareTds?.length && (s.functions ?? []).some((f) => f.buff?.type === 'tdTypeChange' && f.team !== 'enemy')) {
      colour = ({ 1: 'arts', 2: 'buster', 3: 'quick' })[this.shareTds.shift()] ?? null;
      shared = { ...(shared ?? { name: unit.name, num }), colour };
    }
    // the cooldown is set before the skill's effects (Chaldea BattleSkillInfoData.activate), so one that
    // cuts cooldowns cuts its own too (特诺奇蒂特兰's 月之兔: share 73660); an option picked with
    // its own cooldown takes that one, the cut kept
    const cdOf = (x) => x?.cd?.[level - 1] ?? x?.cd?.[0] ?? null;
    const base = cdOf(s) ?? 0;
    unit.cd[num - 1] = base;
    this.aimedAlly = null;
    const used = this.activeCast(unit, s, level, { chosen: this.allyOf(step), pick, colour });
    const aimed = Boolean(this.aimedAlly);
    this.aimedAlly = null;
    const own = cdOf(used);
    if (used && used !== s && own != null) unit.cd[num - 1] = Math.max(0, unit.cd[num - 1] + own - base);
    // 技能再装填 (Append 5, shortenSkillAfterUseSkill): this skill's cooldown is cut, a limited number of times
    for (const b of unit.buffs) {
      if (b.type !== 'shortenSkillAfterUseSkill' || b.count === 0 || b.turns === 0) continue;
      if (b.perSkill && !(b.perSkill[num - 1] > 0)) continue;
      if (b.perSkill) b.perSkill[num - 1] -= 1;
      unit.cd[num - 1] = Math.max(0, unit.cd[num - 1] - (b.value || 0));
      if (b.count > 0) b.count -= 1;
    }
    unit.buffs = unit.buffs.filter((b) => b.type !== 'shortenSkillAfterUseSkill' || b.count !== 0);
    return shared || aimed ? { ...(shared ? { choice: shared } : {}), ...(aimed ? { aimed: true } : {}) } : null;
  }

  master(num, step) {
    setLive(this);
    if (Array.isArray(step.swap)) {
      const [f, b] = step.swap;
      if (this.mcCd[num - 1] > 0 && !this.ready) return { skipped: 'cooldown', left: this.mcCd[num - 1] };
      const leaving = this.field[f - 1];
      const coming = this.field[b + 2];
      if ((leaving && this.holding(leaving, 'donotReplace')) || (coming && this.holding(coming, 'donotReplace'))) return { skipped: 'replace' };
      this.swapPlaces(f, b);
      const s = this.mc?.skills?.[num - 1];
      this.mcCd[num - 1] = s?.cd?.[this.mcLevel - 1] ?? s?.cd?.[0] ?? 0;
      return null;
    }
    const s = this.mc?.skills?.[num - 1];
    if (!s) return { skipped: 'noData' };
    if (this.mcCd[num - 1] > 0 && !this.ready) return { skipped: 'cooldown', left: this.mcCd[num - 1] };
    // マスタースキル効果アップ on the field: summed, a Grand board's group at its highest (ApplyHighestValueInFieldGroup)
    const effect = 1 + this.fieldBest('masterSkillValueUp') / 1000;
    this.aimedAlly = null;
    this.activeCast(null, s, this.mcLevel, { chosen: this.allyOf(step), effect });
    const aimed = Boolean(this.aimedAlly);
    this.aimedAlly = null;
    this.mcCd[num - 1] = s.cd?.[this.mcLevel - 1] ?? s.cd?.[0] ?? 0;
    return aimed ? { aimed: true } : null;
  }

  /**
   * The cards are picked: confirmCommandFunction casts its skill when the chain is one it names
   * (a Grand board's Buster chain: Buster +20% and the 鈍の矢弾 buffs 50% stronger) and the servant
   * has a card in it: once a servant, however many of its cards (Chaldea's results: share 84214's Grand
   * 伊什塔尔 in a Brave chain, 94255's 雨之魔女梣 with a card and her NP; its code reads once a card).
   */
  confirmChain(slots) {
    const traits = new Set(this.chainTraits ?? []);
    for (const u of this.front().filter(Boolean)) {
      if (!slots.some((x) => x.place && this.field[x.place - 1] === u)) continue;
      for (const b of u.buffs.filter((x) => x.type === 'confirmCommandFunction' && x.turns !== 0 && x.count !== 0)) {
        if (!(b.self ?? []).length || !signedOk(b.self, traits, b.and)) continue;
        this.castTrigger(u, b);
        if (b.count > 0) b.count -= 1;
      }
    }
  }

  /** A servant dies: its deadFunction triggers cast their skills (大和武尊's on every ally). */
  died(unit) {
    let fired = false;
    for (const b of unit.buffs.filter((x) => x.type === 'deadFunction' && x.turns !== 0 && x.count !== 0)) {
      this.castTrigger(unit, b);
      if (b.count > 0) b.count -= 1;
      fired = true;
    }
    // a death trigger that acts starts every actor's reckoning over (Chaldea death: functionDead, clearReducedHp)
    if (fired) this.clearReducedAll();
  }

  /**
   * The ally a step aims at: its `target`, else the one a Laplace share had selected (`selected`: its
   * playerTarget, kept for a skill whose servant the import couldn't tell, as one who came in from the back
   * row: 57099's 光之高扬斯卡娅 after クロエ〔アヴェンジャー〕 left), else none (the skill's own default).
   */
  allyOf(step) {
    const n = step?.target ?? step?.selected;
    return n ? this.field[n - 1] ?? null : null;
  }

  /**
   * A buff type's value among the servants on the field, as Chaldea sums it: each one added, but of those in one
   * field group (ApplyHighestValueInFieldGroup: a Grand board's) only the highest (two テスカトリポカ's 神性 passive
   * give the mystic code +20%, share 24441; two Grand boards' +20% stay +20%).
   */
  fieldBest(type, { support = true } = {}) {
    let total = 0;
    const groups = new Map();
    for (const u of this.front().filter(Boolean)) {
      if (!support && u.isSupport) continue;
      for (const b of u.buffs) {
        if (b.type !== type || b.turns === 0 || b.count === 0) continue;
        const v = b.value * rateOf(u, b);
        if (b.group == null) total += v;
        else groups.set(b.group, Math.max(groups.get(b.group) ?? 0, v));
      }
    }
    for (const v of groups.values()) total += v;
    return total;
  }

  spell(step) {
    setLive(this);
    if (this.spells >= 3) return { skipped: 'noSpell' };
    this.spells += 1;
    if (step.spell === 'np') {
      const u = this.field[(step.target ?? 1) - 1];
      if (u) gainGauge(u, 100);
    }
    return null;
  }
}
