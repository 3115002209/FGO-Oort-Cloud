// Turn a local import into the minimal combat information used by the solver.
// Keep identities, dump paths, run options and account metadata out of the job.
import { grandSettings, isCard, simCeAt } from '../team.js';
import { inspectBench } from './bench.js';
import { bondInventory } from './bond-gear.js';
import { personalGear, savedRewards } from './grand-gear.js';
import { pillarClass, pillarMinN, detectedPillarCut } from '../sim/pillar.js';
import { validPanelAtk } from '../sim/panel.js';

// As in components/finder/state.js. The UI module imports the live store, so the
// worker deliberately depends only on core modules.
const CHARGE = [9400340, 9405320, 9400280, 9405500, 9402090, 9402750, 9401470, 9402100, 9401220, 9401740, 9402510,
  9403270, 9404600, 9405330, 9406390, 9407310, 9407980, 9408660, 9409000, 9403960, 9405200, 9405190, 9405210, 9409370, 9409400];
export const BLACK_GRAIL = Object.freeze({name:'黑之圣杯', id:9400480});
const POWER = [BLACK_GRAIL.id, 9406020, 9400350, 9406510, 9409220, 9400570, 9400230];
// Borrowed cores are first of all damage dealers. Enkidu was left out of the
// old list, so an Enkidu + own buffers plan could never enter the search.
const DEFAULT_SUPPORTS = [300800, 700600, 105600, 704700, 604200, 2800100, 503900, 901400, 504500, 500800, 703300, 704000];
// Single-target NPs in the bundled catalogue. A simple sort by release
// number can otherwise select ten AoE Riders ahead of Ozymandias. These
// are candidates only: do not assume they clear or that a friend owns one.
const RAID_ATTACKERS = {
  rider:[401200,401300,401800,402700,403700,402300],
  assassin:[600500,601800,602500,603600,603700,605100],
  caster:[502200,502800,504900],
  lancer:[300800,301200,301300,302400,305400,305700,306200],
  saber:[105600,101700,102700,103300,104200],
  archer:[200900,202300,202600,205300],
  foreigner:[2500100,2500400,2501300],
};
// The compact catalogue has no combat effects. Reserve places for the
// established buffers and for each class, then let the combat pool judge
// NP damage and skill compatibility. Ownership never disqualifies a loan.
function automaticSupports(rows,byId,held,blocked,quest) {
  const known=DEFAULT_SUPPORTS.map((id)=>byId.get(id)).filter((n)=>n && !blocked.has(n));
  const classes=new Map();
  for (const [name,row] of Object.entries(rows)) {
    if (!safeName(name) || blocked.has(name) || known.includes(name) || !row?.[1] || row[2]<4) continue;
    const cls=String(row[1]);
    if (!classes.has(cls)) classes.set(cls,[]);
    classes.get(cls).push(name);
  }
  const order=(a,b)=>Number(held.has(a))-Number(held.has(b)) || rows[b][2]-rows[a][2] ||
    Number(rows[b][0])-Number(rows[a][0]);
  // The compact table contains no NP type. On raids retain a wider choice
  // in the class with advantage even when its older members all belong to
  // the player. The full class relation table still decides in the worker.
  const favoured=({caster:'rider',rider:'assassin',assassin:'caster',archer:'lancer',
    lancer:'saber',saber:'archer',pretender:'foreigner'})[pillarClass(quest)];
  const groups=[...classes.values()].map((g)=>g.sort(order));
  const fav=groups.find((g)=>String(rows[g[0]][1]).toLowerCase()===favoured) ?? [];
  const extra=[0,1,2].flatMap((k)=>groups.map((g)=>g[k]).filter(Boolean));
  const st=(RAID_ATTACKERS[favoured] ?? []).map((id)=>byId.get(id)).filter((n)=>n && !blocked.has(n));
  return unique([...known,...st,...fav.slice(0,10),...extra]).slice(0,40)
    .sort((a,b)=>Number(held.has(a))-Number(held.has(b)));
}
const nameOf = (item) => (typeof item === 'string' ? item : typeof item?.name === 'string' ? item.name : '').trim();
const int = (x, min, max, fallback) => Number.isInteger(x) && x >= min && x <= max ? x : fallback;
const unique = (xs) => [...new Set(xs.filter(Boolean))];
const arr = (x) => Array.isArray(x) ? x : [];
const levels = (xs, n, min) => Array.from({ length: n }, (_, k) => int(xs?.[k], min, 10, min));
const short = (s) => typeof s === 'string' && s.length <= 140 && !/[\u0000-\u001f]/.test(s);
const safeName = (x) => short(x) && !Object.hasOwn(Object.prototype, x) && !/[\\/]/.test(x) ? x : '';
const idOf = (item) => int(Number(item?.id), 1, 99999999, null);
const place = (x) => Number.isInteger(x) && x >= 1 && x <= 3;
const pair = (x) => Array.isArray(x) && x.length === 2 && x.every(place);
const rules = ['np-first', 'auto', 'brave-chain', 'colour:buster', 'colour:arts', 'colour:quick', 'spread'];

// Readiness belongs to one exact local import, even when two are created in
// the same second. Do not forward timestamps or the revision to the worker.
export function snapshotMatches(profile, snapshot, now = Date.now()) {
  if (snapshot?.ready !== true || !snapshot.at || profile?.battleAt !== snapshot.at ||
      !snapshot.revision || snapshot.revision !== profile?.battleRevision) return false;
  const at = Date.parse(snapshot.at);
  const dump = profile.dump?.at;
  return Number.isFinite(at) && now - at < 86400000 && at - now <= 300000 &&
    (dump == null || Date.parse(dump) === at);
}
function stepAllowed(step) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return false;
  const only = (...keys) => Object.keys(step).every((k) => keys.includes(k));
  if ('enemy' in step) return only('enemy') && Boolean(int(step.enemy, 1, 6, null));
  if ('target' in step && !place(step.target)) return false;
  if ('master' in step) return place(step.master) && ('swap' in step
    ? only('master', 'swap') && pair(step.swap) : only('master', 'target'));
  if (!only('skill', 'target', 'option') || !pair(step.skill)) return false;
  const opt = step.option;
  return !('option' in step) || (place(opt?.pick) && ['buttons2', 'buttons3', 'cards2', 'cards3'].includes(opt.dialog)
    && opt.pick<=Number(opt.dialog.at(-1)) && Object.keys(opt).length === 2);
}

// The simulator handles a much wider language than the smart preset reader.
// Unsupported turns are replanned from the formation, never copied as-is.
export function safeWaves(waves) {
  if (!Array.isArray(waves) || !waves.length || waves.length > 12) return null;
  for (const wave of waves) {
    if (!arr(wave?.turns).length || wave.turns.length > 12 || Object.keys(wave).some((key) => key !== 'turns')) return null;
    for (const turn of wave.turns) {
      if (!turn || typeof turn !== 'object' || Array.isArray(turn)) return null;
      if (Object.keys(turn).some((key) => !['do', 'np', 'chain', 'cards', 'repeat', 'deck'].includes(key))) return null;
      if ('do' in turn && (!Array.isArray(turn.do) || turn.do.length > 30 || !turn.do.every(stepAllowed))) return null;
      if ('cards' in turn && !rules.includes(turn.cards)) return null;
      if ('repeat' in turn && turn.repeat !== false) return null;
      if ('np' in turn && (!Array.isArray(turn.np) || turn.np.length > 3 || !turn.np.every(place))) return null;
      if ('chain' in turn && ('np' in turn || !Array.isArray(turn.chain) || turn.chain.length > 3 ||
          !turn.chain.every((c) => place(c) || (isCard(c) && !c.endsWith(':crit'))))) return null;
      const nps = (turn.np ?? turn.chain ?? []).filter(place);
      if (new Set(nps).size !== nps.length) return null;
      if ('deck' in turn && (!Array.isArray(turn.deck) || turn.deck.length > 3 ||
          !turn.deck.every((n) => n === null || int(n, 0, 5, null) != null))) return null;
    }
  }
  return JSON.parse(JSON.stringify(waves));
}

export function prepareJob(opts, table = {}) {
  const profile = opts.profile ?? {};
  const server = opts.server ?? 'CH';
  const q = opts.quest;
  if (opts.expectedAccount != null && opts.expectedAccount !== profile.accountId) throw new Error('账号已切换，请重新读取数据。');
  if (!int(q?.id, 1, 999999999, null)) throw new Error('请先选择有战斗数据的关卡。');
  if (profile.dump?.server && profile.dump.server !== server) throw new Error('导入数据与关卡服务器不一致，请切换账号或重新导入。');
  const quest = { id: q.id };
  for (const k of ['name', 'warName', 'spot', 'war', 'ap', 'phase']) {
    if (short(q[k]) || Number.isInteger(q[k])) quest[k] = q[k];
  }
  const warnings = [];
  const rows = table.servants ?? {};
  const byId = new Map(Object.entries(rows).map(([n, row]) => [Number(row[0]), n]));
  const canonical = (s) => {
    const n = safeName(nameOf(s));
    return safeName(byId.get(idOf(s)) || (Object.hasOwn(rows, n) ? n : Object.hasOwn(table.aliases ?? {}, n) ? table.aliases[n] : n));
  };
  const exclude = new Set(arr(opts.exclude).map(canonical));
  const excludeSupports = new Set(arr(opts.excludeSupports).map(canonical));
  const capped = new Set(arr(opts.bond15).map(canonical));
  const stored = new Map(Object.entries(opts.roster ?? {}).map(([n, value]) => [canonical(n), value]));
  const active = Array.isArray(profile.battleServants);
  const trusted = active && opts.profileReady === true && snapshotMatches(profile, opts.snapshot) &&
    typeof opts.expectedAccount === 'string' &&
    Boolean(opts.expectedAccount.trim()) && profile.accountId === opts.expectedAccount;
  const owned = active ? profile.battleServants : Array.isArray(profile.servants) ? profile.servants
    : Array.from(stored, ([name, value]) => ({ ...value, name }));
  if (!trusted) warnings.push('持有栏数据未确认，仅提供编辑预览。请重新导入战斗资料。');
  const own = new Map();
  const held = new Set([...owned,...arr(profile.servants)].filter(Boolean).map(canonical));
  const lastResort = new Map();
  const duplicates = new Set();
  const seen = new Set();
  const skippedBond = new Set();
  let storage = 0;
  for (const s of owned) {
    if (!s || s.storage === true || Number(s.status) === 6) { storage++; continue; }
    const n = canonical(s);
    if (!n || exclude.has(n)) continue;
    if (seen.has(n)) duplicates.add(n);
    seen.add(n);
    const known = stored.get(n) ?? {};
    const rarity = int(s.rarity, 0, 5, rows[n]?.[2]);
    const bond = int(s.bond ?? s.bondLevel, 0, 15, null);
    const maxBond = Math.max(bond ?? -1, int(known.bondLevel, 0, 15, -1));
    const cap = int(s.bondCap ?? known.bondCap, 10, 15, 15);
    // A farming stop is informational when making suggestions. Only an
    // explicit caller policy should prune the simulation roster.
    const protectedSlot = opts.protectBond === true && (capped.has(n) || maxBond >= cap || (rarity !== 5 && maxBond >= 9));
    if (protectedSlot) skippedBond.add(n);
    const skills = arr(s.skills);
    const level = int(s.lv ?? s.level, 1, 120, null);
    const np = int(s.np, 1, 5, null);
    const uncertain = !trusted || bond == null || rarity == null || !level || !np || skills.length !== 3 ||
      (s.copies ?? 1) > 1 ||
      skills.some((v) => !int(v, 1, 10, null)) || s.storage !== false;
    const unit = {
      id: idOf(s), rarity,
      level: level ?? 1, np: np ?? 1, skills: levels(skills, 3, 1), appends: levels(s.appends, 5, 0),
      fou: int(s.fou, 0, 2000, 0), hpFou: int(s.hpFou, 0, 2000, 0), bondLevel: bond ?? 0, bondCap: cap,
      limit: int(s.limit, 0, 99, 0),
      ...(known.formSeen && Number.isInteger(known.limit) && known.limit>=0 && known.limit<=s.limit &&
        (!idOf(known) || idOf(known)===idOf(s)) ? {lastForm:known.limit}:{}), grand: Boolean(s.grand), uncertain: uncertain || !Number.isInteger(s.limit),
    };
    if (Object.hasOwn(opts.battleForms ?? {},n)) {
      const selected=int(opts.battleForms[n],0,Math.min(4,unit.limit),null);
      if (selected!=null) unit.selectedForm=selected;
      else warnings.push(n+' 的指定战斗形态未解锁或无效，已恢复自动比较。');
    }
    if (protectedSlot) {
      // A stop hint alone is not evidence that this exact card reached
      // bond 15. Never relax a pending flame, low rarity or explicit ban.
      if (rarity===5 && bond===15 && cap===15 && !unit.uncertain && unit.id)
        lastResort.set(n,unit);
      continue;
    }
    const prev = own.get(n);
    if (!prev || prev.level < unit.level || (prev.level === unit.level && prev.np < unit.np)) own.set(n, unit);
  }
  for (const n of skippedBond) own.delete(n);
  for (const n of duplicates) lastResort.delete(n);
  if (skippedBond.size) warnings.push('常规搜索已避开 ' + skippedBond.size + ' 名满羁绊或五星以下达到 9 绊的自有从者。');
  const supports = unique((Array.isArray(opts.supports) ? opts.supports.map(canonical)
    : automaticSupports(rows,byId,held,excludeSupports,quest)).filter((n) => !excludeSupports.has(n)));
  const settings = opts.supportSettings ?? {};
  const supportSettings = {
    level: int(settings.level, 1, 120, 120), np: int(settings.np, 1, 5, 5),
    skills: levels(settings.skills ?? [10, 10, 10], 3, 1),
    appends: levels(arr(settings.appends).map((v) => v === true ? 10 : v), 5, 0),
    fou: int(settings.fou, 0, 2000, 0), hpFou: int(settings.hpFou, 0, 2000, 0),
    bond: int(settings.bond, 0, 15, 0),
    grand: settings.grand === true,
    grandBond: settings.grand === true && ['initial','np50'].includes(settings.grandBond) ? settings.grandBond : null,
    bondCes: {},
    ceMlbKnown: settings.ceMlbKnown !== false,
  };
  // A score belongs to this observed row, not to a class on the local
  // account or to another support pulled in by a saved template.
  if (settings.observed===true && Array.isArray(opts.supports) && opts.supports.length===1 &&
      supports.length===1 && settings.owner===supports[0]) {
    const name=supports[0], id=idOf({id:rows[name]?.[0]});
    if (id) {
      const grand=supportSettings.grand;
      const bonus=[20,40,60,75,90,100].includes(settings.attackBonus) ? settings.attackBonus : null;
      const floor=bonus ? int(settings.pillarBondFloor,5,10,null) : null;
      Object.assign(supportSettings,{
        observed:true, relaxObserved:settings.relaxObserved===true, boardOwner:{name,id}, classScore:int(settings.classScore,0,62,null),
        grandScore:grand ? int(settings.grandScore,0,16,null) : null,
        minClass:int(opts.minClass,0,62,0), minGrand:int(opts.minGrand,0,16,0),
        grandMlb:grand && settings.grandMlb===true && settings.ceMlbKnown===true && opts.supportCe?.ceMlb===true,
        attackBonus:bonus, pillarBondFloor:floor,
      });
      if (supportSettings.minClass>(supportSettings.classScore ?? 0) ||
          supportSettings.minGrand>(supportSettings.grandScore ?? 0))
        throw new Error('该助战未达到指定的星图下限，请重新读取。');
    }
  }
  // Bind before templates add their own support names. Ignore any
  // imported evidence or UI metadata other than the explicit number.
  const panelRequested=settings.panelAtk!=null && settings.panelAtk!==0 && settings.panelAtk!=='';
  if (panelRequested) {
    const name=supports[0], id=int(Number(rows[name]?.[0]),1,99999999,null);
    if (Array.isArray(opts.supports) && opts.supports.length===1 && supports.length===1 && id &&
        validPanelAtk(settings.panelAtk)) {
      supportSettings.panelAtk=settings.panelAtk;
      supportSettings.panelOwner={name,id};
    } else warnings.push('面板 ATK 只适用于单个明确指定的助战，请核对从者和输入的总攻击力。已忽略该数值。');
  }
  // Only a named core with its own visually verified bond CE can lend its
  // Grand Connect effect. Do not pass through identity data or screen crops.
  if (supportSettings.grandBond && Array.isArray(opts.supports)) {
    for (const name of supports) {
      const item = settings.bondCes?.[name];
      const ce = safeName(item?.ce ?? item?.name);
      const id = idOf(item), owner = int(item?.owner, 1, 99999999, null);
      if (!id || !owner || !ce || owner !== Number(rows[name]?.[0]) || item.ceMlb !== true) continue;
      supportSettings.bondCes[name] = {ce,id,owner,ceLevel:1,ceMlb:true};
    }
  }
  const ces = new Map();
  const ceRow = (e) => ({
    ce: safeName(nameOf(e)), id: idOf(e), ceMlb: e.mlb === true || e.ceMlb === true || e.maxLimitBreak === true ||
      (Number.isInteger(e.mlb) && e.mlb > 0 && e.mlb >= (e.n ?? e.count ?? 1)),
    ceLevel: int(e.lv ?? e.level ?? e.ceLevel, 1, 100, 1),
    count: int(e.n ?? e.count, 1, 9999, 1), rarity: int(e.rarity, 1, 5, 5),
  });
  const ceTrusted = Array.isArray(profile.battleCes);
  for (const e of ceTrusted ? profile.battleCes : arr(profile.ces)) {
    if (!e || e.storage === true || Number(e.status) === 6 || e.n === 0 || e.count === 0) continue;
    const row = ceRow(e);
    if (row.ce) ces.set(row.ce, row);
  }
  const ceById = new Map([...ces.values()].filter((e) => e.id).map((e) => [e.id, e]));
  const bondGear=bondInventory(opts,trusted,ces);
  if (bondGear && trusted && ceTrusted && int(profile.account?.costMax,1,500,null) &&
      (opts.costMax==null || int(opts.costMax,1,500,null)) &&
      Array.isArray(opts.ceLibrary?.ces) && opts.ceLibrary.server==='CH') {
    bondGear.personal=personalGear(opts,new Map([...own,...lastResort]),opts.ceLibrary.ces,ces);
    savedRewards(opts,bondGear,ces);
    if (Object.keys(bondGear.personal).length || bondGear.items.length) bondGear.reason='';
  }
  const pick = (list) => list.map((id) => ceById.get(id)).find(Boolean);
  const requested = opts.ce ? (idOf(opts.ce) ? ceById.get(idOf(opts.ce)) : ces.get(nameOf(opts.ce))) : null;
  if (opts.ce && !requested) warnings.push('未在导入清单中找到指定礼装，按未装备计算。');
  const ownCes = opts.ce ? [requested ?? null] : [pick(CHARGE), pick(POWER)].filter(Boolean);
  if (!ownCes.length) ownCes.push(null);
  const supCe = opts.supportCe ? ceRow(opts.supportCe) : null;
  if (supCe && !supportSettings.ceMlbKnown) supCe.ceMlb = false;
  if (supCe?.ce && !supCe.id) supCe.id = supCe.ce===BLACK_GRAIL.name ? BLACK_GRAIL.id : ces.get(supCe.ce)?.id ?? null;
  const supportRole = ['dealer','helper'].includes(opts.supportRole) ? opts.supportRole : 'auto';
  // The automatic search starts high to discover possible commands. A
  // manually configured build and a support read from the game are fixed.
  // Explicitly opting in also works for a shortlist of named attackers.
  const autoDealerRank = (opts.autoDealerRank===true || (opts.autoDealerRank==null &&
    !Array.isArray(opts.supports) && settings.level==null && settings.np==null)) &&
    supportRole!=='helper' && !settings.observed && !settings.owner && !settings.grandBond &&
    !panelRequested && !opts.supportCe && supportSettings.ceMlbKnown;
  const helperRank=supportRole==='auto' && opts.helperRank && (autoDealerRank || !Array.isArray(opts.supports)) &&
    !panelRequested && !supCe ? {
      level:int(opts.helperRank.level,supportSettings.grand?100:1,120,supportSettings.grand?100:90),
      np:int(opts.helperRank.np,1,5,1),
    } : null;
  // A friend supplies their own CE. Never read its level or MLB state from
  // the player's inventory. Legacy callers specifying a fixed shortlist
  // keep their original assumptions unless they request a comparison.
  const compare = opts.autoSupportCe ?? (!Array.isArray(opts.supports) || supportRole==='dealer');
  const autoDealerCe = compare && supports.length && supportRole!=='helper' && !opts.supportCe &&
    !panelRequested && supportSettings.ceMlbKnown && !Object.keys(supportSettings.bondCes).length
    ? ceRow(BLACK_GRAIL) : null;
  const mcs = unique(arr(opts.mcs).map((x) => safeName(nameOf(x))));
  const explicitMasters=mcs.filter(n=>Object.hasOwn(opts.masterLevels ?? {},n) &&
    int(opts.masterLevels[n],1,10,0)>0);
  const masterLevels=Object.fromEntries(mcs.map(n=>[n,explicitMasters.includes(n)?opts.masterLevels[n]:1]));
  // Only forward game equipment IDs and levels from the same trusted import.
  const mcLevels=trusted && profile.battleMasterLevels;
  const entries=mcLevels && typeof mcLevels==='object' && !Array.isArray(mcLevels) ? Object.entries(mcLevels) : [];
  const importedMasters=entries.length && entries.every(([id,lv])=>
    /^[1-9][0-9]{0,3}$/.test(id) && Number.isInteger(lv) && lv>=1 && lv<=10)
    ? Object.fromEntries(entries) : null;
  const templates = [], bench = [];
  for (const [i,item] of arr(opts.templates).slice(0,10).entries()) {
    const t = item?.data ?? item?.team ?? item;
    // A dedicated campaign template has a separate portrait proof and action
    // sequence. Never transform that preset into an ordinary unrestricted team.
    if (t?.eraReviewRequired || /^枪柱α[·-](双斯卡蒂|剑美杜莎)/.test(t?.name)) continue;
    if (!Array.isArray(t?.servants) || t.servants.length > 6 || (t.server && t.server !== server) ||
        t.quest?.id !== quest.id) continue;
    const names = t.servants.map((n) => n ? canonical(n) : null);
    if (names.some((n, i) => !n && t.servants[i])) continue;
    const at = int(t.supportPlace, 1, 6, 0) - 1;
    if (at >= 0 && t.support?.servant && !names[at]) names[at] = canonical(t.support.servant);
    if (at >= 0 && t.support?.servant && canonical(t.support.servant) !== names[at]) continue;
    const ownNames = names.filter((n, k) => n && k !== at);
    if (new Set(ownNames).size !== ownNames.length || !ownNames.length) continue;
    const waves = safeWaves(t.plan?.waves);
    const check = inspectBench({t,index:i+1,names,at,own,ces,profile,quest,waves,options:opts,supports,
      supportSettings,trusted,ceTrusted,supCe,skippedBond,masterLevels});
    if (check) {
      if (check.reason) warnings.push(check.reason);
      else if (!supports.includes(names[at]) || excludeSupports.has(names[at])) warnings.push('同关预设 '+(i+1)+' · 助战不在候选范围。');
      else {
        // This template has explicitly protected passengers. Its bench
        // review must not re-introduce their names through the 1T pool.
        for (const k of check.blocked) lastResort.delete(names[k]);
        bench.push(check);
      }
      continue;
    }
    if (names.some((n, k) => n && (k !== at ? !own.has(n) : excludeSupports.has(n)))) continue;
    if (names[at] && !supports.includes(names[at]) && Array.isArray(opts.supports)) continue;
    if (t.master?.equip && !mcs.includes(t.master.equip)) continue;
    const available = new Map([...ces].map(([n, e]) => [n, e.count]));
    const worn = names.map((n, k) => {
      if (!n) return null;
      const ce = simCeAt(t, k);
      if (k === at) {
        if (supCe?.ce) return supCe;
        if (supportSettings.observed) return null;
        return safeName(ce) ? { ce, ceLevel: 1, ceMlb: t.support?.maxLimitBreak === true, id: ces.get(ce)?.id ?? null } : null;
      }
      if (!ce) return null;
      const copies = available.get(ce) ?? 0;
      if (!copies) return false;
      available.set(ce, copies - 1);
      return copies === ces.get(ce).count ? ces.get(ce) : { ...ces.get(ce), ceMlb: false, ceLevel: 1 };
    });
    if (worn.includes(false)) continue;
    // Grand Connect grants 50 NP only with a real bond CE in its slot.
    // Never infer it from a gold icon, a limit break, or a support's level.
    const extra = names.map((n, k) => {
      if (!n || !(k === at ? supportSettings.grand : own.get(n)?.grand)) return null;
      if (k===at && supportSettings.observed) {
        const bond=supportSettings.bondCes[n];
        return bond ? {slots:[bond,null],mode:supportSettings.grandBond} : null;
      }
      const entry = grandSettings(t, k);
      if (!entry.grand) return null;
      const slots = entry.grandCes.map((v,slot) => {
        if (!v) return null;
        const name = safeName(v);
        if (!name) return false;
        if (k === at) return { ce:name, id:ces.get(name)?.id ?? idOf({id:t.sim?.ceIds?.[name]}) };
        const personal=bondGear?.personal?.[own.get(n)?.id];
        if (slot===0 && personal) return personal.ce===name ? personal : false;
        if (!available.get(name)) return false;
        available.set(name, available.get(name) - 1);
        return ces.get(name);
      });
      if (slots.includes(false) || (entry.grandBond === 'np50' && !slots[0])) return false;
      return { slots, mode:entry.grandBond };
    });
    if (extra.includes(false)) continue;
    if (names[at] && !supports.includes(names[at])) supports.push(names[at]);
    const limits=names.map((n,k)=>int(t.sim?.units?.[k]?.limit,0,k===at ? 4 : own.get(n)?.limit ?? 0,null));
    // A saved automatic minimum belongs to the borrowed slot, not to the
    // rest of the account or another support from the candidate pool.
    const loan=autoDealerRank && names[at] && t.support?.servant && t.sim?.units?.[at];
    const lv=int(loan?.level,supportSettings.grand ? 100:1,120,null);
    const np=int(loan?.np,1,5,null);
    const savedRank=lv && np ? {level:lv,np} : null;
    templates.push({ names, limits, at, mc: t.master?.equip ?? null, worn, extra, waves, savedRank });
    if (templates.length >= 10) break;
  }
  if (arr(opts.templates).length > templates.length + bench.length) warnings.push('部分预设与本关卡、持有栏或候选助战不匹配，已跳过。');
  const ceRefs = [...ownCes, supCe, autoDealerCe, ...Object.values(supportSettings.bondCes),
    ...templates.flatMap((p) => p.worn), ...bench.flatMap((b)=>b.tpl.worn),
    ...templates.flatMap((p) => p.extra.flatMap((x) => x?.slots ?? []))].filter((e) => e?.ce);
  if (bondGear) {
    // Keep a conflicting catalogue row from changing an existing simulation.
    const names=new Set(ceRefs.map(e=>e.ce));
    const personal=Object.values(bondGear.personal ?? {});
    const optional=[...bondGear.items,...personal].filter(e=>!names.has(e.ce));
    bondGear.optional=optional.map(e=>e.ce);
    ceRefs.push(...optional);
    bondGear.worn=Object.fromEntries(ceRefs.filter(e=>ces.has(e.ce)).map(e=>[e.ce,ces.get(e.ce)]));
    for (const item of personal) bondGear.worn[item.ce]=item;
  }
  const ceIds = Object.fromEntries(ceRefs.filter((e) => e.id).map((e) => [e.ce, e.id]));
  const params = {
    server, quest: quest.id, war: quest.war ?? null, servants: unique([...own.keys(), ...supports,...lastResort.keys()]),
    ces: unique(ceRefs.map((e) => e.ce)), ceIds, mcs, boards: 'account', lang: 'zh-Hans',
  };
  const requestedCost=int(opts.costMax ?? profile.account?.costMax,1,500,null);
  return {
    importedMasters, explicitMasters,
    params, estimateSupport:opts.estimateSupport===true, autoMaster:mcs.length>1 && !explicitMasters.length, fixedCe:!!opts.ce, roster: Object.fromEntries(own), bond15Roster:Object.fromEntries(lastResort),
    missingSupports:supports.filter((n)=>!held.has(n)),
    templates, bench, supports, supportSettings, helperRank, supportRole, quest, ownCes, supCe, autoDealerCe, masterLevels, panelRequested,
    trusted, ceTrusted, bondGear, autoDealerRank, missingRequestedCe:Boolean(opts.ce && !requested),
    warnings, stats: { excludedBond: skippedBond.size, excludedStorage: storage, owned: own.size, supports: supports.length },
    seconds: Math.max(1, Math.min(180, Number(opts.seconds) || 12)), limit: int(opts.limit, 1, 15, 5),
    pillarCut: Math.max(pillarMinN(quest),int(opts.pillarCut ?? detectedPillarCut(profile, quest), 0, 7, 0)),
    costMax: requestedCost==null ? null : Math.min(requestedCost,int(profile.account?.costMax,1,500,500)),
  };
}
