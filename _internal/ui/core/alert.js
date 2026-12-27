// The sound and the popup when a task ends (设置 → 任务结束时播放提示音 / 弹窗提示).
// endedTasks(), farmsOver() and endText() are plain so they can be tested; chime() needs a
// browser with Web Audio, and the popup itself is components/endpopup.js.

import { inventoryPaused } from './inventory-report.js';

const RUNNING = ['preparing', 'running', 'stopping'];

// Only trust a terminal code from the worker. Old log entries, translated
// text or an unrelated screenshot timeout must not announce a closed raid.
export function raidClosed(task) {
  return ['failed', 'stopped', 'done'].includes(task?.status)
    && (task.ended === 'quest.closed' || task.error?.key === 'task.error.quest.closed'
      || task.error?.code === 'quest.closed');
}

/** Devices whose task was running in `before` and has ended in `after`. */
export function endedTasks(before, after) {
  if (!before) return [];
  const was = new Map(before.map((d) => [d.id, d.task?.status]));
  return after.filter((d) => RUNNING.includes(was.get(d.id)) && d.task && !RUNNING.includes(d.task.status)
    && !(d.task.status === 'done' && d.task.ended === 'rotation.next'));
}

// a queue's team that ended so hands over to the next (tasks_api.py QUEUE_GOES_ON)
const GOES_ON = ['done', 'bond.full', 'stormpod.skip'];

/** Whether `device`'s queue goes on after the task it shows, which has ended. */
function queueGoesOn({ task, queue }) {
  return Boolean(queue) && task.status === 'done' && GOES_ON.includes(task.ended) && queue.at + 1 < queue.teams.length;
}

/** Devices whose farming is over in `after`: the task ended by itself or failed, and no team of
 *  its queue follows.  One stopped by hand isn't told: whoever stopped it knows.
 *  A queue's next team that can't start fails without having run, so 'done' to 'failed' counts too. */
export function farmsOver(before, after) {
  if (!before) return [];
  const was = new Map(before.map((d) => [d.id, d.task]));
  return after.filter((d) => {
    const prior = was.get(d.id);
    if (raidClosed(d.task)) return Boolean(prior) && !raidClosed(prior);
    const from = prior?.status;
    if (!from || from === d.task?.status) return false;
    if (d.task?.status === 'failed') return true;
    return d.task?.status === 'done' && d.task.ended !== 'rotation.next' && RUNNING.includes(from) && !queueGoesOn(d);
  });
}

const DETAIL_MAX = 200;

/** What the popup says of `device`'s ended task: {title, text}, text of several lines.
 *  `shutdown`: the state's, when the computer is about to shut down. */
export function endText(device, t, shutdown = null) {
  const { task, queue } = device;
  const failed = task.status === 'failed';
  const unstarted = failed && task.ended === 'prepare';
  const lines = [[task.teamName ?? task.team, device.name].filter(Boolean).join(' · ')];
  if (!unstarted) lines.push(t(task.times > 0 ? 'popup.runsOf' : 'popup.runs', { n: task.runs ?? 0, times: task.times }));
  if (queue?.teams.length > 1) lines.push(t('run.queueAt', { at: queue.at + 1, n: queue.teams.length }));
  lines.push(t(failed ? task.error?.key ?? 'task.error.internal' : 'task.ended.' + (task.ended ?? 'done')));
  if (failed && task.error?.detail) lines.push(String(task.error.detail).slice(0, DETAIL_MAX));
  const apples = Object.entries(task.apples ?? {});
  if (apples.length) lines.push(`${t('task.applesUsed')}: ${apples.map(([a, n]) => `${t('apple.' + a)} ×${n}`).join(', ')}`);
  // the time of day: the popup may stand there for hours
  if (task.finished) lines.push(t('popup.at', { time: task.finished.slice(11, 16) }));
  if (shutdown?.at) lines.push(t('popup.shutdown', { time: new Date(shutdown.at * 1000).toTimeString().slice(0, 8) }));
  const title = inventoryPaused(task) ? 'run.pausedTitle' : unstarted ? 'run.failStartTitle' : failed ? 'run.failTitle' : 'popup.done';
  return { title: t(title), text: lines.join('\n') };
}

let context = null;

/** Two rising notes when all went well, two falling ones after an error. */
export function chime(failed = false) {
  try {
    context = context ?? new AudioContext();
    const notes = failed ? [660, 440] : [523, 784];
    notes.forEach((freq, i) => {
      const start = context.currentTime + i * 0.22;
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.2);
      osc.connect(gain).connect(context.destination);
      osc.start(start);
      osc.stop(start + 0.21);
    });
  } catch { /* no sound available: nothing to do */ }
}
