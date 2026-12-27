// A dialog over the page, as the old program's (witch.css .backdrop / .modal): the
// page sinks into the wallpaper's dark behind a slow orbit, the pane rises in, the
// rule under the title draws out from its diamond, and a light passes over the
// main action.  It is a <dialog>, so focus and Escape behave as the browser
// does; clicking outside the pane closes it.
import { render } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { html } from '../core/html.js';
import { t } from '../core/app.js';
import { Icon } from './icons.js';

// An open dialog makes all that is outside it inert, the banners drawn over it too (shell.js): a click on one's button
// came through to the dialog, closed it, and did nothing else.  So the dialog hands a click there on to the banner.
const over = (el, e) => { const r = el.getBoundingClientRect(); return e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom; };
export function forBanner(e) {
  if (!e.detail && e.type === 'click') return;                 // from the keyboard: it is the dialog's own
  const banner = [...document.querySelectorAll('.banners > *')].find((el) => over(el, e));
  if (!banner) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.type === 'click') [...banner.querySelectorAll('button')].find((el) => over(el, e))?.click();
}

export function Modal({ title, onClose, children, actions = null, wide = false, width = null, kind = null, closeButton = true }) {
  const ref = useRef(null);
  const gone = useRef(false);          // closed because the page dropped it: not the viewer's close
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal?.();
    window.dispatchEvent(new Event('wa:dialog'));      // the error banners come back over it (shell.js)
    return () => { gone.current = true; if (dialog?.open) dialog.close(); };
  }, []);
  const outside = (e) => { if (e.target === e.currentTarget) onClose(); };
  const closed = () => { if (!gone.current) onClose(); };
  const w = width ?? (wide ? 780 : 520);
  return html`
    <dialog ref=${ref} class="wa-dialog" onMouseDownCapture=${forBanner} onClickCapture=${forBanner} onClose=${closed} onCancel=${(e) => { e.preventDefault(); onClose(); }}>
      <div class="backdrop" onMouseDown=${outside}>
        <div class=${'modal' + (kind ? ' kind-' + kind : '')} role="document" style=${`--w: ${w}px`} tabindex="-1" autofocus>
          <div class="modal-head">
            <div class="modal-title">${title}</div>
            ${closeButton && html`<button type="button" class="modal-x" title=${t('common.dismiss')} aria-label=${t('common.dismiss')} onClick=${onClose}>✕</button>`}
          </div>
          <div class="modal-body">${children}</div>
          ${actions && html`<div class="modal-foot">${actions}</div>`}
        </div>
      </div>
    </dialog>`;
}

/**
 * A question with 取消 and one action, in place of the browser's confirm(): the same pane as every
 * other dialog (the browser's box is unstyled, in the system's language and font).  Resolves true
 * when `go` is pressed, false on 取消, ✕, Escape or a click outside.
 *   title  the dialog's title          text  the question         note  a muted line under it
 *   go     the action's label          danger  red, with a trash icon (deleting)
 */
export function askConfirm({ title, text, note = null, go, danger = false, width = 440 }) {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    (document.querySelector('.app') ?? document.body).appendChild(host);
    let done = false;
    const finish = (yes) => {
      if (done) return;
      done = true;
      render(null, host);
      host.remove();
      resolve(yes);
    };
    render(html`
      <${Modal} title=${title} kind=${danger ? 'error' : null} width=${width} onClose=${() => finish(false)}
        actions=${html`<span class="grow"></span>
          <button type="button" class="btn" onClick=${() => finish(false)}>${t('run.cancel')}</button>
          ${danger
            ? html`<button type="button" class="btn danger td-go" onClick=${() => finish(true)}><${Icon} name="trash" size=${14} />${go}</button>`
            : html`<button type="button" class="btn primary" onClick=${() => finish(true)}>${go}</button>`}`}>
        <p class="ask-text">${text}</p>
        ${note && html`<p class="td-note">${note}</p>`}
      </${Modal}>`, host);
  });
}
