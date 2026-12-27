// A skill's tooltip on the battle page: its name and level, what it does (Atlas's
// description, one effect a line) with the NP it gains at that level, and its cooldown.
// An NP's (npTip) the same way: its name and NP level, its description, the NP it gains.
// `t` is the page's translate function (passed in, so this has no page to load).
//
// The NP values go where the description says NP is gained: its parts (split at ＆ and ＋, not
// inside 「」: an effect granted)
// that name NP and aren't a buff granted (付与 ..., each turn), a rate or a power, in order,
// one effect each.  On every CN servant skill with NP gain the parts and effects match like
// that for 385 of 398; with one such part all the values go on it, otherwise on a line of
// their own, so a value is never on the wrong words.

const GAINS = new Set(['gainNp', 'lossNp', 'gainNpIndividualSum', 'gainNpBuffIndividualSum', 'gainNpTargetSum',
  'gainMultiplyNp', 'gainNpCriticalstarSum', 'gainNpFromTargets']);
const NP_WORDS = /宝具值|ＮＰ|NP/;
const NOT_GAIN = /付与|每回合|毎ターン|威力|伤害|ダメージ|获得量|獲得量|率|攻击|攻撃|耐性|Rate|Damage/i;

const pct = (x) => `${Number((x / 100).toFixed(2))}`;

/** The skill's level's values of a function: its svals at `level` (1-10), the last for a shorter list. */
function valsAt(f, level) {
  const svals = f.svals ?? [];
  return svals.length ? svals[Math.min(level, svals.length) - 1] ?? {} : {};
}

/**
 * The NP the skill's own side gains, one entry per function: {target, text}.  Functions aimed at
 * the enemy (their charge) aren't it.
 */
export function npGains(skill, level, t) {
  const out = [];
  for (const f of skill?.functions ?? []) {
    if (!GAINS.has(f.type) || String(f.target ?? '').startsWith('enemy')) continue;
    const v = valsAt(f, level);
    let text;
    switch (f.type) {
      case 'gainNp': text = `+${pct(v.Value ?? 0)}%`; break;
      case 'lossNp': text = `-${pct(v.Value ?? 0)}%`; break;
      case 'gainNpIndividualSum': case 'gainNpBuffIndividualSum': case 'gainNpTargetSum':
        text = t('skill.np.each', { n: pct(v.Value ?? 0) }); break;
      case 'gainMultiplyNp': text = t('skill.np.multiply', { n: Number(((v.Value ?? 0) / 10).toFixed(1)) }); break;
      case 'gainNpCriticalstarSum':
        text = v.Value2 ? t('skill.np.perStarMax', { n: pct(v.Value ?? 0), max: v.Value2 }) : t('skill.np.perStar', { n: pct(v.Value ?? 0) });
        break;
      default: {                                     // gainNpFromTargets: what each one it drains gives
        const dv = v.DependFuncVals ?? {};
        text = t('skill.np.each', { n: pct(dv.Value2 ?? dv.Value ?? 0) });
      }
    }
    out.push({ target: f.target ?? null, text });
  }
  return out;
}

/** Who a function is aimed at, in words ('' for one with no words here). */
function targetName(target, t) {
  if (!target) return '';
  const key = `skill.target.${target}`;
  const name = t(key);
  return name === key ? '' : name;
}

/** The text cut at ＆ and ＋ outside 「」『』 (inside is one effect granted): [part, mark, part, ...]. */
function cut(text) {
  const tokens = [];
  let depth = 0;
  let part = '';
  for (const c of text) {
    if (c === '「' || c === '『') depth += 1;
    else if ((c === '」' || c === '』') && depth > 0) depth -= 1;
    if (depth === 0 && (c === '＆' || c === '＋')) { tokens.push(part, c); part = ''; } else part += c;
  }
  tokens.push(part);
  return tokens;
}

/** The description's lines, the NP values put in (see the top). */
export function describe(detail, gains, t) {
  const tokens = cut(String(detail ?? ''));                      // parts and the marks between them
  const npAt = [];
  tokens.forEach((x, i) => { if (i % 2 === 0 && NP_WORDS.test(x) && !NOT_GAIN.test(x)) npAt.push(i); });
  let extra = null;
  if (gains.length && npAt.length === gains.length) npAt.forEach((i, k) => { tokens[i] += ` (${gains[k].text})`; });
  else if (gains.length && npAt.length === 1) tokens[npAt[0]] += ` (${gains.map((g) => g.text).join(', ')})`;
  else if (gains.length) {
    extra = t('skill.np.line', {
      list: gains.map((g) => [targetName(g.target, t), g.text].filter(Boolean).join(' ')).join(', '),
    });
  }
  // a line per effect: a new one at each ＆ (outside 「」) and line break, ＋ kept within a line
  const lines = [];
  let line = '';
  tokens.forEach((x, i) => {
    if (i % 2 === 1 && x === '＆') { lines.push(line); line = ''; } else line += x;
  });
  lines.push(line);
  return [...lines.flatMap((x) => x.split('\n')).map((x) => x.trim()).filter(Boolean), ...(extra ? [extra] : [])];
}

/**
 * The tooltip: name and level, the description with its NP values, the cooldown at that level;
 * '' without the skill.  `level` 1-10 (none: the highest, as the sim's default).
 */
export function skillTip(skill, level, t) {
  if (!skill) return '';
  const lv = Number.isInteger(level) && level > 0 ? Math.min(level, 10) : null;
  const at = lv ?? 10;
  const cds = Array.isArray(skill.cd) ? skill.cd : [];
  const cd = cds.length ? cds[Math.min(at, cds.length) - 1] : null;
  const gains = npGains(skill, at, t);
  const lines = skill.detail ? describe(skill.detail, gains, t)
    : gains.length ? [t('skill.np.line', { list: gains.map((g) => g.text).join(', ') })] : [];
  return [
    `${skill.name ?? ''}${lv ? ` Lv${lv}` : ''}`.trim(),
    ...lines,
    cd != null ? t('battle.skillCd', { n: cd }) : '',
  ].filter(Boolean).join('\n');
}

/**
 * An NP card's tooltip: name and NP level, its description a line per effect (Atlas's NP text puts a
 * "+" between what comes before the attack and the attack), with the NP it gains at that level;
 * '' without the NP.  `level` 1-5 (none: no level shown, the values at 1).
 */
export function npTip(np, level, t) {
  if (!np) return '';
  const lv = Number.isInteger(level) && level > 0 ? Math.min(level, 5) : null;
  const gains = npGains(np, lv ?? 1, t);
  const detail = np.detail ? String(np.detail).replace(/\+(?=[^\d])/g, '＆') : null;
  const lines = detail ? describe(detail, gains, t)
    : gains.length ? [t('skill.np.line', { list: gains.map((g) => g.text).join(', ') })] : [];
  return [
    `${np.name ?? ''}${lv ? ` ${t('battle.npLevel', { n: lv })}` : ''}`.trim(),
    ...lines,
  ].filter(Boolean).join('\n');
}
