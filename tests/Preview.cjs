const fs = require('fs'), path = require('path'), cp = require('child_process'), rl = require('readline');
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'docs');
const checkOnly = process.argv.includes('--check-only');
if (!checkOnly) fs.mkdirSync(out, {recursive: true});
const steps = ['home','care','shop','run','flow','smart','teams','finder','bond','profile','records','devices','library','agent','settings','update','light','narrow','smallrun'];
const wanted = process.argv.slice(2).filter(s => s !== '--check-only');
const chosen = wanted.length ? wanted : steps;
if (chosen.some(s => !steps.includes(s))) throw Error('Unknown preview page');
const expectedLinks = [
  'https://github.com/witchAlice930/WitchGO-releases',
  'https://github.com/witchAlice930/bbchannelWitch-releases',
  'https://fgo.wiki/', 'https://atlasacademy.io/', 'https://chaldea.center/'
];
const child = cp.spawn(path.join(root,'runtime','python.exe'),
  ['-I','-B','-S','-X','utf8',path.join(__dirname,'Preview.py')],{cwd:root,windowsHide:true});
child.stderr.pipe(process.stderr);
const traffic = {preview:0,frames:0,automaticSnapshots:0,manualSnapshots:0};
const results = {pages: [], errors: [], traffic, ok: false};
const fakeId = 'demo:preview-test';
const mock = {active:false, permit:false, jpeg:null, calls:[], lookups:[], asked:[]};
const rotation = {allow:false, status:{active:false}, calls:[], teams:[], books:new Map(), saves:[]};
const shop = {calls:[], replies:[], requests:[], cancelled:[]};

// All screens and device input stay inside the browser fixture. Record and
// block unexpected requests even when a page would ignore a failed fetch.
async function intercept(route, local) {
  const request = route.request();
  const {origin,pathname} = new URL(request.url());
  if (origin !== local) return route.abort();
  const deny = name => {
    results.errors.push((results.current || 'startup') + ' unexpected ' + name);
    return route.abort();
  };
  if (pathname.startsWith('/frame/')) {traffic.frames++; return deny('/frame/');}
  if (!pathname.startsWith('/api/')) return route.continue();
  const name = pathname.slice(5);
  if (name === 'device.preview') {traffic.preview++; return deny(name);}
  const isFake = () => mock.active && request.method() === 'POST' && request.postDataJSON()?.id === fakeId;
  if (name.startsWith('era.shop.')) {
    if (!isFake()) return deny(name);
    const {requestId,...args}=request.postDataJSON();
    if (!/^[a-f0-9]{32}$/.test(requestId)) return deny(name);
    if (name === 'era.shop.cancel') {
      if (Object.keys(args).length !== 1 || !shop.requests.includes(requestId)) return deny(name);
      shop.cancelled.push(requestId);
      return route.fulfill({json:{state:'cancelled'}});
    }
    if (!shop.replies.length || !['era.shop.scan','era.shop.select','era.shop.next'].includes(name)
        || shop.requests.includes(requestId)) return deny(name);
    shop.requests.push(requestId);
    shop.calls.push({name,args});
    const {delay=0,...json}=shop.replies.shift();
    if (delay) await new Promise(resolve=>setTimeout(resolve,delay));
    return route.fulfill({json});
  }
  if (name === 'era.rotation.status') {
    if (!isFake()) return deny(name);
    return route.fulfill({json:rotation.status});
  }
  if (name === 'era.rotation.presets' || name === 'era.rotation.save') {
    const args = request.postDataJSON();
    if (!isFake() || !args.expectedAccount) return deny(name);
    const key=JSON.stringify([args.id,args.expectedAccount]);
    const book=rotation.books.get(key) ?? {revision:'',items:[]};
    if (name==='era.rotation.save') {
      assert.ok(rotation.allow);
      const {revision,id,expectedAccount,expectedScope,operation,...value}=args;
      assert.equal(expectedScope,'demo-scope');
      assert.equal(revision,book.revision);
      assert.equal('allowEdit' in value || 'shutdown' in value || 'refill' in value,false);
      book.items=book.items.filter(p=>p.name!==value.name);
      if (operation!=='remove') book.items.unshift(value);
      book.revision=String(rotation.saves.push(args));
      rotation.books.set(key,book);
    }
    const catalog=Object.fromEntries(rotation.teams.map((t,i)=>[t.file,
      {stamp:t.stamp,reason:t.reason ?? '',party:null,group:i,edit:false}]));
    return route.fulfill({json:{...book,scope:'demo-scope',catalog,knownBond:true}});
  }
  if (name === 'era.rotation.start' || (rotation.allow && ['task.start','task.startQueue','task.stop'].includes(name))) {
    if (!rotation.allow || !isFake()) return deny(name);
    rotation.calls.push({name,args:request.postDataJSON()});
    return route.fulfill({json:name === 'era.rotation.start' ? rotation.status : {}});
  }
  if (rotation.allow && ['teams.read','teams.cost','teams.bond'].includes(name)) {
    const team = rotation.teams.find(t => t.file === request.postDataJSON()?.file);
    if (!team) return deny(name);
    if (name === 'teams.read') return route.fulfill({json:{data:team,stamp:team.stamp}});
    return route.fulfill({json:{places:[],unknown:[],total:0}});
  }
  if (name === 'era.support120') {
    if (!isFake() || !mock.lookups.length) return deny(name);
    const { delay=0, ...reply } = mock.lookups.shift();
    mock.asked.push(request.postDataJSON());
    if (delay) await new Promise(resolve=>setTimeout(resolve,delay));
    return route.fulfill({json:reply});
  }
  if (name === 'era.snapshot') {
    if (!mock.permit || !mock.jpeg || !isFake()) {traffic.automaticSnapshots++; return deny(name);}
    mock.permit = false;
    traffic.manualSnapshots++;
    mock.calls.push(name);
    return route.fulfill({json:{jpeg:mock.jpeg,screen:'unknown',fromTask:false}});
  }
  if (/^(devices?|task|route)\./.test(name)) {
    if (!['route.start','device.tap','route.cancel'].includes(name) || !isFake()) return deny(name);
    mock.calls.push(name);
    return route.fulfill({json:{}});
  }
  if (mock.active && name === 'quests.wars') return route.fulfill({json:{main:[]}});
  if (mock.active && name === 'routes.list') return route.fulfill({json:{routes:[]}});
  return route.continue();
}

async function noVideo(page, selector) {
  const panel = page.locator(selector);
  await panel.waitFor({timeout:3500});
  assert.doesNotMatch(await panel.innerText(), /实时画面|实时预览|查看画面/);
  assert.equal(await panel.locator('video, img.screen, img[src*="/frame/"], .dv-live, .hm-watch').count(),0);
}

async function logSwitch(page, running = false) {
  const tabs = page.locator('.hm-views');
  const log = tabs.getByRole('button',{name:'运行日志',exact:true});
  const lineup = tabs.getByRole('button',{name:'编队',exact:true});
  assert.equal(await tabs.locator('button').count(),2);
  await log.click({timeout:3000});
  await page.locator('.hm-log').waitFor({timeout:3000});
  assert.equal(await log.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('.hm-lineup .hm-row').count(),0);
  if (running) {
    assert.equal(await page.locator('.hm-log-head strong').innerText(),'合成任务');
    assert.equal(await page.locator('.hm-log-head .k-num').innerText(),'1 / 3');
    assert.deepEqual(await page.locator('.hm-entries time').allTextContents(),['10:00:02','10:00:01']);
  } else {
    assert.ok((await page.locator('.hm-log .hm-none').innerText()).trim());
  }
  await noVideo(page,'.hm-body');
  await lineup.click({timeout:3000});
  await page.locator('.hm-lineup .hm-row').waitFor({timeout:3000});
  assert.equal(await lineup.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('.hm-log').count(),0);
}

async function fakeDevice(page, status, running = false) {
  await page.evaluate(async ({id,status,running,rotating}) => {
    const {store} = await import('/ui/core/app.js');
    const state = store.state.value;
    const task = running ? {status:'running',team:state.teams[0].file,teamName:'合成任务',
      started:'2025-01-01T10:00:00',screen:rotating ? 'support.list' : 'battle',runs:1,times:3,
      log:[{time:'10:00:01',event:'screen',id:'home'},{time:'10:00:02',event:'screen',id:'battle'}]} : null;
    store.state.value = {...state,devices:[{id,kind:'demo',name:'演示设备',status,size:[1920,1080],task}]};
  },{id:fakeId,status,running,rotating:rotation.status.active});
}

async function profileChecks(page) {
  const pane = page.locator('.pf-body');
  const modes = pane.locator('.pf-copy-mode');
  const cards = pane.locator('.pf-svts .pf-card');
  const search = pane.locator('.pf-search');
  await cards.first().waitFor({timeout:3000});
  const all = await cards.count();
  const stamp = '2026-05-27T01:23:45';
  const pair = [{lv:90,np:5,storage:false,locked:true},{lv:10,np:1,storage:true,locked:false}];
  const groups = [
    {name:'合成从者甲',cls:'Saber',rarity:5,cards:pair},
    {name:'合成从者甲',cls:'archer',rarity:5,cards:pair},
    {name:'合成从者甲',cls:'archer',rarity:4,cards:pair},
    {name:'合成从者乙',cls:'alterEgo',rarity:4,cards:[...pair,{lv:1,np:null,storage:null,locked:null}]}
  ];
  const refresh = async copyGroups => {
    await page.route('**/api/userdata.get', async route => {
      const profile = await (await route.fetch()).json();
      profile.copyGroups = copyGroups;
      profile.dump.at = stamp;
      await route.fulfill({json:profile});
    },{times:1});
    await page.locator('.pf-bar > button').last().click({timeout:3000});
  };
  await refresh(groups);
  const duplicates = modes.getByRole('button',{name:'重复从者（4 组）',exact:true});
  await duplicates.waitFor({timeout:3000});
  await search.fill('no match');
  await duplicates.click();
  const tables = pane.locator('.pf-copy-group');
  assert.equal(await tables.count(),4);
  assert.equal(await tables.locator('tbody tr').count(),9);
  assert.match(await pane.locator('.pf-copy-time').innerText(),/导入快照.*2026-05-27 01:23:45.*非实时/);
  assert.match(await tables.first().innerText(),/★5 · 剑阶/);
  assert.match(await tables.nth(1).innerText(),/★5 · 弓阶/);
  assert.match(await tables.nth(2).innerText(),/★4 · 弓阶/);
  const texts = row => row.locator('td').allInnerTexts();
  assert.deepEqual(await texts(tables.first().locator('tbody tr').nth(0)),['90','5','持有栏','已锁定']);
  assert.deepEqual(await texts(tables.first().locator('tbody tr').nth(1)),['10','1','保管室','未锁定']);
  assert.deepEqual(await texts(tables.last().locator('tbody tr').last()),['1','—','未知','未知']);
  const size = page.viewportSize();
  await page.setViewportSize({width:930,height:590});
  for (const [lang,label] of [['en','Duplicate Servants (4)'],['zh-Hant','重複從者（4 組）'],['zh-Hans','重复从者（4 组）']]) {
    await page.evaluate(async lang => {
      const {store}=await import('/ui/core/app.js');
      const state=store.state.value;
      store.state.value={...state,settings:{...state.settings,language:lang}};
    },lang);
    await modes.getByRole('button',{name:label,exact:true}).waitFor({timeout:3000});
    assert.ok(await pane.evaluate(el => [...el.querySelectorAll('.pf-copies,.pf-copy-group')].every(node => node.scrollWidth <= node.clientWidth)));
  }
  await page.setViewportSize(size);
  await modes.getByRole('button',{name:'全部从者'}).click();
  assert.equal(await search.inputValue(),'no match');
  assert.equal(await cards.count(),0);
  await search.clear();
  assert.equal(await cards.count(),all);
  await duplicates.click();
  await refresh([]);
  await pane.getByText('这份快照中没有重复从者。').waitFor({timeout:3000});
  await refresh(undefined);
  await modes.waitFor({state:'detached',timeout:3000});
  assert.equal(await cards.count(),all);
  console.log('Profile OK: grouped copies, timestamp, storage, lock state, unknown fields, filters and legacy snapshots');
}

async function shopChecks(page) {
  results.current = 'synthetic shop';
  mock.active = true;
  const entry = page.locator('.en-link[href="#/shop"]');
  await page.setViewportSize({width:930,height:590});
  await entry.click({timeout:3000});
  const pane = page.locator('.sh-page');
  await noVideo(page,'.sh-page');
  const button = name => pane.locator('.sh-'+name);
  const press = name => button(name).click({timeout:3000});
  const stars = pane.locator('.sh-stars input');
  const checks = pane.locator('.sh-row input');
  const disabled = async name => assert.ok(await button(name).isDisabled(),name);
  const expectText = text => pane.getByRole('status').filter({hasText:text}).waitFor({timeout:3000});
  const waitCount = n => page.waitForFunction(n=>document.querySelectorAll('.sh-list input').length===n,n,{timeout:3200});
  const demo = {state:'ready', token:'page-one', skipped:3, bottom:false, items:[
    {key:'k1',name:'合成从者一',stars:1,cls:'saber',level:1,locked:false},
    {key:'k2',name:'合成从者二',stars:3,cls:'archer',level:25,locked:false}
  ]};
  const scan = async (data=demo) => {
    shop.replies.push(data);
    await press('scan');
    if (data.state === 'ready' && data.items.length) await waitCount(data.items.length);
  };
  await fakeDevice(page,'connecting');
  await disabled('scan');
  await fakeDevice(page,'connected',true);
  await expectText('正在执行');
  await disabled('scan');
  assert.ok(await stars.first().isDisabled());
  assert.equal(shop.calls.length,0);
  await fakeDevice(page,'connected');
  await page.evaluate(async () => {
    const {store}=await import('/ui/core/app.js');
    const s=store.state.value;
    window.shopSavedAccounts=s.accounts;
    store.state.value={...s,accounts:{activeId:'synthetic-jp',accounts:[{id:'synthetic-jp',server:'JP'}]}};
  });
  await expectText('仅支持国服');
  await disabled('scan');
  await page.evaluate(async () => {
    const {store}=await import('/ui/core/app.js');
    store.state.value={...store.state.value,accounts:window.shopSavedAccounts};
    delete window.shopSavedAccounts;
  });
  assert.deepEqual(await stars.evaluateAll(els=>els.map(e=>e.checked)),[true,true,true,false,false]);
  for (let n=0;n<3;n++) await stars.nth(n).uncheck();
  await disabled('scan');
  for (let n=0;n<3;n++) await stars.nth(n).check();
  await stars.last().check();
  await pane.locator('.sh-attention').waitFor({timeout:3000});
  await stars.last().uncheck();

  await scan();
  assert.deepEqual(shop.calls.at(-1),{name:'era.shop.scan',args:{id:fakeId,stars:[1,2,3]}});
  assert.ok((await pane.innerText()).includes('Lv.25'));
  assert.equal(await pane.locator('.sh-cls').last().textContent(),'弓阶');
  assert.equal(await pane.locator('input:checked').count(),3);
  await disabled('review');
  await press('all');
  await disabled('next');
  assert.equal(await pane.locator('.sh-row input:checked').count(),2);
  await press('all');
  await checks.last().check();
  await press('review');
  const dialog = page.locator('dialog[open] .kind-shop');
  await dialog.waitFor({timeout:3000});
  assert.match(await dialog.innerText(), /合成从者二/);
  assert.doesNotMatch(await dialog.innerText(), /合成从者一/);
  assert.match(await dialog.innerText(), /无法恢复/);
  await dialog.locator('.modal-x').click();
  assert.equal(shop.calls.length,1);
  await press('review');
  shop.replies.push({state:'review',count:1});
  await dialog.locator('.sh-submit').click();
  await expectText('已将 1 位');
  assert.deepEqual(shop.calls.at(-1),{name:'era.shop.select',args:{id:fakeId,token:demo.token,keys:['k2']}});
  await disabled('scan');
  await press('reset');
  await scan();
  shop.replies.push({...demo,token:'page-two',items:[],bottom:true});
  await press('next');
  await expectText('本页没有');
  assert.deepEqual(shop.calls.at(-1),{name:'era.shop.next',args:{id:fakeId,token:demo.token}});
  assert.equal(await button('next').count(),0);
  await scan();
  await stars.first().uncheck();
  await waitCount(0);
  await stars.first().check();
  await scan();
  await checks.first().check();
  await page.evaluate(() => {
    window.shopDateNow = Date.now;
    Date.now = () => window.shopDateNow() + 181000;
  });
  await press('review');
  await dialog.locator('.sh-submit').click();
  await expectText('预览已过期');
  await page.evaluate(() => { Date.now = window.shopDateNow; delete window.shopDateNow; });
  await scan({state:'error',detail:'不是从者变还页'});
  await expectText('不是从者变还页');
  shop.replies.push({...demo,skipped:20}); // 22 cards cannot fit in a seven-column preview.
  await press('scan');
  await expectText('无法核实');
  await waitCount(0);
  for (const items of [[{...demo.items[0],locked:true}],[{...demo.items[0],locked:undefined}],
                      [{...demo.items[0],stars:5}],[demo.items[0],demo.items[0]]]) {
    shop.replies.push({...demo,items});
    await press('scan');
    await expectText('无法核实');
    await waitCount(0);
  }
  await stars.last().check();
  await scan({...demo,items:[{...demo.items[0],stars:5}]});
  assert.deepEqual(shop.calls.at(-1).args.stars,[1,2,3,5]);
  assert.equal(await checks.first().isChecked(),false);
  await stars.last().uncheck();
  await waitCount(0);
  await scan({...demo,skipped:0,items:Array.from({length:21},(_,i)=>({...demo.items[0],key:'sample'+i}))});
  await press('all');
  await press('review');
  await dialog.waitFor({timeout:3000});
  assert.equal(await dialog.locator('.sh-row').count(),21);
  const bounds = await dialog.boundingBox();
  assert.ok(bounds.x>=0 && bounds.y>=0 && bounds.x+bounds.width<=930 && bounds.y+bounds.height<=590);
  await fakeDevice(page,'connected',true);
  await dialog.waitFor({state:'detached',timeout:3000});
  await waitCount(0);
  await disabled('scan');
  await fakeDevice(page,'connected');
  // Closing an in-flight request must also abort its device-side operation.
  await scan();
  await checks.first().check();
  await press('review');
  shop.replies.push({state:'review',count:1,delay:600});
  await Promise.all([page.waitForRequest(r=>r.url().endsWith('/api/era.shop.select')),
                     dialog.locator('.sh-submit').click()]);
  await press('stop');
  await expectText('已停止后续操作');
  assert.deepEqual(shop.cancelled,[shop.requests.at(-1)]);
  await page.waitForTimeout(650);
  assert.equal(await button('reset').count(),0);
  await waitCount(0);
  shop.replies.push({...demo,delay:300});
  await Promise.all([page.waitForRequest(r=>r.url().endsWith('/api/era.shop.scan')),press('scan')]);
  await page.evaluate(async()=>{
    const {store}=await import('/ui/core/app.js');
    const s=store.state.value;
    store.state.value={...s,devices:[{...s.devices[0],id:'other-fixture'}]};
  });
  await page.waitForTimeout(450);
  await waitCount(0);
  assert.equal(shop.cancelled.length,2);
  assert.equal(shop.cancelled.at(-1),shop.requests.at(-1));
  assert.equal(shop.calls.filter(c=>c.name==='era.shop.select').length,2);
  assert.equal(shop.replies.length,0);
  assert.ok(await pane.evaluate(el=>el.scrollWidth===el.clientWidth));
  await fakeDevice(page,'connected');
  shop.replies.push({...demo,delay:300});
  await Promise.all([page.waitForRequest(r=>r.url().endsWith('/api/era.shop.scan')),press('scan')]);
  await Promise.all([page.waitForRequest(r=>r.url().endsWith('/api/era.shop.cancel')),
                     page.evaluate(()=>{location.hash='#/records';})]);
  await page.waitForTimeout(400);
  assert.equal(shop.cancelled.length,3);
  assert.equal(shop.cancelled.at(-1),shop.requests.at(-1));
  await entry.click({timeout:3000});
  results.shop = {calls:shop.calls.length, irreversibleActions:0};
  console.log('Shop OK: 1–3 stars, sparse pages, manual review, stop, route and device cancellation');
  delete results.current;
}

async function supportChecks(page) {
  results.current = 'synthetic support';
  const card=page.locator('.dv-support');
  await card.waitFor({timeout:3000});
  assert.equal(mock.asked.length,0);
  const start=card.getByRole('button',{name:'开始查找',exact:true});
  const message=card.locator('[role=status]');
  const waitText = text=>message.filter({hasText:text}).waitFor({timeout:3500});
  mock.lookups.push({state:'more',cursor:'first',steps:1},
    {state:'found',cursor:'second',steps:2,matches:[
      {name:'合成剑士',y:230,level:120,np:5,grand:true,skills:[10,10,10]},
      {name:'',y:800,level:120,np:5,grand:false,skills:[9,10,10]}]});
  await start.click();
  await waitText('合成剑士');
  assert.equal(await card.locator('.dv-match').count(),2);
  assert.match(await message.innerText(),/冠位/);
  assert.match(await message.innerText(),/10 \/ 10 \/ 10/);
  assert.deepEqual(mock.asked,[{id:fakeId},{id:fakeId,cursor:'first'}]);
  mock.lookups.push({state:'end',steps:3});
  await card.getByRole('button',{name:'继续找',exact:true}).click();
  await waitText('末尾');
  assert.deepEqual(mock.asked.at(-1),{id:fakeId,cursor:'second'});
  mock.lookups.push({state:'more',cursor:null});
  await start.click();
  await waitText('无法确认');
  await page.evaluate(()=>{
    const original=window.fetch;
    window.supportAborts=0;
    window.fetch=(url,options)=>{
      if (String(url).endsWith('/api/era.support120')) {
        options.signal.addEventListener('abort',()=>window.supportAborts++,{once:true});
      }
      return original(url,options);
    };
    window.restoreSupportFetch=()=>{window.fetch=original;};
  });
  for (const action of ['stop','hide','switch','route']) {
    mock.lookups.push({state:'more',cursor:'cancelled',delay:350});
    const before=mock.asked.length;
    await Promise.all([page.waitForRequest(r=>r.url().endsWith('/api/era.support120')), start.click()]);
    if (action==='stop') await card.getByRole('button',{name:'停止',exact:true}).click();
    if (action==='hide') await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{value:true,configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
    });
    if (action==='switch') await fakeDevice(page,'connecting');
    if (action==='route') await page.evaluate(()=>location.hash='#/home');
    await page.waitForTimeout(480);
    assert.equal(mock.asked.length,before+1);
    if (action==='switch') await fakeDevice(page,'connected');
    if (action==='route') await page.evaluate(()=>location.hash='#/devices');
    await start.waitFor({timeout:3000});
  }
  assert.equal(await page.evaluate(()=>window.supportAborts),4);
  await page.evaluate(()=>window.restoreSupportFetch());
  // Simulate a response body still loading when the deadline or a user abort arrives.
  const failures=await page.evaluate(async()=>{
    const {call}=await import('/ui/core/api.js');
    const original=window.fetch;
    window.fetch=(url,options)=>url!=='/api/preview.abort-check' ? original(url,options) :
      Promise.resolve({ok:true,json:()=>new Promise((_,reject)=>{
        options.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true});
      })});
    const reason=err=>err.key || err.name;
    try {
      const timeout=await call('preview.abort-check',{},{timeout:35}).catch(reason);
      const cancel=new AbortController();
      const request=call('preview.abort-check',{},{timeout:2000,signal:cancel.signal}).catch(reason);
      setTimeout(()=>cancel.abort(),20);
      return [timeout,await request];
    } finally {window.fetch=original;}
  });
  assert.deepEqual(failures,['error.api.timeout','AbortError']);
  const before=mock.asked.length;
  for(let i=0;i<30;i++) mock.lookups.push({state:'more',cursor:'page'+i,steps:i,refreshes:Math.floor(i/5)});
  mock.lookups.push({state:'cooldown',cursor:'after-wait',waitMs:450,steps:30,refreshes:5},
    {state:'more',cursor:'updated',steps:30,refreshes:6},
    {state:'found',refreshes:6,steps:31,matches:[
      {name:'更新后找到',y:750,level:120,np:5,grand:false,skills:[10,10,10]}]});
  await start.click();
  await waitText('冷却中');
  await waitText('列表已更新 5 次');
  await page.waitForTimeout(100);
  assert.equal(mock.asked.length,before+31);
  await waitText('更新后找到');
  await waitText('列表已更新 6 次');
  assert.equal(mock.asked.length,before+33);
  assert.deepEqual(mock.asked.slice(-2),[{id:fakeId,cursor:'after-wait'},{id:fakeId,cursor:'updated'}]);
  mock.lookups.push({state:'cooldown',cursor:'cancel-wait',waitMs:550,refreshes:2});
  await start.click();
  await waitText('冷却中');
  await card.getByRole('button',{name:'停止',exact:true}).click();
  await start.waitFor({timeout:400});
  await waitText('已停止查找');
  await page.waitForTimeout(650);
  assert.equal(mock.asked.length,before+34);
  assert.equal(mock.lookups.length,0);
  console.log('Support OK: 33 serial requests, refresh count, cooldown continuation, request and timer cancellation');
}

async function entryReportChecks(page) {
  results.current = 'enhancement timeout report';
  const dialog = page.locator('dialog[open]');
  const fail = (key, desktop) => page.evaluate(async ({key,desktop}) => {
    const {store} = await import('/ui/core/app.js');
    const state = store.state.value;
    const device = state.devices[0];
    const task = {...device.task, status:'failed', ended:key,
      error:{key:'task.error.'+key,detail:'已补点 3 次，每次等待至少 10 秒。'}};
    if (desktop) {
      window.reports = [];
      window.pywebview = {api:{popup:async (title,text) => {window.reports.push(text);return true;}}};
    }
    const failed = {...state,settings:{...state.settings,endPopup:false,alert:false},
      devices:[{...device,task}]};
    store.state.value = failed;
    store.state.value = {...failed}; // A second snapshot must not repeat the report.
    if (desktop) delete window.pywebview;
    return window.reports;
  },{key,desktop});
  await fakeDevice(page,'connected',true);
  await fail('box.stuck',false);
  assert.equal(await dialog.count(),0);
  await fakeDevice(page,'connected',true);
  const reports = await fail('box.enhanceTimeout',true);
  assert.equal(reports.length,1);
  assert.match(reports[0],/自动清仓报告.*[\s\S]*已补点 3 次/);
  assert.equal(await dialog.count(),0);
  await fakeDevice(page,'connected',true);
  await fail('box.enhanceTimeout',false);
  await dialog.waitFor({timeout:3000});
  assert.match(await dialog.innerText(),/自动清仓报告/);
  assert.equal(await dialog.locator('.ask-text').count(),1);
  await dialog.locator('.modal-x').click({timeout:3000});
  await dialog.waitFor({state:'detached',timeout:3000});
  console.log('Enhancement report OK: one native request or one fallback, regular popups disabled');
}

async function rotationChecks(page) {
  results.current = 'synthetic support rotation';
  await page.setViewportSize({width:930,height:590});
  rotation.teams = await page.evaluate(async () => {
    const {store} = await import('/ui/core/app.js');
    const first = {...store.state.value.teams[0], quest:{war:10,id:101,name:'演示关卡',ap:40}};
    const second = {...first, file:'test-b.json',name:'演示备选队',party:2, supportPlace:3,
      plan:{waves:[{turns:[{do:[{skill:[1,1]}],np:[1]},{do:[{skill:[3,2]}],chain:[3]}]}]},
      support:{...first.support,servant:first.servants[2]}};
    return [first,second];
  });
  rotation.allow = true;
  await page.evaluate(async teams => {
    const {store} = await import('/ui/core/app.js');
    const {clearQueue, setSortieTimes} = await import('/ui/core/sortie.js');
    clearQueue();
    setSortieTimes(6);
    const state = store.state.value;
    store.state.value = {...state,teams,settings:{...state.settings,confirmStart:false,alert:false}};
  }, rotation.teams);
  const [a,b] = rotation.teams;
  const click = selector => page.locator(selector).click({timeout:3500});
  const action = async (selector, name) => {
    const sent = page.waitForResponse(r => new URL(r.url()).pathname === '/api/'+name, {timeout:4000});
    await click(selector);
    await sent;
    assert.equal(rotation.calls.at(-1).name,name);
    return rotation.calls.at(-1).args;
  };
  const go = page.locator('.hm-go');
  assert.equal((await action('.hm-go','task.start')).team,a.file);
  await click('.hm-enqueue');
  await click('.hm-queue-btn');
  assert.equal(await page.locator('.hm-mode-sequence').getAttribute('aria-pressed'),'true');
  await click('.hm-mode-rotate');
  assert.equal(await go.isDisabled(),true);
  assert.match(await page.locator('.hm-rotation-issue').innerText(),/两支/);
  await page.keyboard.press('Escape');
  await page.evaluate(async file => {
    const {chosenTeam} = await import('/ui/core/current.js');
    const {setSortieTimes} = await import('/ui/core/sortie.js');
    chosenTeam.value = file;
    setSortieTimes(2);
  },b.file);
  await click('.hm-enqueue');
  await click('.hm-queue-btn');
  assert.equal(await page.locator('.hm-mode-rotate').getAttribute('aria-pressed'),'true');
  const targets = await page.locator('.hm-queue-support').allTextContents();
  assert.ok(targets.length === 2 && targets.every((s,i) => s.includes(rotation.teams[i].support.servant)));
  const inBounds = selector => page.locator(selector).evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
  });
  assert.ok(await inBounds('.hm-queue-box .pop-panel'),'queue outside narrow viewport');
  assert.equal(await page.locator('.hm-times').inputValue(),'6');
  assert.match(await page.locator('.hm-need-line').innerText(),/240/);
  const changeSecond = fields => page.evaluate(async fields => {
    const {store} = await import('/ui/core/app.js');
    const state = store.state.value;
    store.state.value = {...state,teams:[state.teams[0],{...state.teams[1],...fields}]};
  },fields);
  await changeSecond({quest:{...b.quest,id:102}});
  assert.equal(await go.isDisabled(),true);
  await changeSecond({quest:b.quest,support:{...b.support,ceOnly:true}});
  assert.equal(await go.isDisabled(),true);
  await changeSecond({support:b.support,supportPlace:2});
  assert.equal(await go.isDisabled(),true);
  await changeSecond({supportPlace:3,party:'grand'});
  assert.equal(await go.isEnabled(),true);
  await click('.hm-mode-sequence');
  assert.equal(await go.isDisabled(),true); // Sequential mode still requires Edit party for shared slots.
  assert.equal(await page.locator('.hm-times').inputValue(),'2');
  await changeSecond({party:b.party});
  await page.keyboard.press('Escape');
  const sequence = await action('.hm-go','task.startQueue');
  assert.deepEqual(sequence.entries.map(e => e.times),[6,2]);
  await click('.hm-queue-btn');
  await click('.hm-mode-rotate');
  await page.evaluate(async () => {
    const {store} = await import('/ui/core/app.js');
    const state = store.state.value;
    store.state.value = {...state,settings:{...state.settings,confirmStart:true}};
    const {queue} = await import('/ui/core/sortie.js');
    queue.value = [{...queue.value[0],fruit:['quartz','gold','silver']},queue.value[1]];
  });
  await page.keyboard.press('Escape');
  await click('.hm-go');
  const dialog = page.locator('dialog[open]');
  assert.match(await dialog.innerText(),/自动编成/);
  assert.match(await dialog.locator('.hm-allow-edit').innerText(),/固定 1T 或 2T 单波队伍.*每回合.*从者技能和宝具/);
  assert.match(await dialog.innerText(),/金苹果 → 银苹果/);
  assert.ok((await dialog.innerText()).includes(b.support.servant));
  assert.match(await dialog.innerText(),/先查各队首屏，全部未命中再滚动补查/);
  rotation.status = {active:true,index:0,total:2,cycle:1,team:a.name,file:a.file,runs:0,times:6,scan:'hybrid',phase:'page',
    support:a.support.servant,searched:[],candidates:[a,b].map(t=>({file:t.file,team:t.name,support:t.support.servant,
      lastPage:{visible:2,partial:1,cycle:1,matched:false,strict:false}}))};
  assert.equal(await dialog.locator('.btn.primary').isDisabled(),true);
  await dialog.locator('.hm-allow-edit input').check();
  await dialog.locator('.hm-allow-edit input').uncheck();
  assert.equal(await dialog.locator('.btn.primary').isDisabled(),true);
  await dialog.locator('.hm-allow-edit input').check();
  const started = await action('dialog[open] .btn.primary','era.rotation.start');
  const expectedAccount=await page.evaluate(async()=>(await import('/ui/core/app.js')).store.state.peek().accounts.activeId);
  assert.deepEqual(started, {id:fakeId,shutdown:false,allowEdit:true,expectedAccount,expectedScope:'demo-scope',scan:'hybrid',
    expectedStamps:{[a.file]:a.stamp,[b.file]:b.stamp},entries:[a,b].map(t => ({
    team:t.file, times:6, apples:['gold','silver'], leftoverAp:false, teapot:false, stormpod:false, here:false
  }))});
  await fakeDevice(page,'connected',true);
  const live = page.locator('.hm-rotation-live');
  await live.filter({hasText:a.support.servant}).waitFor({timeout:3500});
  assert.ok((await live.innerText()).includes('下一位 '+b.support.servant));
  assert.match(await live.innerText(),/先查首屏/);
  await click('.hm-live-choices');
  assert.equal(await live.locator('.hm-live-pool > div').count(),2);
  assert.match(await live.locator('.hm-live-pool').innerText(),/完整可见 2 行 · 遮挡 1 行/);
  assert.ok(await inBounds('.hm-live-title .pop-panel'),'live candidates outside narrow viewport');
  // Preact attaches the Escape listener after the first paint.
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await page.keyboard.press('Escape');
  await live.locator('.hm-live-pool').waitFor({state:'detached',timeout:3000});
  assert.deepEqual(await page.evaluate(async () => {
    const {endedTasks, farmsOver} = await import('/ui/core/alert.js');
    const before = [{id:'demo', task:{status:'running'}}];
    const after = [{id:'demo', task:{status:'done',ended:'rotation.next'}}];
    return [endedTasks(before,after),farmsOver(before,after)];
  }), [[],[]]);
  rotation.status = {...rotation.status,index:1,team:b.name,file:b.file,cycle:2,runs:3,
    searched:[a.support.servant],support:b.support.servant};
  await live.filter({hasText:'未找到 '+a.support.servant}).waitFor({timeout:3500});
  assert.match(await live.innerText(),/首屏都未命中时滚动补查/);
  rotation.status={...rotation.status,phase:'sweep',
    replacements:[{file:b.file,cost:107,limit:113,changes:[{position:5,old:'演习甲',new:'演习乙',bond:8}]}],
    candidates:rotation.status.candidates.map((c,i)=>({...c,
    lastPage:{...c.lastPage,cycle:2,phase:'sweep',pages:i?5:33,coverage:i?'checking':'continuous',
      distinctRows:i?null:31,attempt:1,seconds:i?7:45.5,gaps:0},
    lastSweep:i?{cycle:1,pages:42,coverage:'uncertain',seconds:106}:null
  }))};
  await live.filter({hasText:'滚动补查 · '+b.support.servant}).waitFor({timeout:3500});
  assert.match(await live.innerText(),/本轮都未命中时刷新/);
  assert.match(await live.innerText(),/第 2 轮.*2\/2/);
  assert.ok((await live.innerText()).includes(b.name));
  assert.equal(await page.locator('.hm-progress b').innerText(),'3 / 6');
  await click('.hm-live-choices');
  const detail=await live.locator('.hm-live-pool').innerText();
  assert.match(detail,/本次替补.*COST 107\/113.*5 号位 · 演习甲 → 演习乙（8 绊）/s);
  assert.match(detail,/已核对到列表底部.*31 个列表位置.*45\.5 秒/s);
  assert.match(detail,/第 1 轮补查 42 屏.*覆盖不确定.*106 秒/s);
  assert.ok(await inBounds('.hm-live-title .pop-panel'),'coverage panel outside narrow viewport');
  const progress = live.locator('.hm-sweep-progress');
  const active = live.locator('.hm-live-pool > .active');
  assert.match(await progress.innerText(),/第 1 次.*逐屏补查中.*累计 5 屏.*7 秒/);
  const report = async (fields,expected) => {
    rotation.status.candidates[1].lastPage = {cycle:2,phase:'sweep',attempt:2,...fields};
    await progress.filter({hasText:expected}).waitFor({timeout:4000});
    assert.match(await active.innerText(),expected);
    assert.ok(await inBounds('.hm-sweep-progress'),'progress outside narrow viewport');
    assert.ok(await inBounds('.hm-stop'),'stop button outside narrow viewport');
  };
  // The page count stays at 39 on the way back. Old row counts must not be
  // mistaken for measurements from that movement, even on a sparse event.
  await report({coverage:'rewinding',pages:39,seconds:103.1,rewindMoves:0,visible:2,partial:1},
    /第 2 次.*正在回顶.*已滑动 0 次.*103\.1 秒/);
  assert.doesNotMatch(await active.innerText(),/完整可见|未命中|39 屏/);
  await report({coverage:'rewinding',pages:39,seconds:111.7,rewindMoves:7},
    /正在回顶.*已滑动 7 次.*111\.7 秒/);
  assert.doesNotMatch(await active.innerText(),/undefined|未命中|39 屏/);
  // A successful poll that returns identical readings is not new progress.
  await progress.filter({hasText:'超过 12 秒未收到新进度'}).waitFor({timeout:15000});
  await report({coverage:'checking',pages:40,seconds:119.4,rejected:2,rejectReason:'slow'},
    /减速重查中.*累计 40 屏.*119\.4 秒.*已丢弃 2 次.*匹配耗时过长/);
  assert.equal(await progress.locator('.is-warn').count(),0);
  await report({coverage:'checking',direction:'up',pages:41,seconds:120,rejected:3,rejectReason:'moved'},
    /向上补查中.*累计 41 屏.*候选位置变动/);
  await report({coverage:'checking',direction:'up',pages:42,seconds:121,rejected:4,rejectReason:'stale'},
    /向上补查中.*已丢弃 4 次.*画面已过期/);
  assert.ok(await inBounds('.hm-live-title .pop-panel'),'diagnostics outside narrow viewport');
  await report({coverage:'continuous',direction:'up',pages:54,seconds:141,rejected:4,rejectReason:'unknown-field'},
    /已核对到列表顶部.*累计 54 屏.*141 秒/);
  assert.doesNotMatch(await live.innerText(),/unknown-field/);
  rotation.status.cycle = 3;
  await progress.waitFor({state:'detached',timeout:4000});
  await page.keyboard.press('Escape');
  assert.ok(await inBounds('.hm-stop'),'stop button outside narrow viewport');
  assert.deepEqual(await action('.hm-stop','task.stop'),{id:fakeId});
  rotation.status = {active:false};
  await fakeDevice(page,'connected');
  const times = page.locator('.hm-times');
  await times.fill('0',{timeout:3000});
  await times.press('Tab');
  await click('.hm-queue-btn');
  const refills = () => page.evaluate(async () => (await import('/ui/core/sortie.js')).rotationArgs()[0].apples);
  assert.deepEqual(await refills(),[]);
  await click('.hm-rotation-refill input');
  assert.deepEqual(await refills(),['gold','silver']);
  await click('.hm-mode-sequence');
  await click('.hm-mode-rotate');
  assert.deepEqual(await refills(),[]);
  await click('.hm-queue .k-link');
  assert.equal(await page.locator('.hm-queue-btn').count(),0);
  const blocked = {...a,file:'blocked.json',name:'已满绊队',reason:'含自有 15 绊从者'};
  const offQuest = {...a,file:'different.json',name:'其他关卡',quest:{...a.quest,id:999}};
  rotation.teams.push(blocked,offQuest);
  await page.evaluate(async teams=>{
    const {store}=await import('/ui/core/app.js');
    const {setSortieTimes}=await import('/ui/core/sortie.js');
    store.state.value={...store.state.peek(),teams};
    setSortieTimes(7);
  },rotation.teams);
  await page.locator('.hm-match').filter({hasText:'2 队'}).waitFor({timeout:3500});
  // A new preset inherits page settings. Refills require a separate choice.
  assert.equal(await page.locator('.hm-apples button[aria-pressed="true"]').count(),0);
  await click('.hm-apples button[title="金苹果"]');
  assert.equal(await page.locator('.hm-apples button[title="金苹果"]').getAttribute('aria-pressed'),'true');
  await click('.hm-match');
  const box=page.locator('dialog[open] .kind-rotation');
  await box.waitFor({timeout:3500});
  assert.equal(await box.locator('.hm-choice').count(),3);
  assert.equal(await box.locator('.hm-choice.picked').count(),2);
  assert.ok(await box.locator('.hm-choice').filter({hasText:'15 绊'}).locator('input').isDisabled());
  assert.equal(await box.locator('.hm-scan-hybrid').getAttribute('aria-pressed'),'true');
  await click('.hm-scan-page');
  assert.equal(await box.locator('.hm-scan-page').getAttribute('aria-pressed'),'true');
  assert.match(await box.innerText(),/漏掉屏幕下方/);
  assert.ok(await inBounds('dialog[open] .kind-rotation'),'rotation dialog outside narrow viewport');
  assert.ok(await page.locator('.hm .k-bar').evaluate(el=>el.clientWidth+1>=el.scrollWidth),'toolbar overflows');
  await click('.hm-scan-full');
  await box.locator('.hm-choice.picked').first().getByLabel('下移').click();
  await box.locator('.hm-preset-name').fill('双助战');
  await click('.hm-save-preset');
  await box.locator('.hm-save-preset').filter({hasText:'更新此预设'}).waitFor({timeout:3000});
  assert.equal(rotation.saves.length,1);
  const saved = rotation.saves[0];
  assert.equal(saved.scan,'full');
  assert.equal(saved.budget.times,7);
  assert.deepEqual(saved.budget.apples,['gold']);
  assert.equal(saved.expectedAccount,expectedAccount);
  assert.equal(saved.teams[0],a.file);
  await click('.hm-apply');
  await page.locator('.hm-match').filter({hasText:'轮换 2 队'}).waitFor({timeout:3500});
  await click('.hm-go');
  assert.ok(await dialog.locator('.btn.primary').isDisabled());
  assert.match(await dialog.innerText(),/滚动查找完整列表/);
  await dialog.locator('.hm-allow-edit input').check();
  await changeSecond({stamp:b.stamp+1});
  await dialog.waitFor({state:'detached',timeout:3000});
  assert.ok(await go.isDisabled());
  await page.evaluate(async teams=>{
    const {store}=await import('/ui/core/app.js');
    store.state.value={...store.state.peek(),teams};
  },rotation.teams);
  await click('.hm-match');
  await click('.hm-single');
  await page.locator('.hm-match').filter({hasText:'单队'}).waitFor({timeout:3000});
  await click('.hm-match');
  await box.locator('.hm-presets').selectOption('双助战');
  await click('.hm-load');
  assert.equal(await box.locator('.hm-scan-full').getAttribute('aria-pressed'),'true');
  await click('.hm-apply');
  assert.equal(await times.inputValue(),'7');
  await page.evaluate(async()=>{
    const {store}=await import('/ui/core/app.js');
    window.previousBookAccount=store.state.peek().accounts;
    store.state.value={...store.state.peek(),accounts:{activeId:'another-account',accounts:[]}};
  });
  await page.locator('.hm-match').filter({hasText:'单队'}).waitFor({timeout:3000});
  assert.equal(await page.locator('.hm-queue-btn').count(),0);
  await click('.hm-match');
  await box.locator('.hm-presets').filter({hasText:'暂无预设'}).waitFor({timeout:3000});
  assert.equal(await box.locator('.hm-presets option').count(),1);
  await page.evaluate(async()=>{
    const {store}=await import('/ui/core/app.js');
    store.state.value={...store.state.peek(),accounts:window.previousBookAccount};
    delete window.previousBookAccount;
  });
  await page.locator('.hm-match').filter({hasText:'轮换 2 队'}).waitFor({timeout:3500});
  await click('.hm-queue-btn');
  await click('.hm-queue .k-link');
  const kept=await page.evaluate(async ([a,b])=>{
    const q=await import('/ui/core/sortie.js');
    q.sortie.value={times:4,apples:[],teapot:false,stormpod:false,leftoverAp:false};
    q.addToQueue(a.file,a.name,false);
    q.sortie.value={times:99,apples:['silver'],teapot:true,stormpod:true,leftoverAp:true};
    q.addToQueue(b.file,b.name,true);
    q.setQueueRotation(true);
    q.moveInQueue(1,0);
    const after=q.rotationArgs()[0], sequence=q.queueArgs().map(t=>t.times);
    q.removeFromQueue(1);
    const last=q.rotationArgs()[0];
    q.clearQueue();
    return {after,sequence,last};
  },[a,b]);
  assert.deepEqual(kept.after,{team:b.file,times:4,apples:[],teapot:false,stormpod:false,leftoverAp:false,here:false});
  assert.deepEqual(kept.last,kept.after);
  assert.deepEqual(kept.sequence,[99,4]);
  assert.deepEqual(rotation.calls.map(c=>c.name),['task.start','task.startQueue','era.rotation.start','task.stop']);
  console.log('Rotation OK: single, queue, validation, shared refills, live fallback, stop, unlimited opt-in');
}

async function connectedChecks(page) {
  mock.active = true;
  results.current = 'synthetic devices';
  await page.setViewportSize({width:1440,height:878});
  await page.evaluate(() => location.hash = '#/devices');
  await fakeDevice(page,'connecting');
  assert.equal(await page.locator('.dv-support').count(),0);
  await page.locator('.dv .k-pill').filter({hasText:'连接中'}).waitFor({timeout:3500});
  assert.ok(await page.locator('.dv').getByRole('button',{name:'连接',exact:true}).isDisabled());
  await noVideo(page,'.dv');
  await fakeDevice(page,'connected');
  await page.locator('.dv-panels.has-capture').waitFor({timeout:3500});
  await page.locator('.dv .k-pill').filter({hasText:'已连接'}).waitFor({timeout:3500});
  await noVideo(page,'.dv');

  assert.equal(await page.getByText('120 级宝五速查', {exact:true}).count(), 0);
  await entryReportChecks(page);
  results.current = 'synthetic running task';
  await fakeDevice(page,'connected',true);
  await page.locator('.dv-support').waitFor({state:'detached',timeout:3000});
  await page.evaluate(() => location.hash = '#/run');
  await page.locator('.hm-stop').waitFor({timeout:3500});
  await logSwitch(page,true);
  await fakeDevice(page,'connected');
  results.current = 'synthetic route';
  await page.locator('.hm-task .is-quest button').click({timeout:3500});
  await page.getByRole('button',{name:'录制新路线',exact:true}).click({timeout:3500});
  const capture = page.locator('.route-snapshot button');
  await capture.waitFor({timeout:3500});
  await page.waitForTimeout(650);
  assert.equal(await page.locator('.route-image').count(),0);
  assert.equal(traffic.automaticSnapshots,0);
  assert.deepEqual(mock.calls,['route.start']);
  mock.jpeg = await page.evaluate(() => {
    const image = document.createElement('canvas');
    image.width = 960; image.height = 540;
    return image.toDataURL('image/jpeg').split(',')[1];
  });
  mock.permit = true;
  await capture.click({timeout:3000});
  await page.waitForFunction(() => document.querySelector('.route-image')?.naturalWidth === 960,null,{timeout:3000});
  assert.equal(traffic.manualSnapshots,1);
  // A gesture consumes its image. No replacement is requested automatically.
  await page.locator('.route-image').click({timeout:3000});
  await page.locator('.route-image').waitFor({state:'detached',timeout:3000});
  await page.waitForTimeout(650);
  await page.locator('dialog[open] .modal-x').click({timeout:3000});
  await page.locator('.quest-route').waitFor({timeout:3000});
  assert.deepEqual(mock.calls,['route.start','era.snapshot','device.tap','route.cancel']);
  results.connected = {logSwitch:true,connecting:true,connected:true,route:mock.calls};
  await page.locator('dialog[open] .modal-x').click({timeout:3000});
  await rotationChecks(page);
  delete results.current;
}

async function main() {
  let url;
  for await (const line of rl.createInterface({input:child.stdout})) {
    if (line.startsWith('http://')) {url=line;break;}
  }
  if (!url) throw Error('No preview server');
  const exe = process.env.CHROME_PATH || path.join(process.env.ProgramFiles || 'C:/Program Files','Google','Chrome','Application','chrome.exe');
  const browser = await chromium.launch({
    executablePath: fs.existsSync(exe) ? exe : undefined, headless:true,
    args:['--disable-default-apps','--disable-background-networking']
  });
  try {
    const page = await browser.newPage({viewport:{width:1440,height:878},locale:'zh-CN',serviceWorkers:'block'});
    const local = new URL(url).origin;
    await page.route('**/*', route => intercept(route,local));
    page.on('pageerror', e => results.errors.push('page error: ' + e.name));
    page.on('response', r => {if (r.status() >= 400) results.errors.push('HTTP '+r.status()+' '+new URL(r.url()).pathname.slice(0,90));});
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await page.waitForTimeout(850);
    for (const id of chosen) {
      results.current = id;
      const route = ['light','narrow'].includes(id) ? 'home' : id === 'smallrun' ? 'run' : id;
      await page.evaluate(r => location.hash='#/'+r, route);
      if (id === 'light') await page.locator('.en-mode button').first().click({timeout:3000});
      if (id === 'narrow' || id === 'smallrun') await page.setViewportSize({width:930,height:590});
      await page.waitForTimeout(route === 'home' || route === 'run' ? 1000 : 550);
      const status = await page.evaluate(() => {
        const v = document.querySelector('.workspace > .page, .en-page');
        return v ? {width:v.clientWidth,contentWidth:v.scrollWidth,height:v.clientHeight,contentHeight:v.scrollHeight} : null;
      });
      if (!status) throw Error('Page not rendered');
      if (route === 'run') {
        await noVideo(page,'.hm-body');
        await logSwitch(page);
      }
      if (route === 'devices') await noVideo(page,'.dv');
      if (id === 'home') {
        await page.waitForFunction(() => {
          const slots = document.querySelectorAll('.en-portrait');
          return slots.length > 0 && [...slots].every(slot => slot.querySelector('img')?.naturalWidth > 0);
        },null,{timeout:5000});
        if (!(await page.locator('.en-teambar option:checked').innerText()).trim()) throw Error('Missing selected team');
      }
      if (id === 'care') {
        const item = page.locator('.en-switch').first();
        const original = await item.getAttribute('aria-checked');
        for (const value of [String(original !== 'true'),original]) {
          await item.click({timeout:2500});
          await page.waitForFunction(v => document.querySelector('.en-switch')?.getAttribute('aria-checked') === v,value,{timeout:3000});
        }
      }
      if (id === 'records') {
        await page.locator('.en-filters button').nth(1).click({timeout:2500});
        await page.locator('.en-log .ok').first().waitFor({timeout:2500});
        if (await page.locator('.en-log .stop').count()) throw Error('Wrong record filter');
        const source=page.locator('.en-history-source button');
        await source.nth(1).click();
        await page.locator('.en-log').filter({hasText:'未归属旧队'}).first().waitFor({timeout:3000});
        assert.equal(await page.locator('.en-log').filter({hasText:'演示队伍'}).count(),0);
        await source.first().click();
        await page.locator('.en-log').filter({hasText:'演示队伍'}).first().waitFor({timeout:3000});
        assert.equal(await page.locator('.en-log').filter({hasText:'未归属旧队'}).count(),0);
      }
      if (id === 'update') {
        const links = await page.locator('.en-friends a[href]').evaluateAll(nodes => nodes.map(a => ({
          href:a.href, label:a.textContent.trim(), safe:a.target === '_blank' && a.relList.contains('noopener') && a.relList.contains('noreferrer')
        })));
        if (links.length !== expectedLinks.length || !expectedLinks.every(v => links.some(a => a.href === v && a.label && a.safe))) throw Error('Invalid friend links');
        const banner = await page.locator('.en-hero').innerText();
        const version=fs.readFileSync(path.join(root,'Start.py'),'utf8').match(/^VERSION\s*=\s*['"]([0-9.]+)['"]\s*$/m)?.[1];
        assert.equal(version,'1.0.0','Unexpected release version');
        assert.equal(banner.match(/OORT CLOUD\s*\/\s*(\d+\.\d+\.\d+)(?=\s|$)/)?.[1],version,'Invalid displayed version');
        assert.doesNotMatch(banner,/预览版|\b(?:preview|beta|alpha|rc\d*)\b/i);
        results.about = {version,links:links.map(a => a.href)};
        console.log('About version '+version+', 5 links validated without navigation');
      }
      if (!checkOnly) await page.screenshot({path:path.join(out,id+'.png')});
      if (id === 'profile') {
        await profileChecks(page);
        await page.getByRole('button',{name:'概念礼装',exact:true}).click({timeout:3500});
        await page.locator('.pf-body .pf-ces .pf-card').first().waitFor({timeout:3000});
        if (!checkOnly) await page.screenshot({path:path.join(out,'craft-essences.png')});
      }
      console.log(id,'OK',status.width,status.contentWidth);
      results.pages.push({id,...status});
      delete results.current;
    }
    if (chosen.includes('shop')) await shopChecks(page);
    if (chosen.some(id => ['devices','run','smallrun'].includes(id))) await connectedChecks(page);
    console.log('Screen traffic',JSON.stringify(traffic));
    results.ok = !results.errors.length;
    if (!results.ok) {console.error(results.errors);process.exitCode=1;}
  } finally {
    await browser.close();
  }
}

main().catch(e => {
  console.error('Failed page',results.current || 'startup',e.message.replace(/https?:\/\/\S+/g,'[local URL]').slice(0,500));
  process.exitCode=1;
}).finally(() => {
  if (child.stdin.writable) child.stdin.end('quit\n');
  if (!checkOnly) fs.writeFileSync(path.join(out,'preview-check.json'),JSON.stringify(results,null,2));
});
