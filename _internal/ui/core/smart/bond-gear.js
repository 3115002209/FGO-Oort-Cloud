// Only public CN catalogue entries with an unconditional party bonus and a
// matching main-inventory row may enter the worker. Gallery ownership, a CE
// name or a servant's personal Grand Connect CE is not proof of a bonus.
import { grandSettings, isGrandPlace, simCeAt, simCesAt } from '../team.js';

const between = (v,lo,hi) => Number.isInteger(v) && v>=lo && v<=hi;
export const equipmentCost = (ce) => ce ? ce.cost ?? [0,1,3,5,9,12][ce.rarity] ?? 12 : 0;
export const servantCost = (s) => between(s.cost,0,99) ? s.cost : [0,3,4,7,12,16][s.rarity] ?? 16;

export function bondInventory(opts,trusted,ces) {
  if (opts.autoBondGear===false || (opts.server ?? 'CH')!=='CH') return null;
  const {profile,ceLibrary:library}=opts;
  const skip=(reason)=>({items:[],reason});
  if (!trusted || !Array.isArray(profile?.battleCes)) return skip('缺少已核实的主仓礼装记录');
  if (!profile.battleCes.length) return skip('主仓没有可用礼装');
  if (!between(profile.account?.costMax,1,500) || (opts.costMax!=null && !between(opts.costMax,1,500)))
    return skip('未确认账号 COST 上限');
  if (library?.server!=='CH' || !Array.isArray(library.ces)) return skip('缺少国服羁绊礼装资料');
  const items=[];
  for (const entry of library.ces) {
    const b=entry?.bond, held=ces.get(entry?.name);
    if (!held || !held.id || held.id!==entry.id || entry.category!=='bond' || entry.eventBonus ||
        !['party','flat'].includes(b?.kind) || !Array.isArray(b.only) || b.only.length ||
        !between(b.cost,1,99)) continue;
    const rows=profile.battleCes.filter(e=>e?.id===entry.id || e?.name===entry.name);
    const e=rows[0];
    if (rows.length!==1 || e.id!==entry.id || e.name!==entry.name || e.rarity!==entry.rarity ||
        !between(e.rarity,1,5) || !between(e.n,1,9999) || !between(e.mlb,0,e.n) || e.storage===true || e.status===6 ||
        !between(e.lv,1,100) || items.some(c=>c.id===e.id)) continue;
    held.cost=b.cost; // e.g. the 4-star portraits cost 5, not 9.
    // The grouped inventory reports only maximum level and MLB count.
    // A mixed group cannot prove that the highest-level copy is MLB.
    if (e.mlb!==0 && e.mlb!==e.n) continue;
    items.push({...held,kind:b.kind,value:b.value});
  }
  return {items,base:between(opts.quest.bond,1,999999) ? opts.quest.bond : null,
    reason:items.length ? '' : '未找到可确认副本、等级与突破状态的全队羁绊加成礼装'};
}

// The library quotes MLB effects. Read the active skill for this copy, using
// the player's rate before any friend-only multiplier. Ignore unknown effects.
const rewards=new Set(['servantFriendshipUp','qpDropUp','friendPointUpDuplicate','expUp','userEquipExpUp']);
function bonus(item,ce) {
  if (ce?.id!==item.id || ce.name!==item.ce) return null;
  const skills=item.ceMlb ? ce.mlb : ce.skills;
  if (!Array.isArray(skills) || skills.length!==1 || !skills[0] || skills[0].when) return null;
  const {functions,detail}=skills[0];
  if (!Array.isArray(functions) || functions.some(f=>!rewards.has(f?.type) || f.qtvals?.length || f.event)) return null;
  if (item.kind==='rewardOnly' && functions.length && item.ceMlb) return {...item,rate:0,flat:0};
  const effects=functions.filter(f=>f.type==='servantFriendshipUp');
  if (effects.length!==1 || effects[0].target!=='ptFull' || effects[0].tvals?.length ||
      !Array.isArray(effects[0].svals) || effects[0].svals.some(v=>!v || v.Individuality)) return null;
  const match=/(?:牵|羁)绊点数增加(\d+(?:\.\d+)?)(%?)/.exec(detail);
  if (!match || (item.kind==='party')!==!!match[2] || !(Number(match[1])>0) ||
      (item.ceMlb && item.value!=='+'+match[1]+match[2])) return null;
  return {...item,rate:match[2] ? Number(match[1]) : 0,flat:match[2] ? 0 : Number(match[1])};
}

// Each item represents one proven copy. Optimise occupied slots, then the
// known gain. Without a base bond value keep rate and flat points separate.
function choose(items,normal,reward,budget,base) {
  const size=x=>x.normal.length+x.reward.length;
  const gain=x=>base ? x.rate*base/100+x.flat : x.rate;
  const better=(a,b)=>!b || (size(a)-size(b) || gain(a)-gain(b) || a.flat-b.flat || b.cost-a.cost)>0;
  const empty={normal:[],reward:[],rate:0,flat:0,cost:0};
  const states=new Map([['0/0/0',empty]]);
  let best=empty;
  for (const item of items) {
    for (const prev of [...states.values()]) {
      for (const slot of ['reward','normal']) {
        const free=slot==='reward';
        if (free ? !item.ceMlb || prev.reward.length>=reward : item.kind==='rewardOnly' || prev.normal.length>=normal) continue;
        const cost=prev.cost+(free ? 0 : item.cost);
        if (cost>budget) continue;
        const next={...prev,[slot]:[...prev[slot],item],cost,rate:prev.rate+item.rate,flat:prev.flat+item.flat};
        const key=[next.normal.length,next.reward.length,cost].join('/');
        if (better(next,states.get(key))) states.set(key,next);
        if (better(next,best)) best=next;
      }
    }
  }
  return best;
}

export const slotName=({place,slot})=>place+' 号位'+(slot==='reward'?'冠位报酬槽':slot==='bond'?'专属羁绊槽':'通常槽');
export const gearEffect=e=>e.slot==='bond' ? (e.mode==='np50'?'连结 NP 50%':'原效果') :
  e.rate?'+'+e.rate+'%':e.flat?'+'+e.flat+' 点':'报酬加成';
export function gearReport(added,missing,reason) {
  return {added,missing,warning:missing.length ?
    '礼装未填满，'+missing.map(slotName).join('、')+'仍为空。'+reason+'。' : ''};
}

// A saved team's preview never mutates it or grants launch approval. The
// solver rebuilds and audits its exact commands before using these changes.
export function proposeBondGear(source,job,data) {
  const team=structuredClone(source);
  const gear=job.bondGear;
  const normal=[],reward=[],personal=[],held=new Map(),added=[];
  let cost=0,invalid=false;
  for (const [i,name] of team.servants.entries()) {
    if (!name || i+1===team.supportPlace) continue;
    const entry=team.ces?.[i], unit=team.sim?.units?.[i];
    const svt=data.servants?.[name],ref=job.roster[name] ?? job.bond15Roster?.[name];
    const grand=isGrandPlace(entry);
    const extra=grandSettings(team,i).grandCes;
    const worn=simCeAt(team,i);
    if (!worn) normal.push({place:i+1,slot:'normal'});
    if (grand && !extra[1]) reward.push({place:i+1,slot:'reward'});
    if (grand && !extra[0]) personal.push({place:i+1,slot:'bond'});
    if (!ref?.id || !unit || ref.id!==svt?.id || ref.rarity!==svt.rarity ||
        (grand && (!ref.grand || !data.quest.grandBoard)) ||
        (entry && !grand && typeof entry!=='string') ||
        (unit.ce && unit.ce!==worn) ||
        (unit.grandCes && JSON.stringify(unit.grandCes)!==JSON.stringify(extra))) invalid=true;
    if (svt) cost+=servantCost(svt);
    for (const name of simCesAt(team,i)) {
      const ce=gear?.worn?.[name];
      if (!ce || !ce.id || ce.id!==data.ces?.[name]?.id || (team.sim?.ceIds?.[name] && team.sim.ceIds[name]!==ce.id))
        invalid=true;
      else {
        const used=(held.get(ce.id) ?? 0)+1;
        if (used>ce.count) invalid=true;
        held.set(ce.id,used);
      }
    }
    if (worn) cost+=equipmentCost(gear?.worn?.[worn]);
  }
  const finish=(reason)=>({team,cost:invalid ? null : cost,bondGear:gearReport(added,[...normal,...reward,...personal],
    [normal.length || reward.length || invalid ? reason : '',personal.length?'专属槽需要核实从者和对应的羁绊礼装':''].filter(Boolean).join('。'))});
  if (!gear || gear.reason) return finish(gear?.reason ?? '未启用自动补装');
  if (invalid || !job.trusted || !job.ceTrusted || data.quest.id!==job.quest.id || team.quest?.id!==job.quest.id ||
      (team.quest.war!=null && team.quest.war!==data.quest.war) || (team.server && team.server!==job.params.server) ||
      [data.stale,data.failed].some(x=>x===true || x?.length)) return finish('自有阵容、关卡或已装备礼装资料未通过核对');
  if (!job.costMax || cost>job.costMax) return finish('无法确认剩余 COST');
  for (const row of [...personal]) {
    const i=row.place-1, id=data.servants[team.servants[i]].id;
    const ce=gear.personal?.[id], unit=team.sim.units[i];
    if (!ce || ce.owner!==id || held.has(ce.id) || data.ces[ce.ce]?.id!==ce.id ||
        job.params.ceIds[ce.ce]!==ce.id || (team.sim.ceIds?.[ce.ce]!=null && team.sim.ceIds[ce.ce]!==ce.id)) continue;
    const entry=team.ces[i];
    entry.bond=ce.ce;
    if (ce.mode==='np50') entry.bondType='np50';
    if (unit.grandCes) unit.grandCes[0]=ce.ce;
    unit.grandCeLevels=[ce.ceLevel,unit.grandCeLevels?.[1] ?? 1];
    (team.sim.ceIds ??= {})[ce.ce]=ce.id;
    held.set(ce.id,1);
    personal.splice(personal.indexOf(row),1);
    team.eraReviewRequired=true;
    added.push({...row,name:ce.ce,id:ce.id,mode:entry.bondType ?? 'initial',level:ce.ceLevel,cost:0,mlb:true});
  }
  // The maximum level of a group proves the level of *every* copy only
  // when that maximum is 1. Never assign the same CE to both Grand slots.
  const available=gear.items.filter(e=>job.params.ceIds[e.ce]===e.id &&
      (team.sim?.ceIds?.[e.ce]==null || team.sim.ceIds[e.ce]===e.id))
    .flatMap(e=>{
      const copies=e.ceLevel===1 ? e.count : 1;
      return Array(Math.max(0,Math.min(normal.length+reward.length,copies-(held.get(e.id) ?? 0)))).fill(e);
    })
    .map(e=>bonus(e,data.ces?.[e.ce])).filter(Boolean).sort((a,b)=>b.rate-a.rate || b.flat-a.flat || a.id-b.id);
  const chosen=choose(available,normal.length,reward.length,job.costMax-cost,gear.base);
  for (const slots of [normal,reward]) {
    if (!slots.length) continue;
    for (const item of chosen[slots[0].slot]) {
      const at=slots.findIndex(({place,slot})=>team.ces?.[place-1]?.[slot==='reward'?'normal':'reward']!==item.ce);
      if (at<0) continue;
      const [{place,slot}]=slots.splice(at,1), i=place-1;
      const unit=team.sim.units[i];
      team.ces ??= Array(team.servants.length).fill(null);
      if (isGrandPlace(team.ces[i])) team.ces[i][slot]=item.ce;
      else team.ces[i]=item.ce;
      if (slot==='normal') {
        Object.assign(unit,{ceLevel:item.ceLevel,ceMlb:item.ceMlb});
        cost+=item.cost;
      } else {
        unit.grandCeLevels=[unit.grandCeLevels?.[0] ?? 1,item.ceLevel];
        if (unit.grandCes) unit.grandCes[1]=item.ce;
      }
      (team.sim.ceIds ??= {})[item.ce]=item.id;
      team.eraReviewRequired=true;
      added.push({place,slot,id:item.id,name:item.ce,cost:slot==='normal'?item.cost:0,
        level:item.ceLevel,mlb:item.ceMlb,rate:item.rate,flat:item.flat});
    }
  }
  const remaining=job.costMax-cost;
  return finish(available.length>added.filter(e=>e.slot!=='bond').length ? (reward.length ? '冠位报酬槽需要可确认的满破礼装' :
    '剩余 COST '+remaining+'，不足以装备其余候选礼装') : '没有更多能核实库存与效果的全队加成礼装');
}
