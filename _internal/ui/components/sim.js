// 战斗模拟 on the battle page: with it on, the plan is worked through the
// team's quest as it is edited (core/sim.js), and the battle screen shows
// what it makes: the enemies' HP, each servant's NP gauge at the step looked
// at, each NP's damage, kills and refund on the card sheet, and whether each
// Wave is cleared (稳 sure at the lowest roll, 运 only at the highest).
//
//   useSim         the toggle (kept per window), the quest's and team's game
//                  data (sim.team, read once and kept by the app), each
//                  place's settings and the result
//   SimTools       on the battle card's top row: the quest (choose another),
//                  what wasn't counted, the servants' settings
//   SimSettings    each place's level, NP level, Fou, skill levels, CE and
//                  whether it is limit broken: the roster's, else the usual;
//                  a change is kept in the team file (sim.units)
import { showFormula, setShowFormula } from './formula.js';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { store, t } from '../core/app.js';
import { pickLanguage } from '../core/i18n.js';
import { colourOfPick } from '../core/choices.js';
import { resUrl } from '../core/resources.js';
import { DEFAULT_LIMIT, ROLLS, ascensionChoices, defaultsFor, rollOf, simulate, withLimit } from '../core/sim.js';
import { STAGE_OF, stagesText } from '../core/sim/forms.js';
import { defaultPillarN, detectedPillarCut, isPillarQuest, pillarCutOnlyOf, pillarKey, pillarMinN, pillarNOf, pillarOptions, pillarWeakenNOf } from '../core/sim/pillar.js';
import { grandSettings, keptLevels, simCeAt, simCesAt, withRoster } from '../core/team.js';
import { QuestDialog, questText, shortText } from './quest.js';
import { AtlasUpdate } from './atlas.js';

export { AtlasUpdate };             // simview.js takes it from here
import { Pop } from './pop.js';
import { Modal } from './modal.js';
import { MenuButton } from './menu.js';

const KEY = 'witchalice.sim';

function savedOn() {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

const six = (list) => Array.from({ length: 6 }, (_, i) => list?.[i] ?? null);
export const fmt = (n) => (n == null ? '—' : Math.max(0, Math.round(n)).toLocaleString('en-US'));
export const pct = (n) => (n == null ? '—' : `${Math.round(n * 100) / 100}%`);

/** Label for one starting form, by the picture its limit shows: base is 灵基1–2, limit 3 灵基3; a costume uses its name. */
export function formLabel(opt, short = false) {
  const key = short ? 'form.ascensionShort' : 'form.ascension';
  if (opt.limit == null) return t(key, { n: stagesText([1, 2]) });
  if (opt.costume) return opt.name || t('battle.form.costume', { n: opt.limit });
  return t(key, { n: STAGE_OF[opt.limit] ?? opt.limit + 1 });
}

/**
 * A place's starting ascension (the 战斗 page's cards, the 出击 page's): `limit` the one it starts in
 * (null: 灵基3).  A support's is `locked` (greyed, the default) until clicked: that keeps the limit shown,
 * and its first option, 默认（锁定）, gives it back.  onPick(limit), null for the default.
 */
export function AscensionSelect({ className = '', choices, limit, locked = false, support = false, disabled = false, short = false, title = null, onPick }) {
  if (!choices?.length) return null;
  const at = Number.isInteger(limit) && limit >= 0 ? limit : DEFAULT_LIMIT;
  // a form chosen elsewhere that these choices lack (a costume, where the servant's forms aren't loaded)
  const list = choices.some((o) => o.limit === at) ? choices : [...choices, { limit: at, costume: at >= 11, name: null }];
  const shown = formLabel(list.find((o) => o.limit === at), short);
  const cls = `asc-pick ${className} ${locked ? 'is-locked' : ''}`;
  // the support's greyed default: one click takes it as its own, no menu
  if (locked) {
    return html`<button type="button" class=${cls} disabled=${disabled} title=${t('battle.form.unlock')} aria-label=${t('battle.form.pick')}
      onClick=${(e) => { e.stopPropagation(); onPick?.(at); }}>${shown}</button>`;
  }
  const ascensions = list.filter((o) => !o.costume);
  const costumes = list.filter((o) => o.costume);
  const item = (o) => ({ label: formLabel(o), mark: o.limit === at ? '✓' : '', onClick: () => { if (o.limit !== at) onPick?.(o.limit); } });
  const items = [
    ...ascensions.map(item),
    costumes.length && { sep: true },
    ...costumes.map(item),
    support && { sep: true },
    support && { label: t('battle.form.relock'), mark: '', onClick: () => onPick?.(null) },
  ].filter(Boolean);
  return html`<${MenuButton} className=${cls} menuClass="asc-menu" title=${title ?? t('battle.form.pick')} disabled=${disabled} items=${items}>${shown}</${MenuButton}>`;
}

/** An NP type picked in a skill's option (太空伊什塔尔's), as a card colour. */
export const colourOf = colourOfPick;

// a skill's levels, highest first: the usual pick is at the top
const SKILL_LEVELS = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];

/** Each place's settings: the team file's (sim.units), over the roster's (else as the team file kept them: sim.known) or the usual,
 *  the ascension 灵基3 when none says; and where they came from. */
export function settingsOf(team, data) {
  const roster = store.state.value.roster?.servants?.[team.server] ?? {};
  return six(team.servants).map((name, i) => {
    if (!name) return null;
    const support = team.supportPlace === i + 1;
    const known = support ? null : roster[name] ?? keptLevels(team, i);
    const usual = defaultsFor(data?.servants?.[name], known);
    const base = { limit: DEFAULT_LIMIT, ...usual };
    const own = team.sim?.units?.[i] ?? null;
    // `limitKnown`: the team file, the roster or the servant's name sets its ascension; false: 灵基3 only as nothing
    // says (Auto plan then plays another player's plan in that player's ascension: sharefind.js shareLimits)
    const limitKnown = Number.isInteger(own?.limit) || 'limit' in usual;
    // a Grand place (冠位战; the support too when it is one): 1000 more ATK, and its bond and reward CEs
    // on a quest that uses the Grand board, the bond slot as the CE's effect or Grand Connect
    const grand = grandSettings(team, i);
    // `support`: the team's support place, marked whatever the settings came from (edited ones too)
    return { ...base, ce: simCeAt(team, i), ...grand, ...(own ?? {}), from: own ? 'team' : support ? 'support' : known ? 'roster' : 'default', support,
      limitKnown };
  });
}

// names already fetched again this session (useSim's stale data): never asked twice
const refreshed = new Set();

/** What sim.team is asked for a team: its quest, servants, CEs, mystic code, codes (useSim, and the agent's plan job). */
export function simRequest(team) {
  const names = six(team.servants);
  return {
    server: team.server ?? 'CH', quest: team.quest?.id ?? null, war: team.quest?.war ?? null, servants: names.filter(Boolean),
    ces: [...new Set(names.flatMap((_, i) => simCesAt(team, i)))], mc: team.master?.equip ?? null,
    // a share's CEs by their Atlas ids (导入 Chaldea: a name two CEs share, another server's)
    ...(team.sim?.ceIds ? { ceIds: team.sim.ceIds } : {}),
    // class boards as the active account has them (⚙: 职阶刻印), not every square lit
    ...(team.sim?.boards === 'account' ? { boards: 'account' } : {}),
    // the command codes on the team's cards (⚙ Servants' Codes)
    codes: [...new Set((team.sim?.units ?? []).flatMap((u) => u?.codes ?? []).filter((x) => Number.isInteger(x) && x > 0))].sort((a, b) => a - b),
    lang: pickLanguage(store.state.value?.settings?.language ?? null, typeof navigator !== 'undefined' ? navigator.languages : []),
  };
}

export function useSim(team) {
  const [on, setOnState] = useState(savedOn);
  const setOn = (v) => { setOnState(v); try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* not kept */ } };
  const request = simRequest(team);
  const key = JSON.stringify([store.state.value?.accounts?.activeId,request]);
  const [got, setGot] = useState({ key: null, data: null, error: null });
  const [retry, setRetry] = useState(0);
  // Load quest/enemy labels even when the damage toggle is off, so the field
  // can show localized names; simulate() still runs only while `on`.
  useEffect(() => {
    // Servant trims are needed for the 灵基 picker and the transform face even
    // when the team has no quest yet (damage still waits on a quest).
    // Clearing a team can cancel a pending fetch. Restoring that same team
    // must request its data again even when the cancelled key still matches.
    if ((!request.quest && request.servants.length === 0) || (got.key === key && !got.loading)) return;
    let live = true;
    setGot((g) => ({ ...g, key, loading: true, error: null }));
    call('sim.team', request)
      .then((data) => { if (live) setGot({ key, data, error: null }); })
      .catch((error) => { if (live) setGot({ key, data: null, error }); });
    return () => { live = false; };
  }, [key, retry]);
  // Never apply a previous account's boards or a previous quest's enemies to
  // a newly edited plan while its own request is pending.
  const loading=got.key!==key||Boolean(got.loading);
  const data=loading?null:got.data;
  // data an older WitchGO cached (stale: a servant or CE trimmed before what the sim now reads, as
  // 雨之魔女梣's skill 3 charge): fetched again from Atlas Academy on its own, once per name a session,
  // then read again; a failure leaves the 数据过旧 note and its buttons as they were
  const stale = (data?.stale ?? []).filter((m) => (m.kind === 'servant' || m.kind === 'ce') && m.name
    && !refreshed.has(`${request.server}:${m.kind}:${m.name}`));
  useEffect(() => {
    if (!stale.length) return;
    stale.forEach((m) => refreshed.add(`${request.server}:${m.kind}:${m.name}`));
    const of = (kind) => stale.filter((m) => m.kind === kind).map((m) => m.name).slice(0, 20);
    call('sim.refresh', { server: request.server, servants: of('servant'), ces: of('ce') })
      .then((r) => { if ((r.results ?? []).some((x) => x.ok)) { setGot({ key: null, data: null, error: null }); setRetry((n) => n + 1); } })
      .catch(() => { /* offline: the note stays */ });
  }, [stale.map((m) => `${m.kind}:${m.name}`).join('|')]);
  // 下载关卡数据 finished for this server: the team's data is read again
  const atlas = store.state.value?.atlasUpdate;
  const seen = useRef(atlas);
  useEffect(() => {
    if (atlas === seen.current) return;
    seen.current = atlas;
    if (atlas?.finished && atlas.server === request.server) { setGot({ key: null, data: null, error: null }); setRetry((n) => n + 1); }
  }, [atlas]);
  const roster=store.state.value?.roster?.servants?.[team.server];
  const settings = useMemo(() => settingsOf(team, data), [data, roster, team.servants, team.sim, team.ces, team.support, team.supportPlace, team.server]);
  // the battle as the sim plays it; `more` added to its input (force: a turn's branch played whatever the deal)
  const play = (more = {}) => {
    if (!on || !data) return null;
    try {
      return simulate({ team, data, settings: settings.map((s) => s ?? {}), colourOf, explain: showFormula.value, buffs: true, ...more });
    } catch (error) {
      console.error(error);
      return null;
    }
  };
  const result = useMemo(() => play(), [on, data, team.plan, team.servants, team.quest?.id, team.sim?.boards, team.sim?.roll, team.sim?.pillarN, team.sim?.pillarWeakenN, team.sim?.pillarCutOnly, settings, showFormula.value]);
  return {
    on, setOn, data, settings, result, play, loading: loading&&Boolean(request.quest||request.servants.length), error: loading?null:got.error,
    retry: () => { setGot({ key: null, data: null, error: null }); setRetry((n) => n + 1); },
  };
}

// ------------------------------------------------------------- the strip
function verdictOf(wave, x) {
  if (!x.known) return 'unknown';
  // 'crits': cleared at the lowest roll when the crits left to the stars land (wave.critOdds of the time)
  return wave.sure ? 'sure' : wave.ifCrits ? 'crits' : wave.maybe ? 'maybe' : 'no';
}

/** A Wave's verdict: {kind, left, max, dealt, turns}. `left` is HP still up after NPs. */
export function waveVerdict(sim, w) {
  const x = sim?.result?.avg?.waves?.[w];
  const wave = sim?.result?.waves?.[w];
  if (!x || !wave) return null;
  const left = x.left?.reduce((sum, e) => sum + Math.max(0, e.hp), 0) ?? 0;
  // avg.waves[w].enemies[].hp is each foe's starting (max) HP for the Wave.
  const max = (x.enemies ?? []).reduce((sum, e) => sum + Math.max(0, e.hp ?? e.maxHp ?? 0), 0);
  return {
    kind: verdictOf(wave, x),
    odds: wave.critOdds ?? null,
    left,
    max: max || left,
    dealt: Math.max(0, (max || left) - left),
    turns: x.turns.length,
  };
}

/** CEs an older WitchGO cached (sim.data.stale): fetched again from Atlas Academy when asked
 *  (在线获取礼装, ces.refresh), then the team's data is read again. */
function StaleCes({ sim, team }) {
  const names = (sim.data?.stale ?? []).filter((m) => m.kind === 'ce' && m.name).map((m) => m.name);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(null);
  if (!names.length) return null;
  const go = () => {
    setBusy(true);
    setFailed(null);
    call('ces.refresh', { server: team.server ?? 'CH', names: names.slice(0, 20) })
      .then((r) => {
        const bad = (r.results ?? []).filter((x) => !x.ok).map((x) => x.name);
        setFailed(bad.length ? bad : null);
        sim.retry();
      })
      .catch((e) => setFailed([e.detail ?? t(e.key ?? 'error.ces.network')]))
      .finally(() => setBusy(false));
  };
  return html`
    <div class="sim-stale-fix">
      <button type="button" class="k-btn small primary" disabled=${busy} title=${t('sim.staleCesHint')} onClick=${go}>
        ${t(busy ? 'ces.adding' : 'sim.staleCes', { n: names.length })}</button>
      ${failed && html`<small class="is-bad">${t('sim.staleCesFailed', { names: failed.join('、') })}</small>`}
    </div>`;
}

/** What keeps 下载关卡数据 offered, by name (the same items the ⓘ list says are missing or out of date). */
function atlasReasons(sim, team) {
  const name = (m) => m.name ?? (m.kind === 'quest' ? questText(team.quest) : m.kind === 'boards' ? t('sim.boards.name') : m.kind);
  const quest = (m) => m.kind === 'quest' || m.kind === 'boards' || m.kind === 'form';
  const out = [
    ...(sim.data?.missing ?? []).filter(quest), ...(sim.data?.failed ?? []), ...(sim.data?.stale ?? []),
  ].map(name);
  if (sim.error) out.unshift(t(sim.error.key ?? 'sim.failed'));
  return [...new Set(out)];
}

/** The team's data couldn't be read (not downloaded, or an older trim): 下载关卡数据 is offered. */
function needsAtlas(sim) {
  // the quest, the class boards (Grand ones too), or a servant a team member turns into (ハイド), not downloaded yet
  const quest = [...(sim.data?.missing ?? []), ...(sim.data?.failed ?? []), ...(sim.data?.stale ?? [])].some((m) => m.kind === 'quest' || m.kind === 'boards' || m.kind === 'form');
  // anything that couldn't be read at all: a servant, CE, mystic code or command code with no copy kept here
  // (玛修 on a PC that never downloaded her listed as missing, with nothing to fetch her)
  return Boolean(sim.error) || quest || (sim.data?.failed ?? []).length > 0 || (sim.data?.stale ?? []).length > 0;
}

/** 战斗模拟's own controls, on the battle card's top row after the Waves (each
 *  Wave's verdict is on its label there): the quest, its state, the notes and
 *  the servants' settings. */
export function SimTools({ sim, team, set }) {
  const [picking, setPicking] = useState(false);
  // Read only the current native import. Do not mutate an existing plan
  // merely because the user opened it, or keep a tier across accounts.
  const {accounts} = store.state.value;
  const account = accounts?.accounts?.find((a)=>a.id===accounts.activeId);
  const key = JSON.stringify([account?.id,account?.lastImport?.at,team.server]);
  const [seen,setSeen] = useState(null);
  const need = picking || isPillarQuest(team.quest);
  useEffect(()=>{
    if (!need || !account?.id) return;
    const controller=new AbortController();
    call('userdata.get',{refresh:false},{signal:controller.signal,timeout:20000}).then((p)=>{
      if (!controller.signal.aborted && p?.accountId===account.id && !p.parsedOnly &&
          (p.dump?.server ?? 'CH')===(team.server ?? 'CH')) setSeen({key,pillarProgress:p.pillarProgress});
    }).catch(()=>{if (!controller.signal.aborted) setSeen(null);});
    return ()=>controller.abort();
  },[key,need]);
  const profile = seen?.key===key ? seen:null;
  const detected = detectedPillarCut(profile,team.quest);
  const notes = sim.result?.notes ?? [];
  const missing = [...(sim.data?.missing ?? []), ...(sim.data?.failed ?? [])];
  const stale = sim.data?.stale ?? [];
  return html`
    <div class="sim-tools">
      <button type="button" class="sim-quest ${team.quest?.id ? '' : 'is-none'}" title=${team.quest?.id ? `${questText(team.quest)}\n${t('sim.questHint')}` : t('sim.noQuest')}
              onClick=${() => setPicking(true)}>
        <i aria-hidden="true">⚑</i><span>${team.quest?.id ? shortText(team.quest) || questText(team.quest) : t('sim.pickQuest')}</span>
      </button>
      ${sim.loading && html`<span class="sim-state">${t('sim.loading')}</span>`}
      ${(sim.data?.stale ?? []).length > 0 && html`<span class="sim-state is-bad" title=${t('sim.staleHint')}>${t('sim.staleShort')}</span>`}
      ${sim.error && html`<span class="sim-state is-bad" title=${sim.error.detail ?? ''}>${t(sim.error.key ?? 'sim.failed')}
        <button type="button" class="chip-btn" onClick=${sim.retry}>${t('sim.retry')}</button></span>`}
      ${(needsAtlas(sim) || (store.state.value?.atlasUpdate && !store.state.value.atlasUpdate.finished)) && html`<${AtlasUpdate} server=${team.server ?? 'CH'} why=${atlasReasons(sim, team)} />`}
      ${(notes.length > 0 || missing.length > 0 || stale.length > 0) && html`
        <${Pop} label=${html`ⓘ ${notes.length + missing.length + stale.length}`} cls="k-btn small sim-notes-btn" title=${t('sim.notes')}>
          <ul class="sim-notes">
            <li class="is-muted">${t('sim.cardsNote')}</li>
            ${missing.map((m) => html`<li class="is-bad">${t('sim.missing', { name: m.name ?? (m.kind === 'quest' ? questText(team.quest) : m.kind === 'boards' ? t('sim.boards.name') : m.kind) })}</li>`)}
            ${stale.map((m) => html`<li class="is-bad">${t('sim.stale', { name: m.name ?? (m.kind === 'quest' ? questText(team.quest) : m.kind) })}</li>`)}
            ${notes.map(([code, args]) => html`<li>${t('sim.note.' + code, args)}</li>`)}
          </ul>
          <${StaleCes} sim=${sim} team=${team} />
        </${Pop}>`}
      <${Pop} label=${html`<span aria-hidden="true">⚙</span><span class="sim-set-word">${t('sim.settings')}</span>`} cls="k-btn small sim-set-btn" boxCls="sim-set-box" title=${t('sim.settingsHint')}>
        <${SimSettings} sim=${sim} team=${team} set=${set} />
      </${Pop}>
      ${isPillarQuest(team.quest) && html`
        <${Pop} label=${html`<span aria-hidden="true">⚙</span><span class="sim-set-word">${t('sim.pillar')}</span>`}
                cls="k-btn small sim-set-btn" boxCls="sim-pillar-box" title=${t('sim.pillarHint')}>
          <${PillarSettings} team=${team} set=${set} detected=${detected} />
        </${Pop}>`}
      ${picking && html`<${QuestDialog} team=${team} device=${null} onClose=${() => setPicking(false)}
        onPick=${(q) => {
          const next = { ...(team.sim ?? {}) };
          const prevKey = pillarKey(team.quest);
          const nextKey = pillarKey(q);
          if (isPillarQuest(q) && (!Number.isInteger(next.pillarN) || prevKey !== nextKey || q.id!==team.quest?.id)) {
            next.pillarN = detectedPillarCut(profile,q) ?? defaultPillarN(q);
            delete next.pillarWeakenN;        // 组队's 只套空想別離 tier was for the other pillar
            delete next.pillarCutOnly;
          }
          if (!isPillarQuest(q)) { delete next.pillarN; delete next.pillarWeakenN; delete next.pillarCutOnly; }
          set(['quest'], q ?? undefined);
          set(['sim'], Object.keys(next).length ? next : undefined);
          setPicking(false);
        }} />`}
    </div>`;
}


/** 终章柱子: weaken tier N (決断戦 clears). Shown only for war-407 pillar quests. */
function PillarSettings({ team, set, detected }) {
  const opts = pillarOptions(team.quest) ?? [];
  // a team saved from 组队 (pillarCutOnly): 空想別離 at pillarWeakenN, the openings at 0; the tier shown is
  // the one 空想別離 plays, and picking one couples both again
  const cutOnly = pillarCutOnlyOf(team);
  const now = cutOnly ? pillarWeakenNOf(team) : pillarNOf(team);
  const pick = (n) => {
    const { pillarWeakenN, pillarCutOnly, ...rest } = team.sim ?? {};
    set(['sim'], { ...rest, pillarN: n });
  };
  const key = pillarKey(team.quest);
  // notes on how the sim treats each opening (forced past debuff resistance, or text only)
  const notes = { seyfert: 'sim.pillar.seyfertSleep', orochi: 'sim.pillar.orochiOpening',
    orochiDecision: 'sim.pillar.orochiOpeningDecision',
    mayall: 'sim.pillar.mayallSeal', spiral: 'sim.pillar.spiralOpening' }[key];
  return html`
    <div class="sim-pillar">
      <p class="hint">${detected==null?'当前账号的决断档位未确认，请核对个人通关记录。':'本机导入记录 · 个人决断战已完成 '+detected+' 棵'}
        ${detected!=null && (now!==detected || cutOnly) && html`<button type="button" class="k-btn small" onClick=${()=>pick(detected)}>采用个人档位</button>`}</p>
      <p class="hint">${t('sim.pillarNote')}</p>
      <div class="sim-pillar-tiers">
        <span class="sim-pillar-tiers-label">${t('sim.pillar.level')}</span>
        <div class="sim-pillar-list" role="radiogroup" aria-label=${t('sim.pillar.level')}>
          ${opts.map((o) => {
            const none = o.remainKey === 'sim.pillar.remain.none';
            return html`<button type="button" role="radio" aria-checked=${String(now === o.n)}
              class=${'sim-pillar-opt' + (now === o.n ? ' is-on' : '')} onClick=${() => pick(o.n)}>
              <span class="sim-pillar-opt-dot" aria-hidden="true"></span>
              <span class="sim-pillar-opt-body">
                <span class="sim-pillar-opt-title">${t(o.labelKey, { n: o.n })}</span>
                <span class=${'sim-pillar-opt-remain' + (none ? ' is-none' : '')}>
                  ${!none && html`<span class="sim-pillar-opt-tag">${t('sim.pillar.remain')}</span>`}${t(o.remainKey)}</span>
                ${o.weakenKey && html`<span class="sim-pillar-opt-remain sim-pillar-opt-weaken">
                  <span class="sim-pillar-opt-tag">${t('sim.pillar.weaken')}</span>${t(o.weakenKey)}</span>`}
              </span>
            </button>`;
          })}
        </div>
      </div>
      ${pillarMinN(team.quest) > 0 && html`<small class="muted">${t('sim.pillar.minNote', { n: pillarMinN(team.quest) })}</small>`}
      ${cutOnly && html`<small class="muted">${t('finder.pillarCutNote')}</small>`}
      ${notes && html`<small class="muted">${t(notes)}</small>`}
    </div>`;
}

// ------------------------------------------------------------- settings
const FIELDS = ['level', 'np', 'fou', 'skills', 'appends', 'ceMlb', 'codes', 'strengthens'];

// the command codes there are (sim.codes: the 用户数据 lists), asked once a server
const codeLists = new Map();
function useCodeList(server) {
  const [list, setList] = useState(() => codeLists.get(server) ?? null);
  useEffect(() => {
    if (codeLists.has(server)) { setList(codeLists.get(server)); return undefined; }
    let live = true;
    call('sim.codes', { server }).then((x) => { codeLists.set(server, x.codes ?? []); if (live) setList(x.codes ?? []); })
      .catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [server]);
  return list;
}

const CARD_NAME = { 1: 'arts', 2: 'buster', 3: 'quick' };

/** The command codes on one servant's five cards, in their deck's order: a picker for each. */
function CodesDialog({ name, svt, codes, server, onSave, onClose }) {
  const list = useCodeList(server);
  const [now, setNow] = useState(() => Array.from({ length: 5 }, (_, k) => codes?.[k] ?? null));
  const [filter, setFilter] = useState('');
  const want = filter.trim().toLowerCase();
  const shown = (list ?? []).filter((c) => !want || String(c.name).toLowerCase().includes(want) || String(c.no) === want);
  const byId = new Map((list ?? []).map((c) => [c.id, c]));
  const cards = (svt?.cards ?? []).slice(0, 5);
  return html`
    <${Modal} title=${t('sim.codes.title', { name })} onClose=${onClose} width=${520}
      actions=${html`<button type="button" class="k-btn primary" onClick=${() => onSave(now.some(Boolean) ? now : null)}>${t('sim.codes.save')}</button>`}>
      <div class="sim-codes">
        <p class="hint">${t('sim.codes.hint')}</p>
        <input type="search" class="k-field" placeholder=${t('sim.codes.filter')} value=${filter} onInput=${(e) => setFilter(e.currentTarget.value)} />
        ${list == null ? html`<p class="hint">${t('sim.loading')}</p>` : !list.length ? html`<p class="hint is-bad">${t('sim.codes.none')}</p>` : null}
        <ul>
          ${cards.map((type, k) => {
            const cur = now[k] ? byId.get(now[k]) : null;
            const colour = CARD_NAME[Number(type)] ?? 'arts';
            return html`
              <li class="sim-code-row">
                <span class="sim-code-card is-${colour}">${t('crit.colour:' + colour)}</span>
                ${cur?.face ? html`<img src=${cur.face} alt="" />` : html`<i></i>`}
                <select value=${now[k] ? String(now[k]) : ''} aria-label=${t('sim.codes.card', { n: k + 1 })}
                        onChange=${(e) => { const v = Number(e.currentTarget.value) || null; setNow(now.map((x, j) => (j === k ? v : x))); }}>
                  <option value="">${t('sim.codes.empty')}</option>
                  ${cur && !shown.includes(cur) && html`<option value=${String(cur.id)}>${cur.name}</option>`}
                  ${now[k] && !cur && html`<option value=${String(now[k])}>${now[k]}</option>`}
                  ${shown.map((c) => html`<option value=${String(c.id)}>${'★'.repeat(c.rarity ?? 0)} ${c.name}</option>`)}
                </select>
              </li>`;
          })}
        </ul>
      </div>
    </${Modal}>`;
}

/** 伤害随机数: the damage roll the battle page shows and judges a clear by (0.9 unless the team says, as Chaldea). */
function RollPick({ team, set }) {
  const now = rollOf({ team });
  const pick = (v) => {
    // kept with the team whatever it is (0.9 too): the roll its plan is judged at
    set(['sim'], { ...(team.sim ?? {}), roll: v });
  };
  return html`
    <div class="sim-set-roll">
      <span>${t('sim.roll')}</span>
      <div class="k-seg" role="radiogroup" aria-label=${t('sim.roll')}>
        ${ROLLS.map((v) => html`<button type="button" role="radio" aria-checked=${String(now === v)} class=${now === v ? 'is-on' : ''}
          onClick=${() => pick(v)}>${v.toFixed(v === 1.099 ? 3 : 1)}</button>`)}
      </div>
      <small class="muted">${t('sim.rollHint')}</small>
    </div>`;
}

/** 职阶刻印: every square lit (the default), or as the active account has them (its newest login dump). */
function BoardsSwitch({ sim, team, set }) {
  const mine = team.sim?.boards === 'account';
  const missing = mine ? sim.data?.account?.missing ?? null : null;
  const toggle = (on) => {
    const next = { ...(team.sim ?? {}) };
    if (on) next.boards = 'account'; else delete next.boards;
    set(['sim'], Object.keys(next).length ? next : undefined);
  };
  return html`
    <label class="k-sw sim-set-formula">
      <input type="checkbox" checked=${mine} onChange=${(e) => toggle(e.currentTarget.checked)} /><i></i>
      <span>${t('sim.boards.account')}</span>
      <small class=${missing ? 'is-bad' : 'muted'}>${missing ? t('sim.boards.missing.' + missing) : t(mine ? 'sim.boards.accountHint' : 'sim.boards.allHint')}</small>
    </label>`;
}

export function SimSettings({ sim, team, set }) {
  const units = team.sim?.units ?? [];
  const [coding, setCoding] = useState(null);           // the place whose command codes are being set
  const put = (i, patch) => {
    const now = sim.settings[i];
    const next = Array.from({ length: 6 }, (_, k) => units[k] ?? null);
    const own = { ...(next[i] ?? Object.fromEntries(FIELDS.map((f) => [f, now[f]]))), ...patch };
    next[i] = own;
    while (next.length && next[next.length - 1] == null) next.pop();
    set(['sim'], next.some(Boolean) ? { ...(team.sim ?? {}), units: next } : undefined);
  };
  const reset = (i) => {
    const next = Array.from({ length: 6 }, (_, k) => (k === i ? null : units[k] ?? null));
    while (next.length && next[next.length - 1] == null) next.pop();
    set(['sim'], next.some(Boolean) ? { ...(team.sim ?? {}), units: next } : undefined);
  };
  const num = (v, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
  // 导入本地数据: the team's own servants (not the support) as the roster has them
  const [imported, setImported] = useState(null);
  const ownPlaces = six(team.servants).filter((name, i) => name && team.supportPlace !== i + 1).length;
  const importRoster = () => {
    const roster = store.state.value.roster?.servants?.[team.server] ?? {};
    const r = withRoster(team, roster);
    set(['sim'], r.sim);
    setImported(r);
  };
  return html`
    <div class="sim-set">
      <div class="sim-set-top">
        <p class="hint">${t('sim.settingsNote')}</p>
        <div class="sim-set-import">
          <button type="button" class="k-btn small primary" disabled=${!ownPlaces} title=${t('sim.importRosterHint')} onClick=${importRoster}>
            <span aria-hidden="true">⤓</span> ${t('sim.importRoster')}</button>
          ${imported && html`<small class=${imported.missing.length ? 'is-bad' : 'muted'}>${
            !imported.used.length ? t('sim.importRosterNone')
              : imported.missing.length ? t('sim.importRosterSome', { n: imported.used.length, places: imported.missing.join('、') })
              : t('sim.importRosterDone', { n: imported.used.length })}</small>`}
        </div>
      </div>
      <${BoardsSwitch} sim=${sim} team=${team} set=${set} />
      <${RollPick} team=${team} set=${set} />
      <label class="k-sw sim-set-formula">
        <input type="checkbox" checked=${showFormula.value} onChange=${(e) => setShowFormula(e.currentTarget.checked)} /><i></i>
        <span>${t('sim.formula.show')}</span><small class="muted">${t('sim.formula.showHint')}</small>
      </label>
      <table>
        <thead><tr><th></th><th>${t('sim.level')}</th><th>${t('sim.np')}</th><th>${t('sim.fou')}</th><th>${t('sim.skills')}</th><th title=${t('sim.appendsHint')}>${t('sim.appends')}</th><th>${t('sim.form')}</th><th>${t('sim.ce')}</th><th title=${t('sim.codes.hint')}>${t('sim.codes.col')}</th><th></th></tr></thead>
        <tbody>
          ${sim.settings.map((s, i) => {
            if (!s) return null;
            const name = team.servants[i];
            const svt = sim.data?.servants?.[name];
            return html`
              <tr>
                <th><span class="sim-set-who" title=${name}><b>${i + 1}</b>${name}</span>
                  <small class="sim-from">${s.support && html`<span class="sim-from-support">${t('sim.from.support')}</span>`}${s.from !== 'support' && html`<span class=${'is-' + s.from}>${s.support ? ' · ' : ''}${t('sim.from.' + s.from)}</span>`}</small></th>
                <td><input type="number" min="1" max=${svt?.atkGrowth?.length || 120} value=${s.level}
                           onInput=${(e) => { const v = num(e.currentTarget.value, 1, 120); if (v && v !== s.level) put(i, { level: v }); }} /></td>
                <td><select class="plain sim-lv sim-np" value=${String(s.np)} title=${t('sim.np')} aria-label=${t('sim.np')} onChange=${(e) => put(i, { np: Number(e.currentTarget.value) })}>
                  ${[1, 2, 3, 4, 5].map((n) => html`<option value=${String(n)}>${n}</option>`)}</select></td>
                <td><input type="number" min="0" max="2000" step="100" value=${s.fou}
                           onInput=${(e) => { const v = num(e.currentTarget.value, 0, 2000); if (v != null && v !== s.fou) put(i, { fou: v }); }} /></td>
                <td class="sim-set-skills">${[0, 1, 2].map((k) => html`
                  <select class="plain sim-lv ${s.skills[k] === 10 ? 'is-max' : ''}" value=${String(s.skills[k] ?? 10)}
                          title=${t('sim.skillN', { n: k + 1 })} aria-label=${t('sim.skillN', { n: k + 1 })}
                          onChange=${(e) => { const v = Number(e.currentTarget.value); put(i, { skills: s.skills.map((x, j) => (j === k ? v : x)) }); }}>
                    ${SKILL_LEVELS.map((n) => html`<option value=${String(n)}>${n}</option>`)}</select>`)}</td>
                <td class="sim-set-skills sim-set-appends">${[0, 1, 2, 3, 4].map((k) => {
                  const v = s.appends?.[k] ?? 0;
                  return html`
                  <select class="plain sim-lv ${v === 10 ? 'is-max' : v ? '' : 'is-off'}" value=${String(v)}
                          title=${t('sim.appendN', { n: k + 1 })} aria-label=${t('sim.appendN', { n: k + 1 })}
                          onChange=${(e) => {
                            const now = Array.from({ length: 5 }, (_, j) => s.appends?.[j] ?? null);
                            now[k] = Number(e.currentTarget.value) || null;      // 0: not unlocked
                            put(i, { appends: now });
                          }}>
                    <option value="0">${t('sim.appendOff')}</option>
                    ${SKILL_LEVELS.map((n) => html`<option value=${String(n)}>${n}</option>`)}</select>`;
                })}</td>
                <td>${(() => {
                  const forms = ascensionChoices(svt);
                  if (!forms.length) return '—';
                  const cur = Number.isInteger(s.limit) && s.limit >= 0 ? String(s.limit) : String(DEFAULT_LIMIT);
                  return html`<select class="plain sim-lv sim-form" title=${t('battle.form.pick')} aria-label=${t('battle.form.pick')} value=${cur}
                    onChange=${(e) => { const v = e.currentTarget.value; set(['sim'], withLimit(team, i, v === '' ? null : Number(v))); }}>
                    ${forms.map((o) => html`<option value=${o.limit == null ? '' : String(o.limit)}>${formLabel(o)}</option>`)}
                  </select>`;
                })()}</td>
                <td class="sim-set-ce">
                  <span title=${s.ce ?? ''}>${s.ce ?? t('sim.noCe')}</span>
                  ${s.ce && html`<label class="toggle small" title=${t('sim.mlb')}><input type="checkbox" checked=${s.ceMlb !== false}
                    onChange=${(e) => put(i, { ceMlb: e.currentTarget.checked })} /><span>${t('sim.mlb')}</span></label>`}
                </td>
                <td><button type="button" class="chip-btn sim-codes-btn" title=${t('sim.codes.hint')} onClick=${() => setCoding(i)}>
                  ${(s.codes ?? []).filter(Boolean).length ? t('sim.codes.n', { n: (s.codes ?? []).filter(Boolean).length }) : '+'}</button></td>
                <td>${s.from === 'team' && html`<button type="button" class="chip-btn" title=${t('sim.reset')} onClick=${() => reset(i)}>↺</button>`}</td>
              </tr>`;
          })}
        </tbody>
      </table>
      ${coding != null && html`<${CodesDialog} name=${team.servants[coding]} svt=${sim.data?.servants?.[team.servants[coding]]}
        codes=${sim.settings[coding]?.codes} server=${team.server ?? 'CH'}
        onSave=${(codes) => { put(coding, { codes }); setCoding(null); }} onClose=${() => setCoding(null)} />`}
    </div>`;
}

/** Square enemy portrait from sim.team (figure) or a local Faces path. */
export function enemyFigureUrl(foe, region = 'CN') {
  if (foe?.figure) return foe.figure;
  const face = foe?.face;
  if (!face || typeof face !== 'string') return null;
  try {
    const path = face.startsWith('http') ? new URL(face).pathname : face;
    const parts = path.split('/').filter(Boolean);
    if (parts.length < 3) return null;
    const kind = parts[parts.length - 2];
    const file = parts[parts.length - 1].split('?')[0];
    if (kind === 'Faces' && file.startsWith('f_') && file.endsWith('.png')) {
      const body = file.slice(2, -4);
      if (!/^\d{2,}$/.test(body)) return null;
      const limit = Number(body.slice(-1));
      const sid = body.slice(0, -1);
      const asc = Math.min(Math.max(limit + 1, 1), 4);
      return `/atlasface/${region}/${sid}/ascension_${asc}.png`;
    }
    // Enemys sprites: only when sim.team already resolved a local file.
  } catch {
    return null;
  }
  return null;
}

/** An enemy's diamond class mark (battle classIcon), from its Atlas class name. */
export function enemyClassUrl(className) {
  if (!className) return null;
  const name = { alterEgo: 'Alterego', moonCancer: 'MoonCancer' }[className] ?? `${className[0].toUpperCase()}${className.slice(1)}`;
  return resUrl('classicon', `${name}.png`) + '?v=atlasBronze2';
}
