// node tests/Test-BorrowKintoki.cjs
// Real CH combat data, synthetic ownership. Smart-Native blocks network,
// subprocesses and devices and decodes each exported command sequence.
const assert = require('node:assert/strict');
const {local} = require('./Smart-Native.cjs');
const {fixture} = require('./Smart.cjs');

async function main() {
  const {prepareJob} = await import('../_internal/ui/core/smart/prepare.js');
  const {solve} = await import('../_internal/ui/core/smart/solver.js');
  const {commandTrace} = await import('../_internal/ui/core/smart/relay.js');
  const {grandSettings, simCeAt, supportLevels} = await import('../_internal/ui/core/team.js');
  const {runAt} = await import('../_internal/ui/core/sim.js');
  const table = local('resources.table', {server:'CH'});
  const name = id => Object.keys(table.servants).find(n => Number(table.servants[n][0]) === id);
  const gold = name(700600), grail = '黑之圣杯', grailId = 9400480;
  assert(gold && gold !== name(402300));
  const {opts} = fixture();
  delete opts.supports;
  const owned = [604200, 500800, 2800100, 504500, 500300];
  opts.profile.battleServants = owned.map(id => ({...opts.profile.battleServants[0],id,name:name(id)}));
  opts.profile.battleCes = [];
  // Exactly five SSR servants fit. Charging either the borrowed attacker
  // or their CE against this inventory would remove the entire formation.
  Object.assign(opts, {
    quest:{id:4000813,war:407,phase:1}, pillarCut:7, costMax:80,
    mcs:['魔术礼装·迦勒底战斗服','决战用迦勒底制服'], supportSettings:{grand:true},
    seconds:8, limit:15,
  });
  const prepare = patch => prepareJob({...opts,...patch},table);
  const auto = prepare({});
  assert.equal(auto.supports.length,40);
  assert(auto.missingSupports.includes(gold) && !auto.roster[gold]);
  assert(!auto.supCe && auto.ownCes.every(ce => !ce));
  assert(auto.params.ces.includes(grail));
  assert.equal(auto.params.ceIds[grail],grailId);
  assert(!prepare({supportRole:'helper'}).autoDealerCe);
  assert(!prepare({supportSettings:{grand:true,ceMlbKnown:false}}).autoDealerCe);
  assert(!prepare({supports:[gold],supportRole:'dealer',supportSettings:{panelAtk:20000}}).autoDealerCe);
  const data = local('sim.pool',auto.params);
  const boss = data.quest.waves[0].enemies[0];
  assert.equal(boss.hp,400667);
  assert.equal(data.ces[grail].id,grailId);
  assert.equal(data.servants[gold].id,700600);

  function replay(team) {
    const settings = team.sim.units.map((u,i) => ({...u,...grandSettings(team,i),ce:simCeAt(team,i)}));
    return runAt({team,settings,dealt:true,data:{...data,mc:data.mcs[team.master.equip],
      account:{boards:{},done:{},bond:{}}}},'low');
  }
  function verify(result,{assumed,grand,mlb=false}) {
    const p = result.plans.find(x => x.support === gold && x.borrowedDealer && x.damagePass &&
      x.turns === 1 && x.npDamage >= boss.hp && Boolean(x.assumedSupportCe) === assumed);
    assert(p,JSON.stringify([result.stats,result.plans.map(x => [x.support,x.npDamage,x.assumedSupportCe])]));
    assert(p.borrowedMissing && !p.failed && p.rate === 1);
    assert.equal(p.loanRole,'dealer');
    if (assumed) assert(p.warnings.some(w => w.includes(grail)));
    const team = JSON.parse(JSON.stringify(p.team));
    const i = team.supportPlace-1, s = team.support;
    assert.equal(p.cost,80);
    assert.equal(s.servant,gold);
    assert.equal(team.servants[i],gold);
    assert.deepEqual(team.servants.filter((_,k) => k !== i).sort(),owned.map(name).sort());
    assert(team.ces.every(ce => !ce));
    assert.equal(team.sim.ceIds[grail],grailId);
    assert.equal(simCeAt(team,i),grail);
    assert.equal(team.sim.units[i].ceLevel,1);
    assert.equal(team.sim.units[i].ceMlb,mlb);
    assert.deepEqual(supportLevels(team),{level:120,np:5,skills:[10,10,10],appends:[0,0,0,0,0]});
    assert(s.checkLevel && s.checkNp && s.checkSkills && !s.ceOnly);
    assert.equal(s.limitRefresh,false);
    assert.equal(s.otherwise,'stop');
    if (grand) {
      assert.deepEqual(s.grand,{normal:grail});
      assert(!s.ce && !s.maxLimitBreak);
    } else {
      assert.equal(s.ce,grail);
      assert(!s.grand);
      assert.equal(Boolean(s.maxLimitBreak),mlb);
    }
    assert.deepEqual(team.run,{times:1,apples:[]});
    // No real board snapshot was supplied. An estimate must stay gated.
    assert(!p.autoEligible && team.eraReviewRequired && !team.eraSimulationFailed);
    assert.equal(p.commandTrace[0][0].start[i],0);
    assert(p.commandTrace[0][0].ready[i] >= 100);
    const play = replay(team);
    assert(play.waves[0].cleared);
    assert.deepEqual(commandTrace(team.plan.waves,play.waves).errors,[]);
    const damage = outcome => outcome.waves[0].turns[0].chain
      .filter(hit => hit.kind === 'np' && hit.place === team.supportPlace)
      .reduce((n,hit) => n+hit.targets[0].damage,0);
    assert(damage(play) >= boss.hp);
    const bare = structuredClone(team);
    if (grand) delete bare.support.grand.normal;
    else delete bare.support.ce;
    assert(damage(replay(bare)) < damage(play),'Removing the loan CE did not reduce NP damage');
    const native = local('era.plan.check',{data:team},p.commandTrace);
    assert(native.valid && native.actions > 0);
    assert.deepEqual(native.sizes,[1]);
    console.log(assumed?'auto':grand?'pinned':'ordinary MLB',gold,damage(play),'low-roll NP vs',boss.hp,
      'HP, COST',p.cost,'native actions',native.actions);
  }

  // Compare all automatic candidates, without assuming a fixed ordering
  // among the many riders with class advantage over this boss.
  const found = solve(auto,data);
  assert(found.stats.blackGrailDealers > 0);
  assert(found.stats.blackGrailDealers <= found.stats.borrowedDealers);
  assert(found.plans.every(p => !p.assumedSupportCe ||
    (p.borrowedDealer && !p.autoEligible && p.team.eraReviewRequired)));
  verify(found,{assumed:true,grand:true});

  const pinned = {supports:[gold],supportRole:'dealer',supportCe:grail,seconds:3,limit:3};
  const job = prepare(pinned);
  assert.equal(job.supportRole,'dealer');
  assert.equal(job.params.ceIds[grail],grailId);
  assert(!job.autoDealerCe);
  const chosen = solve(job,data);
  assert(chosen.plans.every(p => p.borrowedDealer && p.support === gold && !p.assumedSupportCe));
  verify(chosen,{assumed:false,grand:true});
  const ordinary = prepare({...pinned,supportSettings:{grand:false},
    supportCe:{name:grail,id:grailId,ceMlb:true,ceLevel:1}});
  verify(solve(ordinary,data),{assumed:false,grand:false,mlb:true});

  // Losing the public CE definition must never leave a phantom damage bonus.
  const noCE = prepare({supports:[gold],supportRole:'dealer',seconds:1});
  assert(noCE.autoDealerCe);
  const absent = solve(noCE,{...data,ces:{}});
  assert.equal(absent.stats.blackGrailDealers,0);
  assert(absent.warnings.some(w => w.includes(grail)));
  assert(absent.plans.every(p => !p.assumedSupportCe && !simCeAt(p.team,p.team.supportPlace-1)));
  console.log('OK. Offline automatic and explicit loan damage, native commands and CE requirements.');
}
main().catch(e => {console.error(e);process.exitCode=1;});
