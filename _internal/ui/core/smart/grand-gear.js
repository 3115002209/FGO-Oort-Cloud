// A Grand's dedicated bond CE can be absent from userSvt. Read the
// account's saved Grand slot and the owner mapping independently. Never
// forward copy numbers or unrelated login fields to the search worker.
import { isPillarQuest } from '../sim/pillar.js';
import { MAX_OWN_GRAND, MAX_PILLAR_GRAND } from '../team.js';

export async function ownGrandGear(profile, request, server, table={}) {
  // The userdata and support catalogues can disagree on full-width letters.
  // Use the same ID-based spelling as prepareJob and the native simulator.
  const byId=new Map(Object.entries(table.servants ?? {}).map(([name,row])=>[Number(row[0]),name]));
  const owned = profile?.battleServants?.filter(s=>s?.grand && s.storage===false && s.id && s.name)
    .map(s=>({id:s.id,name:byId.get(s.id) ?? s.name})) ?? [];
  if (!owned.length || server!=='CH') return [];
  const places=owned.map(s=>({servant:s.name,bond:null}));
  const [saved, lookup] = await Promise.all([
    request('finder.grands',{server}),request('teams.bondCes',{server,places}),
  ]);
  if (!Array.isArray(lookup?.places) || lookup.places.length!==owned.length) return [];
  const rows=[];
  for (const [i,svt] of owned.entries()) {
    const bound=lookup.places[i];
    if (!bound?.ce || !Number.isSafeInteger(bound.id)) continue;
    const matches=saved?.grands?.filter(g=>g?.id===svt.id && (!g.name || g.name===svt.name)) ?? [];
    if (matches.length>1) continue;
    const [,slot,reward]=matches[0]?.ces ?? [];
    if (slot && slot.id!==bound.id) continue;
    rows.push({owner:svt.id,id:bound.id,ce:bound.ce,rewardId:reward?.limit===4 ? reward.id : null,
      level:slot?.limit===4 && Number.isInteger(slot.lv) && slot.lv>0 && slot.lv<=100 ? slot.lv : null});
  }
  return rows;
}

export function personalGear(opts, own, library, ces) {
  const result={};
  for (const row of opts.grandGear ?? []) {
    const svt=[...own.values()].find(s=>s.id===row.owner && s.grand);
    if (!svt || !Number.isSafeInteger(row.owner) || opts.grandGear.filter(r=>r.owner===row.owner || r.id===row.id).length!==1) continue;
    const entry=library.find(e=>e.id===row.id && e.name===row.ce && e.source==='bond');
    if (!entry || entry.rarity!==4 || !entry.name || /[\\/\x00-\x1f]/.test(entry.name)) continue;
    const held=ces.get(entry.name);
    if (held && held.id!==entry.id) continue;
    const level=row.level ?? (held?.ceMlb && held.count===1 ? held.ceLevel : null);
    if (!Number.isInteger(level) || level<1 || level>100) continue;
    result[row.owner]={id:entry.id,ce:entry.name,owner:row.owner,ceMlb:true,ceLevel:level,
      rarity:4,count:1,mode:opts.grandBondMode==='np50'?'np50':'initial'};
  }
  return result;
}

// A saved reward slot proves card eligibility, not an unconditional bonus.
// For conditional rewards never quote a party-wide rate.
export function savedRewards(opts, gear, ces) {
  const ids=new Set((opts.grandGear ?? []).map(r=>r.rewardId).filter(Number.isSafeInteger));
  for (const item of ces.values()) {
    if (!ids.has(item.id) || !item.ceMlb || gear.items.some(e=>e.id===item.id)) continue;
    const cards=opts.profile.battleCes.filter(e=>e.id===item.id || e.name===item.ce);
    const row=cards[0];
    if (cards.length!==1 || row.n!==row.mlb || row.lv!==item.ceLevel || row.n!==item.count ||
        row.status===6 || row.storage || !opts.ceLibrary.ces.some(e=>e.id===item.id && e.name===item.ce)) continue;
    gear.items.push({...item,kind:'rewardOnly'});
  }
}

// Set the actual number of active Grands before damage planning, not
// after serialising a team. A friend's equipment never uses our stock.
export function grandParty(job,data,party,preset) {
  if (!data.quest.grandBoard) return party;
  const pillar=isPillarQuest(data.quest);
  const maximum=pillar ? MAX_PILLAR_GRAND-Number(party.members.some(m=>m && !m.own && m.settings.grand)) : MAX_OWN_GRAND;
  const selected=party.members.filter(m=>m?.own && m.settings.grand);
  if (!selected.length) return party;
  const priority=m=>m.settings.grandCes?.some(Boolean)?0:m.name===party.dealer?1:2;
  selected.sort((a,b)=>priority(a)-priority(b));
  const keep=new Set();
  for (const m of selected) {
    if (keep.size>=maximum) break;
    keep.add(m);
  }
  if (preset && selected.some(m=>!keep.has(m) && m.settings.grandCes?.some(Boolean))) return null;
  const members=party.members.map((m,i)=>{
    if (!m?.own || !m.settings.grand) return m;
    const settings={...m.settings};
    if (!keep.has(m)) {
      for (const k of ['grand','grandCes','grandBond','grandCeLevels']) delete settings[k];
      return {...m,settings};
    }
    const owner=data.servants[m.name]?.id, gear=job.bondGear;
    const ce=gear?.personal?.[owner];
    const current=settings.grandCes?.[0];
    if (current || !ce || gear.reason || ce.owner!==owner || ce.id!==data.ces?.[ce.ce]?.id ||
        job.params.ceIds[ce.ce]!==ce.id || party.ces[i]?.ce===ce.ce ||
        party.ces.some((x,k)=>party.members[k]?.own && x?.ce===ce.ce)) return m;
    settings.grandCes=[ce.ce,settings.grandCes?.[1] ?? null];
    settings.grandCeLevels=[ce.ceLevel,settings.grandCeLevels?.[1] ?? 1];
    settings.grandBond=ce.mode;
    return {...m,settings,autoPersonal:ce};
  });
  return {...party,members};
}
