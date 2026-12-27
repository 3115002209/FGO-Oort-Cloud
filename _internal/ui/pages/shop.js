// Manual, current-page inspection only. The game always owns the irreversible confirmation.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { errText, link, store, t } from '../core/app.js';
import { currentDevice } from '../core/current.js';
import { Icon } from '../components/icons.js';
import { Modal } from '../components/modal.js';

const RARITIES = [1,2,3,4,5];
const PREVIEW_MS = 180000;

function requestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function cancel(job) {
  if (!job.stopping) {
    // Aborting the original fetch does not interrupt the worker's input.
    // A distinct, one-use request ID keeps late stops off a new batch.
    job.stopping = call('era.shop.cancel', {id:job.id, requestId:job.requestId},
      {timeout:5000, keepalive:true}).then(r => r?.state === 'cancelled', () => false);
    job.controller.abort();
  }
  return job.stopping;
}

function unavailable(state, device, connected) {
  if (!connected || device?.status !== 'connected') return 'shop.disconnect';
  const accounts = state?.accounts;
  const server = accounts?.accounts?.find(a => a.id === accounts.activeId)?.server;
  if (!accounts?.activeId || server !== 'CH') return 'shop.cnOnly';
  if (['preparing','running','stopping'].includes(device.task?.status)
      || device.queue || device.task?.ended === 'rotation.next' || device.entering?.status === 'running'
      || device.route || device.busy || state?.acquisition?.status === 'running') return 'shop.busy';
  return null;
}

function scope(state, device, blocked) {
  const accounts = state?.accounts;
  const active = accounts?.accounts?.find(a => a.id === accounts.activeId);
  return JSON.stringify([accounts?.activeId, active?.updatedAt, active?.lastImport?.at,
    state?.roster?.meta?.importedAt, device?.id, blocked, device?.task?.started]);
}

export function ShopPage() {
  const state = store.state.value;
  const device = currentDevice.value;
  const blocked = unavailable(state,device,link.value === 'open');
  const identity = scope(state,device,blocked);
  return html`<${ShopPanel} key=${identity} context=${identity} device=${device} blocked=${blocked} />`;
}

function validPage(data, stars) {
  if (data?.state !== 'ready' || typeof data.token !== 'string' || !data.token ||
      typeof data.bottom !== 'boolean' || !Number.isInteger(data.skipped) || data.skipped < 0
      || !Array.isArray(data.items) || data.items.length + data.skipped > 21) return false;
  return data.items.every(item => typeof item?.key === 'string' && item.key &&
      typeof item.name === 'string' && item.name.trim() && stars.includes(item.stars)
      && typeof item.cls === 'string' && item.cls.trim()
      && item.locked === false
      && Number.isInteger(item.level) && item.level >= 1 && item.level <= 120)
    && new Set(data.items.map(item => item.key)).size === data.items.length;
}

function ClassName({cls}) {
  const key = 'profile.cls.' + String(cls);
  return t(key) !== key ? t(key) : cls || '—';
}

function Row({item, checked, onChange, disabled}) {
  const info = html`<span class="sh-rank" data-stars=${item.stars}>★${item.stars}</span>
    <b>${item.name}</b><span class="sh-cls"><${ClassName} cls=${item.cls}/></span><span>Lv.${item.level}</span>`;
  if (!onChange) return html`<div class="sh-row">${info}</div>`;
  return html`<label class=${'sh-row' + (checked ? ' is-on' : '')}>
    <input type="checkbox" checked=${checked} disabled=${disabled} onChange=${onChange} />${info}
  </label>`;
}

function Review({device, items, close, submit}) {
  const n = items.length;
  const totals = RARITIES.map(rank => [rank, items.filter(item => item.stars === rank).length])
    .filter(([,count]) => count).map(([rank,count]) => '★' + rank + ' × ' + count).join(' · ');
  return html`<${Modal} title=${t('shop.confirmTitle',{n})} kind="shop" width=${530} onClose=${close}
    actions=${html`<button class="btn" type="button" onClick=${close}>${t('run.cancel')}</button>
      <button class="btn primary sh-submit" type="button" onClick=${submit}>${t('shop.send',{n})}</button>`}>
    <p class="sh-review-device">${device.name} · ${t('shop.selected',{n})}</p>
    <p>${totals}</p>
    ${items.some(item => item.stars > 3) && html`<p class="sh-attention">${t('shop.rare')}</p>`}
    <div class="sh-review-list">${items.map(item => html`<${Row} key=${item.key} item=${item} />`)}</div>
    <p class="sh-attention">${t('shop.warning')}</p>
  </${Modal}>`;
}

function ShopPanel({device, blocked, context}) {
  const [stars,setStars] = useState([1,2,3]);
  const [page,setPage] = useState(null);
  const [selected,setSelected] = useState([]);
  const [pending,setPending] = useState(null);
  const [confirm,setConfirm] = useState(false);
  const [reviewed,setReviewed] = useState(0);
  const [error,setError] = useState('');
  const flight = useRef(null);
  const choices = page?.items ?? [];
  const picked = choices.filter(item => selected.includes(item.key));
  const count = picked.length;
  const busy = !!pending;
  const ready = !blocked && !busy;
  const notice = blocked ? t(blocked) : !stars.length ? t('shop.needStars') : error;

  function discard() {
    setPage(null); setSelected([]); setConfirm(false); setReviewed(0); setError('');
  }
  function filter(rank) {
    if (flight.current || reviewed) return;
    discard();
    setStars(before => before.includes(rank) ? before.filter(n => n !== rank) : [...before,rank].sort());
  }
  function active() {
    const d = currentDevice.peek(), state = store.state.peek();
    return !unavailable(state,d,link.peek() === 'open') && scope(state,d,null) === context;
  }
  async function stop(error) {
    const job = flight.current;
    if (!job || job.stopping) return;
    setPending('stop');
    const confirmed = await cancel(job);
    if (flight.current !== job) return;
    flight.current = null;
    setPending(null);
    setError((error ? error + ' ' : '') + t(confirmed ? 'shop.stopped' : 'shop.stopUnknown'));
  }
  useLayoutEffect(() => {
    const leave = () => stop();
    addEventListener('pagehide', leave);
    return () => {
      removeEventListener('pagehide', leave);
      const job = flight.current;
      flight.current = null;
      if (job) cancel(job);
    };
  }, []);
  useEffect(() => {
    if (!page) return;
    const timer = setTimeout(() => { discard(); setError(t('shop.expired')); }, Math.max(0,page.until - Date.now()));
    return () => clearTimeout(timer);
  },[page]);

  async function request(action) {
    if (!ready || !active() || !stars.length || flight.current || reviewed) return;
    const sending = action === 'select';
    if (action === 'next' && (count || page?.bottom)) return;
    if (sending && (!confirm || !count)) return;
    if (action !== 'scan' && (!page || Date.now() >= page.until)) {
      discard(); setError(t('shop.expired')); return;
    }
    const args = {id:device.id, requestId:requestId()};
    if (action === 'scan') args.stars = stars;
    else args.token = page.token;
    if (sending) args.keys = picked.map(item => item.key);
    const controller = new AbortController();
    const job = {id:args.id, requestId:args.requestId, controller};
    flight.current = job;
    discard(); setPending(action);
    try {
      const reply = await call('era.shop.' + action, args, {signal:controller.signal, timeout:sending ? 120000 : 45000});
      if (flight.current !== job || job.stopping || !active()) return;
      if (reply?.state === 'cancelled') setError(t('shop.stopped'));
      else if (reply?.state === 'error') setError(reply.detail || t('shop.retry'));
      else if (sending) {
        if (reply?.state === 'review' && reply.count === count) setReviewed(count);
        else setError(t('shop.uncertain'));
      } else if (validPage(reply,stars)) setPage({...reply, until:Date.now() + PREVIEW_MS});
      else setError(t('shop.retry'));
    } catch (e) {
      if (flight.current === job && !job.stopping) await stop(errText(e));
    } finally {
      if (flight.current === job && !job.stopping) {
        flight.current = null;
        setPending(null);
      }
    }
  }

  return html`<section class="en-page sh-page">
    <div class="sh-intro">
      <div class="en-symbol"><${Icon} name="shop" size=${22} /></div>
      <div><h1>${t('shop.title')}</h1><p>${t('shop.path')}</p></div>
      ${blocked === 'shop.disconnect' && html`<a class="k-btn sh-device" href="#/devices"><${Icon} name="phone" size=${15} />
        ${t('device.connect')}</a>`}
    </div>
    <div class="sh-body">
      <div class="en-stack sh-left">
        <article class="en-card">
          <header class="en-head"><${Icon} name="star" /><h2>${t('shop.stars')}</h2></header>
          <div class="sh-stars" role="group" aria-label=${t('shop.stars')}>
            ${RARITIES.map(n => html`<label key=${n} class=${stars.includes(n) ? 'is-on' : ''}>
              <span aria-hidden="true">★${n}</span><input type="checkbox" aria-label=${t('shop.rarity',{n})}
                checked=${stars.includes(n)} disabled=${!ready || !!reviewed} onChange=${() => filter(n)} /></label>`)}
          </div>
          <p>${t('shop.scope')}</p>
          ${stars.some(n=>n>3) && html`<p class="sh-attention">${t('shop.rare')}</p>`}
          <button class="k-btn primary big sh-scan" type="button" disabled=${!ready || !stars.length || !!reviewed}
             onClick=${() => request('scan')}><${Icon} name="update" size=${16}/>${t(page ? 'shop.rescan' : 'shop.scan')}</button>
        </article>
        <article class="en-card sh-help">
          <header class="en-head"><${Icon} name="list"/><h2>${t('shop.how')}</h2></header>
          <ol>${['scanHint','selectHint','gameHint'].map((hint,i) => html`<li><i>${i+1}</i>${t('shop.' + hint)}</li>`)}</ol>
        </article>
      </div>
      <article class="en-card sh-panel" aria-busy=${busy}>
        <header class="en-head"><${Icon} name="cards"/><h2>${t('shop.items')}</h2>
          ${page && html`<span class="sh-count">${choices.length}</span><div class="en-spacer"></div>
            <span class="sh-skipped">${t('shop.skipped',{n:page.skipped})}</span>`}
        </header>
        ${choices.length ? html`<div class="sh-toolbar">
          <button type="button" class="k-btn small sh-all" onClick=${() => setSelected(count === choices.length ? [] : choices.map(item => item.key))}>
            ${t(count === choices.length ? 'shop.none' : 'shop.all')}</button>
          <span role="status">${t('shop.selected',{n:count})}</span>
          <div class="en-spacer"></div><span class="sh-skipped">${t('shop.ttl')}</span>
        </div>
        <div class="sh-list">
          ${choices.map(item => html`<${Row} key=${item.key} item=${item} checked=${selected.includes(item.key)} disabled=${!ready}
            onChange=${() => setSelected(prev => prev.includes(item.key) ? prev.filter(k=>k!==item.key) : [...prev,item.key])}/>`)}
        </div>` : html`
        <div class=${'sh-empty'+(reviewed ? ' done' : '')} role="status">
          <${Icon} name=${busy ? 'update' : reviewed ? 'brave' : notice ? 'warn' : 'cards'} size=${36}/>
          <strong>${notice || (busy ? t('shop.pending.'+pending) : reviewed ? t('shop.ready',{n:reviewed}) : page ? t('shop.empty') : t('shop.wait'))}</strong>
          ${busy && html`<button type="button" class="k-btn sh-stop" disabled=${pending === 'stop'}
            onClick=${() => stop()}>${t('shop.stop')}</button>`}
          ${reviewed ? html`<p>${t('shop.gameHint')}</p>
            <button type="button" class="k-btn sh-reset" onClick=${discard}>${t('shop.reset')}</button>`
            : !busy && !notice && html`<p>${t(page ? 'shop.emptyHint' : 'shop.scanHint')}</p>`}
        </div>`}
        ${page && html`<footer class="sh-actions">
          ${page.bottom ? html`<span>${t('shop.bottom')}</span>` : html`<button type="button" class="k-btn sh-next"
             disabled=${count > 0 || !ready} title=${count ? t('shop.finishPage') : ''} onClick=${() => request('next')}>
             ${t('shop.next')}<${Icon} name="next" size=${14} /></button>`}
          <div class="en-spacer"></div>
          <button type="button" class="k-btn primary sh-review" disabled=${!count || !ready}
            onClick=${() => setConfirm(true)}>${t('shop.review',{n:count})}</button>
        </footer>`}
      </article>
    </div>
    ${confirm && page && count > 0 && ready && html`<${Review} device=${device} items=${picked} close=${() => setConfirm(false)}
      submit=${() => request('select')}/>`}
  </section>`;
}
