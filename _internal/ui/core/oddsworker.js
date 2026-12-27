// A worker for 战斗模拟's hand odds: each card rule for one plan turn, run over
// many shuffles (core/sim.js handOdds), off the page's thread.  It takes
// {id, input: {team, data, settings}, w, k, rules, deals}, rules being
// {key, rule} (a rule may be a fallback list), and answers {id, rule: key,
// odds} for each as it is done, then {id, done: true}.  A rule left out runs
// the plan as it is.
import { handOdds, withRule } from './sim.js';
import { colourOfPick } from './choices.js';

self.onmessage = (e) => {
  const { id, input, w, k, rules, deals } = e.data;
  try {
    for (const { key, rule } of rules) {
      const team = rule === undefined ? input.team : withRule(input.team, w, k, rule);
      const odds = handOdds({ ...input, team, colourOf: colourOfPick }, { deals, focus: { w, k } });
      self.postMessage({ id, rule: key, odds });
    }
    self.postMessage({ id, done: true });
  } catch (error) {
    self.postMessage({ id, error: String(error?.message ?? error) });
  }
};
