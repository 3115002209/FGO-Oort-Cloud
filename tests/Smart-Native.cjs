// Real ES module worker, native team decoder and battle decisions. No emulator.
// The two game quests come from bundled offline assets. Ownership is synthetic.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {Worker: Thread} = require('node:worker_threads');
const path = require('node:path');
const {fixture,mixedCards,withBars} = require('./Smart.cjs');
const root = path.resolve(__dirname,'..');

const native = String.raw`
import sys, json
from pathlib import Path
def offline(event,args):
    if event in ('socket.connect','socket.bind','socket.getaddrinfo','subprocess.Popen','os.startfile','os.system'):
        raise RuntimeError('Blocked by offline test')
sys.addaudithook(offline)
sys.path.insert(0,str(Path.cwd()/'tests'))
from Preview import preview
req=json.load(sys.stdin)
with preview() as (_,app,base):
    assert not app.store.snapshot()['devices']
    result=app.call(req['method'],req['body'])
    if req['method']=='era.plan.check':
        from witchalice.battle.decide import Memory,decide
        from witchalice.battle.state import TurnState,Card,Attack,CommandSpell,NP,Cards,Skill,Enemy,MasterSkill,Swap
        team=req['body']['data']
        assert team['run']==dict(times=1,apples=[])
        parsed=app._asked_team('synthetic.json',team)
        if any((u or {}).get('panelAtk') for u in team.get('sim',{}).get('units',[])):
            assert parsed.extra.get('eraReviewRequired') is True
            assert parsed.extra['sim']['units']==team['sim']['units']
        plan=parsed.plan
        memory=Memory()
        actions=0
        counter=0
        sizes=[]
        total=len(team['plan']['waves'])
        for wave,w in enumerate(team['plan']['waves'],1):
            sizes.append(len(w['turns']))
            assert len(plan.waves[wave-1])==sizes[-1]
            for index,t in enumerate(w['turns']):
                counter+=1
                expected=plan.turn(wave,index)
                assert len(expected.do)==len(t.get('do',[]))
                # Check the parser first. For a passing worker result repeat with
                # the actual simulated gauges before/after the native skills.
                trace=req.get('trace')
                gauges=trace[wave-1][index] if trace else dict(start=[100]*3,ready=[100]*3)
                args=dict(wave=(wave,total),turn=counter,alive=(True,)*3,np=tuple(gauges['start']),skills_ready=(True,)*12)
                before=decide(TurnState(**args),plan,memory)
                assert memory.wave==wave and memory.index==index
                assert any(isinstance(a,Attack) for a in before)
                if trace:
                    written=t.get('do',[])
                    assert len(before)==len(expected.do)+1+sum('swap' in step for step in written)
                    assert all(gauges['ready'][n-1]>=100 for n in expected.np)
                    emitted=iter(before)
                    for step in written:
                        action=next(emitted)
                        if 'skill' in step:
                            assert isinstance(action,Skill)
                            assert [action.servant,action.skill]==step['skill'] and action.target==step.get('target')
                        if 'master' in step:
                            assert isinstance(action,MasterSkill) and action.skill==step['master'] and action.target==step.get('target')
                        if 'swap' in step:
                            change=next(emitted)
                            assert isinstance(change,Swap) and [change.front,change.back]==step['swap']
                        if 'enemy' in step:
                            assert isinstance(action,Enemy) and action.enemy==step['enemy']
                    assert isinstance(next(emitted),Attack) and next(emitted,None) is None
                args['np']=tuple(gauges['ready'])
                hand=tuple(Card(i,1+(i-1)%3,'buster') for i in (1,2,3,4,5))
                if gauges.get('dealt'):
                    hand=tuple(Card(i,owner,colour,'weak',crit) for i,(owner,colour,crit) in enumerate(gauges['dealt'],1))
                after=decide(TurnState(**args,cards=hand),plan,memory)
                assert not any(isinstance(a,CommandSpell) for a in before+after)
                assert [a.servant for a in after if isinstance(a,NP)]==list(expected.np)
                assert sum(len(a.slots) if isinstance(a,Cards) else int(isinstance(a,NP)) for a in after)==3
                if gauges.get('dealt'):
                    chain=[]
                    for action in after:
                        if isinstance(action,NP):
                            chain.append(action.servant)
                        if isinstance(action,Cards):
                            chain.extend([[hand[s-1].owner,hand[s-1].colour] for s in action.slots])
                    assert chain==gauges['picks'],(wave,index,chain,gauges['picks'])
                actions+=len(before)+len(after)
        result.update(sizes=sizes,actions=actions)
    assert not app.store.snapshot()['devices']
    print(json.dumps(result,ensure_ascii=False,separators=(',',':')))
`;

function local(method,body,trace) {
  assert(['era.plan.check','sim.pool','resources.table'].includes(method));
  const p=spawnSync(path.join(root,'runtime','python.exe'),['-I','-B','-S','-X','utf8','-c',native],{
    cwd:root,windowsHide:true,input:JSON.stringify({method,body,trace}),encoding:'utf8',timeout:30000,maxBuffer:64*1024*1024});
  assert.equal(p.status,0,p.stderr||String(p.error));
  return JSON.parse(p.stdout);
}
let workers=0;
global.Worker=class {
  constructor(url) {
    const code=`import {parentPort} from 'node:worker_threads';
      globalThis.self={postMessage:m=>parentPort.postMessage(m)};
      await import(${JSON.stringify(url.href)});
      parentPort.on('message',data=>self.onmessage({data}));`;
    this.child=new Thread(new URL('data:text/javascript,'+encodeURIComponent(code)));
    this.child.on('message',(data)=>this.onmessage({data}));
    this.child.on('error',(e)=>this.onerror(e));
  }
  postMessage(msg){this.child.postMessage(msg);}
  terminate(){workers++; this.child.terminate();}
};

function scenario(hp=32000) {
  const {raw,opts}=fixture(hp);
  const ids=[503900,901400,2800100,604200,500800,700600,105600];
  const names=['斯卡哈·斯卡蒂','斯卡哈·斯卡蒂(Ruler)','奥伯龙','光之高扬斯卡娅','梅林','坂田金时','美杜莎(Saber)'];
  raw.servants=Object.fromEntries(Object.values(raw.servants).map((s,i)=>[names[i],{...s,id:ids[i],name:names[i]}]));
  opts.profile.battleServants.forEach((s,i)=>Object.assign(s,{name:names[i],id:ids[i]}));
  Object.assign(opts,{table:{},limit:1,seconds:4,supports:names.slice(5)});
  return {raw,opts};
}

async function main() {
  const {suggestTeams}=await import('../_internal/ui/core/smart/index.js');
  const {runAt,mulberry32}=await import('../_internal/ui/core/sim.js');
  const {commandTrace}=await import('../_internal/ui/core/smart/relay.js');
  const {Battle}=await import('../_internal/ui/core/sim/battle.js');
  async function run(label,opts,raw=null) {
    let decoded;
    const res=await suggestTeams(opts,{call:async(method,body)=>{
      if(method==='sim.pool') return raw ?? local(method,body);
      assert.equal(method,'era.plan.check');
      return decoded=local(method,body);
    }});
    const p=res.plans[0];
    assert(p,label+' returned no plans '+JSON.stringify(res.warnings));
    assert.deepEqual(decoded.sizes,p.waveTurns);
    assert(!Object.hasOwn(p.team.quest,'phase'));
    assert(decoded.actions>=2*p.turns);
    assert.equal(p.turns,p.waveTurns.reduce((a,b)=>a+b,0));
    if (p.verified) {
      let trace=structuredClone(p.commandTrace);
      if (raw) {
        // Synthetic saber vs lancer fixtures only. Hand, order, targets and
        // charge are all from the exported team. Ignore automatic Extra.
        const chances=new Map(),original=Battle.prototype.critChances;
        let play;
        try {
          // Both scorers must see the same per-card crit percentages. The
          // simulator normally keeps only those of the selected three.
          Battle.prototype.critChances=function(cards) {
            const result=original.call(this,cards);
            if (cards.length===5) chances.set(this.at.w+'-'+this.at.k,result.chance.map((c)=>Math.round(c*100)));
            return result;
          };
          const seed=p.fullDeal;
          assert(seed>0);
          play=runAt({team:p.team,data:raw,settings:p.team.sim.units,dealt:true,
            rngFactory:()=>mulberry32(seed),crits:'roll',critSeed:7919+seed*104729},'low');
          assert(play.waves.every((w)=>w.cleared));
          assert.deepEqual(play.waves.map((w)=>w.turns.length),p.waveTurns);
          const complete=commandTrace(p.team.plan.waves,play.waves);
          assert.deepEqual(complete.errors,[]);
          if (p.sampleTurns.some((n,i)=>n!==p.waveTurns[i])) trace=complete.trace;
        } finally { Battle.prototype.critChances=original; }
        play.waves.forEach((wave,w)=>wave.turns.forEach((turn,k)=>{
          const gauges=trace[w][k];
          assert.deepEqual(gauges.start,turn.start.gauges.slice(0,3).map(Math.floor));
          gauges.dealt=turn.hand.map((card,i)=>[card.place,card.colour,chances.get(w+'-'+k)?.[i]??null]);
          gauges.picks=turn.chain.slice(0,3).map((hit)=>hit.kind==='np'?hit.place:[hit.place,hit.card]);
        }));
      }
      const actual=local('era.plan.check',{data:p.team},trace);
      assert.deepEqual(actual.sizes,p.waveTurns);
      assert.equal(actual.actions,decoded.actions);
    }
    console.log(label,p.waveTurns.join('+')+'T',decoded.actions+' native actions',res.stats.checked+' candidates',p.verdict);
    return p;
  }
  // Above the deterministic first hand's damage, so both follow-up
  // commands are actually reached in the gauge replay.
  const split=scenario(60000);
  for(const u of Object.values(split.raw.servants)){u.skills=[];u.nps=[];}
  split.raw.quest.waves.push({...structuredClone(split.raw.quest.waves[0]),wave:2});
  const slow=await run('Synthetic two-wave card follow-up',split.opts,split.raw);
  assert.deepEqual(slow.waveTurns,[2,2]);
  assert(slow.verified && !slow.autoEligible && slow.team.eraReviewRequired && slow.deals===60);
  assert.deepEqual(slow.enemyWaves,[1,2]);
  const rare=mixedCards(scenario(20000));
  const rescued=await run('Synthetic missed 1T with mixed colours',rare.opts,rare.raw);
  assert.deepEqual(rescued.waveTurns,[2]);
  assert.deepEqual(rescued.sampleTurns,[1]);
  assert(rescued.fullDeal===101 && rescued.rate===1 && rescued.deals===180 && rescued.verified);
  assert(!rescued.autoEligible && rescued.team.eraReviewRequired);
  const delayed=scenario(72000);
  for(const u of Object.values(delayed.raw.servants))u.skills[0].start=Array(10).fill(1);
  const followed=await run('Synthetic delayed NP',delayed.opts,delayed.raw);
  assert(followed.turns>1 && followed.verified && !followed.autoEligible);
  const [wait,fire]=followed.team.plan.waves[0].turns;
  assert(!(wait.np??wait.chain??[]).some(Number.isInteger));
  assert((fire.np??fire.chain??[]).some(Number.isInteger));
  assert(followed.commandTrace[0][0].ready.every((x)=>x<100));
  const relay=scenario();
  for(let wave=2;wave<=3;wave++)relay.raw.quest.waves.push({...structuredClone(relay.raw.quest.waves[0]),wave});
  const direct=await run('Synthetic independent NP waves',relay.opts,relay.raw);
  assert(direct.verified && direct.npWavesOnly && direct.enemyWaves.length===0);
  assert.deepEqual(direct.waveTurns,[1,1,1]);
  assert(direct.commandTrace.every(([t])=>t.ready.filter((g)=>g>=100).length===1));
  relay.raw.quest.waves[2].enemies[0].hp=72000;
  const cleanup=await run('Synthetic third-wave follow-up',relay.opts,relay.raw);
  assert.deepEqual(cleanup.waveTurns,[1,1,2]);
  assert.deepEqual(cleanup.enemyWaves,[3]);
  assert.deepEqual(cleanup.sampleTurns,[1,1,2]);
  assert(cleanup.verified && cleanup.rate===1 && !cleanup.autoEligible && cleanup.team.eraReviewRequired);
  assert(!cleanup.npWavesOnly);
  assert(cleanup.team.plan.waves[2].turns.some((t)=>t.cards==='brave-chain' || t.cards==='colour:buster'));
  const reserve=scenario();
  const wave=reserve.raw.quest.waves[0];
  wave.enemies.push({...wave.enemies[0],deckId:4});
  const next=await run('Synthetic same-wave reserve',reserve.opts,reserve.raw);
  assert.equal(next.source,'宝具接力');
  assert.deepEqual(next.waveTurns,[2]);
  assert.deepEqual(next.enemyWaves,[1]);
  assert(next.verified && !next.npWavesOnly && !next.autoEligible && next.team.eraReviewRequired);
  assert.equal(new Set(next.team.plan.waves[0].turns.map(t=>t.np[0])).size,2);
  for (const health of [[[70000,19000,70000,70000]],[[70000,19000],[70000,19000,70000]]]) {
    const bars=withBars(scenario(),health);
    const clear=await run('Synthetic break bars',bars.opts,bars.raw);
    assert.deepEqual(clear.waveTurns,health.map((row)=>row.length));
    assert.deepEqual(clear.sampleTurns,clear.waveTurns);
    assert.equal(clear.source,'多血条接力');
    assert(clear.verified && clear.rate===1 && clear.fullDeal && !clear.autoEligible && clear.team.eraReviewRequired);
    assert(clear.warnings.some((s)=>s.includes('破条')) && clear.warnings.some((s)=>s.includes('存活')));
    const turns=clear.team.plan.waves.flatMap((w)=>w.turns);
    assert.deepEqual(turns.map((t)=>!!t.np),health.flat().map((hp)=>hp===70000));
    assert.equal(new Set(turns.flatMap((t)=>t.np ?? [])).size,3);
    assert.equal(new Set(turns.flatMap((t)=>t.do?.map((s)=>s.skill.join('-')) ?? [])).size,3);
  }
  const noCharge=withBars(scenario(),[[19000,19000,19000,19000]]);
  for (const u of Object.values(noCharge.raw.servants)) u.skills=[];
  const ordinary=await run('Synthetic four bars without batteries',noCharge.opts,noCharge.raw);
  assert(ordinary.verified && !ordinary.autoEligible && ordinary.team.eraReviewRequired);
  assert.deepEqual(ordinary.sampleTurns,[4]);
  assert(ordinary.commandTrace[0].every((t)=>t.ready.every((v)=>v<100)));
  assert(ordinary.team.plan.waves[0].turns.every((t)=>!t.np && !t.do && t.cards==='brave-chain'));
  // A missing next bar used to look like a lethal first NP. No candidate
  // may reach native decoding, even when the first bar is an easy kill.
  const missing=withBars(scenario(),[[19000,70000]]);
  missing.raw.quest.waves[0].decks.shift=[];
  const blocked=await suggestTeams(missing.opts,{call:async(method)=>{
    assert.equal(method,'sim.pool');
    return missing.raw;
  }});
  assert(!blocked.plans.length && blocked.warnings.some((s)=>s.includes('血条资料')));
  assert.equal(workers,10);
  if (process.argv.includes('--synthetic-only')) {
    console.log('OK ten synthetic workers, native action order and missing break rejection. No device access.');
    return;
  }
  const farm=scenario().opts;
  farm.quest={id:93000002,war:100,phase:3};
  const normal=await run('Offline quest 93000002',farm);
  assert.deepEqual(normal.waveTurns,[1,1,1]);
  assert(normal.damagePass && normal.rate===1 && normal.remainingHp===0);
  assert(!normal.autoEligible && !normal.verified && normal.team.eraReviewRequired);
  const pillar=scenario().opts;
  pillar.quest={id:4000842,war:407,phase:1};
  pillar.supportSettings={level:120,np:5,grand:true};
  pillar.supportCe={name:'黑之圣杯',id:9400480};
  const boss=await run('Offline quest 4000842',pillar);
  assert(!boss.autoEligible && !boss.verified && boss.team.eraReviewRequired);
  assert.equal(workers,12);
  console.log('OK twelve real workers, native skills and ordered NP/card picks, measured preselection gauges and isolated quest data. No device access.');
}
module.exports={local};
if (require.main===module) main().catch(e=>{console.error(e);process.exitCode=1;});
