// The roster stores an ascension ceiling. A player can equip a different
// unlocked battle appearance, independently of the illustration on the card.
import { battleKits, STAGE_OF, stagesText, skillOf } from '../sim/forms.js';
import { makeUnit } from '../sim/units.js';
import { skillFacts } from '../planner.js';
import { choiceOf } from '../choices.js';

export function kitsFor(job,data,m) {
  if (!m) return [];
  const svt=data.servants[m.name];
  if (!svt || (!svt.skills?.some(s=>s?.limits?.length) && !svt.nps?.some(n=>n?.limits?.length))) return [];
  const known=m.own && job.roster[m.name];
  const groups=battleKits(svt,known ? known.limit : 4);
  return groups.length>1 ? groups:[];
}

function allowedKits(job,data,m) {
  const selected=m?.own ? job.roster[m.name].selectedForm : null;
  const kits=kitsFor(job,data,m);
  return selected==null ? kits : kits.filter(k=>k.limits.includes(selected));
}

export function kitOptions(job,data,pool) {
  return pool.filter(m=>m.own).flatMap(m=>{
    const kits=kitsFor(job,data,m);
    if (!kits.length) return [];
    const choices=kits.map(k=>{
      const np=data.servants[m.name].nps?.find(n=>n.id===k.td)?.name;
      const label='灵基 '+stagesText(k.limits.map(n=>STAGE_OF[n]))+' · '+k.skills.join(' / ')+(np?' · '+np:'');
      return {limit:k.limit,label};
    });
    return [{name:m.name,choices}];
  });
}

export function formNotesFor(job,data,members) {
  return members.flatMap((m,i)=>{
    const kits=kitsFor(job,data,m);
    const kit=kits.find(x=>x.limits.includes(m.settings.limit));
    if (!kit) return [];
    const recent=m.own ? job.roster[m.name].lastForm : null;
    const desc=recent==null ? '' : kit.limits.includes(recent) ? ' · 与上次记录一致' : ' · 与上次记录不同';
    const np=data.servants[m.name].nps?.find(n=>n.id===kit.td);
    return [`${i+1} 号位 ${m.name} · 灵基 ${stagesText(kit.limits.map(n=>STAGE_OF[n]))} · ${kit.skills.join(' / ')}${np?.name?' · '+np.name:''}${desc}`];
  });
}

export function alternateParties(job,data,party) {
  // Keep the physical card's identity for ownership, cost and duplicates.
  // Alternate one active slot at a time to keep the search bounded.
  if (party.source==='本地队伍') return [];
  return party.members.slice(0,4).flatMap((m,i)=>allowedKits(job,data,m)
    .filter(kit=>!kit.limits.includes(m.settings.limit)).map(kit=>{
      const members=party.members.slice();
      members[i]={...m,settings:{...m.settings,limit:kit.limit}};
      return {...party,members};
    }));
}

const reaches=x=>['ally','all','others'].includes(x.to);
const available=s=>s && !s.start && !s.diesSelf && !s.swap && !s.options && !s.seals?.length;
const buffs=s=>s.buffs.some(b=>reaches(b) && ['atk','card','power','crit','np'].includes(b.kind));
const useful=s=>buffs(s) || s.charge.some(x=>reaches(x) && x.np>0) || s.shorten?.some(x=>reaches(x) && x.by>0);
const aim=s=>s.target?{target:2}:{};
const cast=(pos,s)=>({skill:[pos,s.num],...aim(s)});
const skills=(data,m)=>{
  const u=makeUnit(1,m.name,data.servants[m.name],m.settings,null,[],{event:data.quest.event,rules:data.rules?.traits,support:!m.own});
  return [1,2,3].map(n=>skillFacts(skillOf(u,n),u.skillLv[n-1]))
    .filter(s=>available(s) && !choiceOf(m.name,s.num));
};

// Front-line battery -> gauge-consuming buff -> redraw. Two allied
// reductions can make the battery and redraw ready again before the NP.
// This is only a proposal. The engine checks cooldowns, actual NP spent,
// cards and critical stars against the exported commands on every replay.
export function redrawParties(job,data,pool) {
  if (job.supportRole==='dealer' || data.quest.waves.length!==1 || data.quest.waves[0].enemies.length!==1) return [];
  const deals=[];
  for (const m of pool) {
    if (!m.own || !data.servants[m.name].skills?.some(s=>s.functions?.some(f=>f.type==='cardReset'))) continue;
    const kits=allowedKits(job,data,m);
    for (const kit of kits.length?kits:[{limit:m.settings.limit}]) {
      const dealer={...m,settings:{...m.settings,limit:kit.limit}};
      const all=skills(data,dealer);
      const charge=s=>s.charge.reduce((n,c)=>['self','all'].includes(c.to)?n+c.np:n,0);
      const battery=all.find(s=>charge(s)>0);
      const spend=all.find(s=>s.npNeed && s.charge.some(c=>c.to==='self' && c.np<0));
      const draw=all.find(s=>s.shorten?.some(c=>c.to==='self' && c.by>0));
      const resets=!!draw?.cards?.includes('reset') && draw.cards.includes('exclude');
      if (!battery || !spend || !draw || new Set([battery,spend,draw]).size!==3) continue;
      const colours=(data.servants[m.name].cards ?? []).map(Number);
      if (colours.filter(n=>n===2).length<2) continue;
      deals.push({dealer,battery,spend,draw,resets,needsLoan:charge(battery)<spend.npNeed});
    }
  }
  if (!deals.length) return [];
  const codes=(level)=>job.params.mcs.map(name=>{
    const mc=(data.mcs?.[name]?.skills ?? []).map((s,i)=>({...skillFacts(s,level ?? job.masterLevels[name]),index:i+1}));
    const swap=mc.find(s=>s.swap && !s.start);
    const boosts=mc.filter(s=>s.buffs && available(s) && buffs(s));
    return {name,swap,boosts,value:boosts.reduce((v,s)=>v+s.buffs.reduce((x,b)=>x+b.value,0),0)};
  }).filter(x=>x.swap).sort((a,b)=>b.value-a.value);
  const preferred=codes()[0];
  if (!preferred) return [];
  const candidates=[preferred];
  if (job.autoMaster && job.estimateSupport) candidates.push({...codes(10)[0],trialMaster:10});
  const helpers=pool.map(m=>{
    const actions=skills(data,m).filter(s=>!s.npNeed && useful(s));
    const cut=actions.flatMap(s=>s.shorten ?? []).reduce((n,x)=>reaches(x)?n+x.by:n,0);
    return {m,actions,cut,end:actions.some(s=>s.sleeps || s.buffs.some(b=>b.boost))};
  });
  const out=[];
  for (const {name:mc,swap,boosts,trialMaster} of candidates) for (const {dealer,battery,spend,draw,resets,needsLoan} of deals) {
    const rows=helpers.filter(x=>x.m.name!==dealer.name);
    const last=rows.find(x=>x.end && x.m.own);
    if (!last) continue;
    const reduce=rows.filter(x=>x.cut>0 && !x.end).sort((a,b)=>b.cut-a.cut);
    for (const loan of reduce.filter(x=>!x.m.own).slice(0,3)) for (const own of reduce.filter(x=>x.m.own).slice(0,2)) {
      // The other kit has a smaller party battery. Move the loan's
      // targeted charge before the drain, without double-casting it.
      const first=needsLoan ? loan.actions.find(s=>s.charge.some(c=>reaches(c) && c.np>0)):null;
      if (needsLoan && !first) continue;
      // Both self cooldowns must be running before the first allied
      // reduction. Do not assume the initial gauge is enough for spend.
      const start=first ? [cast(2,battery),cast(2,draw),cast(1,first),cast(2,spend)] :
        [cast(2,battery),cast(2,spend),cast(2,draw)];
      const doSteps=[...start,
        ...loan.actions.filter(s=>s!==first).map(s=>cast(1,s)),
        ...own.actions.map(s=>cast(3,s)),cast(2,battery),cast(2,draw),{master:swap.index,swap:[3,1]},
        ...last.actions.map(s=>cast(3,s)),...boosts.map(s=>({master:s.index,...aim(s)}))];
      const attack=resets?{chain:[2,'card:2:buster:stars','card:2:buster:stars']}:{np:[2]};
      out.push({active:[loan.m,dealer,own.m,last.m],mc,trialMaster,resets,
        waves:[{turns:[{do:doSteps,...attack,cards:'brave-chain'}]}]});
    }
  }
  return out;
}
