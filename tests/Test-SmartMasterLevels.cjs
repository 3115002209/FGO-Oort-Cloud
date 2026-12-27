// Offline only. The profile, simulator pool and all equipment names are synthetic.
const assert = require('node:assert/strict');
const {fixture} = require('./Smart.cjs');

async function main() {
  const {prepareJob} = await import('../_internal/ui/core/smart/prepare.js');
  const {resolveMasterLevels} = await import('../_internal/ui/core/smart/solver.js');
  const {opts, raw} = fixture();
  const mcs = ['演习甲', '演习乙', '演习丙', '缺少映射'];
  const [a, b, c] = mcs;
  raw.mcs = {[c]: {id: 20}, [a]: {id: 430}, [b]: {id: 30}};
  const profile = {...opts.profile, battleMasterLevels: {'20': 10, '430': 3, '1': 1}};
  const prepare = (changes = {}) => prepareJob({...opts, mcs, profile, ...changes});
  const resolve = (changes, pool = raw) => resolveMasterLevels(prepare(changes), pool);
  const imported = levels => ({profile: {...profile, battleMasterLevels: levels}});

  // Resolve by sim.pool ID, never by enumeration order or localized name.
  const job = prepare();
  assert.equal(job.trusted, true);
  assert.deepEqual(job.importedMasters, profile.battleMasterLevels);
  assert.deepEqual(job.params.mcs, mcs);
  const result = resolveMasterLevels(job, raw);
  assert.deepEqual(result.params.mcs, [a, c]);
  assert.deepEqual(result.knownMasters, {[a]: 3, [c]: 10});
  assert.equal(result.masterLevels[a], 3);
  assert.equal(result.masterLevels[c], 10);
  assert.equal(result.autoMaster, false);
  assert.deepEqual(job.params.mcs, mcs);
  assert.equal(job.masterLevels[a], 1);
  assert.deepEqual(resolve({mcs: [c]}).knownMasters, {[c]: 10});
  assert.deepEqual(resolve({mcs: [b]}).params.mcs, []);
  assert.deepEqual(resolve({}, {mcs: {[a]: {id: '430'}, [b]: {id: 20.1}}}).params.mcs, []);

  // The evidence and the manual experiment must remain distinguishable.
  const manual = resolve({masterLevels: {[a]: 1, [b]: 6}});
  assert.deepEqual(manual.params.mcs, [a, b, c]);
  assert.deepEqual(manual.knownMasters, {[a]: 3, [c]: 10});
  assert.deepEqual([a, b, c].map(name => manual.masterLevels[name]), [1, 6, 10]);
  assert.equal(manual.autoMaster, false);

  function fallback(changes) {
    const prepared = prepare(changes);
    assert.equal(prepared.importedMasters, null);
    const out = resolveMasterLevels(prepared, raw);
    assert.deepEqual(out.params.mcs, mcs);
    assert.deepEqual(out.masterLevels, Object.fromEntries(mcs.map(name => [name, 1])));
    assert.equal(out.autoMaster, true);
    assert.equal(out.knownMasters, undefined);
  }
  fallback({profile: opts.profile});
  for (const levels of [null, [], {}, '10', {'020': 8}, {'10000': 1}, {'0': 1},
                        {'20': 8, '430': 0}, {'20': 1, '430': 11}, {'20': 7.5},
                        {'20': '10'}, {'20': true}, {'20': null}, {'20': 1, userId: 8}]) {
    fallback(imported(levels));
  }
  for (const patch of [{ready: false}, {revision: 'different'}, {at: null}]) {
    fallback({snapshot: {...opts.snapshot, ...patch}});
  }
  fallback({profileReady: false});
  fallback({expectedAccount: undefined});
  fallback({profile: {...profile, battleRevision: undefined}});
  fallback({profile: {...profile, dump: {at: 'invalid'}}});
  fallback({profile: {...profile, servants: profile.battleServants, battleServants: undefined}});
  const at = new Date(Date.now() - 25 * 3600000).toISOString();
  fallback({profile: {...profile, battleAt: at}, snapshot: {...opts.snapshot, at}});
  assert.throws(() => prepare({expectedAccount: 'other'}), /账号/);
  assert.throws(() => prepare({profile: {...profile, dump: {server: 'JP'}}}), /服务器/);

  // Invalid overrides cannot suppress a real level or admit an unowned code.
  for (const value of [0, 11, 1.5, '5', true, null]) {
    const masterLevels = {[a]: value, [b]: value};
    fallback({profile: opts.profile, masterLevels});
    const rejected = resolve({masterLevels});
    assert.deepEqual(rejected.explicitMasters, []);
    assert.deepEqual(rejected.params.mcs, [a, c]);
    assert.equal(rejected.masterLevels[a], 3);
  }
  console.log('OK synthetic master levels, ownership, manual overrides and import validation.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
