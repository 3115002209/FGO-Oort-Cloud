// 自动规划, step 1 (AUTOPLAN.md §2 B, §5): whether the party can charge an NP for every Wave in time (the charge
// check): cooldowns, the field's timeline, paying for each fire, the line-ups of who fires when.
// Moved verbatim from ui/core/planner.js, which re-exports what it exported.
import { NP_PITY, npCapOf, runAt } from '../sim.js';
import { EARLY_CHARGE, MAX_GAUGE, NODES, REFUNDS, at, clamp, now } from './base.js';
import { KIND_WEIGHT, chargeMeets, finishersOf, partyFacts } from './facts.js';

// ------------------------------------------------------------- the charge check
/** The cooldown cuts that can reach `who`'s skills: their own, any ally's or the party's, and the mystic
 *  code's (generous: all of them). */
function cooldownCut(facts, who) {
  const reach = (x, owner) => (x.to === 'self' && owner === who) || x.to === 'ally' || x.to === 'all' || (x.to === 'others' && owner !== who);
  return facts.units.reduce((n, u) => n + (u?.skills ?? []).reduce((m, s) => m + (s?.shorten ?? [])
    .filter((x) => reach(x, u.who)).reduce((k, x) => k + x.by, 0), 0), 0)
    + (facts.mc ?? []).reduce((m, s) => m + (s?.shorten ?? []).filter((x) => reach(x, null)).reduce((k, x) => k + x.by, 0), 0);
}

/** Every skill's cooldown as the plans count it (cuts counted generously): key ('s<who>.<num>', 'm<num>') -> turns. */
export function cooldowns(facts) {
  const out = new Map();
  facts.units.forEach((u) => (u?.skills ?? []).forEach((s) => s && out.set(`s${u.who}.${s.num}`, Math.max(1, s.cd - cooldownCut(facts, u.who)))));
  facts.mc.forEach((s, i) => s && out.set(`m${i + 1}`, Math.max(1, s.cd)));
  return out;
}

/** Skill uses that give NP: [{key, who (place, or null for the mystic code), num, cd, charge, regen, npNeed, spell?}]. */
function chargeSources(facts, spells) {
  const cut = (who) => cooldownCut(facts, who);
  const gives = (s) => s && (s.charge.some((x) => x.np > 0 && x.to !== 'enemy' && x.to !== 'enemies') || s.regen.some((x) => x.np > 0));
  const out = [];
  facts.units.forEach((u) => (u?.skills ?? []).forEach((s) => {
    if (gives(s)) out.push({ key: `s${u.who}.${s.num}`, who: u.who, num: s.num, cd: Math.max(1, s.cd - cut(u.who)), charge: s.charge, regen: s.regen, npNeed: s.npNeed, cards: s.cards ?? [] });
  }));
  facts.mc.forEach((s, i) => {
    if (gives(s)) out.push({ key: `m${i + 1}`, who: null, num: i + 1, cd: Math.max(1, s.cd), charge: s.charge, regen: s.regen, npNeed: null });
  });
  if (spells > 0) out.push({ key: 'spell', who: null, num: null, cd: 0, charge: [{ to: 'ally', np: 100 }], regen: [], npNeed: null, spell: spells });
  return out;
}

/**
 * The field turn by turn for `fires` (who fires each Wave) and an Order Change `swap` {turn, out,
 * in}: {ok, start: [t][6 places] as turn t starts, after: [t] after its Order Change, dead: [t]
 * who dies that turn (an NP that kills its own servant: AUTOPLAN A10), entered: {who: turn of
 * its first turn end}}.  Places 1-6, team members by number; the sim's order: Order Change puts
 * the one leaving where the one coming in stood; a death at the turn's end brings in the first
 * back-line servant and closes the back row up (Battle.endTurn).  ok is false when the swap's
 * two are not where it needs them.
 */
function timelineOf(facts, fires, swap, sacrifice = null) {
  const field = [1, 2, 3, 4, 5, 6].map((p) => (facts.units[p - 1] ? p : null));
  const out = { ok: true, start: [], after: [], dead: [], entered: {} };
  for (let t = 0; t < fires.length; t++) {
    // (§57: from a kept Wave on, who stands where as the kept Waves leave it: 5:89128's Wave 1 NP kills its own
    // servant, so 奥伯龙 stands in place 3 from Wave 2)
    if (facts.startAt && facts.startAt.t === t) field.splice(0, 6, ...facts.startAt.field);
    out.start.push(field.slice());
    if (swap && swap.turn === t) {
      const o = field.indexOf(swap.out);
      const i = field.indexOf(swap.in);
      if (o < 0 || o > 2 || i < 3) out.ok = false;
      else { [field[o], field[i]] = [field[i], field[o]]; out.entered[swap.in] = t; }
    }
    out.after.push(field.slice());
    const firer = fires[t];
    const place = firer ? field.indexOf(firer) : -1;
    const np = place >= 0 && place < 3 ? facts.units[firer - 1]?.np : null;
    const died = np?.dies ? [firer] : [];
    // a skill that kills its own user as the turn ends (sacrifice {who, turn, skill})
    if (sacrifice && sacrifice.turn === t && field.slice(0, 3).includes(sacrifice.who) && !died.includes(sacrifice.who)) died.push(sacrifice.who);
    // 陈宫: the first (last) other ally on the field
    if (np?.kills) {
      const others = field.slice(0, 3).filter((x) => x && x !== firer);
      const victim = np.kills === 'first' ? others[0] : others.at(-1);
      if (victim) died.push(victim);
    }
    out.dead.push(died);
    for (const who of died) {
      const back = field.slice(3).filter(Boolean);
      const next = back.shift() ?? null;
      field[field.indexOf(who)] = next;
      for (let k = 0; k < 3; k++) field[k + 3] = back[k] ?? null;
      if (next) out.entered[next] = t + 1;
    }
  }
  return out;
}

const TIMELINES = new WeakMap();
/** A line-up's field (timelineOf), kept with the line-up. */
export function timeline(facts, lineup) {
  if (!TIMELINES.has(lineup)) TIMELINES.set(lineup, timelineOf(facts, lineup.fires, lineup.swap, lineup.sacrifice ?? null));
  return TIMELINES.get(lineup);
}

/** Who stands on the field during turn t: on an Order Change turn both the one leaving and the one coming in. */
function fieldDuring(tl, t) {
  return [...new Set([...tl.start[t].slice(0, 3), ...tl.after[t].slice(0, 3)])].filter(Boolean);
}

// payFor's answer when its search ran out of steps first: it may be payable (the check is generous)
const UNKNOWN = Object.freeze({ unknown: true });

// What one use of a charge source can give each team member at the most (payFor's bounds): `most[who]` at once; and apart,
// what it gives whoever it reaches (`own`: now, `ownLater` [{np, left}] each turn after) and what it gives the one ally it
// picks (`one`, `oneLater`; `picks` / `picksLater`: the most any ally gets).  Kept by the check's sources.
const COMPILED = new WeakMap();
function compiledSources(facts, sources) {
  if (COMPILED.has(sources)) return COMPILED.get(sources);
  const members = facts.units.map((u, i) => (u ? i + 1 : 0)).filter(Boolean);
  const out = sources.map((s) => {
    const all = [...s.charge, ...s.regen];
    const reach = (to, who) => to === 'ally' || to === 'all' || (to === 'self' && who === s.who) || (to === 'others' && who !== s.who);
    const [most, own, one] = [Array(7).fill(0), Array(7).fill(0), Array(7).fill(0)];
    const [ownLater, oneLater] = [0, 1].map(() => Array.from({ length: 7 }, () => []));
    for (const who of members) {
      for (const c of s.charge) if (c.np > 0 && reach(c.to, who) && chargeMeets(facts, c, who)) { most[who] += c.np; (c.to === 'ally' ? one : own)[who] += c.np; }
      for (const c of s.regen) if (c.np > 0 && reach(c.to, who)) (c.to === 'ally' ? oneLater : ownLater)[who].push({ np: c.np, left: c.turns > 0 ? c.turns : Infinity });
    }
    const picksLater = oneLater[members.find((who) => oneLater[who].length) ?? 0];
    return { s, ally: all.some((x) => x.to === 'ally'), most, own, one, ownLater, oneLater, picks: Math.max(0, ...one), picksLater,
      control: (s.cards ?? []).some((c) => c === 'exclude' || c === 'reset') };
  });
  COMPILED.set(sources, out);
  return out;
}

const reached = (to, owner, chosen, field) => {
  if (to === 'self') return owner ? [owner] : [];
  if (to === 'ally') return chosen ? [chosen] : [];
  if (to === 'all') return field;
  if (to === 'others') return field.filter((x) => x !== owner);
  return [];
};

/**
 * A line-up turn by turn as payFor reads it, the same for every refund it is tried with (null when its field can't
 * be): who fires, who stands where, each source's changes by target, what each turn's end gives, and for each NP to
 * be paid (`fires`: {who, at: its turn, from: the turn of the one before, or -1}) the most the field's own NP gives
 * it by then.
 */
function payPlan(facts, sources, lineup) {
  const W = lineup.fires.length;
  const tl = timeline(facts, lineup);
  if (!tl.ok) return null;
  const src = compiledSources(facts, sources);
  const unit = (who) => facts.units[who - 1];
  // (§50: and the line-up's second NPs, `more`)
  const moreAt = (k) => lineup.more?.[k] ?? [];
  const fireAt = (who, t) => lineup.fires.some((f, k) => k >= t && (f === who || moreAt(k).includes(who)));
  // the NP a unit gets for free at the end of turn t: its k-th turn on the field (one who comes in
  // from the turn it does); past the timeline, its last turn's (regainNp goes on)
  const freeAt = (who, t) => {
    const free = unit(who).free ?? [];
    if (!free.length) return unit(who).regen ?? 0;
    return free[Math.min(t - (tl.entered[who] ?? 0), free.length - 1)] ?? 0;
  };
  const cap = [0, ...facts.units.map((u) => npCapOf({ npLevel: u?.npLevel ?? 5 }))];
  const turns = [];
  for (let t = 0; t < W; t++) {
    const field = fieldDuring(tl, t);
    const on = tl.after[t].slice(0, 3);
    const firer = lineup.fires[t];             // 0: cards clear this Wave
    const more = moreAt(t);
    // the NP fires: the gauge empties, refund, the NP's own charge; then NP regained at the turn's end
    const fieldAfter = on.filter((x) => x && !tl.dead[t].includes(x));
    const npGives = (who) => (unit(who).np?.charge ?? []).flatMap((c) => reached(c.to, who, null, fieldAfter)
      .filter((x) => unit(x) && chargeMeets(facts, c, x)).map((x) => [x, c.np]));
    // on a turn before a Wave's last, a full NP whose charge reaches one who fires later fires too, or not
    // (`boost`: the two 伊丽莎白·巴托里(SSR)'s on turn 1, each giving every Elizabeth 20% for the Lancer's
    // NP on turn 2, share 97529)
    const boosters = facts.waves[t]?.extra ? fieldAfter.filter((who) => who !== firer
      && (unit(who).np?.charge ?? []).some((c) => c.np > 0 && reached(c.to, who, null, fieldAfter)
        .some((x) => x !== who && fireAt(x, t + 1) && chargeMeets(facts, c, x)))) : [];
    const fin = lineup.finish?.[t];
    const useful = (who) => fireAt(who, t);
    turns.push({
      firer, more, firerOn: !firer || on.includes(firer), moreOn: more.every((who) => on.includes(who)),
      must: [...new Set([...(firer ? [firer] : []), ...more])],
      fires: [...more, ...(firer ? [firer] : [])], boosters, npGives: new Map([...new Set([...boosters, ...more, ...(firer ? [firer] : [])])].map((who) => [who, npGives(who)])),
      fin: fin && fieldAfter.includes(fin) ? fin : 0,
      free: fieldAfter.map((who) => [who, freeAt(who, t)]), stays: Array.from({ length: 7 }, (_, who) => fieldAfter.includes(who)),
      // the sources whose servant is on the field, each with the targets it may take
      can: src.map((x, i) => {
        const { s } = x;
        if (s.who != null && !field.includes(s.who)) return null;
        const targets = x.ally ? field.filter(useful) : null;
        const helps = !x.ally && [...s.charge, ...s.regen].some((c) => c.np > 0 && reached(c.to, s.who, null, field).some(useful));
        const give = new Map((x.ally ? targets : [0]).map((opt) => {
          const chosen = opt || null;
          return [opt, {
            now: s.charge.flatMap((c) => reached(c.to, s.who, chosen, field).filter((who) => who && unit(who) && chargeMeets(facts, c, who)).map((who) => [who, c.np])),
            later: s.regen.flatMap((c) => reached(c.to, s.who, chosen, field).map((who) => ({ who, np: c.np, left: c.turns > 0 ? c.turns : -1 }))),
          }];
        }));
        // (§24: an exclude or reset on its own servant's card finisher's turn is tried used first: that is the turn it
        // deals the crit cards, and kept for a later NP it can't be cast then; 谜之代行者C.I.E.L's skill 3 on Wave 1 of
        // share 48632, its charge with her crits' refund firing Wave 2's NP, 光之高扬斯卡娅's skill 1 Wave 3's)
        const first = EARLY_CHARGE || Boolean(fin && fin === s.who && x.control);
        return { i, s, ally: x.ally, targets, offer: helps || (s.cd > 0 && t + s.cd < W), first, give, most: x.most };
      }).filter(Boolean),
    });
  }
  // the turn from t on that source i's servant stands on the field (W: none)
  const next = src.map(({ s }) => {
    const out = Array(W + 1).fill(W);
    for (let t = W - 1; t >= 0; t--) out[t] = s.who == null || fieldDuring(tl, t).includes(s.who) ? t : out[t + 1];
    return out;
  });
  // each NP to be paid, and what the turns' ends before it give its servant at the most (`sum[k]`: from turn 0's end to
  // turn k-1's): NP for free, the charge of the NPs fired (on a turn that may fire more, everyone's), without refund
  const sums = Array.from({ length: 7 }, () => Array(W + 1).fill(0));
  const fins = Array.from({ length: 7 }, () => Array(W + 1).fill(0));
  turns.forEach((x, t) => {
    for (let who = 1; who <= 6; who++) { sums[who][t + 1] = sums[who][t]; fins[who][t + 1] = fins[who][t]; }
    for (const [who, np] of x.free) if (np > 0) sums[who][t + 1] += np;
    for (const list of x.npGives.values()) for (const [who, np] of list) if (np > 0) sums[who][t + 1] += np;
    if (x.fin) fins[x.fin][t + 1] += 1;
  });
  const fires = [];
  const last = Array(7).fill(-1);
  turns.forEach((x, t) => { for (const who of x.must) { fires.push({ who, at: t, from: last[who] }); last[who] = t; } });
  return { W, src, turns, cap, next, sums, fins, fires };
}

let payPlanned = { lineup: null, sources: null, plan: null };      // the last line-up's (each is tried with several refunds in a row)
const GAUGES = [];                              // payFor's gauges by depth, used again (it never runs inside itself)
const gaugesAt = (d) => GAUGES[d] ?? (GAUGES[d] = [0, 0, 0, 0, 0, 0, 0]);

/**
 * Whether the line-up can be paid for with refund r: the skill uses that do it
 * ([{who, skill, turn, target}] or {spell, turn, target}), null when it can't be, or UNKNOWN
 * when the search stopped at NODES steps before it knew.  A depth-first search over each turn's charges, each kept
 * before used; a branch is left as soon as the most its charges could still give an NP to be paid falls short
 * (AUTOPLAN.md §11 B14: the answer is the same; 淘金热's 40 candidates with every servant owned 29.7 s before, 4.3 s now).
 */
function payFor(facts, sources, lineup, r, limit = NODES, delay = null) {
  if (payPlanned.lineup !== lineup || payPlanned.sources !== sources) payPlanned = { lineup, sources, plan: payPlan(facts, sources, lineup) };
  if (!payPlanned.plan) return null;
  const { W, src, turns, cap, next: onField, sums, fins, fires } = payPlanned.plan;
  let nodes = 0;
  let capped = false;
  const seen = new Set();
  const uses = [];                              // what is used so far: [source, turn, target], or [null, turn, who] an NP fired too

  // as the sim (gainGauge): capped by NP level, and a gain to 99% or more made 100%
  const give = (gauge, who, np) => {
    const top = cap[who];
    let v = gauge[who] + np;
    v = v < 0 ? 0 : v > top ? top : v;
    if (np > 0 && v >= NP_PITY && v < 100) v = Math.min(100, top);
    gauge[who] = v;
  };
  const ready = src.map(() => 0);               // by source: the turn it is ready again

  // the most the sources give over turns `from` to `to` (each used as often as it can be): `now` at once, `later` each
  // turn's end after, of source x
  const most = (from, to, spells, now, later) => {
    let v = 0;
    for (let i = 0; i < src.length; i++) {
      const x = src[i];
      const once = now(x);
      const list = later(x);
      if (!once && !list.length) continue;
      if (x.s.spell) { v += once * Math.min(spells, to - from + 1); continue; }
      for (let t = onField[i][Math.max(from, ready[i])] ?? W; t <= to; t = onField[i][t + x.s.cd] ?? W) {
        v += once;
        for (const y of list) v += y.np * Math.min(y.left, to - t);
      }
    }
    return v;
  };
  // whether the NPs from turn t on could be paid for at the most: each with every charge that reaches it, and all of
  // them by each turn with the charges that pick one ally shared (each goes to one NP)
  const payable = (t, gauge, regen, spells) => {
    let short = 0;
    for (const { who, at: to, from } of fires) {
      if (to < t) continue;
      const start = from < t ? t : from;
      let v = (from < t ? gauge[who] : Math.max(0, r)) + sums[who][to] - sums[who][start] + (r > 0 ? r * (fins[who][to] - fins[who][start]) : 0)
        + most(start, to, spells, (x) => x.own[who], (x) => x.ownLater[who]);
      for (const x of regen) if (x.who === who && x.np > 0) v += x.np * (x.left < 0 ? to - start : Math.min(x.left, to - start));
      if (v >= NP_PITY) continue;
      if (v + most(start, to, spells, (x) => x.one[who], (x) => x.oneLater[who]) < NP_PITY - 1e-6) return false;
      short += NP_PITY - v;
      if (short > most(t, to, spells, (x) => x.picks, (x) => x.picksLater) + 1e-6) return false;
    }
    return true;
  };

  const turn = (t, d, regen, spells) => {
    if (t === W) return true;
    if (++nodes > limit) { capped = true; return false; }
    const gauge = gaugesAt(d);
    const x = turns[t];
    if (!x.firerOn || !payable(t, gauge, regen, spells)) return false;
    let key = `${t}|${spells}|${gauge[1]},${gauge[2]},${gauge[3]},${gauge[4]},${gauge[5]},${gauge[6]}`;
    for (let i = 0; i < ready.length; i++) key += ready[i] > t ? `,${ready[i]}` : ',';
    for (const y of regen) key += `;${y.who}:${y.np}:${y.left}`;
    if (seen.has(key)) return false;
    seen.add(key);
    // the sources that can be used now, each with its choices: kept, or used on a target (0: none to pick)
    const list = [];
    for (const c of x.can) if (ready[c.i] <= t && (!c.s.spell || spells > 0)) list.push(c);
    const choices = list.map((c) => {
      const opts = [-1];
      if (c.ally) { for (const who of c.targets) if (gauge[who] < 100) opts.push(who); } else if (c.offer) opts.push(0);
      if (c.first && opts.length > 1) opts.push(opts.shift());
      return opts;
    });
    // the most the sources from the i-th on can still give each one who must fire this turn
    const must = x.must;
    const rest = must.map((who) => {
      const out = Array(list.length + 1).fill(0);
      for (let i = list.length - 1; i >= 0; i--) out[i] = out[i + 1] + (choices[i].length > 1 ? list[i].most[who] : 0);
      return out;
    });

    const pick = (i, dg, reg, sp) => {
      const g = gaugesAt(dg);
      for (let q = 0; q < must.length; q++) if (g[must[q]] + rest[q][i] < NP_PITY) return false;
      if (i === list.length) {
        for (const who of must) if (g[who] < 100) return false;
        if (!x.moreOn) return false;
        const full = x.boosters.length ? x.boosters.filter((who) => g[who] >= 100) : x.boosters;
        for (let mask = 0; mask < 1 << full.length; mask++) {
          const after = gaugesAt(dg + 1);
          for (let k = 1; k < 7; k++) after[k] = g[k];
          const extra = mask ? full.filter((_, k) => mask & (1 << k)) : [];
          for (const who of extra.length ? [...extra, ...x.fires] : x.fires) {
            after[who] = clamp(r, 0, MAX_GAUGE);
            for (const [to, np] of x.npGives.get(who)) give(after, to, np);
          }
          // a card finisher's crit cards refund too, as an NP's do (§19: BB's crits on Wave 1's second turn of share
          // 46163 charge her NP for Wave 2, with her skill 2)
          if (x.fin) give(after, x.fin, r);
          for (const [who, np] of x.free) give(after, who, np);
          let left = reg;
          if (reg.length) {
            left = [];
            for (const y of reg) {
              if (x.stays[y.who]) give(after, y.who, y.np);
              if (y.left !== 1) left.push({ ...y, left: y.left - 1 });
            }
          }
          for (const who of extra) uses.push([null, t, who]);
          if (turn(t + 1, dg + 1, left, sp)) return true;
          uses.length -= extra.length;
        }
        return false;
      }
      const c = list[i];
      const { s } = c;
      for (const opt of choices[i]) {
        if (opt < 0) {
          if (pick(i + 1, dg, reg, sp)) return true;
          continue;
        }
        if (s.npNeed != null && s.who && g[s.who] < s.npNeed) continue;
        const g2 = gaugesAt(dg + 1);
        for (let k = 1; k < 7; k++) g2[k] = g[k];
        const { now, later } = c.give.get(opt);
        for (const [who, np] of now) give(g2, who, np);
        const was = ready[c.i];
        if (!s.spell) ready[c.i] = t + s.cd;
        uses.push([c.i, t, opt]);
        if (pick(i + 1, dg + 1, later.length ? [...reg, ...later] : reg, s.spell ? sp - 1 : sp)) return true;
        uses.pop();
        ready[c.i] = was;
      }
      return false;
    };
    return pick(0, d, regen, spells);
  };

  // (§57: from a kept Wave on, the battle as the kept Waves leave it: each one's NP and the turn each skill is ready
  // again; the turns before it are written, so no charge is planned there.  5:89128 from Wave 3 planned 奥伯龙's
  // skill 1 on Wave 2 and 九纹龙伊丽莎's skill 2, cooling since Wave 1, from the gauges the quest starts with)
  const at = facts.startAt ?? null;
  const gauge = gaugesAt(0);
  facts.units.forEach((u, i) => { gauge[i + 1] = at ? at.gauges[i] ?? 0 : u?.gauge ?? 0; });
  const next = { ...(at?.next ?? {}) };
  // a skill that starts the battle charging (雨之魔女梣's skill 3: 5 turns): not before that turn (a kept start has it in its cooldowns)
  if (!at) facts.units.forEach((u) => (u?.skills ?? []).forEach((s) => { if (s?.start > 0) next[`s${u.who}.${s.num}`] = Math.max(next[`s${u.who}.${s.num}`] ?? 0, s.start); }));
  for (const [key, t] of Object.entries(delay ?? {})) next[key] = Math.max(next[key] ?? 0, t);
  sources.forEach((s, i) => { ready[i] = next[s.key] ?? 0; });
  if (turn(at?.t ?? 0, 0, [], sources.find((s) => s.spell)?.spell ?? 0)) {
    return uses.map(([i, t, to]) => {
      if (i == null) return { boost: to, turn: t };
      const s = sources[i];
      return s.spell ? { spell: true, turn: t, target: to || null } : { who: s.who ?? 'mc', skill: s.num, turn: t, ...(to ? { target: to } : {}) };
    });
  }
  return capped ? UNKNOWN : null;
}

/**
 * §57: the battle as the kept Waves leave it, for chargeCheck's `at`: {t, gauges: [by team member], field: [6 places,
 * team members], next: {key: first turn ready}}, at the lowest roll as the search judges.  The gauges and field are
 * the next turn's start (an empty turn played after the kept ones: what the turn's end and the next Wave's start
 * give); the cooldowns the last kept turn's.  null with nothing kept or a kept Wave not cleared.
 */
export function keptStart(input, kept, facts) {
  const t = kept.waves.length;
  const questWaves = input.data?.quest?.waves ?? [];
  if (!t || t >= questWaves.length) return null;
  const r = runAt({ ...input, hand: false, team: { ...input.team, plan: { waves: [...kept.waves, { turns: [{}] }] } },
    data: { ...input.data, quest: { ...input.data.quest, waves: questWaves.slice(0, t + 1) } } }, 'low');
  const last = r.waves[t - 1]?.turns?.at(-1);
  const now = r.waves[t]?.turns?.[0];
  if (!r.waves[t - 1]?.cleared || !now?.start?.gauges || !now.allies) return null;
  // allies: by field place, each with its team member (`place`)
  const field = Array.from({ length: 6 }, (_, i) => (now.allies[i] && !now.allies[i].dead ? now.allies[i].place : null));
  const gauges = Array(6).fill(0);
  field.forEach((who, i) => { if (who) gauges[who - 1] = now.start.gauges[i] ?? 0; });
  // a cooldown cut ready on turn t, on the field, brings a skill back that turn by its `by` (payFor plans no cuts: 5:105385
  // 特诺奇蒂特兰's skill 3 before 妖精骑士崔斯坦's three on Wave 3, each 1 from ready); one to an ally reaches anyone
  const cdAt = (who, num) => last?.cd?.[who - 1]?.[num - 1] ?? 0;
  const onField = field.slice(0, 3);
  const cutFor = (who) => {
    let n = 0;
    facts.units.forEach((u) => (u?.skills ?? []).forEach((s) => {
      if (!s || !onField.includes(u.who) || cdAt(u.who, s.num) > 0) return;
      for (const sh of s.shorten ?? []) if (sh.to === 'all' || sh.to === 'ally' || (sh.to === 'self' && u.who === who) || (sh.to === 'others' && u.who !== who)) n += sh.by;
    }));
    facts.mc.forEach((s, i) => { if (s && (last?.mcCd?.[i] ?? 0) <= 0) for (const sh of s.shorten ?? []) if (sh.to !== 'self') n += sh.by; });
    return n;
  };
  const next = {};
  facts.units.forEach((u) => (u?.skills ?? []).forEach((s) => { if (s) next[`s${u.who}.${s.num}`] = t + Math.max(0, cdAt(u.who, s.num) - cutFor(u.who)); }));
  facts.mc.forEach((s, i) => { if (s) next[`m${i + 1}`] = t + Math.max(0, last?.mcCd?.[i] ?? 0); });
  return { t, gauges, field, next };
}

/**
 * The turns of a plan as slots (AUTOPLAN A11): [{w, k, last}] for W Waves, `extra[w]` more turns
 * on Wave w.  One slot a Wave is the plan of §2-§9; a Wave with more has turns before its last
 * that needn't clear it.
 */
export function slotsOf(W, extra = []) {
  const out = [];
  for (let w = 0; w < W; w++) {
    const n = 1 + Math.max(0, extra[w] ?? 0);
    for (let k = 0; k < n; k++) out.push({ w, k, last: k === n - 1 });
  }
  return out;
}

/** The party's facts with a "Wave" per slot: a slot before its Wave's last is `extra`. */
function withSlots(facts, slots) {
  if (!slots) return facts;
  return { ...facts, waves: slots.map((x) => ({ ...facts.waves[x.w], w: x.w, k: x.k, extra: !x.last })) };
}

/**
 * Every line-up: who fires each Wave (0: cards, where they might do; the Waves before `from` are
 * kept as written, so no one need fire there), and at most one Order Change that brings someone useful in.
 * On a turn before a Wave's last (`extra`) any damaging NP may fire, or none (a turn to charge).
 */
export function lineups(facts, swapOk, sources, from = 0, critCards = false, withFinishers = false) {
  const W = facts.waves.length;
  const front = [1, 2, 3].filter((p) => facts.units[p - 1]);
  const back = [4, 5, 6].filter((p) => facts.units[p - 1]);
  const can = (who, w) => {
    const area = facts.units[who - 1]?.np?.area;
    // with critical cards (an NP and its servant's brave chain), a single-target NP may take a Wave of several
    if (facts.waves[w].extra || critCards) return area === 'all' || area === 'one';
    return facts.waves[w].needs === 'all' ? area === 'all' : area === 'all' || area === 'one';
  };
  // the back row whose skills buff the others or weaken the enemy: worth an Order Change for them alone
  const buffers = new Set(back.filter((who) => (facts.units[who - 1]?.skills ?? []).some((sk) => sk
    && ((sk.buffs ?? []).some((b) => ['all', 'ally', 'others'].includes(b.to) && (KIND_WEIGHT[b.kind] ?? 0) > 0)
      || (sk.debuffs ?? []).some((d) => (KIND_WEIGHT[d.kind] ?? 0) > 0)))));
  const swaps = [null];
  if (swapOk) {
    for (let turn = 0; turn < W; turn++) for (const out of front) for (const inn of back) swaps.push({ turn, out, in: inn });
  }
  // with critical cards, a single-enemy Wave's last turn may be finished by one servant's
  // critical brave chain (a card finisher): no NP to charge, every buff on its cards
  const finishers = critCards && withFinishers ? finishersOf(facts) : [];
  // a skill that kills its own user, on a turn before the last, to bring in the back row (哈贝特洛特's skill 3:
  // 诺克娜蕾·雅兰杜 comes in for the boss); only with someone on the back row
  const sacrifices = [null];
  if (back.length) {
    for (const u of facts.units) {
      (u?.skills ?? []).forEach((sk) => {
        if (sk && (sk.diesSelf || sk.later?.facts?.diesSelf)) for (let turn = 0; turn < W - 1; turn++) sacrifices.push({ who: u.who, turn, skill: sk.num });
      });
    }
  }
  const list = [];
  for (const sacrifice of sacrifices) for (const swap of swaps) {
    const fires = [];
    const finish = [];
    const walk = (w) => {
      if (w === W) {
        // an Order Change that brings in someone who neither fires, finishes, gives NP nor buffs the one who fires
        // after it (恺撒's skills for 美杜莎(Saber) and 葛饰北斋: share 78689) is pointless
        if (swap && !fires.includes(swap.in) && !finish.includes(swap.in) && !sources.some((s) => s.who === swap.in)
          && !(buffers.has(swap.in) && fires.slice(swap.turn).some(Boolean))) return;
        const tl = timelineOf(facts, fires, swap, sacrifice);
        if (!tl.ok) return;
        // a sacrifice must happen (its servant on the field that turn) and bring in one who fires later or
        // gives NP (as an Order Change must)
        if (sacrifice && !(tl.dead[sacrifice.turn] ?? []).includes(sacrifice.who)) return;
        const comes = sacrifice ? Object.keys(tl.entered).map(Number).find((x) => tl.entered[x] === sacrifice.turn + 1) : null;
        if (sacrifice && !(comes && (fires.slice(sacrifice.turn + 1).includes(comes) || sources.some((s) => s.who === comes)))) return;
        list.push({ fires: fires.slice(), swap, ...(sacrifice ? { sacrifice } : {}), ...(finish.some(Boolean) ? { finish: Array.from({ length: W }, (_, k) => finish[k] ?? null) } : {}) });
        return;
      }
      // the field at Wave w, after the deaths of the Waves before (and this turn's Order Change)
      const tl = timelineOf(facts, [...fires, 0], swap, sacrifice);
      if (!tl.ok) return;
      if (w < from || facts.waves[w].cards || facts.waves[w].extra) { fires.push(0); walk(w + 1); fires.pop(); }
      if (w < from) return;
      for (const who of tl.after[w].slice(0, 3)) {
        if (!who || !can(who, w)) continue;
        fires.push(who); walk(w + 1); fires.pop();
      }
      // (a Wave of several enemies too, B1: the sim check, `critBound`, says whether the chain can clear it)
      if (!facts.waves[w].extra) {
        for (const who of tl.after[w].slice(0, 3)) {
          if (!who || !finishers.includes(who)) continue;
          fires.push(0); finish[w] = who; walk(w + 1); fires.pop(); finish[w] = null;
        }
      }
    };
    walk(0);
  }
  return list;
}

/**
 * Can the party charge an NP for every Wave in time, one Wave a turn?
 * `spells`: command spells allowed (100% each); `swap`: Order Change allowed (default: the
 * mystic code has it).  Returns {verdict: 'ok'|'refund'|'cards'|'no', refund, cards, lineups,
 * reason}, from the best line-up: 'ok' when it has an NP for every Wave and needs no refund;
 * 'refund' when it needs `refund` (% to whoever fires, from each NP, the least any line-up
 * needs); 'cards' when it leaves `cards` Waves to the cards; 'no' with reason {code: 'noAoe', w}
 * (no NP that hits all can stand there, and cards can't do it) or {code: 'charge'}.
 * `lineups` are those that work, least refund then fewest card Waves first: {fires: [place
 * per Wave, 0 for cards], swap: {turn, out, in}|null, cards, refund, spells, uses, unsure?}, places
 * 1-6 and turns 0-based; `unsure` when the search for its skill uses ran out of steps (it is
 * kept, with no uses).  `from`: the Waves before it are kept as written (no NP needed there; what
 * they spend isn't known here, so it isn't taken off: generous).  Generous: a yes may still fail
 * on damage; a no never could have worked.
 */

/** An extra charge schedule: when payFor spends another servant's charge on an earlier
 * fire that it could have paid with that firer's own later-reserved self-charge, hold
 * those ally charges for the firer's next NP. The first payFor path is kept; this only
 * adds a lineup with the same fires and different uses. */
function holdAllyChargesForLaterFire(sources, lineup, paid) {
  if (!paid?.length) return null;
  const fires = lineup.fires;
  const selfsOf = (who) => sources.filter((s) => s.who === who && (s.charge ?? []).some((c) => c.np >= 100 && (c.to === 'self' || c.to === 'all')));
  const same = (u, who, skill, turn) => !u.spell && !u.boost && u.who === who && u.skill === skill && (turn == null || u.turn === turn);
  const moves = [];
  for (let t = 0; t < fires.length; t++) {
    const F = fires[t];
    if (!F) continue;
    const t2 = fires.findIndex((f, k) => k > t && f === F);
    if (t2 < 0) continue;
    const allyHere = paid.filter((u) => !u.spell && !u.boost && u.turn === t && u.who && u.who !== 'mc' && u.who !== F);
    if (!allyHere.length) continue;
    // payFor reserved this self-charge for a later fire, and paid the earlier one with ally charges
    const saved = selfsOf(F).filter((s) =>
      !paid.some((u) => same(u, s.who, s.num, null) && u.turn < t)
      && !paid.some((u) => same(u, s.who, s.num, t))
      && paid.some((u) => same(u, s.who, s.num, null) && u.turn > t));
    if (!saved.length) continue;
    moves.push({ t, t2, F, allyHere, self: saved[0] });
  }
  if (!moves.length) return null;
  const uses = paid.map((u) => ({ ...u }));
  for (const m of moves) {
    if (!uses.some((u) => same(u, m.self.who, m.self.num, m.t))) uses.push({ who: m.self.who, skill: m.self.num, turn: m.t });
    for (const u of uses) {
      if (!u.spell && !u.boost && u.turn === m.t && m.allyHere.some((a) => a.who === u.who && a.skill === u.skill)) {
        u.turn = m.t2;
        if (u.target) u.target = m.F;
      }
    }
  }
  const sig = (list) => JSON.stringify(list.map((u) => [u.who ?? null, u.skill ?? null, u.turn, u.target ?? null, Boolean(u.spell), Boolean(u.boost)]).sort());
  return sig(uses) === sig(paid) ? null : uses;
}

function holdSelfChargeForLaterFinisher(facts, sources, lineup, paid, refund, limit) {
  if (!paid?.length || !lineup.finish?.some(Boolean)) return null;
  const selfsOf = (who) => sources.filter((s) => s.who === who && (s.charge ?? []).some((c) => c.np >= 100 && (c.to === 'self' || c.to === 'all')));
  const delay = {};
  for (let t = 0; t < lineup.fires.length; t++) {
    const F = lineup.fires[t];
    if (!F) continue;
    const tF = lineup.finish.findIndex((f, k) => k > t && f === F);
    if (tF < 0) continue;
    for (const u of paid) {
      if (u.spell || u.boost || u.turn !== t || u.who !== F) continue;
      if (!selfsOf(F).some((s) => s.num === u.skill)) continue;
      const key = `s${F}.${u.skill}`;
      delay[key] = Math.max(delay[key] ?? 0, tF);
    }
  }
  if (!Object.keys(delay).length) return null;
  const laterFire = (who, after) => lineup.fires.findIndex((f, k) => k > after && f === who);
  const delayed = sources.map((s) => {
    const tF = delay[s.key];
    if (tF == null) return s;
    const t2 = laterFire(s.who, tF);
    // The finisher turn usually plays cuts that bring this charge back; payFor does not model those cuts.
    const cd = t2 >= 0 ? Math.max(1, Math.min(s.cd, t2 - tF)) : s.cd;
    return { ...s, cd };
  });
  const held = payFor(facts, delayed, lineup, refund, limit, delay);
  if (!held || held.unknown) return null;
  const sig = (list) => JSON.stringify(list.map((u) => [u.who ?? null, u.skill ?? null, u.turn, u.target ?? null, Boolean(u.spell), Boolean(u.boost)]).sort());
  if (sig(held) === sig(paid)) return null;
  for (const [key, tF] of Object.entries(delay)) {
    const [who, skill] = key.slice(1).split('.').map(Number);
    if (held.some((u) => !u.spell && !u.boost && u.who === who && u.skill === skill && u.turn < tF)) return null;
  }
  // payFor only records charges that pay an NP, so a card-finisher turn would omit the
  // held self-charge; put it on that turn so the search can use it (refill a gauge-gated buff).
  const uses = held.map((u) => ({ ...u }));
  for (const [key, tF] of Object.entries(delay)) {
    const [who, skill] = key.slice(1).split('.').map(Number);
    if (!uses.some((u) => !u.spell && !u.boost && u.who === who && u.skill === skill && u.turn === tF)) {
      uses.push({ who, skill, turn: tF });
    }
  }
  return uses;
}

/** §50 (docs/autoplan-crit-plan.md): the line-up with a second NP on one turn before the last Wave (`more`: {turn:
 * [who]}), paid for too: the turns of two NPs the shares fire (Phantasmoon's and 领主洛格雷斯's on Wave 2 of share 93170;
 * 5:91137), where a line-up of one NP a Wave leaves the second to whatever gauge is left.  One a turn and servant */
function moreFires(facts, sources, row, limit) {
  if (row.unsure || row.sacrifice) return [];
  const W = row.fires.length;
  const tl = timeline(facts, row);
  const out = [];
  for (let t = 0; t < W - 1; t++) {
    const firer = row.fires[t];
    if (!firer || facts.waves[t].extra || row.finish?.[t]) continue;
    for (const who of tl.after[t].slice(0, 3)) {
      const np = who && facts.units[who - 1]?.np;
      if (!who || who === firer || !np || !['all', 'one'].includes(np.area) || np.dies || np.kills) continue;
      const lineup = { ...row, more: { [t]: [who] } };
      const paid = payFor(facts, sources, lineup, row.refund, limit);
      if (!paid || paid === UNKNOWN) continue;
      out.push({ ...lineup, spells: paid.filter((u) => u.spell).length, uses: paid });
    }
  }
  return out;
}

/** chargeCheck's verdict alone (`brief`: the party finder's quick filter, AUTOPLAN.md §11 B14): {verdict, refund, cards,
 * reason, lineups: []} of the line-up chargeCheck puts first, the least refund and then the fewest card Waves.  Each
 * line-up is only asked whether it beats the best so far, so most take one payFor where the whole check takes four and
 * then one more for each second NP. */
function briefCheck(party, sources, list, nodes, cardsOf) {
  let best = null;
  for (const lineup of list) {
    const cards = cardsOf(lineup);
    let hi = !best ? REFUNDS.length - 1 : cards < best.cards ? best.i : best.i - 1;
    if (hi < 0 || !payFor(party, sources, lineup, REFUNDS[hi], nodes)) continue;
    let lo = 0;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (payFor(party, sources, lineup, REFUNDS[mid], nodes)) hi = mid; else lo = mid + 1;
    }
    best = { i: lo, cards };
    if (!lo && !cards) break;
  }
  if (!best) return { verdict: 'no', refund: null, cards: null, lineups: [], reason: { code: 'charge' } };
  const refund = REFUNDS[best.i];
  return { verdict: best.cards ? 'cards' : refund === 0 ? 'ok' : 'refund', refund, cards: best.cards, lineups: [], reason: null };
}

// chargeCheck's answers kept per facts (one planQuest's: the main and the front search ask the same; B11), when no
// battle state (`at`) is given and the default nodes; their lineups are only read
const checksOf = new WeakMap();
export function chargeCheck(input, options = {}) {
  const { facts = null, nodes = NODES, at = null } = options;
  if (!facts || at || nodes !== NODES) return chargeCheckOnce(input, options);
  const key = JSON.stringify([options.spells ?? 0, options.swap ?? null, options.from ?? 0, options.slots ?? null, Boolean(options.critCards),
    options.finishers ?? false, Boolean(options.brief)]);
  let kept = checksOf.get(facts);
  if (!kept) { kept = new Map(); checksOf.set(facts, kept); }
  if (kept.has(key)) return kept.get(key);
  const got = chargeCheckOnce(input, options);
  if (!got.cut) kept.set(key, got);
  return got;
}
// `finishers: 'only'` (the card finishers' search, B11): only the line-ups with a card finisher are paid for (the search
// keeps no other; the rows moreFires and the holds add keep their row's `finish`), and none after `until`: the search
// can't run a plan after it, so its answer is none either way (6071 such line-ups on 淘金热, 14 s; the window 1.5 s)
function chargeCheckOnce(input, { spells = 0, swap = null, facts = null, nodes = NODES, from = 0, slots = null, critCards = false, finishers = false, at = null, until = Infinity, brief = false } = {}) {
  // `slots` (slotsOf): more than one turn on some Waves; then "Wave" below is a turn, and `from` counts turns
  // `at` (keptStart, §57): the battle as turn t starts
  const sloted = withSlots(facts ?? partyFacts(input), slots);
  const party = at ? { ...sloted, startAt: at } : sloted;
  const W = party.waves.length;
  if (!W) return { verdict: 'ok', refund: 0, lineups: [], reason: null };
  const swapOk = swap ?? party.swap;
  const sources = chargeSources(party, spells);
  for (let w = from; w < W; w++) {
    if (party.waves[w].extra) continue;
    const any = party.units.some((u) => u && (party.waves[w].needs === 'all' && !critCards ? u.np.area === 'all' : u.np.area !== 'none')
      && (u.who <= 3 || swapOk));
    if (!any && !party.waves[w].cards) return { verdict: 'no', refund: null, cards: null, lineups: [], reason: { code: 'noAoe', w } };
  }
  const cardsOf = (lineup) => lineup.fires.filter((x, t) => t >= from && x === 0 && !party.waves[t].extra && !lineup.finish?.[t]).length;
  if (brief) return briefCheck(party, sources, lineups(party, swapOk, sources, from, critCards, Boolean(finishers)), nodes, cardsOf);
  const found = []; let lineupsOut;
  let cut = false;
  for (const lineup of lineups(party, swapOk, sources, from, critCards, Boolean(finishers))) {
    if (finishers === 'only' && !lineup.finish) continue;
    if (finishers === 'only' && now() > until) { cut = true; break; }
    const answers = new Map();
    const pays = (i) => { if (!answers.has(i)) answers.set(i, payFor(party, sources, lineup, REFUNDS[i], nodes)); return answers.get(i); };
    if (!pays(REFUNDS.length - 1)) continue;
    // the least refund that works (more refund never hurts)
    let lo = 0; let hi = REFUNDS.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pays(mid)) hi = mid; else lo = mid + 1;
    }
    // a search that ran out of steps counts as payable, with no skill uses to start from
    const got = pays(lo);
    const paid = got === UNKNOWN ? [] : got;
    // the sacrifice is used on its turn, aimed at another ally (one that picks an ally and lands on its own
    // user saves it: 哈贝特洛特's skill 3 gives guts too): the next NP servant on the field, else the first other
    const sac = lineup.sacrifice;
    let uses = paid;
    if (sac) {
      const onField = timeline(party, lineup).after[sac.turn].slice(0, 3).filter((x) => x && x !== sac.who);
      const next = lineup.fires.slice(sac.turn).find((x) => x && onField.includes(x));
      const to = next ?? onField[0] ?? null;
      uses = [...paid, { who: sac.who, skill: sac.skill, turn: sac.turn, ...(to ? { target: to } : {}) }];
    }
    found.push({ ...lineup, cards: cardsOf(lineup), refund: REFUNDS[lo], spells: uses.filter((u) => u.spell).length, uses,
      ...(got === UNKNOWN ? { unsure: true } : {}) });
  }
  found.sort((a, b) => a.refund - b.refund || a.cards - b.cards || a.spells - b.spells || (a.swap ? 1 : 0) - (b.swap ? 1 : 0) || a.uses.length - b.uses.length);
  // Keep each first-success schedule, and sit its hold-ally alternate immediately after it
  // so the search still reaches it (it stops after 8 line-ups once 5 are sure).
  const withHold = [];
  // (§50: the second-NP line-ups after all the others: next to each one, they took the search's line-ups from those that
  // clear, 4:108868 lost its sure plan)
  const more = [];
  for (const row of found) {
    withHold.push(row);
    const held = holdAllyChargesForLaterFire(sources, row, row.uses);
    if (held) withHold.push({ ...row, spells: held.filter((u) => u.spell).length, uses: held, holdAlly: true });
    const heldSelf = holdSelfChargeForLaterFinisher(party, sources, row, row.uses, row.refund, nodes);
    if (heldSelf) withHold.push({ ...row, spells: heldSelf.filter((u) => u.spell).length, uses: heldSelf, holdSelf: true });
    if (!cut) more.push(...moreFires(party, sources, row, nodes));
  }
  lineupsOut = [...withHold, ...more];
  if (!lineupsOut.length) return { verdict: 'no', refund: null, cards: null, lineups: [], reason: { code: 'charge' }, ...(cut ? { cut } : {}) };
  const { refund, cards } = lineupsOut[0];
  return { verdict: cards ? 'cards' : refund === 0 ? 'ok' : 'refund', refund, cards, lineups: lineupsOut, reason: null, ...(cut ? { cut } : {}) };
}

// ------------------------------------------------------------- the planner (step 2)
// For each line-up the charge check found, the plan is built Wave by Wave, one turn each:
// the line-up's charge uses on their turns, then the fewest buffs that clear the Wave at
// the lowest roll (strongest first, and weakest first, each pruned), every candidate run
// in the sim with only the NPs playing (hand: false, so no luck with the cards).  A beam
// keeps the best few partial plans, those that save buffs among them.
