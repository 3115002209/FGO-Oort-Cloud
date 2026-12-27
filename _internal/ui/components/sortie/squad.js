// 出击: the 编队 as six cards edited in place (click to change, ⋯ for support, CE, portrait and removal, drag to swap).
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { call } from '../../core/api.js';
import { notice, run, store, t } from '../../core/app.js';
import {
  GRAND_SLOTS, ceList, grandOf, isGrandPlace, keptLevels, lanes, oneOwnGrand, placeCe, supportCes, withoutSupportCe,
  grandGivenUp, lockedLimit, swapPlaces,
} from '../../core/team.js';
import { DEFAULT_LIMIT, STAGE_OF, ascensionChoices, withLimit, withUnit } from '../../core/sim.js';
import { AscensionSelect } from '../sim.js';
import { pickLanguage } from '../../core/i18n.js';
import { MenuButton } from '../menu.js';
import { ceFallback, ceTipFor, ceUrl, picturesFor, servantPicUrl, supportWords, useBondCes } from '../support.js';
import { artUrl, formArt, grandClassIconUrl, placeArt, servantOf, uiUrl } from '../../core/resources.js';
import { tintOf, trim, sixOf, supportPlaceOf, markSupport } from './view.js';

// ------------------------------------------------------------- the head
// What the support asks, in a line; a click opens the support editor.
// 助战 in the 编队 card's head: the picture, the CEs and the conditions in a line; a click edits them.
export function SupportLine({ team, locked, open }) {
  const s = team.support;
  const ces = supportCes(s);
  const words = supportWords(s);
  return html`
    <button type="button" class="hm-support" disabled=${locked} title=${t('support.edit')} onClick=${() => open({ kind: 'support' })}>
      <span>${t('task.support')}</span>
      ${!s
        ? html`<b>${t('support.first')}</b>`
        : html`
          ${s.servant ? html`<img src=${servantPicUrl(s.servant, team)} alt="" /><b>${s.servant}</b>` : html`<b>${t('support.anyServant')}</b>`}
          ${ces.slice(0, 3).map((c) => html`<img src=${ceUrl(c, team)} alt=${c} title=${ceTipFor(c, team)} onError=${ceFallback(c, team)} />`)}
          ${ces.length > 3 && html`<em>+${ces.length - 3}</em>`}
          ${words.length > 0 && html`<em>${words.join(' · ')}</em>`}`}
    </button>`;
}

// The party's COST against the master's limit: red when over, since the game
// won't save such a party (超过消耗上限).  The limit comes from the master's
// level read with AP (Atlas's level table), else from the AP max, unless set by
// hand; a click opens CostDialog.
export function CostPill({ cost, open }) {
  if (!cost) return null;
  const over = cost.limit && cost.total > cost.limit;
  const title = [t('run.costHint'), ...cost.places.map((p, i) => (p && !p.support
    ? `${i + 1}. ${p.servant} ${p.cost}${p.ce ? ` + ${p.ce} ${p.ceCost}` : ''}` : null)).filter(Boolean),
  cost.limit ? t('run.costFrom.' + cost.how) : t('run.costNoLimit'),
  cost.unknown.length ? t('run.costUnknown', { names: cost.unknown.join('、') }) : null].filter(Boolean).join('\n');
  return html`<button type="button" class=${'k-pill hm-cost ' + (over ? 'bad' : 'ok')} title=${title} onClick=${() => open({ kind: 'cost' })}>COST ${cost.total}${cost.limit ? ` / ${cost.limit}` : ''}</button>`;
}

// ------------------------------------------------------------- 编队
// A place's card: the portrait with the CE under it as the game's long strip (the
// support's every CE it takes, a Grand support's per slot, as the old program
// showed them), then who it is: level, NP level, skill and append skill levels
// as numbers.  The numbers are the team's own (战斗模拟's settings for the place,
// which 导入 Chaldea sets), else what farming read about the account's servant
// (roster.json; bond NEXT in the tooltip).
export function Squad({ team, edit, locked, open }) {
  const data = picturesFor(team);
  const choicesOf = useAscensions(team);
  const roster = store.state.value.roster?.servants?.[team.server] ?? null;     // read while farming
  const place = supportPlaceOf(team, data);
  const dragFrom = useRef(null);
  const [over, setOver] = useState(null);
  // a servant dragged to another place takes what its place keeps with it (core/team.js swapPlaces: its ascension
  // and levels in sim.units too, so its picture and ascension stay one)
  const swap = (a, b) => edit((x) => { swapPlaces(x, a, b); });
  // own Grand servants' 羁绊 slots: only each one's own max-bond CE goes there
  const grandAsk = sixOf(team.ces).map((e, k) => (isGrandPlace(e) && (team.servants ?? [])[k] && team.supportPlace !== k + 1
    ? { servant: team.servants[k], bond: e.bond ?? null } : null));
  const bonds = useBondCes(team.server, grandAsk);
  const setBond = (k, name) => edit((x) => {
    const c = sixOf(x.ces);
    if (isGrandPlace(c[k])) c[k] = { ...c[k], bond: name ?? null };
    x.ces = trim(c);
  });
  // a bond CE not known here: asked of Atlas Academy (its CE list, fetched once)
  const [asking, setAsking] = useState(null);
  const askBond = (k) => {
    setAsking(k);
    run(call('teams.bondCes', { server: team.server, places: [{ servant: team.servants[k], bond: null }], online: true })
      .then((r) => {
        const ce = r.places?.[0]?.ce;
        if (ce) setBond(k, ce);
        else notice.value = { key: 'run.bondCeNone', detail: team.servants[k] };
      })).finally(() => setAsking(null));
  };
  // one Grand place of one's own (the support may be the second; 终章柱子战 up to six in all): one made past the cap takes
  // the place oneOwnGrand gives up
  const ownGrandAt = grandGivenUp(team);
  const row = (lane, i) => {
        const servant = servantOf(data, lane.name);
        const isSupport = place === lane.place && Boolean(lane.name);
        const n = placeArt(team, i, servant, choicesOf(lane.name));
        const drop = locked ? {} : {
          onDragOver: (e) => { if (dragFrom.current !== null && dragFrom.current !== i) { e.preventDefault(); setOver(i); } },
          onDragLeave: () => setOver(null),
          onDrop: (e) => { e.preventDefault(); setOver(null); if (dragFrom.current !== null && dragFrom.current !== i) swap(dragFrom.current, i); },
        };
        if (!lane.name) {
          return html`
            <button type="button" role="listitem" class=${'hm-place is-empty' + (over === i ? ' is-dragover' : '')} disabled=${locked}
                    onClick=${() => open({ kind: 'servant', place: lane.place })} ...${drop}>
              ${data && html`<img class="hm-back" src=${uiUrl('cardback')} alt="" aria-hidden="true" onError=${(e) => { e.currentTarget.hidden = true; }} />`}
              <span>+ ${t('run.addServant', { n: lane.place })}</span>
            </button>`;
        }
        const known = isSupport ? null : roster?.[servant?.name ?? lane.name] ?? roster?.[lane.name] ?? keptLevels(team, i);
        const entry = isSupport ? null : (team.ces ?? [])[i] ?? null;   // this place's CE, or a Grand servant's three
        const grand = isGrandPlace(entry);
        const own = grand ? GRAND_SLOTS.some((slot) => entry[slot]) : placeCe(entry);
        const unit = (team.units ?? [])[i] ?? null;
        const stats = statsOf(unit, known);
        // the ascension it starts in (战斗模拟): the team file's, else the roster's, else 灵基3; a support's only its own
        const kept = unit?.limit;                                     // team.units: the file's sim.units (viewOf)
        const fixed = lockedLimit(lane.name, team.quest);              // 终章's 玛修: 圣骑士, whatever is set
        const ownLimit = fixed ?? (Number.isInteger(kept) && kept >= 0 ? kept : null);
        const knownTitle = [stats.from === 'team' ? t('run.statsTeam') : stats.from === 'roster' ? t('run.statsRoster') : null,
          known?.bondFrom !== 'lantern' && known?.bondNext != null && `${t('run.knownBond')} ${known.bondNext.toLocaleString()}`,
          known?.seen && t('run.knownSeen', { when: known.seen.replace('T', ' ') })].filter(Boolean).join('\n') || null;
        const strips = isSupport ? supportStrips(team.support)
          : grand ? GRAND_SLOTS.map((slot) => ({ name: entry[slot] ?? null, slot }))
          : [{ name: placeCe(entry), slot: null }];
        const remove = () => edit((x) => {
          const names = sixOf(x.servants);
          const art = sixOf(x.art);
          names[i] = null;
          art[i] = null;
          x.servants = trim(names);
          x.art = trim(art);
        });
        const menu = [
          { label: t('run.change'), onClick: () => open({ kind: 'servant', place: lane.place }) },
          // a party always has one support: the support's place is never unset or emptied, only moved (set on another
          // place, or dragged) or given another servant (改换)
          !isSupport && { label: t('bond.setSupport'), onClick: () => edit((x) => markSupport(x, lane.place)) },
          isSupport ? { label: t('support.edit'), onClick: () => open({ kind: 'support' }) }
                    : { label: t('run.placeCe') + '…', onClick: () => open({ kind: 'ce', place: lane.place }) },
          !isSupport && { label: !grand && ownGrandAt >= 0 ? `${t('run.grandPlace')} · ${t('run.grandMove', { n: ownGrandAt + 1 })}` : t('run.grandPlace'),
            mark: grand ? '✓' : '', onClick: () => edit((x) => {
            const c = sixOf(x.ces);
            c[i] = isGrandPlace(c[i]) ? placeCe(c[i]) : { normal: c[i] ?? null };       // the one CE stays, as the normal one
            x.ces = c;
            oneOwnGrand(x, i);                                                             // the one before goes back to one CE
            x.ces = trim(x.ces);
          }) },
          grand && entry.bond && { label: `${t('run.bondType')} · ${t('run.bondType.' + (entry.bondType === 'np50' ? 'np50' : 'initial'))}`,
            title: t('run.bondTypeOwnHint'), onClick: () => edit((x) => {
            const c = sixOf(x.ces);
            const next = c[i]?.bondType === 'np50' ? 'initial' : 'np50';           // the bond slot's two options, one or the other
            c[i] = { ...c[i], bondType: next };
            if (next === 'initial') delete c[i].bondType;                          // the default isn't written
            x.ces = trim(c);
          }) },
          own && { label: t('run.takeOffCe'), onClick: () => edit((x) => { const c = sixOf(x.ces); c[i] = isGrandPlace(c[i]) ? {} : null; x.ces = trim(c); }) },
          servant && servant.arts > 1 && { label: t('run.art') + '…', onClick: () => open({ kind: 'art', place: lane.place }) },
          !isSupport && { sep: true },
          !isSupport && { label: t('run.remove'), onClick: remove },
        ].filter(Boolean);
        const isGrand = grand || (isSupport && Boolean(team.support?.grand));     // 冠位: its class's Grand mark on the card
        const pickCe = (slot = null) => open(isSupport ? { kind: 'support' } : { kind: 'ce', place: lane.place, slot });
        // a strip's ✕: this place's CE (a Grand servant's: that slot's), or the support's CE shown
        const removeCe = (name, slot = null) => edit((x) => {
          if (isSupport) { x.support = withoutSupportCe(x.support, name, slot); return; }
          const c = sixOf(x.ces);
          c[i] = isGrandPlace(c[i]) ? { ...c[i], [slot ?? 'normal']: null } : null;
          x.ces = trim(c);
        });
        // as the game's party screen: the card (the art, the number or SUPPORT top left, the
        // CEs' strips over its foot), under it the name, class and stars, Lv · 宝具, 技能, 追加
        return html`
          <div role="listitem" class=${'hm-place hm-card' + (isSupport ? ' is-assist' : '') + (over === i ? ' is-dragover' : '')} ...${drop}>
            <div class="hm-frame">
              <div class="hm-pic" style=${servant ? '' : `background: ${tintOf(lane.name, lane.place)}`} draggable=${!locked} role="button" tabindex="0"
                   title=${t(locked ? 'run.laneLocked' : 'run.laneHint', { name: servant?.name ?? lane.name })}
                   onDragStart=${(e) => { dragFrom.current = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); }}
                   onDragEnd=${() => { dragFrom.current = null; setOver(null); }}
                   onClick=${() => { if (!locked) open({ kind: 'servant', place: lane.place }); }}
                   onKeyDown=${(e) => { if (e.key === 'Enter' && !locked) open({ kind: 'servant', place: lane.place }); }}>
                ${servant
                  ? html`<img src=${artUrl(servant, n)} alt=${servant.name} draggable="false" />`
                  : html`<span class="hm-initial" aria-hidden="true">${[...lane.name][0]}</span>`}
              </div>
              <span class="hm-tag">${isSupport ? html`<b>SUPPORT</b>` : lane.place}</span>
              ${isGrand && grandClassIconUrl(servant) && html`
                <img class="hm-gclass" src=${grandClassIconUrl(servant)} alt=${t('run.grandClass', { cls: servant.cls })}
                     title=${t('run.grandClass', { cls: servant.cls })} draggable="false" onError=${(e) => { e.currentTarget.hidden = true; }} />`}
              <${CeStrips} strips=${strips} team=${team} support=${isSupport} grand=${isGrand} locked=${locked} onPick=${pickCe} onRemove=${removeCe}
                bond=${grand ? (bonds && asking !== i ? bonds[i] ?? { ce: null, ok: null } : undefined) : null}
                onBond=${(name) => setBond(i, name)} onAsk=${() => askBond(i)}
                head=${servant && !isSupport && html`<${AscensionSelect} className="hm-asc" short choices=${choicesOf(lane.name)} limit=${ownLimit ?? known?.limit ?? DEFAULT_LIMIT}
                  disabled=${locked || fixed != null} title=${fixed != null ? t('battle.form.lockedPillar') : null}
                  onPick=${(limit) => edit((x) => setStart(x, i, limit, choicesOf(lane.name), servant))} />`} />
            </div>
            <div class="hm-info" title=${knownTitle}>
              <button type="button" class="hm-name" disabled=${locked} title=${t('run.changeHint')} onClick=${() => open({ kind: 'servant', place: lane.place })}>${servant?.name ?? lane.name}</button>
              <span class="hm-cls">${servant ? html`${(servant.cls ?? '').toUpperCase()}${servant.star > 0 && html`<i aria-label=${servant.star + '★'}>★${servant.star}</i>`}` : t(lane.back ? 'run.back' : 'run.front')}
                ${isGrand && html`<b class="hm-grand" title=${t('run.grandPlace')}>${t('run.grandMark')}</b>`}</span>
              ${(stats.level || stats.np) && html`
                <span class="hm-kv">${stats.level ? html`Lv <b>${stats.level}</b>` : ''}${stats.level && stats.np ? html`<i>·</i>` : ''}${stats.np ? html`${t('run.knownNp')} <b>${stats.np}</b>` : ''}</span>`}
              ${stats.skills && html`<${Levels} label=${t('run.skillsShort')} values=${stats.skills} />`}
              ${stats.appends && html`<${Levels} label=${t('run.appendsShort')} values=${stats.appends} />`}
            </div>
            ${!locked && html`<${MenuButton} className="hm-more" title=${t('run.more')} items=${menu}>⋯</${MenuButton}>`}
          </div>`;
  };
  const all = lanes(team);
  return html`
    <div class="hm-squad" role="list" aria-label=${t('run.lineup')}>
      <div class="hm-group"><small>${t('run.front')}</small><div>${all.slice(0, 3).map((lane, k) => row(lane, k))}</div></div>
      <div class="hm-group"><small>${t('run.back')}</small><div>${all.slice(3).map((lane, k) => row(lane, k + 3))}</div></div>
    </div>`;
}

/** A place's numbers: the team's own (战斗模拟's settings, 导入 Chaldea's) over what farming read. */
function statsOf(unit, known) {
  const five = (list) => (Array.isArray(list) && list.some((v) => v != null && v !== 0)
    ? Array.from({ length: 5 }, (_, k) => list[k] ?? (list === unit?.appends ? 0 : null)) : null);
  return {
    level: unit?.level ?? known?.level ?? null,
    np: unit?.np ?? known?.np ?? null,
    skills: Array.isArray(unit?.skills) ? unit.skills : Array.isArray(known?.skills) ? known.skills : null,
    appends: five(unit?.appends) ?? five(known?.appends),
    from: unit && Object.keys(unit).length ? 'team' : known ? 'roster' : null,
  };
}

/** The support's CEs as strips: a Grand support's per slot (each it takes), else each it takes. */
// One strip per CE slot as the support wears it: a slot's other names are what the search
// also takes (any one of them), shown as "+n" on its strip, not as more CEs worn.
function supportStrips(support) {
  if (support?.grand) {
    const g = grandOf(support);
    return GRAND_SLOTS.map((slot) => ({ name: g[slot][0] ?? null, slot, alts: g[slot].slice(1) }));
  }
  const names = ceList(support?.ce);
  return [{ name: names[0] ?? null, slot: null, alts: names.slice(1) }];
}

// Levels as plain numbers (skills, append skills), "10/9/10": 10 in gold, 0 dim.
// All alike (a servant whose appends are all 10) is said once: "10 ×5".
/** The support's starting ascension for the 助战 modal: {choices, limit (null: the default), onPick},
 *  or null with no support place or no servant in it.  Kept as its place's (team sim.units). */
/** The support place's own levels for the support dialog (the same sim.units entry 战斗模拟 reads and
 *  the task checks the support against): {values, put(patch)}, or null without a support place. */
export function supportUnit(team, edit) {
  const i = (team?.supportPlace ?? 0) - 1;
  if (i < 0) return null;
  return { values: (team.units ?? [])[i] ?? {},
    put: (patch) => edit((x) => { const sim = withUnit(x, i, patch); if (sim) x.sim = sim; else delete x.sim; }) };
}

export function supportAscension(team, data, choicesOf, edit) {
  const i = (team?.supportPlace ?? 0) - 1;
  const name = i >= 0 ? (team.servants ?? [])[i] : null;
  if (!name) return null;
  const kept = (team.units ?? [])[i]?.limit;
  const choices = choicesOf(name);
  return { choices, limit: Number.isInteger(kept) && kept >= 0 ? kept : null,
    onPick: (limit) => edit((x) => setStart(x, i, limit, choices, servantOf(data, name))) };
}

/** Team `x` (a draft being edited) with place i starting in `limit` (null: the default), and its card
 *  showing that form's picture (art files: 灵基1–4, then costumes, as the faces). */
function setStart(x, i, limit, choices, servant) {
  const sim = withLimit(x, i, limit);
  if (sim) x.sim = sim; else delete x.sim;
  const pic = Number.isInteger(limit) ? formArt(servant, limit, choices.find((o) => o.limit === limit)?.face ?? STAGE_OF[limit]) : null;
  if (pic && servant && pic <= servant.arts) { const art = sixOf(x.art); art[i] = pic === 1 ? null : pic; x.art = trim(art); }
}

// 灵基1–4, until the servants' forms are read (and for one not downloaded): then its costumes too
const ASCENSIONS = ascensionChoices({ faces: [] });
const FORMS = new Map();                 // sim.team's servants by request, kept while the program runs

/** Each servant's starting forms for the 出击 picker, costumes included: its trim from sim.team (as the
 *  战斗 page reads it), 灵基1–4 until that comes back. name -> ascensionChoices. */
export function useAscensions(team) {
  const servers = team?.server ?? 'CH';
  const names = [...new Set((team?.servants ?? []).filter(Boolean))].sort();
  const lang = pickLanguage(store.state.value?.settings?.language ?? null, typeof navigator !== 'undefined' ? navigator.languages : []);
  const key = JSON.stringify([servers, names, lang]);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!names.length) return undefined;
    let asked = FORMS.get(key);
    if (asked && !asked.then) return undefined;                // read already
    if (!asked) {
      asked = call('sim.team', { server: servers, servants: names, ces: [], lang })
        .then((data) => { FORMS.set(key, data?.servants ?? {}); })
        .catch(() => { FORMS.delete(key); });
      FORMS.set(key, asked);
    }
    let live = true;
    asked.then(() => { if (live) setTick((n) => n + 1); });
    return () => { live = false; };
  }, [key]);
  const got = FORMS.get(key);
  const svts = got && !got.then ? got : null;
  return (name) => {
    const own = svts?.[name] ? ascensionChoices(svts[name]) : [];
    return own.length ? own : ASCENSIONS;
  };
}

function Levels({ label, values }) {
  const one = values.length > 3 && values.every((v) => v === values[0]) ? values[0] : undefined;
  const cls = (v) => (v === 10 ? 'is-max' : v ? '' : 'is-off');
  return html`
    <span class="hm-levels" title=${`${label} ${values.map((v) => v ?? '-').join(' / ')}`}><em>${label}</em>${one !== undefined
      ? html`<b class=${cls(one)}>${one ?? '-'}</b><i class="is-times">×${values.length}</i>`
      : values.map((v, k) => html`${k > 0 && html`<i>/</i>`}<b class=${cls(v)}>${v ?? '-'}</b>`)}</span>`;
}

// A place's CEs over the art's foot as the game's long strips (the old program's
// support banners): one per CE, a Grand servant's with its slot's letter.  A place of
// one's own without a CE shows "+ 礼装" when the card is pointed at; one's own Grand
// servant shows its three slots, an empty one as "+ 普" / "+ 羁" / "+ 报"; a support
// without one shows nothing (its CEs are set under 助战).
// `head`: what sits on the CEs' top-left, over the first slot (the place's starting ascension).
// No CE worn (a Grand servant's three slots all empty too): one empty slot, the card's layout alike.
function CeStrips({ strips, team, support, grand, locked, onPick, onRemove, bond, onBond, onAsk, head }) {
  const named = strips.filter((s) => s.name);
  const top = head ? html`<div class="hm-strips-head">${head}</div>` : null;
  if (!named.length) {
    return html`
      <div class="hm-strips">${top}
        <button type="button" class="hm-strip is-empty" disabled=${locked} title=${t(support ? 'support.edit' : 'run.placeCeButtonHint')}
                onClick=${() => onPick(grand ? 'normal' : null)}>+ ${t('run.ceShort')}</button>
      </div>`;
  }
  // a named strip in a box with its ✕ (takes it off the card), seen when the strip is pointed at
  const boxed = (s, strip) => (locked || !onRemove ? strip : html`
    <span class="hm-strip-box">${strip}
      <button type="button" class="hm-strip-x" title=${t('run.removeCe', { name: s.name })} aria-label=${t('run.removeCe', { name: s.name })}
              onClick=${(e) => { e.stopPropagation(); onRemove(s.name, s.slot); }}>✕</button>
    </span>`);
  if (grand) {
    // a Grand servant's three slots, one's own or the support's (each strip opens the support's
    // dialog there, and shows the other CEs its search also takes as +n);
    // one's own 羁绊 slot holds only the servant's own max-bond CE: offered, not picked; pointed at it
    // shows the CE's effect, as the other slots do (taken off only with its ✕)
    const bondStrip = (s) => {
      const own = bond?.ce ?? null;
      if (s.name) {
        const wrong = bond?.ok === false;
        return boxed(s, html`
          <button type="button" class=${'hm-strip' + (wrong ? ' is-bad' : '')} disabled=${locked}
                  title=${`${wrong ? `${t('run.bondWrong', { name: s.name, own: own ?? '?' })}\n\n` : ''}${t('run.grand.bond')}：${ceTipFor(s.name, team)}`}
                  onClick=${() => { if (wrong) onBond(own); }}>
            <img src=${ceUrl(s.name, team)} alt=${s.name} draggable="false" />
            <em>${t('run.grandShort.bond')}</em>
          </button>`);
      }
      return html`
        <button type="button" class="hm-strip is-empty" disabled=${locked || bond === undefined}
                title=${own ? t('run.bondAdd', { name: own }) : t(bond === undefined ? 'run.bondLooking' : 'run.bondAsk')}
                onClick=${() => (own ? onBond(own) : onAsk())}>
          + ${t('run.grandShort.bond')}
        </button>`;
    };
    return html`
      <div class="hm-strips">${top}
        ${strips.map((s) => (s.slot === 'bond' && !support ? bondStrip(s) : s.name
          ? boxed(s, html`
            <button type="button" class="hm-strip" disabled=${locked} onClick=${() => onPick(s.slot)}
                    title=${`${t('run.grand.' + s.slot)}：${ceTipFor(s.name, team)}${s.alts?.length ? `\n${t('run.ceAlts', { names: s.alts.join('、') })}` : ''}`}>
              <img src=${ceUrl(s.name, team)} alt=${s.name} draggable="false" onError=${ceFallback(s.name, team)} />
              <em>${t('run.grandShort.' + s.slot)}</em>
              ${s.alts?.length > 0 && html`<span class="hm-strip-alt">+${s.alts.length}</span>`}
            </button>`)
          : html`
            <button type="button" class="hm-strip is-empty" disabled=${locked} title=${t('run.grand.' + s.slot)} onClick=${() => onPick(s.slot)}>
              + ${t('run.grandShort.' + s.slot)}
            </button>`))}
      </div>`;
  }
  return html`
    <div class="hm-strips">${top}
      ${named.map((s) => boxed(s, html`
        <button type="button" class="hm-strip" disabled=${locked} onClick=${() => onPick()}
                title=${`${s.slot ? t('run.grand.' + s.slot) + '：' : ''}${ceTipFor(s.name, team)}${s.alts?.length ? `\n${t('run.ceAlts', { names: s.alts.join('、') })}` : ''}`}>
          <img src=${ceUrl(s.name, team)} alt=${s.name} draggable="false" onError=${ceFallback(s.name, team)} />
          ${s.slot && html`<em>${t('run.grandShort.' + s.slot)}</em>`}
          ${s.alts?.length > 0 && html`<span class="hm-strip-alt">+${s.alts.length}</span>`}
        </button>`))}
    </div>`;
}
