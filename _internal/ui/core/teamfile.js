// The team open for editing: one copy shared by 出击 and 战斗.  Changes stay here
// until 保存 (or Ctrl+S) writes them; 放弃更改 goes back to the file.  Opening another
// team with changes not saved asks first (switching: the team asked for); closing the
// window warns.  A task runs the team as shown here, saved or not (出击 sends its data):
// starting one never saves.
//
//   teamState   {file, data, stamp, status, error, undo, switching}: data is the file's
//               own JSON (fields the pages don't know stay); stamp is the file's
//               version as read or last saved; status one of
//                 'none'      nothing open
//                 'reading'   being read
//                 'saved'     the file is what the page shows
//                 'pending'   changed here, not saved yet
//                 'saving'    being written
//                 'failed'    the save was refused (error: why; 重试 tries again)
//                 'conflict'  the file changed elsewhere (another window, 羁绊 应用) since it
//                             was read: 载入文件 takes that, 保留这里的 writes this over it
//               undo: how many changes 撤销 can take back
//               switching: a team asked for while this one has changes (resolveSwitch)
//
// A save names the stamp it started from and the program refuses it when the
// file has changed since (witchalice_app/teams_api.py save_team), so a page never
// writes over someone else's save.  A team is kept in the file named after it
// (witchalice_app/teams.py file_for): new teams and renames go through the
// program, which picks the file.
import { effect, signal } from '../vendor/signals-core.js';
import { call } from './api.js';
import { store } from './app.js';
import { chooseTeam } from './current.js';
import { reviewSupportEdit } from './smart/observed.js';

const UNDO_KEPT = 60;
const MERGE_WITHIN = 1500;       // ms: the same field typed again is one change to undo

const empty = { file: null, data: null, stamp: null, status: 'none', error: null, undo: 0, switching: null };
export const teamState = signal(empty);

let undoList = [];               // the data before each change, last last
let lastKey = null;
let lastAt = 0;
let saved = null;                // the data as the file has it (read or last saved)
let saving = null;               // the save in flight (a promise)
let reading = 0;                 // the latest read; an older one that comes back late is dropped

function patch(fields) {
  teamState.value = { ...teamState.peek(), ...fields, undo: undoList.length };
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether the open team has changes not in its file. */
export function unsavedTeam() {
  const now = teamState.peek();
  return Boolean(now.data) && ['pending', 'saving', 'failed', 'conflict'].includes(now.status);
}

/**
 * Open team file `file` (and make it the chosen team).  With changes not saved in the one
 * open, nothing changes yet: `switching` asks the page, and resolveSwitch goes on.
 */
export async function openTeam(file, { choose = true } = {}) {
  if (choose) chooseTeam(file);
  const now = teamState.peek();
  if (now.file === file && now.status !== 'none') {
    if (now.switching) patch({ switching: null });        // back on this team: nothing to ask
    return;
  }
  if (unsavedTeam()) {
    patch({ switching: file ?? '' });
    return;
  }
  if (!file) {
    undoList = [];
    saved = null;
    teamState.value = empty;
    return;
  }
  await read(file);
}

/**
 * The answer to `switching`: 'save' writes this team and opens the one asked for (it
 * stays when the save fails, to show why); 'discard' drops the changes and opens it;
 * 'stay' keeps this team (and chooses it again).
 */
export async function resolveSwitch(choice) {
  const now = teamState.peek();
  const to = now.switching;
  if (to === null || to === undefined) return;
  patch({ switching: null });
  if (choice === 'stay') { chooseTeam(now.file); return; }
  if (choice === 'save') {
    await saveTeam();
    if (teamState.peek().status !== 'saved') { chooseTeam(now.file); return; }
  }
  undoList = [];
  if (!to) { saved = null; teamState.value = empty; return; }
  await read(to);
}

/**
 * Read team file `file`.  `changed`: the open team's file changed on disk (羁绊 应用到编队,
 * another window): its 撤销 list is kept and the team as it was is one more step back
 * (撤销 then leaves the change to 保存, like any other).
 */
async function read(file, { changed = false } = {}) {
  const ticket = ++reading;
  const before = changed ? teamState.peek().data : null;
  if (!changed) undoList = [];
  lastKey = null;
  saved = null;
  patch({ file, data: changed ? before : null, stamp: null, status: 'reading', error: null, switching: null });
  try {
    const r = await call('teams.read', { file });
    if (ticket !== reading) return;
    saved = r.data;
    if (before && !same(before, r.data)) {
      undoList.push(before);
      if (undoList.length > UNDO_KEPT) undoList.shift();
    }
    patch({ file, data: r.data, stamp: r.stamp ?? null, status: 'saved', error: null });
  } catch (err) {
    if (ticket !== reading) return;
    patch({ file, data: null, stamp: null, status: 'failed', error: { key: err.key ?? 'error.team.read', detail: err.detail } });
  }
}

/**
 * Change the open team: `fn` changes a copy of its JSON in place, or returns the new JSON.
 * `key` names the field when it is typed into (the team's name): changes to the same key
 * close together are one step for 撤销.
 */
export function editTeam(fn, key = null) {
  const now = teamState.peek();
  if (!now.data || now.status === 'reading') return;
  const draft = structuredClone(now.data);
  const out = fn(draft);
  const next = out === undefined ? draft : out;
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  reviewSupportEdit(now.data,next);
  if (same(next, now.data)) return;
  const at = Date.now();
  if (!(key && key === lastKey && at - lastAt < MERGE_WITHIN)) {
    undoList.push(now.data);
    if (undoList.length > UNDO_KEPT) undoList.shift();
  }
  lastKey = key;
  lastAt = at;
  patch({ data: next, status: changedStatus(now, next) });
}

/** What a change (or 撤销) leaves: 'pending', or 'saved' when it is the file again. */
function changedStatus(now, data) {
  if (now.status === 'conflict') return 'conflict';
  if (now.status === 'saving') return 'saving';                    // its answer decides
  return saved !== null && same(data, saved) ? 'saved' : 'pending';
}

/** Take the last change back (not saved until 保存, like any change). */
export function undoTeam() {
  const now = teamState.peek();
  if (!undoList.length || !now.data) return;
  const data = undoList.pop();
  lastKey = null;
  patch({ data, status: changedStatus(now, data) });
}

/** Write the open team's changes (保存).  Resolves when done; the state tells how it went. */
export function saveTeam() {
  return save();
}

/** Drop the changes not saved: the team as its file has it (放弃更改). */
export function discardTeam() {
  const now = teamState.peek();
  if (!now.file) return Promise.resolve();
  if (now.status === 'conflict' || saved === null) return read(now.file);
  undoList = [];
  lastKey = null;
  patch({ data: saved, status: 'saved', error: null });
  return Promise.resolve();
}

function save() {
  if (saving) return saving.then(() => (teamState.peek().status === 'pending' ? save() : undefined));
  const now = teamState.peek();
  if (!now.file || !now.data || !['pending', 'failed'].includes(now.status)) return Promise.resolve();
  const { file, data, stamp } = now;
  patch({ status: 'saving', error: null });
  saving = call('teams.save', { file, data, replace: true, stamp })
    .then((r) => {
      const later = teamState.peek();
      if (later.file !== file) return;
      // a change made while this was being written waits for the next 保存
      saved = data;
      const newer = !same(later.data, data);
      patch({ stamp: r.stamp ?? null, status: newer ? 'pending' : 'saved', error: null });
    })
    .catch((err) => {
      if (teamState.peek().file !== file) return;
      const conflict = err.key === 'error.team.changed';
      patch({ status: conflict ? 'conflict' : 'failed', error: { key: err.key ?? 'error.team.write', detail: err.detail } });
    })
    .finally(() => { saving = null; });
  return saving;
}

/** After a failed save: try again. */
export function retryTeam() {
  const now = teamState.peek();
  if (now.status === 'failed' && now.data) return save();
  if (now.status === 'failed' && now.file) return read(now.file);
  return Promise.resolve();
}

/** After a conflict: the file as it is now (what was changed here is dropped). */
export function reloadTeam() {
  const now = teamState.peek();
  return now.file ? read(now.file) : Promise.resolve();
}

/** After a conflict: what is here, written over the file's newer version. */
export function keepTeam() {
  const now = teamState.peek();
  if (!now.data) return Promise.resolve();
  patch({ stamp: null, status: 'pending', error: null });
  return save();
}

/**
 * The file a team called `name` is kept in, as the program names it (witchalice_app/teams.py
 * file_for): what a file name can't hold as spaces; " n" from the second team of a name.
 */
export function fileFor(name, n = 1) {
  const stem = String(name ?? '').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^\.+/, '').trim().slice(0, 54).trim();
  if (!stem) return null;
  return n === 1 ? `${stem}.json` : `${stem} ${n}.json`;
}

/**
 * A new team for `data` called `name` (the program makes it "name 2" … when a team has the
 * name), opened.  Returns its file.  `fromOpen`: `data` is the open team's, changes and
 * all (另存为): they go with the copy, and the team it came from stays as its file has it.
 * Otherwise, with changes not saved, the page is asked first (openTeam's switching).
 */
export async function createTeam(data, name, { fromOpen = false } = {}) {
  const r = await call('teams.create', { data, name: String(name ?? '').trim() });
  if (fromOpen) {
    undoList = [];
    saved = null;
    teamState.value = empty;
  }
  await openTeam(r.file);
  return r.file;
}

/** Rename the open team: its name, and the file named after it. */
export async function renameTeam(name) {
  const now = teamState.peek();
  const to = String(name ?? '').trim();
  if (!now.file || !now.data || !to || to === now.data.name) return;
  // the file is renamed as it is; changes not saved here stay changes (保存 writes them)
  const r = await call('teams.rename', { file: now.file, name: to });
  const later = teamState.peek();
  if (saved !== null) saved = { ...saved, name: r.name };
  const data = { ...later.data, name: r.name };
  patch({ file: r.file, stamp: r.stamp ?? null, data, status: changedStatus(later, data) });
  chooseTeam(r.file);
}

/**
 * The team a page shows: `chosen` when listed, else the team it was renamed to (a team is
 * renamed with its name; the window may hold the old file), else one just made or renamed
 * here before the list has it, else null.
 */
export function teamFileOf(teams, chosen) {
  if (!chosen) return null;
  if (teams.some((x) => x.file === chosen)) return chosen;
  const moved = teams.find((x) => (x.was ?? []).includes(chosen));
  if (moved) {
    queueMicrotask(() => chooseTeam(moved.file));      // kept: the old name is known only until the program restarts
    return moved.file;
  }
  const now = teamState.peek();
  return now.file === chosen && now.data ? chosen : null;
}

/** Delete team `file`: the open one as deleteTeam (the next is opened), another just its file. */
export async function deleteTeamFile(file) {
  if (!file) return;
  if (teamState.peek().file === file) return deleteTeam();
  await call('teams.delete', { file });
}

/** Delete the open team's file; the next team in the list is opened. */
export async function deleteTeam() {
  const now = teamState.peek();
  if (!now.file) return;
  if (saving) await saving.catch(() => {});
  await call('teams.delete', { file: now.file });
  const next = (store.state.peek()?.teams ?? []).find((x) => x.file !== now.file && !x.error)?.file ?? null;
  undoList = [];
  saved = null;
  teamState.value = empty;
  await openTeam(next);
}

/** The pages call this with the team they show: it is opened unless it already is. */
export function showTeam(file) {
  const now = teamState.peek();
  if (file && (now.file !== file || now.status === 'none')) openTeam(file, { choose: false });
}

// The file changed on disk by someone else (羁绊 应用, another window): read it again when
// nothing here is unsaved.  When something is, its 保存 is refused and the page asks
// which to keep.
effect(() => {
  const teams = store.state.value?.teams;
  const now = teamState.peek();
  if (!teams || !now.file || now.status !== 'saved' || saving) return;
  const entry = teams.find((x) => x.file === now.file);
  if (entry && entry.stamp != null && now.stamp != null && entry.stamp !== now.stamp) read(now.file, { changed: true });
});

// Closing or reloading the window with changes not saved: the browser asks first.
if (typeof addEventListener === 'function') {
  addEventListener('beforeunload', (e) => {
    if (!unsavedTeam()) return;
    e.preventDefault();
    e.returnValue = '';
  });
}
