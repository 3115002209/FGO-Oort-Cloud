// A worker for 自动规划 (core/planner.js, AUTOPLAN.md), off the page's thread.  The page
// runs planQuest's steps (planInWorkers) and hands this worker pieces of the work:
//   {id, init: input}                  the quest, party and settings (once; colourOf added here)
//   {id, req}                          a search share, screen or finish request (planJob)
//   {id, shares: found, ascensions}    the plans of other players' shares that hold for this team (sharefind.js):
//                                      {seeds, near: the closest that doesn't, §63.16}; `ascensions`: else in
//                                      the shares' ascensions where the team sets none (seeds with `limits`)
//   {id: -1, init: input} again        the input replaced (the planner then runs in a share's ascensions)
// It answers {id, progress} (0-1) for a search as it goes, then {id, result} or {id, error}.
import { workerJobs } from './planner.js';
import { colourOfPick } from './choices.js';
import { closestMiss, shareSeeds } from './sharefind.js';

let jobs = null;
let base = null;

self.onmessage = (e) => {
  const { id, init, req, shares, ascensions } = e.data;
  if (init) { base = { ...init, colourOf: colourOfPick }; jobs = workerJobs(base); return; }
  let last = -1;
  const progress = (x) => {
    const p = Math.round(x * 100);
    if (p !== last) { last = p; self.postMessage({ id, progress: x }); }
  };
  try {
    let result;
    if (shares) {
      const misses = [];
      result = { seeds: shareSeeds(base, shares, { progress, misses, ascensions: Boolean(ascensions) }), near: closestMiss(misses) };
    } else result = jobs(req, progress);
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: String(error?.message ?? error) });
  }
};
