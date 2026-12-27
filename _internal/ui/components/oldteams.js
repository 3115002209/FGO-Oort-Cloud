// 导入旧程序队伍: BBchannel·Witch's team files (its settings\<name>.json) picked here, each
// made a new team named after its file (witchalice_app/old_team.py).  The old files aren't
// changed.  Each team lists what couldn't come over as it was, so it can be checked.
import { useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { run, t } from '../core/app.js';
import { chooseTeam } from '../core/current.js';
import { Modal } from './modal.js';

const MAX_SIZE = 512 * 1024;     // an old team file is a few KB
const PER_CALL = 10;             // files per call, well under the program's 1 MB a call

function where(n) {
  if (n.step) return t('oldTeams.at.step', n);
  if (n.wave) return t('oldTeams.at.turn', n);
  return '';
}

function Note({ n }) {
  const at = where(n);
  return html`<li>${at && html`<b>${at}</b> `}${t('oldTeams.note.' + n.code, n)}</li>`;
}

export function OldTeamsDialog({ onClose }) {
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState(null);
  const pick = (e) => {
    const files = [...(e.currentTarget.files ?? [])];
    e.currentTarget.value = '';
    if (!files.length) return;
    setBusy(true);
    setResults(null);
    run((async () => {
      const out = [];
      const ok = [];
      for (const f of files) {
        if (f.size > MAX_SIZE) out.push({ source: f.name, error: 'oldTeams.error.tooLarge' });
        else ok.push({ name: f.name, text: await f.text() });
      }
      for (let i = 0; i < ok.length; i += PER_CALL) {
        const r = await call('teams.importOld', { files: ok.slice(i, i + PER_CALL) });
        out.push(...r.teams);
      }
      setResults(out);
    })().finally(() => setBusy(false)));
  };
  const open = (file) => { onClose(); chooseTeam(file); };
  const made = (results ?? []).filter((r) => r.file);
  return html`
    <${Modal} title=${t('oldTeams.title')} onClose=${onClose} wide=${true}
      actions=${html`<span class="grow"></span><button class="btn" onClick=${onClose}>${t(results ? 'common.dismiss' : 'run.cancel')}</button>`}>
      <p class="muted hint">${t('oldTeams.hint')}</p>
      <label class=${'btn primary ot-pick' + (busy ? ' is-busy' : '')}>
        ${t(busy ? 'oldTeams.reading' : 'oldTeams.choose')}
        <input type="file" accept=".json,application/json" multiple disabled=${busy} onChange=${pick} />
      </label>
      ${results && html`
        <p class="ot-sum">${t('oldTeams.done', { n: made.length, of: results.length })}</p>
        <ul class="ot-list">
          ${results.map((r) => html`
            <li class=${'ot-team' + (r.error ? ' is-bad' : '')}>
              <div class="ot-head">
                <b>${r.name ?? r.source}</b>
                ${r.name && r.name !== r.source.replace(/\.json$/i, '') && html`<span class="muted">${r.source}</span>`}
                <span class="grow"></span>
                ${r.file && html`<button class="btn small" onClick=${() => open(r.file)}>${t('oldTeams.open')}</button>`}
              </div>
              ${r.error
                ? html`<p class="ot-error">${t(r.error)}${r.detail ? html` <small>${r.detail}</small>` : null}</p>`
                : r.notes.length
                  ? html`<ul class="cd-msgs">${r.notes.map((n) => html`<${Note} n=${n} />`)}</ul>`
                  : html`<p class="muted ot-clean">${t('oldTeams.clean')}</p>`}
            </li>`)}
        </ul>`}
    </${Modal}>`;
}
