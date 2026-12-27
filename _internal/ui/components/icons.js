// Line icons, drawn inline so they follow the text colour: BBchannel·Witch's set
// (web_ui/static/js/app.js), and a few of WitchGO's own in the same hand.
import { html } from '../core/html.js';

const SHAPES = {
  flow: '<rect x="3" y="3" width="7" height="6" rx="2"/><rect x="14" y="15" width="7" height="6" rx="2"/><path d="M6 9v7a2 2 0 0 0 2 2h6m0-12h4v5m-2-2 2 2 2-2"/>',
  smart: '<path d="M12 3 20 8v8l-8 5-8-5V8zM4 8l8 5 8-5m-8 5v8m0-18v4"/><circle cx="12" cy="8" r="1"/>',
  shop: '<path d="M4 11v9h16v-9M5 4h14l2 5a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0zM9 9l1-5m5 5-1-5M9 20v-5h6v5"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 19a6 6 0 0 1 12 0M16 5.500a3 3 0 0 1 0 5.500M17.500 14a5 5 0 0 1 3.500 5"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h0M4 12h0M4 18h0"/>',
  phone: '<rect x="8" y="3" width="8" height="18" rx="2"/><path d="M4 8v8M20 8v8M11 18h2"/>',
  case: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18M11 13v2h2v-2"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  update: '<path d="M20 12a8 8 0 1 1-2.400-5.700"/><path d="M20 4v4.500h-4.500"/><path d="M12 8v4l2.500 1.500"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  file: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.500 13.500L12 11l2.500 2.500"/>',
  save: '<path d="M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v5h8V3M7 21v-7h10v7"/>',
  more: '<circle cx="5" cy="12" r="1.500"/><circle cx="12" cy="12" r="1.500"/><circle cx="19" cy="12" r="1.500"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  play: '<path d="M7 4.500v15l12-7.500z" fill="currentColor"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.900 4.900l1.400 1.400M17.700 17.700l1.400 1.400M4.900 19.100l1.400-1.400M17.700 6.300l1.400-1.400"/>',
  moon: '<path d="M20 14.500A8 8 0 1 1 9.500 4a6.500 6.500 0 0 0 10.500 10.500z"/>',
  // 外观 "自动": follow the system, a screen rather than the sun or the moon
  system: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  // WitchGO's: 画面库 (saved screens) and a star
  library: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 15l5-5 4 4 3-3 6 6"/><circle cx="16" cy="9" r="1.200"/>',
  master: '<circle cx="12" cy="8" r="3.500"/><path d="M5 20a7 7 0 0 1 14 0"/><path d="M18.500 3.500l.700 1.500 1.500.700-1.500.700-.700 1.500-.700-1.500-1.500-.700 1.500-.700z"/>',
  flag: '<path d="M5 21V4h12l-2.500 4 2.500 4H5"/>',
  heart: '<path d="M12 20s-7-4.400-7-10a4 4 0 0 1 7-2.500A4 4 0 0 1 19 10c0 5.600-7 10-7 10z"/>',
  star: '<path d="M12 3l2.600 5.600 6 .700-4.500 4.100 1.200 6L12 16.400 6.700 19.400l1.200-6L3.400 9.300l6-.700z"/>',
  // the battle plan's (components/battle.js)
  reticle: '<circle cx="12" cy="12" r="6.500"/><circle cx="12" cy="12" r="1.600" fill="currentColor"/><path d="M12 2v4.500M12 17.500V22M2 12h4.500M17.500 12H22"/>',
  sword: '<path d="M14.500 3.500H20v5.500L9.500 19.500 4.500 14.500z"/><path d="M7 12l5 5M4 20l3-3M3 17l4 4"/>',
  swords: '<path d="M4 4l9.500 9.500M4 4v3.500L13 16.500M4 4h3.500L16.500 13M20 4l-6 6M20 4v3.500L16.500 11M20 4h-3.500L13 7.500"/><path d="M14 17l3 3M17 14l3 3M15 19l4-4M5 19l4-4M7 14l-3 3M10 17l-3 3"/>',
  swap: '<path d="M4 8h13l-3.500-3.500M20 16H7l3.500 3.500"/>',
  exit: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4"/><path d="M15 8l4 4-4 4M19 12H9"/>',
  gauge: '<path d="M4 16a8 8 0 0 1 16 0"/><path d="M12 16l4-5"/><path d="M4 20h16"/>',
  crest: '<path d="M12 3c2 3 5 4 8 4-1 7-4 11-8 14-4-3-7-7-8-14 3 0 6-1 8-4z"/><path d="M12 8v8M9 12h6"/>',
  repeat: '<path d="M4 11V9a3 3 0 0 1 3-3h12l-3-3M20 13v2a3 3 0 0 1-3 3H5l3 3"/>',
  warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h0"/>',
  up: '<path d="M6 14l6-6 6 6"/>',
  down: '<path d="M6 10l6 6 6-6"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  trash: '<path d="M4 7h16M10 3h4M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M10 11v6M14 11v6"/>',
  cards: '<rect x="3" y="6" width="9" height="13" rx="1.500" transform="rotate(-10 7.500 12.500)"/><rect x="8" y="4" width="9" height="13" rx="1.500"/><rect x="13" y="6" width="9" height="13" rx="1.500" transform="rotate(10 17.500 12.500)"/>',
  np: '<path d="M12 2l2 6.500L20.500 6 16.500 11.500 22 14l-6.500 1.500L17 22l-5-4.500L7 22l1.500-6.500L2 14l5.500-2.500L3.500 6 10 8.500z"/>',
  brave: '<rect x="3" y="5" width="8" height="12" rx="1.500"/><rect x="8" y="7" width="8" height="12" rx="1.500"/><rect x="13" y="9" width="8" height="12" rx="1.500"/><path d="M5.500 9.500l1.500 1.500 2-3"/>',
  buster: '<path d="M12 3c1 3 4 4.500 4 8.500a4 4 0 0 1-8 0c0-1.500.600-2.500 1.500-3.500.300 1.500 1 2 2 2-.500-2.500-.500-4.500.500-7z" fill="currentColor"/><path d="M6 20h12"/>',
  arts: '<path d="M12 3c3 4.500 5.500 7.500 5.500 11a5.500 5.500 0 0 1-11 0C6.500 10.500 9 7.500 12 3z" fill="currentColor"/>',
  quick: '<path d="M13.500 2L5 13.500h6L9.500 22 19 10h-6.500z" fill="currentColor"/>',
  spark: '<path d="M12 3l1.800 6.200L20 12l-6.200 1.800L12 21l-1.800-7.200L4 12l6.200-2.800z"/>',
};
// the names pages used before
const ALIAS = { close: 'x', run: 'users', teams: 'users', sequence: 'list', devices: 'phone', settings: 'sliders' };

export function Icon({ name, size = 18 }) {
  const shape = SHAPES[name] ?? SHAPES[ALIAS[name]] ?? '';
  return html`<span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24" width=${size} height=${size} fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" dangerouslySetInnerHTML=${{ __html: shape }}></svg></span>`;
}
