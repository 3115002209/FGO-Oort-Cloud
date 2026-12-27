// 战斗模拟 (ui/core/sim.js): A Laplace share's plan as the sim plays it: its steps' dialog choices and the turns regrouped into Waves.

import { RANDOM } from './rules.js';
import { run, simulate } from './run.js';

/**
 * A Laplace share's steps made playable by a run, from one simulated battle: the ally it had selected
 * (`selected`) becomes the step's `target` where the skill did aim at one ally (a back-row servant come
 * in where another left: 57099's 光之高扬斯卡娅), and its choices (team.sim.choices: a skill's option, an
 * NP colour, in the order its skills asked) each step's `option`, so a run answers the dialogs as the share did:
 * the battle is simulated at the lowest roll and each step that took a choice says whose skill it was
 * (a servant come in from the back row included).  `choiceOf(name, skill)` is choices.js's: the dialog
 * and its options; a pick is the option's place, a colour the option that names it.  A skill whose
 * dialog isn't known keeps the choice in sim.choices.  Returns {plan, choices: the ones left, or null}.
 */
/**
 * A share's NP types as fired (sim.choices.npCards: each turn's {place: card type}, in turn order) on the
 * steps of the skills that pick one (a player tdTypeChange: 卫宫's 回路接続): each such step without a pick
 * takes the colour its servant's next NP was fired as, as the skill's dialog option where it has one
 * (choices.js), else as the step's colour.  Returns the plan's waves, copied where a step changed.
 */
function npTypePicks(input, waves, npCards, choiceOf, colourOf) {
  const names = Array.from({ length: 6 }, (_, i) => input?.team?.servants?.[i] ?? null);
  const flat = waves.flatMap((w) => w.turns ?? []);
  const picks = (name, num) => (input?.data?.servants?.[name]?.skills ?? []).some((sk) => sk?.num === num
    && (sk.functions ?? []).some((f) => /^tdTypeChange/.test(f.buff?.type ?? '') && f.team !== 'enemy'));
  flat.forEach((turn, k) => (turn.do ?? []).forEach((step) => {
    if (Array.isArray(step?.swap) && step.master != null) {
      const [front, back] = step.swap;
      [names[front - 1], names[back + 2]] = [names[back + 2], names[front - 1]];
      return;
    }
    if (!Array.isArray(step?.skill) || step.option || step.colour) return;
    const [place, num] = step.skill;
    const name = names[place - 1];
    if (!name || !picks(name, num)) return;
    const colour = npCards.slice(k).map((x) => x?.[String(place)]).find(Boolean);
    if (!colour) return;
    const dialog = choiceOf(name, num);
    const pick = dialog ? dialog.options.findIndex((_, j) => colourOf(name, num, j + 1) === colour) + 1 : 0;
    if (dialog && pick) step.option = { pick, dialog: dialog.dialog };
    else step.colour = colour;
  }));
  return waves;
}

export function applyShareSteps(input, choiceOf, colourOf) {
  let choices = input?.team?.sim?.choices ?? {};
  let plan = input?.team?.plan;
  // the NP types the share fired, set on the skills that pick them, before the rest of its choices
  if (plan && Array.isArray(choices.npCards)) {
    const copied = (plan.waves ?? []).map((w) => ({ ...w, turns: (w.turns ?? []).map((t) => ({ ...t, do: (t.do ?? []).map((x) => ({ ...x })) })) }));
    plan = { ...plan, waves: npTypePicks(input, copied, choices.npCards, choiceOf, colourOf) };
    const { npCards, ...rest } = choices;
    choices = rest;
    input = { ...input, team: { ...input.team, plan, sim: { ...(input.team.sim ?? {}), choices: Object.keys(rest).length ? rest : undefined } } };
  }
  const anySelected = (plan?.waves ?? []).some((w) => (w.turns ?? []).some((t) => (t.do ?? []).some((x) => x?.selected)));
  if (!plan || !(choices.acts?.length || choices.tds?.length || anySelected)) return { plan, choices: input?.team?.sim?.choices ?? null };
  const low = run({ ...input, crits: 'sure' }, RANDOM.low);
  const waves = (plan.waves ?? []).map((w) => ({ ...w, turns: (w.turns ?? []).map((t) => ({ ...t, do: (t.do ?? []).map((x) => ({ ...x })) })) }));
  // what the sim will still take from sim.choices: the ones used by steps left without an option, in the
  // order used, then those never used
  const kept = { acts: [], tds: [] };
  const used = { acts: 0, tds: 0 };
  const CARD_OF = { arts: 1, buster: 2, quick: 3 };
  const seen = new Set();
  low.waves.forEach((wave, w) => (wave.turns ?? []).forEach((turn) => {
    const first = !seen.has(`${w}|${turn.k}`);
    seen.add(`${w}|${turn.k}`);
    (turn.steps ?? []).forEach((res, i) => {
      const step = waves[w]?.turns?.[turn.k]?.do?.[i];
      // the share's selected ally, where the skill did aim at one ally: the step's target, which a run taps
      if (first && step?.selected && res?.aimed && step.target == null) {
        step.target = step.selected;
        delete step.selected;
      }
      const c = res?.choice;
      if (!c) return;
      if (c.pick != null) used.acts += 1;
      if (c.colour) used.tds += 1;
      // a turn played again (beyond the wave's list) is the same step: written once, it takes no choice after
      if (step && first && !step.option) {
        const dialog = choiceOf(c.name, c.num);
        let pick = c.pick ?? null;
        if (dialog && c.colour) pick = dialog.options.findIndex((_, j) => colourOf(c.name, c.num, j + 1) === c.colour) + 1 || null;
        if (dialog && pick && pick <= dialog.options.length) step.option = { pick, dialog: dialog.dialog };
      }
      if (step?.option) return;
      if (c.pick != null) kept.acts.push(c.pick - 1);
      if (c.colour) kept.tds.push(CARD_OF[c.colour]);
    });
  }));
  kept.acts.push(...(choices.acts ?? []).slice(used.acts));
  kept.tds.push(...(choices.tds ?? []).slice(used.tds));
  const rest = Object.fromEntries(Object.entries(kept).filter(([, v]) => v.length));
  return { plan: { ...plan, waves }, choices: Object.keys(rest).length ? rest : null };
}

/**
 * A plan whose turns don't say where each wave ends (a Laplace share: 导入 Chaldea gives one turn to
 * each wave but the last), regrouped by the simulator: the turns in their order, each wave taking
 * them until the simulated battle clears it at the lowest roll, the one Laplace's shares are made at
 * (random 900): at the middle roll an NP that kills sooner can refund less than the plan counts on
 * (24787: 陈宫's NP finishing 報告 with a second hit, 33.6% back where the middle roll gives 24%).  `input` is simulate()'s; returns
 * {waves: [{turns}]}, the turns themselves unchanged.  A wave the turns run out on keeps the rest.
 */
export function regroupWaves(input) {
  const plan = input?.team?.plan;
  const flat = (plan?.waves ?? []).flatMap((w) => w?.turns ?? []);
  const count = input?.data?.quest?.waves?.length ?? 0;
  if (!flat.length || count < 2) return plan;
  // played with the NP types the share fired (sim.choices.npCards) on the skills that pick them, as
  // applyShareSteps will set them: 卫宫's NP as Arts clears the wave it was fired on
  const npCards = input?.team?.sim?.choices?.npCards;
  const played = Array.isArray(npCards)
    ? npTypePicks(input, [{ turns: flat.map((t) => ({ ...t, do: (t.do ?? []).map((x) => ({ ...x })) })) }], npCards, () => null, () => null)[0].turns
    : flat;
  const waves = [{ turns: [] }];
  const shown = [{ turns: [] }];
  flat.forEach((turn, k) => {
    const at = waves.length - 1;
    waves[at].turns.push(turn);
    shown[at].turns.push(played[k]);
    if (at >= count - 1 || k === flat.length - 1) return;
    const r = simulate({ ...input, team: { ...input.team, plan: { ...plan, waves: shown.map((w) => ({ ...w, turns: [...w.turns] })) } } });
    // at the share's own roll (avg: sim.roll, and each turn's own roll), as its clear is judged: 27566 played at 1.05
    // clears its first Wave in one turn there, not at the lowest roll
    const wave = r.avg.waves[at];
    if (wave?.cleared && (wave.turns?.length ?? 0) <= waves[at].turns.length) { waves.push({ turns: [] }); shown.push({ turns: [] }); }
  });
  return { ...plan, waves };
}
