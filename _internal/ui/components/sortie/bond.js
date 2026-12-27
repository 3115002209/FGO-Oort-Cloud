// 出击: 满羁绊 (the stops, 梦火, 满羁绊后换人继续刷) as one dialog and in words.
import { useEffect, useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { call } from '../../core/api.js';
import { run, store, t } from '../../core/app.js';
import { teamState } from '../../core/teamfile.js';
import { lanternsAfter, passengerPlaces } from '../../core/team.js';
import { Modal } from '../modal.js';
import { ServantPicker } from '../servant-picker.js';
import { picturesFor } from '../support.js';
import { faceUrl, servantOf } from '../../core/resources.js';
import { sixOf, oneParty, supportPlaceOf } from './view.js';

// ------------------------------------------------------------- dialogs
/** The 梦火 still to feed per place: each servant's count, less what she was fed already by any team
 *  (config/lanterns.json, kept by the program per servant, not in the team file). */
export function lanternsLeft(team) {
  const set = sixOf(team?.lanterns).map((v) => v ?? 0);
  return lanternsAfter(store.state.value.lanterns?.fed, set, sixOf(team?.servants));
}

/** 满羁绊 in a few words: the 梦火 to feed and whether a cap stops the task. */
export function bondWords(team) {
  const n = lanternsLeft(team).reduce((a, b) => a + b, 0);
  return [n > 0 && t('run.bondSet', { n }), team?.bondStop && t('run.bondStopShort')].filter(Boolean).join(' · ');
}

/** What the task does when the results show 最大值 (flows/quest.py), laid out in the order it acts: ① 梦火 by
 * place (不管: run.stop.ignoreBond, per servant), ② run.swap for a passenger (a back-row servant who never fights,
 * marked 只挂羁绊), ③ run.stop.bondMax: end the team or keep farming.  Each servant's row spells out her chain. */
export function BondDialog({ team, edit, onClose }) {
  const data = picturesFor(team);
  const support = supportPlaceOf(team, data);
  const places = sixOf(team.servants).map((name, k) => ({ name, place: k + 1 })).filter((p) => p.name && p.place !== support);
  const riders = passengerPlaces(team.plan, team.servants, support);
  const stopOf = (r, f) => {
    const s = { ...(r.stop ?? {}) };
    f(s);
    r.stop = Object.keys(s).length ? s : undefined;
  };
  const change = (f) => edit((x) => { const r = { ...(x.run ?? {}) }; f(r); x.run = r; });
  // a servant's 梦火 count is hers in every team (config/lanterns.json), not this team file's
  const setCount = (name, n) => run(call('lanterns.set', { servant: name, count: n }));
  // 不管 is the servant's in every team (config/lanterns.json), not this team file's
  const setIgnore = (name, on) => run(call('lanterns.ignore', { servant: name, on }));
  const setStop = (on) => change((r) => stopOf(r, (s) => { if (on) s.bondMax = true; else delete s.bondMax; }));
  const [picking, setPicking] = useState(false);
  const bench = team.swap ?? [];
  const setBench = (list) => change((r) => { r.swap = list.length ? list : undefined; });
  // 自动选: one added by hand joins the account's own, tried first (run.swapFirst) and no longer left out (run.swapSkip)
  const toggleBench = (name) => change((r) => {
    const on = !bench.includes(name);
    const without = (k) => { const l = (r[k] ?? []).filter((n) => n !== name); r[k] = l.length ? l : undefined; };
    without('swap');
    if (on) r.swap = [...(r.swap ?? []), name].slice(0, 20);
    if (team.swapAuto) {
      without('swapFirst');
      without('swapSkip');
      if (on) r.swapFirst = [name, ...(r.swapFirst ?? [])].slice(0, 20);
    }
  });
  if (picking) {
    return html`
      <${Modal} title=${t('run.swapPick')} onClose=${() => setPicking(false)} width=${860}
        actions=${html`<span class="muted hint">${t('run.swapPickHint')}</span><span class="grow"></span>
          <button type="button" class="btn primary" onClick=${() => setPicking(false)}>${t('run.ok')}</button>`}>
        ${data
          ? html`<${ServantPicker} data=${data} many=${true} isOn=${(x) => bench.includes(x.name)} onPick=${(x) => toggleBench(x.name)} />`
          : html`<p class="muted">${t('run.noData')}</p>`}
      </${Modal}>`;
  }
  const left = lanternsLeft(team);
  const fed = left.some((v, i) => v !== (team.lanterns[i] ?? 0));
  // the chain her place goes through at max bond: 梦火 left → a swap (passengers only) → end or go on
  const flow = (place, ignored) => ignored ? t('run.bondFlowIgnore') : [
    left[place - 1] > 0 && t('run.bondFlowFeed', { n: left[place - 1] }),
    team.swapOn && riders.includes(place) && t('run.bondFlowSwap'),
    t(team.bondStop ? 'run.bondFlowEnd' : 'run.bondFlowOn'),
  ].filter(Boolean).join(' → ');
  return html`
    <${Modal} title=${t('run.bondTitle')} onClose=${onClose}
      actions=${html`<span class="grow"></span><button class="btn primary" onClick=${onClose}>${t('run.ok')}</button>`}>
      <p class="hint">${t('run.bondIntro')}</p>
      <p class="hint">${t('run.lanternShared')}</p>
      ${places.length
        ? html`<div class="bond-places">
            ${places.map(({ name, place }) => {
              const ignored = team.bondIgnore.includes(place);
              const n = team.lanterns[place - 1];
              return html`
                <div class="bond-place">
                  <span class="no">${place}</span>
                  <span class="grow bond-who">
                    <span>${servantOf(data, name)?.name ?? name}
                      ${team.swapOn && riders.includes(place) && html` <small class="k-pill bond-rider" title=${t('run.swapRiderHint')}>${t('run.swapRider')}</small>`}</span>
                    <small class=${'bond-flow' + (ignored ? ' is-off' : '')} title=${t('run.bondFlowHint')}>${flow(place, ignored)}</small>
                  </span>
                  <span class=${'bond-lanterns' + (ignored ? ' is-hidden' : '')} title=${t('run.lanternCount')}>${t('run.lanternCount')}
                    <span class="bond-count">
                      <button type="button" aria-label=${t('bond.fewer')} disabled=${ignored || n <= 0} onClick=${() => setCount(name, n - 1)}>−</button>
                      <b>${n}</b>
                      <button type="button" aria-label=${t('bond.more')} disabled=${ignored || n >= 5} onClick=${() => setCount(name, n + 1)}>+</button>
                    </span>
                    ${left[place - 1] !== n && html`<small class="muted" title=${t('run.lanternLeftHint', { n: store.state.value.lanterns?.fed?.[name] ?? 0 })}>${t('run.lanternLeft', { n: left[place - 1] })}</small>`}
                  </span>
                  <label class="check" title=${t('run.ignoreBondHint')}><input type="checkbox" checked=${ignored} onChange=${(e) => setIgnore(name, e.currentTarget.checked)} />${t('run.ignoreBond')}</label>
                </div>`;
            })}
          </div>`
        : html`<p class="muted">${t('run.bondNone')}</p>`}
      ${fed && html`<p class="hint">${t('run.lanternFed')}
        <button type="button" class="btn small" onClick=${() => run(call('lanterns.reset', { servants: places.map((p) => p.name) }))}>${t('run.lanternReset')}</button></p>`}
      <div class="bond-swap">
        <h4>${t('run.swapStep')}</h4>
        <label class="check"><input type="checkbox" checked=${team.swapOn}
          onChange=${(e) => change((r) => { r.swapOn = e.currentTarget.checked; })} />${t('run.swapTitle')}</label>
        ${team.swapOn && html`
        <p class="hint">${t(riders.length ? 'run.swapHint' : 'run.swapNoRider')}</p>
        ${oneParty(team) && html`<p class="hint">${t('run.swapGrand')}</p>`}
        <label class="check" title=${t('run.swapAutoHint')}><input type="checkbox" checked=${team.swapAuto}
          onChange=${(e) => change((r) => { if (e.currentTarget.checked) r.swapAuto = true; else delete r.swapAuto; })} />${t('run.swapAuto')}</label>
        ${team.swapAuto && html`<p class="hint">${t('run.swapAutoHint')}</p>
          <${SwapPreview} team=${team} data=${data} change=${change} />
          <p class="hint">${t('run.swapFallback')}</p>`}
        <div class="bond-bench">
          <${DragChips} items=${bench} titleOf=${() => t('battle.dragHint')} onMove=${(from, to) => setBench(moved(bench, from, to))}
            render=${(name, k) => {
              const sv = servantOf(data, name);
              return html`
                <b>${k + 1}</b>
                ${sv && html`<img class="sv-face" src=${faceUrl(sv, 1)} alt="" draggable="false" />`}
                <span>${sv?.name ?? name}</span>
                <button type="button" title=${t('run.swapRemove')} aria-label=${t('run.swapRemove')}
                        onClick=${() => toggleBench(name)}>✕</button>`;
            }} />
          <button type="button" class="btn small" disabled=${bench.length >= 20} onClick=${() => setPicking(true)}>＋ ${t('run.swapAdd')}</button>
        </div>`}
      </div>
      <div class="bond-swap bond-last">
        <h4>${t('run.bondLast')}</h4>
        <label class="check" title=${t('run.bondLastEndHint')}><input type="radio" name="bond-last" checked=${team.bondStop}
          onChange=${() => setStop(true)} />${t('run.bondLastEnd')}</label>
        <label class="check" title=${t('run.bondLastOnHint')}><input type="radio" name="bond-last" checked=${!team.bondStop}
          onChange=${() => setStop(false)} />${t('run.bondLastOn')}</label>
        <p class="hint">${t(team.bondStop ? 'run.bondLastEndHint' : 'run.bondLastOnHint')}</p>
      </div>
    </${Modal}>`;
}

/** `list` with its item at `from` moved to `to`. */
function moved(list, from, to) {
  const l = list.slice();
  const [x] = l.splice(from, 1);
  l.splice(to, 0, x);
  return l;
}

/** Chips put in order by dragging one onto another's place (满羁绊's lists): `render(item, k)` fills chip k,
 * `titleOf(item)` its tip, `onMove(from, to)` gets a drop; `fixed`: not draggable. */
function DragChips({ items, render, titleOf, onMove, fixed = false }) {
  const [from, setFrom] = useState(null);
  const [over, setOver] = useState(null);
  const done = () => { setFrom(null); setOver(null); };
  return items.map((item, k) => html`
    <span class=${'bond-bench-item' + (fixed ? '' : ' is-drag') + (from === k ? ' is-dragging' : '')
                  + (from !== null && over === k && from !== k ? (from < k ? ' is-over-after' : ' is-over') : '')}
          title=${titleOf?.(item) ?? ''} draggable=${fixed ? 'false' : 'true'}
          onDragStart=${fixed ? undefined : (e) => { setFrom(k); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(k)); }}
          onDragOver=${(e) => { if (from === null) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== k) setOver(k); }}
          onDrop=${(e) => { e.preventDefault(); if (from !== null && from !== k) onMove(from, k); done(); }}
          onDragEnd=${done}>
      ${render(item, k)}
    </span>`);
}

/** 自动从已有从者中选: who would go in each passenger place if a task started now (teams.swapPreview, the
 * team as shown, saved or not), each place's in the order they'd be tried, the most bond per run first; places
 * with the same servants in the same order shown once; at most six each (the task tries no more).  ✕ leaves a
 * servant out (run.swapSkip); dragging puts them in another order (run.swapFirst: that section's order, tried
 * first, the rest still by bond).  The place's own portrait goes before its number and name. */
function SwapPreview({ team, data, change }) {
  const [got, setGot] = useState(null);           // null: being worked out; {error} when it failed
  const shown = teamState.value;
  const raw = shown.file === team.file && shown.data ? shown.data : undefined;
  const key = JSON.stringify([team.file, raw ?? null, store.state.value.lanterns ?? null]);
  useEffect(() => {
    let live = true;
    const wait = setTimeout(() => call('teams.swapPreview', { file: team.file, data: raw })
      .then((r) => { if (live) setGot(r); }, (e) => { if (live) setGot({ error: e }); }), 300);
    return () => { live = false; clearTimeout(wait); };
  }, [key]);
  const nameOf = (n) => servantOf(data, n)?.name ?? n;
  // a section's bond per run there: one number, or each place's when they differ
  const bondOf = (x) => {
    const bonds = [...new Set(x.bonds.filter((b) => b > 0))].map((b) => b.toLocaleString());
    return bonds.length ? bonds.join(' / ') : null;
  };
  const setList = (k, list) => change((r) => { r[k] = list.length ? list : undefined; });
  const skip = team.swapSkip;
  const first = team.swapFirst;
  const leaveOut = (name) => {
    change((r) => {
      r.swapSkip = [...new Set([...(r.swapSkip ?? []), name])];
      const f = (r.swapFirst ?? []).filter((n) => n !== name);
      r.swapFirst = f.length ? f : undefined;
    });
  };
  // dragged into a new order: that section's servants tried first in it, the rest still by bond
  const reorder = (names, from, to) => {
    const l = moved(names, from, to);
    setList('swapFirst', [...l, ...first.filter((n) => !l.includes(n))].slice(0, 20));
  };
  const kept = html`
    ${first.length > 0 && html`<p class="hint">${t('run.swapFirstSet')}
      <button type="button" class="btn small" onClick=${() => setList('swapFirst', [])}>${t('run.swapFirstReset')}</button></p>`}
    ${skip.length > 0 && html`<div class="bond-preview-row is-skipped">
      <span class="bond-preview-place">${t('run.swapSkipped', { n: skip.length })}</span>
      <span class="bond-bench">${skip.map((name) => html`
        <span class="bond-bench-item is-out">
          <span>${nameOf(name)}</span>
          <button type="button" title=${t('run.swapSkipUndo')} aria-label=${t('run.swapSkipUndo')}
                  onClick=${() => setList('swapSkip', skip.filter((n) => n !== name))}>↺</button>
        </span>`)}</span>
    </div>`}`;
  if (got === null) return html`<p class="hint muted">${t('run.swapPreviewBusy')}</p>${kept}`;
  if (got.error || got.why === 'noRider') return kept;
  if (got.why === 'noGrands') return html`<p class="hint">${t('run.swapPreviewNoGrands')}</p>`;
  const note = !got.auto && html`<p class="hint">${t('run.swapPreviewNoLogin')}</p>`;
  if (got.why) return html`${note}<p class="hint">${t('run.swapPreviewNone')}</p>${kept}`;
  // places choosing the same servants in the same order: one section
  const groups = [];
  for (const p of got.places) {
    const same = groups.find((g) => g.names.length === p.names.length && g.names.every((x, k) => x.name === p.names[k].name));
    if (same) { same.places.push(p); same.names.forEach((x, k) => x.bonds.push(p.names[k].bond)); }
    else groups.push({ places: [p], names: p.names.map((x) => ({ name: x.name, bonds: [x.bond] })) });
  }
  return html`
    ${note}
    <div class="bond-preview">
      <p class="hint">${t('run.swapPreview')}</p>
      ${groups.map((g) => {
        const names = g.names.map((x) => x.name);
        return html`
        <div class="bond-preview-row">
          <span class="bond-preview-place">${g.places.map((p, k) => {
            const sv = p.servant && servantOf(data, p.servant);
            return html`${k > 0 && t('run.swapPreviewJoin')}<span class="bond-preview-who">
              ${sv && html`<img class="sv-face" src=${faceUrl(sv, 1)} alt="" draggable="false" />`}
              ${t('run.swapPreviewPlace', { place: p.place, name: nameOf(p.servant ?? '') })}</span>`;
          })}</span>
          <span class="bond-bench">
            ${g.names.length ? html`<${DragChips} items=${g.names} fixed=${!got.auto} onMove=${(from, to) => reorder(names, from, to)}
              titleOf=${(x) => [bondOf(x) && t('run.swapPreviewBond', { n: bondOf(x) }), got.auto && t('battle.dragHint')].filter(Boolean).join('\n')}
              render=${(x, k) => {
                const sv = servantOf(data, x.name);
                const bond = bondOf(x);
                return html`
                  <b>${k + 1}</b>
                  ${sv && html`<img class="sv-face" src=${faceUrl(sv, 1)} alt="" draggable="false" />`}
                  <span>${sv?.name ?? x.name}</span>
                  ${bond && html`<small class="muted">${bond}</small>`}
                  ${got.auto && html`
                    <button type="button" title=${t('run.swapSkip')} aria-label=${t('run.swapSkip')}
                            onClick=${() => leaveOut(x.name)}>✕</button>`}`;
              }} />` : html`<small class="muted">${t('run.swapPreviewNobody')}</small>`}
          </span>
        </div>`;
      })}
      ${kept}
    </div>`;
}
