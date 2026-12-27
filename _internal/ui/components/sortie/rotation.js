// Local team selection and bookmarks. No operation on this dialog starts a task.
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { errText, store, toast } from '../../core/app.js';
import { call } from '../../core/api.js';
import { chooseTeam, currentDevice } from '../../core/current.js';
import { unsavedTeam } from '../../core/teamfile.js';
import { applyRotation, clearQueue, queue, queueRotation, rotationArgs, rotationFruit, rotationScan, sortieArgs } from '../../core/sortie.js';
import { askConfirm, Modal } from '../modal.js';
import { rotationBudget, rotationEdit, rotationIssue, medusaTeam } from './view.js';

export function usePresets(device, teams, running, summary) {
  const [loaded,setLoaded] = useState(null);
  const [retry,setRetry] = useState(0);
  const identity = {id:device?.id,expectedAccount:store.state.value.accounts?.activeId};
  const canRead = identity.id && identity.expectedAccount && device.status === 'connected' && !running;
  const names = summary?.bond15?.accountId === identity.expectedAccount ? summary.bond15.names : [];
  const current = store.state.value.accounts?.accounts?.find(a=>a.id===identity.expectedAccount);
  const key = canRead && JSON.stringify([identity,current?.server,current?.createdAt,current?.userId,
    current?.lastImport?.at,retry,names,summary?.careRevision,teams.map(t=>[t.file,t.stamp])]);
  const active = useRef(null);
  active.current = key;
  useEffect(() => {
    setLoaded(null);
    if (!key) return;
    const controller = new AbortController();
    const signal = controller.signal;
    call('era.rotation.presets',identity,{signal,timeout:7000})
      .then(res=>{ if (!signal.aborted) setLoaded({...res,key}); })
      .catch(e=>{ if (!signal.aborted) setLoaded({key,error:errText(e)}); });
    return () => controller.abort();
  }, [key]);
  const save = async (change) => {
    if (!key || key !== active.current || loaded?.key !== key) throw Error('队伍已变更，请重新选择。');
    const result = await call('era.rotation.save',{...identity,...change,expectedScope:loaded.scope,revision:loaded.revision},{timeout:8000});
    if (active.current !== key || currentDevice.peek()?.id !== identity.id ||
        store.state.peek().accounts?.activeId !== identity.expectedAccount) throw Error('账号或设备已切换。');
    setLoaded({...result,key});
  };
  return { ...(loaded?.key === key ? loaded : {}), save, refresh:()=>setRetry(n => n+1),
    unavailable:!canRead, key, identity };
}

function sameQuest(a,b) {
  return Boolean(a?.quest?.id && a.quest.war && a.server===b?.server &&
    a.quest.id===b?.quest?.id && a.quest.war===b?.quest?.war);
}

export function RotationButton({team,teams,book,running,rotation,open}) {
  const count = queue.value.length;
  const mode = running ? (rotation ? '助战轮换' : currentDevice.value?.queue ? '顺序队列' : '单队出击') :
    count ? queueRotation.value ? '轮换 '+count+' 队' : '顺序 '+count+' 队' : '单队';
  const pool = teams.filter(t=>sameQuest(team,t) && book.catalog?.[t.file]?.reason === '').length;
  const saved = book.items?.length;
  return html`<button type="button" class="k-btn hm-match" disabled=${running}
    title=${running ? mode : '按助战选择队伍 · 同关卡可用 '+pool+' 队 · 已保存 '+(saved ?? 0)+' 个预设'}
    onClick=${()=>open({kind:'rotation'})}>
    <b>${mode}</b>${!running && html`<span>助战轮换${saved ? ' · '+saved+' 预设' : pool>1 ? ' · '+pool+' 队' : ''}</span>`}
  </button>`;
}

function move(items,index,delta) {
  const list = [...items];
  const [item] = list.splice(index,1);
  list.splice(index+delta,0,item);
  return list;
}

function describe(team) {
  const s = team.support;
  return [team.name, s?.grand && '冠位', s?.checkLevel && '查等级', s?.checkNp && '查宝具',
    s?.ce && (Array.isArray(s.ce) ? s.ce.join(' / ') : s.ce)].filter(v=>typeof v==='string' && v).join(' · ');
}

export function ScanMode({scan,change,disabled}) {
  return html`<div class="hm-scan-choice">
    <div class="k-seg" role="group" aria-label="助战扫描范围">
      ${[['hybrid','首屏后补查'],['page','只查首屏'],['full','完整列表']].map(([id,text])=>html`
        <button type="button" class=${'hm-scan-'+id+(scan===id?' is-on':'')} aria-pressed=${String(scan===id)}
          disabled=${disabled} onClick=${()=>change(id)}>${text}</button>`)}
    </div>
    <small>${scan==='hybrid' ? '先查各队首屏，全部未命中再滚动补查。'
      : scan==='full' ? '逐队滚动查找，耗时较长。' : '不滚动，会漏掉屏幕下方的合格助战。'}</small>
  </div>`;
}

export function RotationDialog({book,teams,team,here,onClose}) {
  const byFile = new Map(teams.map(t=>[t.file,t]));
  const current = queue.value;
  const rotating = queueRotation.value && current.length>0;
  const previous = rotating ? rotationArgs(current)[0] : null;
  const page = {...sortieArgs(),here:Boolean(here)};
  const [anchor,setAnchor] = useState((rotating ? current[0]?.team : null) ?? team?.file ?? '');
  const [picked,setPicked] = useState(rotating ? current.map(e=>e.team) : null);
  const [budget,setBudget] = useState(previous ? {...previous,apples:rotationFruit(current)} : page);
  const [scan,setScan] = useState(rotationScan.value);
  const [selected,setSelected] = useState('');
  const [name,setName] = useState('');
  const [error,setError] = useState('');
  const [saving,setSaving] = useState(false);
  const pending = useRef(false);
  const origin = byFile.get(anchor);
  const pool = teams.filter(t=>sameQuest(origin,t)).sort((a,b)=>Number(b.file===anchor)-Number(a.file===anchor));
  const eligible = pool.filter(t=>book.catalog?.[t.file]?.reason === '');
  const unique = eligible.filter((t,i)=>eligible.findIndex(other=>other.support?.servant===t.support?.servant)===i);
  const files = picked ?? unique.slice(0,20).map(t=>t.file);
  const rows = files.map(f=>byFile.get(f));
  const list = files.map(team=>({team}));
  const strict = rows.some(medusaTeam);
  const incompatible = strict && (budget.apples.some(k=>k!=='gold') || budget.teapot || budget.stormpod || budget.leftoverAp);
  const issue = book.unavailable ? '请先连接设备并选择账号。' : book.error || (!book.catalog ? '正在核对队伍…' :
    !origin?.quest?.id ? '请为当前队伍设置关卡，或载入有效预设。' :
    unsavedTeam() ? '请先保存正在编辑的队伍。' : rotationIssue(list,byFile,budget,book.catalog));
  const item = book.items?.find(p=>p.name===selected);
  const duplicate = book.items?.some(p=>p.name===name.trim());
  const change = item && selected === name.trim();
  const valid = !saving && !issue;
  const stale = item && item.teams.some(f=>!byFile.has(f) || byFile.get(f).stamp !== item.stamps[f] ||
    book.catalog?.[f]?.reason !== '');
  const settings = () => ({times:budget.times,apples:[...budget.apples],here:budget.here,
    teapot:budget.teapot,stormpod:budget.stormpod,leftoverAp:budget.leftoverAp});
  const clear = () => { clearQueue(); onClose(); };
  function usePreset() {
    if (!item || stale) return;
    setAnchor(item.teams[0]); setPicked([...item.teams]); setBudget(item.budget); setScan(item.scan); setName(item.name); setError('');
  }
  async function write(operation) {
    if (pending.current || (operation!=='remove' && !valid)) return;
    pending.current = true;
    setSaving(true); setError('');
    try {
      if (operation==='remove' && !await askConfirm({title:'移除轮换预设',text:'移除「'+selected+'」？队伍文件将保留。',go:'移除',danger:true})) return;
      const savedName = operation==='remove' ? selected : name.trim();
      const detail = operation==='remove' ? {} : {teams:files,stamps:Object.fromEntries(rows.map(t=>[t.file,t.stamp])),budget:settings(),scan};
      await book.save({name:savedName,operation,...detail});
      setSelected(operation==='remove' ? '' : savedName);
      setName(operation==='remove' ? '' : savedName);
      toast(operation==='remove' ? '已移除预设，队伍文件保留。' : '轮换预设已保存在本机。');
    } catch(e) { setError(errText(e)); }
    finally { pending.current=false; setSaving(false); }
  }
  function apply() {
    if (!valid || !applyRotation(rows,settings(),scan)) return;
    chooseTeam(files[0]);
    onClose();
    toast('已准备 '+files.length+' 队。请核对补给后点击轮换出击。');
  }
  return html`<${Modal} title="按助战选择队伍" kind="rotation" width=${676} onClose=${()=>!saving && onClose()}
    actions=${html`${current.length>0 && html`<button type="button" class="btn hm-single" disabled=${saving} onClick=${clear}>切回单队</button>`}
      <span class="grow"></span><button class="btn" type="button" disabled=${saving} onClick=${onClose}>取消</button>
      <button class="btn primary hm-apply" type="button" disabled=${!valid} onClick=${apply}>
        ${current.length ? '替换队列' : '准备轮换'} · ${files.length} 队</button>`}>
    <div class="hm-book">
      <div class="hm-saved">
        <select class="hm-presets" aria-label="本机轮换预设" disabled=${!book.items?.length || saving} value=${selected}
          onChange=${e=>{setSelected(e.currentTarget.value);setError('');}}>
          <option value="">${book.items?.length ? '选择本机预设' : '当前账号和设备暂无预设'}</option>
          ${book.items?.map(p=>html`<option key=${p.name} value=${p.name}>${p.name} · ${p.teams.length} 队</option>`)}
        </select>
        <button class="k-btn hm-load" disabled=${!item || stale || saving} onClick=${usePreset}>载入</button>
        <button class="k-btn" disabled=${!item || saving} onClick=${()=>write('remove')}>移除</button>
      </div>
      ${book.legacy && html`<p class="hint is-warn">旧版预设没有记录游戏账号，已保留在本机。请为当前账号重新选择队伍和补给。</p>`}
      ${stale && html`<p class="hint is-warn">该预设中的队伍已变更、已失效或含满绊从者。请重新核对后更新。</p>`}
      <div class="hm-saved"><b>${origin?.quest?.name ?? origin?.quest?.spot ?? '当前关卡'} · ${eligible.length} 队可选</b>
        <span class="grow"></span>
        <button class="k-btn small hm-pick-all" disabled=${!eligible.length || saving} onClick=${()=>setPicked(null)}>每种助战选一队</button>
      </div>
      <p class="hint">同一关卡按顺序查找，找到谁就用对应队伍。全部未找到再刷新列表。</p>
      <${ScanMode} scan=${scan} change=${setScan} disabled=${saving}/>
      <div class="hm-rotation-teamlist">
        ${[...files,...pool.map(t=>t.file).filter(f=>!files.includes(f))].map(file=>{
          const t = byFile.get(file);
          const index = files.indexOf(file);
          const selected = index>=0;
          const blocked = book.catalog?.[file]?.reason ?? '队伍已失效或区服不符';
          return html`<div class=${'hm-choice'+(selected?' picked':'')} key=${file}>
            <label><input type="checkbox" checked=${selected} disabled=${saving || (!selected && (!!blocked || files.length>=20))}
              onChange=${()=>setPicked(selected?files.filter(f=>f!==file):[...files,file])}/>
              <b>${selected ? (index+1)+' · ' : ''}${t?.support?.servant || '未指定助战'}</b>
              <small>${t ? describe(t) : file}</small>
            </label>
            ${blocked && html`<small class="is-warn">${blocked}</small>`}
            ${selected && html`<button class="k-btn small" aria-label="上移" disabled=${saving || index===0} onClick=${()=>setPicked(move(files,index,-1))}>↑</button>
              <button class="k-btn small" aria-label="下移" disabled=${saving || index===files.length-1} onClick=${()=>setPicked(move(files,index,1))}>↓</button>`}
          </div>`;
        })}
      </div>
      <div class="hm-saved"><b>${rotationBudget({...budget,apples:budget.times?budget.apples:[]})}</b>
        ${incompatible && html`<button class="k-btn hm-restrict" disabled=${saving}
          onClick=${()=>setBudget({...budget,apples:budget.apples.filter(k=>k==='gold'),teapot:false,stormpod:false,leftoverAp:false})}>移除不兼容补给</button>`}
      </div>
      ${!budget.times && html`<p class="hint">本次先用现有 AP。需要无限补给时，在队列里重新勾选。</p>`}
      ${book.knownBond===false && html`<p class="hint is-warn">未能读取最新 15 绊记录，请在出击前核对自有从者。</p>`}
      ${valid && rotationEdit(list,book.catalog) && html`<p class="hint is-warn">切换涉及游戏内自动编成。每次出击单独确认，预设不保留授权。</p>`}
      ${(error || issue) && html`<p role="alert" class="hint is-warn">${error || issue}
        ${(book.error || error) && html`<button class="k-btn small" onClick=${()=>{setError('');book.refresh();}}>重新核对</button>`}</p>`}
      <div class="hm-saved">
        <input type="text" class="hm-preset-name" aria-label="预设名称" maxLength="48" placeholder="预设名称 · 仅保存在当前账号和设备" disabled=${saving}
          value=${name} onInput=${e=>setName(e.currentTarget.value)}/>
        <button class="k-btn hm-save-preset" disabled=${!valid || !name.trim() || (duplicate && !change)}
          onClick=${()=>write(change?'replace':'create')}>${change ? '更新此预设' : duplicate ? '名称重复' : '保存预设'}</button>
      </div>
    </div>
  </${Modal}>`;
}
