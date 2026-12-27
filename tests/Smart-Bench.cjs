// Offline. No app, account, device, network, login file or user template.
const {fixture} = require('./Smart.cjs');
const assert = require('node:assert/strict');

async function main() {
  const {prepareJob} = await import('../_internal/ui/core/smart/prepare.js');
  const {solve} = await import('../_internal/ui/core/smart/solver.js');
  const {raw,opts,names} = fixture();
  const input = {server:'CH',quest:opts.quest,supportPlace:1,support:{servant:names[5]},
    servants:[names[5],...names.slice(0,5)],plan:{waves:[{turns:[{do:[{skill:[1,1]}],np:[1]}]}]}};
  const party = solve(prepareJob({...opts,templates:[input]}),raw).plans.find(p=>p.source==='本地队伍').team;
  const ce = {name:'原位礼装',id:9400340,n:1,mlb:1,lv:100,rarity:5};
  party.ces[5] = ce.name;
  Object.assign(party.sim.units[5],{ceLevel:100,ceMlb:true});
  party.sim.ceIds = {[ce.name]:ce.id};
  opts.protectBond=true;
  opts.templates = [party];
  opts.seconds = 1;
  opts.profile.account = {costMax:116};
  opts.profile.battleServants[4].bond = 15;
  opts.profile.battleServants.push({...opts.profile.battleServants[0],id:107,name:names[6]});
  opts.profile.battleCes = [ce];
  const charge = (Value)=>[{functions:[{type:'gainNp',target:'self',svals:[{Rate:1000,Value}]}]}];
  raw.ces[ce.name] = {id:ce.id,atkGrowth:[0],hpGrowth:[0],skills:charge(8000),mlb:charge(10000)};
  raw.quest.event = 0;
  for(const s of Object.values(raw.servants)) s.extras=[];
  const old = JSON.stringify(opts);
  const job = prepareJob(opts);
  assert.equal(job.templates.length,0);
  assert.equal(job.bench.length,1);
  assert(!JSON.stringify(job).includes(names[4]));
  const result = solve(job,raw);
  assert.equal(result.bench.length,1);
  const review=result.bench[0];
  assert(review.eraReviewRequired && !review.autoEligible && !review.team && !review.plan);
  assert.equal(review.upper,92);
  assert.deepEqual(review.replacements,[{place:6,name:names[6],level:90,bond:8,reason:'羁绊保护',
    equipment:'原位礼装 Lv.100 满破'}]);
  assert(result.plans.every(p=>p.source!=='本地队伍' && !p.team.servants.includes(names[4])));
  assert.equal(JSON.stringify(opts),old);
  const mutations = [
    [o=>{o.profile.battleServants[1].bond=15;},/前排/],
    [o=>{o.templates[0].plan.waves[0].turns[0].do.push({master:3,swap:[1,3]});},/换人/],
    [o=>{o.templates[0].plan.waves[0].turns[0].exits=[1];},/退场/],
    [o=>{o.templates[0].plan.waves[0].turns[0].branches=[{}];},/分支/],
    [o=>{o.templates[0].plan.waves[0].turns.push({});},/多回合/],
    [o=>{o.templates[0].run.swap={};},/附加/],
    [o=>{o.templates[0].support.grand={};},/冠位/],
    [o=>{o.templates[0].sim.units[2].level=20;},/练度/],
    [o=>{o.profile.battleCes=[];},/同款/],
    [o=>{o.profile.battleCes[0].n=2;},/份数/],
    [o=>{o.profile.battleCes[0].lv=99;},/等级/],
    [o=>{o.profile.battleCes[0].mlb=0;},/满破/],
    [o=>{o.profile.battleCes[0].id++;},/身份/],
    [o=>{o.profile.battleRevision='x';},/批次/],
    [o=>{delete o.profile.account.costMax;},/COST/],
    [o=>{o.templates[0].name='枪柱α·双斯卡蒂·助战剑美杜莎';},/跳过/],
    [o=>{o.templates[0].eraReviewRequired=true;},/跳过/],
  ];
  for(const [mutate,reason] of mutations) {
    const copy=structuredClone(opts); mutate(copy);
    const checked=prepareJob(copy);
    assert(!checked.templates.length && !checked.bench.length);
    assert.match(checked.warnings.join(' '),reason);
  }
  for (const [change,reason] of [
    [(o,d)=>{d.quest.event=7;},/活动/],
    [(o,d)=>{d.quest.waves[0].enemies[0].hp=500000;},/低乱数/],
    [(o,d)=>{d.ces[ce.name].mlb[0].functions[0].type='eventDropUp';},/礼装效果/],
    [(o,d)=>{d.ces[ce.name].mlb=[];},/礼装效果/],
    [(o,d)=>{d.servants[names[6]].extras=[{when:{event:7}}];},/活动/],
    [(o,d)=>{o.profile.battleServants[5].bond=15;},/候选/],
    [(o,d)=>{o.profile.battleServants[5].storage=true;},/候选/],
    [(o,d)=>{o.profile.account.costMax=91;},/COST/],
    [(o,d)=>{o.costMax=91;},/COST/],
  ]) {
    const o=structuredClone(opts),d=structuredClone(raw); change(o,d);
    const got=solve(prepareJob(o),d);
    assert(!got.bench.length);
    assert.match(got.warnings.join(' '),reason);
  }
  console.log('OK reserve review only: exact NP replay, unchanged original team, protected slots, CE identity, limit break, effects and COST.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
