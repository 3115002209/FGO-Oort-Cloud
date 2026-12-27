// 羁绊, ported from BBchannel·Witch: bond points per run for a party, the best
// placement of bond CEs (最大羁绊), and the points / runs left to each
// servant's top bond level.  The program keeps the settings (config/bond.json)
// and does the arithmetic (witchalice_app/bond.py); this page sends the whole
// settings after each change and draws what comes back.
// Laid out in the new look (styles/kit.css, styles/bond.css): a tool bar, the
// quest's options, the party as a table, what 最大羁绊 may draw on (the candidates,
// and the owned CEs, which open in a dialog), then 最大羁绊 and its ranking.
// The account's login data (用户数据) excludes the servants it doesn't own and fills
// 当前羁绊; a farming run's results fill 当前羁绊 too (the program does both and the
// page reloads on bondProgress).
import { useEffect, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { notice, run, store, t } from '../core/app.js';
import { faceUrl, formArt, reloadTables, servantOf, table } from '../core/resources.js';
import { stagesText } from '../core/sim/forms.js';
import { CE_KINDS, FAVORITES, ceEntry, ceFaceUrl, ceKind, ceLibrary, ceMatches, ceNote, ceTip as libTip, favoriteKey, onlyText, reloadCeLibrary } from '../core/celib.js';
import { Modal } from '../components/modal.js';
import { CePicker as SharedPicker, dropFavorite } from '../components/cepicker.js';
import { ServantPicker, servantList } from '../components/servant-picker.js';
import { chosenTeam } from '../core/current.js';
import { editTeam, openTeam, teamFileOf, teamState, unsavedTeam } from '../core/teamfile.js';

const SERVERS = ['CH', 'CNTW', 'JP'];
// the shared CE kinds (core/celib.js, as the 出击 / 编队 CE picker sorts them), then 自定义
const KINDS = ['all', FAVORITES, ...CE_KINDS, 'custom'];
const kindLabel = (k) => t(k === 'all' || k === 'custom' ? 'bond.kind.' + k : 'ce.kind.' + k);
const st = signal(null);            // {static, settings, rows, total, partyCost, maxed}
const best = signal(null);          // the last 最大羁绊 result, {stale} once settings change
const busy = signal('');            // which server call is running
const info = signal(null);          // {key, detail}: what the last call found, shown under the head
const pos = (i) => t(i < 3 ? 'bond.front' : 'bond.back', { n: i + 1 });
const pct = (permille) => `${permille >= 0 ? '+' : ''}${(permille / 10).toFixed(1).replace(/\.0$/, '')}%`;
const num = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US'));

// ------------------------------------------------------------- talking to the program
function apply(res) {
  st.value = { ...st.value, ...res, static: res.static ?? st.value?.static };
}

let timer = null;
function save(now) {
  clearTimeout(timer);
  const send = () => run(call('bond.save', { settings: st.value.settings }).then(apply));
  if (now) send(); else timer = setTimeout(send, 250);
}

/** Change the settings: fn(settings copy).  Any change dates the 最大羁绊 list unless `keep`. */
function change(fn, now = true, keep = false) {
  const settings = structuredClone(st.value.settings);
  fn(settings);
  st.value = { ...st.value, settings };
  if (!keep && best.value) best.value = { ...best.value, stale: true };
  save(now);
}

async function busyCall(tag, promise) {
  busy.value = tag;
  try { return await promise; } finally { if (busy.value === tag) busy.value = ''; }
}

// ------------------------------------------------------------- lookups
function data() {
  const res = store.state.value.resources;
  return table(st.value?.settings.server ?? 'CH', Boolean(res?.ok));
}
const ceById = (id) => st.value.static.ces.find((c) => c.id === id);
const customByKey = (key) => st.value.settings.customs.find((c) => c.key === key);
// 冠位战's class group: the one chosen, else the party's Grand servant's (the program works it out)
// 终章柱子战 (settings.pillar): Grand servants of any class, so no class to keep to
const grandTarget = () => (st.value.settings.grand && !st.value.settings.pillar
  ? st.value.static.grandClasses.find(([key]) => key === (st.value.settings.grandClass || st.value.grandTarget)) ?? null : null);

// Names, pictures and hovers come from the shared CE library (core/celib.js), the same as
// the CE pickers of 出击 / 编队; the page's own data (static.ces) is for the bond sums.
const server = () => st.value?.settings.server ?? 'CH';
const lib = () => ceLibrary(server());
const entryOf = (ce) => (ce === null || ce === undefined || String(ce).startsWith('custom:') ? null : ceEntry(lib(), Number(ce)));

/** A CE place's hover: its name, and its effect and trait conditions. */
function ceTip(ce) {
  const e = entryOf(ce);
  return e ? libTip(t, lib(), e) : ceName(ce);
}

function ceName(ce) {
  if (ce === null || ce === undefined) return t('bond.noCe');
  if (String(ce).startsWith('custom:')) return customByKey(ce)?.name ?? t('bond.custom');
  return entryOf(ce)?.name ?? ceById(ce)?.name ?? `#${ce}`;
}

function CeImg({ ce, cls = 'bond-ce-img' }) {
  const [broken, setBroken] = useState(null);
  if (ce === null || ce === undefined) return html`<span class=${cls + ' is-none'} aria-hidden="true"></span>`;
  if (String(ce).startsWith('custom:')) return html`<span class=${cls + ' is-custom'} aria-hidden="true">${t('bond.customMark')}</span>`;
  const url = ceFaceUrl(server(), entryOf(ce) ?? { id: Number(ce) });
  return url && broken !== url
    ? html`<img class=${cls} src=${url} alt="" loading="lazy" onError=${() => setBroken(url)} />`
    : html`<span class=${cls + ' is-custom'} aria-hidden="true">CE</span>`;
}

/** The form an option's place `i` counts its servant in: the option's own servant's, else the slot's. */
const formIn = (opt, i) => (opt.slots[i].name !== undefined ? opt.slots[i].form : st.value.settings.slots[i].form);

/** `svt`'s face in the form a slot counts it in: its key (bond.py build_forms: a3 is limit 3, c11 a costume; paladin:
 *  玛修's 圣骑士, 17); none, or one with no picture known: the first. */
function formFace(svt, form) {
  const limit = form === 'paladin' ? 17 : Number(/^[ac](\d+)$/.exec(form ?? '')?.[1] ?? 0);
  return faceUrl(svt, formArt(svt, limit) ?? 1);
}

function Face({ name, form = null, cls = 'bond-face' }) {
  const s = servantOf(data(), name);
  return s ? html`<img class=${cls || null} src=${formFace(s, form)} alt="" loading="lazy" />` : html`<span class=${(cls ? cls + ' ' : '') + 'bond-face-empty'} aria-hidden="true"></span>`;
}

/** The CEs a place can wear.  `worn`: also the shared CE library's CEs with no bond effect,
 * under their kind (掉落加成 / 普通礼装: +0, their COST counted), which only the CE picker
 * offers; 最大羁绊 and 我的羁绊礼装 (its pool) never take them.  The same CEs as the program's
 * ce_library.no_bond. */
function allTiles(worn = false) {
  const s = st.value;
  const bondIds = new Set(s.static.ces.map((c) => c.id));
  const none = worn
    ? (lib()?.ces ?? []).filter((e) => e.strip && !e.bond && e.category !== 'bond' && Number.isInteger(e.id) && !bondIds.has(e.id))
      .map((e) => ({ key: String(e.id), id: e.id, kind: ceKind(e), name: e.name, text: ceNote(t, lib(), e) || t('bond.noBondText'),
        value: '+0', note: e.note || t('bond.noBondText'), only: '' }))
    : [];
  return [
    ...s.settings.customs.map((c) => ({ key: c.key, kind: 'custom', name: c.name, custom: true,
      text: t('bond.customText', { rate: c.rate || 0, add: c.add ? ` +${c.add}` : '' }) + (c.cost ? ` · COST ${c.cost}` : ''),
      value: c.rate ? `+${c.rate}%` : `+${c.add || 0}` })),
    ...s.static.ces.map((c) => {
      const e = entryOf(c.id);
      return { key: String(c.id), id: c.id, kind: ceKind(e, null, c.kind), name: ceName(c.id), text: ceNote(t, lib(), e) || c.text, value: c.value,
        note: e?.note || e?.bond?.text || c.text, only: onlyText(t, lib(), e?.bond?.only ?? c.only) };
    }),
    ...none,
  ];
}

/** A quest read: its name and base bond, and the event it chose (one with bond bonuses: its bonus
 *  servants listed, as choosing it does) or cleared. */
const questText = (q) => {
  const e = q.eventPicked;
  const event = !e ? '' : !e.id ? ` · ${t('bond.eventCleared')}`
    : ` · ${t('bond.eventPicked')}${e.name} · ${e.servants?.length ? t('bond.eventFound') + e.servants.join('、') : t('bond.eventNone')}`;
  return `${q.name || ''} · ${q.bond}${event}`;
};

// ------------------------------------------------------------- head and options
// 从编队填充 / 应用到编队 work on the active team only (the one 出击 and 编队 show)
function Head({ team }) {
  const s = st.value;
  const when = s.static.updated ? new Date(s.static.updated * 1000).toISOString().slice(0, 10) : null;
  const fill = (file) => {
    if (!file) return;
    if (best.value) best.value = { ...best.value, stale: true };
    // a team saved with its quest also sets the quest (base bond, as 读取); one that can't be read is told
    run(call('bond.fill', { team: file }).then((res) => {
      apply(res);
      info.value = res.quest ? { key: 'bond.filledQuest', detail: questText(res.quest) } : { key: 'bond.filled', detail: null };
      if (res.questError) notice.value = { key: 'bond.questUnread', detail: res.questError };
    }));
  };
  // 应用到编队: the page's six places, their CEs and the support's place into the open team
  // (出击 shows it) as a change not saved yet: 撤销 / 放弃更改 take it back, 保存 keeps it
  const toTeam = (file) => run((async () => {
    await call('bond.save', { settings: s.settings });
    const open = teamState.peek();
    if (open.file !== file && unsavedTeam()) throw { key: 'bond.openUnsaved', detail: '' };
    if (open.file !== file || open.status === 'none' || open.status === 'reading') await openTeam(file, { choose: false });
    const now = teamState.peek();
    if (now.file !== file || !now.data) throw { key: now.error?.key ?? 'error.bond.noTeam', detail: now.error?.detail ?? file };
    const r = await call('bond.toTeam', { team: file, data: now.data });
    editTeam(() => r.data);
    const personal = (r.data.ces ?? []).flatMap((ce,i) =>
      r.data.server === 'CH' && ce && typeof ce === 'object' && i+1 !== r.data.supportPlace
        ? [`${pos(i)} ${ce.bond || '未指定'}`] : []);
    info.value = { key: 'bond.synced', detail: [r.name ?? r.file,
      personal.length ? '专属羁绊礼装 · ' + personal.join('、') : null].filter(Boolean).join(' · ') };
    st.value = await call('bond.state');        // partyCost after 应用到编队
  })());
  const update = () => busyCall('data', call('bond.updateData').then((res) => {
    const before = new Set(s.static.ces.map((c) => c.id));
    apply(res);
    reloadCeLibrary();                                  // new bond CEs and trait names: every page's CE list
    const added = res.static.ces.filter((c) => !before.has(c.id)).length;
    info.value = { key: added ? 'bond.updated.added' : 'bond.updated', detail: added ? String(added) : null };
  })).catch((err) => { notice.value = { key: err.key ?? 'error.bond', detail: err.detail }; });
  const progress = store.state.value.bondUpdate;
  const fraction = Math.round((progress?.fraction || 0) * 100);
  return html`
    <header class="k-bar">
      <h1>${t('nav.bond')}</h1>
      <select class="plain k-field" value=${s.settings.server} aria-label=${t('teams.server')}
              onChange=${(e) => change((x) => { x.server = e.currentTarget.value; })}>
        ${SERVERS.map((v) => html`<option value=${v}>${t('server.' + v)}</option>`)}
      </select>
      <small class="k-grow">${when ? t('bond.dataInfo', { region: s.static.region, n: s.static.ces.length, date: when }) : t('bond.noData')}</small>
      <button type="button" class="k-btn" disabled=${!team} title=${team ? t('bond.fillHint', { name: team.name }) : t('bond.noTeam')}
              onClick=${() => fill(team.file)}>${t('bond.fill')}</button>
      <button type="button" class="k-btn" disabled=${!team} title=${team ? t('bond.toTeamHint', { name: team.name }) : t('bond.noTeam')}
              onClick=${() => toTeam(team.file)}>${t('bond.toTeam')}</button>
      <button type="button" class="k-btn" disabled=${busy.value === 'data'} title=${t('bond.updateHint')} onClick=${update}>
        ${t(busy.value === 'data' ? 'bond.updating' : 'bond.update')}
      </button>
    </header>
    ${progress && html`
      <div class="bd-progress" role="progressbar" aria-valuenow=${fraction}>
        <span class="k-track"><i style=${`width: ${fraction}%`}></i></span>
        <span>${progress.text || ''}</span><b>${fraction}%</b>
      </div>`}`;
}

function QuestBar() {
  const s = st.value.settings;
  const [quest, setQuest] = useState(s.quest || '');
  useEffect(() => { setQuest(s.quest || ''); }, [s.quest]);      // 从编队填充 can set the quest
  const lookup = () => {
    if (!quest.trim()) return;
    busyCall('quest', call('bond.quest', { text: quest })).then((res) => {
      if (best.value) best.value = { ...best.value, stale: true };
      apply(res);
      info.value = { key: 'bond.questFound', detail: questText(res.quest) };
    }).catch((err) => { notice.value = { key: err.key ?? 'error.bond', detail: err.detail }; });
  };
  const pickEvent = (value) => busyCall('event', call('bond.event', { event: value ? Number(value) : null })).then((res) => {
    if (best.value) best.value = { ...best.value, stale: true };
    apply(res);
    info.value = value ? { key: res.eventServants.length ? 'bond.eventFound' : 'bond.eventNone', detail: res.eventServants.join('、') || null } : null;
  }).catch((err) => { notice.value = { key: err.key ?? 'error.bond', detail: err.detail }; });
  return html`
    <section class="k-card bd-opts">
      <label class="k-label"><span>${t('bond.base')}</span>
        <input class="plain k-field k-num" type="number" min="0" step="1" value=${s.base || ''} placeholder="0" style="width: 84px"
               onInput=${(e) => change((x) => { x.base = Number(e.currentTarget.value) || 0; }, false)} />
      </label>
      <div class="k-label"><span>${t('bond.quest')}</span>
        <input class="plain k-field" type="text" value=${quest} placeholder=${t('bond.questHint')} spellcheck="false" style="width: 176px"
               onInput=${(e) => setQuest(e.currentTarget.value)} onKeyDown=${(e) => { if (e.key === 'Enter') lookup(); }} />
        <button type="button" class="k-btn small" disabled=${busy.value === 'quest'} onClick=${lookup}>${t(busy.value === 'quest' ? 'bond.looking' : 'bond.lookup')}</button>
        ${s.questName && html`<span class="ell" title=${s.questName}>${s.questName}</span>`}
      </div>
      <label class="k-label"><span>${t('bond.event')}</span>
        <select class="plain k-field" value=${s.event ?? ''} disabled=${busy.value === 'event'} style="width: 170px" onChange=${(e) => pickEvent(e.currentTarget.value)}
                title=${(st.value.static.events || []).find((e) => e.id === s.event)?.name ?? ''}>
          <option value="">${t('bond.noEvent')}</option>
          ${(st.value.static.events || []).filter((e) => e.bonus !== false || e.id === s.event).map((e) => html`<option value=${e.id}>${e.name}（${e.unreleased ? `${t('bond.unreleased')} · JP ` : ''}${new Date(e.start * 1000).toISOString().slice(0, 7)}）</option>`)}
        </select>
      </label>
      <label class="k-label" title=${t(s.grand ? (s.pillar ? 'bond.pillarHint' : 'bond.grandHint') : 'bond.battleHint')}><span>${t('bond.battle')}</span>
        <select class="plain k-field" value=${s.grand ? (s.pillar ? 'pillar' : 'grand') : ''}
                onChange=${(e) => change((x) => { const v = e.currentTarget.value; x.grand = v !== ''; x.pillar = v === 'pillar'; })}>
          <option value="">${t('bond.battleNormal')}</option>
          <option value="grand">${t('bond.grand')}</option>
          <option value="pillar">${t('bond.pillar')}</option>
        </select>
      </label>
      ${s.grand && !s.pillar && html`
        <label class="k-label" title=${t('bond.grandClassHint')}><span>${t('bond.class')}</span>
          <select class="plain k-field" style="width: 190px" value=${s.grandClass} onChange=${(e) => change((x) => { x.grandClass = e.currentTarget.value; })}>
            <option value="">${t('bond.anyClass')}</option>
            ${st.value.static.grandClasses.map(([key, label, classes]) => html`
              <option value=${key} title=${classes.join(' / ')}>${key.startsWith('Extra') ? `${label}（${classes.join('、')}）` : label}</option>`)}
          </select>
        </label>`}
      <label class="k-sw" title=${t('bond.teapotHint')}>
        <input type="checkbox" checked=${Boolean(s.teapot)} onChange=${(e) => change((x) => { x.teapot = e.currentTarget.checked; })} /><i></i>
        ${t('bond.teapot')}
      </label>
    </section>`;
}

// ------------------------------------------------------------- CE picker
function CePicker({ i, field, onClose }) {
  const s = st.value.settings;
  const slot = s.slots[i];
  const grand = Boolean(s.grand && slot.grand);
  const current = slot[field] ?? null;
  const other = grand ? slot[field === 'ce' ? 'ce2' : 'ce'] ?? null : null;
  // a CE chosen by hand is no longer the one the program chose for the support (ceAuto)
  const choose = (ce) => { onClose(); change((x) => { x.slots[i][field] = ce; if (field === 'ce') x.slots[i].ceAuto = false; }); };
  // the shared picker (components/cepicker.js), as 出击 / 编队's: each CE's hover is the
  // one every page shows (name, effect, 仅限 〔traits〕)
  // deleting (asked twice, components/cepicker.js): a 自定义礼装 goes from the page's settings
  // (its owned entry and the places wearing it too), a CE of the CE library from the library
  const removeCustom = (key) => {
    change((y) => {
      y.customs = y.customs.filter((c) => c.key !== key);
      delete y.owned[key];
      y.slots.forEach((o) => { if (o.ce === key) o.ce = null; if (o.ce2 === key) o.ce2 = null; });
    });
    dropFavorite(key);
  };
  const removeLibrary = (name) => run(call('ces.delete', { name }).then(() => { reloadTables(); reloadCeLibrary(); }));
  const items = allTiles(true).map((x) => {
    const key = x.custom ? x.key : x.id;
    const entry = x.custom ? null : entryOf(x.id);
    const taken = other !== null && key === other;
    const tip = (entry ? libTip(t, lib(), entry) : `${x.name}\n${x.text}`) + (taken ? `\n${t('bond.ceTaken')}` : '');
    return { key, name: x.name, kind: x.kind, entry, face: x.custom ? null : ceFaceUrl(server(), entry ?? { id: x.id }),
      mark: x.custom ? t('bond.customMark') : null, value: x.value, note: x.note ?? x.text, only: x.only, tip,
      favKey: favoriteKey(entry ?? (x.custom ? null : { id: x.id }), x.custom ? x.key : null),
      onDelete: x.custom ? () => removeCustom(x.key) : entry?.strip ? () => removeLibrary(entry.name) : null,
      deleteText: t(x.custom ? 'ce.deleteCustomConfirm' : 'ce.deleteConfirm', { name: x.name }),
      disabled: taken, badge: taken ? t('bond.ceTakenShort') : null };
  });
  const title = `${pos(i)} · ${slot.name}${slot.support ? ` · ${t('bond.support')}` : ''}${grand ? ` · ${t(field === 'ce' ? 'bond.ceNormal' : 'bond.ceReward')}` : ''}`;
  return html`
    <${Modal} title=${title} onClose=${onClose} wide=${true}
      actions=${html`<span class="hint muted">${t(field === 'ce2' ? 'bond.ceNoteReward' : 'bond.ceNote')}</span><span class="grow"></span><button class="btn" onClick=${onClose}>${t('bond.close')}</button>`}>
      <${SharedPicker} items=${() => items} kinds=${KINDS} label=${kindLabel} current=${current}
        none=${{ name: t('bond.noCe'), hint: t('bond.noCeHint') }} placeholder=${t('bond.searchCe')}
        match=${(x, q) => ceMatches(x.entry, q, x.name)} empty=${() => t('bond.noMatch')} onPick=${(x) => choose(x.key)}
        tools=${(setSpot) => html`<button class="btn" aria-pressed=${current === null} onMouseEnter=${() => setSpot(null)} onClick=${() => choose(null)}>${t('bond.wearNone')}</button>`} />
    </${Modal}>`;
}

function KindChips({ tiles, active, onPick }) {
  return html`
    <div class="chips" role="group" aria-label=${t('bond.kinds')}>
      ${KINDS.map((k) => {
        const n = k === 'all' ? tiles.length : tiles.filter((x) => x.kind === k).length;
        return (k === 'all' || n > 0) && html`
          <button type="button" class=${'chip' + (active === k ? ' is-on' : '')} aria-pressed=${String(active === k)} onClick=${() => onPick(k)}>${kindLabel(k)} ${n}</button>`;
      })}
    </div>`;
}

// ------------------------------------------------------------- the party
function PartyTable({ openCe, openServant }) {
  const s = st.value.settings;
  const rows = st.value.rows;
  const missing = s.slots.some((slot, i) => slot.svtId && !slot.support && !(rows[i] || {}).growth);
  const fetchGrowth = () => busyCall('growth', call('bond.growth')).then(apply)
    .catch((err) => { notice.value = { key: err.key ?? 'error.bond', detail: err.detail }; });
  const over = Boolean(s.costLimit && st.value.partyCost > s.costLimit);
  return html`
    <section class="k-card bond-party">
      <header>
        <h2>${t('bond.party')}</h2>
        <span class=${'k-pill' + (over ? ' bad' : '')} title=${t('bond.costHint')}>COST ${st.value.partyCost}${s.costLimit ? ' / ' + s.costLimit : ''}</span>
        <span class="k-grow"></span>
        ${missing && html`<button type="button" class="k-btn small" disabled=${busy.value === 'growth'} title=${t('bond.growthHint')} onClick=${fetchGrowth}>
          ${t(busy.value === 'growth' ? 'bond.fetching' : 'bond.growth')}</button>`}
      </header>
      <div class=${'bond-table' + (s.grand ? ' is-grand' : '')} role="table">
        <div class="bond-row is-head" role="row">
          <span>${t('bond.place')}</span><span>${t('bond.servant')}</span><span>${t('bond.ce')}</span>
          <span title=${t('bond.eventBonusHint')}>${t('bond.eventBonus')}</span><span>${t('bond.perRun')}</span>
          <span title=${t('bond.nowHint')}>${t('bond.now')}</span><span title=${t('bond.nextHint')}>${t('bond.toNext')}</span><span title=${t('bond.toMaxHint')}>${t('bond.toMax')}</span>
        </div>
        ${s.slots.map((slot, i) => html`<${PartyRow} slot=${slot} i=${i} row=${rows[i] || {}} openCe=${openCe} openServant=${openServant} />`)}
      </div>
      <div class="bd-total"><span>${t('bond.total')}</span><b>${num(st.value.total)}</b></div>
    </section>`;
}

function PartyRow({ slot, i, row, openCe, openServant }) {
  const s = st.value.settings;
  const grandHere = Boolean(s.grand && slot.grand && slot.name);
  const svt = servantOf(data(), slot.name);
  const only = grandTarget();
  const bonus = s.eventBonus[String(slot.svtId)] || {};
  const setBonus = (field, value) => change((x) => {
    const key = String(slot.svtId);
    x.eventBonus[key] = { ...(x.eventBonus[key] || {}), [field]: Math.round((Number(value) || 0) * 10) };
  }, false);
  const prog = s.progress[String(slot.svtId)] || {};
  // typed by hand: what was taken from the login data or a run no longer applies
  const setProg = (field, value) => change((x) => { x.progress[String(slot.svtId)] = { level: prog.level || 0, next: prog.next ?? null, [field]: Number(value) || 0 }; }, false);
  const res = row.result;
  const forms = (st.value.static.forms || {})[String(slot.svtId)] || [];
  // 终章柱子战 fields 玛修 in 圣骑士 whatever is picked (bond.PILLAR_FORMS): shown, not changed
  const pillarForm = s.grand && s.pillar && !slot.support && forms.some((f) => f.key === 'paladin') ? 'paladin' : null;
  const target = (x) => (x ? html`<span class="bond-need"><b>${t('bond.runs', { n: num(x.runs) })}</b><em>${t('bond.points', { n: num(x.points) })}</em></span>` : html`<span class="hint">—</span>`);
  const cePick = (field) => html`
    <button type="button" class="bond-ce-pick" disabled=${!slot.name} onClick=${() => openCe(i, field)}
            title=${grandHere ? `${t(field === 'ce' ? 'bond.ceNormal' : 'bond.ceReward')} · ${ceTip(slot[field])}` : ceTip(slot[field])}>
      ${grandHere && html`<b class="bd-slot-kind">${t(field === 'ce' ? 'run.grandShort.normal' : 'run.grandShort.reward')}</b>`}
      ${slot.name && html`<${CeImg} ce=${slot[field]} />`}
      <span class="ell">${slot.name ? ceName(slot[field]) : '—'}</span><i aria-hidden="true">▾</i>
    </button>`;
  return html`
    <div class=${'bond-row' + (slot.support ? ' is-support' : '') + (slot.name ? '' : ' is-empty')} role="row">
      <span class="bond-pos"><span>${pos(i)}</span>
        ${slot.name && html`
          <span class="bond-toggles">
            <label class=${'bond-sup' + (slot.support ? ' is-on' : '')} title=${t(slot.support ? 'bond.supportOnHint' : 'bond.supportHint')}>
              <input type="radio" name="bond-support" checked=${Boolean(slot.support)}
                     onChange=${() => change((x) => {
                       // one Grand servant of one's own: the one that was stays, the old support's place isn't a second
                       // (终章柱子战: six in all, the program trims)
                       const own = x.slots.findIndex((o) => o.grand && o.name && !o.support);
                       x.slots.forEach((o, k) => { o.support = k === i; });
                       if (!x.pillar) x.slots.forEach((o, k) => { if (o.grand && !o.support && own >= 0 && k !== own) o.grand = false; });
                     })} />${t('bond.support')}
            </label>
            ${s.grand && html`
              <label class=${'bond-sup is-grand' + (slot.grand ? ' is-on' : '')}
                     title=${t(slot.grand ? 'bond.grandOnHint' : s.pillar ? 'bond.pillarSlotHint' : slot.support ? 'bond.grandSupportHint' : 'bond.grandSlotHint')}>
                <input type="checkbox" checked=${Boolean(slot.grand)}
                       onChange=${(e) => change((x) => {
                         const on = e.currentTarget.checked;
                         x.slots[i].grand = on;
                         // one of one's own: making another one moves it here (终章柱子战: up to six, any)
                         if (on && !x.slots[i].support && !x.pillar) x.slots.forEach((o, k) => { if (k !== i && !o.support) o.grand = false; });
                       })} />${t('bond.grandSlot')}
              </label>`}
          </span>`}
      </span>
      <span class="bond-svt">
        <button type="button" title=${t('bond.pickServant')} aria-label=${t('bond.pickServant')} onClick=${() => openServant(i)}>
          ${svt ? html`<img src=${formFace(svt, pillarForm || slot.form)} alt="" />` : html`<span class="bond-face-empty">+</span>`}
        </button>
        <span class="bond-svt-text">
          <button type="button" class="bond-svt-name" title=${t('bond.pickServant')} onClick=${() => openServant(i)}>${slot.name || t('bond.emptySlot')}</button>
          ${svt && only && !only[2].includes(svt.cls) && html`<em class="bond-off-class" title=${t('bond.offClassHint', { cls: svt.cls, target: only[1] })}>${t('bond.offClass', { target: only[1] })}</em>`}
          ${forms.length > 1 && html`
            <select class="bond-form" title=${t(pillarForm ? 'bond.pillarFormHint' : 'bond.formHint')} aria-label=${t('bond.form')}
                    disabled=${Boolean(pillarForm)}
                    onChange=${(e) => change((x) => { x.slots[i].form = e.currentTarget.value || null; })}>
              ${forms.map((f, k) => html`<option value=${k ? f.key : ''} selected=${(pillarForm || slot.form || forms[0].key) === f.key}>
                ${f.costume ? t('bond.costume') : f.stages ? t('form.ascension', { n: stagesText(f.stages) }) : f.label}${f.name ? ' · ' + f.name : ''}</option>`)}
            </select>`}
        </span>
      </span>
      <span class=${'bond-ce' + (grandHere ? ' is-grand' : '')}>
        <span class="bond-ce-line">
          ${cePick('ce')}
          ${slot.name && html`
            <label class="check" title=${t(slot.support ? 'bond.lockSupportHint' : 'bond.lockHint')}>
              <input type="checkbox" checked=${Boolean(slot.locked)} onChange=${(e) => change((x) => { x.slots[i].locked = e.currentTarget.checked; })} />${t('bond.lock')}
            </label>`}
        </span>
        ${grandHere && html`<span class="bond-ce-line">${cePick('ce2')}</span>`}
        ${grandHere && s.server === 'CH' && !slot.support && html`
          <small class="bd-personal" title="应用到编队时保留已选专属礼装，空位按本机冠位记录和礼装归属补齐。未核实的槽位保持为空。">
            <b class="bd-slot-kind">${t('run.grandShort.bond')}</b>专属礼装 · 应用时核对
          </small>`}
        ${slot.support && slot.name && !slot.grand && (slot.ce == null
          ? html`<span class="bond-ce-note is-warn">${t('bond.supportNoCe')}</span>`
          : slot.ceAuto && html`<span class="bond-ce-note" title=${t('bond.supportAutoHint')}>${t('bond.supportAuto')}</span>`)}
      </span>
      <span class="bond-event">
        ${slot.svtId && html`
          <input class="plain k-field" type="number" step="1" value=${bonus.self ? bonus.self / 10 : ''} placeholder=${t('bond.selfPct')} aria-label=${t('bond.selfPct')}
                 onInput=${(e) => setBonus('self', e.currentTarget.value)} />
          <input class="plain k-field" type="number" step="1" value=${bonus.party ? bonus.party / 10 : ''} placeholder=${t('bond.partyPct')} aria-label=${t('bond.partyPct')}
                 onInput=${(e) => setBonus('party', e.currentTarget.value)} />`}
      </span>
      <span class="bond-result">
        ${slot.support ? html`<span class="hint">${t('bond.supportNone')}</span>`
          : res?.maxed ? html`<span class="hint" title=${t('bond.maxedHint')}>${t('bond.maxed')}</span>`
          : res ? html`<b>${num(res.bond)}</b><em>${i < 3 ? t('bond.frontShort') + ' · ' : ''}${pct(res.rate)}${res.add ? ' +' + res.add : ''}</em>` : null}
      </span>
      <span class="bond-now">
        ${res && html`
          <select class="plain k-field" value=${Math.min(prog.level || 0, 15)} title=${t('bond.level')} aria-label=${t('bond.level')} onChange=${(e) => setProg('level', e.currentTarget.value)}>
            ${Array.from({ length: 16 }, (_, lv) => html`<option value=${lv}>Lv${lv}</option>`)}
          </select>`}
      </span>
      <span class="bond-next">
        ${res && html`
          <input class="plain k-field" type="number" min="0" step="1" value=${prog.next || ''} placeholder=${row.progress && row.progress.next ? num(row.progress.next.points) : t('bond.next')} title=${t('bond.nextHint')}
                 onInput=${(e) => setProg('next', e.currentTarget.value)} />
          ${row.progress ? (row.progress.next ? html`<b>${t('bond.runs', { n: num(row.progress.next.runs) })}</b>` : html`<span class="hint">—</span>`)
            : !row.growth ? html`<span class="hint">${t('bond.noGrowth')}</span>` : null}`}
      </span>
      <span title=${res && row.progress ? t('bond.toLevel', { n: row.progress.max.level }) : null}>${res && row.progress ? target(row.progress.max) : null}</span>
    </div>`;
}

function ServantDialog({ i, onClose }) {
  const s = st.value.settings;
  const slot = s.slots[i];
  // (自动: the Grand servant's own place picks from every class - it decides the class)
  const only = !s.grandClass && slot.grand && slot.name ? null : grandTarget();
  return html`
    <${Modal} title=${`${t('bond.pickServant')} · ${pos(i)}${only ? `（${only[1]}）` : ''}`} onClose=${onClose} width=${860}
      actions=${html`
        <button class="btn" onClick=${() => { onClose(); change((x) => { Object.assign(x.slots[i], { name: null, svtId: null, form: null, support: false, ce: null, locked: false }); }); }}>${t('bond.clearSlot')}</button>
        ${slot.name && html`<button class="btn" onClick=${() => { onClose(); change((x) => {
          const on = !x.slots[i].support;
          x.slots.forEach((o, k) => { o.support = k === i ? on : false; });
          // the support keeps the CE it has (locked); one with none isn't locked: 最大羁绊 chooses it
          if (on) x.slots[i].locked = x.slots[i].ce != null;
        }); }}>${t(slot.support ? 'bond.unsetSupport' : 'bond.setSupport')}</button>`}
        ${slot.name && !slot.support && html`<button class="btn" title=${t('bond.excludeThisHint')} onClick=${() => { onClose(); change((x) => {
          // 排除: out of the candidates (候选从者 lists it, ✕ there puts it back) and out of this place
          if (!x.disabledServants.includes(slot.name)) x.disabledServants = [...x.disabledServants, slot.name];
          Object.assign(x.slots[i], { name: null, svtId: null, form: null, ce: null, locked: false });
        }); }}>${t('bond.excludeThis')}</button>`}
        <span class="grow"></span><button class="btn" onClick=${onClose}>${t('bond.close')}</button>`}>
      <${ServantPicker} data=${data()} only=${only && only[2]} isOn=${(x) => x.name === slot.name}
        onPick=${(x) => { onClose(); change((y) => { if (y.slots[i].name !== x.name) Object.assign(y.slots[i], { name: x.name, form: null }); }); }} />
    </${Modal}>`;
}

// ------------------------------------------------------------- 最大羁绊
function Best() {
  const s = st.value.settings;
  const b = best.value;
  const [open, setOpen] = useState(new Set());
  const options = b.options || [];
  if (!options.length) return html`<p class="muted hint">${t('bond.noOption')}</p>`;
  const nameOf = (opt, i) => (opt.slots[i].name !== undefined ? opt.slots[i].name : s.slots[i].name);
  const applyOption = (opt) => {
    change((x) => {
      opt.slots.forEach((p, i) => {
        const slot = x.slots[i];
        // a newcomer, or one of the battle's class in place of one that isn't (冠位战)
        if (p.name && p.name !== slot.name && !slot.locked && !slot.support) {
          Object.assign(slot, { name: p.name, svtId: p.svtId ?? null, form: p.form || null, ce: p.ce, locked: false, support: false,
            grand: Boolean(p.grand), ce2: p.grand && 'ce2' in p ? p.ce2 : null });       // a Grand newcomer: its 报酬 CE
        } else if (slot.name && !slot.locked) Object.assign(slot, { ce: p.ce }, 'ce2' in p ? { ce2: p.ce2 } : {});
      });
    }, true, true);
    best.value = { ...b, before: opt.total };
  };
  const same = (opt) => opt.slots.every((p, i) => (nameOf(opt, i) || null) === (s.slots[i].name || null)
    && (p.name === undefined || !p.name || (p.form || null) === (s.slots[i].form || null))
    && (!s.slots[i].name || (p.ce === s.slots[i].ce && (!('ce2' in p) || p.ce2 === (s.slots[i].ce2 ?? null)))));
  const toggle = (k) => { const next = new Set(open); if (next.has(k)) next.delete(k); else next.add(k); setOpen(next); };
  return html`
    <div class=${'bond-best' + (b.stale ? ' is-stale' : '')}>
      <div class="row">
        ${b.stale && html`<b class="bond-stale">${t('bond.stale')}</b>`}
        <span class="hint">${t('bond.before', { n: num(b.before) })}</span>
        ${!s.base && html`<span class="hint">${t('bond.assumedBase', { n: b.base })}</span>`}
        ${b.partial && html`<span class="hint">${t('bond.partial')}</span>`}
        ${b.team && html`<span class="hint">· ${t('bond.newcomers')}</span>`}
      </div>
      <ol class="bond-rank">
        ${options.map((opt, k) => {
          const gain = opt.total - b.before;
          const current = same(opt);
          return html`
            <li class=${'bond-rank-row' + (current ? ' is-current' : '') + (open.has(k) ? ' is-open' : '')}>
              <span class="bond-rank-no">${k + 1}</span>
              <span class="bond-rank-total"><b>${num(opt.total)}</b>
                <em class=${gain > 0 ? 'bond-gain' : ''}>${current ? t('bond.current') : gain > 0 ? `+${num(gain)}` : gain < 0 ? num(gain) : t('bond.even')}</em></span>
              <span class="bond-rank-party">
                ${s.slots.map((slot, i) => {
                  const name = nameOf(opt, i);
                  if (!name) return null;
                  const p = opt.slots[i];
                  const res = opt.results[i];
                  const twin = 'ce2' in p;
                  const changed = p.ce !== slot.ce || (twin && p.ce2 !== (slot.ce2 ?? null));
                  const newcomer = name !== slot.name;
                  return html`
                    <span class=${'bond-rank-cell' + (slot.support ? ' is-support' : '') + (changed ? ' is-changed' : '') + (newcomer ? ' is-new' : '') + (twin ? ' is-grand' : '')}
                          title=${`${name}${slot.support ? ` · ${t('bond.support')}` : ''}\n${ceName(p.ce)}${twin ? `\n${ceName(p.ce2)}` : ''}\n${res ? num(res.bond) : t('bond.supportNone')}`}>
                      <${Face} name=${name} form=${formIn(opt, i)} cls="bond-rank-face" />
                      <${CeImg} ce=${p.ce} cls="bond-rank-ce" />
                      ${twin && html`<${CeImg} ce=${p.ce2} cls="bond-rank-ce" />`}
                      <em>${res ? (res.maxed ? t('bond.maxed') : num(res.bond)) : t('bond.support')}</em>
                    </span>`;
                })}
              </span>
              <span class="bond-rank-acts">
                <button type="button" class="k-link" aria-expanded=${open.has(k)} onClick=${() => toggle(k)}>${t(open.has(k) ? 'bond.less' : 'bond.detail')}</button>
                <button type="button" class="k-btn small" disabled=${current || b.stale} onClick=${() => applyOption(opt)}>${t(current ? 'bond.applied' : 'bond.apply')}</button>
              </span>
            </li>
            ${open.has(k) && html`<li class="bond-rank-detail"><${Breakdown} opt=${opt} nameOf=${nameOf} /></li>`}`;
        })}
      </ol>
    </div>`;
}

function Breakdown({ opt, nameOf }) {
  const pctText = (r, a) => [r ? pct(r) : null, a ? `+${a}` : null].filter(Boolean).join(' ');
  const ratio = (permille) => ((1000 + permille) / 1000).toFixed(3).replace(/\.?0+$/, '');
  return st.value.settings.slots.map((slot, i) => {
    const name = nameOf(opt, i);
    if (!name) return null;
    const res = opt.results[i];
    const who = html`<span class="bond-bd-who"><${Face} name=${name} form=${formIn(opt, i)} cls="" /><b class="ell">${name}</b></span>`;
    if (!res) return html`<div class="bond-bd-row">${who}<span class="muted hint">${t('bond.supportNone')}</span></div>`;
    const from = (it) => (it.support ? t('bond.support') : it.from === i ? t('bond.self') : nameOf(opt, it.from) || pos(it.from));
    const label = (it) => (it.kind === 'ce' ? html`<${CeImg} ce=${it.ce} cls="bond-bd-ce" /><span>${ceName(it.ce)}</span>`
      : it.kind === 'eventSelf' || it.kind === 'eventParty' ? t('bond.eventBonus')
      : it.kind === 'bond15' ? `Lv15 ×${it.count}` : it.kind === 'passive' ? it.name
      : it.kind === 'supportFront' ? t('bond.supportFront') : t('bond.frontShort'));
    const position = (res.items || []).filter((it) => it.kind === 'front' || it.kind === 'supportFront').reduce((n, it) => n + it.rate, 0);
    const stage1 = position ? `⌊${num(res.base)} × ${ratio(position)}⌋ = ${num(res.stage1)} → ` : '';
    const formula = res.maxed ? t('bond.maxedHint')
      : `${stage1}⌊${num(res.stage1)} × ${ratio(res.rate)}⌋${res.add ? ' + ' + res.add : ''}${res.teapot ? ` ${t('bond.teapotTimes')}` : ''} = ${num(res.bond)}`;
    return html`
      <div class="bond-bd-row">
        ${who}
        <span class="bond-bd-items">
          ${(res.items || []).length === 0 && html`<span class="muted hint">${t('bond.noBonus')}</span>`}
          ${(res.items || []).map((it) => html`
            <span class="bond-bd-item" title=${['ce', 'eventParty', 'passive'].includes(it.kind) ? t('bond.from', { who: from(it) }) : null}>
              ${label(it)}<b>${pctText(it.rate, it.add)}</b>
            </span>`)}
        </span>
        <span class="bond-bd-sum"><span class="muted hint">${t('bond.bonus', { v: pctText(res.rate, res.add) || '+0%' })}</span><b>${formula}</b></span>
      </div>`;
  });
}

function Candidates({ onExclude }) {
  const s = st.value.settings;
  const only = grandTarget();
  const all = servantList(data(), { only: only && only[2] });
  const off = new Set(s.disabledServants);
  // the ones the login data excluded (not owned): counted, not listed (there are hundreds)
  const unowned = new Set((s.userData?.off ?? []).filter((n) => off.has(n)));
  const mine = [...off].filter((n) => !unowned.has(n));
  const maxed = new Set(st.value.maxed || []);         // at their top bond level, still left out
  // of those at bond Lv15 (梦火的引导: the party +25%), the ones put back among the candidates (maxedIn), and the
  // ones that may be
  const back = new Set(st.value.maxedBack || []);
  const putBack = (s.maxedIn ?? []).filter((n) => back.has(n) && !off.has(n));
  const usable = all.filter((x) => !off.has(x.name) && !maxed.has(x.name)).length;
  const sync = () => busyCall('sync', call('bond.syncUserData')).then((res) => {
    apply(res);
    if (best.value) best.value = { ...best.value, stale: true };
    info.value = { key: res.synced ? 'bond.userSynced' : 'bond.noUserData' };
  });
  const chip = (name, kind) => {
    // a maxed one at bond Lv15 may be put back (it gives the party +25%); one put back may be left out again
    const canBack = kind === 'maxed' && back.has(name);
    const tip = kind === 'off' ? 'bond.excludedHint' : kind === 'in' ? 'bond.maxedInHint' : canBack ? 'bond.maxedBackHint' : 'bond.maxedCandHint';
    const act = kind === 'off' ? () => change((x) => { x.disabledServants = x.disabledServants.filter((n) => n !== name); })
      : canBack ? () => change((x) => { x.maxedIn = [...new Set([...(x.maxedIn ?? []), name])]; })
      : kind === 'in' ? () => change((x) => { x.maxedIn = (x.maxedIn ?? []).filter((n) => n !== name); })
      : null;
    const label = t(kind === 'in' ? 'bond.maxedOut' : 'bond.restore');
    return html`
    <div class=${`bond-cand ${kind === 'in' ? 'is-in' : 'is-off'}`} title=${t(tip)}>
      <${Face} name=${name} cls="" />
      <span class="ell">${name}</span><span class="tag">${t(kind === 'off' ? 'bond.excluded' : kind === 'in' ? 'bond.maxedIn' : 'bond.maxed')}</span>
      ${act && html`<button type="button" class="step-del" title=${label} aria-label=${label} onClick=${act}>${kind === 'in' ? '−' : '✕'}</button>`}
    </div>`;
  };
  return html`
    <section class="k-card">
      <header><h2>${t('bond.candidates')}</h2><small class="k-grow">${only ? only[1] : t('bond.allServants')}</small></header>
      <div class="bd-facts">
        <div><span>${t('bond.cand.usable')}</span><b>${usable}</b></div>
        <div><span>${t('bond.maxed')}</span><b>${maxed.size}</b></div>
        <div><span>${t('bond.excluded')}</span><b>${mine.length}</b></div>
        <div title=${t('bond.unownedHint')}><span>${t('bond.unowned')}</span><b>${s.userData?.key ? unowned.size : '—'}</b></div>
      </div>
      ${(mine.length || maxed.size || putBack.length)
        ? html`<div class="bond-cand-list">${mine.map((n) => chip(n, 'off'))}${[...maxed].filter((n) => !off.has(n)).map((n) => chip(n, 'maxed'))}${putBack.map((n) => chip(n, 'in'))}</div>`
        : html`<div class="k-note">${t(s.userData?.key ? 'bond.candidatesHint' : 'bond.noUserDataHint')}</div>`}
      <div class="bd-acts">
        <button type="button" class="k-btn small" onClick=${onExclude}>${t('bond.exclude')}</button>
        <button type="button" class="k-btn small" disabled=${busy.value === 'sync'} title=${t('bond.syncHint')} onClick=${() => run(sync())}>${t('bond.sync')}</button>
        ${mine.length > 0 && html`<button type="button" class="k-link" onClick=${() => change((x) => { x.disabledServants = x.disabledServants.filter((n) => unowned.has(n)); })}>${t('bond.restoreAll')}</button>`}
      </div>
    </section>`;
}

/** The servants (of `all`, servantList's) at bond level `level` (15: 15 and up), by the levels 当前羁绊 has. */
function atBond(all, level) {
  const progress = st.value.settings.progress ?? {};
  const of = (x) => Number(progress[String(x.sn)]?.level) || 0;
  return all.filter((x) => (level >= 15 ? of(x) >= 15 : of(x) === level)).map((x) => x.name);
}

/** 批量排除: every servant at bond 10 / bond 15 out (bond 15: put-back ones too), or back once all are out. */
function BondBatch({ all }) {
  const off = new Set(st.value.settings.disabledServants);
  return html`
    <div class="bond-batch">
      <span class="muted">${t('bond.batch')}</span>
      ${[10, 15].map((level) => {
        const names = atBond(all, level);
        const allOut = names.length > 0 && names.every((n) => off.has(n));
        const act = () => change((x) => {
          const set = new Set(names);
          if (allOut) {
            x.disabledServants = x.disabledServants.filter((n) => !set.has(n));
          } else {
            x.disabledServants = [...new Set([...x.disabledServants, ...names])];
            x.maxedIn = (x.maxedIn ?? []).filter((n) => !set.has(n));
          }
        });
        return html`<button type="button" class="btn" disabled=${!names.length} title=${t('bond.batchHint')} onClick=${act}>
          ${t(allOut ? 'bond.batchRestore' : 'bond.batchExclude', { level: level === 15 ? '15' : '10', n: names.length })}</button>`;
      })}
    </div>`;
}

function ExcludeDialog({ onClose }) {
  const only = grandTarget();
  return html`
    <${Modal} title=${t('bond.excludeTitle')} onClose=${onClose} width=${860}
      actions=${html`<span class="muted hint">${t('bond.excludeHint')}</span><span class="grow"></span><button class="btn primary" onClick=${onClose}>${t('bond.done')}</button>`}>
      <${BondBatch} all=${servantList(data(), { only: only && only[2] })} />
      <${ServantPicker} data=${data()} only=${only && only[2]} outLabel=${t('bond.excluded')}
        isOn=${(x) => st.value.settings.disabledServants.includes(x.name)}
        onPick=${(x) => change((y) => {
          y.disabledServants = y.disabledServants.includes(x.name) ? y.disabledServants.filter((n) => n !== x.name) : [...y.disabledServants, x.name];
        })} />
    </${Modal}>`;
}

// 我的羁绊礼装: which CEs take part and how many copies, and the viewer's own CEs.
function OwnedDialog({ onClose }) {
  const s = st.value.settings;
  const tiles = allTiles();
  const ownOf = (key) => ({ ...st.value.static.ownedDefault, ...(s.owned[String(key)] || {}) });
  const setOwn = (key, patch) => change((x) => { x.owned[String(key)] = { ...ownOf(key), ...patch }; });
  const used = (x) => { const o = ownOf(x.key); return !o.off && o.count > 0; };
  const [kind, setKind] = useState('all');
  const shown = tiles.filter((x) => kind === 'all' || x.kind === kind);
  const setAll = (off) => change((x) => { shown.forEach((y) => { x.owned[y.key] = { ...ownOf(y.key), off, count: Math.max(1, ownOf(y.key).count) }; }); });
  const [name, setName] = useState('');
  const [rate, setRate] = useState('');
  const [add, setAdd] = useState('');
  const [cost, setCost] = useState('');
  const addCustom = () => {
    if (!name.trim() || (!Number(rate) && !Number(add))) { notice.value = { key: 'bond.customNeeds' }; return; }
    change((x) => {
      const key = 'custom:' + (Math.max(0, ...x.customs.map((c) => Number(c.key.split(':')[1]) || 0)) + 1);
      // its COST counts toward the party's and 最大羁绊's limit (bond_api.custom_cost: a whole number 0-99)
      x.customs.push({ key, name: name.trim(), rate: Number(rate) || 0, add: Number(add) || 0,
        cost: Math.min(99, Math.max(0, Math.round(Number(cost) || 0))) });
    });
    setName(''); setRate(''); setAdd(''); setCost('');
  };
  return html`
    <${Modal} title=${t('bond.owned')} onClose=${onClose} width=${860}
      actions=${html`<span class="muted hint">${t('bond.ownedInfo', { used: tiles.filter(used).length, all: tiles.length })}</span><span class="grow"></span><button class="btn primary" onClick=${onClose}>${t('bond.done')}</button>`}>
      <div class="row bond-own-tools">
        <${KindChips} tiles=${tiles} active=${kind} onPick=${setKind} />
        <span class="grow"></span>
        <button type="button" class="btn small ghost" onClick=${() => setAll(false)}>${t('bond.useAll')}</button>
        <button type="button" class="btn small ghost" onClick=${() => setAll(true)}>${t('bond.useNone')}</button>
      </div>
      <div class="bond-own-scroll">
        ${shown.length === 0
          ? html`<div class="empty">${t('bond.kindEmpty')}</div>`
          : html`<div class="bond-own-grid">
            ${shown.map((x) => {
              const own = ownOf(x.key);
              const on = used(x);
              return html`
                <div class=${'bond-own' + (on ? '' : ' is-off')} title=${`${x.name}\n${x.text}`}>
                  <${CeImg} ce=${x.custom ? x.key : x.id} cls="bond-own-img" />
                  <div class="bond-own-main"><span class="bond-own-name">${x.name}</span><span class="bond-own-text">${x.text}</span></div>
                  <div class="bond-own-ctl">
                    <label class="check"><input type="checkbox" checked=${on} aria-label=${x.name}
                      onChange=${(e) => setOwn(x.key, { off: !e.currentTarget.checked, count: Math.max(1, own.count) })} />${t('bond.use')}</label>
                    <div class="bond-count">
                      <button type="button" aria-label=${t('bond.fewer')} disabled=${own.count <= 0} onClick=${() => setOwn(x.key, { count: own.count - 1 })}>−</button>
                      <b>${own.count}</b>
                      <button type="button" aria-label=${t('bond.more')} disabled=${own.count >= 5} onClick=${() => setOwn(x.key, { count: own.count + 1 })}>+</button>
                    </div>
                    ${x.custom && html`<button type="button" class="step-del" title=${t('bond.deleteCustom')} aria-label=${t('bond.deleteCustom')} onClick=${() => {
                      change((y) => {
                        y.customs = y.customs.filter((c) => c.key !== x.key);
                        delete y.owned[x.key];
                        y.slots.forEach((o) => { if (o.ce === x.key) o.ce = null; if (o.ce2 === x.key) o.ce2 = null; });
                      });
                      dropFavorite(x.key);
                    }}>✕</button>`}
                  </div>
                </div>`;
            })}
          </div>`}
      </div>
      <div class="row">
        <span class="hint">${t('bond.customForm')}</span>
        <input class="field" type="text" value=${name} placeholder=${t('bond.customName')} style="width: 120px" onInput=${(e) => setName(e.currentTarget.value)} />
        <input class="field" type="number" step="1" value=${rate} placeholder=${t('bond.customRate')} style="width: 80px" onInput=${(e) => setRate(e.currentTarget.value)} />
        <input class="field" type="number" step="1" value=${add} placeholder=${t('bond.customAdd')} style="width: 80px" onInput=${(e) => setAdd(e.currentTarget.value)} />
        <input class="field" type="number" step="1" min="0" max="99" value=${cost} placeholder=${t('bond.customCost')} title=${t('bond.customCostHint')}
               style="width: 80px" onInput=${(e) => setCost(e.currentTarget.value)} />
        <button type="button" class="btn small" onClick=${addCustom}>${t('bond.addCustom')}</button>
      </div>
    </${Modal}>`;
}

function Owned({ onOpen }) {
  const s = st.value.settings;
  const tiles = allTiles();
  const used = tiles.filter((x) => { const o = { ...st.value.static.ownedDefault, ...(s.owned[String(x.key)] || {}) }; return !o.off && o.count > 0; }).length;
  return html`
    <section class="k-card">
      <header><h2 class="k-grow">${t('bond.owned')}</h2><button type="button" class="k-link" onClick=${onOpen}>${t('bond.manage')} ›</button></header>
      <div class="bd-facts">
        <div><span>${t('bond.own.used')}</span><b>${used} / ${tiles.length}</b></div>
        <div><span>${t('bond.custom')}</span><b>${s.customs.length}</b></div>
      </div>
    </section>`;
}

function Pool() {
  const s = st.value.settings;
  const optimize = () => busyCall('opt', call('bond.optimize')).then((res) => { best.value = res; })
    .catch((err) => { notice.value = { key: err.key ?? 'error.bond', detail: err.detail }; });
  return html`
    <section class="k-card bond-pool">
      <header><h2>${t('bond.best')}</h2></header>
      <div class="k-note">${t('bond.bestHint')}${s.grand ? ' ' + t('bond.bestGrandHint') : ''}</div>
      <div class="bd-run">
        <label class="k-label" title=${t('bond.costLimitHint')}><span>${t('bond.costLimit')}</span>
          <input class="plain k-field k-num" type="number" min="0" step="1" value=${s.costLimit || ''} placeholder=${t('bond.noLimit')} style="width: 72px"
                 onInput=${(e) => change((x) => { x.costLimit = Math.max(0, Number(e.currentTarget.value) || 0); }, false)} />
        </label>
        <span class="k-grow"></span>
        <button type="button" class="k-btn primary" disabled=${busy.value === 'opt'} onClick=${optimize}>${t(busy.value === 'opt' ? 'bond.computing' : 'bond.compute')}</button>
      </div>
      ${best.value && html`<${Best} />`}
    </section>`;
}

// ------------------------------------------------------------- the page
export function BondPage() {
  const [dialog, setDialog] = useState(null);        // {kind: 'ce' | 'servant' | 'exclude' | 'owned', i, field}
  useEffect(() => { run(call('bond.state').then((res) => { st.value = res; })); }, []);
  // 当前羁绊 / 排除 changed in the program (a run's results, new login data): read them again
  const changed = store.state.value.bondProgress;
  useEffect(() => {
    if (!changed || !st.value) return;
    run(call('bond.state').then((res) => { st.value = res; }));
  }, [changed]);
  // AP read on the home screen: the COST limit came from the master's level
  const synced = store.state.value.bondLimit;
  useEffect(() => {
    if (!synced || !st.value || st.value.settings.costLimit === synced.limit) return;
    change((x) => { x.costLimit = synced.limit; }, true, true);
  }, [synced]);
  const teams = (store.state.value.teams ?? []).filter((x) => !x.error);
  const active = teamFileOf(teams, chosenTeam.value) ?? teams[0]?.file ?? null;
  const team = teams.find((x) => x.file === active) ?? null;
  if (!st.value) return html`<section class="page k-page bd"><header class="k-bar"><h1>${t('nav.bond')}</h1><small>${t('app.loading')}</small></header></section>`;
  return html`
    <section class="page k-page bd is-enter">
      <${Head} team=${team} />
      <div class="k-body">
        <${QuestBar} key=${st.value.settings.server} />
        ${info.value && html`<div class="bd-status" role="status">${t(info.value.key)}${info.value.detail ? ` ${info.value.detail}` : ''}</div>`}
        ${!store.state.value.resources?.ok && html`<div class="bd-status">${t('bond.noPictures')}</div>`}
        <${PartyTable} openCe=${(i, field) => setDialog({ kind: 'ce', i, field })} openServant=${(i) => setDialog({ kind: 'servant', i })} />
        <${Pool} />
        <div class="bd-pool">
          <${Candidates} onExclude=${() => setDialog({ kind: 'exclude' })} />
          <${Owned} onOpen=${() => setDialog({ kind: 'owned' })} />
        </div>
        <div class="bd-notes">${t('bond.notes1')}${'\n'}${t('bond.notes2')}${'\n'}${t('bond.notes3')}</div>
      </div>
      ${dialog?.kind === 'ce' && html`<${CePicker} i=${dialog.i} field=${dialog.field} onClose=${() => setDialog(null)} />`}
      ${dialog?.kind === 'servant' && html`<${ServantDialog} i=${dialog.i} onClose=${() => setDialog(null)} />`}
      ${dialog?.kind === 'exclude' && html`<${ExcludeDialog} onClose=${() => setDialog(null)} />`}
      ${dialog?.kind === 'owned' && html`<${OwnedDialog} onClose=${() => setDialog(null)} />`}
    </section>`;
}
