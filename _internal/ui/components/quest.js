// 关卡 (关卡导航): which quest a team goes to when its task starts outside the
// quest.  Chosen from Atlas Academy's data (主线 / 活动 / 常驻, 未实装: JP's not here yet, then the war's
// quests that can be repeated), and/or a recorded route: the route is recorded
// here by tapping and dragging on single captures from the home screen to the
// quest, and is replayed first; the way from the data is taken when there is
// no route or replaying it fails.
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { keep, recall } from '../core/remember.js';
import { notice, run, t } from '../core/app.js';
import { Modal } from './modal.js';
import { AtlasUpdate, NOT_DOWNLOADED, finishedDownload } from './atlas.js';
import { RouteSnapshot } from './screen.js';
import { pillarClass } from '../core/sim/pillar.js';

const TABS = ['main', 'events', 'past', 'upcoming', 'future', 'other'];
const SOMETIMES = new Set(['past', 'upcoming', 'future']);   // shown only when Atlas lists some
const HINTS = { past: 'quest.pastHint', upcoming: 'quest.upcomingHint', future: 'quest.futureHint' };
const KEY = 'witchalice.questPicker';                   // {server: {tab, war, filter}}: the page last shown, opened there again

const dateOf = (t) => (t ? new Date(t * 1000).toLocaleDateString() : '');

/** A pillar quest's enemy class in the page's language (终章柱子战: 狂阶 ... 伪装者), else ''. */
export function questClass(q) {
  const cls = pillarClass(q);
  return cls ? t('profile.cls.' + cls) : '';
}

/** A quest's name, with its enemy class after it for a 终章 pillar quest (スパイラル・レイザー 追憶戦ζ（杀阶）). */
export function questName(q) {
  const cls = questClass(q);
  return cls && q.name ? t('quest.withClass', { name: q.name, cls }) : q?.name ?? '';
}

export function questText(q) {
  if (!q) return '';
  const parts = [q.warName, q.spot, questName(q)].filter(Boolean);
  return (parts.length ? parts.join(' · ') : q.route) + (q.ap != null ? ` (AP ${q.ap})` : '');
}

/** A quest in a few words: its spot and name, and AP. */
export function shortText(q) {
  return [q.spot, questName(q)].filter(Boolean).join(' · ') + (q.ap != null ? ` AP${q.ap}` : '') || q.route;
}

export function QuestDialog({ team, device, onPick, onClose }) {
  const server = team.server;
  const current = team.quest ?? null;
  const [last] = useState(() => recall(KEY, {})[server] ?? {});
  const [tab, setTab] = useState(TABS.includes(last.tab) ? last.tab : 'main');
  const [wars, setWars] = useState(null);
  const [war, setWar] = useState(null);           // {id, name, quests} of the war opened
  const [warId, setWarId] = useState(last.war ?? null);   // the war chosen (kept even when it couldn't be read)
  const [filter, setFilter] = useState(typeof last.filter === 'string' ? last.filter : '');
  const [routes, setRoutes] = useState([]);
  const [recording, setRecording] = useState(null);
  const canRecord = device?.status === 'connected'
    && !['preparing', 'running', 'stopping'].includes(device.task?.status);
  const recordingHere = recording !== null && canRecord && device.id === recording;
  useEffect(() => {
    if (recording !== null && !recordingHere) setRecording(null);
  }, [recording, recordingHere]);
  const [managing, setManaging] = useState(false);
  const [error, setError] = useState(null);
  const [failedWar, setFailedWar] = useState(null);   // the war that wasn't downloaded, opened again after 下载关卡数据
  const loadRoutes = () => call('routes.list').then((r) => setRoutes(r.routes.filter((x) => !x.server || x.server === server)));
  const loadWars = () => call('quests.wars', { server }).then(setWars).catch((e) => setError(e));
  useEffect(() => {
    loadWars();
    loadRoutes().catch(() => setRoutes([]));
  }, [server]);
  const openWar = (id) => {
    setError(null);
    setWarId(id);
    setWar({ id, loading: true });
    call('quests.war', { server, war: id }).then(setWar)
      .catch((e) => { setWar(null); setError(e); setFailedWar(e.key === NOT_DOWNLOADED ? id : null); });
  };
  // the page shown last: its war opened again once the list is in, on the tab that has it now
  // (an event that has ended moves to 往期); one no longer listed leaves its tab without a war
  const restored = useRef(false);
  const warList = useRef(null);
  useEffect(() => {
    if (!wars || restored.current) return;
    restored.current = true;
    if (warId == null) return;
    const at = wars[tab]?.some((w) => w.id === warId) ? tab : TABS.find((k) => wars[k]?.some((w) => w.id === warId));
    if (!at) { setWarId(null); return; }
    setTab(at);
    openWar(warId);
    requestAnimationFrame(() => warList.current?.querySelector('.quest-item.is-on')?.scrollIntoView({ block: 'center' }));
  }, [wars]);
  useEffect(() => {
    keep(KEY, { ...recall(KEY, {}), [server]: { tab, war: warId, filter } });
  }, [server, tab, warId, filter]);
  // 下载关卡数据 (here, at the bottom: the app reads quests only as downloaded) pressed here or anywhere has ended: the
  // lists read again (a war opened today, a class JP has first) and the war open, or the one that wasn't downloaded
  const downloaded = finishedDownload(server);
  useEffect(() => {
    if (!downloaded) return;
    setError(null);
    loadWars();
    const again = failedWar ?? warId;
    if (again != null) openWar(again);
  }, [downloaded]);
  const route = current?.route ?? null;
  const pickQuest = (q) => onPick({ war: war.id, id: q.id, name: q.name, warName: war.name, spot: q.spot, ap: q.ap ?? undefined,
                                    route: route ?? undefined });
  const setRoute = (name) => onPick(current?.id ? { ...current, route: name || undefined }
                                                : name ? { route: name, name } : null);
  const words = filter.trim().toLowerCase();
  const list = (wars?.[tab] ?? []).filter((w) => !words || w.name.toLowerCase().includes(words));
  if (recordingHere) {
    return html`<${RouteRecorder} device=${device} server=${server} onClose=${() => setRecording(null)}
      onSaved=${(name) => { setRecording(null); loadRoutes(); setRoute(name); }} />`;
  }
  return html`
    <${Modal} title=${t('quest.title')} onClose=${onClose} width=${820}
      actions=${html`
        <button type="button" class="btn" disabled=${!current} onClick=${() => onPick(null)}>${t('quest.clear')}</button>
        <${AtlasUpdate} server=${server} primary=${error?.key === NOT_DOWNLOADED} />
        <span class="grow"></span>
        <button type="button" class="btn" onClick=${onClose}>${t('bond.close')}</button>`}>
      <p class="hint">${t('quest.hint')}</p>
      ${current && html`<p class="quest-now"><span class="bar-label">${t('quest.now')}</span> <b>${questText(current)}</b></p>`}
      <div class="quest-pick">
        <div class="quest-wars">
          <div class="seg" role="tablist">
            ${TABS.filter((k) => !SOMETIMES.has(k) || wars?.[k]?.length || tab === k).map((k) => html`<button type="button" role="tab" class=${'seg-btn' + (tab === k ? ' is-on' : '')}
                aria-selected=${String(tab === k)} onClick=${() => { setTab(k); setWar(null); setWarId(null); }}>${t('quest.tab.' + k)}</button>`)}
          </div>
          <input class="field" type="search" placeholder=${t('quest.search')} value=${filter} onInput=${(e) => setFilter(e.currentTarget.value)} />
          <ul class="quest-list" ref=${warList}>
            ${!wars && !error && html`<li class="muted">${t('quest.loading')}</li>`}
            ${wars && !list.length && html`<li class="muted">${t('quest.noWars')}</li>`}
            ${list.map((w) => html`<li><button type="button" class=${'quest-item' + (warId === w.id ? ' is-on' : '')}
                onClick=${() => openWar(w.id)}>${w.name}${(w.ended || w.starts) && html` <span class="muted">${w.ended
                  ? t('quest.ended', { date: dateOf(w.ended) })
                  : t(tab === 'future' ? 'quest.onJp' : 'quest.starts', { date: dateOf(w.starts) })}</span>`}</button></li>`)}
          </ul>
        </div>
        <div class="quest-quests">
          ${error && html`<p class="err-text" title=${error.detail ?? ''}>${t(error.key ?? 'error.quest.atlas')}</p>`}
          ${!war && !error && html`<p class="muted">${t('quest.chooseWar')}</p>`}
          ${war?.loading && html`<p class="muted">${t('quest.loading')}</p>`}
          ${war && !war.loading && (SOMETIMES.has(tab) || war.future) && html`<p class="hint">${t(HINTS[war.future ? 'future' : tab])}</p>`}
          ${war && !war.loading && !war.quests.length && html`<p class="muted">${t('quest.noQuests')}</p>`}
          ${war && !war.loading && war.routeOnly && html`<p class="hint is-warn">${t('quest.routeOnly')}</p>`}
          ${war && !war.loading && !war.map && !war.routeOnly && war.quests.length > 0 && html`<p class="hint">${t('quest.noMap')}</p>`}
          <ul class="quest-list">
            ${(war?.quests ?? []).map((q) => html`<li><button type="button"
                class=${'quest-item' + (current?.id === q.id ? ' is-on' : '')} onClick=${() => pickQuest(q)}>
              <span class="muted">${q.spot}</span> <b>${q.name}</b>${questClass(q) && html` <span class="quest-class">${questClass(q)}</span>`}${q.ap != null && html` <em>AP ${q.ap}</em>`}
              ${q.days && html` <span class="muted">${t('quest.days', { days: q.days.map((d) => t('quest.day.' + d)).join(t('quest.daySep')) })}</span>`}
              ${q.row == null ? html` <span class="muted">${t('quest.notToday')}</span>`
                : q.rows > 1 && html` <span class="muted">${t('quest.row', { n: q.row + 1, of: q.rows })}</span>`}
            </button></li>`)}
          </ul>
        </div>
      </div>
      <div class="quest-route">
        <span class="bar-label">${t('quest.route')}</span>
        <select class="field" value=${route ?? ''} onChange=${(e) => setRoute(e.currentTarget.value)}>
          <option value="">${t('quest.noRoute')}</option>
          ${routes.map((r) => html`<option value=${r.name}>${r.name} (${t('quest.steps', { n: r.steps })})</option>`)}
        </select>
        <button type="button" class="btn pill small" disabled=${!canRecord}
                title=${device?.status === 'connected' ? t('quest.recordHint') : t('run.notConnected')}
                onClick=${() => setRecording(device.id)}>${t('quest.record')}</button>
        <button type="button" class=${'btn pill small' + (managing ? ' is-on' : '')} disabled=${!routes.length}
                aria-expanded=${String(managing)} onClick=${() => setManaging(!managing)}>${t('quest.manageRoutes')}</button>
      </div>
      ${managing && html`<${RouteList} routes=${routes} onChanged=${loadRoutes} />`}
      <p class="hint">${t('quest.routeHint')}</p>
    </${Modal}>`;
}

// The recorded routes, each renamed or deleted here; the teams going by one follow
// (renamed with it, or left without it: the program changes their files).
function RouteList({ routes, onChanged }) {
  const box = useRef(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, []);   // opened: in view
  const [editing, setEditing] = useState(null);   // {name, to} of the route being renamed
  const [deleting, setDeleting] = useState(null); // the route asked about once
  const [teams, setTeams] = useState(null);       // the team files the last change also changed
  const done = (r) => {
    setEditing(null); setDeleting(null); setTeams(r?.teams?.length ? r.teams : null);
    return onChanged();
  };
  const rename = () => {
    const to = editing.to.trim();
    if (!to || to === editing.name) { setEditing(null); return; }
    run(call('routes.rename', { name: editing.name, to }).then(done));
  };
  return html`
    ${teams && html`<p class="hint">${t('quest.routeTeams', { teams: teams.map((f) => f.replace(/\.json$/i, '')).join('、') })}</p>`}
    <ul class="quest-routes" ref=${box}>
      ${routes.map((r) => html`<li key=${r.name}>
        ${editing?.name === r.name
          ? html`<input class="field" value=${editing.to} aria-label=${t('quest.routeName')}
                   ref=${(el) => el && !el.dataset.focused && (el.dataset.focused = '1', el.focus(), el.select())}
                   onInput=${(e) => setEditing({ ...editing, to: e.currentTarget.value })}
                   onKeyDown=${(e) => { if (e.key === 'Enter') rename(); else if (e.key === 'Escape') setEditing(null); }} />
                 <button type="button" class="btn small primary" onClick=${rename}>${t('run.ok')}</button>
                 <button type="button" class="btn small" onClick=${() => setEditing(null)}>${t('run.cancel')}</button>`
          : html`<b>${r.name}</b> <span class="muted">${t('quest.steps', { n: r.steps })}</span>
                 <span class="grow"></span>
                 ${deleting === r.name
                   ? html`<span class="err-text">${t('quest.deleteRouteAsk')}</span>
                          <button type="button" class="btn small danger" onClick=${() => run(call('routes.delete', { name: r.name }).then(done))}>${t('quest.deleteRoute')}</button>
                          <button type="button" class="btn small" onClick=${() => setDeleting(null)}>${t('run.cancel')}</button>`
                   : html`<button type="button" class="btn small" onClick=${() => { setDeleting(null); setEditing({ name: r.name, to: r.name }); }}>${t('quest.renameRoute')}</button>
                          <button type="button" class="btn small" onClick=${() => { setEditing(null); setDeleting(r.name); }}>${t('quest.deleteRoute')}</button>`}`}
      </li>`)}
    </ul>`;
}

// A route starts before any screenshot. Finish with a tap on the quest.
function RouteRecorder({ device, server, onSaved, onClose }) {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(null);     // the name being saved, until the device says how it went
  const state = device.route;
  const [ready, setReady] = useState(false);
  const [inputBusy, setInputBusy] = useState(false);
  const canEdit = ready && !inputBusy && !saving;
  useEffect(() => {
    if (saving && !state) onSaved(saving);
    else if (saving && state?.error) setSaving(null);
  }, [saving, state]);
  useEffect(() => {
    let active = true;
    const start = call('route.start', { id: device.id });
    run(start.then(() => { if (active) setReady(true); }).catch((error) => {
      if (active) onClose();
      throw error;
    }));
    return () => {
      active = false;
      start.then(() => call('route.cancel', { id: device.id })).catch(() => {});
    };
  }, [device.id]);
  const undo = () => {
    if (!canEdit || !state?.steps) return;
    setReady(false);
    run(call('route.undo', { id: device.id }).finally(() => setReady(true)));
  };
  const save = () => {
    if (!canEdit || !state?.taps) return;
    const n = name.trim();
    if (!n) { notice.value = { key: 'error.route.name' }; return; }
    setReady(false);
    call('route.save', { id: device.id, name: n, server }).then(() => setSaving(n))
      .catch((e) => { notice.value = { key: e.key ?? 'error.route.save', detail: e.detail }; })
      .finally(() => setReady(true));
  };
  return html`
    <${Modal} title=${t('quest.recordTitle')} onClose=${onClose} width=${900}
      actions=${html`
        <span class="muted">${t('quest.steps', { n: state?.steps ?? 0 })}</span>
        ${state?.error && html`<span class="err-text" title=${state.error.detail ?? ''}>${t(state.error.key)}</span>`}
        <span class="grow"></span>
        <button type="button" class="btn" disabled=${!canEdit || !state?.steps} onClick=${undo}>${t('quest.undo')}</button>
        <input class="field" placeholder=${t('quest.routeName')} value=${name} onInput=${(e) => setName(e.currentTarget.value)} />
        <button type="button" class="btn primary" disabled=${!canEdit || !state?.taps} onClick=${save}>${t('quest.save')}</button>`}>
      <p class="hint">${t('quest.recordSteps')}</p>
      ${ready && !saving && html`<${RouteSnapshot} key=${device.id} device=${device} onBusy=${setInputBusy} />`}
    </${Modal}>`;
}
