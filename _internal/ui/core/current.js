// The device the title bar's tabs have chosen: the 出击 and 连接 pages show it.
// Kept per window (browser storage) so a reload stays on the same device.
import { computed, effect, signal } from '../vendor/signals-core.js';
import { call } from './api.js';
import { store } from './app.js';

const KEY = 'witchalice.device';

function saved() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

const chosen = signal(saved());

/** The chosen device if it is still listed, else the first busy, then connected, then any device. */
function pickDevice(devices, id) {
  return devices.find((d) => d.id === id)
    ?? devices.find((d) => d.task && ['preparing', 'running', 'stopping'].includes(d.task.status))
    ?? devices.find((d) => d.status === 'connected')
    ?? devices[0]
    ?? null;
}

export const currentDevice = computed(() => pickDevice(store.state.value?.devices ?? [], chosen.value));

export function chooseDevice(id) {
  chosen.value = id;
  try { localStorage.setItem(KEY, id); } catch { /* not kept */ }
}

// The team 出击 and 战斗 show (one, core/teamfile.js), kept per window like the device, and in
// the program's settings (lastTeam, recentTeams): the window's storage doesn't outlive the program
// (a new port each start, pywebview's private mode), so a start shows the team used last.
const TEAM_KEY = 'witchalice.team';
function savedTeam() {
  try { return localStorage.getItem(TEAM_KEY); } catch { return null; }
}
export const chosenTeam = signal(savedTeam());

// The teams chosen last, most recent first (the team picker's 最近): kept per window too.
const RECENT_KEY = 'witchalice.recentTeams';
const RECENT_KEPT = 8;
function savedRecent() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}
export const recentTeams = signal(savedRecent());

export function chooseTeam(file) {
  chosenTeam.value = file;
  try { localStorage.setItem(TEAM_KEY, file); } catch { /* not kept */ }
  if (typeof file !== 'string' || !file) return;
  const list = [file, ...recentTeams.peek().filter((x) => x !== file)].slice(0, RECENT_KEPT);
  recentTeams.value = list;
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* not kept */ }
  const kept = store.state.peek()?.settings;
  if (kept && (kept.lastTeam !== file || JSON.stringify(kept.recentTeams ?? []) !== JSON.stringify(list))) {
    call('settings.update', { lastTeam: file, recentTeams: list }).catch(() => { /* not kept: the window still has it */ });
  }
}

// The program's state arriving the first time: its last team and 最近 over this window's (empty
// after a restart).  Once only: later choices are this window's.
const stopRestore = effect(() => {
  const settings = store.state.value?.settings;
  if (!settings) return;
  queueMicrotask(() => stopRestore());
  if (typeof settings.lastTeam === 'string' && settings.lastTeam) chosenTeam.value = settings.lastTeam;
  const recent = Array.isArray(settings.recentTeams) ? settings.recentTeams.filter((x) => typeof x === 'string') : [];
  if (recent.length) recentTeams.value = recent.slice(0, RECENT_KEPT);
});

/** How a device reads in a tab: its state word and the tab's class. */
export function deviceState(d) {
  const task = d.task?.status;
  if (task === 'preparing' || task === 'running' || task === 'stopping') return { key: 'tab.running', cls: 'is-run' };
  if (d.status === 'connected') return { key: 'device.status.connected', cls: 'is-on' };
  if (d.status === 'error') return { key: 'device.status.error', cls: 'is-bad' };
  return { key: 'device.status.' + d.status, cls: '' };
}
