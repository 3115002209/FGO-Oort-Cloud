// Run with node tests/Test-SmartLoanRank.cjs. No real accounts or game access.
const assert = require('node:assert/strict');
const { fixture } = require('./Smart.cjs');

function scenario(hp = 30000) {
  const {opts,raw,names}=fixture(hp);
  const dealer=names[5];
  Object.assign(opts,{supports:[dealer],supportRole:'dealer',autoDealerRank:true,autoSupportCe:true,
    supportSettings:{level:120,np:5},seconds:2,limit:2});
  for (const name of names.slice(0,5)) {
    raw.servants[name].skills=[];
    raw.servants[name].nps=[];
  }
  const row=raw.servants[dealer];
  row.atkGrowth=Array.from({length:120},(_,i)=>(i+1)*100);
  row.nps[0].functions[0].svals=[5000,6000,7000,7500,8000].map(Value=>({Value,Rate:1000}));
  raw.ces['黑之圣杯']={id:9400480,atkGrowth:[1000],skills:[]};
  return {opts,raw,dealer};
}

async function main(){
  const {prepareJob}=await import('../_internal/ui/core/smart/prepare.js');
  const {solve}=await import('../_internal/ui/core/smart/solver.js');
  const {opts,raw,dealer}=scenario();
  const job=prepareJob(opts);
  assert(job.autoDealerRank);
  const helper={...opts,supportRole:'auto',helperRank:{level:90,np:1}};
  assert.deepEqual(prepareJob(helper).helperRank,helper.helperRank);
  assert.equal(prepareJob({...helper,autoDealerRank:false}).helperRank,null);
  assert(prepareJob({...opts,autoDealerRank:undefined,supports:undefined,supportSettings:{}}).autoDealerRank);
  for(const patch of [
    {autoDealerRank:false}, {autoDealerRank:undefined},
    {autoDealerRank:undefined,supports:undefined}, {supportRole:'helper'},
    {supportCe:{name:'黑之圣杯',id:9400480}},
    {supportSettings:{observed:true,owner:dealer}}, {supportSettings:{panelAtk:18200}},
    {supportSettings:{grand:true,grandBond:'np50'}}, {supportSettings:{ceMlbKnown:false}},
  ]) assert.equal(prepareJob({...opts,...patch}).autoDealerRank,false);

  const unit=p=>p.team.sim.units[p.team.supportPlace-1];
  const result=solve(job,raw);
  const top=result.plans[0];
  assert(top.reliable1T && top.autoEligible && top.borrowedDealer && top.verified);
  assert(top.deals>=60 && top.rate===1 && top.turns===1 && top.npDamage===33534);
  assert.equal(top.team.support.servant,dealer);
  assert(top.team.support.checkLevel && top.team.support.checkNp && top.team.support.checkSkills);
  assert.deepEqual([unit(top).level,unit(top).np],[90,2]);
  assert.deepEqual(top.loanFit,{level:90,np:2,previousLevel:120,previousNp:5,removedCe:true});
  assert(!top.team.support.ce && !top.team.sim.ceIds?.['黑之圣杯']);
  assert(!top.team.eraReviewRequired && !top.team.loanFit);
  assert.deepEqual([job.supportSettings.level,job.supportSettings.np],[120,5]);
  const passed=result.plans.filter(p=>p.reliable1T);
  assert.equal(new Set(passed.map(p=>JSON.stringify(p.team))).size,passed.length);
  const saved=prepareJob({...opts,templates:[top.team]});
  const prior=solve(saved,raw).plans.find(p=>p.source==='本地队伍');
  assert(prior?.reliable1T);
  assert.deepEqual([unit(prior).level,unit(prior).np],[90,2]);
  const override=prepareJob({...opts,autoDealerRank:false,templates:[top.team]});
  assert(!override.templates[0].savedRank);

  const grand=scenario();
  grand.raw.quest.grandBoard=true;
  grand.raw.account={boards:{},bond:{},done:{}};
  grand.opts.supportSettings.grand=true;
  const crowned=solve(prepareJob(grand.opts),grand.raw).plans[0];
  assert(crowned.reliable1T && crowned.team.support.grand && !crowned.team.support.grand.normal);
  assert.deepEqual([unit(crowned).level,unit(crowned).np],[100,1]);

  // An attacker at Lv.120 NP5 without the assumed CE reaches 59,616.
  // The saved command must keep that CE and cannot claim automatic approval.
  const hard=scenario(60500);
  const required=solve(prepareJob(hard.opts),hard.raw).plans[0];
  assert(required.reliable1T && !required.autoEligible && required.assumedSupportCe && required.team.eraReviewRequired);
  assert.equal(required.team.support.ce,'黑之圣杯');
  assert.deepEqual([unit(required).level,unit(required).np],[120,4]);
  assert.equal(required.loanFit.removedCe,false);
  assert.equal(required.npDamage,60547);

  const manual=solve(prepareJob({...opts,autoDealerRank:false,autoSupportCe:false,
    supportSettings:{level:110,np:3}}),raw).plans[0];
  assert(manual.reliable1T && !manual.loanFit);
  assert.deepEqual([unit(manual).level,unit(manual).np],[110,3]);
  console.log('OK. Exact 1T replay, Grand minimum, CE removed or retained, manual and measured support guards.');
}

main().catch(error=>{console.error(error);process.exitCode=1;});
