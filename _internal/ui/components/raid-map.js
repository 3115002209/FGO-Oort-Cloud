import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { store } from '../core/app.js';
import { currentDevice } from '../core/current.js';
import { PILLAR_WAR, detectedPillarCut, pillarMinN } from '../core/sim/pillar.js';

const classes = [...'狂骑术杀弓剑枪伪'];
const messages = {
  busy: '设备正在执行任务，请在空闲时读取。',
  changed: '设备或账号已切换，请重新读取。',
  server: '仅支持国服终章柱战地图。',
  uncertain: '未能读全八行，请展开左侧剩余量列表，确认无遮挡后重试。',
  unstable: '两次读取的状态或排序有变化，等画面稳定后重试。',
  wrongScreen: '请打开国服终章地图，展开左侧八行柱战列表。',
  unavailable: '无法核对终章的 40 AP 追忆战 α，请更新关卡数据。',
  timeout: '读取超时，请确认设备连接和游戏画面后重试。',
  failed: '读取失败，请确认设备连接后重试。',
};

// A partial or contradictory ranking never selects a quest. Counts are
// public totals. Only the separately verified decision rows determine tier.
function validated(data) {
  const {tier, ranked, decisions, cleared, action} = data;
  if (![ranked,decisions,cleared].every(Array.isArray) ||
      tier !== Math.min(7,cleared.length) || ranked.length+decisions.length+cleared.length !== 8) return null;
  const rows = [...cleared,...decisions.map(r=>r?.cls),...ranked.map(r=>r?.cls)];
  if (!classes.every(c=>rows.includes(c)) ||
      decisions.some(r=>r.quest !== 4000751+classes.indexOf(r.cls)) ||
      ranked.some(r=>r.quest !== 4000806+6*classes.indexOf(r.cls) ||
        !Number.isSafeInteger(r.remaining) || r.remaining<1 || r.remaining>99999999)) return null;
  const sorted = [...ranked].sort((a,b)=>a.remaining-b.remaining);
  const expected = decisions.length ? 'decision' : !sorted.length ? 'finished' :
    sorted[0].remaining===sorted[1]?.remaining ? 'tied' : 'raid';
  return action === expected ? {action,tier,ranked:sorted,decisions,cleared} : null;
}

export function isRaidAlpha(q) {
  return q?.war===PILLAR_WAR && Number.isInteger(q.id) && q.id>=4000806 && q.id<=4000848 &&
    (q.id-4000806)%6===0 && q.ap===40 && typeof q.name==='string' && q.name.endsWith('追忆战α');
}

function alpha(war, id) {
  if (war?.id!==PILLAR_WAR || !Array.isArray(war.quests)) return null;
  const matches=war.quests.filter(q=>q?.id===id);
  const q=matches[0];
  if (matches.length!==1 || !isRaidAlpha({...q,war:war.id})) return null;
  // A manually recorded route for the previously selected quest is unrelated.
  return {war:war.id,id,name:q.name,warName:war.name,spot:q.spot,ap:q.ap};
}

function scopeFor(state, device, accountId) {
  if (!device?.id || device.status!=='connected' || device.busy || device.route ||
      state.accounts?.activeId!==accountId ||
      state.devices?.some(d=>['preparing','starting','queued','running','stopping'].includes(d.task?.status))) return null;
  const account=state.accounts.accounts?.find(a=>a.id===accountId);
  if (!account || (account.server ?? 'CH')!=='CH') return null;
  return JSON.stringify([accountId,account.lastImport?.at,device.id,device.task?.started,device.task?.status]);
}

export function RaidMap({device,accountId,canRead,busy,profile,onPick}) {
  const [view,setView]=useState(null);
  const request=useRef(null);
  const scope=canRead && profile ? scopeFor(store.state.value,device,accountId) : null;
  const result=scope && view?.scope===scope ? view : null;
  const live=()=>scope && scope===scopeFor(store.state.peek(),currentDevice.peek(),accountId) &&
    ['#/smart','#smart'].includes(location.hash);
  useLayoutEffect(()=>{
    setView(null);
    return ()=>{request.current?.abort();request.current=null;};
  },[scope]);

  async function inspect() {
    if (busy || request.current || !live()) return;
    const controller=new AbortController();
    request.current=controller;
    const options={timeout:25000,signal:controller.signal};
    const current=()=>request.current===controller && !controller.signal.aborted && live();
    const show=data=>{if (current()) setView({scope,...data});};
    show({pending:true});
    try {
      const reply=await call('era.raid.map',{id:device.id},options);
      if (!current()) return;
      if (reply?.state!=='ok') {
        show({error:Object.hasOwn(messages,reply?.state) ? reply.state : 'failed'});
        return;
      }
      const map=validated(reply);
      if (!map) {show({error:'uncertain'});return;}
      const time=new Date().toLocaleTimeString('zh-CN',{hour12:false});
      if (map.action!=='raid') {show({map,time});return;}
      const target=map.ranked[0];
      if (map.tier<pillarMinN({id:target.quest})) {show({map,time,error:'uncertain'});return;}
      let quest;
      try {
        const war=await call('quests.war',{server:'CH',war:PILLAR_WAR},options);
        quest=alpha(war,target.quest);
      } catch { /* Keep a verified ranking even when local quest data is missing. */ }
      show({map,time,quest,error:quest ? null : 'unavailable'});
    } catch (e) {
      show({error:e?.key==='error.api.timeout'?'timeout':'failed'});
    } finally {
      if (request.current===controller) request.current=null;
    }
  }
  const {map,quest,error,pending,time}=result ?? {};
  const detected=quest ? detectedPillarCut(profile,quest) : null;
  const preview=quest && map.tier!==detected;
  const lock=!scope || busy || pending;
  const hint=!device || device.status!=='connected' ? '连接设备后可读取全服余量。' :
    !profile ? '请先读取本机资料。' : !scope ? messages.busy : '请展开地图左侧八行列表。仅读取，不点击游戏。';
  return html`<section class="sm-raid-map" aria-label="终章柱战" aria-busy=${Boolean(pending)}
      style=${{display:'grid',gap:'6px',minWidth:0}}>
    <div class="sm-row"><small>终章柱战${time && ' · '+time}</small>
      <button type="button" class="sm-link" disabled=${!!lock} onClick=${inspect}>
        ${pending?'正在读取…':'读取柱战地图'}</button></div>
    ${!result && html`<small class="sm-note">${hint}</small>`}
    ${map && html`<div role="status" style=${{display:'grid',gap:'6px'}}>
      <div class="sm-row"><span class="sm-badge">地图决断 · ${map.tier} 档</span>
        ${map.ranked.length>0 && html`<small>全服剩余 · 由少到多</small>`}</div>
      ${map.ranked.length>0 && html`<div style=${{display:'grid',gap:'3px',
        gridTemplateColumns:'repeat(auto-fit,minmax(106px,1fr))',fontVariantNumeric:'tabular-nums'}}>
        ${map.ranked.map((row,i)=>html`<small key=${row.quest} style=${{color:i===0?'var(--ea2)':'var(--fg)'}}>
          ${row.cls}柱　${row.remaining.toLocaleString('zh-CN')}</small>`)}
      </div>`}
      ${map.action==='decision' && html`<strong>待决断 · ${map.decisions.map(r=>r.cls+'柱').join('、')}</strong>
        <small>请先完成决断战和相关剧情，再读取地图。</small>`}
      ${map.action==='tied' && html`<small>最低余量并列，请稍后重读或手动选择关卡。</small>`}
      ${map.action==='finished' && html`<small>八柱均已击破，请在游戏中查看后续主线。</small>`}
      ${preview && html`<small style=${{color:'var(--honey)'}}>${detected==null?'未确认个人决断记录':'导入记录为 '+detected+' 档'}，按地图 ${map.tier} 档仅供试算。请更新用户数据。</small>`}
      ${quest && html`<button type="button" class="sm-btn" disabled=${!!lock} title=${quest.name}
        onClick=${()=>{if (!lock && !request.current && live()) onPick(quest,preview?map.tier:null);}}>
        选用${map.ranked[0].cls}柱追忆战 α · 120★★★</button>`}
    </div>`}
    ${error && html`<small role="alert" style=${{color:'var(--honey)'}}>${messages[error]}</small>`}
  </section>`;
}
