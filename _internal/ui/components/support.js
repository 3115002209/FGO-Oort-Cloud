// 助战: the support a team looks for, edited the same way on 出击 (in a dialog)
// and 战斗 (inline).  It replaces the old program's 识别模式 list and its 助战
// settings: what is filled in says what is looked for.
//
//   从者    the servant in the lane marked 助战, another one, or any servant
//   礼装    up to four CEs (any of them); 冠位从者 turns them into the column's
//           three slots (normal / bond / reward) and the bond CE's type
//   设定    the support place's own levels, NP, skills and append skills (the same
//           sim.units entry 战斗模拟 uses; `unit` from the page), edited here too
//           只认礼装 (ceOnly): the row by its CEs alone, any servant; the servant's
//           levels aren't checked then
//   条件    friends only, 满破 CE, and which levels to check (skills: on by default;
//           NP; servant level; append skills): each follows those settings, at least
//           those levels
//   找不到  列表更新 at most n times, then stop or take the first support
//
// Nothing asked means the first support listed.  `support` is the team file's
// own object; onChange gets the new one (core/team.js keeps the format).
import { useEffect, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { notice, run, store, t } from '../core/app.js';
import { call } from '../core/api.js';
import { atlasCes, faceUrl, placeArt, servantOf, table } from '../core/resources.js';
import { CE_KINDS, FAVORITES, RECENT, ceEffect, ceEntry, ceFaceUrl, ceKind, ceLibrary, ceMatches, ceNotes, ceTip, favoriteKey, inMyList, listKey, onlyText } from '../core/celib.js';
import { AddCes, CePicker, dropRecentCe, myCes, recentCes, setMyCe } from './cepicker.js';
import { GRAND_SLOTS, partsOf, supportLevels, supportOf } from '../core/team.js';
import { Modal } from './modal.js';
import { ServantPicker } from './servant-picker.js';
import { formLabel } from './sim.js';
import { DEFAULT_LIMIT } from '../core/sim/forms.js';

const BOND_TYPES = ['any', 'initial', 'np50'];
const CLASS_TABS = ['all', 'saber', 'archer', 'lancer', 'rider', 'caster', 'assassin', 'berserker', 'extra', 'mix'];
// 常用, 最近使用, 最新, then the shared CE kinds (core/celib.js, as the 羁绊 page sorts them)
const CE_TABS = ['all', FAVORITES, RECENT, ...CE_KINDS];
const tabLabel = (k) => t(k === 'all' ? 'run.ceTab.all' : 'ce.kind.' + k);
const ATLAS_SHOWN = 60;
const MAX_CES = 4;

export function picturesFor(team) {
  return table(team?.server ?? 'CH', Boolean(store.state.value.resources?.ok));
}

function pictureUrl(name, part) {
  return `/support/${encodeURIComponent(name)}.${part}.png`;
}

/** A CE's picture: the CE library's strip, else Atlas Academy's (the program downloads and keeps it). */
export function ceUrl(name, team) {
  if (picturesFor(team)?.ces?.[name]) return `/res/ce/${encodeURIComponent(name)}.png`;
  return `/atlasce/${team?.server ?? 'CH'}/${encodeURIComponent(name)}.png`;
}

/** A CE's hover, from the shared CE library (core/celib.js): its name, effect and the
 * traits a bond CE is limited to; just the name before the library is loaded. */
export function ceTipFor(name, team) {
  const lib = ceLibrary(team?.server ?? 'CH');
  return ceTip(t, lib, ceEntry(lib, name), name);
}

/** An <img> onError for a CE strip with no picture: the library's square face, once. */
export function ceFallback(name, team) {
  return (e) => {
    const img = e.currentTarget;
    const server = team?.server ?? 'CH';
    const face = ceFaceUrl(server, ceEntry(ceLibrary(server), name));
    if (face && !img.dataset.face) { img.dataset.face = '1'; img.src = face; } else img.hidden = true;
  };
}

/** The support servant's picture: one saved here, else the servant's face (its place's, where it stands in one). */
export function servantPicUrl(name, team) {
  if ((store.state.value.supports ?? []).some((p) => p.name === name && p.servant)) return pictureUrl(name, 'servant');
  const sv = servantOf(picturesFor(team), name);
  const i = (team?.supportPlace ?? 0) - 1;
  const placed = sv && i >= 0 && servantOf(picturesFor(team), team.servants?.[i])?.name === sv.name;
  return sv ? faceUrl(sv, placed ? placeArt(team, i, sv) : 1) : pictureUrl(name, 'servant');
}

/** Short words for what the support asks, for the 出击 bar and confirmations. */
export function supportWords(support) {
  const p = partsOf(support);
  const words = [];
  if (p.grand) words.push(t('support.grandShort'));
  if (p.ceOnly) words.push(t('support.ceOnlyShort'));
  if (p.friendsOnly) words.push(t('support.friendsOnly'));
  if (p.maxLimitBreak) words.push(t('support.mlb'));
  if (p.checkNp) words.push(t('support.npShort'));
  if (p.checkLevel) words.push(t('support.levelShort'));
  if (p.checkAppends) words.push(t('support.appendsShort'));
  return words;
}

// ------------------------------------------------------------- pickers
// The support servant: any servant (recognised by pictures made from Atlas
// Academy's), or a picture saved on the 连接 page.
function PictureDialog({ team, current, onPick, onClose }) {
  const pictures = (store.state.value.supports ?? []).filter((p) => p.servant);
  const data = picturesFor(team);
  return html`
    <${Modal} title=${t('run.pickPicture')} onClose=${onClose} width=${860}
      actions=${html`<span class="muted hint">${t('run.pictureHint')}</span><span class="grow"></span><button class="btn" onClick=${onClose}>${t('bond.close')}</button>`}>
      ${data
        ? html`<${ServantPicker} data=${data} isOn=${(x) => x.name === servantOf(data, current)?.name} onPick=${(x) => onPick(x.name)} />`
        : html`<p class="muted">${t('run.noData')}</p>`}
      ${pictures.length > 0 && html`<h3 class="section-title">${t('run.savedPictures')}</h3>`}
      <div class="picture-grid">
        ${pictures.map((p) => html`
          <button class=${'picture-choice' + (p.name === current ? ' on' : '')} onClick=${() => onPick(p.name)}>
            <img src=${pictureUrl(p.name, 'servant')} alt="" />
            <span>${p.name}</span>
          </button>`)}
      </div>
    </${Modal}>`;
}

// 助战礼装, in the CE picker every page shows (components/cepicker.js): nothing typed, ☆常用, 最近使用 and the CE
// library by kind (the old program's strips and every bond CE the 羁绊 page knows, with those added, less those
// taken out); typed, every CE on this computer that matches; at the end, Atlas Academy's CEs it doesn't have yet.
export function CeDialog({ team, current, used: usedNames, onPick, onClose, title = null }) {
  const data = picturesFor(team);
  const server = team?.server ?? 'CH';
  const lib = ceLibrary(server);
  const used = new Set(usedNames);
  const [adding, setAdding] = useState(false);          // 添加礼装, in this dialog
  const [typed, setTyped] = useState('');
  // the page's own list (by kind while nothing is typed): the library's CEs with a strip and the bond CEs, with the
  // ones added (添加礼装) and less those taken out (🗑: settings myCes); before the shared library is loaded, the CE
  // library's own names
  const my = myCes();
  const own = (e) => inMyList(my, listKey(e), Boolean(e.strip || e.bond));
  const library = (lib
    ? lib.ces.filter(own).map((e) => ({ name: e.name, entry: e }))
    : Object.entries(data?.ces ?? {}).map(([name, x]) => ({ name, entry: null, category: x.category })))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  const known = new Set(library.map((x) => x.name));
  const others = (lib ? lib.ces.map((e) => e.name) : atlasCes(server)).filter((n) => !known.has(n));
  const recent = recentCes();
  const item = ({ name, entry, category = null, listed = true }, effects) => {
    const taken = used.has(name) && name !== current;
    const kind = ceKind(entry, category);
    const note = ceEffect(entry, effects);
    const favKey = favoriteKey(entry);
    // 🗑: a CE of the list goes out of it (添加礼装 puts it back); one only in 最近使用, out of that
    const inRecent = !listed && favKey !== null && recent.includes(favKey);
    return { key: name, name, kind, entry, listed, no: entry?.no ?? null,
      face: ceFaceUrl(server, entry), mark: null, favKey,
      value: entry?.bond?.value || tabLabel(kind), note, only: onlyText(t, lib, entry?.bond?.only), disabled: taken,
      tip: ceTipFor(name, team) + (taken ? `\n${t('run.ceUsed')}` : ''),
      badge: used.has(name) ? t(name === current ? 'bond.current' : 'run.ceUsed') : null,
      onDelete: listed && lib ? () => setMyCe(listKey(entry, name), false) : inRecent ? () => dropRecentCe(favKey) : null,
      soft: true, deleteTitle: t(listed ? 'ce.removeFromList' : 'ce.removeRecent') };
  };
  const items = (query) => {
    // typed: the matches among the rest of this computer's CEs; nothing typed: 常用 and 最近使用 not in the list
    const found = query ? others.filter((n) => ceMatches(ceEntry(lib, n), query, n)).slice(0, ATLAS_SHOWN) : [];
    const extra = query ? [] : [...(store.state.value?.settings?.favoriteCes ?? []), ...recent]
      .map((k) => lib?.byId.get(k)).filter(Boolean).map((e) => e.name);
    const listed = [...library, ...[...new Set([...found, ...extra])].filter((n) => !known.has(n))
      .map((name) => ({ name, entry: ceEntry(lib, name), listed: false }))];
    // the effect of a CE the library has no note of, from its skills' text (asked for those shown)
    const effects = ceNotes(server, listed.filter((x) => x.entry && !x.entry.note && !x.entry.bond).map((x) => x.entry.id));
    return listed.map((x) => item(x, effects));
  };
  const more = (query) => {
    const n = query ? others.filter((x) => ceMatches(ceEntry(lib, x), query, x)).length : 0;
    return n > ATLAS_SHOWN ? html`<p class="muted hint">${t('run.atlasMore', { n: n - ATLAS_SHOWN })}</p>` : null;
  };
  const pickOnline = (name) => { if (!used.has(name) || name === current) onPick(name); };
  return html`
    <${Modal} title=${adding ? t('ce.addTitle') : title ?? t('run.pickCe')} onClose=${onClose} wide=${true}
      actions=${html`${!adding && html`<span class="hint">${t('run.ceHint')}</span>`}<span class="grow"></span>
        ${adding
          ? html`<button type="button" class="btn" onClick=${() => setAdding(false)}>‹ ${t('ce.addBack')}</button>`
          : html`<button type="button" class="btn primary" disabled=${!lib} onClick=${() => setAdding(true)}>＋ ${t('ce.addTitle')}</button>`}
        <button type="button" class="btn" onClick=${onClose}>${t('bond.close')}</button>`}>
      ${adding
        ? html`<${AddCes} server=${server} lib=${lib} inList=${(e) => known.has(e.name)} face=${(e) => ceFaceUrl(server, e)}
            where=${(e) => tabLabel(ceKind(e))}
            onAdd=${(key) => setMyCe(key, true)} />`
        : html`<${CePicker} items=${items} query=${typed} onQuery=${setTyped} kinds=${CE_TABS} label=${tabLabel}
            current=${current} none=${{ name: t('support.anyCe'), hint: t('run.ceHint') }} placeholder=${t('run.searchCe')}
            match=${(x, q) => ceMatches(x.entry, q, x.name)} onPick=${(x) => onPick(x.name)}
            empty=${() => t('run.noCes')} more=${more(typed.trim())}
            online=${{ server, onPick: pickOnline }} />`}
    </${Modal}>`;
}

// ------------------------------------------------------------- the panel
/**
 * Each place's own bond CE, for a Grand servant's 羁绊 slot (teams.bondCes): `places`
 * [{servant, bond} or null] -> [{ce, ok} or null] (ce: its own bond CE's name; ok:
 * whether `bond` is it), or null while asked.
 */
export function useBondCes(server, places) {
  const key = JSON.stringify([server, places]);
  const [got, setGot] = useState({ key: null, places: null });
  useEffect(() => {
    if (!places.some(Boolean)) { setGot({ key, places: places.map(() => null) }); return undefined; }
    let live = true;
    call('teams.bondCes', { server, places })
      .then((r) => { if (live) setGot({ key, places: r.places }); })
      .catch(() => { if (live) setGot({ key, places: places.map(() => null) }); });
    return () => { live = false; };
  }, [key]);
  return got.key === key ? got.places : null;
}

// A CE slot's row.  `bad` (k -> why): a CE that can't be there; `add` replaces "+ 礼装"
// ({label, title, onClick}, or null: no adding).
function CeRow({ label, names, team, locked, onPick, onRemove, bad = null, add = undefined }) {
  return html`
    <div class="sp-ces">
      ${label && html`<span class="sp-slot">${label}</span>`}
      ${names.map((c, k) => html`
        <span class=${'sp-ce' + (bad?.(k) ? ' is-bad' : '')} title=${bad?.(k) || ceTipFor(c, team)}>
          <button type="button" class="sp-ce-pick" disabled=${locked} title=${bad?.(k) || t('run.changeCe')} onClick=${() => onPick(k)}>
            <img src=${ceUrl(c, team)} alt="" loading="lazy" onError=${ceFallback(c, team)} /><span>${c}</span>
          </button>
          <button type="button" class="ce-del" disabled=${locked} aria-label=${t('run.removeCe', { name: c })} onClick=${() => onRemove(k)}>×</button>
        </span>`)}
      ${add !== undefined
        ? add && html`<button type="button" class="sp-add" disabled=${locked || add.disabled} title=${add.title} onClick=${add.onClick}>+ ${add.label}</button>`
        : names.length < MAX_CES && html`
          <button type="button" class="sp-add" disabled=${locked} title=${t('run.addCeHint')} onClick=${() => onPick(names.length)}>+ ${t('run.ce')}</button>`}
      ${names.length === 0 && html`<span class="muted hint">${t('support.anyCe')}</span>`}
    </div>`;
}

/** What the 条件 row's level checks ask, as the team sets its support (supportLevels). */
function levelsHint(p, levels) {
  if (!levels) return t('support.levelsNone');
  const parts = [];
  if (p.checkSkills) parts.push(t('support.levelsPartSkills', { skills: levels.skills.join('/') }));
  if (p.checkNp) parts.push(t('support.levelsPartNp', { np: levels.np }));
  if (p.checkLevel) parts.push(levels.level ? t('support.levelsPartLevel', { level: levels.level }) : t('support.levelsPartLevelMax'));
  if (p.checkAppends) parts.push(t('support.levelsPartAppends', { appends: levels.appends.map((n) => n || '-').join('/') }));
  return parts.length ? t('support.levelsChecked', { what: parts.join(t('support.levelsJoin')) }) : t('support.levelsOff');
}

const SKILL_LEVELS = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];

/** The support place's level, NP, skills and append skills, as 战斗模拟 takes them (`levels`:
 *  supportLevels) and the team file keeps them (`values`: its sim.units entry); `put(patch)`. */
function UnitFields({ levels, values, put, locked }) {
  const lv = Number.isInteger(values.level) ? values.level : null;
  const setLevel = (text) => {
    const n = Math.round(Number(text));
    if (text === '' || !Number.isFinite(n)) { if (lv !== null) put({ level: null }); return; }       // empty: 满级
    const v = Math.max(1, Math.min(120, n));
    if (v !== lv) put({ level: v });
  };
  const appends = levels.appends;
  return html`
    <label class="sp-inline" title=${t('support.unitLevelHint')}>${t('sim.level')}
      <input class="field mini num" type="number" min="1" max="120" value=${lv ?? ''} placeholder=${t('support.unitLevelMax')}
             disabled=${locked} onChange=${(e) => setLevel(e.currentTarget.value.trim())} /></label>
    <label class="sp-inline">${t('sim.np')}
      <select class="field mini" value=${String(levels.np)} disabled=${locked} onChange=${(e) => put({ np: Number(e.currentTarget.value) })}>
        ${[1, 2, 3, 4, 5].map((n) => html`<option value=${String(n)}>${n}</option>`)}</select></label>
    <span class="sp-inline">${t('sim.skills')}
      ${[0, 1, 2].map((k) => html`
        <select class="field mini" value=${String(levels.skills[k])} disabled=${locked}
                title=${t('sim.skillN', { n: k + 1 })} aria-label=${t('sim.skillN', { n: k + 1 })}
                onChange=${(e) => { const v = Number(e.currentTarget.value); put({ skills: levels.skills.map((x, j) => (j === k ? v : x)) }); }}>
          ${SKILL_LEVELS.map((n) => html`<option value=${String(n)}>${n}</option>`)}</select>`)}</span>
    <span class="sp-inline" title=${t('support.unitAppendsHint')}>${t('sim.appends')}
      ${[0, 1, 2, 3, 4].map((k) => html`
        <select class="field mini" value=${String(appends[k] ?? 0)} disabled=${locked}
                title=${t('sim.appendN', { n: k + 1 })} aria-label=${t('sim.appendN', { n: k + 1 })}
                onChange=${(e) => {
                  const now = appends.map((x) => x || null);
                  now[k] = Number(e.currentTarget.value) || null;                // 0: not unlocked
                  put({ appends: now.some(Boolean) ? now : null });
                }}>
          <option value="0">${t('sim.appendOff')}</option>
          ${SKILL_LEVELS.map((n) => html`<option value=${String(n)}>${n}</option>`)}</select>`)}</span>`;
}

/** The support editor.  `laneServant`: the servant in the lane marked 助战 (or null). */
export function SupportPanel({ team, support, onChange, locked = false, laneServant = null, ascension = null, unit = null }) {
  const [pick, setPick] = useState(null);                 // {kind: 'servant'} | {kind: 'ce', slot, index}
  const p = partsOf(support);
  const put = (changes) => onChange(supportOf({ ...p, ...changes }));
  const levels = supportLevels(team);
  const ceNames = (slot) => (slot ? p.grand[slot] : p.ces);
  const setCe = (slot, index, name) => {
    const list = ceNames(slot).slice();
    if (name === null) list.splice(index, 1); else list[index] = name;
    put(slot ? { grand: { ...p.grand, [slot]: list } } : { ces: list });
  };
  const toggleGrand = (on) => put(on
    ? { grand: { normal: p.ces, bond: [], reward: [], bondType: 'any' }, ces: [], maxLimitBreak: false }
    : { grand: null, ces: p.grand ? [...p.grand.normal] : p.ces });          // its normal CEs: a bond or reward CE isn't a plain support's
  // a Grand support's 羁绊 slot takes only the servant's own max-bond CE: with the servant
  // named, that CE is offered and any other one is marked
  const bondChecks = useBondCes(team.server, p.grand && p.servant
    ? [{ servant: p.servant, bond: null }, ...p.grand.bond.map((b) => ({ servant: p.servant, bond: b }))] : []);
  const [bondAsked, setBondAsked] = useState(null);   // the support's bond CE, asked of Atlas Academy
  const ownBond = bondChecks?.[0]?.ce ?? (bondAsked?.servant === p.servant ? bondAsked.ce : null);
  const askBond = () => run(call('teams.bondCes', { server: team.server, places: [{ servant: p.servant, bond: null }], online: true })
    .then((r) => {
      const ce = r.places?.[0]?.ce;
      if (!ce) { notice.value = { key: 'run.bondCeNone', detail: p.servant }; return; }
      setBondAsked({ servant: p.servant, ce });
      put({ grand: { ...p.grand, bond: [ce] } });
    }));
  const bondRow = p.grand && p.servant ? {
    // only its own goes here: a click puts it in (asked of Atlas when not known), no picker
    onPick: () => (ownBond ? put({ grand: { ...p.grand, bond: [ownBond] } }) : askBond()),
    bad: (k) => (bondChecks?.[k + 1]?.ok === false ? t('run.bondWrong', { name: p.grand.bond[k], own: ownBond ?? '?' }) : ''),
    add: p.grand.bond.length ? null : {
      label: t('run.bondOwnShort'), disabled: !bondChecks,
      title: ownBond ? t('run.bondAdd', { name: ownBond }) : t(bondChecks ? 'run.bondAsk' : 'run.bondLooking'),
      onClick: () => (ownBond ? put({ grand: { ...p.grand, bond: [ownBond] } }) : askBond()),
    },
  } : null;
  const asked = !(support?.pick || !support);
  const hasCe = p.grand ? GRAND_SLOTS.some((slot) => p.grand[slot].some(Boolean)) : p.ces.some(Boolean);
  const ceOnly = p.ceOnly && hasCe;            // 只认礼装: the servant isn't looked at, nor its levels
  const byLevels = p.servant && !ceOnly;
  const laneDiffers = laneServant && laneServant !== p.servant;
  return html`
    <div class=${'support-panel' + (locked ? ' is-locked' : '')}>
      <div class="sp-row">
        <span class="sp-label">${t('support.servant')}</span>
        <div class="sp-servant">
          ${p.servant
            ? html`
              <span class="sp-ce" title=${p.servant}>
                <button type="button" class="sp-ce-pick" disabled=${locked} title=${t('run.changePicture')} onClick=${() => setPick({ kind: 'servant' })}>
                  <img class="sv-face" src=${servantPicUrl(p.servant, team)} alt="" /><span>${p.servant}</span>
                </button>
                <button type="button" class="ce-del" disabled=${locked} aria-label=${t('support.anyServant')} onClick=${() => put({ servant: null })}>×</button>
              </span>`
            : html`<span class="muted hint">${t('support.anyServant')}</span>
                   <button type="button" class="sp-add" disabled=${locked} onClick=${() => setPick({ kind: 'servant' })}>+ ${t('support.chooseServant')}</button>`}
          ${laneDiffers && html`
            <button type="button" class="btn small" disabled=${locked} onClick=${() => put({ servant: laneServant })}>${t('support.useLane', { name: laneServant })}</button>`}
          ${ceOnly && p.servant && html`<span class="muted hint">${t('support.ceOnlyServant')}</span>`}
        </div>
      </div>
      ${ascension && html`
        <div class="sp-row">
          <span class="sp-label">${t('support.ascension')}</span>
          <div class="sp-body">
            <select class="field mini" value=${ascension.limit == null ? '' : String(ascension.limit)} disabled=${locked} title=${t('support.ascensionHint')}
                    onChange=${(e) => { const v = e.currentTarget.value; ascension.onPick(v === '' ? null : Number(v)); }}>
              <option value="">${t('support.ascensionDefault', { label: formLabel(ascension.choices.find((o) => o.limit === DEFAULT_LIMIT) ?? { limit: DEFAULT_LIMIT }) })}</option>
              ${ascensionList(ascension).map((o) => html`<option value=${String(o.limit)}>${formLabel(o)}</option>`)}
            </select>
          </div>
        </div>`}
      <div class="sp-row">
        <span class="sp-label">${t('support.ces')}</span>
        <div class="sp-body">
          ${p.grand
            ? html`
              ${GRAND_SLOTS.map((slot) => html`
                <${CeRow} label=${t('run.grandShort.' + slot)} names=${p.grand[slot]} team=${team} locked=${locked}
                  onPick=${(k) => setPick({ kind: 'ce', slot, index: k })} onRemove=${(k) => setCe(slot, k, null)}
                  ...${slot === 'bond' && bondRow ? bondRow : {}} />`)}
              <span class="muted hint">${t('run.bondSlotHint')}</span>
              <label class="sp-inline">${t('run.bondType')}
                <select class="field mini" value=${p.grand.bondType} disabled=${locked}
                        onChange=${(e) => put({ grand: { ...p.grand, bondType: e.currentTarget.value } })}>
                  ${BOND_TYPES.map((b) => html`<option value=${b}>${t('run.bondType.' + b)}</option>`)}
                </select>
              </label>`
            : html`<${CeRow} names=${p.ces} team=${team} locked=${locked}
                     onPick=${(k) => setPick({ kind: 'ce', slot: null, index: k })} onRemove=${(k) => setCe(null, k, null)} />`}
          <label class="check" title=${t('support.grandHint')}>
            <input type="checkbox" checked=${Boolean(p.grand)} disabled=${locked} onChange=${(e) => toggleGrand(e.currentTarget.checked)} />${t('support.grand')}
          </label>
          <label class="check" title=${hasCe ? t('support.ceOnlyHint') : t('support.ceOnlyNeedsCe')}>
            <input type="checkbox" checked=${p.ceOnly && hasCe} disabled=${locked || !hasCe}
              onChange=${(e) => put({ ceOnly: e.currentTarget.checked })} />${t('support.ceOnly')}
          </label>
        </div>
      </div>
      <div class="sp-row">
        <span class="sp-label">${t('support.class')}</span>
        <div class="sp-body">
          <select class="field mini" value=${p.cls ?? ''} disabled=${locked} title=${t('support.classHint')}
                  onChange=${(e) => put({ cls: e.currentTarget.value || null })}>
            <option value="">${t('support.classAuto')}</option>
            ${CLASS_TABS.map((c) => html`<option value=${c}>${t('support.class.' + c)}</option>`)}
          </select>
        </div>
      </div>
      <div class="sp-row">
        <span class="sp-label">${t('support.unit')}</span>
        <div class="sp-body sp-unit">
          ${unit && levels ? html`<${UnitFields} levels=${levels} values=${unit.values} put=${unit.put} locked=${locked} />`
            : html`<span class="muted hint">${t('support.unitNoPlace')}</span>`}
        </div>
      </div>
      <div class="sp-row">
        <span class="sp-label">${t('support.conditions')}</span>
        <div class="sp-body sp-conds">
          <label class="check"><input type="checkbox" checked=${p.friendsOnly} disabled=${locked}
            onChange=${(e) => put({ friendsOnly: e.currentTarget.checked })} />${t('support.friendsOnly')}</label>
          <label class="check" title=${p.grand ? t('support.mlbGrand') : t('support.mlbHint')}><input type="checkbox" checked=${p.maxLimitBreak} disabled=${locked || Boolean(p.grand)}
            onChange=${(e) => put({ maxLimitBreak: e.currentTarget.checked })} />${t('support.mlb')}</label>
          <label class="check" title=${byLevels ? t('support.skillsHint') : t(ceOnly ? 'support.levelsCeOnly' : 'support.levelsServant')}>
            <input type="checkbox" checked=${p.checkSkills} disabled=${locked || !byLevels}
              onChange=${(e) => put({ checkSkills: e.currentTarget.checked })} />${t('support.skills')}</label>
          <label class="check" title=${byLevels ? t('support.npHint') : t(ceOnly ? 'support.levelsCeOnly' : 'support.levelsServant')}>
            <input type="checkbox" checked=${p.checkNp} disabled=${locked || !byLevels}
              onChange=${(e) => put({ checkNp: e.currentTarget.checked })} />${t('support.np')}</label>
          <label class="check" title=${byLevels ? t('support.levelHint') : t(ceOnly ? 'support.levelsCeOnly' : 'support.levelsServant')}>
            <input type="checkbox" checked=${p.checkLevel} disabled=${locked || !byLevels}
              onChange=${(e) => put({ checkLevel: e.currentTarget.checked })} />${t('support.level')}</label>
          <label class="check" title=${ceOnly ? t('support.levelsCeOnly') : t('support.appendsHint')}><input type="checkbox" checked=${p.checkAppends} disabled=${locked || ceOnly}
            onChange=${(e) => put({ checkAppends: e.currentTarget.checked })} />${t('support.appends')}</label>
          ${byLevels && html`<span class="muted hint">${levelsHint(p, levels)}</span>`}
        </div>
      </div>
      <div class="sp-row">
        <span class="sp-label">${t('support.notFound')}</span>
        <div class="sp-body">
          ${asked && html`
            <label class="check" title=${t('support.limitRefreshHint')}><input type="checkbox" checked=${p.limitRefresh} disabled=${locked}
              onChange=${(e) => put({ limitRefresh: e.currentTarget.checked })} />${t('support.limitRefresh')}</label>`}
          ${asked && !p.limitRefresh && html`<span class="muted hint">${t('support.untilFound')}</span>`}
          ${asked
            ? p.limitRefresh && html`
              <span class="sp-inline">${t('support.refreshes')}
                <input class="field mini num" type="number" min="0" max="100" value=${p.refresh} disabled=${locked}
                       onChange=${(e) => { const n = Math.max(0, Math.min(100, Math.round(Number(e.currentTarget.value) || 0))); put({ refresh: n }); }} />
                ${t('support.thenWhat')}
                <select class="field mini" value=${p.otherwise} disabled=${locked} onChange=${(e) => put({ otherwise: e.currentTarget.value })}>
                  <option value="stop">${t('teams.support.stop')}</option>
                  <option value="first">${t('support.first')}</option>
                </select>
              </span>`
            : html`<span class="muted hint">${t('support.firstAlways')}</span>`}
        </div>
      </div>
      ${pick?.kind === 'servant' && html`<${PictureDialog} team=${team} current=${p.servant}
          onPick=${(name) => { setPick(null); put({ servant: name }); }} onClose=${() => setPick(null)} />`}
      ${pick?.kind === 'ce' && html`<${CeDialog} team=${team} current=${ceNames(pick.slot)[pick.index] ?? null} used=${ceNames(pick.slot)}
          onPick=${(name) => { setPick(null); setCe(pick.slot, pick.index, name); }} onClose=${() => setPick(null)} />`}
    </div>`;
}

/** The support modal's ascensions: the servant's, and a form kept that they lack (a costume not read yet). */
function ascensionList({ choices, limit }) {
  return limit == null || choices.some((o) => o.limit === limit) ? choices : [...choices, { limit, costume: limit >= 11, name: null }];
}
