// 战斗模拟 (ui/core/sim.js): Skills: the mystic code's charge, the field's states, who a skill is aimed at and how it is cast (its branches).

import { clamp, has, signedOk, valueUpReaches } from './rules.js';
import { allTraits, funcTable, liveMax } from './units.js';
import { TD_CARD } from './forms.js';

export class SkillMethods {
  /** Master-skill cooldowns. Value2 picks one skill (1-based). OnlyAvailableSkill skips those still cooling. */
  chargeMaster(shorten, val) {
    const which = (val?.Value2 ?? 0) - 1;
    const by = val?.Value ?? 0;
    const onlyReady = val?.OnlyAvailableSkill === 1;
    const cap = val?.UserEquipSkillMaxTargetNum;
    let updated = 0;
    this.mcCd = this.mcCd.map((cd, i) => {
      if (which >= 0 && which !== i) return cd;
      if (onlyReady && cd > 0) return cd;
      if (cap != null && updated >= cap) return cd;
      updated += 1;
      return shorten ? Math.max(0, cd - by) : Math.min(999, cd + by);
    });
  }

  /** How many master skills are ready, optionally only those whose traits match. */
  masterReady(val) {
    const skills = this.mc?.skills ?? [];
    const groups = val?.TypeIndividualityEachFunc;
    let count = 0;
    for (let i = 0; i < skills.length; i++) {
      const skill = skills[i];
      if (!skill || (this.mcCd[i] ?? 0) > 0) continue;
      if (Array.isArray(groups) && groups.length) {
        const held = new Set(skill.traits ?? []);
        if (!groups.some((group) => signedOk(group, held))) continue;
      }
      count += 1;
    }
    const cap = val?.ParamAddMaxCount;
    return typeof cap === 'number' ? Math.min(count, cap) : count;
  }

  addFieldState(f, val, source, short, caster) {
    const listed = val?.Turn ?? -1;
    // A short field buff loses one turn. A 1-turn short buff still holds until this turn ends.
    const turns = short && listed > 0 ? listed - 1 : listed;
    this.fieldBuffs.push({
      type: f.buff?.type ?? 'none',
      self: f.buff?.self ?? [], op: f.buff?.op ?? [], vals: (f.buff?.vals ?? []).slice(),
      and: f.buff?.and ? true : f.buff?.or ? 'or' : false,
      value: val?.Value ?? 0,
      fieldIds: Array.isArray(val?.FieldIndividuality) ? val.FieldIndividuality.slice() : [],
      turns, count: val?.Count ?? -1, expire: Boolean(short && listed === 1),
      source,
      from: caster ? funcTable(caster) : null,
      // whom its effect reaches (buffsOf), and a giver it needs on the field (OnField)
      side: typeof val?.FieldBuffApplyTarget === 'number' ? val.FieldBuffApplyTarget : 0,
      ...(val?.OnField === 1 && caster?.ally && caster.place != null ? { giverPlace: caster.place } : {}),
      ...(typeof f.buff?.maxRate === 'number' ? { maxRate: f.buff.maxRate } : {}),
      ...(typeof f.buff?.lower === 'number' ? { lower: f.buff.lower } : {}),
    });
  }

  /** Drop field buffs whose traits meet the function's. Value > 0 removes the oldest first. */
  subField(traits, val, caster = null) {
    const want = traits ?? [];
    if (!want.length || !this.fieldBuffs?.length) return false;
    // whoever gave it (Chaldea subFieldBuff): two Grand servants' chain triggers leave one Buster / Arts resistance
    // down, the second taking the first off.  冠位研鑽戦〔キャスター〕 shares 94255, 97396, 97596 and 97597 cleared only
    // with both: legacy shares from an older Chaldea, which the latest wouldn't let be uploaded (the user, 2026-11-22)
    const cap = val?.Value != null && val?.Value2 != null ? Math.max(val.Value, val.Value2) : null;
    const oldestFirst = (val?.Value ?? 0) > 0;
    const list = oldestFirst ? [...this.fieldBuffs].reverse() : [...this.fieldBuffs];
    let count = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      if (!signedOk(want, new Set(list[i].vals ?? []))) continue;
      list.splice(i, 1);
      count += 1;
      if (cap != null && count >= cap) break;
    }
    this.fieldBuffs = oldestFirst ? list.reverse() : list;
    return count > 0;
  }

  /** True when a break bar or a guts will keep this enemy, so the hit is not a kill yet. */
  willSurvive(enemy) {
    if (!enemy || !(enemy.hp <= 0) || this.units.includes(enemy)) return false;
    if (this.hasNextShift(enemy)) return true;
    return (enemy.buffs ?? []).some((b) => (b.type === 'guts' || b.type === 'gutsRatio') && b.turns !== 0 && b.count !== 0);
  }

  noteKill(attacker, victim) {
    if (!victim || !(victim.hp <= 0)) return;
    if (this.willSurvive(victim)) return;
    this.onKill(attacker, victim);
  }

  /**
   * After the player's cards: an enemy on 0 HP with another bar shifts (or spends shift guts).
   * One with no bar spends ordinary guts. No enemy skills run.
   */
  reviveFallen() {
    if (this.leaderDown) return;
    for (const enemy of this.enemies ?? []) {
      if (enemy.gone || !(enemy.hp <= 0) || this.hasNextShift(enemy)) continue;
      if (!this.revive(enemy)) this.leaveField(enemy);
    }
    this.leaderFallen();
  }

  resolveEnemyBreaks() {
    if (this.leaderDown) return;
    for (const enemy of this.enemies) {
      if (enemy.gone || !(enemy.hp <= 0)) continue;
      if (this.hasNextShift(enemy)) {
        if (!this.revive(enemy, { shift: true })) this.shiftEnemy(enemy);
      } else if (!this.revive(enemy)) this.leaveField(enemy);
    }
    this.leaderFallen();
  }

  /**
   * The Wave's leader (enemyScript.leader: 冠位研鑽戦〔キャスター〕's ソロモン) dead, its guts spent and no
   * bar to break: every enemy leaves, those waiting behind too, and the Wave is won (Chaldea
   * _removeDeadActorsFromList clears onFieldEnemies and backupEnemies).  Those still standing take no death.
   */
  leaderFallen() {
    if (this.leaderDown) return true;
    if (!(this.enemies ?? []).some((e) => e.leader && !e.gone && e.hp <= 0 && !this.hasNextShift(e))) return false;
    this.leaderDown = true;
    this.reserve = [];
    return true;
  }

  /** The enemy a single-target effect hits: the one picked while it lives, else the first in field order (or the stage's). */
  aimed() {
    const list = this.alive();
    // an enemy with target focus (upHate) holds the player's aim, as the game locks it (冠位研鑽戦〔キャスター〕's
    // ロード・ログレス, 5 turns): the highest, the first by place on a tie. Chaldea's Laplace leaves the aim free.
    // Not while it can't act: stunned (charm, petrify: the same donotAct), its taunt is off and the aim is free
    // (the user, 2026-11-22: ロード・ログレス stunned, ソロモン can be aimed at)
    let lock = null;
    let most = 0;
    // (field order: a reserve keeps its own deckId, but it stands in the place it filled, as Chaldea's field index)
    const place = (e) => e.fieldIndex ?? (e.deckId ?? 1) - 1;
    for (const e of list.slice().sort((a, b) => place(a) - place(b))) {
      if (!this.canAct(e)) continue;
      const hate = (e.buffs ?? []).filter((b) => b.type === 'upHate' && b.turns !== 0 && b.count !== 0).reduce((s, b) => s + (b.value ?? 0), 0);
      if (hate > most) { lock = e; most = hate; }
    }
    if (lock) return lock;
    // else the one picked while it lives; else the first in field order, or by the stage's auto-target order
    // (Chaldea getNonNullTargetIndex: enemyAutoTargetOrder by field index, lowest first)
    // (with none picked, the place Chaldea starts from, field place 0, while one stands there: enemyTargetIndex 0)
    const order = (e) => this.autoTarget?.[place(e)] ?? place(e);
    const picked = this.target == null ? list.find((e) => place(e) === 0) : list.find((e) => e.n === this.target);
    return picked ?? list.slice().sort((a, b) => order(a) - order(b) || place(a) - place(b))[0] ?? null;
  }

  /**
   * Command-card target for this servant. Cards in a row from the same servant
   * keep that enemy after it dies. A different servant starts on a living one.
   */
  commandTarget(unit) {
    if (this.streak && this.streak.unit === unit && this.streak.enemy) return this.streak.enemy;
    const enemy = this.aimed();
    this.streak = enemy ? { unit, enemy } : null;
    return enemy;
  }

  targets(kind, caster, chosen) {
    const front = this.front().filter(Boolean);
    const living = front.filter((u) => !u.dead);
    // Unset HP is a full bar, the same for every ally, so a tie keeps the first (Laplace's `<`).
    const bar = (u) => {
      const hp = typeof u.hp === 'number' ? u.hp : 1;
      const max = liveMax(u) ?? (hp > 0 ? hp : 1);
      return { hp, max };
    };
    const lowest = (list, rate) => {
      if (!list.length) return [];
      let best = list[0];
      // no recorded HP is a full bar: the highest score, so a damaged ally is picked first
      const scoreOf = (u) => {
        if (typeof u.hp !== 'number') return rate ? 1 : (liveMax(u) ?? Infinity);
        return rate ? bar(u).hp / bar(u).max : bar(u).hp;
      };
      let score = scoreOf(best);
      for (const u of list) {
        const s = scoreOf(u);
        if (s < score) { best = u; score = s; }
      }
      return [best];
    };
    const everyEnemy = () => [...this.alive(), ...(this.reserve ?? [])];
    // an enemy's AI casting (aiPlayerActionStart): its "enemy" is the ally the AI targets, ours its opponents
    if (this.aiFoe !== undefined && caster && !this.units.includes(caster)) {
      if (kind === 'enemy') return this.aiFoe && !this.aiFoe.dead ? [this.aiFoe] : living.slice(0, 1);
      if (kind === 'enemyAll') return living;
      // ...and its "enemyFull" / "enemyOtherFull" our whole party, back row too (オロチ's opening
      // フリーズエンド: NP −30% and attack down on enemyFull; メイオール / スパイラル / Ｍ・スペクトラム openings)
      // (the living only, as "enemy" above: one fallen or gone takes nothing)
      if (kind === 'enemyFull') return this.field.filter((u) => u && !u.dead);
      if (kind === 'enemyOtherFull') return this.field.filter((u) => u && !u.dead && u !== this.aiFoe);
    }
    switch (kind) {
      case 'self': case 'commandTypeSelfTreasureDevice': return caster ? [caster] : [];
      // ptselectSub is the caster, or the first ally when a master skill has none (Laplace).
      case 'ptselectSub': return caster ? [caster] : living.slice(0, 1);
      // no ally picked: the first in the front row, Laplace's default target (playerTarget 0), not the caster
      // (share 80243: 诸葛孔明's 30% NP for 原田左之助 in place 1, imported without a target)
      // (a pick the skill used: aimedAlly, for applyShareSteps to write the step's target)
      case 'ptOne': case 'ptselectOneSub': if (chosen) this.aimedAlly = chosen; return chosen ? [chosen] : living.length ? [living[0]] : caster ? [caster] : [];
      // the ally the player already picked. No pick, no one: it does not fall back to the caster.
      // (no dialog of its own: it takes the ally already picked, so it writes no target)
      case 'playerAttackPreselectTargetPtOne': return chosen ? [chosen] : [];
      case 'ptAll': return front;
      case 'ptFull': return this.field.filter(Boolean);
      case 'ptOther': return front.filter((u) => u !== caster);
      case 'ptOtherFull': return this.field.filter((u) => u && u !== caster);
      case 'ptOneOther': return front.filter((u) => u !== caster).slice(0, 1);
      case 'ptOneHpLowestValue': return lowest(living, false);
      case 'ptOneHpLowestRate': return lowest(living, true);
      // the first (last) ally on the field who isn't the caster, by place (陈宫's NP: the one it sacrifices)
      case 'ptSelfAnotherFirst': return front.filter((u) => u !== caster && !u.dead).slice(0, 1);
      case 'ptSelfAnotherLast': return front.filter((u) => u !== caster && !u.dead).slice(-1);
      // everyone on the field, allies and enemies, but the caster (梵高's curse taken in)
      case 'fieldOther': return [...front, ...this.alive()].filter((u) => u !== caster);
      case 'fieldAll': return [...living, ...this.alive()];
      case 'noTarget': return [];
      case 'enemy': { const e = this.npTarget ?? this.aimed(); return e ? [e] : []; }
      case 'enemyAll': return this.alive();
      case 'enemyFull': return everyEnemy();
      case 'enemyOther': { const e = this.aimed(); return this.alive().filter((x) => x !== e); }
      case 'enemyOtherFull': { const e = this.aimed(); return everyEnemy().filter((x) => x !== e); }
      // the enemy this servant last hit, if they are still standing (Laplace revenge target)
      case 'enemyOneNoTargetNoAction': {
        const foe = caster?.lastFoe;
        return foe && this.alive().includes(foe) ? [foe] : [];
      }
      default: return null;
    }
  }

  /** One skill (or passive) at `level`; `pick`: the option chosen (1-based), `colour`: an NP type picked. */
  cast(caster, skill0, level, { chosen = null, pick = null, colour = null, label = null, effect = 1, field = false, passive = false, origin = null } = {}) {
    const skill = this.branchOf(caster, skill0, chosen, label);
    // each function's result, for a later one that holds only if it worked (TriggeredFuncPosition:
    // n > 0 function n worked, n < 0 it didn't; Chaldea triggeredPositionCheck)
    const results = [];
    // an NP type picked turns the skill's plain tdTypeChange into that colour's; its own coloured options
    // (卫宫's tdTypeChangeArts|Buster in ActSet 1 and 2) are then the same change, not cast again
    let typeDone = false;
    for (const [k, f0] of (skill.functions ?? []).entries()) {
      results[k] = false;
      let f = f0;
      // funcTargetTeam enemy is the enemy's own use of the skill. A player cast still skips it.
      const casterIsEnemy = caster && !this.units.includes(caster);
      if (f.team === 'enemy' && !casterIsEnemy) continue;
      const pos = (f.svals?.[0] ?? {}).TriggeredFuncPosition;
      if (pos > 0 && !results[pos - 1]) continue;
      if (pos < 0 && results[-pos - 1]) continue;
      // TriggeredFuncPositionAll: every target of that function (one result each here): 鷹の巣の洗礼's ATK up
      // when its instant death didn't land (Chaldea triggeredPositionAllCheck)
      const all = (f.svals?.[0] ?? {}).TriggeredFuncPositionAll;
      if (all > 0 && !results[all - 1]) continue;
      if (all < 0 && results[-all - 1]) continue;
      // a master skill made stronger (a Grand board's masterSkillValueUp): its Values, but those the
      // game's FuncTypeDetail / BuffTypeDetail mark ignoreValueUp (Chaldea updateDataValsWithEffectiveness)
      if (effect !== 1 && f.svals && valueUpReaches(f)) {
        const up = (v) => (v?.Value != null ? { ...v, Value: Math.trunc(v.Value * effect) } : v);
        f = { ...f, svals: f.svals.map(up) };
      }
      // 太空伊什塔尔's skill 2 in Atlas: the coloured tdTypeChangeArts|Buster|Quick are the enemy's
      // (picked by weight); the player's is the plain tdTypeChange, whose dialog asks the colour.
      // With a colour picked, it is that colour's change (npOfUnit reads it).
      if (f.buff?.type === 'tdTypeChange' && colour && TD_CARD[colour[0].toUpperCase() + colour.slice(1)]) {
        const val = f.svals?.[clamp(level, 1, f.svals.length) - 1] ?? f.svals?.[0] ?? {};
        const type = `tdTypeChange${colour[0].toUpperCase()}${colour.slice(1)}`;
        results[k] = this.apply(caster, { ...f, buff: { ...f.buff, type } }, val, chosen, label ?? skill.name, false, k > 0 && results[k - 1] === true, passive, origin);
        typeDone = true;
        continue;
      }
      const val = this.grown(caster, f.svals?.[clamp(level, 1, f.svals.length) - 1] ?? f.svals?.[0] ?? {});
      if (val.ActSelectIndex != null && (pick == null || pick - 1 !== val.ActSelectIndex)) continue;
      // ActSetWeight: the game picks the option by weight (松永久秀's skill 3), so no plan can
      // count on one; only the functions outside the set are counted (AUTOPLAN A1)
      // TriggeredTargetBattlePointRateRange: the battle points pick the option (紅閻魔's skill 1), not modelled
      if (val.ActSet != null && val.TriggeredTargetBattlePointRateRange != null) { this.note('unsupported', { what: label ?? skill.name, type: 'battlePoints' }); continue; }
      // ...but for an NP type, which the player picks (卫宫's skill 3: Atlas weighs its two, the game asks which)
      const npType = /^tdTypeChange/.test(f.buff?.type ?? '');
      if (val.ActSet != null && val.ActSetWeight != null && !(npType && (pick != null || colour))) { this.note('random', { what: label ?? skill.name }); continue; }
      if (typeDone && /^tdTypeChange(Arts|Buster|Quick)$/.test(f.buff?.type ?? '')) continue;
      // A named colour (太空伊什塔尔: Quick/Arts/Buster, not in ActSet order) keeps the matching
      // tdTypeChange. Numbered options (卫宫 opt.n1/n2) have no colour: ActSet is the pick.
      if (val.ActSet != null) {
        if (colour) {
          const want = `tdTypeChange${colour[0].toUpperCase()}${colour.slice(1)}`;
          if (f.buff?.type !== want) continue;
        } else if (pick == null || Number(val.ActSet) !== pick) continue;
      }
      if (f.qtvals?.length && !has(f.qtvals, this.fieldTraits())) continue;
      // a passive's buff is passive (not removable) unless its function says ProcActive, an active skill's
      // is unless ProcPassive (Chaldea add_state: アズライール's 夜の死 guts is ProcActive, 刑部姬's skill 3 takes it)
      const asPassive = val.ProcActive === 1 ? false : val.ProcPassive === 1 ? true : passive;
      results[k] = this.apply(caster, f, val, chosen, label ?? skill.name, field, k > 0 && results[k - 1] === true, asPassive, origin);
    }
    // the skill cast right after (script.additionalSkillId: Chaldea FunctionExecutor.executeFunctions):
    // クロエ〔アヴェンジャー〕's skill 2 sends her to the back row this way at her turn's end
    const extra = skill.additional;
    if (extra?.length && (this.extraDepth ?? 0) < 5) {
      const id = extra[clamp(level, 1, extra.length) - 1] ?? extra[0];
      const table = { ...(caster ? funcTable(caster) : {}), ...(this.data?.quest?.funcSkills ?? {}) };
      const next = id ? table[id] ?? table[String(id)] ?? null : null;
      if (id && !next) this.note('unsupported', { what: label ?? skill.name, type: 'additionalSkill', skill: id });
      if (next) {
        const lvs = skill.additionalLv ?? [];
        this.extraDepth = (this.extraDepth ?? 0) + 1;
        try {
          this.cast(caster, next, lvs[clamp(level, 1, lvs.length || 1) - 1] ?? 1, { chosen, label: label ?? skill.name, field, passive, origin });
        } finally {
          this.extraDepth -= 1;
        }
      }
    }
  }

  /**
   * A skill that branches (script.condBranchSkillInfo: Chaldea BattleSkillInfoData) runs the functions of
   * the first branch whose condition holds, at its own level: isSelfTarget [1] the ally aimed at is the
   * caster, [0] another (none aimed: Laplace's first ally); individuality, the caster's signed traits;
   * none, always.  ハサン・サッバーハ〔アサシン〕's 三十羽の鳥: 30% NP for another ally, 50 stars on himself.
   */
  branchOf(caster, skill, chosen, label) {
    if (!skill?.branches?.length) return skill;
    const table = { ...(caster ? funcTable(caster) : {}), ...(this.data?.quest?.funcSkills ?? {}) };
    for (const b of skill.branches) {
      if (b.cond === 'isSelfTarget') {
        if (!caster) continue;
        if (chosen) this.aimedAlly = chosen;        // a skill that asks an ally to pick its branch
        const aimed = chosen ?? this.front().find((u) => u && !u.dead) ?? null;
        if (((b.value?.[0] ?? 0) !== 0) !== (aimed === caster)) continue;
      } else if (b.cond === 'individuality') {
        if (!signedOk(b.value ?? [], allTraits(caster ?? {}), false)) continue;
      } else if (b.cond !== 'none') continue;
      const next = table[b.skill] ?? table[String(b.skill)] ?? null;
      if (!next) {
        this.note('unsupported', { what: label ?? skill.name, type: 'branchSkill', skill: b.skill });
        return skill;
      }
      return { ...skill, functions: next.functions ?? [], branches: null };
    }
    return skill;
  }
}
