// The chain scorer, as witchalice/battle/chain.py (read its notes there):
// which dealt cards to play in the turn's card places, and in what order.
// tests/fixtures/chain_score.json checks both copies.  Cards are
// {slot, owner, colour, effectiveness, crit, group}; the pattern is the
// turn's chain (NP servants and card entries) padded to three.  The sim may
// also put {fixed: card} in the pattern: a card already decided (a place
// pinned to a servant and colour), counted in the chain but not picked.
import { cardColourOf, cardOwnerOf, isCard } from './team.js';

const DAMAGE = { buster: 1.5, arts: 1.0, quick: 0.8 };
const NP_GAIN = { buster: 0, arts: 3, quick: 1 };
const STARS = { buster: 0.1, arts: 0, quick: 0.8 };
const STAR_STEP = { buster: 0.05, arts: 0, quick: 0.5 };
const EFFECT = { weak: 2, normal: 1, resist: 0.5 };
const UNKNOWN_DAMAGE = 1;
const BUSTER_CHAIN = 0.2 / 0.23;
const ARTS_CHAIN = 20;
const QUICK_CHAIN = 10;
const NP_PER_GAIN = 1.5;
const WEIGHTS = {
  'np-first': [1, 0.05, 0.05],
  'colour:buster': [1, 0.05, 0.05],
  'colour:arts': [0.2, 1, 0.05],
  'colour:quick': [0.2, 0.05, 1],
  'brave-chain': [1, 0.05, 0.05],
  spread: [1, 0.05, 0.05],
  'goal:charge': [0.2, 1, 0.05],
  'goal:stars': [0.2, 0.05, 1],
};

const whose = (card) => (card.owner != null ? card.owner : card.group != null ? `group:${card.group}` : null);

/** [damage, NP %, stars] of a chain of 3: {np: servant, colour} or {card}. */
export function worth(chain) {
  const colours = chain.map((e) => (e.card ? e.card.colour ?? null : e.colour ?? null));
  const known = colours.filter((c) => c != null);
  const mighty = known.length === 3 && new Set(known).size === 3;
  const same = known.length === 3 && new Set(known).size === 1 ? known[0] : null;
  const first = (c) => mighty || colours[0] === c;
  let damage = 0; let np = 0; let stars = 0;
  const effects = [];
  chain.forEach((e, place) => {
    if (!e.card) return;
    const card = e.card;
    const colour = colours[place];
    const effect = EFFECT[card.effectiveness] ?? 1;
    effects.push(effect);
    const crit = Math.min(card.crit ?? 0, 100) / 100;
    const value = colour ? DAMAGE[colour] * (1 + 0.2 * place) : UNKNOWN_DAMAGE;
    damage += ((first('buster') ? 0.5 : 0) + value) * effect * (1 + crit);
    if (colour) {
      np += ((first('arts') ? 1 : 0) + NP_GAIN[colour] * (1 + 0.5 * place)) * (1 + crit) * NP_PER_GAIN;
      stars += (first('quick') ? 0.2 : 0) + STARS[colour] + STAR_STEP[colour] * place + 0.2 * crit;
      if (same === 'buster') damage += BUSTER_CHAIN;
    }
  });
  if (same === 'arts') np += ARTS_CHAIN;
  if (same === 'quick') stars += QUICK_CHAIN;
  const owners = chain.map((e) => (e.card ? whose(e.card) : e.np ?? null));
  if (owners[0] != null && owners.every((o) => o === owners[0])) {
    const effect = effects.length ? effects.reduce((a, b) => a + b, 0) / effects.length : 1;
    damage += ((first('buster') ? 0.5 : 0) + 1) * (same ? 3.5 : 2) * effect;
  }
  return [damage, np, stars];
}

/** Places where a card follows a card of the same servant (or face), a brave chain's extra included. */
function repeats(chain) {
  const who = chain.map((e) => (e.card ? whose(e.card) : null));
  let n = 0;
  for (let i = 1; i < who.length; i++) if (who[i - 1] != null && who[i - 1] === who[i]) n += 1;
  const owners = chain.map((e) => (e.card ? whose(e.card) : e.np ?? null));
  if (owners[0] != null && owners.every((o) => o === owners[0]) && who.at(-1) != null) n += 1;
  return n;
}

function braveTarget(cards, nps) {
  const owners = cards.map((c) => c.owner).filter((o) => o != null);
  const most = (list) => [...new Set(list)].sort((a, b) => a - b)
    .reduce((best, x) => (list.filter((y) => y === x).length > list.filter((y) => y === best).length ? x : best));
  if (owners.length) {
    const pick = nps.length && owners.includes(nps[0]) ? nps[0] : most(owners);
    return (c) => c.owner === pick;
  }
  const groups = cards.map((c) => c.group).filter((g) => g != null);
  if (groups.length) {
    const pick = most(groups);
    return (c) => c.group === pick;
  }
  return () => false;
}

function fits(entry, card) {
  const owner = cardOwnerOf(entry);
  const colour = cardColourOf(entry);
  return (owner != null && card.owner === owner ? 1 : 0) + (colour != null && card.colour === colour ? 1 : 0);
}

function* orderings(items, k, used = new Set(), acc = []) {
  if (acc.length === k) { yield acc.slice(); return; }
  for (let i = 0; i < items.length; i++) {
    if (used.has(i)) continue;
    used.add(i); acc.push(items[i]);
    yield* orderings(items, k, used, acc);
    acc.pop(); used.delete(i);
  }
}

// keys compare left to right, bigger wins
function better(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (Array.isArray(a[i])) {
      for (let j = 0; j < a[i].length; j++) if (a[i][j] !== b[i][j]) return a[i][j] > b[i][j];
    } else if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

const round9 = (x) => Math.round(x * 1e9) / 1e9;

/** The slots to play in the pattern's card places, in place order. */
export function best(cards, pattern, rule = 'np-first', npColours = {}) {
  const places = pattern.map((e, i) => (isCard(e) ? i : -1)).filter((i) => i >= 0);
  const need = Math.min(places.length, cards.length);
  if (!need) return [];
  const nps = pattern.filter((e) => !isCard(e) && !(e && typeof e === 'object'));
  const weights = WEIGHTS[rule] ?? WEIGHTS['np-first'];
  const goal = typeof rule === 'string' && rule.startsWith('colour:') ? (c) => c.colour === rule.slice(7)
    : rule === 'brave-chain' ? braveTarget(cards, nps) : () => false;
  let chosen = null; let top = null;
  for (const picked of orderings(cards, need)) {
    const chain = [];
    let next = 0;
    pattern.slice(0, 3).forEach((entry, i) => {
      if (entry && typeof entry === 'object' && entry.fixed) chain.push({ card: entry.fixed });
      else if (!isCard(entry)) chain.push({ np: entry, colour: npColours?.[entry] ?? null });
      else if (places.slice(0, need).includes(i)) chain.push({ card: picked[next++] });
    });
    while (chain.length < 3) chain.push({ np: null, colour: null });
    const fit = places.slice(0, need).reduce((n, p, i) => n + fits(pattern[p], picked[i]), 0);
    const [damage, np, stars] = worth(chain);
    const score = round9(damage * weights[0] + np * weights[1] + stars * weights[2]);
    const aim = rule === 'spread' ? -repeats(chain) : picked.filter(goal).length;
    const key = [fit, aim, score, picked.map((c) => -c.slot)];
    if (top === null || better(key, top)) { chosen = picked; top = key; }
  }
  return chosen.map((c) => c.slot);
}

/** Whether the hand can make `rule`'s chain (colour:<c> or brave-chain); as chain.py reachable(). */
function reachable(cards, pattern, rule, npColours = {}) {
  const head = pattern.slice(0, 3);
  const places = head.filter((e) => isCard(e));
  const nps = head.filter((e) => !isCard(e) && !(e && typeof e === 'object'));
  const fixed = head.filter((e) => e && typeof e === 'object' && e.fixed).map((e) => e.fixed);     // the sim's decided cards
  if (typeof rule === 'string' && rule.startsWith('colour:')) {
    const colour = rule.slice(7);
    if (nps.some((n) => (npColours?.[n] ?? null) !== colour)) return false;
    if (fixed.some((c) => c.colour !== colour)) return false;
    if (places.some((e) => ![null, colour].includes(cardColourOf(e)))) return false;
    const pool = cards.filter((c) => c.colour === colour);
    for (const e of places) {
      const owner = cardOwnerOf(e);
      if (owner == null) continue;
      const i = pool.findIndex((c) => c.owner === owner);
      if (i < 0) return false;
      pool.splice(i, 1);
    }
    return pool.length >= places.filter((e) => cardOwnerOf(e) == null).length;
  }
  if (rule === 'brave-chain') {
    if (new Set(nps).size > 1) return false;
    const owners = new Set([...places.map(cardOwnerOf), ...fixed.map((c) => c.owner)].filter((o) => o != null));
    const whose = new Set([...nps, ...owners]);
    if (whose.size > 1) return false;
    if (whose.size === 1) {
      const [who] = whose;
      return cards.filter((c) => c.owner === who).length >= places.length;
    }
    const keys = cards.map(whose_).filter((k) => k != null);
    return keys.some((k) => keys.filter((x) => x === k).length >= places.length);
  }
  return false;
}

const whose_ = (card) => (card.owner != null ? card.owner : card.group != null ? `group:${card.group}` : null);

/** The rule to play: a fallback list's first reachable rule, else its else; any other rule as it is. */
export function pickRule(cards, pattern, rule, npColours = {}) {
  if (!rule || typeof rule !== 'object' || !Array.isArray(rule.try)) return rule;
  return rule.try.find((r) => reachable(cards, pattern, r, npColours)) ?? rule.else ?? 'np-first';
}
