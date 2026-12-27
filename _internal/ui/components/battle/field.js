// 战斗计划 (components/battle.js): the field, as the game's battle screen draws it.  The enemies' plates
// along the top, the front row's places (art, HP, NP gauge, buffs, skills), the support's 助战 tag wherever
// it stands, and the faces the dialogs and the card screen show.
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import { html } from '../../core/html.js';
import { store, t } from '../../core/app.js';
import { Icon } from '../icons.js';
import { clsName } from '../servant-picker.js';
import { AscensionSelect, enemyClassUrl, enemyFigureUrl, fmt } from '../sim.js';
import { choiceOf, transformOf } from '../../core/choices.js';
import { cardArtUrl, classIconUrl, commandArtUrl, faceUrl, masterFaceUrl, masterSkills, servantOf, skillUrl, spellUrl } from '../../core/resources.js';
import { MAX_SPELLS, skillUses, keptLevels, grandSettings, lockedLimit } from '../../core/team.js';
import { Gauge } from './odds.js';

export const PLACES = [1, 2, 3];
// Where the support stands at the moment the screen shows: six booleans by
// place (supportTracker), so a 助战 tag goes on that servant wherever it is.
export const Support = createContext([]);

export function SupportTag({ p }) {
  const here = useContext(Support);
  return here[p - 1] ? html`<i class="bt-support" title=${t('battle.supportHint')}>${t('battle.supportTag')}</i>` : null;
}

// A Grand servant's bond slot, its two exclusive options side by side as a switch: 初始 (the bond CE's
// effect) or NP50 (Grand Connect: 50% NP at the start), the setting the 出击 page and the support
// picker write; 战斗模拟 counts the one picked.  Shown only when that place has a bond CE equipped
// (empty / 卸下: no switch — that is 无羁绊礼装).
function BondSwitch({ value, onPick }) {
  return html`
    <span class="bt-bond" role="radiogroup" aria-label=${t('run.bondType')} title=${t('run.bondTypeOwnHint')}
          onClick=${(e) => e.stopPropagation()}>
      ${['initial', 'np50'].map((b) => html`
        <button type="button" role="radio" aria-checked=${String(value === b)} class=${value === b ? 'is-on' : ''}
                onClick=${() => value !== b && onPick?.(b)}>${t('run.bondType.' + b)}</button>`)}
    </span>`;
}

export function Face({ data, name, art, cls = 'bt-face' }) {
  const servant = servantOf(data, name);
  if (servant) return html`<img class=${cls} src=${faceUrl(servant, art)} alt="" />`;
  return html`<span class="${cls} is-blank" aria-hidden="true">${name ? name.slice(0, 1) : '—'}</span>`;
}

// A skill as the game shows it; one still cooling down at this step (`left`: its turns, from the
// simulated battle; a skill that starts the battle charging too) is dimmed and can't be tapped (the
// battle would skip it).  Without the sim's cooldowns (no quest yet) one used in an earlier turn is
// dimmed with the turn it was used in, and stays tappable: a cooldown cut may have made it ready.
function SkillButton({ icon, label, used, last, left = null, choice = false, transform = false, acting = false, disabled = false, onClick, no = null, cls = '', tip = '' }) {
  const cooling = !used && (left != null ? left > 0 : Boolean(last));
  const why = !cooling ? null : left > 0 ? t('battle.cooling', { n: left })
    : t('battle.lastUsed', { n: last.turn, w: last.w + 1, k: last.k + 1 });
  const title = why ? `${label} · ${why}` : label;
  return html`
    <button type="button" class="bt-skill ${cls} ${cooling ? 'is-cooling' : ''} ${acting ? 'is-acting' : ''} ${used > 0 ? 'is-used' : ''}"
            title=${tip ? `${title}\n\n${tip}` : title} aria-label=${title} aria-description=${tip || null} disabled=${disabled || (cooling && left > 0)} onClick=${onClick}>
      ${icon ? html`<img src=${icon} alt="" />` : html`<span>${label.replace(/\D/g, '').slice(-1) || '?'}</span>`}
      ${used > 0 && html`<b class="bt-used">${no ?? (used > 1 ? `×${used}` : '✓')}</b>`}
      ${choice && html`<i class="bt-has-choice" aria-hidden="true">?</i>`}
      ${transform && html`<i class="bt-has-choice is-transform" aria-hidden="true">变</i>`}
      ${last && !used && html`<b class="bt-last" aria-hidden="true">${t('battle.turnShort', { n: last.turn })}</b>`}
    </button>`;
}

function FoePic({ foe, size = '' }) {
  const src = foe ? enemyFigureUrl(foe) : null;
  const cls = foe?.className ? enemyClassUrl(foe.className) : null;
  return html`
    <span class=${'bt-foe-pic ' + size}>
      ${src ? html`<img src=${src} alt="" loading="lazy" onError=${(e) => { e.currentTarget.hidden = true; }} />`
        : html`<i aria-hidden="true">${foe?.name ? foe.name.slice(0, 1) : '?'}</i>`}
      ${cls && html`<img class="bt-foe-cls" src=${cls} alt=${foe.className} onError=${(e) => { e.currentTarget.hidden = true; }} />`}
    </span>`;
}

export function Enemies({ target, carried, acting, onPick, foes = null, reserve = [], size = 3 }) {
  const kept = !target && carried ? carried.enemy : null;
  const foeAt = (n) => t('battle.foe.' + n);
  const note = target ? t('battle.targeting', { foe: foeAt(target) })
    : kept ? t('battle.targetKept', { foe: foeAt(kept), k: carried.k + 1 }) : t('battle.autoTarget');
  const six = Math.max(3, size, ...(foes ?? []).map((f) => f.n ?? 0)) > 3;
  const places = six ? [4, 5, 6, 1, 2, 3] : [1, 2, 3];
  return html`
    <div class="bt-foes" role="group" aria-label=${`${t('battle.enemies')} · ${note}`}>
      <div class="bt-foes-field ${six ? 'is-six' : ''}">
      ${places.map((n) => {
        const foe = foes?.find((x) => x.n === n) ?? null;
        const maxHp = foe?.maxHp || foe?.hp || 1;
        const nowHp = foe?.after != null ? foe.after : (foe?.hp ?? 0);
        const startHp = foe?.hp ?? nowHp;
        const share = foe ? Math.max(0, startHp) / maxHp : 1;          // HP at step start (ghost)
        const after = foe ? Math.max(0, nowHp) / maxHp : share;        // remaining after chain: the solid bar and the number
        const dealt = foe?.after != null ? Math.max(0, foe.hp - foe.after) : 0;
        // the hover: HP alone, each figure once (the max only when it isn't the HP already shown)
        const ofMax = (hp) => (foe?.maxHp && foe.maxHp !== hp ? ` / ${fmt(foe.maxHp)}` : '');
        const hpDetail = foe
          ? (dealt > 0 ? `HP ${fmt(foe.hp)} → ${fmt(foe.after)}${ofMax(foe.hp)} (−${fmt(dealt)})` : `HP ${fmt(nowHp)}${ofMax(nowHp)}`)
          : '';
        const aim = t(target === n ? 'battle.enemyUntarget' : 'battle.enemyTarget', { foe: foeAt(n) });
        const aimed = target === n || kept === n;
        return html`
        <button type="button" class="bt-foe ${target === n ? 'is-target' : ''} ${kept === n ? 'is-kept' : ''} ${acting === n ? 'is-acting' : ''}
                       ${foes && !foe ? 'is-none' : ''} ${foe?.kill ? `is-kill-${foe.kill}` : ''}"
                aria-pressed=${target === n} aria-label=${foe ? `${foe.name} · ${hpDetail} · ${aim}` : aim} title=${foe ? hpDetail : aim}
                onClick=${() => onPick(n)}>
          <${FoePic} foe=${foe} />
          ${aimed && html`<i class="bt-foe-aim" aria-hidden="true"><${Icon} name="reticle" size=${12} /></i>`}
          <span class="bt-foe-body">
            <span class="bt-foe-name">${foe ? foe.name : t('battle.enemyN', { foe: foeAt(n) })}</span>
            <span class="bt-foe-hp" aria-hidden="true">
              ${foe && html`<i style=${`width: ${share * 100}%`}></i><i class="is-after" style=${`width: ${after * 100}%`}></i>`}
            </span>
            <span class="bt-foe-meta">
              <em class="k-num">${foe ? fmt(Math.max(0, nowHp)) : '—'}</em>
              ${foe?.kill === 'sure' && foe.killAt ? html`<b class="is-sure" title=${t('sim.killAtHint', { n: foe.killAt })}>${t('sim.killAt', { n: foe.killAt })}</b>`
                : foe?.kill === 'sure' ? html`<b class="is-sure">✓ ${t('sim.killsShort')}</b>`
                : foe?.kill === 'maybe' ? html`<b class="is-maybe">~ ${t('sim.killsShort')}</b>`
                : dealt > 0 ? html`<b class="is-left k-num">−${fmt(dealt)}</b>` : null}
            </span>
          </span>
        </button>`;
      })}
      </div>
      ${reserve.length > 0 && html`
        <div class="bt-foes-queue" title=${reserve.map((e, i) => `${i + 1}. ${e.name} · HP ${fmt(e.hp)}`).join('\n')}>
          <small>${t('battle.reserveFoes', { n: reserve.length })}</small>
          <span class="bt-foes-queue-list">
            ${reserve.slice(0, 6).map((e) => html`<${FoePic} foe=${e} size="is-mini" />`)}
            ${reserve.length > 6 && html`<i class="bt-foes-more">+${reserve.length - 6}</i>`}
          </span>
        </div>`}
    </div>`;
}

// A servant's buffs as the game shows them over its skills: small icons, oldest first, the bottom
// row filling first and a second row over it; the rest as +N.  Each says its name and how long it
// lasts; the whole list is the row's tooltip.  `list`: [[icon, name, turns, count]] (core/sim.js buffView).
const BUFFS_SHOWN = 20;
function BuffRow({ list }) {
  if (!list?.length) return null;
  const last = (turns, count) => [turns > 0 ? t('battle.buffTurns', { n: turns }) : '', count > 0 ? t('battle.buffTimes', { n: count }) : '']
    .filter(Boolean).join(' · ');
  const line = ([, name, turns, count]) => [name, last(turns, count)].filter(Boolean).join(' — ');
  const extra = list.length - BUFFS_SHOWN;
  return html`
    <div class="bt-buffs" title=${list.map(line).join('\n')} aria-label=${t('battle.buffs', { n: list.length })}>
      ${list.slice(0, BUFFS_SHOWN).map((b) => html`<img src=${b[0]} alt="" title=${line(b)} loading="lazy" />`)}
      ${extra > 0 && html`<b>+${extra}</b>`}
    </div>`;
}

// A servant's HP as the game shows it over the NP gauge: HP at the bar's left, the number over its
// right end, a bar that goes red under 30% (the simulator's: a full bar at the start, then the
// team's own HP costs, demerits and heals; there is no enemy turn).
export function HpBar({ value }) {
  if (!Array.isArray(value) || value[0] == null) return null;
  const [hp, max] = value;
  const share = max ? Math.max(0, Math.min(1, hp / max)) : 1;
  return html`
    <span class="bt-hp ${share < 0.3 ? 'is-low' : ''} ${hp <= 0 ? 'is-dead' : ''}" title=${t('sim.hp', { hp: hp.toLocaleString(), max: (max ?? hp).toLocaleString() })}>
      <b class="bt-lab">HP</b><em class="bt-num">${hp.toLocaleString()}</em>
      <span class="bt-hp-bar"><i style=${`width: ${share * 100}%`}></i></span>
    </span>`;
}

// A servant in the front row, as on the game's battle screen: the bust with its
// three skills along the foot, then the class mark, the NP gauge and the name
// (with the level, when farming has read it).
function UnitArt({ data, name, art, bust = null }) {
  const servant = servantOf(data, name);
  if (!servant) return html`<span class="bt-unit-art is-blank" aria-hidden="true">${name ? name.slice(0, 1) : ''}</span>`;
  if (bust && Number.isInteger(bust.index) && bust.index > 0) {
    // 指令卡 side bust for this form. The local cards file first; Atlas's copy
    // when that file was never imported (costume cards, or a missing pack).
    return html`<img key=${'c' + bust.index} class="bt-unit-art is-command" src=${commandArtUrl(servant, bust.index)} alt=""
      onError=${(e) => {
        const img = e.currentTarget;
        if (bust.url && img.dataset.cmd !== '1') { img.dataset.cmd = '1'; img.src = bust.url; return; }
        img.hidden = true;
      }} />`;
  }
  return html`<img key=${'a' + art(name)} class="bt-unit-art" src=${cardArtUrl(data, servant, art(name))} alt=""
    onError=${(e) => { const img = e.currentTarget; if (img.dataset.face) { img.hidden = true; return; } img.dataset.face = '1'; img.classList.add('is-face'); img.src = faceUrl(servant, art(name)); }} />`;
}

// The front row, the back row and the mystic code: what a turn is made of.
// `acting` lights the step being looked at (preview, or the step hovered in
// the script): its skill, its target, the pair of an Order Change.
// Skill use is keyed by unit (team-place tokens, unitTokens): `units(i)` the six
// before step i, `field` the six shown; so the same servant twice is told apart.
export function Command({ front, back, data, art, bustOf, team, steps, units, field, history, acting, onSkill, onMaster, onSpell, spells = 0, gauges = null, hps = null, buffs = null, lowNp = [], choicesOf, limitOf, npOf = null, onForm, onGrandBond = null, tipOf = null, masterTip = null, leftOf = null, sim = null }) {
  const uses = skillUses(steps, units);
  const master = team.master;
  const mSkills = masterSkills(data, master?.equip) ?? [];
  const roster = store.state.value.roster?.servants?.[team.server] ?? null;     // levels read while farming
  const firstAt = new Map();                 // a skill -> the number of the first step that uses it
  steps.forEach((step, i) => {
    const key = 'skill' in (step ?? {}) ? `s${units(i)[step.skill[0] - 1] || `#${step.skill[0]}`}.${step.skill[1]}`
      : 'master' in (step ?? {}) ? `m${step.master}` : null;
    if (key && !firstAt.has(key)) firstAt.set(key, i + 1);
  });
  return html`
    <div class="bt-command">
      <div class="bt-front">
        ${PLACES.map((p) => {
          const name = front[p - 1];
          const servant = servantOf(data, name);
          const forms = name && choicesOf ? choicesOf(name) : [];
          // 终章's 玛修: in 圣骑士 whatever is set (sim.team's lockLimit, else the same rule here before its data is read)
          const fixed = name ? sim?.data?.servants?.[name]?.lockLimit ?? lockedLimit(name, team.quest) : null;
          const starting = fixed ?? (name && limitOf ? limitOf(name, p) : null);
          // the level 战斗模拟 uses: this place's own (⚙ 从者设置, kept in the team file), else the
          // roster's; a support is not the account's, so only its own. `field` names the team place.
          const place = Number(String(field?.[p - 1] ?? '').replace('@', '')) || null;
          const own = place ? team.sim?.units?.[place - 1]?.level ?? null : null;
          const support = place != null && team.supportPlace === place;
          // the support's ascension is not the account's: its picker stays greyed (the default) until clicked
          const locked = Boolean(name) && support && !Number.isInteger(team.sim?.units?.[place - 1]?.limit);
          const level = !name ? null : own ?? (support ? null : ((roster?.[servant?.name ?? name] ?? roster?.[name]) ?? (place ? keptLevels(team, place - 1) : null))?.level ?? null);
          const np = name && npOf ? npOf(name, p) : null;        // the 宝具 level 战斗模拟 uses (终章's 玛修: 5, fixed)
          const cls = [name ? '' : 'is-empty', acting?.place === p ? 'is-acting' : '', acting?.target === p ? 'is-targeted' : '',
                       acting?.swap?.[0] === p ? 'is-swapping' : ''].join(' ');
          return html`
            <div class="bt-unit ${cls}">
              <div class="bt-portrait">
                <${UnitArt} data=${data} name=${name} art=${(n) => art(n, p)} bust=${name && bustOf ? bustOf(name, p) : null} />
                ${name && html`<${AscensionSelect} className="bt-form" choices=${forms} limit=${starting} locked=${locked && fixed == null} support=${support}
                  disabled=${fixed != null} title=${fixed != null ? t('battle.form.lockedPillar') : null}
                  onPick=${(limit) => onForm?.(name, limit, p)} />`}
                ${np && html`<span class="bt-np ${np.locked ? 'is-locked' : ''}"
                  title=${t(np.locked ? 'battle.npLvLocked' : 'battle.npLvTip', { n: np.n })}>${t('battle.npLv', { n: np.n })}</span>`}
                <${SupportTag} p=${p} />
                ${(() => {
                  const g = name && place && onGrandBond ? grandSettings(team, place - 1) : null;
                  return g?.grand && g.grandCes?.[0] && html`
                  <${BondSwitch} value=${g.grandBond} onPick=${(b) => onGrandBond(place, b)} />`;
                })()}
                ${buffs && name && html`<${BuffRow} list=${buffs[p - 1]} />`}
                <div class="bt-skills">
                  ${PLACES.map((s) => html`
                    <${SkillButton} icon=${servant ? skillUrl(servant.skills[s - 1]) : null}
                      label=${t('seq.skill', { who: name || t('battle.emptyPlace'), skill: s })} choice=${Boolean(choiceOf(name, s))}
                      transform=${transformOf(name, s)} acting=${acting?.place === p && acting?.skill === s}
                      used=${uses.get(`s${field[p - 1] || `#${p}`}.${s}`) ?? 0} no=${firstAt.get(`s${field[p - 1] || `#${p}`}.${s}`) ?? null}
                      last=${name && field[p - 1] ? history.get(`s${field[p - 1]}.${s}`) : null} disabled=${!name}
                      left=${name && leftOf ? leftOf(name, s, p) : null}
                      tip=${name && tipOf ? tipOf(name, s, p) : ''} onClick=${() => onSkill(p, s, name)} />`)}
                </div>
              </div>
              <div class="bt-foot">
                ${servant?.cls && html`<span class="bt-clsbox">
                  <img class="bt-cls" src=${classIconUrl(servant)} alt=${servant.cls} title=${`${servant.cls} · ${servant.star ?? 0}★`}
                       onError=${(e) => { const img = e.currentTarget;      // no framed icon yet (tools/atlas.py): the plain one
                         if (img.dataset.plain) img.hidden = true;
                         else { img.dataset.plain = '1'; img.src = enemyClassUrl(servant.cls[0].toLowerCase() + servant.cls.slice(1)); } }} />
                  <small>${clsName(servant.cls)}</small></span>`}
                <div>
                  ${hps && name && html`<${HpBar} value=${hps[p - 1]} />`}
                  ${gauges && name && html`<${Gauge} value=${gauges[p - 1]} low=${lowNp.includes(p)} />`}
                  <span class="bt-name" title=${name || ''}>${level && html`<b>Lv ${level}</b>`}${name || t('battle.emptyPlace')}</span>
                </div>
              </div>
            </div>`;
        })}
      </div>
      <div class="bt-strip">
        <div class="bt-mc">
          <span class="bt-mc-face" title=${master?.equip ?? t('battle.masterSkills')}>
            ${master?.equip && data
              ? html`<img src=${masterFaceUrl(master.equip, master.look)} alt="" onError=${(e) => { e.currentTarget.hidden = true; }} />`
              : html`<${Icon} name="master" size=${18} />`}
          </span>
          <span class="bt-mc-name"><small>${t('run.masterCard')}</small><b title=${master?.equip ?? ''}>${master?.equip ?? t('run.noMasterSkills')}</b></span>
          <div class="bt-mc-skills">
            ${PLACES.map((n) => {
              const label = mSkills[n - 1] || t('seq.master', { skill: n });
              return html`<${SkillButton} cls="is-master" icon=${mSkills[n - 1] ? skillUrl(mSkills[n - 1]) : null}
                label=${`${t('seq.master', { skill: n })} · ${label}`} acting=${acting?.master === n}
                used=${uses.get(`m${n}`) ?? 0} no=${firstAt.get(`m${n}`) ?? null} last=${history.get(`m${n}`)}
                left=${leftOf ? leftOf(null, n) : null}
                tip=${masterTip ? masterTip(n) : ''} onClick=${() => onMaster(n)} />`;
            })}
          </div>
        </div>
        <span class="k-grow"></span>
        <button type="button" class="bt-crest" disabled=${spells >= MAX_SPELLS} title=${t('battle.spell')} onClick=${onSpell}>
          <img src=${spellUrl()} alt="" onError=${(e) => { e.currentTarget.hidden = true; }} />
          <span>${t('battle.spell')} <b>${MAX_SPELLS - spells}</b> / ${MAX_SPELLS}</span>
        </button>
        <div class="bt-backrow" aria-label=${t('teams.step.back')}>
          <span class="bt-row-label">${t('battle.backRow')}</span>
          ${back.map((name, i) => html`
            <span class="bt-back ${acting?.swap?.[1] === i + 4 ? 'is-swapping' : ''}" title=${name || t('battle.emptyPlace')}>
              <${Face} data=${data} name=${name} art=${art(name, i + 4)} cls="bt-face small" />
              <${SupportTag} p=${i + 4} />
            </span>`)}
        </div>
      </div>
    </div>`;
}
