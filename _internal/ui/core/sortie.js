// 出击's 次数, 回复 AP (the fruit to eat, in order), 清空剩余 AP, 茶壶 and 风暴罐: set on 出击 only, for the
// task it starts, and not saved with the team (a team file's run.times / run.apples /
// run.teapot / run.stormpod are left as they are and not used).  Kept in memory: they stay
// while other pages are open, and go back to one run on restart. AP refills, leftover AP, 茶壶 and 风暴罐 all default to off.
import { batch, effect, signal } from '../vendor/signals-core.js';
import { APPLES } from './team.js';
import { keep, recall } from './remember.js';
import { store } from './app.js';
import { currentDevice } from './current.js';

export const SORTIE_DEFAULT = Object.freeze({ times: 1, apples: Object.freeze([]), leftoverAp: false, teapot: false, stormpod: false });

export const sortie = signal(SORTIE_DEFAULT);

/** 次数: 0 (until AP runs out) or 1-999; anything else is ignored. */
export function setSortieTimes(n) {
  if (Number.isInteger(n) && n >= 0 && n <= 999) sortie.value = { ...sortie.value, times: n };
}

/** A fruit on (last in the order) or off. */
export function toggleSortieApple(a) {
  if (!APPLES.includes(a)) return;
  const list = sortie.value.apples;
  sortie.value = { ...sortie.value, apples: list.includes(a) ? list.filter((y) => y !== a) : [...list, a] };
}

/** 茶壶 (its 自动使用 on or off) or 风暴罐 (spend them or not). */
export function setSortieSwitch(key, on) {
  if (key === 'teapot' || key === 'stormpod' || key === 'leftoverAp') sortie.value = { ...sortie.value, [key]: Boolean(on) };
}

/** What task.start is sent: the fruit only with a count of runs (until AP runs out eats none);
 * leftover AP after a count only when that switch is on and times is 1-999. */
export function sortieArgs() {
  const { times, apples, leftoverAp, teapot, stormpod } = sortie.value;
  return { times, apples: times ? [...apples] : [], leftoverAp: Boolean(times) && Boolean(leftoverAp), teapot, stormpod };
}

/** The 次数 出击 shows while task `task` runs a count: the runs still to go, so a task stopped
 * part way leaves what is left of it (5 asked, 2 done, stopped: 3); all of them done (or the
 * leftover-AP runs after them) brings back the count asked, never 0 (0 is until AP runs out).
 * null for a task without a count (until AP runs out), which leaves 次数 as it is. */
export function timesLeft(task) {
  if (!task || !Number.isInteger(task.times) || task.times <= 0) return null;
  const left = task.times - (Number.isInteger(task.runs) ? task.runs : 0);
  return left >= 1 ? left : task.times;
}

let followed = null;        // the task progress 次数 last followed: a page shown again doesn't undo an edit since

/** 次数 follows `task`'s progress (timesLeft), once per run counted or status change. */
export function followRuns(task) {
  const n = timesLeft(task);
  if (n === null) return;
  const key = `${task.started ?? ''}|${task.times}|${task.runs ?? 0}|${task.status ?? ''}`;
  if (key === followed) return;
  followed = key;
  if (n !== sortie.peek().times) sortie.value = { ...sortie.peek(), times: n };
}

// 队列: saved teams run one after another on the device (task.startQueue), each with the 出击 settings it was
// added with (次数, 清空剩余 AP, 茶壶, 风暴罐, 不前往关卡); the fruit is the first team's for all of them (queueArgs).  A team done (its count, or its servants at their
// bond cap) hands over to the next; kept in this window (localStorage) until it is cleared.
const QUEUE_MAX = 20;           // as witchalice_app/tasks_api.py QUEUE_MAX
export const queue = signal([]);
export const queueRotation = signal(false);
// A legacy zero count means "stop when AP runs out". Unlimited apple refills must be explicit.
export const rotationRefill = signal(false);
const scanMode = value => ['page','full'].includes(value) ? value : 'hybrid';
export const rotationScan = signal('hybrid');
// Reordering the support priority must not promote another team's more
// permissive AP or teapot policy. Keep the original shared budget detached
// until the user switches back to the sequential queue.
const detached = signal(null);
function validEntry(e) {
  return e && typeof e.team === 'string' && validBudget(e) && validBudget({...e,apples:e.fruit});
}

// Local storage only spans one webview session. Explicit named presets are
// stored by the application. Never adopt a legacy, unscoped queue.
let scope = null;
const budgets = new Map();
export function queueScope() {
  const acct = store.state.value?.accounts?.activeId;
  const device = currentDevice.value?.id;
  return acct && device ? JSON.stringify([acct,device]) : null;
}
export function validBudget(a) {
  return a && Number.isInteger(a.times) && a.times >= 0 && a.times <= 999 &&
    ['here','leftoverAp','teapot','stormpod'].every(k => typeof a[k] === 'boolean') &&
    Array.isArray(a.apples) && a.apples.every(f => APPLES.includes(f) && f !== 'quartz') &&
    new Set(a.apples).size === a.apples.length && (a.times > 0 || !a.leftoverAp);
}
effect(() => {
  const next = queueScope();
  const key = next ?? JSON.stringify([store.state.value?.accounts?.activeId ?? '',null]);
  if (key === scope) return;
  if (scope) budgets.set(scope,sortie.peek());
  scope = key;
  const saved = next && recall('era.queues.'+scope,null);
  const list = saved?.list;
  const valid = Array.isArray(list) && list.length <= QUEUE_MAX && list.every(validEntry) &&
    (!saved.detached || validEntry(saved.detached));
  batch(() => {
    sortie.value = budgets.get(scope) ?? SORTIE_DEFAULT;
    queue.value = valid ? list : [];
    queueRotation.value = Boolean(valid && list.length && saved.rotate === true);
    detached.value = valid && saved.rotate === true ? saved.detached ?? null : null;
    rotationRefill.value = false;
    rotationScan.value = scanMode(valid && saved.scan);
    followed = null;
  });
});

function persist() {
  if (scope && scope === queueScope()) keep('era.queues.'+scope,
    {list:queue.peek(),rotate:queueRotation.peek(),scan:rotationScan.peek(),detached:detached.peek()});
}

export function setRotationScan(scan) {
  rotationScan.value = scanMode(scan);
  persist();
}

export function setQueueRotation(enabled) {
  queueRotation.value = Boolean(enabled && queue.peek().length);
  if (!queueRotation.value) {
    rotationRefill.value = false;
    rotationScan.value = 'hybrid';
    detached.value = null;
  }
  persist();
}

function keepQueue(list, replace=false) {
  const first = queue.peek()[0];
  if (list[0]?.team !== first?.team || list[0]?.times !== first?.times) rotationRefill.value = false;
  if (replace) detached.value = null;
  else if (queueRotation.peek() && list.length && first && list[0].team !== first.team && !detached.peek())
    detached.value = {...first};
  queue.value = list;
  if (!list.length) setQueueRotation(false);
  persist();
}

export function applyRotation(teams,budget,scan='hybrid') {
  if (!validBudget(budget) || teams.length < 2 || teams.length > QUEUE_MAX ||
      new Set(teams.map(t => t.file)).size !== teams.length) return false;
  const {times,apples,leftoverAp,stormpod,teapot,here} = budget;
  const list = teams.map(({file,name,stamp}) => ({team:file,name,stamp,times,leftoverAp,stormpod,teapot,here,
    fruit:[...apples],apples:times ? [...apples] : []}));
  batch(() => {
    rotationRefill.value = false;
    keepQueue(list,true);
    setQueueRotation(true);
    setRotationScan(scan);
  });
  return true;
}

/** Team file `team` (named `name`) added at the queue's end with this page's settings now; false when full. */
export function addToQueue(team, name, here = false) {
  if (queue.peek().length >= QUEUE_MAX) return false;
  // `fruit`: the order picked, kept even when this team eats none (until AP runs out): the teams after it take it
  const stamp = store.state.peek()?.teams?.find(t => t.file === team)?.stamp;
  keepQueue([...queue.peek(), { team, name, stamp, ...sortieArgs(), fruit: [...sortie.peek().apples], here: Boolean(here) }]);
  return true;
}

export function removeFromQueue(index) {
  keepQueue(queue.peek().filter((_, k) => k !== index));
}

/** The queue's entry at `from` moved to `to` (the others closing up around it). */
export function moveInQueue(from, to) {
  const list = queue.peek().slice();
  if (!(from >= 0 && from < list.length && to >= 0 && to < list.length) || from === to) return;
  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  keepQueue(list);
}

export function clearQueue() {
  keepQueue([]);
}

/** The fruit order every team of the queue eats from: the first team's (each later one takes the one before it). */
export function queueFruit(list = queue.peek()) {
  const first = list[0];
  return first ? [...(first.fruit ?? first.apples ?? [])] : [];
}

/** What task.startQueue is sent for the queue's entries (their names are the page's only): each with the queue's
 * fruit (queueFruit), eaten only during a count of runs (until AP runs out eats none, as sortieArgs). */
export function queueArgs(list = queue.peek()) {
  const fruit = queueFruit(list);
  return list.map(({team,times,leftoverAp,teapot,stormpod,here}) =>
    ({team,times,leftoverAp,teapot,stormpod,here,apples: times ? [...fruit] : []}));
}

/** One run budget for a rotation, including AP recovery. Never carry quartz over from a legacy queue.
 * Leave the saved entries alone so switching back to sequence mode restores each team's settings. */
export function rotationFruit(list = queue.peek()) {
  const source = list === queue.peek() && detached.value ? [detached.value] : list;
  return queueFruit(source).filter((a) => a !== 'quartz' && APPLES.includes(a));
}

export function rotationArgs(list = queue.peek(), refill = rotationRefill.value) {
  if (!list.length) return [];
  const { times, leftoverAp, teapot, stormpod, here } = (list === queue.peek() && detached.value) || list[0];
  const apples = times || refill ? rotationFruit(list) : [];
  return list.map(({ team }) => ({ team, times, apples, leftoverAp, teapot, stormpod, here }));
}

/** Edit the first queued entry, leaving other teams' own counts intact for sequential play. */
export function editRotation(key, value) {
  const [first, ...rest] = queue.peek();
  if (!first || !queueRotation.peek()) return;
  const next = { ...(detached.peek() ?? first), fruit: rotationFruit() };
  if (key === 'times') {
    if (!Number.isInteger(value) || value < 0 || value > 999) return;
    next.times = value;
  } else if (key === 'apple') {
    if (value === 'quartz' || !APPLES.includes(value)) return;
    next.fruit = next.fruit.includes(value) ? next.fruit.filter((a) => a !== value) : [...next.fruit, value];
  } else if (['leftoverAp', 'teapot', 'stormpod', 'here'].includes(key)) {
    next[key] = Boolean(value);
  } else return;
  next.apples = next.times ? [...next.fruit] : [];
  if (!next.times) next.leftoverAp = false;
  if (detached.peek()) {
    if (detached.peek().times !== next.times) rotationRefill.value = false;
    detached.value = next;
    persist();
  } else keepQueue([next, ...rest]);
}
