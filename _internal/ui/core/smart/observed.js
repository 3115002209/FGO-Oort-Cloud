// An observed support is a single configuration, even when another friend
// lends the same servant. Do not retain player names, IDs or screenshots.
export const scoreValue=(n,max)=>Number.isInteger(n) && n>=0 && n<=max ? n : null;
export const meetsBoards=(r,min)=> (!min.minClass || scoreValue(r.classScore,62)>=min.minClass) &&
  (!min.minGrand || (r.grand && scoreValue(r.grandScore,16)>=min.minGrand));
export const boardText=r=>'职阶 '+(r.classScore??'？')+'/62'+(r.grand?' · 冠位 '+(r.grandScore??'？')+'/16':'');
export const loanKey=r=>JSON.stringify([r.level,r.np,r.grand,r.ce?.id,r.ceMlb,r.bondType,r.bondCe?.ceMlb,
  r.attackBonus,r.bondFloor,r.classScore,r.grandScore]);
export const rowKey=r=>JSON.stringify([r.name,r.bondCe?.id,loanKey(r)]);

// A proof certifies one simulation, not every future edit to this team.
// Repeat count and apple preferences do not participate in combat.
export function reviewSupportEdit(original,draft) {
  if (!original?.supportProof) return;
  const keys=['server','quest','party','servants','ces','support','supportPlace',
    'master','plan','sim','supportProof'];
  if (keys.every(k=>JSON.stringify(original[k])===JSON.stringify(draft[k]))) return;
  delete draft.supportProof;
  draft.eraReviewRequired=true;
  const note='队伍或战斗条件已修改，原助战筛选和伤害结论失效。请重新模拟并检查助战要求。';
  const notes=Array.isArray(draft.eraSortieWarnings)?draft.eraSortieWarnings:[];
  draft.eraSortieWarnings=[...new Set([...notes,note])];
}

export function observation(r) {
  return {
    observed:true,owner:r.name, classScore:scoreValue(r.classScore,62),
    grandScore:r.grand ? scoreValue(r.grandScore,16) : null,attackBonus:r.attackBonus,
    pillarBondFloor:r.bondFloor, grandMlb:Boolean(r.grand && r.ce && r.ceMlb===true),
  };
}
export function observedOptions(opts,r) {
  const bond=r.grand && r.bondType && r.bondCe?.ceMlb===true;
  return {...opts, supports:[r.name], helperRank:null, autoSupportCe:false,
    supportCe:r.ce ? {...r.ce,ceMlb:r.ceMlb===true,ceLevel:1} : null,
    supportSettings:{...observation(r),relaxObserved:opts.relaxObserved===true,level:r.level,np:r.np,grand:r.grand,skills:[10,10,10],
      grandBond:bond?r.bondType:null,bondCes:bond?{[r.name]:r.bondCe}:{},
      ceMlbKnown:!r.ce || typeof r.ceMlb==='boolean',fou:0,bond:r.bondFloor??0,appends:[0,0,0,0,0]},
    limit:5};
}
export const executable=p=>Boolean(p.autoEligible && p.damagePass && !p.failed && !p.conditional &&
  !p.formNotes?.length && !p.team?.eraReviewRequired && !p.team?.eraSimulationFailed);
export const oneTurn=p=>executable(p) && p.turns===1 && p.reliable1T===true;
const rank=p=>oneTurn(p)?0:executable(p)?1:p.damagePass && !p.failed?(p.conditional?3:2):4;
const actions=p=>p.team?.plan?.waves?.reduce((n,w)=>n+w.turns.reduce((s,t)=>s+(t.do?.length??0),0),0)??0;
function compare(a,b) {
  // If both plans already clear at low roll, more overkill does not buy a
  // better rank. Prefer fewer bond-capped units and fewer actions.
  return rank(a)-rank(b) || (rank(a)===4 ? b.score-a.score : a.turns-b.turns) ||
    (a.bond15Count??0)-(b.bond15Count??0) || actions(a)-actions(b) ||
    (a.observed?.np??0)-(b.observed?.np??0) || (a.observed?.level??0)-(b.observed?.level??0) ||
    b.score-a.score;
}
export function combineObserved(results,elapsedMs) {
  const plans=results.flatMap(x=>x.plans).sort(compare), seen=new Set(), first=[], more=[];
  for (const p of plans) {
    const key=[rank(p),p.support].join('|');
    (seen.has(key)?more:first).push(p);
    seen.add(key);
  }
  const ordered=[...first,...more].sort((a,b)=>rank(a)-rank(b));
  const total=k=>results.reduce((n,x)=>n+(x.stats[k]??0),0);
  const unique=fn=>new Set(plans.filter(fn).map(p=>p.support)).size;
  const forms=new Map(results.flatMap(x=>x.battleForms??[]).map(f=>[f.name,f]));
  const passed=plans.some(p=>p.damagePass && !p.failed);
  const warnings=[...new Set(results.flatMap(x=>x.warnings))].filter(w=>!passed ||
    !/^(仅条件试算通过|当前条件下没有通过|有伤害估算达标的候选)/.test(w));
  return {plans:ordered.slice(0,30),battleForms:[...forms.values()],bench:[],warnings,
    stats:{observed:results.length,supports:results.length,elapsedMs:Math.round(elapsedMs),
      checked:total('checked'),candidates:total('candidates'),rejected:total('rejected'),
      borrowedDealers:unique(p=>p.loanRole==='dealer'),borrowedHelpers:unique(p=>p.loanRole==='helper'),
      blackGrailDealers:unique(p=>p.loanRole==='dealer' && p.observed?.ce?.id===9400480),
      oneTurn:unique(oneTurn)}};
}

// Share identical read-only catalogue and combat requests within one search.
// A manual refresh, account change or a different quest creates a new cache.
export function observedSearch(base, {call,signal,onProgress}, suggest) {
  const start=performance.now(), done=[], seen=new Set(), cache=new Map();
  const read=(name,body,o)=>{
    if (!['sim.pool','ces.library'].includes(name)) return call(name,body,o);
    const key=JSON.stringify([name,body]);
    if (!cache.has(key)) {
      if (cache.size>4) cache.delete(cache.keys().next().value);
      cache.set(key,Promise.resolve(call(name,body,o)).catch(e=>{cache.delete(key);throw e;}));
    }
    return cache.get(key);
  };
  return async rows=>{
    const pending=[];
    for (const row of rows) if (!seen.has(rowKey(row))) {
      seen.add(rowKey(row)); pending.push(row);
    }
    const offset=done.length, total=offset+pending.length;
    const partial=new Map();
    let next=0;
    async function work() {
      while (next<pending.length) {
        if (signal?.aborted) throw new DOMException('已取消','AbortError');
        const i=next++, r=pending[i], opts=observedOptions(base,r);
        if (pending.length>1) opts.seconds=Math.max(1,Math.min(base.seconds,2*base.seconds/pending.length));
        const result=await suggest(opts,{call:read,signal,onProgress:v=>{
          partial.set(i,v);
          const sum=k=>[...partial.values()].reduce((n,p)=>n+(p[k]??0),0);
          onProgress?.({...v,stage:'实测助战 '+(offset+i+1)+'/'+total+' · '+r.name+' · '+v.stage,
            progress:(offset+sum('progress'))/total,checked:sum('checked')});
        }});
        if (signal?.aborted) throw new DOMException('已取消','AbortError');
        // A template without the observed support does not verify this row.
        done.push({...result,plans:result.plans.filter(p=>p.support===r.name).map(p=>({...p,observed:r}))});
      }
    }
    await Promise.all([work(),work()]);
    return combineObserved(done,performance.now()-start);
  };
}
