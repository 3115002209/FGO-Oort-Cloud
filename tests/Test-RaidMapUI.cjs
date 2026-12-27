// Headless Preview.py only. No device sources, user profiles or live screenshots.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const {createInterface} = require('node:readline');
const {chromium} = require('playwright');
const root=path.resolve(__dirname,'..');
const child=spawn(path.join(root,'runtime','python.exe'),
  ['-I','-S','-B','-X','utf8',path.join(__dirname,'Preview.py')],{cwd:root,windowsHide:true});
child.stderr.pipe(process.stderr);

const raid={state:'ok',action:'raid',tier:5,cleared:[...'狂术弓剑枪'],decisions:[],
  ranked:[{quest:4000848,cls:'伪',remaining:3000000},{quest:4000824,cls:'杀',remaining:123456},
          {quest:4000812,cls:'骑',remaining:1000000}]};
const tier5={cut:5,cleared:[4000751,4000753,4000755,4000756,4000757]};
const device={id:'preview',name:'演习',kind:'demo',status:'connected'};

async function test(browser, url) {
  const page=await browser.newPage({viewport:{width:1120,height:790},locale:'zh-CN',serviceWorkers:'block'});
  const errors=[],reads=[],wars=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(8500);
  let user, profile=tier5, reply=raid, corrupt=false, wait=null;
  await page.route('**/*',async route=>{
    const req=route.request(), uri=new URL(req.url());
    if(uri.origin!==new URL(url).origin)return route.abort();
    if(!uri.pathname.startsWith('/api/'))return route.continue();
    const name=uri.pathname.slice(5);
    const send=json=>route.fulfill({json}).catch(()=>{});
    if(name==='state'){
      const state=await (await route.fetch()).json();
      assert.deepEqual(state.devices,[]);
      user=state.accounts.activeId;
      return send(state);
    }
    if(name==='userdata.get')return send({accountId:user,dump:{server:'CH'},servants:[],ces:[],pillarProgress:profile});
    if(name==='era.status')return send({...await (await route.fetch()).json(),careAccount:user});
    if(name==='era.raid.map'){
      reads.push(req.postDataJSON());
      const data=reply;
      if(wait?.name===name)await wait.promise;
      return send(data);
    }
    if(name==='quests.war'){
      wars.push(req.postDataJSON());
      const war=await (await route.fetch()).json();
      if(corrupt)war.quests.find(q=>q.id===4000824).ap=26;
      if(wait?.name===name)await wait.promise;
      return send(war);
    }
    if(['resources.table','settings.update','teams.read','teams.cost','teams.bond'].includes(name))
      return route.continue();
    errors.push('unexpected '+name);
    return route.abort();
  });
  const stage=page.locator('.sm-raid-map');
  const button=stage.getByRole('button',{name:'读取柱战地图',exact:true});
  const apply=stage.getByRole('button',{name:/选用.+柱追忆战 α/});
  const picked=page.locator('.sm-quest');
  const tier=page.getByLabel('决断档位');
  const mutate=async (d,account)=>{
    if(account?.id)user=account.id;
    await page.evaluate(async ([item,account])=>{
      const {store}=await import('/ui/core/app.js');
      const s=store.state.peek();
      if(account){
        const next={...s.accounts.accounts[0],...account};
        store.state.value={...s,accounts:{...s.accounts,activeId:next.id,accounts:[next]},devices:[item]};
      } else store.state.value={...s,devices:[item]};
    },[d,account]);
  };
  const scan=async data=>{
    reply=data;
    await button.click();
    await button.waitFor();
  };
  const reload=page.getByRole('button',{name:'重读资料',exact:true});
  const hidden=async()=>{await apply.waitFor({state:'hidden'});assert.equal(await stage.getByRole('status').count(),0);};

  await page.goto(url,{waitUntil:'domcontentloaded'});
  await page.locator('.en-rail').waitFor();
  await page.evaluate(()=>location.hash='#/smart');
  await stage.waitFor();
  assert(await button.isDisabled());
  for(const block of [{busy:true},{route:true},{status:'offline'},{task:{status:'running'}},{task:{status:'queued'}}]){
    await mutate({...device,...block});
    await page.waitForFunction(()=>document.querySelector('.sm-raid-map button')?.disabled);
  }
  assert.equal(reads.length,0);
  await mutate(device);
  await scan(raid);
  await apply.waitFor();
  assert.deepEqual(reads,[{id:'preview'}]);
  assert.deepEqual(wars,[{server:'CH',war:407}]);
  assert.match(await picked.innerText(),/选择关卡/);
  assert.equal(await page.locator('.sm-raid-level').count(),0);
  assert(await page.getByLabel('助战等级',{exact:true}).isVisible());
  assert(await page.evaluate(async()=>{
    const {isRaidAlpha}=await import('/ui/components/raid-map.js');
    const q={id:4000812,war:407,name:'阔边帽·默示录 追忆战α',ap:40};
    return isRaidAlpha(q) && [{id:4000811},{id:4000810},{id:4000752},{id:4000854},
      {war:408},{ap:26},{name:'追忆战β'},{id:'4000812'}].every(p=>!isRaidAlpha({...q,...p}));
  }));
  assert.match(await stage.innerText(),/5 档[\s\S]*杀柱\s*123,456[\s\S]*骑柱\s*1,000,000[\s\S]*伪柱\s*3,000,000/);
  for(const width of [950,375,1120]){
    await page.setViewportSize({width,height:790});
    assert(await stage.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'map overflow at '+width);
  }
  await apply.click();
  assert.match(await picked.innerText(),/旋涡·剃刀.*追忆战α/);
  assert.equal(await tier.inputValue(),'auto');

  profile={cut:4,cleared:[4000751,4000753,4000755,4000757]};
  await reload.click();
  await hidden();
  await scan(raid);
  await stage.getByText(/导入记录为 4 档/).waitFor();
  await apply.click();
  assert.equal(await tier.inputValue(),'5');
  assert.match(await page.locator('.sm-tier').innerText(),/仅试算 · 5 档/);
  await page.getByRole('button',{name:'恢复自动识别'}).click();
  assert.match(await page.locator('.sm-tier').innerText(),/已识别 · 4 档/);
  await scan({...raid,action:'decision',decisions:[{quest:4000754,cls:'杀'}],ranked:raid.ranked.filter(r=>r.cls!=='杀')});
  assert.match(await stage.innerText(),/待决断 · 杀柱/);
  assert.equal(await apply.count(),0);
  await scan({...raid,action:'tied',ranked:raid.ranked.map(r=>({...r,remaining:4000}))});
  assert.match(await stage.innerText(),/并列/);
  assert.equal(await apply.count(),0);
  await scan({...raid,action:'finished',cleared:[...'狂骑术杀弓剑枪伪'],tier:7,ranked:[]});
  assert.match(await stage.innerText(),/八柱均已击破/);
  assert.equal(await apply.count(),0);
  for(const state of ['busy','changed','server','uncertain','unstable','wrongScreen','unknown']){
    await scan({state});
    await stage.getByRole('alert').waitFor();
    await hidden();
  }
  for(const bad of [{tier:4},{ranked:raid.ranked.slice(1)},{ranked:raid.ranked.map(r=>({...r,quest:4000812}))}]){
    await scan({...raid,...bad});
    await hidden();
  }
  corrupt=true;
  await scan(raid);
  assert.match(await stage.innerText(),/请更新关卡数据/);
  assert.equal(await apply.count(),0);
  corrupt=false;
  const classes=[...'狂骑术杀弓剑枪伪'];
  for(const [i,cls] of classes.entries()){
    await scan({...raid,tier:7,cleared:classes.filter(c=>c!==cls),ranked:[{cls,quest:4000806+6*i,remaining:1}]});
    assert.equal(await apply.innerText(),'选用'+cls+'柱追忆战 α · 120★★★');
    await apply.click();
    assert.equal(await tier.inputValue(),'7');
    assert.equal(await page.locator('.sm-raid-level').innerText(),'关卡推荐等级 120★★★ · 40 AP');
  }

  for(const [name,change] of [['era.raid.map',()=>mutate({...device,id:'other'})],
      ['quests.war',()=>mutate({...device,task:{status:'running'}})],
      ['quests.war',()=>reload.click()],
      ['era.raid.map',()=>mutate(device,{id:'other-account'})]]){
    let release;
    wait={name,promise:new Promise(r=>{release=r;})};
    reply=raid;
    const started=page.waitForRequest(r=>r.url().endsWith('/api/'+name));
    await button.click();
    await started;
    assert(await stage.getByText('正在读取…').isDisabled());
    await change();
    release();
    wait=null;
    await button.waitFor();
    await hidden();
    await mutate(device);
  }
  await mutate(device,{server:'JP'});
  await stage.waitFor({state:'hidden'});
  assert.deepEqual(errors,[]);
  console.log('OK: isolated raid map, real CH 407 quest, ranking, preview tiers, blocked inputs, stale replies, no device actions.');
}

async function main(){
  let url;
  for await(const line of createInterface({input:child.stdout}))if(line.startsWith('http://')){url=line;break;}
  assert(url,'missing preview URL');
  const exe=process.env.CHROME_PATH||path.join(process.env.ProgramFiles||'C:/Program Files','Google','Chrome','Application','chrome.exe');
  const browser=await chromium.launch({headless:true,executablePath:fs.existsSync(exe)?exe:undefined,
    args:['--disable-default-apps','--disable-background-networking']});
  try{await test(browser,url);}finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>child.stdin.end('quit\n'));
