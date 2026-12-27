// node tests/Test-SmartBondGear.cjs. Local CN resources, a temporary Preview
// profile and synthetic combatants. No device, saved team or login data.
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const {fixture}=require('./Smart.cjs');
const {local}=require('./Smart-Native.cjs');
const root=path.resolve(__dirname,'..');

function library() {
  const code=String.raw`
import json,sys
def offline(event,args):
    if event in ('socket.connect','socket.bind','socket.getaddrinfo','subprocess.Popen','os.startfile','os.system'):
        raise RuntimeError('offline')
sys.addaudithook(offline)
sys.path.insert(0,'tests')
from Preview import preview
with preview() as (_,app,base):
    rows=app.call('ces.library',{'server':'CH'})
    assert not app.store.snapshot()['devices']
    print(json.dumps({'server':rows['server'],'ces':[e for e in rows['ces'] if e.get('bond')]},ensure_ascii=False))
`;
  const proc=spawnSync(path.join(root,'runtime','python.exe'),['-I','-B','-S','-X','utf8','-c',code],{
    cwd:root,encoding:'utf8',timeout:30000,windowsHide:true});
  assert.equal(proc.status,0,proc.stderr);
  return JSON.parse(proc.stdout);
}

async function main() {
  const {prepareJob}=await import('../_internal/ui/core/smart/prepare.js');
  const {solve}=await import('../_internal/ui/core/smart/solver.js');
  const {suggestTeams}=await import('../_internal/ui/core/smart/index.js');
  const {proposeBondGear}=await import('../_internal/ui/core/smart/bond-gear.js');
  const ceLibrary=library();
  const byId=id=>ceLibrary.ces.find(c=>c.id===id);
  const [lunch,tea,dinner,cavallo,portrait]=[9401970,9403520,9404180,9404360,9400970].map(byId);
  const excluded=ceLibrary.ces.filter(c=>['event','trait'].includes(c.bond.kind));
  const equip=[lunch,tea,dinner,cavallo,portrait];
  const ceIds=Object.fromEntries([...equip.map(e=>[e.name,e.id]),['黑之圣杯',9400480]]);
  const battle=local('sim.pool',{server:'CH',quest:4000818,war:407,servants:['奥伯龙'],
    ces:Object.keys(ceIds),ceIds,mcs:[],boards:'account',lang:'zh-Hans'}).ces;
  const copy=({name,id,rarity})=>({name,id,rarity,n:1,mlb:1,lv:1});
  function scenario(cap=113) {
    const {opts,raw}=fixture();
    // Real names let the native decoder validate the final CE layout. The
    // stats, skills, ownership, quest and enemy here remain synthetic.
    const names=['斯卡哈·斯卡蒂','斯卡哈·斯卡蒂(Ruler)','奥伯龙','美杜莎(Lancer)','咒腕哈桑','坂田金时','美杜莎(Saber)'];
    raw.servants=Object.fromEntries(Object.values(raw.servants).map((s,i)=>[names[i],{...s,name:names[i]}]));
    opts.profile.battleServants.forEach((s,i)=>s.name=names[i]);
    Object.assign(opts,{ceLibrary,limit:1,costMax:500,supports:names.slice(5,6)});
    opts.profile.account={costMax:cap};
    opts.profile.battleCes=[...equip,...excluded].map(copy);
    raw.ces=structuredClone(battle);
    const roster=opts.profile.battleServants;
    const stars=(i,r)=>{roster[i].rarity=r;raw.servants[names[i]].rarity=r;};
    stars(3,4); stars(4,2);
    const team={server:'CH',quest:opts.quest,servants:[names[5],...names.slice(0,5)],supportPlace:1,
      support:{servant:names[5],ce:'黑之圣杯'},ces:[null,null,tea.name,dinner.name,cavallo.name,null],
      plan:{waves:[{turns:[{do:[{skill:[1,1]}],np:[1]}]}]},
      sim:{boards:'account',ceIds:Object.fromEntries(Object.entries(ceIds).filter(([n])=>![lunch.name,portrait.name].includes(n))),
        units:Array.from({length:6},()=>({limit:4,ceLevel:1,ceMlb:true}))}};
    opts.templates=[team];
    const propose=()=>proposeBondGear(team,prepareJob(opts),raw);
    return {raw,opts,team,stars,propose};
  }
  {
    const {team,stars,propose}=scenario();
    const original=structuredClone(team);
    let p=propose();
    assert.equal(p.cost,112);
    assert.deepEqual(p.team.ces,[null,lunch.name,tea.name,dinner.name,cavallo.name,null]);
    assert.deepEqual(p.bondGear.added.map(x=>[x.place,x.rate]),[[2,10]]);
    assert.match(p.bondGear.warning,/6 号位.*COST/);
    assert.deepEqual(p.team.support,team.support);
    assert.deepEqual(team,original);
    assert(p.team.eraReviewRequired);
    stars(3,2);
    p=propose();
    assert.equal(p.cost,109);
    assert.deepEqual(p.team.ces,[null,lunch.name,tea.name,dinner.name,cavallo.name,portrait.name]);
    assert.equal(p.bondGear.warning,'');
    assert.equal(p.bondGear.added[1].flat,50);
    assert.equal(p.bondGear.added[1].cost,5);
    assert.deepEqual(p.team.sim.ceIds,ceIds);
  }
  {
    const {opts,team,propose}=scenario(105);
    assert.equal(propose().team.ces[1],portrait.name);
    opts.costMax=104;
    assert.deepEqual(propose().team,team);
    opts.costMax=500;
    opts.profile.account.costMax=113;
    opts.profile.battleCes.find(e=>e.id===lunch.id).mlb=0;
    assert.equal(propose().bondGear.added[0].rate,2);
    team.ces[2]=null;
    const q=propose();
    assert.equal(q.bondGear.added[0].rate,5); // tea grants 15% only on a loan
    assert.equal(q.team.sim.units[2].ceMlb,false);
  }
  {
    const {opts,team,propose}=scenario(124);
    const copies=opts.profile.battleCes.find(e=>e.id===lunch.id);
    copies.n=copies.mlb=2;
    const p=propose();
    assert.deepEqual(p.team.ces,[null,lunch.name,tea.name,dinner.name,cavallo.name,lunch.name]);
    team.ces[1]=lunch.name;
    assert.equal(propose().team.ces[5],lunch.name);
    copies.lv=15;
    assert.equal(propose().team.ces[5],portrait.name); // second level unknown
    team.ces[2]=lunch.name;
    copies.n=copies.mlb=1;
    assert.deepEqual(propose().team,team); // old slots alone already exceed ownership
  }
  {
    const {opts,team,raw,propose}=scenario(100);
    raw.quest.grandBoard=true;
    team.party='grand';
    team.ces[1]={normal:null,bond:null,reward:null};
    opts.profile.battleServants[0].grand=true;
    let p=propose();
    assert.equal(p.cost,100);
    assert.deepEqual(p.team.ces[1],{normal:null,bond:null,reward:lunch.name});
    assert.deepEqual(p.team.sim.units[1].grandCeLevels,[1,1]);
    assert.equal(p.bondGear.added[0].cost,0);
    opts.profile.battleCes.find(e=>e.id===lunch.id).mlb=0;
    assert.equal(propose().team.ces[1].reward,portrait.name);
    team.ces[1].reward=lunch.name;
    opts.profile.account.costMax=112;
    p=propose();
    assert.equal(p.team.ces[1].normal,portrait.name);
    assert.equal(p.team.ces[1].reward,lunch.name);
  }
  {
    for (const corrupt of [
      ({opts})=>{opts.profile.battleRevision='changed';},
      ({opts})=>{delete opts.profile.account.costMax;},
      ({opts})=>{opts.profile.ces=opts.profile.battleCes;delete opts.profile.battleCes;},
      ({opts})=>{opts.ceLibrary={...ceLibrary,server:'JP'};},
      ({opts})=>{opts.profile.battleCes.forEach(e=>e.storage=true);},
      ({opts})=>{opts.profile.battleCes.forEach(e=>{e.n=2;e.mlb=1;});},
      ({raw})=>{raw.ces[lunch.name].id++;raw.ces[portrait.name].skills=[];raw.ces[portrait.name].mlb=[];},
      ({raw})=>{raw.ces[lunch.name].mlb[0].functions[0].target='self';delete raw.ces[portrait.name];},
    ]) {
      const s=scenario();
      corrupt(s);
      const p=s.propose();
      assert.deepEqual(p.team,s.team);
      assert(p.bondGear.warning);
    }
  }
  {
    const {opts,raw}=scenario(113);
    delete opts.ceLibrary;
    opts.templates=[];
    const calls=[];
    const call=async(method,args)=>{
      calls.push(method);
      if (method==='resources.table') return {};
      if (method==='ces.library') return ceLibrary;
      if (method==='sim.pool') {
        assert(!args.ces.some(n=>excluded.some(e=>e.name===n)));
        return raw;
      }
      assert.equal(method,'era.plan.check');
      assert(args.data.ces.includes(lunch.name));
      return {valid:true,server:'CH'};
    };
    const result=await suggestTeams(opts,{call});
    const plan=result.plans[0];
    assert.deepEqual(calls,['resources.table','ces.library','sim.pool','era.plan.check']);
    assert(plan.reliable1T && plan.autoEligible && plan.damagePass);
    assert.equal(plan.cost,112);
    assert.equal(plan.bondGear.added.length,4);
    assert.equal(plan.bondGear.missing.length,1);
    assert(plan.details.some(s=>s.includes('复核原指令')));
    assert(plan.details.includes(plan.bondGear.warning));
    assert.equal(plan.team.ces[plan.team.supportPlace-1],null);
    assert.equal(new Set(plan.bondGear.added.map(e=>e.id)).size,4);
    assert.deepEqual(local('era.plan.check',{data:plan.team},plan.commandTrace).sizes,plan.waveTurns);
    const disabled=solve(prepareJob({...opts,ceLibrary,autoBondGear:false}),raw).plans[0];
    assert(!disabled.bondGear && disabled.team.ces.every(e=>!e));
    assert.deepEqual(plan.team.plan,disabled.team.plan);
    assert.deepEqual(plan.team.servants,disabled.team.servants);
    const pools=[];
    let checkedRecovery;
    const recovered=await suggestTeams({...opts,table:{},ceLibrary},{call:async(method,args)=>{
      if (method==='sim.pool') {
        pools.push(args.ces);
        return args.ces.includes(lunch.name) ? {...raw,failed:['unavailable CE']} : raw;
      }
      assert.equal(method,'era.plan.check');
      checkedRecovery=structuredClone(args.data);
      return {valid:true,server:'CH'};
    }});
    assert.equal(pools.length,2);
    assert.deepEqual(pools[1],[]);
    assert(recovered.plans[0].autoEligible && recovered.plans[0].bondGear.warning);
    assert(disabled.supportProof?.verified);
    assert.deepEqual(recovered.plans[0].team,{...disabled.team,supportProof:disabled.supportProof});
    assert.deepEqual(checkedRecovery,recovered.plans[0].team);
    const stale=solve(prepareJob({...opts,ceLibrary}),{...raw,stale:true}).plans[0];
    assert(stale.team.eraReviewRequired && !stale.autoEligible && !stale.bondGear.added.length);
    raw.quest.grandBoard=true;
    raw.account={boards:{},done:{},bond:{}};
    Object.assign(opts.profile.battleServants[0],{grand:true,lv:100});
    const grand=solve(prepareJob({...opts,ceLibrary}),raw).plans[0];
    assert(grand.damagePass);
    const place=grand.team.servants.indexOf(opts.profile.battleServants[0].name);
    assert(grand.team.ces[place]?.reward);
    assert.equal(grand.bondGear.added.find(e=>e.slot==='reward').cost,0);
    assert.equal(grand.bondGear.added.length,5);
    assert.deepEqual(local('era.plan.check',{data:grand.team},grand.commandTrace).sizes,grand.waveTurns);
  }
  {
    const {ownGrandGear}=await import('../_internal/ui/core/smart/grand-gear.js');
    const {opts,raw,team,propose}=scenario(160);
    opts.templates=[];
    raw.account={boards:{},done:{},bond:{}};
    raw.quest.grandBoard=true;
    const owners=opts.profile.battleServants.slice(0,2);
    const personal=owners.map((s,i)=>{
      Object.assign(s,{grand:true,lv:100,bond:10});
      const row={id:9301000+i,name:'专属'+i,rarity:4,source:'bond'};
      raw.ces[row.name]={...battle[lunch.name],...row,skills:[],mlb:[]};
      return row;
    });
    opts.ceLibrary={server:'CH',ces:[...ceLibrary.ces,...personal]};
    const saved={grands:owners.map((s,i)=>({id:s.id,name:s.name,ces:[null,
      {id:personal[i].id,limit:4,lv:80,copy:900000001+i},{id:tea.id,limit:4,lv:1,copy:900000009}]}))};
    const lookup={places:personal.map(r=>({ce:r.name,id:r.id}))};
    const request=async(name,args)=>{
      assert.equal(args.server,'CH');
      if (name==='finder.grands') return saved;
      assert.equal(name,'teams.bondCes');
      assert.deepEqual(args.places.map(p=>p.servant),owners.map(s=>s.name));
      return lookup;
    };
    opts.grandGear=await ownGrandGear(opts.profile,request,'CH');
    assert.equal(opts.grandGear.length,2);
    const otherSpelling=structuredClone(opts.profile);
    otherSpelling.battleServants[0].name='异体写法';
    const canonical=await ownGrandGear(otherSpelling,request,'CH',{servants:{[owners[0].name]:[owners[0].id]}});
    assert.deepEqual(canonical,opts.grandGear);
    assert(!JSON.stringify(prepareJob(opts)).includes('90000000'));
    const single=solve(prepareJob(opts),raw).plans[0];
    assert.equal(single.team.ces.filter(e=>e?.bond).length,1);
    Object.assign(raw.quest,{id:4000831,war:407});
    Object.assign(opts.quest,{id:4000831,war:407});
    team.party='grand';
    team.ces[1]={normal:null,bond:null,reward:null};
    team.ces[2]={normal:tea.name,bond:null,reward:null};
    const extra=opts.profile.battleCes.find(r=>r.id===lunch.id);
    extra.n=extra.mlb=3;
    const proposed=propose();
    assert.equal(proposed.team.ces[1].bond,personal[0].name);
    assert.equal(proposed.team.ces[2].bond,personal[1].name);
    assert.deepEqual(proposed.team.sim.units[1].grandCeLevels,[80,1]);
    assert.equal(proposed.team.ces[2].normal,tea.name);
    assert(!team.ces[1].bond);
    const plan=solve(prepareJob({...opts,grandBondMode:'np50'}),raw).plans[0];
    assert.equal(plan.team.party,'grand');
    assert.equal(plan.team.ces.filter(e=>e?.bond).length,2);
    for (const [i,s] of owners.entries()) {
      const k=plan.team.servants.indexOf(s.name), c=plan.team.ces[k];
      assert.equal(c.bond,personal[i].name);
      assert.equal(c.bondType,'np50');
      assert.equal(plan.team.sim.units[k].grandCeLevels[0],80);
      assert(c.reward && c.normal && c.reward!==c.normal,JSON.stringify(plan.team.ces));
    }
    assert.equal(plan.bondGear.added.filter(e=>e.slot==='bond').length,2);
    assert.equal(plan.team.ces[plan.team.supportPlace-1],null);
    assert.equal(plan.cost,plan.bondGear.added.reduce((n,e)=>n+e.cost,0)+64);
    const swapped=await ownGrandGear(opts.profile,async name=>name==='finder.grands'?saved:
      {places:lookup.places.slice().reverse()},'CH');
    assert.deepEqual(swapped,[]);
    opts.grandGear=swapped;
    assert(!propose().team.ces[1].bond);
    const noBoard=solve(prepareJob(opts),{...raw,quest:{...raw.quest,grandBoard:false}}).plans[0];
    assert(!noBoard.team.ces.some(c=>c?.bond));
  }
  console.log('OK CN catalogue, COST, inventory, multi-Grand normal/reward/bond slots, personal ownership, worker and replay.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
