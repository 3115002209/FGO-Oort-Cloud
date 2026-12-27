import { useSummary } from './era.js';
// 设置: every setting on one page, saved as soon as it changes
// (config/settings.json; DESIGN.md, styles/settings.css).  On the left the
// look and the reminders as rows; on the right the roster
// (accounts, importing or exporting the active one's servants), and under it
// the pictures' folder.
import { useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { errText, run, store, t } from '../core/app.js';
import { LANGUAGES } from '../core/i18n.js';
import { askConfirm } from '../components/modal.js';
import { Line, Toggle } from '../components/rows.js';

const THEMES = ['dark', 'light', 'system'];

// 每次最多变还's choices, as config.py's BOX_SELL_MOST has them.
const SELL_MOST = [63, 105, 'all'];

// 从者数超上限时: what to do with the 种火, and under it which of them may go each way (those of the ways it takes).
// `ways` is config.py's BOX_STARS, {boxFull: {key: the stars until the user picks}}: lit is what a task will take.
export function BoxFull({ settings, ways, save }) {
  const how = settings.boxFull ?? 'stop';
  return html`
    <${Line} label=${t('settings.boxFull')} title=${t('settings.boxFullHint')}>
      <div class="k-seg" role="group" aria-label=${t('settings.boxFull')}>
        ${Object.keys(ways).map((v) => html`<button type="button" class=${how === v ? 'is-on' : ''}
            aria-pressed=${String(how === v)} onClick=${() => save({ boxFull: v })}>
            ${t('settings.boxFull.' + v)}</button>`)}
      </div>
    </${Line}>
    ${Object.entries(ways[how] ?? {}).map(([key, usual]) => {
      const stars = settings[key] ?? usual;
      return html`
        <${Line} key=${key} label=${t('settings.' + key)} title=${t(`settings.${key}Hint`)}>
          <div class="k-seg" role="group" aria-label=${t('settings.' + key)}>
            ${[5, 4].map((n) => {
              const on = stars.includes(n);
              const last = on && stars.length === 1;                  // one of them stays chosen
              return html`<button type="button" class=${on ? 'is-on' : ''} aria-pressed=${String(on)}
                  title=${last ? t('settings.boxStarsLast') : null}
                  onClick=${() => { if (!last) save({ [key]: [5, 4].filter((x) => (x === n ? !on : stars.includes(x))) }); }}>
                  ${'★' + n}</button>`;
            })}
          </div>
        </${Line}>
        ${key === 'boxSellStars' && html`
          <${Line} label=${t('settings.boxSellMax')} title=${t('settings.boxSellMaxHint')}>
            <div class="k-seg" role="group" aria-label=${t('settings.boxSellMax')}>
              ${SELL_MOST.map((n) => html`<button type="button" class=${settings.boxSellMax === n ? 'is-on' : ''}
                  aria-pressed=${String(settings.boxSellMax === n)} onClick=${() => save({ boxSellMax: n })}>
                  ${n === 'all' ? t('settings.boxSellMax.all') : n}</button>`)}
            </div>
          </${Line}>`}
        ${key === 'boxSellStars' && stars.includes(5) && html`<p class="k-note is-warn">
          ${settings.boxSellMax === 'all' ? t('settings.boxSellFiveAll') : t('settings.boxSellFive')}</p>`}`;
    })}`;
}

function Pictures() {
  const res = store.state.value.resources ?? {};
  return html`
    <section class="k-card">
      <header><h2 class="k-grow">${t('settings.sec.pictures')}</h2>
        <span class=${'k-pill ' + (res.ok ? 'ok' : 'bad')}>${res.ok ? res.servants : '!'}</span></header>
      <p class=${'st-status' + (res.ok ? '' : ' is-bad')}>
        ${res.ok ? t('settings.resourcesOk', { path: res.path, n: res.servants }) : t('settings.resources.' + (res.error ?? 'notSet'), { path: res.path ?? '' })}</p>
      <p class="k-note">${t('settings.resourcesHint')}</p>
    </section>`;
}

// Files bigger than this (HAR dumps run to tens of MB) are sent without
// being shown in the text box, which would make the page crawl.
const SHOW_LIMIT = 256 * 1024;

// An import file as text: UTF-8, UTF-16 (Notepad's "Unicode") or gzip.
async function readImportFile(file) {
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b && globalThis.DecompressionStream) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) ? 'utf-16le'
    : (bytes[0] === 0xfe && bytes[1] === 0xff) ? 'utf-16be' : null;
  return new TextDecoder(utf16 ?? 'utf-8').decode(bytes);
}

function AccountBar() {
  const accountsState = store.state.value.accounts ?? { activeId: null, accounts: [] };
  const accounts = accountsState.accounts || [];
  const activeId = accountsState.activeId;
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(null);     // null: the field shows the active account's name
  const [msg, setMsg] = useState('');
  const active = accounts.find((a) => a.id === activeId) || accounts[0];
  const shown = draft ?? active?.name ?? '';
  const act = async (fn) => {
    setBusy(true); setMsg('');
    try {
      const done = await fn();
      setDraft(null);
      if (done) setMsg(done);
    } catch (e) {
      setMsg(errText(e));
    } finally { setBusy(false); }
  };
  const doSwitch = (id) => act(async () => {
    if (id && id !== activeId) await call('accounts.switch', { id });
  });
  const doCreate = () => act(async () => {
    const got = await call('accounts.create', { name: draft?.trim() || undefined, server: 'CH' });
    if (got.account?.id) await call('accounts.switch', { id: got.account.id });
    return t('settings.roster.accountCreated', { name: got.account?.name || '' });
  });
  const doRename = () => act(async () => {
    const name = shown.trim();
    if (!activeId || !name) return;
    await call('accounts.rename', { id: activeId, name });
    return t('settings.roster.accountRenamed', { name });
  });
  const doDelete = async () => {
    if (!activeId || accounts.length <= 1) return;
    const yes = await askConfirm({ title: t('settings.roster.accountDeleteTitle'), danger: true, go: t('settings.roster.accountDelete'),
      text: t('settings.roster.accountDeleteConfirm', { name: active?.name || activeId }) });
    if (!yes) return;
    return act(async () => {
      await call('accounts.delete', { id: activeId, confirm: true });
      return t('settings.roster.accountDeleted');
    });
  };
  return html`
    <${Line} label=${t('settings.roster.account')}>
      <select class="k-field st-account" value=${activeId || ''} disabled=${busy}
              onChange=${(e) => run(doSwitch(e.currentTarget.value))}>
        ${accounts.map((a) => html`<option value=${a.id}>${a.name}${a.userName ? ' · ' + a.userName : ''}</option>`)}
      </select>
    </${Line}>
    <${Line} label=${t('settings.roster.accountName')}>
      <input class="k-field st-name" value=${shown} spellcheck="false" aria-label=${t('settings.roster.accountName')}
             onInput=${(e) => setDraft(e.currentTarget.value)} />
      <button type="button" class="k-btn small" disabled=${busy} onClick=${() => run(doRename())}>${t('settings.roster.accountRename')}</button>
      <button type="button" class="k-btn small" disabled=${busy} onClick=${() => run(doCreate())}>${t('settings.roster.accountAdd')}</button>
      <button type="button" class="st-delete" disabled=${busy || accounts.length <= 1} onClick=${() => run(doDelete())}>${t('settings.roster.accountDelete')}</button>
    </${Line}>
    ${msg && html`<p class="st-msg" role="status">${msg}</p>`}`;
}


function RosterPanel() {
  const roster = store.state.value.roster ?? {};
  const accountsState = store.state.value.accounts ?? {};
  const activeMeta = (accountsState.accounts || []).find((a) => a.id === accountsState.activeId) || null;
  const servers = Object.keys(roster.servants ?? {});
  const count = servers.reduce((n, s) => n + Object.keys(roster.servants[s] || {}).length, 0);
  const meta = roster.meta ?? {};
  const lastImport = activeMeta?.lastImport || null;
  const [text, setText] = useState('');
  const [server, setServer] = useState(activeMeta?.server || 'CH');
  const [replace, setReplace] = useState(false);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  const doImport = async (payload, filename) => {
    setBusy(true); setMsg('');
    try {
      const report = await call('roster.import', {
        text: payload, server, replace, filename: filename || null,
      });
      if (report.kind === 'chaldea') {
        const unknown = report.unknown ?? [];
        setMsg(t('settings.roster.chaldeaOk', {
          user: report.user || '—', server: t('server.' + report.server), owned: report.owned,
          added: report.added, updated: report.updated,
        }) + (unknown.length ? t('settings.roster.chaldeaUnknown', { n: unknown.length, nos: unknown.join(', ') }) : ''));
      } else if (report.kind === 'sniff' || report.file) {
        setMsg(t('settings.roster.sniffOk', {
          servants: report.servants ?? report.roster?.servants ?? 0,
          ces: report.craftEssences ?? 0,
          decks: report.decks ?? 0,
          gacha: report.gachaDrawsExclFriendship ?? 0,
          file: report.file || '',
        }));
      } else {
        setMsg(t('settings.roster.ok', {
          added: report.added, updated: report.updated, n: report.servants,
        }));
      }
    } catch (e) {
      setMsg(errText(e));
    } finally { setBusy(false); }
  };
  const doExport = async () => {
    setBusy(true); setMsg('');
    try {
      const got = await call('roster.export', {});
      setText(got.text || '');
      try { await navigator.clipboard.writeText(got.text || ''); setMsg(t('settings.roster.copied')); }
      catch { setMsg(t('settings.roster.exported')); }
    } catch (e) {
      setMsg(errText(e));
    } finally { setBusy(false); }
  };
  const doPaste = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) setText(clip);
    } catch (e) { setMsg(errText(e)); }
  };
  const onFile = async (e) => {
    const f = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!f) return;
    const body = await readImportFile(f);
    setText(body.length <= SHOW_LIMIT ? body : '');
    await doImport(body, f.name);
  };
  const lastSummary = lastImport?.summary || null;
  return html`
    <section class="k-card st-roster">
      <header><h2>${t('settings.sec.roster')}</h2></header>
      <${AccountBar} />
      <${Line} label=${t('settings.roster.count')}
               title=${lastSummary ? t('settings.roster.lastImportValue', {
                 at: lastImport.at || '', source: lastImport.source || '',
                 servants: lastSummary.servants ?? lastSummary.added ?? 0,
                 ces: lastSummary.craftEssences ?? 0, file: lastImport.file || '' }) : null}>
        <span class="k-num">${t('settings.roster.countValue', { n: count, servers: servers.join(', ') || '—' })}</span>
        ${meta.importedAt && html`<small>${t('settings.roster.importedAt', { at: meta.importedAt })}</small>`}
      </${Line}>
      <${Line} label=${t('settings.roster.server')}>
        <label class="k-sw st-replace"><small>${t('settings.roster.replace')}</small>
          <input type="checkbox" checked=${replace} onChange=${(e) => setReplace(e.currentTarget.checked)} /><i></i></label>
        <select class="k-field" value=${server} aria-label=${t('settings.roster.server')} onChange=${(e) => setServer(e.currentTarget.value)}>
          ${['CH', 'CNTW', 'JP'].map((s) => html`<option value=${s}>${t('server.' + s)}</option>`)}
        </select>
      </${Line}>
      <textarea class="k-field st-text" spellcheck="false"
                placeholder=${t('settings.roster.placeholder')} value=${text}
                onInput=${(e) => setText(e.currentTarget.value)}></textarea>
      <div class="st-actions">
        <button type="button" class="k-btn" disabled=${busy} onClick=${doPaste}>${t('settings.roster.paste')}</button>
        <button type="button" class="k-btn" disabled=${busy} onClick=${() => fileRef.current?.click()}>${t('settings.roster.file')}</button>
        <input ref=${fileRef} type="file" accept=".txt,.json,.har,text/plain,application/json" hidden onChange=${(e) => run(onFile(e))} />
        <button type="button" class="k-btn plain" disabled=${busy} onClick=${() => run(doExport())}>${t('settings.roster.export')}</button>
        <span class="k-grow"></span>
        <button type="button" class="k-btn primary" disabled=${busy || !text.trim()} onClick=${() => run(doImport(text))}>${t('settings.roster.import')}</button>
      </div>
      ${msg && html`<p class="st-msg" role="status">${msg}</p>`}
      <p class="k-note">${t('settings.roster.hint')}</p>
    </section>`;
}


export function SettingsPage() {
  const era = useSummary();
  const settings = store.state.value.settings;
  const save = (changes) => run(call('settings.update', changes));
  return html`
    <section class="page k-page st is-enter">
      <header class="k-bar">
        <h1>${t('settings.title')}</h1>
        <small>${t('settings.savedAtOnce')}</small>
      </header>
      <div class="st-body">
        <div class="st-col">
          <section class="k-card">
            <header><h2>外观与启动</h2></header>
            <div class="en-skin">
              <img src="/ui/favicon.png" alt=""/><div><b>FGO: Oort Cloud</b><small>Astra　·　v${era?.version??'…'}</small></div>
            </div>
            <${Line} label=${t('settings.theme')}>
              <div class="k-seg" role="group" aria-label=${t('settings.theme')}>
                ${THEMES.map((v) => html`<button type="button" class=${settings.theme === v ? 'is-on' : ''} aria-pressed=${String(settings.theme === v)}
                                                onClick=${() => save({ theme: v })}>${t('settings.theme.' + v)}</button>`)}
              </div>
            </${Line}>
            <${Line} label=${t('settings.language')}>
              <select class="k-field" value=${settings.language ?? ''} aria-label=${t('settings.language')} onChange=${(e) => save({ language: e.currentTarget.value || null })}>
                <option value="">${t('settings.language.system')}</option>
                ${LANGUAGES.map((l) => html`<option value=${l}>${t('lang.' + l)}</option>`)}
              </select>
            </${Line}>
            <${Toggle} value=${settings.effect !== false} onChange=${(v) => save({ effect: v })} label=${t('settings.effect')} />
            <${Toggle} value=${settings.floatingBall === true} onChange=${(v) => save({ floatingBall: v })}
                       label=${t('settings.floatingBall')} title=${t('settings.floatingBallHint')} />
            <${Toggle} value=${settings.autoAcquire === true} onChange=${(v) => save({ autoAcquire: v })}
                       label=${t('settings.autoAcquire')} title=${t('settings.autoAcquireHint')} />
          </section>
          <section class="k-card">
            <header><h2>${t('settings.sec.tips')}</h2></header>
            <${Toggle} value=${settings.alert !== false} onChange=${(v) => save({ alert: v })} label=${t('settings.alert')} />
            <${Toggle} value=${settings.endPopup === true} onChange=${(v) => save({ endPopup: v })}
                       label=${t('settings.endPopup')} title=${t('settings.endPopupHint')} />
            <${Toggle} value=${settings.confirmStart !== false} onChange=${(v) => save({ confirmStart: v })} label=${t('settings.confirmStart')} />
            <${Toggle} value=${settings.supportAscension !== false} onChange=${(v) => save({ supportAscension: v })}
                       label=${t('settings.supportAscension')} title=${t('settings.supportAscensionHint')} />
            <${Line} label=${t('settings.npPause')} title=${t('settings.npPauseHint')}>
              <div class="k-seg" role="group" aria-label=${t('settings.npPause')}>
                ${[null, 0.5, 1, 2].map((v) => html`<button type="button" class=${(settings.npPause ?? null) === v ? 'is-on' : ''}
                    aria-pressed=${String((settings.npPause ?? null) === v)} onClick=${() => save({ npPause: v })}>
                    ${v == null ? t('settings.npPause.off') : t('settings.npPause.s', { n: v })}</button>`)}
              </div>
            </${Line}>
            <a href="#/care" class="en-settings-link">国服自动养成　›　${era?.switches?.embers ? '已启用，满仓时优先喂种火' : '种火关闭，满仓时按下方处理'}</a>
            <${BoxFull} settings=${settings} ways=${store.state.value.boxStars} save=${save} />
            <${Toggle} value=${Boolean(store.state.value.connections?.autoConnect)} label=${t('connections.autoConnect')}
                       title=${t('connections.autoConnectHint')} onChange=${(v) => run(call('connections.update', { autoConnect: v }))} />
          </section>
        </div>
        <div class="st-col">
          <${RosterPanel} />
          <${Pictures} />
        </div>
      </div>
    </section>`;
}
