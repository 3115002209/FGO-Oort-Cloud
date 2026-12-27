// Headless, isolated Preview.py only. No task, device or user profile.
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {existsSync}=require('node:fs');
const path=require('node:path');
const readline=require('node:readline');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');

const benchRule=/固定 1T 或 2T 单波队伍。2T 每回合都须明确设置从者技能和宝具。第 5、6 号位全程不得参与战斗指令/;

async function checkBench(page){
  const skill={skill:[2,1],target:2};
  const first={do:[{skill:[1,3]},{master:3,swap:[3,1]}],np:[2]};
  const second={do:[skill],chain:['card',2],cards:'brave-chain'};
  const cases=[
    [[{chain:[2]}],true],[[first,second],true],[[first,second,second],false],
    [[first,second],false,{eraReviewRequired:true}],[[first,second],false,{eraSimulationFailed:true}],
    [[first,second],false,{run:{swapOn:true}}],[[first,second],false,{supportPlace:5}],
  ];
  for(const index of [0,1]){
    for(const bad of [{do:[],np:[2]}, {do:[{master:1}],np:[2]}, {do:[skill],chain:['card']},
      {do:[skill,{master:3,swap:[2,2]}],np:[2]}, {do:[skill,{master:3,swap:[2,3]}],np:[2]},
      {do:[skill,{spell:'np',target:1}],np:[2]}, {...second,branches:[]}, {...second,exits:[1]},
      {do:[{...skill,if:{}}],np:[2]}, {do:[{...skill,transform:true}],np:[2]}]){
      const turns=[first,second];turns[index]=bad;cases.push([turns,false]);
    }
  }
  const checks=await page.evaluate(async ({first,second,cases})=>{
    const {canManageBench,viewOf,rotationIssue}=await import('/ui/components/sortie/view.js');
    const {teamState}=await import('/ui/core/teamfile.js');
    const {store}=await import('/ui/core/app.js');
    const state=store.state.peek(), opened=teamState.peek(), summary=state.teams[0];
    const raw={...opened.data,quest:{id:101,war:1,name:'演示关卡'},plan:{waves:[{turns:[first,second]}]}};
    const team=viewOf(summary,raw);
    const other={...team,file:'other.json',stamp:2};
    const list=[team,other].map(t=>({team:t.file,stamp:t.stamp}));
    const catalog=Object.fromEntries([team,other].map(t=>[t.file,{stamp:t.stamp}]));
    const rotation=rotationIssue(list,new Map([team,other].map(t=>[t.file,t])),{apples:[]},catalog);
    const single=cases.map(([turns,,extra])=>canManageBench(viewOf(summary,{...raw,...extra,plan:{waves:[{turns}]}})));
    const multi=canManageBench(viewOf(summary,{...raw,plan:{waves:[{turns:[first]},{turns:[second]}]}}));
    // Exercise the real saved single-team confirmation with a fake device. Never accept or launch.
    teamState.value={...opened,data:raw};
    store.state.value={...state,settings:{...state.settings,confirmStart:true},
      devices:[{id:'trial',kind:'demo',name:'Preview',status:'connected'}]};
    return {single,multi,rotation};
  },{first,second,cases});
  assert.deepEqual(checks.single,cases.map(([,expected])=>expected));
  assert.equal(checks.multi,false);
  assert.equal(checks.rotation,'');
  const dialog=page.locator('dialog[open]');
  await page.locator('.hm-go').click();
  await dialog.locator('.hm-allow-edit').waitFor();
  assert.match(await dialog.locator('.hm-allow-edit').innerText(),benchRule);
  assert.equal(await dialog.locator('.hm-allow-edit input').isChecked(),false);
  await dialog.locator('.modal-x').click();
  await page.evaluate(async()=>{
    const {store}=await import('/ui/core/app.js');
    store.state.value={...store.state.peek(),devices:[]};
  });
}

async function checkGrailSettings(page,api,go,account,layout){
  const settings=page.locator('.en-grail-settings'),returns=page.locator('.en-low-return');
  const select=name=>settings.getByRole('combobox',{name,exact:true});
  const top=select('五宝上限'),other=select('未满五宝上限'),priority=select('转临优先顺序');
  const save=settings.getByRole('button',{name:'保存圣杯规则'});
  const feed=page.getByRole('switch',{name:'满仓自动喂种火'});
  const toggle=returns.getByRole('switch'),confirm=returns.getByRole('button',{name:'确认开启自动变还'});
  const clickSave=async(button,change)=>{
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/era.care');
    const rev=(await api('era.status')).careRevision;
    await button.click();
    const res=await response;
    assert.equal(res.status(),200);
    assert.deepEqual(res.request().postDataJSON(),{...change,expectedAccount:account,expectedRevision:rev});
    await page.waitForFunction(()=>!document.querySelector('.en-grail-fields select')?.disabled);
  };
  await top.waitFor();
  await layout(settings);await layout(returns);
  assert.equal(await top.inputValue(),'120');
  assert.equal(await other.inputValue(),'100');
  assert.equal(await priority.inputValue(),'np,level,bond');
  assert.equal(await top.locator('option').count(),16);
  assert.equal(await other.locator('option').count(),6);
  assert.equal(await priority.locator('option').count(),6);
  assert(await toggle.isDisabled());assert(!(await toggle.isChecked()));
  assert.match(await returns.innerText(),/仅在.*喂种火.*开启.*未锁定.*1～3 星.*无法撤销/s);
  await top.selectOption('90');
  assert.equal(await other.inputValue(),'90');
  assert.equal(await other.locator('option').count(),1);
  assert.match(await other.innerText(),/不投杯/);
  await settings.getByRole('button',{name:'放弃修改'}).click();
  assert.equal(await other.inputValue(),'100');
  assert(await save.isDisabled());
  await top.selectOption('112');await other.selectOption('96');
  await priority.selectOption('bond,np,level');
  const rule={np5Cap:112,otherCap:96,priority:['bond','np','level']};
  await clickSave(save,{grailRules:rule});
  assert.deepEqual((await api('era.status')).grailRules,{...rule,returnLowStars:false});
  const changeSwitch=async(button,change)=>{
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/era.care');
    await button.click();
    const res=await response;
    assert.equal(res.status(),200);
    assert.deepEqual(res.request().postDataJSON(),{...change,expectedAccount:account});
  };
  await changeSwitch(feed,{embers:true});
  await toggle.click();await confirm.waitFor();
  assert(!(await toggle.isChecked()));
  await returns.getByRole('button',{name:'取消'}).click();
  assert.equal((await api('era.status')).grailRules.returnLowStars,false);
  await toggle.click();
  await clickSave(confirm,{grailRules:{returnLowStars:true}});
  await page.reload({waitUntil:'domcontentloaded'});await top.waitFor();
  assert.equal(await top.inputValue(),'112');assert.equal(await other.inputValue(),'96');
  assert.equal(await priority.inputValue(),'bond,np,level');
  assert(await toggle.isChecked());
  assert.match(await page.locator('.en-rules').innerText(),/羁绊、宝具、等级.*五宝最高 112 级.*未满五宝最高 96 级/s);
  await go('flow');
  await page.getByRole('button',{name:'战后处理',exact:true}).click();
  await page.locator('[data-node="box"]').click();
  await page.locator('.wf-aside').getByText(/变还无法撤销/).waitFor();
  await go('care');
  await changeSwitch(feed,{embers:false});
  await returns.getByText(/当前暂停/).waitFor();
  assert(await toggle.isChecked());
  await clickSave(toggle,{grailRules:{returnLowStars:false}});
  assert.deepEqual((await api('era.status')).grailRules,{...rule,returnLowStars:false});
  assert(await toggle.isDisabled());
  // An unsaved choice must never migrate into the next account.
  await top.selectOption('94');
}

async function checkBondControls(page,api,go,account,layout){
  const lamp=page.locator('.en-lantern-settings'),slots=page.locator('.en-keep15');
  const byName=(el,name)=>el.getByRole('button',{name,exact:true});
  const mode=byName(lamp,'仅指定从者'), save=byName(lamp,'保存梦火规则');
  const field=name=>lamp.getByRole('combobox',{name,exact:true});
  const select=name=>lamp.getByRole('checkbox',{name:new RegExp('^选择 '+name+' ')});
  const slot=n=>byName(slots,n+' 号位');
  const commit=async(button,patch)=>{
    const before=await api('era.status');
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/era.care');
    await button.click();
    const r=await response;
    assert.equal(r.status(),200);
    assert.deepEqual(r.request().postDataJSON(),{expectedAccount:account,expectedRevision:before.careRevision,...patch});
    await page.waitForFunction(()=>!document.querySelector('.en-lantern-options select')?.disabled);
  };
  await lamp.waitFor();
  assert.equal(await byName(lamp,'所有五星').getAttribute('aria-pressed'),'true');
  assert.equal(await field('梦火默认目标').inputValue(),'15');
  assert.deepEqual(await field('梦火默认目标').locator('option').allTextContents(),['11 绊','12 绊','13 绊','14 绊','15 绊']);
  await mode.click();
  const query=lamp.getByRole('searchbox');
  await query.fill('剑');await select('阿尔托莉雅').waitFor();
  assert.equal(await lamp.getByRole('checkbox').count(),1);
  await field('梦火默认目标').selectOption('13');
  await select('阿尔托莉雅').check();
  assert.equal(await field('阿尔托莉雅 目标羁绊').inputValue(),'13');
  await field('阿尔托莉雅 目标羁绊').selectOption('14');
  await query.fill('');
  await field('梦火从者星级').selectOption('3');
  await select('罗宾汉').check();
  await field('罗宾汉 目标羁绊').selectOption('11');
  await field('梦火从者星级').selectOption('0');
  await select('安哥拉曼纽').waitFor();
  assert.equal(await lamp.getByRole('checkbox').count(),1);
  await field('梦火从者星级').selectOption('-1');
  await byName(lamp,'已选 2').click();
  assert.equal(await lamp.getByRole('checkbox').count(),2);
  await layout(lamp);
  for(const n of [5,1,4,5,6])await slot(n).click();
  await layout(slots);
  assert.deepEqual((await api('era.status')).at15Exempt,[]);
  const rules={mode:'selected',target:13,targets:{100100:14,200300:11}};
  await commit(save,{lanternRules:rules});
  await commit(byName(slots,'保存保留位置'),{at15Exempt:[1,4,6]});
  await page.reload({waitUntil:'domcontentloaded'});
  await select('罗宾汉').waitFor();
  const saved=await api('era.status');
  assert.deepEqual(saved.lanternRules,rules);
  assert.deepEqual(saved.at15Exempt,[1,4,6]);
  for(let i=1;i<=6;i++)
    assert.equal(await slot(i).getAttribute('aria-pressed'),String([1,4,6].includes(i)));
  assert.equal(await field('罗宾汉 目标羁绊').inputValue(),'11');
  assert.equal(await field('阿尔托莉雅 目标羁绊').inputValue(),'14');
  assert(await save.isDisabled());
  await select('罗宾汉').uncheck();
  await byName(lamp,'放弃修改').click();
  assert(await select('罗宾汉').isChecked());
  await go('home');await page.locator('.en-post-note').getByText(/第 1、4、6 号位/).waitFor();
  await go('flow');
  const box=page.locator('.wf-page');
  await byName(box,'战后处理').click();
  const pick=(name,n)=>box.getByRole('combobox',{name,exact:true}).selectOption(String(n));
  await pick('战后情境','custom');
  const check=async(id,place,level,action)=>{
    await pick('模拟从者',id);await pick('模拟位置',place);await pick('模拟羁绊',level);
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/era.care.preview');
    await byName(box,'试跑战后').click();
    const r=await response;
    assert.equal(r.status(),200);
    const result=await r.json(), args=r.request().postDataJSON();
    assert.equal(args.expectedAccount,account);assert.equal(args.servantId,id);
    assert.equal(args.place,place);assert.equal(args.level,level);assert.equal(result.action,action);
    await box.locator('.wf-result').filter({hasText:result.reason}).waitFor();
  };
  await check(200300,5,9,'continue');
  await check(200300,5,10,'lantern');
  await check(200300,5,11,'replace');
  await check(200300,6,15,'allow');
  await check(100100,3,14,'pause');
  await check(100100,1,15,'allow');
  await check(100100,3,15,'suggest');
  await check(100200,2,10,'pause');
  await layout(box.locator('.wf-bond-trial'));
}

async function test(page,url){
  const errors=[], origin=new URL(url).origin;
  let mode='normal', saves=0, trials=0, token=null, release=null;
  const allowed=new Set(['state','era.status','era.care','era.care.preview','resources.table','teams.read','teams.cost',
    'teams.bond','settings.update','accounts.create','accounts.switch']);
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.context().route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin!==origin){errors.push('External request');return route.abort();}
    if(!u.pathname.startsWith('/api/'))return route.continue();
    const name=u.pathname.slice(5);
    if(name==='era.rotation.presets')return route.fulfill({json:{items:[],catalog:{},revision:'preview'}});
    if(name==='era.party.preview'){
      const args=route.request().postDataJSON();
      assert.equal(args.id,'trial');assert.equal(args.data.eraTrial,'formation');
      assert.match(args.requestId,/^[0-9a-f]{32}$/);assert(args.team);
      assert.notEqual(args.requestId,token);
      token=args.requestId;trials++;
      if(trials===2)await new Promise(resolve=>{release=resolve;});
      return route.fulfill({json:{state:trials===1?'ready':'cancelled',needsDecision:true}});
    }
    if(name==='era.party.cancel'){
      assert.deepEqual(route.request().postDataJSON(),{requestId:token,id:'trial'});
      release();return route.fulfill({json:{state:'cancelled'}});
    }
    if(name==='sim.team')return route.fulfill({json:{servants:{}}});
    if(name==='era.care.roster'){
      const real=await route.fetch();
      if(!real.ok()||!Array.isArray((await real.json()).rows))errors.push('Roster account mismatch');
      // Only the holdings are synthetic. The account settings, preview and
      // save endpoints run in the isolated application.
      return route.fulfill({json:{rows:[
        {id:100100,name:'阿尔托莉雅',rarity:5,className:'Saber',level:10,cap:10},
        {id:100200,name:'未选的从者',rarity:5,className:'Caster',level:null,cap:null},
        {id:200300,name:'罗宾汉',rarity:3,className:'Archer',level:9,cap:10},
        {id:1100100,name:'安哥拉曼纽',rarity:0,className:'Avenger',level:10,cap:10}
      ]}});
    }
    if(!allowed.has(name)){errors.push('Unexpected command '+name);return route.abort();}
    if(name==='state'){
      const state=await (await route.fetch()).json();
      if(state.devices.length||!state.accounts?.activeId){errors.push('Expected isolated preview');return route.abort();}
      return route.fulfill({json:state});
    }
    if(name==='era.care')++saves;
    if(name==='teams.cost'||name==='teams.bond')return route.fulfill({json:{places:[],total:0,unknown:[]}});
    if(name==='era.status'&&mode!=='normal'){
      const summary=await (await route.fetch()).json();
      if(mode==='mismatch'){
        summary.careAccount='wrong-owner';
        summary.message='other-account-message';
        summary.phase='stopped';
        summary.log=[{teamName:'other-account-history',status:'done'}];
      }else if(mode==='missing'){
        summary.careAccount=null;summary.careReady=false;
      }else summary.post.nine='invalid-private-value';
      return route.fulfill({json:summary});
    }
    return route.continue();
  });
  const api=(name,args={})=>page.evaluate(async ([n,a])=>(await import('/ui/core/api.js')).call(n,a),[name,args]);
  const go=async name=>page.evaluate(name=>{location.hash='#/'+name},name);
  const note=page.locator('.en-post-note'), card=page.locator('.en-bond-policy');
  const dock=page.locator('.hm-bond-val.en-hm');
  const visible=async(loc,text)=>loc.filter({hasText:text}).waitFor();
  const layout=async loc=>assert(await loc.evaluate(el=>[el,...el.querySelectorAll('span,b,p')]
    .every(n=>!n.clientWidth||n.scrollWidth<=n.clientWidth+2)),'Truncated rule text');
  const save=async (label,extra=false)=>{
    await go('flow');
    const button=name=>page.locator('.wf-page').getByRole('button',{name,exact:true});
    await button('战后处理').click();
    await button(label).click();
    if(extra){
      assert.match(await page.locator('.wf-aside').innerText(),benchRule);
      await page.locator('[data-node="cap"]').click();
      await button('核对后使用梦火').click();
      await page.locator('[data-node="at15"]').click();
      await visible(page.locator('.wf-aside'),'此规则用于刷本，智能组队不按羁绊筛选从者');
      await button('暂停并提示换人').click();
    }
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/era.care');
    await button('保存规则').click();
    assert.equal((await response).status(),200);
    await page.waitForFunction(()=>!document.querySelector('.wf-page')?.innerText.includes('未保存'));
  };
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await page.locator('.en-rail').waitFor();
    await go('home');
    await visible(note,/9 绊 · 自动更换后排/);
    const first=(await api('era.status')).careAccount;
    await save('暂停并提示换人');
    await go('home');await visible(note,/9 绊 · 暂停并提示换人/);
    await go('care');await visible(card,/暂停并提示换人/);
    await go('run');await visible(dock,'9 绊暂停并提示');
    assert.deepEqual(await page.evaluate(async()=>(await import('/ui/core/sortie.js')).sortieArgs()),
      {times:1,apples:[],teapot:false,stormpod:false,leftoverAp:false});
    await page.evaluate(async()=>{
      const {sortie}=await import('/ui/core/sortie.js');
      sortie.value={times:8,apples:['gold'],teapot:true,stormpod:true,leftoverAp:true};
    });
    await page.getByRole('button',{name:'单场不补给'}).click();
    assert.deepEqual(await page.evaluate(async()=>(await import('/ui/core/sortie.js')).sortieArgs()),
      {times:1,apples:[],teapot:false,stormpod:false,leftoverAp:false});
    const trial=page.getByRole('button',{name:'试编队',exact:true});
    await trial.waitFor();
    assert(await trial.isDisabled());
    await page.evaluate(async()=>{
      const {store}=await import('/ui/core/app.js');
      store.state.value={...store.state.peek(),devices:[{id:'trial',kind:'demo',name:'Preview',status:'connected'}]};
    });
    const openTrial=async()=>{
      await trial.click();
      await page.getByRole('button',{name:'核对并调整编队'}).click();
    };
    await openTrial();
    const trialModal=page.locator('dialog[open]');
    await visible(trialModal,'请在游戏里确认编成');
    await trialModal.locator('.modal-x').click();
    await openTrial();
    await page.getByRole('button',{name:'停止试编队'}).click();
    await visible(trialModal,'试编队已停止');
    await trialModal.locator('.modal-x').click();
    assert.equal(trials,2);
    await page.evaluate(async()=>{
      const {store}=await import('/ui/core/app.js');
      store.state.value={...store.state.peek(),devices:[]};
    });
    await save('自动更换后排',true);
    await page.setViewportSize({width:930,height:590});
    await go('home');await visible(note,'自动更换后排');
    assert.match(await note.innerText(),/本次出击.*允许自动编成.*第 5、6 号位.*未授权.*暂停/s);
    assert.match(await note.innerText(),benchRule);
    await layout(note);
    await go('care');await visible(card,'自动更换后排');
    assert.deepEqual(await card.locator('.en-statline b').allTextContents(),['自动更换后排','核对后使用梦火','暂停并提示换人']);
    assert.match(await card.innerText(),benchRule);await layout(card);
    assert.match(await card.innerText(),/羁绊最高.*刷本时在出击前和结算后核对自有从者.*智能组队不按羁绊筛选从者/s);
    await go('run');await visible(dock,'9 绊换人需授权');
    assert.match(await dock.getAttribute('title'),/单队可在出击确认时授权.*顺序队列到 9 绊暂停/);
    assert.match(await dock.getAttribute('title'),benchRule);
    await checkBench(page);
    await page.evaluate(async()=>{
      const {store}=await import('/ui/core/app.js');
      const q=await import('/ui/core/sortie.js');
      const t=store.state.peek().teams[0];
      q.addToQueue(t.file,t.name);q.setQueueRotation(true);
    });
    await visible(dock,'9 绊换人需授权');await layout(dock);
    const leftover=on=>page.evaluate(async value=>{
      const q=await import('/ui/core/sortie.js');
      q.editRotation('times',3);q.editRotation('leftoverAp',value);
    },on);
    await leftover(true);await visible(dock,'9 绊战后暂停');
    assert.match(await dock.getAttribute('title'),/清空剩余 AP/);
    await leftover(false);await visible(dock,'9 绊换人需授权');
    // Render the real confirmation with a local close handler. No start API is available.
    await page.evaluate(async()=>{
      const {h,render}=await import('preact');
      const {QueueConfirm}=await import('/ui/components/sortie/dialogs.js');
      const q=await import('/ui/core/sortie.js');
      const host=document.body.appendChild(document.createElement('div'));
      const close=()=>{render(null,host);host.remove();q.clearQueue()};
      render(h(QueueConfirm,{device:{name:'Preview'},list:q.queue.peek(),budget:q.rotationArgs()[0],
        scan:'hybrid',needsEdit:true,onDone:()=>{throw Error('unexpected launch')},onClose:close}),host);
    });
    const confirm=page.locator('dialog[open]'), auth=confirm.locator('.hm-allow-edit');
    await visible(auth,'未勾选时到 9 绊暂停');
    assert.match(await auth.innerText(),benchRule);
    assert(await confirm.locator('.btn.primary').isDisabled());
    await auth.locator('input').check();await visible(auth,'仅可换不参战的第 5、6 位');
    assert(await confirm.locator('.btn.primary').isEnabled());
    await auth.locator('input').uncheck();
    assert(await confirm.locator('.btn.primary').isDisabled());
    await confirm.locator('.modal-x').click();
    await go('care');
    await checkBondControls(page,api,go,first,layout);
    await go('home');await visible(note,'自动更换后排');
    const second=(await api('accounts.create',{name:'Test B',server:'CH'})).account.id;
    await api('accounts.switch',{id:second});
    await visible(note,'9 绊 · 自动更换后排');
    await go('care');await visible(card,'保留上场');
    assert.equal(await page.getByRole('button',{name:'所有五星'}).getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('.en-keep-slots [aria-pressed=true]').count(),0);
    const lanternSwitch=page.getByRole('switch',{name:'自动使用梦火'});
    assert(!await lanternSwitch.isChecked());
    await page.getByRole('button',{name:'仅指定从者'}).click();
    await page.getByText('梦火设置有修改',{exact:false}).waitFor();
    assert(await lanternSwitch.isDisabled());
    await page.locator('.en-lantern-settings').getByRole('button',{name:'放弃修改'}).click();
    await page.getByText('羁绊达到当前上限后',{exact:false}).waitFor();
    assert(await lanternSwitch.isEnabled());
    const nineToggle=page.getByRole('switch',{name:'低星 9 绊自动换人'});
    assert(await nineToggle.isChecked());
    await nineToggle.click();await visible(card,'达到 9 绊后暂停');
    await page.reload({waitUntil:'domcontentloaded'});await visible(card,'达到 9 绊后暂停');
    assert(!(await nineToggle.isChecked()));
    await go('home');await visible(note,'9 绊 · 暂停');
    await go('care');await visible(card,'达到 9 绊后暂停');
    await checkGrailSettings(page,api,go,second,layout);
    await api('accounts.switch',{id:first});
    await visible(card,'自动更换后排');
    assert.equal(await page.getByRole('combobox',{name:'五宝上限',exact:true}).inputValue(),'120');
    assert(!(await page.getByRole('switch',{name:'满仓低星自动变还'}).isChecked()));
    await go('home');await visible(note,'自动更换后排');
    for(mode of ['invalid','missing','mismatch']){
      const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/era.status');
      await page.reload({waitUntil:'domcontentloaded'});await response;
      await visible(note,mode==='mismatch'?'正在读取规则':'规则待核对');
      assert.doesNotMatch(await note.innerText(),/自动更换|提示换人|9 绊/);
      assert.doesNotMatch(await page.locator('body').innerText(),/other-account-|invalid-private-value|wrong-owner/);
    }
    assert.equal(saves,10);assert.deepEqual(errors,[]);
    console.log('OK: home, care, grail limits and order, low-star confirmation, sortie, workflow, account switches and invalid replies.');
  }catch(e){console.error(errors);throw e;}
}

async function main(){
  const server=spawn(path.join(root,'runtime','python.exe'),['-I','-B','-S','-X','utf8',path.join(__dirname,'Preview.py')],
    {cwd:root,windowsHide:true});
  server.stderr.pipe(process.stderr);
  const timeout=setTimeout(()=>server.kill(),30000);
  let browser;
  try{
    let url;
    for await(const line of readline.createInterface({input:server.stdout})){
      if(/^http:\/\/127\.0\.0\.1:\d+\//.test(line)){url=line;break;}
    }
    assert(url);clearTimeout(timeout);
    const exe=process.env.CHROME_PATH||path.join(process.env.ProgramFiles||'C:/Program Files','Google','Chrome','Application','chrome.exe');
    browser=await chromium.launch({headless:true,executablePath:existsSync(exe)?exe:undefined,
      args:['--disable-default-apps','--disable-background-networking']});
    const page=await browser.newPage({viewport:{width:1320,height:790},locale:'zh-CN',serviceWorkers:'block'});
    await test(page,url);
  }finally{
    clearTimeout(timeout);
    try{await browser?.close();}finally{if(server.stdin.writable)server.stdin.end('quit\n');}
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
