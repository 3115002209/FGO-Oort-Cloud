// Isolated Preview server and synthetic combat. No game or live profile.
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {existsSync}=require('node:fs');
const path=require('node:path');
const readline=require('node:readline');
const {chromium}=require('playwright');
const {fixture}=require('./Smart.cjs');
const root=path.resolve(__dirname,'..');

async function cases(){
  const {simulationAdvice,rememberBattleAdvice,battleAdvice}=await import('../_internal/ui/core/battle-advice.js');
  const clear={known:true,cleared:true,turns:[],left:[]};
  const fail={known:true,cleared:false,left:[{hp:8790},{hp:1500,reserve:true}],
    turns:[{chain:[{kind:'np',low:true,place:2}]}]};
  const notes=simulationAdvice({avg:{waves:[clear,fail]},high:{waves:[clear,fail]}});
  assert.match(notes.join(''),/第 2 波.*未清场.*10,290 HP.*2 号位.*NP 不足/);
  assert.deepEqual(simulationAdvice({avg:{waves:[clear]}}),[]);
  assert.match(simulationAdvice({avg:{waves:[clear]},low:{waves:[fail]}})[0],/最低伤害/);
  assert.match(simulationAdvice({avg:{waves:[fail,clear]}})[0],/第 1 波/);
  assert.match(simulationAdvice({avg:{waves:[{known:false}]}})[0],/缺少敌方数据/);
  assert.match(simulationAdvice({avg:{waves:[clear]}},{deals:60,all:0.8})[0],/60.*12/);
  const team={plan:{waves:[{turns:[{chain:[1,2]}]}]},quest:{id:1}};
  rememberBattleAdvice('t',team,'a',notes);
  assert.deepEqual(battleAdvice('t',{quest:team.quest,plan:team.plan},'a'),notes);
  assert.deepEqual(battleAdvice('t',team,'b'),[]);
  assert.deepEqual(battleAdvice('t2',team,'a'),[]);
  assert.deepEqual(battleAdvice('t',{...team,quest:{id:2}},'a'),[]);
  const changed=structuredClone(team);
  changed.plan.waves[0].turns[0].chain.reverse();
  assert.deepEqual(battleAdvice('t',changed,'a'),[]);
  battleAdvice('t',team,'a').pop();
  assert.deepEqual(battleAdvice('t',team,'a'),notes);
  rememberBattleAdvice('t',changed,'a',['new']);
  assert.deepEqual(battleAdvice('t',team,'a'),[]);
  rememberBattleAdvice('t',changed,'a',[]);
  assert.deepEqual(battleAdvice('t',changed,'a'),[]);
}

async function check(page,url){
  const origin=new URL(url).origin,errors=[],checks=[],launches=[];
  let release,warnings=[];
  const onResponse=method=>page.waitForResponse(r=>r.url().endsWith('/api/'+method));
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(7000);
  await page.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin!==origin)return route.abort();
    if(!u.pathname.startsWith('/api/'))return route.continue();
    const method=u.pathname.slice(5);
    if(method==='era.rotation.presets')return route.fulfill({json:{items:[],catalog:{},revision:'preview'}});
    if(method==='era.sortie.check'){
      checks.push(req.postDataJSON());
      return route.fulfill({json:{warnings}});
    }
    if(method==='era.sortie.try'||method==='task.start'){
      launches.push({method,body:req.postDataJSON()});
      return route.fulfill({json:{}});
    }
    if(method==='sim.team'){
      const {quest,servants}=req.postDataJSON();
      const {raw}=fixture(quest===124?1:5000000);
      if(quest===124)await new Promise(resolve=>{release=resolve;});
      if(!quest)delete raw.quest;
      else raw.quest.id=quest;
      const units=Object.values(raw.servants);
      raw.servants=Object.fromEntries(servants.map((name,i)=>[name,{...units[i],name}]));
      return route.fulfill({json:raw});
    }
    if(method==='state'){
      const state=await (await route.fetch()).json();
      assert.equal(state.devices.length,0);
      return route.fulfill({json:state});
    }
    if(['era.status','teams.read','teams.bond','teams.cost','settings.update','resources.table'].includes(method))
      return route.continue();
    errors.push('Unplanned API call '+method);
    return route.abort();
  });
  await page.goto(url);
  await page.locator('.en-rail').waitFor();
  await page.evaluate(()=>{location.hash='#/teams';});
  await page.locator('.tm-sim input').waitFor({state:'attached'});
  const edit=async id=>page.evaluate(async id=>{
    const {editTeam}=await import('/ui/core/teamfile.js');
    editTeam(t=>{
      t.quest={id,war:1,name:'演习'+id};
      t.plan.waves[0].turns[0].do=[{skill:[1,1]}];
    });
  },id);
  const read=()=>page.evaluate(async()=>{
    const {teamState}=await import('/ui/core/teamfile.js');
    const {store}=await import('/ui/core/app.js');
    const {battleAdvice}=await import('/ui/core/battle-advice.js');
    const {file,data}=teamState.peek();
    return battleAdvice(file,data,store.state.peek().accounts.activeId);
  });
  await edit(123);
  await page.locator('.tm-sim input').evaluate(e=>e.click());
  const banner=page.locator('.tm-advice');
  await banner.filter({hasText:'未清场'}).waitFor();
  assert.match((await read()).join(''),/未清场/);
  assert(await banner.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  // A pending quest must not inherit HP from a previous one.
  const second=page.waitForRequest(req=>req.url().endsWith('/api/sim.team')&&req.postDataJSON().quest===124);
  await edit(124);await second;
  await banner.waitFor({state:'hidden'});
  assert.deepEqual(await read(),[]);
  const next=page.waitForResponse(r=>r.url().endsWith('/api/sim.team')&&r.request().postDataJSON().quest===124);
  release();await next;
  await page.waitForTimeout(650);
  assert.deepEqual(await read(),[]);
  await edit(123);
  await banner.filter({hasText:'未清场'}).waitFor();
  await banner.getByRole('button').click();
  await page.waitForFunction(()=>location.hash==='#/run');
  await page.locator('.hm-go').waitFor();
  assert.match((await read()).join(''),/未清场/);
  await page.evaluate(()=>{location.hash='#/flow';});
  await page.locator('.wf-save .wf-warn').filter({hasText:'敌方剩余'}).waitFor();
  await page.locator('.wf-save .wf-primary').click();
  await page.locator('.hm-go').waitFor();
  // The server has no devices. Only a browser fixture can reach confirmation.
  await page.evaluate(async()=>{
    const {store}=await import('/ui/core/app.js');
    const state=store.state.peek();
    store.state.value={...state,settings:{...state.settings,confirmStart:false},
      devices:[{id:'mock',kind:'demo',name:'Preview',status:'connected'}]};
  });
  await page.locator('.hm-go').click();
  const confirm=page.locator('dialog[open]').filter({hasText:'未清场'});
  await confirm.waitFor();
  assert(await confirm.locator('.btn.primary').isEnabled());
  await confirm.locator('.modal-x').click();
  assert.deepEqual(launches,[]);
  // Accepting a purely local warning still uses normal task.start.
  await page.locator('.hm-go').click();
  await Promise.all([onResponse('task.start'),confirm.getByRole('button',{name:'仍然出击'}).click()]);
  assert.deepEqual(launches,[{method:'task.start',body:checks.at(-1)}]);
  launches.length=0;

  // A new team revision has no client-side simulation warning. Only server
  // warnings can qualify for the one-off override below.
  await edit(125);
  assert.deepEqual(await read(),[]);
  const budget={times:3,apples:['silver','gold'],leftoverAp:true,teapot:true,stormpod:true};
  const {expectedAccount,file,data}=await page.evaluate(async budget=>{
    const {store}=await import('/ui/core/app.js');
    const {sortie}=await import('/ui/core/sortie.js');
    const {teamState}=await import('/ui/core/teamfile.js');
    const state=store.state.peek();
    store.state.value={...state,settings:{...state.settings,startHere:true}};
    sortie.value=budget;
    const {file,data}=teamState.peek();
    return {expectedAccount:state.accounts.activeId,file,data};
  },budget);
  const request={id:'mock',team:file,data,...budget,shutdown:false,here:true};
  warnings=['演练条件不足','本次可能无法清场'];
  const warning=page.locator('dialog[open]').filter({hasText:warnings[0]});
  const proceed=warning.getByRole('button',{name:'仍然出击'});
  const openWarning=async()=>{
    await page.locator('.hm-go').click();
    await warning.getByText(warnings[1],{exact:false}).waitFor();
    assert.deepEqual(checks.at(-1),request);
    assert(await proceed.isEnabled());
  };
  await openWarning();
  await warning.locator('.modal-foot .btn:not(.primary)').click();
  await warning.waitFor({state:'hidden'});
  assert.deepEqual(launches,[]);

  await openWarning();
  const changeTimes=n=>page.evaluate(async n=>{
    const {setSortieTimes}=await import('/ui/core/sortie.js');
    setSortieTimes(n);
  },n);
  await changeTimes(4);
  await proceed.click();
  await page.getByText('出击设置或页面已变化，请重新确认。').waitFor();
  assert.deepEqual(launches,[]);
  await changeTimes(3);
  await openWarning();
  await Promise.all([onResponse('era.sortie.try'),proceed.click()]);
  assert.deepEqual(launches,[{method:'era.sortie.try',body:{request,warnings,expectedAccount}}]);

  warnings=[];
  await page.evaluate(async()=>{
    const {store}=await import('/ui/core/app.js');
    const state=store.state.peek();
    store.state.value={...state,settings:{...state.settings,confirmStart:true}};
  });
  await page.locator('.hm-go').click();
  const ordinary=page.locator('dialog[open] .modal-foot .btn.primary');
  await ordinary.waitFor();
  assert.equal(launches.length,1);
  await Promise.all([onResponse('task.start'),ordinary.click()]);
  assert.deepEqual(checks.at(-1),request);
  assert.equal(checks.length,6);
  assert.equal(launches.length,2);
  assert.deepEqual(launches[1],{method:'task.start',body:request});
  assert.deepEqual(errors,[]);
}

async function main(){
  await cases();
  const server=spawn(path.join(root,'runtime','python.exe'),['-I','-B','-S','-X','utf8',path.join(__dirname,'Preview.py')],
    {cwd:root,windowsHide:true});
  server.stderr.pipe(process.stderr);
  const timer=setTimeout(()=>server.kill(),30000);
  let browser;
  try{
    let url;
    for await(const line of readline.createInterface({input:server.stdout})){
      if(/^http:\/\/127\.0\.0\.1:\d+\//.test(line)){url=line;break;}
    }
    assert(url);clearTimeout(timer);
    const chrome=process.env.CHROME_PATH||path.join(process.env.ProgramFiles||'C:/Program Files','Google','Chrome','Application','chrome.exe');
    browser=await chromium.launch({headless:true,executablePath:existsSync(chrome)?chrome:undefined,
      args:['--disable-default-apps','--disable-background-networking']});
    const page=await browser.newPage({viewport:{width:930,height:590},locale:'zh-CN',serviceWorkers:'block'});
    await check(page,url);
    console.log('OK: simulation advice, account/file/content isolation, stale responses, warning cancellation, budget drift, one-off override and normal task.start.');
  }finally{
    clearTimeout(timer);
    try{await browser?.close();}finally{if(server.stdin.writable)server.stdin.end('quit\n');}
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
