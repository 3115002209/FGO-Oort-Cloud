// Offline. Run node tests/Test-ObservedBoards.cjs with the bundled CN atlas.
// The boards are real, the encounter, ownership and loan are synthetic.
const assert = require('node:assert/strict');
const { fixture } = require('./Smart.cjs');
const atlas = require('../assets/atlas/sim/CN/boards/all.json');

async function main() {
  const { observedOptions, oneTurn,reviewSupportEdit } = await import('../_internal/ui/core/smart/observed.js');
  const { prepareJob } = await import('../_internal/ui/core/smart/prepare.js');
  const { solve } = await import('../_internal/ui/core/smart/solver.js');
  const hp = 30000;
  for (const [classId, className, rate, trigger] of [
    [1, 'saber', 2000, 5015001],       // After using an NP
    [7, 'berserker', 1500, 5025001],   // After attacking
  ]) {
    const { opts, raw, names } = fixture(hp);
    for (const name of names.slice(0,5)) {
      raw.servants[name].skills = [];
      raw.servants[name].nps = [];
    }
    const name = names[5], dealer = raw.servants[name];
    Object.assign(dealer, { classId, className, atkGrowth:Array.from({length:120}, (_,i)=>(i+1)*100) });
    dealer.nps[0].functions[0].svals = [5000,6000,7000,7500,8000].map(Value=>({Value,Rate:1000}));
    raw.rules.classes[className] = { lancer:rate };
    raw.quest.grandBoard = true;
    raw.account = { boards:{}, done:{}, bond:{} };
    const ce = { name:'演习礼装', id:9400480 };
    raw.ces[ce.name] = { id:ce.id, atkGrowth:[1000], skills:[] };
    const seen = { name, level:120, np:5, grand:true, classScore:62, grandScore:16, ce, ceMlb:true };
    const table = { servants:Object.fromEntries(names.map(n=>[n,[raw.servants[n].id]])) };
    const input = observedOptions({...opts, supportRole:'dealer', relaxObserved:true}, seen);
    function replay(funcSkills, request=input) {
      // SimData.boards attaches the region's top-level trigger table to
      // every board. Reading only atlas.boards loses the Grand effects.
      const boards = atlas.boards.map(b=>({...b, funcSkills}));
      return solve(prepareJob(request,table), {...raw,boards}).plans;
    }
    assert.equal(atlas.funcSkills[trigger]?.id, trigger);
    const plan = replay(atlas.funcSkills)[0];
    assert(oneTurn(plan) && plan.verified && plan.borrowedDealer && plan.support === name);
    assert(plan.deals >= 60 && plan.rate === 1 && plan.observedNpDamage > plan.npDamage && plan.npDamage >= hp);
    const unit = plan.team.sim.units[plan.team.supportPlace-1];
    assert.deepEqual([unit.level,unit.np], [100,1]);
    const approved={...plan.team,supportProof:plan.supportProof};
    const repeat={...approved,run:{...approved.run,times:2,apples:['gold']}};
    reviewSupportEdit(approved,repeat);
    assert.deepEqual(repeat.supportProof,plan.supportProof);
    assert(!repeat.eraReviewRequired);
    for (const edit of [t=>t.sim.pillarN=6,t=>t.plan.waves=[],t=>t.ces[2]='换礼装',
        t=>t.support.checkNp=false,t=>t.servants[0]='替补',t=>t.quest={id:999}]) {
      const changed=structuredClone(approved);
      edit(changed);
      reviewSupportEdit(approved,changed);
      assert(changed.eraReviewRequired && !changed.supportProof);
      assert(changed.eraSortieWarnings.some(w=>w.includes('失效')));
    }
    assert(plan.team.support.grand && !plan.team.support.grand.normal && !plan.team.support.ce);
    assert(plan.supportProof?.verified && plan.supportProof.turns === 1 && !plan.supportProof.grandMlb);
    assert.deepEqual([input.supportSettings.level,input.supportSettings.np,
      input.supportSettings.classScore,input.supportSettings.grandScore], [120,5,62,16]);
    assert.deepEqual(raw.account, { boards:{}, done:{}, bond:{} });

    if (className==='berserker') {
      // User-supplied board minimums constrain signs, not NP or level.
      for (const [minClass,minGrand] of [[45,0],[0,10],[60,15]]) {
        const options={...opts,supportRole:'dealer',relaxObserved:true,minClass,minGrand};
        const floored=replay(atlas.funcSkills,observedOptions(options,seen))[0];
        assert(oneTurn(floored));
        const {level,np}=floored.team.sim.units[floored.team.supportPlace-1];
        assert.deepEqual([level,np],[100,1]);
        const proof=floored.supportProof;
        assert(proof.classScore>=minClass && proof.grandScore>=minGrand);
        assert(floored.details.some(x=>x.includes('职阶树至少 +'+proof.classScore+'，冠位树至少 +'+proof.grandScore)));
        const low={...seen,...(minClass ? {classScore:minClass-1} : {grandScore:null})};
        assert.throws(()=>prepareJob(observedOptions(options,low),table),/星图下限/);
      }
      const partial={...seen,ceMlb:null};
      const compare=relaxObserved=>observedOptions({...opts,supportRole:'dealer',relaxObserved},partial);
      const fallback=replay(atlas.funcSkills,compare(true))[0];
      assert(oneTurn(fallback) && fallback.deals>=60 && fallback.rate===1 && fallback.npDamage>=hp);
      assert(fallback.support===name && fallback.supportProof?.verified && !fallback.supportProof.grandMlb);
      assert(!fallback.team.support.grand.normal && !fallback.team.support.ce && !fallback.supportCeUnknown);
      // Explicit CE / locked comparisons must retain their unverified preview.
      const locked=replay(atlas.funcSkills,compare(false));
      assert(locked.some(p=>p.supportCeUnknown && p.team.support.grand.normal===ce.name && p.damagePass));
      assert(locked.every(p=>!oneTurn(p) && !p.supportProof));
      // A CE-dependent victory is never certified by just clearing the warning.
      const enemy=raw.quest.waves[0].enemies[0];
      enemy.hp=220000;
      raw.ces[ce.name].atkGrowth=[50000];
      const reliant=replay(atlas.funcSkills,compare(true));
      assert(reliant.some(p=>p.supportCeUnknown && p.damagePass));
      assert(reliant.every(p=>!oneTurn(p) && !p.supportProof));
      enemy.hp=hp;
      raw.ces[ce.name].atkGrowth=[1000];
      assert.equal(partial.ceMlb,null);
    }

    // The missing trigger fires even when there is enough raw damage.
    // It must never be hidden by lowering the board score or the loan.
    const incomplete = {...atlas.funcSkills};
    delete incomplete[trigger];
    for (const missing of [incomplete, undefined]) {
      const plans = replay(missing);
      assert(plans.length && plans[0].npDamage >= hp && plans[0].damagePass);
      assert(plans.every(p=>!p.autoEligible && !p.reliable1T && !p.supportProof && p.team.eraReviewRequired));
      assert(plans[0].warnings.some(w=>w.includes('无法完全计算')));
    }
    console.log('OK', className, 'full boards 120/5 -> 100/1, NP damage', plan.observedNpDamage,
      '->', plan.npDamage, 'missing one or all triggers blocks automatic selection');
  }
}

main().catch(error=>{ console.error(error); process.exitCode=1; });
