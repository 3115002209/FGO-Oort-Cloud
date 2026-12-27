// Same-quest reserve checks are informational only. They do not enter the
// normal template list, party search, saved teams, or the rotation queue.
import { passengerPlaces, simCeAt } from '../team.js';

const places = (slots) => slots.map((i)=>i+1).join('、') + ' 号位';
const same = (a,b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v,i)=>v===b[i]);
const ownCap = (n) => Number.isInteger(n) && n > 0 && n <= 500;
const has = (obj, key) => obj && Object.hasOwn(obj,key);
const changed = (unit, ref) => !unit || !ref || ['level','np','fou','hpFou'].some((k)=>unit[k] !== ref[k]) ||
  !same(unit.skills,ref.skills) || !same(unit.appends,ref.appends) ||
  (unit.bond!=null && unit.bond!==(ref.bond ?? ref.bondLevel ?? 0));
const noSupportBoard = (v) => v && Object.keys(v).length===3 && ['squares','grand','stats'].every((k)=>same(v[k],[]));

// Passenger slots train 1–4★ units closest to bond 9 first. Use level
// and NP as tie breakers. A 5★ is only a fallback for a short roster.
export function reserveOrder(job,a,b) {
  const x=job.roster[a.name],y=job.roster[b.name];
  const atLimit=(u)=>u.bondLevel>=(u.rarity===5 ? u.bondCap : 9);
  return Number(x.uncertain)-Number(y.uncertain) || Number(atLimit(x))-Number(atLimit(y)) || Number(x.rarity===5)-Number(y.rarity===5) ||
    y.bondLevel-x.bondLevel || y.level-x.level || y.np-x.np || (x.id ?? 0)-(y.id ?? 0);
}

// Return null for ordinary, already usable templates. Blocked servant names,
// the original team and its filename stay out of the worker.
export function inspectBench({ t,index,names,at,own,ces,profile,quest,waves,options,supports,supportSettings,
    trusted,ceTrusted,supCe,skippedBond,masterLevels }) {
  const blocked = [], missingCe = [], worn = [];
  const remaining = new Map([...ces].map(([n,e])=>[n,e.count]));
  for (let k=0;k<names.length;k++) {
    if (k !== at && names[k] && !own.has(names[k])) blocked.push(k);
    const name = simCeAt(t,k);
    const ce = name && ces.get(name);
    if (k !== at && name) {
      if (!ce || !remaining.get(name)) missingCe.push(k);
      else remaining.set(name,remaining.get(name)-1);
    }
    worn.push(k !== at && ce ? ce : null);
  }
  if (!blocked.length && !missingCe.length) return null;
  const no = (reason) => ({reason:'同关预设 ' + index + ' · ' + reason});
  const front = [...new Set([...blocked,...missingCe].filter((k)=>k<3))];
  if (front.length) return no(places(front)+'为前排，从者或礼装不可用，保留原队。');
  if (missingCe.length) return no(places(missingCe)+'缺少同款主仓礼装，无法确认替代品的数值和活动加成。');
  if (!trusted) return no('导入批次未确认，无法核对后排。');
  if (t.format !== 'witchalice.team' || t.version !== 1 || names.length !== 6 || names.some((n)=>!n) ||
      !Array.isArray(t.sim?.units) || t.sim.units.length!==6 || !Array.isArray(t.ces) || t.ces.length!==6 ||
      t.server !== (options.server ?? 'CH') || !quest.war || t.quest?.war !== quest.war || t.quest?.phase !== quest.phase ||
      at < 0 || at >= 3 || !t.support?.servant || t.support.ceOnly ||
      (Array.isArray(options.supports) && !supports.includes(names[at])))
    return no('关卡、助战或六人槽位无法确认。');
  if (!waves || waves.length !== 1 || waves[0].turns.length !== 1 || Object.keys(t.plan).some((k)=>k!=='waves') ||
      t.run?.swap || t.run?.lanterns || t.run?.stop?.ignoreBond || t.run?.branches)
    return no('存在多回合、分支、退场或附加规则，无法确认后排全程不进场。');
  const turn = waves[0].turns[0];
  if (turn.repeat || turn.deck || turn.chain || !turn.np?.length || turn.do?.some((s)=>s.swap) ||
      !blocked.every((k)=>passengerPlaces({waves},names,at+1).includes(k+1)))
    return no('涉及换人或无法确认前排宝具清场，保留原队。');
  if (t.party === 'grand' || t.support.grand || supportSettings.grand || t.sim?.boards !== 'account' ||
      t.ces?.some((x)=>x && typeof x!=='string') ||
      t.sim?.units?.some((u,i)=>u?.grand || u?.grandCes ||
        (u?.board && (i!==at || !noSupportBoard(u.board))) || u?.codes))
    return no('含冠位、额外礼装或单独设置，无法保证效果一致。');
  if (t.master && (!has(masterLevels,t.master.equip) || masterLevels[t.master.equip] !== t.master.level))
    return no('御主礼装或等级无法核对。');
  if (supCe || simCeAt(t,at) || options.ce)
    return no('指定礼装或助战礼装可能改变原队条件，需人工核对。');
  for (let k=0;k<6;k++) {
    const u = t.sim?.units?.[k];
    const ref = k===at ? supportSettings : own.get(names[k]);
    if (!blocked.includes(k) && (ref?.uncertain || ref?.grand || changed(u,ref) || (k!==at && u.limit!==ref.limit)))
      return no((k+1)+' 号位练度或原有配置无法核实。');
    if (!worn[k]) continue;
    const e = worn[k];
    const copies = ceTrusted && profile.battleCes.filter((row)=>row?.id===e.id || row?.name===e.ce);
    const c = copies?.[0];
    if (!ceTrusted || copies?.length!==1 || c.n!==1 || ![0,1].includes(c.mlb) || !Number.isInteger(c.lv) ||
        (u?.ce && u.ce!==e.ce) ||
        !e.id || t.ces?.[k]!==e.ce || !has(t.sim?.ceIds,e.ce) || t.sim.ceIds[e.ce]!==e.id ||
        u?.ceLevel!==c.lv || u?.ceMlb!==Boolean(c.mlb) || e.ceMlb!==u.ceMlb || e.ceLevel!==u.ceLevel)
      return no((k+1)+' 号位礼装身份、份数、等级或满破状态无法逐项确认。');
  }
  const cap = profile.account?.costMax;
  if (!ownCap(cap) || (options.costMax != null && !ownCap(options.costMax)))
    return no('缺少本次账号导入的 COST 上限。');
  return {index, blocked, bonded:blocked.filter((k)=>skippedBond.has(names[k])), cap:Math.min(cap,options.costMax ?? cap),
    tpl:{names:names.map((n,k)=>blocked.includes(k)?null:n), at, mc:t.master?.equip ?? null, worn,
      extra:Array(6).fill(null), waves}};
}

const noEvent = (s) => Array.isArray(s?.extras) && !s.extras.length && !s.trim;
const cleanField = (field) => same(field,[1,2,3,4,5,6]);
const selfBuffs = ['upNpdamage','upAtk','upCriticaldamage','upCommandall','reduceHp'];
const basicCe = (ce,e) => ce?.id === e.id && !ce.trim && Array.isArray(ce.skills) && ce.skills.length &&
  (!e.ceMlb || (Array.isArray(ce.mlb) && ce.mlb.length)) && [...ce.skills,...(ce.mlb ?? [])].every((s)=>
    !s.when && Array.isArray(s.functions) && s.functions.length && s.functions.every((f)=>
      !f.qtvals?.length && !f.event && f.target==='self' && Array.isArray(f.svals) && f.svals.length &&
      (f.type==='gainNp' || (['addState','addStateShort'].includes(f.type) && selfBuffs.includes(f.buff?.type)))));

// A candidate is only advice. No team object, executable action, or original
// profile row is returned. The original front and original plan are replayed
// once, never passed to a planner that could change skills or add swaps.
export function reviewBench(check,job,data,pool,hazardous,replay) {
  const {tpl,index,blocked,bonded,cap} = check;
  const no = (reason) => ({reason:'同关预设 ' + index + ' · ' + reason});
  const q = data.quest;
  if (hazardous || q.waves.length!==1 || q.event!==0 || q.grandBoard || q.restrictions?.length || q.trim ||
      q.war!==job.quest.war || (job.quest.phase!=null && q.phase!==job.quest.phase))
    return no('活动加成、关卡限制、星盘或场地资料无法排除影响。');
  if (tpl.worn.some((e)=>e && !basicCe(data.ces?.[e.ce],e)))
    return no('礼装效果包含活动、队伍加成或未识别数据，无法确认等效。');
  const used = new Set(tpl.names);
  const candidates = pool.filter((m)=>{
    const unit = job.roster[m.name];
    return m.own && !used.has(m.name) && unit?.id && !unit.uncertain && !unit.grand &&
      unit.id === data.servants[m.name]?.id && noEvent(data.servants[m.name]) &&
      unit.rarity>=1 && unit.rarity<=5 && unit.bondLevel<(unit.rarity===5?10:9);
  }).sort((a,b)=>reserveOrder(job,a,b));
  if (candidates.length < blocked.length)
    return no(places(blocked)+'缺少符合持有、羁绊、唯一性与活动条件的后排候选。');
  const names = tpl.names.slice();
  const replacements = blocked.map((k,i)=>{
    const name = names[k] = candidates[i].name;
    const e = tpl.worn[k];
    return {place:k+1, name, level:job.roster[name].level, bond:job.roster[name].bondLevel,
      reason:bonded.includes(k)?'羁绊保护':'原从者不可用',
      equipment:e ? e.ce+' Lv.'+e.ceLevel+(e.ceMlb?' 满破':' 未满破') : '原位无礼装'};
  });
  // Use an upper bound, not an inferred discount. Support costs nothing.
  const upper = 5*16 + tpl.worn.filter(Boolean).length*12;
  if (upper>cap) return no('按自有从者及礼装的 COST 上界 '+upper+'，无法保证不超出 '+cap+'。');
  const low = replay({...tpl,names});
  const turn = low?.waves?.[0]?.turns?.[0];
  if (!turn?.cleared || low.notes?.length || turn.died?.length || turn.waiting || turn.came?.length ||
      !cleanField(turn.start?.field) || !turn.steps.every((step)=>cleanField(step.field)) ||
      !turn.chain.some((hit)=>hit.kind==='np' && hit.targets?.some((target)=>target.damage>0)) ||
      !turn.chain.every((hit)=>hit.noTarget || (hit.kind==='np' && hit.place<=3 && !hit.low && !hit.missing)) ||
      turn.allies?.length!==6 || !turn.allies.every((a)=>a && !a.dead && a.hp>0))
    return no('低乱数回放未证明前排全员存活、宝具直接清场且无候补进场。');
  return {index,replacements,upper,cap,eraReviewRequired:true,autoEligible:false};
}
