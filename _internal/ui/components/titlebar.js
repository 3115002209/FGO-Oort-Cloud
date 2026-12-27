// The window without Windows' title bar (witchalice_app/window.py): when the program's
// window is frameless, a strip over the top of the page, in the wallpaper, moves it
// (double-click maximizes), the window's edges resize it, and 最小化 / 最大化 / 关闭 sit
// at its top right.  In a browser, or a window with its frame, none of it is drawn.
//
// The press itself goes to Windows (api.drag), which moves or resizes the window until
// the mouse is let go.  The buttons and the edges are a popover, raised over any open
// dialog as the error banners are (shell.js), so the window can be closed from under one;
// the strip stays under dialogs, where a dialog's own top edge would otherwise lose clicks.
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { run, store, t } from '../core/app.js';
import { call } from '../core/api.js';
import { route } from '../core/router.js';
import { currentDevice } from '../core/current.js';
import { windowApi } from '../core/window.js';
import { StartGame } from './startgame.js';

const EDGES = ['top', 'bottom', 'left', 'right', 'topleft', 'topright', 'bottomleft', 'bottomright'];
const DOUBLE_MS = 400;

const GLYPHS = {
  minimize: html`<path d="M1 5.5h9" />`,
  maximize: html`<rect x="1.5" y="1.5" width="8" height="8" rx="1" />`,
  restore: html`<rect x="1.5" y="3.5" width="6" height="6" rx="1" /><path d="M3.5 3.5v-1a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-1" />`,
  close: html`<path d="M1.5 1.5l8 8M9.5 1.5l-8 8" />`,
};

function Glyph({ name }) {
  return html`<svg viewBox="0 0 11 11" width="11" height="11" aria-hidden="true">${GLYPHS[name]}</svg>`;
}

function raise(el) {
  if (!el || typeof el.showPopover !== 'function') return;
  if (el.matches(':popover-open')) el.hidePopover();
  el.showPopover();
}

export function useFrameless() {
  const [api, setApi] = useState(null);
  useEffect(() => {
    let live = true;
    windowApi().then((a) => a.frameless()).then((yes) => { if (live && yes) setApi(window.pywebview.api); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return api;
}

// The strip: a press moves the window, a second press soon after maximizes or restores it.
// The sidebar's logo does the same (shell.js passes `drag`).
export function dragHandler(api, onToggle) {
  let last = 0;
  return (e) => {
    if (!api || e.button !== 0 || e.target.closest('button, a, input, select, textarea')) return;
    e.preventDefault();
    const now = Date.now();
    if (now - last < DOUBLE_MS) {
      last = 0;
      api.toggle_maximize().then(onToggle).catch(() => {});
    } else {
      last = now;
      api.drag('caption').catch(() => {});
    }
  };
}

export function TitleStrip({ api, onToggle }) {
  const drag = useRef(null);
  if (!drag.current) drag.current = dragHandler(api, onToggle);
  return html`<div class="title-strip" onMouseDown=${drag.current}></div>`;
}

// 悬浮球 on or off, on 出击 only; the same setting as 设置's.  The dot in the ring: it is on.
function BallToggle() {
  const on = store.state.value?.settings.floatingBall === true;
  const label = t(on ? 'ball.off' : 'ball.on');
  return html`
    <button type="button" class=${'is-ball' + (on ? ' is-on' : '')} title=${label} aria-label=${label}
            onClick=${() => run(call('settings.update', { floatingBall: !on }))}>
      <svg viewBox="0 0 13 13" width="13" height="13" aria-hidden="true">
        <circle cx="6.5" cy="6.5" r="5.5" />${on && html`<circle class="is-dot" cx="6.5" cy="6.5" r="2.5" />`}
      </svg>
    </button>`;
}

export function WindowControls({ api, maximized, onToggle }) {
  const ref = useRef(null);
  useEffect(() => {
    raise(ref.current);
    const again = () => raise(ref.current);
    window.addEventListener('wa:dialog', again);
    return () => window.removeEventListener('wa:dialog', again);
  }, []);
  const edge = (where) => (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    api.drag(where).catch(() => {});
  };
  const toggle = () => api.toggle_maximize().then(onToggle).catch(() => {});
  return html`
    <div class=${'winframe' + (maximized ? ' is-max' : '')} ref=${ref} popover="manual">
      ${!maximized && EDGES.map((where) => html`<div class=${'win-edge is-' + where} onMouseDown=${edge(where)}></div>`)}
      <div class="win-controls">
        ${route.value === 'run' && html`
          <${StartGame} key=${currentDevice.value?.id} d=${currentDevice.value} always=${true} className="is-start">
            <svg viewBox="0 0 13 13" width="13" height="13" aria-hidden="true"><path d="M3.500 2v9l7.500-4.500z" stroke-linejoin="round" /></svg>
          </${StartGame}>
          <${BallToggle} />`}
        <button type="button" title=${t('window.minimize')} aria-label=${t('window.minimize')}
                onClick=${() => api.minimize().catch(() => {})}><${Glyph} name="minimize" /></button>
        <button type="button" title=${t(maximized ? 'window.restore' : 'window.maximize')} aria-label=${t(maximized ? 'window.restore' : 'window.maximize')}
                onClick=${toggle}><${Glyph} name=${maximized ? 'restore' : 'maximize'} /></button>
        <button type="button" class="is-close" title=${t('window.close')} aria-label=${t('window.close')}
                onClick=${() => api.close().catch(() => {})}><${Glyph} name="close" /></button>
      </div>
    </div>`;
}

// whether the window is maximized: asked when it is resized (by Windows' snapping too)
export function useMaximized(api) {
  const [max, setMax] = useState(false);
  useEffect(() => {
    if (!api) return undefined;
    let timer = 0;
    const ask = () => { clearTimeout(timer); timer = setTimeout(() => api.maximized().then(setMax).catch(() => {}), 60); };
    ask();
    window.addEventListener('resize', ask);
    return () => { clearTimeout(timer); window.removeEventListener('resize', ask); };
  }, [api]);
  return [max, setMax];
}
