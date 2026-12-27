// UI boundary. Only read-only catalogue, simulation and validation calls.
// Saving a team, changing a party and launching a sortie are separate actions.
import { prepareJob } from './prepare.js';
import { ownGrandGear } from './grand-gear.js';

function check(signal) {
  if (signal?.aborted) throw new DOMException('计算已取消', 'AbortError');
}

function combatData(raw) {
  const out = {};
  for (const key of ['quest', 'rules', 'servants', 'ces', 'mcs', 'boards', 'codes', 'forms']) out[key] = raw?.[key];
  if (raw?.account) {
    out.account = {};
    for (const key of ['boards', 'done', 'bond', 'allClass', 'allGrand', 'missing']) out.account[key] = raw.account[key];
  }
  // Keep URLs, local paths and detailed fetch errors out of result messages.
  out.stale = raw?.stale === true || Boolean(raw?.stale?.length);
  out.failed = raw?.failed === true || Boolean(raw?.failed?.length);
  return out;
}

function calculate(job, data, signal, onProgress) {
  check(signal);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: 'era-smart' });
    const finish = (result, error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.terminate();
      if (error) reject(error);
      else resolve(result);
    };
    const abort = () => finish(null, new DOMException('计算已取消', 'AbortError'));
    // A planner may need a little time to finish the low-roll replay it has
    // already started. Stop the worker even in case of malformed game data.
    const timer = setTimeout(() => finish(null, new Error('模拟超时，请缩小候选范围后重试。')), job.seconds * 1000 + 10000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onerror = () => finish(null, new Error('本地模拟器加载失败，请检查程序文件。'));
    worker.onmessageerror = () => finish(null, new Error('无法读取模拟结果。'));
    worker.onmessage = ({ data: msg }) => {
      if (msg.progress) onProgress?.(msg.progress);
      else if (msg.error) finish(null, new Error(msg.error));
      else finish(msg.result);
    };
    try { worker.postMessage({ job, data }); }
    catch { finish(null, new Error('战斗资料无法传给本地模拟器。')); }
  });
}

export async function suggestTeams(opts, { call, signal, onProgress } = {}) {
  check(signal);
  const server = opts.server ?? 'CH';
  const request = (name, data, timeout = 12000) => call(name, data, { signal, timeout });
  const start = performance.now();
  onProgress?.({ stage: '读取持有栏', progress: 0.01, checked: 0, found: 0 });
  const table = opts.table ?? await request('resources.table', { server });
  check(signal);
  let ceLibrary = opts.ceLibrary;
  if (opts.autoBondGear !== false && server === 'CH' && !ceLibrary && opts.profile?.battleCes?.length) {
    try { ceLibrary = await request('ces.library', { server }); }
    catch (e) { if (e?.name === 'AbortError') throw e; } // The planner reports missing evidence separately.
    check(signal);
  }
  let grandGear=[];
  if (opts.autoBondGear!==false && ceLibrary) {
    try { grandGear=await ownGrandGear(opts.profile,request,server,table); }
    catch (e) { if (e?.name==='AbortError') throw e; }
    check(signal);
  }
  const job = prepareJob({...opts,ceLibrary,grandGear}, table);
  if (!job.stats.owned && !Object.keys(job.bond15Roster ?? {}).length) {
    const result = { plans: [], stats: { ...job.stats, elapsedMs: Math.round(performance.now() - start), checked: 0,
      candidates: 0, rejected: 0 }, warnings: [...job.warnings, '没有符合条件的自有从者。'] };
    onProgress?.({ stage: '完成', progress: 1, checked: 0, found: 0 });
    return result;
  }
  onProgress?.({ stage: '加载关卡与技能', progress: 0.03, checked: 0, found: 0 });
  let raw = await request('sim.pool', job.params, 90000);
  check(signal);
  // Optional reward CEs must not make an otherwise complete combat pool
  // stale. Re-read the exact original pool and keep all of its own flags.
  const optional=new Set(job.bondGear?.optional);
  if (optional.size && [raw?.failed,raw?.stale].some(v=>v===true || v?.length)) {
    job.params={...job.params,ces:job.params.ces.filter(n=>!optional.has(n)),
      ceIds:Object.fromEntries(Object.entries(job.params.ceIds).filter(([n])=>!optional.has(n)))};
    job.bondGear.reason='补装候选的战斗资料未能完整核实，保留原礼装';
    raw=await request('sim.pool',job.params,90000);
  }
  check(signal);
  const result = await calculate(job, combatData(raw), signal, onProgress);
  const plans = [];
  for (const plan of result.plans) {
    check(signal);
    try {
      // Validate exactly the support requirements that the launcher will
      // receive. A UI filter cannot substitute for a missing simulation.
      if (server==='CH' && plan.autoEligible && plan.support &&
          (plan.turns<=3 || opts.minClass || opts.minGrand)) {
        const proof=plan.supportProof;
        if (!proof || proof.turns!==plan.turns) continue;
        plan.team.supportProof={...proof,
          classScore:Math.max(opts.minClass ?? 0,proof.classScore),
          grandScore:Math.max(opts.minGrand ?? 0,proof.grandScore)};
        plan.supportProof={...plan.team.supportProof};
      }
      const valid = await request('era.plan.check', { data: plan.team,allowWarnings:true });
      if (valid?.warnings?.length) {
        // Progress and review state are checked afresh on each launch. A
        // saved warning here would outlive a new import or completed review.
        plan.checkWarnings=valid.warnings;
        plan.team.eraReviewRequired=true;
        plan.autoEligible=false;
      }
      if (valid?.valid && valid.server === server) plans.push(plan);
    } catch (e) {
      if (e?.name === 'AbortError' || e?.status !== 400) throw e;
    }
  }
  check(signal);
  const rejected = result.plans.length - plans.length;
  if (rejected) result.warnings.push(`${rejected} 个候选未通过本机队伍格式校验，已移除。`);
  result.stats.rejected += rejected;
  result.stats.elapsedMs = Math.round(performance.now() - start);
  onProgress?.({ stage: '完成', progress: 1, checked: result.stats.checked, found: plans.filter((p) => p.verified).length });
  return { ...result, plans };
}
