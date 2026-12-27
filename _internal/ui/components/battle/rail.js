// 战斗计划 (components/battle.js): the turn rail.  The Waves as tabs along the card's top, each with its
// verdict; the chosen Wave's own controls (save, revert, clear, remove); and the two-tap delete they use.
// (TurnNav, the turn's place in the Wave, stays in battle.js: the script's introduction is written over it.)
import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../../core/html.js';
import { t } from '../../core/app.js';
import { Icon } from '../icons.js';
import { fmt } from '../sim.js';
import { ODDS_DEALS } from './odds.js';

// ------------------------------------------------------------- the battle map
// The Waves as tabs along the card's top strip, numbers only; the chosen one
// a quiet pill, with no frame around the strip.  Turns are switched at the
// script's foot.
export function BattleMap({ waves, at, dirty, warnAt, onGo, onAddWave, sim = null }) {
  const ref = useRef(null);
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    const nav = ref.current;
    if (!nav) return undefined;
    const measure = () => setClipped(nav.scrollWidth > nav.clientWidth + 1 && nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1);
    nav.querySelector('.bt-map-w.is-on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(nav);
    nav.addEventListener('scroll', measure);
    return () => { seen.disconnect(); nav.removeEventListener('scroll', measure); };
  }, [at.wave, waves.length]);
  return html`
    <nav class=${'bt-map' + (clipped ? ' is-clipped' : '')} ref=${ref} role="tablist" aria-label=${t('battle.route')}>
      ${waves.map((wave, w) => {
        const on = w === at.wave;
        const warn = (wave?.turns ?? []).some((_, k) => warnAt(w, k));
        const v = sim?.[w]?.verdict;
        const tip = v && (v.share != null ? t('sim.wave.shuffles', { p: Math.round(v.share * 100), n: ODDS_DEALS }) : t('sim.wave.' + v.kind, { p: Math.round((v.odds ?? 0) * 100) }))
          + (v.kind === 'sure' || v.kind === 'unknown' ? '' : `\n${t('sim.left', { hp: fmt(v.left), max: fmt(v.max), dealt: fmt(v.dealt) })}`);
        return html`
          <button type="button" role="tab" aria-selected=${String(on)} class="bt-map-w ${on ? 'is-on' : ''}" onClick=${() => onGo(w, 0)}
                  title=${t('teams.wave', { n: w + 1 }) + (warn ? ` · ${t('battle.turnWarn')}` : '')}>
            <span class="bt-map-label">${t('teams.wave', { n: w + 1 })}</span>
            ${v && html`<i class="bt-verdict is-${v.kind}" title=${tip} aria-label=${tip}>${{ sure: '✓', crits: '★', maybe: '~', no: '✗', unknown: '?' }[v.kind]}</i>`}
            ${warn && html`<i class="bt-map-warn" aria-hidden="true"></i>`}
            ${dirty[w] && html`<i class="bt-dirty" title=${t('battle.waveDirty')}></i>`}
          </button>`;
      })}
      <button type="button" class="bt-map-add is-wave" title=${t('battle.addNextWave')} aria-label=${t('battle.addNextWave')} onClick=${onAddWave}><${Icon} name="plus" size=${15} /></button>
    </nav>`;
}

// The chosen Wave's own controls.  On the page's bar: whether it matches the
// file and 保存此 Wave (the other Waves stay as they are in the file).  On the
// Waves' strip (part 'row'): revert it, once it has changes; 清空本面 (its turns
// gone, one empty turn left) and 全部清空 (one empty Wave left), each asked once;
// and remove it.
export function WaveTools({ w, storedWave, filed, dirty, onRemoveWave, onSave, onRevert, onClearWave, onClearAll,
                     waveEmpty = false, allEmpty = false, part = 'save' }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => { setDone(false); }, [w]);
  const state = !filed ? 'battle.waveNeedFile' : storedWave === undefined ? 'battle.waveNew'
    : dirty ? 'battle.waveDirty' : 'battle.waveClean';
  const save = () => {
    setBusy(true);
    onSave(w).then(() => { setDone(true); }).catch(() => {}).finally(() => setBusy(false));
  };
  if (part === 'row') {
    const canRevert = filed && dirty && storedWave !== undefined;
    return html`
      <div class="bt-rowtools" role="group" aria-label=${t('teams.wave', { n: w + 1 })}>
        ${canRevert && html`
          <button type="button" class="bt-tool" title=${t('battle.waveRevertHint')} aria-label=${t('battle.waveRevert')} onClick=${onRevert}>
            <${Icon} name="undo" size=${15} />
          </button>`}
        ${onClearWave && html`<${ConfirmButton} key=${'clear' + w} text=${t('battle.clearWave')} label=${t('battle.clearWaveHint')}
            confirm=${t('battle.confirmClear')} disabled=${waveEmpty} onConfirm=${onClearWave} />`}
        ${onClearAll && html`<${ConfirmButton} key="clearAll" text=${t('battle.clearAll')} label=${t('battle.clearAllHint')}
            confirm=${t('battle.confirmClear')} disabled=${allEmpty} onConfirm=${onClearAll} />`}
        <${ConfirmButton} key=${w} icon="trash" label=${t('teams.removeWave')} onConfirm=${onRemoveWave} />
      </div>`;
  }
  return html`
    <div class="bt-wavetools">
      <span class="bt-wavestate ${dirty ? 'is-dirty' : filed && storedWave !== undefined ? 'is-clean' : ''}" role="status"
            title=${done && !dirty ? t('battle.waveSaved', { n: w + 1 }) : t(state)}>
        <i aria-hidden="true"></i>${t('teams.wave', { n: w + 1 })}
      </span>
      ${filed && html`
        <button type="button" class="k-btn primary" disabled=${!dirty || busy} title=${t('battle.waveSaveHint')}
                onClick=${save}>${t('battle.waveSave')}</button>`}
    </div>`;
}

// A delete in two taps, as on iOS: the first opens it into a red "Remove" (or
// `confirm`), the second does it.  Tapping elsewhere, Esc or a few seconds close it
// again.  `text`: a word shown on the button (else only `icon`).
export function ConfirmButton({ icon = null, text = null, label, onConfirm, disabled = false, confirm = null }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);
  return html`
    <button type="button" class="bt-tool bt-confirm ${text ? 'has-text' : ''} ${armed ? 'is-armed' : ''}" disabled=${disabled} title=${label}
            aria-label=${armed ? `${confirm ?? t('battle.confirmRemove')}: ${label}` : label}
            onClick=${() => { if (armed) { setArmed(false); onConfirm(); } else setArmed(true); }}
            onBlur=${() => setArmed(false)} onKeyDown=${(e) => { if (e.key === 'Escape') setArmed(false); }}>
      ${icon && html`<${Icon} name=${icon} size=${15} />`}${armed
        ? html`<span>${confirm ?? t('battle.confirmRemove')}</span>`
        : text && html`<span>${text}</span>`}
    </button>`;
}
