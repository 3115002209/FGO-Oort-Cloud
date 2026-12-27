// 战斗计划 (components/battle.js): the card screen: the chain's places and the rules for the free ones.
// The game's cards, the three places of the chain (a card, an NP, or one left to the card rule, with what
// 战斗模拟 says of it), the free places' rules (空位出牌) and a place's own priority list, and the sheet that
// brings them together over the studio.
import { setShowFormula, showFormula } from '../formula.js';
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { t } from '../../core/app.js';
import { Icon } from '../icons.js';
import { TYPICAL_DECK, rankRules } from '../../core/cardpick.js';
import { cardArtUrl, commandArtUrl, faceUrl, servantOf, uiUrl } from '../../core/resources.js';
import {
  CRITERIA, fallbacksOf, withFallbacks, DEFAULT_ORDER, afterExits, cardBaseOf, cardColourOf, cardCritOf, cardOwnerOf, cardRule, chainPlaces,
  chainSlots, handCondition, withHandCondition, isCard, toggle, nextCardCrit, cardCritStateOf, withSlots,
} from '../../core/team.js';
import { ChainAfter, Gauge, MAIN_RULES, ODDS_DEALS, ODDS_RULES, SlotSim, StarsNow, TRY_RULES, chainKind, shownNp } from './odds.js';
import { Face, HpBar, PLACES, SupportTag } from './field.js';
import { DealRow, HandDialog, handText, knownHand } from './hand.js';

const critLabel = (c) => (/^crit:\d+$/.test(c) ? t('crit.atLeast', { n: c.slice(5) }) : t('crit.' + c));
/** What a custom-order criterion prefers, in a line (its chip's and its menu entry's tooltip). */
const critHint = (c) => (/^crit:\d+$/.test(c) ? t('crit.hint.atLeast', { n: c.slice(5) })
  : t('crit.hint.' + (c.startsWith('colour:') ? 'colour' : c.startsWith('servant:') ? 'servant' : c), { what: critLabel(c) }));

/** `list` with the entry at `from` moved to `to`. */
const reorder = (list, from, to) => {
  const out = list.slice();
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
};

// A user card rule: criteria in priority order, as numbered chips in a row that wraps, dragged into place (mouse or
// touch: a mark shows where the chip lands, the order is kept on release); a focused chip moves with ← / →, Delete
// takes it out.  The criteria not in it are added from one menu.
function OrderEditor({ order, onChange, note = true }) {
  const listRef = useRef(null);
  const [drag, setDrag] = useState(null);       // {from, to, dx, dy, moved}
  const start = useRef(null);                   // {x, y, rects}: where the drag began, each chip's box then
  const down = (e) => {
    // only a chip starts a drag (not its ×, not the add menu)
    const li = e.target.closest('li.bt-crit');
    if (!li || e.button !== 0 || e.target.closest('button')) return;
    const items = [...listRef.current.querySelectorAll(':scope > li.bt-crit')];
    start.current = { x: e.clientX, y: e.clientY, rects: items.map((x) => x.getBoundingClientRect()) };
    listRef.current.setPointerCapture(e.pointerId);
    const i = items.indexOf(li);
    setDrag({ from: i, to: i, dx: 0, dy: 0, moved: false });
  };
  const moveTo = (e) => {
    if (!drag || !start.current) return;
    const dx = e.clientX - start.current.x, dy = e.clientY - start.current.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;    // a click, not a drag
    // the chips before the pointer in reading order (a row above it, or its row and left of it) give where it lands
    const before = start.current.rects.filter((r, j) => j !== drag.from
      && (r.bottom < e.clientY || (r.top <= e.clientY && (r.left + r.right) / 2 < e.clientX))).length;
    setDrag({ ...drag, to: before, dx, dy, moved: true });
  };
  const up = () => {
    if (drag?.moved && drag.to !== drag.from) onChange(reorder(order, drag.from, drag.to));
    setDrag(null);
    start.current = null;
  };
  const key = (e, i) => {
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (order.length > 1) { e.preventDefault(); onChange(order.filter((_, k) => k !== i)); }
      return;
    }
    const to = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? i + 1 : null;
    if (to == null || to < 0 || to >= order.length) return;
    e.preventDefault();
    onChange(reorder(order, i, to));
    requestAnimationFrame(() => listRef.current?.querySelectorAll(':scope > li.bt-crit')[to]?.focus());
  };
  // where the mark goes: before the chip that will follow the dropped one (the others in order), else after the last
  const others = drag?.moved ? order.map((_, i) => i).filter((i) => i !== drag.from) : [];
  const markAt = drag?.moved && drag.to !== drag.from ? (others[drag.to] ?? -1) : null;
  const addable = [...CRITERIA.filter((c) => c !== 'weak'), 'crit:50', 'crit:100', 'weak'].filter((c) => !order.includes(c));
  return html`
    <div class="bt-order-edit">
      <ol ref=${listRef} class=${drag?.moved ? 'is-dragging' : ''} onPointerDown=${down} onPointerMove=${moveTo} onPointerUp=${up} onPointerCancel=${up}
          aria-label=${t('battle.orderHint')}>
        ${order.map((c, i) => {
          const held = drag?.moved && i === drag.from;
          return html`
            <li key=${c} class=${`bt-crit crit-${c.replace(/:/g, '-')}${held ? ' is-held' : ''}${markAt === i ? ' is-mark-before' : ''}${markAt === -1 && i === order.length - 1 ? ' is-mark-after' : ''}`}
                tabindex="0" title=${t('battle.orderHint')} style=${held ? `transform: translate(${drag.dx}px, ${drag.dy}px)` : ''} onKeyDown=${(e) => key(e, i)}>
              <b class="bt-crit-n">${i + 1}</b>
              <span title=${critHint(c)}>${critLabel(c)}</span>
              ${order.length > 1 && html`<button type="button" class="bt-crit-x" title=${t('teams.remove')} aria-label=${`${t('teams.remove')} ${critLabel(c)}`}
                onClick=${() => onChange(order.filter((x) => x !== c))}>×</button>`}
            </li>`;
        })}
      </ol>
      ${addable.length > 0 && html`
        <div class="bt-crit-pool" role="group" aria-label=${t('battle.orderAdd')}>
          <small>${t('battle.orderAdd')}</small>
          ${addable.map((c) => html`
            <button type="button" class=${`bt-crit-opt crit-${c.replace(/:/g, '-')}`} title=${critHint(c)} onClick=${() => onChange([...order, c])}>+ ${critLabel(c)}</button>`)}
        </div>`}
      ${note && html`<p class="bt-order-note">${t('battle.orderNote')}</p>`}
    </div>`;
}


// A card as the game draws it: the owner's card art in a frame of the card's
// colour (gold when the colour is the hand's), the owner's name on a band; an NP card wears the 宝具 banner.  A card no
// servant is known for shows the card back, the rule's words on its band.
// The 选卡 hand uses the same 指令卡 row as the battle plate (live limit → card_servant_n).
export function commandBust(name, bustOf, owner = null) {
  const bust = name && bustOf ? bustOf(name, owner) : null;
  return bust && Number.isInteger(bust.index) && bust.index > 0 ? bust : null;
}

function GameCard({ kind = 'card', name, owner, colour, data, art, bustOf = null, label, gauge = null, low = false, crit = false, stars = null }) {
  const servant = name ? servantOf(data, name) : null;
  const bust = commandBust(name, bustOf, owner);
  const fallback = (e) => {
    const img = e.currentTarget;
    if (bust?.url && img.dataset.cmd !== '1') { img.dataset.cmd = '1'; img.src = bust.url; return; }
    if (bust || img.dataset.face || !servant) { img.hidden = true; return; }
    img.dataset.face = '1';
    img.classList.add('is-face');
    img.src = faceUrl(servant, art(name, owner));
  };
  return html`
    <span class="bt-gcard is-${kind} ${colour ? `is-${colour}` : 'is-plain'} ${servant ? '' : 'is-back'} ${low ? 'is-low' : ''} ${crit ? 'is-crit' : ''}">
      <span class="bt-gcard-frame">
        ${servant
          ? html`<img key=${bust ? 'c' + bust.index : 'a' + art(name, owner)} class="bt-gcard-art" src=${bust ? commandArtUrl(servant, bust.index) : cardArtUrl(data, servant, art(name, owner))} alt="" onError=${fallback} />`
          : html`<img class="bt-gcard-back" src=${uiUrl('cardback')} alt="" onError=${(e) => { e.currentTarget.hidden = true; }} />`}
        ${kind === 'np' && html`<i class="bt-gcard-np">${t('battle.np')}</i>`}
        ${kind === 'extra' && html`<i class="bt-gcard-np">${t('battle.extra')}</i>`}
        ${crit && html`<i class="bt-gcard-crit" title=${t('battle.critOn')}>CRIT</i>`}
        ${!crit && stars != null && html`<i class="bt-gcard-crit is-stars" title=${t('battle.critStars')}>★${stars === true ? '' : ` ${Math.round(stars * 100)}%`}</i>`}
        ${gauge != null && html`<i class="bt-gcard-gauge">NP ${Math.floor(gauge)}%</i>`}
      </span>
      ${owner && html`<${SupportTag} p=${owner} />`}
      <span class="bt-gcard-name" title=${label ?? name ?? ''}>${label ?? name}</span>
    </span>`;
}

/** The chain's places for drawing (chainPlaces): a place left to the rule is not asked, wherever it is. */
export function placesOf(turn) {
  const slots = chainSlots(turn);
  return chainPlaces(slots.map((x) => x ?? 'card'), turn.cards ?? 'np-first')
    .map((p, i) => {
      if (p.kind !== 'card') return p;
      // a free place with its own list (turn.picks): whose or which colour it goes for, by its first criterion
      const pick = slots[i] == null && Array.isArray(turn.picks?.[i]) && turn.picks[i].length ? turn.picks[i] : null;
      if (!pick) return { ...p, asked: slots[i] != null };
      const colour = pick[0].startsWith('colour:') ? pick[0].slice(7) : null;
      const owner = pick[0].startsWith('servant:') ? Number(pick[0].slice(8)) : null;
      return { ...p, asked: false, picked: true, owner, colour, same: false };
    });
}

const entryOf = (text) => (/^\d$/.test(text) ? Number(text) : text);

// ------------------------------------------------------------- the card screen
// 选择指令卡, over the studio as the game's card screen comes over the field.
// As in the game: tap a card in the hand and it goes up to the next free
// place of the chain (首卡, then 第二张, 第三张); tap a card up there and it
// comes back.  Tapping a free place first sends the next card there instead.
// The hand is the front row's NP cards over each servant's three coloured
// command cards (Quick / Arts / Buster: drawn in that servant's card art; the
// battle reads whose cards are whose from that same art and plays the best
// card left when it can't tell).  A hand tap always places into the next free
// chain slot when one is open — the same card:n:colour may occupy more than
// one slot (Brave doubles).  Crit is toggled on the fielded chain card's face
// (red frame, :crit); the take-back hotspot or a right-click removes it.
// A place left free is the card rule's: its card back says what the rule will
// play there.  Cards can be dragged onto a place and places onto each other;
// Backspace takes back the last card.  The rule, the condition and exits are
// on the right.

function PlayPlace({ index, entry, place, aimed, front, data, art, bustOf = null, onTap, onTakeBack, onDrop, sim = null, locked = false, np = null, pick = null, onPick = null, onShowPick = null }) {
  const isNp = place.kind === 'np';
  const isExtra = place.kind === 'extra';
  const who = isNp || isExtra ? place.servant : place.owner;
  const name = who ? front[who - 1] : null;
  const servant = servantOf(data, name);
  const filled = entry != null || isExtra;
  const canCrit = filled && !locked && !isNp && !isExtra && typeof entry === 'string' && Boolean(cardColourOf(entry));
  const critState = isExtra ? null : typeof entry === 'string' ? cardCritStateOf(entry) : place.crit ? 'crit' : null;
  const crit = critState === 'crit';
  // left to the stars: the chance the sim works out (middle roll's run), else just the star
  const starChance = critState === 'stars' ? sim?.avg?.critChance ?? true : null;
  const ord = t('battle.ord.' + (index + 1));
  const ruleText = place.owner ? t('battle.ruleCardFor', { who: name || t('battle.emptyPlace') }) : place.same ? t('battle.cardSame')
    : place.colour ? t('battle.ruleCardColour', { colour: t('crit.colour:' + place.colour) }) : t('battle.ruleCard');
  const title = locked ? t('battle.extraHint') : canCrit ? t('battle.critToggleHint') : filled ? t('battle.takeBackHint') : t('battle.aimHint');
  const takeBack = () => { if (!locked && filled) onTakeBack(index); };
  const faceTap = () => {
    if (locked) return;
    if (canCrit) onTap(index);           // coloured command card: toggle :crit
    else if (filled) onTakeBack(index);  // NP / plain: take back
    else onTap(index);                   // empty: aim
  };
  return html`
    <li class="bt-place ${filled ? 'is-filled' : 'is-rule'} ${aimed ? 'is-aimed' : ''} ${isExtra ? 'is-extra' : ''} ${crit ? 'is-crit' : ''}"
        onDragOver=${(e) => { if (!locked) e.preventDefault(); }} onDrop=${(e) => { if (locked) return; e.preventDefault(); onDrop(index, e.dataTransfer.getData('text/plain')); }}>
      <span class="bt-place-ord">${ord}</span>
      <button type="button" class="bt-place-card" title=${title} aria-label=${`${ord} · ${title}`} draggable=${filled && !locked} disabled=${locked}
              onDragStart=${(e) => e.dataTransfer.setData('text/plain', `slot:${index}`)}
              onClick=${faceTap} onContextMenu=${(e) => { if (locked || !filled) return; e.preventDefault(); takeBack(); }}>
        ${isExtra
          ? html`<${GameCard} kind="extra" name=${name} owner=${place.servant} colour="extra" data=${data} art=${art} bustOf=${bustOf} label=${name || t('battle.extra')} />`
          : isNp
            ? html`<${GameCard} kind="np" name=${name} owner=${place.servant} colour=${shownNp(servant, place.servant, np)} data=${data} art=${art} bustOf=${bustOf} label=${name || t('battle.emptyPlace')} />`
            : filled
              ? html`<${GameCard} name=${name} owner=${place.owner} colour=${place.colour} data=${data} art=${art} bustOf=${bustOf} label=${name} crit=${crit} stars=${starChance} />`
              : html`<${GameCard} name=${place.owner ? name : null} colour=${place.colour} data=${data} art=${art} bustOf=${bustOf} label=${ruleText} />`}
        ${filled && !locked && html`<span role="button" tabindex="-1" class="bt-place-back" title=${t('battle.takeBackHint')} aria-label=${t('battle.takeBack')}
              onClick=${(e) => { e.stopPropagation(); takeBack(); }}><${Icon} name="undo" size=${14} /><span>${t('battle.takeBack')}</span></span>`}
        ${aimed && html`<i class="bt-place-aim" aria-hidden="true">${t('battle.aimHere')}</i>`}
      </button>
      ${onPick && !filled && !isNp && !isExtra && html`<${SlotPickTag} index=${index} order=${pick} onPick=${onPick} onShow=${onShowPick} />`}
      <${SlotSim} r=${sim} />
    </li>`;
}

// 空位出牌, a free chain place set on its own (turn.picks, battle/plan.py): its own priority order, the only
// choice beside the shared setting (统一设置, the turn's rule, which has no custom order of its own).  One 自定义
// button under the card: off (the default) the card follows the shared setting; a tap turns its own order on (and
// opens it, edited under the chain: CardSheet), another tap back off.
function SlotPickTag({ index, order, onPick, onShow }) {
  const own = Array.isArray(order) && order.length > 0;
  const ord = t('battle.ord.' + (index + 1));
  const tip = `${t(own ? 'battle.pick.slotOwnNote' : 'battle.pick.slotRuleNote')} · ${t(own ? 'battle.pick.customOff' : 'battle.pick.customOn')}`;
  return html`
    <button type="button" class=${`bt-pick-custom ${own ? 'is-own' : ''}`} aria-pressed=${String(own)}
            aria-label=${`${t('battle.pick.slotWhat', { ord })}: ${t('battle.pick.tagCustom')}`} title=${tip}
            onClick=${() => { if (own) onPick(null); else { onPick([...DEFAULT_ORDER]); onShow?.(); } }}>
      ${own ? `${t('battle.pick.tagCustom')} · ${critLabel(order[0])}` : t('battle.pick.tagCustom')}
    </button>`;
}

// 空位出牌: the rules for the places left free, as a list ranked by what each
// would get in this chain and how likely the hand lets it (core/cardpick.js).
const FOLD_KEY = 'wa.freeSlots.open';
function readOpen() {
  try { return localStorage.getItem(FOLD_KEY) === '1'; } catch { return false; }
}

function FreeSlots({ turn, slots, places, front, data, np, deckOf, onCards, onOrderToCards = null, odds = null, wave = 0, chargeFor = null, goal = 'damage', last = false, hand = null }) {
  const [open, setOpen] = useState(readOpen);
  const toggleOpen = (v) => { setOpen(v); try { localStorage.setItem(FOLD_KEY, v ? '1' : '0'); } catch { /* not kept */ } };
  const { tries, base: rule } = fallbacksOf(turn);
  const setBase = (r) => onCards(withFallbacks(r, tries));
  const toggleTry = (r) => onCards(withFallbacks(rule, tries.includes(r) ? tries.filter((x) => x !== r) : [...tries, r]));
  const free = places.filter((p) => p.kind === 'card' && !p.asked).length;
  // places set on their own (turn.picks, a tag under the card); `ruled`: a free place still left to the shared setting
  const bySlot = Array.isArray(turn.picks) && turn.picks.some((x) => Array.isArray(x) && x.length);
  const ruled = places.some((p, i) => p.kind === 'card' && !p.asked && !(Array.isArray(turn.picks?.[i]) && turn.picks[i].length));
  const known = front.slice(0, 3).map((name) => (name ? deckOf?.(name) ?? null : null));
  const typical = front.slice(0, 3).some((name, i) => name && !known[i]);
  const decks = front.slice(0, 3).map((name, i) => (name ? known[i] ?? TYPICAL_DECK : null));
  const asked = places.map((p, i) => (p.kind === 'card' && slots[i] != null
    ? { ...p, asked: true, owner: cardOwnerOf(slots[i]), colour: cardColourOf(slots[i]) } : p));
  const npColour = (n) => shownNp(servantOf(data, front[n - 1]), n, np);
  const byHand = rankRules(asked, npColour, decks);
  const custom = typeof rule === 'object' && Array.isArray(rule?.order);
  const main = !custom && MAIN_RULES.some(([r]) => r === rule);
  // with 战斗模拟's runs for every rule: ranked by the quest cleared, then this Wave,
  // then the charge the next NPs need, then stars; else by the hand's odds of each rule's chain
  const rows = odds?.done && !odds.error ? odds.rows : odds?.last;
  const sim = rows && ODDS_RULES.every((r) => rows[r]) ? rows : null;
  const updating = Boolean(odds && !odds.done);
  // chargeFor: whose NP the next turn uses ([] none named: anyone's), null on the quest's last turn (nothing to charge for)
  const charge = (o) => (chargeFor === null ? 0 : (chargeFor.length ? chargeFor : [1, 2, 3]).reduce((n, p) => Math.max(n, o.turn?.gain?.[p - 1] ?? 0), 0));
  const outcome = (r) => {
    const o = sim[r];
    return { all: o.all ?? 0, clear: o.waves[wave]?.cleared ?? 0, charge: charge(o), stars: o.turn?.stars ?? 0 };
  };
  const order = (a, b) => b.all - a.all || b.clear - a.clear || b.charge - a.charge || b.stars - a.stars;
  const ranked = sim ? ODDS_RULES.map((r) => ({ rule: r, goal: byHand.find((x) => x.rule === r)?.goal ?? null, ...outcome(r) })).sort(order) : null;
  // a rule clearly better than the one in use (the shuffles say so): told on the summary line
  const inUse = custom ? null : ranked?.find((r) => r.rule === rule);
  const best = sim && free > 0 && ranked[0] && ranked[0].rule !== rule
    && (ranked[0].all > (inUse?.all ?? 0) + 0.02 || (ranked.every((r) => r.all === 0) && ranked[0].clear > (inUse?.clear ?? 0) + 0.02)) ? ranked[0] : null;
  const who = (chargeFor ?? []).map((p) => front[p - 1]).filter(Boolean).join(t('battle.pick.sep'));
  // the quest's clear rate, or this Wave's when no rule clears the quest (a later Wave the plan can't take yet)
  const byWave = Boolean(ranked && ranked.every((r) => r.all === 0));
  const rate = (r) => (r ? (byWave ? r.clear : r.all) : 0);
  const pctOf = (r) => (sim ? Math.round(rate(ranked.find((x) => x.rule === r)) * 100) : null);
  // what the chosen rule does here: "auto" says the goal its place in the plan gives it
  const doing = custom ? t('teams.rule.order')
    : rule === 'auto' ? t('battle.pick.autoIs.' + (goal === 'damage' && last ? 'last' : goal), { who: who || t('battle.pick.nextNp') })
      : main ? t('battle.pick.does.' + MAIN_RULES.find(([r]) => r === rule)[1]) : t('teams.rule.' + rule);
  // the other rules, under "More rules": by the shuffles, else by the hand's odds of each rule's chain
  const others = (sim ? ranked : byHand).filter((r) => !MAIN_RULES.some(([m]) => m === r.rule));
  const shown = sim ? others : others.filter((r) => r.possible || r.rule === rule || tries.includes(r.rule));
  const cant = sim ? [] : others.filter((r) => !r.possible && r.rule !== rule && !tries.includes(r.rule));
  const simDetail = (r) => [
    t('battle.pick.thisWave', { wave: wave + 1, p: Math.round(r.clear * 100) }),
    r.charge > 0 ? t(who ? 'battle.pick.chargeOf' : 'battle.pick.chargeAny', { who, n: Math.round(r.charge) }) : null,
  ].filter(Boolean).join(' · ');
  const detail = (r) => {
    const colour = ['buster', 'arts', 'quick'].includes(r.goal) ? t('crit.colour:' + r.goal) : null;
    if (r.goal === 'spread') return t('battle.pick.gain.spread');
    if (!r.possible) return colour ? (r.first ? t('battle.pick.onlyFirst', { colour }) : t('battle.pick.noChain', { colour })) : t('battle.pick.noBrave');
    return t('battle.pick.gain.' + r.goal) + (r.first ? ` · ${t('battle.pick.first.' + r.goal)}` : '');
  };
  const hint = `${sim ? t('battle.pick.simOdds', { n: ODDS_DEALS, wave: wave + 1 }) : t(typical ? 'battle.pick.oddsTypical' : 'battle.pick.odds')}\n\n${t('battle.pick.mainHint')}\n\n${t('battle.fc.uncharged')}${slots.some((c) => cardOwnerOf(c)) ? ` ${t('battle.fc.owners')}` : ''}`;
  const tryChip = (key) => {
    if (!TRY_RULES.includes(key)) return null;
    const n = tries.indexOf(key);
    return html`
      <button type="button" class="bt-try ${n >= 0 ? 'is-on' : ''}" aria-pressed=${String(n >= 0)} onClick=${() => toggleTry(key)}
              title=${t(n >= 0 ? 'battle.pick.tryOn' : 'battle.pick.tryHint', { rule: t('battle.pick.chainName.' + (key === 'brave-chain' ? 'brave' : key.slice(7))) })}>
        ${n >= 0 ? (tries.length > 1 ? t('battle.pick.tryN', { n: n + 1 }) : t('battle.pick.try')) : t('battle.pick.try')}
      </button>`;
  };
  const current = sim && sim.current;
  const row = (key, name, text, p, on, onPick, tip = null) => html`
    <li class="bt-pick-row">
      <button type="button" role="radio" aria-checked=${String(on)} class="bt-pick ${on ? 'is-on' : ''}" onClick=${onPick} title=${tip ?? null}>
        <span class="bt-pick-check" aria-hidden="true">${on ? '✓' : ''}</span>
        <span class="bt-pick-text"><b>${name}</b><small>${text}</small></span>
        ${p != null && html`
          <span class="bt-pick-odds" title=${sim ? t('battle.pick.clearsOne') : t('battle.pick.oddsOne')}>
            <b>${p > 0 && p < 0.01 ? '<1' : Math.round(p * 100)}%</b>
            <i><s style=${{ width: `${Math.round(p * 100)}%` }}></s></i>
          </span>`}
      </button>
      ${tryChip(key)}
    </li>`;
  const status = !free ? '' : updating ? (sim ? t('battle.pick.updating') : t('battle.pick.working', { n: Object.keys(odds.rows).length, of: ODDS_RULES.length }))
    : t('battle.pick.left', { n: free });
  const triesText = tries.length > 0 && t('battle.pick.tries', { tries: tries.map((r) => t('battle.pick.chainName.' + (r === 'brave-chain' ? 'brave' : r.slice(7)))).join(' → '),
    rule: custom ? t('teams.rule.order') : t('teams.rule.' + rule) });
  return html`
    <div class="bt-picks ${updating && sim ? 'is-updating' : ''}">
      <header>
        <b>${t('battle.pick.title')}</b><small>${status}</small>
        <span class="k-grow"></span>
        <span class="bt-picks-info" title=${hint} aria-label=${hint}>ⓘ</span>
      </header>
      ${free > 0 && bySlot && html`<p class="bt-slot-rule-note">${t(ruled ? 'battle.pick.restRule' : 'battle.pick.noneRule')}</p>`}
      ${free > 0 && custom && ruled && html`
        <p class="bt-slot-legacy">
          <span>${t('battle.pick.legacyOrder')}</span>
          ${onOrderToCards && html`<button type="button" class="k-btn small" onClick=${onOrderToCards}>${t('battle.pick.legacyToCards')}</button>`}
        </p>`}
      ${free === 0
        ? html`<p class="bt-picks-none">${t('battle.pick.none')}</p>`
        : bySlot && !ruled ? null : html`
          <div class="k-seg bt-goal" role="radiogroup" aria-label=${t('battle.pick.title')}>
            ${MAIN_RULES.map(([r, key]) => html`
              <button type="button" role="radio" aria-checked=${String(!custom && rule === r)} class=${!custom && rule === r ? 'is-on' : ''}
                      title=${t('battle.pick.does.' + key)} onClick=${() => setBase(r)}>
                <span>${t('battle.pick.main.' + key)}</span>${sim && html`<small>${pctOf(r)}%</small>`}
              </button>`)}
          </div>
          <p class="bt-goal-line">
            <span>${triesText || doing}</span>
            ${sim && !custom && html`<b title=${byWave ? t('battle.pick.thisWaveOnly', { wave: wave + 1 }) : t('battle.pick.clearsOne')}>${byWave && !tries.length
              ? t('battle.pick.waveRate', { wave: wave + 1, p: Math.round(rate(inUse) * 100) })
              : `${Math.round(((tries.length ? current?.all : inUse?.all) ?? 0) * 100)}%`}</b>`}
            ${best && html`<button type="button" class="bt-goal-best" onClick=${() => setBase(best.rule)}>
              ${t('battle.pick.bestIs', { rule: t('teams.rule.' + best.rule), p: Math.round(rate(best) * 100) })}</button>`}
          </p>
          ${hand && html`
            <p class="bt-hand-known" title=${t('battle.pick.handKnownHint')}>
              <span>${t('battle.pick.handKnown', { who: hand.who })}</span>
              ${hand.cards.map((c) => html`<i class=${'is-' + c}>${t('crit.colour:' + c).slice(0, 1)}</i>`)}
            </p>`}
          <button type="button" class="bt-picks-fold" aria-expanded=${String(open)} onClick=${() => toggleOpen(!open)}>
            <span class="bt-picks-caret" aria-hidden="true">${open ? '▾' : '▸'}</span>${t('battle.pick.more')}
            ${!main && html`<small>${custom ? t('teams.rule.order') : t('teams.rule.' + rule)}</small>`}
          </button>
          ${open && html`
            <ul class="bt-pick-list" role="radiogroup" aria-label=${t('battle.pick.more')}>
              ${shown.map((r) => row(r.rule, t('teams.rule.' + r.rule), sim ? simDetail(r) : detail(r), sim ? rate(r) : r.chance, !custom && rule === r.rule,
                () => setBase(r.rule), sim ? (r.goal === 'weak' ? t('battle.pick.weak') : r.goal ? t('battle.pick.gain.' + r.goal) : null) : null))}
            </ul>
            ${cant.length > 0 && html`<p class="bt-picks-cant">${t('battle.pick.cant', { list: cant.map((r) => t('battle.pick.chainName.' + r.goal)).join(t('battle.pick.sep')) })}</p>`}`}`}
    </div>`;
}

export function CardSheet({ turn, path, set, keepHand = false, onAddBranch = null, front, back, start, data, art, bustOf = null, deckOf = null, odds = null, wave = 0, chargeFor = null, goal = 'damage', last = false, onClose, next, st = null, gauges = null, hps = null, lowNp = [], np = null, enemies = null, where = null, verdict = null, critP = 0, npTipOf = null }) {
  const slots = chainSlots(turn);
  const { tries, base: rule } = fallbacksOf(turn);
  const places = placesOf(turn);
  const [aim, setAim] = useState(null);
  const [full, setFull] = useState(false);
  const exits = turn.exits ?? [];
  const waitHand = handCondition(turn);
  const setHand = (hand) => set([...path, 'if'], withHandCondition(hand));
  const [handOpen, setHandOpen] = useState(false);          // 等到手牌's dialog
  const custom = typeof rule === 'object' && Array.isArray(rule?.order);
  const after = afterExits([...front, ...back], exits);
  const write = (list) => set(path, withSlots(turn, list));
  const goes = aim != null && slots[aim] == null ? aim : slots.indexOf(null);       // where the next card goes (-1: none free)
  useEffect(() => {
    if (!full) return undefined;
    const id = setTimeout(() => setFull(false), 1400);
    return () => clearTimeout(id);
  }, [full]);
  // hand: place into the next free slot (same card:n:colour may fill several for Brave);
  // NPs still come back on a second hand tap (unique). Crit is toggled on the chain face.
  const play = (entry) => {
    const coloured = typeof entry === 'string' && entry.startsWith('card:') && cardBaseOf(entry) === entry && Boolean(cardColourOf(entry));
    if (!coloured && slots.includes(entry)) { write(slots.map((x) => (x === entry ? null : x))); return; }
    if (goes < 0) { setFull(true); return; }
    write(slots.map((x, i) => (i === goes ? entry : x)));
    setAim(null);
  };
  // chain face: coloured command card toggles :crit; empty place aims; NPs take back via takeBack
  const tap = (i) => {
    const entry = slots[i];
    if (entry == null) { setAim(aim === i ? null : i); return; }
    if (typeof entry === 'string' && isCard(entry) && cardColourOf(entry)) {
      write(slots.map((x, k) => (k === i ? nextCardCrit(x) : x)));
      return;
    }
    takeBack(i);
  };
  const takeBack = (i) => {
    if (slots[i] == null) return;
    write(slots.map((x, k) => (k === i ? null : x)));
    setAim(i);
  };
  const drop = (i, what) => {
    if (what.startsWith('slot:')) {
      const from = Number(what.slice(5));
      if (from !== i) { const list = slots.slice(); [list[from], list[i]] = [list[i], list[from]]; write(list); }
    } else if (what) {
      const entry = entryOf(what);
      // NPs stay unique; coloured cards may share the same servant+colour across slots
      const unique = typeof entry !== 'string' || !entry.startsWith('card:') || !cardColourOf(entry);
      write(slots.map((x, k) => {
        if (k === i) return entry;
        if (unique && x === entry) return null;
        return x;
      }));
    }
    setAim(null);
  };
  useEffect(() => {
    const key = (e) => {
      if (e.target.closest?.('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Backspace' || e.key === 'Delete') {
        const last = slots.map((x, i) => (x != null ? i : -1)).filter((i) => i >= 0).pop();
        if (last != null) { write(slots.map((x, k) => (k === last ? null : x))); setAim(last); e.preventDefault(); }
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  });
  const made = chainKind(places, front, data, np);
  const braveOwner = places.every((p) => (p.kind === 'np' ? p.servant : p.owner) && (p.kind === 'np' ? p.servant : p.owner) === (places[0].kind === 'np' ? places[0].servant : places[0].owner))
    ? (places[0].kind === 'np' ? places[0].servant : places[0].owner)
    : null;
  const extraRoll = (r) => st?.[r]?.chain?.find((x) => x.slot === 3 || x.kind === 'extra') ?? null;
  const extraSim = st && (extraRoll('avg') || braveOwner) ? Object.fromEntries(['low', 'avg', 'high'].map((r) => [r, extraRoll(r)])) : null;
  const at = (entry) => slots.map((x, i) => {
    if (x === entry) return i + 1;
    if (typeof entry === 'string' && entry.startsWith('card:') && typeof x === 'string' && cardBaseOf(x) === entry) return i + 1;
    return null;
  }).filter(Boolean);
  const handCrit = (entry) => {
    const x = slots.find((s) => s === entry || (typeof s === 'string' && typeof entry === 'string' && entry.startsWith('card:') && cardBaseOf(s) === entry));
    return typeof x === 'string' && cardCritOf(x);
  };
  const handCard = (entry, body, { name, cls = '', title }) => {
    const where = at(entry);
    const crit = handCrit(entry);
    return html`
      <button type="button" class="bt-hand-card ${cls} ${where.length ? 'is-up' : ''} ${crit ? 'is-crit' : ''}"
              draggable=${Boolean(name)} disabled=${!name} title=${title}
              onDragStart=${(e) => { e.dataTransfer.setData('text/plain', String(entry)); }} onClick=${() => play(entry)}>
        ${body}
        ${where.length > 0 && html`<span class="bt-hand-up">${where.map((n) => html`<b>${n}</b>`)}</span>`}
      </button>`;
  };
  const filledCount = slots.filter((x) => x != null).length;
  const ruleNow = cardRule(turn);
  // free places with their own order (turn.picks); the one whose order is edited under the chain: the last chosen
  const ownOrder = (i) => (slots[i] == null && Array.isArray(turn.picks?.[i]) && turn.picks[i].length ? turn.picks[i] : null);
  const ownAt = [0, 1, 2].filter((i) => places[i]?.kind === 'card' && ownOrder(i));
  const [orderAt, setOrderAt] = useState(null);
  const shownOrder = ownAt.includes(orderAt) ? orderAt : ownAt[0] ?? null;
  // a free place's own setting (its tag's popup): written into turn.picks, gone when every place follows the shared one
  const setPick = (i, order) => {
    const list = [0, 1, 2].map((k) => (k === i ? order : Array.isArray(turn.picks?.[k]) && turn.picks[k].length ? turn.picks[k] : null));
    while (list.length && list[list.length - 1] == null) list.pop();
    set([...path, 'picks'], list.length ? list : undefined);
  };
  // an older plan's shared custom order (统一设置 offers none now): onto each free card left to it, the shared
  // setting back to the default
  const orderToCards = () => {
    if (!custom) return;
    const list = [0, 1, 2].map((k) => (Array.isArray(turn.picks?.[k]) && turn.picks[k].length ? turn.picks[k]
      : places[k]?.kind === 'card' && !places[k].asked ? [...rule.order] : null));
    while (list.length && list[list.length - 1] == null) list.pop();
    set(path, { ...turn, cards: withFallbacks('np-first', tries), ...(list.length ? { picks: list } : {}) });
  };
  return html`
    <section class="bt-sheet" aria-label=${t('battle.sheetTitle')}>
      <div class="pl-cmain">
        ${enemies}
        <div class="pl-mid">
          <div class="pl-order">
            <header>
              <b>${t('battle.chain')}</b>
              <span class="pl-first"><i class="is-buster"></i>${t('battle.first.buster')}<i class="is-arts"></i>${t('battle.first.arts')}<i class="is-quick"></i>${t('battle.first.quick')}</span>
              <${StarsNow} st=${st} />
              ${st && html`<label class="k-sw pl-formula-sw" title=${t('sim.formula.showHint')}>
                <input type="checkbox" checked=${showFormula.value} onChange=${(e) => setShowFormula(e.currentTarget.checked)} /><i></i><span>${t('sim.formula.short')}</span></label>`}
            </header>
            <ol class="bt-line" aria-label=${t('battle.chain')}>
              ${places.map((p, i) => html`
                <${PlayPlace} entry=${slots[i]} place=${p} index=${i} aimed=${i === goes}
                  pick=${ownOrder(i)} onPick=${(order) => setPick(i, order)} onShowPick=${() => setOrderAt(i)}
                  front=${front} data=${data} art=${art} bustOf=${bustOf} onTap=${tap} onTakeBack=${takeBack} onDrop=${drop} np=${np}
                  sim=${st ? Object.fromEntries(['low', 'avg', 'high'].map((r) => [r, st[r]?.chain?.find((x) => x.slot === i) ?? null])) : null} />`)}
              ${extraSim
                ? html`
                  <${PlayPlace} entry=${'extra'} place=${{ kind: 'extra', servant: braveOwner ?? extraSim.avg?.place }} index=${3}
                    aimed=${false} front=${front} data=${data} art=${art} bustOf=${bustOf} onTap=${() => {}} onTakeBack=${() => {}} onDrop=${() => {}} locked=${true}
                    sim=${extraSim} />`
                : html`<li class="bt-place is-rule is-noextra"><span class="bt-place-ord">${t('battle.ord.4')}</span><span class="pl-noextra">${t('battle.extraWhen')}</span></li>`}
            </ol>
            ${ruleNow === 'custom' && !custom && html`<p class="bt-note">${t('teams.rule.custom')}</p>`}
            ${shownOrder != null && html`
              <div class="bt-own-order">
                <header>
                  <b>${t('battle.pick.orderOf', { ord: t('battle.ord.' + (shownOrder + 1)) })}</b>
                  ${ownAt.length > 1 && html`
                    <div class="k-seg" role="tablist" aria-label=${t('teams.rule.order')}>
                      ${ownAt.map((i) => html`<button type="button" role="tab" aria-selected=${String(i === shownOrder)} class=${i === shownOrder ? 'is-on' : ''}
                        onClick=${() => setOrderAt(i)}>${t('battle.ord.' + (i + 1))}</button>`)}
                    </div>`}
                </header>
                <${OrderEditor} key=${shownOrder} order=${ownOrder(shownOrder)} note=${false} onChange=${(o) => setPick(shownOrder, o)} />
                <p class="bt-order-note">${t('battle.pick.ownOrderNote')}</p>
              </div>`}
          </div>
          <div class="pl-chain">
            <header><b>${t('battle.thisChain')}</b>${made && html`<span class="k-pill pl-kind is-${made.kind}"><${Icon} name=${made.kind === 'brave' ? 'brave' : made.kind} size=${12} />${made.label}</span>`}</header>
            <${FreeSlots} turn=${turn} slots=${slots} places=${places} front=${front} data=${data} np=${np} deckOf=${deckOf}
              odds=${odds} wave=${wave} chargeFor=${chargeFor} goal=${goal} last=${last} hand=${knownHand(st, front)}
              onCards=${(value) => set([...path, 'cards'], value)} onOrderToCards=${orderToCards} />
            <${ChainAfter} st=${st} />
          </div>
        </div>
        <div class="pl-tools">
          <small class=${'k-grow' + (full ? ' is-full' : '')}>${full ? t('battle.chainFull') : t('battle.sheetHint')}</small>
          <label class="k-sw" title=${t(keepHand ? 'battle.branch.handHint' : 'teams.ifHandHint')}>
            <small>${t(keepHand ? 'battle.branch.hand' : 'teams.ifHand')}</small>
            <input type="checkbox" checked=${Boolean(waitHand)} disabled=${keepHand && Boolean(waitHand)}
                   onChange=${(e) => { if (e.currentTarget.checked) setHandOpen(true); else setHand(null); }} /><i></i>
          </label>
          ${waitHand && html`
            <button type="button" class="hd-chip" title=${`${handText(waitHand, start)}\n${t('hand.edit')}`} aria-label=${handText(waitHand, start)}
                    onClick=${() => setHandOpen(true)}>
              <${DealRow} hand=${waitHand} names=${start} data=${data} art=${art} />
            </button>`}
          ${onAddBranch && html`
            <button type="button" class="k-btn small" title=${t('battle.branch.addHint')} onClick=${onAddBranch}>
              <${Icon} name="plus" size=${11} />${t('battle.branch.add')}</button>`}
          ${handOpen && html`<${HandDialog} hand=${waitHand} names=${start} data=${data} art=${art}
            onSave=${setHand} onClose=${() => setHandOpen(false)} />`}
          <span class="pl-exits" role="group" aria-label=${t('battle.exit')}
                title=${exits.length ? exits.map((n) => t(after[n - 1] ? 'battle.exitIn' : 'battle.exitEmpty', { out: front[n - 1] || t('battle.emptyPlace'), in: after[n - 1] })).join('；') : t('battle.exitHint')}>
            <small>${t('battle.exit')}</small>
            ${PLACES.map((n) => {
              const name = front[n - 1];
              const leaves = exits.includes(n);
              return html`
                <button type="button" class="bt-exit ${leaves ? 'is-on' : ''}" aria-pressed=${leaves} disabled=${!name}
                        title=${name ? `${name} · ${t('battle.exitHint')}` : t('battle.exitHint')}
                        onClick=${() => { const nx = toggle(exits, n).sort(); set([...path, 'exits'], nx.length ? nx : undefined); }}>
                  <${Face} data=${data} name=${name} art=${art(name, n)} cls="bt-face small" />
                  ${leaves && html`<i aria-hidden="true"><${Icon} name="exit" size=${11} /></i>`}
                </button>`;
            })}
          </span>
        </div>
        <div class="pl-hands" aria-label=${t('battle.hand')}>
          ${PLACES.map((n) => {
            const name = front[n - 1];
            const servant = servantOf(data, name);
            return html`
              <div class="pl-hand ${name ? '' : 'is-empty'}">
                <div class="pl-hand-cards">
                  ${handCard(n, html`
                    <${GameCard} kind="np" name=${name} owner=${name ? n : null} colour=${shownNp(servant, n, np)} data=${data} art=${art} bustOf=${bustOf}
                      label=${t('battle.npShort')} gauge=${gauges && name ? gauges[n - 1] : null} low=${lowNp.includes(n)} />`,
                  { name, cls: 'is-np', title: name ? [npTipOf?.(name, n), t('battle.npOfHint', { who: name })].filter(Boolean).join('\n\n') : null })}
                  ${['buster', 'arts', 'quick'].map((colour) => {
                    const entry = `card:${n}:${colour}`;
                    return handCard(entry, html`
                      <${GameCard} name=${name} owner=${name ? n : null} colour=${colour} data=${data} art=${art} bustOf=${bustOf} label=${colour[0].toUpperCase() + colour.slice(1)} crit=${handCrit(entry)} />`,
                    { name, cls: `is-cmd is-${colour}`, title: name ? t('battle.cardPlayHint', { who: name }) : null });
                  })}
                </div>
                <div class="pl-hand-foot">
                  <span class="pl-hand-face"><${Face} data=${data} name=${name} art=${art(name, n)} cls="bt-face small" /><${SupportTag} p=${n} /></span>
                  <span class="pl-hand-name"><b>${name || t('battle.emptyPlace')}</b><small>${servant?.cls ?? ''}</small></span>
                  ${hps && name && html`<${HpBar} value=${hps[n - 1]} />`}
                  ${gauges && name && html`<${Gauge} value=${gauges[n - 1]} low=${lowNp.includes(n)} />`}
                </div>
              </div>`;
          })}
        </div>
      </div>
      <aside class="pl-cside">
        ${where && html`
          <div class="pl-hud">
            <span><small>BATTLE</small><b>${where.w + 1} / ${where.of}</b></span>
            <span title=${t('battle.hudTurnHint', { k: where.k + 1 })}><small>TURN</small><b>${where.turn}</b></span>
          </div>`}
        ${verdict && html`<b class="k-pill sim-verdict is-${verdict}" title=${t('sim.turn.' + verdict, { p: critP })}>${t('sim.turnShort.' + verdict, { p: critP })}</b>`}
        <dl class="pl-sum">
          <dt>${t('battle.sumChain')}</dt><dd>${made ? made.label : '—'}</dd>
          <dt>${t('battle.sumCounted')}</dt><dd>${filledCount} / 3</dd>
        </dl>
        <span class="k-grow"></span>
        ${filledCount > 0 && html`<button type="button" class="k-link" onClick=${() => { write([null, null, null]); setAim(null); }}>${t('battle.chainClear')}</button>`}
        <button type="button" class="k-btn" onClick=${onClose}>‹ ${t('battle.viewSkills')}</button>
        <button type="button" class="k-btn primary" onClick=${next.go}>${next.label} ›</button>
      </aside>
    </section>`;
}
