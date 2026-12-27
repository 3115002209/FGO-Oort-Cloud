// 自动规划, step 1 (AUTOPLAN.md §2 A): what each servant and the mystic code can do for a plan
// (skill facts, NP facts, the party's facts and notes, deal odds) and what a buff is worth to a firer.
// Moved verbatim from ui/core/planner.js, which re-exports what it exported.
import { choiceOf, colourOfPick } from '../choices.js';
import { bonusOn, extrasOf, fieldStart, functionNotes, mcLevelOf } from '../sim.js';
import { signedOk } from '../sim/rules.js';
import { BUFFS, CARD, CARD_HITS, CARD_REACH, COLOUR_TRAIT, DEBUFFS, EACH_MAX, NP_DAMAGE_TRAIT, WHO, at, now } from './base.js';

/** What one function of a skill or NP does for a plan, added to `out`. */
function addFunction(out, f, val) {
  if (f.team === 'enemy') return;               // used by an enemy only
  const to = WHO[f.target] ?? null;
  const value = val?.Value ?? 0;
  switch (f.type) {
    // (a charge only for a target with these traits: 徐福's skill 3's second 20%, trait 2833)
    case 'gainNp': out.charge.push({ to, np: value / 100, ...(f.tvals?.length ? { need: f.tvals.slice() } : {}) }); return;
    case 'lossNp': out.charge.push({ to, np: -value / 100 }); return;
    case 'gainNpIndividualSum': case 'gainNpBuffIndividualSum': case 'gainNpTargetSum':
      // per match (阿瓦隆女士's skill 3: each enemy's charge block): as if three match, the most a field
      // has, so the charge check stays generous; the sim says what it gives
      out.charge.push({ to, np: (value / 100) * EACH_MAX, each: true }); return;
    // NP taken from the other allies (谜之Alterego·Λ): its Value from each of the two (an enemy's
    // charge bars give nothing in the sim)
    case 'gainNpFromTargets': {
      const dep = val?.DependFunc;
      const dv = val?.DependFuncVals ?? {};
      const n = { ptOther: 2, ptOtherFull: 5, ptAll: 3, ptFull: 6 }[dep?.target] ?? 0;
      if (n) out.charge.push({ to, np: ((dv.Value2 ?? dv.Value ?? 0) / 100) * n });
      return;
    }
    case 'shortenSkill': out.shorten.push({ to, by: value || 1 }); return;
    // the enemy's buffs taken off (亚历山大's skill 2: ノアズ・アーク's オグの魂, share 76888): the sim says what it's worth
    case 'subState': if (to === 'enemy' || to === 'enemies') (out.strips ??= []).push({ to, traits: (f.traitVals ?? []).slice() }); return;
    // the skill kills its own user (哈贝特洛特's skill 3, its delayed payload): the back row comes in
    case 'instantDeath': case 'forceInstantDeath': if (to === 'self') out.diesSelf = true; return;
    // stars now: for the crits of this turn's cards (a card finisher's)
    case 'gainStar': out.buffs.push({ kind: 'star', to: 'all', value, turns: 1, count: -1 }); return;
    case 'replaceMember': out.swap = true; return;
    // the hand (AUTOPLAN A9): the lock keeps the five showing, a reset deals again
    case 'fixCommandcard': out.cards?.push('lock'); return;
    case 'cardReset': out.cards?.push('reset'); return;
    case 'addState': case 'addStateShort': {
      const type = f.buff?.type;
      const turns = val?.Turn ?? -1;
      const count = val?.Count ?? -1;
      if (type === 'regainNp') { out.regen.push({ to, np: value / 100, turns }); return; }
      const hand = { donotSelectCommandcard: 'exclude', changeCommandCardType: 'recolour', overwriteSvtCardType: 'aoeCard' }[type];
      if (hand) { out.cards?.push(hand); return; }
      const enemy = to === 'enemy' || to === 'enemies';
      // allies' skills sealed (诺克娜蕾·雅兰杜's skill 2, マイフェアソルジャー): cast after theirs in a turn
      if (type === 'donotSkill' && !enemy) { (out.seals ??= []).push({ to, turns }); return; }
      // a boost of the NP damage ups held (奥伯龙's skill 3, 宝具威力アップブースト: buffRate on their trait
      // 3030): worth an NP damage up of a third of its rate, about what the ups it boosts come to; the sim
      // counts it exactly
      if (type === 'buffRate' && !enemy) {
        if ((f.buff.rateOf ?? []).includes(NP_DAMAGE_TRAIT)) out.buffs.push({ kind: 'np', to, value: value / 30, turns, count, boost: true });
        return;
      }
      // a state on the enemy that isn't a debuff the planner weighs (魅了: an NP that hits harder on its trait, 莉莉丝's
      // on 3012): its traits, worth what an NP or buff `against` them gives (buffValue)
      // the enemy's debuff resistance down (迦尔纳's 貧者の見識: インドラ's 対魔力 lets 伊丽莎白's DEF down through)
      if (enemy && type === 'downTolerance') { (out.opens ??= []).push({ to, value: value / 10, turns }); return; }
      if (enemy && !DEBUFFS[type]) { (out.marks ??= []).push({ to, traits: type === 'addIndividuality' ? [value] : (f.buff?.vals ?? []).slice(), turns }); return; }
      if (!enemy && BUFFS[type]) {
        const colour = (f.buff.self ?? []).map((x) => COLOUR_TRAIT[x]).find(Boolean) ?? null;
        out.buffs.push({ kind: BUFFS[type], to, value: value / 10, turns, count, ...(colour ? { colour } : {}),
          ...((f.buff.op ?? []).length ? { against: f.buff.op } : {}) });
      } else if (enemy && DEBUFFS[type]) {
        out.debuffs.push({ kind: DEBUFFS[type], to, value: type === 'addSelfdamage' ? value : value / 10, turns, count });
      }
      return;
    }
    default:
  }
}

/**
 * What a skill does for a plan, at `level`: {num, name, cd, npNeed, charge: [{to, np}],
 * regen: [{to, np, turns}], buffs: [{kind, to, value, turns, count, colour?, against?}],
 * debuffs: [...], shorten: [{to, by}], cards: ['lock'|'reset'|'exclude'|'recolour'|'aoeCard'],
 * swap?, target}.  `cards`: what it does to the hand (AUTOPLAN A9), judged by the hand odds.  `to` is 'self', 'ally', 'all',
 * 'others', 'enemy' or 'enemies'; np in %, buff values in % (addDamage as is);
 * `target` is true when the skill asks for an ally.  Every option of a choice skill is
 * counted (generous), or with `pick` only that option's (and the functions outside the
 * options).  null for no skill.
 */
export function skillFacts(skill, level = 10, pick = null) {
  if (!skill) return null;
  const out = { num: skill.num ?? null, name: skill.name ?? null, cd: at(skill.cd, level) ?? 0, start: at(skill.start, level) ?? 0, npNeed: null,
    charge: [], regen: [], buffs: [], debuffs: [], shorten: [], cards: [] };
  const need = at(skill.npHigher, level);
  if (typeof need === 'number' && need > 0) out.npNeed = need;
  for (const f of skill.functions ?? []) {
    const val = at(f.svals, level);
    if (pick != null && optionOf(val) != null && optionOf(val) !== pick) continue;
    addFunction(out, f, val);
  }
  out.target = [...out.charge, ...out.regen, ...out.buffs, ...out.shorten].some((x) => x.to === 'ally');
  return out;
}

/**
 * A skill that branches (script.condBranchSkillInfo), as the planner reads it: the branch the sim would cast aimed
 * at another ally (isSelfTarget [0]; `notSelf`: aimed at its caster it does another thing), or the first whose
 * caster traits hold (individuality), or `none`; its functions from the servant's funcSkills or the quest's.  The
 * skill itself when it doesn't branch or the branch isn't in the data.
 */
function branchFor(skill, funcs, questFuncs, traits) {
  if (!skill?.branches?.length) return skill;
  const table = { ...(funcs ?? {}), ...(questFuncs ?? {}) };
  for (const b of skill.branches) {
    if (b.cond === 'isSelfTarget') { if ((b.value?.[0] ?? 0) !== 0) continue; }
    else if (b.cond === 'individuality') { if (!signedOk(b.value ?? [], new Set(traits ?? []), false)) continue; }
    else if (b.cond !== 'none') continue;
    const next = table[b.skill] ?? table[String(b.skill)] ?? null;
    if (!next) return skill;
    return { ...skill, functions: next.functions ?? [], branches: null, ...(b.cond === 'isSelfTarget' ? { notSelf: true } : {}) };
  }
  return skill;
}

/** The option a function belongs to (1-based, as the step's `option.pick`), or null for one outside the options. */
function optionOf(val) {
  if (val?.ActSelectIndex != null) return val.ActSelectIndex + 1;
  if (val?.ActSet != null) return Number(val.ActSet);
  return null;
}

/**
 * The options a player chooses between (AUTOPLAN A1): [pick], or [] when the skill has none.
 * A weighted set is the game's pick (ActSetWeight) and a battle-point set follows the battle
 * points: neither is a choice.  An NP-colour choice (tdTypeChange) is left out too: its dialog
 * shows the colours in another order than the data's options.
 */
export function choicePicks(skill, level = 10) {
  const picks = new Set();
  for (const f of skill?.functions ?? []) {
    const val = at(f.svals, level) ?? {};
    const pick = optionOf(val);
    if (pick == null) continue;
    if (val.ActSetWeight != null || val.TriggeredTargetBattlePointRateRange != null) return [];
    if (/^tdTypeChange/.test(f.buff?.type ?? '')) return [];
    picks.add(pick);
  }
  return [...picks].sort((a, b) => a - b);
}

/** An NP's use for a plan: {colour, area: 'all'|'one'|'none', charge: [{to, np}], dies} (at NP level `level`, OC1); dies: it kills its own servant. */
export function npFacts(np, level = 1) {
  if (!np) return { colour: null, area: 'none', charge: [], dies: false };
  const out = { charge: [], regen: [], buffs: [], debuffs: [], shorten: [] };
  let area = 'none';
  let dies = false;
  let kills = null;
  let death = false;
  for (const f of np.functions ?? []) {
    if (String(f.type).startsWith('damageNp')) {
      area = f.target === 'enemyAll' ? 'all' : area === 'all' ? 'all' : 'one';
      // extra damage against a trait or a state on the enemy (莉莉丝's: 3012, 魅了's): the Correction over 100%
      const v = at(f.svals, level);
      if (v?.Target && v?.Correction > 1000) (out.special ??= []).push({ trait: v.Target, value: (v.Correction - 1000) / 10 });
    }
    // the NP kills its own servant (Arash, 松永久秀): it fires once, then the next back-line servant comes in
    else if ((f.type === 'forceInstantDeath' || f.type === 'instantDeath') && (f.target === 'self' || f.target === 'commandTypeSelfTreasureDevice')) dies = true;
    // the NP kills another ally (陈宫's: the first on the field who isn't him), who leaves the same way
    else if ((f.type === 'forceInstantDeath' || f.type === 'instantDeath') && (f.target === 'ptSelfAnotherFirst' || f.target === 'ptSelfAnotherLast')) {
      kills = f.target === 'ptSelfAnotherFirst' ? 'first' : 'last';
    }
    // a chance to kill the enemies outright (尼托克丽丝's): a death-rate up is worth something to it
    else if (f.type === 'instantDeath' && (f.target === 'enemy' || f.target === 'enemyAll')) { death = true; addFunction(out, f, at(f.svals, level)); }
    else addFunction(out, f, at(f.svals, level));
  }
  return { colour: CARD[Number(np.card)] ?? null, area, charge: out.charge, buffs: out.buffs, debuffs: out.debuffs, dies, ...(kills ? { kills } : {}), ...(death ? { death } : {}),
    ...(out.special ? { special: out.special } : {}), ...(out.marks ? { marks: out.marks } : {}) };
}

/**
 * An NP-colour choice of the servant `u` at team place index `i` (太空伊什塔尔's skill 2: the
 * player's tdTypeChange, whose dialog asks Quick, Arts or Buster): [{skill, pick, colour}] for
 * each colour the dialog offers, or null.  Its options aren't in the data's order
 * (choicePicks leaves them out); the dialog's (choices.js) are.
 */
function npColourChoice(u, i) {
  for (const [j, s] of (u?.skills ?? []).entries()) {
    if (!(s?.functions ?? []).some((f) => f.buff?.type === 'tdTypeChange' && f.team !== 'enemy')) continue;
    const choice = choiceOf(u.name, j + 1);
    if (!choice) continue;
    const out = choice.options.map((_, k) => ({ skill: j + 1, pick: k + 1, colour: colourOfPick(u.name, j + 1, k + 1) })).filter((x) => x.colour);
    if (out.length > 1) return out;
  }
  return null;
}

/**
 * What a skill's delayFunction casts when its wait ends ({turns, facts}: the facts of that skill at
 * its level), or null: 伊什塔尔's skill 3 gives nothing now and, at the end of the turn, her ATK up
 * and the others' cards kept out of the next deal.  `funcs`: the servant's funcSkills.
 */
function laterOf(skill, level, funcs) {
  for (const f of skill?.functions ?? []) {
    if (f.buff?.type !== 'delayFunction' || f.team === 'enemy') continue;
    const val = at(f.svals, level) ?? {};
    const payload = funcs[val.Value] ?? funcs[String(val.Value)];
    if (payload) return { turns: val.Turn ?? 1, facts: skillFacts(payload, val.Value2 || 1) };
  }
  return null;
}

/** Whether a skill's turn-end trigger puts its holder to sleep (donotAct) with no end (Turn -1): 奥伯龙's skill 3. */
function sleepsOf(skill, level, funcs) {
  for (const f of skill?.functions ?? []) {
    if (!['selfturnendFunction', 'delayFunction'].includes(f.buff?.type) || f.team === 'enemy') continue;
    const val = at(f.svals, level) ?? {};
    const payload = funcs[val.Value] ?? funcs[String(val.Value)];
    if ((payload?.functions ?? []).some((g) => g.buff?.type === 'donotAct' && (at(g.svals, 1)?.Turn ?? -1) < 0)) return true;
  }
  return false;
}

/** What a delayed skill's payload is worth to the NP of `firer` on the turn it lands (a hand of only
 *  the firer's cards counts for a crit-card plan: the stars all go to them).  A card finisher
 *  (`cardColour`) is helped as well when it isn't on the field as the skill is cast (`onField`
 *  false): the cards kept out are the others' there, and it comes in after (Order Change). */
export function laterValue(facts, s, owner, firer, critCards, cardColour = null, onField = true) {
  if (!s?.later || !firer) return 0;
  const v = buffValue(facts, s.later.facts, owner, firer, true, critCards, cardColour);
  const mine = owner === firer || (cardColour && !onField);
  const only = critCards && mine && (s.later.facts.cards ?? []).includes('exclude') ? 100 : 0;
  return v + only;
}

/** The NP colours each servant with an NP-colour choice can play, by team place index: [[colour]]. */
export function npColourChoices(input) {
  return fieldStart(input).map((u, i) => npColourChoice(u, i)?.map((x) => x.colour) ?? null);
}

/**
 * The party and quest as the planner reads them: {units: six places, each null or {who, name,
 * atk, gauge, regen, free, np: npFacts, skills: [skillFacts x3]}, mc: [skillFacts], swap, waves:
 * [{w, enemies, hp, most, needs: 'all'|'one', cards}]}.  gauge is what a servant has on taking
 * the field; free[k] the NP it gets after its k-th turn on the field with nothing used (CEs and
 * passives that charge later: sim.js fieldStart); the NP's charge includes what the skills cast
 * after it give (a CE's treasureDeviceAfterFunction); `cards`: the Wave is small enough that
 * cards might clear it (generous, CARD_REACH).
 */
/** The colour of most of a deck's cards (Atlas "1" Arts, "2" Buster, "3" Quick), Buster first on a tie. */
function deckColour(cards) {
  const n = { buster: 0, quick: 0, arts: 0 };
  for (const c of cards ?? []) { const k = CARD[Number(c)]; if (k) n[k] += 1; }
  return ['buster', 'quick', 'arts'].reduce((a, b) => (n[b] > n[a] ? b : a));
}

/**
 * The deal model (docs/autoplan-crit-plan.md B6b): the chance every crit turn of a plan is dealt the cards its
 * crits need.  `deals` [{deck, block, cards, need: [{set, k}]}] as the sim records them (sim turn `deal`): the
 * shuffle, which block of five of it the hand is (a lock's frozen five are the block it froze), the cards the
 * shuffle held (`place:index`), and per need at least `k` of the cards in `set`.  Exact: the hands of one
 * shuffle are disjoint blocks of five of it (cards played don't go back), so its needs are judged together
 * (multivariate hypergeometric over the cards grouped by the needs they count for); shuffles are independent.
 */
export function dealChance(deals) {
  // a deal with another branch (`or`: a reset cast only on a wrong hand, a lock only on a right one; B6c): its cards
  // are dealt in the one or else the other, A or B: P(rest, A) + P(rest, B) - P(rest, A, B), each exact
  const at = (deals ?? []).findIndex((d) => d?.or && d.need?.length);
  if (at >= 0) {
    const { or, ...a } = deals[at];
    const b = { ...or, need: a.need };
    const rest = deals.filter((_, i) => i !== at);
    return dealChance([...rest, a]) + dealChance([...rest, b]) - dealChance([...rest, a, b]);
  }
  const decks = new Map();
  for (const d of deals ?? []) {
    if (!d?.need?.length) continue;
    const g = decks.get(d.deck) ?? { cards: d.cards ?? [], needs: [] };
    for (const n of d.need) g.needs.push({ block: d.block, set: n.set, k: n.k });
    decks.set(d.deck, g);
  }
  let p = 1;
  for (const g of decks.values()) p *= deckChance(g.cards, g.needs);
  return p;
}

const fact = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
const deckMemo = new Map();
function deckChance(cards, needs) {
  // the same cards needed twice in one block: the larger count
  const merged = new Map();
  for (const n of needs) {
    const id = `${n.block}|${n.set.slice().sort().join(',')}`;
    const m = merged.get(id);
    if (!m || n.k > m.k) merged.set(id, { block: n.block, set: new Set(n.set), k: n.k });
  }
  const list = [...merged.values()];
  const key = `${cards.join(',')}/${[...merged.keys()].sort().map((id) => `${id}=${merged.get(id).k}`).join(';')}`;
  if (deckMemo.has(key)) return deckMemo.get(key);
  const size = cards.length;
  // the bins: each block of five, and what's left over (fewer than five, never dealt)
  const bins = [];
  for (let i = 0; i + 5 <= size; i += 5) bins.push(5);
  if (size % 5) bins.push(size % 5);
  let p;
  if (list.some((n) => n.block >= bins.length || n.block >= Math.floor(size / 5))) p = 0;
  else {
    // the cards grouped by which needs they count for
    const groups = new Map();
    for (const c of cards) {
      const mask = list.reduce((m, n, j) => (n.set.has(c) ? m | (1 << j) : m), 0);
      groups.set(mask, (groups.get(mask) ?? 0) + 1);
    }
    // ways, by (cards in each bin, each need's count so far, capped at its k)
    let states = new Map([[JSON.stringify([bins.map(() => 0), list.map(() => 0)]), 1]]);
    for (const [mask, c] of groups) {
      const next = new Map();
      for (const [sk, w] of states) {
        const [fill, got] = JSON.parse(sk);
        const split = (b, left, xs) => {
          if (b === bins.length - 1) {
            if (fill[b] + left > bins[b]) return;
            const all = [...xs, left];
            const f2 = fill.map((x, i) => x + all[i]);
            const g2 = got.map((x, j) => ((mask >> j) & 1 ? Math.min(list[j].k, x + all[list[j].block]) : x));
            const ways = all.reduce((r, x) => r / fact(x), fact(c));
            const k2 = JSON.stringify([f2, g2]);
            next.set(k2, (next.get(k2) ?? 0) + w * ways);
            return;
          }
          for (let x = 0; x <= Math.min(left, bins[b] - fill[b]); x++) split(b + 1, left - x, [...xs, x]);
        };
        split(0, c, []);
      }
      states = next;
    }
    let good = 0;
    for (const [sk, w] of states) { const [, got] = JSON.parse(sk); if (got.every((x, j) => x >= list[j].k)) good += w; }
    p = good / bins.reduce((r, x) => r / fact(x), fact(size));
  }
  deckMemo.set(key, p);
  return p;
}

/**
 * The servants who may finish a Wave with a critical brave chain of their own cards (a card
 * finisher, crit-card plans only): every servant, the most ATK first.
 */
export function finishersOf(facts) {
  // (B1, docs/autoplan-crit-plan.md: every servant; the sim check, `critBound` in searchPlans, drops those that can't)
  return facts.units.filter(Boolean).sort((a, b) => b.atk - a.atk).map((u) => u.who);
}

export function partyFacts(input) {
  // the cooldown cut a servant's Append 5 gives each skill it uses (shortenSkillAfterUseSkill), 0 without it
  const reloadOf = (i) => {
    const svt = input.data?.servants?.[input.team?.servants?.[i]];
    for (const a of svt?.appends ?? []) {
      const lv = input.settings?.[i]?.appends?.[(a.num ?? 100) - 100];
      if (!(lv > 0)) continue;
      for (const f of a.functions ?? []) {
        if (f.buff?.type === 'shortenSkillAfterUseSkill') return (f.svals?.[lv - 1] ?? f.svals?.[0])?.Value ?? 1;
      }
    }
    return 0;
  };
  const start = fieldStart(input);
  const units = start.map((u, i) => {
    if (!u) return null;
    const np = npFacts(u.np, u.npLevel);
    // an NP-colour choice (太空伊什塔尔's skill 2): the colour this search plays (input.npColours, by
    // team place; else the NP's own), as that skill's one option, and the NP counted in that colour
    const colours = npColourChoice(u, i);
    const playing = colours && (colours.find((c) => c.colour === input.npColours?.[i]) ?? colours.find((c) => c.colour === np.colour) ?? colours[0]);
    if (playing) np.colour = playing.colour;
    for (const x of u.after ?? []) np.charge.push(...(skillFacts(x.skill, x.level)?.charge ?? []));
    const funcs = input.data?.servants?.[u.name]?.funcSkills ?? {};
    // its traits (and those an event or always adds), for a charge that asks the target for some
    const svt = input.data?.servants?.[u.name];
    const event = input.data?.quest?.event ?? 0;
    const traits = [...(svt?.traits ?? []), ...(svt?.traitAdd ?? []).filter((x) => !x.event || x.event === event).flatMap((x) => x.traits ?? [])];
    return {
      who: i + 1, name: u.name, atk: u.atk, gauge: u.gauge, regen: u.regen, free: u.free ?? [], np, aoe: u.aoe ?? [], traits, npLevel: u.npLevel ?? 5,
      // the colour a card finisher plays: its deck's most common, Buster first on a tie
      deck: deckColour(input.data?.servants?.[u.name]?.cards),
      quick: (input.data?.servants?.[u.name]?.cards ?? []).filter((c) => Number(c) === 3).length,
      // how many of its cards are of that colour (a finisher needs three of them dealt)
      deckCount: (input.data?.servants?.[u.name]?.cards ?? []).filter((c) => CARD[Number(c)] === deckColour(input.data?.servants?.[u.name]?.cards)).length,
      skills: u.skills.map((s0, j) => {
        // a skill that branches (ハサン・サッバーハ〔アサシン〕's 三十羽の鳥: 30% NP and ATK for another ally, stars on
        // himself): the branch for another ally, as the sim casts it (Battle.branchOf); its ally effects not on him
        const s = branchFor(s0, funcs, input.data?.quest?.funcSkills, traits);
        const facts = skillFacts(s, u.skillLv[j]);
        if (facts && s !== s0 && s.notSelf) {
          facts.notSelf = true;
          for (const list of [facts.charge, facts.regen, facts.buffs, facts.shorten]) for (const x of list) if (x.to === 'ally') x.notOwner = i + 1;
        }
        // a choice the run can make (its dialog is known): one set of facts per option
        const choice = facts && choiceOf(u.name, j + 1);
        const picks = choice ? choicePicks(s, u.skillLv[j]).filter((p) => p <= choice.options.length) : [];
        if (picks.length > 1) facts.options = picks.map((pick) => ({ pick, dialog: choice.dialog, facts: skillFacts(s, u.skillLv[j], pick) }));
        if (playing && playing.skill === j + 1) facts.options = [{ pick: playing.pick, dialog: choice.dialog, facts: { ...facts }, colour: playing.colour }];
        // a delayed skill (伊什塔尔's skill 3: next turn her ATK up and only her cards dealt): what it casts
        const later = facts && laterOf(s, u.skillLv[j], funcs);
        if (later) facts.later = later;
        // it puts its target to sleep for good as the turn ends (奥伯龙's skill 3, 夢のおわり: 永久睡眠): never on one who fires again
        if (facts && sleepsOf(s, u.skillLv[j], funcs)) facts.sleeps = true;
        // 技能再装填 (Append 5): each skill's cooldown is cut once after use (generous: every skill)
        if (facts && reloadOf(i)) facts.cd = Math.max(1, facts.cd - reloadOf(i));
        return facts;
      }),
    };
  });
  // master skills' cooldowns as they pass: each turn takes 1 + the Grand board's speed-up off them
  const faster = start.masterFaster ?? 0;
  const mc = (input.data?.mc?.skills ?? []).map((s) => {
    const facts = skillFacts(s, mcLevelOf(input.team));
    if (facts && faster > 0) facts.cd = Math.max(1, Math.ceil(facts.cd / (1 + faster)));
    return facts;
  });
  const atk = Math.max(0, ...units.map((u) => u?.atk ?? 0));
  // an Extra that hits every enemy (U-奥尔加玛丽): a brave chain may clear more than four (AUTOPLAN A7)
  const aoeExtra = units.some((u) => u?.aoe?.includes('extra'));
  const waves = (input.data?.quest?.waves ?? []).map((wave, w) => {
    const hp = (wave.enemies ?? []).map((e) => e.hp ?? 0);
    const total = hp.reduce((a, b) => a + b, 0);
    return { w, enemies: hp.length, hp: total, most: Math.max(0, ...hp), needs: hp.length > 1 ? 'all' : 'one',
      cards: (hp.length <= CARD_HITS || aoeExtra) && total <= atk * CARD_REACH };
  });
  // traits a buff in the party can give (诺克娜蕾·雅兰杜's skill 2: マイフェアソルジャー, 2873, which her skill 1's
  // charge asks for): a charge that asks for one of them may reach anyone
  const grantable = new Set();
  const scan = (skill) => (skill?.functions ?? []).forEach((f) => {
    for (const v of f.buff?.vals ?? []) grantable.add(v);
    if (f.buff?.type === 'addIndividuality') for (const sv of f.svals ?? []) if (typeof sv?.Value === 'number') grantable.add(sv.Value);
  });
  start.forEach((u) => {
    if (!u) return;
    const svt = input.data?.servants?.[u.name];
    for (const sk of [...(svt?.skills ?? []), ...(svt?.passives ?? []), ...(svt?.appends ?? [])]) scan(sk);
    for (const sk of Object.values(svt?.funcSkills ?? {})) scan(sk);
  });
  for (const sk of input.data?.mc?.skills ?? []) scan(sk);
  return { units, mc, swap: mc.some((s) => s?.swap), waves, grantable };
}

// ------------------------------------------------------------- what the plans can't count on
/**
 * What the sim (and so every plan) gets wrong or can't see for this party, from the game data
 * alone (nothing is simulated):
 *   {code: 'missing', kind, name}: a servant, CE, mystic code or the quest the app has no data
 *     for (the plans leave it out; the quest has no name of its own here);
 *   {code: 'noAppends', who, from: 'append'}: the servant has append skills and the settings set none;
 *   {code: 'bonus', who, what, from: 'extra'}: an event (or bond) bonus counted on this quest;
 *   {code: 'bondBonus', who, what, bond, from: 'extra'}: a bond bonus for this quest left out (bond level unknown);
 *   {code: 'target' | 'chance' | 'random' | 'unsupported', who, what, num, from, ...}: the sim's own notes
 *     for one of their functions (sim.js functionNotes): who the servant (null: the mystic
 *     code), what the skill's name (null when it has none), num its number, from 'skill', 'np',
 *     'passive', 'append', 'ce' or 'mc'.
 * Every form's skills and NPs are looked at, at the party's levels.  Each note once.
 */
export function partyNotes(input) {
  const out = [];
  const seen = new Set();
  const add = (x) => { const k = JSON.stringify(x); if (!seen.has(k)) { seen.add(k); out.push(x); } };
  for (const m of [...(input.data?.missing ?? []), ...(input.data?.failed ?? [])]) add({ code: 'missing', kind: m.kind ?? null, name: m.name ?? null });
  for (const m of input.data?.stale ?? []) add({ code: 'stale', kind: m.kind ?? null, name: m.name ?? null });
  const scan = (who, from, item, level) => {
    for (const f of item?.functions ?? []) {
      for (const [code, args] of functionNotes(f, at(f.svals, level) ?? {})) {
        add({ code, who, what: item.name ?? null, num: item.num ?? null, from, ...args });
      }
    }
  };
  const names = input.team?.servants ?? [];
  names.forEach((name, i) => {
    const svt = name ? input.data?.servants?.[name] : null;
    if (!svt) return;
    const set = input.settings?.[i] ?? {};
    for (const s of svt.skills ?? []) scan(name, 'skill', s, set.skills?.[(s.num ?? 1) - 1] ?? 10);
    for (const np of svt.nps ?? []) scan(name, 'np', np, svt.lockNp ?? set.np ?? 1);      // 终章's 玛修: 宝具 5
    for (const s of svt.passives ?? []) scan(name, 'passive', s, 1);
    for (const s of svt.appends ?? []) {
      const lv = set.appends?.[(s.num ?? 100) - 100];
      if (lv) scan(name, 'append', s, lv);
    }
    // event and bond bonuses on this quest (extraPassive): those counted, and bond bonuses left out
    // because the bond level isn't known (none of that slot's ranks reached)
    const fields = new Set(input.data?.quest?.fields ?? []);
    const now = typeof input.now === 'number' ? input.now : Date.now() / 1000;
    const keyOfExtra = (x) => `${x.when?.num}|${JSON.stringify(x.functions?.[0]?.qtvals ?? [])}`;
    const counted = new Set();
    for (const x of extrasOf(svt, set, input.data?.quest?.event ?? 0)) {
      if (!bonusOn(x, fields)) continue;
      counted.add(keyOfExtra(x));
      add({ code: 'bonus', who: name, what: x.name ?? null, num: x.num ?? null, from: 'extra' });
      scan(name, 'extra', x, 1);
    }
    const unknown = new Map();
    for (const x of svt.extras ?? []) {
      const w = x.when ?? {};
      if (!w.bond || (w.from && now < w.from) || (w.to && now > w.to) || !bonusOn(x, fields) || counted.has(keyOfExtra(x))) continue;
      const k = keyOfExtra(x);
      if (!unknown.has(k) || unknown.get(k).when.bond > w.bond) unknown.set(k, x);
    }
    for (const x of unknown.values()) add({ code: 'bondBonus', who: name, what: x.name ?? null, num: x.num ?? null, from: 'extra', bond: x.when.bond });
    // append skills the servant has but the settings leave off (a support, or not in the roster): said, never assumed
    if ((svt.appends ?? []).length && !(set.appends ?? []).some((x) => x > 0)) add({ code: 'noAppends', who: name, what: null, num: null, from: 'append' });
    const ce = set.ce ? input.data?.ces?.[set.ce] : null;
    for (const s of (ce ? (set.ceMlb ? ce.mlb : ce.skills) : null) ?? []) {
      scan(name, 'ce', { ...s, name: ce.name }, 1);
      // a CE's triggers: what the skills they cast do (NP later, NP after the NP, ...)
      for (const f of s.functions ?? []) {
        const sub = f.buff ? ce.funcSkills?.[at(f.svals, 1)?.Value] : null;
        if (sub) scan(name, 'ce', { ...sub, name: ce.name, num: s.num }, 1);
      }
    }
  });
  (input.data?.mc?.skills ?? []).forEach((s) => scan(null, 'mc', s, mcLevelOf(input.team)));
  // the mystic code's Order Change is a step of the plan, not an effect it misses
  return out.filter((x) => !(x.from === 'mc' && x.code === 'unsupported' && x.type === 'replaceMember'));
}

export const KIND_WEIGHT = { atk: 1, card: 1, np: 1, power: 1, special: 0.5, def: 1, cardDef: 1, overcharge: 0, gain: 0.2, crit: 0, plus: 0, star: 0 };

/** Whether charge `c` reaches team member `who`: a charge that asks for traits (`need`) only one with any of them;
 * one a branching skill gives another ally (`notOwner`) not its caster. */
export function chargeMeets(facts, c, who) {
  if (c.notOwner != null && c.notOwner === who) return false;
  if (!c.need?.length) return true;
  const traits = facts.units[who - 1]?.traits ?? [];
  return c.need.some((t) => traits.includes(t) || facts.grantable?.has(t));
}

/** An NP that deals no damage but helps: buffs for us, or debuffs on them (阿斯忒里俄斯's defence down). */
export function supportNp(u) {
  return Boolean(u && u.np?.area === 'none' && (u.np.buffs?.length || u.np.debuffs?.some((d) => d.kind !== 'plus')));
}

/** How much a skill's buffs and debuffs add to `firer`'s NP this turn (0: nothing). */
export function buffValue(facts, s, owner, firer, firesAgain, critCards = false, cardColour = null) {
  if (!s || !firer) return 0;
  // a card finisher (cardColour: its cards' colour): what raises its critical cards, not an NP
  const colour = cardColour ?? facts.units[firer - 1]?.np?.colour;
  let v = 0;
  const reachesFirer = (to) => to === 'all' || to === 'ally' || (to === 'self' && owner === firer) || (to === 'others' && owner !== firer);
  for (const b of s.buffs) {
    if (!reachesFirer(b.to)) continue;
    if (b.kind === 'card' && b.colour && b.colour !== colour) continue;
    if (cardColour) {
      if (b.kind === 'np' || b.kind === 'overcharge' || b.kind === 'gain') continue;
      if (b.kind === 'star') { v += b.value; continue; }       // stars (and star rates, %) for its crits
    }
    if (b.kind === 'gain' && !firesAgain) continue;
    if (b.kind === 'overcharge') { v += b.value * 200; continue; }
    // the cards are critical in a crit-card plan (a crit-damage up is worth an ATK up there)
    v += (b.kind === 'crit' && critCards ? 1 : KIND_WEIGHT[b.kind] ?? 0) * b.value;
  }
  // a cooldown cut on a servant who fires again: their skills are back sooner (a Mystic Code's
  // skill 3 on the NP servant before the next Wave), worth a big buff a turn cut
  if (firesAgain) for (const sh of s.shorten ?? []) if (reachesFirer(sh.to)) v += 200 * sh.by;
  // a delayed skill lands on the next turn: worth it when the firer fires again
  if (firesAgain && s.later) v += laterValue(facts, s, owner, firer, critCards);
  // a state on the enemy carrying a trait the firer's NP or buffs hit harder (魅了 for 莉莉丝's NP); for a card finisher
  // only its skills' power against a trait (ガンド's 3005 for 阿周那〔Alter〕's skill 1), which its cards carry too
  {
    const u = facts.units[firer - 1];
    const against = [...(cardColour ? [] : (u?.np?.special ?? []).map((x) => ({ traits: [x.trait], value: x.value }))),
      ...[...(cardColour ? [] : u?.np?.buffs ?? []), ...(u?.skills ?? []).flatMap((k) => k?.buffs ?? [])].filter((b) => b.against?.length && (b.kind === 'power' || (!cardColour && b.kind === 'special')))
        .map((b) => ({ traits: b.against, value: b.value * (KIND_WEIGHT[b.kind] ?? 1) }))];
    for (const m of s.marks ?? []) for (const a of against) if (a.traits.some((t) => m.traits.includes(t))) v += a.value;
  }
  // the enemy's buffs taken off, or its debuff resistance lowered: worth a small buff (it's tried; tidying drops it
  // where the enemy has no buff, or resists nothing the party puts on it)
  if ((s.strips ?? []).length) v += 5;
  if ((s.opens ?? []).length && !cardColour) v += 5;
  for (const d of s.debuffs) {
    if (d.kind === 'plus') continue;
    // a death-rate up (the Mystic Code's 境界を視る): for an NP that kills outright, the sim rolls it
    if (d.kind === 'death') { if (!cardColour && facts.units[firer - 1]?.np?.death) v += d.value * 0.5; continue; }
    v += (KIND_WEIGHT[d.kind] ?? 0) * d.value;
  }
  return v;
}

/**
 * What using a skill spends, whoever it ends up helping (AUTOPLAN D3): its NP (to everyone counts
 * three times), its buffs and debuffs by kind, an overcharge as 200 a stage.  The beam keeps the
 * plans that spend less, so the big buffs stay for the Waves that need them.
 */
export function worthOf(s) {
  if (!s) return 0;
  const times = (to) => (to === 'all' ? 3 : to === 'others' ? 2 : 1);
  let v = 0;
  for (const c of s.charge ?? []) if (c.np > 0) v += c.np * times(c.to);
  for (const b of s.buffs ?? []) v += (b.kind === 'overcharge' ? b.value * 200 : (KIND_WEIGHT[b.kind] ?? 0) * b.value) * times(b.to);
  for (const d of s.debuffs ?? []) v += (KIND_WEIGHT[d.kind] ?? 0) * d.value;
  return v + 1;          // a skill with nothing the planner names still costs a little
}
