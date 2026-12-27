import {useState} from 'preact/hooks';
import {html} from '../core/html.js';
import {stepKind,planLineups,withChain,chainOf,handCondition} from '../core/team.js';
import {editTeam} from '../core/teamfile.js';
import {describe,hands,rules} from '../core/workflow.js';

const places={1:'1 号位',2:'2 号位',3:'3 号位'};
const skills={1:'技能 1',2:'技能 2',3:'技能 3'};
const baseSteps={skill:{skill:[1,1]},master:{master:1},swap:{master:3,swap:[1,1]},enemy:{enemy:1}};
const labels={skill:'从者技能',master:'御主技能',swap:'换人',enemy:'选敌'};
const numeric=v=>typeof v==='string'&&/^[1-3]$/.test(v)?Number(v):v;
function select(name,value,values,set){
  const known=Object.hasOwn(values,String(value));
  return html`<select aria-label=${name} value=${String(value)} onChange=${e=>set(numeric(e.currentTarget.value))}>
    ${!known&&html`<option value=${String(value)}>保留原设置</option>`}
    ${Object.entries(values).map(([id,label])=>html`<option value=${id}>${label}</option>`)}
  </select>`;
}
function Step({step,i,n,apply,move,remove,names}){
  const kind=stepKind(step);
  function put(field,v){
    const s=structuredClone(step);if(v==='none')delete s[field];else s[field]=v;
    apply(s);
  }
  const who=Object.fromEntries(Object.keys(places).map(k=>[k,k+' · '+(names[k-1]||'空')]));
  return html`<div class="wf-step">
    <div class="wf-row"><b>${i+1}. ${labels[kind]||describe(step)}</b>
      <button title="上移" disabled=${!i} onClick=${()=>move(-1)}>↑</button>
      <button title="下移" disabled=${i===n-1} onClick=${()=>move(1)}>↓</button>
      <button title="删除操作" onClick=${remove}>×</button></div>
    <div class="wf-fields">
    ${kind==='skill'&&select('释放者',step.skill[0],who,v=>put('skill',[v,step.skill[1]]))}
    ${kind==='skill'&&select('技能序号',step.skill[1],skills,v=>put('skill',[step.skill[0],v]))}
    ${(kind==='master'||kind==='swap')&&select('御主技能序号',step.master,skills,v=>put('master',v))}
    ${(kind==='skill'||kind==='master')&&select('目标',step.target??'none',{none:'无指定目标',...who},v=>put('target',v))}
    ${kind==='swap'&&select('换下',step.swap[0],who,v=>put('swap',[v,step.swap[1]]))}
    ${kind==='swap'&&select('换上',step.swap[1],{1:'4 号位',2:'5 号位',3:'6 号位'},v=>put('swap',[step.swap[0],v]))}
    ${kind==='enemy'&&select('敌人',step.enemy,places,v=>put('enemy',v))}
    </div>
    ${(step.if||step.unless||step.option)&&html`<small>保留原条件和选项，详情见战斗页。</small>`}
  </div>`;
}
export function TurnEditor({data,node,focus}){
  const {w,k}=node,waves=data.plan.waves,turns=waves[w].turns,base=turns[k];
  const [which,switchTo]=useState(0),[step,setStep]=useState('skill');
  const b=Math.min(which,base.branches?.length||0);
  const turn=b?base.branches[b-1]:base,steps=turn.do??[],chain=chainOf(turn);
  const lineup=planLineups(waves.map((wave,i)=>i!==w?wave:{...wave,turns:turns.map((x,j)=>j===k?turn:x)}),data.servants);
  function change(fn){editTeam(d=>{const ts=d.plan.waves[w].turns;fn(ts[k],ts,d.plan.waves);});}
  function modify(fn){change(t=>{fn(b?t.branches[b-1]:t);});}
  function attack(i,v){
    const list=Array.from({length:3},(_,k)=>chain[k]??'card');list[i]=v;
    const next=withChain(turn,list);change((t,ts)=>{if(b)t.branches[b-1]=next;else ts[k]=next;});
  }
  function addBranch(){
    change(t=>{
      const {if:_,branches,otherwise,...rest}=t;
      const card=Object.keys(hands).find(h=>!(branches??[]).some(entry=>handCondition(entry)===h))||'brave';
      (t.branches??=[]).push({...structuredClone(rest),if:{cards:card}});
    });
    switchTo((base.branches?.length||0)+1);
  }
  function cutBranch(){
    change(t=>{t.branches.splice(b-1,1);if(!t.branches.length){delete t.branches;delete t.otherwise;}});
    switchTo(0);
  }
  function move(dir){
    change((t,ts)=>{ts.splice(k,1);ts.splice(k+dir,0,t);});
    focus('turn-'+w+'-'+(k+dir));
  }
  return html`<div class="wf-edit">
    <div class="wf-row">
      <button onClick=${()=>{change((t,ts)=>{ts.splice(k+1,0,{do:[],cards:'auto'});});focus('turn-'+w+'-'+(k+1));}}>＋ 后续回合</button>
      <button onClick=${()=>{change((t,ts,ws)=>{ws.splice(w+1,0,{turns:[{do:[]}]});});focus('turn-'+(w+1)+'-0');}}>＋ 下一波</button>
    </div>
    <div class="wf-row">
      <button disabled=${k===0} onClick=${()=>move(-1)}>提前</button>
      <button disabled=${k+1===turns.length} onClick=${()=>move(1)}>延后</button>
      <button disabled=${turns.length===1} onClick=${()=>{change((t,ts)=>{ts.splice(k,1);});focus('turn-'+w+'-0');}}>删除回合</button>
      <button disabled=${waves.length===1} onClick=${()=>{change((t,ts,ws)=>{ws.splice(w,1);});focus('turn-0-0');}}>删波</button>
    </div>
    <h4>按手牌分支</h4>
    <div class="wf-row wf-wrap"><button aria-pressed=${b===0} onClick=${()=>switchTo(0)}>默认</button>
      ${(base.branches??[]).map((x,i)=>html`<button aria-pressed=${b===i+1} onClick=${()=>switchTo(i+1)}>分支 ${i+1}</button>`)}
      <button disabled=${(base.branches?.length||0)>=Object.keys(hands).length} onClick=${addBranch}>＋ 分支</button>
    </div>
    ${b>0&&html`<div class="wf-row">${select('手牌条件',handCondition(turn),hands,v=>modify(t=>{t.if={cards:v};}))}<button onClick=${cutBranch}>移除分支</button></div>`}
    ${base.branches?.length>0&&html`<small>按编号使用首个满足的分支。未命中时${base.otherwise==='wait'?'普攻等待':'执行默认回合'}。</small>`}
    <h4>操作顺序</h4>
    ${steps.map((s,i)=>html`<${Step} step=${s} i=${i} n=${steps.length} names=${lineup(w,k,i)}
      apply=${next=>modify(t=>{t.do[i]=next;})} remove=${()=>modify(t=>{t.do.splice(i,1);})}
      move=${dir=>modify(t=>{[t.do[i],t.do[i+dir]]=[t.do[i+dir],t.do[i]];})} />`)}
    <div class="wf-row">${select('新增操作类型',step,labels,setStep)}
      <button onClick=${()=>modify(t=>{(t.do??=[]).push(structuredClone(baseSteps[step]));})}>＋ 加入操作</button></div>
    <h4>宝具与普攻</h4>
    <div class="wf-row">${[0,1,2].map(i=>select('出卡 '+(i+1),chain[i]??'card',
      {card:'普攻',1:'宝具 1',2:'宝具 2',3:'宝具 3'},v=>attack(i,v)))}</div>
    ${select('补卡规则',turn.cards??'np-first',rules,v=>modify(t=>{t.cards=v;}))}
    <small>号位按换人后的站位计算。若仍未清场，重复本波最后一回合。冷却技能会跳过。</small>
  </div>`;
}
