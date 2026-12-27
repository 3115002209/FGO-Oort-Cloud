// The open team's save state, 保存 / 放弃更改 and 撤销, on the bars of 出击 and 战斗 (Ctrl+S
// saves too), the question when another team is opened with changes not saved, and the
// 重命名 / 另存为 dialog (core/teamfile.js).
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { store, t } from '../core/app.js';
import { createTeam, discardTeam, fileFor, keepTeam, reloadTeam, renameTeam, resolveSwitch, retryTeam, saveTeam, teamState,
  undoTeam } from '../core/teamfile.js';
import { Modal } from './modal.js';

export function TeamSaveState({ disabled = false }) {
  const s = teamState.value;
  // Ctrl+S (⌘S): 保存, here rather than the browser's own
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!disabled && teamState.peek().status === 'pending') saveTeam();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [disabled]);
  if (s.status === 'none') return null;
  const why = s.error ? t(s.error.key) + (s.error.detail ? `: ${s.error.detail}` : '') : '';
  const word = {
    reading: 'teamfile.reading', saved: 'teamfile.saved', pending: 'teamfile.unsaved', saving: 'teamfile.saving',
    failed: 'teamfile.failed', conflict: 'teamfile.conflict',
  }[s.status];
  const cls = { saved: 'is-saved', failed: 'is-bad', conflict: 'is-bad', pending: 'is-unsaved' }[s.status] ?? 'is-busy';
  return html`
    <span class="tf-state ${cls}" role="status" title=${why || t(word)}>
      <i aria-hidden="true"></i><span>${t(word)}</span>
      ${s.status === 'pending' && html`
        <button type="button" class="chip-btn primary" disabled=${disabled} title=${t('teamfile.saveHint')} onClick=${saveTeam}>${t('teamfile.save')}</button>
        <button type="button" class="chip-btn" disabled=${disabled} title=${t('teamfile.discardHint')} onClick=${discardTeam}>${t('teamfile.discard')}</button>`}
      ${s.status === 'failed' && html`<button type="button" class="chip-btn" title=${why} onClick=${retryTeam}>${t('teamfile.retry')}</button>`}
      ${s.status === 'conflict' && html`
        <button type="button" class="chip-btn" title=${t('teamfile.reloadHint')} onClick=${reloadTeam}>${t('teamfile.reload')}</button>
        <button type="button" class="chip-btn" title=${t('teamfile.keepHint')} onClick=${keepTeam}>${t('teamfile.keep')}</button>`}
    </span>
    <button type="button" class="k-btn plain tf-undo" disabled=${disabled || !s.undo} title=${t('teamfile.undoHint')} onClick=${undoTeam}>
      ↶ ${t('teamfile.undo')}
    </button>
    ${s.switching !== null && s.switching !== undefined && html`<${SwitchDialog} name=${s.data?.name ?? s.file} />`}`;
}

// Another team opened (or a new one made) while this one has changes not saved.
function SwitchDialog({ name }) {
  const s = teamState.value;
  const busy = s.status === 'saving';
  return html`
    <${Modal} title=${t('teamfile.switchTitle')} onClose=${() => resolveSwitch('stay')} width=${460}
      actions=${html`
        <button type="button" class="btn danger" disabled=${busy} onClick=${() => resolveSwitch('discard')}>${t('teamfile.switchDiscard')}</button>
        <span class="grow"></span>
        <button type="button" class="btn" disabled=${busy} onClick=${() => resolveSwitch('stay')}>${t('teamfile.switchStay')}</button>
        <button type="button" class="btn primary" disabled=${busy} onClick=${() => resolveSwitch('save')}>${t('teamfile.switchSave')}</button>`}>
      <p>${t('teamfile.switchText', { name })}</p>
    </${Modal}>`;
}

// 重命名 / 另存为 for the open team: the name (which is also the file's, shown under it),
// a name in use told before it is tried, and the program's answer in the dialog.
//   mode 'rename'  the team keeps its content, its name and file change
//   mode 'saveAs'  a copy under the new name, which is then the team shown
export function TeamNameDialog({ mode, file, name, onDone, onClose }) {
  const [text, setText] = useState(mode === 'saveAs' ? `${name} 2` : name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const input = useRef(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const key = (f) => (f ?? '').toLowerCase();
  const others = new Set((store.state.value.teams ?? []).filter((x) => x.file !== (mode === 'rename' ? file : null)).map((x) => key(x.file)));
  const typed = text.trim();
  const target = fileFor(typed);
  const taken = Boolean(target) && others.has(key(target));
  // 另存为 under a name in use: the program adds " 2" … as it saves
  let free = 1;
  while (mode === 'saveAs' && taken && others.has(key(fileFor(typed, free)))) free++;
  const savedAs = mode === 'saveAs' && taken ? `${typed} ${free}` : typed;
  const unchanged = mode === 'rename' && typed === name;
  const blocked = !target || unchanged || (mode === 'rename' && taken) || busy;
  const submit = (e) => {
    e?.preventDefault();
    if (blocked) return;
    setBusy(true);
    setError(null);
    (mode === 'rename' ? renameTeam(typed) : createTeam(teamState.peek().data, typed, { fromOpen: true }))
      .then(() => { onDone?.(); onClose(); })
      .catch((err) => { setError({ key: err.key ?? 'error.internal', detail: err.detail }); setBusy(false); });
  };
  const status = error ? { cls: 'is-error', text: t(error.key) + (error.detail && error.key !== 'error.team.nameTaken' ? `: ${error.detail}` : '') }
    : !typed ? null
    : !target ? { cls: 'is-error', text: t('teamname.bad') }
    : mode === 'rename' && taken ? { cls: 'is-error', text: t('teamname.taken') }
    : mode === 'saveAs' && taken ? { cls: 'is-note', text: t('teamname.takenSaveAs', { name: savedAs }) }
    : null;
  return html`
    <${Modal} title=${t(mode === 'rename' ? 'teamname.renameTitle' : 'teamname.saveAsTitle')} onClose=${onClose} width=${460}
      actions=${html`
        <span class="grow"></span>
        <button type="button" class="btn" onClick=${onClose}>${t('run.cancel')}</button>
        <button type="button" class="btn primary" disabled=${blocked} onClick=${submit}>
          ${t(busy ? 'teamfile.saving' : mode === 'rename' ? 'teamname.rename' : 'teamname.saveAs')}</button>`}>
      <form class="tn" onSubmit=${submit}>
        <p class="hint tn-hint">${t(mode === 'rename' ? 'teamname.renameHint' : 'teamname.saveAsHint', { name })}</p>
        <label class="tn-label" for="tn-name">${t('teamname.label')}</label>
        <input id="tn-name" ref=${input} class=${'field tn-input' + (status?.cls === 'is-error' ? ' is-error' : '')} type="text"
               value=${text} maxlength="56" spellcheck="false" autocomplete="off" placeholder=${t('teams.untitled')}
               onInput=${(e) => { setText(e.currentTarget.value); setError(null); }} />
        <div class="tn-file">
          <span class="tn-file-label">${t('teamname.file')}</span>
          <code>${target ? `teams/${mode === 'saveAs' && taken ? fileFor(typed, free) : target}` : '—'}</code>
        </div>
        <p class=${'tn-status ' + (status?.cls ?? '')} role=${status?.cls === 'is-error' ? 'alert' : 'status'}>${status?.text ?? ''}</p>
      </form>
    </${Modal}>`;
}
