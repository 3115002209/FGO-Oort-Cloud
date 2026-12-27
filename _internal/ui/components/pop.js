// A small panel or menu under its button, placed against the button itself
// (absolute, not fixed: inside a size container a fixed panel would be placed
// against the container).  It closes on a click elsewhere or Escape; a menu
// also closes on a choice.
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';

/** `label`: the button's content; `children`: the panel, or a function of close(). */
export function Pop({ label, title = null, cls = 'btn small', boxCls = '', align = 'right', disabled = false, children }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', away, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', away, true); document.removeEventListener('keydown', key, true); };
  }, [open]);
  const close = () => setOpen(false);
  return html`
    <span class="pop-box ${boxCls}" ref=${box}>
      <button type="button" class=${cls} title=${title} aria-haspopup="true" aria-expanded=${String(open)} disabled=${disabled}
              onClick=${() => setOpen(!open)}>${label}</button>
      ${open && html`<div class="pop-panel is-${align}">${typeof children === 'function' ? children(close) : children}</div>`}
    </span>`;
}
