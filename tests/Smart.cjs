// Run: node tests/Smart.cjs . All cards, accounts and quests below are synthetic.
// Optional: SMART_POOL points at a local sim.pool export for a second integration pass.
const assert = require('node:assert/strict');
const { Worker: Thread } = require('node:worker_threads');
const fs = require('node:fs');

function fixture(hp=32000) {
  const units = Array.from({length:7}, (_, k) => {
    const id = 101 + k;
    return {
      id, name: '测试'+id, className: 'saber', classId: 1, rarity: 5,
      attribute: 'human', lvMax: 90, atkGrowth:[10000], hpGrowth:[12000],
      cards: ['2','2','2','2','2'], hits: {'2':[100],'4':[100]}, traits: [],
      skills: [{ id: id*10, num:1, name:'充能', cd:[6], functions: [
        {type:'gainNp',target:'self',team:'player',svals:[{Rate:1000,Value:10000}]}
      ]}],
      nps: [{id, num:1,card:'2',name:'单体宝具',hits:[100],functions:[
        {type:'damageNp',target:'enemy',team:'playerAndEnemy',svals:[{Rate:1000, Value:6000}]}
      ]}],
    };
  });
  const names = units.map((v) => v.name);
  const raw = {
    quest:{id:123,war:1,fields:[],waves:[{wave:1,slots:3,enemies:[
      {name:'演习靶',className:'lancer',attribute:'human',deck:'enemy',deckId:2,hp,tdRate:1000,deathRate:0,traits:[]}
    ]}]}, rules:{classes:{saber:{lancer:2000}}, attributes:{human:{human:1000}}},
    servants:Object.fromEntries(units.map((s) => [s.name,s])),ces:{},mcs:{},boards:[],
  };
  const snapshot = {ready:true, at:new Date().toISOString(), revision:'synthetic-revision'};
  const opts = {
    snapshot,
    profileReady:true,quest:{id:123,war:1,name:'演习'},costMax:116,seconds:2,limit:3,
    expectedAccount:'synthetic',profile:{accountId:'synthetic',battleAt:snapshot.at,battleRevision:snapshot.revision,
      battleServants:units.slice(0,5).map(({name,id})=>({
      name,id,lv:90,np:1,bond:8,rarity:5,skills:[10,10,10],appends:[],limit:4,fou:0,hpFou:0,storage:false,
    }))},supports:names.slice(5),
  };
  return { raw, opts, names };
}

function mixedCards(scenario) {
  for (const u of Object.values(scenario.raw.servants)) {
    u.skills=[]; u.nps=[];
    u.hits={'1':[100],'2':[100],'3':[100],'4':[100]};
    u.cards=['2','2','2','3','1'];
  }
  return scenario;
}

function withBars(scenario,health) {
  const {raw}=scenario;
  const original=raw.quest.waves[0];
  raw.quest.waves=health.map(([hp,...rest],w)=>{
    const wave=structuredClone(original);
    wave.wave=w+1;
    const enemy=wave.enemies[0];
    enemy.hp=hp;
    const shift=rest.map((value,i)=>({...enemy,npcId:100+i,hp:value,deck:'shift'}));
    wave.decks={shift};
    enemy.shift=shift.map((row)=>row.npcId);
    return wave;
  });
  for (const u of Object.values(raw.servants)) u.nps[0].functions[0].svals[0].Value=12000;
  return scenario;
}

module.exports = { fixture, mixedCards, withBars };

// Synthetic thresholds and effects, not the live fight or a claim about
// Enkidu's actual damage. The lower threshold requires Order Change.
function archer(){
 const f=fixture(300000);
 const {raw,opts}=f;
 const ns=['光之高扬斯卡娅','梅林','奥伯龙','后排甲','后排乙','恩奇都','剑阶干扰'];
 const ids=[604200,500800,2800100,701,702,300800,105600];
 const cls=['assassin','caster','pretender','saber','rider','lancer','saber'];
 const defs=Object.values(raw.servants);
 const fx=(type,target,value,buff)=>({type,target,team:'player',svals:[{Rate:1000,Value:value,Turn:3,Count:-1}],...(buff?{buff}:{} )});
 const battery=(n,target='ptOne')=>fx('gainNp',target,n*100);
 const buster=(n)=>fx('addState','ptOne',n*10,{type:'upCommandall',self:[4002]});
 const atk=(n)=>fx('addState','ptAll',n*10,{type:'upAtk'});
 const art=(n)=>fx('addState','ptOne',n*10,{type:'upCommandall',self:[4001]});
 const np=(n)=>fx('addState','ptAll',n*10,{type:'upNpdamage'});
 const effects=[[[battery(50)],[],[buster(50)]],[[atk(20),battery(20,'ptAll')],[],[buster(50)]],[[np(50),battery(20,'ptAll')],[battery(50)],[buster(50)]],[[art(100)]],[],[[],[],[battery(50,'self')]],[[battery(100,'self')]]];
 const skill=(num,functions)=>({id:2000+num,num,name:'技能'+num,cd:[6],functions});
 raw.servants=Object.fromEntries(defs.map((u,i)=>{
   Object.assign(u,{id:ids[i],name:ns[i],className:cls[i],rarity:i===3||i===4?1:5});
   if(i<5)u.nps=[];
   else u.nps[0].functions[0].svals[0].Value=12000;
   u.skills=effects[i].map((row,k)=>skill(k+1,row));
   return [ns[i],u];
 }));
 raw.quest.waves[0].enemies[0].className='archer';
 raw.rules.classes={lancer:{archer:2000},saber:{archer:500}};
 raw.quest.id=opts.quest.id=4000825;raw.quest.war=opts.quest.war=407;
 opts.quest.mapHp=987654321;
 opts.enemyHp=777;
 raw.mcs={'换人服':{skills:[skill(1,[atk(30)]),skill(2,[]),skill(3,[fx('replaceMember','self',1)])]}};
 opts.mcs=['换人服'];
 opts.supports=undefined;
 opts.limit=1; opts.seconds=3;
 opts.costMax=116;
 opts.profile.account={costMax:54};
 opts.profile.battleServants.forEach((u,i)=>Object.assign(u,{name:ns[i],id:ids[i],rarity:i===3||i===4?1:5}));
 const table={servants:Object.fromEntries(defs.map((u,i)=>[ns[i],[ids[i],cls[i],u.rarity]]))};
 return {raw,opts,table,ns};
}

// Synthetic Caster: only the lower progression tier has a defence buff.
// This exercises stage ordering and conditional bonuses, not real damage.
function caster(){
 const {raw,opts,names}=fixture(34000);
 opts.quest.id=raw.quest.id=4000813;
 opts.quest.war=raw.quest.war=407;
 opts.supports=[names[5]];
 opts.limit=1;
 opts.seconds=1;
 const e=raw.quest.waves[0].enemies[0];
 e.className='caster';e.ai=404450;
 const buff=(type,value,target='self',v={})=>({type:'addState',target,team:'playerAndEnemy',buff:{type},svals:[{Rate:1000,Value:value,Turn:3,Count:-1,...v}]});
 raw.quest.pillarWeaken=[{n:2,skill:{functions:[buff('downDefence',0,'enemyAll',{AddIndividualty:10019})]}}];
 raw.quest.svtAis={'404450':{waveStart:[
   {priority:2,cond:'checkSelfBuffActiveAndPassiveIndividuality',vals:[10019],act:'none'},
   {priority:1,cond:'none',act:'skillId',skill:{functions:[buff('upDefence',700)]}}
 ]}};
 raw.quest.grandBoard=true;
 raw.account={boards:{},bond:{},done:{}};
 raw.rules.classes={rider:{caster:2000},saber:{caster:1000}};
 for(const u of Object.values(raw.servants)) if (u.name!==names[5]) { u.skills=[];u.nps=[]; }
 const s=raw.servants[names[5]];
 s.className='rider';
 s.appends=[{num:101,functions:[{type:'gainNp',target:'self',team:'player',svals:Array.from({length:10},(_,i)=>({Rate:1000,Value:(i+1)*200}))}]}];
 s.extras=[{name:'羁绊加成',when:{num:1,bond:10,to:1999999999},functions:[buff('upAtk',1000)]}];
 const grail={name:'合成黑杯',id:9400480};
 raw.ces[grail.name]={...grail,atkGrowth:Array.from({length:100},(_,i)=>600+18*i),skills:[{functions:[buff('upNpdamage',600)]}],mlb:[{functions:[buff('upNpdamage',800)]}]};
 return {raw,opts,names,grail,s};
}

async function main() {
  const { prepareJob, safeWaves } = await import('../_internal/ui/core/smart/prepare.js');
  const { mayallOpening, inspectMayall, hasMayallSeal } = await import('../_internal/ui/core/smart/mechanics.js');
  const { solve, recoverySpreads, searchOrder } = await import('../_internal/ui/core/smart/solver.js');
  {
    const make = (id, name, own = false) => {
      const members = [{ name, own:false }, { name:'own', own:true }];
      return { id, members:own ? members.reverse() : members };
    };
    const rows = [make(0,'A'),make(1,'A'),make(2,'B'),make(3,'B'),make(4,'A',true)];
    const ids = (input, compare=true) => searchOrder(input, compare).map(p=>p.id);
    assert.deepEqual(ids(rows), [0,2,4,1,3]);
    assert.deepEqual(ids(rows,false), [0,2,1,3,4]);
    assert.deepEqual(ids(rows.slice(0,4)), [0,2,1,3]);
    assert.deepEqual(ids([make(0,'A',true),make(1,'A',true),make(2,'A')]), [0,2,1]);
    assert.deepEqual(ids([make(0,'A',true),make(1,'B'),make(2,'A')]), [0,1,2]);
    assert.deepEqual(ids([]), []);
  }
  const { suggestTeams } = await import('../_internal/ui/core/smart/index.js');
  const { inputOf: inputOfParty } = await import('../_internal/ui/core/finder.js');
  const { raw, opts, names } = fixture();
  // The automatic borrowed-core list is for damage dealers: Enkidu must be
  // searched, not silently excluded before the simulator can score him.
  const autoSupport = prepareJob({...opts, supports: undefined}, {servants:{'恩奇都':[300800]}});
  assert.deepEqual(autoSupport.supports, ['恩奇都']);
  const diverse=Object.fromEntries(Array.from({length:80},(_,k)=>['同职'+k,[410000+k,'Rider',5]]));
  const auto=prepareJob({...opts,supports:undefined},{servants:{...diverse,
    '剑主攻':[109000,'Saber',5],'枪主攻':[309000,'Lancer',5],'梅林':[500800,'Caster',5],
    '奥伯龙':[2800100,'Pretender',5],'杀狐':[604200,'Assassin',5]}});
  assert(auto.supports.length<=40);
  for (const n of ['剑主攻','枪主攻','杀狐','梅林','奥伯龙']) assert(auto.supports.includes(n));
  const raid=prepareJob({...opts,quest:{id:4000813,war:407},supports:undefined},
    {servants:{...diverse,'奥斯曼狄斯':[401200,'Rider',5],'骑金时':[402300,'Rider',4]}});
  assert(raid.supports.includes('同职70'));
  assert(raid.supports.includes('奥斯曼狄斯') && raid.supports.includes('骑金时'));
  const heldRider={...opts.profile.battleServants[0],id:401200,name:'奥斯曼狄斯'};
  const riders=prepareJob({...opts,quest:{id:4000818,war:407},supports:undefined,
    profile:{...opts.profile,battleServants:[heldRider]}},{servants:{...diverse,'奥斯曼狄斯':['401200','Rider',5]}});
  assert(riders.supports.includes('奥斯曼狄斯') && !riders.missingSupports.includes('奥斯曼狄斯'));
  const mayall=caster();
  const {grail}=mayall;
  const cast=(patch={},data=mayall.raw)=>solve(prepareJob({...mayall.opts,pillarCut:2,...patch}),data).plans[0];
  const noProgress=cast({pillarCut:0});
  assert(!noProgress.autoEligible && !noProgress.reliable1T);
  const relief=cast();
  assert(relief.autoEligible && relief.reliable1T && relief.team.sim.pillarN===2);
  assert(!relief.team.sim.pillarCutOnly && relief.details.some((s)=>s.includes('2/7')));
  const crown=cast({supportSettings:{grand:true}});
  assert(crown.autoEligible && crown.team.support.grand && crown.damage>relief.damage);
  const black=cast({supportCe:grail});
  const bset=black.team.sim.units[black.team.supportPlace-1];
  assert.equal(bset.ceMlb,false);
  assert.equal(bset.ceLevel,1);
  assert.equal(bset.fou,0);
  assert.equal(bset.bond,0);
  assert.deepEqual(bset.board,{squares:[],grand:[],stats:[]});
  assert(black.autoEligible && black.damage>crown.damage);
  const claimed=cast({supportCe:{...grail,ceLevel:100,ceMlb:true},
    supportSettings:{grand:true,bond:10,fou:2000,appends:[0,10,0,0,0]}});
  assert(claimed.damage>black.damage && claimed.damagePass && !claimed.autoEligible && claimed.team.eraReviewRequired);
  assert(claimed.warnings.some((s)=>s.includes('羁绊特攻')) && claimed.warnings.some((s)=>s.includes('满破')));
  const place=claimed.team.supportPlace-1;
  assert.equal(claimed.team.sim.units[place].bond,10);
  assert.equal(claimed.commandTrace[0][0].start[place],20);
  assert.equal(black.commandTrace[0][0].start[black.team.supportPlace-1],0);
  const shortBond=cast({supportSettings:{bond:9}});
  assert.equal(shortBond.damage,relief.damage);
  assert(!shortBond.autoEligible);
  const earns=cast({supportSettings:{bond:10}});
  assert(earns.damage>shortBond.damage && !earns.autoEligible);
  const noCrown=cast({supportSettings:{grand:true}},{...mayall.raw,quest:{...mayall.raw.quest,grandBoard:false}});
  assert(!noCrown.autoEligible && noCrown.warnings.some((v)=>v.includes('未确认本关启用冠位')));
  const missingTier=cast({},{...mayall.raw,quest:{...mayall.raw.quest,pillarWeaken:[]}});
  assert(!missingTier.autoEligible && missingTier.team.eraReviewRequired);
  console.log('OK personal raid progress and opening order, Grand ATK, support bond gate, CE, append slot 2 and conservative defaults.');
  {
    const team={quest:{id:4000818},servants:['同名','辅助','第三','同名','第五','第六'],supportPlace:1,sim:{pillarN:0}};
    const caster={skill:[1,1]},other={skill:[2,1]},swap={master:3,swap:[1,1]};
    const check=(turns,opts={})=>inspectMayall({...team,plan:{waves:[{turns}]}},opts);
    for (const id of [4000753,4000813,4000818]) {
      for (const n of [0,1,null,undefined,-1,8,'2']) assert(mayallOpening({id},n));
      for (const n of [2,3,4,5,6,7]) assert(!mayallOpening({id},n));
    }
    for (const id of [4000752,4000754,4000812,4000819,4000842]) assert(!mayallOpening({id},0));
    const only={do:[{enemy:2},{master:1,target:2}],np:[1,2,3]};
    assert(check([only]).ok && !check([only]).first);
    const first=check([{do:[{master:2},swap,caster,other],np:[1]}]);
    assert(first.ok && first.known && first.first.turn===1 && first.first.place===4 && first.through===5);
    const locked=[{do:[caster,swap],np:[1]}];
    assert(!check(locked).ok && check(locked).errors.some((s)=>s.includes('原 4 号位')));
    assert(check(locked,{pillarCut:2}).ok && !check(locked,{pillarCut:2}).applies);
    const unknown=check(locked,{pillarCut:null});
    assert(!unknown.ok && !unknown.known && unknown.warnings.length);
    assert(!inspectMayall({...team,sim:{pillarWeakenN:7,pillarCutOnly:true},plan:{waves:[{turns:locked}]}}).ok);
    assert(!check([{do:[caster],chain:['card',1,2]}]).ok);
    assert(!check([{do:[caster],np:[1]},{do:[other],np:[2]}]).ok);
    assert(check([{do:[caster,swap]},{do:[{master:3,swap:[2,1]}],np:[2]}]).ok);
    assert(!check([{do:[caster],exits:[1]},{np:[1]}]).ok);
    assert(!check([{do:[caster],picks:[['np']]}]).ok);
    assert(!check([{do:[caster],np:[1],cardsBefore:1,picks:[['np']]}]).ok);
    assert(check([{do:[caster],np:[1],picks:[['np']]}]).ok);
    assert(!check([{do:[{...caster,if:{np:[1,'>=',50]}},other],np:[1]}]).ok);
    assert(!check([{do:[caster,{...swap,unless:{cards:'brave'}}],np:[1]}]).ok);
    const branch={do:[caster],branches:[{if:{cards:'brave'},do:[other]}]};
    assert(!check([branch,{np:[1]}]).ok);
    assert(check([{...branch,otherwise:'wait'},{np:[2]}]).ok);
    assert(!check([{do:[caster]},{},{},{},{np:[2]}]).ok);
    assert(check([{do:[caster]},{},{},{},{},{do:[other],np:[2]}]).ok);
    assert(!check([only,{do:[caster]},{},{},{},{np:[3]}]).ok);
    assert(check([only,{do:[caster]},{},{},{},{},{np:[3]}]).ok);
    assert(!inspectMayall({...team,plan:{waves:[{turns:[{do:[caster]}]},{turns:[{np:[2]}]}]}}).ok);
    assert(!check([{do:[caster,{master:3,swap:[1,4]}],np:[1]}]).ok);
    assert(!check([{branches:Array(129).fill({do:[caster]})}]).ok);
    console.log('OK Mayall 5-turn seal, same-name replacement, exits, branches, optional skills, chain and NP picks.');
  }
  {
    // The borrowed attacker must act first. The same actions in a
    // different order seal the intended NP on this synthetic raid.
    const raidTurn=archer();
    const q=raidTurn.raw.quest;
    q.id=raidTurn.opts.quest.id=4000818;
    q.waves[0].enemies[0].ai=404450;
    q.waves[0].enemies[0].className='caster';
    raidTurn.raw.servants[raidTurn.ns[5]].className='rider';
    raidTurn.raw.rules.classes={rider:{caster:2000}};
    q.svtAis={404450:{waveStart:[{cond:'none',act:'skillId',skill:{id:94152220,functions:[
     {type:'addState',target:'enemyFull',team:'playerAndEnemy',buff:{type:'skillAfterFunctionMainOnly',vals:[3005,6026]},
     svals:[{Rate:5000,Turn:-1,Count:1,Value:94152221,Value2:1,ForceAddState:1,UnSubState:1}]}]}}]}};
    q.funcSkills={94152221:{id:94152221,functions:[
     {type:'addStateShort',target:'ptOtherFull',team:'playerAndEnemy',buff:{type:'donotNoble',vals:[3005,3020]},
     svals:[{Rate:5000,Turn:5,Count:-1,ForceAddState:1,UnSubState:1}]},
     {type:'subState',target:'ptOtherFull',team:'playerAndEnemy',traitVals:[6026],svals:[{Rate:5000,ForceSubState:1}]}]}};
    const start=solve(prepareJob(raidTurn.opts,raidTurn.table),raidTurn.raw).plans[0];
    assert(hasMayallSeal(q) && inspectMayall(start.team,{data:raidTurn.raw}).ok);
    assert(start.verified && start.reliable1T && start.npDamage===start.damage);
    assert(start.team.plan.waves[0].turns[0].do.some((s)=>s.swap));
    assert(start.details.some((s)=>s.includes('封印')));
    const missingEffect=structuredClone(raidTurn.raw);
    delete missingEffect.quest.funcSkills;
    assert(!hasMayallSeal(missingEffect.quest));
    assert(!inspectMayall(start.team,{data:missingEffect}).known);
    const unproven=solve(prepareJob({...raidTurn.opts,seconds:1},raidTurn.table),missingEffect);
    assert(unproven.warnings.some((s)=>s.includes('敌方开场')) && unproven.plans.every((p)=>!p.autoEligible));
    const {runAt}=await import('../_internal/ui/core/sim.js');
    const wrong=structuredClone(start.team);
    const acts=wrong.plan.waves[0].turns[0].do;
    const lead=acts.findIndex((s)=>s.skill);
    const early=acts.findIndex((s)=>s.skill?.[0]===2);
    assert.equal(acts[lead].skill[0],1);
    [acts[lead],acts[early]]=[acts[early],acts[lead]];
    const badTurn=runAt({team:wrong,settings:wrong.sim.units,data:{...raidTurn.raw,mc:raidTurn.raw.mcs['换人服']},dealt:true},'low').waves[0];
    assert(!badTurn.cleared && badTurn.turns[0].chain.some((x)=>x.skipped==='npSeal'));
    assert(!inspectMayall(wrong).ok);
    // A lethal T1 can hide a broken T2 from the replay. The declared
    // full flow must be inspected before a candidate can be approved.
    const invalid=structuredClone(start.team);
    invalid.plan.waves[0].turns.push({np:[2]});
    const corrupt=prepareJob({...raidTurn.opts,templates:[invalid],seconds:1,limit:15},raidTurn.table);
    assert.equal(corrupt.templates.length,1);
    const examined=solve(corrupt,raidTurn.raw);
    const blockedPlan=examined.plans.find((p)=>p.source==='本地队伍');
    assert(blockedPlan?.failed && blockedPlan.rate===0 && blockedPlan.team.eraSimulationFailed &&
      blockedPlan.warnings.some((s)=>s.includes('第 2 回合') && s.includes('封印')));
    assert(examined.plans.every((p)=>inspectMayall(p.team).ok ||
      (p.failed && !p.damagePass && p.team.eraSimulationFailed && !p.autoEligible)));
  }
  {
    // COST-constrained bench selection must preserve the swap buffer.
    const a=archer();
    const extra=(name,id,rarity,bond,lv,np)=>{
     const ref=a.ns[4];
     a.raw.servants[name]={...a.raw.servants[ref],name,id,rarity};
     a.opts.profile.battleServants.push({...a.opts.profile.battleServants[4],name,id,rarity,bond,lv,np});
    };
    for(const [k,v] of [[3,30],[4,40]])a.opts.profile.battleServants[k].lv=v;
    extra("零星",850,0,8,100,5);
    extra("低宝",851,4,8,80,2);
    extra("高宝",852,4,8,80,5);
    extra("七绊",853,1,7,110,5);
    extra("九绊",854,4,9,120,5);
    const pairs={72:['高宝','低宝'],63:['高宝','后排乙'],54:['后排乙','后排甲']};
    for (const budget of [72,63,54]){
     a.opts.profile.account.costMax=budget;
     const p=solve(prepareJob(a.opts,a.table),a.raw).plans[0];
     assert(p.reliable1T && p.cost===budget);
     assert.deepEqual(p.team.servants.slice(4),pairs[budget]);
     assert(!p.team.servants.includes('零星') && !p.team.servants.includes('九绊'));
    }
  }
  console.log('OK Mayall opening and sealed-NP refusal, reserve bond/level/NP order and COST fallbacks.');
  const protect={...structuredClone(opts),protectBond:true};
  protect.profile.battleServants[1].rarity=4;
  protect.profile.battleServants[1].bond=9;
  protect.profile.battleServants[2].bond=15;
  protect.exclude=[names[0]];
  protect.supports=[names[0],names[1],names[2],names[5]];
  const protectedJob=prepareJob(protect);
  assert.deepEqual(protectedJob.supports,protect.supports);
  assert.deepEqual(protectedJob.missingSupports,[names[5]]);
  assert.deepEqual(Object.keys(protectedJob.bond15Roster),[names[2]]);
  assert.deepEqual(Object.keys(protectedJob.roster),names.slice(3,5));
  assert.deepEqual(prepareJob({...protect,excludeSupports:[names[1]]}).supports,[names[0],names[2],names[5]]);
  assert.deepEqual(prepareJob({...protect,supports:[]}).supports,[]);
  assert(!Object.keys(prepareJob({...protect,profileReady:false}).bond15Roster).length);
  assert(!Object.keys(prepareJob({...protect,exclude:[names[2]]}).bond15Roster).length);
  const duplicate=structuredClone(protect);
  duplicate.profile.battleServants.push({...duplicate.profile.battleServants[2]});
  assert(!Object.keys(prepareJob(duplicate).bond15Roster).length);
  // Both helpers can give 50% NP; the Buster buff, not the Arts one, is
  // needed to clear with the own Buster attacker.
  const buffer=fixture(50000);
  for(const [i,u] of Object.values(buffer.raw.servants).entries()){
    if(i===0)u.skills[0].functions[0].svals[0].Value=5000;
    else if(i<5){u.skills=[];u.nps=[];}
    else {
      u.nps=[];
      const f=u.skills[0].functions[0];
      f.target='ptOne'; f.svals[0].Value=5000;
      u.skills[0].functions.push({type:'addState',target:'ptOne',team:'player',
        buff:{type:'upCommandall',self:[i===5?4001:4002]},svals:[{Rate:1000,Value:500,Turn:3,Count:-1}]});
    }
  }
  const assisted=solve(prepareJob({...buffer.opts,limit:1}),buffer.raw).plans[0];
  assert(assisted.autoEligible && assisted.reliable1T && assisted.borrowedMissing && !assisted.borrowedDealer);
  assert.equal(assisted.dealer,names[0]);
  assert.equal(assisted.support,names[6]);
  assert.equal(assisted.commandTrace[0][0].ready[0],100);
  for (const [rarity,bond] of [[4,9],[5,15]]) {
    const loan=fixture();
    const mine=loan.opts.profile.battleServants;
    Object.assign(mine[0],{rarity,bond});
    mine.push({...mine[1],id:106,name:names[5]});
    loan.raw.servants[names[0]].rarity=rarity;
    for (const unit of Object.values(loan.raw.servants).slice(1)) unit.nps=[];
    const p=solve(prepareJob({...loan.opts,protectBond:true,supports:[names[0]],limit:1}),loan.raw).plans[0];
    assert(p.reliable1T && p.autoEligible && p.borrowedDealer && !p.borrowedMissing && !p.bond15Count);
    assert.equal(p.team.servants[p.team.supportPlace-1],names[0]);
    assert.equal(p.team.servants.filter((n)=>n===names[0]).length,1);
  }
  for (const blocked of [[],[2],[1,2]]) {
    const trial=archer();
    trial.opts.protectBond=true;
    const {ns}=trial;
    for (const k of blocked) trial.opts.profile.battleServants[k].bond=15;
    const job=prepareJob(trial.opts,trial.table);
    assert.equal(job.costMax,54);
    assert(!JSON.stringify(job).includes('987654321') && !Object.hasOwn(job,'enemyHp'));
    const plan=solve(job,trial.raw).plans[0];
    assert(plan?.reliable1T && plan.verified && plan.borrowedDealer && plan.borrowedMissing && plan.cost===54);
    assert.equal(plan.support,ns[5]);
    // The quick opening and the general search may put different buffers
    // on the bench. Resolve skill slots against the live field after swap.
    const initial=plan.team.servants.slice(0,4);
    assert.equal(plan.team.supportPlace,1);
    assert.equal(initial[0],ns[5]);
    assert.deepEqual(initial.slice(1).sort(),ns.slice(0,3).sort());
    assert.equal(plan.team.master.equip,'换人服');
    const turn=plan.team.plan.waves[0].turns[0];
    const field=initial.slice(), helpers=new Set();
    assert.equal(turn.do.filter(s=>s.swap).length,1);
    for (const step of turn.do) {
      if (step.swap) {
        const [from,reserve]=step.swap;
        assert(step.master===3 && [2,3].includes(from) && reserve===1);
        [field[from-1],field[3]]=[field[3],field[from-1]];
      }
      if (!step.skill) continue;
      const [pos,num]=step.skill;
      assert(pos>=1 && pos<=3);
      const caster=field[pos-1];
      const fx=trial.raw.servants[caster].skills[num-1].functions;
      assert(fx.length);
      if (fx.some(f=>f.target==='ptOne')) assert.equal(step.target,1);
      if (pos!==1) helpers.add(caster);
    }
    assert.deepEqual([...helpers].sort(),ns.slice(0,3).sort());
    assert.deepEqual(turn.np,[1]);
    assert(plan.commandTrace[0][0].ready[0]>=100 && plan.npDamage>=300000);
    assert.deepEqual(plan.bond15Slots,blocked.map(k=>initial.indexOf(ns[k])+1).sort((a,b)=>a-b));
    assert.equal(plan.bond15Count,blocked.length);
    assert.equal(plan.autoEligible,!blocked.length);
    assert.equal(Boolean(plan.team.eraReviewRequired),!!blocked.length);
    assert.deepEqual(plan.team.run,{times:1,apples:[]});
    assert(!/spell|quartz|revive/.test(JSON.stringify(plan.team)));
  }
  // Same synthetic roster, the full 5,401,192 HP used for the documented
  // encounter. Neither an obsolete UI override nor the map may lower it.
  const boss=archer();
  boss.opts.protectBond=true;
  boss.raw.quest.waves[0].enemies[0].hp=5401192;
  boss.opts.profile.battleServants[2].bond=15;
  const hardBoss=solve(prepareJob({...boss.opts,seconds:1,limit:4},boss.table),boss.raw);
  assert(hardBoss.plans.length && hardBoss.plans.every((p)=>!p.verified && !p.autoEligible &&
    !p.bond15Count && p.remainingHp>0 && p.team.eraSimulationFailed));
  assert.equal(boss.raw.quest.waves[0].enemies[0].hp,5401192);
  const lower=archer();
  lower.opts.protectBond=true;
  lower.opts.profile.battleServants[2].bond=15;
  lower.raw.quest.waves[0].enemies[0].hp=180000;
  const stages=[];
  const regular=solve(prepareJob(lower.opts,lower.table),lower.raw,(m)=>stages.push(m.stage));
  assert(regular.plans[0].reliable1T && !regular.plans[0].bond15Count && !stages.some((s)=>s.includes('15 绊')));
  const multiRoster=archer();
  multiRoster.opts.protectBond=true;
  multiRoster.opts.profile.battleServants[2].bond=15;
  multiRoster.raw.quest.waves.push({...structuredClone(multiRoster.raw.quest.waves[0]),wave:2});
  const multiPlans=solve(prepareJob({...multiRoster.opts,seconds:1},multiRoster.table),multiRoster.raw);
  assert(multiPlans.plans.every((p)=>p.bond15Count===0));
  console.log('OK automatic missing support, class and colour, Order Change, real HP source, COST, safe 0/1/2 bond-15 tiers.');
  // A friend dealer carries the borrowed CE. An own CE belongs to the own
  // servant that actually deals the NP damage, never automatically to slot 1.
  const members = [{own:true,name:names[0],settings:{}}, {own:true,name:names[1],settings:{}},
    {own:false,name:names[5],settings:{}}];
  const borrowed = inputOfParty(raw, {members, dealer:names[5], ce:{name:'own-ce'}, supportCe:{name:'support-ce'}});
  assert.equal(borrowed.settings[2].ce.name, 'support-ce');
  assert.equal(borrowed.settings[0].ce, undefined);
  assert.equal(borrowed.settings[1].ce, undefined);
  const ownAtTwo = inputOfParty(raw, {members, dealer:names[1], ce:{name:'own-ce'}, supportCe:null});
  assert.equal(ownAtTwo.settings[1].ce.name, 'own-ce');
  assert.equal(ownAtTwo.settings[0].ce, undefined);
  assert.equal(ownAtTwo.settings[2].ce, undefined);
  const controls = structuredClone(opts);
  const { battleServants: list } = controls.profile;
  controls.expectedAccount = controls.profile.accountId = 'not-for-worker';
  controls.profile.dump = { server: 'CH', file: 'not-for-worker' };
  controls.profile.account = { name: 'not-for-worker' };
  list[0].bond = 15;
  list[1].rarity = 4;
  list[1].bond = 9;
  list[2].bond = 11;
  list[2].bondCap = 11;
  list[3].storage = true;
  list[4].bond = 9;
  controls.roster = { unrelated: { level: 120 } };
  controls.profile.ces = [{ name: 'mixed', n:2, mlb:1, id:9400340 }];
  const unrestricted=prepareJob({...controls,bond15:[names[0]]});
  assert.deepEqual(Object.keys(unrestricted.roster),[names[0],names[1],names[2],names[4]]);
  assert.equal(unrestricted.stats.excludedBond,0);
  assert.equal(prepareJob({...controls,exclude:[names[0]]}).stats.owned,3);
  controls.protectBond=true;
  const filtered = prepareJob(controls);
  assert.deepEqual(filtered.stats, { excludedBond: 3, excludedStorage: 1, owned: 1, supports: 2 });
  assert.equal(filtered.ownCes[0].ceMlb, false);
  assert.equal(JSON.stringify(filtered).includes('not-for-worker'), false);
  assert.deepEqual(Object.keys(filtered.roster), [names[4]]);
  assert.equal(prepareJob({...controls,profileReady:false}).trusted, false);
  assert.equal(prepareJob({...opts,expectedAccount:null}).trusted,false);
  assert.equal(prepareJob({...opts,snapshot:undefined}).trusted,false);
  assert.equal(prepareJob({...opts,snapshot:{...opts.snapshot,revision:'next'}}).trusted,false);
  assert.equal(prepareJob({...opts,profile:{...opts.profile,dump:{at:'2000-01-01T00:00:00'}}}).trusted,false);
  for (const at of ['2000-01-01T00:00:00','2099-01-01T00:00:00','invalid']) {
    assert.equal(prepareJob({...opts,snapshot:{...opts.snapshot,at},profile:{...opts.profile,battleAt:at}}).trusted,false);
  }
  assert(!JSON.stringify(prepareJob(opts)).includes('synthetic-revision'));
  assert.equal(prepareJob({...opts,expectedAccount:null,profile:{battleServants:list}}).trusted,false);
  assert.equal(prepareJob({...controls,roster:{[names[4]]:{bondLevel:15}}}).stats.owned, 0);
  assert.equal(prepareJob({...controls,bond15:[names[4]]}).stats.owned, 0);
  assert.throws(() => prepareJob({ ...controls, expectedAccount:'changed' }), /账号/);
  assert.throws(() => prepareJob({ ...controls, server:'JP' }), /服务器/);
  assert.throws(() => prepareJob({ ...controls, quest:null }), /关卡/);
  const ok = [{turns:[{ do:[{skill:[1,1]}], np:[1] }]}];
  assert.deepEqual(safeWaves(ok), ok);
  for (const malicious of [
    { spell:'np',target:1 }, { revive:true }, { quartz:1 }, { skill:[1,1],option:{dialog:'buttons3',pick:1,key:'private'} },
    { master:2, swap:[1,7] }, { enemy:9 }, {skill:[1,0]}, {target:1},
  ]) assert.equal(safeWaves([{turns:[{do:[malicious]}]}]), null);
  assert.equal(safeWaves([{turns:[{chain:['card:1:buster:crit']}]}]), null);
  assert.equal(safeWaves([{turns:[{cards:{order:['quartz']}}]}]), null);
  assert.equal(safeWaves([{turns:[{branches:[{do:[{spell:'np'}]}]}]}]), null);
  assert.equal(safeWaves([{turns:[{np:[1,1]}]}]), null);
  assert.equal(safeWaves([{turns:[{repeat:true}]}]), null);
  assert.equal(safeWaves([{turns:[{do:[{skill:[1,1],option:{dialog:'buttons2',pick:3}}]}]}]), null);
  const tpl = { server:'CH', quest:opts.quest, supportPlace:1, support:{servant:names[5]},
    servants:[names[5], ...names.slice(0,5)],run:{apples:['quartz']},plan:{waves:ok} };
  const templates = [tpl, {...tpl,eraReviewRequired:true}, {...tpl,quest:{id:1}}, {...tpl,server:'JP'},
    {...tpl,servants:[names[5],names[0],names[0]]}, {...tpl,name:'枪柱α·双斯卡蒂·助战剑美杜莎'}];
  const job = prepareJob({...opts,templates});
  assert.equal(job.templates.length,1);
  assert.equal(JSON.stringify(job).includes('quartz'),false);
  const grand = prepareJob({...opts,supportSettings:{grand:true},templates:[
    {...tpl,support:{servant:names[5],grand:{normal:'增伤',bond:'羁绊',reward:'奖励',bondType:'np50'}}}
  ]});
  assert.deepEqual(grand.params.ces, ['增伤','羁绊','奖励']);
  assert.equal(grand.templates[0].extra[0].mode,'np50');
  const result = solve(job,raw);
  assert(result.plans[0]?.verified && result.plans[0]?.turns === 1);
  assert.equal(result.plans[0].rate,1);
  assert.equal(new Set(result.plans.filter((p) => p.verified).map((p) => p.support)).size,2);
  assert(result.plans.some((p) => p.source === '本地队伍'));
  assert(result.plans.some((p) => p.autoEligible));
  // With equal synthetic damage and both cores certified, the borrowed dealer
  // is preferred and the title names the actual NP attacker.
  assert(result.plans[0].autoEligible && result.plans[0].borrowedDealer);
  assert.equal(result.plans[0].dealer, result.plans[0].support);
  assert(result.plans[0].title.startsWith('1T · ' + result.plans[0].dealer));
  assert(result.plans.some((p) => p.verified && !p.borrowedDealer));
  const ce = { name:'主仓礼装', n:1, mlb:1, lv:100, id:9400340, rarity:5 };
  const wear = { ...tpl, ces:[null,ce.name,null,null,null,null] };
  const ceJob = (battleCes) => prepareJob({...opts,ce,templates:[wear],profile:{...opts.profile,ces:[ce],battleCes}});
  const cd = {...raw,ces:{[ce.name]:{id:ce.id,atkGrowth:[0],hpGrowth:[0],skills:[]}}};
  const stored = ceJob([]);
  assert(stored.missingRequestedCe && !stored.params.ces.length && !stored.templates.length);
  assert(solve(stored,cd).plans.every((p)=>!p.autoEligible && p.team.eraReviewRequired));
  const unconfirmed = solve(ceJob(undefined),cd).plans.find((p)=>p.source==='本地队伍');
  assert(unconfirmed && !unconfirmed.autoEligible && unconfirmed.warnings.some((w)=>w.includes('存放位置')));
  const present = ceJob([{...ce,lv:18,mlb:0}]);
  assert.equal(present.ownCes[0].ceLevel,18);
  assert(!present.ownCes[0].ceMlb);
  assert(solve(present,cd).plans.some((p)=>p.source==='本地队伍' && p.autoEligible));
  for (const p of result.plans) {
    const t = p.team;
    assert.equal(t.format,'witchalice.team');
    assert.equal(t.version,1);
    assert.deepEqual(t.run,{times:1,apples:[]});
    assert.equal(t.support.limitRefresh,false);
    assert(t.support.checkSkills && t.support.checkLevel && t.support.checkNp);
    assert.equal(t.sim.units[t.supportPlace-1].level,120);
    assert.equal(t.sim.units[t.supportPlace-1].np,5);
    assert(!/spell|quartz|revive|not-for-worker/.test(JSON.stringify(t)));
  }
  assert.equal(solve(prepareJob({...opts,costMax:1}),raw).plans.length,0);
  const preview=solve(prepareJob({...opts,profileReady:false,limit:1}),raw).plans[0];
  assert(!preview.autoEligible && preview.team.eraReviewRequired===true);
  assert.throws(() => solve(job,{...raw,quest:{...raw.quest,id:999}}),/关卡/);
  assert.throws(() => solve(job,{...raw,quest:{...raw.quest,war:999}}),/关卡/);
  assert.throws(() => solve(job,{...raw,quest:{...raw.quest,id:null}}),/关卡/);
  for(const partial of [
    {boards:[{id:777,classId:1,squares:[]}]},
    {quest:{...raw.quest,waves:[{...raw.quest.waves[0],fieldMissing:[555]}]}},
    {quest:{...raw.quest,restrictions:[{type:'activeGrandBoard',range:'equal',vals:[777]}]}},
  ]) {
    const uncertain = solve({...job, limit:1},{...raw,...partial});
    assert(uncertain.plans.length && uncertain.plans.every((p)=>!p.verified && !p.autoEligible && p.team.eraReviewRequired));
  }
  const delayed = fixture(72000);
  for (const u of Object.values(delayed.raw.servants).slice(1)) u.skills[0].start=Array(10).fill(1);
  const fallback = solve(prepareJob({...delayed.opts,seconds:3}),delayed.raw);
  assert(fallback.plans.some((p) => p.turns > 1 && p.verified && !p.autoEligible && p.warnings.some((s)=>s.includes('存活'))));
  const multi = fixture();
  multi.raw.quest.waves.push(...[2,3].map((wave)=>({...structuredClone(multi.raw.quest.waves[0]),wave})));
  const three = solve(prepareJob({...multi.opts,limit:1}),multi.raw);
  assert(three.plans[0].verified);
  assert.deepEqual(three.plans[0].waveTurns,[1,1,1]);
  assert.deepEqual(recoverySpreads(multi.raw.quest.waves,2,[0,2])[0],[1,0,1]);
  assert.deepEqual(three.plans[0].enemyWaves,[]);
  assert.equal(three.plans[0].deals,60);
  assert(three.plans[0].npWavesOnly);
  const unavailable=structuredClone(opts);
  unavailable.supports=[names[5]];
  unavailable.profile.battleServants=unavailable.profile.battleServants.slice(0,1);
  unavailable.templates=[{...tpl,servants:[names[5],names[0]],plan:{waves:[{turns:[{do:[{skill:[1,1]}],np:[1,2]}]}]}}];
  const incomplete=prepareJob({...unavailable,seconds:1,limit:15});
  const bad=solve(incomplete,raw).plans.filter((p)=>p.source==='本地队伍');
  assert.equal(bad.length,1);
  assert.match(bad[0].verdict,/指令未能执行/);
  // First NP kills, but the card selection screen cannot accept the
  // uncharged second NP. A damage-only replay counted all deals as clears.
  assert.equal(bad[0].rate,0);
  assert(bad[0].warnings.some((s)=>s.includes('组发牌未能执行')));
  assert(bad.every(p=>!p.verified && !p.autoEligible && p.team.eraReviewRequired && p.warnings.some(w=>w.includes('0% NP'))));
  assert(bad.every(p=>!p.damagePass && p.team.eraSimulationFailed));
  const reviewable = fallback.plans.find((p)=>p.verified && !p.autoEligible);
  assert(reviewable && reviewable.damagePass && !reviewable.team.eraSimulationFailed);
  const {commandTrace,relayPlans,relayParties,commandOdds}=await import('../_internal/ui/core/smart/relay.js');
  const words=unavailable.templates[0].plan.waves;
  const demo=[{turns:[{start:{gauges:[0,0,0]},steps:[{gauges:[100,0,0]}],
    chain:[{kind:'np',place:1},{kind:'np',place:2,low:true,needed:false}]}]}];
  assert.match(commandTrace(words,demo).errors[0],/2 号位选卡时仅有 0% NP/);
  const {inputOf,poolOf}=await import('../_internal/ui/core/finder.js');
  const finalWave=structuredClone(multi.raw);
  finalWave.quest.waves[2].enemies[0].hp=72000;
  const front=relayParties(job,finalWave,poolOf(finalWave,job).pool)[0];
  const input=inputOf(finalWave,front);
  const variants=relayPlans(input,[0,0,1]);
  assert.equal(variants.length,12);
  for (const delay of [0,1]) {
    const waves=variants.find((v)=>v[2].turns[delay].np);
    assert.deepEqual(safeWaves(waves),waves);
    assert.deepEqual(waves.map((w)=>w.turns.length),[1,1,2]);
    assert.equal(new Set(waves.flatMap((w)=>w.turns.flatMap((t)=>t.np??[]))).size,3);
    const cards=waves[2].turns[1-delay];
    assert(!cards.do && cards.cards==='colour:buster' && cards.chain.length===3);
    assert(cards.chain.every((c)=>/^card:[1-3]$/.test(c)));
    input.team.plan={waves};
    const replay=commandOdds(input,60);
    assert.equal(replay.missed,0);
    assert.equal(replay.all,1);
  }
  assert.equal(relayPlans(input,[1,1,1]).length,0);
  const failedFirst = structuredClone(multi);
  failedFirst.raw.quest.waves[0].enemies[0].hp=9999999;
  const early=solve(prepareJob({...failedFirst.opts,seconds:1,limit:1}),failedFirst.raw).plans[0];
  assert.equal(early.reached,1);
  assert.equal(early.sampleTurns.length,1);
  assert(early.details.some((x)=>x.includes('未计入伤害')) && !early.verified && !early.autoEligible);
  const cardOnly = fixture(45000);
  for(const u of Object.values(cardOnly.raw.servants)) {u.skills=[];u.nps=[];}
  const reserve = solve(prepareJob(cardOnly.opts),cardOnly.raw);
  assert(reserve.plans.some((p)=>p.turns>1 && p.verified && !p.autoEligible));
  // The first 60 deals all look like a 1T clear. The first hand on deal
  // 101 has no Buster cards, leaving 6,090 HP. A second turn clears it.
  const mixed=mixedCards(fixture(20000));
  const mixedJob=prepareJob({...mixed.opts,seconds:3,limit:6});
  const hands=solve(mixedJob,mixed.raw).plans;
  const short=hands.find((p)=>p.turns===1);
  assert(short && short.deals===180 && short.rate===179/180);
  assert(!short.verified && !short.autoEligible && short.team.eraReviewRequired);
  assert(short.warnings.some((s)=>s.includes('第 101 组') && s.includes('6090 HP')));
  assert.equal(hands[0].turns,2);
  assert(hands[0].verified && hands[0].deals===180 && hands[0].rate===1 && hands[0].fullDeal===101);
  assert(!hands[0].autoEligible && hands[0].team.eraReviewRequired && hands[0].sampleTurns[0]===1);
  const unused=hands.find((p)=>p.turns===3);
  assert(unused && !unused.verified && !unused.fullDeal && unused.warnings.some((s)=>s.includes('提前清场')));
  const easy=mixedCards(fixture(11000));
  const sampled=solve(prepareJob({...easy.opts,limit:1}),easy.raw).plans[0];
  assert(sampled.verified && sampled.turns===1 && sampled.deals===180 && sampled.rate===1);
  assert(!sampled.autoEligible && sampled.team.eraReviewRequired && sampled.verdict.includes('抽样'));
  assert(result.plans.some((p)=>p.turns===1 && p.autoEligible && p.deals===60));
  const {breakBars}=await import('../_internal/ui/core/smart/relay.js');
  const bars=withBars(fixture(),[[70000,19000,70000,70000]]);
  const barJob=prepareJob({...bars.opts,seconds:2,limit:1});
  const fight=solve(barJob,bars.raw).plans[0];
  assert.equal(fight.source,'多血条接力');
  assert(fight.verified && fight.rate===1 && !fight.autoEligible && fight.team.eraReviewRequired);
  assert.deepEqual(fight.waveTurns,[4]);
  assert.deepEqual(fight.sampleTurns,[4]);
  assert.deepEqual(fight.team.plan.waves[0].turns.map((t)=>!!t.np),[true,false,true,true]);
  assert(fight.warnings.some((s)=>s.includes('破条')) && fight.warnings.some((s)=>s.includes('存活')));
  assert(fight.details.some((s)=>s.includes('70000 → 19000 → 70000 → 70000')));
  const starting=structuredClone(bars.raw.quest);
  starting.waves[0].enemies[0].shiftPosition=0;
  assert.deepEqual(breakBars(starting).bars,[[19000,70000,70000]]);
  starting.waves[0].enemies[0].dispBreakShift=1;
  assert.deepEqual(breakBars(starting).bars,[[70000,70000]]);
  starting.waves[0].enemies.push({...starting.waves[0].enemies[0],deckId:3});
  assert.deepEqual(breakBars(starting),{bars:null,minimum:[2]});
  // Real CN event data can place a change-deck copy of the same enemy in
  // decks.shift. It shares the npcId and stats but is not the next bar.
  const withChangeDeck=structuredClone(bars.raw.quest);
  withChangeDeck.waves[0].decks.shift.push({...withChangeDeck.waves[0].decks.shift[0],deck:'change'});
  assert.deepEqual(breakBars(withChangeDeck).bars,[[70000,19000,70000,70000]]);
  const noBattery=withBars(fixture(),[[19000,19000,19000,19000]]);
  for (const u of Object.values(noBattery.raw.servants)) u.skills=[];
  const ordinary=solve(barJob,noBattery.raw).plans[0];
  assert(ordinary.verified && ordinary.rate===1 && !ordinary.autoEligible && ordinary.team.eraReviewRequired);
  assert(ordinary.team.plan.waves[0].turns.every((t)=>!t.np && !t.do && t.cards==='brave-chain'));
  const pinned={...tpl,plan:{waves:[{turns:Array.from({length:4},()=>({
    cards:'brave-chain',chain:Array(3).fill('card:1:buster:stars')
  }))}]}};
  const prior=solve(prepareJob({...noBattery.opts,templates:[pinned],limit:6}),noBattery.raw)
    .plans.find((p)=>p.source==='本地队伍');
  assert(prior && !prior.verified && !prior.autoEligible && prior.team.eraReviewRequired);
  assert(prior.warnings.some((s)=>s.includes('出牌顺序')));
  assert.deepEqual(prior.team.plan,pinned.plan);
  for (const mutate of [
    (w)=>{delete w.decks;},
    (w)=>w.decks.shift.splice(1,1),
    (w)=>w.decks.shift.push({...w.decks.shift[0]}),
    (w)=>{w.decks.shift[0].hp=0;},
    (w)=>{w.decks.shift[0].className=null;},
    (w)=>{w.enemies[0].shiftPosition=99;},
    (w)=>{w.enemies[0].shift=[null];},
  ]) {
    const bad=structuredClone(bars.raw);
    mutate(bad.quest.waves[0]);
    const blocked=solve(barJob,bad);
    assert(!blocked.plans.length && !blocked.bench.length && blocked.stats.checked===0);
    assert(blocked.warnings.some((s)=>s.includes('第 1 波血条资料')));
  }
  const over=solve(barJob,withBars(fixture(),[Array(7).fill(19000)]).raw);
  assert(!over.plans.length && over.warnings.some((s)=>s.includes('超过六条血')));
  const tough=solve(barJob,withBars(fixture(),[[70000,19000,70000,9999999]]).raw);
  assert(tough.plans.length && tough.plans.every((p)=>!p.verified && !p.autoEligible && p.team.eraReviewRequired));
  const hard = fixture(9999999);
  const failed = solve(prepareJob({...hard.opts,seconds:1}),hard.raw);
  assert(failed.plans.length && failed.plans.every((p) => !p.verified && !p.autoEligible && p.remainingHp>0));
  console.log('OK filtering, isolated templates, prohibitions, real solver 1T + two supports, multi-turn, no-clear, COST, stale account.');

  // Exercise the actual ES module worker over its structured-clone boundary.
  let stopped = 0;
  global.Worker = class {
    constructor(url) {
      const bridge=`import {parentPort} from 'node:worker_threads';
        globalThis.self={postMessage: (m) => parentPort.postMessage(m)};
        await import(${JSON.stringify(url.href)});
        parentPort.on('message', data => self.onmessage({data}));`;
      this.thread = new Thread(new URL('data:text/javascript,'+encodeURIComponent(bridge)));
      this.thread.on('message',data=>this.onmessage({data}));
      this.thread.on('error',err=>this.onerror(err));
    }
    postMessage(msg) {
      assert(!JSON.stringify(msg).includes('not-for-worker'));
      this.thread.postMessage(msg);
    }
    terminate() { stopped++; this.thread.terminate(); }
  };
  const calls = [];
  const call = async (name, body) => {
    calls.push(name);
    assert(!JSON.stringify(body).includes('not-for-worker'));
    if (name==='resources.table') return {};
    if (name==='sim.pool') return {...raw, account:{name:'not-for-worker'}};
    if (name==='era.plan.check') return {valid:true,server:'CH'};
    throw new Error('unexpected '+name);
  };
  const verified = await suggestTeams({...opts,limit:1},{call});
  assert(verified.plans[0].verified);
  assert.deepEqual(calls,['resources.table','sim.pool','era.plan.check']);
  const stale = await suggestTeams({...opts,limit:1},{call:(name,body)=>name==='sim.pool'?{...raw,stale:true}:call(name,body)});
  assert(!stale.plans[0].verified && stale.plans[0].damagePass && !stale.plans[0].autoEligible && stale.plans[0].team.eraReviewRequired===true);
  assert.match(stale.plans[0].verdict,/待核实/);
  const blocked=await suggestTeams({...opts,limit:1},{call:(name,body)=>name==='era.plan.check'?{valid:false}:call(name,body)});
  assert(!blocked.plans.length && blocked.stats.rejected>0);
  const abort = new AbortController();
  await assert.rejects(suggestTeams(opts,{call,signal:abort.signal,onProgress:({progress})=>{
    if (progress>=0.06) abort.abort();
  }}), {name:'AbortError'});
  await assert.rejects(suggestTeams(opts,{call,signal:abort.signal}),{name:'AbortError'});
  assert.equal(stopped,4);
  const only=archer();
  only.opts.profile.battleServants=only.opts.profile.battleServants.slice(0,3);
  only.opts.profile.battleServants.forEach((s)=>s.bond=15);
  only.raw.quest.waves[0].enemies[0].hp=175000;
  const cappedOnly=await suggestTeams({...only.opts,protectBond:true,table:only.table},{call:async(name,body)=>{
    if(name==='sim.pool') return only.raw;
    assert.equal(name,'era.plan.check');
    assert(body.data.eraReviewRequired);
    return {valid:true,server:'CH'};
  }});
  assert.equal(cappedOnly.plans[0].bond15Count,1);
  assert(cappedOnly.plans[0].reliable1T && !cappedOnly.plans[0].autoEligible);
  assert.equal(stopped,5);
  console.log('OK real worker, cancellation, schema rejection, read-only API and data minimization.');
  if (process.env.SMART_POOL) {
    const data = JSON.parse(fs.readFileSync(process.env.SMART_POOL,'utf8').replace(/^\uFEFF/,''));
    const names = Object.keys(data.servants);
    const active = [503900,901400,2800100,604200,500800].map((id)=>names.find((n)=>data.servants[n].id===id)).filter(Boolean);
    const profile = { accountId:opts.expectedAccount,
      battleServants:active.map((name) => ({...opts.profile.battleServants[0],name,id:data.servants[name].id})),ces:[] };
    const options = {...opts,profile,quest:{id:data.quest.id,war:data.quest.war},supports:names.filter((n)=>[105600,700600].includes(data.servants[n].id)),
      supportSettings:{level:120,np:5,grand:true},supportCe:{name:'黑之圣杯',id:9400480},mcs:Object.keys(data.mcs),seconds:4};
    const got = solve(prepareJob(options),data);
    assert(got.plans.length && got.plans.every((p)=>p.damage>0 && p.rate>=0 && p.rate<=1));
    console.log('OK optional local quest pool with synthetic roster.',got.stats.checked,'tested',got.plans.filter((p)=>p.verified).length,'passed simulation.');
  }
}

if (require.main===module) main().catch((error)=>{console.error(error);process.exitCode=1;});
