// The frame around every page: the wallpaper under one veil, a sidebar (the
// pages, the devices, the look), the error banners, and the page (witch.css for
// the veil, frame.css for the sidebar).
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { autoText, canCancel } from '../core/acquisition.js';

import { link, notice, run, store, t, toasts } from '../core/app.js';
import { chooseDevice, currentDevice, deviceState } from '../core/current.js';
import { route } from '../core/router.js';
import { AgentPage } from '../pages/agent.js';
import { DevicesPage } from '../pages/devices.js';
import { LibraryPage } from '../pages/library.js';
import { BondPage } from '../pages/bond.js';
import { ProfilePage } from '../pages/profile.js';
import { RunPage } from '../pages/run.js';
import { ShopPage } from '../pages/shop.js';
import { SmartPage } from '../pages/smart.js';
import { WorkflowPage } from '../pages/workflow.js';
import { SettingsPage } from '../pages/settings.js';
import { Home, Care, Records, About, NavRail, EraTop } from '../pages/era.js';
import { TeamsPage } from '../pages/teams.js';

import { Icon } from './icons.js';
import { TitleStrip, WindowControls, dragHandler, useFrameless, useMaximized } from './titlebar.js';
import { AtlasUpdate, NOT_DOWNLOADED } from './atlas.js';
import { EndPopup } from './endpopup.js';
import { reloadTables, uiUrl } from '../core/resources.js';
import { effect } from '../vendor/signals-core.js';

// The pictures' folder changed, or servants were added: load the servant tables again.
let lastPath;
effect(() => {
  const r = store.state.value?.resources;
  const path = r ? `${r.path}|${r.servants}` : undefined;
  if (lastPath !== undefined && path !== lastPath) reloadTables();
  lastPath = path;
});

const VIEWS = { home:Home,care:Care,flow:WorkflowPage,smart:SmartPage,shop:ShopPage,records:Records,run: RunPage, teams: TeamsPage, bond: BondPage, profile: ProfilePage, devices: DevicesPage, library: LibraryPage, agent: AgentPage, settings: SettingsPage, update: About };
function ShutdownBanner() {
  const down = store.state.value?.shutdown;
  if (!down) return null;
  if (down.error) {
    return html`<div class="banner warn" role="status"><span>${t(down.error === 'unsupported' ? 'shutdown.unsupported' : 'shutdown.failed')}
      ${down.error !== 'unsupported' ? html` <small>${down.error}</small>` : null}</span>
      <button class="icon-btn" title=${t('common.dismiss')} onClick=${() => run(call('shutdown.cancel'))}><${Icon} name="close" /></button></div>`;
  }
  const left = Math.max(0, Math.round(down.at - Date.now() / 1000));
  return html`<div class="banner warn" role="alert"><span>${t('shutdown.soon', { s: left })}</span>
    <button class="btn small" onClick=${() => run(call('shutdown.cancel'))}>${t('shutdown.cancel')}</button></div>`;
}

// 启动时自动连接: while it runs, and the devices it couldn't connect (dismissable).
function AutoConnectBanner() {
  const info = store.state.value?.autoConnect;
  const [hidden, setHidden] = useState(null);
  if (!info || info.status === 'done' || hidden === info) return null;
  if (info.status === 'running') return html`<div class="banner" role="status">${t('autoConnect.running')}</div>`;
  return html`
    <div class="banner warn" role="status">
      <span>${t('autoConnect.failed', { names: info.missing.join('、') })}</span>
      <button class="icon-btn" title=${t('common.dismiss')} onClick=${() => setHidden(info)}><${Icon} name="close" /></button>
    </div>`;
}

// 自动获取用户数据: over every page while it runs, with its step and 取消, and how it ended (a success for 8 s, a
// failure until it is dismissed).  用户数据 says the end under its own bar, so it isn't said twice there.
const TOLD = 8000;
function AutoAcquireBanner() {
  const a = store.state.value?.acquisition ?? null;
  const accounts = store.state.value?.accounts;
  const [hidden, setHidden] = useState(null);
  const said = autoText(a, t, accounts?.activeId, accounts?.accounts, route.value);
  const passing = said && (said.kind === 'ok' || said.kind === 'same');
  useEffect(() => {
    if (!passing) return undefined;
    const timer = setTimeout(() => setHidden(a.at), Math.max(0, TOLD - (Date.now() - Date.parse(a.at))));
    return () => clearTimeout(timer);
  }, [passing, a?.at]);
  const live = said?.kind === 'running';
  if (!said || hidden === a.at) return null;
  return html`
    <div class=${'banner' + (live ? ' is-live' : said.kind === 'error' ? ' warn' : '')} role="status">
      ${live && html`<i class="banner-dot" aria-hidden="true"></i>`}
      <span>${said.text}${said.step && html`<small>${said.step}</small>`}</span>
      ${live
        ? canCancel(a) && html`<button class="btn small" onClick=${() => run(call('sniff.acquireCancel', {}))}>${t('profile.acquire.cancel')}</button>`
        : html`<button class="icon-btn" title=${t('common.dismiss')} onClick=${() => setHidden(a.at)}><${Icon} name="close" /></button>`}
    </div>`;
}

// 启动 FGO on its way to 主页 (witchalice_app/entry.py), per device, with 取消; and when the user has to go on, until it is
// dismissed.
function EnterBanner() {
  const [hidden, setHidden] = useState(null);
  return (store.state.value?.devices ?? []).filter((d) => d.entering && d.entering.at !== hidden).map((d) => {
    const live = d.entering.status === 'running';
    return html`
      <div key=${d.id} class=${'banner' + (live ? ' is-live' : ' warn')} role="status">
        ${live && html`<i class="banner-dot" aria-hidden="true"></i>`}
        <span>${t(live ? 'entering.running' : 'entering.stuck', { name: d.name })}</span>
        ${live
          ? html`<button class="btn small" onClick=${() => run(call('device.stopEntering', { id: d.id }))}>${t('profile.acquire.cancel')}</button>`
          : html`<button class="icon-btn" title=${t('common.dismiss')} onClick=${() => setHidden(d.entering.at)}><${Icon} name="close" /></button>`}
      </div>`;
  });
}

// The banners are a popover, raised to the top of the browser's top layer whenever what they
// show changes and when a dialog opens (components/modal.js sends wa:dialog): an open
// <dialog> sits over any z-index, so a failure from inside one (自定义礼装's, say) was
// hidden under it.  As core/tooltip.js does for its bubble.
function raise(el) {
  if (!el || typeof el.showPopover !== 'function') return;     // no popovers: z-index only, as before
  if (el.matches(':popover-open')) el.hidePopover();
  if (el.childElementCount > 0) el.showPopover();
}

function Banners() {
  const problem = notice.value;
  const ref = useRef(null);
  const last = useRef('');
  // Raised again only when what they show changed.  Watched in the page: a banner that reads the state itself
  // renders without this component, and stayed hidden.
  useEffect(() => {
    const check = () => {
      const now = ref.current?.textContent ?? '';
      if (now !== last.current) { last.current = now; raise(ref.current); }
    };
    const watch = new MutationObserver(check);
    watch.observe(ref.current, { childList: true, subtree: true, characterData: true });
    check();
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    const again = () => raise(ref.current);
    window.addEventListener('wa:dialog', again);
    return () => window.removeEventListener('wa:dialog', again);
  }, []);
  return html`
    <div class="banners" ref=${ref} popover="manual">
      <${ShutdownBanner} />
      <${AutoConnectBanner} />
      <${AutoAcquireBanner} />
      <${EnterBanner} />
      ${store.status.value === 'error' && html`<div class="banner warn" role="status">${t('app.loadFailed')}</div>`}
      ${problem && html`
        <div class=${'banner' + (problem.info ? '' : ' error')} role=${problem.info ? 'status' : 'alert'}>
          <span>${t(problem.key)}${problem.detail ? html` <small>${problem.detail}</small>` : null}</span>
          ${problem.key === NOT_DOWNLOADED && html`<${AtlasUpdate} server=${problem.server ?? 'CH'} primary=${true} />`}
          <button class="icon-btn" title=${t('common.dismiss')} onClick=${() => { notice.value = null; }}>
            <${Icon} name="close" />
          </button>
        </div>`}
    </div>`;
}

// Short confirmations (core/app.js toast), raised over an open dialog as the banners are.
function Toasts() {
  const list = toasts.value;
  const ref = useRef(null);
  const last = useRef('');
  useEffect(() => {
    const now = list.map((x) => x.id).join(',');
    if (now !== last.current) { last.current = now; raise(ref.current); }
  });
  return html`
    <div class="toasts" ref=${ref} popover="manual" role="status" aria-live="polite">
      ${list.map((x) => html`<div class="toast is-ok" key=${x.id}>${x.text}</div>`)}
    </div>`;
}

// witch.css lays each page's veil by the workspace's view
const VIEW_NAMES = { run: 'lineup', teams: 'operate' };

export function Shell() {
  const page = route.value;
  const View = VIEWS[page];
  // the window without Windows' title bar (titlebar.js): the strip, the logo and the edges move it
  const api = useFrameless();
  const [maximized, setMaximized] = useMaximized(api);
  const drag = useMemo(() => (api ? dragHandler(api, setMaximized) : null), [api]);
  return html`
    <div class=${'app era' + (api ? ' is-frameless' : '')}>
      ${api && html`<${TitleStrip} api=${api} onToggle=${setMaximized} />`}
      <${NavRail} page=${page} drag=${drag} />
      <main class="workspace" data-view=${VIEW_NAMES[page] ?? page}>
        <${EraTop} page=${page} />
        <${Banners} />
        <${Toasts} />
        ${store.state.value === null
          ? html`<p class="loading">${t('app.loading')}</p>`
          : html`<${View} key=${page} />`}
      </main>
      ${api && html`<${WindowControls} api=${api} maximized=${maximized} onToggle=${setMaximized} />`}
      <${EndPopup} />
    </div>`;
}
