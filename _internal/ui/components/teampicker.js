// The team picker (出击 and 战斗): a panel under the team's button with a search, the teams
// chosen last, then every team grouped by its quest's event or chapter (core/teampick.js).
// A row shows the team's six faces (the support marked), its name, quest and waves (and its
// server, when the teams are on more than one).
// Enter opens the first team found; the panel's foot has 新建队伍 and the folder's actions.
// With `onDelete`, each row has a delete button (shown on hover or focus) beside it, which asks
// first in DeleteTeamDialog (the pages' own 删除队伍 buttons use it too).
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { store, t } from '../core/app.js';
import { recentTeams } from '../core/current.js';
import { faceUrl, placeArt, servantOf, table } from '../core/resources.js';
import { NO_QUEST, SAME_QUEST, UNREADABLE, pickerLists } from '../core/teampick.js';
import { Icon } from './icons.js';
import { Modal } from './modal.js';
import { Pop } from './pop.js';
import { questName } from './quest.js';

function Faces({ team }) {
  const data = table(team.server ?? 'CH', Boolean(store.state.value.resources?.ok));
  const names = team.servants ?? [];
  return html`
    <span class="tp-faces" aria-hidden="true">
      ${Array.from({ length: 6 }, (_, i) => {
        const name = names[i];
        const servant = name ? servantOf(data, name) : null;
        return html`
          ${i === 3 && html`<i class="tp-faces-sep"></i>`}
          <span class="tp-face ${team.supportPlace === i + 1 ? 'is-support' : ''} ${name ? '' : 'is-empty'}">
            ${servant ? html`<img src=${faceUrl(servant, placeArt(team, i, servant))} alt="" loading="lazy" />` : name ? html`<i>${name.slice(0, 1)}</i>` : null}
          </span>`;
      })}
    </span>`;
}

// A row, with its delete button when the picker deletes (a button can't hold another: side by side).
function Item({ team, selected, onPick, onAsk, showServer }) {
  const row = html`<${Row} team=${team} selected=${selected} onPick=${onPick} showServer=${showServer} />`;
  if (!onAsk) return row;
  return html`
    <div class="tp-item">
      ${row}
      <button type="button" class="tp-del" title=${t('teams.delete')} aria-label=${`${t('teams.delete')}: ${team.name || team.file}`}
              onClick=${(e) => { e.stopPropagation(); onAsk(team); }}><${Icon} name="trash" size=${15} /></button>
    </div>`;
}

/** What a team row says under its name: its server (when asked), quest and waves. */
function aboutOf(team, showServer = false) {
  const waves = team.plan?.waves?.length ?? 0;
  const quest = team.quest ? [team.quest.spot, questName(team.quest)].filter(Boolean).join(' · ') : '';
  return [showServer && team.server ? t('server.' + team.server) : '', quest, waves ? t('teams.listWaves', { n: waves }) : t('teams.listNoPlan')]
    .filter(Boolean).join(' · ');
}

/**
 * Asks before team `team` (a summary from the teams list) is deleted: its faces, name, quest and
 * file, and that the file goes.  `onDelete(file)` once 删除 is pressed.
 */
export function DeleteTeamDialog({ team, onDelete, onClose }) {
  const go = () => { onClose(); onDelete(team.file); };
  return html`
    <${Modal} title=${t('teams.deleteTitle')} kind="error" width=${440} onClose=${onClose}
      actions=${html`<span class="grow"></span>
        <button type="button" class="btn" onClick=${onClose}>${t('run.cancel')}</button>
        <button type="button" class="btn danger td-go" onClick=${go}><${Icon} name="trash" size=${14} />${t('teams.deleteGo')}</button>`}>
      <div class="td-card">
        ${team.error ? html`<span class="td-warn-mark" aria-hidden="true">⚠</span>` : html`<${Faces} team=${team} />`}
        <div class="td-text">
          <b>${team.name || team.file}</b>
          <small>${team.error ? [team.error.where, team.error.problem].filter(Boolean).join(' · ') : aboutOf(team, true)}</small>
          <code>${team.file}</code>
        </div>
      </div>
      <p class="td-note">${t('teams.deleteNote')}</p>
    </${Modal}>`;
}

function Row({ team, selected, onPick, showServer = false }) {
  if (team.error) {
    return html`
      <button type="button" class="tp-row is-error" onClick=${() => onPick(team.file)} title=${team.error.problem || ''}>
        <span class="tp-warn" aria-hidden="true">⚠</span>
        <span class="tp-text"><b>${team.name || team.file}</b><small>${[team.error.where, team.error.problem].filter(Boolean).join(' · ')}</small></span>
      </button>`;
  }
  return html`
    <button type="button" class="tp-row ${team.file === selected ? 'is-on' : ''}" aria-current=${team.file === selected ? 'true' : null}
            onClick=${() => onPick(team.file)}>
      <${Faces} team=${team} />
      <span class="tp-text">
        <b>${team.name || team.file}</b>
        <small>${aboutOf(team, showServer)}</small>
      </span>
      ${team.file === selected && html`<span class="tp-mark" aria-hidden="true">✓</span>`}
    </button>`;
}

function Panel({ selected, onPick, onAsk, foot, close, near }) {
  const [query, setQuery] = useState('');
  const input = useRef(null);
  const listRef = useRef(null);
  useEffect(() => {
    input.current?.focus();
    // the team shown, in view
    requestAnimationFrame(() => listRef.current?.querySelector('.tp-group .tp-row.is-on')?.scrollIntoView({ block: 'center' }));
  }, []);
  const teams = store.state.value.teams ?? [];
  const { lead, recent, groups, count } = pickerLists(teams, recentTeams.value, query, near,
    store.state.value.settings?.sortied ?? {});
  // the server on each row only when the teams aren't all on one
  const showServer = new Set(teams.filter((x) => !x.error && x.server).map((x) => x.server)).size > 1;
  const pick = (file) => { close(); onPick(file); };
  // the question is a dialog over the page: the panel closes (a click on the dialog would close it anyway)
  const ask = onAsk ? (team) => { close(); onAsk(team); } : null;
  const title = (g) => (g.key === SAME_QUEST ? t('teamPick.sameQuest') : g.key === NO_QUEST ? t('teamPick.noQuest')
    : g.key === UNREADABLE ? t('teamPick.unreadable') : g.title);
  const first = lead[0]?.teams[0] ?? recent[0] ?? groups[0]?.teams[0] ?? null;
  const section = (g) => html`
    <section class="tp-group" key=${g.key}>
      <h4><span>${title(g)}</span><small>${g.teams.length}</small></h4>
      ${g.teams.map((x) => html`<${Item} key=${x.file} team=${x} selected=${selected} onPick=${pick} onAsk=${ask} showServer=${showServer} />`)}
    </section>`;
  return html`
    <div class="tp-panel" role="dialog" aria-label=${t('teams.files')}>
      <div class="tp-search">
        <input ref=${input} class="k-field" type="search" value=${query} placeholder=${t('teamPick.search')} aria-label=${t('teamPick.search')}
               onInput=${(e) => setQuery(e.currentTarget.value)}
               onKeyDown=${(e) => { if (e.key === 'Enter' && first) { e.preventDefault(); pick(first.file); } }} />
        <small>${t('teamPick.count', { n: count })}</small>
      </div>
      <div class="tp-list" ref=${listRef}>
        ${lead.map(section)}
        ${recent.length > 0 && html`
          <section class="tp-recent"><h4>${t('teamPick.recent')}</h4>
            ${recent.map((x) => html`<${Item} key=${'r' + x.file} team=${x} selected=${selected} onPick=${pick} onAsk=${ask} showServer=${showServer} />`)}
          </section>`}
        ${groups.map(section)}
        ${count === 0 && html`<p class="tp-none">${t('teamPick.none')}</p>`}
      </div>
      ${foot?.length > 0 && html`
        <div class="tp-foot">
          ${foot.map((item) => html`<button type="button" class=${'k-btn plain' + (item.danger ? ' tp-danger' : '')} disabled=${Boolean(item.disabled)}
              title=${item.title ?? null} onClick=${() => { close(); item.onClick(); }}>${item.label}</button>`)}
        </div>`}
    </div>`;
}

/**
 * The button with the team's name, and the picker under it.  `onPick(file)`: a team chosen;
 * `onDelete(file)`: a row's delete button (none without it), once DeleteTeamDialog is answered;
 * `foot`: [{label, onClick, disabled?, title?, danger?}] at the panel's foot (新建队伍, 重命名 ...); `near`: the quest of
 * the team shown, whose teams (then those with no quest) are listed first (core/teampick.js).
 */
export function TeamPicker({ label, selected, onPick, onDelete = null, foot = [], disabled = false, title = null, cls = 'k-btn pop', near = null }) {
  const [asking, setAsking] = useState(null);       // the team whose delete is being asked
  return html`
    <${Pop} label=${label} title=${title} cls=${cls} boxCls="tp-box" align="left" disabled=${disabled}>
      ${(close) => html`<${Panel} selected=${selected} onPick=${onPick} onAsk=${onDelete ? setAsking : null} foot=${foot} close=${close} near=${near} />`}
    </${Pop}>
    ${asking && html`<${DeleteTeamDialog} team=${asking} onDelete=${onDelete} onClose=${() => setAsking(null)} />`}`;
}
