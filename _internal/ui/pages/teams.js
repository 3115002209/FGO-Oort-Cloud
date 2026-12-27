// 战斗: make and edit team files without touching JSON; most of the page is
// the battle plan (components/battle.js).  In the new look (styles/kit.css,
// styles/plan.css) the page is one tool bar over the plan:
//
//   the team menu  every team file by name (a file that doesn't read is
//                  marked and says why), 新建队伍, the folder and 重新载入
//   the bar        whether the team is saved, and 撤销; then the plan's own
//                  controls (技能 / 指令卡, 伤害模拟); and under ⋯ the team's
//                  name, the formation at a glance, which opens 出击 to edit it
//                  (the formation, the support, the mystic code and the in-game
//                  party are set there, once), the server and the file (rename,
//                  copy, delete); runs and apples are 出击's own (core/sortie.js)
// The team is the one 出击 shows, shared and saved after each change
// (core/teamfile.js); the editor works on the file's own JSON (core/team.js),
// so fields it doesn't show are kept; the program checks the team when saved.
import { useEffect, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { run, store, t } from '../core/app.js';
import { chooseTeam, chosenTeam } from '../core/current.js';
import { createTeam, deleteTeam, deleteTeamFile, editTeam, renameTeam, showTeam, teamFileOf, teamState } from '../core/teamfile.js';
import { TeamSaveState } from '../components/teamstate.js';
import { BattlePlan } from '../components/battle.js';
import { DeleteTeamDialog, TeamPicker } from '../components/teampicker.js';
import { Pop } from '../components/pop.js';
import { useSim } from '../components/sim.js';
import { faceUrl, masterFaceUrl, placeArt, servantOf, table } from '../core/resources.js';
import { blankTeam, setIn } from '../core/team.js';

function picturesFor(team) {
  return table(team.server ?? 'CH', Boolean(store.state.value.resources?.ok));
}

function Mini({ data, team, i }) {
  const name = team.servants?.[i];
  const support = team.supportPlace === i + 1;
  const servant = servantOf(data, name);
  return html`
    <span class="tm-mini ${support ? 'is-support' : ''} ${name ? '' : 'is-empty'}" title=${name || null}>
      ${servant ? html`<img src=${faceUrl(servant, placeArt(team, i, servant))} alt="" loading="lazy" />` : html`<i>${name ? name.slice(0, 1) : ''}</i>`}
    </span>`;
}

function Faces({ data, team }) {
  return html`
    <span class="tm-faces">
      ${Array.from({ length: 6 }, (_, i) => html`
        ${i === 3 && html`<i class="tm-faces-sep" aria-hidden="true"></i>`}
        <${Mini} data=${data} team=${team} i=${i} />`)}
    </span>`;
}

// ------------------------------------------------------------- the team menu
// The team picker (components/teampicker.js), its foot: 新建队伍 and the folder's actions; each
// row deletes its team (asked first), the one shown too (then the next is opened).
function TeamMenu({ selected, name, onOpen, onNew }) {
  const onDelete = (file) => run(file === teamState.peek().file ? deleteTeam() : deleteTeamFile(file));
  const foot = [
    { label: `+ ${t('teams.new')}`, onClick: onNew },
    { label: t('task.openFolder'), onClick: () => run(call('teams.openFolder')) },
    { label: t('task.reload'), onClick: () => run(call('teams.reload')) },
  ];
  return html`<${TeamPicker} cls="k-btn pop tm-pick" title=${t('teams.files')} label=${name || t('teams.files')}
    selected=${selected} onPick=${onOpen} onDelete=${onDelete} foot=${foot} />`;
}

// ------------------------------------------------------------- the header
// The bar's two ends (the battle plan puts its own controls between them): on
// the left the page, the team menu, whether it is saved and 撤销; on the right
// ⋯ with the team's own settings: its name, the formation at a glance (it
// opens 出击), the server, the file.
function barOf({ team, file, set, menu, onCopy, onDelete, onLineup }) {
  const data = picturesFor(team);
  const servers = store.state.value.library?.servers ?? ['CH'];
  const master = team.master;
  const names = team.servants ?? [];
  const unknown = Boolean(data && names.some((n) => n && !servantOf(data, n)));
  const left = html`
    <h1>${t('nav.teams')}</h1>
    ${menu}
    <${TeamSaveState} />`;
  const right = html`
    <${Pop} label="⋯" cls="k-btn pop-more" title=${t('teams.fileMenu')}>
      ${(close) => html`
        <div class="tm-filepop">
          <${TeamName} name=${team.name ?? ''} />
          <button type="button" class="tm-party ${unknown ? 'is-warn' : ''}"
                  title=${t(unknown ? 'teams.unknownServant' : 'teams.lineupGo')} onClick=${() => { close(); onLineup(); }}>
            <${Faces} data=${data} team=${team} />
            ${master?.equip && data && html`<img class="tm-party-master" src=${masterFaceUrl(master.equip, master.look)} alt="" title=${master.equip} />`}
            <span class="tm-party-go">${t('teams.lineupEdit')} ↗</span>
          </button>
          <label class="tm-file"><span>${t('teams.server')}</span>
            <select class="plain k-field tm-server" value=${team.server} aria-label=${t('teams.server')}
                    onChange=${(e) => set(['server'], e.currentTarget.value)}>
              ${servers.map((x) => html`<option value=${x}>${t('server.' + x)}</option>`)}
            </select>
          </label>
          <div class="tm-filepop-row">
            <button type="button" class="k-btn small" onClick=${() => { close(); onCopy(); }}>${t('teams.copy')}</button>
            <button type="button" class="k-btn small tm-danger" onClick=${() => { close(); onDelete(); }}>${t('teams.delete')}</button>
            <span class="spacer"></span>
            <button type="button" class="k-btn small" title=${t('task.openFolder')} onClick=${() => run(call('teams.openFolder'))}>⌂</button>
          </div>
        </div>`}
    </${Pop}>`;
  return { left, right, onLineup };
}

// The team's name, which is also its file's (teams/<name>.json): renamed on Enter or when
// the field is left; a name another team has is refused.
function TeamName({ name }) {
  const [text, setText] = useState(name);
  useEffect(() => { setText(name); }, [name]);
  const commit = () => {
    const to = text.trim();
    if (!to || to === name) { setText(name); return; }
    run(renameTeam(to).catch((err) => { setText(name); throw err; }));
  };
  return html`
    <label class="tm-file"><span>${t('teams.name')}</span>
      <input class="plain k-field" type="text" value=${text} maxlength="56" placeholder=${t('teams.untitled')} title=${t('teams.nameHint')}
             onInput=${(e) => setText(e.currentTarget.value)} onBlur=${commit}
             onKeyDown=${(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setText(name); }} />
    </label>`;
}

// ------------------------------------------------------------- the editor
function Editor({ team, file, menu }) {
  const sim = useSim(team);                  // 战斗模拟, when it is on
  const set = (path, value) => editTeam((x) => setIn(x, path, value), path.join('.'));
  const [asking, setAsking] = useState(false);      // 删除队伍 asked in DeleteTeamDialog
  const summary = (store.state.value.teams ?? []).find((x) => x.file === file)
    ?? { file, name: team.name, servants: team.servants, art: team.art, sim: team.sim, supportPlace: team.supportPlace, quest: team.quest, plan: team.plan, server: team.server };
  const remove = () => setAsking(true);
  const copy = () => run(createTeam(team, `${team.name || file.replace(/\.json$/i, '')} 2`, { fromOpen: true }));
  // the formation is edited on 出击, which shows the same team
  const lineup = () => { chooseTeam(file); location.hash = '#/run'; };
  const bar = barOf({ team, file, set, menu, onCopy: copy, onDelete: remove, onLineup: lineup });
  return html`<${BattlePlan} team=${team} set=${set} data=${picturesFor(team)} sim=${sim} bar=${bar} viewKey=${file} />
    ${asking && html`<${DeleteTeamDialog} team=${summary} onDelete=${() => run(deleteTeam())} onClose=${() => setAsking(false)} />`}`;
}

export function TeamsPage() {
  const teams = store.state.value.teams ?? [];
  // the team 出击 shows (they are one), else the first that reads; one just made or renamed
  // counts before the list has it
  const opened = teamState.value;
  const file = teamFileOf(teams, chosenTeam.value) ?? teams.find((x) => !x.error)?.file ?? null;
  useEffect(() => { showTeam(file); }, [file]);
  const team = opened.file === file ? opened.data : null;
  const fresh = () => run(createTeam(blankTeam(teams.find((x) => x.file === file)?.server ?? 'CH'), t('teams.untitled')));
  const menu = html`<${TeamMenu} selected=${file} name=${team ? team.name || file : null} onOpen=${(f) => chooseTeam(f)} onNew=${fresh} />`;
  return html`
    <section class="page k-page tm is-enter">
      ${team
        ? html`<${Editor} team=${team} file=${file} menu=${menu} />`
        : html`<header class="k-bar"><h1>${t('nav.teams')}</h1>${menu}<${TeamSaveState} /></header>
               <div class="k-body"><p class="tm-empty">${t(opened.status === 'reading' ? 'teamfile.reading' : 'teams.pick')}</p></div>`}
    </section>`;
}
