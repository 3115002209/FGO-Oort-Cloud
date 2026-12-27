// Server and screen pickers for captures.  The lists come from the program
// (state.library.servers / screens), so they are defined once, in Python.
import { html } from '../core/html.js';
import { t } from '../core/app.js';

export function ServerSelect({ value, servers, onChange, className = null }) {
  return html`
    <select class=${className} value=${value} aria-label=${t('capture.server')} onChange=${(e) => onChange(e.currentTarget.value)}>
      ${servers.map((s) => html`<option value=${s}>${t('server.' + s)}</option>`)}
    </select>`;
}

export function ScreenSelect({ value, screens, onChange, className = null }) {
  return html`
    <select class=${className} value=${value} aria-label=${t('capture.screen')} onChange=${(e) => onChange(e.currentTarget.value)}>
      ${screens.map((s) => html`<option value=${s}>${t('screen.' + s)}</option>`)}
    </select>`;
}
