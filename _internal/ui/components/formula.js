// 显示伤害公式: one hit's damage, term by term, as 战斗模拟 worked it (core/sim.js formulaOf), at
// the lowest, middle and highest roll, and the buffs on both sides that fed it.  Opened from a
// chain slot's damage row on 战斗 when ⚙ Servants' "Show damage formula" is on.
import { useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { html } from '../core/html.js';
import { t } from '../core/app.js';
import { Modal } from './modal.js';

const KEY = 'witchalice.simFormula';
function saved() {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}
/** Whether the damage rows offer their formula (kept on this computer). */
export const showFormula = signal(saved());
export function setShowFormula(on) {
  showFormula.value = Boolean(on);
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* not kept */ }
}

const num = (x, digits = 3) => (x == null ? '—' : Number.isInteger(x) ? x.toLocaleString('en-US') : Number(x.toFixed(digits)).toString());
const pct = (x) => `${x >= 0 ? '+' : ''}${Number((x * 100).toFixed(1))}%`;
// buff values are permille, except a flat damage plus
const FLAT = new Set(['addDamage', 'subDamage', 'addSelfdamage', 'subSelfdamage']);
// a buff's effect in words, with the tag of its in-game name (威力アップ〔絆〕: 流星の絆's, so the bond bonus stands
// apart from other 威力提升); its in-game name in the tooltip.  The buff type itself (upDamage...) is never shown:
// a type without a name here shows its in-game name, else 其他效果.
const buffName = (b) => {
  const key = `sim.buffName.${b.type}`;
  const name = t(key);
  if (name === key) return b.label || t('sim.buffName.other');
  return name + (/〔[^〔〕]+〕$/.exec(b.label ?? '')?.[0] ?? '');
};
const buffValue = (b) => (b.type === 'overwriteClassRelation' ? '' : FLAT.has(b.type) ? num(b.value) : pct(b.value / 1000));

/** The terms of one hit as rows: [label, value, how it was made]. */
function rows(f) {
  const out = [
    [t('sim.formula.atk'), num(f.atk)],
    f.np ? [t('sim.formula.npRate'), `${num(f.rate * 100, 1)}%`] : f.rate !== 1 ? [t('sim.formula.aoe'), `×${num(f.rate)}`] : null,
    [t('sim.formula.card'), num(f.card.term), `${f.card.first ? `${num(f.card.first)} + ` : ''}${num(f.card.value)}${f.card.pos !== 1 ? ` × ${num(f.card.pos)}` : ''} × (1 ${pct(f.card.up)})`],
    [t('sim.formula.classRate'), `×${num(f.classRate)}`],
    [t('sim.formula.affinity'), `×${num(f.affinity)}`, f.affinity !== f.affinityBase ? t('sim.formula.overridden', { base: num(f.affinityBase) }) : ''],
    [t('sim.formula.attribute'), `×${num(f.attribute)}`],
    [t('sim.formula.random'), `×${num(f.random)}`],
    ['0.23', '×0.23'],
    [t('sim.formula.atkDef'), `×${num(f.atkDef)}`, `1 ${pct(f.atkUp)} ATK − (${pct(f.defUp)} DEF)`],
    f.crit !== 1 ? [t('sim.formula.crit'), `×${num(f.crit)}`] : null,
    f.extraMod !== 1 ? [t('sim.formula.extra'), `×${num(f.extraMod)}`] : null,
    f.specialDef !== 1 ? [t('sim.formula.specialDef'), `×${num(f.specialDef)}`] : null,
    [t('sim.formula.power'), `×${num(f.powerTerm)}`,
      [`1 ${pct(f.power)}`, f.critPower ? `${pct(f.critPower)} ${t('sim.formula.critPower')}` : null, f.np ? `${pct(f.npPower)} ${t('sim.formula.npPower')}` : null].filter(Boolean).join(' ')],
    f.specialTerm !== 1 ? [t('sim.formula.special'), `×${num(f.specialTerm)}`] : null,
    f.npSpecial !== 1 ? [t('sim.formula.npSpecial'), `×${num(f.npSpecial)}`] : null,
    f.hits !== 1 ? [t('sim.formula.hits'), `×${num(f.hits)}`] : null,
    f.plus ? [t('sim.formula.plus'), `+${num(f.plus)}`] : null,
    f.chainFlat ? [t('sim.formula.chainFlat'), `+${num(f.chainFlat)}`] : null,
  ];
  return out.filter(Boolean);
}

// why a buff isn't counted: a trait it asks of the card / servant or of the enemy, or its own condition
// (its holder's HP: 一夏之城's at 50% or less; else a condition the field doesn't meet)
function offWhy(b) {
  if (b.why === 'cond') {
    const hp = (x) => Number((x / 10).toFixed(1));
    if (b.cond?.hpLower != null) return t('sim.formula.offHpLower', { hp: hp(b.cond.hpLower) });
    if (b.cond?.hpHigher != null) return t('sim.formula.offHpHigher', { hp: hp(b.cond.hpHigher) });
    return t('sim.formula.offCond');
  }
  return t(b.why === 'self' ? 'sim.formula.offSelf' : 'sim.formula.offOp', { traits: (b.need ?? []).join(', ') });
}

function Buffs({ title, list }) {
  return html`
    <div class="fm-buffs">
      <b>${title}</b>
      ${list.length
        ? html`<ul>${list.map((b) => html`<li class=${b.counted === false ? 'is-off' : ''}><span class="fm-buff" title=${b.label || null}>${buffName(b)}</span> <span class="k-num">${buffValue(b)}</span>${b.source ? html` <small>${b.source}</small>` : ''}${
            b.counted === false ? html` <em>${offWhy(b)}</em>` : ''}</li>`)}</ul>`
        : html`<p class="muted">${t('sim.formula.noBuffs')}</p>`}
    </div>`;
}

/**
 * The formula of one hit: `r` is the chain slot's result at each roll ({low, avg, high}), `n` the
 * enemy hit first (an all-enemies NP or Extra offers the others), `who` the attacker.  The terms
 * are the middle roll's (only the random roll and the result differ).
 */
export function FormulaDialog({ r, n, who = '', onClose }) {
  const targets = (r?.avg?.targets ?? r?.low?.targets ?? []).filter((x) => x.formula);
  const [pick, setPick] = useState(n);
  const at = (roll) => (r?.[roll]?.targets ?? []).find((x) => x.n === pick)?.formula ?? null;
  const f = at('avg') ?? at('low') ?? at('high');
  const foe = targets.find((x) => x.n === pick);
  return html`
    <${Modal} title=${`${who} → ${foe ? `${foe.n}. ${foe.name ?? ''}` : ''}`} onClose=${onClose} width=${640}>
      ${targets.length > 1 && html`
        <div class="k-seg fm-pick" role="radiogroup" aria-label=${t('sim.formula.enemy')}>
          ${targets.map((x) => html`<button type="button" role="radio" aria-checked=${String(x.n === pick)} class=${x.n === pick ? 'is-on' : ''}
            onClick=${() => setPick(x.n)}>${x.n}. ${x.name ?? ''}</button>`)}
        </div>`}
      ${!f
        ? html`<p class="muted">${t('sim.formula.none')}</p>`
        : html`
          <div class="fm">
            <p class="fm-expr">${t(f.np ? 'sim.formula.exprNp' : 'sim.formula.exprCard')}</p>
            <table class="fm-table">
              <tbody>
                ${rows(f).map(([label, value, how]) => html`<tr><th>${label}</th><td class="k-num">${value}</td><td>${how ?? ''}</td></tr>`)}
                <tr class="fm-total"><th>${t('sim.formula.total')}</th>
                  <td class="k-num" colspan="2">${['low', 'avg', 'high'].map((roll) => {
                    const x = at(roll);
                    return x ? html`<span><small>${t('sim.formula.roll.' + roll)}</small> ${num(x.total)}</span>` : null;
                  })}</td></tr>
              </tbody>
            </table>
            <${Buffs} title=${t('sim.formula.mine')} list=${f.buffs.mine} />
            <${Buffs} title=${t('sim.formula.theirs')} list=${f.buffs.theirs} />
          </div>`}
    </${Modal}>`;
}
