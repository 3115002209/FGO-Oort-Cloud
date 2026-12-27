// Recovery is a local prefill only. The Run page still owns every sortie.
import { useEffect, useRef, useState } from 'preact/hooks';
import { batch } from '../vendor/signals-core.js';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { store, toast } from '../core/app.js';
import { currentDevice, chooseDevice, chooseTeam } from '../core/current.js';
import { queue, followRuns, rotationRefill, sortie } from '../core/sortie.js';
import { teamState, unsavedTeam } from '../core/teamfile.js';
import { Icon } from './icons.js';
import { inventoryPaused, inventoryReport } from '../core/inventory-report.js';

const states = {running:'执行中', done:'已结束', stopped:'已停止', failed:'异常', interrupted:'结果待核对'};
const outcome = row => inventoryPaused(row) ? '已暂停' : states[row.status];
const modes = {single:'单队', rotation:'轮换', queue:'队列'};
const apples = {gold:'金', silver:'银', blue:'青铜', copper:'赤铜'};
const busy = device => ['running','preparing','stopping'].includes(device?.task?.status);
const date = at => at?.slice(5,16).replace('T',' ') || '—';
const account = () => store.state.peek()?.accounts?.activeId;
const stamp = r => JSON.stringify([r.device,r.team,r.startedAt,r.updatedAt,r.status,r.ended,r.times,r.runs,r.remaining]);
let pending = null;

/** A prefilled sortie always receives the final native confirmation, even if disabled globally. */
export function recoveryPending(deviceId, file) {
  const device = currentDevice.peek();
  return Boolean(pending && pending.account === account() && device?.id === deviceId &&
    pending.device === deviceId && pending.file === file && pending.started === device.task?.started);
}

function duration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const s = Math.round(seconds);
  if (s < 60) return s + ' 秒';
  if (s < 3600) return Math.floor(s/60) + ' 分 ' + s%60 + ' 秒';
  return Math.floor(s/3600) + ' 小时 ' + Math.floor(s/60)%60 + ' 分';
}

function teamOf(r, state) {
  return state?.teams?.find(t => !t.error && t.file === r.team);
}
function deviceOf(r, state) {
  return state?.devices?.find(d => d.id === r.device);
}
function canLoad(r) {
  return r.canResume === true && r.mode === 'single' && ['failed','stopped'].includes(r.status) &&
    ['stopped','support.none','device.lost','read.timeout','wait.timeout'].includes(r.ended) &&
    Boolean(r.device && r.team) && Number.isInteger(r.remaining) && r.remaining > 0 &&
    r.remaining <= 999 && r.remaining === r.times-r.runs;
}
function blocked(r, state, device, waiting, edited) {
  if (r.mode === 'rotation') return '轮换共用总场次，请回到多队伍设置核对。';
  if (r.mode === 'queue') return '队列任务请核对原队列和每队场次。';
  if (r.status === 'interrupted') return '只保留已确认的进度，不会重放上一场。';
  if (r.status === 'running' || r.status === 'done') return '';
  if (!r.remaining) return r.times ? '已达到设定场次。' : '本次没有固定场次。';
  if (!teamOf(r,state)) return '原队伍文件缺失或已更改。';
  if (deviceOf(r,state)?.status !== 'connected') return '请先连接原设备。';
  if (!canLoad(r)) return '请先核对游戏现场和停止原因。';
  if (device?.id !== r.device) return '请先切换到原设备。';
  if (busy(device)) return '已有任务正在执行。';
  if (waiting || device.queue) return '已保留现有队列，请先在出击页处理队列。';
  if (edited) return '请先处理未保存的队伍修改。';
  if (!state?.accounts?.activeId) return '未确认当前账号。';
  return '';
}

export function Recovery({summary}) {
  const state = store.state.value, active = state?.accounts?.activeId, chosen = currentDevice.value;
  const [pick, setPick] = useState(null), [asked, setAsked] = useState(null);
  const [loading, setLoading] = useState(false), request = useRef(null);
  const data = summary?.recovery;
  const rows = data?.records || [];
  const waiting = queue.value.length > 0;
  const edited = teamState.value.status === 'reading' || unsavedTeam();
  useEffect(() => {
    setPick(null); setAsked(null); setLoading(false);
    return () => {request.current?.abort(); request.current = null;};
  }, [active, chosen?.id]);
  if (!data || (summary.careAccount && summary.careAccount !== active)) return null;
  if (!rows.length) return data.ready ? null : html`<div class="en-recover" role="status">暂时无法读取当前账号的恢复记录。</div>`;
  const index = pick != null && rows[pick] ? pick : Math.max(0, rows.findIndex(r => r.device === chosen?.id));
  const row = rows[index], device = deviceOf(row,state), team = teamOf(row,state);
  const label = r => teamOf(r,state)?.name || '队伍未匹配';
  const elapsed = (Date.parse(row.updatedAt)-Date.parse(row.startedAt))/1000;
  const fruit = Object.entries(apples).filter(([id]) => row.apples?.[id]>0);
  const count = fruit.reduce((n,[id]) => n+row.apples[id],0);
  const inventory = inventoryReport(row);
  const issue = inventory?.next || blocked(row,state,chosen,waiting,edited);
  const eligible = Boolean(data.ready && !issue && canLoad(row));
  const confirming = eligible && asked === stamp(row);
  const switchDevice = data.ready && canLoad(row) && device?.status === 'connected' && device.id !== chosen?.id;
  async function prefill() {
    if (!confirming || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    try {
      const fresh = await call('era.status', {}, {timeout:6000, signal:controller.signal});
      const item = fresh.recovery?.records?.find(x => stamp(x) === asked && canLoad(x));
      const current = currentDevice.peek(), now = store.state.peek();
      if (controller.signal.aborted || location.hash !== '#/records') return;
      if (!item || !fresh.recovery.ready || active !== account() ||
          (fresh.careAccount && fresh.careAccount !== active) ||
          blocked(item,now,current,queue.peek().length,unsavedTeam() || teamState.peek().status === 'reading') ||
          team?.stamp !== teamOf(item,now)?.stamp) {
        toast('账号、设备或记录已变化，请刷新后重新核对。');
        return;
      }
      pending = {account:active, device:item.device, file:item.team, started:current.task?.started};
      batch(() => {
        // Prime RunPage's progress follower before setting the checked count.
        followRuns(current.task);
        rotationRefill.value = false;
        sortie.value = {times:item.remaining, apples:[], teapot:false, stormpod:false, leftoverAp:false};
        chooseTeam(item.team);
      });
      location.hash = '#/run';
      toast(`已填入 ${item.remaining} 场，请核对关卡后手动出击。`);
    } catch (error) {
      if (!controller.signal.aborted) toast('暂时无法复核任务记录，未载入。');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
        setAsked(null);
      }
    }
  }
  return html`<section class="en-recover" aria-label="本机任务恢复">
    <div class="en-head">
      <${Icon} name="update" size=${18} /><h2>本机任务恢复</h2><div class="en-spacer"></div>
      ${rows.length>1 && html`<select class="en-pick" aria-label="查看任务恢复报告" value=${index} disabled=${loading}
          onChange=${e=>{setPick(Number(e.currentTarget.value)); setAsked(null);}}>
        ${rows.map((r,i) => html`<option value=${i}>${date(r.startedAt)} · ${label(r)} · ${outcome(r)}</option>`)}
      </select>`}
    </div>
    <div class="en-recover-body">
      <div class="en-recover-title">
        <span class=${'en-outcome '+(row.status==='done'?'ok':row.status==='running'?'':'stop')}>${outcome(row)}</span>
        <b title=${label(row)}>${label(row)}</b><span>${modes[row.mode]} · ${device?.name || '设备未匹配'}</span>
      </div>
      <div class="en-recover-stats">
        <div><span>${inventory?'已完成场次':'结算场次'}</span><strong>${row.runs} / ${row.times || '∞'}</strong>
          <small>${row.remaining == null ? '按体力出击' : '剩余 '+row.remaining+' 场'}</small></div>
        <div><span>已记录时长</span><strong>${duration(elapsed)}</strong>
          <small>${row.runs && elapsed>0 ? '平均 '+duration(elapsed/row.runs)+' / 场' : '等待结算'}</small></div>
        <div><span>苹果消耗</span><strong>${count} 个</strong>
          <small>${fruit.map(([id,name])=>name+' '+row.apples[id]).join(' · ') || '未记录消耗'}</small></div>
        <div><span>读取与入场重试</span><strong>${row.retries} 次</strong>
          <small title=${row.updatedAt}>${date(row.updatedAt)} 更新</small></div>
      </div>
      ${row.runs>0 && html`<small class="en-recover-turns">
        ${row.mode==='rotation'?'轮换合计':'本次任务'} · 1T ${row.oneTurn??0} 场 · 多回合 ${row.multiTurn??0} 场 ·
        回合未确认 ${row.unconfirmedTurns??row.runs} 场
      </small>`}
      <div class="en-recover-bottom">
        <div><b>${inventory?.title || row.reason}</b>
          ${inventory && html`<small>${inventory.capacity}</small>`}
          <small>${!data.ready ? '部分本机记录无法核对。' : issue ||
           (eligible ? '仅填入剩余场次，关闭补给和清空剩余 AP。' : '开始于 '+date(row.startedAt))}</small></div>
        ${switchDevice && html`<button type="button" class="k-btn" onClick=${()=>chooseDevice(device.id)}>切换到原设备</button>`}
        ${eligible && !confirming && html`<button type="button" class="k-btn primary" disabled=${loading}
          onClick=${()=>setAsked(stamp(row))}>载入剩余 ${row.remaining} 场</button>`}
      </div>
      ${confirming && html`<div class="en-recover-check" role="group" aria-label="确认载入剩余场次">
        <span>载入 ${row.remaining} 场到出击页，关闭苹果、茶壶和风暴罐。${state.settings?.startHere ? '当前设置为从游戏所在位置开始，请核对关卡。' : '请重新核对关卡和队伍。'}</span>
        <button class="k-btn" type="button" disabled=${loading} onClick=${()=>setAsked(null)}>取消</button>
        <button class="k-btn primary" type="button" disabled=${loading} onClick=${prefill}>${loading ? '正在复核…' : '确认载入'}</button>
      </div>`}
    </div>
  </section>`;
}
