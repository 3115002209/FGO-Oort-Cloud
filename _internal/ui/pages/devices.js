// Device connections and explicitly requested single captures.
import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { run, store, t } from '../core/app.js';
import { chooseDevice, currentDevice, deviceState } from '../core/current.js';
import { ScreenSelect, ServerSelect } from '../components/labels.js';
import { MenuButton } from '../components/menu.js';
import { StartGame } from '../components/startgame.js';

// What the last search couldn't look at, per source (not program state: only this page shows it).
const problems = signal([]);

function find() {
  run(call('devices.find').then((res) => { problems.value = res.problems ?? []; }));
}

const taskBusy = (d) => ['preparing', 'running', 'stopping'].includes(d?.task?.status);

// The last server and screen picked for a capture, kept for the next one
// (per window: nothing breaks if the browser storage is unavailable).
const LABELS_KEY = 'witchalice.captureLabels';
function savedLabels() {
  try { return JSON.parse(localStorage.getItem(LABELS_KEY)) ?? {}; } catch { return {}; }
}
const labels = signal(savedLabels());
function setLabels(changes) {
  labels.value = { ...labels.value, ...changes };
  try { localStorage.setItem(LABELS_KEY, JSON.stringify(labels.value)); } catch { /* not kept */ }
}

const supportReady = d => d?.status === 'connected' && !taskBusy(d) && !d.route && !d.busy;
const supportMessages = {
  end:'已到列表末尾，未找到符合条件的助战。',
  busy:'设备正在执行其他操作，请在空闲后重试。',
  screen:'请打开国服助战列表，并切换到技能显示。',
  changed:'列表或职阶已变化，请从当前页面重新查找。',
  uncertain:'无法确认助战信息，已停止翻页。',
  server:'速查仅支持国服，请检查当前区服。',
};

function waitForRefresh(ms, signal) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, {once:true});
  });
}

function VisibleRows({ page }) {
  const rows = page.rows ?? [];
  const value = (n, limit) => Number.isInteger(n) && n > 0 && n <= limit ? n : '—';
  return html`<section class="dv-visible" role="status" aria-live="polite">
    ${page.message && html`<p>${page.message}</p>`}
    ${rows.length > 0 && html`<ol aria-label="当前可见助战">${rows.map((row,i)=>{
      const key = 'profile.cls.' + row.cls;
      const cls = row.cls ? (t(key)!==key ? t(key) : row.cls) : '未知职阶';
      const exact = row.level === 120 && row.np === 5;
      const skills = [0,1,2].map((k)=>value(row.skills?.[k],10)).join(' / ');
      return html`<li key=${i} class=${exact ? 'is-exact' : ''}>
        <div><b>${i+1} · ${row.name || '未识别从者'}</b><small>${cls}</small>
          ${row.grand === true && html`<em>冠位</em>`}
          ${row.partial && html`<small>部分可见</small>`}</div>
        <div><span>等级 ${value(row.level,120)}</span><span>宝具 ${value(row.np,5)}</span><span>技能 ${skills}</span></div>
      </li>`;
    })}</ol>`}
  </section>`;
}

function SupportSearch({ device, accountId }) {
  const active = useRef(null);
  const reader = useRef(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState({});
  const [page, setPage] = useState(null);
  const stop = () => {
    if (reader.current) {
      reader.current.abort();
      reader.current = null;
      setPage(null);
    }
    if (!active.current) return;
    active.current.abort();
    setResult(old => ({state:'stopped', message:'已停止查找。', steps:old.steps, refreshes:old.refreshes}));
  };
  useEffect(() => {
    const hidden = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', stop);
    window.addEventListener('hashchange', stop);
    return () => {
      active.current?.abort();
      active.current = null;
      reader.current?.abort();
      reader.current = null;
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('hashchange', stop);
    };
  }, [device.id, accountId]);

  async function readPage() {
    if (reader.current || active.current || document.hidden || !supportReady(device)) return;
    const job = new AbortController();
    const hash = location.hash;
    const valid = () => reader.current === job && !job.signal.aborted && !document.hidden &&
      location.hash === hash && currentDevice.value?.id === device.id && supportReady(currentDevice.value) &&
      store.state.peek()?.accounts?.activeId === accountId;
    reader.current = job;
    setPage({pending:true, message:'正在识别当前可见助战…'});
    try {
      const reply = await call('era.support.page', {id:device.id}, {timeout:12000, signal:job.signal});
      if (!valid()) return;
      const rows = reply?.state === 'ok' && Array.isArray(reply.rows)
        ? reply.rows.filter((row)=>row && typeof row === 'object').slice(0,4) : [];
      const message = rows.length ? '当前可见 ' + rows.length + ' 行，— 表示未识别。'
        : supportMessages[reply?.state] || '没有识别到可见行，请在列表静止后重试。';
      setPage({rows,message});
    } catch {
      if (valid()) setPage({message:'本次读取失败，请确认设备和助战列表。'});
    } finally {
      if (reader.current === job) reader.current = null;
    }
  }

  async function search(cursor) {
    if (active.current || reader.current || document.hidden || !supportReady(device)) return;
    setPage(null);
    const job = new AbortController();
    const hash = location.hash;
    const progress = {steps:cursor ? result.steps : 0, refreshes:cursor ? result.refreshes : 0};
    const valid = () => {
      const current = currentDevice.value;
      return active.current === job && !job.signal.aborted && !document.hidden && location.hash === hash
        && current?.id === device.id && supportReady(current) && store.state.peek()?.accounts?.activeId === accountId;
    };
    active.current = job;
    setRunning(true);
    setResult({...progress, message:'正在检查当前助战列表…'});
    try {
      while (valid()) {
        const args = cursor ? { id:device.id, cursor } : { id:device.id };
        const reply = await call('era.support120', args, {timeout:16000, signal:job.signal});
        if (!valid()) return;
        const next = typeof reply?.cursor === 'string' && reply.cursor ? reply.cursor : null;
        for (const key of ['steps','refreshes']) {
          if (Number.isSafeInteger(reply?.[key]) && reply[key]>=0) progress[key] = reply[key];
        }
        if (reply?.state === 'more' && next) {
          cursor = next;
          setResult({...progress, message:'正在向下查找…'});
          continue;
        }
        if (reply?.state === 'cooldown' && next && Number.isFinite(reply.waitMs)
            && reply.waitMs > 0 && reply.waitMs <= 2147483647) {
          cursor = next;
          setResult({...progress, state:'cooldown',
            message:'列表更新冷却中，约 ' + Math.ceil(reply.waitMs/1000) + ' 秒后继续。'});
          await waitForRefresh(reply.waitMs, job.signal);
          continue;
        }
        const hits = Array.isArray(reply?.matches) ? reply.matches.filter(m =>
          m?.level === 120 && m.np === 5 && Number.isFinite(m.y) && m.y >= 0 && m.y <= 1080) : [];
        if (reply?.state === 'found' && hits.length) {
          setResult({...progress, state:'found', hits, cursor:next, message:'已找到 ' + hits.length + ' 位，停在当前页。'});
        } else {
          const state = reply?.state;
          setResult({...progress, state, message:supportMessages[state] || supportMessages.uncertain});
        }
        return;
      }
    } catch (e) {
      if (valid()) setResult({...progress,state:'error',message:'查找失败，已停止查找。' + (e.detail || e.message || '')});
    } finally {
      if (active.current === job) {
        active.current = null;
        setRunning(false);
      }
    }
  }

  return html`
    <section class="k-card dv-form dv-support">
      <header><h2 class="k-grow">120 级宝五速查</h2>
        ${!page && result.steps != null && html`<small>已翻动 ${result.steps} 次</small>`}</header>
      <p class="k-note">在国服助战列表显示技能，向下查找当前职阶，找到即停。到末尾自动更新列表，次数不限。不选人或出击。</p>
      <p class="k-note">读整屏只读一次当前可见行，不翻页、不选人，不记录玩家信息。</p>
      ${page && html`<${VisibleRows} page=${page}/>`}
      ${!page && result.message && html`<div class="dv-search-result" role="status" data-state=${result.state}>
        <strong>列表已更新 ${result.refreshes ?? 0} 次</strong><br />
        ${result.message}
        ${result.hits?.map(m=>html`<div class="dv-match">
          <b>${m.name || '助战从者'}${m.grand ? ' · 冠位' : ''}</b>
          <span>${m.y < 360 ? '上部' : m.y < 720 ? '中部' : '下部'} · 120 级 · 宝具 5</span>
          <small>技能 ${Array.isArray(m.skills) && m.skills.length === 3 ? m.skills.join(' / ') : '未识别'}</small>
        </div>`)}
      </div>`}
      ${running ? html`<button type="button" class="k-btn dv-wide" disabled=${result.state==='stopped'} onClick=${stop}>停止</button>`
        : html`<div class="dv-lookup-actions">
          <button type="button" class="k-btn primary" disabled=${page?.pending} onClick=${()=>search(result.cursor)}>
            ${result.cursor ? '继续找' : '开始查找'}</button>
          <button type="button" class="k-btn dv-read-page" disabled=${page?.pending} onClick=${readPage}>读整屏</button>
        </div>`}
    </section>`;
}

function CaptureCard({ device }) {
  const lib = store.state.value.library;
  const server = lib.servers.includes(labels.value.server) ? labels.value.server : lib.servers[0];
  const screen = lib.screens.includes(labels.value.screen) ? labels.value.screen : lib.screens[0];
  const [note, setNote] = useState('');
  const [sent, setSent] = useState(false);
  const [saving, setSaving] = useState(false);
  const save = () => {
    if (saving || taskBusy(device) || device.status !== 'connected') return;
    setSaving(true);
    run(call('device.capture', { id: device.id, server, screen, note })
      .then(() => { setNote(''); setSent(true); setTimeout(() => setSent(false), 2000); })
      .finally(() => setSaving(false)));
  };
  return html`
    <section class="k-card dv-form">
      <header><h2 class="k-grow">${t('connect.captures')}</h2>${sent && html`<small role="status">${t('capture.saved')}</small>`}</header>
      <div class="dv-pair">
        <label class="dv-path"><span>${t('capture.server')}</span>
          <${ServerSelect} className="k-field" value=${server} servers=${lib.servers} onChange=${(v) => setLabels({ server: v })} />
        </label>
        <label class="dv-path"><span>${t('capture.screen')}</span>
          <${ScreenSelect} className="k-field" value=${screen} screens=${lib.screens} onChange=${(v) => setLabels({ screen: v })} />
        </label>
      </div>
      <label class="dv-path"><span>${t('capture.note')}</span>
        <input class="k-field" type="text" value=${note} maxlength="200" disabled=${saving}
               onInput=${(e) => setNote(e.currentTarget.value)} />
      </label>
      <button type="button" class="k-btn primary dv-wide" disabled=${saving} aria-busy=${String(saving)} onClick=${save}>${t('capture.save')}</button>
    </section>`;
}

function Problems() {
  if (!problems.value.length) return null;
  return html`
    <ul class="dv-problems">
      ${problems.value.map((p) => html`
        <li><b>${t('device.kind.' + p.kind)}</b> ${t(p.key)}${p.detail ? html` <small>${p.detail}</small>` : null}</li>`)}
    </ul>`;
}

function InstallCard() {
  const [shown, setOpen] = useState(true);
  const saved = store.state.value.connections ?? {};
  const [mumu, setMumu] = useState(saved.mumuPath ?? '');
  const [ld, setLd] = useState(saved.ldplayerPath ?? '');
  const savedAdb = (saved.adbAddresses ?? []).join(', ');
  const [adbs, setAdbs] = useState(savedAdb);
  const changed = mumu !== (saved.mumuPath ?? '') || ld !== (saved.ldplayerPath ?? '') || adbs !== savedAdb;
  const save = () => run(call('connections.update', {
    mumuPath: mumu, ldplayerPath: ld, adbAddresses: adbs.split(/[\s,，;；]+/).filter(Boolean),
  }).then(find));
  const path = (label, value, set, placeholder = t('connections.auto'), title = undefined) => html`
    <label class="dv-path" title=${title}><span>${label}</span>
      <input class="k-field" type="text" value=${value} placeholder=${placeholder} spellcheck="false" onInput=${(e) => set(e.currentTarget.value)} />
    </label>`;
  return html`
    <section class=${'k-card dv-form' + (shown ? '' : ' is-folded')}>
      <header>
        <button type="button" class="dv-fold k-grow" aria-expanded=${String(shown)} onClick=${() => setOpen(!shown)}><h2>${t('connections.title')}</h2></button>
        ${shown && html`<button type="button" class="k-btn small primary" disabled=${!changed} onClick=${save}>${t('connections.save')}</button>`}
      </header>
      ${shown && html`
      <p class="k-note">${t('connections.hint')}</p>
      ${path(t('device.kind.mumu'), mumu, setMumu)}
      ${path(t('device.kind.ldplayer'), ld, setLd)}
      ${path(t('connections.adbAddresses'), adbs, setAdbs, '192.168.1.5:5555', t('connections.adbAddressesHint'))}
      <${Problems} />
      <label class="k-sw dv-line" title=${t('connections.autoConnectHint')}>
        <span class="k-grow">${t('connections.autoConnect')}</span>
        <input type="checkbox" checked=${Boolean(saved.autoConnect)}
               onChange=${(e) => run(call('connections.update', { autoConnect: e.currentTarget.checked }))} /><i></i>
      </label>`}
    </section>`;
}

export function DevicesPage() {
  const devices = store.state.value.devices;
  const d = currentDevice.value;
  const connected = d?.status === 'connected';
  const busy = taskBusy(d);
  const canCapture = connected && !busy;
  const state = d ? deviceState(d) : null;
  const act = (name) => run(call(name, { id: d.id }));
  return html`
    <section class="page k-page dv is-enter">
      <header class="k-bar">
        <h1>${t('devices.title')}</h1>
        ${d && html`
          <${MenuButton} className="k-btn pop" title=${t('tab.devices')}
            items=${devices.map((x) => ({ label: x.name, mark: x.id === d.id ? '✓' : '', onClick: () => chooseDevice(x.id) }))}>${d.name}</${MenuButton}>
          <span class=${'k-pill' + (connected ? ' ok' : d.status === 'error' ? ' bad' : '')}>${t(state.key)}</span>
          <small>${t('device.kind.' + d.kind)}${d.size ? ` · ${d.size[0]}×${d.size[1]}` : ''}</small>`}
        ${busy && html`<a class="k-btn plain" href="#/run">${t('connect.taskRunning')}</a>`}
        <span class="k-grow"></span>
        <button type="button" class="k-btn plain" title=${t('connect.findHint')} onClick=${find}>${t('devices.find')}</button>
        <${StartGame} key=${d?.id} d=${d} />
        ${d && (connected
          ? html`<button type="button" class="k-btn" onClick=${() => act('device.disconnect')}>${t('device.disconnect')}</button>`
          : html`<button type="button" class="k-btn primary" disabled=${d.status === 'connecting'} onClick=${() => act('device.connect')}>${t('device.connect')}</button>`)}
      </header>
      <div class="dv-body">
        ${d?.error && html`<p class="dv-error" role="alert">${t(d.error.key)}${d.error.detail ? html`<small>${d.error.detail}</small>` : null}</p>`}
        ${!d && html`<p class="dv-empty">${t('devices.none')} <small>${t('connect.findHint')}</small></p>`}
        <div class=${'dv-panels' + (canCapture ? ' has-capture' : '')}>
          <${InstallCard} />
          ${canCapture && html`<div class="dv-side" key=${d.id}>
            <${CaptureCard} key=${d.id} device=${d} />
          </div>`}
        </div>
      </div>
    </section>`;
}
