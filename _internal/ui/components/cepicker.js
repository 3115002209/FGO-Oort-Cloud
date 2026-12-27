// The CE picker both pages show (出击 / 编队's support CEs and the 羁绊 page's places), in the
// 羁绊 page's look: the CE pointed at, large, above (its name, effect, 仅限 〔traits〕 and value),
// the search, the kind chips (core/celib.js's CE_KINDS, the same on both pages), and the CEs
// as square faces, grouped by kind while nothing is searched.  Each CE's hover is the one
// every page shows for a CE (celib.ceTip: name, effect, trait conditions), through the
// app's tooltip bubble (core/tooltip.js), over the dialog.
//
// Each page gives its CEs as items:
//   {key, name, kind, face (picture URL, or null), mark (text in place of a picture),
//    value (the line under the name), note, only (仅限 line), tip (the hover),
//    disabled, badge (the line under the name in place of value, e.g. 已选),
//    favKey (its key in 常用礼装, celib.favoriteKey; null: it can't be one),
//    onDelete (taking it out: the CE library's, a 自定义礼装; none: it can't be), deleteText
//    (what the second confirmation says)}
//
// Deleting asks twice: the tile's 🗑 first turns into "click again" (for a few seconds, or
// until the pointer leaves the tile), then a dialog (askConfirm, modal.js) says what goes.
//
// What the picker shows, the same way on every page:
//   nothing typed: ☆ 常用 (the viewer's own CEs, settings favoriteCes, ☆ on a tile or in the panel above),
//     最近使用 (the CEs picked last, in any picker: celib.noteRecentCe), then the page's own CEs by kind
//     (items with `listed` not false);
//   something typed: every CE the page finds for it (by name, 图鉴编号 or Atlas id), all ready to use.
// Every CE on this computer works as it is (its pictures and 战斗模拟 data came with the data download);
// with `online` the list ends with Atlas Academy (witchalice_app/ce_online.py): the CEs this computer
// doesn't have yet, for what is typed (nothing typed: those newer than its data).  Picking one downloads
// it and picks it, in one click.
import { useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { run, store, t, toast } from '../core/app.js';
import { FAVORITES, RECENT, ceEffect, ceMatches, ceNotes, newestCes, reloadCeLibrary, withMyCe, withRecent } from '../core/celib.js';
import { reloadAtlasCes } from '../core/resources.js';
import { askConfirm } from './modal.js';
import { SearchBox } from './searchbox.js';

/** The 常用礼装 list (settings favoriteCes) and switching one CE in or out of it. */
function useFavorites() {
  const list = store.state.value?.settings?.favoriteCes ?? [];
  const has = (key) => key !== null && key !== undefined && list.includes(key);
  const toggle = (key) => {
    if (key === null || key === undefined) return;
    run(call('settings.update', { favoriteCes: has(key) ? list.filter((k) => k !== key) : [key, ...list] }));
  };
  return { has, toggle };
}

/** 最近使用 (settings recentCes: the program keeps it, the window's storage doesn't outlive a start). */
export function recentCes() {
  const list = store.state.value?.settings?.recentCes;
  return Array.isArray(list) ? list : [];
}

/** A CE picked (its 常用 key; null: none): put first in 最近使用. */
function noteRecentCe(key) {
  const next = withRecent(recentCes(), key);
  if (JSON.stringify(next) !== JSON.stringify(recentCes())) call('settings.update', { recentCes: next }).catch(() => {});
}

/** Take a CE out of 最近使用 (its 🗑 there). */
export function dropRecentCe(key) {
  run(call('settings.update', { recentCes: recentCes().filter((k) => k !== key) }));
}

/** The pickers' own list as the viewer changed it (settings myCes: added with 添加礼装, taken out with 🗑). */
export function myCes() {
  const v = store.state.value?.settings?.myCes;
  return { added: Array.isArray(v?.added) ? v.added : [], hidden: Array.isArray(v?.hidden) ? v.hidden : [] };
}

/** Add a CE to the pickers' own list (`add`), or take it out. */
export function setMyCe(key, add) {
  if (key === null || key === undefined) return Promise.resolve();
  return run(call('settings.update', { myCes: withMyCe(myCes(), key, add) }));
}

/** Take a key out of 常用礼装 (a 自定义礼装 deleted: its key may be given to a new one). */
export function dropFavorite(key) {
  const list = store.state.value?.settings?.favoriteCes ?? [];
  if (list.includes(key)) run(call('settings.update', { favoriteCes: list.filter((k) => k !== key) }));
}

function Trash({ item, armed, setArmed }) {
  if (!item.onDelete) return null;
  const on = armed === item.key;
  const click = (e) => {
    e.stopPropagation();
    if (!on) {                                  // first: armed for a few seconds
      setArmed(item.key);
      setTimeout(() => setArmed((k) => (k === item.key ? null : k)), 4000);
      return;
    }
    setArmed(null);
    // second: done, when it only takes the CE out of a list (`soft`: 添加礼装 puts it back); else asked in a dialog
    if (item.soft) { item.onDelete(); return; }
    askConfirm({ title: t('ce.deleteTitle'), text: item.deleteText, go: t('teams.deleteGo'), danger: true })
      .then((yes) => { if (yes) item.onDelete(); });
  };
  return html`<button type="button" class=${'ce-del' + (on ? ' is-armed' : '')}
    title=${on ? t('ce.deleteAgain') : item.deleteTitle ?? t('ce.delete')} aria-label=${on ? t('ce.deleteAgain') : item.deleteTitle ?? t('ce.delete')} onClick=${click}>
    ${on ? t('ce.deleteAgainShort') : '🗑'}</button>`;
}

function Star({ item, fav, cls }) {
  if (item?.favKey === null || item?.favKey === undefined) return null;
  const on = fav.has(item.favKey);
  return html`<button type="button" class=${cls + (on ? ' is-on' : '')} aria-pressed=${String(on)}
    title=${t(on ? 'ce.favRemove' : 'ce.favAdd')} aria-label=${t(on ? 'ce.favRemove' : 'ce.favAdd')}
    onClick=${(e) => { e.stopPropagation(); fav.toggle(item.favKey); }}>${on ? '★' : '☆'}</button>`;
}

/** A CE's square face; its mark, or "CE", when there is no picture (or it doesn't load). */
function CeFace({ face, mark = null, cls }) {
  const [broken, setBroken] = useState(null);
  if (face && broken !== face) {
    return html`<img class=${cls} src=${face} alt="" loading="lazy" draggable="false" onError=${() => setBroken(face)} />`;
  }
  return html`<span class=${cls + (mark === '' ? ' is-none' : ' is-custom')} aria-hidden="true">${mark ?? 'CE'}</span>`;
}

// ------------------------------------------------------------- 在线搜索
// a search result's square face, asked for once it is shown (the program downloads and keeps it)
const icons = signal({});           // `${server}:${id}` -> a data: URL, '' when it can't be had, null while asked
function onlineFace(server, id) {
  const key = `${server}:${id}`;
  if (!(key in icons.value)) {
    icons.value = { ...icons.value, [key]: null };
    call('ces.icon', { server, id })
      .then((r) => { icons.value = { ...icons.value, [key]: r?.url ?? '' }; })
      .catch(() => { icons.value = { ...icons.value, [key]: '' }; });
  }
  return icons.value[key] || null;
}

/** Atlas Academy for one picker: `found` {query, items: its CEs this computer doesn't have} for the last search. */
function useOnline(online) {
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [state, setState] = useState({});            // id -> 'adding' | 'failed'
  const search = (query) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    call('ces.search', { server: online.server, query })
      .then((r) => setFound({ query, items: (r.items ?? []).filter((ce) => !ce.local) }))
      .catch((e) => setError(e))
      .finally(() => setBusy(false));
  };
  // downloaded (its pictures and 战斗模拟 data, and the server's CE list as Atlas has it now), then picked
  const add = (ce) => {
    if (state[ce.id] === 'adding') return;
    setState((x) => ({ ...x, [ce.id]: 'adding' }));
    setError(null);
    call('ces.install', { server: online.server, ids: [ce.id] })
      .then((r) => {
        const got = r.results?.[0];
        if (!got?.ok) {
          setState((x) => ({ ...x, [ce.id]: 'failed' }));
          if (got?.error) setError({ key: 'error.ces.' + got.error, detail: got.detail ?? '' });
          return;
        }
        setState((x) => { const { [ce.id]: _, ...rest } = x; return rest; });
        reloadAtlasCes(online.server);
        reloadCeLibrary(online.server);
        online.onPick(got.name ?? ce.name, ce.id);
      })
      .catch((e) => { setState((x) => ({ ...x, [ce.id]: 'failed' })); setError(e); });
  };
  return { found, busy, error, state, search, add };
}

// an Atlas Academy result as a picker item (its face, kind and number; its effect is known once downloaded)
function onlineItem(server, ce, st) {
  const stars = '★'.repeat(Math.max(0, Math.min(5, ce.rarity ?? 0)));
  const line = `No.${ce.no} · ${stars} · ${t('ces.kind.' + ce.kind)}`;
  const note = t('ces.onlineNote');
  return { key: `online:${ce.id}`, name: ce.name, face: onlineFace(server, ce.id), mark: null, favKey: null,
    value: line, note, tip: `${ce.name}\n${line}\n${note}`,
    badge: st === 'adding' ? t('ces.adding') : st === 'failed' ? t('ces.failed') : t('ces.onlineTag'),
    disabled: st === 'adding', ce };
}

/**
 * `items(query)`: the CEs to show for what is typed (a page may add search results).
 * `kinds`: the chips in order, 'all' first; `label(kind)`; `counts`: chip numbers a page
 * works out itself (else its items of that kind).  `current`: the chosen CE's key, or null;
 * `none`: {name, hint} the panel shows for no CE.  `tools`: buttons beside the search.
 * `empty(kind, query)`: what an empty list says.  `more`: a line under the list.  `query` /
 * `onQuery`: what is typed, when the page keeps it (else the picker does).  `online`
 * {server, onPick(name, Atlas id)}: the list ends with 在线搜索 (above).
 */
export function CePicker({ items, kinds, label, counts = {}, current = null, none, tools = null, placeholder,
  empty, more = null, onPick, match, query: given, onQuery, online = null, remember = true }) {
  const [kind, setKind] = useState('all');
  const [own, setOwn] = useState('');
  const query = given ?? own;
  const setQuery = onQuery ?? setOwn;
  const [spot, setSpot] = useState(current);
  const fav = useFavorites();
  const [armed, setArmed] = useState(null);     // the key of the CE whose 🗑 was clicked once
  const all = items(query.trim());
  const browsing = !query.trim();
  const recent = recentCes();
  const recentAt = (x) => (x.favKey === null || x.favKey === undefined ? -1 : recent.indexOf(x.favKey));
  // a kind: 常用, 最近使用 and 最新 hold any CE; a CE kind, the page's own (`listed`) while nothing is typed
  const inKind = (x, k) => (k === FAVORITES ? fav.has(x.favKey) : k === RECENT ? recentAt(x) >= 0
    : x.kind === k && (!browsing || x.listed !== false));
  const order = (k, list) => (k === RECENT ? [...list].sort((a, b) => recentAt(a) - recentAt(b)) : list);
  // all, nothing typed: 常用, 最近使用, then each kind
  const inAll = (x) => !browsing || x.listed !== false || fav.has(x.favKey) || recentAt(x) >= 0;
  const shown = all.filter((x) => (kind === 'all' ? inAll(x) : inKind(x, kind)) && match(x, query));
  const groups = kind === 'all' && browsing && kinds.length > 1
    ? kinds.slice(1).map((k) => [k, order(k, shown.filter((x) => inKind(x, k)))]).filter(([, list]) => list.length)
    : [[null, kind === 'all' ? shown : order(kind, shown)]];
  const web = useOnline(online ?? {});
  const q = query.trim();
  const webShown = online && web.found && web.found.query === q
    ? web.found.items.map((ce) => onlineItem(online.server, ce, web.state[ce.id])) : null;
  const sp = all.find((x) => x.key === spot) ?? webShown?.find((x) => x.key === spot) ?? null;
  const pick = (x) => { if (x.disabled) return; if (remember) noteRecentCe(x.favKey); onPick(x); };
  const pickOnline = (x) => { if (!x.disabled) { if (remember) noteRecentCe(x.ce.id); web.add(x.ce); } };
  const tile = (x, onClick) => html`
    <div class="ce-tile" onMouseEnter=${() => setSpot(x.key)} onMouseLeave=${() => setArmed((k) => (k === x.key ? null : k))}>
      <button type="button" class=${'bond-ce-tile' + (x.key === current ? ' on' : '') + (x.disabled ? ' is-taken' : '')}
              disabled=${x.disabled} title=${x.tip} aria-label=${x.name}
              onFocus=${() => setSpot(x.key)} onClick=${() => onClick(x)}>
        <${CeFace} face=${x.face} mark=${x.mark} cls="bond-tile-img" />
        <b>${x.name}</b><em>${x.badge ?? x.value ?? ''}</em>
      </button>
      <${Star} item=${x} fav=${fav} cls="ce-fav" />
      <${Trash} item=${x} armed=${armed} setArmed=${setArmed} />
    </div>`;
  return html`
    <div class="bond-spot" aria-live="polite">
      <${CeFace} face=${sp?.face ?? null} mark=${sp ? sp.mark : ''} cls="bond-spot-img" />
      <span class="bond-spot-text">
        <span class="bond-spot-name"><b>${sp ? sp.name : none.name}</b>${sp && spot === current && html`<em>${t('bond.current')}</em>`}
          <${Star} item=${sp} fav=${fav} cls="ce-fav is-spot" /></span>
        <span class="hint muted bond-spot-note" title=${sp?.tip ?? null}>${sp ? sp.note || sp.tip : none.hint}</span>
        ${sp?.only && html`<span class="bond-spot-only">${sp.only}</span>`}
      </span>
      <b class="bond-spot-value">${sp?.value || '—'}</b>
    </div>
    <div class="picker-search">
      <${SearchBox} kind="ce" value=${query} onInput=${setQuery} placeholder=${placeholder} cls=""
             onKeyDown=${(e) => {
               if (e.key !== 'Enter') return;
               const first = shown.find((x) => !x.disabled);
               // Enter picks the first CE found; with none found here, it searches online
               if (first) { e.stopPropagation(); pick(first); } else if (online && q) { e.stopPropagation(); web.search(q); }
             }} />
      ${tools?.(setSpot)}
    </div>
    ${kinds.length > 1 && html`<div class="chips ce-filter" role="group" aria-label=${t('bond.kinds')}>
      ${kinds.map((k) => {
        const n = counts[k] ?? (k === 'all' ? all.filter(inAll).length : all.filter((x) => inKind(x, k)).length);
        return (k === 'all' || n > 0) && html`
          <button type="button" class=${'chip' + (kind === k ? ' is-on' : '')} aria-pressed=${String(kind === k)} onClick=${() => setKind(k)}>${label(k)} ${n}</button>`;
      })}
    </div>`}
    <div class="bond-ce-list" onMouseLeave=${() => setSpot(current)}>
      ${shown.length === 0 && html`<p class="empty">${empty(kind, q)}</p>`}
      ${groups.map(([k, list]) => html`
        ${k && html`<div class="section-title">${label(k)} · ${list.length}</div>`}
        <div class="bond-ce-grid">${list.map((x) => tile(x, pick))}</div>`)}
      ${more}
      ${online && kind === 'all' && html`
        <div class="ce-web">
          ${webShown && html`
            <div class="section-title">${t(q ? 'ces.onlineTitle' : 'ces.newestTitle')} · ${webShown.length}</div>
            ${webShown.length
              ? html`<div class="bond-ce-grid">${webShown.map((x) => tile(x, pickOnline))}</div>`
              : html`<p class="muted hint">${t(q ? 'ces.onlineNoneNew' : 'ces.newestNone')}</p>`}`}
          ${web.error && html`<p class="ce-web-error">${t(web.error.key ?? 'error.ces.network')}${web.error.detail ? html` <small>${web.error.detail}</small>` : ''}</p>`}
          ${!webShown && html`
            <p class="ce-web-go">
              <button type="button" class="btn small" disabled=${web.busy} onClick=${() => web.search(q)}>
                ${web.busy ? t('ces.loading') : q ? t('ces.onlineSearch', { q }) : t('ces.onlineNewest')}</button>
              <small class="muted">${t('ces.onlineHint')}</small>
            </p>`}
        </div>`}
    </div>`;
}

// ------------------------------------------------------------- 添加礼装
/**
 * 添加礼装 (the CE pickers' bottom-right button): any CE on this computer not in the picker's own list, found by name,
 * 图鉴编号 or Atlas id (nothing typed: the newest), or one from Atlas Academy it doesn't have yet (downloaded);
 * clicking one adds it (several may be, one after another) and says so, with where in the list it went.  `lib`
 * the server's CE library (core/celib.js), `inList(entry)` whether a CE is in the list already, `face(entry)` its
 * picture, `where(entry)` the list's group it goes under, `onAdd(key)` adds one by its list key (celib.listKey);
 * the page's dialog has 返回 beside 关闭 to go back to the picker.
 */
export function AddCes({ server, lib, inList, face, where, onAdd }) {
  const [done, setDone] = useState([]);                       // keys added here
  const add = (key, entry) => {
    if (key === null || key === undefined) return;
    setDone((d) => [...d, key]);
    // said once kept (a failure is the error banner, and no toast: run() answers undefined then)
    Promise.resolve(onAdd(key)).then((r) => { if (r !== undefined) toast(t('ce.addedTo', { name: entry?.name ?? String(key), where: where(entry) })); });
  };
  const item = (e, known) => {
    const added = done.includes(e.id);
    const stars = '★'.repeat(Math.max(0, Math.min(5, e.rarity ?? 0)));
    const effect = ceEffect(e, known);
    return { key: String(e.id), name: e.name, entry: e, kind: 'all', face: face(e), mark: null, favKey: e.id,
      value: `${e.no ? `No.${e.no} · ` : ''}${stars}`, note: effect, tip: effect ? `${e.name}\n${effect}` : e.name,
      badge: added ? t('ce.addDone') : null, disabled: added };
  };
  const items = (query) => {
    if (!lib) return [];
    const pool = lib.ces.filter((e) => Number.isInteger(e.id) && !inList(e));
    const list = query ? pool.filter((e) => ceMatches(e, query)).slice(0, 60) : newestCes({ ces: pool }, 36);
    // the effect of a CE the library has no note of, from its skills' text (asked for those shown, as every picker)
    const known = ceNotes(server, list.filter((e) => !e.note && !e.bond).map((e) => e.id));
    return list.map((e) => item(e, known));
  };
  return html`
    <${CePicker} items=${items} kinds=${['all']} label=${() => ''} remember=${false}
      none=${{ name: t('ce.addTitle'), hint: '' }} placeholder=${t('run.searchCe')}
      match=${() => true} onPick=${(x) => add(x.entry.id, x.entry)} empty=${() => t('run.noCes')}
      online=${{ server, onPick: (name, id) => add(Number.isInteger(id) ? id : name, lib?.byId.get(id) ?? { id, name }) }} />`;
}
