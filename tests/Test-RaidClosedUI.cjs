// Only the main-window dialog and an in-memory worker. All requests are intercepted.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const ui = path.resolve(__dirname, '..', '_internal', 'ui');
const origin = 'http://oort.invalid';
const index = fs.readFileSync(path.join(ui, 'index.html'), 'utf8');
const imports = index.match(/<script type="importmap">[\s\S]*?<\/script>/)[0];
const styles = index.match(/<link rel="stylesheet" href="\/ui\/styles\/[\w.-]+">/g).join('');
const running = {status:'running'};
const closed = {status:'failed', error:{key:'task.error.quest.closed', detail:'not for display'}};

async function check(browser, {lang='zh-Hans', initial=null, pending=false, enabled=false, late=false, old=false}) {
  const page = await browser.newPage({serviceWorkers:'block', viewport:{width:375,height:620}});
  page.setDefaultTimeout(4000);
  const errors=[];
  let reads=0, answer, heard;
  const queried=new Promise(resolve=>heard=resolve);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const request=route.request(), url=new URL(request.url());
    if (url.origin===origin && url.pathname==='/')
      return route.fulfill({contentType:'text/html',body:'<!doctype html><html data-theme="dark">'+styles+imports+'<main></main></html>'});
    if (url.origin===origin && /^\/ui\/[\w./-]+\.(js|json|css)$/.test(url.pathname)) {
      const file = path.resolve(ui, url.pathname.slice(4));
      assert.ok(file.startsWith(ui+path.sep));
      return route.fulfill({path:file,contentType:file.endsWith('.css')?'text/css':file.endsWith('.js')?'application/javascript':'application/json'});
    }
    if (url.origin===origin && url.pathname==='/api/era.raid.closed') {
      assert.equal(request.method(),'POST');
      assert.deepEqual(request.postDataJSON(),{});
      reads++;
      heard();
      if (late) await new Promise(r=>answer=r);
      return route.fulfill({status:old?404:200,json:{pending}});
    }
    errors.push(request.url());
    return route.abort();
  });
  await page.goto(origin+'/#/run');
  await page.evaluate(async ({lang,initial,enabled})=>{
    const {render,h}=await import('preact');
    await import('@preact/signals');
    const {store,i18n}=await import('/ui/core/app.js');
    const {EndPopup}=await import('/ui/components/endpopup.js');
    const {failureKey}=await import('/ui/components/sortie/log.js');
    await i18n.use(lang);
    window.popups=0;
    window.pywebview={api:{frameless:()=>true,popup:()=>{window.popups++;return true;}}};
    window.publish=(task)=>{
      store.state.value={settings:{endPopup:enabled},devices:[{id:'sample',task}]};
      return failureKey(task);
    };
    window.publish(initial);
    render(h(EndPopup,{}),document.querySelector('main'));
    window.settled=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,0))));
    await window.settled();
  },{lang,initial,enabled});
  const settle=()=>page.evaluate(()=>window.settled());
  const publish=task=>page.evaluate(t=>window.publish(t),task);
  const dialog=page.locator('dialog[open]');
  const messages=JSON.parse(fs.readFileSync(path.join(ui,'i18n',lang+'.json'),'utf8'));
  const dismiss=async()=>{
    await dialog.waitFor();
    assert.equal(await dialog.count(),1);
    for (const theme of ['dark','light']) {
      const view=await dialog.evaluate((el,theme)=>{
        document.documentElement.dataset.theme=theme;
        const outer=getComputedStyle(el), native=getComputedStyle(el,'::backdrop');
        const veil=getComputedStyle(el.querySelector('.backdrop'));
        return {background:outer.backgroundColor,shadow:outer.boxShadow,radius:outer.borderRadius,
          native:native.backgroundColor,filter:native.backdropFilter,veil:veil.backgroundColor};
      },theme);
      assert.equal(view.background,'rgba(0, 0, 0, 0)');
      assert.equal(view.shadow,'none');
      assert.equal(view.radius,'0px');
      assert.equal(view.native,'rgba(0, 0, 0, 0)');
      assert.equal(view.filter,'none');
      assert.match(view.veil,/^rgba\(.+, 0\.\d+\)$/);
    }
    assert.equal(await dialog.locator('.modal-title').textContent(),messages['popup.raidClosed']);
    assert.equal(await dialog.locator('.ask-text').textContent(),messages['popup.raidManual']);
    assert.equal(await dialog.getByRole('button').count(),1);
    await dialog.getByRole('button',{name:messages['popup.ack'],exact:true}).click();
    await dialog.waitFor({state:'hidden'});
  };
  if (initial===running) {
    assert.equal(reads,0);
  } else {
    let timer;
    try {
      await Promise.race([queried,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('missing idle check')),4000))]);
    } finally {clearTimeout(timer);}
    assert.equal(reads,1);
    if (late) {await publish(running);answer();}
    if (pending && !late && !old) await dismiss();
  }
  await settle();
  assert.equal(await dialog.count(),0);
  await publish(running);
  assert.equal(await publish(closed),null);
  await dismiss();
  await publish(closed);
  await publish({status:'stopped',ended:'quest.closed'});
  await settle();
  assert.equal(await dialog.count(),0);
  await publish(running);
  await publish({status:'failed',ended:'quest.closed'});
  await dismiss();
  assert.equal(await page.evaluate(()=>window.popups),0);
  assert.ok(await publish({status:'failed',ended:'battle.timeout',error:{key:'task.error.battle.timeout',detail:'quest.closed'}}));
  assert.equal(await dialog.count(),0);
  assert.equal(reads,initial===running?0:1);
  assert.deepEqual(errors,[]);
  await page.close();
}

async function main() {
  const {raidClosed}=await import('../_internal/ui/core/alert.js');
  for (const row of [null, {...closed,status:'running'}, {status:'stopped'},
      {status:'failed',ended:'box.paused'}, {status:'failed',error:{detail:'quest.closed'}}])
    assert.equal(raidClosed(row),false);
  assert.ok(raidClosed(closed));
  const exe=process.env.CHROME_PATH;
  const browser=await chromium.launch({headless:true,executablePath:exe||undefined,
    args:['--disable-default-apps','--disable-background-networking']});
  try {
    await check(browser,{initial:running,enabled:true});
    await check(browser,{initial:closed});
    await check(browser,{lang:'zh-Hant',pending:true});
    await check(browser,{lang:'en',pending:true,old:true});
    await check(browser,{pending:true,late:true});
    console.log('OK one raid dialog in the main window, three languages, idle launch, late and duplicate events, no game actions.');
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
