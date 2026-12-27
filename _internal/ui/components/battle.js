// 战斗计划: a battle planned the way it is played, on a copy of the game's
// battle screen (the model: witchalice/battle/plan.py, decide.py).
//
//   the bar        every Wave and its turns in one row; each turn's chip
//                  shows its chain and what to know (a condition, an exit,
//                  a command spell, something to check, a repeating turn);
//                  at its end the chosen Wave's own controls: whether it
//                  matches the file, save it, ⋯ revert or remove
//   the studio     the field and the turn's script side by side, so what is
//                  tapped and what it makes are both in view:
//     the field    enemies (tap to target), the 令咒 crest, the front row
//                  with its skills, the mystic code, the back row, the chain
//                  dock and 攻击; the support wears a 助战 tag wherever it
//                  stands; the step being looked at is lit (its skill, its
//                  target, an Order Change's pair)
//     the script   where the turn is (Wave, turn, the game's 回合数), its
//                  steps top to bottom with a cursor where the next one goes
//                  in (the field shows the battle at that point), dragged by
//                  the number (Alt+↑↓ from the keyboard) to reorder, its
//                  rules and × at its end, ▶ to play the turn
//                  through; the chain at the end; what the battle will do
//     the dialogs  as the game asks: a skill's option, its target, 换人's
//                  pair, a command spell
//     the cards    攻击 brings the game's card screen over the studio: a
//                  card tapped in the hand goes up to the chain's next free
//                  place (same colour may fill several slots); the fielded
//                  chain card toggles crit, take-back / right-click removes;
//                  a free place is the card rule's; the chain it makes, the
//                  rule, the condition, exits; the next turn
// Names follow every 换人 and exit (planLineups), and with 战斗模拟 on the field the
// simulated battle reports (fieldLineups: a servant who fell is gone, the back row's
// first in her place), so each skill and target shows the servant really standing there.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { store, t } from '../core/app.js';
import { battleAdvice, rememberBattleAdvice, simulationAdvice } from '../core/battle-advice.js';
import { SimOverview } from './simview.js';
import { AutoPlanButton, AutoPlanUndo } from './autoplan.js';
import { Icon } from './icons.js';
import { SimTools, colourOf, waveVerdict } from './sim.js';
import { ascensionChoices, commandRow, formAt, formPicture, npColours, pictureLimit, screenOf, turnResult, waveStartFoes, withLimit } from '../core/sim.js';
import { SHUFFLE_ICONS, choiceOf, transformOf } from '../core/choices.js';
import { npTip, skillTip } from '../core/skilltext.js';
import { deckColours } from '../core/cardpick.js';
import {
  cardArtUrl, commandArtUrl, faceUrl, formArt, masterKind, masterSkills, placeArt, servantOf, skillKind, stepIcon, uiUrl,
} from '../core/resources.js';
import {
  fallbacksOf, MAX_SPELLS, OPS, afterExits, battleTurn, blankWave, cardRule, carriedEnemy,
  chainOf, chainPlaces, handCondition, withHandCondition, enemyAt, fieldLineups, insertStep, move, npsOf, problems, sameJson, skillHistory, unitTokens,
  spellsIn, stepKind, stepText, supportTracker, autoGoal,
  withGrandBond, lockedNp,
} from '../core/team.js';
import { NP_CARD, ODDS_DEALS, ODDS_RULES, shownNp, shuffled } from './battle/odds.js';
import { Command, Enemies, Face, PLACES, Support, SupportTag } from './battle/field.js';
import { HandDialog, handText } from './battle/hand.js';
import { CardSheet, commandBust, placesOf } from './battle/chain.js';
import { BattleMap, ConfirmButton, WaveTools } from './battle/rail.js';

/** A servant's skill of this number as it starts (no transform or rank-up): the form without a costume limit. */
function baseSkill(svt, num) {
  const skills = (svt?.skills ?? []).filter((x) => x.num === num);
  return skills.find((x) => !(x.limits ?? []).length) ?? skills[0] ?? null;
}

function Dialog({ title, children, foot }) {
  return html`
    <div class="bt-dialog" role="dialog" aria-label=${title}>
      <div class="bt-dialog-box">
        <h4>${title}</h4>
        ${children}
        <div class="bt-dialog-foot">${foot}</div>
      </div>
    </div>`;
}

function Targets({ names, offset = 0, data, art, chosen, onPick }) {
  return html`
    <div class="bt-targets">
      ${PLACES.map((n) => {
        const name = names[n + offset - 1];
        return html`
          <button type="button" class="bt-target ${chosen === n ? 'is-on' : ''}" onClick=${() => onPick(n)}>
            <${Face} data=${data} name=${name} art=${art(name, n + offset)} />
            <${SupportTag} p=${n + offset} />
            <span>${name || t('battle.emptyPlace')}</span>
          </button>`;
      })}
    </div>`;
}

// ------------------------------------------------------------- the dialogs
// 选择对象: the front row by face, or none; a master skill may also be 换人.
function TargetDialog({ pending, front, data, art, asks, onPick, onSwap, onCancel }) {
  const isMaster = 'master' in pending.step;
  const current = pending.step.target ?? null;
  const foot = html`
    <button type="button" class="btn ${current == null && asks !== 'ally' ? 'primary' : ''}" onClick=${() => onPick(null)}>${t('teams.step.noTarget')}</button>
    ${isMaster && html`<button type="button" class="btn" onClick=${onSwap}>${t('teams.step.swap')}</button>`}
    <span class="spacer"></span>
    <button type="button" class="btn" onClick=${onCancel}>${t('battle.cancel')}</button>`;
  return html`
    <${Dialog} title=${t('battle.pickTarget')} foot=${foot}>
      <${Targets} names=${front} data=${data} art=${art} chosen=${current} onPick=${onPick} />
      <p class="bt-dialog-hint">${t(asks === 'ally' ? 'battle.asksAlly' : asks === 'none' ? 'battle.asksNone' : 'battle.targetHint')}</p>
    </${Dialog}>`;
}

// The game's own option dialog, from BBchannel·Witch's pictures: one picture
// with the options side by side, or one picture per option (NP-type cards).
function OptionDialog({ pending, onPick, onCancel }) {
  const { choice } = pending;
  const current = pending.step.option?.pick ?? null;
  const n = choice.options.length;
  const label = (i) => t(choice.options[i]);
  const [broken, setBroken] = useState(false);
  const foot = html`<span class="spacer"></span><button type="button" class="btn" onClick=${onCancel}>${t('battle.cancel')}</button>`;
  let body;
  if (choice.images && !broken) {
    body = html`
      <div class="bt-option-cards">
        ${choice.images.map((img, i) => html`
          <button type="button" class="bt-option-card ${current === i + 1 ? 'is-on' : ''}" onClick=${() => onPick(i + 1)}>
            <img src=${uiUrl(img)} alt="" onError=${() => setBroken(true)} /><span>${label(i)}</span>
          </button>`)}
      </div>`;
  } else if (choice.image && !broken) {
    body = html`
      <div class="bt-option-strip">
        <img src=${uiUrl(choice.image)} alt="" onError=${() => setBroken(true)} />
        <div class="bt-option-zones" style=${{ gridTemplateColumns: `repeat(${n}, 1fr)` }}>
          ${choice.options.map((_, i) => html`
            <button type="button" class="bt-option-zone ${current === i + 1 ? 'is-on' : ''}" title=${label(i)} aria-label=${label(i)}
                    onClick=${() => onPick(i + 1)}></button>`)}
        </div>
      </div>
      <div class="bt-option-labels" style=${{ gridTemplateColumns: `repeat(${n}, 1fr)` }}>
        ${choice.options.map((_, i) => html`<span class=${current === i + 1 ? 'is-on' : ''}>${label(i)}</span>`)}
      </div>`;
  } else {
    body = html`
      <div class="bt-option-labels is-buttons" style=${{ gridTemplateColumns: `repeat(${n}, 1fr)` }}>
        ${choice.options.map((_, i) => html`
          <button type="button" class="btn ${current === i + 1 ? 'primary' : ''}" onClick=${() => onPick(i + 1)}>${label(i)}</button>`)}
      </div>`;
  }
  return html`<${Dialog} title=${t('battle.pickOption')} foot=${foot}>${body}</${Dialog}>`;
}

// 换人: one from the front row and one from the back, as the game's Order Change.
function SwapDialog({ pending, lineup, data, art, onDone, onCancel }) {
  const [pick, setPick] = useState(pending.step.swap ?? [1, 1]);
  const foot = html`
    <span class="spacer"></span>
    <button type="button" class="btn" onClick=${onCancel}>${t('battle.cancel')}</button>
    <button type="button" class="btn primary" onClick=${() => onDone(pick)}>${t('battle.swapDo')}</button>`;
  return html`
    <${Dialog} title=${t('teams.step.swap')} foot=${foot}>
      <span class="bt-row-label">${t('teams.step.front')}</span>
      <${Targets} names=${lineup} data=${data} art=${art} chosen=${pick[0]} onPick=${(n) => setPick([n, pick[1]])} />
      <span class="bt-row-label">${t('teams.step.back')}</span>
      <${Targets} names=${lineup} offset=${3} data=${data} art=${art} chosen=${pick[1]} onPick=${(n) => setPick([pick[0], n])} />
    </${Dialog}>`;
}

// 令咒: 宝具解放 (NP to 100%) or 灵基修复 (HP to full), then the servant.
function SpellDialog({ pending, front, data, art, left, onDone, onCancel }) {
  const [kind, setKind] = useState(pending.step.spell ?? 'np');
  const [target, setTarget] = useState(pending.step.target ?? null);
  const foot = html`
    <span class="hint">${t('battle.spellsLeft', { n: left, of: MAX_SPELLS })}</span>
    <span class="spacer"></span>
    <button type="button" class="btn" onClick=${onCancel}>${t('battle.cancel')}</button>
    <button type="button" class="btn primary" disabled=${!target} onClick=${() => onDone({ spell: kind, target })}>${t('battle.spellDo')}</button>`;
  return html`
    <${Dialog} title=${t('battle.spell')} foot=${foot}>
      <div class="bt-spells" role="radiogroup">
        ${['np', 'heal'].map((k) => html`
          <button type="button" role="radio" aria-checked=${kind === k} class="bt-spell-kind ${kind === k ? 'is-on' : ''}" onClick=${() => setKind(k)}>
            <b>${t('battle.spell.' + k)}</b><span>${t('battle.spell.' + k + 'Hint')}</span>
          </button>`)}
      </div>
      <${Targets} names=${front} data=${data} art=${art} chosen=${target} onPick=${setTarget} />
    </${Dialog}>`;
}

// ------------------------------------------------------------- the turn
const HAND_COLOURS = ['buster', 'arts', 'quick'];
const MAX_BRANCHES = 4;                 // a turn's `else` (battle/plan.py MAX_BRANCHES)

/** A step's own rules, as plain words for its pill. */
function ruleMarks(step) {
  const marks = [];
  if (step.if) marks.push(t('battle.mark.if'));
  if (step.unless) marks.push(t('battle.mark.unless'));
  if (step.transform) marks.push(t('battle.mark.transform'));
  return marks;
}

// The rules of step i: used only when an NP holds; a shuffle skill left out
// when the cards are already good (the battle looks at them first).
function StepRules({ step, index, names, data, setStep, onClose }) {
  const cond = Array.isArray(step.if) ? step.if[0] : step.if;
  const kind = stepKind(step);
  const servant = kind === 'skill' ? servantOf(data, names[step.skill[0] - 1]) : null;
  const shuffles = Boolean(step.unless) || (servant && SHUFFLE_ICONS.includes(servant.skills[step.skill[1] - 1]));
  const hand = step.unless?.cards ?? null;
  const put = (key, value) => { const next = { ...step }; if (value === undefined) delete next[key]; else next[key] = value; setStep(next); };
  const putIf = (np) => put('if', { np });
  const own = kind === 'skill' ? step.skill[0] : 1;
  return html`
    <div class="bt-rules-panel">
      <div class="bt-rules-head">
        <span class="bt-row-label">${t('battle.rulesOf', { n: index + 1 })}</span>
        <span class="spacer"></span>
        <button type="button" class="chip-btn" title=${t('battle.cancel')} onClick=${onClose}>×</button>
      </div>
      <div class="bt-cond">
        <label class="toggle">
          <input type="checkbox" checked=${Boolean(cond)}
                 onChange=${(e) => put('if', e.currentTarget.checked ? { np: [own, '<', 100] } : undefined)} />
          <span>${t('battle.ruleIf')}</span>
        </label>
        ${cond && html`
          <select value=${String(cond.np[0])} aria-label=${t('teams.step.servant')} onChange=${(e) => putIf([Number(e.currentTarget.value), cond.np[1], cond.np[2]])}>
            ${PLACES.map((n) => html`<option value=${String(n)}>${names[n - 1] || t('battle.side.' + n)}</option>`)}
          </select>
          <span>NP</span>
          <select value=${cond.np[1]} aria-label=${t('teams.if')} onChange=${(e) => putIf([cond.np[0], e.currentTarget.value, cond.np[2]])}>
            ${OPS.map((o) => html`<option value=${o}>${o}</option>`)}
          </select>
          <input type="number" min="0" max="300" value=${cond.np[2]} aria-label="NP"
                 onInput=${(e) => { const v = Number(e.currentTarget.value); if (Number.isInteger(v) && v >= 0 && v <= 300) putIf([cond.np[0], cond.np[1], v]); }} />
          <span>%</span>`}
      </div>
      ${cond && html`<p class="bt-dialog-hint is-left">${t('battle.ruleIfHint')}</p>`}
      ${shuffles && html`
        <div class="bt-cond">
          <label class="toggle">
            <input type="checkbox" checked=${Boolean(hand)}
                   onChange=${(e) => put('unless', e.currentTarget.checked ? { cards: 'brave' } : undefined)} />
            <span>${t('battle.ruleUnless')}</span>
          </label>
          ${hand && html`
            <select value=${hand === 'brave' ? 'brave' : hand.split(':')[1]} aria-label=${t('battle.ruleUnless')}
                    onChange=${(e) => { const v = e.currentTarget.value; put('unless', { cards: v === 'brave' ? 'brave' : `colour:${v}:${hand === 'brave' ? 3 : hand.split(':')[2]}` }); }}>
              <option value="brave">${t('hand.brave')}</option>
              ${HAND_COLOURS.map((c) => html`<option value=${c}>${t('crit.colour:' + c)}</option>`)}
            </select>
            ${hand !== 'brave' && html`
              <select value=${hand.split(':')[2]} aria-label=${t('battle.ruleUnless')}
                      onChange=${(e) => put('unless', { cards: `colour:${hand.split(':')[1]}:${e.currentTarget.value}` })}>
                ${[1, 2, 3, 4, 5].map((n) => html`<option value=${String(n)}>≥ ${n}</option>`)}
              </select>`}`}
        </div>
        ${hand && html`<p class="bt-dialog-hint is-left">${t('battle.ruleUnlessHint', { hand: handText(hand) })}</p>`}`}
    </div>`;
}

// ------------------------------------------------------------- the field
// Enemies along the top as the game's HP plates: a Chaldea-style standee
// (narrowFigure / Enemys sprite) when 战斗模拟 has one, else a class badge;
// the name and the HP over its bar; the targeted one wears the game's red
// reticle.  None targeted: the game picks.  A target set in an earlier turn
// of the Wave stays (the game keeps it): a dashed reticle.  With 战斗模拟 on,
// each plate is the quest's enemy: its art, name and HP at the moment shown
// (after the chain on the card screen), the HP the chain takes off drawn
// fading, a kill marked (✓ sure, ~ on a high roll).
// The enemies on the field as plates (portrait, class, name, HP and what the
// chain does to it; click to target), then the ones still waiting to come in,
// small, in the order they come.  A big wave of six (a Grand Battle) is two
// rows of three as the game stands them: the back row (4-6) over the front
// row (1-3), each plate as wide as on a wave of three, only lower.
// A turn's branches: a tab for each, in the order they are checked (each the hand it plays on), then the turn itself
// for a deal with none of them: played as usual, or a plain attack and the plan waits (`otherwise: 'wait'`).  The
// run plays the first branch whose hand the deal has (battle/decide.py); the tab the sim's deal played is marked.
function BranchTabs({ turn, at, sim = null, names = [], onGo, onRemove, onHand, onOtherwise }) {
  const list = Array.isArray(turn?.branches) ? turn.branches : [];
  if (!list.length) return null;
  const waits = turn.otherwise === 'wait';
  const handOf = (x) => handText(handCondition(x) ?? '', names);
  const mark = (n) => sim === n && html`<i class="bt-branch-sim" aria-label=${t('battle.branch.sim')}></i>`;
  const tip = (n, text) => `${text}${sim === n ? `\n${t('battle.branch.sim')}` : ''}`;
  return html`
    <div class="bt-branches" role="group" aria-label=${t('battle.branch.label')}>
      <small class="bt-branches-label" title=${t('battle.branch.addHint')}>${t('battle.branch.label')}</small>
      <div class="k-seg" role="tablist">
        ${list.map((x, i) => html`
          <button type="button" role="tab" aria-selected=${String(i + 1 === at)} class=${i + 1 === at ? 'is-on' : ''}
                  title=${tip(i + 1, `${t('battle.branch.n', { n: i + 1 })} · ${handOf(x)}`)} onClick=${() => onGo(i + 1)}>
            <b>${i + 1}</b><span class="bt-branch-hand">${handOf(x)}</span>${mark(i + 1)}
          </button>`)}
        <button type="button" role="tab" aria-selected=${String(at === 0)} class=${at === 0 ? 'is-on' : ''}
                title=${tip(0, t(waits ? 'battle.branch.waitHint' : 'battle.branch.playHint'))} onClick=${() => onGo(0)}>
          ${t('battle.branch.main')}${mark(0)}
        </button>
      </div>
      ${at > 0 && html`
        <button type="button" class="k-btn small" title=${t('battle.branch.handHint')} onClick=${onHand}>${t('battle.branch.hand')}</button>
        <${ConfirmButton} key=${at} icon="trash" label=${t('battle.branch.remove')} onConfirm=${() => onRemove(at)} />`}
      ${at === 0 && html`
        <small class="bt-branches-label">${t('battle.branch.otherwise')}</small>
        <div class="k-seg" role="radiogroup" aria-label=${t('battle.branch.otherwise')}>
          <button type="button" role="radio" aria-checked=${String(!waits)} class=${waits ? '' : 'is-on'} title=${t('battle.branch.playHint')}
                  onClick=${() => onOtherwise(undefined)}>${t('battle.branch.play')}</button>
          <button type="button" role="radio" aria-checked=${String(waits)} class=${waits ? 'is-on' : ''} title=${t('battle.branch.waitHint')}
                  onClick=${() => onOtherwise('wait')}>${t('battle.branch.wait')}</button>
        </div>`}
    </div>`;
}

function ChainDock({ places, front, data, art, bustOf = null, onOpen, np = null }) {
  return html`
    <button type="button" class="bt-dock" title=${t('battle.dockHint')} aria-label=${t('battle.chain')} onClick=${onOpen}>
      ${places.map((p) => {
        const who = p.kind === 'np' ? p.servant : p.owner;
        const name = who ? front[who - 1] : null;
        const servant = servantOf(data, name);
        const bust = commandBust(name, bustOf, who);          // an NP card the same bust as the command cards (the hand's too)
        const npColour = p.kind === 'np' ? shownNp(servant, p.servant, np) : null;
        return html`
          <span class="bt-dock-card ${p.kind === 'np' ? `is-np ${npColour ?? ''}` : ''} ${p.colour ? `is-${p.colour}` : ''}
                       ${p.kind === 'card' && !p.asked ? 'is-auto' : ''}">
            ${servant
              ? html`<img src=${bust ? commandArtUrl(servant, bust.index) : cardArtUrl(data, servant, art(name, who))} alt=""
                          onError=${(e) => {
                            const img = e.currentTarget;
                            if (bust?.url && img.dataset.cmd !== '1') { img.dataset.cmd = '1'; img.src = bust.url; return; }
                            if (!bust) img.src = faceUrl(servant, art(name, who));
                            else img.hidden = true;
                          }} />`
              : html`<img class="is-back" src=${uiUrl('cardback')} alt="" onError=${(e) => { e.currentTarget.hidden = true; }} />`}
            ${p.kind === 'np' && html`<b>NP</b>`}
          </span>`;
      })}
    </button>`;
}

// 战斗模拟 over many shuffles for each card rule of one plan turn
// (core/oddsworker.js): {rows: {rule: handOdds}, done, error, last}, or null
// while the sim is off or has no quest.  `last` is the previous complete rows of
// the same turn, shown while an edit is worked out again.  Waits a moment after
// an edit, and drops a run the next edit makes stale.
function useOdds(sim, team, w, k, active, plan = false) {
  const [odds, setOdds] = useState(null);
  const ready = Boolean(active && sim?.on && sim?.data?.quest);
  const own = team.plan?.waves?.[w]?.turns?.[k]?.cards;
  const rules = plan ? [{ key: 'plan' }] : ODDS_RULES.map((rule) => ({ key: rule, rule }))
    .concat(own && typeof own === 'object' && Array.isArray(own.try) ? [{ key: 'current', rule: own }] : []);
  const turnKey = plan ? 'plan' : `${w}.${k}`;
  const source = plan ? sim?.result : null;
  const seen = useRef(turnKey);
  useEffect(() => {
    const same = seen.current === turnKey;
    seen.current = turnKey;
    const carry = (o) => (same ? (o?.done && !o.error ? o.rows : o?.last) ?? null : null);
    if (!ready) { setOdds(null); return undefined; }
    setOdds((o) => ({ rows: {}, done: false, last: carry(o) }));
    let worker = null;
    const id = Math.random();
    const timer = setTimeout(() => {
      try {
        worker = new Worker(new URL('../core/oddsworker.js', import.meta.url), { type: 'module' });
      } catch (error) {
        setOdds((o) => ({ ...o, rows: {}, done: true, error: String(error) }));
        return;
      }
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.id !== id) return;
        if (m.error) setOdds((o) => ({ ...o, rows: o?.rows ?? {}, done: true, error: m.error }));
        else if (m.done) setOdds((o) => ({ rows: o?.rows ?? {}, done: true, last: o?.rows ?? null, source }));
        else setOdds((o) => ({ ...o, rows: { ...(o?.rows ?? {}), [m.rule]: m.odds }, done: false }));
      };
      worker.onerror = (e) => setOdds((o) => ({ ...o, rows: {}, done: true, error: e.message ?? 'worker' }));
      try {
        worker.postMessage({ id, input: JSON.parse(JSON.stringify({ team, data: sim.data, settings: (sim.settings ?? []).map((x) => x ?? {}) })),
                             w, k, rules, deals: ODDS_DEALS });
      } catch (error) {
        setOdds((o) => ({ ...o, rows: {}, done: true, error: String(error) }));
      }
    }, 400);
    return () => { clearTimeout(timer); worker?.terminate(); };
  }, [ready, source, sim?.data, sim?.settings, team.plan, team.servants, plan ? 0 : w, plan ? 0 : k]);
  return odds;
}

// ------------------------------------------------------------- the script
// The turn as a script beside the field, read top to bottom: its steps, a
// cursor where the next step goes in (tap the line between two steps to move
// it there; the field then shows the battle at that point), the chain at the
// end.  A step is one row: its number (a grip on hover: drag the row to
// reorder, or Alt+↑↓ on it from the keyboard), what it does (tap to change
// it), then its rules and ×, in their own column so they never cover the
// text.  Hovering a step lights it on the field.  ▶ plays the turn through.
// The turn's place in the Wave: back and on, a turn added or removed, a branch added (Script's foot, and a waiting
// turn's in its place)
function TurnNav({ where, onTurn, onAddTurn, onRemoveTurn, onAddBranch = null }) {
  return html`
    <div class="bt-turns" role="group" aria-label=${t('battle.turnLabel')}>
      <button type="button" class="bt-turns-step" disabled=${where.k === 0} title=${t('battle.prevTurn')} aria-label=${t('battle.prevTurn')}
              onClick=${() => onTurn(where.k - 1)}>‹</button>
      <span class="bt-turns-at" title=${`${t('battle.hudTurn')} ${where.turn}\n${t('battle.hudTurnHint', { k: where.k + 1 })}`}>${t('battle.turnLabel')} ${where.k + 1}<small>/ ${where.of}</small></span>
      <button type="button" class="bt-turns-step" disabled=${where.k >= where.of - 1} title=${t('battle.nextTurn')} aria-label=${t('battle.nextTurn')}
              onClick=${() => onTurn(where.k + 1)}>›</button>
      <span class="bt-turns-edit">
        ${onAddBranch && html`<button type="button" class="k-btn small" title=${t('battle.branch.addHint')} aria-label=${t('battle.branch.addLabel')} onClick=${onAddBranch}><${Icon} name="plus" size=${11} />${t('battle.branch.add')}</button>
          <span class="bt-turns-sep" aria-hidden="true"></span>`}
        <button type="button" class="k-btn small" title=${t('teams.addTurn')} aria-label=${t('teams.addTurn')} onClick=${onAddTurn}><${Icon} name="plus" size=${11} />${t('battle.addTurnShort')}</button>
        <${ConfirmButton} key=${where.k} icon="trash" label=${t('battle.removeTurn')} disabled=${where.of <= 1} onConfirm=${onRemoveTurn} />
      </span>
    </div>`;
}

function Script({ steps, path, set, lineup, data, team, flags, cursor, playing, onCursor, onHover, onEdit, onPlay, places, front, art, bustOf = null,
                  onCards, where, onTurn, onAddTurn, onRemoveTurn, onAddBranch = null, verdict = null, critP = 0, skips = null, np = null, children }) {
  const [open, setOpen] = useState(null);         // the step whose rules are shown
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const box = useRef(null);
  useEffect(() => {                                // keep the step played, or the cursor, in view
    const el = box.current?.querySelector(playing != null ? '.bt-step.is-playing' : '.bt-gap.is-cursor');
    if (el && (playing != null || cursor != null)) el.scrollIntoView({ block: 'nearest' });
  }, [playing, cursor]);
  const setSteps = (next) => { set([...path, 'do'], next.length ? next : undefined); setOpen(null); onCursor(null); };
  const shown = open != null && open < steps.length && !['enemy', 'swap'].includes(stepKind(steps[open])) ? open : null;
  const at = cursor ?? steps.length;
  const drop = (gap) => {
    if (drag == null) return;
    const to = gap > drag ? gap - 1 : gap;
    if (to !== drag) setSteps(move(steps, drag, to - drag));
    setDrag(null); setOver(null);
  };
  // a step's row also takes a drop: on its top half it goes before it, on its bottom half after
  const overRow = (e, i) => {
    if (drag == null) return;
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    setOver(e.clientY < box.top + box.height / 2 ? i : i + 1);
  };
  // Alt+↑↓ on a step moves it, and keeps the focus on it
  const keyMove = (e, i) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const by = e.key === 'ArrowUp' ? -1 : 1;
    if (i + by < 0 || i + by >= steps.length) return;
    e.preventDefault();
    setSteps(move(steps, i, by));
    requestAnimationFrame(() => box.current?.querySelectorAll('.bt-step-main')[i + by]?.focus());
  };
  // the line between two steps: where new steps go in.  At the end (the usual place) it isn't
  // drawn; moved, it says so, and tapping it again sends it back to the end.
  const gap = (i) => {
    const here = at === i;
    const moved = here && cursor != null;
    const label = moved ? 'battle.cursorBack' : here ? 'battle.cursorHere' : 'battle.cursorMove';
    return html`
      <li class="bt-gap ${moved ? 'is-cursor' : ''} ${!steps.length ? 'is-empty' : ''} ${over === i && drag != null && i !== drag && i !== drag + 1 ? 'is-over' : ''}"
          onDragOver=${(e) => { if (drag != null) { e.preventDefault(); setOver(i); } }}
          onDrop=${(e) => { e.preventDefault(); drop(i); }}>
        <button type="button" onClick=${() => onCursor(moved || i >= steps.length ? null : i)} title=${t(label)} aria-label=${t(label)}>
          ${!steps.length ? html`<span>${t('battle.noSteps')}</span>` : moved ? html`<span>${t('battle.cursorHere')}</span>` : html`<span aria-hidden="true"></span>`}
        </button>
      </li>`;
  };
  // a step in two lines: what is done, then who does it and to whom
  const lines = (step, names, text) => {
    const who = (n) => names[n - 1] || `#${n}`;
    if (text.kind === 'skill') {
      const servant = servantOf(data, names[step.skill[0] - 1]);
      return [servant?.skills?.[step.skill[1] - 1] || `${t('battle.skillShort')} ${step.skill[1]}`, who(step.skill[0]) + (step.target ? ` · → ${who(step.target)}` : '')];
    }
    if (text.kind === 'swap') return [t('battle.swapShort'), `${who(step.swap[0])} ⇄ ${who(step.swap[1] + 3)}`];
    if (text.kind === 'enemy') return [t('battle.targetShort'), t('battle.foe.' + step.enemy)];
    if (text.kind === 'spell') return [t(step.spell === 'heal' ? 'battle.spellHeal' : 'battle.spellNp'), `${t('battle.spell')} · → ${who(step.target)}`];
    const mSkills = masterSkills(data, team.master?.equip) ?? [];
    return [mSkills[step.master - 1] || `${t('battle.skillShort')} ${step.master}`, t('run.masterCard') + (step.target ? ` · → ${who(step.target)}` : '')];
  };
  return html`
    <div class="bt-script">
      <div class="bt-script-scroll" ref=${box}>
        <header class="bt-script-head">
          <b>${t('battle.script')}</b>
          <span class="bt-script-turn">${t('battle.stepCount', { n: steps.length })}</span>
          <span class="spacer"></span>
          <button type="button" class="k-btn small ${playing != null ? 'is-on' : ''}" disabled=${!steps.length} onClick=${onPlay}
                  title=${t('battle.playHint')}><${Icon} name=${playing != null ? 'stop' : 'play'} size=${11} />${t(playing != null ? 'battle.stop' : 'battle.play')}</button>
        </header>
        <ol class="bt-steps ${drag != null ? 'is-dragging' : ''}" aria-label=${t('battle.timeline')} onDragLeave=${(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null); }}>
          ${gap(0)}
          ${steps.map((step, i) => {
            const names = lineup(i);
            const text = stepText(step, names);
            const icon = stepIcon(step, names, data, team.master);
            const choice = text.kind === 'skill' ? choiceOf(names[step.skill[0] - 1], step.skill[1]) : null;
            const marks = ruleMarks(step);
            const warn = flags[i] ?? [];
            const ruled = !['enemy', 'swap'].includes(text.kind);
            const [what, whom] = lines(step, names, text);
            const skipped = skips?.[i]?.skipped;
            return html`
              <li class="bt-step is-${text.kind} ${marks.length ? 'has-rules' : ''} ${warn.length ? 'is-warn' : ''} ${playing === i ? 'is-playing' : ''}
                         ${drag === i ? 'is-dragging' : ''} ${skipped ? 'is-skipped' : ''}"
                  draggable="true" onDragStart=${(e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); }}
                  onDragEnd=${() => { setDrag(null); setOver(null); }} onDragOver=${(e) => overRow(e, i)}
                  onDrop=${(e) => { e.preventDefault(); drop(over ?? i); }}
                  onMouseEnter=${() => onHover(i)} onMouseLeave=${() => onHover(null)}
                  title=${warn.map((c) => t('problem.' + c)).join('\n') || t(text.key, text.args)}>
                <span class="bt-step-no" title=${t('battle.dragHint')} aria-hidden="true"><b>${i + 1}</b><i></i></span>
                <button type="button" class="bt-step-main" title=${`${t('battle.edit')}\n${t('battle.moveKeys')}`} onClick=${() => onEdit(i)}
                        onKeyDown=${(e) => keyMove(e, i)}>
                  ${icon ? html`<img src=${icon} alt="" />` : html`<i aria-hidden="true">${text.kind === 'enemy' ? html`<${Icon} name="reticle" size=${15} />` : '•'}</i>`}
                  <span class="bt-step-text">
                    <b>${what}${text.option && html`<small>${choice ? t(choice.options[text.option - 1]) : `${t('battle.option')} ${text.option}`}</small>`}</b>
                    <small>${whom}${marks.map((m) => html` <span class="bt-mark">${m}</span>`)}${skipped && html` · <span class="sim-skip" title=${t('sim.skipped.' + skipped, { n: skips[i].left ?? '' })}>${t('sim.skippedShort')}</span>`}</small>
                  </span>
                  ${warn.length > 0 && html`<b class="bt-warn" aria-label=${warn.map((c) => t('problem.' + c)).join('；')}>!</b>`}
                </button>
                <span class="bt-step-tools">
                  ${ruled && html`<button type="button" class="bt-step-tool is-rules ${marks.length ? 'is-set' : ''}" title=${t('battle.rules')} aria-label=${t('battle.rules')}
                                          aria-pressed=${String(shown === i)} onClick=${() => setOpen(shown === i ? null : i)}><${Icon} name="gauge" size=${14} /></button>`}
                  <button type="button" class="bt-step-tool is-remove" title=${t('teams.remove')} aria-label=${t('teams.remove')}
                          onClick=${() => setSteps(steps.filter((_, k) => k !== i))}><${Icon} name="x" size=${13} /></button>
                </span>
                ${shown === i && html`
                  <div class="bt-step-rules">
                    <${StepRules} step=${steps[i]} index=${i} names=${lineup(i)} data=${data} onClose=${() => setOpen(null)}
                      setStep=${(nx) => set([...path, 'do', i], nx)} />
                  </div>`}
              </li>
              ${gap(i + 1)}`;
          })}
        </ol>
        ${children}
      </div>
      <footer class="bt-script-foot">
        <button type="button" class="bt-script-chain" onClick=${onCards} title=${t('battle.dockHint')}>
          <span><b>${t('battle.thenCards')}</b><small>${t('battle.chain')}</small></span>
          <${ChainDock} places=${places} front=${front} data=${data} art=${art} bustOf=${bustOf} onOpen=${onCards} np=${np} />
        </button>
        <div class="bt-script-where">
          <${TurnNav} where=${where} onTurn=${onTurn} onAddTurn=${onAddTurn} onRemoveTurn=${onRemoveTurn} onAddBranch=${onAddBranch} />
          ${verdict && html`<b class="k-pill sim-verdict is-${verdict}" title=${t('sim.turn.' + verdict, { p: critP })}>${t('sim.turnShort.' + verdict, { p: critP })}</b>`}
        </div>
        <button type="button" class="k-btn primary big" onClick=${onCards} title=${t('battle.attackHint')}>${t('battle.toCards')} ›</button>
      </footer>
    </div>`;
}

// What the battle will do with this turn, in words (decide.py's rules).
function Explain({ turn, steps, start, end, last, waves, w, found }) {
  const chain = chainOf(turn);
  const exits = turn.exits ?? [];
  const after = afterExits(end, exits);
  const who = (n) => end[n - 1] || `#${n}`;
  const lines = [];
  const waitHand = handCondition(turn);
  if (waitHand) lines.push(['peek', t('battle.why.ifHand', { hand: handText(waitHand, start) })]);
  else if (steps.some((x) => x?.unless)) lines.push(['peek', t('battle.why.peek')]);
  if (steps.length) lines.push(['do', t('battle.why.do', { n: steps.length })]);
  const ruled = steps.filter((x) => x?.if).length;
  if (ruled) lines.push(['if', t('battle.why.stepIf', { n: ruled })]);
  const order = chainPlaces(chain, turn.cards ?? 'np-first')
    .map((p) => (p.kind === 'np' ? t('battle.why.npOf', { who: who(p.servant) })
      : p.owner ? t('battle.cardOf', { who: who(p.owner) }) : t('battle.chainCard'))).join(' → ');
  lines.push(['np', npsOf(turn).length ? t('battle.why.chain', { order }) : t('battle.why.noNp')]);
  const { tries, base } = fallbacksOf(turn);
  const ruleName = t('teams.rule.' + (cardRule(turn) === 'custom' && base?.order ? 'order' : cardRule(turn)));
  lines.push(['cards', tries.length
    ? t('battle.why.tries', { tries: tries.map((r) => t('battle.pick.chainName.' + (r === 'brave-chain' ? 'brave' : r.slice(7)))).join(' → '), rule: ruleName })
    : t('battle.why.cards', { rule: ruleName })]);
  for (const n of exits) {
    lines.push(['exit', t(after[n - 1] ? 'battle.exitIn' : 'battle.exitEmpty', { out: end[n - 1] || `#${n}`, in: after[n - 1] })]);
  }
  const warned = new Set([...found.steps.flat(), ...found.turn]);
  for (const code of warned) {
    const at = found.steps.map((c, i) => (c.includes(code) ? i + 1 : null)).filter(Boolean);
    lines.push(['warn', at.length ? t('battle.why.warnAt', { steps: at.join('、'), text: t('problem.' + code) }) : t('problem.' + code)]);
  }
  if (last) lines.push(['repeat', t(w === waves.length - 1 ? 'battle.why.repeatLast' : 'battle.why.repeat')]);
  if (last && w === waves.length - 1) lines.push(['repeat', t('battle.beyond')]);
  return html`
    <details class="bt-explain" open=${warned.size > 0}>
      <summary>${t('battle.why')}${warned.size > 0 && html`<b class="bt-warn">${warned.size}</b>`}</summary>
      <ul>${lines.map(([kind, text]) => html`<li class="why-${kind}">${text}</li>`)}</ul>
    </details>`;
}

/** The step being looked at, as what to light on the field. */
function actingOf(step) {
  if (!step) return null;
  const kind = stepKind(step);
  if (kind === 'skill') return { place: step.skill[0], skill: step.skill[1], target: step.target ?? null };
  if (kind === 'enemy') return { enemy: step.enemy };
  if (kind === 'spell') return { target: step.target };
  if (kind === 'swap') return { master: step.master, swap: [step.swap[0], step.swap[1] + 3] };
  return { master: step.master, target: step.target ?? null };
}

// ------------------------------------------------------------- the whole screen
const PLAY_EVERY = 1100;            // ms per step in the preview

// Where the plan was left (the Wave, turn and view), per editor: back on the page, the same.
const lastView = { key: null, at: null, sheet: false, overview: false, picks: null };

export function BattlePlan({ team, set, data, stored = null, onSaveWave = null, sim = null, bar = null, viewKey = null }) {
  const planWaves = team.plan?.waves ?? [];
  const names = team.servants ?? [];
  const back = viewKey != null && lastView.key === viewKey ? lastView : null;
  const [at, setAt] = useState(back?.at ?? { wave: 0, turn: 0 });
  const w = Math.min(at.wave, Math.max(0, planWaves.length - 1));
  const k = Math.min(at.turn, Math.max(0, (planWaves[w]?.turns ?? []).length - 1));
  const turnPath = ['plan', 'waves', w, 'turns', k];
  const mainTurn = planWaves[w]?.turns?.[k];
  const branches = Array.isArray(mainTurn?.branches) ? mainTurn.branches : [];
  const b = Math.min(at.branch ?? 0, branches.length);     // the turn (0) or its branch b shown and edited
  const ownWaits = b === 0 && branches.length > 0 && mainTurn?.otherwise === 'wait';     // the turn itself never plays
  // the tab last opened on each turn with branches ('w.k' -> 0: the turn itself, n: its branch n): the battle
  // goes on from the branch looked at, not the deal's (a branch's skills cool down only after that branch)
  const [picks, setPicks] = useState(back?.picks ?? {});
  useEffect(() => {
    if (!branches.length || ownWaits || picks[`${w}.${k}`] === b) return;
    setPicks((p) => ({ ...p, [`${w}.${k}`]: b }));
  }, [w, k, b, branches.length, ownWaits]);
  // the turns played as picked: those up to the one shown, each a branch it still has (the shown turn: its tab)
  const forces = [];
  planWaves.forEach((x, wi) => (x?.turns ?? []).forEach((tn, ki) => {
    if (wi > w || (wi === w && ki > k)) return;
    const n = wi === w && ki === k ? (ownWaits ? null : b) : picks[`${wi}.${ki}`];
    const list = Array.isArray(tn?.branches) ? tn.branches : [];
    if (list.length && Number.isInteger(n) && n >= 0 && n <= list.length && !(n === 0 && tn.otherwise === 'wait')) forces.push({ w: wi, k: ki, branch: n });
  }));
  const forceKey = JSON.stringify(forces);
  const branchAt = (wi, ki) => forces.find((f) => f.w === wi && f.k === ki)?.branch ?? 0;
  // the plan as played by those picks, for everything this page reads (field, skills and their cooldowns, cards,
  // the sim's form and NP colour): each picked turn its branch; writes go to the plan itself
  const waves = forces.some((f) => f.branch) ? planWaves.map((x, wi) => (!forces.some((f) => f.w === wi && f.branch) ? x
    : { ...x, turns: x.turns.map((tn, ki) => { const n = branchAt(wi, ki); return n ? tn.branches[n - 1] : tn; }) })) : planWaves;
  const viewTeam = waves !== planWaves ? { ...team, plan: { ...team.plan, waves } } : team;
  // the battle as the sim plays it: the sim's own deal where it played each pick (no wait before it); else played
  // again with each pick forced whatever the deal (a branch the deal didn't pick shows its HP, NP and foes too)
  const dealt = sim?.on ? sim.result : null;
  const dealtAvg = dealt ? turnResult(dealt, w, k)?.avg : null;
  const dealtBranch = dealtAvg ? dealtAvg.branch ?? 0 : null;
  const forcedRun = useMemo(() => {
    if (!dealt || typeof sim?.play !== 'function') return null;
    const off = forces.some((f) => {
      const turnsAt = dealt.avg.waves[f.w]?.turns ?? [];
      const r = turnResult(dealt, f.w, f.k)?.avg;
      return !r || (r.branch ?? 0) !== f.branch || turnsAt.some((x) => x.k === f.k && x.waiting);
    });
    return off ? sim.play({ force: forces }) : null;
  }, [dealt, forceKey]);
  const shownResult = forcedRun ?? dealt;
  // who stands where before step i of turn (wi, ki), as team places: the simulated battle's field where it
  // played the turn as planned (a servant who fell is gone, the back row's first in her place: 万圣节2's
  // 终结之伊丽莎白 after her skill 3), else null and the plan's own reckoning (Order Change, exits)
  const placesAt = (wi, ki, i) => {
    if (!(sim?.on && sim.result)) return null;
    const played = turnResult(shownResult ?? sim.result, wi, ki)?.avg;
    if ((played?.branch ?? 0) !== branchAt(wi, ki)) return null;      // the sim's deal played another
    if (!played?.start?.field || (played.steps ?? []).length !== (waves[wi]?.turns?.[ki]?.do ?? []).length) return null;
    return (i === 0 ? played.start.field : played.steps[i - 1]?.field) ?? null;
  };
  const lineups = fieldLineups(waves, names, placesAt);
  const unitLineups = fieldLineups(waves, unitTokens(names), placesAt);     // the same servant twice: told apart
  const supportAt = supportTracker(waves, names, team.supportPlace);
  const [sheet, setSheet] = useState(back?.sheet ?? false);            // the card sheet over the studio
  const [overview, setOverview] = useState(back?.overview ?? false);   // 模拟总览 in place of the studio
  useEffect(() => { if (viewKey != null) Object.assign(lastView, { key: viewKey, at, sheet, overview, picks }); }, [viewKey, at, sheet, overview, picks]);
  const [pending, setPending] = useState(null);         // {mode, step, index (null: a new step), choice?}
  const [cursor, setCursor] = useState(null);           // where a new step goes in (null: at the end)
  const [hover, setHover] = useState(null);             // the step hovered in the script
  const [playing, setPlaying] = useState(null);         // the step the preview shows
  const [undoAuto, setUndoAuto] = useState(null);       // {waves it replaced, applied: the plan it wrote}, for Undo
  // Undo of an Auto plan lasts only while the plan is the one it wrote: an edit after it ends it
  // (an Undo then would throw the edit away)
  useEffect(() => {
    if (undoAuto && JSON.stringify(team.plan?.waves ?? []) !== undoAuto.applied) setUndoAuto(null);
  }, [team.plan?.waves]);
  const wave = waves[w];
  const turns = wave?.turns ?? [];
  const turn = turns[k];
  const path = b ? [...turnPath, 'branches', b - 1] : turnPath;
  const steps = turn?.do ?? [];
  const cur = cursor != null && cursor < steps.length ? cursor : null;
  const lineup = (i) => lineups(w, k, i);
  const unitsAt = (i) => unitLineups(w, k, i);
  const end = lineup(steps.length);                     // the field as the turn's steps leave it
  const spells = spellsIn(planWaves);
  const filed = Boolean(stored && onSaveWave);
  const kindOf = (name, n) => skillKind(data, name, n);
  const mKind = (n) => masterKind(data, team.master?.equip, n);
  const history = skillHistory(waves, unitTokens(names), placesAt)(w, k);
  const carried = carriedEnemy(waves, w, k);
  const found = turn ? problems(waves, names, w, k, kindOf, mKind, placesAt) : { steps: [], turn: [] };
  const warnAt = (wi, ki) => { const p = problems(waves, names, wi, ki, kindOf, mKind, placesAt); return p.turn.length > 0 || p.steps.some((c) => c.length); };
  const dirty = planWaves.map((x, i) => filed && !sameJson(x, stored[i]));

  // the moment the field shows: the step being edited, the end for the cards,
  // the step played or hovered, else where the next step goes in
  const looked = playing ?? hover;
  const moment = pending?.index != null ? pending.index : sheet ? steps.length : looked ?? cur ?? steps.length;
  const field = lineup(moment);
  const supportHere = Array.from({ length: 6 }, (_, i) => (placesAt(w, k, moment) ? placesAt(w, k, moment)[i] === team.supportPlace : supportAt(w, k, moment) === i + 1));
  const acting = pending ? null : actingOf(steps[looked]);

  useEffect(() => {
    const esc = (e) => {
      if (e.key !== 'Escape') return;
      if (pending) setPending(null); else if (sheet) setSheet(false); else if (playing != null) setPlaying(null);
    };
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [pending, sheet, playing]);
  useEffect(() => {
    if (playing == null) return undefined;
    const id = setTimeout(() => setPlaying(playing + 1 < steps.length ? playing + 1 : null), PLAY_EVERY);
    return () => clearTimeout(id);
  }, [playing, steps.length]);

  const go = (wv, tn = 0, br = picks[`${wv}.${tn}`] ?? 0) => { setAt({ wave: wv, turn: tn, branch: br }); setSheet(false); setOverview(false); setPending(null); setCursor(null); setPlaying(null); };
  const setSteps = (next) => set([...path, 'do'], next.length ? next : undefined);
  // a new step goes in at the cursor, which then moves past it
  const put = (step) => {
    setSteps(insertStep(steps, cur, step));
    if (cur != null) setCursor(cur + 1);
    setPending(null);
  };
  const commit = (step) => {
    if (pending.index == null) put(step);
    else { setSteps(steps.map((x, i) => (i === pending.index ? step : x))); setPending(null); }
  };
  // as the game asks: a new skill that takes no target goes straight in; one
  // that does (or whose data doesn't say) asks for it; a skill with options
  // asks those first
  const afterOption = (step, index, asks) => {
    if (index == null && asks === 'none') put(step);
    else setPending({ mode: 'target', step, index, asks });
  };
  const startSkill = (given, index, name) => {
    const step = transformOf(name, given.skill[1]) ? { ...given, transform: true } : given;
    const choice = choiceOf(name, step.skill[1]);
    const asks = kindOf(name, step.skill[1]);
    if (choice) setPending({ mode: 'option', step, index, choice, asks });
    else afterOption(step, index, asks);
  };
  const pickOption = (pick) => afterOption({ ...pending.step, option: { pick, dialog: pending.choice.dialog } },
    pending.index, pending.asks);
  const startMaster = (n) => {
    const asks = mKind(n);
    if (asks === 'swap') setPending({ mode: 'swap', step: { master: n, swap: [1, 1] }, index: null });
    else if (asks === 'none') put({ master: n });
    else setPending({ mode: 'target', step: { master: n }, index: null, asks });
  };
  const pickTarget = (n) => {
    const { target, swap, ...rest } = pending.step;
    commit(n ? { ...rest, target: n } : rest);
  };
  const edit = (i) => {
    const step = steps[i];
    const kind = stepKind(step);
    setPlaying(null);
    if (kind === 'skill') startSkill(step, i, lineup(i)[step.skill[0] - 1]);
    else if (kind === 'enemy') setSteps(steps.map((x, j) => (j === i ? { enemy: (x.enemy % fieldSize) + 1 } : x)));   // the next enemy
    else setPending({ mode: kind === 'swap' ? 'swap' : kind === 'spell' ? 'spell' : 'target', step, index: i,
                      asks: kind === 'master' ? mKind(step.master) : null });
  };
  // an enemy tapped: target it at the cursor (replacing a target set just
  // before it), or take that target back
  const pickEnemy = (n) => {
    const i = cur ?? steps.length;
    const before = steps[i - 1];
    if (before && 'enemy' in before) {
      const next = before.enemy === n ? steps.filter((_, j) => j !== i - 1) : steps.map((x, j) => (j === i - 1 ? { enemy: n } : x));
      setSteps(next);
      if (cur != null && before.enemy === n) setCursor(cur - 1);
    } else if ((enemyAt(steps, i) ?? carried?.enemy) !== n) put({ enemy: n });
  };
  const addWave = () => { set(['plan', 'waves'], [...planWaves, { turns: [{}] }]); go(planWaves.length); };
  const addTurn = (wi) => {
    const list = planWaves[wi]?.turns ?? [];
    set(['plan', 'waves', wi, 'turns'], [...list, {}]);
    go(wi, list.length);
  };
  // a turn's branches: a new one asks its hand first, then starts as the turn (its steps and cards) on that hand
  const [branchHand, setBranchHand] = useState(null);       // the hand dialog: {n: the branch (0: a new one)}
  const saveBranchHand = (hand) => {
    const n = branchHand?.n ?? 0;
    if (!hand) return;
    if (n) { set([...turnPath, 'branches', n - 1, 'if'], withHandCondition(hand)); return; }
    const { if: _, branches: __, otherwise: ___, ...rest } = mainTurn ?? {};
    set([...turnPath, 'branches'], [...branches, { ...JSON.parse(JSON.stringify(rest)), if: withHandCondition(hand) }]);
    go(w, k, branches.length + 1);
  };
  const removeBranch = (n) => {
    const list = branches.filter((_, i) => i !== n - 1);
    set(turnPath, { ...mainTurn, branches: list.length ? list : undefined, otherwise: list.length ? mainTurn.otherwise : undefined });
    go(w, k, Math.min(n, list.length));
  };
  const waiting = b === 0 && branches.length > 0 && mainTurn?.otherwise === 'wait';     // the turn itself never plays
  // after the cards, as in the game: the next turn; on a Wave's last turn the
  // Wave goes on (another turn, from the map) or ends (the next Wave)
  const next = k < turns.length - 1
    ? { label: t('battle.nextTurn'), go: () => go(w, k + 1) }
    : w < waves.length - 1
      ? { label: t('battle.nextWave'), go: () => go(w + 1, 0) }
      : { label: t('battle.addNextWave'), go: addWave };
  const spellsLeft = MAX_SPELLS - spells + (pending?.mode === 'spell' && pending.index != null ? 1 : 0);
  const places = turn ? placesOf(turn) : [];
  // the free-slot list's outcomes: each rule over many shuffles, and whose NP the next turn uses
  const odds = useOdds(sim, viewTeam, w, k, sheet && Boolean(turn));
  const planOdds = useOdds(sim, team, 0, 0, true, true);
  const owner=store.state.value?.accounts?.activeId;
  const sampled=planOdds?.done&&!planOdds.error&&planOdds.source===dealt?planOdds.rows.plan:null;
  const advice=useMemo(()=>{
    if(!sim?.on)return battleAdvice(viewKey,team,owner);
    if(!dealt||sim.loading||!team.quest?.id)return null;
    return simulationAdvice(dealt,sampled);
  },[sim?.on,sim?.loading,team,viewKey,owner,dealt,sampled]);
  useLayoutEffect(()=>{
    if(sim?.on&&advice)rememberBattleAdvice(viewKey,team,owner,advice);
  },[sim?.on,advice,viewKey,team,owner]);
  const nextTurn = turns[k + 1] ?? waves[w + 1]?.turns?.[0] ?? null;
  const chargeFor = nextTurn ? npsOf(nextTurn).filter((p) => p >= 1 && p <= 3) : null;
  // NP colour after this turn's skills. Needs the quest trim (sim.data); the static letter is the fallback.
  const np = useMemo(() => {
    if (!sim?.data) return null;
    try {
      return npColours({ team: viewTeam, data: sim.data, settings: (sim.settings ?? []).map((s) => s ?? {}), colourOf, force: forces }, w, k);
    } catch (error) {
      console.error(error);
      return null;
    }
  }, [sim?.data, sim?.settings, team, w, k, b, forceKey]);
  // 指令卡 bust of each place at the step on screen. The trim's commands map a
  // limit onto that form's command card (灵基1–2 is card 1; 托勒密 灵基3 is card 3).
  const liveForms = useMemo(() => {
    if (!sim?.data) return null;
    try {
      return formAt({ team: viewTeam, data: sim.data, settings: (sim.settings ?? []).map((s) => s ?? {}), colourOf, force: forces }, w, k, moment);
    } catch (error) {
      console.error(error);
      return null;
    }
  }, [sim?.data, sim?.settings, team, w, k, b, forceKey, moment]);
  // by place (1-6) when given: the same servant twice (a support 雨之魔女 beside your own) is told apart
  const formOf = (name, place = null) => {
    const at = place != null && field[place - 1] === name ? place - 1 : field.indexOf(name);
    return at >= 0 ? liveForms?.[at] ?? null : null;
  };
  // the team slot (0-5: settings, art, ascension) of the servant at field place `place` at the step on screen
  const teamIndex = (name, place = null) => {
    const i = place != null ? Number(String(unitsAt(moment)[place - 1] ?? '').replace('@', '')) - 1 : -1;
    return i >= 0 && names[i] === name ? i : names.indexOf(name);
  };
  const art = (name, place = null) => {
    const pic = formPicture(sim?.data?.servants?.[name], formOf(name, place));
    if (pic) return formArt(servantOf(data, name), pic.limit, pic.face);
    const i = teamIndex(name, place);
    return i >= 0 ? placeArt(team, i, servantOf(data, name)) : 1;
  };
  const bustOf = (name, place = null) => {
    const live = formOf(name, place);
    const commands = sim?.data?.servants?.[name]?.commands;
    if (!commands) return null;
    return commandRow(commands, live ? pictureLimit(sim.data.servants[name], live.limit) : null);
  };
  const choicesOf = (name) => ascensionChoices(sim?.data?.servants?.[name]);
  // a skill's tooltip: the skill the place has at the step on screen (its form's, ranked up) at its
  // level, from the simulated battle; without one (no quest yet), the servant's own at the team's level
  const tipOf = (name, s, place = null) => {
    const live = formOf(name, place);
    const i = teamIndex(name, place);
    const skill = live?.skills?.[s - 1] ?? baseSkill(sim?.data?.servants?.[name], s);
    return skillTip(skill, live?.skillLv?.[s - 1] ?? sim?.settings?.[i]?.skills?.[s - 1] ?? null, t);
  };
  const masterTip = (n) => skillTip(sim?.data?.mc?.skills?.[n - 1] ?? null, null, t);
  // the turns a skill still cools down at the step on screen (name null: the mystic code's), null unknown
  const leftOf = (name, s, place = null) => {
    const cd = name == null ? liveForms?.mcCd : formOf(name, place)?.cd;
    return Array.isArray(cd) && Number.isFinite(cd[s - 1]) ? cd[s - 1] : null;
  };
  // an NP card's tooltip at the team's NP level: the NP of the place's form at the step on screen (its
  // limit's, else the one with none) in the card colour shown (a card change: 梅柳齐娜, 托勒密); without
  // a simulated battle (no quest yet), the servant's own
  const npTipOf = (name, place = null) => {
    const svt = name ? sim?.data?.servants?.[name] : null;
    const nps = svt?.nps ?? [];
    if (!nps.length) return '';
    const live = formOf(name, place);
    const limit = live?.limit ?? null;
    const colour = np?.[place != null && field[place - 1] === name ? place - 1 : field.indexOf(name)] ?? null;
    const forms = nps.filter((x) => limit != null && (x.limits ?? []).includes(limit));
    const pool = forms.length ? forms : nps.filter((x) => !(x.limits ?? []).length);
    const ofColour = (list) => list.find((x) => NP_CARD[x.card] === colour);
    // an NP its form changes to (tdChange: 玛修 圣骑士's shield to her sword for 2 turns, Buster) when the card shown
    // is that one's colour: the shield's list names the sword, which is no form's own
    const changes = new Set(pool.flatMap((x) => x.tdChange ?? []));
    const pick = ofColour(pool) ?? (colour ? ofColour(nps.filter((x) => changes.has(x.id))) : null) ?? pool[0] ?? nps[0];
    const i = teamIndex(name, place);
    return npTip(pick, (Number.isInteger(svt?.lockNp) ? svt.lockNp : null) ?? sim?.settings?.[i]?.np ?? null, t);
  };
  // a Grand servant's bond slot switched on the field (team place 1-6): its own CEs, or the support's
  const onGrandBond = (place, bond) => {
    const next = withGrandBond(team, place - 1, bond);
    if (next === team) return;
    if (team.supportPlace === place) set(['support'], next.support); else set(['ces'], next.ces);
  };
  const limitOf = (name, place = null) => {
    const i = teamIndex(name, place);
    const n = i >= 0 ? sim?.settings?.[i]?.limit : null;
    return Number.isInteger(n) && n >= 0 ? n : null;
  };
  // the 宝具 level 战斗模拟 fights a place's servant at: the place's own (⚙ 从者设置), else the roster's (a support: its
  // own, else 1); 终章's 玛修 at 5 whatever is set (sim.team's lockNp, else the same rule here before its data is read)
  const npOf = (name, place = null) => {
    const i = teamIndex(name, place);
    if (i < 0) return null;
    const locked = sim?.data?.servants?.[name]?.lockNp ?? lockedNp(name, team.quest);
    const n = locked ?? sim?.settings?.[i]?.np;
    return Number.isInteger(n) && n >= 1 ? { n, locked: locked != null } : null;
  };
  const onForm = (name, limit, place = null) => {
    const i = teamIndex(name, place);
    if (i < 0) return;
    set(['sim'], withLimit(team, i, limit));
    // the 出击 card shows that form's picture too (art files: 灵基1–4, then costumes, as the faces)
    const servant = servantOf(data, name);
    const pic = Number.isInteger(limit) ? formArt(servant, limit, choicesOf(name).find((o) => o.limit === limit)?.face) : null;
    const arts = servant?.arts ?? 0;
    if (Number.isInteger(pic) && pic <= arts) {
      const list = Array.from({ length: 6 }, (_, k) => team.art?.[k] ?? null);
      list[i] = pic === 1 ? null : pic;
      while (list.length && list[list.length - 1] == null) list.pop();
      set(['art'], list.length ? list : undefined);
    }
  };
  // 战斗模拟: this turn at each roll; the enemies, the gauges at the moment shown
  const simOn = Boolean(sim?.on && sim.result);
  const played = simOn ? turnResult(sim.result, w, k) : null;
  const simBranch = dealtBranch;        // which of the turn and its branches the sim's deal played
  // this turn as played: the sim's deal's, else the battle replayed with the picks forced (forcedRun)
  const ownRun = forcedRun ? turnResult(forcedRun, w, k) : played;
  const st = ownRun && (!ownRun.avg || (ownRun.avg.branch ?? 0) === b) ? ownRun : null;
  const simWave = simOn ? sim.result.avg.waves[w] : null;
  // Quest roster from sim.team (localized names + figures), same slot order as core/sim.js.
  const questWave = sim?.data?.quest?.waves?.[w];
  const fieldSize = Math.min(6, questWave?.slots ?? 3);   // three places, six on a big wave (as core/sim)
  const reserve = (questWave?.enemies ?? []).slice(fieldSize);   // waiting to come in, in order
  // each foe's HP as the Wave starts, its passives on (the quest lists it before: 冠位研鑽戦〔ライダー〕's
  // ノア・ゾーハル is 3,152,503 with 本能の警鐘, not 1,682,503), when the quest's data is loaded
  const startHp = useMemo(() => (sim?.data?.quest ? waveStartFoes(sim.data, w) : null), [sim?.data, w]);
  const roster = (questWave?.enemies ?? []).slice(0, fieldSize)
    .map((e, i) => {
      const n = screenOf(i);
      const hp = startHp?.find((x) => x.n === n)?.hp ?? e.hp ?? e.maxHp ?? 0;
      return { ...e, n, maxHp: hp, hp };
    })
    .sort((a, b) => a.n - b.n);
  const foes = simOn && st?.avg
    ? st.avg.start.hp.map((e) => {
      const lo = st.low?.end?.hp?.find((x) => x.n === e.n);
      const hi = st.high?.end?.hp?.find((x) => x.n === e.n);
      const meta = simWave?.enemies?.find((x) => x.n === e.n) ?? roster.find((x) => x.n === e.n);
      const kill = lo && lo.hp <= 0 ? 'sure' : hi && hi.hp <= 0 ? 'maybe' : 'no';
      // which of the chain's attacks fells it at the lowest roll (1-based, in the order they resolve, as Laplace):
      // the enemy row is the turn as a whole, so it says when, not only whether (78318: the minions at #1 and #2)
      const fell = kill === 'sure' ? (st.low?.chain ?? []).findIndex((c) => (c.targets ?? []).some((x) => x.n === e.n && (x.killed || x.hpAfter <= 0))) : -1;
      return { ...e, face: e.face ?? meta?.face, figure: e.figure ?? meta?.figure, art: e.art ?? meta?.art,
               name: e.name ?? meta?.name, className: e.className ?? meta?.className,
               after: st.avg.end.hp.find((x) => x.n === e.n)?.hp ?? e.hp,
               kill, killAt: fell >= 0 ? fell + 1 : null };
    })
    : simOn && simWave?.enemies
      ? simWave.enemies.map((e) => {
        const meta = roster.find((x) => x.n === e.n);
        return { ...e, maxHp: e.hp, face: e.face ?? meta?.face, figure: e.figure ?? meta?.figure,
                 art: e.art ?? meta?.art, name: e.name ?? meta?.name, className: e.className ?? meta?.className };
      })
      : (roster.length ? roster : null);
  const gauges = st?.avg ? (moment > 0 ? st.avg.steps[moment - 1]?.gauges : st.avg.start.gauges) ?? st.avg.start.gauges : null;
  // HP at the same moment (null on data trimmed before HP growth was kept)
  const hps = st?.avg ? (moment > 0 ? st.avg.steps[moment - 1]?.hps : st.avg.start.hps) ?? st.avg.start.hps ?? null : null;
  // the front row's buffs at the same moment (null on a result made without them)
  const buffs = st?.avg ? (moment > 0 ? st.avg.steps[moment - 1]?.buffs : st.avg.start.buffs) ?? st.avg.start.buffs ?? null : null;
  const lowNp = st?.avg ? st.avg.chain.filter((x) => x.low).map((x) => x.place) : [];
  const turnVerdict = !st || !simWave?.known ? (played?.avg && simWave?.known ? 'other' : null) : !st.avg ? 'unused' : st.low?.cleared ? 'sure' : st.lucky?.cleared ? 'crits' : st.high?.cleared ? 'maybe' : 'no';
  const turnOdds = Math.round((st?.lucky?.critOdds ?? 0) * 100);
  const simMap = simOn ? waves.map((_, wi) => ({
    verdict: shuffled(waveVerdict(sim, wi), ((planOdds?.done && !planOdds.error ? planOdds.rows : planOdds?.last) ?? {}).plan?.waves?.[wi]?.cleared ?? null),
    clearAt: sim.result.avg.waves[wi]?.cleared ? sim.result.avg.waves[wi].turns.at(-1)?.k ?? null : null,
    played: new Set((sim.result.avg.waves[wi]?.turns ?? []).map((x) => x.k)),
  })) : null;

  return html`
    <${Support.Provider} value=${supportHere}>
    <header class="k-bar tm-head">
      ${bar?.left}
      <span class="k-grow"></span>
      <div class="k-seg tm-view" role="tablist" aria-label=${t('nav.teams')}>
        <button type="button" role="tab" aria-selected=${String(!sheet && !overview)} class=${sheet || overview ? '' : 'is-on'} disabled=${!turn}
                onClick=${() => { setOverview(false); setSheet(false); }}>① ${t('battle.viewSkills')}</button>
        <button type="button" role="tab" aria-selected=${String(sheet && !overview)} class=${sheet && !overview ? 'is-on' : ''} disabled=${!turn}
                onClick=${() => { setOverview(false); setPending(null); setPlaying(null); setSheet(true); }}>② ${t('battle.viewCards')}</button>
        ${sim && html`<button type="button" role="tab" aria-selected=${String(overview)} class=${overview ? 'is-on' : ''} title=${t('sim.ov.hint')}
                onClick=${() => { setPending(null); setPlaying(null); setOverview(true); }}>${t('battle.viewSim')}</button>`}
      </div>
      <span class="k-grow"></span>
      ${sim && html`
        <label class="k-sw tm-sim" title=${t('sim.toggleHint')}>
          <small>${t('sim.toggle')}</small>
          <input type="checkbox" checked=${Boolean(sim.on)} onChange=${() => sim.setOn(!sim.on)} /><i></i>
        </label>`}
      ${wave && filed && html`
        <${WaveTools} w=${w} storedWave=${stored ? stored[w] : undefined} filed=${filed} dirty=${dirty[w]} onSave=${onSaveWave} />`}
      ${bar?.right}
    </header>
    ${bar?.under}
    ${advice?.length>0&&html`<div class="tm-advice" role="status">
      <${Icon} name="warn" size=${16}/>
      <span><b>${sim?.on?'模拟提示':'上次模拟'}</b> ${advice.join('')}</span>
      ${bar?.onLineup&&html`<button type="button" class="k-btn small" onClick=${bar.onLineup}>仍去出击配置 →</button>`}
    </div>`}
    <div class="k-body tm-panel tm-body">
    ${overview && html`<${SimOverview} sim=${sim} team=${team} set=${set} data=${data} art=${art} onGo=${go} />`}
    <div class="bt-stage" hidden=${overview}>
      <div class="bt-bar">
        <${BattleMap} waves=${waves} at=${{ wave: w, turn: k }} dirty=${dirty} warnAt=${warnAt} onGo=${go} onAddWave=${addWave} sim=${simMap} />
        ${sim?.on && html`<${SimTools} sim=${sim} team=${team} set=${set} />`}
        ${undoAuto && html`<${AutoPlanUndo} onDismiss=${() => setUndoAuto(null)}
              onUndo=${() => {
                set(['plan', 'waves'], undoAuto.waves);
                // the ascensions a share's plan set go back too
                if ('sim' in undoAuto) set(['sim'], undoAuto.sim);
                setUndoAuto(null); go(0, 0);
              }} />`}
        ${sim && html`<${AutoPlanButton} sim=${sim} team=${team}
              onApply=${(next, { roll, limits } = {}) => {
                const ascend = limits && Object.keys(limits).length;
                setUndoAuto((u) => ({ waves: u?.waves ?? planWaves, applied: JSON.stringify(next),
                  ...(u && 'sim' in u ? { sim: u.sim } : ascend ? { sim: team.sim } : {}) }));
                setPending(null); setPlaying(null); setCursor(null); set(['plan', 'waves'], next);
                // the roll the plan was judged at goes with it (team.sim.roll, ⚙ 伤害随机数), and the ascensions a
                // share's plan holds in where the team set none (sharefind.js shareLimits)
                let simNext = typeof roll === 'number' ? { ...(team.sim ?? {}), roll } : team.sim;
                if (ascend) for (const [p, limit] of Object.entries(limits)) simNext = withLimit({ ...team, sim: simNext }, Number(p) - 1, limit);
                if (simNext !== team.sim) set(['sim'], simNext);
                go(0, 0);
              }} />`}
        ${wave && html`
          <${WaveTools} part="row" w=${w} storedWave=${stored ? stored[w] : undefined} filed=${filed} dirty=${dirty[w]}
            onRemoveWave=${() => { set(['plan', 'waves', w], undefined); go(Math.max(0, w - 1)); }}
            onRevert=${() => set(['plan', 'waves', w], stored[w])}
            waveEmpty=${blankWave(wave)} allEmpty=${waves.length === 1 && blankWave(waves[0])}
            onClearWave=${() => { setPending(null); setPlaying(null); setCursor(null); set(['plan', 'waves', w], { ...wave, turns: [{}] }); go(w, 0); }}
            onClearAll=${() => { setPending(null); setPlaying(null); setCursor(null); set(['plan', 'waves'], [{ turns: [{}] }]); go(0, 0); }} />`}
      </div>

      ${wave && turn && html`
        <${BranchTabs} turn=${mainTurn} at=${b} sim=${simBranch} names=${lineup(0)} onGo=${(n) => go(w, k, n)}
          onRemove=${removeBranch} onHand=${() => setBranchHand({ n: b })}
          onOtherwise=${(v) => set([...turnPath, 'otherwise'], v)} />`}
      ${branchHand && html`<${HandDialog} hand=${branchHand.n ? handCondition(branches[branchHand.n - 1]) : null} names=${lineup(0).slice(0, 3)}
          data=${data} art=${art} onSave=${saveBranchHand} onClose=${() => setBranchHand(null)} />`}
      ${waiting && html`
        <div class="bt-branch-waiting">
          <p class="muted hint">${t('battle.branch.waiting')}</p>
          <div class="bt-script-where"><${TurnNav} where=${{ w, k, turn: battleTurn(waves, w, k), of: turns.length }} onTurn=${(n) => go(w, n)}
            onAddTurn=${() => addTurn(w)} onRemoveTurn=${() => { set(turnPath, undefined); go(w, Math.max(0, k - 1)); }} /></div>
        </div>`}
      ${waiting ? null : wave && turn
        ? html`
          <div class="bt-studio ${sheet ? 'has-sheet' : ''}">
            ${!sheet && html`
            <div class="bt-field ${playing != null ? 'is-playing' : ''} ${cur != null && !sheet ? 'is-inserting' : ''}">
              <div class="bt-top">
                <${Enemies} target=${enemyAt(steps, moment)} carried=${carried} acting=${acting?.enemy ?? null} onPick=${pickEnemy} foes=${foes} reserve=${reserve} size=${fieldSize} />
              </div>
              ${cur != null && playing == null && html`<p class="bt-inserting">▸ ${t('battle.insertingAt', { n: cur + 1 })}
                <button type="button" class="chip-btn" onClick=${() => setCursor(null)} title=${t('battle.cursorEnd')}><${Icon} name="x" size=${12} /></button></p>`}
              ${playing != null && html`<p class="bt-inserting is-playing"><${Icon} name="play" size=${11} />${t('battle.playingStep', { n: playing + 1, of: steps.length })}</p>`}
              <${Command} front=${field.slice(0, 3)} back=${field.slice(3)} data=${data} art=${art} bustOf=${bustOf} team=${team} steps=${steps} units=${unitsAt} field=${unitsAt(moment)}
                history=${history} acting=${acting} gauges=${gauges} hps=${hps} buffs=${buffs} lowNp=${lowNp} spells=${spells}
                onSpell=${() => setPending({ mode: 'spell', step: { spell: 'np' }, index: null })}
                choicesOf=${choicesOf} limitOf=${limitOf} npOf=${npOf} onForm=${onForm} onGrandBond=${onGrandBond} tipOf=${tipOf} masterTip=${masterTip} leftOf=${leftOf} sim=${sim}
                onSkill=${(p, s, name) => { setPlaying(null); startSkill({ skill: [p, s] }, null, name); }}
                onMaster=${(n) => { setPlaying(null); startMaster(n); }} />
              ${pending?.mode === 'option' && html`
                <${OptionDialog} pending=${pending} onPick=${pickOption} onCancel=${() => setPending(null)} />`}
              ${pending?.mode === 'target' && html`
                <${TargetDialog} pending=${pending} front=${field.slice(0, 3)} data=${data} art=${art} asks=${pending.asks} onPick=${pickTarget}
                  onSwap=${() => setPending({ ...pending, mode: 'swap', step: { master: pending.step.master, swap: [1, 1] } })}
                  onCancel=${() => setPending(null)} />`}
              ${pending?.mode === 'swap' && html`
                <${SwapDialog} pending=${pending} lineup=${field} data=${data} art=${art}
                  onDone=${(swap) => commit({ master: pending.step.master, swap })} onCancel=${() => setPending(null)} />`}
              ${pending?.mode === 'spell' && html`
                <${SpellDialog} pending=${pending} front=${field.slice(0, 3)} data=${data} art=${art} left=${spellsLeft}
                  onDone=${commit} onCancel=${() => setPending(null)} />`}
            </div>
            <${Script} key=${`${w}.${k}.${b}`} steps=${steps} path=${path} set=${set} lineup=${lineup} data=${data} team=${team}
              flags=${found.steps} cursor=${cur} playing=${playing} places=${places} front=${end.slice(0, 3)} art=${art} bustOf=${bustOf}
              onCursor=${setCursor} onHover=${(i) => { if (playing == null) setHover(i); }} onEdit=${edit}
              onPlay=${() => { setHover(null); setPlaying(playing != null ? null : 0); }} onCards=${() => { setPending(null); setPlaying(null); setSheet(true); }}
              where=${{ w, k, turn: battleTurn(waves, w, k), of: turns.length }} onTurn=${(n) => go(w, n)} onAddTurn=${() => addTurn(w)} onRemoveTurn=${() => { set(turnPath, undefined); go(w, Math.max(0, k - 1)); }} onAddBranch=${branches.length < MAX_BRANCHES ? () => setBranchHand({ n: 0 }) : null} verdict=${turnVerdict} critP=${turnOdds} skips=${st?.avg?.steps ?? null} np=${np}>
              <${Explain} turn=${turn} steps=${steps} start=${lineup(0)} end=${end} last=${k === turns.length - 1} waves=${waves} w=${w} found=${found} />
            </${Script}>
            `}
            ${sheet && html`
              <${CardSheet} key=${`${w}.${k}.${b}`} turn=${turn} path=${path} keepHand=${b > 0} onAddBranch=${branches.length < MAX_BRANCHES ? () => setBranchHand({ n: 0 }) : null} set=${set} front=${end.slice(0, 3)} back=${end.slice(3)}
                start=${lineup(0).slice(0, 3)} data=${data} art=${art} bustOf=${bustOf} deckOf=${(name) => deckColours(sim?.data?.servants?.[name]?.cards)} odds=${odds} wave=${w} chargeFor=${chargeFor}
                goal=${autoGoal(viewTeam.plan, w, k)} last=${k >= turns.length - 1}
                onClose=${() => setSheet(false)} next=${next} st=${st}
                gauges=${gauges} hps=${hps} lowNp=${lowNp} np=${np} npTipOf=${npTipOf} verdict=${turnVerdict} critP=${turnOdds} where=${{ w, k, turn: battleTurn(waves, w, k), of: waves.length }}
                enemies=${html`<${Enemies} target=${enemyAt(steps, steps.length)} carried=${carried} acting=${null} onPick=${pickEnemy} foes=${foes} reserve=${reserve} size=${fieldSize} />`} />`}
          </div>
`
        : wave
          ? html`<p class="muted hint">${t('battle.noTurns')}</p>`
          : html`<p class="muted hint">${t('run.noPlan')}</p>`}
    </div>
    </div>
    </${Support.Provider}>`;
}
