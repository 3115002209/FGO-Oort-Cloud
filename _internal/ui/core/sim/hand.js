// 战斗模拟 (ui/core/sim.js): The command cards: the deck, the deal, the card lock and the redraw, cards kept out of the hand, crit stars on cards.

import { AOE_CARD, CARD, CARD_TRAIT, FACE_TRAIT, HAND_SIZE } from './rules.js';
import { addBuff, liveTraits, sumBuffs } from './units.js';
import { codeFuncs, dealStars } from './stars.js';

export class HandMethods {
  /** True while some servant still holds 水着BB's command-card lock. */
  lockAlive() {
    return this.units.some((u) => u && (u.buffs ?? []).some((b) => b.type === 'fixCommandcard' && b.turns !== 0 && b.count !== 0));
  }

  /** Drop the lock. A shuffle or an Order Change does this; the buff is the thing 强化解除 removes. */
  clearLock() {
    this.fixed = null;
    this.fixedDeal = null;
    this.lockOnHand = false;
    for (const u of this.units) {
      if (u) u.buffs = u.buffs.filter((b) => b.type !== 'fixCommandcard');
    }
  }

  /**
   * Front servants whose cards must stay out of the next deal.
   * Excluding everyone (U-奥尔加玛丽 alone, or the buff on the whole front) deals normally.
   */
  blockedFromHand() {
    const front = this.front().filter(Boolean);
    const blocked = front.filter((u) => (u.buffs ?? []).some((b) => b.type === 'donotSelectCommandcard' && b.turns !== 0 && b.count !== 0));
    if (!blocked.length || blocked.length >= front.length) return [];
    return blocked;
  }

  spendSelectBlocks(blocked) {
    for (const u of blocked) {
      for (const b of u.buffs) {
        if (b.type === 'donotSelectCommandcard' && b.count > 0) b.count -= 1;
      }
    }
  }

  shuffleCards(list) {
    const cards = list.slice();
    for (let i = cards.length - 1; i > 0; i -= 1) {
      const j = Math.floor(this.rng() * (i + 1));
      const swap = cards[i];
      cards[i] = cards[j];
      cards[j] = swap;
    }
    return cards;
  }

  /** A new deck of the front line's command cards, minus anyone who cannot be drawn. */
  rebuildPile() {
    const front = this.front().filter(Boolean);
    const blocked = this.blockedFromHand();
    const skip = new Set(blocked);
    const cards = [];
    for (const u of front) {
      if (skip.has(u)) continue;
      this.syncDeck(u);
      const deck = u.deck?.length ? u.deck : ['1', '2', '3', '1', '2'];
      const slot = this.field.indexOf(u) + 1;
      deck.forEach((type, index) => {
        cards.push({ place: slot, owner: u.place, index, colour: CARD[Number(type)] ?? 'arts' });
      });
    }
    this.pile = this.shuffleCards(cards);
    // which shuffle this is and what was in it, for the planner's deal model (planner.js dealChance)
    this.shuffles = (this.shuffles ?? 0) + 1;
    this.pileCards = cards.map((c) => `${c.place}:${c.index}`);
    this.pileDealt = 0;
    this.spendSelectBlocks(blocked);
  }

  /** Colour follows the live deck, so changeCommandCardType recolours a locked hand too. */
  liveCard(card) {
    const unit = card ? this.field[card.place - 1] : null;
    if (!unit) return card;
    this.syncDeck(unit);
    return { place: card.place, owner: card.owner ?? unit.place, index: card.index, colour: CARD[Number(unit.deck?.[card.index])] ?? card.colour };
  }

  /** Next five. Fewer than five left are dropped and the deck is shuffled, which is how a 15-card deck restarts every third turn. */
  dealHand() {
    // a servant whose cards are kept out (donotSelectCommandcard: 伊什塔尔's skill 3 on the others)
    // deals a fresh deck without them, and the turn after starts from a fresh deck again (Chaldea
    // refillCardDeck at the turn's start and end while one holds it)
    const blocked = this.blockedFromHand().length > 0;
    if (this.pile.length < HAND_SIZE || blocked || this.afterBlock) {
      this.pile = [];
      this.rebuildPile();
    }
    this.afterBlock = blocked;
    this.hand = this.pile.splice(0, Math.min(HAND_SIZE, this.pile.length)).map((c) => this.liveCard(c));
    // the deal: the shuffle, which block of five of it, and the cards the shuffle held (`place:index`)
    this.dealing = { deck: this.shuffles ?? 0, block: this.pileDealt ?? 0, cards: this.pileCards ?? [] };
    this.pileDealt = (this.pileDealt ?? 0) + 1;
  }

  /** Start of the command phase. A live lock shows the frozen five; anything else deals. */
  openHand() {
    if (this.lockAlive()) {
      if (!this.fixed?.length) { this.fixed = this.hand.map((c) => ({ ...c })); this.fixedDeal = this.dealing ?? null; }
      if (this.fixed.length) {
        this.hand = this.fixed.map((c) => this.liveCard(c));
        // the frozen five are the deal they were dealt in; a lock cast only on a right hand (`lockOnHand`, a run
        // with no hand: turn.js applySteps) keeps the deal this turn would have had otherwise (`or`): the pile's
        // next five, or a fresh deck's first where it is short
        this.dealing = this.fixedDeal ?? this.dealing;
        if (this.lockOnHand && this.dealing) {
          const next = (this.pile?.length ?? 0) >= HAND_SIZE && !this.blockedFromHand().length && !this.afterBlock
            ? { deck: this.shuffles ?? 0, block: this.pileDealt ?? 0, cards: this.pileCards ?? [] }
            : { deck: `${this.shuffles ?? 0}+`, block: 0, cards: this.pileCards ?? [] };
          this.dealing = { ...this.dealing, or: next };
        }
        return;
      }
    }
    this.fixed = null;
    this.lockOnHand = false;
    this.dealHand();
  }

  /** fixCommandcard: remember the five that are showing. The buff's turns decide how long they stay. */
  fixHand() {
    this.fixed = this.hand.map((c) => ({ ...c }));
    this.fixedDeal = this.dealing ?? null;
  }

  /** cardReset: the lock ends and the whole deck is dealt from again. */
  cardReset() {
    this.clearLock();
    this.pile = [];
    this.dealHand();
  }

  /** Command-card colours this buff turns into an all-enemies hit (104 → Extra). */
  aoeCards(unit) {
    const set = new Set();
    for (const b of unit?.buffs ?? []) {
      if (b.type !== 'overwriteSvtCardType' || b.turns === 0 || b.count === 0) continue;
      const n = Number(b.value);
      if (n >= AOE_CARD + 1 && n <= AOE_CARD + 4) set.add(n - AOE_CARD);
    }
    return set;
  }

  /** The command code on `unit`'s deck card `index` (its data), or null. */
  codeOf(unit, index) {
    const id = index == null ? null : unit?.set?.codes?.[index];
    return id ? this.data.codes?.[String(id)] ?? null : null;
  }

  /** How strongly a card draws stars, before the random bonus: its servant's absorption × (1 + the
   *  absorption buffs that hold for its colour, and its command code's). */
  starPull(unit, colour, index) {
    if (!unit) return 0;
    const self = new Set([CARD_TRAIT[colour], FACE_TRAIT, ...liveTraits(unit)]);
    let up = sumBuffs(unit, ['upStarweight'], { self }) - sumBuffs(unit, ['downStarweight'], { self });
    for (const f of codeFuncs(this.codeOf(unit, index))) {
      if (f.buff?.type === 'upStarweight') up += f.svals?.[0]?.Value ?? 0;
      if (f.buff?.type === 'downStarweight') up -= f.svals?.[0]?.Value ?? 0;
    }
    // a servant from a trim before 6 has no absorption: 100 (the stale-data chip says so)
    return Math.max(0, (unit.svt?.starAbsorb || 100) * (1 + up / 1000));
  }

  /**
   * The chance each planned card crits when the stars decide, and that all of them do: {chance:
   * [by chain index, or null], all}.  `cards` [{i, unit, colour, index, stars}]: the chain's cards
   * (stars: left to the stars).  The hand the stars go to: the one dealt (a run with the hand), or
   * when the deal is one servant's whole deck (a lock: 原理血戒 leaves Ciel's five) that one, else
   * the planned cards and the rest from the front line's deck (drawn with each deal of stars).
   */
  critChances(cards) {
    const chance = [];
    const want = cards.filter((c) => c.stars);
    if (!want.length) return { chance, all: 1 };
    const fromHand = this.hand.map((c) => ({ unit: this.field[c.place - 1], colour: c.colour, index: c.index }))
      .filter((c) => c.unit);
    const owners = new Set(fromHand.map((c) => c.unit));
    const whole = owners.size === 1 && fromHand.length === HAND_SIZE && new Set(fromHand.map((c) => c.index)).size === HAND_SIZE;
    // each planned card its own place in the hand: the dealt card it is (its index, or with none
    // named, one of its servant's of its colour not taken yet), else a card of its own added
    const slotOf = new Map();
    const taken = new Set();
    const missing = new Set();          // planned cards the deal didn't give: no crit (they aren't in the hand)
    const placeIn = (hand, c, dealt = false) => {
      let k = hand.findIndex((h, j) => !taken.has(j) && h.unit === c.unit && (c.index != null ? h.index === c.index : h.colour === c.colour));
      if (k < 0) {
        if (dealt && c.stars) { missing.add(c); return; }
        hand.push({ unit: c.unit, colour: c.colour, index: c.index }); k = hand.length - 1;
      }
      taken.add(k);
      slotOf.set(c, k);
    };
    let hand;
    if (this.useHand || whole) {
      hand = fromHand.slice();
      // a planned card the deal didn't show: with a real deal (useHand) it can't crit, for the stars go to
      // the five dealt (伊什塔尔's skill 3, the others' cards kept out, is what makes hers sure to be there)
      for (const c of cards) placeIn(hand, c, this.useHand);
    } else {
      // no hand: the planned cards, the rest the front line's cards with the mean pull (an even draw)
      hand = [];
      for (const c of cards) placeIn(hand, c);
      const rest = [];
      // those kept out of the deal (伊什塔尔's skill 3 on the others: donotSelectCommandcard) aren't in it
      const out = new Set(this.blockedFromHand());
      for (const u of this.front().filter((x) => x && !x.dead && !out.has(x))) {
        (u.deck ?? []).forEach((type, index) => {
          const colour = CARD[Number(type)] ?? 'arts';
          if (!hand.some((h) => h.unit === u && h.index === index)) rest.push(this.starPull(u, colour, index));
        });
      }
      const meanPull = rest.length ? rest.reduce((a, b) => a + b, 0) / rest.length : 0;
      while (hand.length < HAND_SIZE && rest.length) hand.push({ pull: meanPull });
    }
    const pulls = hand.map((h) => (h.pull != null ? h.pull : this.starPull(h.unit, h.colour, h.index)));
    const kept = want.filter((c) => !missing.has(c));
    const got = dealStars(this.stars, pulls, kept.map((c) => slotOf.get(c)));
    for (const c of kept) chance[c.i] = got.chance[slotOf.get(c)];
    for (const c of missing) chance[c.i] = 0;
    return { chance, all: missing.size ? 0 : got.all };
  }

  /** The command code's buffs on the unit while its card attacks; they come off after (the list). */
  codeOn(unit, index) {
    const code = this.codeOf(unit, index);
    const added = [];
    for (const f of codeFuncs(code)) {
      if (!f.buff || (f.type !== 'addState' && f.type !== 'addStateShort')) continue;
      addBuff(unit, f, f.svals?.[0] ?? {}, code.name);
      const buff = unit.buffs.at(-1);
      // The trigger's skill is stored with the code (funcSkills), not on the servant.
      if (buff && code.funcSkills) buff.from = code.funcSkills;
      added.push(buff);
    }
    return added;
  }

  handView() {
    return {
      hand: this.hand.map((c) => ({ place: c.place, owner: c.owner, index: c.index, colour: c.colour })),
      handLock: Boolean(this.lockAlive() && this.fixed?.length),
    };
  }
}
