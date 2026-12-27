// No device or profile. Verify borrowed CE identity before handing a job to the solver.
const assert = require('node:assert/strict');
const {fixture} = require('./Smart.cjs');

async function main() {
  const {prepareJob} = await import('../_internal/ui/core/smart/prepare.js');
  const {opts,raw,names} = fixture();
  const table = {servants:Object.fromEntries(names.map(n=>[n,[raw.servants[n].id,'saber',5]]))};
  const [a,b]=opts.supports;
  const bound=(owner,id)=>({name:'专属礼装'+id,id,owner,ceMlb:true,screen:'discard',friend:'discard'});
  const items = {[a]:bound(106,80001),[b]:bound(107,80002)};
  const create=(patch={},supports=opts.supports)=>prepareJob({...opts,supports,
    supportSettings:{grand:true,grandBond:'np50',bondCes:items,ceMlbKnown:true,...patch},
    supportCe:{name:'常规礼装',id:81001,ceMlb:true}},table);

  const job=create();
  assert.deepEqual(job.supportSettings.bondCes[a],{ce:'专属礼装80001',id:80001,owner:106,ceLevel:1,ceMlb:true});
  assert.deepEqual(job.params.ceIds,{'专属礼装80001':80001,'专属礼装80002':80002,'常规礼装':81001});
  assert(!JSON.stringify(job).includes('discard'));
  assert.equal(job.supportSettings.grandBond,'np50');
  assert.equal(job.supCe.ceMlb,true);
  assert.equal(create({ceMlbKnown:false}).supCe.ceMlb,false);
  assert.equal(create({grandBond:'initial'}).supportSettings.grandBond,'initial');
  assert.deepEqual(create({grand:false}).supportSettings.bondCes,{});
  assert.deepEqual(create({grandBond:'other'}).supportSettings.bondCes,{});
  assert.deepEqual(Object.keys(create({},[a]).supportSettings.bondCes),[a]);
  for (const patch of [{owner:107},{owner:0},{ceMlb:null},{ceMlb:false},{id:-1},{name:'x/y'}]) {
    const invalid=create({bondCes:{[a]:{...items[a],...patch}}});
    assert.deepEqual(invalid.supportSettings.bondCes,{});
    assert.deepEqual(invalid.params.ces,['常规礼装']);
  }
  console.log('OK | borrowed CE ids, actual owners, NP50/initial, unknown MLB and dropped metadata');
}
main().catch(e=>{ console.error(e); process.exitCode=1; });
