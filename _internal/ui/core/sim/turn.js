// 战斗模拟 (ui/core/sim.js): One turn of the plan: its steps (skills, the mystic code, Order Change, targets, spells), the chain resolved from
// the plan and the dealt hand (fillFromHand), and the turn played (playTurn).

import { best as bestChain, pickRule } from '../chainscore.js';
import { autoGoal, cardColourOf, cardCritStateOf, cardOwnerOf, chainOf, isCard, resolveAuto } from '../team.js';
import { orderPicks, pickBranch, rankByOrder, stepSkip } from '../turnrules.js';
import { ARTS_CHAIN_NP, CARD, CHAIN_LEN, CHAIN_TRAIT, clamp, condUnmet, CRIT_AT, EXTRA_MOD_GRAND, EXTRA_MOD_SINGLE, FIRST_ARTS_NP, FIRST_BUSTER_ATK, FIRST_QUICK_STAR, round2, STAR_HOLD_MAX } from './rules.js';
import { classOf, condNow, gainGauge, hasHp, lands, sumBuffs } from './units.js';
import { codeCharge, codeWorth } from './stars.js';
import { npColourOf, unitForms } from './forms.js';
import { npColours } from './run.js';

/**
 * Full chain in play order for the sim (mirrors team.chainPlaces, no React):
 * {slot, kind:'np'|'card', place, colour?}.  A card's place is card:<n> /
 * card:<n>:<colour>, else the brave-chain's one NP servant or a custom order's
 * servant; colour from the entry, else a colour rule / custom colour criterion.
 * Bare auto cards keep place and/or colour null -> unknown (no SlotSim).
 */
function resolveChain(turn) {
  const chain = chainOf(turn);
  const rule = turn?.cards ?? 'np-first';
  const nps = chain.filter((c) => !isCard(c) && c != null);
  const first = typeof rule === 'object' && Array.isArray(rule?.order) ? rule.order[0] : null;
  const ruleColour = typeof rule === 'string' && rule.startsWith('colour:') ? rule.slice(7)
    : first?.startsWith('colour:') ? first.slice(7) : null;
  const ruled = rule === 'brave-chain' && nps.length === 1 ? nps[0]
    : first?.startsWith('servant:') ? Number(first.slice(8)) : null;
  // only: the turn plays the cards listed and no more (a Laplace share's turn of fewer than three attacks:
  // Chaldea decides its chain by those, share 96117's 有珠 and スカディ NPs, no Mighty chain)
  const padded = turn?.only && chain.length ? chain.slice(0, CHAIN_LEN)
    : [...chain, ...Array(Math.max(0, CHAIN_LEN - chain.length)).fill(null)].slice(0, CHAIN_LEN);
  return padded.map((c, slot) => {
    if (c != null && !isCard(c)) return { slot, kind: 'np', place: c, colour: null };
    const asked = cardOwnerOf(c);
    // the deck card the plan names (turn.deck, a Laplace share's), else one chosen (withDeckCards) or dealt
    const named = asked ? turn?.deck?.[slot] : null;
    // a free place's own priority list (turn.picks): with no hand, its first servant and colour criteria say
    // whose card and which colour it plays
    const pick = (c == null || c === 'card') && Array.isArray(turn?.picks?.[slot]) && turn.picks[slot].length ? turn.picks[slot] : null;
    const pickColour = pick?.find((k) => k.startsWith('colour:'))?.slice(7) ?? null;
    const pickPlace = Number(pick?.find((k) => k.startsWith('servant:'))?.slice(8)) || null;
    // crit: 'crit' (it does), 'stars' (the stars decide), null (it doesn't)
    return { slot, kind: 'card', place: asked ?? (pick ? pickPlace : ruled) ?? null, colour: cardColourOf(c) ?? (pick ? pickColour : ruleColour),
             crit: cardCritStateOf(c), asked, askedColour: cardColourOf(c), ...(pick ? { pick } : {}), ...(Number.isInteger(named) ? { index: named } : {}) };
  });
}

/**
 * The chain as a run plays it from the dealt hand (decide.py with battle/chain.py,
 * here core/chainscore.js): an NP below 100% gives its place to a card (its slot
 * stays, marked low, and a card follows it), and every card place not pinned to a
 * servant and a colour takes the hand card the scorer picks for the turn's built-in
 * rule.  A fully pinned place keeps its card (taken out of the hand when it is
 * there); in the shuffles (`dealt`) one the deal didn't show is replaced by the
 * dealt card the scorer finds closest to it, as a run has to.  Fallbacks ({try, else}) play the first tried chain the hand can make,
 * else their else rule.  A user's priority list, or no hand, leaves the places as planned.
 */
function fillFromHand(b, slots, turnRule) {
  if (!b.useHand || !b.hand.length || !turnRule) return slots;
  const target = b.aimed();
  const effect = (unit) => {
    if (!unit || !target) return null;
    const rate = b.rules.classes?.[classOf(unit)]?.[classOf(target)] ?? 1000;     // class affinity: the card's 克制 / 抵抗
    return rate > 1000 ? 'weak' : rate < 1000 ? 'resist' : 'normal';
  };
  // each card's crit chance from the stars held, as the run reads it off the card (the scorer weighs it)
  const dealt = b.hand.map((c, i) => ({ i, unit: b.field[c.place - 1], colour: c.colour, index: c.index, stars: true })).filter((x) => x.unit);
  const chances = b.stars > 0 ? b.critChances(dealt).chance : [];
  const pool = b.hand.map((c, i) => ({ slot: i + 1, owner: c.place, colour: c.colour, effectiveness: effect(b.field[c.place - 1]),
    crit: chances[i] != null ? Math.round(chances[i] * 100) : null, group: null, index: c.index,
    code: b.field[c.place - 1]?.set?.codes?.[c.index] || 0 }));      // the 指令纹章 the settings put on that card
  const pattern = [];
  const npColours = {};
  const low = new Set();
  for (const x of slots) {
    if (x.kind === 'np') {
      const unit = x.place ? b.field[x.place - 1] : null;
      if (unit && unit.gauge >= 100) {
        pattern.push(x.place);
        npColours[x.place] = CARD[Number(b.npOf(unit)?.card)] ?? null;
        continue;
      }
      low.add(x.slot);
      pattern.push('card');
      continue;
    }
    if (x.asked && x.askedColour) {
      // the deck card the plan names, when it is dealt; else any of that servant's in that colour
      const named = x.index != null ? pool.findIndex((c) => c.owner === x.asked && c.colour === x.askedColour && c.index === x.index) : -1;
      const i = named >= 0 ? named : pool.findIndex((c) => c.owner === x.asked && c.colour === x.askedColour);
      // not dealt: the place takes the dealt card that matches it best (that servant's in another colour,
      // another's in that colour), as the run does (battle/chain.py _fits): U－奥尔加玛丽 has two Busters,
      // and a third named one is never in her hand (share 92729)
      // (in the shuffles, which stand for real runs; a single run plays the plan's cards, as Laplace does)
      if (i < 0 && b.dealt) {
        pattern.push(`card:${x.asked}:${x.askedColour}`);
        continue;
      }
      const fixed = i >= 0 ? pool.splice(i, 1)[0] : { slot: 0, owner: x.asked, colour: x.askedColour, effectiveness: effect(b.field[x.asked - 1]) };
      // the dealt card: its command code (in the shuffles; a single run plays the card the plan names)
      if (fixed.index != null && (x.index == null || b.dealt)) x.index = fixed.index;
      pattern.push({ fixed: { ...fixed, crit: x.crit === 'crit' ? 100 : 0 } });
      continue;
    }
    pattern.push(x.asked ? `card:${x.asked}` : 'card');
  }
  // a free place with its own priority list (turn.picks) takes its best card first, in chain order (decide.py
  // _chain); the rule fills the others from the cards left, the decided ones counted in the chain.  With 宝具卡
  // ('np') in the list a charged NP not in the chain competes too (its colour, its servant's 克制, no crit; slot
  // 5 + place, after the cards on a full tie): when it ranks first the place fires it
  const ready = !slots.some((x) => x.pick?.includes('np')) ? [] : [1, 2, 3].filter((p) => {
    const unit = b.field[p - 1];
    return unit && unit.gauge >= 100 && !pattern.includes(p) && !condUnmet(b.npOf(unit)?.conds, unit.npLevel, condNow(b, unit));
  });
  slots.forEach((x, i) => {
    if (!x.pick || pattern[i] !== 'card' || low.has(x.slot)) return;
    const nps = x.pick.includes('np') ? ready.map((p) => ({ slot: 5 + p, owner: p, np: true, colour: CARD[Number(b.npOf(b.field[p - 1])?.card)] ?? null,
      effectiveness: effect(b.field[p - 1]), crit: 0, group: null })) : [];
    if (!pool.length && !nps.length) return;
    const card = rankByOrder([...pool, ...nps], x.pick)[0];
    if (card.np) {
      pattern[i] = card.owner;
      npColours[card.owner] = card.colour;
      ready.splice(ready.indexOf(card.owner), 1);
      return;
    }
    pool.splice(pool.indexOf(card), 1);
    pattern[i] = { fixed: card, picked: true };
  });
  const rule = pickRule(pool, pattern, turnRule, npColours);
  // a user card rule ranks the dealt cards by its criteria, as the run does (turnrules.js orderPicks); a built-in
  // one plays the best chain
  const custom = rule && typeof rule === 'object' && Array.isArray(rule.order);
  if (typeof rule !== 'string' && !custom) return slots;
  const slotsOf = custom
    ? orderPicks(pool, pattern.map((e) => (typeof e === 'string' ? e : 'np')), rule.order)
    : bestChain(pool, pattern, rule, npColours);
  const picked = slotsOf.map((n) => pool.find((c) => c.slot === n));
  const out = [];
  let next = 0;
  slots.forEach((x, i) => {
    const entry = pattern[i];
    if (entry?.picked) {
      const card = entry.fixed;
      out.push({ slot: x.slot, kind: 'card', place: card.owner, colour: card.colour, crit: 'stars', fromHand: true, index: card.index });
      return;
    }
    if (typeof entry === 'number' && x.kind === 'card') { out.push({ slot: x.slot, kind: 'np', place: entry, colour: null, picked: true }); return; }
    if (typeof entry === 'number' || (entry && typeof entry === 'object')) { out.push(x); return; }
    const card = picked[next++];
    if (low.has(x.slot)) out.push(x);
    out.push(card
      // a card the rule picks crits as its stars let it, as in the game
      ? { slot: x.slot, kind: 'card', place: card.owner, colour: card.colour, crit: 'stars', fromHand: true, index: card.index }
      : { ...x, kind: 'card', place: x.kind === 'np' ? null : x.place, colour: x.kind === 'np' ? null : x.colour });
  });
  return out;
}

/**
 * Which of a servant's deck cards each planned card is, for its command code: a dealt card is
 * itself; for the rest, the last place first, the card of that colour whose code adds most damage
 * (two Busters planned: the one with the crit-damage code goes last, where a card hits hardest); with equal damage,
 * the one whose code charges its NP (花の魔術師 on 亚瑟's second Arts, share 50361).
 */
function withDeckCards(b, slots) {
  const taken = new Set(slots.filter((x) => x.kind === 'card' && x.index != null && x.place).map((x) => `${x.place}:${x.index}`));
  for (let i = slots.length - 1; i >= 0; i--) {
    const x = slots[i];
    if (x.kind !== 'card' || x.index != null || !x.place) continue;
    const unit = b.field[x.place - 1];
    const colour = unit ? b.commandColour(unit, x.colour) : null;
    if (!unit || !colour) continue;
    let best = null;
    (unit.deck ?? []).forEach((type, index) => {
      if (CARD[Number(type)] !== colour || taken.has(`${x.place}:${index}`)) return;
      const worth = codeWorth(b.codeOf(unit, index));
      const charge = codeCharge(b.codeOf(unit, index));
      if (!best || worth > best.worth || (worth === best.worth && charge > best.charge)) best = { index, worth, charge };
    });
    if (best) { x.index = best.index; x.chosen = true; taken.add(`${x.place}:${best.index}`); }
  }
  return slots;
}

/** A step's or a turn's success bar (`bar`, permille: a share's threshold), else 1000. */
const barOf = (x) => (typeof x?.bar === 'number' && x.bar > 0 ? x.bar : 1000);

/** Skills, the mystic code, targets and spells of one turn. The chain and the turn's end are separate. */
export function applySteps(b, turn, count = Infinity) {
  const steps = [];
  const list = turn?.do ?? [];
  const n = Math.min(list.length, count < 0 ? 0 : count);
  // the plan's rules as the run plays them (core/turnrules.js, battle/decide.py): a step's `if` by the NP
  // as the turn starts (not what the turn's earlier steps charged), `unless` by the dealt hand, a step
  // aimed at a fallen ally left out
  const startNp = b.front().map((u) => (u ? u.gauge : 0));
  const hand = b.useHand && b.hand.length ? b.hand.map((c) => ({ owner: c.place, colour: c.colour, group: null })) : null;
  for (let i = 0; i < n; i++) {
    const step = list[i];
    b.bar = barOf(step);
    b.swapChoice = Array.isArray(step?.swap) ? step.swap : null;
    let r = null;
    const alive = b.front().map((u) => Boolean(u) && !u.dead && !(hasHp(u) && u.hp <= 0));
    // a step on the hand (docs/autoplan-crit-plan.md B6c) in a run with no hand (Auto plan's search): played on the
    // branch where it is cast (a lock's `if: {cards}` held, a reset's `unless` not), and the deal it changes keeps
    // the other branch (`or`: the hand the turn would have had), for planner.js dealChance to weigh both
    const ifList = step?.if == null ? [] : Array.isArray(step.if) ? step.if : [step.if];
    const onHand = !hand && !b.useHand && (ifList.some((c) => c?.cards != null) || step?.unless?.cards != null);
    const ruled = onHand && ifList.some((c) => c?.cards != null) ? { ...step, if: ifList.filter((c) => c?.cards == null) } : step;
    const before = onHand ? { dealing: b.dealing, fixedDeal: b.fixedDeal } : null;
    const skip = stepSkip(ruled?.if?.length === 0 ? { ...ruled, if: undefined } : ruled, { np: startNp, alive, hand });
    // (a fallen servant's own skills keep the engine's reasons: 'dead', 'empty'; an Order Change for one is left out)
    if (skip && !(skip === 'dead' && Array.isArray(step.skill))) r = { skipped: skip };
    else if (Array.isArray(step?.skill)) r = b.skill(step.skill[0], step.skill[1], step);
    else if (step && 'master' in step) r = b.master(step.master, step);
    else if (step && 'enemy' in step) b.target = step.enemy;
    else if (step && 'spell' in step) r = b.spell(step);
    b.swapChoice = null;
    if (before && !skip) {
      // a reset dealt anew: the hand it replaced is the other branch; a lock froze this hand: the turns it holds
      // keep the hand they would have had (HandMethods.openHand)
      if (b.dealing && b.dealing !== before.dealing && before.dealing) b.dealing = { ...b.dealing, or: before.dealing };
      if (b.fixedDeal && b.fixedDeal !== before.fixedDeal) b.lockOnHand = true;
    }
    steps.push({ ...(r ?? {}), gauges: b.gauges(), hps: b.hps(), field: b.places(), ...(b.showBuffs ? { buffs: b.buffView() } : {}) });
  }
  return steps;
}

/** Cards and charged NPs that will actually play, in chain order. */
function willPlay(b, slots) {
  const out = [];
  for (const { slot, kind, place, colour } of slots) {
    if (kind === 'card') {
      const unit = place ? b.field[place - 1] : null;
      const played = b.commandColour(unit, colour);
      if (!place || !played || !unit) continue;
      out.push({ slot, place, colour: played, unit });
    } else {
      const unit = place ? b.field[place - 1] : null;
      if (!unit || unit.gauge < 100) continue;
      const played = CARD[Number(b.npOf(unit)?.card)] ?? null;
      if (!played) continue;
      out.push({ slot, place, colour: played, unit });
    }
  }
  return out;
}

export function playTurn(b, turn, repeat, { waitHand = false, force = null } = {}) {
  b.streak = null;
  b.startTurn();
  // the battle's turn (field AIs count these), and the quest's own skills that come with it
  b.turnNo = (b.turnNo ?? 0) + 1;
  b.castField(b.wave, b.turnNo);
  b.openHand();
  // what the deal plays (battle/decide.py): the first branch whose hand it has, else the turn itself when its own
  // hand (its `if: {cards}`, if any) is there and it doesn't wait; nothing: a plain attack, the plan stays.  No real
  // deal plays the turn (a waiting one its first branch); the waits used up, the same
  const dealt = b.useHand && b.hand.length ? b.hand.map((c) => ({ owner: c.place, colour: c.colour, group: null })) : null;
  const waits = turn?.otherwise === 'wait' && turn?.branches?.length ? 1 : 0;
  // `force`: the turn (0) or its branch n played whatever the deal (the battle page's branch shown on its own)
  const picked = force != null ? force : dealt ? pickBranch(turn, dealt) : waits;
  const handWait = force == null && waitHand && picked == null;
  const branch = handWait ? 0 : picked ?? waits;
  if (handWait) turn = {};
  else if (branch) turn = turn.branches?.[branch - 1] ?? turn;
  const out = { steps: [], start: { gauges: b.gauges(), hps: b.hps(), hp: b.hp(), forms: unitForms(b), field: b.places(), ...(b.showBuffs ? { buffs: b.buffView() } : {}) }, chain: [], repeat };
  out.steps = applySteps(b, turn);
  // ソンブレロ field AIs: stars from skills may cross the strip threshold this turn
  b.castField(b.wave, b.turnNo, { starsOnly: true });
  // the turn's own roll (`roll`: a Laplace share's attack played at another than the team's), in the run at the
  // team's roll only (simulate's avg: b.turnRolls); the skills before it were played at the team's
  const ownRoll = b.random;
  if (b.turnRolls && typeof turn?.roll === 'number') b.random = turn.roll;
  // the attack's bar holds through the chain and the turn's end
  b.bar = barOf(turn);
  Object.assign(out, b.handView());
  // Face and live limit after this turn's skills (transformServant), for the rest of the turn.
  out.forms = unitForms(b);
  // NP colour after this turn's skills, before the chain and before buffs tick down.
  out.np = b.field.map((u) => (u ? npColourOf(u) : null));
  // the chain in order: known command cards deal damage; NPs fire when gauge is full
  // "auto" plays the goal its place in the plan asks for (team.js autoGoal)
  const rule = resolveAuto(turn?.cards ?? 'np-first', b.at ? autoGoal(b.plan, b.at.w, b.at.k) : 'damage');
  const slots = withDeckCards(b, fillFromHand(b, resolveChain(turn), rule));
  // the crit stars held as the cards are chosen, and each card's chance when the stars decide
  out.stars = round2(b.stars);
  const known = slots.map((x, i) => {
    if (x.kind !== 'card' || !x.place) return null;
    const unit = b.field[x.place - 1];
    const colour = unit ? b.commandColour(unit, x.colour) : null;
    // (`named`: the plan's own deck card, turn.deck; one withDeckCards chose for a colour is any of that colour)
    return unit && colour ? { i, unit, colour, index: x.index ?? null, named: x.index != null && !x.chosen, stars: x.crit === 'stars' } : null;
  }).filter(Boolean);
  const odds = b.critChances(known);
  if (known.some((c) => c.stars)) {
    out.critOdds = round2(odds.all);
    // the cards the crits need dealt (planner.js dealChance): by servant place and colour (or the named card),
    // each the deck cards (`place:index`) that would do, how many of them, and the deal they come from
    const need = new Map();
    for (const c of known.filter((x) => x.stars)) {
      const place = b.field.indexOf(c.unit) + 1;
      const id = c.named ? `${place}#${c.index}` : `${place}:${c.colour}`;
      if (!need.has(id)) {
        b.syncDeck(c.unit);
        const set = c.named ? [`${place}:${c.index}`]
          : (c.unit.deck ?? []).map((type, i) => (CARD[Number(type)] === c.colour ? `${place}:${i}` : null)).filter(Boolean);
        need.set(id, { set, k: 0 });
      }
      need.get(id).k += 1;
    }
    if (b.dealing) out.deal = { ...b.dealing, need: [...need.values()] };
  }
  // an NP can be picked only when its gauge is full as the cards are chosen: after the skills, before
  // any card plays (a card before it that charges, 光之高扬斯卡娅's 力普通攻击时追加效果 on a Buster
  // card, comes too late; so does the Arts chain's 20%)
  // (an NP whose script gate fails then can't be picked either: ミス・クレーン's at fewer than 20 stars, Chaldea checkNPScript)
  const chosen = new Map(b.field.map((u, i) => [i + 1, u ? u.gauge : 0]));
  const barred = new Set(b.field.map((u, i) => (u && u.gauge >= 100 && condUnmet(b.npOf(u)?.conds, u.npLevel, condNow(b, u)) ? i + 1 : null)).filter(Boolean));
  // the three that play: an NP below 100% is followed by the card that takes its place
  const planned = slots.filter((x) => !(x.kind === 'np' && x.place && ((b.field[x.place - 1]?.gauge ?? 0) < 100 || barred.has(x.place)) && slots.some((y) => y !== x && y.slot === x.slot)))
    .map(({ kind, place, colour }) => {
    if (kind === 'np' && place) {
      const unit = b.field[place - 1];
      if (!unit) return null;
      return CARD[Number(b.npOf(unit)?.card)] ?? null;
    }
    if (kind !== 'card') return null;
    return b.commandColour(place ? b.field[place - 1] : null, colour);
  });
  const allKnown = planned.every((c) => c);
  // a chain needs three cards (Chaldea _decideChainType: fewer actions make none): an NP and one card, or
  // two cards, both Buster are no Buster chain (shares 21030, 50797, 45887, 72773, 52587); the first card's
  // bonus still counts
  const full = allKnown && planned.length === CHAIN_LEN;
  const busterChain = full && planned.every((c) => c === 'buster');
  // Mighty (one of each colour) grants all three first-card bonuses: Buster's damage, Arts' NP, Quick's stars.
  const mighty = allKnown && planned.includes('arts') && planned.includes('buster') && planned.includes('quick');
  const firstAtk = (mighty || planned[0] === 'buster') ? FIRST_BUSTER_ATK : 0;
  const firstNp = (mighty || planned[0] === 'arts') ? FIRST_ARTS_NP : 0;
  const firstStar = (mighty || planned[0] === 'quick') ? FIRST_QUICK_STAR : 0;
  // the chain the cards make, as their traits (a Grand board's chain effects and 鈍の矢弾 read them)
  const owners = slots.map((x) => x.place ?? null);
  const brave = owners.length === CHAIN_LEN && owners.every((o) => o != null && o === owners[0]);
  const same = full && planned.every((c) => c === planned[0]) ? CHAIN_TRAIT[planned[0]] : null;
  b.chainTraits = [...(same ? [same] : []), ...(mighty ? [CHAIN_TRAIT.mighty] : []), ...(brave ? [CHAIN_TRAIT.brave] : [])];
  b.confirmChain(slots);
  b.aiPlayerActionStart();
  b.inChain = true;
  // Arts chain +20% before the cards, once per servant who plays — an NP spends it.
  const playing = willPlay(b, slots);
  if (playing.length === CHAIN_LEN && playing.every((x) => x.colour === 'arts')) {
    const seen = [];
    for (const x of playing) {
      if (seen.includes(x.unit)) continue;
      seen.push(x.unit);
      gainGauge(x.unit, ARTS_CHAIN_NP);
    }
    out.artsChain = true;
    out.artsChainPlaces = seen.map((u) => u.place);
  }
  let before = 0;
  const colours = [];
  for (const [i, { slot, kind, place, colour, crit, index }] of slots.entries()) {
    // the dead are taken off between actions as Chaldea does (Battle.shouldRemoveDeadActors): after an NP,
    // before one, or where the next card is another servant's; an enemy's guts gets its chance then, so the
    // cards after it hit the enemy it brought back (share 81319: アズライール's 夜の死 at 50% after 冈田以藏's NP,
    // his Quick card next).  A broken bar shifts as the turn ends (resolveEnemyBreaks).
    if (i > 0) {
      const prev = slots[i - 1];
      if (prev.kind === 'np' || kind === 'np' || prev.place !== place) b.reviveFallen();
    }
    if (kind === 'card') {
      const unit = place ? b.field[place - 1] : null;
      const played = b.commandColour(unit, colour);
      if (!place || !played) {
        out.chain.push({ slot, kind: 'card', unknown: true, place: place ?? null, colour: played ?? colour ?? null });
        continue;
      }
      if (!unit || unit.dead) { out.chain.push({ slot, kind: 'card', place, colour: played, missing: true }); continue; }
      // a crit the stars decide: by the run's mode ('roll': drawn, as a deal of the hand plays it)
      const p = crit === 'stars' ? odds.chance[i] ?? 0 : null;
      const lands = crit === 'crit' || (p != null && (b.crits === 'roll' ? b.critRng() < p : p >= CRIT_AT[b.crits]));
      const fired = b.fireCard(unit, played, slot, { firstAtk, busterChain, crit: lands, firstNp, firstStar, index });
      if (p != null) fired.critChance = round2(p);
      out.chain.push(fired);
      if (fired.card) colours.push(fired.card);
      continue;
    }
    const unit = b.field[place - 1];
    if (!unit || unit.dead) { out.chain.push({ slot, kind: 'np', place, missing: true }); continue; }
    if (unit.gauge < 100 || (chosen.get(place) ?? 0) < 100 || barred.has(place)) {
      const at = Math.min(unit.gauge, chosen.get(place) ?? unit.gauge);
      // `needed`: enemies still stand as its place comes up, so the turn was counting on it
      out.chain.push({ slot, kind: 'np', place, name: unit.name, low: true, gauge: Math.round(at * 100) / 100,
        ...(barred.has(place) ? { barred: true } : {}), ...(b.alive().length ? { needed: true } : {}) });
      continue;
    }
    // once no enemy stands no action is taken (Laplace playerTurn: nonnullEnemies, the dead removed after each NP;
    // a broken bar or guts still to come stands): an NP after that isn't fired, its gauge kept for the next Wave
    // (share 59366: two 芦屋道满 NPs on Wave 1, the first clears it)
    const gutsLeft = (e) => !e.gone && e.hp <= 0 && (e.buffs ?? []).some((x) => (x.type === 'guts' || x.type === 'gutsRatio') && x.turns !== 0 && x.count !== 0);
    if (!b.alive().length && (b.leaderDown || !(b.enemies ?? []).some(gutsLeft))) {
      out.chain.push({ slot, kind: 'np', place, name: unit.name, noTarget: true, kept: true, gauge: Math.round(unit.gauge * 100) / 100 });
      continue;
    }
    const level = Math.floor(unit.gauge / 100) + before;
    // the OC up buffs it counted are used by the NP (Chaldea activateNP: getBuffValue chagetd, a use off each once the
    // action is over): 暗之高扬斯卡娅's 殺戮獣団 (OC +2, once) went on to the next Wave's NP too (share 30057)
    const ocUsed = new Set();
    const oc = clamp(level + Math.round(sumBuffs(unit, ['upChagetd'], { used: ocUsed })), 1, 5);
    const gauge = unit.gauge;
    const fired = b.fireNp(unit, oc);
    if (!fired.skipped) for (const x of ocUsed) x.count -= 1;
    fired.slot = slot;
    fired.gauge = Math.round(gauge * 100) / 100;
    out.chain.push(fired);
    if (fired.card) colours.push(fired.card);
    before += 1;
  }
  // Brave Extra: same servant fills all 3 slots (NP counts) and each slot actually played.
  // A fired card's place is that servant's roster place. After Order Change or an
  // exit that number is not the field slot, so the actor is found on the field.
  const played = out.chain.filter((x) => !x.unknown && !x.missing && !x.low && x.place != null && (x.kind === 'card' || x.kind === 'np'));
  if (played.length === CHAIN_LEN && played.every((x) => x.place === played[0].place)) {
    const unit = b.field.find((u) => u && u.place === played[0].place) ?? null;
    if (unit) {
      const colourBrave = colours.length === CHAIN_LEN && colours.every((c) => c && c === colours[0]);
      const extraMod = colourBrave ? EXTRA_MOD_GRAND : EXTRA_MOD_SINGLE;
      // the dead taken off after an NP before the extra attack (Chaldea shouldRemoveDeadActors): guts first
      if (slots.at(-1)?.kind === 'np') b.reviveFallen();
      const extra = b.fireCard(unit, 'extra', CHAIN_LEN, { firstAtk, busterChain: false, crit: false, extraMod, firstNp, firstStar });
      out.chain.push(extra);
      out.braveExtra = true;
      out.extraMod = extraMod;
    }
  }
  b.inChain = false;
  b.chainTraits = [];
  // Player-side reflection (Bazett): the counter settles from accumulated damage, then it is cleared.
  // There is no enemy turn in the everyday sim; this is the moment that counter can fire.
  b.reflect();
  // Break bars and enemy guts resolve here. There is still no enemy turn: no enemy skill or NP runs.
  b.resolveEnemyBreaks();
  // the enemies' turn end: their heal and damage over time (Chaldea plays it with no enemy action)
  b.enemyTurnEnd();
  // the stars this turn's attacks drop are the next turn's
  b.starsNext = Math.min(STAR_HOLD_MAX, (b.starsNext ?? 0) + out.chain.reduce((n, x) => n + (x.stars ?? 0), 0));
  out.end = { gauges: b.gauges(), hps: b.hps(), hp: b.hp(), forms: unitForms(b) };
  out.came = b.reinforce().map((e) => ({ n: e.n, name: e.name, hp: e.hp }));
  // an NP the chain names that isn't charged when the cards are chosen can't be chosen: a card takes its place (as
  // the task does).  With enemies still standing as its place came up the turn was counting on it, so it doesn't
  // clear, whatever that card and the others did (淘金热羁绊 3: U－奥尔加玛丽's NP at 30% on Wave 2, Buster crits
  // killing the Wave in half the deals, never in the run).  One after the Wave fell is left out, as before.
  out.npLow = out.chain.some((x) => x.kind === 'np' && x.low && x.needed);
  out.cleared = b.enemies.length > 0 && b.alive().length === 0 && !b.reserve.length && !out.npLow;
  // who died this turn leaves with the planned exits (the next back-line servant comes in)
  const died = b.front().map((u, i) => (u?.dead ? i + 1 : null)).filter(Boolean);
  if (died.length) out.died = died;
  b.endTurn([...new Set([...(turn?.exits ?? []), ...died])]);
  out.allies = b.allyHp();
  // cooldowns as the next turn starts: by team place (1-6, out[place - 1]) and the mystic code's
  out.cd = b.units.map((u) => (u ? u.cd.slice() : null));
  out.mcCd = b.mcCd.slice();
  // who can't act ('act': stunned, or 永久睡眠 for good: 奥伯龙's skill 3) or can't use skills ('skill': sealed,
  // 诺克娜蕾·雅兰杜's skill 2) as the next turn starts, by team place like out.cd: Auto plan plans no skill of theirs
  out.blocked = b.units.map((u) => (!u || u.dead ? null : !b.canAct(u) ? 'act' : b.holding(u, 'donotSkill') ? 'skill' : null));
  b.random = ownRoll;
  if (handWait) out.waitedHand = true;
  else if (branch) out.branch = branch;
  return out;
}
