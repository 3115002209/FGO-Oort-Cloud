// node tests/Test-BattleKits.cjs
// Offline native CH data with synthetic combat settings. The ascension cap
// and currently selected appearance are independent inputs.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const {local} = require('./Smart-Native.cjs');

// All writes go to Preview's temporary team store. A native plan decodes
// to slot and skill numbers regardless of the visible skill kit, so an
// unconfirmed appearance must stay behind the independent review gate.
function roundTrip(teams) {
  const root = path.resolve(__dirname,'..');
  const native = String.raw`
import json, sys
from pathlib import Path
def offline(event,args):
    if event in ("socket.connect","socket.bind","socket.getaddrinfo","subprocess.Popen","os.startfile","os.system"):
        raise RuntimeError("Blocked by offline test")
sys.addaudithook(offline)
sys.path.insert(0,str(Path.cwd()/"tests"))
from Preview import preview
with preview() as (_,app,base):
    from witchalice.battle.decide import Memory,decide
    from witchalice.battle.state import TurnState,Skill
    from Campaign.safety import reviewed,ApiError
    assert not app.store.snapshot()["devices"]
    results=[]
    for t in json.load(sys.stdin):
        assert app.call("era.plan.check",{"data":t})["valid"]
        file=app.call("teams.create",{"name":t["name"],"data":t})["file"]
        saved=app.call("teams.read",{"file":file})["data"]
        parsed=app._asked_team(file)
        assert parsed.extra["sim"]["units"][0]["limit"]==t["sim"]["units"][0]["limit"]
        assert saved["eraReviewRequired"]
        try:
            reviewed(app,file)
            raise AssertionError("review gate bypassed")
        except ApiError as exc:
            assert exc.key=="era.review"
        turn=TurnState(wave=(1,1),turn=1,alive=(True,)*3,np=(0,0,0),skills_ready=(True,)*12)
        steps=decide(turn,parsed.plan,Memory())
        assert [(s.servant,s.skill) for s in steps if isinstance(s,Skill)]==[(1,2),(1,3),(1,1)]
        results.append(saved)
    assert not app.store.snapshot()["devices"]
    print(json.dumps(results,ensure_ascii=False))
`;
  const result = spawnSync(path.join(root,'runtime','python.exe'),['-I','-B','-S','-X','utf8','-c',native],
    {cwd:root,windowsHide:true,input:JSON.stringify(teams),encoding:'utf8',timeout:30000});
  assert.equal(result.status,0,result.stderr || String(result.error));
  return JSON.parse(result.stdout);
}

async function main() {
  const {battleKits,battleLimitFromSkills,startForm,skillOf} = await import('../_internal/ui/core/sim/forms.js');
  const {makeUnit} = await import('../_internal/ui/core/sim/units.js');
  const {runAt} = await import('../_internal/ui/core/sim.js');
  const {teamOf,inputOf} = await import('../_internal/ui/core/finder.js');
  const table = local('resources.table',{server:'CH'});
  const name = id => Object.keys(table.servants).find(n => Number(table.servants[n][0]) === id);
  const servants = [4000100,500800,2800100].map(name);
  const data = local('sim.pool',{server:'CH',quest:4000818,war:407,servants,
    ces:[],ceIds:{},mcs:[],boards:'account',lang:'zh-Hans'});
  data.account = {boards:{},done:{},bond:{}};
  const first = servants[0], svt = data.servants[first];
  const kits = battleKits(svt,4);
  assert.deepEqual(kits.map(k => [k.limit,k.limits]),[[4,[3,4]],[0,[0,1,2]]]);
  const [late,early] = kits;
  assert.deepEqual(early.skills,['空前绝后 EX','惊天动地 B','天衣无缝 EX']);
  assert.deepEqual(late.skills,['究极宣言 EX','核能设施 B','终极Ｕ EX']);
  assert.deepEqual(early.skillIds,[2516650,2517450,2518650]);
  assert.equal(battleLimitFromSkills(svt,4,early.skillIds),0);
  assert.equal(battleLimitFromSkills(svt,4,late.skillIds),4);
  assert.equal(battleLimitFromSkills(svt,2,late.skillIds),null);
  assert.equal(battleKits(svt,2).length,1);
  assert.deepEqual(battleKits({...svt,lockLimit:3},4).map(k => k.limit),[3]);
  for (const ids of [[],[10,10,10],early.skillIds.slice(0,2),[...early.skillIds.slice(0,2),late.skillIds[2]]]) {
    assert.equal(battleLimitFromSkills(svt,4,ids),null);
    assert.equal(startForm(svt,{limit:4,skillIds:ids}).limit,4);
  }
  // Distinct NPs with identical skill slots cannot be disambiguated using skill IDs.
  const alt = require('../assets/atlas/sim/CN/svt/306200.json');
  const [npA,npB] = battleKits(alt,4);
  assert.notEqual(npA.td,npB.td);
  assert.deepEqual(npA.skillIds,npB.skillIds);
  assert.equal(battleLimitFromSkills(alt,4,npA.skillIds),null);
  assert.equal(battleKits(data.servants[servants[1]],4).length,1);

  const team = {server:'CH',servants,sim:{boards:'account',pillarN:3},quest:{id:4000818,war:407},
    plan:{waves:[{turns:[{do:[2,3,1].map(n => ({skill:[1,n]}))}]}]}};
  function play(set) {
    const settings = [set,{},{}].map(s => ({skills:[10,10,10],np:5,level:90,...s}));
    const unit = makeUnit(1,first,svt,settings[0],null);
    const turn = runAt({data,team,settings},'low').waves[0].turns[0];
    assert.equal(startForm(svt,set).limit,unit.limit);
    assert.equal(settings[0].limit,set.limit);
    return {limit:unit.limit,attribute:unit.attribute,skill:skillOf(unit,2).id,
      gauges:turn.steps.map(s => s.gauges.slice(0,3)),skipped:turn.steps.map(s => s.skipped ?? null)};
  }
  const observed = play({limit:4,skillIds:early.skillIds});
  assert.deepEqual(observed,play({limit:0}));
  assert.deepEqual(observed,{limit:0,attribute:'star',skill:2517450,
    gauges:[[300,0,0],[0,0,0],[0,0,0]],skipped:[null,null,null]});
  const unconfirmed = play({limit:4});
  assert.deepEqual(unconfirmed,play({limit:4,skillIds:late.skillIds}));
  assert.equal(unconfirmed.attribute,'human');
  assert.deepEqual(unconfirmed.gauges[0],[50,30,30]);
  assert.equal(unconfirmed.skipped[1],'npLow');

  const teams = [0,4].map(limit => {
    const members = servants.map((name,i) => ({name,own:i!==2,
      settings:{limit:i===0?limit:4,skills:[10,10,10],np:5,level:90}}));
    const party = {members,ces:[null,null,null],plan:team.plan};
    assert.equal(inputOf(data,party).settings[0].limit,limit);
    const exported = teamOf(party,{name:'kit-'+limit,quest:team.quest,grand:true,accountBoards:true});
    exported.sim.pillarN=3;
    exported.eraReviewRequired=true;
    return exported;
  });
  const restored = roundTrip(teams);
  assert.deepEqual(restored.map(t => t.sim.units[0].limit),[0,4]);
  for (const [index,t] of restored.entries()) {
    const steps = runAt({team:t,data,settings:t.sim.units},'low').waves[0].turns[0].steps;
    assert.deepEqual(steps.map(s => s.gauges.slice(0,3)),[observed,unconfirmed][index].gauges);
  }
  console.log('OK. Distinct battle forms, skill/NP ambiguity, quest locks, native save/read and both 4000818 gauge traces.');
}
main().catch(e => {console.error(e);process.exitCode=1;});
