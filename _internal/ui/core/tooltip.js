// Hover tooltips in the app's own look, for every element with a `title` (the browser's
// plain grey box is never shown): pointed at for a moment, the title shows in a small
// bubble under the element (over it when there's no room below), kept inside the
// window, its arrow at the element.  A title of several lines shows its first as a heading.
//
// The title moves to data-tip while the element is pointed at, so the browser shows
// nothing of its own, and comes back when the pointer leaves (screen readers and
// pages that read it keep it).  Its ancestors' titles are set aside too while it is
// (a buff icon in a row with a title, a badge on a card with one): the browser would
// show the nearest one left, a second tooltip beside the bubble.  The innermost title
// is the one shown; moving onto an inner element with its own switches to it.  A disabled control gets no pointer events in some
// browsers: it keeps the browser's own tooltip there.  Touch shows none.
//
// The bubble is a popover, shown again each time: an open <dialog> (components/modal.js)
// sits in the browser's top layer, over any z-index, and a popover shown after it sits
// over it, so a dialog's own tooltips aren't hidden under it.
const DELAY = 450;              // ms pointed at before it shows
const QUICK = 350;              // ms after one hid during which the next shows at once
const GAP = 8;                  // px between the element and the bubble
const EDGE = 8;                 // px kept from the window's edges
const ARROW_EDGE = 12;          // px kept between the arrow and the bubble's sides

let bubble = null;
let target = null;
let timer = null;
let hiddenAt = 0;
const parked = new Map();       // ancestor -> its title, set aside while `target` is pointed at
// a page that sets a title again while it's pointed at (its text changed): the bubble follows;
// an ancestor's is set aside again (kept as the new text)
const watch = typeof MutationObserver === 'function' ? new MutationObserver((records) => {
  for (const { target: el } of records) {
    if (!(el instanceof Element) || !el.hasAttribute('title')) continue;
    const text = el.getAttribute('title');
    el.removeAttribute('title');
    if (el === target) {
      target.dataset.tip = text;
      if (bubble && !bubble.hidden) { fill(text); place(target); }
    } else if (parked.has(el)) {
      parked.set(el, text);
    }
  }
}) : null;

function park(el) {
  for (let up = el.parentElement; up; up = up.parentElement) {
    if (!up.hasAttribute('title')) continue;
    parked.set(up, up.getAttribute('title'));
    up.removeAttribute('title');
    watch?.observe(up, { attributes: true, attributeFilter: ['title'] });
  }
}

function unpark() {
  for (const [el, text] of parked) if (!el.hasAttribute('title')) el.setAttribute('title', text);
  parked.clear();
}

function bubbleEl() {
  if (bubble) return bubble;
  bubble = document.createElement('div');
  bubble.className = 'tip';
  bubble.setAttribute('role', 'tooltip');
  if (typeof bubble.showPopover === 'function') bubble.popover = 'manual';
  bubble.hidden = true;
  document.body.appendChild(bubble);
  return bubble;
}

function fill(text) {
  const el = bubbleEl();
  el.replaceChildren();
  const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
  lines.forEach((line, k) => {
    const row = document.createElement('div');
    row.className = k === 0 && lines.length > 1 ? 'tip-head' : 'tip-line';
    row.textContent = line;
    el.appendChild(row);
  });
}

function place(anchor) {
  const el = bubbleEl();
  const r = anchor.getBoundingClientRect();
  el.style.left = '0px';
  el.style.top = '0px';
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const below = r.bottom + GAP + h <= innerHeight - EDGE;
  const top = below ? r.bottom + GAP : Math.max(EDGE, r.top - GAP - h);
  const left = Math.min(Math.max(EDGE, r.left + r.width / 2 - w / 2), innerWidth - EDGE - w);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  el.dataset.side = below ? 'below' : 'above';
  // the arrow points at the element's middle, kept off the bubble's rounded corners
  const arrow = Math.min(Math.max(ARROW_EDGE, r.left + r.width / 2 - left), w - ARROW_EDGE);
  el.style.setProperty('--tip-arrow', `${Math.round(arrow)}px`);
}

function show() {
  timer = null;
  if (!target?.isConnected) return;
  const text = target.dataset.tip;
  if (!text) return;
  fill(text);
  const el = bubbleEl();
  el.hidden = false;
  if (el.popover) {                       // to the top of the top layer: over a dialog opened since
    if (el.matches(':popover-open')) el.hidePopover();
    el.showPopover();
  }
  place(target);
  el.classList.remove('is-on');
  void el.offsetWidth;                    // restart the fade
  el.classList.add('is-on');
}

function hide() {
  clearTimeout(timer);
  timer = null;
  watch?.disconnect();
  if (target) {
    if (target.dataset.tip != null && !target.hasAttribute('title')) target.setAttribute('title', target.dataset.tip);
    delete target.dataset.tip;
    target = null;
  }
  unpark();
  if (bubble && !bubble.hidden) {
    if (bubble.popover && bubble.matches(':popover-open')) bubble.hidePopover();
    bubble.hidden = true;
    bubble.classList.remove('is-on');
    hiddenAt = Date.now();
  }
}

function over(e) {
  if (e.pointerType === 'touch' || !(e.target instanceof Element)) return;
  // still on the element shown, unless onto an element inside it with a title of its own
  const inner = e.target.closest('[title]');
  if (target && target.contains(e.target) && !(inner && inner !== target && target.contains(inner))) return;
  hide();                                 // its title and its ancestors' back, so the nearest one is found
  const el = e.target.closest('[title]');
  if (!el) return;
  const text = el.getAttribute('title');
  if (!text || !text.trim()) return;
  target = el;
  el.dataset.tip = text;
  el.removeAttribute('title');
  park(el);
  watch?.observe(el, { attributes: true, attributeFilter: ['title'] });
  timer = setTimeout(show, Date.now() - hiddenAt < QUICK ? 0 : DELAY);
}

function out(e) {
  if (target && !(e.relatedTarget instanceof Node && target.contains(e.relatedTarget))) hide();
}

/** Turn the tooltips on (once, at start). */
export function startTooltips() {
  if (typeof document === 'undefined') return;
  document.addEventListener('pointerover', over, true);
  document.addEventListener('pointerout', out, true);
  for (const kind of ['pointerdown', 'keydown', 'wheel']) document.addEventListener(kind, hide, true);
  addEventListener('scroll', hide, true);
  addEventListener('blur', hide);
}
