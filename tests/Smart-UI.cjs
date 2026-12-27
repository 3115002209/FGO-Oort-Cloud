// Headless, loopback-only integration. Uses a temporary profile, real schema
// validation and files, mocked combat data, and an empty device list.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const rl = require('node:readline');
const {chromium} = require('playwright');
const {fixture} = require('./Smart.cjs');
const root = path.resolve(__dirname,'..');
const child = cp.spawn(path.join(root,'runtime','python.exe'),
  ['-I','-B','-S','-X','utf8',path.join(__dirname,'Preview.py')],{cwd:root,windowsHide:true});
child.stderr.pipe(process.stderr);
const shot = async (page,name) => {
  if (process.env.SMART_SCREEN) await page.screenshot({path:path.join(process.env.SMART_SCREEN,'smart-'+name+'.png')});
};
const cases = fixture();
const names = ['斯卡哈·斯卡蒂','斯卡哈·斯卡蒂(Ruler)','奥伯龙','光之高扬斯卡娅','梅林','坂田金时','美杜莎(Saber)'];
const ids = [503900,901400,2800100,604200,500800,700600,105600];
cases.raw.servants = Object.fromEntries(Object.values(cases.raw.servants).map((s,i)=>[names[i],{...s,id:ids[i],name:names[i]}]));
cases.opts.profile.battleServants.forEach((s,i)=>Object.assign(s,{id:ids[i],name:names[i]}));
// A synthetic CE, intentionally absent from the player's inventory.
const grail = {name:'黑之圣杯',id:9400480};
const lunch={name:'迦勒底午餐时光',id:9401970,rarity:5,n:1,mlb:1,lv:1};
const lunchData={...lunch,atkGrowth:[0],hpGrowth:[0],mlb:[{detail:'牵绊点数增加10%',
  functions:[{type:'servantFriendshipUp',target:'ptFull',svals:[{Rate:1000,Value:100}]}]}]};
const boost=value=>({functions:[{type:'addState',target:'self',team:'player',buff:{type:'upNpdamage'},
  svals:[{Rate:1000,Value:value,Turn:3,Count:-1}]}]});
const grailData = {...grail,atkGrowth:[600],hpGrowth:[0],skills:[boost(600)],mlb:[boost(800)]};

async function main() {
  let url;
  for await (const line of rl.createInterface({input:child.stdout})) if(line.startsWith('http://')){url=line;break;}
  if (!url) throw Error('No preview server');
  const exe = process.env.CHROME_PATH || path.join(process.env.ProgramFiles || 'C:/Program Files','Google','Chrome','Application','chrome.exe');
  const browser = await chromium.launch({headless:true,executablePath:fs.existsSync(exe)?exe:undefined,
    args:['--disable-default-apps','--disable-background-networking']});
  const page = await browser.newPage({viewport:{width:1440,height:878},locale:'zh-CN',serviceWorkers:'block'});
  const errors=[],created=[],calls=[];
  const pending = new Set();
  page.on('request',(r)=>{ if (r.resourceType() !== 'eventsource' && !r.url().includes('/events')) pending.add(r); });
  for (const evt of ['requestfinished','requestfailed']) page.on(evt,(r)=>pending.delete(r));
  async function idle() {
    for(let n=0;n<18;n++) {
      await page.waitForTimeout(70);
      if(!pending.size) return;
    }
    if(process.env.SMART_TRACE) console.log('pending', [...pending].map((r)=>new URL(r.url()).pathname));
  }
  page.setDefaultTimeout(7000);
  page.on('pageerror',(e)=>errors.push(String(e)));
  let ownIndex, activeId, wrongAccount=false, wrongBatch=false, pause=false, substitute=null;
  const scans=[], scanReplies=[], pools=[];
  let cores=names.slice(5), needGrail=false;
  await page.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if (u.origin !== new URL(url).origin) return route.abort();
    if (!u.pathname.startsWith('/api/')) return route.continue();
    const method=u.pathname.slice(5);
    calls.push(method);
    const send=(json)=>route.fulfill({json});
    if (method==='state') {
      const r=await route.fetch(),state=await r.json();
      activeId=state.accounts.activeId;
      assert(!state.devices.length);
      return send(state);
    }
    if (method==='era.status') {
      const current=await (await route.fetch()).json();
      return send({...current,careAccount:activeId,snapshot:cases.opts.snapshot,
        phase:pause?'stopped':'idle',replacementTeam:pause?substitute.name:null,
        bond15:pause?{accountId:activeId,server:'CH',names:[substitute.servants[ownIndex]]}:undefined,
        replacementSlots:pause?[{place:ownIndex+1,name:substitute.servants[ownIndex],level:15,rarity:5}]:[]});
    }
    if (method==='userdata.get') return send({...cases.opts.profile,accountId:wrongAccount?'different':activeId,
      pillarProgress:{cut:2,cleared:[4000752,4000754]},battleRevision:wrongBatch?'other-same-second':cases.opts.snapshot.revision,account:{costMax:116},
      ces:[{id:12345,n:1,mlb:1,lv:100,name:'保管室礼装'}],battleCes:pause?[lunch]:[]});
    if(method==='ces.library') return send({server:'CH',ces:[{...lunch,category:'bond',
      bond:{kind:'party',value:'+10%',cost:12,only:[]}}]});
    if (method==='quests.wars') return send({main:[{id:1,name:'模拟章节'}]});
    if (method==='quests.war') return send({id:1,name:'模拟章节',map:true,quests:[{...cases.opts.quest,row:0,ap:40},{id:4000818,name:'术柱试算',row:1,ap:40}]});
    if (method==='routes.list') return send({routes:[]});
    if (method==='sim.team') return send({...cases.raw,missing:[],failed:[],stale:[]});
    if (method==='era.rotation.presets') return send({catalog:{},items:[],revision:'demo'});
    if (method==='era.support.scan') {
      scans.push(req.postDataJSON());
      const reply=scanReplies.shift();
      if (!reply) { errors.push('Unexpected extra scan'); return route.abort(); }
      const data=await reply;
      if (!data) return route.abort().catch(()=>{});
      return send(data);
    }
    if (method==='era.support.page') return send({state:'ok',rows:[
      {name:names[5],level:120,np:5,skills:[10,10,10],partial:true,grand:false},
      {name:names[6],level:120,np:5,skills:[10,10,10],partial:false,grand:false},
      {name:names[2],level:120,np:5,skills:[10,9,10],partial:false,grand:false},
    ]});
    if (method==='teams.cost') return send({places:[],unknown:[],total:80,limit:116});
    if (method==='sim.pool') {
      const args=req.postDataJSON();
      pools.push(args);
      assert.equal(args.quest,123);
      assert(args.mcs.includes('魔术礼装·迦勒底战斗服'));
      if(cores) assert.deepEqual([...args.servants].sort(),[...names.slice(0,5),...cores].sort());
      else assert(names.every(name=>args.servants.includes(name)));
      assert.equal(JSON.stringify(args).includes(activeId),false);
      const pool=structuredClone(cases.raw);
      if(args.ces.includes(lunch.name)) pool.ces[lunch.name]=lunchData;
      if(args.ces.includes(grail.name)) pool.ces[grail.name]=grailData;
      if(needGrail) {
        pool.quest.waves[0].enemies[0].hp=59000;
        for(const name of names.slice(0,5)) pool.servants[name].nps=[];
      }
      return send(pool);
    }
    if (method==='teams.create') {
      const team=req.postDataJSON().data;
      assert.deepEqual(team.run,{times:1,apples:[]});
      assert(!/spell|quartz|revive/.test(JSON.stringify(team)));
      created.push(team);
    }
    if (!['resources.table','era.plan.check','teams.create','settings.update','teams.read','teams.cost','teams.bond'].includes(method)) {
      errors.push('Unexpected command '+method); return route.abort();
    }
    return route.continue();
  });
  const button=(name)=>page.getByRole('button',{name,exact:true});
  const checkLayout=async()=>{
    const issues=await page.evaluate(()=>[...document.querySelectorAll('.sm-page,.sm-layout,.sm-plan,.sm-setup,.sm-page fieldset')]
      .filter((el)=>el.scrollWidth>el.clientWidth+2).map((el)=>[el.className,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(issues,[]);
  };
  const visit=async()=>{
    await page.evaluate(()=>location.hash='#/smart');
    await page.locator('.sm-go').waitFor();
    await page.locator('.sm-page header').filter({hasText:'5 名持有'}).waitFor();
  };
  try {
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await page.locator('.en-rail').waitFor();
    await visit();
    await page.evaluate(async()=>{
      const {store}=await import('/ui/core/app.js');
      store.state.value={...store.state.peek(),devices:[{id:'mock',kind:'demo',name:'演习',status:'connected'}]};
    });
    assert(await button('开始模拟').isDisabled());
    await button('选择关卡').click();
    await button('模拟章节').click();
    await page.locator('.quest-quests .quest-item').filter({hasText:'术柱试算'}).click();
    const gear=page.getByLabel('自动补羁绊礼装');
    const preferLowBond=page.getByLabel('优先避开满绊和低星九绊');
    assert(!await preferLowBond.isChecked());
    await preferLowBond.check();
    assert.equal(await page.getByText(/仅筛选自有从者/).count(),1);
    await preferLowBond.uncheck();
    assert.equal(await page.getByText(/仅筛选自有从者/).count(),0);
    assert(await gear.isChecked());
    await gear.uncheck();
    assert.equal(await page.getByText(/保留战斗礼装，按主仓/).count(),0);
    await gear.check();
    assert.equal(await page.getByLabel('普通编队',{exact:true}).count(),0);
    const tier=page.getByLabel('决断档位');
    assert.equal(await tier.inputValue(),'auto');
    assert.match(await page.locator('.sm-evidence').innerText(),/已通关 · .+、.+导入于/);
    assert.match(await page.locator('.sm-tier').innerText(),/已识别 · 2 档[\s\S]*不触发/);
    await tier.selectOption('1');
    assert.match(await page.locator('.sm-tier').innerText(),/仅试算 · 1 档[\s\S]*封印其他从者的宝具 5 回合/);
    await button('恢复自动识别').click();
    assert.equal(await tier.inputValue(),'auto');
    const role=page.getByLabel('助战职责');
    const automatic=page.getByLabel('按伤害降低打手门槛');
    const level=page.getByLabel('助战等级',{exact:true}), np=page.getByLabel('宝具',{exact:true});
    const expectRanks=async(lv,n)=>{
      assert.equal(await level.inputValue(),String(lv));
      assert.equal(await np.inputValue(),String(n));
      assert.equal(await button('查找 '+lv+' 级宝'+'一二三四五'[n-1]).count(),1);
    };
    await expectRanks(100,1);
    assert(await automatic.isChecked());
    await role.selectOption('helper');
    assert.equal(await automatic.count(),0);
    await expectRanks(100,1);
    await page.getByLabel('要求冠位助战').uncheck();
    await expectRanks(90,1);
    await page.getByLabel('要求冠位助战').check();
    await expectRanks(100,1);
    await page.locator('.sm-quest').click();
    await button('模拟章节').click();
    await page.locator('.quest-quests .quest-item').filter({hasText:'演习'}).first().click();
    assert.equal(await tier.count(),0);
    const pick=page.getByLabel('添加助战核心');
    const supportCe=page.getByLabel('助战礼装',{exact:true});
    const reset=button('恢复自动助战');
    await expectRanks(90,1);
    await role.selectOption('dealer');
    await expectRanks(90,1);
    assert(await automatic.isChecked());
    // The attacker and helper retain independent search minimums. The
    // automatic search reuses the attacker minimums for the main role.
    await np.selectOption('4');
    assert(!(await automatic.isChecked()));
    await level.selectOption('110');
    await role.selectOption('helper');
    await expectRanks(90,1);
    await np.selectOption('2');
    await level.selectOption('100');
    await role.selectOption('auto');
    await expectRanks(110,4);
    await role.selectOption('helper');
    await expectRanks(100,2);
    await role.selectOption('dealer');
    await expectRanks(110,4);
    assert(!(await automatic.isChecked()));
    await automatic.check();
    await expectRanks(90,1);
    await role.selectOption('helper');
    await expectRanks(100,2);
    await reset.click();
    await expectRanks(90,1);
    assert(await automatic.isChecked());
    assert.equal(await page.locator('.sm-preset,.sm-chips button').count(),0);
    assert.equal(await page.getByRole('button',{name:/金时|黑杯/}).count(),0);
    assert.equal(await page.locator('.sm-setup small').filter({hasText:/金时|保守试算，练度可调/}).count(),0);
    assert.equal(await role.inputValue(),'auto');
    assert.equal(await supportCe.inputValue(),'@auto');
    assert.equal(await supportCe.locator('option:checked').innerText(),'自动比较黑杯与无礼装');
    const missing=page.getByLabel('只借未持有的从者');
    await missing.check();
    assert(await pick.locator('option').filter({hasText:names[5]}).count());
    assert.equal(await pick.locator('option').filter({hasText:names[2]}).count(),0);
    await button('读取当前助战页').click();
    const found=page.locator('.sm-loans button');
    await found.first().waitFor();
    assert.equal(await found.count(),1);
    await found.click();
    assert.equal(await supportCe.inputValue(),''); // no invented CE for an unreadable row
    assert(await automatic.isDisabled());
    assert(!(await automatic.isChecked()));
    await role.selectOption('helper');
    await expectRanks(120,5); // actual observed stats supersede the defaults
    await role.selectOption('auto');
    const stats=page.getByText('核对助战练度',{exact:true}), attack=page.getByLabel('助战面板 ATK');
    await stats.click();
    await attack.fill('60000');
    assert(await button('开始模拟').isDisabled());
    await attack.fill('21000');
    assert(!(await button('开始模拟').isDisabled()));
    await page.getByLabel('攻击芙芙').selectOption('1000');
    assert.equal(await attack.inputValue(),'');
    await attack.fill('20000');
    await stats.click();
    await button('移除'+names[6]).click();
    assert.equal(await attack.count(),0);
    // Retain strict scanning as an explicit choice, independently of automatic fitting.
    await level.selectOption('120');
    await np.selectOption('5');
    const find=button('查找 120 级宝五'), resume=button('继续扫到底');
    const scanNote=page.locator('.sm-scan-state');
    const lower=page.locator('.sm-alternatives button');
    const core=(i,extra={})=>({name:names[i],level:120,np:5,skills:[10,10,10],partial:false,grand:true,...extra});
    const step=(steps,rows,state='more',extra={})=>({steps,rows,tab:'all',top:true,bottom:state==='done',
      cursor:state==='more'?String(steps+1).padStart(24,'0'):null,state,
      coverage:state==='more'?'checking':state==='done'?'continuous':'uncertain',...extra});
    const one=step(0,[core(2),core(6,{level:110}),core(6,{np:4}),core(6,{partial:true}),core(5,{skills:[10,9,10]})]);
    const two=step(1,[core(5,{grand:false}),core(6),core(5),core(5)]);
    const three=step(2,[core(6,{grand:false})]);
    scanReplies.push(one,two,three,step(3,[],'done'));
    await find.click();
    await resume.waitFor();
    assert.deepEqual(scans,[{id:'mock'},{id:'mock',cursor:one.cursor}]);
    assert.equal(await found.count(),4); // one group and three distinct eligible configurations
    assert.equal(await lower.count(),2);
    assert.match(await scanNote.innerText(),/匹配 3 种 · 备选 2 种/);
    assert.equal(await np.inputValue(),'5');
    assert.match(await found.nth(1).innerText(),/冠位/);
    assert.equal(await button('移除'+names[5]).count(),0);
    await resume.click();
    await scanNote.filter({hasText:'已从顶部连续扫到底'}).waitFor();
    assert.deepEqual(scans.slice(2),[{id:'mock',cursor:two.cursor},{id:'mock',cursor:three.cursor}]);
    assert.equal(await resume.count(),0);
    await checkLayout();
    assert(await page.locator('.sm-loans').evaluate(el=>el.clientHeight<200 && el.scrollHeight>el.clientHeight));
    await page.setViewportSize({width:930,height:590});
    await checkLayout();
    await page.setViewportSize({width:1440,height:878});
    await button('一起套用 2 名 · 冠位 120 宝五').click();
    await button('移除'+names[6]).click();
    await button('移除'+names[5]).click();
    // Explicit cores and the crown requirement take precedence over a generic hit.
    await pick.selectOption(names[5]);
    scanReplies.push(step(0,[core(6),core(5,{grand:false}),core(6,{np:4}),core(5,{grand:false,np:4})]),step(1,[core(5)]));
    await find.click(); await resume.waitFor();
    assert.equal(scans.length,6);
    assert.equal(await found.count(),1);
    assert.equal(await lower.count(),0);
    scanReplies.push(step(2,[],'done',{bottom:false}));
    await resume.click();
    await scanNote.filter({hasText:'未能确认列表完整性'}).waitFor();
    assert.equal(await found.count(),1);
    await button('移除'+names[5]).click();
    // Hold an actual request open. Abort must prevent the next scroll, and
    // setup/simulation controls cannot race the pending device request.
    let releaseScan;
    const startHeld=async()=>{
      scanReplies.push(new Promise(resolve=>{releaseScan=()=>resolve(null);}));
      await Promise.all([page.waitForRequest(r=>r.url().endsWith('/api/era.support.scan')),find.click()]);
      await button('停止查找').waitFor();
      assert(await pick.isDisabled());
      assert(await button('开始模拟').isDisabled());
      assert(await button('读取当前助战页').isDisabled());
    };
    await startHeld(); await button('停止查找').click(); releaseScan();
    await scanNote.filter({hasText:'已停止'}).waitFor();
    const changeDevice=async(id,task=null)=>page.evaluate(async({id,task})=>{
      const {store}=await import('/ui/core/app.js');
      store.state.value={...store.state.peek(),devices:[{id,kind:'demo',name:'演习',status:'connected',task}]};
    },{id,task});
    await startHeld(); await changeDevice('other'); releaseScan();
    await scanNote.waitFor({state:'detached'});
    await changeDevice('mock');
    await startHeld(); await changeDevice('mock',{status:'running'}); releaseScan();
    await find.waitFor({state:'detached'});
    await changeDevice('mock');
    assert.equal(await resume.count(),0);
    assert.equal(scans.length,10);
    assert.equal(scanReplies.length,0);
    await page.getByLabel('要求冠位助战').click();
    await page.getByLabel('要求冠位助战').waitFor({state:'detached'});
    await missing.uncheck();
    scanReplies.push(step(0,[],'changed',{reason:'unstable',detail:'should-not-render'}));
    await find.click();
    await scanNote.filter({hasText:'重读时列表仍在移动'}).waitFor();
    assert(!(await scanNote.innerText()).includes('should-not-render'));
    scanReplies.push(step(0,[core(6)],'uncertain',{top:false,reason:'top'}));
    await find.click();
    await scanNote.filter({hasText:'起点未确认在顶部'}).waitFor();
    assert.equal(await found.count(),1);
    await startHeld();
    await page.evaluate(()=>location.hash='#/home');
    await page.locator('.sm-page').waitFor({state:'detached'});
    releaseScan();
    await visit();
    assert.equal(await scanNote.count(),0);
    assert.equal(scans.length,13);
    await button('选择关卡').click();
    await button('模拟章节').click();
    await page.locator('.quest-quests .quest-item').first().click();
    const limits=page.getByText('礼装、COST 与模拟时长',{exact:true});
    await limits.click();
    await page.getByLabel('搜索时长').selectOption('3');
    await limits.click();
    // Select any dealer and CE through the ordinary support controls.
    const selectDealer=async(name,ce)=>{
      await role.selectOption('dealer');
      await level.selectOption('120');
      await np.selectOption('5');
      await pick.selectOption(name);
      await supportCe.selectOption(ce);
    };
    const simulate=async()=>{
      const before=pools.length;
      await button('开始模拟').click();
      await page.locator('.sm-coverage').waitFor({timeout:20000});
      assert.equal(pools.length,before+1);
      return pools.at(-1);
    };
    await selectDealer(names[5],grail.name);
    cores=[names[5]];
    assert.equal(await role.inputValue(),'dealer');
    assert.equal(await supportCe.inputValue(),grail.name);
    assert(await automatic.isDisabled());
    assert(!(await automatic.isChecked()));
    assert.equal(await page.locator('.sm-chips button').count(),1);
    assert.equal(await button('移除'+names[5]).count(),1);
    assert.equal(await page.getByLabel('助战等级',{exact:true}).inputValue(),'120');
    assert.equal(await page.getByLabel('宝具',{exact:true}).inputValue(),'5');
    await stats.click();
    const mlb=page.getByLabel('助战礼装满破'), ceLevel=page.getByLabel('礼装等级',{exact:true});
    assert.equal(await mlb.isChecked(),false);
    assert.equal(await ceLevel.inputValue(),'1');
    await mlb.check();
    await ceLevel.selectOption('100');
    await stats.click();
    // A missing CE, an incorrect CE and an unknown MLB state must not stop
    // a search for a limit-broken Black Grail, even on the exact servant.
    scanReplies.push(step(0,[core(5),core(5,{ce:{name:'万华镜',id:9400340},ceMlb:true}),core(5,{ce:grail}),
      core(5,{np:4,ce:grail,ceMlb:false}),core(5,{level:110,ce:{name:'万华镜',id:9400340},ceMlb:true})]),
      step(1,[core(5,{ce:grail,ceMlb:true,grand:false})],'done'));
    await find.click();
    await scanNote.filter({hasText:'已从顶部连续扫到底'}).waitFor();
    assert.equal(scans.length,15);
    assert.equal(await found.count(),1);
    assert.equal(await lower.count(),0);
    await found.click();
    assert.equal(await supportCe.inputValue(),grail.name);
    assert.equal(await ceLevel.inputValue(),'100');
    await missing.check();
    await missing.uncheck();
    assert.equal(await ceLevel.inputValue(),'100');
    assert.equal(await mlb.isChecked(),true);
    await reset.click();
    assert.equal(await role.inputValue(),'auto');
    assert.equal(await supportCe.inputValue(),'@auto');
    assert.equal(await page.locator('.sm-chips button').count(),0);
    // A lower NP row cannot stop a manually restricted search. It is available for a
    // deliberate preview only, only with verified skills and the same core.
    await role.selectOption('dealer');
    await level.selectOption('120');
    await np.selectOption('5');
    await pick.selectOption(names[5]);
    const weaker=core(5,{np:4,grand:false,ce:grail,ceMlb:false});
    scanReplies.push(step(0,[weaker,core(6,{np:4}),{...weaker,np:3,skills:[10,9,10]}]),step(1,[weaker],'done'));
    await find.click();
    await scanNote.filter({hasText:'匹配 0 种 · 备选 1 种'}).waitFor();
    await scanNote.filter({hasText:'已从顶部连续扫到底'}).waitFor();
    assert.equal(await found.count(),0);
    assert.equal(await lower.count(),1);
    assert.equal(await np.inputValue(),'5');
    assert.equal(await supportCe.inputValue(),'@auto');
    assert.equal(await lower.isVisible(),false);
    await page.getByText(/未达筛选条件 · 仅供手动试算/).click();
    assert.match(await lower.innerText(),/Lv.120 宝4.*黑之圣杯.*未满破/);
    await lower.click();
    assert.equal(await np.inputValue(),'4');
    assert.equal(await supportCe.inputValue(),grail.name);
    await role.selectOption('helper');
    await expectRanks(120,4);
    assert.equal(await supportCe.inputValue(),grail.name);
    await role.selectOption('dealer');
    assert.match(await scanNote.innerText(),/匹配 0 种 · 备选 1 种/);
    assert.equal((await simulate()).ceIds[grail.name],grail.id);
    assert.match(await page.locator('.sm-loan-summary').first().innerText(),/Lv.120 宝4[\s\S]*黑之圣杯 Lv.1 未满破/);
    await reset.click();
    // Both settings are inclusive minimums. Group labels show the observed
    // values and must never silently upgrade a chosen row to 120 or NP5.
    await level.selectOption('110');
    await np.selectOption('4');
    scanReplies.push(step(0,[core(5,{level:100}),core(6,{np:3})]),
      step(1,[core(5,{level:110,np:4}),core(6,{level:110,np:4}),core(5,{np:4}),core(5,{level:110})]));
    await button('查找 110 级宝四').click();
    await resume.waitFor();
    assert.equal(scans.length,19);
    assert.match(await scanNote.innerText(),/匹配 4 种 · 备选 2 种/);
    assert.equal(await lower.count(),2);
    await button('一起套用 2 名 · 冠位 110 宝四').click();
    assert.equal(await level.inputValue(),'110');
    assert.equal(await np.inputValue(),'4');
    assert.equal(await page.locator('.sm-chips button').count(),2);
    await reset.click();
    await expectRanks(100,1);
    await page.getByLabel('要求冠位助战').click();
    await page.getByLabel('要求冠位助战').waitFor({state:'detached'});
    await expectRanks(90,1);
    assert(await automatic.isChecked());
    await selectDealer(names[5],grail.name);
    const manual=await simulate();
    assert.equal(manual.ceIds[grail.name],grail.id);
    assert.equal(manual.servants.length,6);
    const summary=page.locator('.sm-loan-summary').first();
    assert.match(await summary.innerText(),/借打手 · 坂田金时 Lv.120 宝5[\s\S]*持有栏未收录[\s\S]*黑之圣杯 Lv.1 未满破/);
    assert.equal(await page.locator('.sm-rank-fit').count(),0);
    assert.match(await page.locator('.sm-coverage').innerText(),/借打手 1 名（含黑杯 1 名） · 借辅助 0 名/);
    assert.equal(await page.locator('.sm-loan-summary').filter({hasText:'借辅助'}).count(),0);
    await checkLayout();
    // Exercise the presentation contract independently of which forms are
    // currently in the catalogue. Decorate just one real worker reply in
    // this temporary page, preserving normal plan validation and all other runs.
    assert.equal(await page.locator('.sm-battle-forms').count(),0);
    await page.evaluate(formNames=>{
      const choices=[{limit:0,label:'灵基 1–2 · 技能甲 / 技能乙 / 技能丙'},{limit:4,label:'灵基 3 · 强化后技能 3'}];
      const trace=window.formSelections=[], ranks=window.helperRanks=[];
      let first=true;
      const nativePost=Worker.prototype.postMessage;
      Worker.prototype.postMessage=function(message,...args){
        if (message?.job && !first) {
          if(trace.length<2) trace.push(formNames.map(name=>message.job.roster[name].selectedForm ?? null));
          ranks.push(message.job.helperRank ?? null);
          if(message.job.helperRank) Worker.prototype.postMessage=nativePost;
        } else if (message?.job) {
          first=false;
          const receive=this.onmessage;
          this.onmessage=event=>{
            const result=event.data.result;
            if (result && message.job.estimateSupport) {
              result.battleForms=formNames.map(name=>({name,choices}));
              const base=result.plans.find(p=>p.autoEligible);
              if(base) result.plans=[
                {...base,conditional:true,formNotes:['第 2 形态 · 强化后技能 3'],trialNotes:['须核对助战 ATK']},
                {...base,conditional:true,damagePass:false,failed:true,verdict:'模拟未通过'},
              ];
            }
            receive.call(this,event);
          };
        }
        return nativePost.call(this,message,...args);
      };
    },names.slice(0,2));
    await simulate();
    assert.match(await page.locator('.sm-overview h2').innerText(),/2 个候选 · 0 个通过伤害校验 · 1 个条件通过/);
    const required=page.locator('.sm-requirements');
    assert(await required.isVisible());
    assert.match(await required.innerText(),/核对当前战斗外观和技能.*第 2 形态 · 强化后技能 3.*试算条件.*须核对助战 ATK/s);
    assert.equal(await page.locator('.sm-plan').getByRole('button',{name:'准备单场'}).count(),0);
    assert.equal(await page.locator('.sm-plan .pass').count(),0);
    assert(await page.locator('.sm-plan').last().getByRole('button',{name:'另存到流程'}).isEnabled());
    assert.equal(await page.locator('.sm-plan').getByRole('button',{name:'准备试打'}).count(),2);
    assert.match(await page.locator('.sm-plan').last().innerText(),/可能无法清场/);
    assert.equal(created.length,0);
    const forms=page.locator('.sm-battle-forms select');
    assert.equal(await forms.count(),2);
    assert.equal(await forms.first().inputValue(),'');
    assert.match(await page.locator('.sm-battle-forms').innerText(),/手选形态仍需.*核对/);
    await forms.first().selectOption('0');
    assert.equal(await page.locator('.sm-plan').count(),0);
    assert.equal(await forms.count(),2);
    await forms.last().selectOption('4');
    assert.equal(await forms.first().inputValue(),'0');
    assert.match(await forms.first().getAttribute('title'),/灵基 1–2/);
    await checkLayout();
    await supportCe.selectOption('');
    assert(!(await simulate()).ces.includes(grail.name));
    assert.deepEqual(await page.evaluate(()=>window.formSelections),[[0,4]]);
    assert.match(await summary.innerText(),/未计助战礼装/);
    assert.equal(await forms.first().inputValue(),'0');
    await forms.first().selectOption('');
    await forms.last().selectOption('');
    await supportCe.selectOption('@auto');
    needGrail=true;
    assert.equal((await simulate()).ceIds[grail.name],grail.id);
    assert.deepEqual(await page.evaluate(()=>window.formSelections),[[0,4],[null,null]]);
    assert.match(await summary.innerText(),/黑之圣杯 Lv.1 未满破[\s\S]*礼装试算 · 须复核/);
    assert.equal(await page.locator('.sm-plan').first().getByRole('button',{name:'准备单场'}).count(),0);
    needGrail=false;
    await stats.click();
    await attack.fill('21000');
    await stats.click();
    assert(await automatic.isDisabled());
    await role.selectOption('helper');
    await expectRanks(120,5);
    assert.equal(await attack.inputValue(),'21000');
    await role.selectOption('dealer');
    assert(!(await simulate()).ces.includes(grail.name));
    assert.equal(await attack.inputValue(),'21000');
    await reset.click();
    await pick.selectOption(names[5]);
    await level.selectOption('110');
    await np.selectOption('3');
    await role.selectOption('helper');
    await expectRanks(110,3); // a manually configured support stays intact
    await reset.click();
    await pick.selectOption(names[5]);
    await role.selectOption('helper');
    await expectRanks(90,1);
    assert.match(await page.locator('.sm-rank-note').innerText(),/辅助默认.*90.*100/);
    assert(!(await simulate()).ces.includes(grail.name));
    assert.match(await summary.innerText(),/借辅助 · 坂田金时 Lv.90 宝1/);
    assert.equal(await page.locator('.sm-loan-summary').filter({hasText:'借打手'}).count(),0);
    scanReplies.push(step(0,[core(5,{level:100,np:1,skills:[10,9,10]})]),
      step(1,[core(5,{level:100,np:1})]));
    await button('查找 90 级宝一').click();
    await resume.waitFor();
    assert.equal(await found.count(),1);
    await found.click();
    await expectRanks(100,1);
    await role.selectOption('dealer');
    await expectRanks(100,1);
    await role.selectOption('helper');
    assert(!(await simulate()).ces.includes(grail.name));
    assert.match(await summary.innerText(),/借辅助.*Lv.100 宝1/);
    await reset.click();
    await page.getByLabel('要求冠位助战').click();
    await page.getByLabel('要求冠位助战').waitFor({state:'detached'});
    await button('读取当前助战页').click();
    await found.filter({hasText:names[6]}).click();
    cores=[names[6]];
    assert(!(await simulate()).ces.includes(grail.name));
    assert.match(await summary.innerText(),/未计助战礼装/);
    await reset.click();
    cores=null;
    const pinned=await page.evaluate(()=>window.helperRanks);
    assert(pinned.length && pinned.every(rank=>rank===null));
    assert.equal((await simulate()).ceIds[grail.name],grail.id);
    assert.deepEqual(await page.evaluate(()=>window.helperRanks.at(-1)),{level:90,np:1});
    const more=page.getByRole('button',{name:/^展开其余 \d+ 个方案$/});
    assert.equal(await page.locator('.sm-plan').count(),5);
    const extra=Number((await more.innerText()).match(/\d+/)[0]);
    assert(extra>0 && extra<=10);
    const count=pools.length;
    await more.click();
    assert.equal(await page.locator('.sm-plan').count(),5+extra);
    await checkLayout();
    await button('收起').click();
    assert.equal(await page.locator('.sm-plan').count(),5);
    assert.equal(pools.length,count);
    cores=names.slice(5);
    await pick.selectOption(names[5]); await pick.selectOption(names[6]);
    await button('移除'+names[5]).click(); await pick.selectOption(names[5]);
    await page.getByText('礼装、COST 与模拟时长',{exact:true}).click();
    assert.equal(await page.getByLabel('主攻礼装').locator('option').count(),1);
    assert(await page.getByLabel('助战礼装').locator('option').filter({hasText:'保管室礼装'}).count());
    await page.getByLabel('搜索时长').selectOption('3');
    await page.getByText('礼装、COST 与模拟时长',{exact:true}).click();
    // The tiny fixture can finish between two Playwright polling ticks.
    // Click as soon as a real worker progress message reaches the DOM.
    await page.evaluate(()=>{
      window.cancelledDuring='';
      const watcher=new MutationObserver(()=>{
        const stage=document.querySelector('.sm-working b')?.textContent;
        const cancel=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='取消模拟');
        if (stage && /搜索每波|复算本地|筛选克制|尝试 .* 回合/.test(stage) && cancel && !cancel.disabled) {
          watcher.disconnect();
          window.cancelledDuring=stage;
          cancel.click();
        }
      });
      watcher.observe(document.body,{subtree:true,childList:true,characterData:true});
    });
    await button('开始模拟').click();
    await page.waitForFunction(()=>!!window.cancelledDuring);
    await button('开始模拟').waitFor();
    assert.equal(created.length,0);
    await button('开始模拟').click();
    await page.locator('.sm-plan').first().waitFor({timeout:18000});
    assert(await page.locator('.sm-plan .sm-turns').first().innerText()==='1T');
    assert(await page.locator('.sm-plan .pass').count()>=2);
    assert(await page.locator('.sm-overview button').isEnabled());
    assert.equal(pools.at(-1).ceIds[grail.name],grail.id);
    assert.equal(created.length,0);
    assert((await page.locator('.sm-loan').first().innerText()).includes('持有栏未收录'));
    // A real worker must reduce the borrowed dealer on this low-HP target.
    // The scan's broad defaults alone are not evidence of a replay.
    const fitted=page.locator('.sm-plan').first().locator('.sm-rank-fit');
    assert.match(await fitted.innerText(),/助战筛选下限 · Lv\.90 · 宝1/);
    assert.match(await summary.innerText(),/借打手 .*Lv\.90 宝1/);
    await checkLayout(); await shot(page,'results');
    await page.locator('.en-mode button').nth(1).click();
    await page.locator('html[data-theme=dark]').waitFor();
    await page.setViewportSize({width:930,height:590});
    await checkLayout(); await shot(page,'small');
    await page.locator('.sm-plan details summary').first().click();
    assert((await page.locator('.sm-plan details').first().innerText()).includes('60 组'));
    await page.locator('.sm-plan').first().getByRole('button',{name:'另存到流程'}).click();
    await page.waitForURL(/#\/flow$/);
    await idle();
    assert.equal(created.length,1);
    const savedLoan=created[0].sim.units[created[0].supportPlace-1];
    assert.deepEqual([savedLoan.level,savedLoan.np],[90,1]);
    assert(created[0].support.checkLevel && created[0].support.checkNp);
    assert(await page.evaluate(async()=>Boolean((await import('/ui/core/current.js')).chosenTeam.value)));
    await visit();
    await pick.selectOption(names[5]); await pick.selectOption(names[6]);
    await button('开始模拟').click();
    await page.locator('.sm-coverage').waitFor({timeout:20000});
    assert.equal(await page.locator('.sm-overview button').count(),1,
      'Expected two usable cores: '+(await page.locator('.sm-loan-summary').allInnerTexts()).join(' / '));
    const displayed=await page.locator('.sm-plan').evaluateAll(cards=>cards
      .filter(c=>c.querySelector('footer button.primary')?.textContent.trim()==='准备单场')
      .map(c=>[c.querySelector('.sm-loan-summary b')?.textContent,c.querySelector('.sm-rank-fit b')?.textContent]));
    if(process.env.SMART_TRACE) console.log('Rotation thresholds',displayed);
    await page.locator('.sm-overview button').click();
    await page.waitForURL(/#\/run$/);
    await idle();
    const entries=await page.evaluate(async()=>{
      const q=await import('/ui/core/sortie.js');
      return {rotate:q.queueRotation.value,args:q.rotationArgs(), scan:q.rotationScan.value};
    });
    assert(entries.rotate && entries.args.length===2 && created.length===3);
    assert.equal(entries.scan,'hybrid');
    assert(entries.args.every((x)=>x.times===1 && !x.apples.length && !x.teapot && !x.stormpod));
    assert.notEqual(created[1].support.servant,created[2].support.servant);
    for(const team of created.slice(1,3)){
      const unit=team.sim.units[team.supportPlace-1];
      assert.deepEqual([unit.level,unit.np],[90,1],'Named helpers and repeat plans must retain their lower requirements');
      const [shown,fit]=displayed.find(([label])=>label?.includes(' · '+team.support.servant+' Lv.'))??[];
      assert(shown?.endsWith('Lv.'+unit.level+' 宝'+unit.np),JSON.stringify(displayed));
      if(fit) assert.equal(fit,'助战筛选下限 · Lv.'+unit.level+' · 宝'+unit.np);
    }
    substitute=created[0];
    ownIndex=substitute.servants.findIndex((n,i)=>n && i!==substitute.supportPlace-1);
    assert(ownIndex>=0);
    // Farming pause signals and bond caps are advisory for smart planning.
    const capped=cases.opts.profile.battleServants.find(s=>s.name===substitute.servants[ownIndex]);
    const low=cases.opts.profile.battleServants.find(s=>s!==capped);
    Object.assign(capped,{bond:15,bondCap:15});
    Object.assign(low,{bond:9,rarity:4});
    cases.raw.servants[low.name].rarity=4;
    pause=true;
    await page.reload({waitUntil:'domcontentloaded'});
    await visit();
    assert.equal(await forms.count(),0);
    assert.equal(await page.locator('.sm-alert').filter({hasText:'已避开暂停队伍'}).count(),0);
    assert.match(await page.locator('.sm-empty').innerText(),/不按羁绊筛选从者.*刷本仍执行/);
    await page.getByLabel('普通编队',{exact:true}).selectOption('7');
    await pick.selectOption(names[5]); await pick.selectOption(names[6]);
    await page.getByText('礼装、COST 与模拟时长',{exact:true}).click();
    await page.getByLabel('搜索时长').selectOption('3');
    await button('开始模拟').click();
    await page.locator('.sm-plan').first().waitFor({timeout:15000});
    assert(!((await page.locator('.sm-overview').innerText()).includes('常规避开')));
    const planned=page.locator('.sm-plan').filter({has:page.locator('.sm-bond-note')})
      .filter({has:page.getByRole('button',{name:'准备单场'})}).first();
    const note=await planned.locator('.sm-bond-note').innerText();
    assert(note.includes(capped.name) && note.includes(low.name));
    assert.match(note,/15\s*绊/);
    assert.match(note,/9\s*绊/);
    assert.equal(await page.locator('.sm-overview button').count(),1);
    assert.equal(created.length,3);
    assert.match(await planned.locator('.sm-gear').innerText({timeout:2500}),/迦勒底午餐时光.*10%/);
    assert.equal(await planned.locator('.sm-ce').filter({hasText:lunch.name}).count(),1);
    await checkLayout();
    await planned.getByRole('button',{name:'另存到流程'}).click();
    await page.waitForURL(/#\/flow$/);
    assert.equal(created.length,4);
    assert(created[3].servants.includes(capped.name) && created[3].servants.includes(low.name));
    assert(!created[3].eraReviewRequired);
    assert.equal(created[3].editParty,true);
    assert.equal(created[3].party,7);
    assert(created[3].ces.includes(lunch.name));
    assert.equal(created[3].ces[created[3].supportPlace-1],null);
    assert.doesNotMatch(created[3].name,/^待复核/);
    await idle();
    await visit();
    wrongBatch=true;
    await button('重读资料').click();
    await page.locator('.sm-alert').filter({hasText:'快照未确认'}).waitFor();
    wrongBatch=false;
    wrongAccount=true;
    await button('重读资料').click();
    await page.getByRole('alert').filter({hasText:'不匹配'}).waitFor();
    assert(await button('开始模拟').isDisabled());
    assert(calls.includes('era.plan.check'));
    await idle();
    if(process.env.SMART_TRACE) console.log([...new Set(calls)]);
    assert.deepEqual(errors,[]);
    console.log('OK headless smart UI: quest, borrowed DPS/helper, Black Grail, scan constraints, panel ATK, expanded plans, cancellation, worker, native validation, save to flow, rotation draft, advisory bond notes, account isolation. No device commands.');
  } catch(e) {
    await shot(page,'error');
    console.error(errors,calls.slice(-15), (await page.locator('body').innerText()).slice(-650));
    throw e;
  } finally { await browser.close(); }
}
main().catch((e)=>{console.error(e);process.exitCode=1;}).finally(()=>child.stdin.end('quit\n'));
