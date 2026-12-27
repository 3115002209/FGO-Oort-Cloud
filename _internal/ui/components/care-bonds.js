// Account-scoped bond options. A draft never changes the active spending rule.
import {useEffect,useState} from 'preact/hooks';
import {html} from '../core/html.js';
import {call} from '../core/api.js';
import {errText,run,store} from '../core/app.js';
import {faceUrl,servantOf,table} from '../core/resources.js';
import {clsName} from './servant-picker.js';

const levels=[11,12,13,14,15], places=[1,2,3,4,5,6];
export function lanternRules(summary){
  const r=summary?.lanternRules;
  return summary?.careReady && ['five','selected'].includes(r?.mode) && levels.includes(r.target)
    && r.targets && typeof r.targets==='object' && !Array.isArray(r.targets)
    && Object.entries(r.targets).every(([id,n])=>/^[1-9]\d{0,9}$/.test(id)&&levels.includes(n)) ? r : null;
}
export function exemptions(summary){
  const p=summary?.at15Exempt;
  return summary?.careReady && Array.isArray(p) && p.every(n=>places.includes(n))
    && new Set(p).size===p.length ? p : null;
}
export function scopeText(r){
  return !r?'梦火规则待核对':r.mode==='five'?'所有原生五星 · 至 '+r.target+' 绊':
    Object.keys(r.targets).length?'仅指定的 '+Object.keys(r.targets).length+' 名从者':'名单为空，不使用梦火';
}
export function exemptText(p){
  return p?.length?'第 '+p.join('、')+' 号位满 15 绊仍可上场':'';
}
export function useCareRoster(account){
  const [out,set]=useState(null),[attempt,retry]=useState(0);
  const key=JSON.stringify([account,store.state.value?.roster?.meta?.importedAt,attempt]);
  useEffect(()=>{
    if(!account)return;
    const controller=new AbortController(), signal=controller.signal;
    call('era.care.roster',{expectedAccount:account},{signal,timeout:10000}).then(({rows})=>{
      if(signal.aborted||account!==store.state.peek().accounts?.activeId)return;
      if(!Array.isArray(rows)||rows.some(r=>!Number.isSafeInteger(r?.id)||r.id<1||
        !r.name||typeof r.name!=='string'||![0,1,2,3,4,5].includes(r.rarity))||
        new Set(rows.map(r=>r.id)).size!==rows.length)throw Error('从者资料有误，请重新导入。');
      set({key,rows:rows.map(r=>({...r,job:r.className?clsName(r.className):''}))});
    }).catch(e=>{if(!signal.aborted)set({key,error:errText(e)});});
    return ()=>controller.abort();
  },[key]);
  return {...(out?.key===key?out:{}),reload:()=>retry(n=>n+1)};
}
function Target({label,value,disabled,onChange}){
  return html`<select class="en-pick" aria-label=${label} value=${value} disabled=${disabled}
    onChange=${e=>onChange(Number(e.currentTarget.value))}>
    ${levels.map(n=>html`<option value=${n}>${n} 绊</option>`)}
  </select>`;
}
function RosterPicker({account,rules,change,locked}){
  const {rows,error,reload}=useCareRoster(account);
  const [term,search]=useState(''),[star,filter]=useState(-1),[only,selectedOnly]=useState(false);
  const resources=table('CH',!!store.state.value?.resources?.ok);
  const {targets}=rules, ids=Object.keys(targets);
  const missing=rows?ids.filter(id=>!rows.some(r=>r.id===Number(id))):[];
  const query=term.trim().toLowerCase();
  const matches=(rows??[]).filter(r=>(star<0||star===r.rarity)&&(!only||Object.hasOwn(targets,r.id))
    &&(!query||[r.name,r.className,r.job,r.id,...(servantOf(resources,r.name)?.aliases??[])]
      .some(word=>String(word??'').toLowerCase().includes(query))));
  function choose(id,value){
    const next={...targets};
    if(value===null)delete next[id];else next[id]=value;
    change({targets:next});
  }
  return html`<div class="en-lantern-picker">
    <div class="en-lantern-search">
      <input class="en-pick" type="search" placeholder="搜索从者、职阶或编号" aria-label="搜索梦火从者"
        value=${term} onInput=${e=>search(e.currentTarget.value)}/>
      <select class="en-pick" aria-label="梦火从者星级" value=${star} onChange=${e=>filter(Number(e.currentTarget.value))}>
        <option value="-1">全部星级</option>${[5,4,3,2,1,0].map(n=>html`<option value=${n}>${n} 星</option>`)}
      </select>
      <button type="button" class="k-btn" aria-pressed=${only} onClick=${()=>selectedOnly(!only)}>已选 ${ids.length}</button>
    </div>
    ${error?html`<p role="alert">${error} <button class="k-btn" type="button" onClick=${reload}>重新读取</button></p>`:
      !rows?html`<p role="status">正在读取当前账号的从者…</p>`:html`
        ${missing.length>0&&html`<div class="en-lantern-missing">下列已选从者未出现在本次资料中，请核对。
          ${missing.map(id=>html`<button class="k-btn" type="button" disabled=${locked}
            onClick=${()=>choose(id,null)}>移除 #${id} · ${targets[id]} 绊</button>`)}</div>`}
        ${!rows.length?html`<p>尚未读取到持有从者。<a href="#/profile">前往用户数据导入 →</a></p>`:
          !matches.length?html`<p>${only&&!ids.length?'名单为空。再次点击“已选”返回全部从者。':'没有匹配的从者，请调整筛选。'}</p>`:
          html`<div class="en-lantern-list" role="group" aria-label="自有从者">
            ${matches.map(r=>{
              const picked=Object.hasOwn(targets,r.id), limit=picked?targets[r.id]:rules.target;
              const info=servantOf(resources,r.name);
              const detail=[r.rarity+'★',r.job,Number.isInteger(r.level)?'羁绊 '+r.level+(r.cap?' / '+r.cap:''):'羁绊待核对',
                r.level>=limit?'已达标':r.cap>=limit?'上限已开放':''].filter(Boolean).join(' · ');
              return html`<div class="en-lantern-item" data-picked=${String(picked)} key=${r.id}>
                <label title=${r.name+' · #'+r.id}>
                  <input type="checkbox" checked=${picked} disabled=${locked}
                    aria-label=${'选择 '+r.name+' '+r.rarity+'星 '+r.job}
                    onChange=${e=>choose(r.id,e.currentTarget.checked?rules.target:null)}/>
                  ${info&&html`<img src=${faceUrl(info)} loading="lazy" alt=""/>`}
                  <span><b>${r.name}</b><small>${detail}</small></span>
                </label>
                ${picked&&html`<${Target} label=${r.name+' 目标羁绊'} value=${limit} disabled=${locked} onChange=${n=>choose(r.id,n)}/>`}
              </div>`;
            })}
          </div>`}
      `}
    <small>名单外的从者不使用梦火。开启后，选中的低星从者在达标前可继续上场，达标后恢复低星保护。零星从者需要换人时会暂停。</small>
  </div>`;
}

// Keep drafts scoped to the mounted account. Changing a different option
// can update the revision without invalidating a draft for this field.
function useDraft(summary,field,saved,save,notice){
  const [draft,set]=useState(null);
  const base=JSON.stringify(saved), stale=!!draft&&base!==draft.base;
  const current=draft?.value??saved;
  function edit(value){set(JSON.stringify(value)===base?null:{value,base});}
  function apply(){
    if(draft&&!stale)run(save(summary,{[field]:current,expectedRevision:summary.careRevision},notice)
      .then(ok=>{if(ok)set(null);}));
  }
  return {current,stale,edit,apply,dirty:!!draft,reset:()=>set(null)};
}
function Footer({draft,label,locked}){
  return html`<div class="en-grail-actions">
    ${draft.stale&&html`<small role="alert">设置已变化，请放弃修改后重新核对。</small>`}
    ${draft.dirty&&html`<button class="k-btn" type="button" disabled=${locked} onClick=${draft.reset}>放弃修改</button>`}
    <button class="k-btn primary" type="button" disabled=${locked||!draft.dirty||draft.stale} onClick=${draft.apply}>${label}</button>
  </div>`;
}
export function LanternSettings({summary,locked,save,onDraft}){
  const rules=lanternRules(summary);
  const draft=useDraft(summary,'lanternRules',rules,save,'梦火名单和目标已保存');
  useEffect(()=>{onDraft(draft.dirty);},[draft.dirty]);
  if(!rules)return html`<p>当前账号的梦火规则待核对。</p>`;
  const r=draft.current, disabled=locked||!summary.careRevision, selected=r.mode==='selected';
  const change=patch=>draft.edit({...r,...patch});
  return html`<div class="en-lantern-settings">
    <div class="en-lantern-options">
      <div role="group" aria-label="梦火使用范围" class="en-lantern-modes">
        ${[['five','所有五星'],['selected','仅指定从者']].map(([key,name])=>html`
          <button type="button" aria-pressed=${r.mode===key} disabled=${disabled||draft.stale}
            onClick=${()=>change({mode:key})}>${name}</button>`)}
      </div>
      <label>${selected?'新勾选默认目标':'目标羁绊'}
        <${Target} label="梦火默认目标" value=${r.target} disabled=${disabled||draft.stale} onChange=${target=>change({target})}/>
      </label>
    </div>
    ${selected&&html`<${RosterPicker} account=${summary.careAccount} rules=${r} change=${change} locked=${disabled||draft.stale}/>`}
    <small>${!selected&&Object.keys(r.targets).length>0?'已保留自选名单，当前模式仅按五星统一目标执行。':''}达到当前上限时一次使用一个梦火。上限已开放至目标时不再使用，满 15 绊后按位置保护规则处理。</small>
    <div class="en-lantern-summary" role="status">
      ${summary.switches?.lanterns?'当前生效':'开关已关闭 · 已保存'}　${scopeText(rules)}
      ${draft.dirty&&html`<div>待保存　${scopeText(r)}${!summary.switches?.lanterns&&' · 请先保存再开启'}</div>`}
    </div>
    <${Footer} draft=${draft} label="保存梦火规则" locked=${disabled}/>
  </div>`;
}
export function KeepAt15({summary,locked,save}){
  const values=exemptions(summary);
  const draft=useDraft(summary,'at15Exempt',values,save,'15 绊保留位置已保存');
  if(!values)return html`<p>当前账号的 15 绊保留位置待核对。</p>`;
  const disabled=locked||!summary.careRevision;
  return html`<div class="en-keep15">
    <b>15 绊仍可上场</b>
    <small>可多选。所有队伍的选中位置都保留满 15 绊的自有从者，不限星级。其他位置沿用原规则。</small>
    <div role="group" aria-label="15 绊保留位置" class="en-keep-slots">
      ${places.map(pos=>{
        const on=draft.current.includes(pos);
        return html`<button type="button" aria-pressed=${on} aria-label=${pos+' 号位'} disabled=${disabled||draft.stale}
          onClick=${()=>draft.edit(places.filter(n=>n===pos?!on:draft.current.includes(n)))}>
          <i aria-hidden="true">${on?'✓':''}</i>${pos} 号位</button>`;
      })}
    </div>
    <small role="status">${draft.dirty?'待保存 · '+(exemptText(draft.current)||'清除额外保留位置'):
      exemptText(values)||'当前没有额外保留位置'}</small>
    <${Footer} draft=${draft} label="保存保留位置" locked=${disabled}/>
  </div>`;
}
