// UI text in Simplified Chinese, Traditional Chinese and English.  Messages
// live in ui/i18n/<language>.json; Simplified Chinese is the source, and any
// key missing from another language falls back to it, then to the key itself.
//
// No DOM here, so Node can test this file.
import { signal } from '../vendor/signals-core.js';

export const LANGUAGES = ['zh-Hans', 'zh-Hant', 'en'];
const SOURCE = 'zh-Hans';

/** The language to show: the setting if it names one, else the system's. */
export function pickLanguage(setting, preferred = []) {
  if (LANGUAGES.includes(setting)) return setting;
  for (const tag of preferred) {
    const lower = String(tag).toLowerCase();
    if (lower.startsWith('zh')) {
      return /hant|-tw|-hk|-mo/.test(lower) ? 'zh-Hant' : 'zh-Hans';
    }
    if (lower.startsWith('en')) return 'en';
  }
  return preferred.length ? 'en' : SOURCE;
}

/** Fill {name} placeholders; unknown ones stay as written. */
export function format(template, params) {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
}

export function createI18n(load) {
  const language = signal(null);
  const messages = signal({});
  const source = signal({});

  let wanted = null;
  let sourceLoad = null;      // the fallback messages, loaded once

  function loadSource() {
    sourceLoad ??= load(SOURCE).then(
      (m) => { source.value = m; return m; },
      (err) => { sourceLoad = null; throw err; },
    );
    return sourceLoad;
  }

  async function use(lang) {
    if (lang === language.value && wanted === null) return;
    wanted = lang;
    const [own] = await Promise.all([lang === SOURCE ? loadSource() : load(lang), loadSource()]);
    if (wanted !== lang) return;      // a later call asked for another language
    wanted = null;
    messages.value = own;
    language.value = lang;
  }

  function t(key, params) {
    const text = messages.value[key] ?? source.value[key] ?? key;
    return format(text, params);
  }

  return { language, use, t };
}
