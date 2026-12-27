// 版本更新 (witchalice_app/update.py): the running version, the newest release on
// GitHub (checked when the page opens, and by 检查更新), downloading its update
// package and installing it, a local update zip chosen or dropped here (本地更新包),
// and the changelog shipped with the program.  Installing closes WitchGO; a script
// replaces WitchGO.exe and _internal and opens it again.
import { useEffect, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { run, t } from '../core/app.js';
import { windowApi } from '../core/window.js';
import { askConfirm } from '../components/modal.js';

const POLL = 800;                       // ms between looks at a running download
const WINDOW_WAIT = 3000;               // ms the program's own window gets to answer

const errText = (e) => (e?.key ? t(e.key) : (e?.message || String(e ?? '')));
const mb = (n) => (n ? `${(n / 1048576).toFixed(1)} MB` : '');

// A release's or the changelog's notes: [{title, items}].
function Notes({ sections }) {
  return (sections ?? []).map((s) => html`
    ${s.title && html`<h3 class="up-h3">${s.title}</h3>`}
    <ul class="up-list">${s.items.map((item) => html`<li>${item}</li>`)}</ul>`);
}

function Status({ checking, result, error }) {
  if (checking) return html`<p class="up-status">${t('update.checking')}</p>`;
  if (error) return html`<p class="up-status is-bad">${errText(error)}</p>`;
  if (!result) return null;
  return html`<p class=${'up-status' + (result.status === 'newer' ? ' is-new' : '')}>
    ${result.status === 'newer' ? t('update.status.newer', { version: result.newer[0].version })
      : result.status === 'latest' ? t('update.status.latest') : t('update.status.none')}</p>`;
}

// The newest release: its notes, then download → install.
function Newer({ release, download, blocked, onDownload, onInstall }) {
  const pkg = release.package;
  const mine = download.version === release.version;
  const busy = mine && download.state === 'downloading';
  const ready = mine && download.state === 'ready';
  const pct = busy && download.total ? Math.min(100, Math.round((download.got / download.total) * 100)) : 0;
  return html`
    <div class="up-release">
      <header class="up-release-head">
        <b>${release.name || release.version}</b>
        ${release.date && html`<small>${t('update.released', { date: release.date })}</small>`}
      </header>
      <${Notes} sections=${release.sections} />
      ${!pkg ? html`<p class="k-note">${t('update.noPackage')}</p>`
        : busy ? html`
          <div class="up-progress"><span class="k-track"><i style=${`width:${pct}%`}></i></span>
            <small>${t('update.downloading', { got: mb(download.got), total: mb(download.total) })}</small></div>`
        : ready ? html`
          <div class="up-actions">
            <button type="button" class="k-btn primary" disabled=${Boolean(blocked)} onClick=${() => onInstall(download.name, release.version)}>
              ${t('update.install')}</button>
            <small>${t('update.downloaded')}</small>
          </div>`
        : html`
          <div class="up-actions">
            <button type="button" class="k-btn primary" onClick=${onDownload}>${t('update.download', { size: mb(pkg.size) })}</button>
          </div>`}
      ${mine && download.state === 'failed' && html`<p class="up-status is-bad">${t('update.downloadFailed')} ${errText(download.error)}</p>`}
    </div>`;
}

function PackageRow({ p, blocked, onInstall }) {
  const meta = [mb(p.size),
    p.error ? null : t('update.checked'),          // a package without a good signature has an error
    !p.error && p.older ? t('update.older') : null].filter(Boolean);
  return html`
    <div class="st-line up-package">
      <span class="k-grow">
        <span class="up-pkg-title"><b>${p.version}</b> <span class="up-pkg-name" title=${p.name}>${p.name}</span></span>
        ${p.error
          ? html`<small class="up-bad">${errText({ key: 'error.update.' + p.error.key, detail: p.error.detail })}</small>`
          : html`<small class="up-pkg-meta">${meta.map((bit, i) => html`${i ? ' · ' : ''}<span class="up-pkg-bit">${bit}</span>`)}</small>`}
      </span>
      ${!p.error && html`
        <button type="button" class="k-btn small" disabled=${Boolean(blocked)} onClick=${() => onInstall(p.name, p.version, p.older)}>
          ${t('update.install')}</button>`}
    </div>`;
}

// Local update zip: pick with a file dialog, or drop onto the box; recognize, then install.
function Local({ packages, picked, picking, blocked, onPick, onInstall }) {
  return html`
    <section class="k-card">
      <header><h2 class="k-grow">${t('update.sec.local')}</h2>
        <button type="button" class="k-btn small" disabled=${picking} onClick=${onPick}>
          ${picking ? t('update.importing') : t('update.pickZip')}</button>
      </header>
      <p class="k-note">${t('update.localHint')}</p>
      <div id="up-drop" class="up-drop"
           onDragEnter=${(e) => { e.preventDefault(); e.currentTarget.classList.add('is-active'); }}
           onDragOver=${(e) => { e.preventDefault(); }}
           onDragLeave=${(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.classList.remove('is-active'); }}
           onDrop=${(e) => { e.preventDefault(); e.currentTarget.classList.remove('is-active'); }}>
        <p>${t('update.dropHint')}</p>
      </div>
      ${picked && html`
        <div class="up-picked">
          <p class=${'up-status ' + (picked.error ? 'is-bad' : 'is-new')}>${picked.error
            ? errText({ key: (picked.error.key || '').startsWith('error.') || (picked.error.key || '').startsWith('update.')
              ? picked.error.key : 'error.update.' + picked.error.key, detail: picked.error.detail })
            : t('update.recognized', { version: picked.version })}</p>
          ${!picked.error && html`<${PackageRow} p=${picked} blocked=${blocked} onInstall=${onInstall} />`}
        </div>`}
      ${packages && !packages.length && !picked && html`<p class="up-status">${t('update.noPackages')}</p>`}
      ${(packages ?? []).filter((p) => !picked || p.name !== picked.name).map((p) => html`
        <${PackageRow} p=${p} blocked=${blocked} onInstall=${onInstall} />`)}
    </section>`;
}

export function UpdatePage() {
  const [info, setInfo] = useState(null);
  const [result, setResult] = useState(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null);
  const [download, setDownload] = useState({ state: 'idle' });
  const [packages, setPackages] = useState(null);
  const [picked, setPicked] = useState(null);
  const [picking, setPicking] = useState(false);
  const [closing, setClosing] = useState(null);

  const loadPackages = () => call('update.packages').then((got) => setPackages(got.packages)).catch((e) => setError(e));
  const check = async () => {
    setChecking(true); setError(null);
    try { setResult(await call('update.check')); } catch (e) { setError(e); }
    setChecking(false);
  };

  const importPath = async (path) => {
    setPicking(true); setError(null);
    try {
      const got = await call('update.importPath', { path });
      setPicked(got.package);
      await loadPackages();
    } catch (e) {
      setPicked({ error: { key: e.key, detail: e.detail }, name: '', version: '' });
      setError(e);
    }
    setPicking(false);
  };

  const pickZip = async () => {
    setError(null);
    let api;
    try { api = await windowApi(WINDOW_WAIT); } catch (_) { setError({ key: 'update.needWindow' }); return; }
    if (typeof api.pick_update_zip !== 'function') { setError({ key: 'update.needWindow' }); return; }
    let path;
    try { path = await api.pick_update_zip(); } catch (e) { setError({ key: 'update.needWindow', detail: String(e) }); return; }
    if (!path) return;
    await importPath(path);
  };

  useEffect(() => {
    call('update.info').then((got) => {
      setInfo(got);
      setDownload(got.download);
      if (got.last) setResult(got.last); else check();     // once a session; 检查更新 asks again
    }).catch((e) => setError(e));
    loadPackages();
  }, []);

  // pywebview DOM drop → real filesystem paths (WebView2 FilesDropped); fallback message if none.
  // Register only once #up-drop exists (after update.info has loaded).
  useEffect(() => {
    if (!info) return undefined;
    let alive = true;
    const onZip = (ev) => {
      const detail = ev.detail || {};
      if (detail.error === 'noPath' || !detail.paths?.length) {
        setError({ key: 'update.noPath' });
        setPicked({ error: { key: 'update.noPath' } });
        return;
      }
      const zip = detail.paths.find((p) => /\.zip$/i.test(p)) || detail.paths[0];
      importPath(zip);
    };
    window.addEventListener('witchgo-update-zip', onZip);
    let tries = 0;
    const arm = () => windowApi(WINDOW_WAIT).then((api) => {
      if (!alive || typeof api.enable_update_drop !== 'function') return;
      if (!api.enable_update_drop('up-drop') && tries++ < 40) setTimeout(arm, 50);
    }).catch(() => {});
    arm();
    return () => {
      alive = false;
      window.removeEventListener('witchgo-update-zip', onZip);
      windowApi(WINDOW_WAIT).then((api) => { api.disable_update_drop?.(); }).catch(() => {});
    };
  }, [info]);

  // a running download: look again until it ends, then list the folder again
  useEffect(() => {
    if (download.state !== 'downloading') return undefined;
    const timer = setTimeout(() => call('update.state').then((got) => {
      setDownload(got);
      if (got.state === 'ready') loadPackages();
    }).catch((e) => setDownload({ ...download, state: 'failed', error: e })), POLL);
    return () => clearTimeout(timer);
  }, [download]);

  const startDownload = () => call('update.download').then(setDownload).catch((e) => setError(e));
  const install = async (name, version, older = false) => {
    const yes = await askConfirm({ title: t(older ? 'update.installOlderTitle' : 'update.installTitle', { version }),
      text: t(older ? 'update.installOlderConfirm' : 'update.installConfirm', { version }), go: t('update.install'), width: 480 });
    if (!yes) return;
    call('update.install', { name }).then(() => setClosing(version)).catch((e) => setError(e));
  };

  if (!info) {
    return html`<section class="page k-page st up is-enter"><header class="k-bar"><h1>${t('update.title')}</h1></header>
      ${error && html`<p class="up-status is-bad up-pad">${errText(error)}</p>`}</section>`;
  }
  const blocked = info.blocked;
  const newer = result?.status === 'newer' ? result.newer[0] : null;
  return html`
    <section class="page k-page st up is-enter">
      <header class="k-bar">
        <h1>${t('update.title')}</h1>
        <small>${t('update.current', { version: info.current })}</small>
      </header>
      <div class="st-body">
        <div class="st-col">
          <section class="k-card">
            <header><h2 class="k-grow">${t('update.sec.release')}</h2>
              <button type="button" class="k-btn small" onClick=${() => run(call('update.openPage'))}>${t('update.releasesPage')}</button>
              <button type="button" class="k-btn small" disabled=${checking} onClick=${check}>
                ${checking ? t('update.checking') : t('update.check')}</button>
            </header>
            ${closing ? html`<p class="up-status is-new">${t('update.closing', { version: closing })}</p>` : html`
              <${Status} checking=${checking} result=${result} error=${error} />
              ${blocked && html`<p class="k-note">${t('update.blocked.' + blocked)}</p>`}
              ${newer && html`<${Newer} release=${newer} download=${download} blocked=${blocked}
                                        onDownload=${startDownload} onInstall=${install} />`}`}
          </section>
          <${Local} packages=${packages} picked=${picked} picking=${picking}
                    blocked=${blocked} onPick=${pickZip} onInstall=${install} />
        </div>
        <section class="k-card up-changelog">
          <header><h2>${t('update.sec.changelog')}</h2></header>
          ${info.changelog.length ? info.changelog.map((r) => html`
            <div class="up-release">
              <header class="up-release-head"><b>${r.version}</b>${r.date && html`<small>${r.date}</small>`}</header>
              <${Notes} sections=${r.sections} />
            </div>`) : html`<p class="k-note">${t('update.noChangelog')}</p>`}
        </section>
      </div>
    </section>`;
}
