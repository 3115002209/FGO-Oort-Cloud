// 战斗模拟 (ui/core/sim.js): The battle: its state (the field, the enemies, the deck, the turn), copied for checkpoints, and what the battle page
// reads of it.  Its methods are in the files that follow the game's turn (wave, skills, hand, effects, hp, commands,
// attack, turnend), each a class whose methods Battle takes as its own.

import { CRIT_AT, mcLevelOf, mulberry32 } from './rules.js';
import { hasHp, liveMax, makeUnit } from './units.js';
import { WaveMethods } from './wave.js';
import { SkillMethods } from './skills.js';
import { HandMethods } from './hand.js';
import { EffectMethods } from './effects.js';
import { HpMethods } from './hp.js';
import { CommandMethods } from './commands.js';
import { AttackMethods } from './attack.js';
import { TurnEndMethods } from './turnend.js';
import { pillarCutOnlyOf, pillarNOf, pillarWeakenNOf } from './pillar.js';

// ------------------------------------------------------------- the battle
// a buff list's field buffs (fieldIndividuality, toFieldChangeField, subFieldIndividuality), kept per list until it
// changes: a buff list only grows by push, or is replaced (as allTraits' TRAITS_SEEN), so its length and last buff
// tell; the buffs' turns and counts are read each time
const FIELD_SEEN = new WeakMap();
const FIELD_TYPES = new Set(['fieldIndividuality', 'toFieldChangeField', 'subFieldIndividuality']);
function fieldBuffsOf(list) {
  const n = list.length;
  const last = list[n - 1];
  const seen = FIELD_SEEN.get(list);
  if (seen && seen.n === n && seen.last === last) return seen.field;
  const field = list.filter((b) => b && FIELD_TYPES.has(b.type));
  FIELD_SEEN.set(list, { n, last, field });
  return field;
}

export class Battle {
  constructor({ team, data, settings, random, colourOf = null, rngFactory = null, hand = true, explain = false, crits = 'likely', critSeed = 7919, buffs = false, ready = false }) {
    // crit stars held now (expected: the drops are chances), and those this turn's attacks drop for the next
    this.stars = 0;
    this.starsNext = 0;
    // the success bar chances are held to (lands): the step's or the turn's `bar`, else 1000
    this.bar = 1000;
    this.crits = CRIT_AT[crits] != null || crits === 'roll' ? crits : 'likely';
    // crits drawn ('roll'), apart from the deck's shuffle: each deal its own seed
    this.critRng = mulberry32(critSeed);
    // explain: each hit carries `formula`, every term of its damage (the battle page's 显示伤害公式)
    this.explain = Boolean(explain);
    // buffs: each turn's start and step say the front row's buffs (buffView: the battle page's buff row)
    this.showBuffs = Boolean(buffs);
    // ready: every skill casts whatever its cooldown (the planner's bounds: a Wave with what the one before cast and every
    // skill again, planner.js carryOf); never a plan's own run
    this.ready = Boolean(ready);
    this.data = data;
    this.plan = team.plan ?? null;          // for the "auto" card rule's goal (team.js autoGoal)
    this.at = null;                         // the plan's {w, k} being played
    this.useHand = hand !== false;  // false: only the cards the plan names play (to check one card's numbers alone)
    this.colourOf = colourOf;
    this.random = random;
    // Command-card shuffle, separate from the damage roll. A factory so each of the
    // three damage passes starts the same deck.
    this.rng = (rngFactory ?? (() => mulberry32(1)))();
    this.pile = [];                 // undrawn cards, front is the next deal
    this.hand = [];                 // the five showing this turn
    this.fixed = null;              // the five fixCommandcard is holding, or null
    this.rules = data.rules ?? {};
    this.fields = new Set(data.quest?.fields ?? []);
    this.notes = new Set();
    this.mc = data.mc ?? null;
    this.mcLevel = mcLevelOf(team);  // its skills' level and cooldown (a share's master.level)
    this.mcCd = [0, 0, 0];
    this.fieldBuffs = [];
    this.decks = {};
    this.appear = [true, true, true];
    this.waveCall = [];
    this.swapChoice = null;
    this.spells = 0;
    const names = Array.from({ length: 6 }, (_, i) => team.servants?.[i] ?? null);
    this.units = names.map((name, i) => {
      const svt = name ? data.servants?.[name] : null;
      if (!svt) return null;
      // the battle limit and 宝具 level the quest fields it at whatever is set (sim.team's lockLimit / lockNp:
      // 终章's 玛修 in 圣骑士 at 宝具 5)
      const set = { ...(settings?.[i] ?? {}), ...(Number.isInteger(svt.lockLimit) ? { limit: svt.lockLimit } : {}),
        ...(Number.isInteger(svt.lockNp) ? { np: svt.lockNp } : {}) };
      const ce = set.ce ? data.ces?.[set.ce] ?? null : null;
      // Grand Connect (grandBond np50) in place of the bond CE's effect: the CE stays (its ATK), its effects don't
      // and each at the level the team names (a Laplace share's equip2 / equip3 lv: grandCeLevels), for its ATK and HP
      const atLevel = (c, k) => (c && Number.isInteger(set.grandCeLevels?.[k]) ? { ...c, level: set.grandCeLevels[k] } : c);
      const connect = (c, k) => atLevel(c && k === 0 && set.grandBond === 'np50' ? { ...c, skills: [], mlb: [], funcSkills: {} } : c, k);
      const grandCes = set.grand && data.quest?.grandBoard
        ? (set.grandCes ?? []).map((n, k) => connect(n ? data.ces?.[n] : null, k)).filter(Boolean) : [];
      return makeUnit(i + 1, name, svt, set, ce, grandCes, { event: data.quest?.event ?? 0, rules: data.rules?.traits ?? null,
        support: team.supportPlace === i + 1, team, data });
    });
    // class boards: every square lit (the team's sim.boards "all", the default), or as the active
    // account has them ("account": data.account from its login dump; without one, every square)
    this.boards = data.boards ?? [];
    // 终章柱子 weaken tier (決断戦 clears 0–7); null when not a pillar quest
    this.pillarN = pillarNOf(team, data.quest ?? team.quest);
    // 空想別離 ladder N (finder may set pillarWeakenN separately from opening pillarN)
    this.pillarWeakenN = pillarWeakenNOf(team, data.quest ?? team.quest);
    this.pillarCutOnly = pillarCutOnlyOf(team);
    const account = team.sim?.boards === 'account' ? data.account ?? { missing: 'none' } : null;
    this.account = account && !account.missing ? account : null;
    if (account?.missing && this.boards.length) this.note('boardsAll', { why: account.missing });
    this.field = this.units.slice();          // by place: who stands there now (Order Change, exits)
    this.enemies = [];
    this.consumedNp = null;                  // NP just spent, in the same units as a gauge percent × 100
    this._fieldFiring = false;
    this._fieldKey = this.fieldKey();
    this.target = null;                       // the enemy picked (screen 1-3), or null: the game's choice
    this.streak = null;                      // {unit, enemy} while one servant's command cards stick
    // the choices a Laplace share made, taken in order by the skills that ask one and whose step names
    // none (Chaldea's delegate: skillActSelectSelections, tdTypeChanges): 玉兔's 于望月起舞 (75989)
    const choices = team.sim?.choices ?? {};
    this.shareActs = Array.isArray(choices.acts) ? choices.acts.slice() : [];
    this.shareTds = Array.isArray(choices.tds) ? choices.tds.slice() : [];
  }

  note(code, args = {}) { this.notes.add(JSON.stringify([code, args])); }

  /**
   * A copy that goes on from here without touching this one (AUTOPLAN D2): the units and enemies
   * with their buffs, gauges and cooldowns, the deck, the hand and the shuffle's state.  The game
   * data is shared (nothing changes it).  null when the shuffle can't be copied.
   */
  copy() {
    if (typeof this.rng?.clone !== 'function') return null;
    const buff = (x) => ({ ...x, ...(x.perSkill ? { perSkill: x.perSkill.slice() } : {}) });
    const units = new Map();
    const unit = (u) => {
      if (!u) return u;
      if (!units.has(u)) {
        units.set(u, {
          ...u, buffs: u.buffs.map(buff), cd: u.cd.slice(), deck: u.deck?.slice(), traits: new Set(u.traits),
          points: { ...(u.points ?? {}) }, received: (u.received ?? []).slice(),
        });
      }
      return units.get(u);
    };
    const foes = new Map();
    const foe = (e) => {
      if (!e) return e;
      if (!foes.has(e)) {
        foes.set(e, {
          ...e, buffs: (e.buffs ?? []).map(buff), traits: new Set(e.traits),
          points: { ...(e.points ?? {}) }, received: (e.received ?? []).slice(),
          shift: (e.shift ?? []).slice(), change: (e.change ?? []).slice(), call: (e.call ?? []).slice(),
        });
      }
      return foes.get(e);
    };
    const card = (c) => ({ ...c });
    const b = Object.assign(Object.create(Battle.prototype), this);
    b.units = this.units.map(unit);
    b.field = this.field.map(unit);
    b.pendingBack = (this.pendingBack ?? []).map(unit);
    b.enemies = this.enemies.map(foe);
    b.reserve = (this.reserve ?? []).map(foe);
    b.pile = this.pile.map(card);
    b.hand = this.hand.map(card);
    b.fixed = this.fixed ? this.fixed.map(card) : null;
    b.notes = new Set(this.notes);
    b.fields = new Set(this.fields);
    b.mcCd = this.mcCd.slice();
    b.shareActs = (this.shareActs ?? []).slice();
    b.shareTds = (this.shareTds ?? []).slice();
    b.fieldBuffs = (this.fieldBuffs ?? []).map((x) => ({
      ...x, vals: (x.vals ?? []).slice(), fieldIds: (x.fieldIds ?? []).slice(),
    }));
    b.appear = (this.appear ?? []).slice();
    b.waveCall = (this.waveCall ?? []).slice();
    b.autoTarget = this.autoTarget ?? null;
    b.entryOrder = this.entryOrder ?? null;
    b.decks = {};
    for (const [key, rows] of Object.entries(this.decks ?? {})) {
      b.decks[key] = rows.map((e) => ({
        ...e, traits: [...(e.traits ?? [])], shift: (e.shift ?? []).slice(),
        change: (e.change ?? []).slice(), call: (e.call ?? []).slice(),
      }));
    }
    b.streak = this.streak ? { unit: unit(this.streak.unit), enemy: foe(this.streak.enemy) } : null;
    for (const u of b.units) if (u?.lastFoe) u.lastFoe = foe(u.lastFoe);
    b.rng = this.rng.clone();
    b.critRng = typeof this.critRng?.clone === 'function' ? this.critRng.clone() : mulberry32(7919);
    return b;
  }

  /** The quest's field traits, plus field buffs, minus subFieldIndividuality. */
  fieldTraits() {
    const out = new Set(this.fields);
    let drop = null;
    // (each list's field buffs kept until it changes, as allTraits keeps traits: the sim asks for this many times a step)
    const take = (list) => {
      if (!list?.length) return;
      for (const b of fieldBuffsOf(list)) {
        // turns 0 is spent, except a 1-turn short field buff that lasts until this turn ends.
        if (b.count === 0 || (b.turns === 0 && !b.expire)) continue;
        if (b.type === 'fieldIndividuality') { if (b.value) out.add(b.value); }
        else if (b.type === 'toFieldChangeField') { for (const id of b.fieldIds ?? []) if (id) out.add(id); }
        else for (const id of b.list ?? []) (drop ??= []).push(Math.abs(id));
      }
    };
    for (const u of this.units ?? []) take(u?.buffs);
    for (const u of this.enemies ?? []) take(u?.buffs);
    take(this.fieldBuffs);
    if (drop) for (const id of drop) out.delete(id);
    return out;
  }

  fieldKey() {
    return [...this.fieldTraits()].sort((a, b) => a - b).join(',');
  }

  /**
   * Field traits just changed: fieldIndividualityChangedFunction on whoever is standing.
   * A skill that changes the field again is followed, a few times, then stopped.
   */
  touchField() {
    if (this._fieldFiring) return;
    this._fieldFiring = true;
    for (let guard = 0; guard < 4; guard += 1) {
      const key = this.fieldKey();
      if (key === this._fieldKey) break;
      this._fieldKey = key;
      this.fireSimple([...this.front().filter(Boolean), ...this.alive()], 'fieldIndividualityChangedFunction');
    }
    this._fieldFiring = false;
  }

  /** Chaldea getCountTargets: 0 the target, 1 the allies on the field, 2 the enemies, 3 both, 4 both but the target. */
  countTargets(t, type) {
    const mine = this.units.includes(t);
    const allies = mine ? this.front().filter(Boolean) : this.alive();
    const foes = mine ? this.alive() : this.front().filter(Boolean);
    switch (type) {
      case 1: return allies;
      case 2: return foes;
      case 3: return [...allies, ...foes];
      case 4: return [...allies, ...foes].filter((x) => x !== t);
      default: return [t];
    }
  }

  gauges() { return this.field.map((u) => (u ? Math.round(u.gauge * 100) / 100 : null)); }
  /**
   * The front row's buffs as the game shows them over each servant's skills: those a skill, an NP, the
   * mystic code or a trigger gave, in the order they came, each [icon, name, turns, count] (turns /
   * count -1: no limit).  A passive's (class, append, CE, board: the game lists those apart) and one
   * without an icon are left out; null for an empty place.
   */
  buffView() {
    return this.front().map((u) => (u ? u.buffs.filter((b) => !b.passive && b.icon && b.turns !== 0 && b.count !== 0)
      .map((b) => [b.icon, b.label ?? b.type, b.turns ?? -1, b.count ?? -1]) : null));
  }

  /** Who stands in each of the six places now, as their team places (null: empty): a fallen servant's place
   * taken by the back row's first (the battle page's field shows them). */
  places() { return this.field.map((u) => u?.place ?? null); }
  /** Each place's [HP, max HP] now, or null (empty, or no HP known). */
  hps() { return this.field.map((u) => (u && hasHp(u) ? [Math.max(0, Math.round(u.hp)), liveMax(u) ?? u.maxHp ?? null] : null)); }
  hp() { return this.enemies.map((e) => ({ n: e.n, name: e.name, className: e.className, hp: e.hp, maxHp: liveMax(e) ?? e.maxHp, npLine: e.npLine ?? 0, chargeMax: e.chargeMax ?? 0, face: e.face, figure: e.figure })); }

  /** Ally HP after the turn's heals, guts and damage-over-time. Null HP means none was recorded. */
  allyView() {
    return this.field.map((u) => (u ? {
      place: u.place, name: u.name,
      hp: hasHp(u) ? u.hp : null,
      maxHp: liveMax(u),
      dead: Boolean(u.dead),
    } : null));
  }

  allyHp() { return this.allyReport ?? this.allyView(); }
}

// each part's methods, Battle's own (the parts are classes only to keep the methods' code as it was)
for (const part of [WaveMethods, SkillMethods, HandMethods, EffectMethods, HpMethods, CommandMethods, AttackMethods, TurnEndMethods]) {
  for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(part.prototype))) {
    if (name !== 'constructor') Object.defineProperty(Battle.prototype, name, d);
  }
}

// one action each, as Chaldea's withAction: a skill, the mystic code's, an NP, a card.  A function marked
// CheckDuplicate works once on a target within it (`dupes`, EffectMethods.apply); outside one, it doesn't count
// An NP or a card sets off the damage triggers (damageFunction) of each target it attacked once, when it is over
// (Chaldea: `attacked`, then functionDamage after the card or the NP, its later functions and after-attack
// triggers too): 陈宫's NP, two damage functions (the second at 0), heals ネコ１０８ once (share 56792).
for (const name of ['fireNp', 'fireCard']) {
  const body = Battle.prototype[name];
  Battle.prototype[name] = function inAttack(...args) {
    const outer = this.attackedBy;
    const hit = new Map();
    this.attackedBy = hit;
    try {
      return body.apply(this, args);
    } finally {
      this.attackedBy = outer;
      for (const [target, { attacker, card }] of hit) this.fireDamage(target, attacker, card);
    }
  };
}
for (const name of ['skill', 'master', 'fireNp', 'fireCard']) {
  const body = Battle.prototype[name];
  Battle.prototype[name] = function inAction(...args) {
    const outer = this.dupes;
    this.dupes = new Map();
    try {
      return body.apply(this, args);
    } finally {
      this.dupes = outer;
    }
  };
}
