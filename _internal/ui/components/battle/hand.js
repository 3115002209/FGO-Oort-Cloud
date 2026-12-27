// 战斗计划 (components/battle.js): the hand.  A hand a turn waits for (等到手牌) in words, the dialog
// that sets one (five slots, each a servant's card or any, in the deal's order or not), and the hand the
// sim knows whatever the shuffle.
import { useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { t } from '../../core/app.js';
import { Modal } from '../modal.js';
import { dealCards, dealHand, dealOrdered } from '../../core/turnrules.js';
import { faceUrl, servantOf } from '../../core/resources.js';
import { PLACES } from './field.js';

export function handText(hand, names = []) {
  if (Array.isArray(hand)) return hand.map((h) => handText(h, names)).join(' + ');
  if (hand === 'brave') return t('hand.brave');
  const deal = dealCards(hand);
  if (deal && dealOrdered(hand)) {
    // in the deal's order: 1 摩根 红卡 › 2 任意 › 3 …
    return deal.map((c, i) => `${i + 1} ${c ? dealCardLabel(c, names) : t('hand.anyCard')}`).join(' › ');
  }
  if (deal) {
    // the same card counted: 摩根 红卡 ×2、任意从者 蓝卡
    const counts = new Map();
    for (const c of deal) counts.set(`${c.place}:${c.colour}`, (counts.get(`${c.place}:${c.colour}`) ?? 0) + 1);
    return [...counts].map(([key, n]) => {
      const [place, colour] = key.split(':');
      return `${dealCardLabel({ place, colour }, names)}${n > 1 ? ` ×${n}` : ''}`;
    }).join(t('hand.sep'));
  }
  if (hand.startsWith('place:')) {
    const [, place, colour, n] = hand.split(':');
    const who = names[Number(place) - 1] || t('battle.side.' + place);
    return colour === 'any' ? t('hand.place', { who, n }) : t('hand.placeColour', { who, colour: t('crit.colour:' + colour), n });
  }
  const [, colour, n] = hand.split(':');
  return t('hand.colour', { colour: t('crit.colour:' + colour), n });
}

/** One 等到手牌 card in words: whose (or any servant's) and which colour (or any). */
function dealCardLabel({ place, colour }, names) {
  const who = place === 'any' ? t('hand.anyServant') : names[Number(place) - 1] || t('battle.side.' + place);
  return `${who} ${colour === 'any' ? t('hand.anyColour') : t('crit.colour:' + colour)}`;
}

/**
 * The dialog's start from the hand the turn has: the five slots ({place, colour} or null) and whether they are in
 * the deal's order.  An older hand (n of a colour, n of a servant's) becomes as many slots; one that doesn't fit
 * five slots (or a brave chain) starts empty.
 */
function handSlots(hand) {
  const one = (h) => {
    const deal = dealCards(h);
    if (deal) return deal;
    const parts = String(h).split(':');
    if (parts[0] === 'colour') return Array(Number(parts[2])).fill({ place: 'any', colour: parts[1] });
    if (parts[0] === 'place') return Array(Number(parts[3])).fill({ place: parts[1], colour: parts[2] });
    return null;
  };
  const lists = (Array.isArray(hand) ? hand : hand ? [hand] : []).map(one);
  const cards = lists.includes(null) || lists.flat().length > 5 ? [] : lists.flat();
  return { strict: dealOrdered(hand), cards: [...cards, ...Array(5).fill(null)].slice(0, 5) };
}

// One 等到手牌 card, small: the servant's face (any servant: a blank) in a frame of the card's colour (any colour:
// gold), the colour's letter at its foot.
function DealCard({ c, names, data, art }) {
  const name = c.place === 'any' ? null : names[Number(c.place) - 1];
  const servant = name ? servantOf(data, name) : null;
  return html`
    <span class="hd-card is-${c.colour}" title=${dealCardLabel(c, names)}>
      ${servant ? html`<img src=${faceUrl(servant, art(name, Number(c.place)))} alt="" />` : html`<i class="hd-card-any" aria-hidden="true"></i>`}
      <b aria-hidden="true">${c.colour === 'any' ? '✱' : c.colour[0].toUpperCase()}</b>
    </span>`;
}

// The hand a turn waits for, as its cards (the 指令卡 strip): in the deal's order, open slots as dashes.
export function DealRow({ hand, names, data, art }) {
  const deal = dealCards(hand);
  if (!deal) return html`<span class="hd-row-text">${handText(hand, names)}</span>`;
  const ordered = dealOrdered(hand);
  return html`
    <span class=${'hd-cards' + (ordered ? ' is-ordered' : '')}>
      ${deal.map((c) => (c ? html`<${DealCard} c=${c} names=${names} data=${data} art=${art} />` : html`<span class="hd-card is-open"></span>`))}
    </span>`;
}

// 等到手牌: five slots for the cards the deal must hold (each a different card; an open slot is any card), filled
// from each front servant's Buster / Arts / Quick / any colour and from any servant's colours.  严格顺序 (off by
// default): card n of the deal must be slot n's.
export function HandDialog({ hand, names, data, art, onSave, onClose }) {
  const first = handSlots(hand);
  const [strict, setStrict] = useState(first.strict);
  const [cards, setCards] = useState(first.cards);
  const [aim, setAim] = useState(null);                // the open slot the next card goes to (null: the first open)
  const filled = cards.filter(Boolean);
  const goes = aim != null && !cards[aim] ? aim : cards.indexOf(null);
  const put = (card) => {
    if (goes < 0) return;
    setCards(cards.map((c, k) => (k === goes ? card : c)));
    setAim(null);
  };
  const take = (i) => { setCards(cards.map((c, k) => (k === i ? null : c))); setAim(i); };
  const save = () => { onSave(dealHand(cards, strict)); onClose(); };
  const tile = (c) => html`
    <button type="button" class="hd-tile" disabled=${goes < 0} title=${dealCardLabel(c, names)} onClick=${() => put(c)}>
      <${DealCard} c=${c} names=${names} data=${data} art=${art} />
    </button>`;
  const colours = ['buster', 'arts', 'quick'];
  return html`
    <${Modal} title=${t('hand.dialogTitle')} width=${470} onClose=${onClose}
      actions=${html`
        <button type="button" class="btn" disabled=${!filled.length} onClick=${() => { setCards(Array(5).fill(null)); setAim(null); }}>${t('hand.clear')}</button>
        <span class="grow"></span>
        <button type="button" class="btn" onClick=${onClose}>${t('battle.cancel')}</button>
        <button type="button" class="btn primary" disabled=${!filled.length} onClick=${save}>${t('hand.save')}</button>`}>
      <div class="hd">
        <div class="hd-head">
          <div class="hd-note">
            <p>${t(strict ? 'hand.slotsNoteStrict' : 'hand.slotsNote')}</p>
            <p class="hd-how">${t('hand.howTo')}</p>
          </div>
          <label class="k-sw" title=${t('hand.strictHint')}>
            <small>${t('hand.strict')}</small>
            <input type="checkbox" checked=${strict} onChange=${(e) => setStrict(e.currentTarget.checked)} /><i></i>
          </label>
        </div>
        <div class=${'hd-slots' + (strict ? ' is-ordered' : '')}>
          ${cards.map((c, i) => (c
            ? html`<button type="button" class="hd-slot is-full" title=${t('hand.takeBack', { card: dealCardLabel(c, names) })} onClick=${() => take(i)}>
                <${DealCard} c=${c} names=${names} data=${data} art=${art} />${strict && html`<i class="hd-slot-n">${i + 1}</i>`}</button>`
            : html`<button type="button" class=${'hd-slot' + (i === goes ? ' is-aimed' : '')} aria-pressed=${i === goes} onClick=${() => setAim(i)}>
                <i class="hd-slot-n">${i + 1}</i></button>`))}
        </div>
        <div class="hd-palette">
          ${PLACES.filter((p) => names[p - 1]).map((p) => html`
            <div class="hd-row">
              <span class="hd-who">${names[p - 1]}</span>
              ${[...colours, 'any'].map((colour) => tile({ place: String(p), colour }))}
            </div>`)}
          <div class="hd-row">
            <span class="hd-who">${t('hand.anyServant')}</span>
            ${colours.map((colour) => tile({ place: 'any', colour }))}
          </div>
        </div>
      </div>
    </${Modal}>`;
}

/**
 * The hand when the sim knows it whatever the shuffle: one servant's whole deck after this turn's
 * skills (a lock: 原理血戒 leaves Ciel's five), as {who, cards: colours}; else null.
 */
export function knownHand(st, front) {
  const hand = st?.avg?.hand ?? [];
  if (hand.length !== 5 || new Set(hand.map((c) => c.place)).size !== 1 || new Set(hand.map((c) => c.index)).size !== 5) return null;
  const who = front[hand[0].place - 1];
  return who ? { who, cards: hand.slice().sort((a, b) => a.index - b.index).map((c) => c.colour) } : null;
}
