// 出击 task history and failure diagnostics.
import { useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { call } from '../../core/api.js';
import { run, t } from '../../core/app.js';
import { inventoryPaused } from '../../core/inventory-report.js';
import { raidClosed } from '../../core/alert.js';
import { Modal } from '../modal.js';
import { AtlasUpdate, NOT_DOWNLOADED } from '../atlas.js';

// When a task fails (or can't start): what went wrong, where, how far it
// got, the last screen it saw (saved to the 画面库) and its last steps, with
// 诊断包 at hand.  Shown once per failure that happens while the page is open.
export function failureKey(task) {
  // A sealed raid is handled once by the main window, on every page.
  return task?.status === 'failed' && !raidClosed(task) ? `${task.started}|${task.finished ?? ''}|${task.error?.key ?? ''}` : null;
}

function logText(entry) {
  const { event, time, ...fields } = entry;
  const key = 'task.log.' + event;
  if (event === 'party.same' || event === 'party.choose') {        // a servant, or a CE, or both
    fields.servant = fields.servant ?? '';
    fields.ce = fields.ce ? (fields.servant ? ' + ' : '') + fields.ce : '';
  }
  if (event === 'screen' && fields.id) fields.id = t('screen.' + fields.id);
  if (event === 'queue.leave' && fields.screen) fields.screen = t('screen.' + fields.screen);
  if (event === 'run' && !fields.of) fields.of = '∞';               // until AP runs out
  if (event === 'bond.known') fields.feed = fields.feed?.length ? fields.feed.join(', ') : '—';
  const text = t(key, fields);
  if (text !== key) return text;
  const rest = Object.entries(fields).filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
    .map(([k, v]) => `${k}=${v}`).join(' ');
  return `${event}${rest ? ' · ' + rest : ''}`;
}

// Keep the newest events first and the whole history panel scrollable.
export function RunLog({ task }) {
  const entries = (task?.log ?? []).slice(-60).reverse();
  return html`
    <section class="hm-log" aria-label=${t('run.log')}>
      ${task && html`
        <header class="hm-log-head">
          <strong class="ell">${task.teamName ?? task.team ?? t('run.log')}</strong>
          ${task.times > 0 && html`<progress aria-label=${t('run.progress')} max=${task.times} value=${task.runs ?? 0}></progress>`}
          <span class="k-num">${task.runs ?? 0} / ${task.times || '∞'}</span>
        </header>`}
      ${entries.length
        ? html`<ol class="hm-entries" tabindex="0" aria-label=${t('run.log')}>
            ${entries.map((entry) => html`
              <li><time>${String(entry.time ?? '').slice(0, 8)}</time><span>${logText(entry)}</span></li>`)}
          </ol>`
        : html`<p class="hm-none">${t('run.logEmpty')}</p>`}
    </section>`;
}

export function FailureDialog({ device, task, server, onClose }) {
  const [zip, setZip] = useState(null);
  const started = !task.ended || task.ended !== 'prepare';
  const steps = (task.log ?? []).slice(-8);
  return html`
    <${Modal} title=${t(inventoryPaused(task) ? 'run.pausedTitle' : started ? 'run.failTitle' : 'run.failStartTitle')} onClose=${onClose} wide=${true}
      actions=${html`
        <button type="button" class="btn" onClick=${() => run(call('task.diagnostics', { id: device.id }).then((r) => setZip(r.file)))}
                title=${t('task.diagnosticsHint')}>${t('task.diagnostics')}</button>
        ${zip && html`<span class="hint">${t('task.diagnosticsDone', { file: zip })}</span>`}
        <span class="grow"></span>
        <button type="button" class="btn primary" onClick=${onClose}>${t('bond.close')}</button>`}>
      <p class=${inventoryPaused(task) ? "fail-message" : "err-text fail-message"}>${t(task.error?.key ?? 'task.error.internal')}</p>
      ${task.error?.key === NOT_DOWNLOADED && html`<p><${AtlasUpdate} server=${server} primary=${true} /></p>`}
      ${task.error?.detail && html`<pre class="fail-detail">${task.error.detail}</pre>`}
      <div class="fail-body">
        <dl class="kv">
          <dt>${t('task.team')}</dt><dd>${task.teamName ?? task.team ?? '—'}</dd>
          <dt>${t('run.failRuns')}</dt><dd>${task.runs ?? 0} / ${task.times || '∞'}</dd>
          ${task.screen && html`<dt>${t('task.screen')}</dt><dd>${t('screen.' + task.screen)}</dd>`}
          ${task.started && html`<dt>${t('run.failStarted')}</dt><dd>${task.started.replace('T', ' ')}</dd>`}
          ${task.finished && html`<dt>${t('run.failEnded')}</dt><dd>${task.finished.replace('T', ' ')}</dd>`}
          ${Object.keys(task.apples ?? {}).length > 0 && html`<dt>${t('task.applesUsed')}</dt>
            <dd>${Object.entries(task.apples).map(([a, n]) => `${t('apple.' + a)} ×${n}`).join('、')}</dd>`}
        </dl>
        ${task.shot && html`
          <a class="fail-shot" href=${'/capture/' + task.shot + '.png'} target="_blank" rel="noopener" title=${t('run.failShotHint')}>
            <img src=${'/capture/' + task.shot + '.thumb.jpg'} alt=${t('run.failShot')} />
            <span class="hint">${t('run.failShot')}</span>
          </a>`}
      </div>
      ${steps.length > 0 && html`
        <div class="fail-steps">
          <span class="bar-label">${t('run.failSteps')}</span>
          <ol>${steps.map((e) => html`<li><em>${e.time}</em> ${logText(e)}</li>`)}</ol>
        </div>`}
    </${Modal}>`;
}
