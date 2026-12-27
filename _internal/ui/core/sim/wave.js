// 战斗模拟 (ui/core/sim.js): A Wave's start and the field: servants taking the field (passives, appends, CEs, class boards), the enemies coming
// in (their passives and scripts, the back row, break gauges, shifts and transforms), Order Change and places.

import { applyForm, clamp, GRAND_CONNECT_NP, signedOk, STAT_ALL } from './rules.js';
import { addBuff, addStateLands, allTraits, attackOf, boardSkill, bonusOn, extrasOf, findServant, gainGauge, hasHp, liveMax, passivesOf, setLive } from './units.js';
import { screenOf } from './forms.js';

// Passive functions an enemy already carries. They run when that enemy appears.
// Everyday play still has no enemy turn.
const ENEMY_SCRIPT = new Set([
  'callServant', 'changeServant', 'shiftServant', 'breakGaugeUp', 'breakGaugeDown',
  'transformServant', 'updateEntryPositions', 'moveToLastSubmember',
]);

export class WaveMethods {
  // a servant takes the field: its class passives, append skills, CE
  enter(unit) {
    if (!unit || unit.entered) return;
    unit.entered = true;
    for (const s of passivesOf(unit.svt, unit.limit)) this.cast(unit, s, 1, { passive: true, origin: 'class' });
    (unit.svt.appends ?? []).forEach((s) => {
      const lv = unit.set.appends?.[(s.num ?? 100) - 100];
      if (lv) this.cast(unit, s, lv, { passive: true });
    });
    // event and bond bonuses (extraPassive): only on the quests their functions name (qtvals), as cast() checks
    const fields = this.fieldTraits();
    for (const s of extrasOf(unit.svt, unit.set, this.data.quest?.event ?? 0)) {
      this.cast(unit, s, 1, { passive: true });
      if (bonusOn(s, fields)) this.note('bonus', { what: `${unit.name} · ${s.name}` });
    }
    const ceSkills = unit.ce ? (unit.set.ceMlb ? unit.ce.mlb : unit.ce.skills) : [];
    for (const s of ceSkills ?? []) this.cast(unit, s, 1, { passive: true });
    for (const c of unit.grandCes ?? []) for (const s of c.mlb ?? c.skills ?? []) this.cast(unit, s, 1, { passive: true });
    // Grand Connect needs a bond CE in the slot; empty / 卸下 means no effect and no NP50
    if (unit.set.grand && unit.set.grandBond === 'np50' && unit.set.grandCes?.[0] && this.data.quest?.grandBoard) {
      gainGauge(unit, GRAND_CONNECT_NP);         // Grand Connect: the bond slot's other option
      this.note('bonus', { what: `${unit.name} · Grand Connect NP+${GRAND_CONNECT_NP}%` });
    }
    this.castBoards(unit);
    // entryFunction: cast its skill once the servant stands on the field
    // (each use takes one of a buff's counts, as every trigger's: Chaldea BuffData.setUsed)
    for (const b of unit.buffs.filter((x) => x.type === 'entryFunction' && x.count !== 0)) this.fireOnce(unit, b);
  }

  front() { return this.field.slice(0, 3); }

  /** The class board of a servant's class (and, a Grand servant on a quest that uses it, the Grand board above it). */
  castBoards(unit) {
    // Account and "all lit" settings only describe our own servants. An
    // explicit empty support board requests a conservative zero-bonus run.
    const own = unit.set?.board;
    if (unit.isSupport && !own) {
      const both = unit.set?.grand && this.data.quest?.grandBoard;
      this.note('unsupported', { what: unit.name, type: both ? '助战职阶树和冠位树（未核实）' : '助战职阶树（未核实）',
        reason: 'supportBoardUnknown' });
      return;
    }
    const cls = unit.svt?.classId;
    const base = cls != null ? this.boards.find((b) => (b.classes ?? []).some((c) => c.id === cls)) : null;
    if (!base) return;
    const allLit = (board) => (board.parent ? this.account?.allGrand : this.account?.allClass);
    const lit = (board) => (own ? new Set((board.parent ? own.grand : own.squares) ?? [])
      : this.account && !allLit(board) ? new Set(this.account.boards?.[String(board.id)] ?? []) : null);
    for (const { skill, level } of boardSkill(base, lit(base))) this.cast(unit, skill, level, { label: base.name, passive: true });
    const grand = unit.set.grand && this.data.quest?.grandBoard ? this.boards.find((b) => b.parent === base.id) : null;
    if (!grand) return;
    const grandLit = lit(grand);
    if (unit.isSupport && !grandLit.size) return;
    unit.boardSkills = { ...(unit.boardSkills ?? {}), ...(grand.funcSkills ?? {}) };
    unit.funcs = null;
    for (const { skill, level } of boardSkill(grand, grandLit)) this.cast(unit, skill, level, { label: grand.name, passive: true });
  }

  /**
   * A class statistic for a class board's value that grows with the account (CondParamRange /
   * CondParamAdd): 1 the squares lit on the class's board, 2 the class's servants' bond levels in
   * all. Only owned servants can use the account or its maximum-value fallback.
   * `ids`: the class ids it counts.
   */
  classStat(type, ids, caster = null) {
    // a Laplace share's own statistics for this servant (set.board.stats: [classId, type, value]), as Chaldea
    // getClassStatVal: type 1 counts once a board (the most any of its classes has), the others add up
    const stats = caster?.set?.board?.stats;
    // A friend's known squares do not imply their class-wide bond total.
    if (caster?.isSupport && !Array.isArray(stats)) return 0;
    if (stats) {
      if (type !== 1) return stats.filter(([c, t]) => t === type && (ids ?? []).includes(c)).reduce((n, [, , v]) => n + v, 0);
      let total = 0;
      for (const id of ids ?? []) {
        const board = this.boards.find((b) => (b.classes ?? []).some((c) => c.id === id) && !b.parent);
        const classes = board ? board.classes.map((c) => c.id) : [id];
        total += Math.max(0, ...stats.filter(([c, t]) => t === type && classes.includes(c)).map(([, , v]) => v));
      }
      return total;
    }
    if (!this.account) return STAT_ALL;
    if (caster?.set?.grand && this.account.allGrand) return STAT_ALL;
    if (type === 1 && this.account.allClass) return STAT_ALL;
    let total = 0;
    for (const id of ids ?? []) {
      const board = this.boards.find((b) => (b.classes ?? []).some((c) => c.id === id) && !b.parent);
      if (type === 1) total += board ? this.account.done?.[String(board.id)] ?? 0 : 0;
      else if (type === 2) {
        const name = board?.classes?.find((c) => c.id === id)?.name;
        total += name ? this.account.bond?.[name] ?? 0 : 0;
      } else return STAT_ALL;
    }
    return total;
  }

  /** A function's Value with the class board's growth (Chaldea updateDataValsForActivatorConds). */
  grown(caster, val) {
    if (!caster || !this.units.includes(caster) || (!val.CondParamRangeType && !val.CondParamAddType)) return val;
    let value = val.Value ?? 0;
    const max = val.CondParamRangeMaxCount ?? 0;
    if (val.CondParamRangeType && max > 0) {
      const n = Math.min(this.classStat(val.CondParamRangeType, val.CondParamRangeTargetId, caster), max);
      value += Math.floor((n / max) * (val.CondParamRangeMaxValue ?? 0));
    }
    if (val.CondParamAddType) {
      let add = (val.CondParamAddValue ?? 0) * this.classStat(val.CondParamAddType, val.CondParamAddTargetId, caster);
      if (val.CondParamAddMaxValue != null) add = Math.min(add, val.CondParamAddMaxValue);
      value += add;
    }
    return { ...val, Value: value };
  }

  /**
   * The quest's own skills (its field AIs: 弓兵の試練) as battle turn `turn` starts: one with no
   * condition once (its buffs last the battle), one on a turn on that turn, one needing enough
   * critical stars (starHigher: ソンブレロ) once a turn while those stars are held.
   */
  castField(wave, turn, { starsOnly = false } = {}) {
    setLive(this);
    this.fieldDone = this.fieldDone ?? new Set();
    for (const x of wave?.fieldSkills ?? []) {
      const key = x.skill?.id;
      const need = (x.vals ?? [])[0];
      if (starsOnly && x.cond !== 'starHigher') continue;
      // starHigher: once a turn, at its start or, if the stars come from that turn's skills, after them
      // (the strip takes off the pillar's own guts / special resist: appmedia 79962268); others once.
      const turnKey = `${key}@${turn}`;
      const when = x.cond === 'none' ? !this.fieldDone.has(key)
        : x.cond === 'turn' ? (x.vals ?? []).includes(turn)
        : x.cond === 'starHigher' ? typeof need === 'number' && this.stars >= need && !this.fieldDone.has(turnKey)
        : false;
      if (!when) continue;
      this.fieldDone.add(x.cond === 'starHigher' ? turnKey : key);
      this.cast(null, x.skill, x.level ?? 1, { label: x.skill?.name || 'field', field: true });
    }
    if (!starsOnly && (wave?.fieldMissing ?? []).length) this.note('fieldMissing', {});
  }

  /**
   * 终章 空想別離: cast the highest ladder step whose clear-count N is <= pillarN
   * (traits 10018–10024 + special resist / NP-def downs).
   */
  applyPillarWeaken() {
    const steps = this.data?.quest?.pillarWeaken;
    if (!steps?.length) return;
    const n = this.pillarWeakenN ?? this.pillarN ?? 0;
    let best = null;
    for (const x of steps) {
      if (typeof x.n === 'number' && x.n <= n && x.skill
          && (!best || x.n > best.n || (x.n === best.n && (x.priority ?? 0) >= (best.priority ?? 0)))) {
        best = x;
      }
    }
    if (!best?.skill) return;
    this.pillarWeakening = true;
    try {
      this.cast(null, best.skill, best.level ?? 1, { label: best.skill?.name || '空想別離', field: true });
    } finally {
      this.pillarWeakening = false;
    }
  }

  /**
   * Enemy reactionWavestart (终章柱子 openings): first matching rule by priority.
   * `enemy` target is party slot 1 (セイファート sleep); fairy-tale / child exclusions stay on the skill.
   */
  aiWaveStart() {
    const ais = this.data?.quest?.svtAis;
    if (!ais) return;
    const slot1 = this.front()[0] ?? null;
    for (const actor of this.alive()) {
      const ai = actor.ai != null ? ais[String(actor.ai)] : null;
      const rules = (ai?.waveStart ?? []).slice()
        .sort((a, b) => b.priority - a.priority || b.probability - a.probability || a.idx - b.idx);
      if (!rules.length) continue;
      for (const rule of rules) {
        if (!this.aiCondHolds(rule, actor, slot1)) continue;
        if (rule.act === 'skillId' && rule.skill) {
          this.aiFoe = slot1;
          // the opening's own functions only (triggers it hangs fire later, outside this flag)
          this.pillarOpening = true;
          try {
            this.cast(actor, rule.skill, rule.level ?? 1, { label: actor.name });
          } finally {
            this.aiFoe = undefined;
            this.pillarOpening = false;
          }
        }
        break;
      }
    }
  }

  // screen enemy n (1-3, left to right) is deck position 4 − n (as the battle's taps); enemies
  // past the field's places wait and come in, in deck order, where one has fallen.
  // Call, shift, change and transform enemies stay off the field until a function brings them in.
  startWave(wave) {
    setLive(this);
    this.wave = wave ?? null;
    // three places on the field, or six on a big wave (enemyFieldPosCount 6: every one there at once,
    // as Chaldea fields them)
    const slots = Math.min(6, wave?.slots ?? 3);
    this.decks = wave?.decks ?? {};
    this.waveCall = wave?.call ?? [];
    // the stage's own orders by field place (Chaldea getNonNullTargetIndex, _replenishActors: the stage's
    // enemyAutoTargetOrder, the aim's fallback, lowest first; enemyEntryOrder, which place a reserve fills
    // first: 冠位研鑽戦〔ランサー〕's インドラ before the second ヴァジュラ・マーヤー)
    this.autoTarget = wave?.autoTarget ?? null;
    this.entryOrder = wave?.entryOrder ?? null;
    this.appear = Array.from({ length: slots }, () => true);
    for (const pos of wave?.noEntry ?? []) if (pos > 0 && pos <= slots) this.appear[pos - 1] = false;
    const all = (wave?.enemies ?? []).map((e) => this.prepareEnemy(e)).sort((a, b) => (a.deckId ?? 0) - (b.deckId ?? 0));
    this.enemies = [];
    this.reserve = [];
    this.leaderDown = false;
    // each at its deck position (deck 1-3 the field's places, as the game and Chaldea: a wave of deck 1
    // and 3 leaves the middle empty, and the plan's enemy 1 is deck 3); one past the places waits
    const taken = new Set();
    const place = (e) => {
      const at = Number.isInteger(e.deckId) && e.deckId >= 1 && e.deckId <= slots && !taken.has(e.deckId - 1) ? e.deckId - 1 : null;
      if (at == null) return false;
      taken.add(at);
      e.fieldIndex = at;
      e.n = screenOf(at);
      this.enemies.push(e);
      return true;
    };
    const rest = all.filter((e) => !place(e));
    // a wave without deck positions (tests, older trims): in order, into the places left
    for (const e of rest) {
      const free = Array.from({ length: slots }, (_, i) => i).find((i) => !taken.has(i));
      if (free == null || Number.isInteger(e.deckId) && e.deckId >= 1) { this.reserve.push(e); continue; }
      taken.add(free);
      e.fieldIndex = free;
      e.n = screenOf(free);
      this.enemies.push(e);
    }
    this.enemies.sort((a, b) => a.n - b.n);
    this.applySidePassives(this.enemies);
    for (const e of this.enemies) this.runEnemyScripts(e);
    // 终章: normally 空想別離 traits before openings so reactionWavestart conditions see them.
    // finder pillarCutOnly: openings first (as 未削弱), then 空想別離 for damage only.
    if (this.pillarCutOnly) {
      this.aiWaveStart();
      this.applyPillarWeaken();
    } else {
      this.applyPillarWeaken();
      this.aiWaveStart();
    }
    // Wave start, after entry has already put the front line's buffs on (Laplace functionWavestart).
    this.fireSimple([...this.front().filter(Boolean), ...this.alive()], 'wavestartFunction');
  }

  /** A field enemy from trimmed quest data: HP, class passives, and a starting break position. */
  prepareEnemy(row, fieldIndex = null) {
    const enemy = {
      ...row,
      baseHp: row.hp, maxHp: row.hp, hp: row.hp, buffs: [], traits: new Set(row.traits ?? []),
      shift: (row.shift ?? []).slice(), change: (row.change ?? []).slice(), call: (row.call ?? []).slice(),
      shiftDeckIndex: -1, shiftLowLimit: 0,
      deathRate: typeof row.deathRate === 'number' ? row.deathRate : 1000,
      npLine: typeof row.npLine === 'number' ? row.npLine : 0,
      chargeMax: typeof row.chargeTurn === 'number' && row.chargeTurn > 0 ? row.chargeTurn : 0,
      accumulation: 0, points: {}, received: [],
      fieldIndex, n: fieldIndex == null ? null : screenOf(fieldIndex),
      // who gave an OnField buff (giverUid): the screen slot passes to a reinforcement, this doesn't
      uid: (this.foeSeq = (this.foeSeq ?? 0) + 1),
    };
    this.changeNpLine(enemy, 0);
    this.applyClassPassives(enemy);
    this.openBreak(enemy);
    return enemy;
  }

  /**
   * Enemy charge cells (Laplace npLineCount). Allies are left alone. The cap is chargeTurn
   * (chargeMax); a missing or zero cap keeps the count at 0. Starts at 0 unless a row already
   * has npLine (tests). Cells do not tick at the end of a player turn.
   */
  changeNpLine(enemy, by) {
    if (!enemy || this.units.includes(enemy)) return false;
    const cap = typeof enemy.chargeMax === 'number' && enemy.chargeMax > 0 ? enemy.chargeMax : 0;
    const cur = typeof enemy.npLine === 'number' ? enemy.npLine : 0;
    enemy.npLine = clamp(cur + by, 0, cap);
    return true;
  }

  /** Class and quest passives that buff the enemy itself. */
  applyClassPassives(enemy) {
    for (const p of enemy.passives ?? []) {
      let prior = false;
      for (const f of p.functions ?? []) {
        if (f.target !== 'self' || f.team === 'player' || !(f.type === 'addState' || f.type === 'addStateShort')) {
          prior = false;
          continue;
        }
        const val = f.svals?.[0] ?? {};
        if (!addStateLands(val, prior)) { prior = false; continue; }
        // only on a holder of the function's target traits (Chaldea functvals)
        if (f.tvals?.length && !signedOk(f.tvals, allTraits(enemy))) { prior = false; continue; }
        // a passive's buff can't be taken off, unless its function says ProcActive (Chaldea add_state:
        // アズライール's 夜の死 guts, which 刑部姬's skill 3 removes)
        addBuff(enemy, f, val, p.name, null, 'class', val.ProcActive !== 1);
        // a max-HP buff lands with its HP (Chaldea postAddStateProcessing: 本能の警鐘 +210,000)
        this.noteMaxHp(enemy, enemy.buffs[enemy.buffs.length - 1]);
        prior = true;
      }
    }
  }

  /**
   * Passives an enemy aims at its own side (ptAll / ptOther, ptFull / ptOtherFull with those waiting),
   * run once `givers` stand on the field with the others (Chaldea initActorSkills: every enemy placed
   * first): インドラ's ヴァジュラ・マーヤー give him 6039 / 6040, ロード・ログレス gives ソロモン 6030 and
   * the buffs that need it.  An OnField one acts while its giver is on the field (leaveField).
   */
  applySidePassives(givers) {
    const SIDE = new Set(['ptAll', 'ptOther', 'ptFull', 'ptOtherFull']);
    const standing = () => this.enemies.filter((e) => !e.gone && e.hp > 0);
    for (const giver of givers ?? []) {
      for (const p of giver.passives ?? []) {
        let prior = false;
        for (const f of p.functions ?? []) {
          if (!SIDE.has(f.target) || f.team === 'player' || !(f.type === 'addState' || f.type === 'addStateShort')) {
            prior = f.target === 'self' ? prior : false;
            continue;
          }
          const val = f.svals?.[0] ?? {};
          if (!addStateLands(val, prior)) { prior = false; continue; }
          const full = f.target === 'ptFull' || f.target === 'ptOtherFull';
          const others = f.target === 'ptOther' || f.target === 'ptOtherFull';
          // only those holding the function's target traits (Chaldea functvals): 冠位研鑽戦〔ライダー〕's
          // 本能の警鐘 raises ノア・ゾーハル's HP (6032), 光輝の鬣 スーサ・オール's DEF (6027), not every enemy's
          const targets = [...standing(), ...(full ? this.reserve : [])].filter((e) => (!others || e !== giver)
            && (!f.tvals?.length || signedOk(f.tvals, allTraits(e))));
          for (const t of targets) {
            addBuff(t, f, val, p.name, null, 'class', val.ProcActive !== 1);
            const b = t.buffs[t.buffs.length - 1];
            if (val.OnField === 1 && f.buff) b.giverUid = giver.uid;
            this.noteMaxHp(t, b);
          }
          prior = true;
        }
      }
    }
  }

  /** An enemy off the field (dead, its guts spent): the OnField buffs it gave stop acting (Chaldea isActorOnField). */
  leaveField(enemy) {
    if (!enemy || enemy.leftField || enemy.uid == null) return;
    enemy.leftField = true;
    for (const e of [...this.enemies, ...(this.reserve ?? [])]) {
      if (!e.buffs?.some((b) => b.giverUid === enemy.uid)) continue;
      const gone = e.buffs.filter((b) => b.giverUid === enemy.uid);
      e.buffs = e.buffs.filter((b) => b.giverUid !== enemy.uid);
      // a base-HP buff that stops acting takes its HP (Chaldea updateActProcessing): a 本能の警鐘 giver
      // falling takes its 210,000 / 420,000 off ノア・ゾーハル
      this.retuneHp(e, gone);
    }
  }

  /**
   * Structural passives already on the enemy (a call, a shift, a break). There is no enemy
   * turn; these run because the data is already there, when the enemy appears.
   */
  runEnemyScripts(enemy) {
    if (!enemy || enemy.scripted) return;
    enemy.scripted = true;
    for (const p of enemy.passives ?? []) {
      for (const f of p.functions ?? []) {
        if (!ENEMY_SCRIPT.has(f.type)) continue;
        this.apply(enemy, f, f.svals?.[0] ?? {}, null, p.name);
      }
    }
  }

  reinforce() {
    const came = [];
    // an aim on a fallen enemy has moved to the fallback (Chaldea moves it as the dead are removed): the one
    // coming into its place doesn't take it
    // (with none picked, the aim is field place 0's: Chaldea's index 0)
    const aim = this.target == null ? this.enemies.find((e) => !e.gone && e.fieldIndex === 0) : this.enemies.find((e) => e.n === this.target);
    if (aim && aim.hp <= 0 && !this.hasNextShift(aim)) this.target = this.aimed()?.n ?? null;
    // the places in field order, or the stage's entry order (Chaldea _replenishActors)
    const entry = (e) => this.entryOrder?.[e.fieldIndex] ?? e.fieldIndex ?? 0;
    for (const e of this.enemies.filter((x) => x.hp <= 0 && !x.gone).sort((a, b) => entry(a) - entry(b) || (a.fieldIndex ?? 0) - (b.fieldIndex ?? 0))) {
      const next = this.reserve.shift();
      if (!next) break;
      e.gone = true;
      // the newcomer takes the fallen enemy's place, screen slot included (callEnemy reads fieldIndex)
      const fresh = { ...next, n: e.n, fieldIndex: e.fieldIndex };
      this.enemies.push(fresh);
      came.push(fresh);
    }
    this.enemies = this.enemies.filter((x) => !x.gone).sort((a, b) => a.n - b.n);
    // a newcomer's passives on its side reach those on the field now
    this.applySidePassives(came);
    // a back-row enemy's own call, shift and break passives run when it appears, as the front line's do
    for (const e of came) this.runEnemyScripts(e);
    return came;
  }

  alive() {
    // the leader fell: the Wave is won, whoever still stands (leaderFallen)
    if (this.leaderDown) return [];
    // A broken bar is still the target until the turn resolves the shift (Laplace isAlive).
    return this.enemies.filter((e) => !e.gone && (e.hp > 0 || this.hasNextShift(e)));
  }

  /** The shift-pool row with this npc id, if the quest kept one. */
  shiftRow(npc) {
    return (this.decks?.shift ?? []).find((e) => e.npcId === npc) ?? null;
  }

  hasNextShift(enemy) {
    const npc = (enemy?.shift ?? [])[(enemy?.shiftDeckIndex ?? -1) + 1];
    return npc != null && Boolean(this.shiftRow(npc));
  }

  /**
   * Replace the enemy's body with another quest row. A break refills HP. A change keeps
   * the current HP. A transform caps it at the new max.
   */
  adoptEnemy(enemy, row, { refill = false, cap = false } = {}) {
    if (!enemy || !row) return;
    enemy.buffs = (enemy.buffs ?? []).filter((b) => b.origin !== 'class');
    enemy.name = row.name;
    enemy.className = row.className;
    enemy.attribute = row.attribute;
    enemy.rarity = row.rarity;
    enemy.svtId = row.svtId;
    enemy.traits = new Set(row.traits ?? []);
    enemy.tdRate = row.tdRate ?? enemy.tdRate;
    enemy.starRate = row.starRate ?? enemy.starRate;
    enemy.deathRate = typeof row.deathRate === 'number' ? row.deathRate : enemy.deathRate;
    enemy.passives = row.passives ?? [];
    enemy.baseHp = row.hp;
    enemy.maxHp = row.hp;
    if (refill || typeof enemy.hp !== 'number') enemy.hp = row.hp;
    else if (cap && enemy.hp > row.hp) enemy.hp = row.hp;
    this.applyClassPassives(enemy);
  }

  /** A starting shiftPosition or dispBreakShift loads that bar before the wave is fought. */
  openBreak(enemy) {
    const ids = enemy?.shift ?? [];
    if (!ids.length) return;
    let index = -1;
    const pos = enemy.shiftPosition;
    if (typeof pos === 'number' && pos >= 0) {
      index = pos;
      enemy.shiftLowLimit = Math.min(Math.max(pos + 1, 0), ids.length - 1);
    }
    const disp = enemy.dispBreakShift ?? 0;
    if (disp > 0) index += disp;
    index = Math.max(-1, Math.min(index, ids.length - 1));
    const should = disp > 0 || (typeof pos === 'number' && pos >= 0);
    enemy.shiftDeckIndex = index;
    if (!should) return;
    enemy.shiftDeckIndex = index - 1;
    this.shiftEnemy(enemy);
  }

  /** Step to the next break bar and refill from that shift-pool enemy. */
  shiftEnemy(enemy) {
    const index = (enemy.shiftDeckIndex ?? -1) + 1;
    enemy.shiftDeckIndex = index;
    const row = this.shiftRow((enemy.shift ?? [])[index]);
    if (!row) return false;
    this.adoptEnemy(enemy, row, { refill: true });
    return true;
  }

  /** breakGaugeUp / breakGaugeDown, then the shift that lands on the chosen bar. */
  breakGauge(enemy, up, val) {
    if (!enemy) return false;
    let value = val?.Value ?? 0;
    if (!up) value *= -1;
    const ids = enemy.shift ?? [];
    if (value !== 0) {
      let index = (enemy.shiftDeckIndex ?? -1) - value;
      enemy.shiftDeckIndex = Math.max(-1, Math.min(index, ids.length - 1));
      if (val?.ChangeMaxBreakGauge === 1) {
        const low = (enemy.shiftLowLimit ?? 0) - value;
        enemy.shiftLowLimit = Math.max(0, Math.min(low, Math.max(0, ids.length - 1)));
      }
      if ((enemy.shiftLowLimit ?? 0) > enemy.shiftDeckIndex + 1) enemy.shiftLowLimit = enemy.shiftDeckIndex + 1;
      enemy.shiftDeckIndex -= 1;
      this.shiftEnemy(enemy);
    }
    return true;
  }

  /** shiftServant: the named shift-pool enemy, enemy targets only. */
  skillShift(enemy, val) {
    if (!enemy || this.units.includes(enemy)) return false;
    const row = this.shiftRow(val?.ShiftNpcId ?? 0);
    if (!row) return false;
    enemy.shiftDeckIndex = (enemy.shiftDeckIndex ?? -1) + 1;
    this.adoptEnemy(enemy, row, { refill: true });
    return true;
  }

  /**
   * changeServant. A player activator does nothing. Value 0 does nothing.
   * The npc id is the change list at the current break, and the body is taken from the shift pool.
   */
  changeEnemy(caster, val) {
    if (!caster || this.units.includes(caster)) return false;
    if ((val?.Value ?? 0) === 0) return false;
    const npc = (caster.change ?? [])[(caster.shiftDeckIndex ?? -1) + 1];
    const row = this.shiftRow(npc);
    if (!row) return false;
    if (row.shift?.length) caster.shift = row.shift.slice();
    this.adoptEnemy(caster, row, { refill: false });
    return true;
  }

  /** callServant. A player activator does nothing. The first open slot receives the called enemy. */
  callEnemy(caster, val) {
    if (caster && this.units.includes(caster)) return false;
    if ((this._calling ?? 0) > 4) return false;
    const index = val?.Value ?? 0;
    const listed = caster?.call?.[index];
    const npc = listed != null ? listed : (this.waveCall ?? [])[index];
    const row = (this.decks?.call ?? []).find((e) => e.npcId === npc);
    if (!row) return false;
    this._calling = (this._calling ?? 0) + 1;
    try {
      const slots = this.appear?.length ?? 0;
      for (let i = 0; i < slots; i++) {
        if (!this.appear[i]) continue;
        if (this.enemies.some((e) => !e.gone && e.fieldIndex === i)) continue;
        const fresh = this.prepareEnemy(row, i);
        this.enemies.push(fresh);
        this.enemies.sort((a, b) => a.n - b.n);
        this.runEnemyScripts(fresh);
        return true;
      }
      return false;
    } finally {
      this._calling -= 1;
    }
  }

  /** updateEntryPositions: 1-based slots that may or may not receive a called enemy. */
  entryPositions(val) {
    const appear = this.appear ?? [];
    for (const pos of val?.OnPositions ?? []) if (pos > 0 && pos <= appear.length) appear[pos - 1] = true;
    for (const pos of val?.OffPositions ?? []) if (pos > 0 && pos <= appear.length) appear[pos - 1] = false;
  }

  /** transformServant: another servant by id, or the same servant's limit, or an enemy transform row. */
  transformOne(target, val) {
    if (!target) return false;
    if (this.units.includes(target)) return this.transformAlly(target, val);
    if ((this.enemies ?? []).includes(target) || (this.reserve ?? []).includes(target)) return this.transformFoe(target, val);
    return false;
  }

  transformAlly(unit, val) {
    const id = val?.Value;
    // Another servant, when that servant is already loaded. The same id, or an id with no
    // loaded row, keeps this servant and only changes the limit (SetLimitCount).
    const next = typeof id === 'number' && id !== unit.svt?.id ? findServant(this.data, id) : null;
    if (next && next !== unit.svt) {
      unit.svtId ??= unit.svt?.id;
      unit.svt = next;
      unit.funcs = null;
      unit.transformed = true;
      if (val.SetLimitCount != null && val.UseUserSpecifiedLimitCount !== 1) unit.limit = val.SetLimitCount;
      applyForm(unit);
      // ジキル (600700) turned ハイド keeps his ATK, HP and class passives: the new skills and NP only (Chaldea
      // transformAlly returns there; share 17101: no 狂化's Buster +10%)
      if (unit.svtId === 600700) return true;
      unit.atk = attackOf(next, unit.set, unit.ce, unit.grandCes, unit.limit);
      unit.buffs = (unit.buffs ?? []).filter((b) => b.origin !== 'class');
      if (unit.entered) for (const s of passivesOf(next, unit.limit)) this.cast(unit, s, 1, { passive: true, origin: 'class' });
      const max = liveMax(unit);
      if (hasHp(unit) && max != null && unit.hp > max) unit.hp = max;
      return true;
    }
    if (val?.SetLimitCount != null && val.UseUserSpecifiedLimitCount !== 1) unit.limit = val.SetLimitCount;
    unit.transformed = true;
    applyForm(unit);
    return true;
  }

  transformFoe(enemy, val) {
    const row = (this.decks?.transform ?? []).find((e) => e.svtId === val?.Value);
    if (!row) return false;
    this.adoptEnemy(enemy, row, { refill: false, cap: true });
    return true;
  }

  /**
   * replaceMember. The plan names the pair (the same [front, back] an Order Change step uses).
   * Without that pair there is nothing to swap.
   */
  orderChange(choice) {
    if (!Array.isArray(choice)) return false;
    const [front, back] = choice;
    const leaving = this.field[front - 1];
    const coming = this.field[back + 2];
    const can = (u) => u && !this.holding(u, 'donotReplace');
    if (!this.field.slice(0, 3).some(can) || !this.field.slice(3).some(can)) return false;
    if (!can(leaving) || !can(coming)) return false;
    this.swapPlaces(front, back);
    return true;
  }

  /**
   * Front place `front` (1-3) and back place `back` (1-3) change servants (an Order Change, the Mystic
   * Code's or a skill's).  The lock goes (Chaldea removes fixCommandcard); nothing is dealt: the hand and
   * the deck are field places (fieldIndex × 5 + card), so the one coming in takes over the cards of its
   * place, and a hand with none of them stays (谜之代行者C.I.E.L's skill 3: her five). ReplaceMember.
   */
  swapPlaces(front, back) {
    const coming = this.field[back + 2];
    this.clearLock();
    [this.field[front - 1], this.field[back + 2]] = [coming, this.field[front - 1]];
    this.enter(this.field[front - 1]);
    if (!coming) return;
    this.hand = this.hand.map((c) => (c.place === front ? { ...this.liveCard(c), owner: coming.place } : c));
    this.pile = this.pile.map((c) => (c.place === front ? { ...c, owner: coming.place } : c));
  }

  /**
   * moveToLastSubmember: to the end of the substitutes, ally or enemy. The lone front unit stays.
   * An ally goes after every one waiting (Chaldea backupList.add): with the back row full it waits in
   * `pendingBack` until the turn's end fills its front place from the row's first (39260: クロエ
   * 〔アヴェンジャー〕 out, 奥伯龙 in, with 暗之高扬斯卡娅 and 加雷斯 still behind).
   */
  moveLast(target) {
    if (!target || !this.canAct(target)) return false;
    if (this.units.includes(target)) {
      const at = this.field.indexOf(target);
      const onFront = at >= 0 && at < 3;
      if (onFront && this.field.slice(0, 3).filter(Boolean).length <= 1) return false;
      if (at >= 0) this.field[at] = null;
      const back = [...this.field.slice(3).filter(Boolean), ...(this.pendingBack ?? []), target];
      this.pendingBack = back.splice(3);
      for (let k = 0; k < 3; k++) this.field[k + 3] = back[k] ?? null;
    } else {
      const living = this.enemies.filter((e) => !e.gone && e.hp > 0);
      if (living.includes(target) && living.length <= 1) return false;
      this.enemies = this.enemies.filter((e) => e !== target);
      this.reserve = (this.reserve ?? []).filter((e) => e !== target);
      this.reserve.push(target);
    }
    this.clearLock();
    this.pile = [];
    this.dealHand();
    return true;
  }
}
