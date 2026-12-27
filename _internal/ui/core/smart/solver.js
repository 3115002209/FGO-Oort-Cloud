// Pure local search. The worker never sees account keys or the user-data dump.
// Build ordinary, editable native teams. Do not write files, pick a party
// preset, run a quest or mutate a saved template while exploring candidates.
import { inputOf, poolOf, proposeParties, teamOf } from '../finder.js';
import { certifyExactPlan, npFacts, partyFacts, planQuest, skillFacts, slotsOf, spreadsOf } from '../planner.js';
import { runAt } from '../sim.js';
import { makeUnit } from '../sim/units.js';
import { bindPanel, measuredAttack } from '../sim/panel.js';
import { npOfUnit, skillOf } from '../sim/forms.js';
import { isPillarQuest } from '../sim/pillar.js';
import { hasMayallSeal, inspectMayall, mayallOpening } from './mechanics.js';
import { choiceOf, colourOfPick } from '../choices.js';
import { cardColourOf, chainOf } from '../team.js';
import { alternateParties, formNotesFor, kitOptions, kitsFor, redrawParties } from './kits.js';
import { fullSupportBoard, observedSupport, pillarBonus, supportBoard } from './support-trial.js';
import { BLACK_GRAIL, safeWaves } from './prepare.js';
import { reserveOrder, reviewBench } from './bench.js';
import { equipmentCost, servantCost, gearReport, proposeBondGear, slotName, gearEffect } from './bond-gear.js';
import { grandParty } from './grand-gear.js';
import { openingChain, repeatParties, repeatPlans } from './raid.js';
import { breakBars, breakPlans, commandOdds, commandTrace, relayParties, relayPlans, waveFinish } from './relay.js';

const DEALS = 60;
const sum = (rows, value) => rows.reduce((n, r) => n + value(r), 0);
const questCost = (member, data) => member?.own ? servantCost(data.servants[member.name]) : 0;
const supportOf = (party) => party.members.find((m) => m && !m.own)?.name ?? '';
const partyKey = (p) => JSON.stringify([p.members.map((m) => [m?.key,m?.settings.limit,m?.settings.level,m?.settings.np,m?.settings.grandCes,m?.settings.grandBond]),
  p.mc, p.trialNotes, p.ces.map((c) => c && [c.ce,c.id,c.ceLevel,c.ceMlb])]);
const now = () => performance.now();
const fixedCards = (waves) => waves.some((w)=>w.turns.some((t)=>t.chain?.some(cardColourOf)));
const isCapped = (job,m) => Boolean(m?.own && job.bond15Roster?.[m.name]);
const isMissing = (job,m) => Boolean(!m?.own && job.missingSupports?.includes(m?.name));

// Fill only generated formations, before planning. Preserve every active
// slot, including the planned Order Change member. A preferred reserve
// cannot consume the COST needed for the remaining places.
function fillReserves(job,data,pool) {
  const ranked=pool.filter((m)=>m.own && !isCapped(job,m) && job.roster[m.name].rarity>=1)
    .sort((a,b)=>reserveOrder(job,a,b));
  const charges=new Map(ranked.map((m)=>[m,questCost(m,data)]));
  const cheap=ranked.slice().sort((a,b)=>charges.get(a)-charges.get(b));
  return (active,ce=null)=>{
    const members=active.slice();
    const owns=(m)=>members.some(u=>u?.own && u.name===m.name);
    const total=active.some((m)=>!m.own)?6:5;
    const needed=total-members.length;
    if (needed<=0) return members;
    let budget=(job.costMax ?? Infinity)-sum(active,(m)=>questCost(m,data))-equipmentCost(ce);
    const cheapest=(n,omit)=>{
      let cost=0;
      for (const m of cheap) {
        if (n<=0) break;
        if (owns(m) || m===omit) continue;
        cost+=charges.get(m);
        n--;
      }
      return n>0 ? Infinity:cost;
    };
    const count=Math.min(needed,ranked.length-members.filter((m)=>m?.own && !isCapped(job,m)).length);
    if (cheapest(count)>budget) return null;
    for (const m of ranked) {
      if (members.length===active.length+count) break;
      const charge=charges.get(m);
      if (owns(m) || budget-charge<cheapest(active.length+count-members.length-1,m)) continue;
      members.push(m);
      budget-=charge;
    }
    return members;
  };
}

function rosterPool(job, data) {
  const { pool, missing } = poolOf(data, job);
  const restrictions = data.quest.restrictions ?? [];
  const traits = restrictions.filter((r) => r.range === 'equal' && r.type === 'individuality').flatMap((r) => r.vals ?? []);
  const allowed = pool.filter((m) => {
    const svt = data.servants[m.name];
    if (traits.length && !(svt?.traits ?? []).some((v) => traits.includes(v))) return false;
    const ref = m.own ? job.roster[m.name] : job.supportSettings;
    if ((ref.id && svt.id && ref.id !== svt.id) || (ref.rarity != null && svt.rarity != null && svt.rarity !== ref.rarity)) {
      missing.push(m.name);
      return false;
    }
    const preferred=ref.selectedForm ?? ref.lastForm;
    if (m.own && preferred!=null && kitsFor(job,data,m).some(k=>k.limits.includes(preferred)))
      m.settings.limit=preferred;
    if (data.quest.grandBoard && ref.grand) m.settings.grand = true;
    if (!m.own) {
      const row=observedSupport(job,data,m.name);
      m.boardReading=supportBoard(data,svt,row);
      Object.assign(m.settings, { skills: ref.skills, appends: ref.appends, fou: ref.fou, hpFou: ref.hpFou, bond:ref.bond,
        level: ref.level, np: ref.np, board:m.boardReading.board });
      // A detected Grand Connect belongs to one specific borrowed servant.
      // Neither a Grand icon nor a free-form CE name proves a starting 50%.
      const ce=ref.bondCes?.[m.name];
      if (m.settings.grand && data.quest.grandBoard && ['np50','initial'].includes(ref.grandBond) &&
          Number.isSafeInteger(ce?.owner) && ce.owner>0 && ce.owner===svt.id &&
          Number.isSafeInteger(ce.id) && ce.id>0 && ce.id===job.params.ceIds?.[ce.ce] &&
          ce.id===data.ces?.[ce.ce]?.id && ce.ceLevel===1 && ce.ceMlb===true) {
        Object.assign(m.settings,{grandCes:[ce.ce,null],grandBond:ref.grandBond,grandCeLevels:[1,1]});
      }
    }
    return true;
  });
  return { pool: allowed, missing };
}

function candidate(job, data, p, source) {
  p=grandParty(job,data,p,source==='本地队伍');
  if (!p) return null;
  const { members, ces } = p;
  const own = members.filter((m) => m?.own);
  const places = members.filter(Boolean);
  if (!own.length || places.length - own.length > 1 || new Set(own.map((m) => m.name)).size !== own.length) return null;
  if (job.supports.length && !supportOf(p)) return null;
  if (p.mc && !data.mcs?.[p.mc]) return null;
  if (ces.some((ce) => ce && (!data.ces?.[ce.ce] || (ce.id && data.ces[ce.ce].id && ce.id !== data.ces[ce.ce].id)))) return null;
  for (const rule of data.quest.restrictions ?? []) {
    if (rule.type === 'myGrandSvt' && !own.some((m) => m.settings.grand &&
        (data.servants[m.name].traits ?? []).some((t) => rule.vals?.includes(t)))) return null;
  }
  const cost = sum(own, (m) => questCost(m, data)) + sum(ces, (ce) => equipmentCost(ce)) -
    equipmentCost(ces[members.findIndex((m) => m && !m.own)]);
  if (job.costMax != null && cost > job.costMax) return null;
  // Automatic searches use independent minimum ranks for buffers.
  // A measured or explicitly selected loan always keeps its own stats.
  const borrowed=members.find(m=>m && !m.own);
  const wantsHelper=borrowed && (members[0]?.own || p.dealer && p.dealer!==borrowed.name);
  if (source!=='本地队伍' && wantsHelper && job.helperRank) {
    const adjusted=members.map(m=>m===borrowed?{...m,settings:{...m.settings,...job.helperRank}}:m);
    return {...p,members:adjusted,source,cost,ceIds:job.params.ceIds,helperRank:true};
  }
  return { ...p, source, cost, ceIds: job.params.ceIds };
}

function preset(job, data, pool, tpl) {
  const members = tpl.names.map((n, i) => n ? pool.find((m) => m.name === n && m.own === (tpl.at !== i)) : null);
  if (members.includes(undefined)) return null;
  if (tpl.savedRank && members[tpl.at]) {
    const loan=members[tpl.at];
    members[tpl.at]={...loan,settings:{...loan.settings,...tpl.savedRank}};
  }
  // A saved battle form must survive re-evaluation even after a newer
  // account import reports the same servant at final ascension.
  for (const [i,limit] of (tpl.limits ?? []).entries()) {
    const m=members[i];
    if (limit==null) continue;
    const kit=kitsFor(job,data,m).find(k=>k.limits.includes(limit));
    if (!kit) continue;
    const selected=m.own ? job.roster[m.name].selectedForm:null;
    if (selected!=null && !kit.limits.includes(selected)) return null;
    members[i]={...m,settings:{...m.settings,limit}};
  }
  // Preserve the actual saved equipment. A new support selection must not
  // silently upgrade an existing preset to Grand Connect.
  if (members[tpl.at]?.settings.grandCes) {
    const {grandCes,grandBond,grandCeLevels,...settings}=members[tpl.at].settings;
    members[tpl.at]={...members[tpl.at],settings};
  }
  for (const [i, row] of tpl.extra.entries()) {
    if (!row) continue;
    const m = members[i];
    if (!m?.settings.grand || row.slots.some((s) => s && (!data.ces?.[s.ce] ||
        (s.id && data.ces[s.ce].id && data.ces[s.ce].id !== s.id)))) return null;
    members[i] = { ...m, settings:{ ...m.settings, grandCes:row.slots.map((s) => s?.ce ?? null),
      grandBond:row.mode, grandCeLevels:row.slots.map((s) => s?.ceLevel ?? 1) } };
  }
  return candidate(job, data, { members, mc: tpl.mc, ces: tpl.worn, waves: tpl.waves }, '本地队伍');
}

function proposals(job, data, pool, ownCe, budget) {
  const sup = job.supCe;
  const result = proposeParties(data, pool, {
    mcs: job.params.mcs, ce: ownCe?.ce, supportCe: sup?.ce, needSupport: job.supports.length > 0,
    // A borrowed damage dealer is the preferred core. Own servants are still
    // searched, but more of the fixed candidate budget goes to borrowed cores.
    mcsEach: 2, dealers: 6, supportDealers: 12, helpers: 6, candidates: 84, seconds: budget,
  });
  const fill=fillReserves(job,data,pool);
  return result.checked.map((p) => {
    // Charge screening is only a heuristic. Use the imported CE level, limit
    // break and Mystic Code level for planning and the independent final checks.
    const ownDealer = p.members[0]?.own ? 0 : -1;
    const swap=data.mcs?.[p.mc]?.skills?.some((s)=>s?.functions?.some((f)=>f.type==='replaceMember'));
    // Multi-wave plans may need all three owned front-line attackers
    // with the required loan in reserve. Keep that explicit loan slot.
    const keep=Math.max(swap?4:3,p.members.findIndex((m)=>m && !m.own)+1);
    const members=fill(p.members.slice(0,keep),ownDealer===0?ownCe:null);
    if (!members) return null;
    const ces = members.map((m, k) => !m.own ? sup : k === ownDealer && ownDealer >= 0 ? ownCe : null);
    return candidate(job, data, { ...p, members, ces }, '智能搜索');
  }).filter(Boolean);
}

// Keep a cheap, class-aware shortlist alongside the general planner. Its
// charge check otherwise keeps parties whose expensive back row cannot fit,
// or the first few equally scored borrowed damage dealers only.
function focusedParties(job,data,pool,needed=0,repeats=null) {
  const foes=data.quest.waves[0].enemies;
  const own=pool.filter((m)=>m.own);
  const byCost=(a,b)=>questCost(a,data)-questCost(b,data) ||
    Number(job.roster[a.name].uncertain)-Number(job.roster[b.name].uncertain) ||
    job.roster[b.name].bondLevel-job.roster[a.name].bondLevel;
  const bench=own.filter((m)=>!isCapped(job,m)).sort(byCost);
  const fill=fillReserves(job,data,pool);
  const skills=new Map(), helperNps=new Map();
  const dealers=[];
  for (const m of pool) {
    const s=data.servants[m.name];
    // Use the same active ascension, skill slots and NP as the replay. A
    // raw skill array may contain several versions of just one slot.
    const set={...m.settings,limit:s.lockLimit ?? m.settings.limit,np:s.lockNp ?? m.settings.np};
    const u=makeUnit(1,m.name,s,set,null,[],{event:data.quest.event,rules:data.rules?.traits,support:!m.own});
    skills.set(m,[1,2,3].map((n)=>skillFacts(skillOf(u,n),u.skillLv[n-1])).filter((x)=>x && !x.start && !x.npNeed));
    const np=npOfUnit(u);
    const fn=np?.functions?.find((f)=>f.type?.startsWith('damageNp'));
    if (!fn) {
      if (np) helperNps.set(m,npFacts(np,u.npLevel));
      continue;
    }
    const colour=({1:'arts',2:'buster',3:'quick'})[np.card];
    const affinity=sum(foes,(e)=>data.rules?.classes?.[s.className]?.[e.className] ?? 1000)/foes.length;
    const area=foes.length>1 && fn.target!=='enemyAll' ? 0.3 : 1;
    const value=fn.svals?.[u.npLevel-1]?.Value ?? fn.svals?.[0]?.Value ?? 0;
    const special=foes.length===1 ? npFacts(np,u.npLevel).special?.find((s)=>foes[0].traits?.includes(s.trait)):null;
    const strength=affinity*area*u.atk*value*({buster:1.5,quick:0.8,arts:1}[colour] ?? 1)*(1+(special?.value ?? 0)/100)/1e8;
    const battery=sum(skills.get(m),(s)=>sum(s.charge,(x)=>['self','ally','all'].includes(x.to)?x.np:0))+
      sum(s.appends ?? [],(a)=>{
        const lv=set.appends?.[(a.num ?? 100)-100];
        return lv ? sum(skillFacts(a,lv).charge,(x)=>x.to==='self'?x.np:0) : 0;
      });
    dealers.push({m,colour,battery,strength,single:fn.target!=='enemyAll'});
  }
  dealers.sort((a,b)=>b.strength-a.strength || b.battery-a.battery || Number(isMissing(job,b.m))-Number(isMissing(job,a.m)));
  // Keep high self-charge single-target loans in contention even when
  // ten class-advantaged NPs outrank them before buffs/charge are known.
  const borrowed=dealers.filter((x)=>!x.m.own);
  const batteries=foes.length===1 ? borrowed.filter((x)=>x.single && x.battery>=50).slice(0,4) : [];
  const loans=(size)=>job.supportRole==='helper' ? [] : [...new Set([...borrowed.slice(0,size),...batteries])];
  const attackers=(match,size)=>job.supportRole==='dealer' ? [] : dealers.filter((x)=>match(x.m)).slice(0,size);
  if (repeats && !needed && foes.length===1 && isPillarQuest(data.quest)) {
    const main=[...loans(18),...attackers((m)=>m.own,6)];
    for (const {active,mc,chainFit,chainOnly,relayFit} of repeatParties(job,data,pool,main,skills,helperNps)) {
      for (const ce of active[0].own?job.ownCes:[null]) {
        const members=fill(active,ce);
        if (!members) continue;
        const ces=members.map((m,k)=>!m.own?job.supCe:k===0?ce:null);
        const p=candidate(job,data,{members,mc,ces,dealer:active[0].name,chainFit,chainOnly,relayFit},'同核双宝具');
        if (p) repeats.push(p);
      }
    }
  }
  const best=[];
  // Keep both ownership paths. An owned attacker with a borrowed matching
  // buffer may be the only one with enough charge, even at lower NP level.
  const shortlist=[...loans(10),...attackers((m)=>m.own && !isCapped(job,m),10)];
  if (needed) shortlist.push(...attackers((m)=>isCapped(job,m),10));
  const mc=job.params.mcs.find((n)=>data.mcs?.[n]) ?? null;
  const swapMc=job.params.mcs.find((n)=>data.mcs?.[n]?.skills?.some((s)=>s?.functions?.some((f)=>f.type==='replaceMember')));
  for (const {m:dealer,colour,battery,strength} of shortlist) {
    const helper=(m)=>{
      let charge=0,boost=0;
      const reaches=(x)=>['all','ally','others'].includes(x.to);
      for (const s of skills.get(m)) {
        charge+=sum(s.charge,(x)=>reaches(x)?x.np:0);
        boost+=sum(s.buffs,(b)=>!reaches(b) || (b.colour && b.colour!==colour) ? 0 :
          ['card','atk','power','np'].includes(b.kind) ? b.value : 0);
        boost+=sum(s.debuffs,(d)=>['def','cardDef'].includes(d.kind)?d.value:0);
      }
      return {m,boost,charge,value:boost+Math.min(Math.max(0,100-battery),charge)*2};
    };
    const helpers=pool.filter((m)=>m!==dealer && (!dealer.own?m.own:true)).map(helper)
      .sort((a,b)=>b.value-a.value || questCost(a.m,data)-questCost(b.m,data) ||
        Number(isMissing(job,b.m))-Number(isMissing(job,a.m)));
    const regular=helpers.filter((h)=>h.m.own && !isCapped(job,h.m));
    const candidates=[...regular.slice(0,5),...regular.slice(5).sort((a,b)=>byCost(a.m,b.m)).slice(0,2),
      ...helpers.filter((h)=>!h.m.own).slice(0,6),
      ...helpers.filter((h)=>isCapped(job,h.m) && h.value>0).slice(0,5)];
    if (own.length===1 || (needed && bench.length<2)) candidates.push(null);
    const combos=[];
    for (let i=0;i<candidates.length;i++) for (const b of candidates.slice(i+1)) {
      const a=candidates[i];
      const front=[dealer,a.m,...(b?[b.m]:[])];
      const remaining=needed-front.filter((x)=>isCapped(job,x)).length;
      if (front.filter((x)=>!x.own).length!==1 || remaining<0 || remaining>1) continue;
      const swaps=swapMc && front.length===3 ? helpers.filter((h)=>h.m.own && !front.includes(h.m) &&
        h.value>0 && Number(isCapped(job,h.m))===remaining).slice(0,2):[];
      for (const swap of [...(remaining?[]:[null]),...swaps]) {
        const active=swap?[...front,swap.m]:front;
        const charge=battery+a.charge+(b?.charge ?? 0)+(swap?.charge ?? 0);
        const boost=a.boost+(b?.boost ?? 0)+(swap?.boost ?? 0);
        const fit=strength*(1+boost/100)*(charge>=100?1:0.4+Math.max(0,charge)/200);
        for (const ce of dealer.own?job.ownCes:[null]) {
          const members=fill(active,ce);
          if (!members) continue;
          const ces=members.map((m,k)=>!m.own?job.supCe:k===0?ce:null);
          const p=candidate(job,data,{members,mc:swap?swapMc:mc,ces,dealer:dealer.name},'智能搜索');
          if (!p) continue;
          // A last-turn specialist such as Oberon may lock the target's
          // next turn. Prefer bringing that buffer on after the others.
          const finisher=swap && (data.servants[swap.m.name].id===2800100 ||
            skills.get(swap.m).some((s)=>s.buffs.some((b)=>b.boost)));
          p.selfChargedLoan=batteries.some((x)=>x.m===dealer);
          p.fit=fit+(isMissing(job,front.find((m)=>!m.own))?1:0)+(finisher?2:0);
          combos.push(p);
        }
      }
    }
    combos.sort((a,b)=>b.fit-a.fit || a.cost-b.cost);
    best.push(...bySupport(combos).slice(0,5));
  }
  return best.sort((a,b)=>b.fit-a.fit || a.cost-b.cost);
}

// The native proposal filter checks charging for one turn per wave. An empty
// result there must not suppress card-only and delayed NP attempts entirely.
function reserveParties(job, data, pool, seen) {
  const cores = pool.filter((m) => !m.own && !seen.has(m.name));
  if (!job.supports.length && !seen.size) cores.push(null);
  const own = pool.filter((m) => m.own);
  const strength = (m) => {
    const svt = data.servants[m.name];
    const favorable = data.quest.waves.some((w) => w.enemies?.some((e) =>
      data.rules?.classes?.[svt.className]?.[e.className] > 1000));
    const helpers = (svt.skills ?? []).some((s) => s?.functions?.some((f) =>
      f.type === 'gainNp' && f.target !== 'self'));
    return (helpers ? 500 : 0) + (favorable ? 150 : 0) + m.settings.level + m.settings.np * 8;
  };
  const ordered = own.map((m) => [m,strength(m)]).sort((a,b) => b[1]-a[1]).map(([m]) => m);
  const mc = job.params.mcs.find((n) => data.mcs?.[n]) ?? null;
  const fill=fillReserves(job,data,pool);
  return cores.slice(0,12).map((core) => {
    const members = fill(core ? [core, ...ordered.slice(0,2)] : ordered.slice(0,3),job.ownCes[0]);
    if (!members) return null;
    const ces = members.map((m,k) => !m.own ? job.supCe : k === Number(!!core) ? job.ownCes[0] : null);
    return candidate(job, data, {members, mc, ces}, '补充搜索');
  }).filter(Boolean);
}

// Round-robin by support before refining similar compositions. This keeps
// alternate cores in the result even if a single dealer dominates the ranking.
function bySupport(list) {
  const groups = new Map();
  for (const p of list) {
    const key = supportOf(p);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const queues = [...groups.values()];
  return Array.from({ length: Math.max(0, ...queues.map((q) => q.length)) },
    (_, i) => queues.flatMap((q) => q[i] ? [q[i]] : [])).flat();
}

// Start with one candidate per support, then compare the other source
// of damage before spending a short 1T search on near-identical parties.
// The replay still determines which slot actually deals the damage.
export function searchOrder(parties, compareDealers) {
  const queue = bySupport(parties);
  if (!compareDealers) return queue;
  const width = new Set(queue.map(supportOf)).size;
  const owned = (p) => Boolean(p.members[0]?.own);
  const first = queue.slice(0, width);
  if (first.some(owned) && first.some((p) => !owned(p))) return queue;
  const other = queue.findIndex((p) => owned(p) !== owned(first[0]));
  if (other > width) queue.splice(width, 0, ...queue.splice(other, 1));
  return queue;
}

// Interleave by core after expansion so a large number of variants for
// one friend cannot crowd out the other friends. Borrowed CEs are free.
// Never change a local team, an observed build or a borrowed buffer.
function loanChoices(parties,ce,role) {
  const choices=ce ? parties.flatMap((p)=>{
    if (p.source==='本地队伍' || !p.members[0] || p.members[0].own || p.ces[0]) return [p];
    return [{...p,ces:[ce,...p.ces.slice(1)],assumedSupportCe:true},p];
  }) : parties.slice();
  // The initial position is only a planning hint. Actual NP damage is
  // checked separately, including for swaps and archived formations.
  if (role==='dealer' || role==='helper') {
    const wrong=(p)=>Number(Boolean(p.members[0]?.own)!==(role==='helper'));
    choices.sort((a,b)=>wrong(a)-wrong(b));
  }
  return choices;
}

// Compare a best-case borrowed attacker to an ordinary replay without
// changing any measured panel, owned card, NP level or starting gauge.
function supportTrial(job,data,party) {
  const first=party.members[0];
  if (job.supportSettings.observed || !job.estimateSupport || !first || first.own || !first.settings.grand ||
      !data.quest.grandBoard || job.supportRole==='helper' || party.source==='本地队伍') return null;
  if (job.autoDealerCe && !party.assumedSupportCe) return null;
  const board=fullSupportBoard(data,data.servants[first.name]);
  if (!board) return null;
  const settings={...first.settings,board};
  const ces=party.ces.slice();
  const notes=['助战普通、冠位星盘及职阶加成按满值估算，未读取对方星盘。'];
  if (party.assumedSupportCe) {
    if (job.panelRequested || ces[0]?.id!==BLACK_GRAIL.id || !data.ces?.[ces[0].ce]?.mlb?.length) return null;
    ces[0]={...ces[0],ceMlb:true,ceLevel:100};
    if (!settings.bond) settings.bond=10;
    if (!settings.fou) settings.fou=2000;
  }
  notes.push(trialLoanNote(settings,ces[0]));
  const trialMaster=job.autoMaster ? 10:undefined;
  if (trialMaster) notes.push(`御主礼装 ${party.mc} 按 Lv.${trialMaster} 计算。`);
  return {...party,source:'高练度助战试算',ces,members:[{...first,settings},...party.members.slice(1)],
    trialNotes:notes,trialMaster,trialBoard:true};
}

function trialLoanNote(unit,ce) {
  return `助战 Lv.${unit.level} · 宝${unit.np} · 羁绊 ${unit.bond||'未计'} · ATK 芙芙 +${unit.fou}`+
    (ce?` · ${ce.ce} Lv.${ce.ceLevel} ${ce.ceMlb?'满破':'未满破'}`:' · 无普通礼装加成');
}

function inputFor(job, data, p) {
  const input = inputOf(data, p);
  applyPillarProgress(input.team,data,job);
  if (data.forms) input.data.forms = data.forms;
  if (p.mc) input.team.master = { equip: p.mc, level: p.trialMaster ?? job.masterLevels[p.mc] };
  const ref=job.supportSettings;
  const slot=input.team.supportPlace-1;
  const member=p.members[slot];
  // Bind only generated teams with the exact requested support settings.
  // Never apply a current panel measurement to an archived team or bench.
  if (ref.panelAtk && p.source!=='本地队伍' && member && !member.own && member.name===ref.panelOwner?.name &&
      data.servants[member.name]?.id===ref.panelOwner.id && Boolean(member.settings.grand)===ref.grand &&
      (!ref.grandBond || ref.grandBond===member.settings.grandBond) &&
      (p.ces[slot]?.ce ?? null)===(job.supCe?.ce ?? null)) {
    const team=buildTeam(job,data,p,[]);
    const settings=input.settings[slot];
    const bound=bindPanel(ref.panelAtk,team,input.data,slot+1,member.name,data.servants[member.name],settings);
    if (bound) {
      team.eraReviewRequired=true;
      team.sim.units[slot].panelAtk=bound;
      settings.panelAtk=bound;
      input.team=team;
    }
  }
  return { ...input, colourOf: colourOfPick, planRoll: 0.9 };
}

// The general finder leaves the opening at its earliest tier even if a
// different damage tier was selected. Here the setting represents the
// player's own progress: use the same tier before wave-start AI, during
// planning, certification and after import. Never infer it from raid HP.
function applyPillarProgress(team,data,job) {
  if (!isPillarQuest(data.quest)) return;
  team.sim={...team.sim,pillarN:job.pillarCut};
  delete team.sim.pillarWeakenN;
  delete team.sim.pillarCutOnly;
}

// Mayall, tiers 0–1: the first servant to use a skill seals the other
// allies' NPs. Move an existing skill of the firer in front of the first
// helper. Only a skill whose caster and target remain in place may move.
// Nothing is inserted into a saved preset. Every reordered copy must
// pass the ordinary low-roll, charge and native action checks afterwards.
function openingVariants(job,data,waves) {
  if (!mayallOpening(data.quest,job.pillarCut) || !waves?.[0]?.turns?.length) return [waves];
  const [wave,...rest]=waves, [turn,...later]=wave.turns;
  const fired=(turn.np ?? turn.chain ?? []).filter(Number.isInteger);
  const steps=turn.do ?? [];
  const first=steps.findIndex((x)=>x.skill);
  if (first<0 || fired.length!==1 || steps[first].skill[0]===fired[0] ||
      steps.some((s)=>s.swap?.[0]===fired[0])) return [waves];
  const out=[waves];
  for (let at=first+1;at<steps.length;at++) {
    const step=steps[at];
    if (step.skill?.[0]!==fired[0] ||
        (step.target && steps.slice(first,at).some((s)=>s.swap?.[0]===step.target))) continue;
    const moved=steps.slice();
    moved.splice(at,1);
    moved.splice(first,0,step);
    out.push([{...wave,turns:[{...turn,do:moved},...later]},...rest]);
  }
  return out;
}

// The planner can discard an entire Order Change branch as soon as a
// helper seals the attacker. Try a direct, single-enemy opening as well.
// The fourth member is the incoming buffer, not an arbitrary back slot.
function openingSwap(job,data,input,quick=false) {
  if (data.quest.waves.length!==1 || data.quest.waves[0].enemies.length!==1 ||
      (!quick && (!mayallOpening(data.quest,job.pillarCut) || !input.team.servants?.[3] || !input.data.mc))) return [];
  const {units,mc}=partyFacts(input);
  const swap=mc.findIndex((s)=>s?.swap && !s.start);
  if (!units[0] || units[0].np.area==='none' || !units[1] || !units[2]) return [];
  function useful(s,own) {
    if (!s || s.start || s.swap || s.diesSelf || s.options || s.npNeed || s.notSelf || s.seals?.length) return false;
    const reaches=(x)=>x.to==='all' || x.to==='ally' || x.to===(own?'self':'others');
    return s.charge.some((c)=>reaches(c) && c.np>0) ||
      s.buffs.some((b)=>reaches(b) && ['atk','card','np','power','special','overcharge'].includes(b.kind) &&
        (!b.colour || b.colour===units[0].np.colour)) ||
      s.debuffs.some((d)=>d.kind==='def' || d.kind==='cardDef');
  }
  const aim=(s)=>s.target ? {target:1}:{};
  const casts=(u,pos)=>u.skills.flatMap((s,k)=>useful(s,u===units[0]) && !choiceOf(u.name,k+1)
    ? [{skill:[pos,k+1],...aim(s)}] : []);
  const before=casts(units[0],1);
  if (!before.length) return [];
  const moves=[...casts(units[1],2),...casts(units[2],3)];
  const masters=mc.flatMap((s,k)=>useful(s,false)?[{master:k+1,...aim(s)}]:[]);
  const results=quick ? [[{turns:[{do:[...before,...moves,...masters],np:[1]}]}]] : [];
  if (swap<0 || !units[3]) return results;
  for (const pos of [2,3]) {
    const after=casts(units[3],pos);
    if (!after.length) continue;
    for (const opening of before) {
      const ordered=[opening,...before.filter((s)=>s!==opening)];
      results.push([{turns:[{do:[...ordered,...moves,{master:swap+1,swap:[pos,1]},...after,...masters],np:[1]}]}]);
    }
  }
  return results;
}

function buildTeam(job, data, p, waves) {
  const support = supportOf(p);
  const dealer = p.dealer || p.members[0]?.name || support;
  const turns = sum(waves, (w) => w.turns.length);
  const title = `${turns}T · ${dealer}${support && support !== dealer ? ' + ' + support : ''}`;
  // The simulator returns a phase for validation. Native team v1 accepts
  // war + quest id but rejects a phase in the serialized quest object.
  const quest = {...job.quest};
  delete quest.phase;
  const team = teamOf({ ...p, plan: { waves } }, {
    server: job.params.server, quest, name: title, accountBoards: true,
    grand: Boolean(data.quest.grandBoard), pillarCut: isPillarQuest(data.quest) ? job.pillarCut : null,
  });
  applyPillarProgress(team,data,job);
  // Reopening the team in the simulator otherwise defaults to the full
  // borrowed Grand board, or the maximum levels of Grand-slot CEs.
  p.members.forEach((m,i)=>{
    if (!m) return;
    const s=m.settings;
    const unit=team.sim.units[i];
    if (s.board) unit.board=s.board;
    if (s.grandCeLevels) unit.grandCeLevels=s.grandCeLevels;
    if (s.bond!=null) unit.bond=s.bond;
  });
  if (team.master) team.master.level = p.trialMaster ?? job.masterLevels[p.mc];
  if (support) {
    const sup = p.ces[team.supportPlace - 1];
    if (team.support.grand && !team.support.grand.bond) delete team.support.grand.bondType;
    Object.assign(team.support, {
      checkLevel: true, checkNp: true, checkSkills: true,
      ...(job.supportSettings.appends.some(Boolean) ? { checkAppends: true } : {}),
      ...(sup?.ceMlb && !team.support.grand ? { maxLimitBreak: true } : {}),
      limitRefresh: false, otherwise: 'stop',
    });
  }
  return team;
}

function measure(job, data, party, waves, input) {
  const team = buildTeam(job, data, party, waves);
  const slot=team.supportPlace-1;
  const set=input.settings[slot], name=team.servants[slot];
  if (set?.panelAtk) {
    team.eraReviewRequired=true;
    team.sim.units[slot].panelAtk=set.panelAtk;
    if (measuredAttack(team,input.data,slot+1,name,data.servants[name],set)==null)
      throw new Error('助战面板 ATK 与导出配置不一致。');
  }
  const exact = { ...input, team, dealt:true };
  const low = runAt(exact, 'low');
  // The simulator intentionally evaluates later waves even after a miss.
  // Count outcomes only up to the first wave that the actual run cannot clear.
  const stopped = low.waves.findIndex((w) => !w.known || !w.cleared);
  const reached = stopped<0 ? low.waves : low.waves.slice(0,stopped+1);
  const turns = reached.flatMap((w) => w.turns);
  const hits = turns.flatMap((t) => t.chain);
  const total=(items)=>sum(items.flatMap((a)=>a.targets ?? []),(row)=>Math.max(0,row.damage ?? 0));
  const damage=total(hits), npDamage=total(hits.filter((a)=>a.kind==='np'));
  const remainingHp = sum(reached.flatMap((w) => w.left), (e) => Math.max(0, e.hp ?? 0)) +
    sum(data.quest.waves.slice(reached.length), (w)=>sum(w.enemies,(e)=>e.hp));
  const commands = commandTrace(waves,reached);
  // Inspect the complete exported command list, including turns not
  // reached because this particular hand cleared the wave unusually early.
  const opening=inspectMayall(team,{data});
  if (!opening.ok) commands.errors.unshift(...opening.errors);
  const failed = !!commands.errors.length || turns.some((t) => t.npLow || t.waiting || t.steps.some((s) => s?.skipped)) ||
    hits.some((x) => x.missing || (x.kind === 'np' && x.needed && x.low));
  const certain = !failed && low.waves.length === waves.length && low.waves.every((w) => w.known && w.cleared);
  return { team, exact, low, reached, commands, damage, npDamage, remainingHp, failed, certain, opening };
}

// The colour of a card that never deals damage can still activate a chain
// bonus before the first NP. Sampling hands alone can't rule this out. Use
// the simulator's short-chain mode on a copy, preserving the exported plan.
function clearsWithoutTail(exact,rolls=['low','avg','high']) {
  const {team}=exact;
  const waves=[];
  for (const wave of team.plan.waves) {
    const turn=wave.turns[0];
    if (wave.turns.length!==1 || turn.branches?.length) return false;
    const chain=[];
    for (const place of chainOf(turn)) {
      if (!Number.isInteger(place)) break;
      chain.push(place);
    }
    if (!chain.length) return false;
    const short={...turn,chain,only:true};
    for (const key of ['np','cards','deck','picks','cardsBefore']) delete short[key];
    waves.push({...wave,turns:[short]});
  }
  const input={...exact,hand:false,dealt:false,crits:'sure',
    team:{...team,plan:{...team.plan,waves}}};
  return rolls.every(roll=>{
    const result=runAt(input,roll);
    return waveFinish(waves,result) && !commandTrace(waves,result.waves).errors.length &&
      !result.notes.some(([key])=>['unsupported','target','random','chance','fieldMissing'].includes(key));
  });
}

function audit(job, data, party, summary, hazardous) {
  const { team, exact, low, reached, commands, damage, npDamage, remainingHp, failed, certain } = summary;
  const { waves } = team.plan;
  // Always replay what we actually export. In particular the planner's own
  // certification can include replacements; do not rely on those for the rate.
  const waveTurns = waves.map((w) => w.turns.length);
  const turns = sum(waveTurns, (n) => n);
  const {opening}=summary;
  const warnings = [...opening.warnings];
  const formNotes=formNotesFor(job,data,party.members);
  const trialNotes=party.trialNotes ?? [];
  const conditional=!!trialNotes.length;
  if (formNotes.length) warnings.push('请核对游戏内战斗形象与技能，灵基再临进度不能确认所用技能组。');
  if (conditional) warnings.push(party.trialBoard?'高练度条件试算，助战星盘与实际配置需另行确认。':'请核实御主礼装练度后再使用此方案。');
  if (party.source==='重发指令卡') warnings.push('需要先充能再消耗 NP、缩短技能冷却并重发指令卡。请核对出牌和暴击。');
  const support = supportOf(party);
  const row=observedSupport(job,data,support);
  const borrowedMember=party.members[team.supportPlace-1];
  const borrowed=borrowedMember?.settings;
  const borrowedCe=party.ces[team.supportPlace-1];
  const reading=borrowedMember?.boardReading;
  const attackBonus=row && row.bond===borrowed.bond && isPillarQuest(data.quest) &&
    data.quest.event===80593 && data.quest.fields?.includes(94000180) ? pillarBonus(data.servants[support],row) : 0;
  const grandMlb=Boolean(row?.grandMlb && row.ceMlbKnown && borrowedCe?.ceMlb &&
    team.support.grand?.normal===borrowedCe.ce && job.supCe?.id===borrowedCe.id && job.supCe?.ce===borrowedCe.ce &&
    data.ces?.[borrowedCe.ce]?.id===borrowedCe.id);
  const bondSlot=row?.bondCes?.[support];
  const bondVerified=bondSlot?.ceMlb===true && bondSlot.owner===data.servants[support]?.id &&
    bondSlot.ce===team.support.grand?.bond && bondSlot.id===data.ces?.[bondSlot.ce]?.id &&
    row.grandBond===team.support.grand?.bondType;
  if (job.supportSettings.observed && !row) warnings.push('助战与已读列表行不匹配，请重新读取。');
  if (reading?.individual) warnings.push('本次依赖逐点确认的星图节点，仅凭总分无法复现，请核对助战。');
  if (row && turns>3) warnings.push('超过三回合的助战星图条件暂不支持自动复核。');
  const panelAtk=team.sim.units[team.supportPlace-1]?.panelAtk?.value;
  if (panelAtk) warnings.push('本次试算使用手动核对的助战面板 ATK。重新选人后数值可能变化，请核对实际助战后再出击。');
  else if (job.panelRequested) warnings.push('面板 ATK 与本队助战或配置不匹配，已按常规属性估算，请复核。');
  // The planner can end up firing a different member than the formation
  // proposed. Compare roster slots, since the same name may be borrowed.
  const actual=reached.flatMap((w)=>w.turns.flatMap((t)=>t.chain))
    .filter((h)=>h.kind==='np' && h.targets?.some((t)=>t.damage>0))
    .sort((a,b)=>sum(b.targets,(x)=>x.damage)-sum(a.targets,(x)=>x.damage))[0];
  const dealer = actual?.name || party.dealer || party.members[0]?.name || support;
  const borrowedDealer = Boolean(support && actual?.place===team.supportPlace);
  const loanRole = actual && support ? (borrowedDealer ? 'dealer' : 'helper') : null;
  const assumedSupportCe = party.assumedSupportCe===true;
  const borrowedMissing = Boolean(support && job.missingSupports?.includes(support));
  const bond15Slots = party.members.flatMap((m,i)=>isCapped(job,m)?[i+1]:[]);
  const bond15Count = bond15Slots.length;
  const bondNotes = party.members.flatMap((m,i)=>{
    const unit=m?.own && job.roster[m.name];
    if (!unit || (unit.bondLevel<unit.bondCap && (unit.rarity===5 || unit.bondLevel<9))) return [];
    return [`${i+1} 号位 ${m.name} · ${unit.bondLevel} 绊`];
  });
  if (actual && actual.name!==party.dealer)
    team.name=`${turns}T · ${dealer}${support && support!==dealer?' + '+support:''}`;
  const hasEnemyTurn = waveTurns.some((n) => n > 1);
  const enemyWaves = waveTurns.flatMap((n,k)=>n>1?[k+1]:[]);
  // Ordinary cards can clear all 60 tuning deals but fail with another
  // legal hand. Only pay for the additional deals on apparently flawless
  // one-turn-per-wave candidates where the NPs didn't suffice, or when
  // early clears meant a multi-turn fallback was never exercised in full.
  const initial = commandOdds(exact,certain ? DEALS : 8,summary.prefilter);
  const extend = certain && initial.all===1 &&
    (hasEnemyTurn ? !initial.fullDeal : !initial.npOnly || !waveFinish(waves,low));
  const replay = extend ? commandOdds(exact,DEALS*3,initial) : initial;
  const deals = replay.byDeal.length;
  const rate = opening.ok ? replay.all:0;
  const certified = certain && rate >= 0.9 && certifyExactPlan(exact, { waves }, { deals: DEALS, drawnSure: true }).clears_really;
  if (failed) warnings.push(...(commands.errors.length ? commands.errors.slice(0,3) :
    ['存在充能不足、缺卡或未执行的技能，请先调整。']));
  if (replay.missed) warnings.push(`有 ${replay.missed} 组发牌未能执行指定指令，已从通过数扣除，请检查充能和技能时机。`);
  if (fixedCards(waves))
    warnings.push('普通卡同时指定从者和颜色，缺卡时游戏内出牌顺序可能与模拟不同，请先复核。');
  if (party.members.some((m) => m?.own && job.roster[m.name].uncertain)) warnings.push('存在重复持有或练度未完整确认的从者。');
  if (job.missingRequestedCe) warnings.push('指定礼装在主仓中不可用。');
  else if (!job.ceTrusted && party.members.some((m,i) => m?.own && (party.ces[i] || m.settings.grandCes?.some(Boolean))))
    warnings.push('自有礼装的存放位置未确认，请重新导入。');
  if (low.notes.some(([key]) => ['unsupported','target','random','chance','fieldMissing'].includes(key)))
    warnings.push('本队含概率或模拟器无法完全计算的效果。');
  if (support && team.support.grand && borrowedCe?.ceMlb && !grandMlb) warnings.push('冠位助战无法从列表确认满破礼装。');
  if (support && job.supportSettings.ceMlbKnown===false && party.ces[team.supportPlace-1])
    warnings.push('未核实助战普通礼装的满破状态，出击前请确认。');
  if (support && job.supportSettings.grandBond && !team.support.grand?.bond)
    warnings.push('未核实该助战的专属羁绊礼装，没有计入冠位羁绊槽的效果。');
  if (support && team.support.grand?.bond && !bondVerified)
    warnings.push('请核对助战专属羁绊礼装及冠位羁绊槽实际效果。');
  if (support && job.supportSettings.grand && !team.support.grand) warnings.push('未确认本关启用冠位，不能保证按冠位助战出击。');
  if (party.members.some((m)=>m?.settings.grand && (m.settings.level<100 || m.settings.skills.some((v)=>v<10))))
    warnings.push('冠位从者的等级或技能不足，请复核冠位资格。');
  if (support && borrowed.bond>0 && !attackBonus) warnings.push('助战羁绊特攻按屏显档位或手动填写值试算，请复核实际羁绊等级和最终选中的助战。');
  if (team.master && !party.trialMaster) {
    const imported=job.knownMasters?.[team.master.equip];
    if (job.knownMasters && imported==null) warnings.push('当前导入未确认持有这件御主礼装，请先核对。');
    else if ((team.master.level>1 || imported!=null) && team.master.level!==imported)
      warnings.push('已按手动指定的御主礼装等级模拟，请先核对实际练度。');
  }
  if (support && ((party.ces[team.supportPlace - 1]?.ceLevel ?? 1) > 1 || job.supportSettings.fou > 0))
    warnings.push('模拟使用了指定助战芙芙或礼装等级，出击前需核实。');
  if (!support) warnings.push('未指定助战核心，请先在游戏内核对位置。');
  if (!job.trusted) warnings.push('账号快照未确认，只能预览。');
  if (!job.costMax) warnings.push('未知账号 COST 上限，请在出击前检查。');
  if (hazardous) warnings.push('关卡、星盘或战斗资料待核实，结果仅为估算。');
  if (reached.some((w)=>w.turns.some((t)=>t.died?.length))) warnings.push('回放出现退场，需要核对后排递补和后续技能目标。');
  // Higher damage can end the first wave before a refund or a second NP.
  // Recheck the actual command sequence at both other native roll settings.
  let npFinish = certified && rate===1 && !hasEnemyTurn && replay.npOnly && waveFinish(waves,low);
  // Keep the simulated result separate from the ability to certify it.
  // A probability note can make a conditional comparison useful to the
  // user without making the party safe to start automatically.
  let trialFinish=npFinish;
  if (certified && (turns>1 || npFinish)) {
    for (const roll of ['avg','high']) {
      const other=runAt({...exact,crits:'sure'},roll);
      if (other.waves.some((w)=>!w.known || !w.cleared || w.turns.some((t)=>t.waiting || t.npLow || t.died?.length)) ||
          commandTrace(waves,other.waves).errors.length) {
        warnings.push('更高伤害下回合或充能发生变化，请复核后续指令。');
        npFinish=trialFinish=false;
        break;
      }
      trialFinish=trialFinish && waveFinish(waves,other);
      npFinish = npFinish && !other.notes.some(([key])=>['unsupported','target','chance','fieldMissing'].includes(key))
        && waveFinish(waves,other);
    }
  }
  if (trialFinish && !clearsWithoutTail(exact)) {
    warnings.push('移除普通卡及其连携加成后，未能确认每波仅靠宝具清场。请检查尾卡颜色与充能。');
    npFinish=trialFinish=false;
  } else if (!certified && certain && rate===1) {
    // A free tail can complete a colour chain in every sampled hand even
    // when the planner's handless low roll fails before trialFinish. Only
    // diagnose a missing tail on an unconditional NP-only opening.
    const turn=waves[0].turns[0], chain=chainOf(turn);
    const freeTail=turns===1 && replay.npOnly && waveFinish(waves,low) && !hazardous &&
      !turn.only && !turn.if && !turn.branches?.length && !turn.picks &&
      !turn.do?.some(s=>s.if || s.unless) && chain.length>0 && chain.length<3 &&
      chain.every(Number.isInteger) &&
      !low.notes.some(([key])=>['unsupported','target','random','chance','fieldMissing'].includes(key));
    warnings.push(freeTail && !clearsWithoutTail(exact) ?
      '抽样发牌全部通过，去掉普通尾卡后未能确认仅靠宝具清场。请检查尾卡颜色、连携加成和充能。' :
      '抽样发牌全部通过，完整模拟复核未通过，暂不能自动出击。');
  }
  if (certified && hasEnemyTurn && !replay.fullDeal)
    warnings.push('部分回合提前清场，没有一组发牌实际走完全部预定动作，后续指令仍需复核。');
  if (data.breakMinimum?.some((n,i)=>n>(reached[i]?.turns.length ?? 0)))
    warnings.push('回放未逐条确认所有血条，请核对关卡阶段和破条机制。');
  const verified = Boolean(certified && rate===1 && !warnings.length);
  const npWavesOnly = Boolean(verified && npFinish && waves.length>1);
  const reliable1T = Boolean(verified && npFinish && turns===1);
  // This is only a reason to rerun the damage calculation with a cheaper
  // loan. Never promote an assumed board to a verified or automatic plan.
  const trial1T = Boolean(party.trialBoard && conditional && !failed && !hazardous &&
    turns===1 && trialFinish && job.trusted && !job.missingRequestedCe && !formNotes.length &&
    !replay.missed && !fixedCards(waves) && !data.breakMinimum && !opening.warnings.length);
  if (assumedSupportCe && !conditional) warnings.push('按借用未满破 Lv.1 黑之圣杯试算。请先核对实际助战和礼装，再决定是否出击。');
  if (bond15Count) warnings.push(`常规搜索未找到可靠 1T，本方案使用 ${bond15Count} 名自有 15 绊从者（${bond15Slots.join('、')} 号位），请先复核。`);
  if (hasEnemyTurn) warnings.push('第 '+enemyWaves.join('、')+' 波需承受敌方行动。模拟未执行敌方回合，存活和后续技能需实战确认。');
  if (data.breakMinimum) warnings.push('破条后可能触发敌方技能或特殊机制，需实战确认。');
  if (reached.some((w)=>w.turns.some((t)=>t.came?.length))) warnings.push('同波敌方增援会在前排倒下后登场。请核对下一回合的场面与目标。');
  if (rate>0 && rate<1) {
    const miss=replay.firstMiss;
    const reason=miss.command ? '指定指令未执行' : `剩余 ${miss.hp} HP`;
    warnings.push(`第 ${miss.deal} 组发牌未通过，第 ${miss.wave} 波${reason}。请复核补刀或延长回合。`);
  }
  if (verified && !hasEnemyTurn && !npFinish)
    warnings.push('抽样未覆盖所有发牌，无法确认每波仅靠宝具清场。请先复核普通卡和战斗流程。');
  if (party.source==='宝具接力') warnings.push('接力候选需人工核对助战、技能和各波宝具顺序。');
  if (party.source==='同核双宝具') warnings.push('换人和终结增益留在第二回合。请核实敌方行动后前排存活、充能和换人条件。');
  if (!fixedCards(waves) && waves.some((w)=>w.turns.some((t)=>t.chain?.some((c)=>typeof c==='string' && c.startsWith('card:')))))
    warnings.push('指定指令卡仅在发到时可用。缺卡时按手牌替代，请复核实际选卡。');
  if (!team.servants.every(Boolean) || team.servants.length!==6) warnings.push('阵容未满六人，请在流程中检查空位。');
  const autoEligible = verified && npFinish && !warnings.length;
  if (!autoEligible) team.eraReviewRequired = true;
  // A failed or uncertified damage replay is not a reviewable guess: it must
  // never become runnable merely by ticking the workflow review checkbox.
  if (!certified) team.eraSimulationFailed = true;
  const supportProof=autoEligible && support && turns<=3 && team.server==='CH' ? {
    version:1,turns,verified:true,
    classScore:Math.max(row?.minClass ?? 0,reading?.classScore ?? 0),
    grandScore:Math.max(row?.minGrand ?? 0,reading?.grandScore ?? 0),
    attackBonus,...(grandMlb?{grandMlb:true}:{}),
  } : undefined;
  const supportCeUnknown=Boolean(borrowedCe && job.supportSettings.ceMlbKnown===false);
  const details = [
    ...(isPillarQuest(data.quest) ? [`个人砍树进度 ${job.pillarCut}/7，开场与场地使用同一进度，按单场敌人 HP 计算。`] : []),
    ...(opening.applies ? [opening.first ?
      `马亚尔第 ${opening.first.turn} 回合由原 ${opening.first.place} 号位 ${opening.first.name} 先开从者技能，至第 ${opening.through} 回合结束前，其他从者（含替补）宝具封印。御主技能不触发。` :
      '未触发首个从者技能，御主技能和直接放宝具不会触发马亚尔的封印。'] : []),
    ...(isPillarQuest(data.quest) ? [`低乱数示例中宝具伤害 ${npDamage.toLocaleString('zh-CN')}，普攻及额外攻击 ${(damage-npDamage).toLocaleString('zh-CN')}。示例伤害不代表每手都能达到。`] : []),
    ...(party.source==='同核双宝具' ? reached[0].turns.map((t,i)=>{
      const hit=t.chain.find((h)=>h.kind==='np');
      return `第 ${i+1} 回合 · 主攻起始 ${t.start.gauges[0]}% NP，出牌时 ${hit.gauge}%，宝具伤害 ${sum(hit.targets,(x)=>x.damage ?? 0).toLocaleString('zh-CN')}，宝具自身回收 ${hit.refund ?? 0}%。`;
    }):[]),
    ...(support ? [`助战 ${support} · ${borrowed.grand?'冠位':'普通'} · ATK 芙芙 +${borrowed.fou} · 魔力装填 ${borrowed.appends[1] || '未计'} · 羁绊 ${borrowed.bond || '未计'} · ${party.trialBoard?'按满星盘试算':row?'按助战自己的星图计算':'未计助战星盘'}。`,
      `助战礼装 ${borrowedCe ? borrowedCe.ce+' Lv.'+borrowedCe.ceLevel+(supportCeUnknown?' 满破未知，按未满破计算':borrowedCe.ceMlb?' 满破':' 未满破') : '未计'}${team.master?' · 御主礼装 '+team.master.equip+' Lv.'+team.master.level:''}。`] : []),
    ...(row ? [`助战职阶树 ${row.classScore ?? '?'}/62，计入 ${borrowed.board.squares.length} 个技能节点。`+
      (borrowed.grand && data.quest.grandBoard ? `冠位树 ${row.grandScore ?? '?'}/16，计入 ${borrowed.board.grand.length} 个节点。`:'本关或此助战未启用冠位树。')+
      '未满时只计必经节点，分值未知时不计该树。未假定好友职阶羁绊总和已满。'] : []),
    ...(attackBonus ? [`本关助战的羁绊攻击加成 +${attackBonus}%，按已核实的最低羁绊档位计算。`] : []),
    ...(support && team.support.grand?.bond ? [`冠位羁绊槽 ${team.support.grand.bond} · ${team.support.grand.bondType==='np50'?'初始 NP +50%（替代原效果）':'原有效果'}。`] : []),
    ...(panelAtk ? [`助战面板总 ATK ${panelAtk.toLocaleString('zh-CN')}，含礼装、芙芙和冠位攻击力，已替代计算值。星盘、羁绊特攻和初始 NP 仍按单独设置计算。`] : []),
    `低乱数 0.9，${deals} 组发牌${certain?'':'预筛'}中指令执行并清场 ${Math.round(rate * deals)} 组，预计 COST ${party.cost}${job.costMax ? '/' + job.costMax : ''}。`,
    ...(extend?[`前 ${DEALS} 组全部通过，额外检查 ${deals-DEALS} 组发牌，其中 ${replay.byDeal.slice(DEALS).filter((r)=>!r.every(Boolean)).length} 组未通过。`]:[]),
    ...(hasEnemyTurn && replay.fullDeal ? [`第 ${replay.fullDeal} 组发牌走完预定的 ${turns} 回合并清场，未模拟敌方行动。`] : []),
    ...(data.breakBars ?? []).flatMap((row,i)=>row.length>1?[`第 ${i+1} 波 · 各血条基础 HP · ${row.join(' → ')}`]:[]),
    ...(npWavesOnly?['低、中、高乱数回放均每波一轮宝具清场，没有依赖普通指令卡补刀。']:[]),
    ...low.waves.map((w, k) => {
      if (k>=reached.length) return `第 ${k+1} 波 · 前一波未清场，未计入伤害。`;
      const charges = w.turns.flatMap((t) => t.chain.filter((a) => a.kind === 'np' && !a.noTarget)
        .map((a) => `${a.name ?? a.place} ${a.gauge ?? '?'}%`));
      const remain = sum(w.left, (e) => Math.max(0, e.hp ?? 0));
      const arrived = replay.byDeal.filter((r)=>r.slice(0,k).every(Boolean));
      const passed = arrived.filter((r)=>r[k]).length;
      return `第 ${k + 1} 波 · ${w.turns.length} 回合 · ${charges.join(' → ') || '指令卡'} · ${w.cleared ? '清场' : '剩余 ' + remain + ' HP'} · 到达 ${arrived.length} 组，通过 ${passed} 组`;
    }),
  ];
  const verdict = failed ? '指令未能执行，需调整' :
    verified ? (hasEnemyTurn ? '伤害通过，需确认生存' : npFinish ? '模拟通过' : '抽样通过，需复核发牌') :
    rate>0 && rate<1 ? '依赖发牌或操作' :
    certified ? '伤害估算达标，资料待核实' : rate > 0 ? '依赖发牌或操作' : '伤害未达标，可试打';
  // Among equally certified plans, a borrowed damage dealer is preferred: the
  // player supplies the buffers, the friend supplies the main attacker.
  // The previous 1.5M cap on leftover HP ranked a 1M and a 3M hit
  // equally on a 5M boss. Retain genuine near misses for manual tuning.
  const baseHp = sum(data.quest.waves,(w)=>sum(w.enemies,(e)=>e.hp));
  const shortfall = Math.min(1,remainingHp/Math.max(1,baseHp));
  const score = (verified ? 1e6 : certified ? (conditional?3e5:5e5) : failed ? -2e5 : 0) + (autoEligible ? 500 : 0) +
    (reliable1T ? 50000-10000*bond15Count : 0) +
    (borrowedMissing ? 700 : 0) + (borrowedDealer ? 500 : 0) - party.cost +
    Math.round((certified ? 10000 : 100000) * rate) -
    2000 * turns - (certified ? 0 : Math.round(shortfall*100000));
  return { team, title: team.name, turns, waveTurns, verified, verdict, details, warnings, damage, npDamage, remainingHp, dealer, borrowedDealer,
    ...(supportProof ? {supportProof} : {}),
    support, borrowedMissing, loanRole, assumedSupportCe, supportCeUnknown, helperRank:party.helperRank, formNotes, trialNotes, conditional, bondNotes, bond15Count, bond15Slots, reliable1T, cost:party.cost,
    source: party.source, score, autoEligible, rate, deals, damagePass:Boolean(certified), failed,trial1T,
    enemyWaves, reached:reached.length, sampleTurns:reached.map((w)=>w.turns.length),
    npWavesOnly, fullDeal:replay.fullDeal, commandTrace:commands.trace };
}

// Explore common minimum levels and NP levels in combination. An NP level
// also changes the gauge cap, and HP can affect buffs, so the result of
// one replay is never treated as proof for a different pair of thresholds.
function loanRanks(settings) {
  const floor=settings.grand ? 100 : 90;
  const levels=[...new Set([floor,100,110,120,settings.level])].filter(v=>v>=floor && v<=settings.level);
  const choices=[];
  for (const level of levels) for(let np=1;np<=settings.np;np++) {
    // Prefer a lower combined investment, breaking ties by grail level.
    choices.push({level,np,weight:(level-floor)*3 + (np-1)*20});
  }
  return choices.sort((a,b)=>a.weight-b.weight || a.level-b.level);
}

// Fit the actual borrowed attacker after identifying a reliable NP-only
// 1T. Keep the original party and skills, start gauge, class, equipment
// and boards. Only an automatically assumed CE is eligible for removal.
function* fitDealer(job,data,plan,party,deadline,stats) {
  if (!(plan.reliable1T || plan.trial1T) || !plan.borrowedDealer || !party || party.waves ||
      party.source==='本地队伍' || party.helperRank || (party.trialNotes?.length && !plan.trial1T) ||
      job.panelRequested || job.supCe || job.supportSettings.observed) return null;
  const slot=plan.team.supportPlace-1, dealer=party.members[slot], ce=party.ces[slot];
  if (!dealer || dealer.own || dealer.name!==plan.support || dealer.settings.grandCes?.some(Boolean) ||
      (ce && (!party.assumedSupportCe || ce.id!==job.autoDealerCe?.id))) return null;
  const {level:previousLevel,np:previousNp}=dealer.settings;
  const waves=plan.team.plan.waves;
  const ranks=loanRanks(dealer.settings);
  // If the original upper build still fails without a CE, the search
  // may retain it. A successful plain build removes the CE requirement.
  for (const remove of ce ? [true,false] : [false]) {
    const passed=[];
    for (const {level,np,weight} of ranks) {
      if (now()>=deadline) return null;
      if (!remove && level===previousLevel && np===previousNp) continue;
      // Ascending investment ensures a later pair cannot cover a previous
      // one. Skip redundant filters; never infer a pass from two other pairs.
      if (passed.some(r=>r.level<=level && r.np<=np)) continue;
      const members=party.members.slice(), ces=party.ces.slice();
      members[slot]={...dealer,settings:{...dealer.settings,level,np}};
      if (remove) ces[slot]=null;
      const loanFit={level,np,previousLevel,previousNp,removedCe:remove || !!party.droppedAutoCe};
      const group={...party,members,ces,loanFit,assumedSupportCe:!!ce && !remove};
      if (plan.trial1T) {
        if (slot!==0 || !party.trialBoard || !party.trialNotes?.[1]) return null;
        group.trialNotes=party.trialNotes.slice();
        group.trialNotes[1]=trialLoanNote(members[slot].settings,ces[slot]);
      }
      const sample=measure(job,data,group,waves,inputFor(job,data,group));
      stats.checked++;
      if (!sample.certain || !waveFinish(waves,sample.low)) continue;
      if (now()>=deadline) return;
      // The first hand can hide a reliance on face cards. Reject early,
      // then continue the same deterministic replay to all DEALS in audit.
      const fast=commandOdds(sample.exact,2);
      if (fast.all!==1 || !fast.npOnly) continue;
      sample.prefilter=commandOdds(sample.exact,12,fast);
      if (sample.prefilter.all!==1 || !sample.prefilter.npOnly) continue;
      if (now()>=deadline) return;
      const checked=audit(job,data,group,sample,false);
      const passes=plan.trial1T ? checked.trial1T && !checked.verified && !checked.autoEligible &&
        checked.team.eraReviewRequired && checked.warnings.every(w=>plan.warnings.includes(w)) : checked.reliable1T;
      if (!passes || !checked.borrowedDealer || checked.dealer!==plan.dealer ||
          checked.support!==plan.support || (plan.autoEligible && !checked.autoEligible)) continue;
      const automatic=checked.autoEligible && checked.reliable1T && checked.supportProof?.verified &&
        checked.deals>=DEALS && checked.rate===1;
      if (passed.length && !automatic) continue;
      // A more accessible attacker should beat needless excess damage
      // without displacing the protected-bond and verification tiers.
      checked.score+=Math.max(0,180-weight);
      passed.push({level,np});
      yield {checked,group};
      // A trial or a required assumed CE remains a single review-only result.
      if (!automatic || passed.length>=5) return;
    }
    if (passed.length) return;
  }
}

function fitDealers(job,data,plans,parties,stats) {
  const ready=plans.filter(p=>(p.reliable1T || p.trial1T) && p.borrowedDealer && p.source!=='本地队伍');
  const budget=Math.min(2000,Math.max(450,job.seconds*180)), until=now()+budget;
  const scans=new Map(), attempted=new Set();
  // Give each core a chance before spending time on another nearly
  // identical composition. Never replace a winner on a failed probe.
  for (const p of ranked(ready,Math.max(6,job.limit*2))) {
    if (now()>=until) break;
    if (scans.size && attempted.has(p.support) && now()>=until-budget/3) continue;
    attempted.add(p.support);
    const expanded=p.bond15Count ? {...job,roster:{...job.roster,...job.bond15Roster}} : job;
    try {
      const scan=fitDealer(expanded,data,p,parties.get(p),until,stats);
      const {value:fit}=scan.next();
      if (!fit) continue;
      plans[plans.indexOf(p)]=fit.checked;
      parties.set(fit.checked,fit.group);
      if (fit.checked.autoEligible && fit.checked.supportProof?.verified) scans.set(fit.checked,scan);
    } catch { /* Keep the already certified build. */ }
  }
  // CE and no-CE probes can converge on the exact same exported team.
  // Preserve separate borrowed cores and archived team comparisons.
  const seen=new Set();
  for (let i=0;i<plans.length;i++) {
    const p=plans[i];
    if (!(p.reliable1T || p.trial1T) || !p.borrowedDealer || p.source==='本地队伍') continue;
    const key=JSON.stringify(p.team);
    if (seen.has(key)) plans.splice(i--,1);
    else seen.add(key);
  }
  const selected=ranked(plans,job.limit);
  if (!scans.size || job.limit<2 || now()>=until) return selected;

  // Reserve the first visible command of each core, alternate role and
  // saved-team comparison. Only spend unused or repeated slots on other
  // thresholds for the exact commands selected above.
  const cores=new Set(), roles=new Set(), keep=new Set(), pending=[];
  for (const p of selected) {
    if (!cores.has(p.support) && scans.has(p)) pending.push(scans.get(p));
    if (!cores.has(p.support) || !roles.has(p.loanRole) || p.source==='本地队伍') keep.add(p);
    cores.add(p.support);
    roles.add(p.loanRole);
  }
  const extras=[];
  while (pending.length && keep.size+extras.length<job.limit && now()<until) {
    const scan=pending.shift();
    try {
      const {value:fit}=scan.next();
      if (!fit) continue;
      parties.set(fit.checked,fit.group);
      extras.push(fit.checked);
      pending.push(scan);
    } catch { /* An optional replay cannot invalidate an earlier proof. */ }
  }
  if (!extras.length) return selected;
  const lead=selected.filter(p=>keep.has(p) && p.reliable1T);
  const tail=selected.filter(p=>keep.has(p) && !p.reliable1T);
  const added=new Set(extras.map(p=>JSON.stringify(p.team)));
  const spare=selected.filter(p=>!keep.has(p) && !added.has(JSON.stringify(p.team)))
    .slice(0,job.limit-keep.size-extras.length);
  return [...lead,...extras,...spare.filter(p=>p.reliable1T),...tail,...spare.filter(p=>!p.reliable1T)];
}

// Keep the original search and ranking independent of reward gear. Even a
// bonus-only CE changes ATK and HP, and can skip an action on an early kill.
function fillBondGear(job,data,plan,party,hazardous) {
  const result=reviewGear(job,data,plan,party,hazardous);
  const fit=party?.loanFit;
  if (!fit) return result;
  const note=`助战按 Lv.${fit.level} 宝${fit.np}${fit.removedCe?'、不指定礼装':''}复测，`+
    (result.trial1T?'按假定的助战星盘等条件可 1T，请核对后试打。':'低乱数宝具 1T 通过。');
  return {...result,loanFit:fit,details:[note,...result.details]};
}

function reviewGear(job,data,plan,party,hazardous) {
  if (!job.bondGear) return plan;
  const proposed=proposeBondGear(plan.team,job,data);
  let {bondGear}=proposed;
  const {added,missing}=bondGear;
  if (added.length) {
    let checked=null;
    if (!plan.failed) {
      try {
        const members=party.members.slice(),ces=party.ces.slice();
        for (const {place,slot,id,name,level,mode} of added) {
          const i=place-1,m=members[i];
          if (slot==='normal') ces[i]=job.bondGear.items.find(e=>e.id===id);
          else if (slot==='bond') members[i]={...m,settings:{...m.settings,grandBond:mode,
            grandCes:[name,m.settings.grandCes?.[1] ?? null],grandCeLevels:[level,m.settings.grandCeLevels?.[1] ?? 1]}};
          else members[i]={...m,settings:{...m.settings,grandCes:[m.settings.grandCes?.[0] ?? null,name],
            grandCeLevels:[m.settings.grandCeLevels?.[0] ?? 1,level]}};
        }
        const next=candidate(job,data,{...party,members,ces},party.source);
        if (next && next.cost===proposed.cost) {
          const sample=measure(job,data,next,plan.team.plan.waves,inputFor(job,data,next));
          const result=audit(job,data,next,sample,hazardous);
          if ((result.damagePass || (!plan.damagePass && result.remainingHp<=plan.remainingHp)) &&
              !result.failed && result.rate>=plan.rate && result.loanRole===plan.loanRole &&
              JSON.stringify(result.team.ces)===JSON.stringify(proposed.team.ces) &&
              JSON.stringify(result.team.support)===JSON.stringify(plan.team.support) &&
              ['verified','autoEligible','reliable1T','npWavesOnly','fullDeal'].every(k=>!plan[k] || result[k]) &&
              result.warnings.every(w=>plan.warnings.includes(w))) checked=result;
        }
      } catch { /* Never export unverified equipment or discard the original plan. */ }
    }
    if (checked) plan=checked;
    else bondGear=gearReport([],[...missing,...added.map(({place,slot})=>({place,slot}))],
      '补装后的伤害或指令未通过复核，保留原队伍');
  }
  for (const [i,m] of party.members.entries()) {
    const ce=m?.autoPersonal;
    if (m?.own && ce && plan.team.ces[i]?.bond===ce.ce)
      bondGear.added.push({place:i+1,slot:'bond',name:ce.ce,id:ce.id,cost:0,level:ce.ceLevel,mlb:true,mode:ce.mode});
  }
  const details=[...plan.details];
  if (bondGear.added.length) details.push('已补装礼装并复核原指令，'+
    bondGear.added.map(e=>slotName(e)+' '+e.name+' '+gearEffect(e)).join('、')+'。');
  if (bondGear.warning) details.push(bondGear.warning);
  return {...plan,bondGear,details};
}

// Only relax the *existing* command sequence after it already earned a
// verified NP-only 1T. Fast low-roll probes are suggestions; the final
// minima must independently pass the complete audit before being saved.
// No probe changes a named CE, level or NP floor requested by the player.
function finishSupport(job,data,plan,party,hazardous,until,stats,capacity=1) {
  const finish=(p=plan,group=party,j=job)=>fillBondGear(j,data,p,group,hazardous);
  const ref=observedSupport(job,data,plan.support);
  if (!ref || !plan.reliable1T || !plan.supportProof || now()>=until) return [finish()];
  const i=plan.team.supportPlace-1, member=party.members[i], svt=data.servants[plan.support];
  const relaxed=ref.relaxObserved && party.source!=='本地队伍';
  const waves=plan.team.plan.waves;
  // This cache lives for one observed row and one exact command sequence.
  // Never share a probe between friends, even if their servant is the same.
  const checked=new Set(), failed=new Set(), passed=[];
  const minLevel=member.settings.grand ? 100 : Math.min(90,svt.lvMax ?? 90);
  let current, selected;
  function probe(patch,ce=current.party.ces[i]) {
    if (now()>=until) return false;
    const settings={...current.job.supportSettings,...patch};
    const key=[settings.level,settings.np,settings.classScore,settings.grandScore,
      settings.bond,settings.attackBonus,ce?.id,ce?.ceMlb].join('/');
    if (failed.has(key)) return false;
    const candidateJob={...job,supportSettings:settings,supCe:ce};
    const boardReading=supportBoard(data,svt,settings);
    const members=party.members.slice(),ces=party.ces.slice();
    members[i]={...member,boardReading,settings:{...member.settings,board:boardReading.board,
      level:settings.level,np:settings.np,bond:settings.bond}};
    ces[i]=ce;
    const group={...party,members,ces};
    const sample=measure(candidateJob,data,group,waves,inputFor(candidateJob,data,group));
    stats.checked++;
    // A lucky trailing colour can make every greedy minimum fail its
    // final audit. Keep the last working floor instead of losing this route.
    if (!sample.certain || !waveFinish(waves,sample.low) || !clearsWithoutTail(sample.exact,['low'])) {
      failed.add(key);
      return false;
    }
    selected={key,sample};
    current={job:candidateJob,party:group};
    return true;
  }
  function lower(field,min) {
    let high=current.job.supportSettings[field], low=min;
    if (!(high>min) || probe({[field]:min})) return;
    while (low+1<high && now()<until) {
      const mid=Math.floor((low+high)/2);
      if (probe({[field]:mid})) high=mid;
      else low=mid;
    }
  }
  const steps={
    gear(onlyStar=false) {
      const ce=current.party.ces[i];
      if (ce && (onlyStar || !probe({grandMlb:false},null)) && ce.ceMlb)
        probe({grandMlb:false},{...ce,ceMlb:false});
    },
    star:()=>steps.gear(true),
    level:()=>lower('level',minLevel),
    np:()=>lower('np',1),
    grand:()=>lower('grandScore',ref.minGrand ?? 0),
    cls:()=>lower('classScore',ref.minClass ?? 0),
    attack() {
      const tiers=[0,20,40,60,75,90,100];
      for (let k=0; k<tiers.indexOf(plan.supportProof.attackBonus); k++) {
        const patch={attackBonus:tiers[k],bond:k?k+4:0,pillarBondFloor:k?k+4:null};
        if (k && !pillarBonus(svt,patch)) continue;
        if (probe(patch)) break;
      }
    },
  };
  // Level-first can retain NP5 while an NP-first replay accepts a stronger
  // level with NP2. Alternate orders also trade a real CE against board
  // requirements. All moves start at this row's original ceilings.
  const orders=relaxed ? [
    ['gear','level','np','grand','cls','attack'],
    ['np','level','gear','attack','cls','grand'],
    ['attack','cls','grand','gear','np','level'],
    ['star','grand','np','level','gear','attack','cls'],
    ['level','np','gear','cls','grand','attack'],
  ] : [['grand','cls','attack']];
  // When there are actual board buffs, spend the second replay on a
  // different board requirement before repeating a similar low-NP run.
  if (relaxed && (member.boardReading?.classScore || member.boardReading?.grandScore))
    [orders[1],orders[2]]=[orders[2],orders[1]];
  const covers=(a,b)=>a.every((v,k)=>v<=b[k]);
  function attempt(order) {
    current={job,party};
    selected=null;
    for (const step of order) {
      if (now()>=until) return;
      steps[step]();
    }
    if (!selected || checked.has(selected.key) || now()>=until) return;
    checked.add(selected.key);
    const replay=audit(current.job,data,current.party,selected.sample,hazardous);
    if (!replay.supportProof?.verified || !replay.reliable1T || !replay.autoEligible ||
        replay.deals<DEALS || replay.rate!==1 || replay.loanRole!==plan.loanRole ||
        replay.support!==plan.support || replay.dealer!==plan.dealer) return;
    const result=finish(replay,current.party,current.job);
    if (passed.length && JSON.stringify(result.team.ces)!==JSON.stringify(passed[0].plan.team.ces)) return;
    const minimum=current.job.supportSettings;
    const score=v=>v==null ? '?' : '+'+v;
    const ce=party.ces[i];
    const required=result.supportProof;
    // Only this row's normal CE can be kept, downgraded to non-MLB or
    // removed. No alternative can introduce a different CE or raise a floor.
    const worn=current.party.ces[i];
    const floors=[minimum.level,minimum.np,required.classScore,required.grandScore,
      required.attackBonus,worn ? (worn.ceMlb ? 2 : 1) : 0];
    if (passed.some(r=>covers(r.floors,floors))) return;
    for (let k=passed.length-1;k>=0;k--) if (covers(floors,passed[k].floors)) passed.splice(k,1);
    const seen=`列表配置 Lv.${ref.level} 宝${ref.np}，${ce?ce.ce+(ce.ceMlb?'（满破）':''):'未计普通礼装'}，双树 ${score(ref.classScore)} / ${score(ref.grandScore)}，原方案低乱数宝具伤害 ${plan.npDamage.toLocaleString('zh-CN')}。`;
    const proof=`同一流程复测通过，按 Lv.${minimum.level} 宝${minimum.np} 保存，职阶树至少 +${required.classScore}，冠位树至少 +${required.grandScore}，攻击加成至少 +${required.attackBonus}%。0 表示不要求该项。`;
    passed.push({floors,plan:{...result,observedNpDamage:plan.npDamage,details:[seen,proof,...result.details]}});
  }
  for (const order of orders) {
    if (passed.length>=capacity || now()>=until) break;
    try { attempt(order); } catch { /* Never discard an earlier verified result. */ }
    if (passed.some(r=>covers(r.floors,[minLevel,1,ref.minClass??0,ref.minGrand??0,0,0]))) break;
  }
  return passed.length ? passed.map(r=>r.plan) : [finish()];
}

// There is one worker job per observed support. Reuse the existing bounded
// final pass and the visible plan limit. Extra loan proofs may replace only
// lower-ranked repeats of that role, never saved teams or a different core.
function finishCandidates(job,data,selected,parties,hazardous,stats) {
  const lead=job.supportSettings.relaxObserved && selected.find(p=>p.reliable1T &&
    p.autoEligible && p.borrowedDealer && p.supportProof && p.source!=='本地队伍');
  const until=now()+(lead ? Math.min(1800,job.seconds*150) : Math.min(250,job.seconds*80));
  const options=p=>p.bond15Count ? {...job,roster:{...job.roster,...job.bond15Roster}} : job;
  const finish=(p,capacity)=>finishSupport(options(p),data,p,parties.get(p),hazardous,until,stats,capacity);
  if (!lead) return selected.flatMap(p=>finish(p));
  const spare=selected.slice(selected.indexOf(lead)+1).filter(p=>p.source!=='本地队伍' &&
    p.support===lead.support && p.loanRole===lead.loanRole && p.bond15Count>=lead.bond15Count);
  const variants=finish(lead,Math.min(5,1+spare.length+job.limit-selected.length));
  const count=Math.max(0,selected.length+variants.length-1-job.limit);
  const drop=new Set(spare.reverse().slice(0,count));
  return selected.flatMap(p=>p===lead ? variants : drop.has(p) ? [] : finish(p));
}

function ranked(plans, limit) {
  const ordered = plans.slice().sort((a, b) => b.score - a.score);
  // Prioritize distinct support cores among plans with equal credibility.
  const distinct = [];
  for (const tier of [3,2,1,0]) {
    const block = ordered.filter((p) => (p.reliable1T ? 3 : p.verified ? 2 : p.damagePass ? 1 : 0) === tier);
    const first = new Map();
    for (const p of block) if (!first.has(p.support)) first.set(p.support, p);
    const rest=block.filter((p) => first.get(p.support) !== p);
    const group=[...first.values(), ...rest];
    // Retain both strategies at equal confidence, without promoting a
    // failed attempt or a protected bond fallback ahead of a clean clear.
    if (tier>0 && group[0]?.loanRole) {
      const alternative=group.findIndex((p)=>p.loanRole && p.loanRole!==group[0].loanRole &&
        p.autoEligible===group[0].autoEligible && p.bond15Count===group[0].bond15Count && p.turns===group[0].turns);
      if (alternative>1) group.splice(1,0,...group.splice(alternative,1));
    }
    distinct.push(...group);
  }
  const selected=distinct.slice(0,limit);
  // Leave a comparison against the user's existing plan, especially when
  // the imported CE or its availability could not be confirmed.
  const baseline=distinct.find((p)=>p.source==='本地队伍' && p.damagePass);
  if (baseline && limit>=3 && !selected.some((p)=>p.source==='本地队伍'))
    selected[selected.length-1]=baseline;
  return selected;
}

// Try the failing waves first. A split such as [1,1,0] must be searchable
// even with one formation and one support (the old loop only tried [2,0,0]).
export function recoverySpreads(waves, extra, failures=[]) {
  const list = spreadsOf(waves,0,extra);
  const coverage = (spread) => failures.reduce((sum,k)=>sum+Number(spread[k]>0),0);
  return list.sort((a,b)=>coverage(b)-coverage(a));
}

function extendTurns(base,spread) {
  const cards = (count)=>Array.from({length:count},()=>({cards:'brave-chain'}));
  const variants = [spread.map((n)=>({turns:cards(1+n)}))];
  if (base && spread.some(Boolean)) {
    // Test both a charging turn before the written actions and a clean-up
    // turn afterwards. Skills are never copied into an extra turn.
    for (const before of [true,false]) variants.unshift(base.map((w,k)=>({
      turns:before ? [...cards(spread[k]),...w.turns] : [...w.turns,...cards(spread[k])],
    })));
  }
  return variants;
}

// Match localized names only after the native pool has resolved the codes.
// Manual levels are never overwritten. Unknown gear is not an auto choice.
export function resolveMasterLevels(job,raw) {
  if (!job.trusted || !job.importedMasters) return job;
  const masterLevels={...job.masterLevels}, knownMasters={};
  const mcs=job.params.mcs.filter(name=>{
    const id=raw?.mcs?.[name]?.id;
    const lv=Number.isSafeInteger(id) && job.importedMasters[id];
    const manual=job.explicitMasters.includes(name);
    if (!Number.isInteger(lv) || lv<1 || lv>10) return manual;
    knownMasters[name]=lv;
    if (!manual) masterLevels[name]=lv;
    return true;
  });
  return {...job,params:{...job.params,mcs},masterLevels,knownMasters,autoMaster:false};
}

export function solve(job, raw, report = () => {}) {
  job=resolveMasterLevels(job,raw);
  const start = now();
  const limit = start + job.seconds * 1000;
  const W = raw?.quest?.waves?.length ?? 0;
  if (!W || W > 12 || raw.quest.id !== job.quest.id ||
      (job.quest.war && raw.quest.war && job.quest.war !== raw.quest.war) ||
      (job.quest.phase && raw.quest.phase && job.quest.phase !== raw.quest.phase) ||
      raw.quest.waves.some((w)=>!w?.enemies?.length || w.enemies.some((e)=>!Number.isFinite(e?.hp) || e.hp<=0))) {
    throw new Error('关卡战斗数据不完整或已变化，请重新选择。');
  }
  const {bars,minimum,error}=breakBars(raw.quest);
  if (error) return {plans:[],bench:[],warnings:[...job.warnings,error],
    stats:{...job.stats,checked:0,candidates:0,rejected:0,elapsedMs:Math.round(now()-start)}};
  const missingBoard = !raw.account || raw.account.missing;
  const data = { ...raw, breakBars:bars, breakMinimum:minimum,
    account: missingBoard ? { boards: {}, done: {}, bond: {} } : raw.account,
    ...(isPillarQuest(raw.quest) ? { finderPillarCut: job.pillarCut } : {}) };
  const { pool: allMembers, missing } = rosterPool(job, data);
  const selectable=(m)=>!m.own || (data.servants[m.name].rarity ?? job.roster[m.name]?.rarity)!==0;
  const pool = allMembers.filter(selectable);
  const warnings = [...job.warnings];
  const stats = { ...job.stats, checked: 0, candidates: 0, rejected: 0 };
  const plans = [], bench = [];
  const ce=job.autoDealerCe;
  const grail=ce && data.ces?.[ce.ce]?.id===ce.id && job.params.ceIds?.[ce.ce]===ce.id ? ce : null;
  if (ce && !grail) warnings.push('缺少匹配的黑之圣杯资料，跳过自动黑杯试算。');
  const choicesFor=(list)=>loanChoices(list,grail,job.supportRole);
  const dealers=new Set(), helpers=new Set(), black=new Set();
  const allowed=(p)=>(!p.helperRank || p.loanRole==='helper') && (!p.assumedSupportCe || p.borrowedDealer) &&
    (!job.supportRole || job.supportRole==='auto' || job.supportRole===p.loanRole);
  const parties=new Map();
  function record(p,party) {
    if (!allowed(p)) return false;
    if (p.loanRole==='dealer') {
      dealers.add(p.support);
      const name=p.team.support?.grand?.normal ?? p.team.support?.ce;
      if (name && data.ces?.[name]?.id===BLACK_GRAIL.id) black.add(p.support);
    } else if (p.loanRole==='helper') helpers.add(p.support);
    plans.push(p);
    parties.set(p,party);
    return true;
  }
  const tick = (stage) => report({ stage, progress: Math.min(0.99, Math.max(0.06, (now() - start) / (limit - start))),
    checked: stats.checked, found: plans.filter((p) => p.verified).length });
  const done = () => {
    let fitted;
    if (job.autoDealerRank && plans.some(p=>(p.reliable1T || p.trial1T) && p.borrowedDealer) && !hazardous) {
      tick('复核较低助战练度下的宝具 1T');
      fitted=fitDealers(job,data,plans,parties,stats);
    }
    if (!plans.some((p) => p.verified)) warnings.push(plans.some(p=>p.damagePass && p.conditional) && !plans.some(p=>p.damagePass && !p.conditional) ?
      '仅条件试算通过。请核实各方案标出的助战或御主礼装要求。' : plans.some((p)=>p.damagePass) ?
      '有伤害估算达标的候选，资料未确认，请先核对。' : '当前条件下没有通过模拟的方案，可更换助战或增加搜索时长后重试。');
    if (stats.rejected) warnings.push(`${stats.rejected} 个候选因战斗数据缺失或不适用的动作被忽略。`);
    if (job.supportSettings.relaxObserved && plans.some(p=>p.reliable1T && p.borrowedDealer))
      tick('复核实读助战的 1T 门槛');
    const selected=finishCandidates(job,data,fitted ?? ranked(plans,job.limit),parties,hazardous,stats);
    return { plans:selected, battleForms:kitOptions(job,data,pool), bench, warnings, stats: { ...stats,
      borrowedDealers:dealers.size, borrowedHelpers:helpers.size, blackGrailDealers:black.size, elapsedMs: Math.round(now() - start) } };
  };
  const canFallback=W===1 && !minimum && job.trusted && job.supports.length && Object.keys(job.bond15Roster ?? {}).length>0;
  if (!pool.some((m) => m.own) && !canFallback) { warnings.push('没有符合条件的自有从者。'); return done(); }
  if (job.supports.length && !pool.some((m) => !m.own)) { warnings.push('没有可计算的助战，请更换核心。'); return done(); }
  if (missing.length) warnings.push(`${missing.length} 名从者无匹配战斗数据，已排除。`);
  const unconfirmedBoard = Boolean(missingBoard && (data.boards?.length || data.quest.grandBoard));
  if (unconfirmedBoard) warnings.push('账号星盘资料不可用，已按未点亮估算。');
  const unknownRules = (data.quest.restrictions ?? []).some((r) => r.range !== 'equal' || !Array.isArray(r.vals) ||
    !r.vals.length || !['individuality', 'myGrandSvt', 'activeGrandBoard'].includes(r.type) ||
    (r.type === 'activeGrandBoard' && (!data.quest.grandBoard || ![1,2,3,4,5,6].every((v)=>r.vals.includes(v)) || r.vals.length !== 6)));
  if (unknownRules) warnings.push('关卡有额外编成限制，请进游戏核对。');
  const stale = Boolean(raw.stale === true || raw.failed === true || raw.stale?.length || raw.failed?.length);
  if (stale) warnings.push('部分关卡或从者数据可能过期，需人工复核。');
  const missingField = data.quest.waves.some((w)=>w.fieldMissing?.length);
  if (missingField) warnings.push('缺少场地效果，请下载关卡数据后复算。');
  const incompleteRaid = isPillarQuest(data.quest) && ((mayallOpening(data.quest,job.pillarCut) &&
    !hasMayallSeal(data.quest)) || (job.pillarCut>0 &&
    !data.quest.pillarWeaken?.some((x)=>x.n===job.pillarCut && x.skill)) ||
    data.quest.waves.some((w)=>w.enemies.some((e)=>e.ai && !data.quest.svtAis?.[e.ai]?.waveStart?.length)));
  if (incompleteRaid) warnings.push('缺少本档砍树效果或敌方开场资料，无法确认柱子战伤害。');
  const unknownQuest = Boolean((job.quest.war && !raw.quest.war) || (job.quest.phase && !raw.quest.phase));
  if (unknownQuest) warnings.push('关卡所属章节或阶段无法确认。');
  const hazardous = unknownRules || stale || unconfirmedBoard || missingField || incompleteRaid || unknownQuest;
  function tryCapped() {
    if (!canFallback || hazardous || plans.some((p)=>p.reliable1T) || now()>=limit) return;
    // Keep protected copies out of every regular pool, preset, bench check
    // and multi-turn search. Only an actual NP clear may leave this pass.
    const expanded={...job,roster:{...job.roster,...job.bond15Roster}};
    const extended=rosterPool(expanded,data).pool.filter(selectable);
    const until=Math.min(limit,now()+job.seconds*225);
    const max=Math.min(3,Object.keys(job.bond15Roster).length);
    for (let count=1;count<=max && now()<until;count++) {
      tick(`常规搜索未找到可靠 1T，复算 ${count} 名自有 15 绊的方案`);
      const options=bySupport(choicesFor(focusedParties(expanded,data,extended,count)));
      stats.candidates+=options.length;
      const deadline=now()+(until-now())/(max-count+1);
      for (const p of options) {
        if (now()>=deadline) break;
        try {
          const input=inputFor(expanded,data,p);
          const search=planQuest(input,{spells:0,roll:0.9,wide:false,finish:false,keep:5,
            seconds:Math.max(0.04,Math.min(0.25,(deadline-now())/2400))});
          const trials=[...openingSwap(expanded,data,input),...search.plans.flatMap((p)=>openingVariants(expanded,data,p.waves))];
          for (const trial of trials) {
            const waves=safeWaves(trial);
            if (waves?.length!==1 || waves[0].turns.length!==1) continue;
            const sample=measure(expanded,data,p,waves,input);
            stats.checked++;
            if (!sample.certain || !waveFinish(waves,sample.low)) continue;
            const turn=sample.low.waves[0].turns[0];
            const used=new Set(turn.chain.filter((a)=>a.kind==='np' && !a.noTarget).map((a)=>a.place));
            (waves[0].turns[0].do ?? []).forEach((step,i)=>{
              if (step.skill) used.add((turn.steps[i-1] ?? turn.start).field[step.skill[0]-1]);
            });
            if (p.members.some((m,i)=>isCapped(expanded,m) && !used.has(i+1))) continue;
            const result=audit(expanded,data,p,sample,hazardous);
            if (!result.reliable1T || result.bond15Count!==count) continue;
            if (record(result,p)) return;
          }
        } catch { stats.rejected++; }
      }
    }
  }
  for (const task of job.bench ?? []) {
    if (now() > start + job.seconds * 250) {
      warnings.push('后排复核已达到时间预算，部分预设未核对。');
      break;
    }
    try {
      const check = reviewBench(task,job,data,pool,hazardous,(tpl)=>{
        const p = preset(job,data,pool,tpl);
        if (!p) return null;
        const summary = measure(job,data,p,tpl.waves,inputFor(job,data,p));
        return summary.certain && !summary.failed ? summary.low : null;
      });
      if (check.reason) warnings.push(check.reason);
      else bench.push(check);
    } catch { warnings.push('同关预设 '+task.index+' · 后排复核资料不完整，未生成替换。'); }
  }
  const seen = new Set();
  const baselines = new Map();
  const source = job.templates.map((tpl) => preset(job, data, allMembers, tpl)).filter(Boolean);
  const score = (party, candidateWaves, input) => {
    const waves = safeWaves(candidateWaves);
    if (waves?.length !== W) return null;
    const id = JSON.stringify([partyKey(party), waves, input.settings[input.team.supportPlace-1]?.panelAtk?.value]);
    if (seen.has(id)) return null;
    seen.add(id);
    stats.checked++;
    return measure(job, data, party, waves, input);
  };
  // A search can already have enough clears after just one round per
  // support. Recheck winning commands without the speculative CE before
  // early exit, so the round-robin queue keeps every executable core.
  function keep(party,result) {
    if (!record(result,party)) return null;
    // An unreadable MLB star cannot certify the observed CE. In automatic
    // mode, try the exact commands again without that slot. Keep the
    // original preview if either the gauge or the damage relied on it.
    const unknown=result.supportCeUnknown && result.turns===1 && result.damagePass && result.rate===1 &&
      !hazardous && !job.panelRequested && party.source!=='本地队伍' &&
      observedSupport(job,data,result.support)?.relaxObserved===true;
    if (!unknown && !(result.assumedSupportCe && (result.reliable1T || result.npWavesOnly))) return result;
    const ces=party.ces.slice();
    ces[result.team.supportPlace-1]=null;
    const plain={...party,assumedSupportCe:false,droppedAutoCe:true,ces};
    const sample=score(plain,result.team.plan.waves,inputFor(job,data,plain));
    if (sample?.certain) {
      const other=audit(job,data,plain,sample,hazardous);
      if (unknown && (!other.reliable1T || !other.supportProof || other.loanRole!==result.loanRole ||
          other.dealer!==result.dealer || other.support!==result.support)) return result;
      if (other.autoEligible && record(other,plain)) return other;
    }
    return result;
  }
  function check(party, variants, input) {
    const ranked = variants.map((waves) => score(party, waves, input)).filter(Boolean)
      .sort((a, b) => Number(b.certain) - Number(a.certain) || Number(a.failed) - Number(b.failed) || a.remainingHp - b.remainingHp);
    const top = ranked[0];
    if (!top) return null;
    const key = partyKey(party);
    if (top.team.plan.waves.every((w)=>w.turns.length===1) &&
        (!baselines.has(key) || top.remainingHp < baselines.get(key).remainingHp)) {
      baselines.set(key,{waves:top.team.plan.waves,remainingHp:top.remainingHp,
        failures:top.low.waves.flatMap((w,i)=>!w.cleared?[i]:[])});
    }
    let result = audit(job, data, party, top, hazardous);
    if ((!allowed(result) || !result.damagePass || result.rate<1 || fixedCards(top.team.plan.waves)) &&
        ranked[1]?.certain && now()<limit) {
      const next = audit(job,data,party,ranked[1],hazardous);
      if (allowed(next) && (!allowed(result) || next.score > result.score)) result = next;
    }
    return keep(party,result);
  }
  tick('复算本地队伍');
  for (const p of source) {
    if (now() >= limit) break;
    if (!p.waves) continue;
    try { check(p, [p.waves], inputFor(job, data, p)); } catch { stats.rejected++; }
  }
  // Direct NP relays are kept separate from the normal automatic search.
  // Up to three independent front slots, plus two optional card turns.
  // On a one-wave quest this pass is deferred until after the 1T search.
  const fill=fillReserves(job,data,pool);
  const fallback = relayParties(job,data,pool).map((p)=>{
    const members=fill(p.members.slice(0,3),p.ces[0]);
    if (!members) return null;
    const ces=members.map((_,i)=>i<3?p.ces[i]:null);
    return candidate(job,data,{...p,members,ces},'宝具接力');
  }).filter(Boolean);
  function relay(extra,deadline) {
    if (W+extra<2 || W>3) return;
    const supports=new Set();
    for (const party of bySupport(fallback)) {
      if (now()>=deadline || supports.size>=job.limit) break;
      if (supports.has(supportOf(party))) continue;
      try {
        const input=inputFor(job,data,party);
        for (const spread of recoverySpreads(data.quest.waves,extra)) {
          if (now()>=deadline) break;
          const variants=relayPlans(input,spread);
          for (const waves of variants) {
            if (now()>=deadline) break;
            const sample=measure(job,data,party,waves,input);
            stats.checked++;
            if (!sample.certain || !sample.low.waves.every((w,i)=>w.turns.length===spread[i]+1 &&
                w.turns.every((t,k)=>t.chain.some((h)=>h.kind===(waves[i].turns[k].np?'np':'card') &&
                  h.targets?.some((x)=>x.damage>0))))) continue;
            const checked=audit(job,data,party,sample,hazardous);
            if (!checked.damagePass || !record(checked,party)) continue;
            supports.add(checked.support);
            break;
          }
          if (supports.has(supportOf(party))) break;
        }
      } catch { stats.rejected++; }
    }
  }
  tick('筛选克制与充能');
  const choices = [], repeats=[];
  if (W===1 && !minimum && job.supports.length) {
    try { choices.push(...focusedParties(job,data,pool,0,repeats)); } catch { stats.rejected++; }
  }
  for (const ce of job.ownCes) {
    if (now() >= limit) break;
    try { choices.push(...proposals(job, data, pool, ce, Math.max(0.1, Math.min(2, job.seconds * 0.1)))); }
    catch { stats.rejected++; }
  }
  const unique = new Map();
  for (const p of [...source, ...bySupport(choices)]) if (!unique.has(partyKey(p))) unique.set(partyKey(p), p);
  const main = [...unique.values()];
  const compare=W===1 && !minimum && job.supports.length>0 && job.supportRole==='auto';
  const ordered=searchOrder(choicesFor([...main,...reserveParties(job,data,pool,new Set(main.map(supportOf)))]),compare);
  const queue=ordered.flatMap(p=>[p,...alternateParties(job,data,p)]);
  if (compare) {
    const opposite=queue.findIndex((p)=>p.members[0]?.own!==queue[0].members[0]?.own);
    if (opposite>1) queue.splice(1,0,...queue.splice(opposite,1));
  }
  const repeatQueue=bySupport(choicesFor(repeats.filter(p=>!p.chainOnly)));
  const openingQueue=bySupport(choicesFor(repeats.filter(p=>p.chainFit!=null).sort((a,b)=>(b.chainFit ?? 0)-(a.chainFit ?? 0))));
  const relayQueue=bySupport(choicesFor(repeats.slice().sort((a,b)=>
    (b.relayFit ?? b.chainFit ?? 0)-(a.relayFit ?? a.chainFit ?? 0))));
  stats.candidates = queue.length+relayQueue.length;
  if (W===1 && !minimum && job.supports.length) {
    const clearedForms=new Set();
    const draws=redrawParties(job,data,pool);
    if (draws.length) tick('复核战斗形态和指令卡补刀');
    for (const {active,mc,waves,trialMaster,resets} of draws) {
      if (now()>=limit) break;
      const key=JSON.stringify([active.map(m=>m.name),active[1].settings.limit]);
      if (trialMaster && clearedForms.has(key)) continue;
      for (const ce of job.fixedCe ? job.ownCes : [null,...job.ownCes.filter(Boolean)]) {
        const filled=fill(active,ce);
        if (!filled) continue;
        const ces=filled.map((m,i)=>!m.own ? job.supCe : i===1 ? ce:null);
        const trialNotes=trialMaster?[`御主礼装 ${mc} 按 Lv.${trialMaster} 计算。`]:undefined;
        const p=candidate(job,data,{members:filled,ces,mc,dealer:active[1].name,trialMaster,trialNotes},
          resets?'重发指令卡':'充能后再消耗');
        if (!p) continue;
        stats.candidates++;
        try {
          const input=inputFor(job,data,p);
          const sample=score(p,waves,input);
          if (sample && !sample.failed && (!trialMaster || sample.certain)) {
            const result=keep(p,audit(job,data,p,sample,hazardous));
            if (result?.damagePass && result.rate===1) {clearedForms.add(key);break;}
          }
        } catch { stats.rejected++; }
      }
    }
  }
  // An ST dealer can prefer a pure damage buffer over an extra battery.
  // Keep the single-NP and two-NP plans independent. Try one swap per
  // team first, so a single attacker's permutations cannot monopolize time.
  if (openingQueue.length && job.supportRole!=='helper') {
    tick('比较换人增伤和助战练度');
    // A large roster and a card-dependent replay can consume several
    // seconds. Reserve this window relative to now, not to job creation.
    const until=Math.min(limit,now()+Math.max(400,job.seconds*130));
    const best=new Map();
    for (const party of openingQueue) {
      if (now()>=until) break;
      if (party.members[0]?.own || (grail && !party.assumedSupportCe)) continue;
      const key=supportOf(party);
      if (best.get(key)?.rank===2) continue;
      try {
        for (const p of [{...party,source:'换人增伤'},supportTrial(job,data,party)].filter(Boolean)) {
          const input=inputFor(job,data,p);
          const variants=openingSwap(job,data,input,true);
          const swap=variants.find(w=>w[0].turns[0].do.some(s=>s.swap?.[0]===3));
          const summary=score(p,swap ?? variants[0],input);
          if (!summary || summary.failed || !summary.npDamage || (p.trialNotes && !summary.certain)) continue;
          const prev=best.get(key);
          const rank=summary.certain ? (p.trialNotes ? 1:2):0;
          if (!prev || rank>prev.rank || (rank===prev.rank && summary.npDamage>prev.summary.npDamage))
            best.set(key,{p,summary,rank});
          if (rank===2) break;
        }
      } catch { stats.rejected++; }
    }
    for (const {p,summary} of [...best.values()].sort((a,b)=>b.rank-a.rank || b.summary.npDamage-a.summary.npDamage)) {
      if (now()>=limit || !summary.certain) break;
      try {
        const result=audit(job,data,p,summary,hazardous);
        if (!result.conditional || result.damagePass) keep(p,result);
      } catch { stats.rejected++; }
    }
  }
  // Probe one direct battery/buff sequence per self-charging ST loan
  // before planQuest spends hundreds of ms on each class favourite.
  // The full planner still explores the remaining actions for these teams.
  if (grail || job.supportRole==='dealer') {
    const checked=new Set();
    const until=Math.min(start+job.seconds*440,now()+Math.max(550,job.seconds*95));
    for (const party of queue) {
      if (now()>=until) break;
      if (!party.selfChargedLoan || checked.has(supportOf(party))) continue;
      checked.add(supportOf(party));
      try {
        const input=inputFor(job,data,party);
        check(party,openingSwap(job,data,input,true),input);
      } catch { stats.rejected++; }
    }
  }
  if (repeats.length && !mayallOpening(data.quest,job.pillarCut)) {
    tick('分配两张宝具的首回合充能');
    const end=Math.min(limit,now()+Math.max(350,job.seconds*100));
    const accepted=new Set();
    for (const party of relayQueue) {
      if (now()>=end || accepted.size>=job.limit) break;
      if (accepted.has(supportOf(party))) continue;
      try {
        const input=inputFor(job,data,party);
        const p={...party,source:'辅助宝具起手'};
        const best=openingChain(input).map((w)=>score(p,w,input)).filter((s)=>s?.certain && waveFinish(s.team.plan.waves,s.low))
          .sort((a,b)=>b.npDamage-a.npDamage)[0];
        if (!best) continue;
        const result=audit(job,data,p,best,hazardous);
        if (keep(p,result)?.reliable1T) accepted.add(result.support);
      } catch { stats.rejected++; }
    }
  }
  function doubleNp(deadline) {
    const start=now(), shortlist=new Map();
    for (const p of repeatQueue) {
      if (now()>=deadline || (shortlist.size && now()-start>(deadline-start)*0.4)) break;
      try {
        const input=inputFor(job,data,p);
        const all=repeatPlans(input).flatMap((w)=>openingVariants(job,data,w));
        const attempts=all.map((w)=>score(p,w,input)).filter((s)=>s && !s.failed && s.reached[0]?.turns.length===2 &&
          s.reached[0].turns.every((t)=>t.chain.some((h)=>h.kind==='np' && h.place===1 && h.targets?.some((x)=>x.damage>0))));
        // Audit the strongest pair for each support first. A lucky hand
        // with a weak NP must not consume the whole budget ahead of it.
        const key=supportOf(p);
        for (const sample of attempts) {
          const [t1,t2]=sample.reached[0].turns;
          const refund=t1.chain.find((x)=>x.kind==='np').refund ?? 0;
          const ready=t2.chain.find((x)=>x.kind==='np').gauge;
          const firstNpEnough=ready-t2.start.gauges[0]+refund>=99.999;
          const rank=2*Number(sample.certain)+Number(firstNpEnough);
          const best=shortlist.get(key);
          if (!best || (rank!==best.rank ? rank>best.rank:sample.npDamage>best.sample.npDamage))
            shortlist.set(key,{p,sample,rank});
        }
      } catch { stats.rejected++; }
    }
    const best=Array.from(shortlist.values()).sort((a,b)=>b.rank-a.rank ||
      b.sample.npDamage-a.sample.npDamage);
    let passed=0, evaluated=0;
    for (const {p,sample} of best) {
      if (now()>=limit || (now()>=deadline && (evaluated>=2 || !sample.certain)) || passed>=job.limit) break;
      try {
        evaluated++;
        const result=audit(job,data,p,sample,hazardous);
        if (record(result,p) && result.damagePass && result.rate===1) passed++;
      } catch { stats.rejected++; }
    }
  }
  // The general planner only budgets two additional turns. Don't spend
  // that budget on a known four-bar fight that cannot fit in three turns.
  if (bars && bars.flat().length>W+2) {
    if (bars.flat().length>6) {
      warnings.push('各波合计超过六条血，超出多血条自动搜索范围。仅复算已有队伍。');
      return done();
    }
    tick('按血条安排宝具和普通卡');
    const parties=bySupport([...fallback,...queue]);
    const tried=new Set(), supports=new Set();
    stats.candidates=new Set(parties.map(partyKey)).size;
    for (const party of parties) {
      if (now()>=limit || supports.size>=job.limit) break;
      const key=partyKey(party);
      if (tried.has(key) || supports.has(supportOf(party))) continue;
      tried.add(key);
      try {
        const input=inputFor(job,data,party);
        const result=check({...party,source:'多血条接力'},breakPlans(input,bars),input);
        if (result?.verified) supports.add(result.support);
      } catch { stats.rejected++; }
    }
    return done();
  }
  const phases = [0, 1, 2];
  for (const extra of phases) {
    if (extra===1 && repeats.length && !plans.some((p)=>p.reliable1T)) {
      tick('分配两回合充能与换人');
      doubleNp(Math.min(limit,now()+Math.max(550,job.seconds*215)));
    }
    if (extra===1) tryCapped();
    const cutoff = extra === 0 ? limit - job.seconds * 500 : extra === 1 ? limit - job.seconds * 190 : limit;
    if (extra > 0 && plans.filter((p) => p.verified && p.turns <= W + extra - 1).length >= job.limit) break;
    if (W+extra>=2 && W<=3 && !plans.some((p)=>p.autoEligible)) {
      tick('复算前排宝具接力');
      relay(extra,Math.min(cutoff,now()+Math.min(600,job.seconds*100)));
    }
    const schedules = queue.map((party)=>{
      const base=baselines.get(partyKey(party));
      return {party,base,spreads:recoverySpreads(data.quest.waves,extra,base?.failures)};
    });
    // Round-robin across cores and spreads; do not spend the entire extra
    // turn budget on the first party or just the highest-HP wave.
    const rounds = schedules[0]?.spreads.length ?? 0;
    for (let i = 0; i < queue.length*rounds; i++) {
      if (now() >= cutoff && (i > 0 || now() >= limit)) break;
      const {party,base,spreads} = schedules[i%queue.length];
      const spread = spreads[Math.floor(i/queue.length)];
      tick(extra === 0 ? '搜索每波一回合' : `尝试 ${W + extra} 回合方案`);
      try {
        const input = inputFor(job, data, party);
        const slots = extra ? slotsOf(W,spread) : null;
        // The native finishing pass has no deadline and also shuffles and
        // re-plans. Keep its search, then certify the exact exported actions
        // once here, with dealt cards and no command spells.
        const result = planQuest(input, {
          spells: 0, roll: 0.9, wide: false, finish:false, keep: 5,
          seconds: Math.max(0.04, Math.min(0.35, (cutoff - now()) / 3200)),
          ...(slots ? { slots, critCards: true } : {}),
        });
        const variants = [...result.plans.map((plan) => plan.waves), ...extendTurns(base?.waves,spread)]
          .flatMap((waves)=>openingVariants(job,data,waves));
        if (!extra) variants.push(...openingSwap(job,data,input));
        const p = check({ ...party, source: extra ? '多回合重排' : '智能搜索' }, variants, input);
        const compareMore=extra===0 && compare && (
          (!helpers.size && queue.some((q)=>q.members[0]?.own)) ||
          (!dealers.size && queue.some((q)=>q.members[0] && !q.members[0].own)));
        if (!compareMore && p?.verified && (extra || W>1 || p.reliable1T)) {
          const ready=plans.filter((v)=>v.verified && !v.assumedSupportCe);
          if (ready.length>=job.limit && new Set(ready.map((v)=>v.support)).size>=Math.min(job.limit,job.supports.length)) break;
        }
      } catch { stats.rejected++; }
    }
  }
  return done();
}
