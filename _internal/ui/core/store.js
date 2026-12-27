// Program state as the UI sees it (SPEC.md §8.12): a snapshot from
// GET /api/state, kept current by events.  Each event carries a version one
// higher than the last; a gap, a "resync" event, or a "hello" with a version
// the store doesn't have reloads the snapshot.  Events that arrive while a
// snapshot loads are held and applied after it.
//
// No DOM here: the snapshot loader is passed in, so Node can test this file.
import { signal } from '../vendor/signals-core.js';

/** The state after one versioned event. */
export function reduce(state, event) {
  switch (event.type) {
    case 'settings':
      return { ...state, settings: event.settings };
    case 'connections':
      return { ...state, connections: event.connections };
    case 'library':
      return { ...state, library: event.library };
    case 'resources':
      return { ...state, resources: event.resources };
    case 'shutdown':
      return { ...state, shutdown: event.shutdown };
    case 'autoConnect':
      return { ...state, autoConnect: event.info };
    case 'acquisition':
      return { ...state, acquisition: event.info };
    case 'agents':
      return { ...state, agents: event.agents };
    case 'roster':
      return { ...state, roster: event.roster };
    case 'accounts':
      return { ...state, accounts: event.accounts };
    case 'bondLimit':
      return { ...state, bondLimit: event.info };
    case 'lanterns':
      return { ...state, lanterns: event.lanterns };
    case 'bondProgress':
      return { ...state, bondProgress: event.at };
    case 'bondUpdate':
      return { ...state, bondUpdate: event.info };
    case 'atlasUpdate':
      return { ...state, atlasUpdate: event.info };
    case 'servantUpdate':
      return { ...state, servantUpdate: event.info ?? state.servantUpdate ?? null };
    case 'teams':
      return { ...state, teams: event.teams, supports: event.supports ?? state.supports };
    case 'device': {
      const devices = state.devices.slice();
      const at = devices.findIndex((d) => d.id === event.device.id);
      if (at < 0) devices.push(event.device);
      else devices[at] = event.device;
      return { ...state, devices };
    }
    case 'device.removed':
      return { ...state, devices: state.devices.filter((d) => d.id !== event.id) };
    default:
      return state;     // a type this UI doesn't know: newer program, nothing to show
  }
}

export function createStore(loadSnapshot) {
  const state = signal(null);       // {settings, connections, library, teams, supports, devices}, null until the first snapshot
  const status = signal('loading'); // 'loading' | 'ready' | 'error'
  let version = -1;
  let pending = null;               // events held while a snapshot loads
  let loading = null;

  function resync() {
    if (loading) return loading;
    pending = [];
    status.value = state.value ? status.value : 'loading';
    loading = loadSnapshot().then(
      (snap) => {
        const held = pending;
        pending = null;
        loading = null;
        const { version: v, ...rest } = snap;
        version = v;
        state.value = rest;
        status.value = 'ready';
        for (const e of held) apply(e);
      },
      (err) => {
        pending = null;
        loading = null;
        status.value = 'error';
        throw err;
      },
    );
    return loading;
  }

  function apply(event) {
    if (event.type === 'frame') return undefined;  // Ignore legacy events, even during resync.
    if (pending) {
      pending.push(event);
      return undefined;
    }
    if (event.type === 'resync') return resync();
    if (event.type === 'hello') return event.version === version ? undefined : resync();
    if (typeof event.version !== 'number' || event.version <= version) return undefined;
    if (event.version !== version + 1 || state.value === null) return resync();
    version = event.version;
    state.value = reduce(state.value, event);
    return undefined;
  }

  return { state, status, apply, resync, version: () => version };
}
