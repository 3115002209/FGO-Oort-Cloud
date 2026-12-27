// Isolated checkpoint summaries only. No app, browser, device or local profile.
const assert = require('node:assert/strict');

(async () => {
  const { inventoryPaused, inventoryReport, latestInventoryReport } =
    await import('../_internal/ui/core/inventory-report.js');
  const { endText } = await import('../_internal/ui/core/alert.js');
  const fs = require('node:fs');
  const path = require('node:path');
  for (const lang of ['zh-Hans','zh-Hant','en']) {
    const texts = JSON.parse(fs.readFileSync(path.join(__dirname, '../_internal/ui/i18n', lang + '.json'), 'utf8'));
    const popup = ended => endText({task:{status:'failed',ended,error:{key:'task.error.'+ended}}}, k=>texts[k]);
    assert.ok(texts['run.pausedTitle']);
    assert.equal(popup('box.paused').title, texts['run.pausedTitle']);
    assert.ok(popup('box.paused').text.includes(texts['task.error.box.paused']));
    assert.equal(popup('box.budget').title, texts['run.pausedTitle']);
    assert.ok(texts['task.error.box.budget']);
    assert.notEqual(texts['task.error.box.budget'], texts['task.error.box.paused']);
    assert.ok(popup('box.budget').text.includes(texts['task.error.box.budget']));
    assert.equal(popup('box.stuck').title, texts['run.failTitle']);
    assert.equal(popup('box.enhanceTimeout').title, texts['run.failTitle']);
    assert.equal(popup('prepare').title, texts['run.failStartTitle']);
  }
  const inventory = Object.freeze({ held:1002, limit:1000 });
  const base = Object.freeze({ mode:'rotation', device:'demo', status:'failed', ended:'box',
    runs:6, times:10, remaining:4, canResume:false, inventory });
  const report = change => inventoryReport({ ...base, ...change });
  for (const ended of ['box', 'box.paused', 'box.budget', 'box.enhanceTimeout']) {
    const row = Object.freeze({ ...base, ended });
    const view = inventoryReport(row);
    assert.match(view.progress, /已完成 6 \/ 10 场 · 剩余 4 场/);
    assert.match(view.capacity, /1002\/1000.*腾出 3 格/);
    assert.match(view.next, /总场次设为 4 场.*手动出击/);
    assert.equal(inventoryPaused(row), ['box.paused','box.budget'].includes(ended));
    assert.equal(row.canResume, false);
    assert.ok(Object.values(view).every(value => typeof value==='string'));
  }
  assert.match(report({ended:'box.paused'}).title, /按战后设置暂停/);
  const budget = report({ended:'box.budget',inventory:null});
  assert.match(budget.title, /种火或圣杯.*每日额度不足/);
  assert.match(budget.capacity, /当前这批未提交.*先核对当天的养成记录和仓库空位/);
  assert.doesNotMatch(budget.capacity, /当时持有|腾出|未消耗/);
  assert.match(report({ended:'box.budget'}).capacity, /当前这批未提交.*仓库空位.*1002\/1000/);
  assert.equal(inventoryPaused({ended:'box.budget',status:'stopped'}),true);
  for (const status of ['done','running','interrupted']) {
    assert.equal(inventoryPaused({ended:'box.budget',status}),false);
    assert.equal(report({ended:'box.budget',status}),null);
  }
  assert.match(report({ended:'box.enhanceTimeout'}).title, /重试 3 次/);
  assert.match(report({inventory:{held:500,limit:500}}).capacity, /腾出 1 格/);
  for(const inventory of [null,undefined,{held:9,limit:10},{held:'1002',limit:1000},
      {held:1001.5,limit:1000},{held:2,limit:0},{held:100,limit:20},{held:10000,limit:1000},{held:NaN,limit:1},{limit:2}]) {
    assert.match(report({inventory}).capacity, /核对仓库空位/);
  }
  assert.match(report({mode:'queue'}).next,/各队场次/);
  assert.match(report({mode:'single'}).next,/将场次设为 4 场/);
  assert.match(report({times:0,remaining:null}).progress,/未设总场次/);
  assert.match(report({runs:10,remaining:0}).next,/无需再次出击/);
  assert.doesNotMatch(report({remaining:7}).next,/设为/);
  for(const change of [{ended:'other'}, {ended:'bond.care'}, {status:'running'}, {status:'done'}]) {
    assert.equal(report(change),null);
  }
  const active='demo-account';
  const summary = {careAccount:active,recovery:{ready:true,records:[base]}};
  const device = {id:base.device};
  const latest = (s=summary,a=active,d=device) => latestInventoryReport(s,a,d);
  assert.deepEqual(latest(),inventoryReport(base));
  assert.deepEqual(latest(summary,active,null),inventoryReport(base));
  assert.equal(latest(summary,'other'),null);
  assert.equal(latest(summary,active,{id:'other'}),null);
  assert.equal(latest({...summary,recovery:{ready:false,records:[base]}}),null);
  for(const status of ['preparing','running','stopping']) {
    assert.equal(latest(summary,active,{...device,task:{status}}),null);
  }
  const done={...base,status:'done',ended:'done'};
  assert.equal(latest({...summary,recovery:{ready:true,records:[done,base]}}),null);
  console.log('OK inventory reports, remaining counts, pause reasons, device and account isolation.');
})().catch(error => {console.error(error);process.exitCode=1;});
