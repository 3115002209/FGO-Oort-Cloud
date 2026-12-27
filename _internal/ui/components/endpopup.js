// The popup when farming ends (设置 → 任务结束时弹窗提示): a window of its own over the emulator
// (witchalice_app/popup.py), or a dialog on this page where there is none (a browser, not
// Windows).  When and what it says is core/alert.js.
import { effect, signal } from '@preact/signals-core';
import { useEffect } from 'preact/hooks';
import { html } from '../core/html.js';
import { store, t } from '../core/app.js';
import { endText, farmsOver, raidClosed } from '../core/alert.js';
import { call } from '../core/api.js';
import { windowApi } from '../core/window.js';
import { currentDevice } from '../core/current.js';
import { route } from '../core/router.js';
import { Modal } from './modal.js';

const KEPT = 5;                 // as popup.py: the newest ends, in one dialog
export const shown = signal([]);     // [{title, text}] in the page's own dialog, the newest first
const sealed = signal(false);

// 出击 opens its own dialog on a failure of the device it shows (components/sortie/log.js FailureDialog)
const onPage = (device) => device.task.status === 'failed' && route.peek() === 'run' && currentDevice.peek()?.id === device.id;

async function tell(end, told) {
  const api = window.pywebview?.api;
  if (typeof api?.popup === 'function') {
    if (told && document.hasFocus()) return;        // it is being looked at
    try {
      const labels = { open: t('ball.open'), close: t('bond.close') };
      if (await api.popup(end.title, end.text, labels, document.documentElement.dataset.theme)) return;
    } catch (err) {
      console.error('popup at a task\'s end', err);
    }
  }
  if (!told) shown.value = [end, ...shown.value].slice(0, KEPT);
}

/** Tell each end of farming from now on; returns what stops it. */
export function watchEnds() {
  let before = null;
  let pending = false;
  const stop = effect(() => {
    const state = store.state.value;
    if (!state) return;
    // A background worker may have opened the main window after sealing.
    // Consume its one-shot notice only at idle startup, never from history.
    const active = state.devices.some(d => d.busy || d.queue || d.task?.ended === 'rotation.next'
      || ['preparing', 'starting', 'queued', 'running', 'stopping'].includes(d.task?.status));
    if (!before && !active) {
      pending = true;
      windowApi(3000).then(() => pending ? call('era.raid.closed', {}, { timeout: 3000 }) : null)
        .then(reply => { if (pending && reply?.pending === true) sealed.value = true; })
        .catch(() => {}); // Browser or older backend. Live task events still work.
    }
    if (active) pending = false;
    const over = farmsOver(before, state.devices);
    before = state.devices;
    for (const device of over) {
      if (raidClosed(device.task)) {
        pending = false;
        sealed.value = true;
        continue; // Never open the extra desktop popup.
      }
      // Exhausted enhancement retries require a report even when ordinary
      // completion popups are off. Reuse the existing desktop/dialog routing.
      const report = device.task.error?.key === 'task.error.box.enhanceTimeout';
      if (report || state.settings.endPopup === true) {
        tell(endText(device, t, state.shutdown), onPage(device));
      }
    }
  });
  return () => { pending = false; stop(); };
}

/** Watches while the page is open; drawn only when the dialog is needed. */
export function EndPopup() {
  useEffect(watchEnds, []);
  if (sealed.value) {
    const dismiss = () => { sealed.value = false; };
    return html`
      <${Modal} key="raid-closed" kind="raid-closed" title=${t('popup.raidClosed')} width=${440} onClose=${dismiss} closeButton=${false}
        actions=${html`<span class="grow"></span><button type="button" class="btn primary" onClick=${dismiss}>${t('popup.ack')}</button>`}>
        <p class="ask-text">${t('popup.raidManual')}</p>
      </${Modal}>`;
  }
  const list = shown.value;
  if (!list.length) return null;
  const close = () => { shown.value = []; };
  return html`
    <${Modal} title=${list[0].title} width=${440} onClose=${close}
      actions=${html`<span class="grow"></span><button type="button" class="btn primary" onClick=${close}>${t('bond.close')}</button>`}>
      ${list.map((x, i) => html`<p class="ask-text" key=${i}>${i > 0 && html`<b>${x.title}</b>${'\n'}`}${x.text}</p>`)}
    </${Modal}>`;
}
