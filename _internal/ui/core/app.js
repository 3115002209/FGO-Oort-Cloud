// The UI's shared parts: program state, text, the link to the program, and
// notices.  Pages import from here; only main.js starts it.
import { effect, signal } from '../vendor/signals-core.js';
import { listen, loadState } from './api.js';
import { createI18n, pickLanguage } from './i18n.js';
import { createStore } from './store.js';
import { chime, endedTasks } from './alert.js';

const RETRY_MS = 2000;

export const store = createStore(loadState);
export const i18n = createI18n(async (lang) => {
  const res = await fetch(`/ui/i18n/${lang}.json`);
  if (!res.ok) throw new Error(`no messages for ${lang}`);
  return res.json();
});
export const t = i18n.t;
export const link = signal('connecting');   // the event stream: 'connecting' | 'open' | 'reconnecting'
export const notice = signal(null);         // {key, detail} of the last failed action, or what tell() says
export const toasts = signal([]);           // [{id, text}]: short confirmations, each gone after a few seconds
let toastId = 0;

/** A short confirmation at the window's foot (a CE added, ...), gone by itself after `ms`. */
export function toast(text, ms = 3200) {
  const id = ++toastId;
  toasts.value = [...toasts.value, { id, text }].slice(-3);
  setTimeout(() => { toasts.value = toasts.value.filter((x) => x.id !== id); }, ms);
}

/** A plain message where the failures are shown (components/shell.js), gone by itself after `ms`. */
export function tell(key, ms = 12000) {
  const said = { key, detail: null, info: true };
  notice.value = said;
  setTimeout(() => { if (notice.value === said) notice.value = null; }, ms);
}

/** Run an API call; a failure becomes the notice instead of an exception, with `more` (such as
 *  the server, for a 下载关卡数据 button beside it). */
export function run(promise, more = {}) {
  return promise.catch((err) => {
    notice.value = { key: err.key ?? 'error.internal', detail: err.detail ?? String(err), ...more };
  });
}

/** An API error (or any other) in words, for a line on the page it happened on. */
export const errText = (e) => (e?.key ? `${t(e.key)}${e.detail ? ` ${e.detail}` : ''}` : String(e?.message || e));

function loadUntilReady() {
  store.resync().catch(() => setTimeout(loadUntilReady, RETRY_MS));
}

// The system's light / dark, followed while the program runs ("system" in 设置).
const lightQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: light)') : null;
const systemTheme = signal(lightQuery?.matches ? 'light' : 'dark');
lightQuery?.addEventListener?.('change', (e) => { systemTheme.value = e.matches ? 'light' : 'dark'; });

export async function start() {
  const root = document.documentElement;
  await i18n.use(pickLanguage(null, navigator.languages));
  // agentJob: work for an AI tool (core/agentjobs.js), not state
  listen((event) => (event?.type === 'agentJob' ? void import('./agentjobs.js').then((m) => m.handleAgentJob(event))
    : store.apply(event)), (state) => { link.value = state; });
  loadUntilReady();
  effect(() => {
    const settings = store.state.value?.settings;
    const lang = pickLanguage(settings?.language ?? null, navigator.languages);
    i18n.use(lang).then(() => { root.lang = lang; });
    const theme = settings?.theme ?? 'system';
    root.dataset.theme = theme === 'system' ? systemTheme.value : theme;
  });
  let before = null;
  effect(() => {
    const state = store.state.value;
    if (!state) return;
    const ended = endedTasks(before, state.devices);
    before = state.devices;
    if (ended.length && state.settings.alert !== false) chime(ended.some((x) => x.task.status === 'failed'));
  });
}
