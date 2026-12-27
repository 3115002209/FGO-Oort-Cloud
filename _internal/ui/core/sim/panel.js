// A measured panel is the total displayed ATK of one borrowed card.
// Never use it as an additive buff or infer a CE, starting NP, bond or board.
// The scope contains combat data only. No account, player or support-list IDs.
import { grandSettings, simCeAt } from '../team.js';

export const validPanelAtk=(value)=>Number.isSafeInteger(value) && value>0 && value<=50000;
const fields=(u,hasCe)=>[u.level,u.np,u.limit,u.fou,u.hpFou,u.bond,u.skills,u.appends,
  hasCe?u.ceMlb:null,hasCe?u.ceLevel:null,u.grandCeLevels ?? null];
const equipment=(s)=>[s.grand===true,s.grandCes?.[0] ?? null,s.grandCes?.[1] ?? null,
  s.grandCes?.[0] ? s.grandBond ?? 'initial':null];

function scope(team,data,place,name,svt,set) {
  const slot=place-1, sup=team?.support, quest=data?.quest;
  const unit=team?.sim?.units?.[slot];
  if (!unit || !sup || !quest || !set || !svt || !name || !team.server ||
      team.supportPlace!==place || sup.servant!==name || team.servants?.[slot]!==name ||
      !Number.isSafeInteger(svt.id) || svt.id<=0 || !Number.isSafeInteger(quest.id) || quest.id<=0 ||
      team.quest?.id!==quest.id || (team.quest.war!=null && team.quest.war!==quest.war) ||
      (team.quest.phase!=null && team.quest.phase!==quest.phase) ||
      (Number.isInteger(svt.lockLimit) && svt.lockLimit!==set.limit) ||
      (Number.isInteger(svt.lockNp) && svt.lockNp!==set.np)) return null;
  const normal=simCeAt(team,slot) ?? null;
  const worn=grandSettings(team,slot);
  if ((normal ?? null)!==(set.ce ?? null) || (worn.grand && !quest.grandBoard) ||
      [sup.ce,sup.grand?.normal,sup.grand?.bond,sup.grand?.reward].some((v)=>v!=null && typeof v!=='string') ||
      JSON.stringify(equipment(worn))!==JSON.stringify(equipment(set)) ||
      JSON.stringify(fields(unit,normal))!==JSON.stringify(fields(set,normal))) return null;
  const slots=[normal,...(worn.grandCes ?? [])].map((ce)=>ce?[ce,data.ces?.[ce]?.id]:null);
  if (slots.some((row)=>row && (!Number.isSafeInteger(row[1]) || row[1]<=0 ||
      (team.sim.ceIds?.[row[0]]!=null && team.sim.ceIds[row[0]]!==row[1])))) return null;
  return {server:team.server,quest:quest.id,svtId:svt.id,place,
    setup:[name,quest.war ?? null,quest.phase ?? null,team.sim.pillarN ?? null,slots,equipment(set),fields(set,normal)]};
}

// The user entered a number, not an arbitrary object to send to the worker.
export function bindPanel(value,team,data,place,name,svt,set) {
  if (!validPanelAtk(value)) return null;
  const key=scope(team,data,place,name,svt,set);
  return key ? {value,...key}:null;
}

export function measuredAttack(team,data,place,name,svt,set) {
  const panel=set?.panelAtk;
  if (!panel || team?.eraReviewRequired!==true) return null;
  const current=bindPanel(panel.value,team,data,place,name,svt,set);
  if (!current) return null;
  const matches=(p)=>p && p.value===current.value && p.server===current.server &&
    p.quest===current.quest && p.svtId===current.svtId && p.place===current.place &&
    JSON.stringify(p.setup)===JSON.stringify(current.setup);
  return matches(panel) && matches(team.sim.units[place-1].panelAtk) ? panel.value:null;
}

// The sim memoizes the initial field by settings identity. A caller may
// reuse the array after editing the team. Keep measured starts separate,
// even when the support number and servant names have stayed the same.
export function panelCacheKey(team,data,settings) {
  const place=team?.supportPlace, set=settings?.[place-1];
  if (!set?.panelAtk) return null;
  const name=team.servants?.[place-1], svt=data.servants?.[name];
  return measuredAttack(team,data,place,name,svt,set);
}
