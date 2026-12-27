// No account or game connections. Native parser and decisions run under the
// offline fixture in Smart-Native. The CH catalogue and quest are bundled.
const assert=require('node:assert/strict');
const {local}=require('./Smart-Native.cjs');
const {fixture}=require('./Smart.cjs');
const catalog=require('../assets/atlas/support/CN/ces.json');

async function main() {
  const {solve}=await import('../_internal/ui/core/smart/solver.js');
  const {prepareJob}=await import('../_internal/ui/core/smart/prepare.js');
  const {commandTrace}=await import('../_internal/ui/core/smart/relay.js');
  const {simCeAt,grandSettings}=await import('../_internal/ui/core/team.js');
  const {runAt}=await import('../_internal/ui/core/sim.js');
  const {opts}=fixture();
  const table=local('resources.table',{server:'CH'});
  const byId=id=>Object.keys(table.servants).find(k=>Number(table.servants[k][0])===id);
  const code='决战用迦勒底制服';
  const gold=byId(700600), arts=byId(704700);
  const owned=[604200,500800,2800100,504500,500300];
  opts.profile.battleServants=owned.map(id=>({...opts.profile.battleServants[0],name:byId(id),id}));
  Object.assign(opts,{quest:{id:4000818,war:407,phase:1},pillarCut:3,
    mcs:['魔术礼装·迦勒底战斗服',code],masterLevels:{[code]:10},
    supportSettings:{level:120,np:5,grand:true,bond:10,fou:2000,appends:[0,10,0,0,0]},
    supportCe:{name:'黑之圣杯',id:9400480,ceMlb:true,ceLevel:100},supports:[gold,arts],seconds:7,limit:3});
  const base=prepareJob(opts,table);
  const [id,ce]=catalog.find(row=>row[3]==='bond' && row[4]===700600);
  const connect=prepareJob({...opts,supports:[gold],seconds:3,supportSettings:{...opts.supportSettings,
    grandBond:'np50',bondCes:{[gold]:{owner:700600,id,ce,ceMlb:true}}}},table);
  const data=local('sim.pool',{...base.params,servants:[...base.params.servants,'尼莫'],
    ces:[...base.params.ces,ce],ceIds:{...base.params.ceIds,[ce]:id}});
  const boss=data.quest.waves[0].enemies[0];
  // No delayed finisher is available. Three owned buffers can still
  // swap for a borrowed attacker's single-NP opening.
  const {repeatParties}=await import('../_internal/ui/core/smart/raid.js');
  const loan={name:arts,own:false};
  const allies=[504500,500300,500800].map(id=>({name:byId(id),own:true}));
  const group=[loan,...allies];
  const skills=new Map(group.map(m=>[m,[{charge:[{to:'all',np:30}],
    buffs:[{kind:'atk',to:'all',value:20,turns:3}]}]]));
  const open=pool=>repeatParties(base,data,pool,[{m:loan,colour:'arts',battery:30,strength:5}],skills);
  const swaps=open(group);
  assert(swaps.length && swaps.every(p=>p.chainOnly && p.active[0]===loan &&
    p.active.length===4 && new Set(p.active).size===4));
  assert.deepEqual(open(group.slice(0,3)),[]);
  assert.equal(boss.hp,5395143);
  assert.equal(boss.className,'caster');
  function replay(team) {
    const settings=team.sim.units.map((s,i)=>({...s,...grandSettings(team,i),ce:simCeAt(team,i)}));
    return runAt({team,settings,dealt:true,data:{...data,mc:data.mcs[team.master.equip],
      account:{boards:{},done:{},bond:{}}}},'low');
  }
  function verify(answers,name,damage) {
    const p=answers.plans.find(v=>v.support===name && v.source==='同核双宝具');
    assert(p,JSON.stringify([answers.stats,answers.plans.map(v=>[v.source,v.support,v.npDamage])]));
    const {team}=p;
    assert(p.damagePass && p.rate===1 && p.deals>=60 && p.fullDeal && !p.failed);
    assert(!p.autoEligible && !p.reliable1T && team.eraReviewRequired && !team.eraSimulationFailed);
    assert(p.warnings.some(w=>w.includes('敌方行动')));
    assert.equal(team.supportPlace,1);
    assert.equal(team.master.equip,code);
    assert.equal(team.sim.pillarN,3);
    assert.deepEqual(team.sim.units[0].board,{squares:[],grand:[],stats:[]});
    assert.deepEqual(team.run,{times:1,apples:[]});
    const [t1,t2]=team.plan.waves[0].turns;
    assert.deepEqual([t1.np,t2.np],[[1],[1]]);
    assert(!t1.do.some(step=>step.swap));
    assert.deepEqual(t2.do.find(step=>step.swap),{master:3,swap:[3,1]});
    assert.equal(team.servants[3],byId(2800100));
    assert.deepEqual(t2.do.slice(-4),[{skill:[3,1]},{skill:[3,2],target:1},{skill:[3,3],target:1},{master:1}]);
    const r=replay(team), w=r.waves[0];
    assert(w.cleared && w.turns.length===2);
    assert.deepEqual(commandTrace(team.plan.waves,r.waves).errors,[]);
    assert.equal(p.npDamage,w.turns.reduce((n,t)=>n+t.chain[0].targets[0].damage,0));
    assert.equal(p.npDamage,damage);
    assert(p.npDamage>boss.hp && p.commandTrace[0].every(t=>t.ready[0]>=100));
    const native=local('era.plan.check',{data:team},p.commandTrace);
    assert(native.valid && native.actions>=16);
    assert.deepEqual(native.sizes,[2]);
    console.log(name+' 2T',p.npDamage,'NP damage',native.actions,'native actions',p.deals,'deals, manual review');
    return p;
  }
  const answers=solve(base,data);
  const buster=verify(answers,gold,6136344);
  verify(answers,arts,6448495);
  const noAppend=structuredClone(buster.team);
  noAppend.sim.units[0].appends.fill(0);
  const blocked=replay(noAppend);
  assert(commandTrace(noAppend.plan.waves,blocked.waves).errors.some(w=>w.includes('80%')));
  const noBond=structuredClone(buster.team);
  noBond.sim.units[0].bond=0;
  const noBonus=replay(noBond).waves[0];
  assert(noBonus.turns.reduce((n,t)=>n+t.chain[0].targets[0].damage,0)<boss.hp);

  // NP4 and no append. 50 self + 20 targeted + 30 party, then 90
  // charge on T2. A real refund is required even if no own card appears.
  const zero=prepareJob({...opts,seconds:4,supports:[arts],mcs:[code],masterLevels:{[code]:1},
    supportSettings:{...opts.supportSettings,np:4,appends:[]}},table);
  const fallback=verify(solve(zero,data),arts,5712685);
  assert.equal(fallback.commandTrace[0][0].start[0],0);
  const hit=replay(fallback.team).waves[0].turns[0].chain[0];
  assert.equal(hit.refund,25.92);
  const noCharge=structuredClone(fallback.team);
  noCharge.plan.waves[0].turns[1].do=noCharge.plan.waves[0].turns[1].do.filter(s=>s.skill?.join()!=='3,2');
  assert(commandTrace(noCharge.plan.waves,replay(noCharge).waves).errors.length);

  // A chargeable support NP is sometimes the difference between one and
  // two turns. Both have to be selectable before the first card is played.
  const nemo=prepareJob({...opts,seconds:4,supports:['尼莫'],
    supportSettings:{...opts.supportSettings,appends:[]}},table);
  const chain=solve(nemo,data).plans.find(p=>p.source==='辅助宝具起手');
  assert(chain && chain.damagePass && !chain.autoEligible && chain.team.eraReviewRequired);
  assert.equal(chain.npDamage,5612109);
  assert.deepEqual(chain.commandTrace[0][0].start,[0,0,0]);
  assert.deepEqual(chain.commandTrace[0][0].ready.slice(0,2),[100,100]);
  assert.deepEqual(chain.team.plan.waves[0].turns[0].np,[2,1]);
  assert(local('era.plan.check',{data:chain.team},chain.commandTrace).valid);
  const wrongTarget=structuredClone(chain.team);
  wrongTarget.plan.waves[0].turns[0].do.find(s=>s.skill?.join()==='3,2').target=1;
  const lostCharge=commandTrace(wrongTarget.plan.waves,replay(wrongTarget).waves);
  assert(lostCharge.errors.some(e=>e.includes('50% NP')));
  console.log('Nemo 1T, both NPs charged from zero, wrong battery target rejected.');

  // The Grand slot is never inferred from the icon. Only a matched pair
  // of servant and dedicated CE with resolved combat data grants NP50.
  const approved=solve(connect,data).plans[0];
  assert.equal(approved.team.support.grand.bond,ce);
  assert.equal(approved.team.support.grand.bondType,'np50');
  assert.equal(approved.commandTrace[0][0].start[approved.team.supportPlace-1],70);
  assert(!approved.autoEligible);
  const mismatch=structuredClone(connect);
  mismatch.supportSettings.bondCes[gold].owner=704700;
  const rejected=solve(mismatch,data).plans[0];
  assert(!rejected.team.support.grand.bond);
  assert.equal(rejected.commandTrace[0][0].start[rejected.team.supportPlace-1],20);
  assert(rejected.warnings.some(w=>w.includes('未核实该助战')));
  console.log('OK. Offline single-boss NP split, native swaps, low NP rejection and Grand Connect ownership.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
