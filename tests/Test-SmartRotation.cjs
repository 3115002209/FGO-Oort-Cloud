// Synthetic plans only. No device, catalogue or account access.
const assert=require('node:assert/strict');

async function main() {
  const { rotationPlans }=await import('../_internal/ui/core/smart/rotation.js');
  const { teamOf }=await import('../_internal/ui/core/finder.js');
  function make(name='甲',level=100,np=5,proof={},ce=null,grand=true) {
    const names=['辅助',name,'副手','后排一','后排二','后排三'];
    const members=names.map((name,i)=>({name,own:i!==1,
      settings:{level:i===1?level:90,np:i===1?np:1,skills:[10,10,10],grand:i===1 && grand}}));
    // The quest's Grand preset stays fixed, even for an ordinary support.
    const team=teamOf({members,ces:members.map((_,i)=>i===1 && ce ? {ce}:null),
      plan:{waves:[{turns:[{do:[{skill:[2,1]}],chain:[2]}]}]}},{grand:true});
    if (team.support.grand) delete team.support.grand.bondType;
    Object.assign(team.support,{checkLevel:true,checkNp:true,checkSkills:true});
    team.supportProof={verified:true,version:1,turns:1,classScore:0,grandScore:0,attackBonus:0,...proof};
    return {support:name,autoEligible:true,damagePass:true,reliable1T:true,turns:1,team};
  }
  const a=make(), b=make('甲',120,4), c=make('乙'), easy=make('甲',100,4);
  // Keep the exact two proofs, never manufacture Lv100 NP4.
  const before=structuredClone([a,b,c]);
  const chosen=rotationPlans([a,b,c]);
  assert.deepEqual(chosen,[a,c,b]);
  assert.equal(chosen[0],a);
  assert.equal(chosen[2],b);
  assert.deepEqual([a,b,c],before);
  assert.deepEqual(rotationPlans([a,b,easy,c,make()]),[easy,c]);
  assert.deepEqual(rotationPlans([easy,a,b]),[easy]);
  assert.deepEqual(rotationPlans([a,b,c,...['丙','丁','戊','己'].map(n=>make(n))]).map(p=>p.support),
    ['甲','乙','丙','丁','戊']);

  // Select only offers displayed in the current tier and accepted for auto-play.
  assert.deepEqual(rotationPlans([a,b],true),[]);
  assert.deepEqual(rotationPlans([a]),[a]);
  const unsafe=[{failed:true},{conditional:true},{formNotes:['待复核']},{autoEligible:false},
    {damagePass:false},{support:''},{team:{...b.team,eraReviewRequired:true}},
    {team:{...b.team,eraSimulationFailed:true}},{team:{...b.team,supportPlace:3}}];
  const sealed=make('丙');
  sealed.team.quest={name:'马亚尔·永恒'};
  sealed.team.plan.waves[0].turns[0].do=[{skill:[1,1]}];
  assert.deepEqual(rotationPlans([a,sealed,...unsafe.map(p=>({...b,...p}))]),[a]);
  const lost=make('乙');
  delete lost.team.supportProof;
  assert.deepEqual(rotationPlans([lost,make('乙',100,5,{verified:false}),a]),[a]);
  const jp=structuredClone([a,b]);
  for (const p of jp) { p.team.server='JP'; delete p.team.supportProof; }
  assert.deepEqual(rotationPlans(jp),[jp[0]]);

  const duplicate=make(), different=make('甲',120,4);
  const changedForm=make('甲',100,1);
  changedForm.team.sim.units[0].limit=3;
  duplicate.team.servants[0]='替补';
  different.team.plan.waves[0].turns[0].do=[{skill:[2,2]}];
  const slow=make('甲',100,1);
  slow.reliable1T=false;
  slow.turns=slow.team.supportProof.turns=2;
  slow.team.plan.waves[0].turns.push({chain:[2]});
  assert.deepEqual(rotationPlans([slow,a,duplicate,different,changedForm,b]),[a,b]);
  // A second valid 1T threshold must not lose the last slot to a new 2T core.
  const fallback=['丙','丁','戊','己'].map(name=>{
    const plan=make(name,100,2);
    plan.reliable1T=false;
    plan.turns=plan.team.supportProof.turns=2;
    plan.team.plan.waves[0].turns.push({chain:[2]});
    return plan;
  });
  assert.deepEqual(rotationPlans([...fallback,a,b,c]),[a,c,b,...fallback.slice(0,2)]);
  assert.deepEqual(rotationPlans([fallback[0],a,b]),[a,b,fallback[0]]);
  assert.deepEqual(rotationPlans(fallback),fallback);
  const uncertain=make('甲',100,1);
  uncertain.reliable1T=false;
  assert.deepEqual(rotationPlans([uncertain,a,b]),[a,b]);
  const cls=make('甲',100,4,{classScore:62}), crown=make('甲',100,4,{grandScore:16});
  const atk=make('甲',100,4,{attackBonus:75});
  assert.deepEqual(rotationPlans([cls,crown,atk,make('甲',100,4,{attackBonus:90})]),[cls,crown,atk]);
  assert.deepEqual(rotationPlans([cls,crown,atk,easy]),[easy]);
  const mlb=make('甲',100,4,{grandMlb:true},'礼装一'), plain=make('甲',100,4,{},'礼装一');
  const other=make('甲',100,4,{},'礼装二'), normal=make('甲',100,4,{},null,false);
  assert.deepEqual(rotationPlans([mlb,plain,other,normal]),[plain,other,normal]);
  assert.deepEqual(rotationPlans([easy,mlb,plain,normal]),[easy,normal]);
  const lowerSkill=make('甲',120,5);
  lowerSkill.team.sim.units[1].skills[0]=9;
  assert.deepEqual(rotationPlans([a,lowerSkill]),[a,lowerSkill]);
  console.log('OK smart rotation: audited threshold alternatives, coverage, distinct cores, command identity and safety.');
}

main().catch(e=>{console.error(e);process.exitCode=1;});
