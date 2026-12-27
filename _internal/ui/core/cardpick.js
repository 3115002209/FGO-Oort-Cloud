// How useful each free-slot rule is for one chain: what it goes for here (a
// colour chain, a brave chain, the first-card bonus) and the chance the hand
// lets it.  The hand is modelled as 5 cards dealt from the front line's 15
// (each servant's 5-card deck), with the cards already picked in it.

const HAND = 5;
export const TYPICAL_DECK = ['arts', 'buster', 'quick', 'arts', 'buster'];
const ATLAS_COLOUR = { 1: 'arts', 2: 'buster', 3: 'quick' };

// what a result is worth, to rank the rules against each other
const WORTH = { buster: 1, arts: 1, quick: 0.5, brave: 0.8, first: 0.3, weak: 0.3, spread: 0.25 };

/** A servant's deck as colours: Atlas's "1"/"2"/"3", or colour names. */
export function deckColours(cards) {
  if (!Array.isArray(cards) || cards.length === 0) return null;
  const out = cards.map((c) => ATLAS_COLOUR[c] ?? (['arts', 'buster', 'quick'].includes(c) ? c : null));
  return out.every(Boolean) ? out : null;
}

function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/** P(at least k successes) drawing n of N, K of which are successes. */
export function atLeast(N, K, n, k) {
  if (k <= 0) return 1;
  const all = choose(N, n);
  if (!all) return 0;
  let p = 0;
  for (let i = k; i <= Math.min(K, n); i++) p += choose(K, i) * choose(N - K, n - i);
  return p / all;
}

/** P(some group gets at least k) drawing n from groups of these sizes. */
export function anyAtLeast(sizes, n, k) {
  const N = sizes.reduce((a, b) => a + b, 0);
  const all = choose(N, n);
  if (!all) return 0;
  let hit = 0;
  const walk = (i, left, ways, best) => {
    if (i === sizes.length) { if (left === 0 && best >= k) hit += ways; return; }
    for (let x = 0; x <= Math.min(sizes[i], left); x++) walk(i + 1, left - x, ways * choose(sizes[i], x), Math.max(best, x));
  };
  walk(0, n, 1, 0);
  return hit / all;
}

/**
 * Each rule's use for this chain.
 *   places: chainPlaces' three, each {kind:'np', servant} or {kind:'card', asked, owner, colour}
 *           (an asked card's colour is the asked one, or null);
 *   npColour(n): the NP colour of front place n (or null);
 *   decks: three colour lists (null: nobody there).
 * Returns [{rule, goal, chance, first, score, possible}] best first, where goal is
 * 'buster'|'arts'|'quick'|'brave'|'weak', chance the chance of that chain (null for
 * 'weak'), first the chance of the colour's first-card bonus (null when the rule
 * doesn't pick the first card).
 */
export function rankRules(places, npColour, decks) {
  // the deck left once the picked cards are in the hand
  const deck = [];
  decks.forEach((d, i) => (d ?? []).forEach((colour) => deck.push({ owner: i + 1, colour })));
  const asked = places.filter((p) => p.kind === 'card' && p.asked);
  const free = places.filter((p) => p.kind === 'card' && !p.asked).length;
  const firstFree = places[0]?.kind === 'card' && !places[0].asked;
  const left = (taken) => {
    const pool = deck.slice();
    for (const p of taken) {
      const i = pool.findIndex((c) => (!p.owner || c.owner === p.owner) && (!p.colour || c.colour === p.colour));
      if (i < 0) return null;
      pool.splice(i, 1);
    }
    return pool;
  };
  const draws = Math.max(0, HAND - asked.length);
  const nps = places.filter((p) => p.kind === 'np').map((p) => p.servant);
  const out = [];

  for (const colour of ['buster', 'arts', 'quick']) {
    // a card asked without a colour plays its owner's card of this colour
    const pool = left(asked.map((p) => ({ owner: p.owner, colour: p.colour ?? colour })));
    const fits = nps.every((n) => npColour(n) === colour) && asked.every((p) => !p.colour || p.colour === colour) && pool;
    const K = pool ? pool.filter((c) => c.colour === colour).length : 0;
    const N = pool ? pool.length : 0;
    const chance = fits ? atLeast(N, K, draws, free) : 0;
    const first = firstFree && pool ? atLeast(N, K, draws, 1) : null;
    out.push({ rule: `colour:${colour}`, goal: colour, chance, first, possible: Boolean(fits) && free > 0,
               score: chance * WORTH[colour] + (first ?? 0) * WORTH.first });
  }

  {
    const owners = new Set([...nps, ...asked.map((p) => p.owner)]);
    const unowned = asked.some((p) => !p.owner);
    let chance = 0;
    if (nps.length <= 1 && !unowned && owners.size <= 1) {
      const pool = left(asked);
      if (pool && owners.size === 1) {
        const [o] = owners;
        chance = atLeast(pool.length, pool.filter((c) => c.owner === o).length, draws, free);
      } else if (pool) {
        chance = anyAtLeast([1, 2, 3].map((o) => pool.filter((c) => c.owner === o).length), draws, free);
      }
    }
    out.push({ rule: 'brave-chain', goal: 'brave', chance, first: null, possible: chance > 0 && free > 0, score: chance * WORTH.brave });
  }

  out.push({ rule: 'np-first', goal: 'weak', chance: null, first: null, possible: free > 0, score: free > 0 ? WORTH.weak : 0 });
  // spread: for several enemies; how much it is worth only the damage sim can say (it knows their HP)
  out.push({ rule: 'spread', goal: 'spread', chance: null, first: null, possible: free > 0, score: free > 0 ? WORTH.spread : 0 });
  return out.sort((a, b) => b.score - a.score);
}
