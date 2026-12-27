// 用户数据: the active account as its newest imported login dump tells it
// (witchalice_app/userdata.py): the master, currencies, items, servants, CEs,
// command codes and the class star maps, named and pictured by Atlas Academy.
// Seven views, chosen by the tabs in the bar (DESIGN.md; styles/profile.css).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { i18n, run, store, t } from '../core/app.js';
import { MenuButton } from '../components/menu.js';
import { PRESETS, draws, expectation, fmt, odds, rateTier } from '../core/gacha.js';
import { acquireLabel, acquireText, canCancel } from '../core/acquisition.js';
import { currentDevice } from '../core/current.js';

const VIEWS = ['overview', 'items', 'servants', 'ces', 'ccs', 'boards', 'gacha'];
const NEEDS_NO_DUMP = new Set(['gacha']);
const ITEM_GROUPS = ['tickets', 'beast', 'gems', 'pieces', 'materials', 'special'];
const CLASSES = ['saber', 'archer', 'lancer', 'rider', 'caster', 'assassin', 'berserker', 'shielder', 'ruler',
  'avenger', 'alterEgo', 'moonCancer', 'foreigner', 'pretender', 'beast'];
const SORTS = ['no', 'rarity', 'lv', 'bond', 'np'];
// Atlas's one-servant classes (beastII, unBeastOlgaMarie, ...) under the 15 the game's filter has
const clsOf = (c) => (!c || CLASSES.includes(c) ? c : /beast/i.test(c) ? 'beast' : c);

const num = (n) => (n ?? 0).toLocaleString(i18n.language.value || undefined);
const short = (n) => (n < 10000 ? String(n ?? 0)
  : new Intl.NumberFormat(i18n.language.value || undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n));
const day = (epoch) => (epoch ? new Date(epoch * 1000).toLocaleDateString(i18n.language.value || undefined) : '—');
const errText = (e) => (e?.key ? t(e.key) : (e?.message || String(e)));

/** A translated word, or Atlas's own name when there is none. */
function word(prefix, name) {
  const key = prefix + name;
  const text = t(key);
  return text === key ? name : text;
}

/** An Atlas picture; its name in its place when it can't be loaded (offline). */
function Pic({ src, name, cls = '' }) {
  const [failed, setFailed] = useState(false);
  return src && !failed
    ? html`<img class=${'pf-pic ' + cls} src=${src} alt=${name} loading="lazy" referrerpolicy="no-referrer"
                onError=${() => setFailed(true)} />`
    : html`<span class=${'pf-pic pf-nopic ' + cls}>${name}</span>`;
}

function Chips({ values, value, onChange, label, all = true }) {
  return html`
    <div class="pf-chips" role="group" aria-label=${label}>
      ${all && html`<button type="button" class=${value === null ? 'is-on' : ''} aria-pressed=${String(value === null)}
                           onClick=${() => onChange(null)}>${t('profile.all')}</button>`}
      ${values.map(([v, text]) => html`
        <button type="button" class=${value === v ? 'is-on' : ''} aria-pressed=${String(value === v)}
                onClick=${() => onChange(value === v ? null : v)}>${text}</button>`)}
    </div>`;
}

function Search({ value, onChange }) {
  return html`<input class="k-field pf-search" type="search" value=${value} spellcheck="false"
                     placeholder=${t('profile.search')} onInput=${(e) => onChange(e.currentTarget.value)} />`;
}

const rarities = (rows) => [...new Set(rows.map((r) => r.rarity).filter((r) => r != null))]
  .sort((a, b) => b - a).map((r) => [r, '★' + r]);
const matches = (row, text) => !text || row.name.toLowerCase().includes(text.trim().toLowerCase());

// ------------------------------------------------------------- 概览
function Meter({ label, done, total }) {
  const pct = total ? Math.min(100, (done / total) * 100) : 0;
  return html`
    <div class="pf-meter">
      <div class="pf-meter-head"><span>${label}</span><b class="k-num">${num(done)}<small> / ${num(total)}</small></b></div>
      <span class="k-track"><i style=${`width: ${pct}%`}></i></span>
    </div>`;
}

function Overview({ p }) {
  const a = p.account;
  const normal = p.boards.filter((b) => !b.grand);
  const grand = p.boards.filter((b) => b.grand);
  const sum = (rows, k) => rows.reduce((n, b) => n + b[k], 0);
  return html`
    <div class="pf-split">
      <div class="pf-col">
        <section class="k-card pf-hero">
          <div class="pf-crest" aria-hidden="true">${(a.name || '?').slice(0, 1)}</div>
          <div class="pf-who">
            <div class="pf-name">${a.name || '—'}</div>
            <div class="pf-ids">
              <span><em>${t('profile.userId')}</em>${a.userId || '—'}</span>
              ${a.friendCode && a.friendCode !== a.userId && html`<span><em>${t('profile.friendCode')}</em>${a.friendCode}</span>`}
            </div>
          </div>
          <div class="pf-meta">
            <span class="k-pill">${t('profile.masterLv', { n: a.lv ?? '—' })}</span>
            <span class="k-pill">COST ${a.costMax ?? '—'}</span>
            <span class="k-pill">AP ${a.apMax ?? '—'}</span>
            <span class="k-pill">${t('profile.since', { at: day(a.createdAt) })}</span>
          </div>
        </section>
        <section class="k-card">
          <header><h2>${t('profile.sec.currency')}</h2></header>
          <div class="pf-currency">
            ${p.currency.map((c) => html`
              <div class="pf-cur" title=${num(c.n)}>
                <${Pic} src=${c.icon} name="" cls="pf-cur-icon" />
                <div class="pf-cur-text">
                  <span>${t('profile.cur.' + c.key)}</span>
                  <b class="k-num">${num(c.n)}</b>
                  ${c.key === 'stone' && html`<small>${t('profile.stoneSplit', { free: num(c.free), paid: num(c.paid) })}</small>`}
                </div>
              </div>`)}
          </div>
        </section>
        <section class="k-card">
          <header><h2>${t('profile.group.tickets')}</h2></header>
          <${ItemGrid} rows=${p.items.tickets} />
        </section>
        <section class="k-card">
          <header><h2>${t('profile.group.beast')}</h2></header>
          <${ItemGrid} rows=${p.items.beast} />
        </section>
      </div>
      <aside class="pf-col">
        <section class="k-card">
          <header><h2>${t('profile.sec.collection')}</h2></header>
          <div class="pf-meters">
            <${Meter} label=${t('profile.view.servants')} done=${p.servants.length} total=${p.totals.servants} />
            <${Meter} label=${t('profile.view.ces')} done=${p.ces.length} total=${p.totals.ces} />
            <${Meter} label=${t('profile.view.ccs')} done=${p.ccs.length} total=${p.totals.ccs} />
            <${Meter} label=${t('profile.view.boards')} done=${sum(normal, 'done')} total=${sum(normal, 'total')} />
            ${grand.length > 0 && html`<${Meter} label=${t('profile.grandBoards')} done=${sum(grand, 'done')} total=${sum(grand, 'total')} />`}
          </div>
        </section>
      </aside>
    </div>`;
}

// ------------------------------------------------------------- 素材
function ItemGrid({ rows, hideZero = false }) {
  const shown = hideZero ? rows.filter((r) => r.n) : rows;
  if (!shown.length) return html`<p class="k-note pf-empty">${t('profile.none')}</p>`;
  return html`
    <div class="pf-items">
      ${shown.map((r) => html`
        <div class=${'pf-item bg-' + (r.bg || 'zero') + (r.n ? '' : ' is-zero')} title=${r.name + ' × ' + num(r.n)}>
          <${Pic} src=${r.icon} name=${r.name} />
          <b class="k-num">${short(r.n)}</b>
        </div>`)}
    </div>`;
}

function Items({ p }) {
  const [hideZero, setHideZero] = useState(false);
  return html`
    <section class="k-card pf-fill">
      <header>
        <h2 class="k-grow">${t('profile.view.items')}</h2>
        <label class="k-sw"><small>${t('profile.hideZero')}</small>
          <input type="checkbox" checked=${hideZero} onChange=${(e) => setHideZero(e.currentTarget.checked)} /><i></i></label>
      </header>
      <div class="pf-scroll">
        ${ITEM_GROUPS.map((g) => html`
          <h3 class="pf-group">${t('profile.group.' + g)}<small>${t('profile.kinds', { n: p.items[g].length })}</small></h3>
          <${ItemGrid} rows=${p.items[g]} hideZero=${hideZero} />`)}
      </div>
    </section>`;
}

// ------------------------------------------------------------- 从者
function servantTitle(s) {
  const lines = [s.name, t('profile.svt.lv', { n: s.lv ?? '—' }) + ' · ' + t('profile.svt.np', { n: s.np ?? '—' }),
    t('profile.svt.skills', { s: (s.skills || []).map((v) => v ?? '-').join('/') })];
  if (s.appends?.some((v) => v)) lines.push(t('profile.svt.appends', { s: s.appends.map((v) => v ?? '-').join('/') }));
  lines.push(t('profile.svt.bond', { n: s.bond }) + ' · ' + t('profile.svt.coins', { n: s.coins }));
  if (s.copies > 1) lines.push(t('profile.svt.copies', { n: s.copies }));
  if (s.grand) lines.push(t('profile.svt.grand'));
  return lines.join('\n');
}

// Keep unknown flags distinct from a verified unlocked card or a known location.
function copyFlag(flag, yes, no) {
  return t('profile.copies.' + (flag === true || flag === 1 ? yes : flag === false || flag === 0 ? no : 'unknown'));
}

function CopyGroup({ group }) {
  const cls = CLASSES.find(c => c.toLowerCase() === String(group.cls).toLowerCase()) || clsOf(group.cls) || '—';
  return html`<article class="pf-copy-group">
    <h3><span>★${group.rarity} · ${word('profile.cls.', cls)}</span><strong>${group.name}</strong>
      <small>${t('profile.svt.copies', { n: group.cards.length })}</small></h3>
    <table aria-label=${group.name}>
      <thead><tr>${['sort.lv', 'sort.np', 'copies.location', 'copies.lock'].map(key =>
        html`<th scope="col">${t('profile.' + key)}</th>`)}</tr></thead>
      <tbody>${group.cards.map(card => html`
        <tr>
          <td>${card.lv ?? '—'}</td><td>${card.np ?? '—'}</td>
          <td>${copyFlag(card.storage, 'storage', 'inventory')}</td>
          <td class=${card.locked === false || card.locked === 0 ? 'is-unlocked' : ''}>
            ${copyFlag(card.locked, 'locked', 'unlocked')}</td>
        </tr>`)}</tbody>
    </table>
  </article>`;
}

function Servants({ p }) {
  const [text, setText] = useState('');
  const [cls, setCls] = useState(null);
  const [rarity, setRarity] = useState(null);
  const [sort, setSort] = useState('no');
  const [copies, setCopies] = useState(false);
  const groups = Array.isArray(p.copyGroups) ? p.copyGroups : null;
  const showCopies = groups !== null && copies;
  const classes = useMemo(() => {
    const have = new Set(p.servants.map((s) => clsOf(s.cls)));
    const known = CLASSES.filter((c) => have.has(c));
    return [...known, ...[...have].filter((c) => c && !CLASSES.includes(c)).sort()];
  }, [p]);
  const rows = useMemo(() => {
    const list = p.servants.filter((s) => matches(s, text) && (cls === null || clsOf(s.cls) === cls)
      && (rarity === null || s.rarity === rarity));
    const by = {
      no: (s) => s.no ?? 1e6, rarity: (s) => -(s.rarity ?? 0), lv: (s) => -(s.lv ?? 0),
      bond: (s) => -(s.bond ?? 0), np: (s) => -(s.np ?? 0),
    }[sort];
    return list.sort((a, b) => by(a) - by(b) || (a.no ?? 1e6) - (b.no ?? 1e6));
  }, [p, text, cls, rarity, sort]);
  return html`
    <section class="k-card pf-fill">
      <header>
        ${groups ? html`
          <div class="k-seg pf-copy-mode" role="group" aria-label=${t('profile.view.servants')}>
            <button type="button" class=${showCopies ? '' : 'is-on'} aria-pressed=${String(!showCopies)}
                    onClick=${() => setCopies(false)}>${t('profile.copies.all')}</button>
            <button type="button" class=${showCopies ? 'is-on' : ''} aria-pressed=${String(showCopies)}
                    onClick=${() => setCopies(true)}>${t('profile.copies.mode', { n: groups.length })}</button>
          </div>` : html`<h2>${t('profile.view.servants')}</h2>`}
        ${showCopies ? html`
          <span class="pf-copy-time">${t('profile.copies.source', { at: String(p.dump.at || '—').replace('T', ' ') })}</span>`
          : html`
        <small class="k-num k-grow">${t('profile.shown', { n: rows.length, total: p.servants.length })}</small>
        <${Search} value=${text} onChange=${setText} />
        <select class="k-field pf-sort" value=${sort} onChange=${(e) => setSort(e.currentTarget.value)} aria-label=${t('profile.sort')}>
          ${SORTS.map((s) => html`<option value=${s}>${t('profile.sort.' + s)}</option>`)}
        </select>`}
      </header>
      ${showCopies ? html`
        <div class="pf-scroll pf-copies">
          <p>${t('profile.copies.hint')}</p>
          ${groups.length ? html`<div class="pf-copy-grid">
            ${groups.map(group => html`<${CopyGroup} group=${group} />`)}
          </div>` : html`<p>${t('profile.copies.none')}</p>`}
        </div>` : html`
      <${Chips} label=${t('profile.class')} value=${cls} onChange=${setCls}
                values=${classes.map((c) => [c, word('profile.cls.', c)])} />
      <${Chips} label=${t('profile.rarity')} value=${rarity} onChange=${setRarity} values=${rarities(p.servants)} />
      <div class="pf-scroll"><div class="pf-grid pf-svts">
      ${rows.map((s) => html`
        <div class=${'pf-card r' + (s.rarity ?? 0) + (s.grand ? ' is-grand' : '')} title=${servantTitle(s)}>
          <${Pic} src=${s.face} name=${s.name} />
          ${s.grand && html`<span class="pf-crown" aria-label=${t('profile.svt.grand')}>✦</span>`}
          <span class="pf-np">${t('profile.svt.npShort', { n: s.np ?? '-' })}</span>
          ${s.bond > 0 && html`<span class="pf-bond">${s.bond}</span>`}
          <span class="pf-foot">
            <b>${t('profile.svt.lv', { n: s.lv ?? '-' })}</b>
            <span>${(s.skills || []).map((v) => v ?? '-').join('/')}</span>
          </span>
        </div>`)}
      </div></div>`}
    </section>`;
}

// ------------------------------------------------------------- 礼装 / 纹章
function Kinds({ rows, total, mlb = false }) {
  const [text, setText] = useState('');
  const [rarity, setRarity] = useState(null);
  const [onlyMlb, setOnlyMlb] = useState(false);
  const shown = rows.filter((r) => matches(r, text) && (rarity === null || r.rarity === rarity) && (!onlyMlb || r.mlb));
  const copies = rows.reduce((n, r) => n + r.n, 0);
  return html`
    <section class="k-card pf-fill">
      <header>
        <h2>${t(mlb ? 'profile.view.ces' : 'profile.view.ccs')}</h2>
        <small class="k-num k-grow">${t('profile.kindsOf', { n: rows.length, total, copies })}</small>
        ${mlb && html`<label class="k-sw"><small>${t('profile.onlyMlb')}</small>
          <input type="checkbox" checked=${onlyMlb} onChange=${(e) => setOnlyMlb(e.currentTarget.checked)} /><i></i></label>`}
        <${Search} value=${text} onChange=${setText} />
      </header>
      <${Chips} label=${t('profile.rarity')} value=${rarity} onChange=${setRarity} values=${rarities(rows)} />
      <div class="pf-scroll"><div class=${'pf-grid' + (mlb ? ' pf-ces' : ' pf-ccs')}>
      ${shown.map((r) => html`
        <div class=${'pf-card r' + (r.rarity ?? 0) + (r.mlb ? ' is-mlb' : '')}
             title=${[r.name, t('profile.copies', { n: r.n }), r.mlb ? t('profile.mlbCopies', { n: r.mlb }) : '',
                      r.equipped ? t('profile.equipped', { n: r.equipped }) : ''].filter(Boolean).join('\n')}>
          <${Pic} src=${r.face} name=${r.name} />
          ${r.mlb > 0 && html`<span class="pf-mlb">${t('profile.mlb')}</span>`}
          ${r.n > 1 && html`<span class="pf-count">×${r.n}</span>`}
        </div>`)}
      </div></div>
    </section>`;
}

// ------------------------------------------------------------- 职阶星图
function StarMap({ b }) {
  const squares = b.squares.filter((s) => s[3] !== 'blank');
  if (!squares.length) return null;
  const xs = squares.map((s) => s[1]);
  const ys = squares.map((s) => s[2]);
  const pad = 40;
  const box = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + 2 * pad,
    Math.max(...ys) - Math.min(...ys) + 2 * pad];
  const at = new Map(b.squares.map((s) => [s[0], s]));
  const lit = new Set(b.lit);
  const opened = new Set(b.opened);
  const on = (s) => s[3] === 'start' || lit.has(s[0]);
  const r = Math.max(box[2], box[3]) / 70;
  return html`
    <svg class="pf-map" viewBox=${box.join(' ')} role="img" aria-label=${t('profile.boardDone', { done: b.done, total: b.total })}>
      ${b.lines.map(([a, c]) => {
        const p = at.get(a);
        const q = at.get(c);
        if (!p || !q) return null;
        return html`<line x1=${p[1]} y1=${p[2]} x2=${q[1]} y2=${q[2]} class=${on(p) && on(q) ? 'on' : ''} stroke-width=${r / 2.5} />`;
      })}
      ${squares.map((s) => html`
        <circle cx=${s[1]} cy=${s[2]} r=${s[3] === 'start' ? r * 1.5 : s[4] ? r * 1.25 : r}
                class=${[on(s) ? 'on' : '', s[4] ? 'lock' : '', s[4] && opened.has(s[0]) ? 'open' : '', s[3]].join(' ')} />`)}
    </svg>`;
}

function Boards({ p }) {
  const card = (b) => html`
    <section class="k-card pf-board">
      <header>
        <${Pic} src=${b.icon} name="" cls="pf-board-icon" />
        <h2 class="k-grow">${b.name}</h2>
        <small class=${'k-num' + (b.done >= b.total && b.total ? ' is-full' : '')}>${b.done} / ${b.total}</small>
      </header>
      <${StarMap} b=${b} />
      <span class="k-track"><i style=${`width: ${b.total ? (b.done / b.total) * 100 : 0}%`}></i></span>
      ${b.locks > 0 && html`<small class="pf-locks">${t('profile.locks', { n: b.locksOpen, total: b.locks })}</small>`}
    </section>`;
  const grand = p.boards.filter((b) => b.grand);
  return html`
    <div class="pf-boards">${p.boards.filter((b) => !b.grand).map(card)}</div>
    ${grand.length > 0 && html`
      <h3 class="pf-group is-page">${t('profile.grandBoards')}</h3>
      <div class="pf-boards">${grand.map(card)}</div>`}`;
}

// ------------------------------------------------------------- 抽卡概率
const held = (p) => ({
  quartz: p?.currency.find((c) => c.key === 'stone')?.n ?? 0,
  tickets: p?.items.tickets.find((i) => i.id === 4001)?.n ?? 0,
});
const whole = (text) => Math.max(0, Math.floor(Number(text) || 0));

const pct = (n, of) => (of ? ((n / of) * 100).toFixed(2) : '—') + '%';

/** The account's 5★ rate, large, styled by how it reads against the banner rate. */
function RateHero({ got, draws: n, base }) {
  if (!(n > 0)) return null;
  const rate = (got / n) * 100;
  const tier = rateTier(rate, base);
  return html`
    <div class=${'pf-hero is-' + tier} role="group" aria-label=${t('profile.luck.yours')}>
      <div class="pf-hero-text">
        <span>${t('profile.luck.yours')}</span>
        <b class="k-num">${rate.toFixed(2)}<small>%</small></b>
        <small>${t('profile.luck.base', { rate: base, x: (rate / base).toFixed(2) })}</small>
      </div>
      <span class="pf-hero-tier">${t('profile.luck.tier.' + tier)}</span>
    </div>`;
}

/**
 * The account's own 5★ servant rate, counted and corrected as Chaldea's guide
 * says (docs.chaldea.center/guide/import_https/gacha_stat): lucky bags and the
 * free 5★ selectors claimed that the collection counts come off what was obtained.
 */
function Luck({ s }) {
  const [claimed, setClaimed] = useState(() => Object.fromEntries(s.freeSsr.map((key) => [key, true])));
  const free = s.freeSsr.filter((key) => claimed[key]).length;
  const got = Math.max(0, s.got - s.luckyBags - free);
  const tail = odds(s.draws, s.rate, got);
  const ge = tail.length ? tail[tail.length - 1].ge : null;
  const tile = (label, n, sub) => html`
    <div class="pf-cur"><div class="pf-cur-text"><span>${label}</span><b class="k-num">${n}</b>${sub && html`<small>${sub}</small>`}</div></div>`;

  return html`
    <section class="k-card pf-luck">
    <header><h2>${t('profile.luck.title')}</h2></header>
    <${RateHero} got=${got} draws=${s.draws} base=${s.rate} />
    <div class="pf-currency is-three">
      ${tile(t('profile.luck.draws'), num(s.draws), t('profile.luck.banners', { n: s.banners }))}
      ${tile(t('profile.luck.got'), html`${num(got)} <small class="pf-rate">${pct(got, s.draws)}</small>`,
             t('profile.luck.minus', { raw: num(s.got), bags: s.luckyBags, free }))}
      ${tile(t('profile.luck.bags'), (s.unknownBanners ? '≥' : '=') + s.luckyBags,
             s.unknownBanners ? t('profile.luck.unknown', { n: s.unknownBanners }) : null)}
    </div>
    ${s.freeSsr.length > 0 && html`
      <div class="pf-free">
        <small>${t('profile.luck.freeTitle')}</small>
        ${s.freeSsr.map((key) => html`
          <label class="k-sw pf-line"><span class="k-grow">${t('profile.luck.free.' + key)}</span>
            <input type="checkbox" checked=${Boolean(claimed[key])}
                   onChange=${(e) => setClaimed({ ...claimed, [key]: e.currentTarget.checked })} /><i></i></label>`)}
      </div>`}
    ${!s.freeKnown && html`<p class="pf-warn">${t('profile.luck.freeUnknown')}</p>`}
    ${ge !== null && html`<p class="pf-result">${t('profile.luck.vs', {
      rate: s.rate, draws: num(s.draws), e: expectation(s.draws, s.rate).toFixed(1), n: num(got), p: fmt(ge) })}</p>`}
    ${!s.known && html`<p class="pf-warn">${t('profile.luck.noLists')}</p>`}
    <p class="k-note">${t('profile.luck.how')}</p>
    </section>`;
}

function Gacha({ p }) {
  const start = p ? held(p) : { quartz: 504, tickets: 0 };            // no account: Chaldea's 168 draws' worth
  const [quartz, setQuartz] = useState(String(start.quartz));
  const [tickets, setTickets] = useState(String(start.tickets));
  const [preset, setPreset] = useState(PRESETS[0].key);
  const [custom, setCustom] = useState('0.8');
  const edited = useRef(false);
  useEffect(() => {                     // another account: its numbers, unless they were typed over
    if (p && !edited.current) { setQuartz(String(held(p).quartz)); setTickets(String(held(p).tickets)); }
  }, [p]);
  const type = (set) => (e) => { edited.current = true; set(e.currentTarget.value); };
  const rate = preset === 'custom' ? Number(custom) : PRESETS.find((r) => r.key === preset).rate;
  const okRate = rate > 0 && rate < 100;
  const d = draws(whole(quartz), whole(tickets));
  const fill = () => { edited.current = false; setQuartz(String(held(p).quartz)); setTickets(String(held(p).tickets)); };
  return html`
    <div class=${'pf-split' + (p?.summons?.draws > 0 ? ' is-even' : ' is-one')}>
    ${p?.summons?.draws > 0 && html`<${Luck} s=${p.summons} />`}
    <section class="k-card pf-calc">
      <header><h2 class="k-grow">${t('profile.gacha.calc')}</h2>
        ${p && html`<button type="button" class="k-btn small plain" onClick=${fill}>${t('profile.gacha.mine')}</button>`}</header>
      <label class="pf-line"><span class="k-grow">${t('profile.gacha.rate')}</span>
        ${preset === 'custom' && html`
          <input class="k-field pf-num" inputmode="decimal" value=${custom} aria-label=${t('profile.gacha.custom')} onInput=${(e) => setCustom(e.currentTarget.value)} />
          <span class=${okRate ? 'pf-unit' : 'pf-warn'}>${okRate ? '%' : t('profile.gacha.badRate')}</span>`}
        <select class="k-field pf-rate-pick" value=${preset} onChange=${(e) => setPreset(e.currentTarget.value)}>
          ${PRESETS.map((r) => html`<option value=${r.key}>${t('profile.gacha.preset.' + r.key)} (${r.rate}%)</option>`)}
          <option value="custom">${t('profile.gacha.custom')}</option>
        </select>
      </label>
      <label class="pf-line"><span class="k-grow">${t('profile.cur.stone')}</span>
        <input class="k-field pf-num" inputmode="numeric" value=${quartz} onInput=${type(setQuartz)} /></label>
      <label class="pf-line"><span class="k-grow">${t('profile.gacha.tickets')}</span>
        <input class="k-field pf-num" inputmode="numeric" value=${tickets} onInput=${type(setTickets)} /></label>
      <p class="pf-result pf-gacha-sum">${t('profile.gacha.sum', {
        quartz: num(d.quartz), tickets: num(d.tickets), total: num(d.total), x11: d.x11, left: d.left,
        packs: d.packs.toPrecision(4), e: okRate ? expectation(d.total, rate).toPrecision(4) : '?' })}</p>
      <p class="k-note">${t('profile.gacha.how')}</p>
    </section>
    </div>`;
}

const Ces = ({ p }) => html`<${Kinds} rows=${p.ces} total=${p.totals.ces} mlb=${true} />`;
const Ccs = ({ p }) => html`<${Kinds} rows=${p.ccs} total=${p.totals.ccs} />`;
const SHOWN = { overview: Overview, items: Items, servants: Servants, ces: Ces, ccs: Ccs, boards: Boards, gacha: Gacha };

// ------------------------------------------------------------- the page
/** Puts the bar's tabs on a row of their own (.is-two) when one row can't hold it all: how wide it is
    goes by the language, the account's name and 取消, so it is measured. */
function useTwoRows() {
  const bar = useRef(null);
  const fit = () => {
    const el = bar.current;
    if (!el) return;
    el.classList.remove('is-two');
    const end = el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight);
    el.classList.toggle('is-two', el.lastElementChild.getBoundingClientRect().right > end + .5);
  };
  useLayoutEffect(fit);
  useEffect(() => {
    const seen = new ResizeObserver(fit);
    seen.observe(bar.current);
    return () => seen.disconnect();
  }, []);
  return bar;
}

export function ProfilePage() {
  const bar = useTwoRows();
  const accounts = store.state.value.accounts ?? {};
  const list = accounts.accounts || [];
  const active = list.find((a) => a.id === accounts.activeId);
  const stamp = active?.lastImport?.at ?? '';
  const [p, setP] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [acquireBusy, setAcquireBusy] = useState(false);
  const [view, setView] = useState('overview');
  const acquisition = store.state.value.acquisition ?? null;
  const acquiring = acquisition?.status === 'running';
  // one that started by itself tells its steps in the banner over every page (components/shell.js), right over this line
  const acquireMsg = acquiring && acquisition.auto ? null : acquireText(acquisition, t, accounts.activeId, list);
  // on the device the title bar shows; how it goes comes in the store's acquisition, shown under the bar
  const acquire = async () => {
    const id = currentDevice.value?.id;
    setAcquireBusy(true);
    try { await call('sniff.acquire', id ? { id } : {}); } finally { setAcquireBusy(false); }
  };
  const asked = useRef(0);              // only the newest load is shown (a switch can overtake one)
  const shownFor = useRef(null);        // the account p belongs to
  const load = async (refresh = false) => {
    const n = ++asked.current;
    setBusy(true);
    try {
      const got = await call('userdata.get', { refresh });
      if (n === asked.current) { if(got?.parsedOnly)setView(old=>got.availableViews.includes(old)||NEEDS_NO_DUMP.has(old)?old:'servants'); setP(got); setError(null); }
    } catch (e) {
      if (n === asked.current) { setP(null); setError(e); }
    } finally {
      if (n === asked.current) setBusy(false);
    }
  };
  useEffect(() => {
    if (shownFor.current !== accounts.activeId) {     // another account: don't show the last one's data meanwhile
      shownFor.current = accounts.activeId;
      setP(null);
      setError(null);
    }
    load();
  }, [accounts.activeId, stamp]);
  const pick = async (id) => {
    if (!id || id === accounts.activeId) return;
    setSwitching(true);
    try { await call('accounts.switch', { id }); } finally { setSwitching(false); }
  };

  const counts = p && {
    overview: p.account.name || '', items: t('profile.kinds', { n: ITEM_GROUPS.reduce((n, g) => n + p.items[g].length, 0) }),
    servants: `${p.servants.length} / ${p.totals.servants}`, ces: `${p.ces.length} / ${p.totals.ces}`,
    ccs: `${p.ccs.length} / ${p.totals.ccs}`, boards: t('profile.boardsN', { n: p.boards.length }),
  };
  const View = SHOWN[view];
  const source = p ? t('profile.from', { file: p.dump.file, at: String(p.dump.at).replace('T', ' ') }) : null;
  return html`
    <section class="page k-page pf is-enter">
      <header class="k-bar pf-bar" ref=${bar}>
        <h1>${t('nav.profile')}</h1>
        ${list.length > 1
          ? html`<${MenuButton} className="k-btn pop" disabled=${switching} title=${t('profile.switchAccount')}
              items=${list.map((a) => ({ label: a.name + (a.userName ? ' · ' + a.userName : ''), mark: a.id === accounts.activeId ? '✓' : '',
                                         onClick: () => run(pick(a.id)) }))}><span class="pf-account">${active?.name ?? '—'}</span></${MenuButton}>`
          : active && html`<small>${t('profile.account', { name: active.name })}</small>`}
        <span class="k-grow"></span>
        <nav class="pf-tabs" aria-label=${t('nav.profile')}>
          ${VIEWS.filter(id=>!p?.parsedOnly || p.availableViews.includes(id) || NEEDS_NO_DUMP.has(id)).map((id) => html`
            <button type="button" class=${view === id ? 'is-on' : ''} aria-pressed=${String(view === id)}
                    title=${counts?.[id] || null} onClick=${() => setView(id)}>${t('profile.view.' + id)}</button>`)}
        </nav>
        <span class="k-grow"></span>
        <div class="pf-acquire">
          <button type="button" class="k-btn primary" disabled=${acquireBusy || acquiring}
                  aria-busy=${String(acquiring)} onClick=${() => run(acquire())}>${acquireLabel(acquisition, t)}</button>
          ${canCancel(acquisition) && html`<button type="button" class="k-btn small plain" onClick=${() => run(call('sniff.acquireCancel', {}))}>${t('profile.acquire.cancel')}</button>`}
          <label class="k-sw" title=${t('settings.autoAcquireHint')}>
            <span>${t('profile.acquire.auto')}</span>
            <input type="checkbox" checked=${store.state.value.settings?.autoAcquire === true}
                   onChange=${(e) => run(call('settings.update', { autoAcquire: e.currentTarget.checked }))} /><i></i>
          </label>
        </div>
        <button type="button" class="k-btn plain" disabled=${busy} title=${source} onClick=${() => load(true)}>${t('profile.refresh')}</button>
      </header>
      ${acquireMsg && html`<p class=${'pf-acquire-msg is-' + acquireMsg.kind} role="status" aria-live="polite">${acquireMsg.text}</p>`}
      ${acquisition?.warning && html`<p class="pf-acquire-msg is-error" role="alert">${t(acquisition.warning)}</p>`}
      <div class="k-body pf-body" key=${view}>
        ${p?.parsedOnly && html`<div class="en-note">${t('profile.snapshotHint')}</div>`}
        ${p && !p.named && html`<p class="pf-banner">${t('profile.unnamed')}</p>`}
        ${busy && !p && !NEEDS_NO_DUMP.has(view) && html`<p class="pf-none">${t('profile.loading')}</p>`}
        ${error && !NEEDS_NO_DUMP.has(view) && html`
          <div class="pf-none">
            <p>${error.key === 'error.userdata.none' ? t('profile.noDump') : errText(error)}</p>
            ${error.key === 'error.userdata.none' && html`<a class="k-btn primary" href="#/settings">${t('profile.goImport')}</a>`}
          </div>`}
        ${(p || NEEDS_NO_DUMP.has(view)) && html`<${View} p=${p} />`}
        ${p && view === 'overview' && html`<p class="k-note pf-source">${source}</p>`}
      </div>
    </section>`;
}
