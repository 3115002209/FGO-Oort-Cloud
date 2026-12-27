// Choosing a servant from the old program's servant list (core/resources.js):
// search by name or nickname, narrow by class and rarity, click a face.
import { useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { t } from '../core/app.js';
import { keep, recall } from '../core/remember.js';
import { SearchBox } from './searchbox.js';
import { classIconUrl, faceUrl, matchServants } from '../core/resources.js';

const KEY = 'witchalice.servantPicker';               // {cls, star}: the class and rarity last shown, every picker's
const ATTRIBUTES = ['sky', 'earth', 'human', 'star', 'beast'];      // 天 地 人 星 兽, Atlas's names
// alignments (Atlas trait ids), one of each axis: 秩序 混沌 中立 | 善 恶 中庸 狂 夏
const ORDER = [300, 301, 302];
const MORAL = [303, 304, 305, 306, 308];
// traits special attacks often name: 女性 神性 龙 骑乘 王 罗马 魔性 阿尔托莉雅脸 圆桌骑士 被布伦希尔德所爱 希腊神话男性 妖精 魔兽型
const TRAITS = [2, 2000, 2002, 2009, 2113, 2004, 2019, 2007, 2795, 2012, 2114, 1177, 2632];
const ints = (x, ok) => (Array.isArray(x) ? x.filter((n) => ok.includes(n)) : []);
const CLASSES = ['Saber', 'Archer', 'Lancer', 'Rider', 'Caster', 'Assassin', 'Berserker', 'Ruler', 'Avenger', 'Alterego',
  'MoonCancer', 'Foreigner', 'Pretender', 'Shielder', 'Beast'];

// a class's name in the page's language (profile.cls.*: saber, alterEgo, moonCancer ...), else as it is
export function clsName(c) {
  const key = 'profile.cls.' + ({ Alterego: 'alterEgo' }[c] ?? c[0].toLowerCase() + c.slice(1));
  const name = t(key);
  return name === key ? c : name;
}

/** The servants of a table, filtered: names and other names that start with the
 * query first, then those that contain it; else by name, as the old list was.  A row that is
 * another's form (data.forms: 玛修·基列莱特(奥特瑙斯) / (Paladin)) is left out: her ascension picks it. */
export function servantList(data, { query = '', cls = '', star = -1, only = null } = {}) {
  if (!data) return [];
  const forms = data.forms ?? {};
  const list = matchServants(data, query)
    .filter((s) => !forms[s.name])
    .filter((s) => (!cls || s.cls === cls) && (star === -1 || s.star === star) && (!only || only.includes(s.cls)));
  return query.trim() ? list : list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The old program's servant browser: search, rarity, class words, faces. `extra`: more
 * buttons at the end of the search row (随机).  `mark(servant)`: a small ★ on its face (组队's 常用).  `many`: a
 * list to choose many from (组队's supports): those not chosen gray, the chosen first (Enter still takes the best match),
 * every one shown (the others: the first 240; the supports are every servant, and those not chosen came after the cut).
 * `names`: a Set, only those servants (组队's own: the roster).  `attrs`: {Atlas id: [attribute, [trait ids]]}, rows to
 * narrow by the servant's attribute (天地人星兽), alignment (one of each axis) and traits (all those chosen); one with
 * none known shows only when none is chosen.  `event`: a Set of Atlas ids, the quest's event's bonus servants (活动从者:
 * a chip that shows only those; not remembered).  `bar(shown, narrowed)`: a row above the search, given the servants
 * shown and whether a filter (search, rarity, class, attribute, alignment, traits, event) narrows them.  `outLabel`: the ones
 * isOn are left out (羁绊's 排除), drawn gray with this word across their face and their name struck through.  It opens on the class and rarity chosen last
 * (in any picker), unless this one has none of them (羁绊's Grand slots take one class); the
 * search starts empty. */
export function ServantPicker({ data, isOn = () => false, onPick, only = null, extra = null, mark = null, many = false, names = null,
  attrs = null, event = null, bar = null, outLabel = null }) {
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState(() => {
    const last = recall(KEY, {});
    return { cls: typeof last.cls === 'string' ? last.cls : '', star: Number.isInteger(last.star) ? last.star : -1,   // star -1: every rarity
      attr: ATTRIBUTES.includes(last.attr) ? last.attr : '',
      order: ORDER.includes(last.order) ? last.order : 0, moral: MORAL.includes(last.moral) ? last.moral : 0, traits: ints(last.traits, TRAITS) };
  });
  const choose = (change) => { const next = { ...chosen, ...change }; setChosen(next); keep(KEY, next); };
  const setCls = (c) => choose({ cls: c });
  const setStar = (n) => choose({ star: n });
  const setAttr = (a) => choose({ attr: a });
  const flipTrait = (n) => choose({ traits: chosen.traits.includes(n) ? chosen.traits.filter((x) => x !== n) : [...chosen.traits, n] });
  const [onlyEvent, setOnlyEvent] = useState(false);
  const all = servantList(data, { only }).filter((x) => !names || names.has(x.name));
  // the class or rarity chosen last, where this picker has it (its list narrowed by `only`: else every one)
  const cls = chosen.cls && all.some((x) => x.cls === chosen.cls) ? chosen.cls : '';
  const star = chosen.star !== -1 && all.some((x) => x.star === chosen.star) ? chosen.star : -1;
  const attrOf = (x) => attrs?.[x.sn]?.[0] ?? null;
  const has = (x, n) => Boolean(attrs?.[x.sn]?.[1]?.includes(n));
  const attr = attrs && chosen.attr && all.some((x) => attrOf(x) === chosen.attr) ? chosen.attr : '';
  // what this picker's servants have of the alignments and traits (the rest aren't offered)
  const offered = (ids) => (attrs ? ids.filter((n) => all.some((x) => has(x, n))) : []);
  const orders = offered(ORDER);
  const morals = offered(MORAL);
  const traitList = offered(TRAITS);
  const order = orders.includes(chosen.order) ? chosen.order : 0;
  const moral = morals.includes(chosen.moral) ? chosen.moral : 0;
  const traits = chosen.traits.filter((n) => traitList.includes(n));
  const inEvent = (x) => Boolean(event?.has(Number(x.sn)));
  const eventCount = event ? all.filter(inEvent).length : 0;
  const evOn = onlyEvent && eventCount > 0;
  const found = servantList(data, { query, cls, star, only }).filter((x) => (!names || names.has(x.name)) && (!attr || attrOf(x) === attr)
    && (!order || has(x, order)) && (!moral || has(x, moral)) && traits.every((n) => has(x, n)) && (!evOn || inEvent(x)));
  const first = found[0];
  const list = many ? [...found.filter((x) => isOn(x)), ...found.filter((x) => !isOn(x))] : found;
  const stars = [...new Set(all.map((x) => x.star))].sort((a, b) => b - a);
  return html`
    <div>
      ${bar?.(found, found.length < all.length)}
      <div class="picker-search">
        <${SearchBox} kind="servant" value=${query} onInput=${setQuery} placeholder=${t('run.searchServant')}
               onKeyDown=${(e) => { if (e.key === 'Enter' && first) { e.stopPropagation(); onPick(first); } }} />
        <div class="seg" role="group" aria-label=${t('bond.rarity')}>
          <button type="button" class=${star === -1 ? 'is-on' : ''} aria-pressed=${String(star === -1)} onClick=${() => setStar(-1)}>${t('run.allShort')}</button>
          ${stars.map((n) => html`<button type="button" class=${star === n ? 'is-on' : ''} aria-pressed=${String(star === n)}
                                          title=${t('run.starN', { n })} onClick=${() => setStar(star === n ? -1 : n)}>${n}★</button>`)}
        </div>
        ${extra}
      </div>
      <div class="chips" role="group" aria-label=${t('bond.class')}>
        <button type="button" class=${'chip' + (!cls ? ' is-on' : '')} onClick=${() => setCls('')}>${t('run.allShort')}</button>
        ${CLASSES.filter((c) => all.some((x) => x.cls === c)).map((c) => html`
          <button type="button" class=${'chip cls-chip' + (cls === c ? ' is-on' : '')} aria-pressed=${String(cls === c)}
                  title=${clsName(c)} aria-label=${clsName(c)} onClick=${() => setCls(cls === c ? '' : c)}>
            <img src=${classIconUrl({ cls: c, star: 5 })} alt="" draggable="false" onError=${(e) => { e.currentTarget.replaceWith(c); }} />
          </button>`)}
      </div>
      ${eventCount > 0 && html`
        <div class="chips attr-chips" role="group" aria-label=${t('picker.event')}>
          <span class="chips-label">${t('picker.event')}</span>
          <button type="button" class=${'chip' + (!evOn ? ' is-on' : '')} onClick=${() => setOnlyEvent(false)}>${t('run.allShort')}</button>
          <button type="button" class=${'chip' + (evOn ? ' is-on' : '')} aria-pressed=${String(evOn)} title=${t('picker.eventHint')}
                  onClick=${() => setOnlyEvent(!evOn)}>${t('picker.eventOnly', { n: eventCount })}</button>
        </div>`}
      ${attrs && html`
        <div class="chips attr-chips" role="group" aria-label=${t('picker.attribute')}>
          <span class="chips-label">${t('picker.attribute')}</span>
          <button type="button" class=${'chip' + (!attr ? ' is-on' : '')} onClick=${() => setAttr('')}>${t('run.allShort')}</button>
          ${ATTRIBUTES.filter((a) => all.some((x) => attrOf(x) === a)).map((a) => html`
            <button type="button" class=${'chip' + (attr === a ? ' is-on' : '')} aria-pressed=${String(attr === a)}
                    onClick=${() => setAttr(attr === a ? '' : a)}>${t('picker.attr.' + a)}</button>`)}
        </div>`}
      ${orders.length + morals.length > 0 && html`
        <div class="chips attr-chips" role="group" aria-label=${t('picker.alignment')}>
          <span class="chips-label">${t('picker.alignment')}</span>
          <button type="button" class=${'chip' + (!order && !moral ? ' is-on' : '')} onClick=${() => choose({ order: 0, moral: 0 })}>${t('run.allShort')}</button>
          ${orders.map((n) => html`
            <button type="button" class=${'chip' + (order === n ? ' is-on' : '')} aria-pressed=${String(order === n)}
                    onClick=${() => choose({ order: order === n ? 0 : n })}>${t('picker.trait.' + n)}</button>`)}
          <i class="chips-sep" aria-hidden="true"></i>
          ${morals.map((n) => html`
            <button type="button" class=${'chip' + (moral === n ? ' is-on' : '')} aria-pressed=${String(moral === n)}
                    onClick=${() => choose({ moral: moral === n ? 0 : n })}>${t('picker.trait.' + n)}</button>`)}
        </div>`}
      ${traitList.length > 0 && html`
        <div class="chips attr-chips" role="group" aria-label=${t('picker.trait')}>
          <span class="chips-label">${t('picker.trait')}</span>
          <button type="button" class=${'chip' + (!traits.length ? ' is-on' : '')} onClick=${() => choose({ traits: [] })}>${t('run.allShort')}</button>
          ${traitList.map((n) => html`
            <button type="button" class=${'chip' + (traits.includes(n) ? ' is-on' : '')} aria-pressed=${String(traits.includes(n))}
                    onClick=${() => flipTrait(n)}>${t('picker.trait.' + n)}</button>`)}
        </div>`}
      <div class="picker-grid servant-grid">
        ${list.length === 0
          ? html`<div class="empty" style="grid-column: 1 / -1">${t('bond.noServant')}</div>`
          : (many ? list : list.slice(0, 240)).map((x) => html`
            <button type="button" class=${'pick star' + x.star + (isOn(x) ? (outLabel ? ' is-out' : ' is-on') : many ? ' is-dim' : '')}
                    aria-pressed=${String(isOn(x))} title=${[x.name, ...x.aliases].join(' / ')} onClick=${() => onPick(x)}>
              <img src=${faceUrl(x)} alt="" loading="lazy" /><span>${x.name}</span>${mark?.(x) && html`<i class="pick-mark" aria-hidden="true">★</i>`}
              ${outLabel && isOn(x) && html`<i class="pick-out">${outLabel}</i>`}
            </button>`)}
      </div>
    </div>`;
}
