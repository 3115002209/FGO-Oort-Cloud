// Run with node tests/Test-SimSupportBoards.cjs. All inputs are synthetic.
const assert = require('node:assert/strict');
const { fixture } = require('./Smart.cjs');

async function main() {
  const { Battle } = await import('../_internal/ui/core/sim/battle.js');
  const { setLive } = await import('../_internal/ui/core/sim/units.js');
  const { bindPanel } = await import('../_internal/ui/core/sim/panel.js');
  const { STAT_ALL } = await import('../_internal/ui/core/sim/rules.js');
  const { raw, names } = fixture();
  const name = names[0];
  // Each node gives a distinct NP amount, making the exact set observable.
  const square = (id, np) => ({ id, lv: 1, skill: { id: 1000 + np, functions: [
    { type: 'gainNp', target: 'self', team: 'player', svals: [{ Rate: 1000, Value: np * 100 }] },
  ] } });
  raw.boards = [
    { id: 10, classes: [{ id: 1, name: 'saber' }], squares: [square(1, 2), square(2, 4)] },
    { id: 11, parent: 10, classes: [{ id: 10001 }], squares: [square(1, 8), square(2, 16)] },
  ];
  raw.ces.bond = { id: 42, atkMax: 100 };
  const account = { boards: { 10: [1], 11: [2] }, done: { 10: 44 }, bond: { saber: 120 } };
  const empty = { squares: [], grand: [], stats: [] };
  const partial = { squares: [2], grand: [1], stats: [[1, 1, 37], [1, 2, 80]] };
  const full = { squares: [1, 2], grand: [1, 2], stats: [[1, 1, 62], [1, 2, 200]] };
  function play({ board, grand = true, active = true, mode = 'account', owner = account, panel = false } = {}) {
    const data = { ...raw, account: owner, quest: { ...raw.quest, grandBoard: active } };
    const support = { servant: name, ...(grand ? { grand: panel ? { bond: 'bond', bondType: 'np50' } : {} } : {}) };
    const set = { grand, fou: 0, ...(board !== undefined ? { board } : {}),
      ...(panel ? { grandCes: ['bond', null], grandBond: 'np50' } : {}) };
    const settings = [{ grand }, set];
    // The same servant on both sides must still use two independent boards.
    const team = { server: 'CH', quest: { id: raw.quest.id }, servants: [name, name], supportPlace: 2,
      support, sim: { boards: mode, units: settings }, eraReviewRequired: panel };
    if (panel) {
      set.panelAtk = bindPanel(23091, team, data, 2, name, data.servants[name], set);
      assert(set.panelAtk);
    }
    const battle = new Battle({ team, data, settings, random: 1 });
    const [own, loan] = battle.units;
    setLive(battle);
    try {
      battle.enter(own);
      battle.enter(loan);
      const stats = u => [u.gauge, battle.classStat(1, [1], u), battle.classStat(2, [1], u)];
      const grown = battle.grown(loan, { Value: 5, CondParamRangeType: 1, CondParamRangeTargetId: [1],
        CondParamRangeMaxCount: 62, CondParamRangeMaxValue: 620, CondParamAddType: 2,
        CondParamAddTargetId: [1], CondParamAddValue: 2 }).Value;
      const warnings = [...battle.notes].map(s => JSON.parse(s)).filter(([, a]) => a.reason === 'supportBoardUnknown');
      return { own: stats(own), loan: stats(loan), atk: loan.atk, grown, warnings };
    } finally { setLive(null); }
  }
  for (const config of [{}, { mode: 'all' }, { owner: { missing: 'none' } },
    { owner: { allClass: true, allGrand: true } }]) {
    const hidden = play(config);
    assert.deepEqual(hidden.loan, [0, 0, 0]);
    assert.equal(hidden.grown, 5);
    assert.equal(hidden.warnings.length, 1);
    assert.equal(hidden.warnings[0][0], 'unsupported');
    const zero = play({ ...config, board: empty });
    assert.deepEqual(zero.loan, hidden.loan);
    assert.equal(zero.warnings.length, 0);
    const seen = play({ ...config, board: partial });
    assert.deepEqual(seen.loan, [12, 37, 80]);
    assert.equal(seen.grown, 535);
    assert.equal(seen.warnings.length, 0);
    assert.deepEqual(play({ ...config, board: full }).loan, [30, 62, 200]);
    assert.deepEqual(play({ ...config, board: { squares: [2], grand: [1] } }).loan, [12, 0, 0]);
    const expected = config.owner || config.mode === 'all' ? [30, STAT_ALL, STAT_ALL] : [18, 44, 120];
    for (const state of [hidden, zero, seen]) assert.deepEqual(state.own, expected);
  }
  assert.deepEqual(play({ grand: false }).loan, [0, 0, 0]);
  assert.deepEqual(play({ grand: false, board: full }).loan, [6, 62, 200]);
  assert.deepEqual(play({ active: false, board: full }).loan, [6, 62, 200]);
  const measured = play({ panel: true });
  assert.equal(measured.atk, 23091);
  assert.equal(measured.warnings.length, 1);
  assert.deepEqual(measured.loan, [50, 0, 0]); // Grand Connect is independent of board nodes.
  assert.equal(play({ panel: true, board: full }).atk, 23091);
  console.log('OK. Unknown, empty and explicit support boards, independent account stats, measured ATK and Grand Connect.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
