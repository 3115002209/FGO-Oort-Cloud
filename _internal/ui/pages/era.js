// Oort Cloud application views. Team, server and device state come from the engine's existing signals.
import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '../vendor/signals-core.js';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { store, run, toast, link, t } from '../core/app.js';
import { chosenTeam, chooseTeam, currentDevice, chooseDevice, deviceState } from '../core/current.js';
import { connectedAgents } from '../core/agents.js';
import { table, servantOf, artUrl } from '../core/resources.js';
import { Icon } from '../components/icons.js';
import { Recovery } from '../components/recovery.js';
import { LanternSettings, KeepAt15, lanternRules, exemptions, scopeText, exemptText } from '../components/care-bonds.js';
import { inventoryPaused, latestInventoryReport } from '../core/inventory-report.js';
import { sortie } from '../core/sortie.js';
import { choices as postChoices } from '../core/workflow.js';

const groups=[
  ['作战', [['home','gauge','作战总览'],['run','flag'],['flow','flow','流程编排'],['smart','smart','智能组队'],['teams','swords']]],
  ['迦勒底', [['care','spark','自动养成'],['shop','shop'],['bond','heart'],['profile','master'],['records','list','出击记录']]],
  ['工具', [['devices','phone','设备管理'],['library','library'],['agent','crest']]]
];
const foot=[['settings','sliders'],['update','star']];
const nameOf=([id,,label])=>label || t('nav.'+id);
const ICON=(name,size=18)=>html`<${Icon} name=${name} size=${size} />`;
const data=signal(null), saving=signal(false);
let nextRead=0, pending=null, lastKey=null, lastRead=0, lastAccount=null;
function historyKey(state){
  const id=state?.accounts?.activeId, row=state?.accounts?.accounts?.find(a=>a.id===id);
  return JSON.stringify([id,row?.server,row?.userId,row?.createdAt]);
}
function statusKey(){
  const state=store.state.value, device=currentDevice.value, task=device?.task;
  return JSON.stringify([historyKey(state),state?.roster?.meta?.importedAt,device?.id,
    task?.started,task?.finished,task?.runs,task?.status]);
}
async function refresh(force=false){
  const key=statusKey(), accountId=historyKey(store.state.value);
  if(!force && pending?.seq===nextRead && pending.key===key) return pending.promise;
  if(!force && key===lastKey && Date.now()-lastRead<1500) return;
  const seq=++nextRead;
  const promise=call('era.status',{}, {timeout:6000}).then(answer=>{
    if(seq!==nextRead || key!==statusKey())return;
    if((answer?.careReady||answer?.careAccount) &&
      (!answer?.careAccount || answer.careAccount!==store.state.peek()?.accounts?.activeId)){
      lastKey=lastAccount=null;
      data.value=null;
      return;
    }
    lastRead=Date.now();
    lastKey=key;
    lastAccount=accountId;
    data.value=answer;
  }).finally(()=>{if(pending?.seq===seq)pending=null;});
  pending={key,seq,promise};
  return promise;
}
export function useSummary(){
  const key=statusKey();
  useEffect(()=>{
    run(refresh());
    const id=setInterval(()=>{ if(!document.hidden&&!saving.peek()) refresh().catch(()=>{}); },9000);
    return ()=>clearInterval(id);
  }, [key]);
  const value=data.value;
  return lastAccount===historyKey(store.state.value) ? value : null;
}
function running(d){return ['preparing','running','stopping'].includes(d?.task?.status)}
const active=()=>store.state.value?.devices?.some(running);
const careDefs=[
 ['lanterns','梦火','自动使用梦火','羁绊达到当前上限后，按已保存的范围和目标使用梦火。身份、材料或额度无法确认时暂停。','heart'],
 ['embers','种火','满仓自动喂种火','满仓时，同名、同星级、同职阶的从者只喂等级最高的一位。同级优先宝具等级高的。目标满级或无法辨认时跳过整组。','spark'],
 ['grails','圣杯','五星自动圣杯转临','全员达到当前上限且仍有种火时，按优先顺序给原生五星投杯，再继续喂种火。','crest']
];
const priorities={np:'宝具',level:'等级',bond:'羁绊'};
const orders=['np,level,bond','np,bond,level','level,np,bond','level,bond,np','bond,np,level','bond,level,np'];
const priorityText=(order,separator)=>order.map(k=>priorities[k]).join(separator);
const capText=level=>level===90?'不投杯':'最高 '+level+' 级';
const capValid=(n,max)=>Number.isInteger(n)&&n>=90&&n<=max&&n%2===0;
function grailRules(summary){
  const r=summary?.grailRules;
  return summary?.careReady && capValid(r?.np5Cap,120) && capValid(r.otherCap,Math.min(r.np5Cap,100))
    && typeof r.returnLowStars==='boolean' && Array.isArray(r.priority) && r.priority.length===3
    && r.priority.every(k=>typeof k==='string'&&Object.hasOwn(priorities,k)) && orders.includes(r.priority.join(',')) ? r : null;
}
export function grailSummary(summary,full=false){
  const r=grailRules(summary);
  if(!r)return '圣杯规则待核对';
  const caps='五宝'+capText(r.np5Cap)+'，未满五宝'+capText(r.otherCap);
  return full?'按'+priorityText(r.priority,'、')+'从高到低比较。'+caps+'。':caps;
}
export const returnWarning='满仓后先变还未锁定的 1～3 星从者，再喂种火。变还无法撤销，请提前锁定要保留的从者。';
export function careLocked(summary){
  return saving.value||active()||!summary?.careReady||!summary.careAccount||summary.careAccount!==store.state.value?.accounts?.activeId;
}
export async function saveCare(summary,changes,message){
  if(careLocked(summary)) return false;
  const expectedAccount=summary.careAccount, scope=historyKey(store.state.peek());
  saving.value=true; ++nextRead;
  try{
    const answer=await call('era.care',{...changes,expectedAccount},{timeout:6000});
    if(expectedAccount!==store.state.peek()?.accounts?.activeId||answer.careAccount!==expectedAccount||scope!==historyKey(store.state.peek())){
      await refresh(true);return false;
    }
    const previous=lastAccount===scope?data.peek():null;
    ++nextRead;lastAccount=scope;data.value={...previous,...answer};
    toast(message);return true;
  }finally{saving.value=false;}
}
function change(k,v){
  run(saveCare(data.peek(),{[k]:v},careDefs.find(x=>x[0]===k)[2]+(v?'已开启':'已关闭')));
}
function NavLink({item,page}){
  const [id,ic]=item;
  const label=nameOf(item);
  const on=id==='agent'&&connectedAgents(store.state.value,t).length;
  return html`<a class=${'en-link'+(page===id?' on':'')} aria-current=${page===id?'page':null} href=${'#/'+id} title=${label}>
    ${ICON(ic,18)}<span>${label}</span>${on?html`<i class="en-dot live"></i>`:null}
  </a>`
}
export function NavRail({page,drag}){
  return html`<nav class="en-rail" aria-label="主导航">
    <div class="en-brand" onMouseDown=${drag} title="FGO: Oort Cloud"><img src="/ui/favicon.png" alt=""/><div><b>FGO</b><span>OORT CLOUD</span></div></div>
    <div class="en-scroll">${groups.map(([label,items])=>html`<div class="en-group"><small>${label}</small>
    ${items.map(item=>html`<${NavLink} key=${item[0]} item=${item} page=${page} />`)}</div>`)}</div>
    <div class="en-bottom">${foot.map(item=>html`<${NavLink} key=${item[0]} item=${item} page=${page} />`)}
    </div></nav>`
}
export function EraTop({page}){
  const state=store.state.value;
  const d=currentDevice.value;
  const all=state?.devices??[];
  const mode=state?.settings?.theme??'system';
  const route=[...groups.flatMap(g=>g[1]),...foot].find(x=>x[0]===page);
  const name=route?nameOf(route):'';
  const group=groups.find(g=>g[1].some(([id])=>id===page))?.[0]??'系统';
  return html`<div class="en-top">
    <div class="en-bread"><span>${group}</span>${ICON('next',13)}<b>${name}</b></div>
    <div class="en-spacer"></div>
    ${link.value==='reconnecting'?html`<small>正在重连</small>`:null}
    ${d?.ap?.max ?html`<a href="#/run" class="en-ap"><b>AP</b><span>${d.ap.ap} / ${d.ap.max}</span>
      <i aria-hidden="true" style=${{'--ap':Math.min(100,Math.max(0,d.ap.ap/d.ap.max)*100)+'%'}}></i></a>`:null}
    ${all.length>1?html`<select class="en-pick" aria-label="切换设备" value=${d?.id} onChange=${e=>chooseDevice(e.currentTarget.value)}>${all.map(dev=>html`<option value=${dev.id}>${dev.name}</option>`)}</select>`:null}
    <a href="#/devices" class="en-state"><i class=${'en-dot '+(d?.status==='connected'?'live':'')}></i>
      <span>${d?((all.length<2?d.name+' · ':'')+t(deviceState(d).key)):'连接设备'}</span></a>
    <div class="en-mode" role="group" aria-label="外观">${[['light','sun'],['dark','moon'],['system','system']].map(([key,icon])=>html`
      <button type="button" aria-label=${t('settings.theme.'+key)} title=${t('settings.theme.'+key)} aria-pressed=${mode===key}
        onClick=${()=>run(call('settings.update',{theme:key}))}>${ICON(icon,15)}</button>`)}</div>
  </div>`
}
function Header({icon,title,href,action}){
  return html`<div class="en-head">${ICON(icon,18)}<h2>${title}</h2><div class="en-spacer"></div>
    ${href&&html`<a href=${href}>${action} ${ICON('next',13)}</a>`}</div>`
}
export const reserveRule = '自动换人仅限固定 1T 或 2T 单波队伍。2T 每回合都须明确设置从者技能和宝具。第 5、6 号位全程不得参与战斗指令。';

// Show only the persisted policy. A dashboard setting does not grant
// permission to change any party for the current sortie.
export function bondPolicy(summary){
  const accounts=store.state.value?.accounts, id=accounts?.activeId;
  const server=accounts?.accounts?.find(a=>a.id===id)?.server;
  const post=summary?.post;
  if(!id || summary?.careReady!==true || summary.careAccount!==id || (server&&server!=='CH') ||
    !['nine','cap','at15'].every(k=>typeof post?.[k]==='string'&&Object.hasOwn(postChoices[k],post[k]))){
    const waiting=summary?'规则待核对':'正在读取规则';
    return {ready:false,nine:waiting,cap:waiting,at15:waiting,short:waiting,capShort:'国服羁绊'};
  }
  const replace=post.nine==='replace';
  const hint=replace?'本次出击须勾选“允许自动编成”。'+reserveRule+'未授权或无法安全换人时暂停。':
    post.nine==='suggest'?'暂停后在自动养成页提示待换位置。':'达到 9 绊后暂停，由你决定如何换人。';
  const replace15=post.at15==='replace';
  const nineReplace=post.nine==='replace';
  const rules=lanternRules(summary), keep=exemptions(summary)??[];
  const listed=post.cap==='lantern'&&rules?.mode==='selected';
  const scope=post.cap==='lantern'?scopeText(rules):'自动梦火已关闭';
  const exceptions=(listed&&Object.keys(rules.targets).length?'指定梦火的低星达标前保留上场。':'')+
    (keep.length?exemptText(keep)+'。':'');
  return {ready:true,replace,replace15,nineReplace,hint,nine:postChoices.nine[post.nine],cap:postChoices.cap[post.cap],
    keep,scope,exceptions,rules,auto:post.cap==='lantern',allow15:post.at15==='allow',
    at15:postChoices.at15[post.at15],
    short:replace?'9 绊换人需授权':post.nine==='suggest'?'9 绊暂停并提示':'低星 9 绊暂停',
    capShort:listed?'梦火名单 '+Object.keys(rules.targets).length+' 人':post.cap==='lantern'?'五星自动梦火':post.cap==='suggest'?'五星满绊提示换人':'五星满绊暂停'};
}
function BondNote({summary}){
  const policy=bondPolicy(summary);
  return html`<div class="en-note en-post-note">${ICON('heart',15)}
    <div><b>${policy.ready?'五星以下达 9 绊 · ':''}${policy.nine}</b>
      ${policy.replace&&html`<div>${policy.hint}</div>`}
      ${policy.exceptions&&html`<div>${policy.exceptions}</div>`}
      ${active()&&html`<div>任务进行中，停止后可调整。</div>`}</div></div>`;
}
function Switches({summary,full=false}){
  const flags=summary?.switches;
  const [editingLanterns,setEditing]=useState(false);
  const returns=grailRules(summary)?.returnLowStars===true;
  return html`<div class=${'en-rules'+(full?' full':'')}>${careDefs.map(([k,short,label,detail,ic])=>{
    const checked=!!flags?.[k];
    const needsSave=k==='lanterns'&&!checked&&editingLanterns;
    const locked=k==='grails'&&!flags?.embers;
    const info=needsSave?'梦火设置有修改，请先保存或放弃修改，再开启自动使用。':
      locked?'满仓自动喂种火已关闭，圣杯转临暂停。':detail+(k==='grails'?grailSummary(summary,true):'');
    return html`<div class="en-rule" key=${k}>
      <div class=${'en-symbol '+k}>${ICON(ic,18)}</div>
      <div class="en-ruletxt"><b>${label}</b>
      <small>${full?info:(locked?'随种火功能暂停':k==='lanterns'?scopeText(lanternRules(summary)):k==='embers'?'优先强化未满级从者':grailSummary(summary))}</small>
      ${returns&&k==='embers'&&html`<small class="en-return-warning">${checked?'满仓先自动变还未锁定的 1～3 星从者。':'开启喂种火将恢复低星自动变还。'}变还无法撤销。</small>`}</div>
      <button class="en-switch" type="button" role="switch" aria-checked=${checked} title=${info} aria-label=${label}
        disabled=${careLocked(summary)||!flags||needsSave||(locked&&!checked)} onClick=${()=>change(k,!checked)}><i></i></button>
    </div>${k==='lanterns'&&full&&html`<${LanternSettings} key=${summary?.careAccount}
      summary=${summary} locked=${careLocked(summary)} save=${saveCare} onDraft=${setEditing}/>`}`
  })}</div>`
}
const simpleNames={'斯卡哈·斯卡蒂':'术斯卡蒂','斯卡哈·斯卡蒂(Ruler)':'水斯卡蒂','美杜莎(Saber)':'剑美杜莎','克里斯托弗·哥伦布':'哥伦布'};
function knownBond15(summary,accounts){
  const list=summary?.bond15, id=accounts?.activeId;
  const server=accounts?.accounts?.find(account=>account.id===id)?.server;
  if(!id || id!==list?.accountId || list.server!=='CH' || (server && server!=='CH') || !Array.isArray(list.names)) return new Set();
  return new Set(list.names.filter(name=>typeof name==='string' && name.length));
}
function Lineup({team,fullBonds,policy}){
  const state=store.state.value;
  const lib=table(team?.server,!!state?.resources?.ok);
  const roster=state?.roster?.servants?.[team?.server]??{};

  return html`<div class="en-lineup">${Array.from({length:6},(_,i)=>{
    const name=team?.servants?.[i], info=servantOf(lib,name);
    const aid=team?.supportPlace===i+1;
    const level=roster[name]?.bondLevel??-1;
    const maxed=team?.server==='CH'&&!aid&&(fullBonds.has(name)||level===15);
    const keep=maxed&&policy.keep?.includes(i+1);
    const full=maxed&&!keep&&policy.ready&&((info?.star??5)<5||!policy.allow15);
    return html`<a key=${i} href="#/run" class=${'en-unit'+(aid?' assist':full?' en-bond15':'')} title=${full?name+' 已满 15 绊，请核对队伍':name??'编辑空位'}>
      <div class="en-portrait">${info?html`<img src=${artUrl(info,team.art?.[i]??1)} alt="" />`:ICON('plus',22)}
      ${aid?html`<small>助战</small>`:html`<small>${i+1}</small>`}</div>
      <b>${simpleNames[name]??name??'空位'}</b><span>${aid?'好友支援':full?'15 绊·保护':keep?'15 绊·保留':maxed?'15 绊':level<0?'—':html`${ICON('heart',12)} ${level} 绊`}</span>
    </a>`
  })}</div>`
}
function recentName(r){return r.teamName || r.team?.replace(/\.json$/,'') || '未命名队伍'}
function List({rows,full=false}){
 if(!rows?.length)return html`<div class="en-blank">暂时没有出击记录</div>`;
 return html`<div class=${'en-list'+(full?' full':'')}>${rows.map(r=>{
   const date=r.finished||r.started||'';
   const done=r.status==='done', paused=inventoryPaused(r), stopped=paused||r.status==='stopped';
   return html`<div class="en-log">
      <span class=${'en-outcome '+(done?'ok':stopped?'stop':'')}>${done?'完成':paused?'暂停':stopped?'停止':r.status==='failed'?'异常':r.status}</span>
      <b title=${recentName(r)}>${recentName(r)}</b>
      ${full&&html`<span>${r.device}</span><span>${Object.values(r.apples||{}).reduce((a,v)=>a+v,0)} 个苹果</span>`}
      <strong>${r.runs??0} / ${r.times||'∞'}</strong>
      <time title=${date}>${date.slice(5,16).replace('T',' ')}</time>
   </div>`
 })}</div>`
}
// The astrolabe always follows settled runs. Natural AP has no fixed target.
function Astrolabe({busy,runs,total}){
  const goal=Number.isSafeInteger(total)&&total>0?total:null;
  const completed=Number.isSafeInteger(runs)&&runs>0?runs:0;
  const progress=busy&&goal?Math.min(1,completed/goal):0;
  const label=busy?'已结算':'预计出击';
  const count=busy?completed:goal??'∞';
  const small=busy && goal ? ' / '+goal : !busy&&!goal?'自然体力':'场';
  const detail=busy?('已结算 '+completed+' 场'+(goal?'，目标 '+goal+' 场':'')):goal?'预计出击 '+goal+' 场':'按自然体力出击';
  return html`<a class="oc-dial" href="#/run" aria-label=${detail} title=${detail}>
   <svg aria-hidden="true" viewBox="0 0 200 200" fill="none">
    <g stroke="currentColor" stroke-width=".85">
     <circle cx="100" cy="100" r="86"/><circle cx="100" cy="100" r="70"/>
     <circle cx="100" cy="100" r="78" stroke-width="5" stroke-dasharray="0.85 3.234" opacity=".72"/>
     <path opacity=".7" d="M100 14 174.48 143H25.52Z M100 186 25.52 57H174.48Z"/>
     ${[0,45,90,135,180,225,270,315].map(a=>html`<g transform=${'rotate('+a+' 100 100)'}>
        <path d="M95 14 100 5 105 14 100 23Z" fill="#1b2b57"/>
        <path d="M100 2V27M98 14h4" stroke-width="1.3"/></g>`)}
    </g>
    <circle cx="100" cy="100" r="63" fill="#0c1c49" fill-opacity=".9" stroke="#cfedff" stroke-opacity=".66"/>
    ${progress>0&&html`<circle cx="100" cy="100" r="67" stroke="#a7fffd" stroke-width="4" stroke-linecap="round"
       transform="rotate(-90 100 100)" stroke-dasharray=${progress*420.97+' 421'} />`}
   </svg>
   <div class="oc-dial-copy" aria-hidden="true"><span>${label}</span>
     <strong class=${String(count).length>3?'is-long':''}>${count}</strong><small>${small}</small></div>
  </a>`;
}
export function Home(){
  const summary=useSummary(), state=store.state.value, d=currentDevice.value;
  const items=state.teams.filter(t=>!t.error);
  const busy=running(d), task=d?.task, name=busy?task.team:chosenTeam.value;
  const team=items.find(x=>x.file===name)??items[0];
  const fullBonds=knownBond15(summary,state.accounts);
  const prof=team?.server??'CH', count=Object.keys(state.roster?.servants?.[prof]||{}).length;
  const total=busy?task.times:sortie.value.times;
  const stats=summary?.log??[];
  const inventory=latestInventoryReport(summary,state.accounts?.activeId,d);
  const current=stats.filter(x=>x.team===team?.file || x.teamName===team?.name);
  const q=team?.quest;
  const [ap,setAp]=useState(null);
  useEffect(()=>{let live=true;setAp(null);if(team?.file)call('teams.read',{file:team.file}).then(v=>{if(live)setAp((v.data??v)?.quest?.ap)}).catch(()=>{});return()=>{live=false}},[team?.file,team?.stamp]);
  return html`<section class="en-page en-dashboard">
    <div class="en-hero oc-mission">
     <div class="en-copy">
       <div class="en-kicker"><i></i> ${busy?'正在出击':'出击准备'} <span> / </span> ${q?.warName||'迦勒底'} ${q?.spot||''}</div>
       <h1>${q?.name||'选择任务'}</h1>
       <div class="en-meta">${(q?.ap??ap)?html`<b>${q?.ap??ap} AP</b>`:null}
          <span>${busy?(task.runs||0)+(total?' / '+total:'')+' 场':total?total+' 场':'自然体力'}</span>
          <span>${busy?(task.status==='stopping'?'正在停止':task.status==='preparing'?'准备中':'进行中'):total&&sortie.value.apples.length?sortie.value.apples.map(k=>t('apple.'+k)).join(' / '):'不补充体力'}</span></div>
       <div class="en-actions"><a class="en-primary" href="#/run">${ICON(busy?'gauge':'flag',17)} ${busy?'查看进度':'出击配置'} ${ICON('next',15)}</a>
          <a class="en-secondary" href="#/teams">${ICON('swords',16)} 战斗流程</a></div>
     </div>
     ${(busy||team)&&html`<${Astrolabe} busy=${busy} runs=${task?.runs} total=${total}/>`}
    </div>
    <div class="en-grid">
     <div class="en-stack">
      <article class="en-card en-party">
        <${Header} icon="users" title="当前队伍" href="#/run" action="编辑编队" />
        <div class="en-teambar"><select class="en-pick en-teamselect" aria-label="当前队伍" value=${team?.file} disabled=${busy||!items.length} onChange=${e=>chooseTeam(e.currentTarget.value)}>${items.map(item=>html`
          <option key=${item.file} value=${item.file}>${item.name}</option>`)}</select>
        <span>${current.length?'已结算 '+current.reduce((n,v)=>n+v.runs,0)+' 场':''}</span></div>
        <${Lineup} team=${team} fullBonds=${fullBonds} policy=${bondPolicy(summary)} />
      </article>
      <article class="en-card"><${Header} icon="list" title="最近出击" href="#/records" action="全部记录" />
        ${inventory && html`<div class="en-note" role="status">${ICON('warn',16)}
          <div><b>${inventory.title}</b><div>${inventory.progress}</div>
          <div>${inventory.capacity}${inventory.next}</div></div></div>`}
        <${List} rows=${stats.slice(0,3)} />
      </article>
     </div>
     <div class="en-stack">
       <article class="en-card">
        <${Header} icon="spark" title="自动养成" href="#/care" action="规则详情" />
        <${Switches} summary=${summary} />
        <${BondNote} summary=${summary} />
       </article>
       <article class="en-card en-account"><${Header} icon="master" title="从者资料" href="#/profile" action="管理数据" />
         <div class="en-count"><b>${count}</b> 位从者 <span>${prof==='CH'?'国服':prof}</span></div>
         <p>${count?'最近导入 '+(state.roster?.meta?.importedAt??'').toString().slice(0,16).replace('T',' '):'等待导入用户数据'}</p>
       </article>
     </div>
    </div>
  </section>`
}

const snapshots={ok:'资料可用',missing:'尚未导入用户资料',changed:'资料已发生变化，请重新核对',future:'导入时间异常',incomplete:'导入资料不完整',stale:'资料已超过 24 小时，建议重新导入'};
function Budget({summary}){
  const [draft,set]=useState({}), snap=summary.snapshot;
  const pairs=Object.entries(draft),valid=pairs.length>0&&pairs.every(([,v])=>/^\d{1,5}$/.test(v));
  const names=Object.fromEntries(careDefs.map(([k,n])=>[k,n]));
  const states={reserved:'已预留',submitted:'已提交',uncertain:'结果待核对'};
  function save(){
    if(valid)run(saveCare(summary,{limits:Object.fromEntries(pairs.map(([k,v])=>[k,Number(v)]))},'每日额度已保存').then(ok=>{if(ok)set({});}));
  }
  return html`<article class="en-card">
    <${Header} title="今日养成额度" icon="sliders" href="#/flow" action="流程编排"/>
    <p>${snapshots[snap?.reason]||'当前账号资料不可用'} ${snap?.at?.slice(0,16).replace('T',' ')}</p>
    ${careDefs.map(([k,n])=>html`<label class="wf-budget"><b>${n}</b><span>已占用 ${summary.spentToday?.[k]||0}</span>
      <input type="number" min="0" max="99999" step="1" aria-label=${n+'每日上限'} disabled=${careLocked(summary)}
        value=${draft[k]??summary.limits?.[k]??0} onInput=${e=>set({...draft,[k]:e.currentTarget.value})}/></label>`)}
    <div class="wf-row"><small>0 为不限量，按本机日期重置。结果未确认时仍占用额度。种火按提交张数占用额度，溢出退回不补回额度。</small>
      <button class="k-btn" disabled=${!valid||careLocked(summary)} onClick=${save}>保存额度</button></div>
    ${summary.recentSpend?.length>0&&html`<details class="wf-recent"><summary>最近额度占用记录</summary>${summary.recentSpend.map(s=>
        html`<div class="en-statline"><span>${s.at?.slice(0,16).replace('T',' ')}　${names[s.kind]} × ${s.count}</span><b>${states[s.state]||'待核对'}</b></div>`)}</details>`}
  </article>`;
}
function GrailSettings({summary,rules}){
  const [draft,edit]=useState(null);
  const locked=careLocked(summary)||!summary?.careRevision;
  const current=draft??rules;
  const dirty=draft&&(draft.np5Cap!==rules.np5Cap||draft.otherCap!==rules.otherCap
    ||draft.priority.join(',')!==rules.priority.join(','));
  const levels=max=>Array.from({length:(max-90)/2+1},(_,i)=>90+i*2).map(level=>
    html`<option value=${level}>${level===90?'90 级 · 不投杯':level+' 级'}</option>`);
  function save(){
    if(locked||!dirty)return;
    // The irreversible return policy has its own confirmation and write.
    const {np5Cap,otherCap,priority}=draft;
    run(saveCare(summary,{grailRules:{np5Cap,otherCap,priority},expectedRevision:summary.careRevision},
      '圣杯规则已保存').then(ok=>{if(ok)edit(null);}));
  }
  return html`<article class="en-card en-grail-settings"><${Header} title="圣杯转临规则" icon="crest"/>
    ${!rules?html`<p>当前账号的圣杯规则待核对。</p>`:html`
      <div class="en-grail-fields">
        <label>五宝上限<select class="en-pick" disabled=${locked} value=${current.np5Cap}
          onChange=${e=>{const np5Cap=Number(e.currentTarget.value);edit({...current,np5Cap,otherCap:Math.min(np5Cap,current.otherCap)});}}>
          ${levels(120)}</select></label>
        <label>未满五宝上限<select class="en-pick" disabled=${locked} value=${current.otherCap}
          onChange=${e=>edit({...current,otherCap:Number(e.currentTarget.value)})}>
          ${levels(Math.min(100,current.np5Cap))}</select></label>
        <label>转临优先顺序<select class="en-pick" disabled=${locked} value=${current.priority.join(',')}
          onChange=${e=>edit({...current,priority:e.currentTarget.value.split(',')})}>
          ${orders.map(order=>html`<option value=${order}>${priorityText(order.split(','),' → ')}</option>`)}</select></label>
      </div>
      <p>只给原生五星投杯。各项从高到低比较，相同时再看下一项。未满五宝最多 100 级，且不能超过五宝上限。</p>
      ${current.np5Cap>100&&html`<small class="en-grail-cost">100 级后每次转临还会消耗 30 枚从者币。</small>`}
      <div class="en-grail-actions">
        ${dirty&&html`<button class="k-btn" disabled=${locked} onClick=${()=>edit(null)}>放弃修改</button>`}
        <button class="k-btn primary" disabled=${locked||!dirty} onClick=${save}>保存圣杯规则</button>
      </div>`}
  </article>`;
}
function LowStarReturn({summary,rules}){
  const [confirming,confirm]=useState(false);
  const enabled=rules?.returnLowStars===true;
  const feeding=summary?.switches?.embers===true&&summary?.post?.box==='feed';
  const locked=careLocked(summary)||!rules||!summary.careRevision||(!feeding&&!enabled);
  function save(on){
    if(locked||(on&&(!feeding||!confirming)))return;
    confirm(false);
    run(saveCare(summary,{grailRules:{returnLowStars:on},expectedRevision:summary.careRevision},
      on?'已开启满仓低星自动变还':'已关闭满仓低星自动变还'));
  }
  return html`<div class="en-low-return">
    <div class="en-statline"><b>满仓低星自动变还</b>
      <button type="button" class="en-switch" role="switch" aria-label="满仓低星自动变还"
        aria-checked=${enabled} aria-describedby="en-return-detail" disabled=${locked||confirming}
        onClick=${()=>enabled?save(false):confirm(true)}><i></i></button></div>
    <div id="en-return-detail">
      <small>仅在“满仓自动喂种火”开启时生效。${enabled&&!feeding?'当前暂停。':''}</small>
      <div class="en-note en-return-warning">${ICON('warn',16)}<span>${returnWarning}</span></div>
    </div>
    ${confirming&&html`<div class="en-grail-actions">
      <button type="button" class="k-btn" onClick=${()=>confirm(false)}>取消</button>
      <button type="button" class="k-btn en-return-confirm" disabled=${locked} onClick=${()=>save(true)}>确认开启自动变还</button>
    </div>`}
  </div>`;
}
export function Care(){
  const summary=useSummary(), policy=bondPolicy(summary), rules=grailRules(summary);
  return html`<section class="en-page">
    <div class="en-hero en-small"><div class="en-copy">
      <div class="en-kicker"><i></i> CHALDEA <span>/</span> CARE</div>
      <h1>自动养成</h1>
      <p>${active()?'任务进行中，停止后可修改规则。':'国服专用 · 开关自动保存，名单、位置、圣杯规则和每日额度分别保存'}</p>
    </div></div>
    <div class="en-grid"><div class="en-stack"><article class="en-card"><${Header} title="养成规则" icon="spark" href="#/shop" action=${t('nav.shop')} />
        <${Switches} summary=${summary} full=${true} />
        <${LowStarReturn} summary=${summary} rules=${rules} key=${summary?.careAccount+':'+summary?.careRevision}/>
        <div class="en-note">${ICON('warn',16)} 开启后会实际消耗对应素材及 QP。${summary?.post?.box==='pause'?'满仓已设为暂停。':summary?.post?.box==='native'?'满仓沿用偏好设置，可能触发变还。':'身份或额度无法确认时暂停。'}</div>
    </article>
    ${summary&&html`<${Budget} summary=${summary} key=${summary.careAccount}/>`}</div>
    <div class="en-stack">
      <article class="en-card en-bond-policy"><${Header} title="羁绊保护" icon="heart" href="#/bond" action="羁绊管理" />
      <div class="en-statline"><span>五星以下 · 9 绊</span><b>${policy.nine}</b></div>
      ${policy.ready&&html`<div class="en-statline"><span>低星 9 绊自动换人</span><button class="en-switch" type="button" role="switch" aria-label="低星 9 绊自动换人" aria-checked=${policy.nineReplace}
        disabled=${careLocked(summary)} onClick=${()=>run(saveCare(summary,{post:{nine:policy.nineReplace?'pause':'replace'}},'低星 9 绊自动换人已'+(policy.nineReplace?'关闭':'开启')))}><i></i></button></div>`}
      <div class="en-statline"><span>10～14 绊已满</span><b>${policy.cap}</b></div>
      ${policy.auto&&html`<p>${policy.scope}。未指定或已达标时不使用梦火。</p>`}
      <div class="en-statline"><span>五星 · 15 绊</span><b>${policy.at15}</b></div>
      ${policy.ready&&html`<div class="en-statline"><span>五星 15 绊自动换人</span><button class="en-switch" type="button" role="switch" aria-label="五星 15 绊自动换人" aria-checked=${policy.replace15}
        disabled=${careLocked(summary)} onClick=${()=>run(saveCare(summary,{post:{at15:policy.replace15?'allow':'replace'}},'高星 15 绊换人已'+(policy.replace15?'关闭，保留高星15绊':'开启')))}><i></i></button></div>`}
      ${policy.ready&&html`<${KeepAt15} key=${summary.careAccount} summary=${summary}
        locked=${careLocked(summary)} save=${saveCare}/>
        <p>${policy.hint}${policy.replace&&'优先选择未到 9 绊的原生一至四星中羁绊最高的从者。'}</p>`}
      <p>刷本时在出击前和结算后核对自有从者，助战除外。智能组队不按羁绊筛选从者，是否采用方案由你决定。</p>
      <p><a href="#/flow">在流程编排中查看战后处理 →</a></p></article>
      <${GrailSettings} summary=${summary} rules=${rules}
        key=${JSON.stringify([summary?.careAccount,rules?.np5Cap,rules?.otherCap,rules?.priority])}/>
      ${summary?.message && summary.phase!=='idle'?html`<article class="en-card"><${Header} title="最近操作" icon="list"/><p>${summary.message}</p><small>${summary.at}</small>
        ${summary.phase==='stopped'&&summary.replacementSlots?.length>0&&html`<p>${summary.replacementTeam} · ${summary.replacementSlots.map(s=>s.place+' 号位 '+s.name).join('、')}<br/><a href="#/smart">前往智能组队 →</a></p>`}</article>`:null}
    </div></div>
    </section>`
}
export function Records(){
 const summary=useSummary(), [filter,setFilter]=useState('all');
 const key=historyKey(store.state.value), serial=useRef(0);
 const [archive,setArchive]=useState(null);
 useEffect(()=>{setArchive(null);return ()=>{serial.current++}},[key]);
 const legacy=Boolean(archive && archive.key===key);
 const items=legacy?archive.rows:(summary?.log??[]), show=items.filter(x=>filter==='all'||filter===(inventoryPaused(x)?'stopped':x.status));
 const select=async old=>{
   const nonce=++serial.current;
   if(!old){setArchive(null);await refresh(true);return}
   const {rows}=await call('era.history.legacy',{unassigned:true});
   if(nonce===serial.current && key===historyKey(store.state.peek()))setArchive({key,rows});
 };
 return html`<section class="en-page"><${Recovery} summary=${summary}/><article class="en-card">
  <div class="en-head">${ICON('list')}<h2>出击记录</h2><div class="en-spacer"></div>
  <button class="k-btn" onClick=${()=>run(select(legacy))}>${ICON('update',15)} 刷新</button>
  <button class="k-btn" onClick=${()=>run(call('runs.openFolder'))}>${ICON('folder',15)} 打开目录</button></div>
  <div class="en-filters">${[['all','全部'],['done','已完成'],['stopped','已停止'],['failed','异常']].map(([key,title])=>html`<button class="k-btn" aria-pressed=${filter===key} onClick=${()=>setFilter(key)}>${title}</button>`)}
  <div class="en-spacer"></div>${show.length} 个任务 · ${show.reduce((s,x)=>s+(x.runs||0),0)} 场结算</div>
  <div class="en-filters en-history-source">
   <button class="k-btn" aria-pressed=${!legacy} onClick=${()=>run(select(false))}>当前账号</button>
   <button class="k-btn" aria-pressed=${legacy} onClick=${()=>run(select(true))}>未归属旧记录</button>
   <span>${legacy?'旧版未标记账号，可能包含其他账号的记录。':'当前账号最近 60 条记录'}</span>
  </div>
  <${List} rows=${show} full=${true}/>
  <p>旧记录单独显示，不计入当前账号统计。苹果数量按任务内的补充记录统计。</p>
 </article></section>`
}
const friends = [
 ['WitchGO','https://github.com/witchAlice930/WitchGO-releases'],
 ['BBchannel','https://github.com/witchAlice930/bbchannelWitch-releases'],
 ['Mooncell','https://fgo.wiki/'],
 ['Atlas Academy','https://atlasacademy.io/'],
 ['Chaldea','https://chaldea.center/']
];
export function About(){
 const info=useSummary();
 return html`<section class="en-page">
 <div class="en-hero oc-about"><div class="en-copy"><img class="en-logo" alt="Astra" src="/ui/img/astra.png" /><h1>FGO: Oort Cloud</h1>
 <p>OORT CLOUD　/　${info?.version??'…'}　·　Windows x64</p></div></div>
 <div class="en-grid"><article class="en-card"><${Header} title="关于工具" icon="star" />
 <p>本版本使用 WitchGO ${info?.engine??'0.5.3'} 的本地引擎、界面组件和游戏资料。可在作战总览查看队伍与进度，使用智能组队、流程编排和自动养成。</p>
 <p>队伍、账号快照和出击记录保存在当前安装目录。游戏资料可在偏好设置中单独更新。请勿使用 WitchGO 升级包覆盖本程序。</p>
 <p>Fate/Grand Order 及相关角色归各自权利人所有。本程序为个人本地工具。</p>
 <div class="en-actions"><a class="en-primary" href="#/settings">偏好设置</a>
 <button class="k-btn" onClick=${()=>run(call('teams.openFolder'))}>打开队伍目录</button></div>
 </article><article class="en-card"><${Header} title="运行环境" icon="system" /><div class="en-statline">战斗引擎<b>WitchGO ${info?.engine}</b></div>
 <div class="en-statline">内置运行时<b>Python 3.12</b></div>
 <div class="en-statline">AI 接入<b>本机 MCP</b></div>
 <div class="en-statline">资料加载<b>${store.state.value.resources?.ok?'已就绪':'缺少资源'}</b></div>
 <div class="en-friend-title">友链与致谢</div>
 <nav class="en-friends" aria-label="友链与致谢">
  ${friends.map(([name,url])=>html`<a key=${name} href=${url} target="_blank" rel="noopener noreferrer" title=${url}>${name}<span aria-hidden="true">↗</span></a>`)}
 </nav>
 </article></div></section>`
}
