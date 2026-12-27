// Local assets, isolated Preview account, no observed player or device data.
const assert=require('node:assert/strict');
const {fixture}=require('./Smart.cjs');
const {local}=require('./Smart-Native.cjs');
const catalog=require('../assets/atlas/support/CN/ces.json');

async function main() {
  const {prepareJob}=await import('../_internal/ui/core/smart/prepare.js');
  const {solve}=await import('../_internal/ui/core/smart/solver.js');
  const {grandSettings,simCeAt}=await import('../_internal/ui/core/team.js');
  const {runAt}=await import('../_internal/ui/core/sim.js');
  const {Battle}=await import('../_internal/ui/core/sim/battle.js');
  const {measuredAttack}=await import('../_internal/ui/core/sim/panel.js');
  const table=local('resources.table',{server:'CH'});
  const nameOf=id=>Object.keys(table.servants).find(n=>Number(table.servants[n][0])===id);
  const {opts}=fixture();
  const mc='决战用迦勒底制服', name=nameOf(704700), other=nameOf(700600);
  opts.profile.battleServants=[504500,500300,2800100,604200,500800].map(id=>({
    ...opts.profile.battleServants[0],id,name:nameOf(id),
  }));
  const [id,ce]=catalog.find(c=>c[3]==='bond' && c[4]===704700);
  Object.assign(opts,{quest:{id:4000818,war:407,phase:1},pillarCut:3,supports:[name],
    mcs:[mc],masterLevels:{[mc]:10},seconds:4,limit:3,
    supportCe:{name:'黑之圣杯',id:9400480,ceMlb:true,ceLevel:100},
    supportSettings:{level:120,np:4,fou:2000,grand:true,bond:10,appends:[0,10,0,0,0],
      grandBond:'np50',bondCes:{[name]:{owner:704700,id,ce,ceMlb:true}},panelAtk:23091}});
  const prepare=patch=>prepareJob({...opts,...patch},table);
  const set=(value)=>prepare({supportSettings:{...opts.supportSettings,panelAtk:value}});
  for(const supports of [[],undefined,[name,other],[other,other]]) {
    const ignored=prepare({supports});
    assert(!ignored.supportSettings.panelAtk && ignored.warnings.some(w=>w.includes('面板 ATK')));
  }
  for(const invalid of [23091.1,NaN,Infinity,-1,'23091',50001,true,{value:23091,private:'not allowed'}]) {
    const ignored=set(invalid);
    assert(!ignored.supportSettings.panelAtk && !JSON.stringify(ignored).includes('not allowed'));
  }
  for(const absent of [undefined,'',null,0]) assert(!set(absent).panelRequested);
  const job=prepare({});
  assert.equal(job.supportSettings.panelAtk,23091);
  assert.deepEqual(job.supportSettings.panelOwner,{name,id:704700});
  assert(!JSON.stringify(job.params).includes('panelAtk'));
  const raw=local('sim.pool',job.params);
  const result=solve(job,raw);
  assert(result.plans.length && result.plans.every(p=>!p.autoEligible && !p.reliable1T && p.team.eraReviewRequired));
  const p=result.plans.find(p=>p.source==='同核双宝具');
  assert(p && p.damagePass && !p.failed);
  assert(p.warnings.some(w=>w.includes('面板 ATK')));
  assert(p.details.some(s=>s.includes('23,091')));
  assert.equal(p.team.supportPlace,1);
  assert.deepEqual(p.team.sim.units.map(u=>u?.panelAtk?.value ?? null),[23091,null,null,null,null,null]);
  assert.equal(p.team.support.grand.bondType,'np50');
  assert.equal(p.commandTrace[0][0].start[0],70);
  assert(local('era.plan.check',{data:p.team},p.commandTrace).valid);
  const team=JSON.parse(JSON.stringify(p.team));
  const settings=team.sim.units.map((s,i)=>({...s,...grandSettings(team,i),ce:simCeAt(team,i)}));
  const data={...raw,mc:raw.mcs[mc],account:{boards:{},done:{},bond:{}}};
  const current=(t=team)=>measuredAttack(t,data,1,name,data.servants[name],settings[0]);
  const play=(t=team)=>runAt({team:t,data,settings,explain:true,dealt:true},'low');
  const atk=t=>play(t).waves[0].turns[0].chain[0].targets[0].formula.atk;
  assert.equal(current(),23091);
  assert.equal(atk(team),23091);
  assert.equal(play().waves[0].turns.reduce((n,t)=>n+t.chain[0].targets[0].damage,0),p.npDamage);
  assert.deepEqual(new Battle({team,data,settings,random:1}).units[0].atk,23091);
  // Reusing the same settings array after an edit may not revive the old
  // panel through the memoized starting state. Fallback includes +100 from
  // the bond CE, no unverified third CE and no assumed support boards.
  for(const change of [
    t=>t.server='JP', t=>t.quest.id++, t=>t.quest.war++, t=>t.sim.pillarN++,
    t=>t.eraReviewRequired=false, t=>t.support.servant=other,
    t=>t.support.grand.normal='其他', t=>t.support.grand.bondType='initial',
    t=>t.support.grand.reward='另一张', t=>t.sim.ceIds['黑之圣杯']++,
    t=>t.sim.units[0].np--,t=>t.sim.units[0].level--,t=>t.sim.units[0].fou--,
    t=>t.sim.units[0].bond--,t=>t.sim.units[0].skills[1]--,t=>t.sim.units[0].appends[1]--,
    t=>t.sim.units[0].ceLevel--,t=>t.sim.units[0].ceMlb=false,
    t=>t.sim.units[0].panelAtk.svtId++, t=>t.sim.units[0].panelAtk.value=50001,
    t=>delete t.sim.units[0].panelAtk,
  ]) {
    const edited=structuredClone(team);
    change(edited);
    assert.equal(current(edited),null,String(change));
    assert.equal(atk(edited),21091,String(change));
    assert.equal(atk(team),23091);
  }
  const moved=structuredClone(team);
  moved.supportPlace=2;
  assert.equal(current(moved),null);
  assert.equal(new Battle({team:moved,data,settings,random:1}).units[0].atk,21091);
  const wrongQuest={...data,quest:{...data.quest,id:4000817}};
  assert.equal(new Battle({team,data:wrongQuest,settings,random:1}).units[0].atk,21091);
  const forged={...data,servants:{...data.servants,[name]:{...data.servants[name],id:700600}}};
  assert.equal(new Battle({team,data:forged,settings,random:1}).units[0].atk,21091);
  // No inferred star-board damage. A buff CE on the owned caster, who
  // stays in front, can close a real single-NP shortfall. This independent
  // manual replay does not grant the CE to the account or auto-launch.
  const chain=structuredClone(team);
  assert.deepEqual(chain.servants.slice(1,4),[504500,500300,2800100].map(nameOf));
  const step=(place,num,target)=>({skill:[place,num],...(target?{target}:{})});
  chain.plan.waves=[{turns:[{do:[step(1,1),step(1,3),step(2,1),step(2,3,1),step(3,1),step(3,3,1),
    {master:3,swap:[3,1]},step(3,1),step(3,2,2),step(3,3,1),{master:1}],np:[2,1]}]}];
  const onlyNp=(t)=>t.waves[0].turns[0].chain[1].targets[0].damage;
  assert.equal(onlyNp(play(chain)),5308970);
  const allied=require('../assets/atlas/sim/CN/equip/9304750.json');
  const withAlly={...data,ces:{...data.ces,[allied.name]:allied}};
  chain.ces[1]=allied.name;
  chain.sim.ceIds[allied.name]=allied.id;
  const withCe=settings.map((s,i)=>({...s,ce:simCeAt(chain,i)}));
  const paid=runAt({team:chain,data:withAlly,settings:withCe,dealt:true},'low');
  assert.equal(onlyNp(paid),5621262);
  assert(paid.waves[0].cleared && chain.eraReviewRequired);
  assert.equal(set(undefined).supportSettings.panelAtk,undefined);
  console.log('OK. Bound single-support ATK 23091 replaces 21091, native + saved replay, no auto sortie, stale scope rejected.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
