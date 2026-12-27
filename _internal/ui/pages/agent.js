// AI 工具接入 (witchalice_app/agent.py, agent_setup.py, agent_links.py): other programs and AI tools control WitchGO
// over MCP or the HTTP API.  Off by default.  On the left the switch and who is connected (components/agentlight.js);
// on the right 连接 (the AI tools to add WitchGO to) or 怎么用 (what to say to them, and tips).  The page opens on
// 怎么用 when a tool is connected already.
//
// 添加 puts WitchGO into an AI tool's own MCP settings (and turns the switch on), so nobody has to copy a config;
// 复制给 AI 的配置说明 is for an AI tool that can change its settings itself; the configs to copy are under 手动配置.
import { useEffect, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { connectedAgents } from '../core/agents.js';
import { errText, run, store, t, toast } from '../core/app.js';
import { AgentCircle } from '../components/agentlight.js';
import { Line, Toggle } from '../components/rows.js';

const NEXT = { restart: 'agent.then.restart', reload: 'agent.then.reload', newChat: 'agent.then.newChat' };

function Client({ c, linked, busy, act }) {
  const name = t('agent.client.' + c.id);
  const install = () => act(async () => {
    const done = await call('agent.install', { client: c.id });
    return t(NEXT[done.then] ?? 'agent.then.reload', { name });
  });
  const remove = () => act(async () => {
    await call('agent.uninstall', { client: c.id });
    return t('agent.removed', { name });
  });
  return html`
    <${Line} label=${name} title=${c.where ?? null}>
      ${linked && html`<span class="k-pill ag-linked">${t('agent.state.on')}</span>`}
      ${!c.found && !linked && html`<small class="st-muted">${t('agent.notFound')}</small>`}
      ${c.found && c.added === 'yes' && html`${!linked && html`<span class="k-pill ok">${t('agent.added')}</span>`}
        <button type="button" class="st-delete" disabled=${busy} onClick=${() => run(remove())}>${t('agent.remove')}</button>`}
      ${c.found && c.added !== 'yes' && html`<button type="button" class="k-btn small primary" disabled=${busy}
          onClick=${() => run(install())}>${t(c.added === 'stale' ? 'agent.update' : 'agent.add')}</button>`}
    </${Line}>`;
}

function Connect({ on, linked }) {
  const [info, setInfo] = useState(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = () => call('agent.info').then(setInfo);
  useEffect(() => { run(refresh()); }, [on]);
  const act = async (fn) => {
    setBusy(true); setMsg('');
    try { setMsg(await fn()); } catch (e) { setMsg(errText(e)); }
    finally { setBusy(false); await refresh(); }
  };
  const copy = (text, done = 'agent.copied') => act(async () => {
    await navigator.clipboard.writeText(text);
    return t(done);
  });
  // the AI sets itself up from it, so access is turned on with it, as 添加 does
  const copyPrompt = () => act(async () => {
    if (!on) await call('settings.update', { agentApi: true });
    await navigator.clipboard.writeText(info.prompt);
    return t('agent.promptCopied');
  });
  const mcpJson = (server) => JSON.stringify({ mcpServers: { fgo_new_era: server } }, null, 2);
  return html`
    <section class="k-card">
      <header><h2>${t('agent.sec.tools')}</h2></header>
      <p class="k-note">${t('agent.addHint')}</p>
      <div class="ag-rows">
        ${(info?.clients ?? []).map((c) => html`<${Client} key=${c.id} c=${c} busy=${busy} act=${act}
            linked=${linked.some((a) => a.client === c.id)} />`)}
        <${Line} label=${t('agent.other')}>
          <button type="button" class="k-btn small" disabled=${busy || !info?.prompt}
                  onClick=${() => run(copyPrompt())}>${t('agent.copyPrompt')}</button>
        </${Line}>
      </div>
      <p class="k-note">${t('agent.promptHint')}</p>
      ${msg && html`<p class="st-msg" role="status">${msg}</p>`}
      ${on && info?.enabled && html`
        <details class="st-manual">
          <summary>${t('agent.manual')}</summary>
          <${Line} label=${t('agent.mcp')}><span class="k-num st-code">${info.mcp}</span></${Line}>
          ${!info.onFixedPort && html`<p class="k-note is-warn">${t('agent.portNote', { port: info.port, fixed: info.fixedPort })}</p>`}
          <div class="st-actions">
            <button type="button" class="k-btn small" onClick=${() => run(copy(mcpJson(info.stdio)))}>${t('agent.copyStdio')}</button>
            <button type="button" class="k-btn small" onClick=${() => run(copy(mcpJson(info.http)))}>${t('agent.copyHttp')}</button>
            <button type="button" class="k-btn small plain" onClick=${() => run(copy(info.token))}>${t('agent.copyToken')}</button>
          </div>
          <p class="k-note">${t('agent.hint', { file: info.file })}</p>
        </details>`}
    </section>`;
}

// what a user may say, by what they want: agent.say.<key>, and .1, .2 ... under it
const SAY = { farm: 3, find: 2, copy: 2, bond: 2, help: 3 };
const TIPS = 6;
const upTo = (n) => Array.from({ length: n }, (_, i) => i + 1);

function Guide() {
  const copy = (text) => run(navigator.clipboard.writeText(text).then(() => toast(t('agent.say.copied'))));
  return html`
    <section class="k-card">
      <header><h2>${t('agent.sec.start')}</h2></header>
      <ol class="ag-steps">
        ${upTo(3).map((n) => html`<li><b>${t('agent.start.' + n)}</b><p>${t(`agent.start.${n}.text`)}</p></li>`)}
      </ol>
    </section>
    <section class="k-card">
      <header><h2>${t('agent.sec.say')}</h2><small>${t('agent.say.hint')}</small></header>
      ${Object.entries(SAY).map(([key, n]) => html`
        <div class="ag-say">
          <span>${t('agent.say.' + key)}</span>
          <div>${upTo(n).map((i) => {
            const text = t(`agent.say.${key}.${i}`);
            return html`<button type="button" class="k-btn small" onClick=${() => copy(text)}>${text}</button>`;
          })}</div>
        </div>`)}
    </section>
    <section class="k-card">
      <header><h2>${t('agent.sec.tips')}</h2></header>
      <ul class="ag-tips">${upTo(TIPS).map((n) => html`<li>${t('agent.tip.' + n)}</li>`)}</ul>
    </section>`;
}

const VIEWS = { connect: Connect, guide: Guide };

export function AgentPage() {
  const on = store.state.value.settings.agentApi === true;
  const linked = connectedAgents(store.state.value, t);
  const [view, setView] = useState(() => (linked.length ? 'guide' : 'connect'));
  const state = !on ? 'off' : linked.length ? 'on' : 'waiting';
  const View = VIEWS[view];
  return html`
    <section class="page k-page st ag is-enter">
      <header class="k-bar">
        <h1>${t('nav.agent')}</h1>
        <small>${t('agent.local')}</small>
        <span class="k-grow"></span>
        <div class="k-seg" role="group" aria-label=${t('agent.view')}>
          ${Object.keys(VIEWS).map((v) => html`<button type="button" class=${view === v ? 'is-on' : ''} aria-pressed=${String(view === v)}
              onClick=${() => setView(v)}>${t('agent.view.' + v)}</button>`)}
        </div>
      </header>
      <div class="ag-body">
        <section class=${`k-card ag-link is-${state}`}>
          <${AgentCircle} state=${state} names=${linked.map((a) => a.name)} />
          <div class="ag-state" role="status">
            <h2>${t('agent.state.' + state)}</h2>
            ${linked.length > 0 && html`<p class="ag-names">${linked.map((a) => html`<span class="k-pill ag-linked" key=${a.name}>${a.name}</span>`)}</p>`}
            <p>${t(`agent.state.${state}Hint`)}</p>
          </div>
          <div class="ag-switch">
            <${Toggle} value=${on} onChange=${(v) => run(call('settings.update', { agentApi: v }))} label=${t('agent.on')} />
            <p class="k-note">${t('agent.onHint')}</p>
          </div>
        </section>
        <div class="ag-side" key=${view}><${View} on=${on} linked=${linked} /></div>
      </div>
    </section>`;
}
