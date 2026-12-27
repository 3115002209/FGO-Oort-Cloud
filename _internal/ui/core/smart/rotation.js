import { executable, oneTurn } from './observed.js';
import { inspectMayall } from './mechanics.js';

// Alternate thresholds may reuse the top plan's commands, never substitute
// another party behind a borrowed servant's name.
function strategy({team:t,turns}) {
  const forms=t.sim?.units?.map(u=>u?.limit);
  return JSON.stringify([t.server,t.quest,t.party,t.supportPlace,t.servants,forms,t.ces,t.master,t.plan,turns]);
}

// Read the saved floors used by Campaign/support_proof.py. An observed
// friend's original level, CE and boards may be higher than those floors.
function requirements({team:t,turns}) {
  const s=t.support, proof=t.supportProof, u=t.sim?.units?.[t.supportPlace-1];
  if (t.server!=='CH' || proof?.verified!==true || proof.version!==1 || proof.turns!==turns ||
      !s.checkLevel || !s.checkNp || !s.checkSkills || s.otherwise!=='stop' ||
      !Array.isArray(u?.skills) || u.skills.length!==3) return null;
  const g=s.grand;
  const floors=[u.level,u.np,...u.skills,proof.classScore,proof.grandScore,proof.attackBonus??0,
    Number(Boolean(g ? proof.grandMlb : s.maxLimitBreak)),Number(Boolean(s.friendsOnly)),
    ...[0,1,2,3,4].map(i=>s.checkAppends ? u.appends?.[i]??0 : 0)];
  if (!floors.every(Number.isInteger)) return null;
  return {grand:Boolean(g),floors,slots:g ? [g.normal,g.bond,g.reward,g.bondType] : [s.ce]};
}

// a covers b only when every friend acceptable to b is already eligible
// for a. Keep the complete audited plan; never mix minima from two replays.
function covers(a,b) {
  return a.grand===b.grand && a.floors.every((n,i)=>n<=b.floors[i]) &&
    a.slots.every((ce,i)=>!ce || ce===b.slots[i]);
}

export function rotationPlans(visiblePlans,previewTier) {
  if (previewTier) return [];
  const groups=new Map();
  const eligible=visiblePlans.filter(p=>p.support && executable(p) && p.team?.support?.servant===p.support &&
    p.team.servants?.[p.team.supportPlace-1]===p.support && inspectMayall(p.team).ok);
  // Group the strongest tier first. Apply the same priority after choosing
  // distinct cores so a fallback cannot crowd out a verified 1T threshold.
  const byTier=(a,b)=>Number(oneTurn(b))-Number(oneTurn(a));
  eligible.sort(byTier);
  for (const plan of eligible) {
    const req=requirements(plan);
    // Match suggestTeams' proof requirement for short CH plans. Other
    // servers and longer plans retain the existing single entry per core.
    if (plan.team.server==='CH' && plan.turns<=3 && !req) continue;
    const key=strategy(plan);
    const group=groups.get(plan.support);
    if (!group) {
      groups.set(plan.support,{key,rows:[{plan,req}]});
      continue;
    }
    if (key!==group.key || !req || oneTurn(group.rows[0].plan)!==oneTurn(plan) ||
        group.rows.some(r=>!r.req || covers(r.req,req))) continue;
    group.rows=group.rows.filter(r=>!covers(req,r.req));
    group.rows.push({plan,req});
  }
  const first=[], more=[];
  for (const {rows} of groups.values()) {
    first.push(rows[0].plan);
    for (const row of rows.slice(1)) more.push(row.plan);
  }
  return [...first,...more].sort(byTier).slice(0,5);
}
