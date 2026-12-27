// The setting rows of 设置 and AI 工具接入 (settings.css .st-line).
import { html } from '../core/html.js';

/** A row: its label, then the control on the right. */
export function Line({ label, title = null, children }) {
  return html`<div class="st-line" title=${title}><span class="k-grow">${label}</span>${children}</div>`;
}

/** An on/off setting as a row with a switch. */
export function Toggle({ value, onChange, label, title = null }) {
  return html`
    <label class="st-line k-sw" title=${title}>
      <span class="k-grow">${label}</span>
      <input type="checkbox" checked=${value} onChange=${(e) => onChange(e.currentTarget.checked)} /><i></i>
    </label>`;
}
