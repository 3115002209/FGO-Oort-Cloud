// 画面库: how many labelled captures each screen has per server and the screen
// shapes covered, or the recent captures to relabel or delete; a switch in the
// bar chooses which (DESIGN.md; styles/library.css).
import { useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { run, store, t } from '../core/app.js';
import { ScreenSelect, ServerSelect } from '../components/labels.js';
import { askConfirm } from '../components/modal.js';

function Coverage({ lib }) {
  const shapes = Object.entries(lib.shapes).sort((a, b) => b[1] - a[1]);
  return html`
    <div class="lb-body">
      <section class="k-card lb-table">
        <header><h2>${t('library.coverage')}</h2></header>
        <p class="k-note">${t('library.hint')}</p>
        <div class="lb-scroll">
          <table>
            <thead>
              <tr><th>${t('library.screen')}</th>${lib.servers.map((s) => html`<th class="k-num">${t('server.' + s)}</th>`)}</tr>
            </thead>
            <tbody>
              ${lib.screens.map((screen) => html`
                <tr>
                  <td>${t('screen.' + screen)}</td>
                  ${lib.servers.map((server) => {
                    const n = lib.counts[server]?.[screen] ?? 0;
                    return html`<td class=${'k-num' + (n ? '' : ' is-none')}>${n}</td>`;
                  })}
                </tr>`)}
            </tbody>
          </table>
        </div>
      </section>
      <aside class="lb-col">
        <section class="k-card">
          <header><h2>${t('library.shapes')}</h2></header>
          ${shapes.length
            ? shapes.map(([name, n]) => html`<div class="lb-line"><span class="k-grow">${name}</span><b class="k-num">${n}</b></div>`)
            : html`<p class="k-note">—</p>`}
        </section>
      </aside>
    </div>`;
}

function Tile({ capture: c, lib }) {
  const update = (labels) => run(call('captures.update', { id: c.id, ...labels }));
  const remove = () => {
    askConfirm({ title: t('capture.deleteTitle'), text: t('capture.confirmDelete'), go: t('capture.delete'), danger: true })
      .then((yes) => { if (yes) run(call('captures.delete', { id: c.id })); });
  };
  return html`
    <li class="lb-tile">
      <img src=${'/capture/' + c.id + '.thumb.jpg'} alt=${t('screen.' + c.screen)} loading="lazy" />
      <div class="lb-pair">
        <${ServerSelect} className="k-field" value=${c.server} servers=${lib.servers} onChange=${(server) => update({ server })} />
        <${ScreenSelect} className="k-field" value=${c.screen} screens=${lib.screens} onChange=${(screen) => update({ screen })} />
      </div>
      <p class="lb-meta">
        <span class="k-grow"><span class="k-num">${c.time.replace('T', ' ')}</span><span title=${t('device.kind.' + c.device)}>${c.size[0]}×${c.size[1]} · ${t('device.kind.' + c.device)}</span></span>
        <button type="button" class="lb-delete" onClick=${remove}>${t('capture.delete')}</button>
      </p>
      ${c.note && html`<p class="lb-note">${c.note}</p>`}
    </li>`;
}

function Recent({ lib }) {
  return html`
    <div class="lb-body is-one">
      <section class="k-card lb-recent">
        <header><h2>${t('library.recent')}</h2></header>
        ${lib.recent.length === 0
          ? html`<p class="lb-none">${t('library.none')}</p>`
          : html`<ul class="lb-tiles">${lib.recent.map((c) => html`<${Tile} key=${c.id} capture=${c} lib=${lib} />`)}</ul>`}
      </section>
    </div>`;
}

export function LibraryPage() {
  const lib = store.state.value.library;
  const [shown, setShown] = useState('coverage');
  const view = (id, label) => html`
    <button type="button" class=${shown === id ? 'is-on' : ''} aria-pressed=${String(shown === id)} onClick=${() => setShown(id)}>${label}</button>`;
  return html`
    <section class="page k-page lb is-enter">
      <header class="k-bar">
        <h1>${t('library.title')}</h1>
        <small class="k-num">${t('library.total', { n: lib.total })}</small>
        <span class="k-grow"></span>
        <div class="k-seg">${view('coverage', t('library.coverage'))}${view('recent', t('library.recent'))}</div>
        <span class="k-grow"></span>
      </header>
      ${shown === 'coverage' ? html`<${Coverage} lib=${lib} />` : html`<${Recent} lib=${lib} />`}
    </section>`;
}
