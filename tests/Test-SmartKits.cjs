// node tests/Test-SmartKits.cjs
// Offline CH quest and public combat definitions. Both inventories, levels
// and boards are synthetic. Teams are saved only in Preview's temporary store.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const {fixture} = require('./Smart.cjs');
const {local} = require('./Smart-Native.cjs');
const catalog = require('../assets/atlas/support/CN/ces.json');

function saveAndRead(teams) {
  const root = path.resolve(__dirname,'..');
  const native = String.raw`
import json, sys
from pathlib import Path
def offline(event,args):
    if event in ("socket.connect","socket.bind","socket.getaddrinfo","subprocess.Popen","os.startfile","os.system"):
        raise RuntimeError("Offline test")
sys.addaudithook(offline)
sys.path.insert(0,str(Path.cwd()/"tests"))
from Preview import preview
with preview() as (_,app,base):
    from Campaign.safety import reviewed,ApiError
    out=[]
    assert not app.store.snapshot()["devices"]
    for t in json.load(sys.stdin):
        file=app.call("teams.create",{"name":t["name"],"data":t})["file"]
        saved=app.call("teams.read",{"file":file})["data"]
        assert saved["eraReviewRequired"]
        assert app.call("era.plan.check",{"data":saved})["valid"]
        try:
            reviewed(app,file)
            raise AssertionError("Review gate bypassed")
        except ApiError as exc:
            assert exc.key=="era.review"
        out.append(saved)
    assert not app.store.snapshot()["devices"]
    print(json.dumps(out,ensure_ascii=False))
`;
  const p = spawnSync(path.join(root,'runtime','python.exe'),['-I','-B','-S','-X','utf8','-c',native],
    {cwd:root,windowsHide:true,input:JSON.stringify(teams),encoding:'utf8',timeout:30000});
  assert.equal(p.status,0,p.stderr || String(p.error));
  return JSON.parse(p.stdout);
}

async function main() {
  const {prepareJob} = await import('../_internal/ui/core/smart/prepare.js');
  const {solve} = await import('../_internal/ui/core/smart/solver.js');
  const {simCeAt,grandSettings} = await import('../_internal/ui/core/team.js');
  const {runAt} = await import('../_internal/ui/core/sim.js');
  const {opts} = fixture();
  const table = local('resources.table',{server:'CH'});
  const name = id => Object.keys(table.servants).find(n => Number(table.servants[n][0])===id);
  const mc = '决战用迦勒底制服';
  const grail = {name:'黑之圣杯',id:9400480,ceMlb:true,ceLevel:100};
  const own = id => ({...opts.profile.battleServants[0],id,name:name(id),
    ...(id===4000100 ? {lv:120,np:5,grand:true,bond:15,bondCap:15,fou:2000,hpFou:2000,
      appends:[10,10,10,10,10]} : {})});
  const prepare = (ids,support,ces,patch) => prepareJob({...opts,
    profile:{...opts.profile,battleServants:ids.map(own),battleCes:ces},
    quest:{id:4000818,war:407,phase:1},pillarCut:3,mcs:[mc],masterLevels:{[mc]:10},
    supports:[name(support)],seconds:4,limit:8,...patch},table);
  const owner = name(4000100);
  const kitJob = selected => prepare([4000100,604200,2800100,500800,504500],604200,[grail],
    {supportRole:'helper',ce:grail,protectBond:false,
      ...(selected==null ? {} : {battleForms:{[owner]:selected},seconds:2})});
  const [id,ce] = catalog.find(row => row[3]==='bond' && row[4]===704700);
  const arts = prepare([504500,500300,2800100,500800,604200],704700,[],{
    supportRole:'dealer',estimateSupport:true,supportCe:grail,
    supportSettings:{grand:true,level:120,np:4,panelAtk:23000,bond:10,fou:2000,appends:[0,10,0,0,0],
      grandBond:'np50',bondCes:{[name(704700)]:{owner:704700,id,ce,ceMlb:true}}},
  });
  const olga=kitJob();
  const data = local('sim.pool',{...arts.params,
    servants:[...new Set([...olga.params.servants,...arts.params.servants])]});
  data.account={boards:{},done:{},bond:{},allClass:true,allGrand:true};
  const play = team => {
    const settings=team.sim.units.map((s,i)=>({...s,...grandSettings(team,i),ce:simCeAt(team,i)}));
    return runAt({team,settings,dealt:true,data:{...data,mc:data.mcs[team.master.equip]}},'low').waves[0];
  };
  function check(result,pick) {
    const plan=result.plans.find(pick);
    assert(plan,JSON.stringify([result.stats,result.plans.map(p=>[p.source,p.npDamage,p.rate])]));
    assert(plan.damagePass && !plan.failed && plan.rate===1 && plan.turns===1);
    assert(!plan.autoEligible && plan.team.eraReviewRequired && !plan.team.eraSimulationFailed);
    const native=local('era.plan.check',{data:plan.team},plan.commandTrace);
    assert(native.valid);
    assert.deepEqual(native.sizes,[1]);
    return plan;
  }

  const early='重发指令卡', late='充能后再消耗';
  function options(result) {
    const row=result.battleForms.find(f=>f.name===owner);
    assert(row);
    assert.deepEqual(row.choices.map(c=>c.limit).sort(),[0,4]);
    assert(row.choices.find(c=>c.limit===0).label.includes('惊天动地'));
    assert(row.choices.find(c=>c.limit===4).label.includes('核能设施'));
  }
  function checkLate(plan) {
    assert(plan && !plan.failed && !plan.autoEligible);
    assert.equal(plan.team.sim.units[1].limit,4);
    assert(plan.formNotes.some(n=>n.includes('核能设施')));
    const steps=plan.team.plan.waves[0].turns[0].do;
    const spend=steps.findIndex(x=>x.skill?.join()==='2,3');
    assert(spend>0 && steps.slice(0,spend).some(x=>x.skill?.join()==='1,1' && x.target===2));
    const turn=play(plan.team).turns[0];
    assert(!turn.steps.some(s=>s.skipped),'Wrong cooldown order or insufficient NP');
    assert(turn.steps[spend-1].gauges[1]>=100);
    assert.equal(turn.steps[spend].gauges[1],0);
  }
  assert.equal(olga.roster[owner].limit,4);
  const auto=solve(olga,data);
  options(auto);
  const draw=check(auto,p=>p.source===early);
  checkLate(auto.plans.find(p=>p.source===late));
  assert.deepEqual(draw.team.servants.slice(0,4),[604200,4000100,604200,2800100].map(name));
  assert(draw.bondNotes.some(n=>n.includes('15 绊')));
  assert(draw.formNotes.some(n=>['空前绝后','惊天动地','天衣无缝'].every(s=>n.includes(s))));
  assert.equal(draw.team.sim.units[1].limit,0);
  const script=draw.team.plan.waves[0].turns[0];
  assert.deepEqual(script.do.slice(0,3).map(x=>x.skill),[[2,2],[2,3],[2,1]]);
  assert.deepEqual(script.chain,[2,'card:2:buster:stars','card:2:buster:stars']);
  for (const selected of [0,4]) {
    const pinned=kitJob(selected);
    assert.equal(pinned.roster[owner].selectedForm,selected);
    const result=solve(pinned,data);
    options(result);
    assert(result.plans.some(p=>p.source===(selected===0 ? early:late)));
    assert(!result.plans.some(p=>p.source===(selected===0 ? late:early)));
    for (const p of result.plans) {
      const slot=p.team.servants.indexOf(owner);
      if (slot>=0) assert.equal(p.team.sim.units[slot].limit,selected);
    }
    if (selected===4) checkLate(result.plans.find(p=>p.source===late));
  }
  const flex=prepare([504500,500300,2800100,500800,604200],704700,[],{
    autoSupportCe:true,autoDealerRank:true,supportRole:'dealer',estimateSupport:true,
    supportSettings:{grand:true,level:120,np:5},seconds:6,
  });
  const flexData=structuredClone(data);
  flexData.quest.waves[0].enemies[0].hp=5000000;
  const lowered=check(solve(flex,flexData),p=>p.conditional && p.borrowedDealer && p.loanFit);
  assert(lowered.trial1T && !lowered.verified && lowered.deals>=60 && lowered.warnings.length);
  const fitted=lowered.team.sim.units[0];
  assert(fitted.level<120 || fitted.np<5);
  assert(lowered.trialNotes[1].includes(`Lv.${fitted.level} · 宝${fitted.np}`));
  const trial=check(solve(arts,data),p=>p.conditional===true && p.borrowedDealer);
  assert(!trial.loanFit);
  assert(trial.trialNotes.some(n=>n.includes('星盘')));
  assert.deepEqual(trial.team.servants.slice(0,4),[704700,504500,500300,2800100].map(name));
  assert.equal(trial.team.sim.units[0].panelAtk.value,23000);
  assert.deepEqual(trial.team.plan.waves[0].turns[0].np,[1]);
  assert.equal(trial.commandTrace[0][0].start[0],80);
  assert(trial.npDamage>=data.quest.waves[0].enemies[0].hp);

  const [saved,estimated]=saveAndRead([draw.team,trial.team]);
  const hit=play(saved);
  assert.equal(saved.sim.units[1].limit,0);
  assert(hit.cleared);
  assert.deepEqual(hit.turns[0].steps.slice(0,3).map(s=>s.gauges[1]),[300,0,0]);
  assert.equal(hit.turns[0].chain[0].targets[0].damage,draw.npDamage);
  const wrong=structuredClone(saved);
  wrong.sim.units[1].limit=4;
  const miss=play(wrong);
  assert(!miss.cleared);
  assert.equal(miss.turns[0].steps[1].skipped,'npLow');

  const full=play(estimated);
  assert(full.cleared);
  assert.equal(full.turns[0].chain[0].targets[0].damage,trial.npDamage);
  const empty=structuredClone(estimated);
  empty.sim.units[0].board={squares:[],grand:[],stats:[]};
  const base=play(empty);
  assert.equal(base.turns[0].start.gauges[0],70);
  assert(!base.cleared);
  assert(base.turns[0].chain[0].targets[0].damage<trial.npDamage);
  console.log('OK. Synthetic CH 4000818 tier 3, redraw',draw.damage,
    'and conditional loan NP',trial.npDamage,'with native review and saved replay.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
