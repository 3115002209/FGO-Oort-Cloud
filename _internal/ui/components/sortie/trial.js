import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { call } from '../../core/api.js';
import { errText, store } from '../../core/app.js';
import { currentDevice } from '../../core/current.js';
import { unsavedTeam, teamState } from '../../core/teamfile.js';
import { Modal } from '../modal.js';

function cancel({id,requestId}) {
  return call('era.party.cancel',{id,requestId},{timeout:8000});
}

// The request never uses the normal task-start route. In particular, an
// interrupted preview must never turn into a paid retry via the recovery UI.
export function PartyTrial({data,file,device,locked}) {
  const [preview,setPreview]=useState(null);
  const [notice,setNotice]=useState(null);
  const pending=useRef(null);
  const id=device?.id, owner=store.state.value.accounts?.activeId;
  const reason=locked || !owner || !file || unsavedTeam() ? '请先保存队伍并结束出击' :
    device?.status!=='connected' ? '先连接设备' :
    data?.servants?.length!==6 || !data.servants.every(Boolean) || !data.supportPlace || !data.support?.servant
      ? '填齐六人并指定助战后可试编队' : '';
  useEffect(()=>{
    setPreview(null);setNotice(null);
    return ()=>{
      const req=pending.current;
      pending.current=null;
      if (req) cancel(req).catch(()=>{});
    };
  },[id,owner,file]);
  function open() {
    if (reason || pending.current) return;
    setNotice(null);
    setPreview({id,file,data,owner});
  }
  async function close() {
    const req=pending.current;
    if (!req) { setPreview(null); return; }
    if (req.stopping) return;
    req.stopping=true;
    setNotice({working:true,text:'已请求停止，正在等待本次操作结束…'});
    try {await cancel(req);} catch {
      if (pending.current===req) {
        req.stopping=false;
        setNotice({working:true,text:'停止请求未确认，可以重试。'});
      }
    }
  }
  async function start() {
    if (pending.current || !preview || reason) return;
    const active=teamState.peek(), dev=currentDevice.peek();
    if (preview.data!==data || active.data!==data || active.file!==file || unsavedTeam() ||
        dev?.id!==id || dev.status!=='connected' || preview.owner!==store.state.peek().accounts?.activeId ||
        ['running','preparing','stopping'].includes(dev.task?.status)) {
      setNotice({text:'队伍或设备已变化，请重新核对。'});return;
    }
    const req={id,requestId:crypto.randomUUID().replaceAll('-','')};
    pending.current=req;
    setNotice({working:true,text:'核对助战和位置，按保存的队伍调整从者与礼装…'});
    try {
      const res=await call('era.party.preview',{...req,team:file,data:{...data,eraTrial:'formation'}},{timeout:180000});
      if (pending.current!==req) return;
      setNotice({text:res.state==='ready' ?
        (res.needsDecision?'已核对可见编制。请在游戏里确认编成，回到队伍确认页再点「试编队」核对全部礼装。':'当前编队已通过核验，未开始任务。')
        :res.detail || (res.state==='cancelled'?'试编队已停止，请检查当前画面。':'无法核对编队，已停止。')});
    } catch (e) {
      if (pending.current===req) {
        await cancel(req).catch(()=>{});
        if (pending.current===req) setNotice({text:errText(e)+'。请核对游戏当前画面。'});
      }
    } finally {if(pending.current===req)pending.current=null;}
  }
  return html`<button class="k-btn small" type="button" title=${reason || '只核对和调整编队，不出击'}
      disabled=${!!reason} onClick=${open}>试编队</button>
    ${preview && html`<${Modal} title="试编队" onClose=${close} actions=${html`
      <button class="btn" onClick=${close}>${notice?.working?'停止试编队':'关闭'}</button>
      ${!notice && html`<button class="btn primary" disabled=${!!reason} onClick=${start}>核对并调整编队</button>`}`}>
      <p><b>${preview.data.name}</b></p>
      <p>${preview.data.servants.map((n,i)=>(i+1===preview.data.supportPlace?'助战 · ':'')+n).join(' / ')}</p>
      <p>请先在游戏中选好助战，停在队伍确认页。此操作会更改该编队的从者和礼装，不点击开始任务，不补充体力。中途停止可能保留部分更改。</p>
      ${notice && html`<p role="status">${notice.text}</p>`}
    </${Modal}>`}`;
}
