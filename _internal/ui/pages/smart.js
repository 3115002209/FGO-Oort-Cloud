import { useEffect, useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { store, toast } from '../core/app.js';
import { chosenTeam, currentDevice } from '../core/current.js';
import { artUrl, servantOf, table } from '../core/resources.js';
import { createTeam, openTeam, unsavedTeam } from '../core/teamfile.js';
import { applyRotation, queue, queueScope, sortie } from '../core/sortie.js';
import { suggestTeams } from '../core/smart/index.js';
import { gearEffect, slotName } from '../core/smart/bond-gear.js';
import { boardText, executable, loanKey, meetsBoards, observation, observedSearch, scoreValue } from '../core/smart/observed.js';
import { rotationPlans } from '../core/smart/rotation.js';
import { BLACK_GRAIL as blackGrail, snapshotMatches } from '../core/smart/prepare.js';
import { cardOwnerOf,cardColourOf,cardCritStateOf,simCeAt } from '../core/team.js';
import { inspectMayall, mayallOpening } from '../core/smart/mechanics.js';
import { isPillarQuest, pillarMinN, pillarKey, detectedPillarCut } from '../core/sim/pillar.js';
import { QuestDialog, shortText, questClass, questName } from '../components/quest.js';
import { RaidMap, isRaidAlpha } from '../components/raid-map.js';
import { Icon } from '../components/icons.js';
import { useSummary } from './era.js';

function importTime(profile) {
  const at = new Date(profile?.battleAt || profile?.dump?.at || '');
  return Number.isFinite(at.getTime()) ? at.toLocaleString('zh-CN', {
    month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false,
  }) : '';
}
const fmt = (n) => Number(n).toLocaleString('zh-CN');
const running = (state) => state.devices?.some((d) => ['preparing', 'running', 'stopping'].includes(d.task?.status));
const single = () => ({ times: 1, apples: [], teapot: false, leftoverAp: false, stormpod: false });
const accountOf = (state) => state.accounts?.accounts?.find((a) => a.id === state.accounts.activeId);
const sourceKey = (state, summary) => JSON.stringify([
  state.accounts?.activeId, accountOf(state)?.server, accountOf(state)?.lastImport?.at, state.roster?.meta?.importedAt,
  summary?.careAccount, summary?.snapshot?.at, summary?.snapshot?.revision, summary?.snapshot?.ready,
  summary?.replacementTeam, summary?.replacementSlots,
  summary?.bond15?.accountId, summary?.bond15?.server, summary?.bond15?.names,
]);
const sameQuest = (a, b) => Boolean(a?.id && a.id === b?.id && (!a.war || !b.war || a.war === b.war));
const passed = plan=>plan.damagePass && !plan.failed && !plan.team?.eraSimulationFailed;
const canPrepare = executable;
const specialCEs = [blackGrail, { name: '万华镜', id: 9400340 }];
const firstPlans = 5;
const defaultLoan = (pillar=false) => ({
  supports:[], supportRole:'auto', loan:null, panelAtk:'', level:pillar?100:90, np:1,
  pillar, minClass:0, minGrand:0,
  thresholds:{}, manualRanks:false, autoDealerRank:true,
  autoSupportCe:!pillar, supportCe:'', ceLevel:1, ceMlb:false, fou:0, loanBond:0, mana:0,
});
const rankGroup = role=>role==='helper'?'helper':'dealer';
function preferredRanks(o) {
  const group=rankGroup(o.supportRole), saved=o.thresholds[group];
  const level=saved?.level ?? 90;
  return {level:o.grand?Math.max(100,level):level, np:saved?.np ?? 1};
}
const fixedRanks = o=>Boolean(o.loan || o.panelAtk || (o.supports.length &&
  (o.manualRanks || o.supportCe || o.fou || o.loanBond || o.mana)));
const npLabel = n=>'宝'+'一二三四五'[n-1];
const meetsThreshold = (row, min)=>row.level>=min.level && row.np>=min.np;
const loanCe = (value) => Number.isSafeInteger(value?.id) && value.id>0 && value.id<100000000 &&
  typeof value.name==='string' && value.name.length>0 && value.name.length<=140 &&
  !/[\\/\u0000-\u001f]/.test(value.name) ? {name:value.name,id:value.id} : null;
const loanDetail = r=>[
  r.ce ? r.ce.name+' · '+(r.ceMlb===true?'满破':r.ceMlb===false?'未满破':'满破未知') : '',
  r.bondType ? (r.bondType==='np50'?'连结 NP50':'羁绊原效')+(r.bondCe?.ceMlb===true?'':'（未计）') : '',
  r.attackBonus ? '攻击 +'+r.attackBonus+'%' : '',
  r.classScore!=null || r.grandScore!=null ? boardText(r) : '',
].filter(Boolean).join(' · ');
const ico = (name, size = 16) => html`<${Icon} name=${name} size=${size}/>`;

function replacement(summary, teams) {
  if (summary?.phase !== 'stopped' || !summary.replacementTeam || !summary.replacementSlots?.length) return null;
  const matches = teams.filter((t) => summary.replacementTeam === t.name && summary.replacementSlots.every((s) =>
    Number.isInteger(s.place) && s.place >= 1 && s.place <= 6 && s.place !== t.supportPlace &&
    typeof s.name === 'string' && s.name && t.servants?.[s.place - 1] === s.name));
  return matches.length === 1 ? matches[0] : null;
}

function Lineup({ team, lib }) {
  return html`<div class="sm-units">${team.servants.map((name, k) => {
    const info = servantOf(lib, name);
    const unit = team.sim.units[k];
    const sup = k + 1 === team.supportPlace;
    const ce = simCeAt(team,k);
    const grand = sup ? team.support?.grand : typeof team.ces?.[k]==='object' && team.ces[k];
    const {reward,bond,bondType}=grand || {};
    return html`<div class=${'sm-unit' + (sup ? ' is-support' : '')} key=${k} title=${[name, ce, reward, bond].filter(Boolean).join(' · ')}>
      <div>${info?.arts > 0 ? html`<img alt="" src=${artUrl(info,1)} />` : (name?.slice(0,1) ?? '—')}
        <small>${sup ? '助战' : k + 1}</small></div>
      <b>${name ?? '空位'}</b>
      <small>${unit ? 'Lv.' + unit.level + ' · 宝' + unit.np : '待编入'}</small>
      ${name && html`<small class="sm-ce" title=${ce || ''}>${grand?'通常 · ':''}${ce || (sup ? '未指定' : '空')}</small>`}
      ${grand && html`<small title=${reward || ''}>报酬 · ${reward || (sup?'未指定':'空')}</small>
        <small title=${bond || ''}>${bondType==='np50'?'连结50%':'羁绊'} · ${bond || (sup?'未指定':'空')}</small>`}
    </div>`;
  })}</div>`;
}

const cardRules = {'np-first':'宝具优先','brave-chain':'优先同一从者连击','colour:arts':'蓝卡优先',
  'colour:buster':'红卡优先','colour:quick':'绿卡优先',spread:'分散选卡',auto:'自动选卡'};
function cardLabel(card) {
  if (Number.isInteger(card)) return card+' 号宝具';
  const owner = cardOwnerOf(card);
  const colour = {arts:'蓝卡',buster:'红卡',quick:'绿卡'}[cardColourOf(card)] ?? '指令卡';
  return (owner?owner+' 号':'')+colour+(cardCritStateOf(card)==='stars'?'（暴击看集星）':'');
}

function Plan({ plan, lib, lock, runLock, save }) {
  const { team } = plan;
  const autoEligible = canPrepare(plan);
  const p = Math.round(plan.rate * 1000) / 10;
  const opening = inspectMayall(team);
  const blocked = !opening.ok || !passed(plan);
  const slot = team.supportPlace - 1;
  const unit = team.sim.units[slot];
  const ce = simCeAt(team,slot);
  const role = plan.borrowedDealer ? '借打手' : plan.loanRole==='helper' ? '借辅助' : '职责未确认';
  return html`<article class="en-card sm-plan">
    <div class="sm-row"><b class="sm-turns">${plan.turns}T</b>
      <strong class="sm-name">${plan.title.slice(plan.title.indexOf('·') + 1).trim()}</strong>
      <span class=${'sm-badge ' + (autoEligible ? 'pass' : 'warn')}>${plan.conditional && !blocked?'条件通过 · 须复核':plan.verdict}</span></div>
    <${Lineup} team=${team} lib=${lib}/>
    ${team.support?.servant && unit && html`<div class="sm-loan sm-loan-summary">
      <b>${role} · ${team.support.servant} Lv.${unit.level} 宝${unit.np}</b>
      ${plan.observed && html`<span>列表实读 · Lv.${plan.observed.level} 宝${plan.observed.np} · ${loanDetail(plan.observed)}</span>`}
      <span>${team.support.grand?'冠位':'普通'} · 第 ${team.supportPlace} 位${plan.borrowedMissing?' · 当前持有栏未收录':''}</span>
      <span>${ce ? ce+' Lv.'+(unit.ceLevel ?? 1)+(plan.supportCeUnknown?' 满破未知，按未满破计算':unit.ceMlb?' 满破':' 未满破') : '未计助战礼装'}</span>
      <span class=${'sm-badge '+(blocked || !autoEligible || plan.assumedSupportCe?'warn':'pass')}>
        ${blocked?'模拟未通过':plan.assumedSupportCe?'礼装试算 · 须复核':autoEligible?'可准备出击':'仅供复核'}</span>
    </div>`}
    ${plan.loanFit && unit && team.support?.servant && html`<div class="sm-rank-fit">
      <b>助战筛选下限 · Lv.${unit.level} · 宝${unit.np}</b>
      <span>已用该练度复算同一套指令${plan.loanFit.removedCe?'，无需指定通常礼装':''}。实战请核对其余条件。</span>
    </div>`}
    ${plan.bondGear?.added.length>0 && html`<div class="sm-gear">
      <b>自动配装 · 补齐 ${plan.bondGear.added.length} 张</b>
      <span>${plan.bondGear.added.map(e=>slotName(e)+'「'+e.name+'」'+gearEffect(e)).join('、')}</span>
      <span>COST ${plan.cost}</span>
    </div>`}
    ${plan.bondGear?.warning && html`<p class="sm-warning">${plan.bondGear.warning}</p>`}
    ${plan.bondNotes?.length>0 && html`<small class="sm-bond-note">羁绊参考 · ${plan.bondNotes.join('　')}</small>`}
    ${(plan.formNotes?.length>0 || plan.trialNotes?.length>0) && html`<div class="sm-requirements">
      ${plan.formNotes?.length>0 && html`<div><b>多形态从者 · 出击前请核对当前战斗外观和技能</b>${plan.formNotes.map(s=>html`<span>${s}</span>`)}</div>`}
      ${plan.trialNotes?.length>0 && html`<div><b>试算条件</b>${plan.trialNotes.map(s=>html`<span>${s}</span>`)}</div>`}
    </div>`}
    ${opening.first && html`<p class="sm-loan">第 ${opening.first.turn} 回合首个技能 · ${opening.first.place} 号位 ${opening.first.name}，其他从者的宝具封印至第 ${opening.through} 回合结束。</p>`}
    ${opening.errors.map((msg)=>html`<p class="sm-warning">${msg}</p>`)}
    <div class="sm-metrics">
      <div>${plan.deals} 组发牌清场率<b>${p}%</b></div><div>样例总伤害<b>${fmt(plan.damage)}</b>其中宝具 ${fmt(plan.npDamage ?? 0)}</div>
      <div>敌方剩余 HP<b>${fmt(plan.remainingHp)}</b></div><div>各波计划回合<b>${plan.waveTurns.join(' / ')}</b></div>
    </div>
    ${plan.turns>1 && html`<div class="sm-waves">${plan.waveTurns.map((turns,i)=>html`
      <span class=${i>=plan.reached?'pending':turns>1?'risk':''} key=${i}>第 ${i+1} 波 · ${turns}T
        ${i>=plan.reached?' · 未到达':turns>1?' · 核对生存':''}</span>`)}</div>`}
    ${[...new Set([...plan.warnings,...(plan.checkWarnings??[])])].map((w) => html`<p class="sm-warning">${w}</p>`)}
    ${plan.npWavesOnly && html`<small class="sm-legal">回放中每波首回合宝具清场，未给敌方留下行动回合。</small>`}
    <details><summary>${plan.source} · 展开充能和回合操作</summary>
      ${plan.details.map((s) => html`<p>${s}</p>`)}
      ${team.master && html`<p>御主礼装 · ${team.master.equip} Lv.${team.master.level}</p>`}
      ${team.plan.waves.map((wave,w) => wave.turns.map((turn,t) => {
        const actions = (turn.do ?? []).map((s) => {
          const aim = s.target ? '→' + s.target + '号' : '';
          if (s.skill) return s.skill[0] + '号技' + s.skill[1] + aim + (s.option?'（选项 '+s.option.pick+'）':'');
          if (s.swap) return '换人 ' + s.swap[0] + '↔' + (s.swap[1]+3);
          return s.master ? '御主技' + s.master + aim : '敌方' + s.enemy;
        });
        const cards = (turn.np ?? turn.chain ?? []).map(cardLabel);
        if (cards.length<3) cards.push(cardRules[turn.cards ?? 'np-first']);
        const skipped = plan.sampleTurns[w] == null || t >= plan.sampleTurns[w];
        const trace=plan.commandTrace?.[w]?.[t];
        return html`<p class=${skipped?'sm-unused':''}><b>${w+1} 波 ${t+1}T</b> · ${[...actions,...cards].join(' / ')}${skipped?'（样例未执行）':''}
          ${trace && html`<br/><small>选卡前 NP · ${trace.ready.join('% / ')}%</small>`}</p>`;
      }))}
    </details>
    <footer class="sm-row">
      <button class="sm-btn" disabled=${!!lock} title=${lock}
        onClick=${() => save([plan],'flow')}>${ico('swords')} 另存到流程</button>
      <button class="sm-btn primary" disabled=${!!runLock} title=${runLock}
        onClick=${() => save([plan],'run')}>${autoEligible && !blocked?'准备单场':'准备试打'} ${ico('next',14)}</button>
      ${(blocked || !autoEligible) && html`<strong class="sm-hard-stop">${blocked?'模拟未通过，可能无法清场。':'部分条件待核对。'}出击前会再次提示。</strong>`}
    </footer>
  </article>`;
}

function SmartSession({ summary, accountId, server, revision }) {
  const state = store.state.value;
  const lib = table(server, !!state.resources?.ok);
  const teams = (state.teams ?? []).filter((t) => !t.error && t.server === server);
  const stopped = replacement(summary, teams);
  const initial = stopped ?? teams.find((t) => t.file === chosenTeam.value && t.quest?.id) ?? teams.find((t) => t.quest?.id);
  const [quest, setQuest] = useState(initial?.quest ?? null);
  const [dialog, setDialog] = useState(false);
  const [profile, setProfile] = useState(null);
  const [seen, setSeen] = useState(null);
  const scanner = useRef(null);
  const [load, setLoad] = useState(0);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [formChoices, setFormChoices] = useState([]);
  const [expanded, setExpanded] = useState(false);
  const [progress, setProgress] = useState(null);
  const [saving, setSaving] = useState(false);
  const [options, setOptions] = useState({
    ...defaultLoan(isPillarQuest(initial?.quest)), onlyMissing:false, masterLevel:1, ce: '', grand:isPillarQuest(initial?.quest),
    seconds:12, protectBond:false, autoBondGear:true, grandBondMode:'initial', gearParty:0, pillarCut:null, master:'', cost:'', presets:true, battleForms:{},
  });
  const life = useRef(null);
  const search = useRef(null);
  const writing = useRef(false);
  const roster = state.roster?.servants?.[server] ?? {};
  const detected = detectedPillarCut(profile,quest);
  const tier = options.pillarCut ?? detected ?? pillarMinN(quest);
  const previewTier = isPillarQuest(quest) && (detected===null || tier!==detected);
  const source = teams.filter((t) => sameQuest(t.quest,quest));
  const own = profile?.battleServants ?? profile?.servants;
  const catalog = Object.keys(lib?.servants ?? {});
  const byId = new Map(catalog.map((n)=>[Number(lib.servants[n][0]),n]));
  const held = new Set([...(Array.isArray(own)?own:Object.keys(roster)), ...(profile?.servants ?? [])].map((s)=>{
    const name = typeof s==='string' ? s : s?.name;
    return byId.get(Number(s?.id)) || lib?.aliases?.[name] || name;
  }));
  const available = catalog.filter((n)=>!options.supports.includes(n) && (!options.onlyMissing || !held.has(n)))
    .sort((a,b)=>Number(held.has(a))-Number(held.has(b)));
  const count = Array.isArray(own) ? own.length : Object.keys(roster).length;
  const ready = snapshotMatches(profile,summary?.snapshot) && accountId === summary?.careAccount && accountId === profile?.accountId;
  const equipped = (profile?.battleCes ?? profile?.ces ?? []).filter((c) => c.n && !c.storage);
  const supportCes = [...new Map([...specialCEs, ...(profile?.ces ?? []), options.loan?.ce].filter(Boolean)
    .map((ce) => [ce.name,ce])).values()];
  const selectedSupportCe = supportCes.find(c=>c.name===options.supportCe);
  // Scan broadly. The search worker starts at its ceiling, then replays
  // the commands at lower ranks. Only an audited plan sets the sortie floor.
  const fitLocked=Boolean(options.loan || options.panelAtk || options.supportCe);
  const autoDealerRank=options.supportRole!=='helper' && !fitLocked && options.autoDealerRank &&
    !options.manualRanks && !options.thresholds.dealer;
  const compareGrail = options.autoSupportCe && !options.supportCe && !options.loan && !options.panelAtk &&
    options.supportRole!=='helper';
  const cap = state.settings?.costLimit ?? profile?.account?.costMax ?? '';
  const busy = Boolean(progress || saving || seen?.pending);
  const reason = !profile ? '等待本机持有栏数据。' : !count ? '请先在「用户数据」导入从者。' :
    !lib ? '从者资料尚未加载，请检查数据资源。' : !quest?.id ? '请先选择有战斗数据的关卡。' :
    options.grand && options.level < 100 ? '冠位助战等级须至少为 100。' :
    options.panelAtk && (!/^[1-9]\d{0,4}$/.test(options.panelAtk) || +options.panelAtk>50000) ?
      '助战面板 ATK 应为 1 至 50000 的整数，不确定时请留空。' :
    options.cost && (!Number.isInteger(+options.cost) || +options.cost < 1 || +options.cost > 500) ? 'COST 上限应为 1 至 500。' : '';
  const lock = busy ? '正在处理…' : running(state) ? '当前出击仍在运行，可继续模拟。请在结束后另存。' : '';
  const scope = queueScope();
  const runLock = lock || (!scope || currentDevice.value?.status !== 'connected' ? '需要连接设备才能准备单场或轮换。可先另存到流程。' :
    queue.value.length ? '现有队列会保留。请先在「出击」检查队列。' : '');
  const plans = result?.plans ?? [];
  const cleared = plans.filter(passed);
  const conditionalCount = cleared.filter(p=>p.conditional).length;
  const visiblePlans = expanded ? plans : plans.slice(0,firstPlans);
  // Only offer a rotation of teams the user can currently inspect.
  const rotation = rotationPlans(visiblePlans,previewTier);

  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    const { signal } = controller;
    setProfile(null); setError(''); setResult(null); setFormChoices([]);
    setOptions(o=>({...o,battleForms:{}}));
    call('userdata.get', {refresh:false}, {signal,timeout:20000}).then((p) => {
      if (signal.aborted) return;
      if (!p || (p.accountId && accountId !== p.accountId) || (p.dump?.server && p.dump.server !== server))
        throw new Error('持有栏与当前账号不匹配，请更新导入。');
      setProfile(p);
    }).catch((e) => {
      if (!signal.aborted) setError(e?.key ? '无法读取当前账号的本地资料，请在「用户数据」检查导入。' : e.message);
    });
    return () => { controller.abort(); search.current?.abort(); scanner.current?.abort(); };
  }, [load]);

  const device=currentDevice.value;
  const canRead=server==='CH' && device?.status==='connected' && !device.busy && !device.route && !running(state);
  const visible=canRead && seen?.device===device.id && seen.quest===quest?.id && seen.load===load ? seen : null;
  useEffect(()=>{
    if (!visible && seen) {
      if (scanner.current) setProgress(null);
      scanner.current?.abort(); scanner.current=null;
      setSeen(null);
    }
    setOptions(o=>o.panelAtk ? {...o,panelAtk:''} : o);
    if (options.loan && (!canRead || options.loan.device!==device?.id || options.loan.load!==load ||
        options.loan.quest!==quest?.id)) {
      setOptions(o=>({...o,...defaultLoan(o.pillar),supportRole:o.supportRole,thresholds:o.thresholds,...preferredRanks(o)}));
      setResult(null);
    }
  }, [device?.id,canRead,quest?.id,load]);
  const matchesCe=(r)=>!options.supportCe || (r.ce && r.ce.id===selectedSupportCe?.id && (!options.ceMlb || r.ceMlb===true));
  const eligible=(r)=>meetsBoards(r,options) && (!options.onlyMissing || !held.has(r.name)) && matchesCe(r) && (!options.grand || r.grand)
    && (!options.supports.length || options.supports.includes(r.name));
  // A manual pick changes the next simulation, never the threshold used by
  // the scan that found it. Only level and NP can be relaxed for previews.
  const candidates=(visible?.rows ?? []).filter(eligible)
    .sort((a,b)=>b.level-a.level || b.np-a.np || Number(b.grand)-Number(a.grand) || Number(held.has(a.name))-Number(held.has(b.name)));
  const loans=candidates.filter(r=>meetsThreshold(r,visible));
  const alternatives=candidates.filter(r=>!meetsThreshold(r,visible));
  const bundles=new Map();
  for (const r of loans) {
    const key=loanKey(r);
    if (!bundles.has(key)) bundles.set(key,[]);
    bundles.get(key).push(r);
  }
  const groups=[...bundles.values()].filter(g=>g.length>1);
  const loanButton=r=>html`<button type="button" key=${r.name+loanKey(r)} class="sm-btn" disabled=${busy}
    title=${r.bondCe ? '羁绊礼装 · '+r.bondCe.name : ''}
    onClick=${()=>applyLoan([r])}>${r.name} · Lv.${r.level} 宝${r.np}${r.grand?' · 冠位':''}${loanDetail(r) && ' · '+loanDetail(r)}</button>`;
  function applyLoan(rows) {
    const r=rows[0];
    if (busy || !visible || !rows.every(x=>eligible(x) && loanKey(x)===loanKey(r))) return;
    const bondCes=Object.fromEntries(rows.filter(x=>x.bondCe && x.bondType).map(x=>[x.name,x.bondCe]));
    // Even a row without readable equipment is a specific support. It is
    // never permission to invent a Black Grail for that support.
    const loan={device:device.id,quest:quest?.id,load,ce:r.ce,rows,
      ceMlbKnown:!r.ce || r.ceMlb!==null,grandBond:r.bondType,bondCes,detail:loanDetail(r),bondFloor:r.bondFloor};
    edit({supports:rows.map(x=>x.name),np:r.np,level:r.level,grand:r.grand,supportCe:r.ce?.name ?? '',
      loan,autoSupportCe:false,ceLevel:options.supportCe?options.ceLevel:1,ceMlb:r.ceMlb===true,
      fou:0,loanBond:r.bondFloor ?? 0,mana:0});
  }
  function stopInspect() {
    scanner.current?.abort(); scanner.current=null;
    setProgress(null);
    setSeen(s=>s && ({...s,pending:false,cursor:null,note:'已停止，列表未确认。'}));
  }
  async function inspect(mode) {
    const resume=mode==='resume', scan=mode!=='page', compare=mode==='damage';
    if (!canRead || busy || !lib || scanner.current || (resume && !visible?.cursor) || (compare && reason)) return;
    const controller=new AbortController();
    scanner.current=controller;
    const live=()=>{
      const d=currentDevice.peek(), s=store.state.peek();
      return scanner.current===controller && !controller.signal.aborted && d?.id===device.id &&
        d.status==='connected' && !d.busy && !d.route && !running(s) && s.accounts?.activeId===accountId &&
        (location.hash==='#/smart' || location.hash==='#smart');
    };
    let view=resume ? {...visible} : {device:device.id,quest:quest?.id,load,scan,level:options.level,np:options.np,
      steps:-1,rows:[],count:0,unknown:0};
    const show=(note,pending=false,cursor=null)=>{
      if (live()) setSeen({...view,note,pending,cursor});
    };
    let cursor=resume ? visible.cursor : null;
    // Count distinct supports, not several plans or builds for one core.
    // A single explicitly named support has no eligible alternative.
    const target=options.supports.length===1 ? 1 : 2;
    let found=0;
    if (compare) { setResult(null); setExpanded(false); setError(''); }
    show(scan?'正在查找…':'正在读取…',true);
    try {
      const batch=compare ? observedSearch(await inputs(controller.signal),
        {call,signal:controller.signal,onProgress:v=>{if(live()) setProgress(v);}},suggestTeams) : null;
      while (live()) {
        const page=await call(scan?'era.support.scan':'era.support.page',{id:device.id,...(!scan?{equipment:true}:{}),...(cursor?{cursor}:{})},
          {signal:controller.signal,timeout:12000});
        if (!live()) return;
        const detail={
          cursor:'翻页凭据已失效。',expired:'停留超过 60 秒，请重新查找。',ownership:'账号、设备或任务已变化。',
          tab:'助战职阶已切换。',screen:'请在助战列表显示技能并静止。',loading:'游戏仍在加载。',
          motion:'列表位置已改变。',cards:'助战头像或练度已变化。',rail:'滚动条位置无法核对。',
          portrait:'复读后头像仍不一致。',level:'复读后等级无法核对。',np:'复读后宝具无法核对。',
          skills:'复读后技能无法核对。',grand:'复读后冠位标志不一致。',
          rows:'完整行位置无法核对。',unstable:'重读时列表仍在移动。',driver:'向下查找需要 MuMu。',
          timeout:'翻页后未能等到画面静止。',after:'翻页后未能确认相同职阶的列表。',gap:'相邻两屏可能漏行。',
          top:'已到底，起点未确认在顶部。',bottom:'列表停止移动，未确认底部。',limit:'已达单次扫描上限。',
        }[page?.reason];
        const stop={screen:'请打开助战列表，切到技能显示并静止后再试。',busy:'设备忙，请稍后再试。',
          changed:'画面或设备已变化，请重新读取。',server:'请切换到国服账号。'}[page?.state];
        if (stop || (page?.state==='uncertain' && !page.rows?.length))
          return show((detail || stop || '无法核对当前页。')+'列表未确认。');
        if (!Array.isArray(page?.rows) || (scan ? !['more','done','uncertain'].includes(page.state) ||
            page.steps!==view.steps+1 || (cursor && (page.tab!==view.tab || page.top!==view.top)) : page.state!=='ok'))
          return show('无法核对当前页，列表未确认。');
        const rows=view.rows.slice();
        let count=view.count, unknown=view.unknown;
        for (const r of page.rows) {
          if (r?.partial!==false) continue;
          count++;
          if (!catalog.includes(r.name) || !Number.isInteger(r.level) || r.level<1 || r.level>120 ||
              !Number.isInteger(r.np) || r.np<1 || r.np>5 || typeof r.grand!=='boolean' ||
              !Array.isArray(r.skills) || r.skills.length!==3 || r.skills.some(n=>!Number.isInteger(n) || n<1 || n>10)) {
            unknown++; continue;
          }
          if (!r.skills.every(n=>n===10) || (r.grand && r.level<100)) continue;
          const {name,level,np,grand}=r;
          const ce=loanCe(r.ce), ceMlb=ce && typeof r.ceMlb==='boolean' ? r.ceMlb : null;
          const bound=grand && loanCe(r.bondCe);
          const bondCe=bound && Number(lib.servants[name][0])===r.bondCe.owner
            ? {...bound,owner:r.bondCe.owner,ceMlb:typeof r.bondCe.ceMlb==='boolean'?r.bondCe.ceMlb:null} : null;
          const bondType=bondCe && ['initial','np50'].includes(r.bondType)?r.bondType:null;
          const attackBonus=[20,40,60,75,90,100].includes(r.attackBonus) ? r.attackBonus : null;
          const bondFloor=pillarKey(quest) && attackBonus && Number.isInteger(r.pillarBondFloor) &&
            r.pillarBondFloor>=5 && r.pillarBondFloor<=10 ? r.pillarBondFloor : null;
          const candidate={name,level,np,grand,ce,ceMlb,bondCe,bondType,attackBonus,bondFloor,
            classScore:scoreValue(r.classScore,62),grandScore:grand ? scoreValue(r.grandScore,16) : null};
          if (!rows.some(x=>x.name===name && loanKey(x)===loanKey(candidate))) rows.push(candidate);
        }
        view={...view,steps:scan?page.steps:0,tab:page.tab,top:page.top,rows,count,unknown};
        if (!scan) return show(rows.length?'仅读取当前页。':'当前页未读到可用的完整行。');
        if (batch) {
          const matches=rows.filter(r=>eligible(r) && meetsThreshold(r,view));
          if (matches.length) {
            show('正在按实读助战逐一试算…',true);
            const data=await batch(matches);
            if (!live()) return;
            showResult(data); setProgress(null);
            found=data.stats.oneTurn;
          }
        }
        if (page.state==='uncertain') return show((detail || '无法核对当前页。')+'列表未确认。');
        if (page.state==='done' && page.top===true && page.bottom===true && page.coverage==='continuous')
          return show(unknown?'已扫到底，部分行未确认。':'已从顶部连续扫到底。');
        if (page.state!=='more' || page.coverage!=='checking' || !/^[a-f0-9]{24}$/.test(page.cursor) ||
            page.cursor===cursor || page.steps>=84) return show('未能确认列表完整性，请从顶部重试。');
        cursor=page.cursor;
        if (batch && found>=target) return show(target===1?'已找到指定助战的 1T 方案。':'已找到多名通过 1T 试算的助战。',false,cursor);
        if (!batch && !resume && rows.some(r=>eligible(r) && meetsThreshold(r,view))) return show('尚未扫到底。',false,cursor);
        show(found?'已显示首个 1T 方案，正在找备用助战。停止查找会保留已完成的方案。':
          resume?'正在扫到底…':'正在向下查找…',true);
        // Yield between calls so cancellation cannot start another gesture.
        await new Promise(resolve=>setTimeout(resolve,100));
      }
    } catch (e) {
      if (compare && live()) setError(e?.key?'助战战斗资料未能完整读取。':e.message);
      show('读取中断，列表未确认。');
    } finally {
      if (scanner.current===controller) {
        if (!live() && !controller.signal.aborted) setSeen(null);
        scanner.current=null; setProgress(null);
        controller.abort();
      }
    }
  }
  function edit(patch) {
    if (busy) return;
    // Generic minimums belong to the role. Explicit stats on a specific
    // support stay with that support and don't change future searches.
    if (patch.autoDealerRank===true && !('loan' in patch)) {
      const thresholds={...options.thresholds};
      delete thresholds.dealer;
      patch={...patch,thresholds,manualRanks:false,level:options.grand?100:90,np:1};
    } else if (!('loan' in patch) && ('level' in patch || 'np' in patch)) {
      if (options.supports.length) patch={...patch,manualRanks:true};
      else {
        const group=rankGroup(options.supportRole);
        patch={...patch,thresholds:{...options.thresholds,[group]:{...options.thresholds[group],...patch}}};
      }
    }
    // Removing members from a scanned group doesn't change the evidence
    // for the remaining members. Adding a different support does.
    const changedCore=patch.supports && (!patch.supports.length || patch.supports.some(n=>!options.supports.includes(n)));
    if (options.loan && !('loan' in patch) && (changedCore || 'grand' in patch))
      patch={loan:null,supportCe:'',autoSupportCe:!options.pillar,loanBond:0,...patch};
    if (patch.grand===false) patch={...patch,minGrand:0};
    if (options.loan && !('loan' in patch) && ('supportCe' in patch || 'ceMlb' in patch))
      patch={loan:null,loanBond:0,...patch};
    if ('supportCe' in patch) patch={ceLevel:1,ceMlb:false,...patch};
    if (['supports','grand','level','np','loan','supportCe','ceMlb','ceLevel','mana','fou','loanBond','onlyMissing','pillarCut']
        .some(k=>k in patch)) patch={...patch,panelAtk:''};
    if (changedCore) patch={...patch,manualRanks:false};
    if (!patch.loan && !('level' in patch || 'np' in patch) && (changedCore || 'grand' in patch || 'supportRole' in patch)) {
      const next={...options,...patch};
      if (!fixedRanks(next)) patch={...patch,...preferredRanks(next)};
    }
    if (!patch.loan && ('level' in patch || 'np' in patch))
      setSeen(s=>s && ({...s,level:patch.level ?? options.level,np:patch.np ?? options.np}));
    setResult(null); setError(''); setOptions((old) => ({...old,...patch}));
  }
  function pick(q, previewCut = null) {
    setDialog(false); setSeen(null); setQuest(q);
    const pillar=isPillarQuest(q);
    const defaults={...defaultLoan(pillar),supportRole:options.supportRole,grand:pillar};
    edit({...(pillar!==options.pillar || options.loan ? {...defaults,...preferredRanks(defaults)}:{}),
      grand:pillar,gearParty:0,pillarCut:previewCut});
  }
  function chooseForm(name,value) {
    const battleForms={...options.battleForms};
    if (value==='') delete battleForms[name];
    else battleForms[name]=Number(value);
    edit({battleForms});
  }
  async function inputs(signal) {
      const templates = [];
      if (options.presets) {
        for (const t of source.slice(0,10)) {
          const {data} = await call('teams.read',{file:t.file},{signal,timeout:5000});
          templates.push(data);
        }
      }
      const sup = selectedSupportCe;
      const selected = equipped.find((c) => c.name === options.ce);
      const row=options.supports.length===1 && options.loan?.rows?.find(r=>r.name===options.supports[0]);
      return {
        server, quest, roster, profile, table:lib, profileReady:ready, snapshot:summary.snapshot,
        minClass:options.minClass, minGrand:options.minGrand,
        relaxObserved:autoDealerRank,
        expectedAccount:profile.accountId ? accountId : null,
        supports:options.supports.length ? options.supports : undefined,
        supportRole:options.supportRole, autoSupportCe:compareGrail, autoDealerRank, estimateSupport:true,
        helperRank:options.supportRole==='auto' && !options.loan && !options.panelAtk &&
          (autoDealerRank || !options.supports.length)
          ? preferredRanks({...options,supportRole:'helper'}) : null,
        excludeSupports:options.onlyMissing ? [...held] : [],
        protectBond:server==='CH' && options.protectBond,
        bond15:ready && summary?.bond15?.accountId===accountId && summary.bond15.server===server
          ? summary.bond15.names : [],
        supportSettings:{level:autoDealerRank?120:options.level,np:autoDealerRank?5:options.np,
          skills:[10,10,10],grand:options.grand,
          ...(row?observation(row):{}),
          grandBond:options.loan?.grandBond,bondCes:options.loan?.bondCes,ceMlbKnown:options.loan?.ceMlbKnown,
          ...(options.panelAtk && options.supports.length===1 ? {panelAtk:Number(options.panelAtk)}:{}),
          fou:options.fou,bond:options.loanBond,appends:[0,options.mana,0,0,0]},
        supportCe:sup ? {name:sup.name,id:sup.id,ceLevel:options.ceLevel,ceMlb:options.ceMlb} : null,ce:selected ?? null,
        // With no explicit choice, search every installed Mystic Code. The
        // former fallback only looked at masters of existing same-quest teams;
        // a clean account has none, so Order Change (换人服) was never passed
        // to the simulator and a borrowed DPS + own swap buffer was unsearchable.
        mcs: options.master ? [options.master] : Object.keys(lib?.masters ?? {}),
        masterLevels:options.master ? {[options.master]:options.masterLevel} : {},
        templates, seconds:options.seconds, battleForms:options.battleForms, autoBondGear:options.autoBondGear,
        grandBondMode:options.grandBondMode,
        pillarCut:tier, costMax:Number(options.cost || cap) || null,
        limit:options.supports.length && options.supports.length<=firstPlans ? firstPlans : 15,
      };
  }
  function showResult(data) {
        // The catalogue is discovered by the first replay. Keep it available
        // when editing clears that replay, including a fixed form at limit 0.
        if (data.battleForms?.length) {
          const forms=data.battleForms.filter(f=>held.has(f.name) && f.choices?.length).slice(0,5);
          setFormChoices(forms);
          setOptions(o=>({...o,battleForms:Object.fromEntries(forms
            .filter(f=>f.choices.some(c=>c.limit===o.battleForms[f.name]))
            .map(f=>[f.name,o.battleForms[f.name]]))}));
        }
        setResult({...data,bench:data.bench?.map((b)=>({...b,sourceName:source[b.index-1]?.name}))});
  }
  async function compute(compare=false) {
    if (busy || reason || search.current) return;
    const controller = new AbortController();
    const {signal} = controller;
    search.current = controller;
    setProgress({stage:'读取本地队伍',progress:0,checked:0}); setError(''); setResult(null); setExpanded(false);
    try {
      const base=await inputs(signal);
      const context={call,signal,onProgress:v=>{if(!signal.aborted)setProgress(v);}};
      const grouped=options.loan?.rows?.filter(r=>options.supports.includes(r.name));
      const rows=compare ? loans : grouped?.length>1 ? grouped : null;
      const data=rows ? await observedSearch(base,context,suggestTeams)(rows) : await suggestTeams(base,context);
      if (!signal.aborted) showResult(data);
    } catch (e) {
      if (!signal.aborted) setError(e.key ? '无法加载战斗资料，请检查关卡数据后重试。' : e.message);
    } finally {
      controller.abort();
      if (search.current === controller) { search.current = null; setProgress(null); }
    }
  }

  async function save(plans, mode) {
    if (writing.current || busy || (mode === 'flow' ? lock : runLock)) return;
    if (mode==='rotate' && (previewTier || plans.some((p)=>!inspectMayall(p.team).ok || !canPrepare(p)))) {
      setError('请按当前账号的决断档位重新模拟，并核对首个技能与宝具顺序。'); return;
    }
    writing.current = true;
    setSaving(true); setError('');
    const files = [];
    const signal = life.current.signal;
    const check = () => {
      const current = store.state.peek();
      if (signal.aborted || current.accounts?.activeId !== accountId) throw new Error('账号或导入资料已改变，请重新模拟。');
      if (running(current)) throw new Error('正在出击，请待任务结束后另存。');
      if (mode !== 'flow' && (!scope || scope !== queueScope() || currentDevice.peek()?.status !== 'connected' ||
          queue.peek().length || (mode==='rotate' && !plans.every(canPrepare))))
        throw new Error('设备、队列或方案状态已改变，请重新检查。');
      if (unsavedTeam()) throw new Error('当前队伍有未保存更改，请先在战斗页处理。');
    };
    try {
      check();
      const latest = await call('era.status', {}, {signal,timeout:5000});
      if (sourceKey(store.state.peek(),latest) !== revision ||
          (plans.some(canPrepare) && !snapshotMatches(profile,latest.snapshot)))
        throw new Error('羁绊或导入资料已变化，请刷新后重新模拟。');
      for (const plan of plans) {
        check();
        const opening=inspectMayall(plan.team);
        const eligible = !previewTier && opening.ok && canPrepare(plan);
        const title = (eligible ? '' : '待复核 · ') + plan.title;
        const data = {...plan.team,name:title,...(eligible ? {} : {eraReviewRequired:true})};
        if (!eligible) {
          delete data.supportProof;
          if (!passed(plan)) data.eraSimulationFailed=true;
          const notes=[...(plan.team.eraSortieWarnings ?? []),
            previewTier?'决断档位未核实或与当前账号不符，按 '+tier+' 档试算。':'',
            plan.remainingHp>0?'上次试算未清场，预计剩余 '+fmt(plan.remainingHp)+' HP。':'',
            ...(plan.warnings??[]),...(plan.formNotes??[]),...(plan.trialNotes??[])];
          const messages=[...new Set(notes.filter(x=>typeof x==='string' && x.trim()))];
          if (messages.length) data.eraSortieWarnings=messages;
        }
        if (server==='CH' && options.autoBondGear && plan.bondGear?.added.length && data.supportPlace) {
          const dest = data.party==='grand' || isPillarQuest(data.quest) ? 'grand' : options.gearParty;
          if (dest) Object.assign(data,{party:dest,editParty:true});
        }
        if (mode === 'rotate') files.push(await call('teams.create',{data,name:title}));
        else files.push({file:await createTeam(data,title),name:title});
      }
      check();
      if (mode !== 'flow') {
        if (mode === 'rotate') {
          await openTeam(files[0].file);
          check();
        }
        if (mode === 'rotate' && !applyRotation(files,{...single(),here:false},'hybrid'))
          throw new Error('本次轮换未能建立，请检查新建队伍。');
        sortie.value = single();
      }
      toast(mode === 'flow' ? '队伍副本已创建，请在流程中复核。' : '已准备 1 场，不补体力。请在出击页核对后开始。');
      location.hash = mode === 'flow' ? '#/flow' : '#/run';
    } catch (e) {
      if (!signal.aborted) setError((e.key ? '队伍另存失败，请核对数据。' : e.message) +
        (files.length ? ' 已保留 ' + files.length + ' 个新副本。' : ''));
    } finally {
      writing.current = false;
      if (!signal.aborted) setSaving(false);
    }
  }

  const select = (key,label,entries) => html`<label><span>${label}</span><select aria-label=${label} value=${options[key]}
    onChange=${(e)=>edit({[key]:typeof options[key]==='number' ? Number(e.currentTarget.value):e.currentTarget.value})}>
    ${entries.map(([v,text]) => html`<option key=${v} value=${v}>${text}</option>`)}</select></label>`;
  const threshold=(key,label,cap)=>select(key,label,Array.from({length:cap+1},(_,n)=>
    [n,n===0?'不限':n===cap?'满树 +'+n:'≥ +'+n]));
  return html`<section class="en-page sm-page">
    <header class="sm-row"><h1>智能组队</h1>
      <span class="sm-badge">${count} 名持有 · ${equipped.length} 种礼装</span>
      <a href="#/profile">用户数据 ${ico('next',13)}</a></header>
    <div class="sm-layout">
      <aside class="en-card sm-setup">
        <fieldset disabled=${busy}>
          <div class="sm-row"><h2>出击条件</h2><button class="sm-link" onClick=${()=>setLoad(load+1)}>重读资料</button></div>
          <button class="sm-btn sm-quest" title=${quest?.id ? shortText(quest) : '选择关卡'} onClick=${()=>setDialog(true)}>${ico('flag')}
            <span>${quest?.id ? (isPillarQuest(quest) ? questName(quest) || shortText(quest) : shortText(quest)) : '选择关卡'}</span>${ico('next',14)}</button>
          ${server==='CH' && isRaidAlpha(quest) && html`<small class="sm-raid-level">关卡推荐等级 120★★★ · 40 AP</small>`}
          ${server==='CH' && html`<${RaidMap} key=${load} device=${device} accountId=${accountId}
            canRead=${canRead} busy=${busy || dialog} profile=${profile} onPick=${pick}/>`}
          ${teams.some((t)=>t.quest?.id) && html`<label><span>沿用关卡</span><select value="" onChange=${(e)=>{
            const t=teams.find((x)=>x.file===e.currentTarget.value); if(t)pick(t.quest);
          }}><option value="">从本地队伍选择</option>
          ${teams.filter((t)=>t.quest?.id).map((t)=>html`<option key=${t.file} value=${t.file}>${t.name}</option>`)}</select></label>`}
          ${isPillarQuest(quest) && html`<label><span>决断档位</span>
            <select aria-label="决断档位" value=${options.pillarCut ?? 'auto'} onChange=${(e)=>edit({pillarCut:e.currentTarget.value==='auto'?null:Number(e.currentTarget.value)})}>
              <option value="auto">${detected==null?'自动 · 未确认':'自动 · '+detected+' / 7 棵'}</option>
              ${Array.from({length:8},(_,n)=>n).slice(pillarMinN(quest)).map((n)=>html`<option value=${n}>手动试算 · ${n} 棵</option>`)}
            </select></label>`}
          <label class="sm-check"><input type="checkbox" checked=${options.presets}
            onChange=${(e)=>edit({presets:e.currentTarget.checked})}/>复算同关队伍（${Math.min(10,source.length)}）</label>
          ${formChoices.length>0 && html`<div class="sm-battle-forms">
            <h2>战斗形态</h2>
            ${formChoices.map(({name,choices})=>html`<label key=${name}><span>${name}</span>
              <select aria-label=${name+' 的战斗形态'} value=${options.battleForms[name] ?? ''}
                title=${choices.find(c=>c.limit===options.battleForms[name])?.label ?? '自动比较'}
                onChange=${e=>chooseForm(name,e.currentTarget.value)}>
                <option value="">自动比较</option>
                ${choices.map(c=>html`<option key=${c.limit} value=${c.limit}>${c.label}</option>`)}
              </select>
            </label>`)}
            <small>更改形态后请重新模拟。手选形态仍需在出击前核对游戏中的战斗外观和技能。</small>
          </div>`}
          <hr/>
          <div class="sm-row"><h2>助战核心 <small>技能全 10</small></h2>
            <button type="button" class="sm-link" onClick=${()=>edit({...defaultLoan(isPillarQuest(quest)),level:options.grand?100:90})}>恢复自动助战</button></div>
          ${select('supportRole','助战职责',[['auto','自动比较打手和辅助'],['dealer','只借打手'],['helper','只借辅助']])}
          ${server==='CH' && html`<div class="sm-duo">${threshold('minClass','职阶树',62)}
            ${options.grand && threshold('minGrand','冠位树',16)}</div>
          <small class="sm-note">分值不限时，优先比较实际伤害。未识别的树不计加成，部分点亮只计可确认的效果。</small>`}
        </fieldset>
        ${canRead && html`<div class="sm-scan">
          <button class="sm-btn primary" type="button" disabled=${busy || !!reason}
            onClick=${()=>inspect('damage')}>按助战伤害找 1T</button>
          <small>先显示本屏结果，再向下找。找到两名不同的 1T 助战后停止翻页。只指定一名时找到即停。可随时停止，不刷新、不点选。</small>
          <div class="sm-scan-tools">
            <button class="sm-btn" type="button" disabled=${busy || !lib} onClick=${()=>inspect('page')}>读取当前助战页</button>
            <button class="sm-btn" type="button" disabled=${busy || !lib} onClick=${()=>inspect('find')}>查找 ${options.level} 级${npLabel(options.np)}</button>
          </div>
          <small>以下方等级和宝具为最低要求，技能须全 10。找到符合条件的助战后停止翻页，不刷新或选人。${options.supportCe && '须认出指定礼装'+(options.ceMlb?'和满破标记':'')+'才匹配。'}</small>
          ${visible && html`<small class="sm-scan-state" role="status">${visible.note}
            ${visible.steps>=0 && '已读 '+(visible.steps+1)+' 屏 · '+visible.count+' 行 · '+visible.level+' 级'+npLabel(visible.np)+'以上 · 匹配 '+loans.length+' 种'}
            ${alternatives.length>0 && ' · 备选 '+alternatives.length+' 种'}
            ${visible.unknown>0 && ' · '+visible.unknown+' 行信息不全'}</small>
            ${visible.pending && html`<button type="button" class="sm-btn" onClick=${stopInspect}>${visible.scan?'停止查找':'停止读取'}</button>`}
            ${visible.cursor && html`<button type="button" class="sm-btn" disabled=${busy} onClick=${()=>inspect('resume')}>继续扫到底</button>`}
            ${loans.length>0 && html`<button type="button" class="sm-btn" disabled=${busy || !!reason}
              onClick=${()=>compute(true)}>比较已读助战（${loans.length}）</button>`}
            ${candidates.length>0 && html`<small>也可点选单行，按该行的练度、双树和已识别礼装试算。</small>`}
            ${loans.length>0 && html`<div class="sm-loans">
                ${groups.map(g=>html`<button type="button" class="sm-btn" key=${'group'+loanKey(g[0])} disabled=${busy} onClick=${()=>applyLoan(g)}>
                  一起套用 ${g.length} 名 · ${g[0].grand?'冠位':'普通'} ${g[0].level} ${npLabel(g[0].np)}${loanDetail(g[0]) && ' · '+loanDetail(g[0])}</button>`)}
                ${loans.map(loanButton)}
              </div>`}
            ${alternatives.length>0 && html`<details class="sm-lower">
              <summary>未达筛选条件 · 仅供手动试算（${alternatives.length}）</summary>
              <div class="sm-alternatives">${alternatives.map(loanButton)}</div>
            </details>`}`}
        </div>`}
        <fieldset disabled=${busy}>
          <label class="sm-check"><input type="checkbox" checked=${options.onlyMissing}
            onChange=${(e)=>edit({onlyMissing:e.currentTarget.checked,supports:e.currentTarget.checked
              ? options.supports.filter((n)=>!held.has(n)) : options.supports})}/>只借未持有的从者</label>
          <select aria-label="添加助战核心" value="" onChange=${(e)=>{
            const n=e.currentTarget.value; if(n)edit({supports:[...options.supports,n]});
          }}><option value="">${options.supports.length ? '继续添加助战…' : '自动查找，也可指定多名…'}</option>
          ${available.map((n)=>html`<option key=${n} value=${n}>${n}${!held.has(n)?' · 未持有':''}</option>`)}</select>
          ${!options.supports.length&&html`<small class="sm-note">${options.supportRole==='helper'?'由自有从者主攻。':'可借未持有的打手，由自有从者增伤、充能和换人。'}自动搜索覆盖常用候选。</small>`}
          ${options.supports.length>0 && html`<div class="sm-chips">${options.supports.map((n)=>html`<button
            aria-label=${'移除'+n} onClick=${()=>edit({supports:options.supports.filter((x)=>x!==n)})}>${n} ×</button>`)}</div>`}
          ${options.supportRole!=='helper' && html`<label class="sm-check">
            <input type="checkbox" aria-label="按伤害降低打手门槛" checked=${autoDealerRank} disabled=${fitLocked}
              onChange=${e=>edit({autoDealerRank:e.currentTarget.checked})}/>按伤害降低打手门槛</label>`}
          <div class="sm-duo sm-loan-ranks">
            ${select('level','助战等级',[...new Set([120,110,100,90,options.level])].map((v)=>[v,v]))}
            ${select('np','宝具',[5,4,3,2,1].map((v)=>[v,v]))}
          </div>
          <small class="sm-note sm-rank-note">${autoDealerRank?
            '列表从所示下限开始查找。组队会试算不同等级和宝具，出击按方案标明的门槛找人。手动改练度可固定下限。':
            fitLocked?'沿用实读练度或手动条件，不自动降低要求。':
            fixedRanks(options)?'切换职责会保留当前助战的练度。':
            options.supportRole==='helper'?'辅助默认普通 90 级、冠位 100 级，宝具 1。':
            '按所选练度模拟和筛选，辅助的下限单独保留。'}</small>
          <label class="sm-ce-choice"><span>助战礼装</span>
            <select aria-label="助战礼装" value=${options.autoSupportCe?'@auto':options.supportCe} onChange=${e=>{
              const value=e.currentTarget.value;
              edit({autoSupportCe:value==='@auto',supportCe:value==='@auto'?'':value});
            }}>
              <option value="@auto">自动比较黑杯与无礼装</option>
              <option value="">不指定（不试黑杯）</option>
              ${supportCes.map(c=>html`<option key=${c.name} value=${c.name}>${c.name}</option>`)}
            </select>
          </label>
          ${options.autoSupportCe && html`<small class="sm-note">${compareGrail?'仅借打手时试算 Lv.1 未满破黑杯，实际助战需复核。':
            options.panelAtk?'已填写面板 ATK，不再试算黑杯。':'只借辅助时不试算黑杯。'}</small>`}
          ${options.loan && html`<small class="sm-note">画面识别 · ${options.loan.detail || '礼装未识别，未计加成'}。
            ${options.loan.bondFloor && '柱子战加伤对应至少 '+options.loan.bondFloor+' 绊，'+
              (options.loan.bondFloor===options.loanBond?'按下限试算。':'已改用手动设置。')}
            ${options.loan.ce && '礼装按 Lv.'+options.ceLevel+' 试算，满破未知时不计满破效果。'}</small>`}
          <details class="sm-extra"><summary>核对助战练度</summary>
            ${select('fou','攻击芙芙',[[0,'不计'],[1000,'+1000'],[2000,'+2000']])}
            ${select('loanBond','助战羁绊',Array.from({length:16},(_,i)=>[i,i?i+' 绊':'不计']))}
            ${select('mana','魔力装填',[[0,'不计'],[1,'Lv.1'],[10,'Lv.10']])}
            ${options.supportCe && html`<label class="sm-check"><input type="checkbox" checked=${options.ceMlb}
              onChange=${e=>edit({ceMlb:e.currentTarget.checked,ceLevel:1})}/>助战礼装满破</label>
              ${select('ceLevel','礼装等级',(options.ceMlb?[1,20,40,60,80,100]:[1,20]).map(v=>[v,v]))}`}
            ${options.supports.length===1 && html`<label><span>助战面板 ATK</span>
              <input type="text" inputmode="numeric" value=${options.panelAtk} placeholder="选填，例如 21000"
                onInput=${e=>edit({panelAtk:e.currentTarget.value.trim()})}/></label>
              <small>填游戏队伍确认页中的总攻击力，已包含礼装和芙芙。仅用于当前助战试算，不推断星盘，换人后需重新核对。</small>`}
            <small>只填写已确认的数据。未识别的练度不计加成。</small>
          </details>
          ${(isPillarQuest(quest) || options.grand) && html`<label class="sm-check"><input type="checkbox" checked=${options.grand}
            onChange=${(e)=>edit({grand:e.currentTarget.checked})}/>要求冠位助战</label>`}
          ${server==='CH' && html`<label class="sm-check"><input type="checkbox" checked=${options.protectBond}
            onChange=${e=>edit({protectBond:e.currentTarget.checked})}/>优先避开满绊和低星九绊</label>
            ${options.protectBond && html`<small class="sm-note">仅筛选自有从者。没有可靠 1T 时，可复算已确认 15 绊的五星从者。</small>`}`}
          ${server==='CH' && html`<label class="sm-check"><input type="checkbox" checked=${options.autoBondGear}
            onChange=${e=>edit({autoBondGear:e.currentTarget.checked})}/>自动补羁绊礼装</label>
            ${options.autoBondGear && html`<small class="sm-note">保留战斗礼装，按主仓和剩余 COST 补空位。冠位战和柱子战逐人核对通常、报酬和专属羁绊礼装。助战单独计算。</small>
              ${select('grandBondMode','自有冠位羁绊槽',[['initial','礼装原效果'],['np50','冠位连结 · NP 50%']])}
              <small class="sm-note">仅用于自动补入的专属礼装。请在游戏中核对该槽实际效果。</small>
              ${!isPillarQuest(quest) && select('gearParty','普通编队',[[0,'仅保存方案，出击前选队'],...Array.from({length:15},(_,k)=>[k+1,'同步到第 '+(k+1)+' 队'])])}`}`}
          <details class="sm-extra"><summary>礼装、COST 与模拟时长</summary>
            ${select('ce','主攻礼装',[['','自动选充能或增伤'],...equipped.map((c)=>[c.name,c.name])])}
          ${select('master','御主礼装',[['','自动选择（含换人礼装）'],...Object.keys(lib?.masters ?? {}).map((n)=>[n,n])])}
            ${options.master && select('masterLevel','御主礼装等级',Array.from({length:10},(_,n)=>[n+1,n+1]))}
            <label><span>COST 上限</span><input type="number" min="1" max="500" value=${options.cost} placeholder=${cap || '未知，手动填写'}
              onInput=${(e)=>edit({cost:e.currentTarget.value})}/></label>
            ${select('seconds','搜索时长',[3,12,30,60,120].map((n)=>[n,n+' 秒']))}
          </details>
        </fieldset>
        ${progress ? html`<div class="sm-working" role="status"><b>${progress.stage} · ${progress.checked} 个候选</b>
          <progress max="1" value=${progress.progress}></progress>
          <button class="sm-btn" onClick=${()=>scanner.current?stopInspect():search.current?.abort()}>取消模拟</button></div>` :
          html`<button class="sm-btn primary sm-go" disabled=${!!reason||busy} onClick=${()=>compute()}>${ico('spark')} 开始模拟</button>`}
        ${reason && html`<p>${reason}</p>`}
      </aside>
      <main>
        ${isPillarQuest(quest) && html`<section class="en-card sm-tier" aria-live="polite">
          <div class="sm-row"><b>${detected==null?'个人决断战记录未确认':'个人决断战 · 已完成 '+detected+' 棵'}</b>
            <span class=${'sm-badge '+(previewTier?'warn':'pass')}>${previewTier?'仅试算':options.pillarCut==null?'已识别':'手动核对'} · ${tier} 档</span>
            ${options.pillarCut!=null && html`<button class="sm-link" disabled=${busy} onClick=${()=>edit({pillarCut:null})}>恢复自动识别</button>`}</div>
          ${detected!=null && html`<small class="sm-evidence">${[
            profile.pillarProgress.cleared.length
              ? '已通关 · '+profile.pillarProgress.cleared.map((id)=>questClass({id}) || String(id)).join('、')
              : '未发现已通关的决断战',
            importTime(profile) && '导入于 '+importTime(profile),
          ].filter(Boolean).join('　')}</small>`}
          ${pillarKey(quest)==='mayall' && html`<p>${mayallOpening(quest,tier)
            ? '术柱开场 · 首个使用技能的从者会封印其他从者的宝具 5 回合，包括后排。优先让主攻先开技能。'
            : '术柱开场 · 已按 2 棵以上模拟，不触发首个技能封宝具。'}</p>`}
          <small>${detected==null?'缺少有效的个人记录，自动模式采用最低可用档。请在用户数据中检查最新导入。':
            '只计个人决断战，追忆战和全服进度不计入。通过新的决断战后请更新用户数据。'}${previewTier?' 当前为试算档位，允许确认后试打。':''}</small>
        </section>`}
        ${error && html`<div class="sm-alert" role="alert">${error}</div>`}
        ${profile && !ready && html`<div class="sm-alert">快照未确认或已过期，仅预览。请在「用户数据」更新持有栏。</div>`}
        ${result ? html`<div class="sm-row sm-overview"><h2>${plans.length} 个候选 · ${cleared.length-conditionalCount} 个通过伤害校验 · ${conditionalCount} 个条件通过</h2>
            ${result.stats.observed>0 && html`<strong>已比较 ${result.stats.observed} 种实读配置 · ${result.stats.oneTurn} 名助战可 1T</strong>`}
            <small>已算 ${result.stats.checked} · 助战候选 ${result.stats.supports} · ${(result.stats.elapsedMs/1000).toFixed(1)} 秒</small>
            <small class="sm-coverage">已模拟的助战核心 · 借打手 ${result.stats.borrowedDealers ?? 0} 名（含黑杯 ${result.stats.blackGrailDealers ?? 0} 名） · 借辅助 ${result.stats.borrowedHelpers ?? 0} 名
              ${result.plans.length>firstPlans && html`<button type="button" class="sm-link" aria-expanded=${String(expanded)}
                disabled=${busy} onClick=${()=>setExpanded(!expanded)}>${expanded?'收起':'展开其余 '+(result.plans.length-firstPlans)+' 个方案'}</button>`}
            </small>
            ${rotation.length>1 && html`<button class="sm-btn" disabled=${!!runLock} onClick=${()=>save(rotation,'rotate')}>
              准备轮换 · ${rotation.length} 队</button>`}</div>
          ${runLock && html`<div class="sm-alert">${runLock}</div>`}
          ${result.bench?.map((b)=>html`<article class="en-card sm-plan" key=${b.index}>
            <div class="sm-row"><strong>后排候选 · ${b.sourceName ?? ('同关预设 '+b.index)}</strong>
              <span class="sm-badge warn">仅供复核</span></div>
            ${b.replacements.map((s)=>html`<p>${s.place} 号位 · ${s.reason}，可核对 ${s.name} Lv.${s.level} · ${s.bond} 绊 · ${s.equipment}</p>`)}
            <p class="sm-legal">原前排按原指令低乱数回放，宝具清场，后排未进场。COST 保守上界 ${b.upper} / ${b.cap}。
            请核对活动加成、从者及礼装。未修改队伍，不能直接出击或轮换。</p>
          </article>`)}
          ${result.warnings.length>0 && html`<div class="sm-alert">${result.warnings.map((w)=>html`<div>${w}</div>`)}</div>`}
          <small class="sm-legal">候选先按低乱数回放，达标后用 60 组发牌复核。清场率仅统计模拟中的输出，不包含敌方行动或实际助战可用率。羁绊仅供选队参考，刷本仍执行已配置的羁绊规则。准备出击会新建副本，设为 1 场、不补体力，仍须手动开始。</small>
          ${visiblePlans.map((p,i)=>html`<${Plan} key=${i} plan=${p} lib=${lib} lock=${lock} runLock=${runLock} save=${save}/>`)}
          ` : html`<article class="en-card sm-empty">
            <span class="sm-badge pass">${progress ? '正在本机运算' : '本机模拟 · 不消耗 AP'}</span>
            <h2>先找最快的通关方式</h2>
            <p>可借打手或辅助，包括自己没有的从者。先试每波一回合。伤害或充能不足时，再给敌方血量高的波次增加回合，重新安排技能和宝具。</p>
            <div class="sm-path">${[['01','挑选阵容','核对持有、职阶和练度'],['02','回放战斗','低乱数与 60 组发牌'],['03','核对方案','导入流程或准备轮换']].map(([n,t,s])=>
              html`<div><b>${n}</b><strong>${t}</strong><small>${s}</small></div>`)}</div>
            <p>${server==='CH' && options.protectBond?'智能组队优先避开满绊和五星以下达到 9 绊的自有从者。':'智能组队不按羁绊筛选从者，你可以参考羁绊信息自行选队。'}刷本仍执行已配置的羁绊规则。模拟不启动游戏，不使用令咒或圣晶石。</p>
          </article>`}
      </main>
    </div>
    ${dialog && html`<${QuestDialog} team=${{server,quest}} device=${null} onPick=${pick} onClose=${()=>setDialog(false)}/>`}
  </section>`;
}

export function SmartPage() {
  const summary = useSummary();
  const state = store.state.value;
  const accountId = state.accounts?.activeId;
  const server = accountOf(state)?.server ?? 'CH';
  if (!summary || !accountId) return html`<section class="en-page sm-page"><h1>智能组队</h1>
    <p>正在读取账号与持有栏…</p><a href="#/profile">查看用户数据</a></section>`;
  const revision = sourceKey(state,summary);
  return html`<${SmartSession} key=${revision} revision=${revision} accountId=${accountId} server=${server} summary=${summary}/>`;
}
