// One boss, one or two turns. Split the batteries explicitly when the same
// attacker needs a second NP. Only the exported native script's replay can pass.
import { partyFacts, skillFacts } from '../planner.js';
import { choiceOf } from '../choices.js';

const sum=(xs,fn)=>xs.reduce((n,x)=>n+fn(x),0);
const reaches=(x,dealer)=>x.to==='all' || x.to==='ally' || x.to===(dealer?'self':'others');
const applicable=(b,colour,traits)=>
  (!b.colour || b.colour===colour) && (!b.against?.length || b.against.some((id)=>traits.includes(id)));
const damage=(b)=>['atk','card','np','power','special'].includes(b.kind);
const charge=(s,self)=>sum(s.charge,(x)=>!x.need && reaches(x,self) && x.np>0 ? x.np:0);
const delayed=(s)=>s.sleeps || s.buffs.some((b)=>b.boost);
const usable=(s)=>s && !s.start && !s.swap && !s.options && !s.npNeed && !s.diesSelf && !s.later && !s.seals?.length;

// An opening chain needs two charged servants at once. Party batteries
// reach both, but a targeted battery can only fill one of the two gaps.
// This is an optimistic shortlist. openingChain checks the actual targets
// and gauges, including the effects of the CE and Order Change.
function batteries(skills) {
  const amounts={self:0,others:0,ally:0,all:0};
  for (const skill of skills) for (const c of skill.charge) {
    if (!c.need && c.np>0 && Object.hasOwn(amounts,c.to)) amounts[c.to]+=c.np;
  }
  return {personal:amounts.self+amounts.all,party:amounts.others+amounts.all,flex:amounts.ally};
}

function chainBonus(dealer,battery,ally,other,tail) {
  if (!ally.npBoost) return 0;
  const shared=other.party+tail.party;
  const first=battery-dealer.flex+ally.party+shared;
  const second=ally.personal+dealer.party+shared;
  const flex=dealer.flex+ally.flex+other.flex+tail.flex;
  if (Math.max(0,100-first)+Math.max(0,100-second)>flex) return 0;
  return ally.npBoost;
}

// Keep an Order Change code with usable attack buffs and reserve the late
// amplifier for the second NP. Restrict the combinatorics by *role*, so
// three batteries cannot crowd out a matching long-duration Arts buff.
export function repeatParties(job,data,pool,dealers,skills,helperNps=new Map()) {
  const out=[];
  const traits=data.quest.waves[0].enemies[0].traits ?? [];
  const choices=job.params.mcs.map((name)=>{
    const mc=data.mcs?.[name]?.skills?.map((s)=>skillFacts(s,job.masterLevels[name])) ?? [];
    return {name,swap:mc.some((s)=>s?.swap && !s.start),
      value:sum(mc.filter(usable),(s)=>sum(s.buffs,(b)=>damage(b)?b.value:0))};
  }).filter((m)=>m.swap).sort((a,b)=>b.value-a.value);
  if (!choices.length) return out;
  const mc=choices[0].name;
  const available=new Map(pool.map((m)=>[m,skills.get(m).filter(usable)]));
  const chargeByMember=new Map(pool.map((m)=>[m,batteries(available.get(m))]));
  for (const {m,colour,strength,battery} of dealers) {
    const dealer=chargeByMember.get(m);
    const value=(b)=>reaches(b,false) && damage(b) && applicable(b,colour,traits)
      ? (b.boost ? 90 : b.value*(b.kind==='card'?1.25:1)) : 0;
    const roles=pool.flatMap((a)=>{
      if (m===a || (!m.own && !a.own)) return [];
      const usableSkills=available.get(a), support=helperNps.get(a);
      const finish=usableSkills.some(delayed);
      const charges=chargeByMember.get(a);
      const np=charges.party+charges.flex;
      const npBoost=support?.area==='none' && !support.dies ? sum(support.buffs ?? [],value) : 0;
      let boost=0,opening=0;
      for (const s of usableSkills) for (const b of s.buffs) {
        const gain=value(b);
        opening+=gain;
        boost+=gain*(b.turns===1 && !finish && !b.boost ? 0.45:1);
      }
      return !np && !boost && !npBoost ? []:[{a,np,boost,opening,npBoost,...charges,finish,score:boost+Math.min(50,np)*0.8}];
    }).sort((a,b)=>b.score-a.score);
    const last=roles.filter((s)=>s.finish && (s.np || s.boost)).slice(0,3);
    const regular=roles.filter((s)=>!s.finish);
    const buffers=regular.filter((s)=>s.np || s.boost);
    // Excluding a capped finisher must not exclude every Order Change
    // trial. Ordinary buffers compete for the opening only. The two-turn
    // generator still requires its delayed amplifier.
    if (!last.length) {
      if (m.own) continue;
      // Rank alternatives by immediately usable buffs and defence down.
      // This deliberately overestimates conditional effects. Only the
      // exact command replay may accept the composition.
      const options=regular.map(r=>{
        const sets=available.get(r.a);
        const down=kind=>sum(sets,s=>sum(s.debuffs ?? [],d=>
          d.kind===kind && applicable(d,colour,traits) ? d.value:0));
        const atk=sum(sets,s=>sum(s.buffs,b=>b.kind==='atk' ? value(b):0));
        const colourGain=sum(sets,s=>sum(s.buffs,b=>b.kind==='card' ? value(b):0));
        const attack=atk+down('def'),card=colourGain/1.25+down('cardDef');
        const other=Math.max(0,r.opening-atk-colourGain);
        return {...r,power:attack+card+other,attack,card,other};
      }).sort((a,b)=>b.power-a.power || b.np-a.np);
      const picks=[...new Set([...options.slice(0,7),
        ...options.filter(r=>r.np>0).sort((a,b)=>b.np-a.np).slice(0,2)])];
      // A party NP can replace the missing finisher. Keep its user
      // on the field, with two other buffers sharing the swap slot.
      const donors=options.filter(r=>r.npBoost).sort((a,b)=>b.npBoost-a.npBoost).slice(0,3);
      const relay=[];
      for (const ally of donors) for (const [i,other] of picks.entries()) {
        if (other===ally) continue;
        for (const tail of picks.slice(i+1)) {
          if (tail===ally) continue;
          const bonus=chainBonus(dealer,battery,ally,other,tail);
          if (!bonus) continue;
          const group=[ally,other,tail];
          const relayFit=['attack','card','other'].reduce((v,key)=>
            v*(1+(sum(group,r=>r[key])+(key==='attack'?bonus:0))/100),strength);
          relay.push({active:[m,...group.map(r=>r.a)],mc,relayFit,fit:relayFit,chainOnly:true});
        }
      }
      const direct=[];
      for (let i=0;i<picks.length;i++) for (let j=i+1;j<picks.length;j++) {
        for (const c of picks.slice(j+1)) {
          const group=[picks[i],picks[j],c];
          if (battery+sum(group,r=>r.np)<100 || group.some(r=>!r.power && !r.np)) continue;
          const active=[m,...group.map(r=>r.a)];
          // Buffs in separate damage categories multiply. Do not let
          // three large buffs of one kind crowd out a balanced opening.
          const fit=['attack','card','other'].reduce((v,key)=>
            v*(1+sum(group,r=>r[key])/100),strength);
          direct.push({active,mc,fit,chainFit:fit,chainOnly:true});
        }
      }
      direct.sort((a,b)=>b.fit-a.fit);
      const relays=relay.sort((a,b)=>b.relayFit-a.relayFit).slice(0,5);
      // A field-dependent buffer can otherwise occupy every early probe.
      // Try the best replacement for each of the first two partners
      // before spending all of the replay budget varying just the third.
      const top=direct[0];
      if (top) {
        const chosen=new Set([top]);
        for (const role of [2,1]) {
          const alternate=direct.find(p=>!p.active.includes(top.active[role]));
          if (alternate) chosen.add(alternate);
        }
        for (const p of direct) chosen.add(p);
        const first=[...chosen].slice(0,10).map((p,i)=>({...p,chainFit:direct[i].fit}));
        for (const r of relays) {
          const same=first.find(p=>p.active.every((m,i)=>m===r.active[i]));
          if (same) same.relayFit=r.relayFit;
          else first.push(r);
        }
        out.push(...first);
      } else out.push(...relays);
      continue;
    }
    const front=[...buffers.filter((s)=>s.a.own).slice(0,7),...buffers.filter((s)=>!s.a.own).slice(0,3)];
    // Keep the existing two-turn shortlist intact. Also consider a pure
    // damage buffer and a buffer with a useful NP, even in a large roster.
    const original=new Set(front);
    for (const key of ['opening','npBoost']) {
      const best=regular.reduce((top,r)=>r[key]>(top?.[key] ?? 0) ? r:top,null);
      if (best && !front.includes(best)) front.push(best);
    }
    const combos=[];
    let solo=null,chain=null;
    for (const tail of last) for (const [i,a] of front.entries()) for (const b of front.slice(i+1)) {
      const active=[m,a.a,b.a,tail.a];
      if (active.filter((z)=>!z.own).length!==1) continue;
      const np=battery+a.np+b.np+tail.np;
      const grade=a.boost+b.boost+tail.boost+Math.min(200,np)*0.6;
      // A reachable two-turn charge is preferable to an excess battery.
      // The actual CE, append and per-hit refund are evaluated in replay.
      const fit=strength*(1+grade/100)*(np>=180 ? 1:0.75)*(battery>=50?1:0.72);
      // Once the dealer has 100%, another battery adds no damage by
      // itself. Count the second NP's buffs only if it can also be ready.
      const boost=a.opening+b.opening+tail.opening;
      const bonus=Math.max(chainBonus(dealer,battery,a,b,tail),chainBonus(dealer,battery,b,a,tail));
      const combo={active,mc,fit,chainFit:np>=100 ? strength*(1+(boost+bonus)/100):0};
      if (original.has(a) && original.has(b)) combos.push(combo);
      if (np>=100 && boost>(solo?.boost ?? 0)) solo={combo,boost};
      if (bonus && combo.chainFit>(chain?.chainFit ?? 0)) chain=combo;
    }
    combos.sort((a,b)=>b.fit-a.fit);
    const top=combos.slice(0,3);
    out.push(...top);
    for (const extra of new Set([solo?.combo,chain])) {
      if (extra && !top.includes(extra)) out.push({...extra,chainOnly:true});
    }
  }
  return out.sort((a,b)=>b.fit-a.fit);
}

function skillsFor(unit,pos,input,dealer) {
  const own=unit===dealer;
  const traits=input.data.quest.waves[0].enemies[0].traits ?? [];
  const source=input.data.servants[unit.name];
  return unit.skills.flatMap((s,i)=>{
    if (!usable(s) || (own && s.notSelf) || choiceOf(unit.name,i+1)) return [];
    const fn=source.skills?.find((v)=>v?.num===i+1 && v.name===s.name)?.functions ?? [];
    const priority=fn.some((f)=>f.buff?.type==='upGrantstate');
    const protect=fn.some((f)=>f.buff?.type==='invincible');
    const np=charge(s,own);
    const effects=s.buffs.filter((b)=>reaches(b,own) && damage(b) && applicable(b,dealer.np.colour,traits));
    const debuffs=s.debuffs.filter((b)=>['def','cardDef'].includes(b.kind) && applicable(b,dealer.np.colour,traits));
    const long=effects.concat(debuffs).some((b)=>b.turns!==1 && b.count!==1);
    const early=long || protect || priority;
    if (!np && !effects.length && !debuffs.length && !protect && !priority) return [];
    const action={skill:[pos,i+1],...(s.target?{target:1}:{})};
    return [{action,np,early,late:delayed(s),priority,protect,own,skill:s,who:unit.who}];
  }).sort((a,b)=>Number(b.priority)-Number(a.priority));
}

function finishSkills(mc) {
  return mc.flatMap((s,k)=>usable(s) && s.buffs.some((b)=>damage(b) && !b.colour) ?
    [{master:k+1,...(s.target?{target:1}:{})}]:[]);
}

// When an ally can grant a party buff by NP, distribute targeted batteries
// to both participants. Charging the attacker twice leaves the buffer short.
// The two NP cards have to be selectable together, before either NP fires.
export function openingChain(input) {
  const {units,mc}=partyFacts(input);
  const dealer=units[0],swap=mc.findIndex((s)=>s?.swap && !s.start);
  if (swap<0 || units.slice(0,4).some((u)=>!u) || !units[3] || dealer.np.area==='none' || dealer.np.dies) return [];
  const options=[];
  for (const ally of units.slice(1,3)) {
    if (ally.np.area!=='none' || ally.np.dies || !ally.np.buffs.some((b)=>reaches(b,false) &&
        damage(b) && (!b.colour || b.colour===dealer.np.colour))) continue;
    const away=5-ally.who;
    const front=units.slice(0,3).flatMap((u,i)=>skillsFor(u,i+1,input,dealer));
    const after=skillsFor(units[3],away,input,dealer);
    if (!after.length) continue;
    const steps=front.concat(after);
    const flex=steps.filter((p)=>p.action.target && p.skill.charge.some((x)=>!x.need && x.to==='ally' && x.np>0));
    if (flex.length>6) continue;
    for (let mask=0;mask<2**flex.length && options.length<8;mask++) {
      const secondary=new Set(flex.filter((_,i)=>mask&(1<<i)));
      if (flex.some((p)=>p.skill.notSelf && secondary.has(p) && p.who===ally.who)) continue;
      const target=(p)=>secondary.has(p)?ally.who:1;
      const amount=(recipient)=>recipient.gauge+sum(steps,(p)=>sum(p.skill.charge,(x)=>{
        if (x.need || x.np<=0) return 0;
        const applies=x.to==='ally'?target(p)===recipient.who:reaches(x,p.who===recipient.who);
        return applies ? x.np:0;
      }));
      if (amount(dealer)<100 || amount(ally)<100) continue;
      const action=(p)=>secondary.has(p)?{...p.action,target:ally.who}:p.action;
      const casts=[...front.map(action),{master:swap+1,swap:[away,1]},...after.map(action),...finishSkills(mc)];
      options.push([{turns:[{do:casts,np:[ally.who,1],cards:'brave-chain'}]}]);
    }
  }
  return options;
}

export function repeatPlans(input) {
  const {units,mc}=partyFacts(input);
  const dealer=units[0], swap=mc.findIndex((s)=>s?.swap && !s.start);
  if (swap<0 || !units[3] || !units[1] || !units[2] || !dealer || dealer.np.area==='none' || dealer.np.dies) return [];
  const front=units.slice(0,3).flatMap((u,i)=>skillsFor(u,i+1,input,dealer));
  const exchange=skillsFor(units[3],3,input,dealer);
  if (!exchange.some((p)=>p.late)) return [];
  const master=finishSkills(mc);
  const batteries=front.filter((p)=>p.np && !p.late);
  const turn=(steps)=>({do:steps,np:[1],cards:'brave-chain'});
  const variants=[];
  for (let mask=0;mask<2**batteries.length;mask++) {
    const first=new Set(batteries.filter((p,i)=>mask&(1<<i)));
    const initial=front.filter((p)=>first.has(p) || (!p.np && p.early && !p.late));
    const final=front.filter((p)=>!initial.includes(p));
    const np1=dealer.gauge+sum(initial,(p)=>p.np);
    const np2=sum(final.concat(exchange),(p)=>p.np);
    if (np1<100 || np2<50) continue;
    // An Arts NP may itself supply the shortfall. Keep such branches, but
    // prefer a split requiring no refund, then early protection and buffs.
    const priority=(p)=>Number(p.early)*4+Number(p.protect)*8+Number(p.own);
    const value=sum(initial,priority)-Math.max(0,100-np2)*2-Math.max(0,np1-100)*0.2;
    const waves=[{turns:[turn(initial.map((p)=>p.action)),
      turn([...final.map((p)=>p.action),{master:swap+1,swap:[3,1]},...exchange.map((p)=>p.action),...master])]}];
    variants.push({waves,value});
  }
  return variants.sort((a,b)=>b.value-a.value).slice(0,5).map((p)=>p.waves);
}
