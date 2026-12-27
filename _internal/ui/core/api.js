// The only place the UI talks to the program: API calls, the state snapshot,
// and the event stream (witchalice_app/server.py).

const token = globalThis.document?.querySelector('meta[name="wa-token"]')?.content ?? '';

class ApiError extends Error {
  /** `key` names a message in ui/i18n. */
  constructor(key, detail = null, status = 0) {
    super(detail ? `${key}: ${detail}` : key);
    this.key = key;
    this.detail = detail;
    this.status = status;
  }
}

/** `timeout` (ms): give up then with error.api.timeout, so a page never waits on an answer
 *  that doesn't come. */
export async function call(name, args = {}, { timeout, signal, keepalive = false } = {}) {
  let res, data;
  const stop = timeout ? new AbortController() : null;
  // Link a caller's cancellation to the timeout controller. Older WebView2
  // builds do not necessarily implement AbortSignal.any.
  const cancel = () => stop.abort();
  if (stop && signal) {
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once:true });
  }
  const timer = stop && setTimeout(() => stop.abort(), timeout);
  const late = () => new ApiError('error.api.timeout', String(Math.round(timeout / 1000)));
  try {
    try {
      res = await fetch('/api/' + name, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-WitchGO-Token': token },
        body: JSON.stringify(args),
        keepalive,
        signal: stop?.signal ?? signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw stop?.signal.aborted ? late() : new ApiError('error.api.network', String(err));
    }
    data = await res.json().catch(err => {
      if (signal?.aborted) throw err;
      if (stop?.signal.aborted) throw late();
      return {};
    });
  } finally {
    clearTimeout(timer);
    if (stop && signal) signal.removeEventListener('abort', cancel);
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (!res.ok) throw new ApiError(data.error ?? 'error.api.http', data.detail ?? String(res.status), res.status);
  return data;
}

export async function loadState() {
  const res = await fetch('/api/state', { cache: 'no-store' });
  if (!res.ok) throw new ApiError('error.api.http', String(res.status), res.status);
  return res.json();
}

/** Open the event stream; the browser reconnects by itself after a drop. */
export function listen(onEvent, onLink) {
  const source = new EventSource('/events');
  source.onopen = () => onLink('open');
  source.onerror = () => onLink('reconnecting');
  source.onmessage = (e) => onEvent(JSON.parse(e.data));
  return () => source.close();
}
