// Work the program asks of the window (witchalice_app/team_import.py Jobs), for AI tools: an
// "agentJob" event goes to every open window, the first to claim it (agent.jobClaim) does it and
// answers with agent.jobDone.  Kinds: "plan", Auto plan for a team import_team made
// (components/autoplan.js planForAgent); the removed find/team-search job is not registered.
// both needing the window's planner and simulator; "page", show a page (ui_screenshot).
// Each gets `report` too: called with how far it is (0-1), the AI tool is told so while it waits
// (Jobs.done takes {progress} alone as that, not as the answer).
import { call } from './api.js';

const REPORT_EVERY = 2000;              // ms between two progress reports of a job
const running = new Set();
const KINDS = {
  plan: async (payload, report) => (await import('../components/autoplan.js')).planForAgent(payload.team, report),
  // a page of the router's (core/router.js PAGES), shown; answered once it has drawn
  page: async (payload) => {
    location.hash = `#/${payload.page}`;
    await new Promise((r) => setTimeout(r, 1200));
    return { page: payload.page };
  },
};

/** Job `id`'s progress sent on, now and then; the answer never waits for it, nor fails with it. */
function progressOf(id, send = call, now = () => performance.now()) {
  let last = -Infinity;
  return (progress) => {
    if (!Number.isFinite(progress) || now() - last < REPORT_EVERY) return;
    last = now();
    Promise.resolve(send('agent.jobDone', { id, result: { progress: Math.min(1, Math.max(0, progress)) } })).catch(() => {});
  };
}

export async function handleAgentJob(event) {
  if (!KINDS[event?.kind] || running.has(event.id)) return;
  let claimed = false;
  try {
    claimed = Boolean((await call('agent.jobClaim', { id: event.id }))?.claimed);
  } catch (error) {
    console.error('agent job: claim', error);
  }
  if (!claimed) return;
  running.add(event.id);
  try {
    const result = await KINDS[event.kind](event.payload ?? {}, progressOf(event.id));
    await call('agent.jobDone', { id: event.id, result });
  } catch (error) {
    console.error('agent job', event.id, error);
    await call('agent.jobDone', { id: event.id, error: String(error?.message ?? error) }).catch(() => {});
  } finally {
    running.delete(event.id);
  }
}
