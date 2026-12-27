// Run with node tests/Test-Workflow.cjs after preparing the local runtime.
// Use local Playwright (or NODE_PATH), and Chrome from CHROME_PATH or the normal install.
// Preview.py supplies an isolated loopback server, disposable accounts and one synthetic team.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {existsSync} = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const {chromium} = require('playwright');
const root = path.resolve(__dirname,'..');

async function run(page,url) {
  const origin = new URL(url).origin;
  const calls = [], errors = [];
  const allowed = new Set(['state','resources.table','settings.update','teams.read','teams.save','teams.create',
    'era.status','era.plan.check','era.care.preview','era.care','accounts.create','accounts.switch']);
  const requests = name => calls.filter(c => c.name === name);
  let account,failNext,race=false;
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.context().route('**/*',async route=>{
    const req = route.request(),u = new URL(req.url());
    if (u.origin !== origin) { errors.push('External request blocked');return route.abort(); }
    if (!u.pathname.startsWith('/api/')) return route.continue();
    const name = u.pathname.slice(5);
    if (!allowed.has(name)) { errors.push('Unexpected command blocked: '+name);return route.abort(); }
    const args = req.postData() ? req.postDataJSON() : {};
    calls.push({name,args});
    if(name === 'state') {
      const state = await (await route.fetch()).json();
      if(state.devices.length || !state.accounts.activeId) { errors.push('Invalid preview');return route.abort(); }
      account ??= state.accounts.activeId;
      return route.fulfill({json:state});
    }
    if (name === failNext) {
      failNext = undefined;
      return route.fulfill({status:409,json:{error:'error.api.args',detail:'演习拒绝'}});
    }
    if (name==='era.care'&&race) {
      // A legacy writer commits after the editor's final read and before its CAS.
      race=false;
      const other=await route.fetch({postData:{expectedAccount:account,post:{at15:'suggest'}}});
      if(!other.ok())errors.push('Competing write failed');
    }
    return route.continue();
  });
  const entry = page.locator('.wf-page');
  const button = name => entry.getByRole('button',{name,exact:true});
  const click = name => button(name).click();
  const field = name => entry.getByLabel(name,{exact:true});
  const select = (name,value) => field(name).selectOption(value);
  const node = id => entry.locator('[data-node="'+id+'"]');
  const pressed = async (locator,value=true) => assert.equal(await locator.getAttribute('aria-pressed'),String(value));
  const trace = entry.locator('.wf-result');
  const output = async text => trace.filter({hasText:text}).waitFor();
  // Simulate a reload request without actually dismissing the embedded web view.
  const unloadGuard = value => page.waitForFunction(expected=>
    !window.dispatchEvent(new Event('beforeunload',{cancelable:true}))===expected,value);
  const api = (name,args={})=>page.evaluate(async ({name,args})=>
    (await import('/ui/core/api.js')).call(name,args),{name,args});
  // UI-only busy state. No device is ever registered with the preview server.
  const busy = on=>page.evaluate(async on=>{
    const {store}=await import('/ui/core/app.js');
    const devices=on ? [{id:'flow-busy',kind:'demo',name:'演习',status:'connected',task:{status:'running',runs:0}}] : [];
    store.state.value={...store.state.peek(),devices};
  },on);
  const response = async (name,action) => {
    const [r] = await Promise.all([page.waitForResponse(r=>r.url() === origin+'/api/'+name),action()]);
    assert(r.ok(),name+' failed: '+r.status());
    return r.json();
  };
  const layout = async () => {
    const bad = await entry.evaluate(el=>[el,...el.querySelectorAll('.wf-bar,.wf-body,.wf-stage,.wf-tools,.wf-aside,.wf-section,.wf-form,.wf-row')]
      .filter(e=>e.scrollWidth>e.clientWidth+2||e.clientWidth<1).map(e=>[e.className,e.clientWidth,e.scrollWidth]));
    assert.deepEqual(bad,[],'Horizontal overflow or collapsed controls at '+page.viewportSize().width+' px '+JSON.stringify(bad));
  };
  const visited = async ids => {
    assert.deepEqual((await entry.locator('.wf-node.visited').evaluateAll(ns=>ns.map(n=>n.dataset.node))).sort(),[...ids].sort());
    assert.equal(await entry.locator('.wf-paper g.lit').count(),ids.length-1);
  };
  const tools = async () => {
    const percent = async () => parseInt(await entry.locator('.wf-tools span').innerText());
    const initial = await percent();
    await click('放大');assert.equal(await percent(),initial+10);
    await click('缩小');assert.equal(await percent(),initial);
    await click('全图');assert((await percent())<=125);
    await click('重排');
    const start = node('start'), pos = async ()=>start.evaluate(el=>[el.offsetLeft,el.offsetTop]);
    const link = ()=>entry.locator('.wf-paper g path').first().getAttribute('d');
    const old = await pos(), oldLink = await link();
    const box = await start.boundingBox();
    await page.mouse.move(box.x+28,box.y+26);
    await page.mouse.down();
    await page.mouse.move(box.x+66,box.y+53,{steps:6});
    await page.mouse.up();
    await pressed(start);
    const moved = await pos();
    assert(moved[0]>old[0]+15 && moved[1]>old[1]+12);
    assert.notEqual(await link(),oldLink);
    await click('重排');assert.deepEqual(await pos(),old);assert.equal(await link(),oldLink);
  };
  try {
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await page.locator('.en-rail').waitFor();
    await page.evaluate(()=>{location.hash='#/flow';});
    await node('turn-0-0').waitFor();
    assert(account);
    const original = await field('流程队伍').inputValue();
    await pressed(button('战斗流程'));
    await layout();await tools();
    assert.match(await node('defeat').innerText(),/禁用令咒和圣晶石续关/);
    await node('turn-0-0').click();
    assert(await entry.locator('.tf-undo').isDisabled());
    const add = async type => { await select('新增操作类型',type);await click('＋ 加入操作'); };
    await add('skill');
    await select('释放者','2');await select('技能序号','3');await select('目标','1');
    await add('swap');await select('换下','3');await select('换上','2');
    await add('master');
    const steps = entry.locator('.wf-step');
    await steps.last().getByTitle('上移').click();
    assert.match(await steps.nth(1).innerText(),/御主技能/);
    await steps.nth(1).getByTitle('删除操作').click();
    assert.equal(await steps.count(),2);
    await select('出卡 1','2');await select('出卡 3','1');await select('补卡规则','goal:charge');
    await click('＋ 分支');await select('手牌条件','colour:buster:2');
    await add('enemy');await select('敌人','3');
    await click('默认');assert.equal(await steps.count(),2);
    await click('分支 1');assert.equal(await steps.count(),3);
    await click('＋ 分支');await pressed(button('分支 2'));
    await click('移除分支');assert.equal(await button('分支 2').count(),0);
    await click('＋ 后续回合');await pressed(node('turn-0-1'));
    await select('出卡 1','3');await click('＋ 下一波');await pressed(node('turn-1-0'));
    await select('出卡 1','1');
    await click('删波');assert.equal(await node('turn-1-0').count(),0);
    await entry.locator('.tf-undo').click();await node('turn-1-0').waitFor();
    assert.equal(requests('teams.save').length,0);
    failNext='era.plan.check';
    await click('试跑战斗');await output('演习拒绝');
    await select('模拟发牌','buster');
    await click('试跑战斗');await output(/分支 1.*换人 3 ⇄ 5.*选敌 3.*2 宝具.*普攻.*1 宝具/);
    await visited(['start','turn-0-0','clear-0','turn-1-0','clear-1','end']);
    await select('模拟发牌','quick');await select('战斗情境','extra');
    assert.equal(await trace.innerText(),'');
    await click('试跑战斗');await output('第 1 波 · 第 3 回合（重复）');
    assert.doesNotMatch(await trace.innerText(),/分支 1|选敌 3/);
    assert.equal(await trace.locator('div').count(),5);
    await select('战斗情境','defeat');
    await click('试跑战斗');await output('战败后停止');await visited(['start','defeat']);
    await page.locator('.en-mode button').nth(1).click();
    await page.locator('html[data-theme=dark]').waitFor();
    await page.setViewportSize({width:930,height:590});
    await node('turn-0-0').click();await click('分支 1');await layout();
    await busy(true);
    assert(await button('＋ 加入操作').isDisabled());
    assert(await entry.locator('.tf-state .primary').isDisabled());
    assert(await button('试跑战斗').isEnabled());
    await busy(false);
    await response('teams.save',()=>entry.locator('.tf-state .primary').click());
    await entry.locator('.tf-state.is-saved').waitFor();
    const saved = (await api('teams.read',{file:original})).data, waves=saved.plan.waves;
    assert.deepEqual(waves.map(w=>w.turns.length),[2,1]);
    const turn = waves[0].turns[0];
    assert.deepEqual(turn.do,[{skill:[2,3],target:1},{master:3,swap:[3,2]}]);
    assert.deepEqual(turn.chain,[2,'card',1]);assert.equal(turn.cards,'goal:charge');
    assert.deepEqual(turn.branches[0].if,{cards:'colour:buster:2'});
    assert.deepEqual(turn.branches[0].do,[...turn.do,{enemy:3}]);
    assert.deepEqual(saved.run,{times:1,apples:[],stop:{bondMax:true}});
    await field('新队伍名').fill('演习副本');
    await response('teams.create',()=>click('另存'));
    await node('start').filter({hasText:'演习副本'}).waitFor();
    assert.deepEqual(requests('teams.create')[0].args.data.plan,saved.plan);
    const pending=await api('teams.create',{name:'待复核 · 演习',data:{...saved,eraReviewRequired:true,eraSortieWarnings:['需要核对助战礼装']}});
    await select('流程队伍',pending.file);
    await node('start').filter({hasText:'待复核'}).waitFor();
    const approval=entry.getByRole('checkbox',{name:/已复核/});
    await field('新队伍名').fill('复核完成');
    assert.match(await entry.locator('.wf-aside > .wf-section').first().innerText(),/保存队伍 · 复核后另存/);
    assert(await button('另存').isEnabled());
    assert(await button('准备试打').isEnabled());
    await approval.check();assert(await button('复核并另存').isEnabled());
    await select('出卡 1','3');
    assert(!(await approval.isChecked()));assert.equal(await button('复核并另存').count(),0);
    await approval.check();
    const approved=await response('teams.create',()=>click('复核并另存'));
    await node('start').filter({hasText:'复核完成'}).waitFor();
    assert.equal((await api('teams.read',{file:pending.file})).data.eraReviewRequired,true);
    assert.equal((await api('teams.read',{file:approved.file})).data.eraReviewRequired,undefined);
    assert.deepEqual((await api('teams.read',{file:pending.file})).data.eraSortieWarnings,['需要核对助战礼装']);
    assert.equal((await api('teams.read',{file:approved.file})).data.eraSortieWarnings,undefined);
    const failed=await api('teams.create',{name:'模拟未通过 · 演习',data:{...saved,eraSimulationFailed:true}});
    await select('流程队伍',failed.file);
    await node('start').filter({hasText:'模拟未通过'}).waitFor();
    assert.equal(await entry.getByRole('checkbox',{name:/已复核/}).count(),0);
    assert.equal(await button('复核并另存').count(),0);
    const failedText=await entry.locator('.wf-save').innerText();
    assert.match(failedText,/模拟未通过/);
    assert.match(failedText,/伤害不足.*确认风险后试打/);
    assert(await button('准备试打').isEnabled());
    await field('新队伍名').fill('保留提示的试打队伍');
    const retry=await response('teams.create',()=>click('另存'));
    assert.equal((await api('teams.read',{file:retry.file})).data.eraSimulationFailed,true);
    await node('start').filter({hasText:'保留提示的试打队伍'}).waitFor();
    await select('流程队伍',original);
    await node('start').filter({hasText:'演示队伍'}).waitFor();
    await node('end').click();await click('查看战后处理 →');
    await pressed(button('战后处理'));
    await node('nine').waitFor();await layout();await tools();
    const scenario = async(key,action,reason,ids)=>{
      await select('战后情境',key);
      const result=await response('era.care.preview',()=>click('试跑战后'));
      assert.equal(result.action,action);
      assert.match(result.reason,reason);
      await output(result.reason);await visited(ids);
    };
    const {post:defaults,careRevision}=await api('era.status');
    assert.match(careRevision,/^[a-f0-9]{64}$/);
    const first=['start','at15'], second=[...first,'nine'], third=[...second,'cap'];
    await scenario('nine','replace',/4 星.*9/,[...second,'nine-act']);
    await click('暂停并提示换人');await pressed(button('暂停并提示换人'));
    await click('撤销');await pressed(button('自动更换后排'));
    await click('暂停并提示换人');await click('重置');await pressed(button('自动更换后排'));
    assert(await button('保存规则').isDisabled());
    await click('暂停并提示换人');
    await scenario('nine','suggest',/建议换人/,[...second,'nine-act']);
    const auto = '自动更换后排';
    await click(auto);await pressed(button(auto));
    await scenario('nine','replace',/本次出击.*未到 9 绊.*羁绊最高.*暂停/,[...second,'nine-act']);
    assert.match(await node('nine-act').innerText(),/高羁绊优先/);
    assert.match(await entry.locator('.wf-aside').innerText(),/COST、识别模板、同名从者和羁绊上限/);
    await layout();
    await click('撤销');await pressed(button('暂停并提示换人'));
    await click(auto);
    await scenario('at15','allow',/15/,[...first,'at15-act']);
    await node('at15').click();await click(auto);
    await scenario('at15','replace',/15/,[...first,'at15-act']);
    await click('暂停');await scenario('at15','pause',/15/,[...first,'at15-act']);
    await node('cap-act').click();await click('核对后使用梦火');
    await scenario('cap','lantern',/使用梦火/,[...third,'cap-act']);
    await scenario('unknown','pause',/不使用梦火/,['start']);
    await scenario('friend','continue',/助战/,['start','friend']);
    await scenario('normal','continue',/未达到/,[...third,'box','end']);
    await node('box').click();await click('检查主本并喂种火');
    const grails=entry.getByRole('checkbox',{name:/五星.*圣杯/});
    await grails.check();
    await scenario('box','feed',/喂种火/,[...third,'box','box-act']);
    await output(/宝具、等级、羁绊.*100 级/);
    await layout();
    await click('战斗流程');await node('turn-0-0').waitFor();
    await unloadGuard(true);
    assert.equal(await entry.locator('.wf-canvas').count(),1);
    assert.equal(requests('era.care').length,0);
    await click('战后处理');
    await pressed(node('box'));
    assert.equal(await field('战后情境').inputValue(),'box');
    assert(await grails.isChecked());
    await click('撤销');assert(!(await grails.isChecked()));
    await grails.check();
    await busy(true);
    await entry.getByText('任务进行中，仅可试跑。').waitFor();
    assert(await button('保存规则').isDisabled());
    assert(await button('试跑战后').isEnabled());
    await busy(false);
    await entry.getByText('任务进行中，仅可试跑。').waitFor({state:'hidden'});
    assert.equal(requests('era.care').length,0);
    failNext='era.care';await click('保存规则');await output('演习拒绝');
    assert.deepEqual((await api('era.status')).post,defaults);
    const policy=await response('era.care',()=>click('保存规则'));
    const expected={box:'feed',cap:'lantern',nine:'replace',at15:'pause'};
    assert.deepEqual(requests('era.care').at(-1).args,{expectedAccount:account,expectedRevision:careRevision,post:expected,grails:true});
    assert.deepEqual(policy.post,expected);
    assert.notEqual(policy.careRevision,careRevision);
    assert.deepEqual(policy.switches,{grails:true,lanterns:true,embers:true});
    await entry.locator('.wf-primary:disabled').filter({hasText:'保存规则'}).waitFor();
    await unloadGuard(false);
    await page.reload({waitUntil:'domcontentloaded'});
    await click('战后处理');
    await node('box').click();assert(await grails.isChecked());
    await node('nine').click();await pressed(button(auto));
    await click('暂停');
    assert(await button('保存规则').isEnabled());
    const other=(await api('accounts.create',{name:'演习乙',server:'CH'})).account.id;
    const switchAccount=async(id,boxTitle)=>{
      await api('accounts.switch',{id});
      await node('box-act').filter({hasText:boxTitle}).waitFor();
      assert(await button('保存规则').isDisabled());
      assert(await button('撤销').isDisabled());
      const now=await api('era.status');assert.equal(now.careAccount,id);
      return now;
    };
    const fresh=await switchAccount(other,'沿用满仓偏好');
    assert.deepEqual(fresh.post,defaults);
    assert.deepEqual(fresh.switches,{grails:false,lanterns:false,embers:false});
    await unloadGuard(false);
    await node('nine').click();await pressed(button(auto));
    const again=await switchAccount(account,'检查主本并喂种火');
    assert.deepEqual(again.post,expected);
    await node('nine').click();await pressed(button(auto));
    assert.equal(requests('era.care').length,2);
    const conflict=entry.getByText('设置已在其他页面更改，请重置后再编辑。',{exact:true});
    await click('暂停');await click('战斗流程');
    await api('era.care',{expectedAccount:account,post:{at15:'suggest'}});
    await click('战后处理');await conflict.waitFor();
    assert(await button('保存规则').isDisabled());
    await click('重置');await unloadGuard(false);
    assert.match(await node('at15-act').innerText(),/提示换人/);
    await click('暂停');
    await api('era.care',{expectedAccount:account,post:{at15:'pause'}});
    await click('保存规则');await conflict.waitFor();
    assert.equal(requests('era.care').length,4,'stale draft overwrote a newer setting');
    assert.deepEqual((await api('era.status')).post,expected);
    await click('重置');await click('暂停');
    await click('战斗流程');await unloadGuard(true);
    await api('accounts.switch',{id:other});await unloadGuard(false);
    await click('战后处理');
    await node('box-act').filter({hasText:'沿用满仓偏好'}).waitFor();
    assert(await button('撤销').isDisabled());
    await switchAccount(account,'检查主本并喂种火');
    await pressed(button(auto));
    await click('暂停');race=true;
    const [rejected]=await Promise.all([page.waitForResponse(r=>r.url()===origin+'/api/era.care'),click('保存规则')]);
    assert.equal(rejected.status(),409);
    assert.equal(race,false);
    await conflict.waitFor();
    assert(await button('保存规则').isDisabled());
    assert.deepEqual((await api('era.status')).post,{...expected,at15:'suggest'});
    await click('重置');await unloadGuard(false);
    await page.setViewportSize({width:760,height:560});
    await layout();
    await click('战斗流程');await node('turn-0-0').waitFor();await layout();
    const locked=await api('teams.create',{name:'枪柱α·双斯卡蒂·助战剑美杜莎',data:saved});
    await select('流程队伍',locked.file);
    await entry.locator('.wf-warn').filter({hasText:'专用队伍已锁定'}).waitFor();
    assert(await button('＋ 加入操作').isDisabled());
    assert.equal(await button('另存').count(),0);
    assert.equal(await field('战斗情境').locator('option[value=extra]').count(),0);
    assert.deepEqual(errors,[]);
    console.log('OK workflow UI: battle and post-battle canvases, drag, zoom, branches, swap, NP, turn and wave editing, undo, native validation, save, seven scenarios, reload, errors and account switch. No devices.');
  } catch(err) {
    console.error(errors,calls.slice(-15).map(c=>c.name),(await page.locator('body').innerText()).slice(-660));
    throw err;
  }
}

async function main(){
  const child=spawn(path.join(root,'runtime','python.exe'),['-I','-B','-S','-X','utf8',path.join(__dirname,'Preview.py')],{cwd:root,windowsHide:true});
  child.stderr.pipe(process.stderr);
  let browser;
  const timer=setTimeout(()=>child.kill(),30000);
  try {
    let url;
    for await (const line of readline.createInterface({input:child.stdout})) {
      if (/^http:\/\/127\.0\.0\.1:\d+\//.test(line)) { url=line;break; }
    }
    assert(url,'Preview.py did not provide a loopback server');
    clearTimeout(timer);
    const exe=process.env.CHROME_PATH||path.join(process.env.ProgramFiles||'C:/Program Files','Google','Chrome','Application','chrome.exe');
    browser=await chromium.launch({headless:true,executablePath:existsSync(exe)?exe:undefined,
      args:['--disable-default-apps','--disable-background-networking']});
    const page=await browser.newPage({viewport:{width:1440,height:878},locale:'zh-CN',serviceWorkers:'block'});
    await run(page,url);
  } finally {
    clearTimeout(timer);
    try { await browser?.close(); }
    finally { if (child.stdin.writable) child.stdin.end('quit\n'); }
  }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
