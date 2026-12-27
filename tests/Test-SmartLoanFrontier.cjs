// Offline end-to-end check of independent minimum levels/NP ranks.
// All combat data, formations, account and validation responses are synthetic.
const assert=require('node:assert/strict');
const { Worker }=require('node:worker_threads');
const { fixture }=require('./Smart.cjs');

function scenario({grand=true,count=1,limit=5}={}) {
  const {opts,raw,names}=fixture(grand ? 50000 : 41400);
  Object.assign(opts,{supportRole:'dealer',supports:names.slice(5,5+count),
    supportSettings:{grand,level:120,np:5},autoDealerRank:true,autoSupportCe:false,
    autoBondGear:false,seconds:5,limit,table:{}});
  raw.quest.grandBoard=grand;
  raw.account={boards:{},bond:{},done:{}};
  for (const n of names.slice(0,5)) {
    raw.servants[n].skills=[];
    raw.servants[n].nps=[];
  }
  for (const n of names.slice(5)) {
    const row=raw.servants[n];
    row.atkGrowth=Array.from({length:120},(_,i)=>grand ?
      Math.min(10000,(i+1)*100)+(i===119?1000:0) : (i+1)*100);
    row.nps[0].functions[0].svals=(grand ? [4000,5000,6000,7000,7500] :
      [5200,5800,6300,6800,7500]).map(Value=>({Value,Rate:1000}));
  }
  return {opts,raw};
}

const pair=team=>{
  const u=team.sim.units[team.supportPlace-1];
  return [u.level,u.np];
};
const ranks=plans=>plans.map(p=>pair(p.team));
function verified(p) {
  assert(p.autoEligible && p.reliable1T && p.verified && p.damagePass && !p.conditional && !p.failed);
  assert(p.supportProof.verified && p.supportProof.turns===1 && p.rate===1 && p.deals===60);
  assert.deepEqual(pair(p.team),[p.loanFit.level,p.loanFit.np]);
}

async function main() {
  const { solve }=await import('../_internal/ui/core/smart/solver.js');
  const { prepareJob }=await import('../_internal/ui/core/smart/prepare.js');
  const { suggestTeams }=await import('../_internal/ui/core/smart/index.js');
  const { rotationPlans }=await import('../_internal/ui/core/smart/rotation.js');
  global.Worker=class {
    constructor(url) {
      // Isolate the synthetic row's final search from host contention.
      // This worker runs one job. The direct solve below separately forces
      // expiration at this same stage and verifies the untouched fallback.
      const source=`import {parentPort} from 'node:worker_threads';
        globalThis.self={postMessage:m=>{
          if (m.progress?.stage==='复核实读助战的 1T 门槛') {
            let clock=performance.now();
            Object.defineProperty(performance,'now',{configurable:true,value:()=>clock+=0.1});
          }
          parentPort.postMessage(m);
        }};
        await import(${JSON.stringify(url.href)});
        parentPort.on('message',data=>self.onmessage({data}));`;
      this.worker=new Worker(new URL('data:text/javascript,'+encodeURIComponent(source)));
      this.worker.on('message',data=>this.onmessage({data}));
      this.worker.on('error',err=>this.onerror(err));
    }
    postMessage(data) { this.worker.postMessage(data); }
    terminate() { this.worker.terminate(); }
  };
  const {opts,raw}=scenario();
  const submitted=[];
  const propose=options=>suggestTeams({...options,minClass:23,minGrand:7},{call:async(method,body)=>{
    if (method==='sim.pool') return raw;
    assert.equal(method,'era.plan.check');
    submitted.push(structuredClone(body.data));
    return {valid:true,server:'CH'};
  }});
  const result=await propose(opts);
  const visible=result.plans.slice(0,5);
  assert.deepEqual(submitted.slice(0,2).map(pair),[[100,5],[120,4]]);
  const rotation=rotationPlans(visible);
  assert.deepEqual(rotation,visible.slice(0,2));
  for (const [i,p] of rotation.entries()) {
    verified(p);
    assert.deepEqual(p.team.supportProof,p.supportProof);
    assert.deepEqual(p.supportProof,{version:1,verified:true,turns:1,classScore:23,grandScore:7,attackBonus:0});
    assert.deepEqual(submitted[i].supportProof,p.supportProof);
    assert.deepEqual(p.team.plan,submitted[0].plan);
    assert.deepEqual(p.team.servants,submitted[0].servants);
    assert.deepEqual(p.team.support,submitted[0].support);
  }
  assert.deepEqual(rotation.map(p=>p.npDamage),[51232,52164]);
  // A real row goes through observedOptions and bypasses the static dealer
  // fitter. Trade its CE for NP/level without combining successful minima.
  const { observedOptions, combineObserved }=await import('../_internal/ui/core/smart/observed.js');
  const name=opts.supports[0], ce={name:'演习礼装',id:9400999};
  const row={name,level:120,np:5,grand:true,classScore:55,grandScore:13,ce,ceMlb:true};
  const table={servants:Object.fromEntries(Object.entries(raw.servants).map(([n,s])=>[n,[s.id]]))};
  raw.ces[ce.name]={id:ce.id,atkGrowth:[1000],skills:[]};
  const before=structuredClone(row);
  const compare=async relaxObserved=>{
    const result=await propose(observedOptions({...opts,table,relaxObserved},row));
    assert(result.plans.length<=5);
    return rotationPlans(combineObserved([result],0).plans.slice(0,5));
  };
  const offers=await compare(true);
  assert.deepEqual(offers.map(p=>[...pair(p.team),p.team.support.grand.normal??null]),[
    [100,5,null],[100,4,ce.name],[120,4,null]]);
  for (const p of offers) {
    assert(p.autoEligible && p.borrowedDealer && p.reliable1T && p.verified && p.rate===1);
    assert(p.deals>=60 && p.npDamage>=50000 && p.observedNpDamage>=p.npDamage);
    assert.deepEqual(p.supportProof,{version:1,verified:true,turns:1,classScore:23,grandScore:7,attackBonus:0});
    assert.deepEqual(p.team.supportProof,p.supportProof);
    assert.deepEqual(p.team.plan,offers[0].team.plan);
    assert.deepEqual(p.team.servants,offers[0].team.servants);
    assert(submitted.some(t=>JSON.stringify(t)===JSON.stringify(p.team)));
    if (p.team.support.grand.normal)
      assert.equal(p.team.sim.units[p.team.supportPlace-1].ceMlb,false);
  }
  const locked=await compare(false);
  assert.deepEqual(ranks(locked),[[120,5]]);
  assert.equal(locked[0].team.support.grand.normal,ce.name);
  assert.equal(locked[0].supportProof.grandMlb,true);
  assert.deepEqual(row,before);
  // An expired budget may only return the already validated original row.
  let observedClock=0;
  try {
    const job=prepareJob(observedOptions({...opts,table,relaxObserved:true},row),table);
    const timed=solve(job,raw,({stage})=>{
      if (stage==='复核实读助战的 1T 门槛')
        Object.defineProperty(performance,'now',{configurable:true,value:()=>observedClock+=5000});
    });
    assert(observedClock>0 && timed.plans.length);
    for (const p of timed.plans) {
      assert.deepEqual(pair(p.team),[120,5]);
      assert(p.supportProof?.grandMlb && p.team.support.grand.normal===ce.name);
      assert(p.reliable1T && p.autoEligible && !p.observedNpDamage);
    }
  } finally { delete performance.now; }
  delete raw.ces[ce.name];
  // UI automatic discovery asks for 15 but only shows five at first.
  const expanded=await propose({...opts,limit:15,supports:Object.keys(raw.servants).slice(5)});
  const firstPage=rotationPlans(expanded.plans.slice(0,5));
  assert.deepEqual(ranks(firstPage),[[100,5],[100,5],[120,4],[120,4]]);
  assert.equal(new Set(firstPage.map(p=>p.support)).size,2);
  // Lv.100 NP4 and Lv.110 NP4 both miss. No mix of the successful runs.
  for (const level of [100,110]) {
    const manual=prepareJob({...opts,autoDealerRank:false,seconds:1,limit:2,
      supportSettings:{grand:true,level,np:4}});
    assert(solve(manual,raw).plans.every(p=>!p.reliable1T && !p.loanFit));
  }
  for (const limit of [1,2,4]) {
    const multi=scenario({count:2,limit});
    const {plans}=solve(prepareJob(multi.opts),multi.raw);
    assert.equal(plans.length,limit);
    assert.equal(new Set(plans.slice(0,2).map(p=>p.support)).size,Math.min(2,limit));
    if (limit===4) {
      assert.deepEqual(ranks(plans),[[100,5],[100,5],[120,4],[120,4]]);
      assert.deepEqual(plans.map(p=>p.support),[...multi.opts.supports,...multi.opts.supports]);
    }
  }
  // A fully sufficient lower bound already covers every higher pair.
  const easy=scenario({limit:2});
  easy.raw.quest.waves[0].enemies[0].hp=10000;
  const first=solve(prepareJob(easy.opts),easy.raw).plans;
  assert(first.length && first.every(p=>pair(p.team).join('/')==='100/1'));

  // Simulate expiration at the start of the replay budget. The original
  // validated build survives, with no half-finished rank change or proof.
  let clock=0;
  try {
    const timeout=solve(prepareJob(opts),raw,({stage})=>{
      if (stage==='复核较低助战练度下的宝具 1T')
        Object.defineProperty(performance,'now',{configurable:true,value:()=>clock+=5000});
    });
    assert(clock>0 && timeout.plans.length);
    for (const p of timeout.plans) {
      assert(!p.loanFit && p.reliable1T && p.supportProof?.verified);
      assert.deepEqual(pair(p.team),[120,5]);
    }
  } finally { delete performance.now; }

  const regular=scenario({grand:false,limit:4});
  const {plans}=solve(prepareJob(regular.opts),regular.raw);
  assert.deepEqual(ranks(plans),[[90,5],[100,4],[110,3],[120,2]]);
  for (const p of plans) {
    verified(p);
    assert.deepEqual(p.team.plan,plans[0].team.plan);
    assert.deepEqual(p.team.servants,plans[0].team.servants);
  }
  console.log('OK independent 60-deal replays, retained board proof, core priority and non-dominated alternatives.');
}

main().catch(error=>{console.error(error);process.exitCode=1;});
