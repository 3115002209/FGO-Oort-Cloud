// Mayall's opening is a one-shot trigger on the first servant skill,
// independent of charge, cards and damage. Keep this check usable by
// imported native teams as well as the solver without the simulator.
import { afterExits, chainOf, isCard } from '../team.js';
import { pillarKey } from '../sim/pillar.js';

const list=(v)=>Array.isArray(v)?v:[];
const tier=(n)=>Number.isInteger(n) && n>=0 && n<=7;
const front=(n)=>Number.isInteger(n) && n>=1 && n<=3;
const branchLimit=128;
const sealTurns=5;

// Read the opening tier, never the map HP or the separate damage-only
// pillarWeakenN left by older finder teams.
export function mayallOpening(quest,pillarCut) {
  const q=typeof quest==='number'?{id:quest}:quest;
  const key=pillarKey(q);
  const match=key ? key==='mayall' :
    /^(马亚尔[·・ ]?永恒|メイオール[·・ ]?エタニティ)/.test(q?.name ?? '') ||
    list(q?.waves).some((w)=>list(w?.enemies).some((e)=>e?.ai===404450));
  return match && (!tier(pillarCut) || pillarCut<2);
}

// Resolve the trigger's payload through the quest's skill table. A
// matching skill id or the presence of some wave-start AI is insufficient.
export function hasMayallSeal(q) {
  const enemies=list(q?.waves).flatMap((w)=>list(w?.enemies));
  const rules=enemies.flatMap((e)=>list(q?.svtAis?.[e?.ai]?.waveStart));
  const triggers=rules.filter((r)=>r?.act==='skillId').flatMap((r)=>list(r.skill?.functions));
  for (const f of triggers) {
    if (f?.target!=='enemyFull' || f.buff?.type!=='skillAfterFunctionMainOnly') continue;
    const payloads=list(f.svals).flatMap((x)=>list(q?.funcSkills?.[x?.Value]?.functions));
    if (payloads.some((effect)=>effect?.target==='ptOtherFull' && effect.buff?.type==='donotNoble' &&
        list(effect.svals).some((v)=>v?.Turn===sealTurns))) return true;
  }
  return false;
}

function dedup(states) {
  const seen=new Map();
  for (const p of states) {
    const key=p.field.join(',')+'|'+(p.first ? p.first.turn+'-'+p.first.place:'');
    seen.set(key,p);
    if (seen.size>branchLimit) throw new Error('条件分支过多，无法确认马亚尔的宝具封印范围。');
  }
  return [...seen.values()];
}

// Track the original roster slot, not the current front index or a name.
// Two identical servants (one borrowed) are still different actors.
export function inspectMayall(team,options={}) {
  const q=options.quest ?? options.data?.quest ?? team?.quest;
  const cut=Object.hasOwn(options,'pillarCut')?options.pillarCut:team?.sim?.pillarN;
  const result={applies:mayallOpening(q,cut),known:true,ok:true,errors:[],warnings:[],first:null,through:null};
  if (!result.applies) return result;
  if (!tier(cut)) {
    result.known=false;
    result.warnings.push('个人砍树进度未知，按马亚尔开场仍生效检查。');
  }
  if (options.data && !hasMayallSeal(options.data.quest)) {
    result.known=false;
    result.warnings.push('未能核实马亚尔的开场效果，按最高风险检查宝具封印。');
  }
  const name=(i)=>team?.servants?.[i-1] || (team?.supportPlace===i && team?.support?.servant) || '';
  const describe=(place)=>'原 '+place+' 号位'+(name(place)?' '+name(place):'');
  const field=Array.from({length:6},(_,k)=>
    (k<3 || name(k+1) || team?.supportPlace===k+1) ? k+1:null);
  const fail=(message)=>{
    result.ok=false;
    if (result.errors.length<5 && !result.errors.includes(message)) result.errors.push(message);
  };
  let turn=0;
  let states=[{field,first:null}];
  function play(row) {
    if (!row || typeof row!=='object' || (row.do!=null && !Array.isArray(row.do)) ||
        (row.np!=null && !Array.isArray(row.np)) || (row.chain!=null && !Array.isArray(row.chain)) ||
        (row.np!=null && row.chain!=null)) throw new Error('无法核对马亚尔第 '+turn+' 回合的行动。');
    let paths=states;
    for (const step of list(row.do)) {
      if (!step || (!('skill' in step) && !('swap' in step))) continue;
      const next=step.if!=null || step.unless!=null ? paths.slice():[];
      for (const p of paths) {
        if (step.swap!=null) {
          const [f,b]=list(step.swap);
          if (!front(step.master) || !front(f) || !front(b) || !p.field[b+2] || !p.field[f-1] || step.skill)
            throw new Error('无法核对马亚尔第 '+turn+' 回合的换人位置。');
          const field=p.field.slice();
          [field[f-1],field[b+2]]=[field[b+2],field[f-1]];
          next.push({...p,field});
        } else if (!p.first) {
          const [f,num]=list(step.skill),place=p.field[f-1];
          if (!front(f) || !front(num) || !place) throw new Error('无法确认马亚尔的首名施技从者。');
          next.push({...p,first:{turn,place,name:name(place)}});
        } else next.push(p);
      }
      paths=dedup(next);
    }
    const chain=chainOf(row);
    if ((row.chain?.length ?? row.np?.length ?? 0)>3 || chain.length>3)
      throw new Error('无法确认马亚尔第 '+turn+' 回合的指令卡顺序。');
    const autoNp=list(row.picks).some((pick,i)=>i<3 && list(pick).includes('np') &&
      (chain[i]==null || chain[i]==='card'));
    for (const p of paths) {
      if (!p.first || turn>=p.first.turn+sealTurns) continue;
      const caster=p.first.place;
      const end=p.first.turn+sealTurns-1;
      const why='马亚尔第 '+turn+' 回合，'+describe(caster)+' 在第 '+p.first.turn+' 回合首先施技，至第 '+end+' 回合结束前其余从者（含替补）宝具封印。';
      for (const n of chain) {
        if (isCard(n)) continue;
        if (!front(n) || !p.field[n-1]) fail(why+'无法确认宝具使用者。');
        else if (p.field[n-1]!==caster) fail(why+describe(p.field[n-1])+' 无法释放宝具。');
      }
      if (autoNp) fail(why+'自动选卡可能选到被封印的宝具。');
    }
    if (row.exits!=null && (!Array.isArray(row.exits) || !row.exits.every(front)))
      throw new Error('无法核对马亚尔第 '+turn+' 回合的退场位置。');
    return row.exits?.length ? paths.map((p)=>({...p,field:afterExits(p.field,row.exits)})):paths;
  }
  try {
    const waves=list(team?.plan?.waves);
    if (!waves.length) throw new Error('未读取到马亚尔战斗流程。');
    for (const wave of waves) {
      if (!list(wave?.turns).length) throw new Error('无法读取马亚尔战斗回合。');
      for (const row of wave.turns) {
        turn++;
        const choices=list(row?.branches);
        if (choices.length>branchLimit || (row?.branches!=null && !Array.isArray(row.branches)))
          throw new Error('马亚尔的条件分支无法核对。');
        const alternatives=choices.length && row.otherwise==='wait' ? choices:[row,...choices];
        states=dedup(alternatives.flatMap(play));
      }
    }
  } catch (e) {
    result.known=false;
    fail(e instanceof TypeError?'马亚尔的技能或换人流程无法核对。':e.message);
  }
  const first=states[0]?.first;
  if (first && states.every((p)=>p.first?.turn===first.turn && p.first.place===first.place)) {
    result.first=first;
    result.through=first.turn+sealTurns-1;
  }
  return result;
}
