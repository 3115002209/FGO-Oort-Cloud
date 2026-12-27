// Pages by URL hash (#/devices), so the browser's back button works.
import { signal } from '../vendor/signals-core.js';

export const PAGES = ['home', 'care', 'shop', 'records', 'run', 'flow', 'smart', 'teams', 'bond', 'profile', 'devices', 'library', 'agent', 'settings', 'update'];

function current() {
  const name = location.hash.replace(/^#\/?/, '');
  return PAGES.includes(name) ? name : PAGES[0];
}

export const route = signal(current());
addEventListener('hashchange', () => { route.value = current(); });
