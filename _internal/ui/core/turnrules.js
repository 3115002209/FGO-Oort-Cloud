// A plan turn's rules as a run plays them (witchalice/battle/decide.py, SPEC.md §8.7) and the 战斗模拟
// follows them: which steps are used, which NPs fire, and the chain they leave.  tests/fixtures/
// turn_rules.json holds the cases; tests/test_battle.py checks decide.py on them, ui/tests/turnrules.test.mjs
// this copy.  A reading that is unknown (null) is what the run does with it: a step's condition doesn't
// hold, a hand that wasn't read makes no `unless`, an NP not read is tried.
import { isCard } from './team.js';

const CHAIN = 3;

const OPS = {
  '>=': (a, b) => a >= b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '<': (a, b) => a < b, '==': (a, b) => a === b,
};

/**
 * Whether a condition ({np: [place, op, value]}, or a list) holds by `np` (front places' NP): true, false, or null
 * (not read).  A step's may also be {cards: hand}, judged by `hand` (the dealt cards, as hasHand takes them; null:
 * not looked at, so not read).
 */
export function conditionHolds(cond, np, hand = null) {
  const list = Array.isArray(cond) ? cond : [cond];
  let unknown = false;
  for (const c of list) {
    if (c?.cards != null) {
      const got = hand ? hasHand(hand, c.cards) : null;
      if (got === false) return false;
      if (got == null) unknown = true;
      continue;
    }
    if (!Array.isArray(c?.np)) continue;
    const have = np?.[c.np[0] - 1];
    if (have == null) { unknown = true; continue; }
    if (!(OPS[c.np[1]] ?? OPS['>='])(have, c.np[2])) return false;
  }
  return unknown ? null : true;
}

/**
 * What a deal plays (battle/plan.py Turn.pick): the first of the turn's `branches` whose hand the cards have (1...),
 * else the turn itself (0) when its own hand, if any, is there and it doesn't wait (`otherwise: 'wait'`); null:
 * nothing, a plain attack.  cards as hasHand.
 */
export function pickBranch(turn, cards) {
  const held = (x) => (x?.if == null ? [] : Array.isArray(x.if) ? x.if : [x.if])
    .filter((c) => c?.cards != null).every((c) => hasHand(cards, c.cards) === true);
  const list = Array.isArray(turn?.branches) ? turn.branches : [];
  const at = list.findIndex(held);
  if (at >= 0) return at + 1;
  return turn?.otherwise !== 'wait' && held(turn) ? 0 : null;
}

/**
 * A `deal:` / `order:` hand's cards ({place, colour}, each '1'-'3' / a colour or 'any'), or null for another hand.
 * An `order:` hand's are by slot, an any:any one standing for a slot left open (null).
 */
export function dealCards(hand) {
  const m = typeof hand === 'string' ? /^(deal|order):(.+)$/.exec(hand) : null;
  if (!m) return null;
  return m[2].split(',').map((x) => {
    const [place, colour] = x.split(':');
    return place === 'any' && colour === 'any' ? null : { place, colour };
  });
}

/** Whether a hand is dealt in its order (等到手牌's 严格顺序: an `order:` hand). */
export const dealOrdered = (hand) => typeof hand === 'string' && hand.startsWith('order:');

/**
 * The hand for 等到手牌's five slots ({place, colour} or null when open): `order:` when `strict` (slot n for card n,
 * open slots any:any, the open ones at the end left off), else `deal:` (the cards in any order); null when none.
 */
export function dealHand(slots, strict = false) {
  const list = (slots ?? []).slice(0, 5);
  if (!list.some(Boolean)) return null;
  if (!strict) return 'deal:' + list.filter(Boolean).map((c) => `${c.place}:${c.colour}`).join(',');
  while (!list.at(-1)) list.pop();
  return 'order:' + list.map((c) => (c ? `${c.place}:${c.colour}` : 'any:any')).join(',');
}

// whether a card is the {place, colour} wanted; an unread owner or colour fits only when not `sure`
const fitsCard = (card, want, sure) => [[want.place, card.owner], [want.colour, card.colour]].every(([need, have]) =>
  need === 'any' || (have == null ? !sure : String(have) === need));

// card n of the deal (in its order) is the n-th wanted: true; false when one can't be even unread; else null
function hasOrder(cards, wanted) {
  let got = true;
  for (const [i, want] of wanted.entries()) {
    if (!want) continue;
    const card = cards[i];
    if (card && fitsCard(card, want, true)) continue;
    if (card && !fitsCard(card, want, false)) return false;
    got = null;
  }
  return got;
}

// each wanted card takes a different dealt one: true; false when it can't even with unread owners and colours as
// any; else null (battle/cards.py _has_deal)
function hasDeal(cards, wanted) {
  const fits = fitsCard;
  const assign = (i, used, sure) => i === wanted.length
    || cards.some((c, k) => !used.has(k) && fits(c, wanted[i], sure) && assign(i + 1, new Set([...used, k]), sure));
  if (assign(0, new Set(), true)) return true;
  return assign(0, new Set(), false) ? null : false;
}

/**
 * Whether the cards make `hand` (a skill's `unless`, a step's `if: {cards}`): 'brave' (three of one servant, by
 * owner, else by face group), 'colour:<colour>:<n>', 'place:<p>:<colour|any>:<n>' (n of front place p's cards of
 * that colour), 'deal:<p|any>:<colour|any>,...' (a different card for each: 等到手牌's slots), 'order:...' (the same
 * in the deal's order: card n in slot n), or a list of them
 * (all).  cards: [{owner, colour, group}]; true, false, or null (not read).
 */
export function hasHand(cards, hand) {
  if (!cards?.length) return null;
  const deal = dealCards(hand);
  if (deal) return dealOrdered(hand) ? hasOrder(cards, deal) : hasDeal(cards, deal.filter(Boolean));
  if (Array.isArray(hand)) {
    const got = hand.map((h) => hasHand(cards, h));
    return got.includes(false) ? false : got.includes(null) ? null : true;
  }
  if (String(hand).startsWith('place:')) {
    const [, place, colour, n] = String(hand).split(':');
    const mine = cards.filter((c) => c.owner === Number(place) && (colour === 'any' || c.colour === colour));
    if (mine.length >= Number(n)) return true;
    return cards.some((c) => c.owner == null || (colour !== 'any' && c.colour == null)) ? null : false;
  }
  if (hand === 'brave') {
    const byOwner = cards.every((c) => c.owner != null);
    const keys = cards.map((c) => (byOwner ? c.owner : c.group ?? null));
    if (keys.some((k) => k == null)) return null;
    return Math.max(...keys.map((k) => keys.filter((x) => x === k).length)) >= 3;
  }
  const [, colour, n] = String(hand).split(':');
  const colours = cards.map((c) => c.colour ?? null);
  if (colours.filter((c) => c === colour).length >= Number(n)) return true;
  return colours.includes(null) ? null : false;
}

/**
 * Why a step of the turn is left out, or null when it is used.  ctx: `np` (the front places' NP as the
 * turn starts: a step's `if` is judged by it, not by what the turn's earlier steps charged), `alive`
 * ([3]: false where that servant is down), `hand` (the dealt cards for `unless`, null when not looked
 * at), and, where the caller knows them, `ready(servant, skill)` and `masterReady(n)` (false: cooling).
 */
export function stepSkip(step, ctx = {}) {
  if (!step || 'enemy' in step) return null;
  const down = (place) => ctx.alive?.[place - 1] === false;
  if (step.target != null && down(step.target)) return 'target';
  if (step.if && conditionHolds(step.if, ctx.np, ctx.hand) !== true) return 'rule';
  if (step.unless?.cards && ctx.hand && hasHand(ctx.hand, step.unless.cards) === true) return 'unless';
  if ('spell' in step) return null;
  if (Array.isArray(step.skill)) {
    if (down(step.skill[0])) return 'dead';
    if (ctx.ready?.(step.skill[0], step.skill[1]) === false) return 'cooldown';
    return null;
  }
  if ('master' in step) {
    if (ctx.masterReady?.(step.master) === false) return 'cooldown';
    if (Array.isArray(step.swap) && down(step.swap[0])) return 'dead';
  }
  return null;
}

// one card on one criterion of a user card rule, higher better, unknown in the middle (battle/cards.py _score)
function orderScore(card, criterion) {
  if (criterion === 'weak') return { weak: 2, normal: 1, resist: 0 }[card.effectiveness] ?? 1;
  if (criterion === 'crit') return card.crit ?? 0;
  if (criterion === 'np') return card.np ? 1 : 0;          // 宝具卡: a charged NP ranked with the cards (sim/turn.js)
  if (criterion === 'code') return card.code ? 1 : 0;      // 指令纹章: whichever it is; not known counts as none
  const [kind, value] = criterion.split(':');
  if (kind === 'crit') return (card.crit ?? 0) >= Number(value) ? 1 : 0;
  if (kind === 'colour') return card.colour === value ? 1 : 0;
  return card.owner === Number(value) ? 1 : 0;           // servant:N
}

/**
 * The cards ranked by a user card rule's criteria ({order}), the first deciding, the next breaking its ties, then
 * the leftmost slot (battle/cards.py _ranked).  cards: [{slot, owner, colour, effectiveness, crit, code}].
 */
export function rankByOrder(cards, order) {
  const key = (c) => order.map((k) => orderScore(c, k));
  return cards.slice().sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return kb[i] - ka[i];
    return a.slot - b.slot;
  });
}

/**
 * The slots a user card rule plays in the pattern's card places, in place order (battle/decide.py _chain): a place
 * asked for a servant ('card:<n>...') takes that servant's best card first, the other places the best left, in
 * order.  Pattern entries that aren't cards (NPs) take none; a place nothing is left for is null.
 */
export function orderPicks(cards, pattern, order) {
  const ranked = rankByOrder(cards, order);
  const picked = new Map();
  pattern.forEach((entry, i) => {
    const want = typeof entry === 'string' && /^card:[1-3]/.test(entry) ? Number(entry.split(':')[1]) : null;
    const k = want == null ? -1 : ranked.findIndex((c) => c.owner === want);
    if (k >= 0) picked.set(i, ranked.splice(k, 1)[0].slot);
  });
  return pattern.map((entry, i) => (!(typeof entry === 'string' && isCard(entry)) ? undefined
    : picked.get(i) ?? ranked.shift()?.slot ?? null)).filter((x) => x !== undefined);
}

/** Whether the NP of front place `place` fires: its servant up and its NP at 100% (not read: tried). */
export function npFires(place, np, alive) {
  if (alive?.[place - 1] === false) return false;
  const have = np?.[place - 1];
  return have == null || have >= 100;
}

/**
 * The chain as played: an NP that doesn't fire (not in `fires`) gives its place to a card, places left
 * over are cards.  chain: NP places and card entries in play order.
 */
export function chainPattern(chain, fires) {
  const firing = new Set(fires);
  const out = (chain ?? []).map((c) => (isCard(c) || firing.has(c) ? c : 'card'));
  while (out.length < CHAIN) out.push('card');
  return out;
}
