// Small choices a picker keeps between openings, and across restarts: this browser's
// localStorage (each read and write may fail, in a private window say: then nothing is kept).

/** The value kept under `key`, or `fallback`. */
export function recall(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

/** Keep `value` (JSON) under `key`. */
export function keep(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not kept */ }
}

/** A search history with `text` put first (blank: as it was; the same text, any case, once), at most `max`. */
export function withSearch(list, text, max = 8) {
  const q = String(text ?? '').trim();
  const now = Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x.trim()) : [];
  if (!q) return now.slice(0, max);
  return [q, ...now.filter((x) => x.trim().toLowerCase() !== q.toLowerCase())].slice(0, max);
}
