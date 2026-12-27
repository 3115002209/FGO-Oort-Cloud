// 自动规划 (AUTOPLAN.md): planQuest and its work shared out over workers; what the planner exports, from its
// modules in ui/core/planner/ (each imports only those above it):
//   base.js    constants and small helpers
//   facts.js   skill, NP and party facts, deal odds, what a buff is worth (AUTOPLAN §2 A)
//   charge.js  the charge check: who can fire when (§2 B, §5)
//   waves.js   the enemies, and how a Wave is spread over NPs and cards
//   finish.js  ranking, odds, tidying, cards, polishing, finishing, the verdicts (§2 D-E, §6-7)
//   search.js  searchPlans, the search itself (§2 B-D, §3-4)
// Plain arithmetic on the sim's data, no side effects.
import { handClears } from './sim.js';
import { FINISHED_TOP, FINISH_SKIP, POOL_DEALS, SCREEN_POOL, WIDE_TOP, at, now, npsOf, uniqueWaves } from './planner/base.js';
import { KIND_WEIGHT, choicePicks, dealChance, npColourChoices, npFacts, partyFacts, partyNotes, skillFacts } from './planner/facts.js';
import { chargeCheck, slotsOf } from './planner/charge.js';
import { MAX_EXTRA, spreadsOf } from './planner/waves.js';
import { certifyExactPlan, certifyQuick, clearsAtRoll, clearsReally, clearsSure, clone, explainPlan, finalRank, finishPlan, marginOf, mergePlans, planRecord, planningSeeds, rank, realRate, tidyPlan, withPlan } from './planner/finish.js';
import { searchPlans } from './planner/search.js';
export { KIND_WEIGHT, certifyExactPlan, certifyQuick, chargeCheck, choicePicks, clearsAtRoll, clearsReally, clearsSure, dealChance, explainPlan, finalRank, marginOf, mergePlans, npColourChoices, npFacts, npsOf, partyFacts, partyNotes, planRecord, planningSeeds, realRate, skillFacts, slotsOf, spreadsOf, tidyPlan };

export function planQuest(input, options = {}) {
  return runPlanSync(planSteps(input, options));
}

/**
 * planQuest's work, as a generator: it yields each piece of heavy work as a request (`planJob`
 * runs one) and goes on with the answer, so the same search runs in this thread (planQuest) or
 * with its work shared out over workers (planInWorkers, AUTOPLAN D5): a search over every line-up
 * share, the screen's candidates split up, each plan finished once on one worker.  Requests:
 *  - {kind: 'search', input, opts}: searchPlans; answers {check, plans, runs}
 *  - {kind: 'screen', input, plans: [waves], ranked: [the pool's counts so far]}: each plan's count of
 *    POOL_DEALS deals (-1: it can't reach the pool's FINISHED_TOP-th best)
 *  - {kind: 'finish', input, deals, jobs: [{plan, search}], nearLow}: each plan finished (finishPlan)
 * `facts` rides along for this thread (partyFacts of the request's input); a worker makes its own.
 */
function* planSteps(input, options = {}) {
  // options.roll: the damage roll "sure" is judged at (runAt 'low', input.planRoll), 0.9 unless chosen
  if (options.roll != null && input.planRoll == null) input = { ...input, planRoll: options.roll };
  // an NP-colour choice (太空伊什塔尔's skill 2): a search for each colour, the NP's own first (its
  // skill counted in that colour, its option written), and the best plans of all kept
  if (!input.npColours) {
    const choices = npColourChoices(input);
    const at = choices.findIndex(Boolean);
    if (at >= 0) {
      const own = partyFacts(input).units[at]?.np?.colour;
      const colours = [...choices[at]].sort((a, b) => (b === own) - (a === own));
      // the other colours only while no plan clears for sure (the time left shared among them)
      const n = colours.length;
      const start = now();
      const runs = [];
      for (const [v, colour] of colours.entries()) {
        const left = options.seconds ? options.seconds - (now() - start) / 1000 : null;
        if (left != null && left <= 0) break;
        const r = yield* planSteps({ ...input, npColours: choices.map((c, i) => (i === at ? colour : null)) }, {
          ...options, ...(left != null ? { seconds: v === 0 ? left / n : left / (n - v) } : {}),
          progress: options.progress ? (x) => options.progress((v + x) / n) : null,
        });
        runs.push(r);
        const sure = options.finish === false ? r.plans.some((p) => p.sure >= (input.data?.quest?.waves?.length ?? 0)) : r.plans.some(clearsReally);
        if (sure) break;
      }
      options.progress?.(1);
      const keep = options.keep ?? 5;
      const merged = uniqueWaves(runs.flatMap((r) => r.plans)).sort(options.finish === false ? rank : finalRank).slice(0, keep);
      let firstPassSimCount = null;
      let acc = 0;
      const finishLog = options.recordFinishLog ? [] : null;
      for (const [v, r] of runs.entries()) {
        const cost = (r.runs ?? 0) + (r.finishRuns ?? 0);
        if (firstPassSimCount == null && r.plans.some(clearsReally)) firstPassSimCount = acc + (r.firstPassSimCount ?? cost);
        if (finishLog) for (const e of r.finishLog ?? []) finishLog.push({ ...e, colour: v, at: acc + e.at });
        acc += cost;
      }
      return { ...runs[0], plans: merged, runs: runs.reduce((a, r) => a + (r.runs ?? 0), 0),
        ...(runs[0].finishRuns != null ? { finishRuns: runs.reduce((a, r) => a + (r.finishRuns ?? 0), 0) } : {}),
        firstPassSimCount, ...(finishLog ? { finishLog } : {}) };
    }
  }
  const { spells = 0, budget = 4000, keep = 5, finish = true, deals = 60, progress = null, seconds = null } = options;
  // critical cards: the plan's crits are left to the stars, and a Wave counts as cleared at the lowest roll
  // when every crit that can land does (a plan's `crits` says how likely that is); the shuffles draw them
  // (the search also weighs how likely they all land: `crit` on each run, so the stars, star absorption
  // and crit rate are worth their skills)
  if (options.critCards) input = { ...input, crits: 'all' };
  // `seconds`: the search stops taking new runs after that long (AUTOPLAN D5); finishing still runs
  const until = seconds ? now() + seconds * 1000 : Infinity;
  const say = (x) => progress?.(Math.min(1, x));
  const facts = partyFacts(input);
  const W = input.data?.quest?.waves?.length ?? 0;
  // a skeleton (searchPlans' `lineup`): the first search in its turns
  if (options.lineup && !options.slots) options = { ...options, slots: slotsOf(W, (options.lineup.fires ?? options.lineup).map((x) => x.length - 1)) };
  const planned = W - Math.min(options.from ?? 0, W);        // the Waves the search plans (sure counts only those)
  let spent = 0;
  let firstPassSimCount = null;
  let found = { check: null, plans: [], runs: 0 };
  // Recording only (recordFinishLog): one entry per screen batch and per finish / polish job, in the
  // order they ran; `at` is the search runs plus finishing runs spent once it was done. Reads results
  // after they are assigned and changes nothing the search or finishing does.
  const finishLog = options.recordFinishLog ? [] : null;
  const logJobs = (stage, xs) => {
    if (finishLog) for (const x of xs) finishLog.push({ stage, id: x.order, seed: x.seed, screen: x.n, runs: x.f.runs ?? 0, passes: clearsReally(x.f), at: found.runs + spent });
  };
  const search = (opts) => ({ kind: 'search', input, facts, opts: { ...options, facts, until, ...opts } });
  const finishing = (jobs) => ({ kind: 'finish', input, facts, deals, jobs, ...(options.nearLow ? { nearLow: true } : {}) });
  // Screen many, finish few (AUTOPLAN, Speed): every pass's candidates (up to SCREEN_POOL each, the
  // search's best by rank) go into one pool and are counted over SCREEN deals, the crits drawn, each
  // stopped once it can't reach the pool's third best; the best FINISHED_TOP by that count are
  // finished (tidied, the card rule, odds, why) and the best two of those polished (card rules tried,
  // hand control, crit skills).  The pool's finished plans are the answer, best first.
  const pool = new Map();                  // waves as JSON -> {p, n (deals of SCREEN that clear), order, f (finished)}
  let order = 0;
  function* finishAll(plans, from, to) {
    // up to SCREEN_POOL of the search's, and your own plan on top (the first kept where two are the same)
    const unseen = uniqueWaves(plans).filter((p) => !pool.has(JSON.stringify(p.waves)));
    const fresh = [...unseen.filter((p) => p.seed), ...unseen.filter((p) => !p.seed).slice(0, SCREEN_POOL)];
    for (const p of fresh) pool.set(JSON.stringify(p.waves), { p, n: null, order: order++, f: null, seed: Boolean(p.seed) });
    if (fresh.length) {
      const ranked = [...pool.values()].filter((x) => x.n != null).map((x) => x.n);
      const counts = yield { kind: 'screen', input, facts, plans: fresh.map((p) => p.waves), ranked };
      fresh.forEach((p, i) => { pool.get(JSON.stringify(p.waves)).n = counts[i]; });
      spent += fresh.length * POOL_DEALS;
      finishLog?.push({ stage: 'screen', plans: fresh.length, runs: fresh.length * POOL_DEALS, at: found.runs + spent });
    }
    say(from + (to - from) * 0.4);
    // the best by the screen (ties: the search's order), and your own plan always
    const all = [...pool.values()];
    const best = all.slice().sort((a, b) => b.n - a.n || a.order - b.order).slice(0, FINISHED_TOP);
    const todo = [...new Set([...best, ...all.filter((x) => x.seed)])].filter((x) => !x.f);
    if (todo.length) {
      const got = yield finishing(todo.map((x) => ({ plan: x.p, search: false })));
      todo.forEach((x, i) => { x.f = got[i]; spent += x.f.runs; });
      logJobs('finish', todo);
    }
    say(from + (to - from) * 0.8);
    // polished: the best two finished, and this pass's best by the screen (a plan that only clears once
    // polished, a card finisher's, isn't among the best finished before it is); a crit-card plan whose
    // crits, drawn as a run goes, don't always let it clear too
    const done = all.filter((x) => x.f).sort((a, b) => finalRank(a.f, b.f));
    const passBest = fresh.map((p) => pool.get(JSON.stringify(p.waves))).filter((x) => x.f && !x.seed).sort((a, b) => b.n - a.n || a.order - b.order)[0];
    // (your own plan as the first pass's best of its own: it was screened and finished alone before)
    const own = fresh.map((p) => pool.get(JSON.stringify(p.waves))).filter((x) => x.seed && x.f);
    const polish = [...new Set([...own, ...done.slice(0, 2), ...(passBest ? [passBest] : [])])]
      .filter((x) => !(x.polished || (x.f.odds.all >= 1 && (x.f.crits == null || x.f.crits >= 1))));
    if (polish.length) {
      const got = yield finishing(polish.map((x) => ({ plan: x.f, search: true })));      // already tidied: only the card rules
      polish.forEach((x, i) => { x.f = got[i]; x.polished = true; spent += x.f.runs; });
      logJobs('polish', polish);
    }
    // none perfect yet (sure, every crit left to the stars landing): wider, the next best by the screen
    // finished too (up to WIDE_TOP).  A plan that is only best once polished (月兔: its crits 92% → 100%) is often
    // not among the first few by the screen.  §42 (docs/autoplan-crit-plan.md): the best six finished are no longer
    // polished here too (WIDE_POLISH): on 59 shares that never made the best plan or a pass, and it was an eighth
    // of the runs where nothing passes; a plan polished only there is polished by a later pass once it ranks top two
    // (`wide: false`: not; the party finder judges many parties and doesn't)
    const perfect = (x) => clearsSure(x.f) && (x.f.crits == null || x.f.crits >= 1);
    if (options.wide !== false && fresh.some((p) => !p.seed) && !all.some((x) => x.f && perfect(x))) {
      const more = all.slice().sort((a, b) => b.n - a.n || a.order - b.order).slice(0, WIDE_TOP).filter((x) => !x.f && x.n > 0);
      if (more.length) {
        const got = yield finishing(more.map((x) => ({ plan: x.p, search: false })));
        more.forEach((x, i) => { x.f = got[i]; spent += x.f.runs; });
        logJobs('wideFinish', more);
      }
    }
    say(to);
    return uniqueWaves(all.filter((x) => x.f).map((x) => x.f)).sort(finalRank);
  }
  function* finishAllAndNote(plans, from, to) {
    const got = yield* finishAll(plans, from, to);
    // recording only: sims already counted when the first passing finished plan exists
    if (firstPassSimCount == null && got?.some(clearsReally)) firstPassSimCount = found.runs + spent;
    return got;
  }
  // §63 (docs/autoplan-crit-plan.md): other players' plans for this very team (`shares`: [{share, waves}], each
  // already found to pass the bar on this party: sharefind.js) finished first, as your own plan is; one that passes
  // is the answer and the search doesn't run
  const shared = finish && !(options.from > 0) && !options.keepSteps
    ? (options.shares ?? []).map((s) => ({ waves: clone(s.waves), from: 0, pinned: [], seed: true, share: s.share ?? null, lineup: null }))
    : [];
  if (shared.length) {
    // finished as a polish (search: true): the card rules and hand control only, its steps kept as the share has
    // them (tidying drops steps the share was shown to need: 56758's lowest roll 1 → 0.87)
    const got = (yield finishing(shared.map((p) => ({ plan: p, search: true })))).sort(finalRank);
    for (const f of got) spent += f.runs ?? 0;
    const passing = got.filter(clearsReally);
    if (passing.length) {
      say(1);
      return { check: { verdict: 'ok', refund: 0, lineups: [], reason: null }, plans: passing.slice(0, keep).map(({ runs, crited, ...p }) => p),
        runs: 0, finishRuns: spent, firstPassSimCount };
    }
  }
  // your own plan (the team's, every Wave written; Auto plan never answers worse than it): a candidate
  // like the search's, always finished; its forced crits left to the stars, as Auto plan's are
  const written = input.team?.plan?.waves ?? [];
  const seed = finish && options.seed !== false && !(options.from > 0) && written.length === W && W > 0
    && written.every((w) => (w?.turns ?? []).length)
    ? { waves: JSON.parse(JSON.stringify(written).replace(/:crit"/g, ':stars"')), from: 0, pinned: [], seed: true, lineup: null }
    : null;
  // (it goes into the first pass's pool, first: screened and finished with that pass's plans, not alone before the search)
  // command spells are the last resort: first without, then with them only when nothing clears
  // for sure without (finished: the hand odds judge the Waves left to the cards)
  const share = spells ? 0.5 : 1;
  const none = yield search({ spells: 0, pool: finish ? SCREEN_POOL : null, progress: (x) => say(x * share * 0.6) });
  found = none;
  let done = finish && (none.plans.length || seed) ? yield* finishAllAndNote(seed ? [seed, ...none.plans] : none.plans, share * 0.6, share) : null;
  const enough = done ? done.some(clearsReally) : Boolean(none.plans[0] && none.plans[0].sure + none.plans[0].cards >= planned);
  if (spells && !enough) {
    const some = yield search({ budget: Math.max(0, budget - none.runs), pool: finish ? SCREEN_POOL : null, progress: (x) => say(0.5 + x * 0.3) });
    found = { check: some.check, plans: uniqueWaves([...none.plans, ...some.plans]).sort(rank).slice(0, keep), runs: none.runs + some.runs };
    if (finish && some.plans.length) done = uniqueWaves([...(done ?? []), ...(yield* finishAllAndNote(some.plans, 0.8, 1))]).sort(finalRank).slice(0, keep);
  }
  // §13 (docs/autoplan-crit-plan.md): when nothing passes yet, the search again with the charge-ahead variants
  // (`front`: a turn's every charge cast for the extra NPs of a later turn), in the time and runs left; apart from
  // the first search, whose runs they would take.  With time of its own, a quarter of `seconds` past the first
  // search's deadline (as the card finishers' below): the first search often takes it all (crit cards on)
  // (§25: with crit cards, at least a quarter of the budget: with what the first search left, a few more runs there
  // took 91220's Wave 3 from it, its sure plan's (207 runs; it needs 400).  Not the whole budget: its many plans then
  // push a sure one past the pool's cut (40254, where the plans that leave a Wave to the cards rank higher).  Without
  // crit cards the budget holds for the whole)
  if (finish && !(done ?? []).some(clearsReally) && (options.critCards || found.runs < budget)) {
    const frontUntil = seconds ? Math.max(until, now() + seconds * 250) : Infinity;
    const more = yield search({ until: frontUntil, spells: 0, front: true, budget: options.critCards ? Math.max(budget - found.runs, Math.round(budget / 4)) : budget - found.runs, pool: SCREEN_POOL, progress: null });
    found = { ...found, runs: found.runs + more.runs };
    if (more.plans.length) done = uniqueWaves([...(done ?? []), ...(yield* finishAllAndNote(more.plans, 0.9, 1))]).sort(finalRank).slice(0, keep);
  }
  // A11: more turns, when nothing clears for sure in one a Wave and `turns` allows: one more turn
  // at a time, on each Wave in turn (the most HP first), until a spread of turns clears for sure
  // (§45: in time of its own, a quarter of `seconds` past the first search's deadline, as the front search and the card
  // finishers: finishing the first pass's plans often takes the deadline, and 1:49589's crit plan, 100% of the shuffles
  // in one more turn, was never searched at 20 s)
  const most = Math.max(W, options.turns ?? W);
  if (finish && most > W && !(done ?? []).some(clearsReally)) {
    const start = Math.min(options.from ?? 0, W);
    const moreUntil = seconds ? Math.max(until, now() + seconds * 250) : Infinity;
    for (let e = 1; e <= Math.min(most - W, MAX_EXTRA) && !(done ?? []).some(clearsReally) && now() <= moreUntil; e++) {
      for (const extra of spreadsOf(input.data?.quest?.waves ?? [], start, e)) {
        if (now() > moreUntil) break;
        const more = yield search({ until: moreUntil, spells: 0, slots: slotsOf(W, extra), pool: SCREEN_POOL, progress: null });
        found = { ...found, runs: found.runs + more.runs };
        if (!more.plans.length) continue;
        const fin = yield* finishAllAndNote(more.plans, 0.9, 1);
        done = uniqueWaves([...(done ?? []), ...fin]).sort(finalRank).slice(0, keep);
        if (fin.some(clearsReally)) break;
      }
    }
  }
  // card finishers (crit-card plans): a Wave's last turn won by one servant's critical brave chain.
  // Tried only when no plan above clears in FINISH_SKIP of the shuffles (crits drawn), one turn a
  // Wave and then with more as `turns` allows, in time of their own (a quarter of `seconds`) so a
  // party with no NP to charge gets them too.  Finishing them (the shuffles) is most of the cost
  // (a plan whose NP Waves aren't sure at the lowest roll isn't near: 女神アーテー 92729, shuffles 100% but 99k HP left
  // at the lowest roll, where the share's card finisher is sure)
  const nearSure = (p) => p.sure === p.npWaves && p.odds.all >= FINISH_SKIP && (p.crits ?? 1) >= FINISH_SKIP;
  // B3 (docs/autoplan-crit-plan.md): tried whatever the NP plans did, one turn a Wave: a crit Wave at the bar fires
  // one NP fewer and wins (finalRank); with more turns only while nothing passes in as few
  // (§46: the tries with more turns get time of their own too, once, a quarter of `seconds` from the first of them, as
  // A11: finishing the one-turn try's plans often takes the window, and 3:108194's 2-turn crit plan (83%, its one-turn
  // best 2%) was searched in ~1 s under load, too little)
  if (finish && options.critCards) {
    let finUntil = seconds ? Math.max(until, now() + seconds * 250) : Infinity;
    let moreTurns = false;
    const start = Math.min(options.from ?? 0, W);
    const tries = [null];
    for (let e = 1; e <= Math.min(most - W, MAX_EXTRA); e++) tries.push(...spreadsOf(input.data?.quest?.waves ?? [], start, e).map((extra) => slotsOf(W, extra)));
    for (const slots of tries) {
      if (slots && !moreTurns && !(done ?? []).some((p) => clearsReally(p) || nearSure(p))) {
        moreTurns = true;
        if (seconds) finUntil = Math.max(finUntil, now() + seconds * 250);
      }
      if (now() > finUntil || (slots && (done ?? []).some((p) => clearsReally(p) || nearSure(p)))) break;
      const more = yield search({ until: finUntil, spells: 0, slots, finishers: true, pool: SCREEN_POOL, progress: null });
      found = { ...found, runs: found.runs + more.runs, ...(more.plans.length && !found.plans.length ? { check: more.check, plans: more.plans } : {}) };
      if (!more.plans.length) continue;
      done = uniqueWaves([...(done ?? []), ...(yield* finishAllAndNote(more.plans, 0.9, 1))]).sort(finalRank).slice(0, keep);
    }
  }
  say(1);
  // (the closing entry: search runs after the last finishing job, so the last `at` is the whole count)
  finishLog?.push({ stage: 'end', runs: 0, at: found.runs + (finish && done ? spent : 0) });
  const logged = finishLog ? { finishLog } : {};
  if (!finish || !done) return { ...found, firstPassSimCount, ...logged };
  return { ...found, plans: done.map(({ runs, crited, ...p }) => p), finishRuns: spent, firstPassSimCount, ...logged };
}

/** planSteps with every request run here, one after another. */
function runPlanSync(steps) {
  let next = steps.next();
  while (!next.done) next = steps.next(planJob(next.value.input, next.value, next.value.facts));
  return next.value;
}

/**
 * One of planSteps' requests, run (here or in a worker: planworker.js).  `input` is the request's
 * (planSteps' own, with its crit mode and NP colours); `facts` its partyFacts, made when not given.
 * A search's `opts.until` is a time on this thread's clock.
 */
function planJob(input, req, facts = null) {
  facts = facts ?? partyFacts(input);
  if (req.kind === 'search') return searchPlans(input, { ...req.opts, facts });
  if (req.kind === 'finish') return req.jobs.map((j) => finishPlan(input, j.plan, facts, req.deals, j.search, Boolean(req.nearLow)));
  if (req.kind === 'screen') {
    // each counted over POOL_DEALS deals with the crits drawn, stopped once it can't reach the pool's
    // FINISHED_TOP-th best (the counts so far and those made here; a worker's share only knows its own,
    // so it stops later but picks the same: a count it would have cut is below that best either way)
    const ranked = (req.ranked ?? []).slice();
    return req.plans.map((waves) => {
      ranked.sort((a, b) => b - a);
      const bar = ranked.length >= FINISHED_TOP ? ranked[FINISHED_TOP - 1] : 0;
      // its named cards as if dealt: the screen picks what to finish, and finishing may bring the hand
      // control that deals them (Ciel's skill 3 for 48632's three Busters); the finished odds are the deal's
      const n = handClears({ ...withPlan(input, waves, true), crits: undefined }, { deals: POOL_DEALS, atLeast: bar, dealt: false })?.all ?? -1;
      ranked.push(n);
      return n;
    });
  }
  throw new Error(`planJob: no such request ${req.kind}`);
}

/**
 * planQuest with its work shared out over `n` workers (AUTOPLAN D5): every search over each worker's
 * share of the line-ups (merged as one search's), the screen's candidates split among them, and each
 * plan finished once, on one worker (its polish on the one that finished it, whose counts it reuses).
 * `call(i, req, onProgress)` sends worker i a request without `facts` or functions (a search's
 * `until` as `left`, the ms it has) and resolves with planJob's answer.  `input` is what each worker
 * was given; a request names how planSteps changed it (`patch`: crit mode, NP colours).
 */
export async function planInWorkers(input, options, n, call) {
  const steps = planSteps(input, options);
  const home = new Map();                 // a plan finished (its waves as JSON) -> the worker that did it
  const load = Array(n).fill(0);
  const patchOf = (x) => ({ crits: x.crits ?? null, npColours: x.npColours ?? null });
  const run = async (req) => {
    const patch = patchOf(req.input);
    if (req.kind === 'search') {
      const { facts, progress, until, share, ...opts } = req.opts;
      const left = Number.isFinite(until) ? Math.max(0, until - now()) : null;
      const shown = Array(n).fill(0);
      const got = await Promise.all(Array.from({ length: n }, (_, i) => call(i, { kind: 'search', patch, opts: { ...opts, share: { n: i, of: n } }, left },
        progress ? (x) => { shown[i] = x; progress(shown.reduce((a, b) => a + b, 0) / n); } : null)));
      const plans = uniqueWaves(got.flatMap((r) => r.plans)).sort(rank).slice(0, Math.max(opts.keep ?? 5, opts.pool ?? 0));
      return { check: got[0].check, plans, runs: got.reduce((a, r) => a + r.runs, 0) };
    }
    if (req.kind === 'screen') {
      const parts = Array.from({ length: n }, () => []);
      req.plans.forEach((waves, j) => parts[j % n].push(j));
      const out = Array(req.plans.length);
      await Promise.all(parts.map(async (idx, i) => {
        if (!idx.length) return;
        const got = await call(i, { kind: 'screen', patch, plans: idx.map((j) => req.plans[j]), ranked: req.ranked });
        idx.forEach((j, m) => { out[j] = got[m]; });
      }));
      return out;
    }
    // finish: one plan a worker at a time, the least loaded first (a polish where it was finished)
    const out = Array(req.jobs.length);
    await Promise.all(req.jobs.map(async (job, j) => {
      const key = JSON.stringify(job.plan.waves);
      // where it was finished (its counts kept there) unless another worker has less to do
      const least = load.indexOf(Math.min(...load));
      const i = job.search && home.has(key) && load[home.get(key)] <= load[least] ? home.get(key) : least;
      load[i] += job.search ? 1 : 2;
      try {
        const [f] = await call(i, { kind: 'finish', patch, deals: req.deals, jobs: [job], ...(req.nearLow ? { nearLow: true } : {}) });
        home.set(JSON.stringify(f.waves), i);
        out[j] = f;
      } finally { load[i] -= job.search ? 1 : 2; }
    }));
    return out;
  };
  let next = steps.next();
  while (!next.done) next = steps.next(await run(next.value));
  return next.value;
}

/** A worker's side of planInWorkers: `base` the input it was given; inputs and facts kept by patch. */
export function workerJobs(base) {
  const inputs = new Map();
  return (req, progress = null) => {
    const key = JSON.stringify(req.patch ?? {});
    if (!inputs.has(key)) {
      const x = { ...base };
      if (req.patch?.crits) x.crits = req.patch.crits;
      if (req.patch?.npColours) x.npColours = req.patch.npColours;
      inputs.set(key, { input: x, facts: partyFacts(x) });
    }
    const { input, facts } = inputs.get(key);
    const r = req.kind === 'search'
      ? { ...req, opts: { ...req.opts, until: req.left == null ? Infinity : now() + req.left, progress } }
      : req;
    return planJob(input, r, facts);
  };
}
