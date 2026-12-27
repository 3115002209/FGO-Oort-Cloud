// Synthetic gameplay only. Never read a local profile in this test.
const assert=require('node:assert/strict');
const {fixture}=require('./Smart.cjs');
(async()=>{
  const {detectedPillarCut}=await import('../_internal/ui/core/sim/pillar.js');
  const {prepareJob}=await import('../_internal/ui/core/smart/prepare.js');
  const {mayallOpening}=await import('../_internal/ui/core/smart/mechanics.js');
  const quest={war:407,id:4000818};
  const {opts}=fixture();
  const make=(cut,cleared=Array.from({length:cut},(_,i)=>4000751+i))=>
    ({...opts.profile,pillarProgress:{cut,cleared}});
  for (let n=0;n<=7;n++) {
    const profile=make(n);
    assert.equal(detectedPillarCut(profile,quest),n);
    assert.equal(detectedPillarCut(profile,opts.quest),null);
    assert.equal(detectedPillarCut({...profile,parsedOnly:true},quest),null);
    assert.equal(detectedPillarCut(profile,{id:4000848,war:407}),n<4?null:n);
    const auto=prepareJob({...opts,profile,quest});
    assert.equal(auto.pillarCut,n);
    assert.equal(mayallOpening(quest,auto.pillarCut),n<2);
    assert.equal(prepareJob({...opts,profile,quest,pillarCut:0}).pillarCut,0);
  }
  for (const profile of [null,{},make(2,[4000752,4000752]),make(1,[4000818]),make(0,[4000751]),make(8)]) {
    assert.equal(detectedPillarCut(profile,quest),null);
  }
  assert.equal(prepareJob({...opts,quest}).pillarCut,0);
  console.log('OK 0–7 automatic tiers, manual override, unknown progress, repeat raids and different quests.');
})().catch(err=>{console.error(err);process.exitCode=1;});
