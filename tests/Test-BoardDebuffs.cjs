// Public local simulation data only. Run with node tests/Test-BoardDebuffs.cjs.
const assert = require('node:assert/strict');
const { boards } = require('../assets/atlas/sim/CN/boards/all.json');
const servant = require('../assets/atlas/sim/CN/svt/4000100.json');

async function main() {
  const { Battle } = await import('../_internal/ui/core/sim/battle.js');
  const { addBuff, allTraits, removeBuffs, setLive, sumBuffs } = await import('../_internal/ui/core/sim/units.js');
  const battle = new Battle({
    data: { boards, quest: { grandBoard: true }, servants: { test: servant } },
    team: { servants: ['test'] }, random: 1, explain: true,
    settings: [{ grand: true, limit: 0, board: { squares: [], grand: [4], stats: [] } }],
  });
  setLive(battle);
  const unit = battle.units[0];
  battle.castBoards(unit);
  const foe = () => ({ buffs: [], traits: new Set(), className: 'caster', attribute: 'human' });
  const enemy = foe();
  const mods = (target, np = true) => battle.mods(unit, target, 'buster', new Set(), { np });
  const power = (target) => mods(target).raw.powerAtk;
  const status = (target, values = {}, buff = {}, passive = false) =>
    addBuff(target, { buff: { type: 'test', vals: [3005], ...buff } },
      { Turn: 1, Count: -1, ...values }, 'test', unit, null, passive);
  const paired = unit.buffs.filter((b) => b.type === 'upDamage');
  assert.deepEqual(paired.map((b) => b.id), [30156, 30157]);

  // Each target is evaluated afresh. A repeated tag on one state counts once.
  assert.equal(power(enemy), 0);
  for (let n = 1; n <= 7; n++) {
    status(enemy, {}, { vals: [3005, 3005, 3020] });
    assert.equal(power(enemy), Math.min(n, 5) * 100);
    assert.equal(mods(enemy, false).raw.powerAtk, power(enemy));
    assert.equal(power(foe()), 0);
  }
  for (let n = 1; n <= 7; n++) {
    status(unit);
    assert.equal(power(enemy), 500 + Math.min(n, 5) * 100);
  }
  const formula = battle.formulaOf(unit, enemy, mods(enemy), 'buster', { np: true });
  assert.deepEqual(formula.buffs.mine.filter((b) => b.type === 'upDamage').map((b) => b.value), [500, 500]);
  assert.equal(sumBuffs(unit, ['upDamage'], { op: allTraits(enemy), opponent: enemy }), 1000);
  removeBuffs(unit, [3005]);
  removeBuffs(enemy, [3005]);
  assert.equal(power(enemy), 0);

  // Neither a trait alone nor a passive, permanent, spent or inactive
  // state qualifies on either side. Do not count effects with absent givers.
  for (const target of [unit, enemy]) {
    target.traits = new Set([...target.traits, 3005]);
    status(target, { UnSubState: 1 });
    status(target, {}, { irremovable: true });
    status(target, {}, {}, true);
    status(target, { Turn: 0 });
    status(target, { Count: 0 });
    status(target, {}, { vals: [3004] });
    status(target, {}, { cond: { one: 99887766 } });
    status(target, { OnField: 1 });
    target.buffs.at(-1).giverPlace = 6;
    assert.equal(power(enemy), 0);
  }
  // Two casts followed by the NP apply several independent removable debuffs.
  const skill = servant.skills.find((s) => s.id === 2516650);
  const weak = (f) => f.buff?.vals?.includes(3005);
  const cast = (s) => s.functions.filter(weak).forEach((f) => addBuff(enemy, f, f.svals.at(-1), s.name, unit));
  cast(skill);
  assert.equal(power(enemy), 200);
  cast(skill);
  assert.equal(power(enemy), 400);
  cast(servant.nps[0]);
  assert.equal(power(enemy), 500);

  // The amount and both caps must still come from data. Other effects
  // using the same tag retain their ordinary trait membership semantics.
  paired[0].grow = { ...paired[0].grow, value: 73, maxCount: 2, maxValue: 145 };
  assert.equal(power(enemy), 145);
  paired[0].grow.maxValue = 500;
  assert.equal(power(enemy), 146);
  paired[0].id = 888888;
  assert.equal(power(enemy), 73);
  assert.equal(power(foe()), 0);
  setLive(null);
  console.log('OK Grand Extra II removable debuff stacks, caps, expiry, multiple targets and generic trait matching.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
