// pywebview's window.pywebview.api, WitchGO's own window as the pages reach it (witchalice_app/window.py); in a
// browser there is none.
// pywebview (6.2) first sets an empty `api = {}` and only then adds the methods and fires
// pywebviewready, so an `api` without frameless() is not ready yet: wait for the event.
// The methods go in together, synchronously, before the event, so none can be missed here.
/** The window's methods once they are there; never in a browser, or with `within` (ms) an error after so long. */
export function windowApi(within = null) {
  return new Promise((ok, fail) => {
    const ready = () => typeof window.pywebview?.api?.frameless === 'function';
    if (ready()) return ok(window.pywebview.api);
    const on = () => {
      if (!ready()) return;
      window.removeEventListener('pywebviewready', on);
      ok(window.pywebview.api);
    };
    window.addEventListener('pywebviewready', on);
    if (within != null) setTimeout(() => { window.removeEventListener('pywebviewready', on); fail(new Error('no window api')); }, within);
  });
}
