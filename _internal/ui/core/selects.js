// A <select> whose open list the page draws (appearance: base-select, styles/select.css)
// is as wide as the option chosen, so it would grow and shrink with each choice; a
// native one is as wide as its widest option.  This keeps the native width: each such
// select's intrinsic width is its widest option's text (contain-intrinsic-inline-size,
// with contain: inline-size on select[data-fit]), so a width of auto is that and a
// width set by the page (or a flex box shrinking it) still wins.  Kept up to date as
// selects come and go and their options change.
let ctx = null;
const done = new WeakMap();              // select -> what its width was measured from
let queued = false;

function textWidth(cs, labels) {
  ctx ??= document.createElement('canvas').getContext('2d');
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
  let w = 0;
  for (const label of labels) w = Math.max(w, ctx.measureText(label).width);
  return Math.ceil(w) + 1;
}

/** Give one select its widest option's width (only one drawn by the page). */
function fitSelect(sel) {
  const cs = getComputedStyle(sel);
  if (cs.appearance !== 'base-select') return;
  const labels = Array.from(sel.options, (o) => o.label);
  const key = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily} ${cs.letterSpacing}\n${labels.join('\n')}`;
  if (done.get(sel) === key) return;
  done.set(sel, key);
  sel.style.containIntrinsicInlineSize = `${textWidth(cs, labels)}px`;
  sel.dataset.fit = '';
}

function fitAll() {
  queued = false;
  for (const sel of document.querySelectorAll('select')) fitSelect(sel);
}

function queue() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(fitAll);
}

/** Start keeping the selects' widths (once, at start). */
export function startSelects() {
  if (typeof document === 'undefined' || !CSS.supports?.('appearance', 'base-select')) return;
  fitAll();
  new MutationObserver((records) => {
    for (const r of records) {
      const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
      if (el?.closest('select') || [...r.addedNodes].some((n) => n.nodeType === 1 && (n.matches('select') || n.querySelector('select')))) { queue(); return; }
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  document.fonts?.ready.then(() => { for (const sel of document.querySelectorAll('select')) done.delete(sel); fitAll(); });
}
