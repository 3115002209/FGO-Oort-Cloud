// node tests/Test-RaidCoverage.cjs
// Public bundled combat data and synthetic ownership only. Smart-Native
// runs in a temporary profile with device and network access disabled.
const assert = require('node:assert/strict');
const {local} = require('./Smart-Native.cjs');
const {fixture} = require('./Smart.cjs');

// Seven batteries can push a pure damage buffer out of the two-turn
// shortlist. They must not deny the best charged single-NP opening.
function solo(repeatParties,job,data) {
  const skills = new Map();
  function member(name,np,value,finish=false) {
    const unit = {name,own:name!=='loan'};
    skills.set(unit,[{
      charge:np ? [{to:'ally',np}] : [],
      buffs:value ? [{to:'ally',kind:'atk',value,turns:3}] : [], sleeps:finish,
    }]);
    return unit;
  }
  const dealer = member('loan',0,0);
  const core = member('matching',50,65);
  const batteries = Array.from({length:7},(_,i) => member('battery'+i,50,40));
  const pure = member('damage',0,70);
  const finish = member('finisher',0,25,true);
  const parties = repeatParties(job,data,[...skills.keys()],
    [{m:dealer,colour:'arts',battery:50,strength:1}],skills);
  const two = parties.filter(p => !p.chainOnly);
  assert.equal(two.length,3);
  assert(two.every(p => batteries.includes(p.active[2])));
  const first = parties.sort((a,b) => b.chainFit-a.chainFit)[0];
  assert.deepEqual(first.active,[dealer,core,pure,finish]);
  assert(first.chainOnly && parties.length === 4);
}

async function main() {
  const {prepareJob} = await import('../_internal/ui/core/smart/prepare.js');
  const {solve} = await import('../_internal/ui/core/smart/solver.js');
  const {repeatParties} = await import('../_internal/ui/core/smart/raid.js');
  const table = local('resources.table',{server:'CH'});
  const byId = new Map(Object.entries(table.servants).map(([n,s]) => [Number(s[0]),n]));
  const name = id => byId.get(id);
  const {opts} = fixture();
  const loan = name(403700), mc = '决战用迦勒底制服';
  const base = [604200,500800,2800100,504500,500300];
  const extra = [...byId.keys()].filter(id => table.servants[name(id)][2] >= 4 && id !== 403700);
  const ids = [...new Set([...base,503900,901400,500100,500200,504200,504700,...extra])].slice(0,240);
  const servant = opts.profile.battleServants[0];
  opts.profile.battleServants = ids.map(id => ({
    ...servant,id,name:name(id),rarity:table.servants[name(id)][2],
  }));
  opts.profile.battleCes = [];
  Object.assign(opts,{
    quest:{id:4000818,war:407,phase:1},pillarCut:3,seconds:4,limit:5,
    supports:[loan],supportRole:'dealer',mcs:[mc],masterLevels:{[mc]:10},
    supportSettings:{level:120,np:5,grand:true,bond:10,fou:2000,appends:[]},
    supportCe:{name:'黑之圣杯',id:9400480,ceLevel:100,ceMlb:true},
  });
  const job = prepareJob(opts,table);
  const data = local('sim.pool',job.params);
  assert.equal(job.stats.owned,240);
  assert(!job.roster[loan]);
  solo(repeatParties,job,data);

  // No delayed amplifier. Two big single-attack buffers must not displace
  // the pair of party batteries needed to fire a second ally's NP.
  const pool=['attacker','solo A','solo B','party A','party B','donor'].map(
    (name,i)=>({name,own:i!==0}));
  const skills=new Map(pool.map((m,i)=>[m,[{
    charge:i>=3 ? [{to:'all',np:i===5?40:30}] : [],
    buffs:[{kind:'atk',to:'all',value:i>=3?30:70,turns:3}],
  }]]));
  const nps=new Map([[pool[5],{area:'none',buffs:[{kind:'atk',to:'all',value:35}]}]]);
  const relay=()=>repeatParties(job,data,pool,[{m:pool[0],colour:'arts',battery:70,strength:1}],
    skills,nps).filter(p=>p.relayFit);
  assert.equal(relay().length,1);
  assert.deepEqual(relay()[0].active,[pool[0],pool[5],pool[3],pool[4]]);
  assert(relay()[0].chainOnly);
  skills.get(pool[3])[0].charge[0].np=29;
  assert.equal(relay().length,0);


  // With the same core and only the five original buffers this clears.
  // Adding 232 alternatives used to discard this opening before replay.
  const result = solve(job,data);
  const plan = result.plans.find(p => p.support === loan && p.borrowedDealer &&
    p.turns === 1 && p.damagePass && p.rate === 1 && p.npDamage >= 5395143);
  assert(plan,JSON.stringify(result.plans.map(p => [p.source,p.npDamage,p.turns])));
  assert.deepEqual(plan.team.servants.slice(0,4),[loan,name(504500),name(500300),name(2800100)]);
  const turn = plan.team.plan.waves[0].turns[0];
  assert.deepEqual(turn.do.find(s => s.swap),{master:3,swap:[3,1]});
  assert.deepEqual(turn.np,[2,1]);
  assert.deepEqual(plan.commandTrace[0][0].start,[0,0,0]);
  assert.deepEqual(plan.commandTrace[0][0].ready.slice(0,2),[100,100]);
  assert.equal(plan.npDamage,5612109);
  assert(!plan.autoEligible && plan.team.eraReviewRequired);
  const decoded = local('era.plan.check',{data:plan.team},plan.commandTrace);
  assert(decoded.valid);
  assert.deepEqual(decoded.sizes,[1]);
  console.log('OK. 240 synthetic servants, single-NP and support-NP openings,',
    plan.npDamage,'low-roll damage,',decoded.actions,'native actions.');
}
main().catch(e => {console.error(e);process.exitCode=1;});
