// 出击: what the page's parts read off the current team (pages/run.js): the view the page draws, its party and
// support places, and the words for them.
import { store, t } from '../../core/app.js';
import { GRAND_PARTY, isGrandPlace, oneOwnGrand, withServant, lanternCounts, isCard } from '../../core/team.js';
import { isPillarQuest } from '../../core/sim/pillar.js';
import { picturesFor } from '../support.js';
import { servantOf, uiUrl } from '../../core/resources.js';

export const FRUIT = { quartz: '#B48CF0', gold: '#E9B634', silver: '#C9CED8', blue: '#5AA8E6', copper: '#C27A45' };
// 圣晶石's picture ships with the UI (cut from the game's AP list); the fruit's are the old program's assets
export const fruitSrc = (a) => (a === 'quartz' ? '/ui/img/quartz.png' : uiUrl(a));
const TINTS = ['#6E2E3A', '#4F3A78', '#2C5E5A', '#7A4A2E', '#34507A', '#5A5A2E'];
export const busy = (task) => Boolean(task && ['preparing', 'running', 'stopping'].includes(task.status));

export function tintOf(name, i) {
  let h = i;
  for (const ch of name ?? '') h = (h * 31 + ch.codePointAt(0)) % 9973;
  return TINTS[h % TINTS.length];
}

export function trim(list) {
  const out = list.slice();
  while (out.length && (out[out.length - 1] === null || out[out.length - 1] === undefined)) out.pop();
  return out.length ? out : undefined;
}

export function sixOf(list) {
  return Array.from({ length: 6 }, (_, k) => list?.[k] ?? null);
}

/** A team's party as the task takes it: on 终章柱子战 (one party, no presets, as 冠位战) a preset is the Grand
 *  Battle's party (witchalice_app/tasks_api.py start_task does the same). */
function partyFor(party, quest) {
  return typeof party === 'number' && isPillarQuest(quest) ? GRAND_PARTY : party;
}

/** The own places (1-6) whose servants are among `ignored` (names: 不管, one setting per servant). */
function ignoredPlaces(ignored, servants, supportPlace) {
  const names = new Set(ignored ?? []);
  return sixOf(servants).map((n, k) => (n && k + 1 !== supportPlace && names.has(n) ? k + 1 : null)).filter(Boolean);
}

/** Whether team (a summary, or the team shown) plays a quest of one party and no presets: 冠位战, 终章柱子战. */
export function oneParty(team) {
  return partyFor(team?.party ?? null, team?.quest) === GRAND_PARTY;
}

/** A queued team after the first that would play the last team's party: one party (oneParty), no 修改编队. */
export function replaysParty(team) {
  return Boolean(team) && oneParty(team) && !team.editParty;
}

/** A team's party as words: 第 n 队, 冠位战 / 柱子战, or `none` when it has none. */
export function partyText(party, none = '') {
  if (party === GRAND_PARTY) return t('task.partyGrand');
  return party ? t('task.partyN', { party }) : none;
}

/** The team as the page shows it: the file's own JSON over the summary. */
export function viewOf(summary, raw) {
  if (!summary) return null;
  if (!raw) return summary;
  return {
    ...summary, name: raw.name ?? summary.name, servants: raw.servants ?? [], art: raw.art ?? [], master: raw.master ?? null,
    supportPlace: raw.supportPlace ?? null, party: partyFor(raw.party ?? null, raw.quest), plan: raw.plan ?? { waves: [] },
    // 梦火: each servant's one count, shared by every team with her (not the team file's run.lanterns)
    lanterns: lanternCounts(store.state.value.lanterns?.set, raw.servants ?? [], raw.supportPlace ?? null),
    // 不管: the places of the servants whose bond cap is ignored, per servant in every team (not the file's ignoreBond)
    bondIgnore: ignoredPlaces(store.state.value.lanterns?.ignore, raw.servants ?? [], raw.supportPlace ?? null),
    bondStop: raw.run?.stop?.bondMax === true, swap: Array.isArray(raw.run?.swap) ? raw.run.swap : [],
    // 使用替换候补: off unless set (a file from before the switch: on when it names servants); 自动: the account's own
    swapOn: typeof raw.run?.swapOn === 'boolean' ? raw.run.swapOn : (raw.run?.swap ?? []).length > 0, swapAuto: raw.run?.swapAuto === true,
    // 自动选: those never chosen (✕) and those tried first in this order (↑), the rest by bond
    swapSkip: Array.isArray(raw.run?.swapSkip) ? raw.run.swapSkip : [], swapFirst: Array.isArray(raw.run?.swapFirst) ? raw.run.swapFirst : [],
    support: raw.support && !raw.support.pick ? raw.support : null, quest: raw.quest ?? null,
    eraReviewRequired: raw.eraReviewRequired, eraSimulationFailed: raw.eraSimulationFailed,
    ces: raw.ces ?? [], editParty: raw.editParty === true,
    units: raw.sim?.units ?? [],      // each place's levels as 战斗模拟 keeps them (导入 Chaldea sets them)
    known: raw.sim?.known ?? [],      // the roster's levels as the team file kept them (another PC's roster)
  };
}

/** Where the support stands: the team's supportPlace, else the place named as its picture. */
export function supportPlaceOf(team, data) {
  if (team?.supportPlace) return team.supportPlace;
  const picture = team?.support?.servant;
  if (!picture) return null;
  const want = servantOf(data, picture)?.name ?? picture;
  const at = (team.servants ?? []).findIndex((n) => n && (n === picture || servantOf(data, n)?.name === want));
  return at >= 0 ? at + 1 : null;
}

/** Whether the team has no support servant: none in its support's place, and (no place) no support picture.  A
 * party always takes one (the game asks one), so 出击 waits until one is set. */
export function supportMissing(team, data = picturesFor(team)) {
  if (!team) return false;
  const place = supportPlaceOf(team, data);
  return !(place ? (team.servants ?? [])[place - 1] : team.support?.servant);
}

/** Mark lane `place` 助战.  Its servant becomes the support's
 * servant unless another one was chosen (a saved picture, say). */
export function markSupport(x, place) {
  const names = sixOf(x.servants);
  // the Grand place of one's own stays one; a place that stops being the support doesn't make a second
  const ownGrand = sixOf(x.ces).findIndex((e, k) => isGrandPlace(e) && x.supportPlace !== k + 1);
  const before = x.supportPlace ? names[x.supportPlace - 1] : null;
  const following = !x.support?.servant || x.support.servant === before;
  x.supportPlace = place ?? undefined;
  if (following) x.support = withServant(x.support, place ? names[place - 1] : null);
  oneOwnGrand(x, ownGrand >= 0 ? ownGrand : null);
}

// 队列: the teams run one after another, behind a button beside 出击 (the dock keeps its one row): before a start,
// the page's queue (core/sortie.js: each team with the settings it was added with): a click on a team shows it,
// a drag puts it elsewhere in the order, ✕ takes it out; while a queue runs, the device's (its team running lit).
export function queueTimes(times) {
  return times ? `×${times}` : t('run.untilAp');
}

export const medusaTeam = (team) => ['枪柱α·双斯卡蒂·助战剑美杜莎', '枪柱α-剑美杜莎-双斯卡蒂'].includes(team?.name);

const front = n => Number.isInteger(n) && n >= 1 && n <= 3;

// Keep the consent prompt aligned with Campaign/reserves.py. A second
// turn needs its own servant skill and NP, not an implicit follow-up.
function fixedBenchTurn(turn, needsSkill) {
  const chain = turn?.chain ?? turn?.np;
  if (!Array.isArray(chain) || chain.length > 3 || !chain.some(front) ||
      !chain.every(c => front(c) || (turn.chain && isCard(c))) ||
      (turn.chain && turn.np) || turn.exits?.length || turn.wait || turn.picks?.length ||
      ['branches','otherwise','if','only','roll','deck','bar'].some(k => Object.hasOwn(turn,k))) return false;
  const steps = turn.do ?? [];
  if (!Array.isArray(steps)) return false;
  let skill = false;
  for (const step of steps) {
    if (!step || typeof step !== 'object' || step.if || step.unless || step.transform || step.spell ||
        (step.target != null && !front(step.target))) return false;
    if (step.swap && (!front(step.master) || !Array.isArray(step.swap) || step.swap.length !== 2 ||
        !front(step.swap[0]) || step.swap[1] !== 1)) return false;
    if (step.skill) {
      if (!Array.isArray(step.skill) || step.skill.length !== 2 || !step.skill.every(front)) return false;
      skill = true;
    } else if (!front(step.master) && !(Number.isInteger(step.enemy) && step.enemy >= 1 && step.enemy <= 6)) return false;
  }
  return !needsSkill || skill;
}

export function canManageBench(team) {
  const place = team?.supportPlace;
  const waves = team?.plan?.waves, turns = waves?.[0]?.turns;
  return team?.server === 'CH' && Boolean(team.quest?.id && team.quest.war) && front(place)
    && !team.eraReviewRequired && !team.eraSimulationFailed && !team.swap?.length && !team.swapFirst?.length && !team.swapSkip?.length
    && !team.swapOn && !team.swapAuto && !!team.support?.servant && !team.support.ceOnly && !team.support.pick
    && Array.isArray(team.servants) && team.servants[place-1] === team.support.servant && [0,1,2,3].every(i=>team.servants[i])
    && team.servants.length <= 6 && Array.isArray(waves) && waves.length === 1
    && Array.isArray(turns) && [1,2].includes(turns.length) && turns.every(turn => fixedBenchTurn(turn, turns.length === 2));
}

/** Rotations use saved teams, each naming a specific support for the same quest. */
export function rotationIssue(list, byFile, firstRun, catalog) {
  const picked = list.map((e) => byFile.get(e.team));
  if (picked.some((team) => !team)) return t('run.queueMissing');
  if (new Set(list.map((e) => e.team)).size !== list.length) return t('run.rotationDuplicate');
  const first = picked[0];
  for (const team of picked) {
    if (team.server !== first.server || !team.quest?.war || !team.quest.id ||
        team.quest.war !== first.quest?.war || team.quest.id !== first.quest?.id) {
      return t('run.rotationQuest', { name: team.name });
    }
    if (!team.support?.servant || team.support.ceOnly || team.support.pick ||
        team.servants?.[team.supportPlace - 1] !== team.support.servant) return t('run.rotationSupport', { name: team.name });
    if (team.servants?.length < 4 || team.servants?.length > 6 || ![0,1,2,3].every(i=>team.servants?.[i]))
      return team.name+' · 请填齐前四个位置';
    if (catalog) {
      const entry = catalog[team.file];
      if (!entry || entry.reason || !Number.isFinite(team.stamp) || team.stamp !== entry.stamp ||
          list.some(item => item.team === team.file && item.stamp != null && item.stamp !== team.stamp)) {
        return team.name+' · '+(entry?.reason || '队伍已变化，请重新选择');
      }
    }
    if (medusaTeam(team) && (firstRun.apples.some((a) => a !== 'gold') ||
        firstRun.teapot || firstRun.stormpod || firstRun.leftoverAp)) return t('run.rotationGold');
  }
  if (list.length < 2) return t('run.rotationMin');
  return '';
}

export function rotationEdit(list, catalog) {
  const picked = list.map(e => catalog?.[e.team]);
  return picked.some(a => !a || a.edit || picked.some(b => !b || (a.group !== b.group &&
    !(Number.isInteger(a.party) && Number.isInteger(b.party) && a.party !== b.party))));
}

export function rotationBudget(entry) {
  const fruit = entry.apples.map((a) => t('apple.' + a)).join(' → ');
  const count = !entry.times && fruit ? t('run.rotationUnlimited') : queueTimes(entry.times);
  return [t('run.rotationBudget', { count }), fruit || t('task.noApples'),
    entry.leftoverAp && t('run.leftoverAp'), entry.teapot && t('run.teapot'),
    entry.stormpod && t('run.stormpod'), entry.here && t('run.hereQuest')].filter(Boolean).join(' · ');
}
