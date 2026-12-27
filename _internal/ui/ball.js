// The floating ball (设置 → 悬浮球): a small window of its own over the emulator, which shows
// how far the task is and opens into a panel with 停止.  The window is Python's
// (witchalice_app); what the ball shows for the devices is core/ball.js.
//
// It has its own store, texts and event stream: core/app.js's start() also plays the chime at a
// task's end and takes the AI tools' jobs, which the main window does already.
import '@preact/signals';        // lets components re-render when a signal they read changes
import { render } from 'preact';
import { computed, effect, signal } from '@preact/signals-core';
import { html } from './core/html.js';
import { call, listen, loadState } from './core/api.js';
import { createI18n, pickLanguage } from './core/i18n.js';
import { createStore } from './core/store.js';
import { ballFace, ballRows, cornerAt, createPress, createTip, fraction, noteSeen, result, ringDash, running, sliver, statusKey, tipLines } from './core/ball.js';
import { farmsOver } from './core/alert.js';

const RETRY_MS = 2000;
const ASKED_MS = 8000;           // 停止 can be pressed again if the task has not answered by then
const IGNORED = ['agentJob', 'frame'];      // the main window's

const store = createStore(loadState);
const i18n = createI18n(async (lang) => {
  const res = await fetch(`/ui/i18n/${lang}.json`);
  if (!res.ok) throw new Error(`no messages for ${lang}`);
  return res.json();
});
const { t } = i18n;

const link = signal('connecting');
const open = signal(false);                                     // the panel is shown
const place = signal({ side: 'left', edge: 'top' });            // the window's corner the ball is in
const tucked = signal(null);                                    // the screen's edge it is tucked into: 'left' | 'right'
const pressed = signal(false);
const seen = signal({});                                        // core/ball.js noteSeen()
const problem = signal(null);                                   // the last failed action: {key, detail}
const asked = signal([]);                                       // devices told to stop, until they say so

const lost = computed(() => link.value === 'reconnecting' || store.status.value === 'error');
const devices = computed(() => store.state.value?.devices ?? null);
const face = computed(() => ballFace(devices.value, { lost: lost.value, seen: seen.value }));

// ------------------------------------------------------------------ the window

// window.pywebview.api once its methods are there, null until then and always in a browser
// (components/titlebar.js windowApi() tells why an `api` alone is not enough).
function windowApi() {
  const api = window.pywebview?.api;
  return typeof api?.expand === 'function' ? api : null;
}

let wanted = false;         // the panel, as last asked
let grown = false;          // the window, as last answered
let moving = false;

/** Open or close the panel.  It is drawn before the window grows and until it has shrunk: a
 *  small window shows only the ball's corner of it, so neither change shows an empty pane.
 *  The window's calls go one at a time (Python runs each on its own thread), so quick clicks
 *  can't leave a small window with a panel in it. */
async function setOpen(on) {
  const api = windowApi();
  if (window.pywebview && !api) return;         // its methods are still on their way
  wanted = on;
  if (moving) return;
  moving = true;
  while (grown !== wanted) {
    const to = wanted;
    if (to) {
      problem.value = null;
      if (api) place.value = cornerAt(window.screenX, window.screenY, window.screen);
      open.value = true;
    }
    try {
      const at = await api?.expand(to);
      if (to && at?.side) place.value = { side: at.side, edge: at.edge };
      grown = to;
    } catch (err) {
      console.error('floating ball: expand', to, err);
      wanted = false;                           // it did not grow: stay a ball
      grown = false;
    }
    if (!grown && !wanted) open.value = false;
  }
  moving = false;
}

// At the screen's edge Python moves the window out of it, but for a sliver, and back (witchalice_app/ball.py _tell)
window.chrome?.webview?.addEventListener('message', ({ data }) => {
  if (!data || !('tucked' in data)) return;
  tucked.value = data.tucked;
  if (!tucked.value) return;
  dragging = false;             // it was let go, and may have slid away from under the mouse: no move tells of it
  tip.over(null);
});

async function openMain() {
  const api = windowApi();
  if (!api) window.open('/', 'witchgo');
  else if (!await act(api.open_main())) return;
  setOpen(false);
}

let edged = null;           // the theme Python drew the window's edge in, as last told

/** Python draws the edge of the ball and the panel (witchalice_app/ball.py), in the page's theme. */
function drawEdge() {
  const { theme } = document.documentElement.dataset;
  const api = windowApi();
  if (!api || theme === edged) return;
  edged = theme;
  api.theme(theme).catch((err) => { edged = null; console.error('floating ball: theme', theme, err); });
}
window.addEventListener('pywebviewready', () => {           // before that there is nobody to tell
  drawEdge();
  ownTips.value = windowApi() !== null;
});

const act = (promise) => promise.then(() => { problem.value = null; return true; }, (err) => {
  problem.value = { key: err.key ?? 'error.internal', detail: err.detail ?? String(err) };
  return false;
});

async function stop(id) {
  asked.value = [...asked.value, id];
  const forget = () => { asked.value = asked.value.filter((x) => x !== id); };
  if (await act(call('task.stop', { id }))) setTimeout(forget, ASKED_MS);
  else forget();
}

// ------------------------------------------------------------------ the tooltip

// What is in `data-tip` shows in a window of its own beside what is pointed at, in the ball's look
// (witchalice_app/ball.py Tip): the ball's own ends at the ball.  The page draws the text, so it is in the
// app's font and as sharp as the rest; Python lays it on the pane.  Without that window (in a browser, or
// it can't be made) it is a `title`, the browser's tooltip.
const TIP = { size: 12, line: 18, wide: 260, x: 10, y: 6, gap: 4 };        // CSS px, as kit.css .tip
const ownTips = signal(windowApi() !== null);       // and once `pywebviewready` says so
const tipped = (text) => ({ [ownTips.value ? 'data-tip' : 'title']: text || null });

const tip = createTip(showTip, () => windowApi()?.tip(++turn, null).catch(noTips));
const ink = document.createElement('canvas');
let turn = Date.now();      // Python runs each call on a thread of its own, and goes by the newest
let told = '';              // the text it shows

function noTips(err) {
  console.error('floating ball: tooltip', err);
  ownTips.value = false;
}

async function showTip(el) {
  const mine = ++turn;
  told = el.dataset.tip;
  try {
    const drawn = await drawTip(told);
    if (mine !== turn) return;
    const { left, top, bottom } = el.getBoundingClientRect();
    const at = open.value ? [left - TIP.x, top, bottom] : null;         // its text begins where the element's does
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (await windowApi().tip(mine, { ...drawn, at, still }) === false) ownTips.value = false;
  } catch (err) { noTips(err); }
}

/** `text` as Python takes it (ball.py tip_picture): how solid it is at each pixel of the pane. */
async function drawTip(text) {
  const scale = devicePixelRatio;
  const px = (n) => Math.round(n * scale);
  const style = getComputedStyle(document.querySelector('.ball-app'));
  const colour = style.getPropertyValue('--fg').trim();
  const font = (head) => `${head ? 600 : 400} ${TIP.size * scale}px ${style.fontFamily}`;
  // drawn before the font is there it would be in another one (an idle ball has no text that asks for it)
  await document.fonts.load(font(false), text).catch(() => {});
  const pen = ink.getContext('2d', { willReadFrequently: true });
  const measure = (s, head) => { pen.font = font(head); return pen.measureText(s).width; };
  const lines = tipLines(text, TIP.wide * scale, measure);
  const [x, line, gap] = [px(TIP.x), px(TIP.line), px(TIP.gap)];
  const heads = lines.filter((l) => l.head).length;
  const width = Math.ceil(Math.max(...lines.map((l) => measure(l.text, l.head)))) + 2 * x;
  const height = 2 * px(TIP.y) + lines.length * line + (heads ? 2 * gap : 0);
  [ink.width, ink.height] = [width, height];        // clears it, too
  pen.fillStyle = colour;
  lines.forEach((l, k) => {
    pen.font = font(l.head);
    pen.globalAlpha = l.head || !heads ? 1 : .8;
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = pen.measureText(l.text);
    const top = px(TIP.y) + k * line + (l.head || !heads ? 0 : 2 * gap);
    pen.fillText(l.text, x, Math.round(top + (line + up - down) / 2));      // on a whole pixel: sharp
  });
  if (heads) {
    pen.globalAlpha = .12;
    pen.fillRect(x, px(TIP.y) + heads * line + gap, width - 2 * x, Math.max(1, Math.floor(scale)));
  }
  const { data } = pen.getImageData(0, 0, width, height);
  let mask = '';
  for (let i = 3; i < data.length; i += 4) mask += String.fromCharCode(data[i]);
  return { width, height, scale, ink: colour, theme: document.documentElement.dataset.theme, mask: btoa(mask) };
}

/** Whether `el`'s tooltip says more than can be read there already. */
const tells = (el) => el.dataset.tip !== el.textContent || el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight;

// while Windows moves the window what the mouse does here means nothing
document.addEventListener('pointerover', (e) => {
  if (dragging || e.pointerType === 'touch') return;
  const el = e.target.closest('[data-tip]');
  tip.over(el && tells(el) ? el : null);
});
document.addEventListener('pointerout', (e) => { if (!dragging && !e.relatedTarget) tip.over(null); });
document.addEventListener('scroll', () => tip.over(null), true);
for (const kind of ['pointerdown', 'keydown', 'contextmenu', 'blur']) window.addEventListener(kind, tip.press, true);
new MutationObserver(() => {
  const el = tip.target();
  if (el && !(el.isConnected && el.dataset.tip)) tip.over(null);
  else if (el && el.dataset.tip !== told) tip.changed();
}).observe(document.getElementById('ball'), { subtree: true, childList: true, attributeFilter: ['data-tip'] });

// ------------------------------------------------------------------ the press

const press = createPress();
let dragging = false;       // Windows is moving the window: a blur then is not a click elsewhere

function letGo() {
  press.end();
  pressed.value = false;
}

const onDown = (e) => {
  if (e.button !== 0) return;
  dragging = false;
  press.down(e.screenX, e.screenY);         // on the screen: the window may be sliding under a still mouse
  pressed.value = true;
};

const onClick = (e) => {
  letGo();
  dragging = false;
  if (press.click(e.detail === 0)) setOpen(!wanted);
};

// On the window, not the ball: a quick press is out of the ball, and of the small window, by
// its first move.  (No pointer capture: with no pointerup to end it, the ball would take the
// next click too.)
window.addEventListener('pointermove', (e) => {
  if (dragging && !e.buttons) {
    dragging = false;                                         // the window was let go
    if (open.value && !document.hasFocus()) window.focus();   // so a click elsewhere closes the panel again
  }
  if (press.move(e.screenX, e.screenY, (e.buttons & 1) === 1)) {
    const api = windowApi();
    if (api) {
      dragging = true;
      api.drag().catch((err) => { dragging = false; console.error('floating ball: drag', err); });
    }
  }
  if (!press.held()) pressed.value = false;
});
window.addEventListener('pointerup', letGo);
window.addEventListener('pointercancel', letGo);
window.addEventListener('blur', () => {
  letGo();
  if (!dragging && wanted) setOpen(false);
});
// a right click, on the ball or its panel: Windows' menu (witchalice_app/tray.py)
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  windowApi()?.menu().catch((err) => console.error('floating ball: menu', err));
});
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !wanted) return;
  setOpen(false);
  document.querySelector('.ball')?.focus();
});

// ------------------------------------------------------------------ what it shows

const countText = (runs, times) => (times ? `${runs}/${times}` : t('ball.runs', { n: runs }));

function sayFace(f) {
  if (f.kind === 'lost') return t('link.reconnecting');
  if (f.kind === 'loading') return t('device.status.connecting');
  if (f.kind === 'idle') return t('ball.idle');
  const count = countText(f.runs, f.times);
  if (f.kind === 'running' && f.n > 1) return t('ball.runningN', { n: f.n, count });
  return `${t('task.status.' + f.kind)} · ${count}`;
}

// a failure on another emulator while the rest go on: `×2!` on the ball, said in full
const sayFailed = (f) => (f.failed.length ? `${t('task.status.failed')} ${f.failed.join(', ')}` : '');

const MARKS = {
  failed: html`<path d="M12 5v8.500M12 18.500v.010" />`,
  done: html`<path d="M5.500 12.500l4.500 4.500 8.500-9.500" />`,
  lost: html`<path d="M9.500 7l1.800-1.800a4.200 4.200 0 0 1 6 6L15.500 13M14.500 17l-1.800 1.800a4.200 4.200 0 0 1-6-6L8.500 11M4.500 4.500l15 15" />`,
};

// One part of the ring for each running emulator.
function Ring({ parts }) {
  const shown = parts.length ? parts : [1];
  return html`
    <svg class="ball-ring" viewBox="0 0 56 56" aria-hidden="true"><g>
      ${shown.map((part, i) => {
        const rail = ringDash(1, i, shown.length);
        const { dash, offset } = ringDash(part, i, shown.length);
        return html`
          ${part !== null && html`<circle class="is-rail" cx="28" cy="28" r="23.750" pathLength="100" stroke-dasharray=${rail.dash} stroke-dashoffset=${rail.offset} />`}
          ${part !== 0 && html`<circle key=${i} class=${'is-part' + (part === null ? ' is-endless' : '')} cx="28" cy="28" r="23.750" pathLength="100"
            stroke-dasharray=${dash} stroke-dashoffset=${offset} />`}`;
      })}
    </g></svg>`;
}

function Face({ f }) {
  if (f.kind === 'idle' || f.kind === 'loading') return html`<span class="ball-moon"></span>`;
  if (f.kind === 'running') {
    return html`
      <${Ring} parts=${f.parts} />
      <span class=${'ball-count k-num' + (f.runs > 999 ? ' is-4' : f.runs > 99 ? ' is-3' : '')} aria-hidden="true">
        ${f.n > 1 && html`<i>×${f.n}</i>`}
        <b>${f.runs}</b>
        ${f.times > 0 && html`<small>/${f.times}</small>`}
      </span>
      ${f.failed.length > 0 && html`<span class="ball-bad" aria-hidden="true">!</span>`}`;
  }
  return html`
    <${Ring} parts=${[]} />
    <span class="ball-count k-num" aria-hidden="true">
      <svg class="ball-mark" viewBox="0 0 24 24">${MARKS[f.kind]}</svg>
      ${f.kind !== 'lost' && html`<small>${f.times && `${f.runs}/${f.times}`.length <= 5 ? `${f.runs}/${f.times}` : f.runs}</small>`}
    </span>`;
}

// The part of the ring that is seen at the screen's edge, drawn as a gauge that fills from the foot up.
const ARC = 'M14.040 47.210A23.750 23.750 0 0 1 14.040 8.790';

function Sliver({ f, side }) {
  const { arc, mark } = sliver(f);
  return html`
    <span class=${'ball-sliver at-' + side} aria-hidden="true">
      ${arc !== undefined && html`
        <svg class="ball-ring" viewBox="0 0 56 56">
          ${arc !== null && html`<path class="is-rail" d=${ARC} />`}
          ${arc !== 0 && html`<path class=${'is-part' + (arc === null ? ' is-endless' : '')} d=${ARC} pathLength="30"
            stroke-dasharray=${arc === null ? '2 3.600' : `${+(30 * arc).toFixed(2)} 100`} />`}
        </svg>`}
      ${mark && html`<i class=${mark === 'failed' ? 'is-bad' : ''}>${mark === 'idle' ? html`<span class="ball-moon"></span>`
        : html`<svg class="ball-mark" viewBox="0 0 24 24">${MARKS[mark]}</svg>`}</i>`}
    </span>`;
}

function Ball() {
  const f = face.value;
  const side = open.value ? null : tucked.value;
  const say = [sayFace(f), sayFailed(f)].filter(Boolean);
  return html`
    <button type="button" class=${`ball is-${f.kind}` + (side ? ' is-tucked' : '') + (pressed.value ? ' is-pressed' : '')} ...${tipped(open.value ? null : say.join('\n'))}
            aria-label=${t('ball.label', { what: say.join(' · ') })} aria-expanded=${String(open.value)}
            onPointerDown=${onDown} onDragStart=${(e) => e.preventDefault()} onClick=${onClick}>
      <${Face} f=${f} />
      ${side && html`<${Sliver} f=${f} side=${side} />`}
    </button>`;
}

function Row({ device, only }) {
  const { task } = device;
  const active = running(task);
  const stopping = task?.status === 'stopping' || asked.value.includes(device.id);
  const part = fraction(task);
  const status = t(statusKey(device));
  return html`
    <li class=${'ball-row' + (only ? ' is-only' : '')}>
      <div class="ball-line">
        <b ...${tipped([device.name, task?.teamName].filter(Boolean).join('\n'))}>${device.name}</b>
        ${task && (task.times > 0 ? html`<span class="k-num">${task.runs ?? 0}<i>/${task.times}</i></span>`
          : html`<span class="k-num is-text">${countText(task.runs ?? 0, 0)}</span>`)}
      </div>
      ${only && active && task.teamName && html`<small ...${tipped(task.teamName)}>${task.teamName}</small>`}
      <small class=${result(task) === 'failed' ? 'is-bad' : ''} ...${tipped(task?.error?.detail ? `${status}\n${task.error.detail}` : status)}>${status}</small>
      ${active && part !== null && html`<span class="k-track" role="progressbar" aria-label=${device.name} aria-valuemin="0"
        aria-valuemax=${task.times} aria-valuenow=${task.runs ?? 0}><i style=${`width: ${part * 100}%`}></i></span>`}
      ${active && html`<button type="button" class="k-btn small ball-stop" disabled=${stopping}
        aria-label=${stopping ? null : t('ball.stopNamed', { name: device.name })} onClick=${() => stop(device.id)}>${t(stopping ? 'run.stopping' : 'run.stop')}</button>`}
    </li>`;
}

function Panel() {
  // as it is now, not as the ball showed it: opening the panel clears a finished task's mark
  const f = ballFace(devices.value, { lost: lost.value });
  const rows = f.kind === 'lost' ? [] : ballRows(devices.value);
  const wrong = problem.value;
  // one emulator: its row has the count
  const said = rows.length === 1 && ['running', 'failed', 'done'].includes(f.kind) ? t('task.status.' + f.kind) : sayFace(f);
  return html`
    <section class="ball-panel" aria-label="FGO: Oort Cloud">
      <header class=${'ball-head' + (f.n > 1 ? ' is-long' : '')}>
        ${f.kind === 'lost' && !wrong ? html`<b>FGO: Oort Cloud</b>` : html`
          <small>FGO: Oort Cloud</small>
          ${wrong ? html`<b class="is-bad" role="alert" ...${tipped(wrong.detail)}>${t(wrong.key)}</b>` : html`<b ...${tipped(said)}>${said}</b>`}`}
      </header>
      ${rows.length ? html`<ul class="ball-rows">${rows.map((d) => html`<${Row} key=${d.id} device=${d} only=${rows.length === 1} />`)}</ul>`
        : html`<p class="ball-rows is-empty">${f.kind === 'lost' ? t('link.reconnecting') : devices.value ? t('ball.none') : ''}</p>`}
      <footer class="ball-foot">
        <button type="button" class="k-btn plain small" onClick=${openMain}>${t('ball.open')}</button>
        <button type="button" class="k-btn plain small is-quiet" disabled=${f.kind === 'lost'}
                onClick=${() => act(call('settings.update', { floatingBall: false }))}>${t('ball.off')}</button>
      </footer>
    </section>`;
}

function App() {
  const { side, edge } = place.value;
  const f = face.value;
  // spoken when it changes: how a task ended, or a dropped link, not every run
  const news = ['lost', 'failed', 'done'].includes(f.kind) ? sayFace(f) : sayFailed(f);
  return html`
    <div class=${`app ball-app at-${side} at-${edge}` + (open.value ? ' is-open' : '')}>
      <${Ball} />
      ${open.value && html`<${Panel} />`}
      <span class="ball-say" role="status">${news}</span>
    </div>`;
}

// ------------------------------------------------------------------ start

const lightQuery = matchMedia('(prefers-color-scheme: light)');
const startTheme = new URLSearchParams(location.search).get('theme') ?? 'system';      // ball.py's, until the settings come
const systemTheme = signal(lightQuery.matches ? 'light' : 'dark');
lightQuery.addEventListener('change', (e) => { systemTheme.value = e.matches ? 'light' : 'dark'; });

let retry = 0;
/** The snapshot, asked again until it comes (nothing is polled once it has). */
function load() {
  clearTimeout(retry);
  store.resync().catch(() => { retry = setTimeout(load, RETRY_MS); });
}

await i18n.use(pickLanguage(null, navigator.languages)).catch(() => {});      // asked again with the settings
listen((event) => {
  if (IGNORED.includes(event?.type)) return;
  store.apply(event)?.catch(() => { clearTimeout(retry); retry = setTimeout(load, RETRY_MS); });
}, (state) => { link.value = state; });
load();
effect(() => {
  const settings = store.state.value?.settings;
  const lang = pickLanguage(settings?.language ?? null, navigator.languages);
  i18n.use(lang).then(() => { document.documentElement.lang = lang; }).catch(() => {});
  const theme = settings ? settings.theme ?? 'system' : startTheme;
  const root = document.documentElement, was = root.dataset.theme;
  root.dataset.theme = theme === 'system' ? systemTheme.value : theme;
  drawEdge();
  if (root.dataset.theme !== was) tip.changed();
});
effect(() => {
  if (devices.value) seen.value = noteSeen(seen.peek(), devices.value, open.value);
});
let known = null;
effect(() => {              // a task has ended: a ball in the screen's edge shows it in full for a while
  const over = farmsOver(known, devices.value ?? []);
  known = devices.value ?? known;
  if (over.length) windowApi()?.come_out().catch((err) => console.error('floating ball: come_out', err));
});
effect(() => {
  const going = asked.value.filter((id) => ['preparing', 'running'].includes(devices.value?.find((d) => d.id === id)?.task?.status));
  if (going.length !== asked.value.length) asked.value = going;
});
render(html`<${App} />`, document.getElementById('ball'));
