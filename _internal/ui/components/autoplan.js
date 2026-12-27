// 自动规划 (AUTOPLAN.md): the battle card's Auto plan button and its sheet.  The
// planner (core/planner.js) runs in a worker (core/planworker.js) on the quest,
// party and settings 战斗模拟 already has; the best plans are listed with what
// each needs and why every step is there, and Apply writes one into the draft
// (the page keeps the plan it replaced, for Undo).
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { t, toast } from '../core/app.js';
import { Modal } from './modal.js';
import { Icon } from './icons.js';
import { clearsReally, clearsSure, npsOf, partyNotes, planInWorkers, realRate } from '../core/planner.js';
import { paced } from '../core/planner/base.js';
import { colourOfPick } from '../core/choices.js';
import { ROLLS, defaultsFor, rollOf } from '../core/sim.js';
import { grandSettings, simCeAt, simCesAt } from '../core/team.js';
import { withLimits } from '../core/sharefind.js';
import { STAGE_OF } from '../core/sim/forms.js';
import { call as api } from '../core/api.js';
import { questText } from './quest.js';
import { settingsOf, simRequest } from './sim.js';
import { inspectMayall } from '../core/smart/mechanics.js';

const KEY = 'wa.autoplan';
const SHOWN = 3;                       // plans listed
function readPrefs() {
  try { return { keepSteps: false, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) }; } catch { return { keepSteps: false }; }
}
function savePrefs(p) {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* not kept */ }
}

/** Why the planner can't start here, as an i18n key, or null. */
function blockedBy(sim, team) {
  if (!sim) return 'battle.auto.needSim';
  if (!team.quest?.id) return 'battle.auto.needQuest';
  if (!(team.servants ?? []).some(Boolean)) return 'battle.auto.needParty';
  if (sim.loading) return 'sim.loading';
  if (!sim.data?.quest) return 'battle.auto.needData';
  return null;
}

const SHARE_WAIT = 30000;               // ms for the shares of this team (the quest's list is read once a day)

/**
 * The shares of the quest whose team is this one (docs/autoplan-crit-plan.md §63: the same servants; this mystic
 * code's first, then another's, played with this one: §63.13), each with the data and settings 战斗模拟 has for its team: [{share, team, data, settings}] for
 * sharefind.js.  Empty when the team isn't known by Atlas ids or the shares can't be read (offline).
 */
async function sameTeamShares(team, data) {
  const names = Array.from({ length: 6 }, (_, i) => team.servants?.[i] ?? null);
  const ids = names.filter(Boolean).map((n) => data.servants?.[n]?.id ?? null);
  if (!ids.length || ids.some((x) => !Number.isInteger(x)) || !data.quest?.id) return [];
  if (team.master?.equip && !Number.isInteger(data.mc?.id)) return [];
  const server = team.server ?? 'CH';
  const got = await api('chaldea.sameTeam', { server, quest: data.quest.id, phase: data.quest.phase ?? 1, servants: ids,
    mc: team.master?.equip ? data.mc.id : null, limit: 6, anyMc: true }, { timeout: SHARE_WAIT });
  const out = [];
  for (const s of got?.shares ?? []) {
    const one = await shareFound(s, server, data.quest.id);
    if (one) out.push(one);
  }
  return out;
}

/**
 * One share as the server sends it ({team: preview()'s parts, share}) made ready for sharefind.js: {share, team, data,
 * settings}, the data and settings 战斗模拟 has for its own team; null when its data can't be read.
 */
export async function shareFound(s, server, quest) {
  const parts = s.team;
  const them = { ...parts, server, sim: { units: parts.units ?? [], ceIds: parts.ceIds ?? {}, ...(parts.choices ? { choices: parts.choices } : {}),
    ...(typeof parts.roll === 'number' ? { roll: parts.roll } : {}) } };
  const own = Array.from({ length: 6 }, (_, i) => them.servants?.[i] ?? null);
  try {
    const d = await api('sim.team', {
      server, quest: them.quest?.id ?? quest, war: them.quest?.war ?? null, servants: own.filter(Boolean),
      ces: [...new Set(own.flatMap((_, i) => simCesAt(them, i)))], mc: them.master?.equip ?? null, ceIds: them.sim.ceIds,
      codes: [...new Set(them.sim.units.flatMap((u) => (u?.codes ?? []).filter(Number.isInteger)))],
    });
    if (!d?.quest) return null;
    const settings = own.map((name, i) => (name && d.servants?.[name]
      ? { ...defaultsFor(d.servants[name], null), ...grandSettings(them, i), ce: simCeAt(them, i), ...(them.sim.units[i] ?? {}) } : {}));
    return { share: s.share, team: them, data: d, settings };
  } catch (error) {
    console.error('auto plan: share data', s.share?.id, error);
    return null;
  }
}

/** Workers to share a search over (D5): the cores but one, at most four, at least one. */
export function workerCount() {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  return Math.max(1, Math.min(4, cores - 1));
}

// Auto plan's steps run here (planInWorkers), their work shared out over workers (planworker.js):
// each search over every worker's share of the line-ups, each plan finished once on one worker.
// {promise: resolves {result, near} (near: the closest share that doesn't hold for this team, said when
// no plan passes, §63.16; limits: {place: limit}, the ascensions a share's plan holds in, which the search
// then ran in too and the team takes with the plan, null when none), stop}; a stopped run's promise never settles.  `lookup`: an async () =>
// [{share, team, data, settings}] (sameTeamShares): their plans that hold for this team are tried first
// (planQuest's `shares`).  `on`: {stage(name), progress(x)}.
function runPlanner(input, options, lookup = null, on = {}) {
  const workers = [];
  let stopped = false;
  const stop = () => { stopped = true; workers.forEach((w) => w.terminate()); workers.length = 0; };
  const promise = new Promise((resolve, reject) => {
    const fail = (error) => { if (stopped) return; stop(); reject(error instanceof Error ? error : new Error(String(error))); };
    try {
      const n = workerCount();
      const sent = JSON.parse(JSON.stringify(input));
      const waiting = new Map();          // request id -> {resolve, reject, progress}
      let next = 0;
      for (let i = 0; i < n; i++) {
        const w = new Worker(new URL('../core/planworker.js', import.meta.url), { type: 'module' });
        workers.push(w);
        w.onmessage = (e) => {
          const m = e.data;
          const at = waiting.get(m.id);
          if (!at) return;
          if (m.error) { waiting.delete(m.id); at.reject(new Error(m.error)); } else if ('result' in m) { waiting.delete(m.id); at.resolve(m.result); } else at.progress?.(m.progress);
        };
        w.onerror = (e) => fail(e.message ?? 'worker');
        w.postMessage({ id: -1, init: sent });
      }
      const ask = (i, message, progress) => new Promise((ok, no) => {
        if (stopped) { no(new Error('stopped')); return; }
        const id = next++;
        waiting.set(id, { resolve: ok, reject: no, progress });
        workers[i].postMessage({ id, ...message });
      });
      const call = (i, req, progress) => ask(i, { req }, progress);
      let near = null;
      let limits = null;
      let planned = input;
      const seeds = async () => {
        if (!lookup) return [];
        on.stage?.('shares');
        const found = await lookup().catch((error) => { console.error('auto plan: shares', error); return []; });
        if (!found.length || stopped) return [];
        const got = await ask(0, { shares: found, ascensions: true }, null).catch((error) => { console.error('auto plan: shares', error); return null; });
        near = got?.near ?? null;
        const out = got?.seeds ?? [];
        // a share that holds only in its own ascensions (the team sets none there: sharefind.js shareLimits): the
        // planner runs in them, every worker given the input again
        if (out[0]?.limits) {
          limits = out[0].limits;
          planned = { ...input, settings: withLimits(input.settings, limits) };
          const again = JSON.parse(JSON.stringify(planned));
          for (const w of workers) w.postMessage({ id: -1, init: again });
        }
        return out;
      };
      // the search stops taking new runs after 20 s (AUTOPLAN D5), whatever its run budget
      seeds().then((shares) => {
        if (stopped) return null;
        on.stage?.('plan');
        return planInWorkers({ ...planned, colourOf: colourOfPick }, {
          seconds: 20, ...options, shares,
          progress: (x) => { if (!stopped) on.progress?.(x); },
        }, n, call);
      }).then((result) => {
        if (stopped || !result) return;
        stop();
        resolve({ result, near, limits });
      }, fail);
    } catch (error) {
      fail(error);
    }
  });
  return { promise, stop };
}

/** The planner for the sheet: {state: 'idle'|'running'|'done'|'failed', progress, result, error}, and start / stop. */
function usePlanner() {
  const idle = { state: 'idle', progress: 0, result: null, error: null };
  const [run, setRun] = useState(idle);
  const job = useRef(null);
  const stop = () => { job.current?.stop(); job.current = null; };
  useEffect(() => stop, []);
  const start = (input, options, lookup = null) => {
    stop();
    const roll = options?.roll ?? null;
    setRun({ state: 'running', progress: 0, result: null, error: null });
    let me = null;
    const live = () => job.current === me;
    me = runPlanner(input, options, lookup, {
      stage: (stage) => { if (live()) setRun((r) => ({ ...r, stage })); },
      progress: (x) => { if (live()) setRun((r) => ({ ...r, progress: x })); },
    });
    job.current = me;
    me.promise.then(({ result, near, limits }) => {
      if (!live()) return;
      job.current = null;
      setRun({ state: 'done', progress: 1, result, error: null, roll, near, limits });
    }, (error) => {
      if (!live()) return;
      job.current = null;
      setRun({ state: 'failed', progress: 0, result: null, error: String(error?.message ?? error) });
    });
  };
  return { run, start, cancel: () => { stop(); setRun(idle); } };
}

// Imported and shared solutions bypass the smart-team worker. Inspect the
// complete native actions here as well, before ranking or limiting the list.
function screenedPlans(team,data,proposals) {
  const notes=new Set(),plans=[];
  let rejected=false,known=true;
  if (team?.quest?.id && data?.quest?.id && Number(team.quest.id)!==Number(data.quest.id))
    return {plans,known:false,notes:['关卡资料已变化，请重新规划。']};
  for (const p of proposals ?? []) {
    const seal=inspectMayall({...team,plan:{...team.plan,waves:p.waves}},{data,quest:team.quest?.id ? team.quest:data?.quest});
    for (const w of seal.warnings) notes.add(w);
    if (!seal.ok) {
      if (!rejected) notes.add('已排除不符合术柱开场规则的方案。'+seal.errors[0]);
      rejected=true;
      continue;
    }
    if (!seal.known) known=false;
    plans.push(p);
  }
  return {plans,known,notes:[...notes]};
}

/**
 * Auto plan for an AI tool (witchalice_app/team_import.py: import_team): the team's data and settings as
 * 战斗模拟 has them (the account's levels), other players' plans for this team first (§63), then the
 * search, as the sheet runs it with its defaults; the best plan and how sure it clears.  `report`: told how far the
 * search is (0-1), as the sheet's bar; not that it is all of it, which the answer says (planSteps says 1 after its first
 * pass, and may still search on).
 */
export async function planForAgent(team, report = null) {
  const data = await api('sim.team', simRequest(team));
  if (!data?.quest) throw new Error(`no data for the quest (${JSON.stringify(data?.failed ?? data?.missing ?? [])})`);
  const settings = settingsOf(team, data).map((x) => x ?? {});
  const roll = rollOf({ team });
  const W = data.quest.waves.length;
  const told = paced(report);
  const { result, near, limits } = await runPlanner({ team, data, settings, planRoll: roll },
    { roll, spells: 0, from: 0, keepSteps: false, turns: W, critCards: true }, () => sameTeamShares(team, data), { progress: (x) => { if (x < 1) told(x); } }).promise;
  const screened=screenedPlans(team,data,result?.plans);
  const best=screened.plans[0] ?? null;
  let notes = [];
  try { notes = partyNotes({ team, data, settings }); } catch (error) { console.error('auto plan: party notes', error); }
  const head = best && screened.known ? headline(best) : null;
  return {
    waves: best?.waves ?? null,
    roll,
    clears: best && screened.known ? clearsReally(best) : false,
    rate: best && screened.known ? Math.round(realRate(best) * 1000) / 1000 : 0,
    verdict: head?.text ?? screened.notes[0] ?? null,
    kind: head?.kind ?? 'none',
    turns: best ? (best.turns ?? best.waves.length) : null,
    fromShare: best?.share ? { id: best.share.id, author: best.share.author ?? null } : null,
    check: result?.check?.verdict ?? null,
    near: near ? { share: near.share?.id ?? null, wave: near.wave, left: near.left } : null,
    // the ascensions the plan holds in (a share's, where the team set none): the team is saved with them
    limits: best?.share && limits ? limitList(team, limits) : [],
    missing: data.missing ?? [],
    notes: [...screened.notes,...notes.map((x) => [x.code, x.who, x.name, x.what].filter(Boolean).join(' '))],
  };
}

/** `limits` ({place: limit}) as [{place, name, limit, stage}] (stage: the 灵基 picture, 1-4). */
function limitList(team, limits) {
  return Object.entries(limits ?? {}).map(([p, limit]) => ({ place: Number(p), name: team.servants?.[Number(p) - 1] ?? null, limit,
    stage: STAGE_OF[limit] ?? null })).sort((a, b) => a.place - b.place);
}

/** A plan's headline: {kind: 'sure'|'crits'|'maybe'|'no', text}. */
export function headline(plan) {
  const n = plan.turns ?? plan.waves.length;
  // cards in every shuffle: as good, but not checked at the lowest roll, so said as a share
  // crits left to the stars: sure when they land, which is plan.crits of the time
  if (clearsSure(plan) && plan.crits != null && plan.crits < 1) return { kind: 'crits', text: t('battle.auto.sureIfCrits', { n, p: Math.round(plan.crits * 100) }) };
  if (clearsSure(plan)) return { kind: 'sure', text: plan.cards ? t('battle.auto.share', { n, p: 100 }) : t('battle.auto.sure', { n }) };
  if (plan.odds.all > 0) return { kind: 'maybe', text: t('battle.auto.share', { n, p: Math.round(plan.odds.all * 100) }) };
  const w = plan.odds.waves.findIndex((x) => x < 1);
  return { kind: 'no', text: t('battle.auto.short', { n: (w < 0 ? 0 : w) + 1 }) };
}

function whyText(x) {
  const by = x.by === 'mc' ? t('battle.auto.mc', { n: x.skill }) : t('battle.auto.skill', { name: x.by, n: x.skill });
  switch (x.kind) {
    case 'charge': return t('battle.auto.why.charge', { by, for: x.for, gauge: Math.round(x.gauge ?? 0), n: x.turn + 1 });
    case 'buff': return x.for ? t('battle.auto.why.buff', { by, for: x.for }) : t('battle.auto.why.buffAny', { by });
    case 'debuff': return x.for ? t('battle.auto.why.debuff', { by, for: x.for }) : t('battle.auto.why.debuffAny', { by });
    case 'spell': return t('battle.auto.why.spell', { for: x.for, gauge: Math.round(x.gauge ?? 0) });
    case 'swap': return t('battle.auto.why.swap', { out: x.out, in: x.in });
    case 'hand': return t('battle.auto.why.hand', { by, what: t('battle.auto.hand.' + x.what) });
    case 'target': return t(x.most === false ? 'battle.auto.why.targetFirst' : 'battle.auto.why.target', { n: x.enemy });
    default: return by;
  }
}

function PlanCard({ plan, index, open, onToggle, onApply, known }) {
  const head = known ? headline(plan) : {kind:'maybe',text:'术柱开场待核实'};
  const meta = [
    plan.share ? t('battle.auto.fromShare', { id: plan.share.id, name: plan.share.author ?? '?' })   // another player's plan for this team (§63)
      : plan.seed ? t('battle.auto.yours') : null,          // the team's own plan, finished (it was a candidate too)
    plan.spells ? t('battle.auto.spells', { n: plan.spells }) : t('battle.auto.noSpell'),
    t('battle.auto.skills', { n: plan.skills }),
    plan.margin > 0 && plan.cards === 0 ? t('battle.auto.margin', { p: Math.round(plan.margin * 100) }) : null,
  ].filter(Boolean);
  return html`
    <li class="ap-plan ${open ? 'is-open' : ''}">
      <div class="ap-plan-head">
        <button type="button" class="ap-plan-sum" aria-expanded=${String(open)} onClick=${onToggle}>
          <span class="ap-chev" aria-hidden="true">${open ? '▾' : '▸'}</span>
          <b class="k-pill ap-verdict is-${head.kind}">${head.text}</b>
          <span class="ap-meta">${meta.join(' · ')}</span>
        </button>
        <button type="button" class=${'k-btn' + (index === 0 ? ' primary' : '')} onClick=${onApply}>${t('battle.auto.apply')}</button>
      </div>
      ${open && html`<${PlanWaves} plan=${plan} />`}
    </li>`;
}

/** A finished plan Wave by Wave: who fires, the card rule, the share of shuffles when under all, each step's reason (组队 shows it too). */
export function PlanWaves({ plan }) {
  // a step's reason, with the "yours" mark on a pinned step (on its turn)
  const item = (wave, w, x) => html`<li class="is-${x.kind}">${whyText(x)}${
    (plan.pinned?.[w] ?? []).includes(JSON.stringify(wave.turns[x.k ?? 0]?.do?.[x.step])) ? html` <small class="ap-pin">${t('battle.auto.pinned')}</small>` : ''}</li>`;
  const firesText = (turn, names) => (npsOf(turn).length ? t('battle.auto.fires', { names: (names ?? []).join(t('battle.auto.and')) }) : t('battle.auto.cardsOnly'));
  // a written chain (critical cards) is said card by card; else the turn's card rule
  const link = (x) => (typeof x === 'number' ? t('battle.auto.chain.np') : String(x).endsWith(':crit') ? t('battle.auto.chain.crit') : t('battle.auto.chain.card'));
  const rule = (turn) => html`<span class="ap-rule">${turn.chain ? turn.chain.map(link).join(' → ')
    : t('teams.rule.' + (typeof turn.cards === 'string' ? turn.cards : 'np-first'))}</span>`;
  return html`
        <ol class="ap-waves">
          ${plan.waves.map((wave, w) => {
            if (w < (plan.from ?? 0)) {
              return html`<li class="ap-wave is-kept"><header><b>${t('teams.wave', { n: w + 1 })}</b><span>${t('battle.auto.kept')}</span></header></li>`;
            }
            const share = plan.odds.waves[w];
            const why = plan.why[w] ?? [];
            const pill = share != null && share < 1 && html`<span class="k-pill ap-verdict is-${share > 0 ? 'maybe' : 'no'}">${Math.round(share * 100)}%</span>`;
            if (wave.turns.length > 1) {
              // a Wave of several turns (A11): each turn, who fires, its reasons
              return html`
                <li class="ap-wave">
                  <header><b>${t('teams.wave', { n: w + 1 })}</b><span>${t('battle.auto.turnsIn', { n: wave.turns.length })}</span>${pill}</header>
                  ${wave.turns.map((turn, k) => {
                    const mine = why.filter((x) => (x.k ?? 0) === k);
                    return html`
                      <div class="ap-turn">
                        <header><b>${t('battle.auto.turn', { n: k + 1 })}</b><span>${firesText(turn, plan.npTurns?.[w]?.[k] ?? plan.nps[w])}</span>${rule(turn)}</header>
                        ${mine.length ? html`<ul>${mine.map((x) => item(wave, w, x))}</ul>` : null}
                      </div>`;
                  })}
                </li>`;
            }
            const turn = wave.turns[0];
            return html`
              <li class="ap-wave">
                <header>
                  <b>${t('teams.wave', { n: w + 1 })}</b>
                  <span>${firesText(turn, plan.nps[w])}</span>
                  ${rule(turn)}
                  ${pill}
                </header>
                ${why.length ? html`<ul>${why.map((x) => item(wave, w, x))}</ul>`
                  : html`<p class="muted">${t('battle.auto.noSteps')}</p>`}
              </li>`;
          })}
        </ol>`;
}

/** What the plans can't count on for this party: missing data, effects not simulated, chances. */
function PartyNotes({ sim, team }) {
  const notes = useMemo(() => {
    try {
      return partyNotes({ team, data: sim.data, settings: (sim.settings ?? []).map((x) => x ?? {}) });
    } catch (error) {
      console.error('auto plan: party notes', error);
      return [{ code: 'failed' }];
    }
  }, [sim.data, sim.settings, team]);
  if (!notes.length) return null;
  const text = (x) => {
    if (x.code === 'failed') return t('battle.auto.notesFailed');
    if (x.code === 'missing') {
      const name = x.kind === 'quest' ? questText(team.quest) : x.name ?? x.kind;
      return t('battle.auto.missing', { name });
    }
    if (x.code === 'noAppends') return `${x.who} · ${t('sim.note.noAppends')}`;
    if (x.code === 'stale') return t('sim.stale', { name: x.kind === 'quest' ? questText(team.quest) : x.name ?? x.kind });
    const what = x.what ?? t('battle.auto.part.' + x.from, { n: x.num ?? '' });
    const line = t('sim.note.' + x.code, { ...x, what });
    return `${x.who ?? t('battle.auto.mcName')} · ${line}`;
  };
  return html`
    <div class="ap-warn" role="note">
      <b>${t('battle.auto.notes')}</b>
      <ul>${notes.map((x) => html`<li class=${x.code === 'missing' || x.code === 'failed' ? 'is-bad' : ''}>${text(x)}</li>`)}</ul>
    </div>`;
}

function CheckNote({ check }) {
  if (!check || check.verdict === 'ok') return null;
  if (check.verdict === 'no') {
    const text = check.reason?.code === 'noAoe' ? t('battle.auto.noAoe', { n: check.reason.w + 1 }) : t('battle.auto.noCharge');
    return html`<p class="ap-note is-bad">${text}</p>`;
  }
  return html`<p class="ap-note">${check.verdict === 'refund' ? t('battle.auto.needRefund', { p: check.refund }) : t('battle.auto.needCards', { n: check.cards })}</p>`;
}

function AutoPlanSheet({ sim, team, onApply, onClose }) {
  const [prefs, setPrefs] = useState(readPrefs);
  const [open, setOpen] = useState(0);
  const W = sim.data.quest.waves.length;
  const written = team.plan?.waves ?? [];
  // planning can start at Wave k when every Wave before it has a turn written
  const canFrom = (k) => written.slice(0, k).length === k && written.slice(0, k).every((x) => (x?.turns ?? []).length > 0);
  const [from, setFrom] = useState(0);
  // 伤害随机数: the roll "sure" is judged at, the team's (⚙ battle settings) to start with
  const [roll, setRoll] = useState(() => rollOf({ team }));
  const { run, start, cancel } = usePlanner();
  const choose = (p) => { const next = { ...prefs, ...p }; setPrefs(next); savePrefs(next); };
  const go = () => {
    setOpen(0);
    const start0 = canFrom(from) ? from : 0;
    // other players' plans for this team only for a whole battle planned afresh (§63)
    const whole = start0 === 0 && !prefs.keepSteps;
    start({ team, data: sim.data, settings: (sim.settings ?? []).map((x) => x ?? {}), planRoll: roll },
      // no command spell, and the critical cards always counted
      { roll, spells: 0, from: start0, keepSteps: Boolean(prefs.keepSteps), turns: W + (prefs.more ?? 0), critCards: true },
      whole ? () => sameTeamShares(team, sim.data) : null);
  };
  const screened=useMemo(()=>screenedPlans(team,sim.data,run.result?.plans),[team,sim.data,run.result]);
  const plans = screened.plans.slice(0, SHOWN);
  const mainAction = run.state === 'running'
    ? html`<button type="button" class="k-btn ap-stop" onClick=${cancel}>${t('battle.auto.stop')}</button>`
    : html`<button type="button" class="k-btn primary" onClick=${go}>${run.state === 'idle' ? t('battle.auto.start') : t('battle.auto.again')}</button>`;
  return html`
    <${Modal} title=${t('battle.auto.title')} onClose=${onClose} width=${600} actions=${mainAction}>
      <div class="ap">
        <p class="muted ap-lead">${t('battle.auto.lead', { n: sim.data.quest.waves.length })}</p>
        <div class="ap-opts">
          <span>${t('battle.auto.more')}</span>
          <div class="k-seg" role="radiogroup" aria-label=${t('battle.auto.more')}>
            ${[0, 1, 2].map((n) => html`
              <button type="button" role="radio" aria-checked=${String((prefs.more ?? 0) === n)} class=${(prefs.more ?? 0) === n ? 'is-on' : ''}
                      disabled=${run.state === 'running'} onClick=${() => choose({ more: n })}>${n ? `+${n}` : '0'}</button>`)}
          </div>
          <small class="muted">${t('battle.auto.moreHint', { n: W })}</small>
        </div>
        ${W > 1 && html`
          <div class="ap-opts">
            <span>${t('battle.auto.from')}</span>
            <div class="k-seg" role="radiogroup" aria-label=${t('battle.auto.from')}>
              ${Array.from({ length: W }, (_, k) => html`
                <button type="button" role="radio" aria-checked=${String(from === k)} class=${from === k ? 'is-on' : ''}
                        disabled=${run.state === 'running' || !canFrom(k)} title=${canFrom(k) ? '' : t('battle.auto.fromNeeds', { n: k + 1 })}
                        onClick=${() => setFrom(k)}>${t('teams.wave', { n: k + 1 })}</button>`)}
            </div>
            <small class="muted">${from === 1 ? t('battle.auto.fromHintOne') : from > 1 ? t('battle.auto.fromHint', { n: from }) : ''}</small>
          </div>`}
        <div class="ap-opts">
          <span>${t('sim.roll')}</span>
          <div class="k-seg" role="radiogroup" aria-label=${t('sim.roll')}>
            ${ROLLS.map((v) => html`
              <button type="button" role="radio" aria-checked=${String(roll === v)} class=${roll === v ? 'is-on' : ''}
                      disabled=${run.state === 'running'} onClick=${() => setRoll(v)}>${v.toFixed(v === 1.099 ? 3 : 1)}</button>`)}
          </div>
          <small class="muted">${t('battle.auto.rollHint')}</small>
        </div>
        <label class="ap-opts">
          <span>${t('battle.auto.keepSteps')}</span>
          <span class="k-sw"><input type="checkbox" checked=${Boolean(prefs.keepSteps)} disabled=${run.state === 'running'}
            onChange=${(e) => choose({ keepSteps: e.currentTarget.checked })} /><i></i></span>
          <small class="muted">${t('battle.auto.keepHint')}</small>
        </label>
        <${PartyNotes} sim=${sim} team=${team} />
        ${run.state === 'running' && html`
          <div class="ap-run" role="status">
            <span>${t(run.stage === 'shares' ? 'battle.auto.shares' : 'battle.auto.running')}</span>
            <span class="k-track"><i style=${{ width: `${Math.round(run.progress * 100)}%` }}></i></span>
          </div>`}
        ${run.state === 'failed' && html`<p class="ap-note is-bad">${t('battle.auto.failed')} <small>${run.error}</small></p>`}
        ${run.state === 'done' && html`
          <${CheckNote} check=${run.result.check} />
          ${screened.notes.map((note)=>html`<p class="ap-note is-bad" role="alert">${note}</p>`)}
          ${plans.length
            ? html`<ol class="ap-plans">${plans.map((plan, i) => html`
                <${PlanCard} key=${i} plan=${plan} known=${screened.known} index=${i} open=${open === i} onToggle=${() => setOpen(open === i ? null : i)}
                  onApply=${() => onApply(plan, run.roll, plan.share ? run.limits : null)} />`)}</ol>
              ${run.limits && plans.some((p) => p.share) && html`<p class="ap-note">${t('battle.auto.shareAscension', {
                list: limitList(team, run.limits).map((x) => t('battle.auto.ascensionOf', { name: x.name, n: x.stage ?? x.limit })).join(t('battle.auto.ascensionSep')) })}</p>`}
              <p class="muted ap-foot">${t('battle.auto.limits')}</p>`
            : run.result.check.verdict !== 'no' && html`<p class="ap-note is-bad">${t('battle.auto.none')}</p>`}
          ${run.near && !plans.some(clearsReally) && html`<${NearShare} near=${run.near} />`}`}
      </div>
    </${Modal}>`;
}

// a setting as the note says it: a CE's name (none: 无), its limit break, skill levels joined, else the value
function settingText(what, v) {
  if (v == null || (Array.isArray(v) && !v.length)) return t('battle.auto.nearNone');
  if (what === 'ceMlb') return t(v ? 'battle.auto.nearMlb' : 'battle.auto.nearNotMlb');
  if (Array.isArray(v)) return v.map((x) => x ?? 0).join('/');
  return String(v);
}

/**
 * No plan passes, and another player's plan for this team holds on theirs (§63.16): the closest one, how far it
 * gets with this team's servants, and where their servants aren't this team's.
 */
export function NearShare({ near }) {
  const pct = Math.max(1, Math.round(near.left * 100));
  return html`
    <div class="ap-note ap-near">
      <p>${t('battle.auto.near', { id: near.share?.id ?? '?', name: near.share?.author ?? '?', w: near.wave, pct })}</p>
      ${near.diff.length
        ? html`<ul>${near.diff.map((d) => html`<li>${t('battle.auto.nearItem', { name: d.name, what: t(`battle.auto.near.${d.what}`),
            theirs: settingText(d.what, d.theirs), mine: settingText(d.what, d.mine) })}</li>`)}</ul>`
        : html`<p class="muted">${t('battle.auto.nearSame')}</p>`}
    </div>`;
}

/**
 * The Auto plan button for the battle card's top row, and its sheet.  `onApply(waves)` writes a
 * plan's waves into the draft.  Off (with the reason as its tip) until 战斗模拟 has the quest's data.
 */
export function AutoPlanButton({ sim, team, onApply }) {
  const [open, setOpen] = useState(false);
  const blocked = blockedBy(sim, team);
  return html`
    <button type="button" class="bt-tool ap-btn" disabled=${Boolean(blocked)} title=${blocked ? t(blocked) : t('battle.auto.hint')}
            onClick=${() => setOpen(true)}>
      <${Icon} name="spark" size=${15} /><span>${t('battle.auto.button')}</span>
    </button>
    ${open && !blocked && html`
      <${AutoPlanSheet} sim=${sim} team=${team} onClose=${() => setOpen(false)}
        onApply=${(plan, roll, limits) => {
          const check=screenedPlans(team,sim.data,[plan]);
          if (!check.plans.length) { toast(check.notes[0]); return; }
          setOpen(false);
          onApply(plan.waves, { roll, limits });
        }} />`}`;
}

/** After an Apply: a note on the top row with Undo, until it is used or dismissed. */
export function AutoPlanUndo({ onUndo, onDismiss }) {
  return html`
    <span class="ap-undo" role="status">
      ${t('battle.auto.applied')}
      <button type="button" class="k-btn plain small" onClick=${onUndo}><${Icon} name="undo" size=${13} />${t('battle.auto.undo')}</button>
      <button type="button" class="chip-btn" title=${t('common.dismiss')} aria-label=${t('common.dismiss')} onClick=${onDismiss}><${Icon} name="x" size=${12} /></button>
    </span>`;
}
