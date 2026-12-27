// A picker's search box (the CE pickers and the servant picker): ✕ clears it in one click, and clicked
// while empty it lists the searches made in that kind of picker before (newest first, kept by the program:
// settings searchHistory, as the window's storage doesn't outlive a start), one click putting one back.  A search is kept once it was used: Enter, or
// the box left with text in it (a CE picked from what it found, say).
import { useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { store, t } from '../core/app.js';
import { withSearch } from '../core/remember.js';

const historyOf = () => store.state.value?.settings?.searchHistory ?? {};
const keepHistory = (kind, list) => call('settings.update', { searchHistory: { ...historyOf(), [kind]: list } }).catch(() => {});

export function SearchBox({ kind, value, onInput, onKeyDown = null, placeholder = '', cls = 'field', autofocus = true, label = null }) {
  const input = useRef(null);
  const [open, setOpen] = useState(false);
  const list = Array.isArray(historyOf()[kind]) ? historyOf()[kind] : [];
  const save = (text) => {
    const next = withSearch(list, text);
    if (JSON.stringify(next) !== JSON.stringify(list)) keepHistory(kind, next);
  };
  const clearAll = () => { keepHistory(kind, []); setOpen(false); };
  const shown = open && !value.trim() && list.length > 0;
  const put = (text) => { onInput(text); setOpen(false); input.current?.focus(); };
  return html`
    <div class="sbox">
      <input ref=${input} class=${cls} type="text" value=${value} placeholder=${placeholder} spellcheck="false" autofocus=${autofocus}
             aria-label=${label ?? placeholder} aria-expanded=${String(shown)} autocomplete="off"
             onInput=${(e) => { onInput(e.currentTarget.value); setOpen(false); }}
             onClick=${() => setOpen(true)}
             onBlur=${(e) => { setOpen(false); if (e.currentTarget.value.trim()) save(e.currentTarget.value); }}
             onKeyDown=${(e) => {
               if (e.key === 'Escape' && (shown || value)) { e.stopPropagation(); if (shown) setOpen(false); else onInput(''); return; }
               if (e.key === 'ArrowDown' && !value.trim()) { setOpen(true); return; }
               if (e.key === 'Enter' && value.trim()) save(value);
               onKeyDown?.(e);
             }} />
      ${value && html`<button type="button" class="sbox-clear" title=${t('search.clear')} aria-label=${t('search.clear')}
        onMouseDown=${(e) => e.preventDefault()} onClick=${() => put('')}>✕</button>`}
      ${shown && html`
        <div class="sbox-history" role="listbox" aria-label=${t('search.history')} onMouseDown=${(e) => e.preventDefault()}>
          <div class="sbox-head"><span>${t('search.history')}</span>
            <button type="button" class="k-link" onClick=${clearAll}>${t('search.historyClear')}</button></div>
          ${list.map((x) => html`<button type="button" role="option" class="sbox-item" onClick=${() => put(x)}>${x}</button>`)}
        </div>`}
    </div>`;
}
