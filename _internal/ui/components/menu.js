// A button that opens a small menu under it, as the old program's popup menus
// (witch.css .menu / .menu-item): items {label, onClick, disabled, mark, title}, or
// {sep: true}.  It closes on a choice, a click elsewhere or Escape.
import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';

export function MenuButton({ items, className = 'btn small', menuClass = '', title = null, disabled = false, children }) {
  const [at, setAt] = useState(null);
  const btn = useRef(null);
  const menu = useRef(null);
  useEffect(() => {
    if (!at) return undefined;
    const away = (e) => { if (!menu.current?.contains(e.target) && !btn.current?.contains(e.target)) setAt(null); };
    const key = (e) => { if (e.key === 'Escape') setAt(null); };
    const gone = () => setAt(null);
    document.addEventListener('mousedown', away, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('resize', gone);
    return () => {
      document.removeEventListener('mousedown', away, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', gone);
    };
  }, [at]);
  const open = () => {
    if (at) { setAt(null); return; }
    const r = btn.current.getBoundingClientRect();
    // under the button, kept inside the window
    setAt({ left: Math.max(6, Math.min(r.left, innerWidth - 196)), top: r.bottom + 4 });
  };
  // the menu lives on <body>: a card's own stacking (the 战斗 portraits) would otherwise draw over it
  const host = useRef(null);
  useLayoutEffect(() => {
    if (!at) { if (host.current) render(null, host.current); return; }
    if (!host.current) { host.current = document.createElement('div'); document.body.appendChild(host.current); }
    render(html`
      <div class=${`menu ${menuClass}`} role="menu" ref=${menu} style=${`left: ${at.left}px; top: ${at.top}px`}>
        ${items.map((item) => item.sep
          ? html`<div class="menu-sep"></div>`
          : html`<button type="button" role="menuitem" class="menu-item" disabled=${item.disabled} title=${item.title ?? ''}
                         onClick=${() => { setAt(null); item.onClick?.(); }}>
              <span class="mark">${item.mark ?? ''}</span>${item.label}
            </button>`)}
      </div>`, host.current);
  });
  useEffect(() => () => { if (host.current) { render(null, host.current); host.current.remove(); host.current = null; } }, []);
  return html`
    <button type="button" ref=${btn} class=${className} title=${title} disabled=${disabled}
            aria-haspopup="menu" aria-expanded=${String(Boolean(at))} onClick=${(e) => { e.stopPropagation(); open(); }}>${children}</button>`;
}
