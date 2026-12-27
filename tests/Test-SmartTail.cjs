// Offline: node tests/Test-SmartTail.cjs . The CN boards are real. All units,
// ranks, commands and HP thresholds below are synthetic, not live raid data.
const assert = require('node:assert/strict');
const { fixture } = require('./Smart.cjs');
const atlas = require('../assets/atlas/sim/CN/boards/all.json');

async function main() {
  const { observedOptions, oneTurn } = await import('../_internal/ui/core/smart/observed.js');
  const { prepareJob } = await import('../_internal/ui/core/smart/prepare.js');
  const { solve } = await import('../_internal/ui/core/smart/solver.js');
  const { certifyExactPlan } = await import('../_internal/ui/core/planner/finish.js');
  const { commandOdds, waveFinish } = await import('../_internal/ui/core/smart/relay.js');
  const { runAt } = await import('../_internal/ui/core/sim/run.js');
  const { mulberry32 } = await import('../_internal/ui/core/sim/rules.js');

  // Two Arts NPs, then one automatic pick. CN Grand Berserker square 7
  // activates on an Arts chain before either NP hits, even when no enemy
  // will be left for the last card. Nine of the fifteen cards are Arts.
  const { opts, raw, names } = fixture(49999);
  const dealer = names[5];
  raw.quest.grandBoard = true;
  raw.account = { boards:{}, done:{}, bond:{} };
  raw.boards = atlas.boards.map(b => ({...b, funcSkills:atlas.funcSkills}));
  raw.rules.classes.berserker = { lancer:1500 };
  for (const [name, u] of Object.entries(raw.servants)) {
    u.cards = ['3','1','1','1','2'];
    u.hits = {'1':[100], '2':[100], '3':[100], '4':[100]};
    u.nps[0].card = '1';
    if (name === dealer) {
      Object.assign(u, {classId:7, className:'berserker'});
      u.nps[0].functions[0].svals = Array.from({length:5}, () => ({Rate:1000, Value:6000}));
    } else if (name === names[0]) {
      u.nps[0].functions[0].svals[0].Value = 100;
    } else {
      u.skills = [];
      u.nps = [];
    }
  }
  const table = { servants:Object.fromEntries(names.map(n => [n,[raw.servants[n].id]])) };
  const turn = { do:[{skill:[1,1]},{skill:[2,1]}], np:[2,1], cards:'colour:arts' };
  const tpl = { server:'CH', quest:opts.quest, supportPlace:1, support:{servant:dealer},
    servants:[dealer,...names.slice(0,5)], plan:{waves:[{turns:[turn]}]} };
  const seen = { name:dealer, level:100, np:2, grand:true, classScore:62, grandScore:16 };
  const request = observedOptions({...opts, supportRole:'dealer', templates:[tpl], seconds:1}, seen);
  function check(hp, cards='colour:arts') {
    turn.cards = cards;
    raw.quest.waves[0].enemies[0].hp = hp;
    const result = solve(prepareJob({...request, limit:15}, table), raw);
    const p = result.plans.find(x => x.source === '本地队伍' && x.turns === 1);
    assert(p, 'the saved sequence must be checked');
    assert.deepEqual(p.team.plan.waves, tpl.plan.waves, 'the extra probe must not edit the saved sequence');
    const settings = structuredClone(p.team.sim.units);
    settings[0].grand = true; // teamOf stores this separately under support.grand
    const input = {team:p.team, data:raw, settings, planRoll:0.9, dealt:true};
    const sampled = commandOdds(input, 60);
    if (cards==='brave-chain') {
      assert(sampled.all<1 && p.rate<1);
      return {p};
    }
    assert.equal(sampled.all, 1);
    assert.equal(sampled.npOnly, true);
    assert.equal(p.rate, 1);
    const play = seed => runAt({...input, hand:true, dealt:true, crits:'roll',
      critSeed:7919+seed*104729, rngFactory:()=>mulberry32(seed)}, 'low');
    const best = play(1), miss = play(319);
    const first = best.waves[0].turns[0], other = miss.waves[0].turns[0];
    assert(first.artsChain && first.chain[2].noTarget);
    assert(!other.hand.some(c => c.colour === 'arts'));
    assert(!other.artsChain);
    return {p, miss, input};
  }

  const high = check(49999);
  assert(!high.miss.waves[0].cleared, 'the unlucky deal misses even with the tail hit');
  assert(!high.p.reliable1T && !high.p.trial1T && !high.p.autoEligible && !oneTurn(high.p),
    'a colour-dependent tail cannot certify automatic 1T');
  assert(!high.p.supportProof && !high.p.team.supportProof);
  assert(high.p.warnings.length > 0, 'the failed automatic check needs a visible warning');

  // Without a colour rule the planner's handless low roll already fails,
  // so a warning guarded only by trialFinish would be silently skipped.
  const free = check(49999, 'np-first');
  const proof = certifyExactPlan(free.input, free.p.team.plan, {deals:60, drawnSure:true});
  assert.equal(proof.finished.sure, 0);
  assert.equal(proof.finished.low, 1);
  assert.equal(proof.finished.odds.all, 1);
  assert(!proof.clears_really && !free.miss.waves[0].cleared);
  assert(free.p.warnings.some(w=>w.includes('尾卡')));
  assert(free.p.team.eraSimulationFailed && !free.p.autoEligible && !free.p.supportProof);

  // A missed deal already has its own warning, not a 60/60 tail diagnosis.
  const partial = check(49999, 'brave-chain').p;
  assert(partial.warnings.some(w=>w.includes('组发牌未通过')));
  assert(!partial.warnings.some(w=>w.includes('尾卡')));

  // Same sequence, lower HP. Even after any board relaxation, the two NPs
  // must still work with no Arts card in the hand. No blanket rejection.
  const low = check(38000);
  assert(waveFinish(tpl.plan.waves, low.miss));
  assert(low.p.reliable1T && low.p.autoEligible && oneTurn(low.p));
  assert(low.p.supportProof?.verified);
  assert(low.p.supportProof.classScore <= seen.classScore && low.p.supportProof.grandScore <= seen.grandScore);
  console.log('SmartTail OK');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
