import {useEffect,useRef,useState} from 'preact/hooks';
import {html} from '../core/html.js';
import {inspectMayall} from '../core/smart/mechanics.js';
import {battleAdvice,rememberBattleAdvice} from '../core/battle-advice.js';
import {sortie,SORTIE_DEFAULT,queue} from '../core/sortie.js';
import {call} from '../core/api.js';
import {store,toast,errText} from '../core/app.js';
import {chosenTeam} from '../core/current.js';
import {teamState,teamFileOf,showTeam,openTeam,createTeam} from '../core/teamfile.js';
import {TeamSaveState} from '../components/teamstate.js';
import {FlowCanvas} from '../components/flowcanvas.js';
import {TurnEditor} from '../components/flowturn.js';
import {choices,scenarios,postGraph,postPath,battleGraph,traceBattle,decks,lockedTeam} from '../core/workflow.js';
import {careLocked,grailSummary,reserveRule,returnWarning,saveCare,useSummary} from './era.js';
import {exemptions,exemptText,lanternRules,scopeText,useCareRoster} from '../components/care-bonds.js';

function options(list){
  return Object.entries(list).map(([k,v])=>html`<option value=${k}>${Array.isArray(v)?v[0]:v}</option>`);
}
const active=()=>store.state.value?.devices?.some(d=>['preparing','running','stopping'].includes(d.task?.status));
const empty={path:[],lines:[]};
function Trace({result}){
  return html`<div class="wf-result" aria-live="polite">
    ${result.error&&html`<p class="wf-warn">${result.error}</p>`}
    ${result.lines?.map((line,i)=>html`<div><i>${i+1}</i>${line}</div>`)}
  </div>`;
}
function Battle({team,mode}){
  const data=team.data,locked=lockedTeam(data), graph=battleGraph(data);
  const [pick,focus]=useState('turn-0-0'), [deck,setDeck]=useState('mixed'), [sim,scene]=useState('normal');
  const [receipt,report]=useState(null),[busy,setBusy]=useState(false),[copy,setCopy]=useState('');
  const [review,setReview]=useState(null);
  const request=useRef(0), node=graph.nodes.find(n=>n.id===pick)??graph.nodes[0];
  const result=receipt?.doc===data&&receipt.sim===sim&&receipt.deck===deck?receipt.result:empty;
  const seal=inspectMayall(data);
  const simulationFailed=data.eraSimulationFailed===true;
  const account=store.state.value.accounts?.activeId;
  const manual=battleAdvice(team.file,data,account);
  const advice=[...new Set([...(data.eraSortieWarnings ?? []),...manual])];
  const tryTeam=()=>{
    if (active() || teamState.peek().data!==data) return;
    if (queue.peek().length) return toast('出击页有待运行的队列，请先确认队列。');
    sortie.value={...SORTIE_DEFAULT,apples:[]};
    location.hash='#/run';
  };
  async function check(save=false){
    const id=++request.current;
    setBusy(true);
    try{
      const res=await call('era.plan.check',{data,allowWarnings:true});
      if(!res?.valid||id!==request.current||teamState.peek().data!==data)return;
      if(save){
        if(!copy.trim()||active()||locked)return;
        const approved=structuredClone(data);
        if(!simulationFailed && review===data && data.eraReviewRequired===true){
          delete approved.eraReviewRequired;
          // Reviewed assumptions belong to the previous draft. Live quest
          // conditions will still be rechecked when starting this copy.
          delete approved.eraSortieWarnings;
        }
        const file=await createTeam(approved,copy,{fromOpen:true});
        if (manual.length && store.state.peek().accounts?.activeId===account && teamState.peek().file===file)
          rememberBattleAdvice(file,teamState.peek().data,account,manual);
        toast('已另存为 '+file);setCopy('');
      }else report({doc:data,sim,deck,result:traceBattle(data,{deck,extra:sim==='extra',defeat:sim==='defeat'})});
    }catch(e){report({doc:data,sim,deck,result:{...empty,error:errText(e)}});}
    finally{setBusy(false);}
  }
  if(!node)return html`<div class="en-card">当前队伍没有作战计划，请先到 <a href="#/teams">战斗页</a> 设置第一波。</div>`;
  return html`<div class="wf-body">
    <${FlowCanvas} graph=${graph} selected=${node.id} onSelect=${focus} path=${result.path}/>
    <aside class="wf-aside">
      ${seal.applies&&html`<div class="wf-section">
        <b>术柱 · 首个技能</b>
        ${seal.first&&html`<p>${seal.first.place} 号位 ${seal.first.name} 先使用技能，其他从者含替补宝具封印至第 ${seal.through} 回合结束。</p>`}
        ${[...seal.errors,...seal.warnings].map((m)=>html`<p class="wf-warn" role="alert">${m}</p>`)}
        ${!seal.ok && html`<a href="#/smart">按个人决断档位重新组队</a>`}
      </div>`}
      ${!locked&&html`<div class=${'wf-section wf-save'+(data.eraReviewRequired||simulationFailed?' is-review':'')}>
        <div class="wf-row"><b>保存队伍 · ${data.eraReviewRequired&&!simulationFailed?'复核后另存':'另存副本'}</b>
          ${data.eraReviewRequired&&!simulationFailed&&html`<span class="k-pill warn">待复核</span>`}
          ${simulationFailed&&html`<span class="k-pill bad">模拟未通过</span>`}</div>
        ${simulationFailed&&html`<p class="wf-warn" role="alert">模拟伤害不足或流程未通过，实战可能无法清场。可以调整流程，也可以确认风险后试打。</p>`}
        ${advice.map(m=>html`<p class="wf-warn">${m}</p>`)}
        ${data.eraReviewRequired&&!simulationFailed&&html`<label class="wf-check wf-warn"><input type="checkbox" checked=${review===data}
          onChange=${e=>setReview(e.currentTarget.checked?data:null)}/> 我已复核持有、礼装、充能、通关与生存条件。未勾选时保留风险提示。</label>`}
        <div class="wf-row"><input aria-label="新队伍名" placeholder="输入新队伍名" value=${copy} onInput=${e=>setCopy(e.currentTarget.value)}/>
        <button disabled=${busy||!copy.trim()||active()||['saving','conflict'].includes(team.status)} onClick=${()=>check(true)}>${!simulationFailed&&data.eraReviewRequired&&review===data?'复核并另存':'另存'}</button></div>
        <div class="wf-row"><button class="wf-primary" disabled=${busy||active()||['saving','conflict'].includes(team.status)} onClick=${tryTeam}>准备试打</button><small>1 场，不补体力。出击前可再调整。</small></div>
        <small class="wf-auto-note">自动流程：当前节点、技能、目标与宝具顺序取自这支队伍的模拟打法。更换队伍会自动切换；重新模拟后流程随新方案更新，不再套用上一支队伍的固定操作。</small>
      </div>`}
      <div class="wf-section wf-sim">
        <div class="wf-row"><b>路线试跑</b><button class="wf-primary" disabled=${busy} onClick=${()=>check()}>试跑战斗</button></div>
        <div class="wf-row"><select aria-label="战斗情境" value=${sim} onChange=${e=>scene(e.currentTarget.value)}>
          <option value="normal">每波首回合清场</option>${!locked&&html`<option value="extra">未清场并追击</option>`}<option value="defeat">战败</option></select>
          <select aria-label="模拟发牌" value=${deck} onChange=${e=>setDeck(e.currentTarget.value)}>${options(decks)}</select></div>
        <small>校验原生队伍文件，按假设的发牌和清场情境走图。伤害、充能与冷却需另行模拟。</small>
        <${Trace} result=${result}/>
      </div>
      <div class="wf-section"><div class="wf-row"><b>${node.title}</b><small>${node.tag}</small></div>
        ${locked&&html`<p class="wf-warn">专用队伍已锁定，首回合未击杀将停止。禁止修改专队技能与助战。</p>`}
        ${node.kind==='turn'?html`<fieldset class="wf-form" disabled=${locked||busy||active()||team.status==='saving'}>
          <${TurnEditor} key=${node.id} node=${node} data=${data} focus=${focus}/></fieldset>`:
          html`<p>${node.body}</p>${node.id==='end'?html`<button onClick=${()=>mode('post')}>查看战后处理 →</button>`:
          html`<button onClick=${()=>focus('turn-'+(node.w??0)+'-0')}>查看回合</button>`}`}
      </div>
    </aside>
  </div>`;
}

const initial={nine:'replace',at15:'allow',cap:'pause',box:'pause'};
const descriptions={
  at15:'保留位置优先，其他位置的原生五星按本项处理。此规则用于刷本，智能组队不按羁绊筛选从者。',
  nine:'五星以下按原生星级判断。开启自动梦火时，名单内的低星从者在达到指定目标前可继续上场。',
  cap:'10 至 14 绊达到当前上限时，按自动养成中保存的范围和目标使用梦火。星级不明或材料不足时停下。',
  box:'仅在游戏显示从者满仓时触发。同名、同职阶、同星级只喂等级最高的一位，同级优先高宝。'
};
function policy(summary){
  const {nine,at15,cap,box}=summary.post||initial;
  return {post:{nine,at15,cap,box},grails:Boolean(summary.switches?.grails)};
}
// Keep the editor and undo history alive across the two tabs, never across accounts.
// Only the visible tab mounts a canvas. No draft or approval is written to storage.
function After({summary:source,visible}){
  const [checked,update]=useState(null);
  const summary=checked?.source===source?checked.fresh:source;
  const saved=policy(summary),baseline=JSON.stringify(saved);
  const [edits,set]=useState([]),[pick,focus]=useState('nine'),[event,scenario]=useState('nine');
  const [result,report]=useState(null),[working,setWorking]=useState(false);
  const last=edits.at(-1), doc=last?.doc??saved;
  const stale=last&&(last.base!==baseline||last.revision!==summary.careRevision);
  const dirty=!!last&&JSON.stringify(doc)!==last.base;
  const locked=careLocked(summary)||working||!summary.careRevision;
  const returns=summary.grailRules?.returnLowStars===true;
  const rules=lanternRules(summary), keep=exemptions(summary);
  const [servant,pickServant]=useState(0),[level,setLevel]=useState(10),[place,setPlace]=useState(1);
  const custom=event==='custom';
  const {rows,error,reload}=useCareRoster(custom&&visible?summary.careAccount:null);
  const unit=rows?.find(r=>r.id===servant)??rows?.[0];
  const identity=JSON.stringify([event,doc,summary.grailRules,rules,keep,custom&&[unit?.id,level,place]]);
  const output=result?.identity===identity?result.output:empty;
  const mounted=useRef(true);
  useEffect(()=>()=>{mounted.current=false;},[]);
  useEffect(()=>{
    if(!dirty)return;
    const warn=e=>{e.preventDefault();e.returnValue='';};
    addEventListener('beforeunload',warn);
    return ()=>removeEventListener('beforeunload',warn);
  },[dirty]);
  // The dashboard polls periodically. Recheck sooner on returning to a draft and
  // before writing so a recently changed policy cannot be overwritten unnoticed.
  async function current(){
    const fresh=await call('era.status',{}, {timeout:6000});
    if(!mounted.current||source.careAccount!==store.state.peek()?.accounts?.activeId)return false;
    if(!fresh?.careReady||fresh.careAccount!==source.careAccount)throw Error('账号状态已变化，请重新核对。');
    update({source,fresh});
    return fresh.careRevision===last.revision&&JSON.stringify(policy(fresh))===last.base;
  }
  function failed(e){report({identity,output:{...empty,error:errText(e)}});}
  useEffect(()=>{
    if(!visible||!last||working||!source.careAccount)return;
    setWorking(true);
    current().catch(failed).finally(()=>setWorking(false));
  },[visible]);
  if(!visible)return null;
  const selected=doc.post.cap==='lantern'&&rules?.mode==='selected'&&Object.keys(rules.targets).length>0;
  const graph=postGraph(doc.post,doc.grails,returns,output.outcome,selected);
  const node=graph.nodes.find(n=>n.id===pick)??graph.nodes[0],rule=node.rule;
  function change(value){
    const next={...doc,...value};
    set(old=>[...old.slice(-39),{base:last?.base??baseline,revision:last?.revision??summary.careRevision,doc:next}]);
  }
  function choose(key){scenario(key);focus(choices[key]?key:'start');}
  async function preview(){
    setWorking(true);
    try{
      const test=custom?{event:'bond',servantId:unit.id,rarity:unit.rarity,place,level,capped:level>=10}:scenarios[event][1];
      const account=test.event==='bond'&&summary.careReady?{expectedAccount:summary.careAccount}:{};
      const r=await call('era.care.preview',{post:doc.post,...test,...account});
      const route=!custom?event:level===15&&(unit.rarity===5||keep?.includes(place))?'at15':
        r.action==='continue'?'normal':unit.rarity<5&&r.action!=='lantern'?'nine':'cap';
      const outcome=choices[route]&&doc.post[route]!==r.action?{route,action:r.action}:null;
      report({identity,output:{path:postPath(route),outcome,lines:[
        ...(custom?[unit.name+' · 第 '+place+' 号位 · '+level+' 绊']:[]),
        ...(r.action==='feed'&&returns?[returnWarning]:[]),r.reason,
        ...(r.action==='feed'&&doc.grails?['全员达到当前上限且仍有种火时，给原生五星投杯。'+grailSummary(summary,true)]:[])]}});
    }catch(e){failed(e);}
    finally{setWorking(false);}
  }
  async function apply(){
    if(locked||!dirty||stale)return;
    setWorking(true);
    try{
      if(!await current())return;
      if(await saveCare(summary,{...doc,expectedRevision:last.revision},'战后规则已保存，下次出击生效')){
        set([]);report(null);
      }
    }catch(e){
      if(e?.status===409&&await current().catch(()=>null)===false){report(null);return;}
      failed(e);
    }
    finally{setWorking(false);}
  }
  return html`<div class="wf-body">
    <${FlowCanvas} graph=${graph} selected=${node.id} onSelect=${n=>{focus(n);const key=graph.nodes.find(x=>x.id===n)?.rule;if(key)scenario(key);}} path=${output.path}/>
    <aside class="wf-aside">
      <div class="wf-section"><b>模拟结算</b>
        <div class="wf-row"><select aria-label="战后情境" value=${event} onChange=${e=>choose(e.currentTarget.value)}>
          ${options(scenarios)}<option value="custom">指定从者与位置</option></select>
        <button class="wf-primary" disabled=${working||(custom&&!unit)} onClick=${preview}>试跑战后</button></div>
        ${custom&&html`<div class="wf-bond-trial">
          ${unit?html`<select aria-label="模拟从者" value=${unit.id} onChange=${e=>pickServant(Number(e.currentTarget.value))}>
            ${rows.map(r=>html`<option value=${r.id}>${r.name} · ${r.rarity}★ ${r.job}</option>`)}
          </select>
          <div class="wf-row">
            <select aria-label="模拟位置" value=${place} onChange=${e=>setPlace(Number(e.currentTarget.value))}>
              ${[1,2,3,4,5,6].map(n=>html`<option value=${n}>第 ${n} 号位</option>`)}</select>
            <select aria-label="模拟羁绊" value=${level} onChange=${e=>setLevel(Number(e.currentTarget.value))}>
              ${[9,10,11,12,13,14,15].map(n=>html`<option value=${n}>${n} 绊${n>9?'已满':''}</option>`)}</select>
          </div>`:error?html`<p>${error}<button onClick=${reload}>重试</button></p>`:
            html`<small>${rows?'请先导入持有从者。':'正在读取从者…'}</small>`}
        </div>`}
        <small>调用实际规则判断，不连接设备或消耗材料。</small>
        <${Trace} result=${output}/></div>
      <div class="wf-section"><b>${node.title}</b><p>${rule?descriptions[rule]:node.body}</p>
        ${rule&&html`<div class="wf-picks">${Object.entries(choices[rule]).map(([id,name])=>html`<button aria-pressed=${doc.post[rule]===id}
            disabled=${working||!!stale} onClick=${()=>change({post:{...doc.post,[rule]:id}})}>${name}</button>`)}</div>`}
        ${(rule==='at15'||rule==='cap'||rule==='nine'||custom)&&html`<p>
          ${doc.post.cap==='lantern'?scopeText(rules)+'。':'自动梦火已关闭。'}
          ${exemptText(keep)||'未额外保留 15 绊位置'}。<a href="#/care">设置名单与位置 →</a></p>`}
        ${rule==='box'&&doc.post.box==='feed'&&html`<label class="wf-check"><input type="checkbox" disabled=${working||!!stale} checked=${doc.grails}
          onChange=${e=>change({grails:e.currentTarget.checked})}/> 全员满级后给原生五星投杯，继续喂火。圣杯上限按自动养成规则执行。</label>`}
        ${rule==='box'&&doc.post.box==='feed'&&doc.grails&&html`<small>${grailSummary(summary,true)}</small>`}
        ${rule&&doc.post[rule]==='suggest'&&html`<p>暂停后在自动养成里显示原队伍和待换位置。<a href="#/smart">查看智能组队 →</a></p>`}
        ${rule==='nine'&&doc.post.nine==='replace'&&html`
          <p>单队或轮换都须在本次出击时授权修改编队。${reserveRule}保留原礼装，按 COST 筛选，优先选择未到 9 绊的原生 1～4 星中羁绊最高者。同绊先看等级，再看宝具等级。</p>
          <p class="wf-warn">先核对 COST、识别模板、同名从者和羁绊上限。未授权、位置需要参战或找不到合适替补时暂停。</p>`}
      </div>
      <div class="wf-section">
        <b>应用到当前国服账号${dirty?' · 未保存':''}</b>
        <small>${doc.post.box==='native'?'满仓将沿用偏好设置，可能触发变还。':doc.post.box==='feed'?'满仓自动消耗种火和 QP。'+(doc.grails?'允许使用圣杯。':'圣杯关闭。'):'满仓暂停，不使用种火和圣杯。'}
        ${doc.post.cap==='lantern'?scopeText(rules)+'。':'梦火关闭。'}
        ${doc.post.nine==='replace'&&'九绊自动换人需在本次轮换另行允许修改编队。'}</small>
        ${doc.post.box==='feed'&&returns&&html`<p class="wf-warn">${returnWarning}</p>`}
        ${stale&&html`<p class="wf-warn">设置已在其他页面更改，请重置后再编辑。</p>`}
        ${locked&&!working&&html`<p>${active()?'任务进行中，仅可试跑。':'需要有效的国服账号才能保存。'}</p>`}
        <div class="wf-row"><button disabled=${!last||working} onClick=${()=>set(edits.slice(0,-1))}>撤销</button>
          <button disabled=${!last||working} onClick=${()=>set([])}>重置</button>
          <button class="wf-primary" disabled=${locked||!dirty||!!stale} onClick=${apply}>保存规则</button>
        </div>
        <a href="#/care">核对今日额度与消耗 →</a>
      </div>
    </aside>
  </div>`;
}

export function WorkflowPage(){
  const [view,mode]=useState('battle'),summary=useSummary();
  const teams=(store.state.value?.teams||[]).filter(t=>!t.error),team=teamState.value;
  const file=teamFileOf(teams,chosenTeam.value)??teams[0]?.file;
  useEffect(()=>{if(view==='battle'&&file)showTeam(file);},[file,view]);
  return html`<section class="en-page wf-page">
    <div class="wf-bar wf-row">
      <div class="wf-tabs">${[['battle','战斗流程'],['post','战后处理']].map(([key,label])=>html`<button aria-pressed=${view===key} onClick=${()=>mode(key)}>${label}</button>`)}</div>
      ${view==='battle'?html`<select aria-label="流程队伍" value=${team.file??file} onChange=${e=>openTeam(e.currentTarget.value)}>
        ${teams.map(t=>html`<option value=${t.file}>${t.name}</option>`)}</select>
        <${TeamSaveState} disabled=${active()||lockedTeam(team.data)} />
        <a href="#/run">出击 →</a>`:html`<span>按账号保存 · 下次出击生效</span><a href="#/care">自动养成 →</a>`}
    </div>
    ${view==='battle'&&(team.data?html`<${Battle} key=${team.file} team=${team} mode=${mode}/>`:
      html`<div class="en-card">${teams.length?'正在读取队伍，请核对文件状态。':'尚无可用队伍。'} <a href="#/smart">前往智能组队 →</a></div>`)}
    ${summary?html`<${After} key=${JSON.stringify([store.state.value?.accounts?.activeId,summary.careAccount])}
      summary=${summary} visible=${view==='post'}/>`:view==='post'&&html`<div class="en-card">正在核对账号…</div>`}
  </section>`;
}
