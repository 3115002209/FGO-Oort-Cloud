// The floating ball's logic (ui/ball.js, 设置 → 悬浮球): what its face, the sliver of it that is
// seen at the screen's edge and its panel's rows show for the devices there are, whether a press
// on it is a click or a drag, and when its tooltip shows and in which lines.
//
// No DOM here, so Node can test this file.

const DRAG_PX = 4;       // a press that moves further than this drags the window
const TIP_DELAY = 450;          // ms pointed at before the tooltip shows, as core/tooltip.js
const TIP_QUICK = 350;          // ms after one hid during which the next shows at once
const TIP_LINES = 8;            // an error's detail can be long
const MAX_PARTS = 6;            // more emulators than this share one ring
const RUNNING = ['preparing', 'running', 'stopping'];

export const running = (task) => RUNNING.includes(task?.status);

const RESULTS = { failed: 'failed', done: 'done' };     // stopped by hand: nothing to tell
/** 'failed' | 'done' for a task that ended by itself, else null. */
export const result = (task) => RESULTS[task?.status] ?? null;

// one end of one task; a task that never started has no `started`, so noteSeen() also forgets
// an end once the device runs something else
const endKey = (task) => [task.status, task.started, task.finished, task.error?.key].join('|');

/** Which ends the user has seen: {device id: the end's key}.  `looking`: the panel is open,
 *  so every end there is now counts as seen.  Returns `seen` itself when nothing changes. */
export function noteSeen(seen, devices, looking = false) {
  const next = {};
  for (const d of devices) {
    if (!result(d.task)) continue;
    const key = endKey(d.task);
    if (looking || seen[d.id] === key) next[d.id] = key;
  }
  const ids = Object.keys(next);
  return ids.length === Object.keys(seen).length && ids.every((id) => seen[id] === next[id]) ? seen : next;
}

/** How far a task is, 0 to 1; null when it runs until AP is out (times 0). */
export function fraction(task) {
  return task?.times > 0 ? Math.min(1, (task.runs ?? 0) / task.times) : null;
}

const total = (tasks) => ({
  runs: tasks.reduce((n, x) => n + (x.runs ?? 0), 0),
  // one task without an end: the total has none either
  times: tasks.every((x) => x.times > 0) ? tasks.reduce((n, x) => n + x.times, 0) : 0,
});

/** What the ball shows.
 *  kind: 'lost' | 'loading' | 'running' | 'failed' | 'done' | 'idle'
 *  runs, times: the count (times 0: no end known), over all running emulators, or over those that ended
 *  n: how many emulators that is
 *  parts: the ring, one fraction for each running emulator (null: no end known)
 *  failed: while others still run, the names of the emulators whose task failed */
export function ballFace(devices, { lost = false, seen = {} } = {}) {
  const face = { kind: 'idle', runs: 0, times: 0, n: 0, parts: [], failed: [] };
  if (lost) return { ...face, kind: 'lost' };
  if (!devices) return { ...face, kind: 'loading' };
  const news = devices.filter((d) => result(d.task) && seen[d.id] !== endKey(d.task));
  const failed = news.filter((d) => d.task.status === 'failed');
  const active = devices.map((d) => d.task).filter(running);
  if (active.length) {
    const sum = total(active);
    const parts = active.length > MAX_PARTS ? [fraction(sum)] : active.map(fraction);
    return { kind: 'running', ...sum, n: active.length, parts, failed: failed.map((d) => d.name) };
  }
  const shown = (failed.length ? failed : news).map((d) => d.task);
  if (!shown.length) return face;
  return { ...face, kind: failed.length ? 'failed' : 'done', ...total(shown), n: shown.length };
}

/** The panel's rows: the emulators with a task or a connection, the running first, then the failed. */
export function ballRows(devices) {
  const rank = (d) => (running(d.task) ? 0 : d.task?.status === 'failed' ? 1 : d.task ? 2 : 3);
  return (devices ?? []).filter((d) => d.task || d.status === 'connected' || d.status === 'connecting')
    .sort((a, b) => rank(a) - rank(b));
}

/** A row's status text as a message key (ui/i18n), as the 出击 page words it (pages/run.js). */
export function statusKey(device) {
  const { task } = device;
  if (!task) return 'device.status.' + device.status;
  if (task.status === 'preparing') return 'task.preparing.' + (task.step || 'support');
  if (running(task)) return task.screen ? 'screen.' + task.screen : task.status === 'stopping' ? 'run.stopping' : 'task.preparing.start';
  return task.error?.key ?? (task.status === 'failed' ? 'task.error.internal' : 'task.ended.' + (task.ended ?? 'done'));
}

/** The dash pattern (of a circle 100 long) for part `i` of `n` in the ring, filled to `part`
 *  (null: no end known, drawn as short dashes over its whole length). */
export function ringDash(part, i, n) {
  const gap = n > 1 ? 4 : 0;
  const length = 100 / n - gap;
  const offset = -(i * 100 / n + gap / 2);
  if (part !== null) return { dash: `${+(length * part).toFixed(2)} 100`, offset };
  const count = Math.round(length / 5);
  const step = length / count;
  const dashes = Array.from({ length: count }, (_, k) => `${+(step * 0.4).toFixed(3)} ${+(k < count - 1 ? step * 0.6 : 100).toFixed(3)}`);
  return { dash: dashes.join(' '), offset };
}

/** What a ball tucked into the screen's edge shows in the little of it that is seen (witchalice_app/ball.py).
 *  arc: how much of its arc is filled, 0 to 1, all emulators together; null: no end known; undefined: no arc
 *  mark: 'failed' | 'done' | 'lost' | 'idle', or null: the arc says it all */
export function sliver(face) {
  if (face.kind === 'running') return { arc: fraction(face), mark: face.failed.length ? 'failed' : null };
  if (face.kind === 'failed' || face.kind === 'done') return { arc: 1, mark: face.kind };
  return face.kind === 'lost' ? { arc: 0, mark: 'lost' } : { mark: 'idle' };
}

/** The corner the ball will have in the panel, for a 56px ball at (x, y): towards the nearer
 *  sides of the screen, as witchalice_app/ball.py corner_for() decides.  Only until its answer. */
export function cornerAt(x, y, screen) {
  return {
    side: x + 28 > (screen.availLeft ?? 0) + screen.availWidth / 2 ? 'right' : 'left',
    edge: y + 28 > (screen.availTop ?? 0) + screen.availHeight / 2 ? 'bottom' : 'top',
  };
}

/** A press on the ball.  move() is true once, when the press becomes a drag; after that
 *  Windows has the mouse and no pointerup comes, so the press ends there. */
export function createPress() {
  let from = null;
  let dragged = false;
  return {
    down(x, y) { from = { x, y }; dragged = false; },
    move(x, y, held = true) {
      if (!from) return false;
      if (!held) { from = null; return false; }      // let go where the page couldn't see it
      if (Math.hypot(x - from.x, y - from.y) <= DRAG_PX) return false;
      from = null;
      dragged = true;
      return true;
    },
    end() { from = null; },
    held: () => from !== null,
    /** Whether a click event counts: not the one that ends a drag, always the keyboard's. */
    click(byKeyboard = false) {
      const counts = byKeyboard || !dragged;
      dragged = false;
      return counts;
    },
  };
}

/** When the tooltip shows.  `show(el)` once `el` has been pointed at for a moment, `hide()` when it
 *  no longer is, or is pressed: then it stays away until something is pointed at anew. */
export function createTip(show, hide) {
  let target = null;
  let timer = 0;
  let shown = false;
  let hiddenAt = -Infinity;
  const off = () => {
    clearTimeout(timer);
    if (shown) { shown = false; hiddenAt = Date.now(); hide(); }
  };
  return {
    target: () => target,
    /** `el` is pointed at now; null: nothing that has one. */
    over(el) {
      if (el === target) return;
      off();
      target = el;
      if (el) timer = setTimeout(() => { shown = true; show(el); }, Date.now() - hiddenAt < TIP_QUICK ? 0 : TIP_DELAY);
    },
    press() { off(); hiddenAt = -Infinity; },
    /** What it says or how it looks is another now. */
    changed() { if (shown) show(target); },
  };
}

// What stays on one line: a Chinese character or a word, with the marks that open it, those that
// close it, and the space after it.
const PIECE = /[（【《「『“‘([{]*(?:[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]|[^\s\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]+)[，。、；：！？）】》」』”’…·,.;:!?)\]}%]*\s*/gu;

/** A tooltip's text in lines no wider than `most`, as `measure(text, head)` counts: [{text, head}].
 *  `head`: the first of several paragraphs is a heading.  Too many lines end in an ellipsis. */
export function tipLines(text, most, measure) {
  const parts = text.split('\n').map((s) => s.trim()).filter(Boolean);
  const lines = [];
  for (const [k, part] of parts.entries()) {
    const head = k === 0 && parts.length > 1;
    const fits = (s) => measure(s.trimEnd(), head) <= most;
    let line = '';
    const end = () => { lines.push({ text: line.trimEnd(), head }); line = ''; };
    for (const piece of part.match(PIECE)) {
      if (fits(line + piece)) { line += piece; continue; }
      if (line) end();
      if (fits(piece)) { line = piece; continue; }
      for (const char of piece) {               // a word wider than the tooltip: broken anywhere
        if (line && !fits(line + char)) end();
        line += char;
      }
    }
    if (line) end();
  }
  if (lines.length <= TIP_LINES) return lines;
  const last = lines[TIP_LINES - 1];
  let kept = [...last.text];
  while (kept.length && measure(kept.join('') + '…', last.head) > most) kept = kept.slice(0, -1);
  return [...lines.slice(0, TIP_LINES - 1), { ...last, text: kept.join('').trimEnd() + '…' }];
}
