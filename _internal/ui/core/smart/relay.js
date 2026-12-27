// A bounded fallback for two or three distinct front-line NP users. The
// ordinary party finder scores helpers for one attacker and can discard a
// whole party on its one-turn charge check. Here each attacker charges on
// their own turn. Only a complete replay can accept a suggested sequence.
import { partyFacts } from '../planner.js';
import { mulberry32, runAt } from '../sim.js';

const hasDamage = (s) => s?.nps?.some((np)=>np?.functions?.some((f)=>f.type?.startsWith('damageNp')));
const charges = (s) => s?.skills?.some((k)=>k?.functions?.some((f)=>f.type==='gainNp' && f.target==='self'));
const cost = (r) => [0,3,4,7,12,16][r] ?? 16;

export function relayParties(job,data,pool) {
  const waveCount = data.quest.waves.length;
  if (waveCount>3 || !job.supports.length || job.missingRequestedCe) return [];
  const own = pool.filter((m)=>m.own);
  if (own.length<2) return [];
  const rank = (m)=>{
    const s=data.servants[m.name];
    const strong=data.quest.waves.some((w)=>w.enemies.some((e)=>data.rules?.classes?.[s.className]?.[e.className]>1000));
    return (charges(s)?400:0) + (strong?160:0) + m.settings.level + m.settings.np*10;
  };
  const attackers=own.filter((m)=>hasDamage(data.servants[m.name])).map((m)=>[m,rank(m)])
    .sort((a,b)=>b[1]-a[1]).slice(0,5).map(([m])=>m);
  if (!attackers.length) return [];
  // Sort before taking the bounded prefix. The compact catalogue lists
  // several general buffers first, which otherwise exclude new attackers.
  const support=pool.filter((m)=>!m.own).map((m)=>[m,rank(m)+(hasDamage(data.servants[m.name])?500:0)])
    .sort((a,b)=>b[1]-a[1]).slice(0,8).map(([m])=>m);
  const reserves=own.slice().sort((a,b)=>cost(job.roster[a.name].rarity)-cost(job.roster[b.name].rarity) ||
    job.roster[a.name].bondLevel-job.roster[b.name].bondLevel);
  const out=[];
  const mc=job.params.mcs.find((n)=>data.mcs?.[n]) ?? null;
  for(const sup of support) {
    const supHits=hasDamage(data.servants[sup.name]);
    if (!supHits && waveCount===3) continue;
    const partners=attackers.length>1?attackers:[...attackers,reserves.find((m)=>m!==attackers[0])];
    for(let i=0;i<Math.min(3,attackers.length);i++) {
      const a=attackers[i], b=partners[(i+1)%partners.length];
      if (!b || a===b || (!supHits && !hasDamage(data.servants[b.name]))) continue;
      const members=[a,b,sup,...reserves.filter((m)=>m!==a && m!==b).slice(0,3)];
      for(const ce of job.ownCes) {
        const ces=members.map((m,k)=>!m.own?job.supCe:k===0?ce:null);
        out.push({members,mc,ces});
      }
    }
  }
  return out;
}

function chargeTurn(unit,turn,selfOnly=false) {
  if (!unit || unit.np.area==='none' || unit.np.dies) return null;
  let gauge=unit.gauge;
  const steps=[];
  const self=unit.skills.flatMap((skill,j)=>{
    if (!skill || skill.target || skill.options || skill.diesSelf || skill.swap || skill.start>turn ||
        skill.npNeed || skill.sleeps || skill.later || skill.notSelf || j>2) return [];
    const amount=skill.charge.reduce((n,x)=>n+(!x.need && ['self','all'].includes(x.to)?x.np:0),0);
    return amount>0 ? [{amount,num:j+1}] : [];
  }).sort((a,b)=>b.amount-a.amount);
  for(const skill of self) {
    if (gauge>=100) break;
    steps.push({skill:[unit.who,skill.num]});
    gauge+=skill.amount;
  }
  // Other actors may have charged the party. Let the simulator decide.
  if (gauge<100 && (selfOnly || turn===0)) return null;
  return {do:steps,np:[unit.who]};
}

function preferredCards(unit) {
  // Fully pinned owner+colour slots are fixed greedily by the simulator
  // but globally scored by the native picker. Ask for the owner and use
  // a colour priority so both engines score the entire available hand.
  if (!unit?.deckCount) return {cards:'brave-chain'};
  return {cards:'colour:'+unit.deck,chain:Array(3).fill('card:'+unit.who)};
}

// The simulator considers a missing shift row a final bar. Validate every
// reference before any replay, including presets and bench suggestions.
// Positions mirror Battle.openBreak. Don't infer an action schedule for
// waves with multiple enemies, since several can break at once.
export function breakBars(quest) {
  const bars=[], minimum=[];
  let simple=true;
  for (const [i,wave] of quest.waves.entries()) {
    minimum.push(1);
    const invalid={error:`第 ${i+1} 波血条资料缺失或冲突，无法核实破条后的敌人。请更新关卡数据后重试。`};
    const rows=wave.decks?.shift;
    if (wave.enemies.length!==1) simple=false;
    for (const enemy of wave.enemies) {
      const refs=enemy.shift ?? [];
      if (!Array.isArray(refs)) return invalid;
      if (!refs.length) { bars.push([enemy.hp]); continue; }
      if (!Array.isArray(rows)) return invalid;
      const health=[enemy.hp];
      for (const id of refs) {
        // The bundled sim pool keeps the change-deck copies in this list as
        // well. They can share an npcId with the real shift row. Only the
        // row marked as the shift deck is the next bar to count.
        const found=rows.filter((r)=>r?.npcId===id && r?.deck==='shift');
        const next=found[0];
        if (!Number.isSafeInteger(id) || id<=0 || found.length!==1 ||
            !Number.isFinite(next.hp) || next.hp<=0 || !next.className || !next.attribute) return invalid;
        health.push(next.hp);
      }
      const pos=enemy.shiftPosition ?? -1, skip=enemy.dispBreakShift ?? 0;
      if (!Number.isInteger(pos) || pos < -1 || !Number.isInteger(skip) || skip<0 ||
          pos+1+skip>=health.length) return invalid;
      bars.push(health.slice(pos+1+skip));
      minimum[i]=Math.max(minimum[i],health.length-(pos+1+skip));
    }
  }
  const active=minimum.some((n)=>n>1);
  return {bars:simple && active?bars:null,minimum:active?minimum:null};
}

// Up to three independent attackers, each using its own battery once.
// Reserve their NPs for the largest bars; try all front-line orders. The
// remaining bars use native dealt-card rules. The real sim must verify the
// entire sequence, including skill cooldowns and every change of wave.
export function breakPlans(input,bars) {
  const health=bars.flat();
  if (health.length>6 || health.length<2) return [];
  const front=partyFacts(input).units.slice(0,3).filter(Boolean).sort((a,b)=>b.atk-a.atk);
  if (!front.length) return [];
  const priority=health.map((_,k)=>k).sort((a,b)=>health[b]-health[a]);
  const plans=[];
  function assign(turns,remaining,selfOnly) {
    for (const k of priority) {
      if (turns[k]) continue;
      const options=remaining.map((unit)=>[unit,chargeTurn(unit,k,selfOnly)]).filter(([,turn])=>turn);
      if (!options.length) continue;
      for (const [unit,turn] of options) {
        const next=turns.slice();
        next[k]=turn;
        assign(next,remaining.filter((u)=>u!==unit),selfOnly);
      }
      return;
    }
    let offset=0;
    plans.push(bars.map((row)=>({turns:row.map(()=>turns[offset++] ?? preferredCards(turns.length?front[0]:null))})));
  }
  // A later gauge may depend on another skill or the preceding hand.
  // Always keep an alternative that doesn't assume that charge happened.
  assign([],front,true);
  if (front.some((u)=>u.np.area!=='none' && !chargeTurn(u,health.length-1,true)))
    assign([],front,false);
  return plans;
}

export function relayPlans(input,spread) {
  const turns=spread.reduce((n,v)=>n+v+1,0);
  if (turns<2 || turns>5 || spread.length>3) return [];
  const front=partyFacts(input).units.slice(0,3);
  const results=[];
  const visit=(used,steps,cardSlots)=>{
    if (steps.length===turns) {
      let offset=0;
      results.push(spread.map((n)=>{
        const row=steps.slice(offset,offset+n+1);
        offset+=n+1;
        if (!n || !row.some((t)=>t.cards)) return {turns:row};
        const who=row.find((t)=>t.np)?.np[0];
        return {turns:row.map((t)=>t.cards ? preferredCards(front[who-1]) : t)};
      }));
      return;
    }
    if (cardSlots.includes(steps.length)) {
      visit(used,[...steps,{cards:'brave-chain'}],cardSlots);
      return;
    }
    for (const unit of front) {
      if (!unit || used.includes(unit.who)) continue;
      const turn=chargeTurn(unit,steps.length);
      if (turn) visit([...used,unit.who],[...steps,turn],cardSlots);
    }
  };
  if (turns<=3) visit([],[],[]);
  // Keep one independent NP per wave. Try normal cards before (time for
  // delayed skills) and after (cleanup). Never repeat a charge or an NP.
  if (spread.some(Boolean)) {
    let slots=[[]], offset=0;
    for (const extra of spread) {
      const row=Array.from({length:extra+1},(_,k)=>offset+k);
      slots=slots.flatMap((prev)=>row.map((np)=>prev.concat(row.filter((k)=>k!==np))));
      offset+=extra+1;
    }
    for (const cards of slots) visit([],[],cards);
  }
  return results;
}

// The app has to choose all NPs before any damage or refund. A low NP
// after a lethal first hit is still an unavailable command on the card page.
export function commandTrace(waves,reached) {
  const errors=[];
  const invalid=new Set();
  const trace=reached.map((wave,w)=>wave.turns.map((turn,k)=>{
    const previous=errors.length;
    const written=waves[w]?.turns?.[turn.k ?? k];
    const wanted=(written?.np ?? written?.chain ?? []).filter(Number.isInteger);
    const front=(row)=>row.gauges.slice(0,3).map((v)=>Number.isFinite(v)?Math.floor(v):0);
    const start=front(turn.start);
    const ready=front(turn.steps.at(-1) ?? turn.start);
    const label='第 '+(w+1)+' 波 '+(k+1)+'T';
    for (const p of wanted) {
      if (ready[p-1]<100) errors.push(label+' 的 '+p+' 号位选卡时仅有 '+ready[p-1]+'% NP。');
    }
    if (!written || turn.waiting || turn.steps.some((s)=>s?.skipped) || turn.steps.length!==(written?.do?.length??0))
      errors.push(label+' 存在无法执行的指令。');
    if (turn.chain.some((x)=>x.kind==='card' && (x.missing || x.unknown)))
      errors.push(label+' 存在无法执行的普通卡。');
    if (turn.chain.some((x)=>x.kind==='np' && (x.low || x.skipped || x.missing)) && !wanted.some((p)=>ready[p-1]<100))
      errors.push(label+' 的宝具被封印、不可用或未能执行。');
    if (errors.length>previous) invalid.add(w);
    return {start,ready};
  }));
  return {errors,trace,invalid};
}

// Mirror handOdds' seeds and actual dealt cards, but never credit a clear
// obtained by silently dropping an unavailable NP or skipping a skill.
export function commandOdds(input,deals,previous=null) {
  const waves=input.team.plan.waves, byDeal=previous?.byDeal.slice() ?? [];
  let passed=byDeal.filter((r)=>r.every(Boolean)).length, missed=previous?.missed ?? 0;
  let npOnly=previous?.npOnly ?? true, firstMiss=previous?.firstMiss ?? null;
  let fullDeal=previous?.fullDeal ?? null;
  // Extend the same plan's sample without replaying the first block.
  for (let seed=byDeal.length+1;seed<=deals;seed++) {
    const replay=runAt({...input,hand:true,dealt:true,crits:'roll',
      critSeed:7919+seed*104729,rngFactory:()=>mulberry32(seed)},'low');
    const {invalid}=commandTrace(waves,replay.waves);
    npOnly=npOnly && waveFinish(waves,replay);
    let reached=true;
    const row=waves.map((_,i)=>{
      if (!reached) return false;
      const wave=replay.waves[i];
      if (invalid.has(i)) missed++;
      reached=Boolean(wave?.known && wave.cleared && !invalid.has(i));
      if (!reached && !firstMiss) firstMiss={wave:i+1,deal:seed,command:invalid.has(i),
        hp:(wave?.left ?? []).reduce((n,e)=>n+Math.max(0,e.hp ?? 0),0)};
      return reached;
    });
    byDeal.push(row);
    if (reached) {
      passed++;
      if (!fullDeal && waves.every((w,i)=>replay.waves[i].turns.length===w.turns.length)) fullDeal=seed;
    }
  }
  return {all:passed/deals,byDeal,missed,npOnly,firstMiss,fullDeal};
}

// Deliberately narrow. Same-wave reinforcements, break bars and ordinary
// cards always remain outside this indication, as do missing data and
// probabilistic effects. This is a property of the sampled replay only.
export function waveFinish(waves,playback) {
  return playback.waves.length===waves.length && playback.waves.every((w,i)=>{
    const t=w.turns[0];
    return w.known && w.cleared && w.turns.length===1 && waves[i].turns.length===1 &&
      !w.reserve && !t.died?.length && !t.came?.length && !t.waiting &&
      t.end.hp.length>0 && t.end.hp.every((e)=>Number.isFinite(e.hp) && e.hp<=0) &&
      t.chain.some((x)=>x.kind==='np' && x.targets?.some((e)=>e.damage>0)) &&
      t.chain.every((x)=>x.noTarget || (x.kind==='np' && !x.skipped && !x.low && !x.missing));
  });
}
