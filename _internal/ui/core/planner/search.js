// 自动规划 (AUTOPLAN.md §2 B-D, §3-4): the search: for each line-up of who fires when, the skills a turn
// uses and in what order, the turns' cards, and the best plans by the screen (searchPlans); keptOf, the
// part of a plan a search starts from.  searchPlans is one function whose inner steps share its state,
// so it moved whole.
// Moved verbatim from ui/core/planner.js.
import { runAt } from '../sim.js';
import { CARD, CRIT_BAR, EARLY_SELF, MAX_SPELLS, at, now, uniqueWaves } from './base.js';
import { chargeCheck, cooldowns, keptStart, lineups, slotsOf, timeline } from './charge.js';
import { KIND_WEIGHT, buffValue, chargeMeets, dealChance, laterValue, partyFacts, supportNp, worthOf } from './facts.js';
import { REBALANCE_PLANS, aheadRank, clone, outcome, rank, rebalance, whoAt } from './finish.js';
import { CARD_FINISH, biggestEnemy, enemyPlaces } from './waves.js';

// proto15: do not try ally / non-NP-colour follow-ups on a wave that is not yet sure.
// Those last-wave Arts+Quick tries steal the shared 4000-run pass budget from later
// already-sure fewest-skill / three-NP lineups (27148).  The proto14 already-sure
// guard is unchanged: a follow-up on a sure wave is still tried only when no sure
// plan leaves a later fire payable, and only kept if it is itself sure and pays.
// proto16/17: keep a beam slot for an already-sure fewest-skill NP-colour prefix,
// without evicting one that is better on leftover / sure-wave count / laterCover
// or laterReadyBuffs, and without replacing a shorter already-sure parent with a
// later-cut variant.

/**
 * What the plan already written keeps: the Waves before `from` as they are, and with
 * `keepSteps` the steps of each later Wave's first turn (Order Changes left out).  Returns
 * {waves (kept), used ({key: Wave}), spells, swap ({turn, out, in} of a kept Order Change, or
 * null), pinned: [Wave][{use, step}|{enemy}]}: who uses each pinned step, by team place.
 */
function keptOf(input, from, keepSteps, facts = null) {
  const written = input.team?.plan?.waves ?? [];
  const waves = written.slice(0, from).map((x) => clone(x));
  const used = {};
  let spells = 0;
  let swap = null;
  waves.forEach((wave, w) => (wave.turns ?? []).forEach((turn, k) => (turn.do ?? []).forEach((step, i) => {
    if (Array.isArray(step.swap)) {
      if (!swap) swap = { turn: w, out: whoAt(written, w, i, step.swap[0], facts, k), in: whoAt(written, w, i, step.swap[1] + 3, facts, k) };
    } else if (Array.isArray(step.skill)) used[`s${whoAt(written, w, i, step.skill[0], facts, k)}.${step.skill[1]}`] = w;
    else if ('master' in step) used[`m${step.master}`] = w;
    else if ('spell' in step) spells += 1;
  })));
  const pinned = written.map((wave, w) => {
    if (!keepSteps || w < from) return [];
    return (wave?.turns?.[0]?.do ?? []).flatMap((step, i) => {
      const target = step.target ? { target: whoAt(written, w, i, step.target, facts) } : {};
      if ('enemy' in step) return [{ enemy: step.enemy }];
      if ('spell' in step) return [{ use: { spell: true, target: target.target ?? null } }];
      if (Array.isArray(step.swap)) return [];
      if (Array.isArray(step.skill)) return [{ use: { who: whoAt(written, w, i, step.skill[0], facts), skill: step.skill[1], ...target } }];
      if ('master' in step) return [{ use: { who: 'mc', skill: step.master, ...target } }];
      return [];
    });
  });
  return { waves, used, spells, swap, pinned };
}

export function searchPlans(input, { spells = 0, swap = null, lineups = 8, beam = 4, budget = 4000, keep = 5, progress = null, from = 0, keepSteps = false, facts = null, until = Infinity, slots = null, share = null, critCards = false, finishers = false, pool = null, front = false, lineup = null } = {}) {
  // `lineup`: a skeleton to keep to, per Wave a list per turn of the team places (1-6) firing a damaging NP
  // (lineup[w][k]); only line-ups whose damaging NPs (fires and `more`) are those are searched; on the last turn
  // the turn adds NPs of its own, so there the firer need only be one of them (or no one, for none).  Kept turns
  // are not checked; slots of another shape than the skeleton's search nothing.  As {fires, uses}: `uses[w][k]` the
  // skills ({who: place or 'mc', skill, target}) that turn casts, in place of the line-up's charge uses (each
  // turn's own, the later ones kept for theirs, as the search treats a line-up's `uses`).
  // (docs/witchalice-qwen3-autoplan.md: the strategist's skeleton, planner fills it in)
  // `pool`: how many plans it answers with (planQuest screens them), when more than `keep` (which also says when it may stop)
  // `finishers`: only the line-ups with a card finisher (planQuest's pass after the NP plans)
  // `critCards`: an NP turn's chain is the NP between two of its servant's cards of the NP's colour,
  // both critical (and the Extra after), as a Chaldea plan writes them: the player's stars are assumed
  // `share` {n, of}: this search takes every of-th line-up from the n-th (D5: several workers, merged after)
  // `lineups`: line-ups searched before it may stop; it goes on through the rest (best bound
  // first: D1) until `keep` plans clear every NP Wave for sure, or the budget runs out
  facts = facts ?? partyFacts(input);
  const questWaves = input.data?.quest?.waves ?? [];
  const W = questWaves.length;
  // the kept Waves first: the command spells they spent are not the search's to spend again
  const kept = keptOf(input, Math.min(from, W), keepSteps, facts);
  const start = kept.waves.length;
  spells = Math.max(0, Math.min(spells, MAX_SPELLS - kept.spells));
  // A11: the turns, a slot each ({w, k, last}); one a Wave unless `slots` gives some Waves more.
  // The kept Waves have one slot each, so `start` is a slot too.
  const slotList = slots ?? slotsOf(W);
  const T = slotList.length;
  const firstSlot = [];
  slotList.forEach((x, t) => { if (x.k === 0) firstSlot[x.w] = t; });
  const multi = new Set(slotList.filter((x) => x.k > 0).map((x) => x.w));
  // a turn goes into its Wave: a new Wave on its first turn, the last Wave's turns after that
  const withTurn = (waves, x, turn) => (x.k === 0 ? [...waves, { turns: [turn] }]
    : [...waves.slice(0, -1), { ...waves.at(-1), turns: [...waves.at(-1).turns, turn] }]);
  const check = chargeCheck(input, { spells, swap, facts, from: start, slots: slotList, critCards, finishers: finishers ? 'only' : false, until, at: keptStart(input, kept, facts) });
  const out = { check, plans: [], runs: 0 };
  if (check.verdict === 'no' || !W) return out;
  // past the deadline already (the check took it): no plan can be run (evaluate), so none is answered (B11)
  if (now() > until) return out;
  const mcSwap = facts.mc.findIndex((s) => s?.swap) + 1;
  const cdOf = cooldowns(facts);
  // a support NP in the party (one that deals no damage but buffs): a turn may set up the next NP with it
  const supportNps = facts.units.some((u) => supportNp(u));
  // where team member `who` stands at turn t: its field place after the turn's Order Change, or null
  // (on the back row, or dead: timeline); before the Order Change, for the one leaving
  const placeOf = (lineup, who, t) => {
    const p = timeline(facts, lineup).after[t]?.indexOf(who) ?? -1;
    return p >= 0 && p < 3 ? p + 1 : null;
  };
  const placeBefore = (lineup, who, t) => {
    const p = timeline(facts, lineup).start[t]?.indexOf(who) ?? -1;
    return p >= 0 ? p + 1 : null;
  };

  const memo = new Map();
  // the battle as each evaluated plan leaves it, at each roll: a candidate runs only its own Wave,
  // from where the plan before it left off (AUTOPLAN D2)
  const checkpoints = new Map();
  const runFrom = (partial, roll, key, prefix) => {
    let saved = null;
    const r = runAt(partial, roll, { from: checkpoints.get(prefix)?.[roll] ?? null, save: (w, c) => { if (w === partial.team.plan.waves.length - 1) saved = c; } });
    if (saved) checkpoints.set(key, { ...(checkpoints.get(key) ?? {}), [roll]: saved });
    return r;
  };
  const evaluate = (waves) => {
    const key = JSON.stringify(waves);
    if (memo.has(key)) return memo.get(key);
    if (out.runs >= budget || now() > until) return null;
    const partial = { ...input, hand: false, team: { ...input.team, plan: { waves } },
      data: { ...input.data, quest: { ...input.data.quest, waves: questWaves.slice(0, waves.length) } } };
    const prefix = JSON.stringify(waves.slice(0, -1));
    out.runs += 1;
    const low = runFrom(partial, 'low', key, prefix);
    const w = waves.length - 1;
    // the turn being judged: the last planned turn of the last Wave (A11); not played when the Wave fell before it
    const k = (waves[w]?.turns?.length ?? 1) - 1;
    const turn = low.waves[w]?.turns?.find((x) => x.k === k && !x.waiting) ?? null;
    const last = low.waves[w]?.turns?.at(-1);
    let high = null;
    if (!low.waves[w]?.cleared && out.runs < budget) { out.runs += 1; high = runFrom(partial, 'high', key, prefix); }
    const r = {
      sure: Boolean(low.waves[w]?.cleared), maybe: Boolean(low.waves[w]?.cleared || high?.waves[w]?.cleared),
      // a Wave the run didn't reach (one before it didn't fall) has all its HP left, not none
      left: low.waves[w] ? (low.waves[w].left ?? []).reduce((n, e) => n + (e.hp ?? 0), 0)
        : (questWaves[w]?.enemies ?? []).reduce((n, e) => n + (e.hp ?? 0), 0),
      low: turn?.chain?.some((x) => x.kind === 'np' && x.low) ?? false,
      // one the turn counted on (enemies stood as its place came up): the Wave isn't cleared by it (sim.js npLow)
      lowNeeded: turn?.npLow ?? false,
      skipped: (turn?.steps ?? []).map((s, i) => (s.skipped ? i : -1)).filter((i) => i >= 0),
      gauges: turn?.steps?.at(-1)?.gauges ?? turn?.start?.gauges ?? last?.end?.gauges ?? [],
      // as the turn ends (refund and NP regained in): what the next NP has to start from
      end: last?.end?.gauges ?? [],
      // the cooldowns the next Wave starts with, as the sim has them (AUTOPLAN A4)
      cd: last?.cd ?? null, mcCd: last?.mcCd ?? null,
      // who can't act or use skills as the next turn starts, as the sim has it (by team place)
      blocked: last?.blocked ?? null,
      // how likely every crit left to the stars on this turn lands (1 with none)
      crit: turn?.critOdds ?? 1,
      // the deal its crit cards come from and what they need of it (dealChance)
      deal: turn?.deal ?? null,
    };
    memo.set(key, r);
    return r;
  };

  // one Wave's turn from the chosen uses: steps in order (the one leaving first, the swap, the rest), the NP;
  // and the use behind each step (null for the enemy and swap steps)
  const factsOf = (u) => (u.spell ? null : u.who === 'mc' ? facts.mc[u.skill - 1] : facts.units[u.who - 1]?.skills?.[u.skill - 1]);
  // command spells, cooldown cuts (so a skill they bring back can follow in the same turn: A5), charges, the rest;
  // a cut kept for a later turn (`later`) last, after the skills it brings back sooner; a skill that seals
  // the allies' skills (`seals`) after all of them
  // (the sealer's own skills after the seal: a seal on the others leaves hers, and some need it: 诺克娜蕾·雅兰杜's
  // skill 1 charges those its マイフェアソルジャー marks)
  const sealsOthers = (u) => !u.spell && (factsOf(u)?.seals ?? []).some((z) => z.to === 'others');
  // a cooldown cut goes first when it brings back a skill of the turn that is cooling as the turn starts (A5);
  // else after the skills of the one it cuts, which then come back sooner (光之高扬斯卡娅's skill 1 and the
  // Mystic Code's after 谜之代行者C.I.E.L's three: all ready again on the next Wave, share 51422)
  const cutReaches = (u, who) => (factsOf(u)?.shorten ?? []).some((sh) => sh.to === 'all' || (sh.to === 'ally' && u.target === who)
    || (sh.to === 'self' && u.who === who) || (sh.to === 'others' && u.who !== who));
  const group = (u, sealers = null, first = null) => {
    if (u.spell) return 0;
    const f = factsOf(u);
    if (f?.seals?.length) return 5;
    if (sealers?.has(u.who)) return 6;
    if (u.rank != null) return u.rank;   // a place of its own (a drain cast twice: its refill first)
    if (u.again) return 4.5;          // after the cuts that bring it back
    if (u.later) return 4;
    if (f?.shorten?.length) return !first || first.has(u) ? 1 : 4;
    // one that empties its own servant's gauge (U－奥尔加玛丽's skill 3, which needs a gauge to cast): after the other
    // charges, and the charge of its own that fills it again (`refill`) after it
    if (u.refill) return 2.6;
    if (f?.charge?.some((c) => c.np < 0 && c.to === 'self')) return 2.5;
    return f?.charge?.some((c) => c.np > 0) ? 2 : 3;
  };
  const orderIn = (list, cooling = null) => {
    const sealers = new Set(list.filter(sealsOthers).map((u) => u.who));
    // the cuts that bring back a skill of the list cooling now (`cooling`: a use's skill is); unknown: all first
    const first = cooling ? new Set(list.filter((u) => !u.spell && (factsOf(u)?.shorten ?? []).length
      && list.some((x) => x !== u && !x.spell && x.who !== 'mc' && cooling(x) && cutReaches(u, x.who)))) : null;
    // (one of those cooling itself, brought back by another of them, after it: the Mystic Code's cut on 哈桑·萨巴赫,
    // then his skill 2, whose own cut brings back his skill 1: share 108868)
    const after = first ? new Set([...first].filter((u) => u.who !== 'mc' && cooling(u) && [...first].some((c) => c !== u && cutReaches(c, u.who)))) : null;
    // and a skill that is ready (no charge, no place of its own), whose servant such a cut reaches, before the cuts:
    // the cut then shortens its new cooldown (哈桑·萨巴赫's skill 3 before 领主洛格雷斯's skill 3 on Wave 2, back for
    // Wave 3: share 108868)
    const before = first?.size ? new Set(list.filter((u) => !u.spell && u.who !== 'mc' && !cooling(u) && group(u, sealers, first) === 3
      && !u.again && !u.later && [...first].some((c) => c !== u && cutReaches(c, u.who)))) : null;
    const g = (u) => (before?.has(u) ? 0.9 : group(u, sealers, first) + (after?.has(u) ? 0.5 : 0));
    return (a, b) => g(a) - g(b) || String(a.who).localeCompare(String(b.who)) || (a.skill ?? 0) - (b.skill ?? 0);
  };
  // `cards` [{who, colour}]: named cards after a single NP (a finish by cards: [NP, card, card])
  const turnOf = (lineup, t, unordered, nps, enemy = null, npFirst = false, cards = null, cooling = null, finShape = null) => {
    let uses = unordered.slice().sort(orderIn(unordered, cooling));       // spells, charges, then the rest: the same uses are the same turn
    // Non-A5 cuts that reach a servant who fires again, and that still precede
    // that servant's own skills used again on a later fire, go after those
    // skills so the new cooldowns are shortened. Cuts already after every such
    // reused skill stay put; later same-turn skills that are not reused are
    // not jumped (a mixed charge+cut can break if pushed past them).
    // ChargeCheck's later-fire uses are a payment reserve, not a reliable list
    // of what search will actually cast later: it may hang a same-turn self-cut
    // that is missing from the reserve, and may never recast the reserved skill.
    // Later-reused skills are therefore this servant's own self-cuts used this
    // turn that are not already in that reserve.
    // Card-finisher turns included: fires[t] is empty there and an ally cut
    // can otherwise sort before the finisher's self-cut.
    const actor = lineup.fires[t] || lineup.finish?.[t];
    if (actor && lineup.fires.slice(t + 1).includes(actor)) {
      const firstCut = new Set();
      if (cooling) {
        for (const u of uses) {
          if (!u.spell && (factsOf(u)?.shorten ?? []).length
            && uses.some((x) => x !== u && !x.spell && x.who !== 'mc' && cooling(x) && cutReaches(u, x.who))) firstCut.add(u);
        }
      }
      const reservedLater = new Set();
      for (const u of lineup.uses ?? []) {
        if (u.spell || u.boost || u.who !== actor || u.turn <= t) continue;
        if (lineup.fires[u.turn] === actor || lineup.finish?.[u.turn] === actor) reservedLater.add(u.skill);
      }
      const reused = new Set();
      for (const u of uses) {
        if (u.spell || u.who !== actor) continue;
        if (!(factsOf(u)?.shorten ?? []).length || !cutReaches(u, actor)) continue;
        if (!reservedLater.has(u.skill)) reused.add(u.skill);
      }
      const ownReused = (u) => !u.spell && u.who === actor && reused.has(u.skill);
      if (reused.size) {
        const late = [], kept = [];
        for (let i = 0; i < uses.length; i++) {
          const u = uses[i];
          const isCut = !u.spell && !firstCut.has(u) && u.who !== actor && cutReaches(u, actor);
          if (isCut && uses.some((x, j) => j > i && ownReused(x))) late.push(u);
          else kept.push(u);
        }
        if (late.length) {
          let last = -1;
          for (let i = 0; i < kept.length; i++) {
            if (ownReused(kept[i])) last = i;
          }
          if (last >= 0) uses = [...kept.slice(0, last + 1), ...late, ...kept.slice(last + 1)];
        }
      }
    }
    const steps = [];
    const owners = [];
    const firer = lineup.fires[t];
    const stepOf = (u) => {
      if (u.spell) return { spell: 'np', target: placeOf(lineup, u.target, t) };
      const target = u.target ? { target: placeOf(lineup, u.target, t) } : {};
      if (u.who === 'mc') return { master: u.skill, ...target };
      return { skill: [u.who === lineup.swap?.out && t === lineup.swap.turn ? placeBefore(lineup, u.who, t) : placeOf(lineup, u.who, t), u.skill], ...target,
        ...(u.option ? { option: u.option } : {}) };
    };
    const swapNow = lineup.swap && lineup.swap.turn === t;
    // the one leaving seals the allies' skills (诺克娜蕾·雅兰杜's skill 2): those who stay use theirs before hers
    const sealsOut = swapNow && uses.some((u) => u.who === lineup.swap.out && factsOf(u)?.seals?.length);
    const early = (u) => sealsOut && !u.spell && u.who !== 'mc' && u.who !== lineup.swap.in && u.who !== lineup.swap.out;
    if (sealsOut) for (const u of uses) if (early(u)) { steps.push(stepOf(u)); owners.push(u); }
    if (swapNow) {
      for (const u of uses) if (u.who === lineup.swap.out) { steps.push(stepOf(u)); owners.push(u); }
      // field place of the one leaving, back-row place (1-3) of the one coming in, as they stand now
      steps.push({ master: mcSwap, swap: [placeBefore(lineup, lineup.swap.out, t), placeBefore(lineup, lineup.swap.in, t) - 3] });
      owners.push(null);
    }
    for (const u of uses) if (!(swapNow && u.who === lineup.swap.out) && !early(u)) { steps.push(stepOf(u)); owners.push(u); }
    const turn = {};
    const fin = lineup.finish?.[t] ?? null;
    // (any single-target NP of the turn: 布伦希尔德's after 迦尔纳's AoE, on インドラ)
    if (enemy || fin || [firer, ...nps].some((who) => who && facts.units[who - 1]?.np?.area === 'one')) {
      const n = enemy ?? biggestEnemy(questWaves[slotList[t].w]);
      if (n) { steps.unshift({ enemy: n }); owners.unshift(null); }
    }
    if (steps.length) turn.do = steps;
    if (fin && !nps.length) {
      // a card finisher: three of its cards, all critical (the stars decide), and its Extra
      // (three of its colour; or, where its deck has only two, those two around another: U－奥尔加玛丽's
      // Buster, Arts, Buster, share 92729, where three Busters don't clear; 妖精骑士兰斯洛特's three do, share 44810)
      const main = facts.units[fin - 1]?.deck ?? 'buster';
      const deck = (input.data?.servants?.[facts.units[fin - 1]?.name]?.cards ?? []).map((c) => CARD[Number(c)]).filter(Boolean);
      const count = (c) => deck.filter((x) => x === c).length;
      const other = ['arts', 'buster', 'quick'].filter((c) => c !== main).sort((a, b) => count(b) - count(a))[0];
      // (H2: main-third-main as one more shape, `bqb`: Buster-Quick-Buster when the main colour is Buster.  §39: no
      // forced-crit shapes, the crits left to the stars as every Auto plan crit is: finishing never draws a forced crit
      // against the stars, so 82295's three forced crits counted 100% where the stars land 18%, and in the search they
      // took 48632's and 101128's NP-first last Wave from the pool)
      const card = (c) => `card:${placeOf(lineup, fin, t)}:${c}:stars`;
      // (B6b: a deck with two of the colour can't be dealt three, so there the two around another come first and
      // `finShape` 'three' tries the three)
      // (`finShape` 'mix': one card of each colour, Buster first, as the shares often play (Buster, Arts, Quick: 88398;
      // one of each is dealt far more often than three of one); 'three': three of the colour where it has two)
      const owned = ['buster', 'arts', 'quick'].filter((c) => count(c) > 0);
      const third = owned.find((c) => c !== main && c !== other) ?? null;
      // (T3, docs/autoplan-crit-plan.md: `finShape` {partner, shape}: two of its cards and one of another servant on
      // the field, in its main colour, around them ('aba') or first ('baa'): fewer of each servant to be dealt, and on a
      // Wave of several enemies the change of servant starts the next card on a living one (share 30061: BB's Quick,
      // then 梵高's Arts; 22152: another's Buster ahead of the two crits). No brave chain, so no Extra)
      const partner = finShape?.partner ? placeOf(lineup, finShape.partner, t) : null;
      if (partner) {
        const theirs = `card:${partner}:${facts.units[finShape.partner - 1]?.deck ?? 'buster'}:stars`;
        const two = count(main) >= 2 ? [card(main), card(main)] : [card(main), card(other)];
        turn.chain = finShape.shape === 'baa' ? [theirs, ...two] : [two[0], theirs, two[1]];
      } else turn.chain = finShape === 'mix' && owned.length === 3 ? owned.map(card)
        // ('charge': two of its colour, then the other last, where an Arts or Quick card refunds most: its NP fires on a
        // later Wave, share 50361's Wave 2, Buster, Buster, Arts)
        : finShape === 'charge' && count(main) >= 2 && count(other) ? [card(main), card(main), card(other)]
        // ('chargeMix': its colour, the third, then the other last: Buster, Quick, Arts, share 97146's Wave 2, U－奥尔加玛丽 at
        // 110% for her skill 3 on Wave 3, where Buster, Buster, Arts leaves 91%)
        : finShape === 'chargeMix' && owned.length === 3 ? [card(main), card(owned.find((c) => c !== main && c !== other)), card(other)]
        // H2: main-third-main (Buster-Quick-Buster when the finisher's main colour is Buster and it has a third colour)
        : finShape === 'bqb' && count(main) >= 2 && third ? [card(main), card(third), card(main)]
        : !deck.length || count(main) >= 3 || finShape === 'three' ? [card(main), card(main), card(main)] : [card(main), card(other), card(main)];
    } else if (cards && nps.length >= 1 && nps.length + cards.length <= 3) {
      // the cards after the NPs, or first (`first`: a Buster card ahead of 美杜莎(Saber) and 葛饰北斋's NPs, share 78689)
      const named = cards.map((c) => `card:${placeOf(lineup, c.who, t)}:${c.colour}${c.crit ? ':stars' : ''}`);
      const fired = nps.map((who) => placeOf(lineup, who, t));
      turn.chain = cards.some((c) => c.first) ? [...named, ...fired] : [...fired, ...named];
    } else if (critCards && nps.length === 1 && nps[0] === firer) {
      const p = placeOf(lineup, nps[0], t);
      // the crits are the stars' (sim.js critChances): judged with every crit that can land, their odds told
      const card = `card:${p}:${facts.units[nps[0] - 1]?.np?.colour ?? 'buster'}:stars`;
      // crit, NP, crit: the first card can kill a small enemy so the rest go on; NP first puts both
      // crits in the later places, where a card hits harder
      // or both crits first and the NP last (`npFirst` 'last'): a Buster card leading (its bonus on the next card),
      // an Arts one after it unless the NP is Buster (a Buster chain then), the NP's colour where the servant lacks
      // either (冲田总司's Quick NP, 美杜莎(Saber)'s: Buster, Arts, NP in shares 81912, 72019)
      const owns = new Set((input.data?.servants?.[facts.units[nps[0] - 1]?.name]?.cards ?? []).map((c) => CARD[Number(c)]));
      const colour = facts.units[nps[0] - 1]?.np?.colour ?? 'buster';
      const second = colour !== 'buster' && owns.has('arts') ? 'arts' : colour;
      // (A1, docs/autoplan-crit-plan.md: `npFirst` 'plain' the NP alone, the cards to the turn's rule; 'one' a crit and
      // the NP, 'oneAfter' the NP and a crit, the third card the rule's)
      if (npFirst === 'plain') turn.np = [p];
      else if (npFirst === 'only') { turn.np = [p]; turn.only = true; }
      else if (npFirst === 'refund') {
        // max-refund follow-ups for a later fire by the same servant: two Arts when the deck has them,
        // else Arts+Quick, else two Quick, else the NP colour (A1 otherwise only uses the NP colour)
        const deckCols = (input.data?.servants?.[facts.units[nps[0] - 1]?.name]?.cards ?? []).map((c) => CARD[Number(c)]);
        const nOf = (col) => deckCols.filter((x) => x === col).length;
        const c1 = nOf('arts') >= 2 || (nOf('arts') >= 1 && nOf('quick') >= 1) ? 'arts'
          : nOf('quick') >= 2 ? 'quick' : colour;
        const c2 = nOf('arts') >= 2 ? 'arts' : nOf('arts') >= 1 && nOf('quick') >= 1 ? 'quick'
          : nOf('quick') >= 2 ? 'quick' : colour;
        turn.chain = [p, `card:${p}:${c1}:stars`, `card:${p}:${c2}:stars`];
      } else turn.chain = npFirst === 'last' ? [owns.has('buster') ? `card:${p}:buster:stars` : card, `card:${p}:${second}:stars`, p]
        : npFirst === 'one' ? [card, p] : npFirst === 'oneAfter' ? [p, card]
          : npFirst ? [p, card, card] : [card, p, card];
    } else if (nps.length) {
      turn.np = nps.map((who) => placeOf(lineup, who, t));
      // H1: 'only' is a short play (listed NPs, no pad to three). Without it the sim fills the chain.
      if (npFirst === 'only' && turn.np.length < 3) turn.only = true;
    }
    else if (starTurn(lineup, t)) {
      // the turn before a card finisher's: Quick cards for the stars its crits need (a Quick card
      // from each servant on the field who has one, as a Chaldea plan stocks them)
      const quick = [1, 2, 3].filter((p) => { const who = timeline(facts, lineup).after[t]?.[p - 1]; return who && (facts.units[who - 1]?.quick ?? 0) > 0; });
      if (quick.length) turn.chain = [0, 1, 2].map((i) => `card:${quick[i % quick.length]}:quick`);
      else turn.cards = 'brave-chain';
    } else turn.cards = 'brave-chain';
    // B4 (docs/autoplan-crit-plan.md): a turn with NPs before a card finisher's: Quick cards before the NPs, not
    // after, where NPs that kill the field leave them nothing to hit; their stars carry over to the finisher's crits
    // (share 50361: Quick ahead of 亚瑟〔Prototype〕's Wave 1 NP; 46163 §21: ahead of 芦屋道满's, the Wave's
    // reinforcements BB's next)
    if (critCards && turn.np?.length && turn.np.length < 3 && !turn.chain && lineup.finish?.[t + 1] && slotList[t + 1]) {
      const tl = timeline(facts, lineup);
      const finPlace = placeOf(lineup, lineup.finish[t + 1], t);
      const quick = [1, 2, 3].filter((p) => { const who = tl.after[t]?.[p - 1]; return who && (facts.units[who - 1]?.quick ?? 0) > 0; })
        .sort((a, b) => (b === finPlace) - (a === finPlace));
      if (quick.length) {
        turn.chain = [...Array.from({ length: 3 - turn.np.length }, (_, i) => `card:${quick[i % quick.length]}:quick`), ...turn.np];
        delete turn.np;
      }
    }
    // B6c: a hand control cast on a condition: a reset (`hand` 'unless') left out when the hand already has this turn's
    // crit cards, a lock (`hand` 'next') cast only when it has the next turn's card finisher's; not on a step after
    // another that changes the hand this turn, an Order Change included (the condition reads the hand dealt as the turn
    // starts, as the run peeks)
    if (turn.do && owners.some((u) => u?.hand)) {
      let changed = false;
      turn.do = turn.do.map((step, i) => {
        const u = owners[i];
        const f = u && !u.spell ? factsOf(u) : null;
        let out = step;
        if (u?.hand && !changed) {
          const cards = u.hand === 'unless' ? handOf(turn.chain) : handOf(finChainAt(lineup, t + 1));
          if (cards) out = { ...step, ...(u.hand === 'unless' ? { unless: { cards } } : { if: { cards } }) };
        }
        // (an Order Change too: the one coming in takes over its place's cards, so a condition by place reads the one
        // who left; share 50361: BB's lock after 亚瑟〔Prototype〕 comes in)
        if (step?.swap || (f?.cards ?? []).some((c) => c === 'exclude' || c === 'reset' || c === 'recolour')) changed = true;
        return out;
      });
    }
    return [turn, owners];
  };
  // the hand a chain's crit cards need (plan.py HAND): "place:<p>:<colour>:<n>" each, a list where more than one
  const handOf = (chain) => {
    const m = new Map();
    for (const x of chain ?? []) {
      const g = /^card:(\d):(buster|arts|quick):stars$/.exec(String(x));
      if (g) m.set(`${g[1]}:${g[2]}`, (m.get(`${g[1]}:${g[2]}`) ?? 0) + 1);
    }
    const list = [...m].map(([k, n]) => `place:${k}:${n}`);
    return list.length > 1 ? list : list[0] ?? null;
  };
  // a card finisher's chain on turn t as turnOf writes it by default (the lock's condition the turn before), with the
  // places of turn t - 1 (the hand the lock keeps)
  const finChainAt = (lineup, t) => {
    const fin = lineup.finish?.[t];
    if (!fin) return null;
    const place = placeOf(lineup, fin, t - 1);
    if (!place) return null;
    const main = facts.units[fin - 1]?.deck ?? 'buster';
    const deck = (input.data?.servants?.[facts.units[fin - 1]?.name]?.cards ?? []).map((c) => CARD[Number(c)]).filter(Boolean);
    const count = (c) => deck.filter((x) => x === c).length;
    const other = ['arts', 'buster', 'quick'].filter((c) => c !== main).sort((a, b) => count(b) - count(a))[0];
    const card = (c) => `card:${place}:${c}:stars`;
    return !deck.length || count(main) >= 3 ? [card(main), card(main), card(main)] : [card(main), card(other), card(main)];
  };

  // (a skill cast a second time in the turn, `again`, is a use of its own)
  const nps0Of = (variants) => variants.some((v) => v.nps.length);
  const keyOf = (u) => (u.spell ? 'spell' : u.who === 'mc' ? `m${u.skill}` : `s${u.who}.${u.skill}`) + (u.again ? '!' : '');
  // a turn with no NP right before a card finisher's turn on the same Wave
  const starTurn = (lineup, t) => !lineup.fires[t] && !lineup.finish?.[t] && Boolean(lineup.finish?.[t + 1]) && slotList[t + 1]?.w === slotList[t].w;
  const same = (a, b) => a && b && a.turn === b.turn && a.out === b.out && a.in === b.in;
  const onFieldAt = (lineup, who, t) => who === 'mc' || who == null || placeOf(lineup, who, t) != null || (lineup.swap?.turn === t && who === lineup.swap.out);
  // ready: as the sim has it after the Waves before (cuts counted only where used); before any
  // Wave is run, the plan's own generous model
  // a servant the sim has asleep, stunned or sealed as this turn starts (by team place): none of its skills, and no
  // cut brings them back (奥伯龙's skill 3 puts its target to sleep for good; the search planned that servant's
  // skills on later turns all the same, and cuts for them as if they were cooling down)
  const blockedOf = (state, who) => who !== 'mc' && who != null && Boolean(state.blocked?.[who - 1]);
  const ready = (state, t, key) => {
    if (!key.startsWith('m') && blockedOf(state, Number(key.slice(1).split('.')[0]))) return false;
    if (state.cd) {
      if (key.startsWith('m')) return (state.mcCd?.[Number(key.slice(1)) - 1] ?? 0) <= 0;
      const [who, num] = key.slice(1).split('.').map(Number);
      return (state.cd[who - 1]?.[num - 1] ?? 0) <= 0;
    }
    return state.used[key] == null || t >= state.used[key] + (cdOf.get(key) ?? 1);
  };
  const usable = (state, lineup, t, key, who) => onFieldAt(lineup, who, t) && ready(state, t, key);

  // the line-ups that fit what is kept: an Order Change in the kept Waves is theirs, one the kept
  // Waves don't have can't be there, pinned steps need their servant (and target) on the field;
  // who fires the kept Waves doesn't matter, so line-ups that differ only there count once
  const fits = (lineup) => !(lineup.swap && !mcSwap)
    && (kept.swap ? same(lineup.swap, kept.swap) : !(lineup.swap && lineup.swap.turn < start))
    && !kept.pinned.some((list, w) => list.some((x) => x.use && (!onFieldAt(lineup, x.use.who, firstSlot[w]) || (x.use.target && placeOf(lineup, x.use.target, firstSlot[w]) == null))));
  const firesOf = Array.isArray(lineup) ? lineup : lineup?.fires;
  const shaped = !lineup || (firesOf.length === W && firesOf.every((x, w) => x.length === slotList.filter((y) => y.w === w).length));
  const givenUses = lineup?.uses ? slotList.flatMap((x, t) => (lineup.uses[x.w]?.[x.k] ?? []).map((u) => ({ ...u, turn: t }))) : null;
  const keepsTo = (l) => shaped && slotList.every((x, t) => {
    const want = firesOf[x.w]?.[x.k];
    if (t < start || !want) return true;
    if (t === T - 1) return want.length ? want.includes(l.fires[t]) : !l.fires[t];
    const fired = [...(l.fires[t] ? [l.fires[t]] : []), ...(l.more?.[t] ?? [])];
    return fired.length === want.length && fired.every((x) => want.includes(x));
  });
  const seenLineup = new Set();
  const usableLineups = (givenUses ? check.lineups.map((l) => ({ ...l, uses: givenUses })) : check.lineups).filter((l) => {
    if (!fits(l) || (finishers && !l.finish)) return false;
    if (lineup && !keepsTo(l)) return false;
    // A hold-ally alternate keeps the same fires as its parent; include its uses so it is not dropped.
    // Other line-ups still collapse on fires+swap+finish (kept-Wave fires count once).
    const k = JSON.stringify([l.fires.slice(start), l.swap, l.finish?.slice(start) ?? null, (l.holdAlly || l.holdSelf) ? l.uses : null, l.more ?? null]);
    if (seenLineup.has(k)) return false;
    seenLineup.add(k);
    return true;
  });
  // line-ups taken in turn from three orders: fewest command spells, fewest card Waves, least refund
  const orders = [
    usableLineups.slice().sort((a, b) => a.spells - b.spells || a.cards - b.cards || a.refund - b.refund),
    usableLineups.slice().sort((a, b) => a.cards - b.cards || a.refund - b.refund),
    usableLineups,
  ];
  const interleaved = [];
  for (let i = 0; interleaved.length < usableLineups.length; i++) {
    const x = orders[i % 3][Math.floor(i / 3)];
    if (x && !interleaved.includes(x)) interleaved.push(x);
  }
  // D1: a quick bound for each line-up: can each Wave's NP clear it with every skill on the field
  // ready, at the highest roll?  One run of that Wave alone per (Wave, who fires, who stands there),
  // kept.  Line-ups that pass come first; the others stay, last (the bound is one NP: a second may do).
  const bounds = new Map();
  // the bound's turn t: every skill on the field and the Mystic Code's, then the NP ({order, turn}: `order` the team's
  // places as the run has them, the field first)
  const boundTurn = (lineup, t, withCrits = false, awake = null) => {
    const firer = lineup.fires[t];
    const tl = timeline(facts, lineup);
    const field = tl.after[t].slice(0, 3);
    // an Order Change this turn: the one leaving casts its skills first, then the swap, as the turn builder orders it
    // (share 21812's Wave 2: 斯卡哈·斯卡蒂(Ruler)'s buffs on 坂田金时(Rider), then 奥伯龙 in; counted from the field after
    // the swap alone, the NP fell short)
    const before = tl.start[t];
    const leaving = mcSwap && lineup.swap?.turn === t && before.indexOf(lineup.swap.out) >= 0 && before.indexOf(lineup.swap.out) < 3
      && before.indexOf(lineup.swap.in) >= 3 ? lineup.swap.out : null;
    const order = leaving ? before.slice() : [...field, ...[1, 2, 3, 4, 5, 6].filter((x) => !field.includes(x))];
    const place = field.indexOf(firer) + 1;
    const first = [];
    if (leaving) {
      const at = before.indexOf(firer);
      facts.units[leaving - 1]?.skills?.forEach((sk) => {
        if (!sk || (sk.target && (at < 0 || at > 2))) return;
        const best = sk.options ? sk.options.reduce((a, b) => (buffValue(facts, b.facts, leaving, firer, false) > buffValue(facts, a.facts, leaving, firer, false) ? b : a)) : null;
        first.push({ skill: [before.indexOf(leaving) + 1, sk.num], ...(sk.target ? { target: at + 1 } : {}), ...(best ? { option: { pick: best.pick, dialog: best.dialog } } : {}) });
      });
      first.push({ master: mcSwap, swap: [before.indexOf(leaving) + 1, before.indexOf(lineup.swap.in) - 2] });
    }
    const steps = [{ spell: 'np', target: place }];
    field.forEach((who, i) => who && facts.units[who - 1]?.skills?.forEach((sk) => {
      // not a skill that empties the firer's own gauge (U-奥尔加玛丽's skill 3): its NP wouldn't fire
      if (!sk || (who === firer && sk.charge.some((c) => c.np < 0 && c.to === 'self'))) return;
      // (nor, where a later Wave is run after it, one that puts its firer to sleep (`awake`), as the search's sleepsOn has it:
      // 奥伯龙's skill 3 on 坂田金时(Rider), asleep on Wave 3 of share 21812.  Only that one: on another its buffs count, 27148)
      if (awake && sk.sleeps && (sk.target ? firer : who) === awake) return;
      const best = sk.options ? sk.options.reduce((a, b) => (buffValue(facts, b.facts, who, firer, false) > buffValue(facts, a.facts, who, firer, false) ? b : a)) : null;
      steps.push({ skill: [i + 1, sk.num], ...(sk.target ? { target: place } : {}), ...(best ? { option: { pick: best.pick, dialog: best.dialog } } : {}) });
    }));
    facts.mc.forEach((sk, i) => sk && !sk.swap && steps.push({ master: i + 1, ...(sk.target ? { target: place } : {}) }));
    // a skill that seals the allies' skills after theirs (as turnOf orders it)
    const sealOf = (st) => (st.skill ? facts.units[field[st.skill[0] - 1] - 1]?.skills?.[st.skill[1] - 1]?.seals ?? [] : []);
    const sealers = new Set(steps.filter((st) => sealOf(st).some((z) => z.to === 'others')).map((st) => st.skill[0]));
    const rankOf = (st) => (sealOf(st).length ? 1 : st.skill && sealers.has(st.skill[0]) ? 2 : 0);
    steps.sort((a, b) => rankOf(a) - rankOf(b));
    steps.unshift(...first);
    const qw = questWaves[slotList[t].w];
    if (facts.units[firer - 1]?.np?.area === 'one') steps.unshift({ enemy: biggestEnemy(qw) ?? 1 });
    // with crit cards, a second tier: the NP between two of its servant's cards, both critical (the search's NP turns
    // may take the crits: BB's NP on Wave 2 of share 46163 needs its two crit Busters)
    const colour = facts.units[firer - 1]?.np?.colour ?? 'buster';
    const fired = withCrits ? { chain: [`card:${place}:${colour}:crit`, place, `card:${place}:${colour}:crit`] } : { np: [place] };
    return { order, turn: { do: steps, ...fired }, key: `${firer}|${field.join(',')}${leaving ? `|${before.join(',')}` : ''}` };
  };
  const boundRun = (order, turns, waves, ready = false) => {
    const one = { ...input, hand: false, ...(ready ? { ready: true } : {}), team: { ...input.team, servants: order.map((who) => input.team.servants?.[who - 1] ?? null), plan: { waves: turns.map((turn) => ({ turns: [turn] })) } },
      settings: order.map((who) => input.settings?.[who - 1] ?? {}), data: { ...input.data, quest: { ...input.data.quest, waves } } };
    out.runs += 1;
    const r = runAt(one, 'high');
    return turns.every((_, i) => Boolean(r.waves[i]?.cleared));
  };
  const boundOf = (lineup, t, withCrits = false) => {
    const firer = lineup.fires[t];
    if (!firer || multi.has(slotList[t].w)) return true;           // a Wave over more turns: one NP needn't clear it from full HP
    const { order, turn, key: at } = boundTurn(lineup, t, withCrits);
    const key = `${withCrits ? 'n' : ''}${t}|${at}`;
    if (bounds.has(key)) return bounds.get(key);
    if (out.runs >= budget) return true;                 // no runs left to check it: it may (generous)
    const ok = boundRun(order, [turn], [questWaves[slotList[t].w]]);
    bounds.set(key, ok);
    return ok;
  };
  // §27: or, where that fails, with the Wave before it: its bound turn, then this one's, every skill cast on both whatever
  // its cooldown (the sim's `ready`: a bound, as generous as the one-Wave bound is on each), so the buffs that last into this
  // Wave count (21812's Wave 3: Wave 2's buffs still on 坂田金时(Rider); alone, every skill cast on Wave 3 isn't enough).
  // The team as the Wave before starts it
  const carryOf = (lineup, t) => {
    const firer = lineup.fires[t];
    const prev = lineup.fires[t - 1];
    if (!firer || !prev || t - 1 < start || multi.has(slotList[t].w) || multi.has(slotList[t - 1].w)) return false;
    // (the run's team as the timeline has it when the Wave before starts, so its places at each turn are the timeline's,
    // which boundTurn numbers its steps by: the field after any Order Change, or before it where one leaves)
    const tl = timeline(facts, lineup);
    const front = (x) => x.slice(0, 3).join(',');
    const placesOk = (k) => {
      const { order } = boundTurn(lineup, k);
      return lineup.swap?.turn === k ? order.join(',') === tl.start[k].join(',') : front(tl.after[k]) === front(tl.start[k]) && front(order) === front(tl.start[k]);
    };
    if (!placesOk(t - 1) || !placesOk(t)) return false;
    // (the Wave before as D1 passes it: with its two crit cards where its NP alone doesn't clear it, 21812's Wave 2)
    const a = boundTurn(lineup, t - 1, critCards && !boundOf(lineup, t - 1), firer);
    const b = boundTurn(lineup, t);
    const key = `w${t}|${a.turn.chain ? 'n' : ''}${a.key}|${b.key}|${tl.start[t - 1].join(',')}`;
    if (bounds.has(key)) return bounds.get(key);
    if (out.runs >= budget) return true;
    const ok = boundRun(tl.start[t - 1].slice(), [a.turn, b.turn], [questWaves[slotList[t - 1].w], questWaves[slotList[t].w]], true);
    bounds.set(key, ok);
    return ok;
  };
  // B2 (docs/autoplan-crit-plan.md): a card finisher's Wave, run alone with its brave chain as forced crits (each
  // a crit, cards and stars assumed) and every skill on the field ready, at the highest roll.  A Wave that doesn't
  // clear even then can't clear by crits: the line-up is dropped.  One run per (turn, finisher, field), kept
  const critBound = (lineup, t) => {
    const fin = lineup.finish?.[t];
    if (!fin || multi.has(slotList[t].w)) return true;
    const tl = timeline(facts, lineup);
    const field = tl.after[t].slice(0, 3);
    const key = `c${t}|${fin}|${field.join(',')}`;
    if (bounds.has(key)) return bounds.get(key);
    if (out.runs >= budget) return true;
    const order = [...field, ...[1, 2, 3, 4, 5, 6].filter((x) => !field.includes(x))];
    const place = field.indexOf(fin) + 1;
    const steps = [];
    field.forEach((who, i) => who && facts.units[who - 1]?.skills?.forEach((sk) => {
      if (!sk) return;
      const best = sk.options ? sk.options.reduce((a, b) => (buffValue(facts, b.facts, who, fin, false, true, facts.units[fin - 1]?.deck) > buffValue(facts, a.facts, who, fin, false, true, facts.units[fin - 1]?.deck) ? b : a)) : null;
      steps.push({ skill: [i + 1, sk.num], ...(sk.target ? { target: place } : {}), ...(best ? { option: { pick: best.pick, dialog: best.dialog } } : {}), charge: sk.charge.some((c) => c.np > 0) });
    }));
    facts.mc.forEach((sk, i) => sk && !sk.swap && steps.push({ master: i + 1, ...(sk.target ? { target: place } : {}) }));
    // the charges first (a buff that needs a gauge, U－奥尔加玛丽's skill 3, after her skill 2), the sealers last
    const sealOf = (st) => (st.skill ? facts.units[field[st.skill[0] - 1] - 1]?.skills?.[st.skill[1] - 1]?.seals ?? [] : []);
    const sealers = new Set(steps.filter((st) => sealOf(st).some((z) => z.to === 'others')).map((st) => st.skill[0]));
    const rankOf = (st) => (sealOf(st).length ? 3 : st.skill && sealers.has(st.skill[0]) ? 2 : st.charge ? 0 : 1);
    steps.sort((a, b) => rankOf(a) - rankOf(b));
    steps.forEach((st) => { delete st.charge; });
    const qw = questWaves[slotList[t].w];
    steps.unshift({ enemy: biggestEnemy(qw) ?? 1 });
    const main = facts.units[fin - 1]?.deck ?? 'buster';
    const deck = (input.data?.servants?.[facts.units[fin - 1]?.name]?.cards ?? []).map((c) => CARD[Number(c)]).filter(Boolean);
    const count = (c) => deck.filter((x) => x === c).length;
    const other = ['arts', 'buster', 'quick'].filter((c) => c !== main).sort((a, b) => count(b) - count(a))[0];
    const card = (c) => `card:${place}:${c}:crit`;
    const owned = ['buster', 'arts', 'quick'].filter((c) => count(c) > 0);
    // (and two of its cards around one of each other servant's: T3)
    const two = count(main) >= 2 ? [card(main), card(main)] : [card(main), card(other)];
    const mixed = field.filter((who) => who && who !== fin).map((who) => [two[0], `card:${field.indexOf(who) + 1}:${facts.units[who - 1]?.deck ?? 'buster'}:crit`, two[1]]);
    const chains = [[card(main), card(main), card(main)], ...(deck.length && count(main) < 3 ? [[card(main), card(other), card(main)]] : []),
      ...(owned.length === 3 ? [owned.map(card)] : []), ...mixed];
    let ok = false;
    for (const chain of chains) {
      const one = { ...input, hand: false, team: { ...input.team, servants: order.map((who) => input.team.servants?.[who - 1] ?? null), plan: { waves: [{ turns: [{ do: steps, chain }] }] } },
        settings: order.map((who) => input.settings?.[who - 1] ?? {}), data: { ...input.data, quest: { ...input.data.quest, waves: [qw] } } };
      out.runs += 1;
      if (runAt(one, 'high').waves[0]?.cleared) { ok = true; break; }
    }
    bounds.set(key, ok);
    return ok;
  };
  const passes = (l, withCrits = false) => l.fires.every((f, t) => t < start || boundOf(l, t) || carryOf(l, t) || (withCrits && boundOf(l, t, true)));
  const critOk = (l) => !l.finish || l.finish.every((f, t) => t < start || critBound(l, t));
  // (the NP alone first, then the NPs that clear only with their crits: counted with the others, they took the
  // line-ups' time from those whose NPs clear alone; share 91220 lost its sure plan, §23)
  const tier = (l) => (!critOk(l) ? 3 : passes(l) ? 0 : critCards && passes(l, true) ? 1 : 2);
  // (§24: and the fewest crit Waves first, ahead of the D1 tiers but for those failing both: the plan's crit odds are
  // every crit Wave's at once, so three crit Waves seldom reach the bar; share 48632's line-up, 谜之代行者C.I.E.L's crits
  // on Wave 1 and her NP on Waves 2 and 3, sat behind 53 crit-only ones, past where the finisher pass stops)
  const crits = (l) => (l.finish ?? []).filter((f, t) => f && t >= start).length;
  const rankOf = (l) => (tier(l) === 2 ? 1000 : 0) + crits(l) * 10 + tier(l);
  // (§50: a second-NP line-up only where the one NP of its turn can't clear it, at the bound: the rest only took time,
  // 1:33632's search ran through them, 20 → 134 s)
  const needMore = (l) => !l.more || Object.keys(l.more).some((t) => !boundOf(l, Number(t)));
  const ordered = interleaved.filter((l) => tier(l) < 3 && needMore(l)).sort((a, b) => rankOf(a) - rankOf(b));
  const picked = share && share.of > 1 ? ordered.filter((_, i) => i % share.of === share.n) : ordered;
  if (share && share.of > 1) lineups = Math.max(1, Math.ceil(lineups / share.of));
  // the kept Waves' cooldowns, as the sim leaves them (one run, shared by every line-up)
  const keptRun = kept.waves.length ? evaluate(kept.waves) : null;
  const keptCd = keptRun?.cd ? { cd: keptRun.cd, mcCd: keptRun.mcCd, blocked: keptRun.blocked } : {};
  for (const [n, lineup] of picked.entries()) {
    progress?.(n / picked.length);
    let states = [{ waves: kept.waves, used: { ...kept.used }, spells: 0, skills: 0, sure: 0, maybe: 0, left: 0, cards: 0, pinned: kept.waves.map(() => []),
      ...keptCd }];
    for (let t = start; t < T; t++) {
      const next = [];
      const slot = slotList[t];
      // pinned steps are on a Wave's first turn
      const pinList = slot.k === 0 ? kept.pinned[slot.w] ?? [] : [];
      // a card finisher on this turn (crit-card plans): the buffs are weighed for its cards, no NP fires
      const fin = lineup.finish?.[t] ?? null;
      const finColour = fin ? facts.units[fin - 1]?.deck ?? 'buster' : null;
      for (const state of states) {
        const firer = lineup.fires[t] || fin;
        // its NP (or cards) servant can't act this turn as the sim has it (put to sleep for good by an earlier
        // turn's 奥伯龙 skill 3): the line-up can't go on from here
        if (firer && state.blocked?.[firer - 1] === 'act') continue;
        const firesAgain = lineup.fires.slice(t + 1).includes(firer);
        const ownNps = lineup.fires[t] ? [...(lineup.more?.[t] ?? []), firer] : [];
        // pinned steps, the line-up's charge uses for this turn, and the other skills that would charge the NP servant
        const pins = pinList.filter((x) => x.use).map((x) => x.use);
        const pinnedEnemy = pinList.find((x) => x.enemy)?.enemy ?? null;
        const witness = lineup.uses.filter((u) => u.turn === t && !u.boost && (u.spell || usable(state, lineup, t, keyOf(u), u.who))
          && (u.spell || !pins.some((x) => !x.spell && keyOf(x) === keyOf(u))));
        // a witness use of a choice skill takes the option that charges most (the sim casts no option without one)
        const withOption = (u) => {
          const opts = !u.spell && u.who !== 'mc' ? facts.units[u.who - 1]?.skills?.[u.skill - 1]?.options : null;
          if (!opts || u.option) return u;
          const charge = (o) => o.facts.charge.reduce((n, c) => n + Math.max(0, c.np), 0);
          const best = opts.reduce((a, b) => (charge(b) > charge(a) ? b : a));
          return { ...u, option: { pick: best.pick, dialog: best.dialog } };
        };
        const base = [...pins, ...witness.map(withOption)];
        const all = [];
        facts.units.forEach((u) => u && u.skills.forEach((s) => {
          if (!s) return;
          if (s.options) for (const o of s.options) all.push({ who: u.who, skill: s.num, s: o.facts, option: { pick: o.pick, dialog: o.dialog } });
          else all.push({ who: u.who, skill: s.num, s });
        }));
        facts.mc.forEach((s, i) => s && !s.swap && all.push({ who: 'mc', skill: i + 1, s }));
        // a skill the line-up keeps for a later turn's charge isn't spent now (crit-card plans: the
        // line-up there is what lets the NP servant fire on the next Wave)
        // A card control a later card finisher's turn counts on (B6d) is kept for it too: not spent before, where it
        // would still be cooling down then
        const finNext = lineup.finish ? lineup.finish.findIndex((f, k) => k > t && f) : -1;
        // the casters of an exclude or reset on the field at card finisher's turn k who fire or finish at k + 1 (§22)
        const backOwners = (lineup, k) => (k >= 0 && slotList[k + 1] ? facts.units.filter((u) => u && onFieldAt(lineup, u.who, k)
          && (lineup.fires[k + 1] === u.who || lineup.finish?.[k + 1] === u.who)
          && u.skills.some((s) => s && (s.cards ?? []).some((c) => c === 'exclude' || c === 'reset'))).map((u) => u.who) : []);
        const cutReachesOwner = (x, o) => (x.s.shorten ?? []).some((sh) => sh.to === 'all' || (sh.to === 'self' && x.who === o)
          || (sh.to === 'others' && x.who !== o) || (sh.to === 'ally' && x.s.target));
        // (§55: a self-charge kept for its own servant's later NP may go now instead, when that servant fires nowhere
        // between: the gauge it gives waits for that NP; the later use is then skipped, cooling down)
        const firesBy = (who, a, b) => slotList.some((_, k) => k >= a && k < b && (lineup.fires[k] === who || (lineup.more?.[k] ?? []).includes(who) || lineup.finish?.[k] === who));
        const earlyOk = (x, u) => EARLY_SELF && x.who !== 'mc' && !x.s.target && u.who === x.who
          && x.s.charge.some((c) => c.np > 0 && (c.to === 'self' || c.to === 'all')) && !firesBy(x.who, t, u.turn)
          && (lineup.fires[u.turn] === x.who || (lineup.more?.[u.turn] ?? []).includes(x.who));
        const reserved = (x) => critCards && (lineup.uses.some((u) => !u.spell && !u.boost && u.turn > t && keyOf(u) === keyOf(x) && !earlyOk(x, u))
          || (!fin && finNext > t && (x.s.cards ?? []).some((c) => c === 'exclude' || c === 'recolour') && (cdOf.get(keyOf(x)) ?? 1) > finNext - t
            // (only by one still on the field then: 谜之代行者C.I.E.L, gone by Wave 1's Order Change in share 50361)
            && onFieldAt(lineup, x.who, finNext))
          // (a lock for the turn before it, B6c)
          || (finNext > t + 1 && (x.s.cards ?? []).includes('lock') && (cdOf.get(keyOf(x)) ?? 1) > finNext - 1 - t)
          // (§22: a cut that brings back the finisher's turn's own exclude or reset for the turn after, where its caster
          // acts with crit cards again: 魁札尔·科亚特尔's skill 2 and the Mystic Code's skill 3, kept for Wave 2 of share 97146)
          || (!fin && finNext > t && (x.s.shorten ?? []).length && backOwners(lineup, finNext).some((o) => cutReachesOwner(x, o))));
        // (a skill that puts its target to sleep for good isn't cast on one who fires again: its target is the
        // turn's NP servant, or its owner for a skill on itself)
        // Nor on the servant whose own skill the line-up counts on to kill it as this turn ends (哈贝特洛特's skill 3):
        // the sleep takes the buffs its target holds that carry 3004 (奥伯龙's skill 3, subState as the turn ends),
        // her 遅延発動(即死) among them, so she stays, asleep, and the one meant to come in doesn't (share 20858).
        // Nor on one a later Order Change sends out: the sleep can't be replaced (donotReplace: 梣, share 27148)
        const sleepsOn = (x) => {
          if (!x.s.sleeps) return false;
          const on = x.s.target ? firer : x.who;
          return lineup.fires.slice(t + 1).includes(on) || (lineup.sacrifice?.turn === t && lineup.sacrifice.who === on)
            || (lineup.swap && lineup.swap.turn > t && lineup.swap.out === on);
        };
        const free = all.filter((x) => usable(state, lineup, t, keyOf(x), x.who) && !base.some((u) => !u.spell && keyOf(u) === keyOf(x)) && !reserved(x) && !sleepsOn(x));
        // a self-drain on a card-finisher's turn doesn't empty a same-turn NP; the continuation
        // judges a later one.  On an NP turn the later-fire test stays (the drain would empty it).
        const loses = (x) => x.s.charge.some((c) => c.np < 0 && c.to === 'self') && !fin && lineup.fires.slice(t).includes(x.who);
        const withTarget = (x) => ({ who: x.who, skill: x.skill, ...(x.s.target && firer ? { target: firer } : {}), ...(x.option ? { option: x.option } : {}) });
        // a choice skill: only its best option for this NP (one use of a skill a turn)
        const bestPer = (list) => [...list.reduce((m, x) => (m.has(x.key) && m.get(x.key).v >= x.v ? m : m.set(x.key, x)), new Map()).values()];
        // a skill that empties its own servant's gauge is still a buff when a charge of that servant's own can fill it
        // again after it, the same turn (U－奥尔加玛丽's skill 3, then her skill 2's 300%: orderIn casts it before the charges)
        // (the refill rides along with it: `with`, tryUses casts both)
        // (the turn's own charges too: the line-up's witness has U－奥尔加玛丽's skill 2 already)
        const refillOf = (x) => [...free, ...base.filter((u) => !u.spell && u.who !== 'mc').map((u) => ({ ...u, s: factsOf(u) }))]
          .find((y) => keyOf(y) !== keyOf(x) && y.who === x.who && (y.s?.charge ?? []).some((c) => c.np >= 100 && (c.to === 'self' || c.to === 'all')));
        // A gauge-gated drain may borrow a ready charge reserved by chargeCheck: its buff/refund can replace
        // that future charge. Keep readiness/sleep checks and let the simulated continuation judge the cost.
        // (`before`: 诸葛孔明 and 梅林's on the turn she fires, share 82297)
        const fillers = (x) => all.filter((y) => y.who !== x.who && usable(state, lineup, t, keyOf(y), y.who) && !sleepsOn(y) && !loses(y) && y.s.charge.some((c) => c.np > 0
          && (c.to === 'all' || c.to === 'ally' || (c.to === 'others' && y.who !== x.who))))
          .map((y) => ({ who: y.who, skill: y.skill, rank: 2, ...(y.s.target ? { target: x.who } : {}), ...(y.option ? { option: y.option } : {}) }));
        const ownFill = (x) => free.filter((y) => keyOf(y) !== keyOf(x) && y.who === x.who && y.s.charge.some((c) => c.np > 0 && (c.to === 'self' || c.to === 'all')))
          .map((y) => ({ who: y.who, skill: y.skill, ...(y.option ? { option: y.option } : {}) }));
        // A5 on a card-finisher's turn: a same-servant charge still cooling (even one chargeCheck
        // reserved for a later NP) comes back with ready cuts and fills a gauge-gated buff
        // (`npNeed && fin`, before the drain).  Cuts keep rank 1 so a filler's rank 2 cannot
        // schedule them after the charge they bring back.  The continuation judges the later NP.
        const cutOwnFill = (x) => {
          if (!fin || x.who === 'mc') return [];
          const leftOf = (y) => (y.who === 'mc' ? state.mcCd?.[y.skill - 1] : state.cd?.[y.who - 1]?.[y.skill - 1]) ?? 0;
          const cutReaches = (sh, cutter, owner) => (sh.to === 'self' && cutter.who === owner) || sh.to === 'all'
            || (sh.to === 'others' && cutter.who !== owner) || (sh.to === 'ally' && owner === x.who);
          const reach = (c, owner) => (c.s.shorten ?? []).filter((sh) => cutReaches(sh, c, owner)).reduce((n, sh) => n + sh.by, 0);
          const aimed = (c, owner) => ({ who: c.who, skill: c.skill, rank: 1, ...(c.s.target ? { target: owner } : {}), ...(c.option ? { option: c.option } : {}) });
          const out = [];
          for (const y of all) {
            if (y.who !== x.who || y.who === 'mc' || keyOf(y) === keyOf(x)) continue;
            if (!y.s.charge.some((c) => c.np > 0 && (c.to === 'self' || c.to === 'all'))) continue;
            if (usable(state, lineup, t, keyOf(y), y.who) || !onFieldAt(lineup, y.who, t) || blockedOf(state, y.who) || loses(y)) continue;
            if (base.some((u) => !u.spell && keyOf(u) === keyOf(y))) continue;
            const need = leftOf(y);
            if (!(need > 0)) continue;
            const baseCuts = base.filter((u) => !u.spell && u.who !== 'mc').map((u) => all.find((z) => keyOf(z) === keyOf(u)))
              .filter((c) => c && reach(c, y.who) > 0);
            const cutsIt = (c) => c.who !== 'mc' && keyOf(c) !== keyOf(y) && !loses(c)
              && (c.s.shorten ?? []).some((sh) => cutReaches(sh, c, y.who) && sh.by >= need);
            const inBase = baseCuts.find(cutsIt);
            const cutter = inBase ?? free.find(cutsIt);
            if (cutter) {
              if (!inBase) out.push(aimed(cutter, y.who));
              out.push({ who: y.who, skill: y.skill, ...(y.option ? { option: y.option } : {}) });
              continue;
            }
            const pool = [...baseCuts.map((c) => ({ c, inBase: true })), ...free.filter((c) => !baseCuts.some((b) => keyOf(b) === keyOf(c))).map((c) => ({ c, inBase: false }))]
              .filter(({ c }) => keyOf(c) !== keyOf(y) && keyOf(c) !== keyOf(x) && !loses(c) && reach(c, y.who) > 0)
              .sort((a, b) => b.inBase - a.inBase || reach(b.c, y.who) - reach(a.c, y.who));
            const take = [];
            let cut = 0;
            for (const p of pool) { if (cut >= need) break; take.push(p); cut += reach(p.c, y.who); }
            if (cut < need || take.length < 2) continue;
            out.push(...take.filter((p) => !p.inBase).map((p) => aimed(p.c, y.who)));
            out.push({ who: y.who, skill: y.skill, ...(y.option ? { option: y.option } : {}) });
          }
          return out;
        };
        const firstKeys = (list) => {
          const seen = new Set();
          return list.filter((u) => u.spell || (!seen.has(keyOf(u)) && seen.add(keyOf(u))));
        };
        const buffs = firer ? bestPer(free.filter((x) => (!loses(x) || refillOf(x)) && (!x.s.target || placeOf(lineup, firer, t) != null))
          .map((x) => ({ use: loses(x) ? { ...withTarget(x), with: withTarget(refillOf(x)), ...(x.s.npNeed ? { before: fillers(x) } : {}) }
            // a buff that needs a gauge its servant hasn't (U－奥尔加玛丽's skill 3 on her card finisher's turn): her own
            // charges before it (her skill 2's 300%), and the others'
            : x.s.npNeed && fin && x.who !== 'mc' ? { ...withTarget(x), before: firstKeys([...ownFill(x), ...cutOwnFill(x), ...fillers(x)]) } : withTarget(x),
            v: buffValue(facts, x.s, x.who === 'mc' ? null : x.who, firer, firesAgain, critCards, finColour), key: keyOf(x) }))
          .filter((x) => x.v > 0)) : [];
        // a buff cast again in the same turn, the cuts aimed at its servant bringing it back (阿周那〔Alter〕's skill 1,
        // both 光之高扬斯卡娅's skill 1 cutting it by 2, cast again: share 56811); one candidate: the buff, the cuts, the buff
        // A drain and its refill (U－奥尔加玛丽's skills 3 and 2) twice: the refill and the drain, the cuts and the others'
        // charges (the gauge the second drain needs), the drain again and the refill again for her NP (share 98752)
        // (the turn's own uses too, a charge that buffs as well: 诸葛孔明's skill 1 on 领主洛格雷斯, cut by his skill 3
        // and the Mystic Code's, cast twice: share 86640)
        const ownBuffs = firer ? base.filter((u) => !u.spell && u.who !== 'mc' && !u.with && !u.before)
          .map((u) => ({ use: u, key: keyOf(u), v: buffValue(facts, factsOf(u), u.who, firer, firesAgain, critCards, finColour), own: true }))
          .filter((b) => b.v > 0) : [];
        for (const b of firer ? [...buffs.slice(), ...ownBuffs] : []) {
          const o = b.use.who;
          const sk = o !== 'mc' ? facts.units[o - 1]?.skills?.[b.use.skill - 1] : null;
          const drain = Boolean(b.use.with);
          if (!sk || (b.use.before && !drain)) continue;
          const refillSk = drain ? facts.units[o - 1]?.skills?.[b.use.with.skill - 1] : null;
          const need = Math.max(sk.cd, refillSk?.cd ?? 0);
          const reach = (y, sh) => sh.to === 'all' || (sh.to === 'self' && y.who === o) || (sh.to === 'others' && y.who !== o) || (sh.to === 'ally' && y.s.target);
          // (the turn's own uses too: 光之高扬斯卡娅's skill 1, the line-up's charge on her)
          const own = base.filter((u) => !u.spell).map((u) => ({ who: u.who, skill: u.skill, s: factsOf(u), ...(u.option ? { option: u.option } : {}) })).filter((y) => y.s);
          const cutters = [...free, ...own].filter((y) => keyOf(y) !== b.key && (!drain || keyOf(y) !== keyOf(b.use.with)) && !loses(y) && (y.s.shorten ?? []).some((sh) => reach(y, sh)))
            .map((y) => ({ y, by: (y.s.shorten ?? []).filter((sh) => reach(y, sh)).reduce((n, sh) => n + sh.by, 0) })).sort((a, c) => c.by - a.by);
          const take = [];
          let cut = 0;
          for (const c of cutters) { if (cut >= need) break; take.push(c.y); cut += c.by; }
          if (cut < need) continue;
          const cuts = take.map((y) => ({ who: y.who, skill: y.skill, ...(y.s.target ? { target: o } : {}), ...(y.option ? { option: y.option } : {}) }));
          if (!drain) { buffs.push({ use: { ...b.use, again: true, before: b.own ? cuts : [b.use, ...cuts] }, v: b.v, key: `${b.key}!` }); continue; }
          const { with: refill, before: fill = [], ...drainUse } = b.use;
          buffs.push({ use: { ...drainUse, again: true, rank: 4.5,
            before: [{ ...refill, rank: 1.5 }, { ...drainUse, rank: 1.6 }, ...cuts, ...fill], with: { ...refill, again: true, rank: 4.6 } }, v: b.v, key: `${b.key}!` });
        }
        const chargers = firer && !fin ? bestPer(free.filter((x) => !loses(x) && x.s.charge.some((c) => c.np > 0 && (c.to === 'all' || c.to === 'ally'
          || (c.to === 'self' && x.who === firer) || (c.to === 'others' && x.who !== firer))))
          .map((x) => ({ use: withTarget(x), key: keyOf(x), v: x.s.charge.reduce((n, c) => n + Math.max(0, c.np), 0) }))) : [];
        // A5: a charge still cooling down comes back this turn when a ready skill cuts its cooldown
        // far enough (U-奥尔加玛丽's skill 1 before her skill 2): the cut, then the charge
        if (firer && state.cd) {
          // the cuts among the turn's own uses, with their facts (a use's target is the firer)
          const baseCuts = base.filter((u) => !u.spell && u.who !== 'mc').map((u) => all.find((x) => keyOf(x) === keyOf(u)))
            .filter((x) => x && (x.s.shorten ?? []).length);
          const left = (x) => (x.who === 'mc' ? state.mcCd?.[x.skill - 1] : state.cd[x.who - 1]?.[x.skill - 1]) ?? 0;
          const cutReaches = (sh, cutter, owner) => (sh.to === 'self' && cutter.who === owner) || sh.to === 'all'
            || (sh.to === 'others' && cutter.who !== owner) || (sh.to === 'ally' && owner === firer);
          for (const x of all) {
            if (x.who === 'mc' || usable(state, lineup, t, keyOf(x), x.who) || !onFieldAt(lineup, x.who, t) || blockedOf(state, x.who) || loses(x)) continue;
            if (base.some((u) => !u.spell && keyOf(u) === keyOf(x)) || chargers.some((c) => c.key === keyOf(x))) continue;
            if (!x.s.charge.some((c) => c.np > 0 && (c.to === 'all' || c.to === 'ally' || (c.to === 'self' && x.who === firer) || (c.to === 'others' && x.who !== firer)))) continue;
            // a cut the turn already uses (光之高扬斯卡娅's skill 1, a charge too) comes first by itself
            const cutsIt = (c) => c.who !== 'mc' && keyOf(c) !== keyOf(x) && !loses(c)
              && (c.s.shorten ?? []).some((sh) => cutReaches(sh, c, x.who) && sh.by >= left(x));
            const inBase = baseCuts.find(cutsIt);
            const cutter = inBase ?? free.find(cutsIt);
            const v = x.s.charge.reduce((n, c) => n + Math.max(0, c.np), 0);
            if (cutter) {
              chargers.push({ use: withTarget(x), ...(inBase ? {} : { also: [withTarget(cutter)] }), key: keyOf(x), cutKeys: [keyOf(cutter)], v });
              continue;
            }
            // or several cuts that add up, one that picks an ally aimed at the charge's servant (领主洛格雷斯's skill 3 and
            // the Mystic Code's on 诸葛孔明, his skill 1 back for 领主洛格雷斯's NP on Wave 2: share 86640)
            const reach = (c) => (c.s.shorten ?? []).filter((sh) => sh.to === 'all' || (sh.to === 'self' && c.who === x.who)
              || (sh.to === 'others' && c.who !== x.who) || (sh.to === 'ally' && c.s.target)).reduce((n, sh) => n + sh.by, 0);
            const pool = [...baseCuts.map((c) => ({ c, inBase: true })), ...free.filter((c) => !baseCuts.some((b) => keyOf(b) === keyOf(c))).map((c) => ({ c, inBase: false }))]
              .filter(({ c }) => keyOf(c) !== keyOf(x) && !loses(c) && reach(c) > 0).sort((a, b) => b.inBase - a.inBase || reach(b.c) - reach(a.c));
            const take = [];
            let cut = 0;
            for (const p of pool) { if (cut >= left(x)) break; take.push(p); cut += reach(p.c); }
            if (cut < left(x) || take.length < 2) continue;
            const aimed = (c) => ({ who: c.who, skill: c.skill, ...(c.s.target ? { target: x.who } : {}), ...(c.option ? { option: c.option } : {}) });
            chargers.push({ use: withTarget(x), also: take.filter((p) => !p.inBase).map((p) => aimed(p.c)), key: keyOf(x), cutKeys: take.filter((p) => !p.inBase).map((p) => keyOf(p.c)), v });
          }
          // buffs a cut the turn already uses brings back (Ciel's skills 1 and 2 after 光之高扬斯卡娅's skill 1)
          for (const x of all) {
            if (x.who === 'mc' || usable(state, lineup, t, keyOf(x), x.who) || !onFieldAt(lineup, x.who, t) || blockedOf(state, x.who) || loses(x)) continue;
            if (base.some((u) => !u.spell && keyOf(u) === keyOf(x)) || buffs.some((b) => b.key === keyOf(x))) continue;
            if (!baseCuts.some((c) => keyOf(c) !== keyOf(x) && (c.s.shorten ?? []).some((sh) => cutReaches(sh, c, x.who) && sh.by >= left(x)))) continue;
            if (x.s.target && placeOf(lineup, firer, t) == null) continue;
            const v = buffValue(facts, x.s, x.who, firer, firesAgain, critCards, finColour);
            if (v > 0) buffs.push({ use: withTarget(x), v, key: keyOf(x) });
          }
        }

        // a skill the sim skips (still cooling down: the cooldown cuts are counted generously) is dropped
        let aimNow = pinnedEnemy;
        let npFirstNow = false;
        let finShapeNow = null;
        const tryUses = (uses0, nps = ownNps, aim = aimNow, npFirst = npFirstNow, cards = null) => {
          // a drain and the charge that fills its servant again (`with`): both, once each
          // (the refill after the drain: `refill`, orderIn)
          if (uses0.some((u) => u.with || u.before)) {
            // a use given a place of its own (`rank`) keeps it where the same skill comes in without one too
            const ranks = new Map();
            for (const u of uses0) for (const x of [u, ...(u.before ?? []), ...(u.with ? [u.with] : [])]) if (!x.spell && x.rank != null)
              ranks.set(keyOf(x), ranks.has(keyOf(x)) ? Math.min(ranks.get(keyOf(x)), x.rank) : x.rank);
            const seen = new Set();
            const refills = new Set(uses0.filter((u) => u.with).map((u) => keyOf(u.with)));
            uses0 = uses0.flatMap((u) => (u.with || u.before ? [...(u.before ?? []), (({ with: _, before: __, ...rest }) => rest)(u), ...(u.with ? [u.with] : [])] : [u]))
              .filter((u) => u.spell || (!seen.has(keyOf(u)) && seen.add(keyOf(u))))
              .map((u) => (!u.spell && refills.has(keyOf(u)) ? { ...u, refill: true } : u));
            uses0 = uses0.map((u) => (!u.spell && u.rank == null && ranks.has(keyOf(u)) ? { ...u, rank: ranks.get(keyOf(u)) } : u));
          }
          // a branching skill aimed at its own caster casts its other branch (三十羽の鳥: stars, not the NP the facts
          // count): aimed at the firer instead, or the first other on the field
          if (uses0.some((u) => !u.spell && u.target != null && u.target === u.who && factsOf(u)?.notSelf)) {
            const field = timeline(facts, lineup).after[t].slice(0, 3);
            uses0 = uses0.map((u) => {
              if (u.spell || u.target == null || u.target !== u.who || !factsOf(u)?.notSelf) return u;
              const to = firer !== u.who && field.includes(firer) ? firer : field.find((x) => x && x !== u.who) ?? null;
              return to ? { ...u, target: to } : u;
            });
          }
          const uses = beforeSeal(uses0);
          // (before any Wave is run, nothing cools: the battle's first turn)
          const cooling = (x) => (state.cd?.[x.who - 1]?.[x.skill - 1] ?? 0) > 0;
          const [turn, owners] = turnOf(lineup, t, uses, nps, aim, npFirst, cards, cooling, finShapeNow);
          const r = evaluate(withTurn(state.waves, slot, turn));
          if (!r) return null;
          const gone = r.skipped.map((i) => owners[i]).filter((u) => u && !pins.includes(u));
          if (gone.length) return tryUses(uses.filter((u) => !gone.includes(u)), nps, aim, npFirst, cards);
          // the steps that are pinned, as written in this turn (tidying leaves them)
          const pinned = turn.do ? turn.do.filter((step, i) => (owners[i] && pins.includes(owners[i])) || (pinnedEnemy && 'enemy' in step)).map((x) => JSON.stringify(x)) : [];
          return { uses, turn, r, nps, pinned, aim, npFirst, ...(cards ? { cards } : {}) };
        };
        // a turn that sets up the Wave's next NP (a turn before its last, no NP that deals damage): the
        // skills that charge and the buffs that last into the next turn spent, then every support NP
        // that is full fired (幼体／提亚马特's: their buffs carry the next turn's NP and crits); with the
        // buffs, and with the charges alone (the buffs saved for the turn that fires)
        // a skill that seals the allies' skills for turns to come (诺克娜蕾·雅兰杜's skill 2, 3 turns): the
        // charges the line-up has them use in those turns are used now, before it (玄奘三藏's skill 1 on
        // Wave 1 for his NP on Wave 2); the later turn finds them cooling down
        const beforeSeal = (uses) => {
          const seal = uses.map((u) => (u.spell ? null : { u, f: factsOf(u) })).find((x) => x?.f?.seals?.some((z) => z.turns > 1));
          if (!seal) return uses;
          const span = Math.max(...seal.f.seals.map((z) => z.turns));
          const all = seal.f.seals.some((z) => z.to === 'all');
          // (one coming in by this turn's Order Change, after the sealer left, isn't sealed)
          const afterIt = lineup.swap?.turn === t && lineup.swap.out === seal.u.who ? lineup.swap.in : null;
          const sealed = (who) => who !== 'mc' && who !== afterIt && (all || who !== seal.u.who);
          const pulled = lineup.uses.filter((u) => !u.spell && !u.boost && u.turn > t && u.turn < t + span && sealed(u.who)
            && placeOf(lineup, u.who, t) != null && usable(state, lineup, t, keyOf(u), u.who)
            && !uses.some((x) => !x.spell && keyOf(x) === keyOf(u)))
            .map((u) => ({ who: u.who, skill: u.skill, ...(u.target ? { target: u.target } : {}) }));
          return pulled.length ? [...uses, ...pulled] : uses;
        };
        // several NPs this turn (the last of a Wave that one NP doesn't clear): `best` the turn so far
        const manyNps = (st, best, uses0) => {
          const field = timeline(facts, lineup).after[t].slice(0, 3);
          const attacks = (who) => who && ['all', 'one'].includes(facts.units[who - 1]?.np?.area);
          const attackers = field.filter(attacks);
          const supports = field.filter((who) => who && supportNp(facts.units[who - 1]));
          if (attackers.length + supports.length < 2 || !attackers.includes(firer)) return null;
          const owner = (x) => (x.who === 'mc' ? null : x.who);
          const helps = (x) => x.s.charge.some((c) => c.np > 0) || (x.s.debuffs ?? []).length
            || attackers.some((a) => buffValue(facts, x.s, owner(x), a, false, critCards) > 0);
          // one use a skill (a choice skill: its first option that helps), not one that empties an attacker's gauge
          const picked = new Map();
          for (const x of free) {
            if (picked.has(keyOf(x)) || uses0.some((u) => !u.spell && keyOf(u) === keyOf(x))) continue;
            if (x.s.charge.some((c) => c.np < 0 && c.to === 'self') && attackers.includes(x.who)) continue;
            if (helps(x)) picked.set(keyOf(x), x);
          }
          const more = [...picked.values()];
          if (!more.length && best.nps.length > 1) return null;
          // a buff that picks an ally (no charge in it) goes to the attacker it helps most, the firer on a tie (the
          // Mystic Code's Arts up on the Arts NP, not on 克琳希德's: share 89774)
          const bestFor = (s, owner) => attackers.reduce((b, a) => (buffValue(facts, s, owner, a, false, critCards) > buffValue(facts, s, owner, b, false, critCards) ? a : b), firer);
          const aimed = (s) => s?.target && !s.charge.some((c) => c.to === 'ally' && c.np > 0);
          const aim = (x, to) => ({ who: x.who, skill: x.skill, ...(x.s.target ? { target: to === firer && aimed(x.s) ? bestFor(x.s, x.who === 'mc' ? null : x.who) : to } : {}), ...(x.option ? { option: x.option } : {}) });
          // the turn's own uses too
          uses0 = uses0.map((u) => {
            const f = u.spell ? null : factsOf(u);
            return f && u.target === firer && aimed(f) ? { ...u, target: bestFor(f, u.who === 'mc' ? null : u.who) } : u;
          });
          // a first run with every skill aimed at the firer: who is still short of full
          const probe = tryUses([...uses0, ...more.map((x) => aim(x, firer))], [firer]);
          if (!probe) return null;
          const gaugeOf = (who) => probe.r.gauges[(placeOf(lineup, who, t) ?? 0) - 1] ?? 0;
          // (the support NPs too: their buffs or debuffs come before the attackers')
          const short = [...supports, ...attackers].filter((a) => a !== firer && gaugeOf(a) < 100).sort((a, b) => gaugeOf(b) - gaugeOf(a));
          // a charge that picks an ally: all on the firer (its overcharge), or to the attacker furthest from full
          // while the firer stays full (more NPs); both are tried
          // (every targeted charge of the turn, those the turn already had included): each short attacker gets
          // the smallest that fills it (the Mystic Code's +10%), the big ones stay on the firer
          const pool = [...uses0.filter((u) => !u.spell).map((u) => ({ u, s: factsOf(u) })), ...more.map((x) => ({ u: aim(x, firer), s: x.s }))];
          const giveOf = (p) => (p.s?.target && p.u.target === firer ? p.s.charge.filter((c) => c.to === 'ally').reduce((n, c) => n + Math.max(0, c.np), 0) : 0);
          // what the firer has to spare above 100%: its gauge without the charges aimed at it, run, plus those
          // (the gauge itself stops at its NP level's cap: an NP1 firer reads 100% however much it was given)
          const given = pool.filter((p) => giveOf(p) > 0);
          let spare = gaugeOf(firer) - 100;
          if (given.length) {
            const bare = tryUses([...uses0.filter((u) => u.spell), ...pool.filter((p) => giveOf(p) === 0).map((p) => p.u)], [firer]);
            if (bare) spare = (bare.r.gauges[(placeOf(lineup, firer, t) ?? 0) - 1] ?? 0) + given.reduce((n, p) => n + giveOf(p), 0) - 100;
          }
          const moved = new Map();
          for (const a of short) {
            let lack = 100 - gaugeOf(a);
            while (lack > 0) {
              const fits = pool.filter((p) => !moved.has(p) && giveOf(p) > 0 && giveOf(p) <= spare).sort((x, y) => giveOf(x) - giveOf(y));
              const p = fits.find((x) => giveOf(x) >= lack) ?? fits.at(-1);
              if (!p) break;
              moved.set(p, a);
              spare -= giveOf(p);
              lack -= giveOf(p);
            }
          }
          const spread = [...uses0.filter((u) => u.spell), ...pool.map((p) => (moved.has(p) ? { ...p.u, target: moved.get(p) } : p.u))];
          const perms = (list) => (list.length <= 1 ? [list] : list.flatMap((x, i) => perms(list.filter((_, j) => j !== i)).map((p) => [x, ...p])));
          let pick = null;
          const lists = [[...uses0, ...more.map((x) => aim(x, firer))]];
          if (JSON.stringify(spread) !== JSON.stringify(lists[0])) lists.push(spread);
          // and every way to split the targeted charges between the firer and the allies short of full (up to the
          // four biggest, so 81 at most), each run once with the default order: the splits where the most NPs are
          // full, the least HP left, tried in every order below (the share's 夏の妖精 on herself, the Mystic
          // Code's +10% twice on 克琳希德: share 89774)
          if (given.length && short.length) {
            const moving = given.slice().sort((x, y) => giveOf(y) - giveOf(x)).slice(0, 4);
            const to = [firer, ...short];
            let best = null;
            const n = to.length ** moving.length;
            for (let code = 0; code < n; code++) {
              const where = new Map();
              let c = code;
              for (const p of moving) { where.set(p, to[c % to.length]); c = Math.floor(c / to.length); }
              if (moving.every((p) => where.get(p) === firer)) continue;
              const list = [...uses0.filter((u) => u.spell), ...pool.map((p) => (where.has(p) && where.get(p) !== firer ? { ...p.u, target: where.get(p) } : p.u))];
              const g = tryUses(list, [firer]);
              if (!g) continue;
              const fullNow = [...supports, ...attackers].filter((a) => (g.r.gauges[(placeOf(lineup, a, t) ?? 0) - 1] ?? 0) >= 100).length;
              if (!best || fullNow > best.full) best = { list, full: fullNow };
            }
            if (best && !lists.some((l) => JSON.stringify(l) === JSON.stringify(best.list))) lists.push(best.list);
          }
          for (const all of lists) {
            const second = all === lists[0] ? probe : tryUses(all, [firer]);
            if (!second) continue;
            const full = (who) => (second.r.gauges[(placeOf(lineup, who, t) ?? 0) - 1] ?? 0) >= 100;
            const others = attackers.filter((a) => a !== firer && full(a));
            const sup = supports.filter(full);
            if (!others.length && !sup.length) continue;
            // every order of the others (two at most: the field is three), the support NPs first or among
            // them, the firer last and then first (the order of a chain decides what each NP meets)
            const orders = [...perms([...sup, ...others]).map((p) => [...p, firer]), ...perms(others).map((p) => [...sup, firer, ...p])];
            for (const nps of orders) {
              const g = tryUses(all, nps);
              if (g && (!pick || (g.r.sure && !pick.r.sure) || (g.r.sure === pick.r.sure && g.r.left < pick.r.left))) pick = g;
              if (pick?.r.sure) return pick;
            }
          }
          // no clear: each buff that picks an ally tried on each other attacker (the sim knows whose NP hits harder)
          if (pick && !pick.r.sure) {
            for (const [i, u] of pick.uses.entries()) {
              const f = u.spell ? null : factsOf(u);
              if (!f || !aimed(f) || u.target == null) continue;
              for (const a of attackers) {
                if (a === u.target) continue;
                const g = tryUses(pick.uses.map((x, j) => (j === i ? { ...x, target: a } : x)), pick.nps);
                if (g && ((g.r.sure && !pick.r.sure) || (g.r.sure === pick.r.sure && g.r.left < pick.r.left))) pick = g;
                if (pick.r.sure) return pick;
              }
            }
          }
          return pick;
        };
        const setUp = (st, uses0, plain) => {
          const ahead = lineup.fires.map((x, k) => x || lineup.finish?.[k] || 0);
          const targetAt = ahead.findIndex((x, k) => k > t && x && slotList[k]?.w === slot.w);
          const target = targetAt >= 0 ? ahead[targetAt] : null;
          if (!target) return [];
          const tColour = !lineup.fires[targetAt] && lineup.finish?.[targetAt] ? facts.units[target - 1]?.deck ?? 'buster' : null;
          const lasting = (x) => (x.s.buffs ?? []).length > 0 && x.s.buffs.every((b) => b.turns < 0 || b.turns >= 2);
          const aimedAt = (to) => (x) => ({ who: x.who, skill: x.skill, ...(x.s.target ? { target: to } : {}), ...(x.option ? { option: x.option } : {}) });
          const aimed = aimedAt(target);
          // every ready skill: what the line-up keeps for the NP's turn is spent here instead (its charge stays)
          const ready = all.filter((x) => usable(state, lineup, t, keyOf(x), x.who) && !uses0.some((u) => !u.spell && keyOf(u) === keyOf(x)));
          const charges = ready.filter((x) => x.who !== 'mc' && !loses(x) && x.s.charge.some((c) => c.np > 0));
          // the buffs that last into the next turn, and the delayed skills that land on it (伊什塔尔's skill 3)
          const owner = (x) => (x.who === 'mc' ? null : x.who);
          const helping = ready.filter((x) => !loses(x) && !x.s.charge.some((c) => c.np > 0) && (!x.s.target || placeOf(lineup, target, t) != null)
            && ((lasting(x) && buffValue(facts, x.s, owner(x), target, true, critCards, tColour) > 0) || laterValue(facts, x.s, owner(x), target, critCards, tColour, placeOf(lineup, target, t) != null) > 0)).map(aimed);
          // a charge that picks an ally goes to the next NP's servant, or to a support NP's servant it fills
          // (阿蒂拉·the·San〔ta〕's skill 1 brings 幼体／提亚马特 to 100%)
          const holders = facts.units.filter((u) => u && u.who !== target && supportNp(u)
            && placeOf(lineup, u.who, t) != null).map((u) => u.who);
          // and the NPs the line-up fires here for their charge (`boost`: chargeCheck), fired with them
          const boosts = lineup.uses.filter((u) => u.boost && u.turn === t && placeOf(lineup, u.boost, t) != null).map((u) => u.boost);
          const aims = charges.some((x) => x.s.target) ? [target, ...holders] : [target];
          const out = [];
          const seen = new Set();
          for (const to of aims) {
            const charging = charges.map(aimedAt(to));
            // a card finisher's: also only the skills that shape its hand (伊什塔尔's skill 3), the rest kept for its turn
            const shaping = tColour ? helping.filter((u) => factsOf(u)?.later?.facts?.cards?.includes('exclude')) : [];
            // (with boosts: the line-up's own uses alone too, the charges it keeps for the NP's turn kept)
            // (with boosts: every charge but those that only fill the NPs fired now, their gauges emptied by it (the
            // Elizabeths' skill 2 kept for their NPs on the next turn, ヘクトール's skill 3 before he leaves: share 97529);
            // and the line-up's own uses alone, the charges it keeps for the NP's turn kept)
            const tl = timeline(facts, lineup);
            const onlyBoosted = (x) => x.s.charge.filter((c) => c.np > 0).every((c) => (c.to === 'self' && boosts.includes(x.who))
              || (c.to === 'ally' && boosts.includes(to)) || (c.to === 'all' && tl.after[t].slice(0, 3).every((w) => !w || boosts.includes(w))));
            const keptBack = boosts.length ? charges.filter((x) => !onlyBoosted(x)).map(aimedAt(to)) : [];
            for (const list of [[...charging, ...helping], charging, ...(shaping.length ? [shaping] : []), ...(boosts.length ? [[...keptBack, ...helping], helping, []] : [])]) {
              const key = JSON.stringify(list);
              if (seen.has(key) || (!list.length && out.length && !boosts.length)) continue;
              seen.add(key);
              const first = tryUses([...uses0, ...list], []);
              if (!first) continue;
              // the support NPs full once the skills are used (not the NP servant's own: it fires next)
              const full = (who) => { const p = placeOf(lineup, who, t); return (first.r.gauges[p - 1] ?? 0) >= 100; };
              const support = [...holders, ...boosts.filter((who) => !holders.includes(who))].filter(full);
              const fired = support.length ? tryUses([...uses0, ...list], support) : null;
              if (fired) out.push(fired);
              // a single-target NP among them: at each enemy too (the Elizabeths' on a ヴァジュラ・マーヤー, not インドラ: share 97529)
              if (fired && support.some((who) => facts.units[who - 1]?.np?.area === 'one')) {
                for (const e of enemyPlaces(questWaves[slot.w])) {
                  if (e.n === fired.aim || (fired.aim == null && e.n === biggestEnemy(questWaves[slot.w]))) continue;
                  const g = tryUses([...uses0, ...list], support, e.n);
                  if (g) out.push(g);
                }
              }
              if (first !== plain && to === target) out.push(first);
            }
          }
          return out;
        };
        // with critical cards the target decides which enemy each card meets (a small one first, so the
        // NP and the second card go on to the next): chosen with every buff, before the fewest are sought
        // and the chain's order, crit first or NP first
        let npLast = null;
        let critAlt = null;
        if (critCards && firer && !fin) {
          const qw = questWaves[slot.w];
          const one = facts.units[firer - 1]?.np?.area === 'one' && !pinnedEnemy;
          const field = enemyPlaces(qw).map((e) => e.n);
          const places = one && field.length > 1 ? field : [null];
          const seen = new Set();
          const every = [...base, ...chargers.flatMap((c) => [...(c.also ?? []), c.use]), ...buffs.map((b) => b.use)]
            .filter((u) => u.spell || (!seen.has(keyOf(u)) && seen.add(keyOf(u))));
          let best = null;
          // A1: the NP alone first, at the default aim and then (a single-target NP) at each other enemy; then the NP
          // and one crit, each order and aim; the two-crit shapes below only where neither is sure with every buff
          // (a crit the Wave doesn't need costs the plan its odds, and the shapes below their runs)
          const pick = (aim, npFirst) => {
            const g = tryUses(every, [firer], aim, npFirst);
            if (g?.r.sure && !best) best = { aim, npFirst, g };
          };
          // H1: a short NP-only play (only: true, no pad) before 'plain' (NP alone, the turn rule fills the rest), at the
          // default aim only.  §39: at every enemy too, and with the 'oneOnly' / 'oneAfterOnly' orders, its tries took the
          // run budget from the later Waves (88804's Wave 3 never searched); 'plain' only where it isn't sure
          pick(pinnedEnemy, 'only');
          if (!best) pick(pinnedEnemy, 'plain');
          for (const n of places) if (!best && n != null && n !== (pinnedEnemy ?? biggestEnemy(qw))) pick(n, 'plain');
          for (const npFirst of ['one', 'oneAfter']) for (const n of places) if (!best) pick(n ?? pinnedEnemy, npFirst);
          // (both crits before the NP: on the quest's last turn against a lone boss, when neither order above clears
          // with every buff.  Elsewhere it seldom clears, and the crit search is bound by its runs: the tries cost the
          // line-ups after them their turn, 蛇竜のいたずら's sure plan among them, share 60686)
          const lastTurn = slot.w === W - 1 && slot.last && enemyPlaces(qw).length === 1 && (qw?.enemies?.length ?? 0) === 1;
          for (const npFirst of best ? [] : [false, true, 'last']) {
            if (npFirst === 'last' && (best?.g.r.sure || !lastTurn)) break;
            for (const n of places) {
              const aim = n ?? pinnedEnemy;
              const g = tryUses(every, [firer], aim, npFirst);
              // (not the turn's shape: one more variant, with every buff, where it clears; the turn's shape stays the
              // other orders' best, whose crits the deal gives more often)
              if (npFirst === 'last') { if (g?.r.sure && !npLast) npLast = g; continue; }
              // (a turn before its Wave's last is never sure: the Wave is the next turn's.  Its crits only where they
              // are likely to land (the stars are there: Ciel's on 月光採掘場's boss), else the NP alone, their odds the
              // plan's: 芦屋道满's NP before BB's crits, share 46163, where no stars are dealt yet)
              if (g && !slot.last && (g.r.crit ?? 1) < CRIT_BAR) continue;
              if (g && (!best || (g.r.sure && !best.g.r.sure) || (g.r.sure === best.g.r.sure && g.r.left < best.g.r.left))) best = { aim, npFirst, g };
            }
          }
          if (!best && !slot.last) best = { aim: pinnedEnemy, npFirst: 'plain', g: null };
          // (§24: where its servant fires again and the shape has a card before the NP, NP first in its place when that card's
          // refund is what the line-up's charge plan is short of: it goes into the gauge the NP then empties (shares 96840,
          // 27148); only then, as a card first can clear the way or land its crit more often (22846, 101493))
          const firerAt = placeOf(lineup, firer, t);
          const gaugeOf = (g) => (firerAt != null ? g?.r.end?.[firerAt - 1] : null);
          const flip = best?.npFirst === 'one' ? 'oneAfter' : best?.npFirst === false ? true : null;
          if (firesAgain && best?.g?.r.sure && flip != null) {
            const g = tryUses(every, [firer], best.aim, flip);
            if (g?.r.sure && (g.r.crit ?? 1) >= (best.g.r.crit ?? 1) - 0.05) best = { aim: best.aim, npFirst: flip, g };
          }
          if (best) { aimNow = best.aim; npFirstNow = best.npFirst; }
          // the NP alone or with one crit sure, on a Wave before the last: the two-crit shapes too, their best kept as a
          // second shape (critAlt); trimmed to the fewest buffs below, it is a variant where it needs no more skills:
          // the buffs it saves, and the stars and refund its cards bring (the search plays an NP turn's NP alone), are
          // the later Waves' (A1 step 4: share 45887's Wave 1 crits give Ciel's crit chain on Wave 2 its stars)
          // (with one crit, on any Wave: the two-crit shape's crits may go once finished, the NP alone left, where
          // the one-crit shape keeps its crit: share 57109's second turn)
          if (best?.g && (slot.w < W - 1 || best.npFirst !== 'plain')) {
            let alt = null;
            for (const npFirst of [false, true]) for (const n of places) {
              const g = tryUses(every, [firer], n ?? pinnedEnemy, npFirst);
              if (g?.r.sure && (!alt || g.r.left < alt.g.r.left)) alt = { aim: n ?? pinnedEnemy, npFirst, g };
            }
            critAlt = alt;
          }
        }
        // the NP must fire: add chargers one by one until it does
        let uses = base.slice();
        let got = tryUses(uses);
        for (const c of chargers) {
          if (!got || !got.r.low) break;
          for (const k of [c.key, ...(c.cutKeys ?? [])]) if (k && buffs.some((b) => b.key === k)) buffs.splice(buffs.findIndex((b) => b.key === k), 1);
          // (a cut the turn already uses, cast before it: the charge alone after it; 哈桑·萨巴赫's skill 2, a charge for
          // another ally that cuts his own cooldowns, brings back his skill 1: share 108868; the sim drops it if not)
          const also = (c.also ?? []).filter((a) => !uses.some((u) => !u.spell && keyOf(u) === keyOf(a)));
          uses = [...uses, ...also, c.use];
          got = tryUses(uses);
        }
        if (!got) continue;
        // A5: buffs that a cut the turn now uses (one taken as a charge: 光之高扬斯卡娅's skill 1 on Ciel)
        // brings back from their cooldown (Ciel's skills for the boss, with the mystic code's cut before)
        if (firer && state.cd) {
          const leftOf = (x) => (x.who === 'mc' ? state.mcCd?.[x.skill - 1] : state.cd[x.who - 1]?.[x.skill - 1]) ?? 0;
          const reaches = (sh, cutter, owner) => (sh.to === 'self' && cutter.who === owner) || sh.to === 'all'
            || (sh.to === 'others' && cutter.who !== owner) || (sh.to === 'ally' && owner === firer);
          const cuts = uses.filter((u) => !u.spell && u.who !== 'mc').map((u) => all.find((x) => keyOf(x) === keyOf(u)))
            .filter((x) => x && (x.s.shorten ?? []).length);
          for (const x of cuts.length ? all : []) {
            if (x.who === 'mc' || usable(state, lineup, t, keyOf(x), x.who) || !onFieldAt(lineup, x.who, t) || blockedOf(state, x.who) || loses(x)) continue;
            if (uses.some((u) => !u.spell && keyOf(u) === keyOf(x)) || buffs.some((b) => b.key === keyOf(x))) continue;
            if (!cuts.some((c) => keyOf(c) !== keyOf(x) && (c.s.shorten ?? []).some((sh) => reaches(sh, c, x.who) && sh.by >= leftOf(x)))) continue;
            if (x.s.target && placeOf(lineup, firer, t) == null) continue;
            const v = buffValue(facts, x.s, x.who, firer, firesAgain, critCards, finColour);
            if (v > 0) buffs.push({ use: withTarget(x), v, key: keyOf(x) });
          }
        }
        const variants = [];
        // the other ways to spend this turn, weighed with the fewest below (the beam and the later
        // Waves judge them): everything that helps now (the charge past 100 and the NP-gain buffs
        // make the refund the next Waves fire on; the long buffs last into them), and only the
        // charge and NP gain (the damage buffs saved)
        const rest = chargers.filter((c) => !uses.some((u) => !u.spell && keyOf(u) === c.key) && !(c.also?.length && uses.some((u) => !u.spell && c.cutKeys.includes(keyOf(u)))));
        const forward = firer && firesAgain ? [...rest.flatMap((c) => [...(c.also ?? []), c.use]),
          ...buffs.filter((b) => (factsOf(b.use)?.buffs ?? []).some((x) => x.kind === 'gain')).map((b) => b.use)] : [];
        const extra = [];
        if (firer && (buffs.length || forward.length)) {
          const seenKeys = new Set(uses.filter((u) => !u.spell).map(keyOf));
          const fresh = (list) => list.filter((u) => u.spell || (!seenKeys.has(keyOf(u)) && (seenKeys.add(keyOf(u)), true)));
          const every = tryUses([...uses, ...fresh([...forward, ...buffs.map((b) => b.use)])]);
          if (every && (every.r.sure || !slot.last)) extra.push(every);
          seenKeys.clear(); uses.forEach((u) => !u.spell && seenKeys.add(keyOf(u)));
          // every buff, but the charges the line-up gives a later turn kept for it (a Castoria's skill 1 and
          // the Mystic Code's for the next Wave: the NP that refunds there carries the one after)
          const later = new Set(lineup.uses.filter((u) => !u.spell && !u.boost && u.turn > t).map(keyOf));
          if (later.size && firesAgain) {
            const keeping = tryUses([...uses, ...fresh(buffs.map((b) => b.use).filter((u) => !later.has(keyOf(u))))]);
            if (keeping && (keeping.r.sure || !slot.last)) extra.push(keeping);
            seenKeys.clear(); uses.forEach((u) => !u.spell && seenKeys.add(keyOf(u)));
          }
          if (forward.length) {
            const charged = tryUses([...uses, ...fresh(forward)]);
            if (charged && (charged.r.sure || !slot.last)) extra.push(charged);
          }
        }
        if (!firer && !slot.last && (supportNps || lineup.uses.some((u) => u.boost && u.turn === t))) variants.push(...setUp(state, uses, got));
        // (with crit cards, a Wave's last turn sure only by crits landing under CRIT_BAR goes on to the second NP below:
        // kept as it is, not trimmed)
        const firm = (v) => v?.r.sure && (!critCards || (v.r.crit ?? 1) >= CRIT_BAR);
        const sureAsIs = () => {
          variants.push(got);
          // H1: the same skills as a short play (only: true). Tried here so a run with crit cards off,
          // or one that trimmed charges after A1, can still write a not-padded NP turn.
          if (firer && !fin && got.npFirst !== 'only' && (got.nps?.length ?? 0) >= 1 && (got.nps?.length ?? 0) < 3) {
            const onlyPlay = tryUses(got.uses, got.nps, got.aim, 'only');
            // (§39: only where it does better, sure where the padded play isn't or less HP left: as sure as it, the same
            // plan but for the flag took a kept place from a different one, a boss's two brave-chain turns, planner.test
            // 'a boss one NP can't clear gets a second turn', and 'from: command spells ...')
            if (onlyPlay && ((onlyPlay.r.sure && !got.r.sure) || onlyPlay.r.left < got.r.left)) variants.push(onlyPlay);
          }
          // (the two-crit shape with the same uses, where it is sure too: its cards' stars and refund for the later Waves)
          const crit = got.r.sure && critAlt ? tryUses(uses, [firer], critAlt.aim, critAlt.npFirst) : null;
          if (crit?.r.sure) variants.push(crit);
          // (§24: where its servant fires again, the shape with a card before the NP also NP first: that card refunds into
          // the gauge the NP then empties; the beam keeps it for the gauge (谜之代行者C.I.E.L's Wave 2 of share 48632: NP
          // and a crit leave her 50% for Wave 3, a crit and the NP 30%).  Not in place of it: a card first can clear the
          // way or land its crit more often (shares 22846, 101493)
          // (only where the turn leaves it under the refund its line-up's charge plan counts on, and NP first reaches it:
          // elsewhere the variant takes the beam's room, shares 40254's and 91220's sure plans among it)
          const firerAt = firer ? placeOf(lineup, firer, t) : null;
          const gaugeAt = (v) => (firerAt != null ? v?.r.end?.[firerAt - 1] : null);
          const need = lineup.refund ?? 0;
          if (firer && firesAgain && got.r.sure && gaugeAt(got) != null && gaugeAt(got) < need) {
            for (const [shape, aim] of [[npFirstNow, aimNow], ...(crit?.r.sure ? [[critAlt.npFirst, critAlt.aim]] : [])]) {
              const flip = shape === 'one' ? 'oneAfter' : shape === false ? true : null;
              const g = flip == null ? null : tryUses(uses, [firer], aim, flip);
              if (g?.r.sure && (gaugeAt(g) ?? 0) >= need) variants.push(g);
            }
          }
        };
        if (!firer || got.r.sure && (firm(got) || !slot.last)) sureAsIs();
        else if (!slot.last) {
          // a turn before the Wave's last: the NP needn't clear; with nothing more, and with every buff
          variants.push(got);
          const all = tryUses([...uses, ...buffs.map((x) => x.use)]);
          if (all) variants.push(all);
        } else {
          // the fewest buffs that clear at the lowest roll, strongest first and weakest first
          const fewest = () => { for (const order of [(a, b) => b.v - a.v, (a, b) => a.v - b.v]) {
            const list = buffs.slice().sort((a, b) => order(a, b) || (a.key < b.key ? -1 : 1));
            let lo = 1; let hi = list.length; let found = null;
            const all = tryUses([...uses, ...list.map((x) => x.use)]);
            if (!all) break;
            if (!all.r.sure) {
              variants.push(all);                                   // best it can do; and with every charge
              // left on the firer too (its NP overcharged: 阿拉什's, at 200% with 奥伯龙's skill 2)
              const over = rest.flatMap((c) => [...(c.also ?? []), c.use]).filter((u) => !all.uses.some((x) => !x.spell && keyOf(x) === keyOf(u)));
              const oc = over.length ? tryUses([...all.uses, ...over]) : null;
              if (oc && (oc.r.sure || oc.r.left < all.r.left)) variants.push(oc);
              continue;
            }
            found = all;
            // clears, and its crits as likely as with every buff (a star skill isn't dropped for nothing)
            const enough = (g) => g?.r.sure && g.r.crit >= all.r.crit - 0.01;
            while (lo < hi) {                                       // the shortest prefix that clears
              const mid = (lo + hi) >> 1;
              const g = tryUses([...uses, ...list.slice(0, mid).map((x) => x.use)]);
              if (enough(g)) { hi = mid; found = g; } else lo = mid + 1;
            }
            let kept = list.slice(0, lo);
            for (const x of kept.slice().reverse()) {               // then drop what isn't needed
              const fewer = kept.filter((y) => y !== x);
              const g = tryUses([...uses, ...fewer.map((y) => y.use)]);
              if (enough(g)) { kept = fewer; found = g; }
            }
            variants.push(found);
          } };
          if (got.r.sure) sureAsIs();
          else fewest();
          // the two-crit shape (critAlt, above), trimmed the same way: kept where it clears with no more skills
          if (critAlt && !got.r.sure) {
            const had = variants.length;
            const shape = [aimNow, npFirstNow];
            [aimNow, npFirstNow] = [critAlt.aim, critAlt.npFirst];
            fewest();
            [aimNow, npFirstNow] = shape;
            const least = Math.min(Infinity, ...variants.slice(0, had).filter((v) => v.r.sure).map((v) => v.uses.length));
            const more = variants.splice(had).filter((v) => v?.r.sure && v.uses.length <= least);
            variants.push(...more);
          }
          // a second NP when buffs alone don't do it (with crit cards, a variant whose crits land under CRIT_BAR doesn't
          // count: the search reads its crits as landed, and 哈桑·萨巴赫 between two crits at 5% kept 领主洛格雷斯's
          // NP and his from Waves 2 and 3 of share 108868)
          if (!fin && !variants.some(firm)) {
            const best = variants[0] ?? got;
            const g = best.r.gauges;
            // the support NPs that are full, before the NP (their buffs, and the overcharge they add)
            if (supportNps) {
              const support = facts.units.filter((u) => u && u.who !== firer && supportNp(u)
                && (() => { const p = placeOf(lineup, u.who, t); return p != null && (g[p - 1] ?? 0) >= 100; })()).map((u) => u.who);
              if (support.length) {
                const before = tryUses(best.uses, [...support, firer]);
                if (before) variants.push(before);
              }
            }
            for (const u of facts.units) {
              if (!u || u.who === firer || u.np.area === 'none') continue;
              const p = placeOf(lineup, u.who, t);
              if (p == null || (g[p - 1] ?? 0) < 100) continue;
              for (const nps of [[u.who, firer], [firer, u.who]]) {
                const two = tryUses(best.uses, nps);
                if (firm(two)) { variants.push(two); break; }
              }
            }
            // several NPs in one turn (an NP chain: the Grand battles' and bosses' top teams): every skill on
            // the field that charges or helps an attacker, a charge that picks an ally given to the one
            // furthest from full, then every NP that is full (the support NPs first, the attackers after, in
            // a few orders); the sim says which fire and whether they clear
            if (!variants.some(firm)) {
              const many = manyNps(state, best, uses);
              if (many) variants.push(many);
              // and from the best variant's uses too: a skill a cut brings back this turn is among them, not among the
              // free ones (哈桑·萨巴赫's skill 3 after his skill 2, share 108868); the turn's charges after them
              const fromBest = [...best.uses, ...uses.filter((u) => u.spell || !best.uses.some((x) => !x.spell && keyOf(x) === keyOf(u)))];
              if (!firm(many) && best.uses.some((u) => !u.spell && !uses.some((x) => !x.spell && keyOf(x) === keyOf(u)))) {
                const more = manyNps(state, best, fromBest);
                if (more) variants.push(more);
              }
            }
            // the NP and two cards of one servant on the field after it, each colour it has (a boss the NP
            // leaves a little HP: 亚历山大's Quick cards), or two NPs and one card (冠位研鑽戦: 美杜莎(Saber)'s two
            // NPs and 山南敬助's Arts card, share 82508); the shuffles say how often the deal gives them
            if (!critCards && !variants.some((v) => v.r.sure)) {
              // only where the NPs leave a little (at most CARD_FINISH of the Wave's HP), each servant's main colour
              const top = variants.filter((v) => v.nps.length >= 1 && v.nps.length <= 2).sort((a, b) => a.r.left - b.r.left)[0];
              const hp = (questWaves[slot.w]?.enemies ?? []).reduce((n, e) => n + (e.hp ?? 0), 0);
              const field = top && top.r.left <= hp * CARD_FINISH ? timeline(facts, lineup).after[t].slice(0, 3).filter(Boolean) : [];
              let pick = null;
              // (two NPs and a card: each colour the servant has, its deck's first; 斯卡哈's Arts card, share 77429)
              const coloursOf = (who) => {
                const main = facts.units[who - 1]?.deck ?? 'buster';
                if (top.nps.length < 2) return [main];
                const deck = new Set((input.data?.servants?.[facts.units[who - 1]?.name]?.cards ?? []).map((c) => CARD[Number(c)]).filter(Boolean));
                return [main, ...['buster', 'arts', 'quick'].filter((c) => c !== main && deck.has(c))];
              };
              for (const [who, colour] of field.flatMap((w) => coloursOf(w).map((c) => [w, c]))) {
                for (const first of top.nps.length === 2 ? [false, true] : [false]) {
                const cards = Array.from({ length: 3 - top.nps.length }, () => ({ who, colour, ...(first ? { first } : {}) }));
                // as the NPs left it, and with every skill left that helps the cards' servant too (亚历山大's own
                // skill 2 on his Quick cards, share 76888): tidying drops what it doesn't need
                const help = free.filter((x) => !loses(x) && !top.uses.some((u) => !u.spell && keyOf(u) === keyOf(x))
                  && (!x.s.target || placeOf(lineup, who, t) != null)
                  && buffValue(facts, x.s, x.who === 'mc' ? null : x.who, who, false, false, colour) > 0)
                  .map((x) => ({ who: x.who, skill: x.skill, ...(x.s.target ? { target: who } : {}), ...(x.option ? { option: x.option } : {}) }));
                const seen = new Set();
                const helped = help.filter((u) => !seen.has(keyOf(u)) && seen.add(keyOf(u)));
                for (const uses of helped.length ? [top.uses, [...top.uses, ...helped]] : [top.uses]) {
                  const g = tryUses(uses, top.nps, top.aim, false, cards);
                  if (g && (!pick || (g.r.sure && !pick.r.sure) || (g.r.sure === pick.r.sure && g.r.left < pick.r.left))) pick = g;
                }
                }
              }
              // never sure here (the search plays a named card as if dealt): the shuffles judge it once finished,
              // and it doesn't count towards the plans that let the search stop
              if (pick && pick.r.left < top.r.left) variants.push({ ...pick, r: { ...pick.r, sure: false, maybe: false } });
            }
          }
        }
        // When the same servant fires again, keep a max-refund two-card shape only if no already-sure
        // NP-colour plan leaves that later fire payable (its end gauge already meets a later npNeed
        // skill, typically 100% for a lossNp self-buff).  Otherwise the Arts shape evicts a sure
        // fewest-skill plan (96832, 27148).  A1 never tries two Arts once a Buster card is sure, and
        // fewest-buffs on that Buster shape drops lasting damage the refund shape needs at low
        // (大流士三世's skill 3 on 105200).  Trim the refund shape on its own; it may keep more skills.
        if (critCards && firer && firesAgain && slot.last) {
          const laterFire = lineup.fires.findIndex((x, k) => k > t && x === firer);
          const laterPlace = laterFire > t ? placeOf(lineup, firer, t) : null;
          const laterNpNeed = Math.max(0, ...(facts.units[firer - 1]?.skills ?? []).filter(Boolean).map((s) => s.npNeed || 0));
          const payable = (v) => laterNpNeed <= 0 || (laterPlace != null && (v?.r.end?.[laterPlace - 1] ?? 0) >= laterNpNeed);
          const colorPayable = laterFire > t && laterNpNeed > 0
            && [got, ...variants].some((v) => v?.r.sure && v.npFirst !== 'refund' && payable(v));
          const refundAim = aimNow;
          const allRefund = (laterFire > t && laterNpNeed > 0 && !colorPayable)
            ? tryUses([...uses, ...buffs.map((x) => x.use)], [firer], refundAim, 'refund') : null;
          if (allRefund?.r.sure) {
            const list = buffs.slice().sort((a, b) => b.v - a.v || (a.key < b.key ? -1 : 1));
            const enoughR = (g) => g?.r.sure && g.r.crit >= allRefund.r.crit - 0.01;
            let lo = 1, hi = list.length, found = allRefund;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              const g = tryUses([...uses, ...list.slice(0, mid).map((x) => x.use)], [firer], refundAim, 'refund');
              if (enoughR(g)) { hi = mid; found = g; } else lo = mid + 1;
            }
            let kept = list.slice(0, lo);
            for (const x of kept.slice().reverse()) {
              const fewer = kept.filter((y) => y !== x);
              const g = tryUses([...uses, ...fewer.map((y) => y.use)], [firer], refundAim, 'refund');
              if (enoughR(g)) { kept = fewer; found = g; }
            }
            // restore lasting damage/debuffs that still cover the same servant's later fire: fewest
            // drops them once the current wave is sure (Shakespeare's 1-turn Buster kept, Darius's
            // 3-turn cardDef dropped on 105200)
            const laterFire = lineup.fires.findIndex((x, k) => k > t && x === firer);
            const needTurns = laterFire > t ? laterFire - t + 1 : 0;
            const coversLater = (s) => needTurns > 0 && [...(s.buffs ?? []), ...(s.debuffs ?? [])]
              .some((b) => (KIND_WEIGHT[b.kind] ?? 0) > 0 && (b.turns < 0 || b.turns >= needTurns));
            if (found?.r.sure && needTurns) {
              const have = new Set((found.uses ?? []).filter((u) => !u.spell).map(keyOf));
              for (const x of list) {
                if (have.has(x.key) || !coversLater(factsOf(x.use))) continue;
                const g = tryUses([...(found.uses ?? []), x.use], [firer], refundAim, 'refund');
                if (g?.r.sure) { found = g; have.add(x.key); }
              }
            }
            if (found?.r.sure) variants.push(found);
          }
        }

        // Same-turn ally / non-NP-colour follow-ups, and 1-turn self card buffs
        // attached to those cards, only when this wave has no already-sure plan
        // (they may help it clear), or when a sure plan's end gauge is short of
        // a later npNeed and the follow-up is itself sure and actually pays that
        // later fire.  No extra beam slot: an already-sure fewest-skill /
        // NP-colour plan must not lose its slot even if this wave's end gauge is
        // temporarily short of a later npNeed (96832, 27148).  A1 only names
        // the firer's NP colour and stops once that is sure.
        if (critCards && firer && !fin && slot.last) {
          const laterFireF = lineup.fires.findIndex((x, k) => k > t && x === firer);
          const laterPlaceF = laterFireF > t ? placeOf(lineup, firer, t) : null;
          const laterNpNeedF = Math.max(0, ...(facts.units[firer - 1]?.skills ?? []).filter(Boolean).map((s) => s.npNeed || 0));
          const followPayable = (v) => laterFireF < 0 || laterNpNeedF <= 0
            || (laterPlaceF != null && (v?.r.end?.[laterPlaceF - 1] ?? 0) >= laterNpNeedF);
          const alreadySurePlan = [got, ...variants].some((v) => v?.r.sure);
          const laterPayable = [got, ...variants].some((v) => v?.r.sure && followPayable(v));
          // Follow-ups only when this wave has no already-sure plan (they may
          // help it clear), or when a sure plan's end gauge is short of a later
          // npNeed and a follow-up is itself sure and actually pays that fire.
          // An already-sure fewest-skill / NP-colour plan must not lose its
          // beam slot: no extra width and no allyFollow order (see below).
          // proto14: try follow-ups unless an already-sure plan also leaves a later fire payable.
          // proto15: also skip when this wave is not yet sure, so those tries cannot
          // spend the shared run budget before an already-sure three-NP lineup is searched.
          const allowFollow = alreadySurePlan ? !laterPayable : false;
          if (allowFollow) {
          const tlField = timeline(facts, lineup).after[t].slice(0, 3).filter(Boolean);
          const npCol = facts.units[firer - 1]?.np?.colour ?? 'buster';
          const deckOf = (who) => (input.data?.servants?.[facts.units[who - 1]?.name]?.cards ?? []).map((c) => CARD[Number(c)]).filter(Boolean);
          const hasCol = (who, col) => deckOf(who).includes(col);
          const cardSets = [];
          const addSet = (cards) => {
            if (!cards.length || cards.length > 2) return;
            if (cards.every((c) => c.who === firer && c.colour === npCol)) return;
            const sig = cards.map((c) => `${c.who}:${c.colour}`).join('+');
            if (cardSets.some((s) => s.sig === sig)) return;
            cardSets.push({ sig, cards });
          };
          // 1-turn self card buffs ready this turn: their matching colour on that servant
          const buffCards = [];
          const seenBuff = new Set();
          for (const x of free) {
            if (loses(x) || x.who === 'mc' || !tlField.includes(x.who)) continue;
            for (const b of x.s.buffs ?? []) {
              if (b.kind !== 'card' || b.to !== 'self' || b.turns !== 1 || !b.colour || !hasCol(x.who, b.colour)) continue;
              const k = `${x.who}:${b.colour}`;
              if (seenBuff.has(k)) continue;
              seenBuff.add(k);
              buffCards.push({ who: x.who, colour: b.colour });
            }
          }
          if (buffCards.length >= 2) addSet(buffCards.slice(0, 2));
          else if (buffCards.length === 1) {
            addSet(buffCards);
            for (const who of tlField) {
              if (who === buffCards[0].who) continue;
              for (const col of ['arts', 'quick', 'buster']) {
                if (!hasCol(who, col)) continue;
                if (who === firer && col === npCol) continue;
                addSet([buffCards[0], { who, colour: col }]);
              }
            }
          }
          // One Arts and one Quick from servants who have them (prefer a refund + stars follow-up
          // that is not the firer's NP colour).  Both servant orders are tried.
          const artsHolders = tlField.filter((w) => hasCol(w, 'arts'));
          const quickHolders = tlField.filter((w) => hasCol(w, 'quick'));
          for (const a of artsHolders) for (const q of quickHolders) {
            addSet([{ who: q, colour: 'quick' }, { who: a, colour: 'arts' }]);
            addSet([{ who: a, colour: 'arts' }, { who: q, colour: 'quick' }]);
          }
          if (cardSets.length) {
            const alreadySure = variants.some((v) => v?.r.sure);
            const bases = [];
            const seenBase = new Set();
            const addBase = (list) => {
              const sig = JSON.stringify((list ?? []).filter((u) => !u.spell).map(keyOf).sort());
              if (seenBase.has(sig)) return;
              seenBase.add(sig);
              bases.push(list);
            };
            addBase(uses);
            for (const v of variants) if (v?.r.sure && v.uses) addBase(v.uses);
            addBase([...uses, ...buffs.map((b) => b.use)]);
            const helpFor = (cards, base) => {
              const have = new Set((base ?? []).filter((u) => !u.spell).map(keyOf));
              const help = [];
              for (const c of cards) {
                for (const x of free) {
                  if (loses(x) || have.has(keyOf(x))) continue;
                  if (x.s.target && placeOf(lineup, c.who, t) == null) continue;
                  if (buffValue(facts, x.s, x.who === 'mc' ? null : x.who, c.who, false, false, c.colour) <= 0) continue;
                  help.push({ who: x.who, skill: x.skill, ...(x.s.target ? { target: c.who } : {}), ...(x.option ? { option: x.option } : {}) });
                  have.add(keyOf(x));
                }
              }
              return help;
            };
            let bestFollow = null;
            for (const { cards } of cardSets) {
              const named = cards.map((c) => ({ who: c.who, colour: c.colour }));
              for (const base of bases) {
                const help = helpFor(named, base);
                for (const list of help.length ? [base, [...base, ...help]] : [base]) {
                  const g = tryUses(list, [firer], aimNow, false, named);
                  if (!g) continue;
                  const ok = alreadySurePlan ? (g.r.sure && followPayable(g)) : (g.r.left < (got?.r.left ?? Infinity) || g.r.sure);
                  if (!ok) continue;
                  const row = alreadySure ? { ...g, allyFollow: true } : { ...g, r: { ...g.r, sure: false, maybe: false }, allyFollow: true };
                  if (!bestFollow || (row.r.sure && !bestFollow.r.sure) || (row.r.sure === bestFollow.r.sure && row.r.left < bestFollow.r.left)
                    || (row.r.sure === bestFollow.r.sure && row.r.left === bestFollow.r.left && (row.uses?.length ?? 0) > (bestFollow.uses?.length ?? 0))) {
                    bestFollow = row;
                  }
                }
              }
            }
            if (bestFollow) {
              variants.push(bestFollow);
            }
          }
          }
        }
        // the other ways to spend the turn (every buff, the charge forward) are variants as well from
        // here: a cut kept for the next turn goes last in them too (Ciel's skill 2 on both Waves)
        variants.push(...extra);
        extra.length = 0;
        // (never sure here, as a card finish: it needs a Buster and an Arts card dealt, which the search's runs assume;
        // the shuffles judge it once finished, and it doesn't let the search stop)
        if (npLast && !variants.some((v) => v.r.sure)) variants.push({ ...npLast, r: { ...npLast.r, sure: false, maybe: false } });
        // a cooldown cut on a servant who fires again, kept for their next turn: cast last, after their skills
        // (the fewest-buffs trim above drops it, since it adds nothing to this turn's damage)
        // (crit-card plans only for now: in NP-only plans it spends cuts the later Waves needed sooner)
        if (critCards && firer && firesAgain) {
          const cuts = free.filter((x) => (x.s.shorten ?? []).some((sh) => sh.to === 'all' || sh.to === 'ally' || (sh.to === 'self' && x.who === firer)
            || (sh.to === 'others' && x.who !== firer)) && !loses(x) && (!x.s.target || placeOf(lineup, firer, t) != null));
          if (cuts.length) {
            // a cut that brings a charge back this turn (A5) stays first; the others go last
            const now = new Set(chargers.flatMap((c) => (c.also?.length ? c.cutKeys : [])));
            const later = cuts.filter((x) => !now.has(keyOf(x)));
            const keys = new Set(later.map(keyOf));
            for (const [i, v] of variants.entries()) {
              if (!later.length) break;
              const g = tryUses([...v.uses.filter((u) => u.spell || !keys.has(keyOf(u))), ...later.map((x) => ({ ...withTarget(x), later: true }))], v.nps, v.aim, v.npFirst === 'refund' ? 'refund' : npFirstNow);
              // A later-cut variant may be kept beside an already-sure shorter NP-colour
              // prefix; it must not replace that prefix (a cheaper sure plain/NP-colour
              // plan would then never enter the beam).
              if (g && (g.r.sure || !v.r.sure)) {
                const protect = v.r.sure && v.npFirst !== 'refund' && !v.allyFollow && (g.uses?.length ?? 0) > (v.uses?.length ?? 0);
                if (protect) {
                  const id = JSON.stringify((g.uses ?? []).map(keyOf).sort());
                  if (!variants.some((x) => JSON.stringify((x.uses ?? []).map(keyOf).sort()) === id && x.npFirst === g.npFirst)) variants.push(g);
                } else variants[i] = g;
              }
            }
          }
        }
        // §48 (docs/autoplan-crit-plan.md): a cut that picks an ally, aimed at one who fires on a later turn of the line-up
        // and whose charge skills this turn spent, cast last: they come back sooner for that NP (the Mystic Code's skill 3
        // on Phantasmoon after her skill 1 on Wave 1 of share 93170, 雨之魔女梣 firing there; 3:76113).  Kept apart in the
        // beam (`aimedCut`): it gains nothing this turn, so neither order above keeps it
        if (critCards && firer && !fin && t < slotList.length - 1) {
          const later = [...new Set(lineup.fires.slice(t + 1).filter((w) => w && w !== firer && placeOf(lineup, w, t) != null))];
          const cuts = free.filter((x) => x.s.target && (x.s.shorten ?? []).some((sh) => sh.to === 'ally') && !loses(x));
          const chargesOf = (v, w) => v.uses.some((u) => !u.spell && u.who === w && (factsOf(u)?.charge ?? []).some((c) => c.np > 0));
          const idOf = (uses) => JSON.stringify(uses.map((u) => keyOf(u) + (u.target ?? '')).sort());
          const seen = new Set(variants.map((v) => idOf(v.uses)));
          for (const v of cuts.length && later.length ? variants.filter((x) => x.r.sure || !slot.last).slice(0, 4) : []) {
            for (const w of later) {
              if (!chargesOf(v, w)) continue;
              const add = cuts.filter((x) => !v.uses.some((u) => !u.spell && keyOf(u) === keyOf(x))).map((x) => ({ ...withTarget(x), target: w, later: true }));
              if (!add.length) continue;
              const uses = [...v.uses, ...add];
              if (seen.has(idOf(uses))) continue;
              seen.add(idOf(uses));
              const g = tryUses(uses, v.nps, v.aim, v.npFirst === 'refund' ? 'refund' : npFirstNow);
              if (g && (g.r.sure || !v.r.sure)) variants.push({ ...g, aimedCut: true });
              // §49: and w's own skills cast before the cuts, every one they bring back by its next use (the line-up's
              // turn for it, else w's next NP), with the free cuts that reach the whole team: Phantasmoon's skills 2 and 3
              // on Wave 1 of share 93170, then 领主洛格雷斯's skill 3 and the Mystic Code's on her (5:87760, 5:100872)
              const allCuts = free.filter((x) => !x.s.target && (x.s.shorten ?? []).some((sh) => sh.to === 'all') && !loses(x)
                && !v.uses.some((u) => !u.spell && keyOf(u) === keyOf(x)));
              const cutBy = [...add.map(factsOf), ...allCuts.map((x) => x.s)].reduce((n, f) => n + Math.max(0, ...(f?.shorten ?? []).map((sh) => sh.by ?? 0)), 0);
              const tw = lineup.fires.findIndex((f, k) => k > t && f === w);
              const own = all.filter((x) => x.who === w && !(x.s.shorten ?? []).length && usable(state, lineup, t, keyOf(x), x.who)
                && !v.uses.some((u) => !u.spell && keyOf(u) === keyOf(x)) && !loses(x) && !sleepsOn(x) && !x.s.charge.some((c) => c.np < 0))
                .filter((x) => {
                  const next = lineup.uses.find((u) => !u.spell && !u.boost && u.turn > t && keyOf(u) === keyOf(x));
                  return (cdOf.get(keyOf(x)) ?? Infinity) - cutBy <= (next ? next.turn : tw) - t;
                });
              if (!own.length) continue;
              const uses2 = [...v.uses, ...[...new Map(own.map((x) => [keyOf(x), x])).values()].map((x) => ({ who: x.who, skill: x.skill,
                ...(x.s.target ? { target: w } : {}), ...(x.option ? { option: x.option } : {}) })),
              ...allCuts.map((x) => ({ ...withTarget(x), later: true })), ...add];
              if (seen.has(idOf(uses2))) continue;
              seen.add(idOf(uses2));
              const g2 = tryUses(uses2, v.nps, v.aim, v.npFirst === 'refund' ? 'refund' : npFirstNow);
              if (g2 && (g2.r.sure || !v.r.sure)) variants.push({ ...g2, aimedCut: true, own49: true });
            }
          }
        }
        // A5, a cut kept for a later turn: each variant that spends a cooldown cut reaching the firer (who fires
        // again) tried without it as well, when its NP still clears: on the firer's next turn the cut brings its
        // skills back (光之高扬斯卡娅's skill 1 kept for Wave 2 brings Ciel's three back: share 46197)
        if (firer && firesAgain) {
          const cutsFirer = (u) => {
            const f = u.spell ? null : factsOf(u);
            return (f?.shorten ?? []).some((sh) => sh.to === 'all' || (sh.to === 'ally' && u.target === firer)
              || (sh.to === 'self' && u.who === firer) || (sh.to === 'others' && u.who !== firer));
          };
          const seen = new Set(variants.map((v) => JSON.stringify(v.uses.map(keyOf).sort())));
          for (const v of variants.slice()) {
            const spent = v.uses.filter((u) => !u.spell && !u.later && cutsFirer(u));
            if (!spent.length) continue;
            const keys = new Set(spent.map(keyOf));
            const rest = v.uses.filter((u) => u.spell || !keys.has(keyOf(u)));
            const id = JSON.stringify(rest.map(keyOf).sort());
            if (seen.has(id)) continue;
            seen.add(id);
            // the charge it gave made up by the turn's other chargers, those that cut nothing, one at a time
            // (斯卡哈·斯卡蒂(Ruler)'s skill 3 on Wave 1 in its place)
            let g = tryUses(rest, v.nps, v.aim, v.npFirst === 'refund' ? 'refund' : npFirstNow);
            // (a charge the line-up keeps for a later turn too: the two change turns, the cut going to the later one)
            const reaches = (x) => x.s.charge.some((c) => c.np > 0 && (c.to === 'all' || c.to === 'ally'
              || (c.to === 'self' && x.who === firer) || (c.to === 'others' && x.who !== firer)));
            const spare = all.filter((x) => x.who !== 'mc' && usable(state, lineup, t, keyOf(x), x.who) && !loses(x) && !sleepsOn(x) && reaches(x)
              && !(x.s.shorten ?? []).length && !rest.some((u) => !u.spell && keyOf(u) === keyOf(x)))
              .sort((a, b) => b.s.charge.reduce((n, c) => n + Math.max(0, c.np), 0) - a.s.charge.reduce((n, c) => n + Math.max(0, c.np), 0));
            for (const x of spare) {
              if (g && (g.r.sure || !v.r.sure)) break;
              rest.push(withTarget(x));
              g = tryUses(rest, v.nps, v.aim, v.npFirst === 'refund' ? 'refund' : npFirstNow);
            }
            if (g && (g.r.sure || !v.r.sure)) variants.push(g);
          }
        }
        // a turn that charges the next: the NP and two of the firer's own Arts or Quick cards after it, for the
        // refund (谜之代行者C.I.E.L on Wave 2 of share 51422: NP, Arts, Quick, at 83% for Wave 3), when it fires
        // again on the next turn; each of the best few, the colours its deck has
        if (critCards && firer && !fin && lineup.fires[t + 1] === firer && ownNps.length === 1) {
          const deck = (input.data?.servants?.[facts.units[firer - 1]?.name]?.cards ?? []).map((c) => CARD[Number(c)]);
          const pairs = [['arts', 'arts'], ['arts', 'quick'], ['quick', 'arts'], ['quick', 'quick']]
            .filter(([a, b]) => deck.filter((c) => c === a).length >= (a === b ? 2 : 1) && deck.includes(b));
          // only where the firer would be short next turn: its gauge after the turn plus the charges still ready then
          // (reaching it) under 100% (it costs search time: a turn with charge to spare doesn't need it)
          const place = placeOf(lineup, firer, t);
          const readyNext = (v) => {
            let n = 0;
            const reaches = (c, owner) => c.np > 0 && (c.to === 'all' || c.to === 'ally' || (c.to === 'self' && owner === firer) || (c.to === 'others' && owner !== firer));
            facts.units.forEach((u) => u?.skills?.forEach((sk) => {
              if (!sk || !onFieldAt(lineup, u.who, t + 1) || (v.r.cd?.[u.who - 1]?.[sk.num - 1] ?? 0) > 0) return;
              n += sk.charge.filter((c) => reaches(c, u.who) && chargeMeets(facts, c, firer)).reduce((m, c) => m + c.np, 0);
            }));
            facts.mc.forEach((sk, i) => {
              if (!sk || sk.swap || (v.r.mcCd?.[i] ?? 0) > 0) return;
              n += sk.charge.filter((c) => reaches(c, null) && chargeMeets(facts, c, firer)).reduce((m, c) => m + c.np, 0);
            });
            return n;
          };
          const short = (v) => (place ? v.r.end?.[place - 1] ?? 0 : 0) + readyNext(v) < 100;
          // and only where the hand is the firer's own: a skill of the turn keeps the others' cards out (谜之代行者
          // C.I.E.L's skill 3), so the two named cards are dealt; in a hand of everyone's they rarely both are
          const ownHand = (v) => v.uses.some((u) => !u.spell && (factsOf(u)?.cards ?? []).includes('exclude'));
          for (const v of variants.filter((x) => x.r.sure && x.nps.length === 1 && short(x) && ownHand(x)).slice(0, 3)) {
            for (const [a, b] of pairs) {
              const g = tryUses(v.uses, v.nps, v.aim, false, [{ who: firer, colour: a, crit: true }, { who: firer, colour: b, crit: true }]);
              // Keep this refund alternative beside its parent for the next-turn gauge; final shuffles
              // evaluate its actual card draw, stars and clear rate (not an assumed independent crit rate).
              if (g?.r.sure) variants.push({ ...g, r: { ...g.r, crit: v.r.crit }, shapes: v.shapes ?? 0 });
            }
          }
        }
        // (a hand lock cast a turn ahead isn't tried here: the search's runs can't see it pay, as they count every
        // crit the planned cards can land; finishing tries it on the shuffles: polishCrits)
        // with critical cards the target decides which enemy each card meets (a small one first, so the
        // NP and the second card go on to the next): when nothing clears, the other enemies as the target.
        // NPs alone too: the biggest isn't always the one to hit (冠位研鑽戦〔ランサー〕: インドラ's guard holds while
        // the ヴァジュラ・マーヤー stand)
        const single = (v) => [firer, ...v.nps].some((who) => who && facts.units[who - 1]?.np?.area === 'one');
        if (firer && !fin && !pinnedEnemy && !variants.some((v) => v.r.sure) && variants.some(single)) {
          const qw = questWaves[slot.w];
          const big = biggestEnemy(qw);
          for (const v of variants.filter(single)) {
            for (const { n } of enemyPlaces(qw)) {
              if (n === big) continue;
              // (a card finish keeps its cards: never sure here, as above; the shuffles judge it)
              const g = tryUses(v.uses, v.nps, n, false, v.cards ?? null);
              if (g?.r.sure) { variants.push(v.cards ? { ...g, r: { ...g.r, sure: false, maybe: false } } : g); break; }
            }
          }
        }
        variants.push(...extra);
        // B6d (docs/autoplan-crit-plan.md): a card finisher's turn with each card control that is ready added (exclude,
        // recolour, reset: what changes the deal; a lock in a fixed plan doesn't), kept where it raises the rate (the
        // crit odds times the deal's chance, B6b) by a clear step; the beam weighs it against the skills it costs
        if (fin && !nps0Of(variants)) {
          const rateOf = (v) => (v.r.crit ?? 1) * dealChance(v.r.deal ? [...(state.deals ?? []), v.r.deal] : state.deals ?? []);
          const controls = free.filter((x) => (x.s.cards ?? []).some((c) => c === 'exclude' || c === 'recolour' || c === 'reset')
            && (!x.s.target || placeOf(lineup, fin, t) != null));
          // the other chain shapes (finShape) on the fewest and the most skills: kept where sure and the base isn't, or
          // surer by a clear step
          const ends = (list) => [...new Set([list[0], list.at(-1)])].filter(Boolean);
          const firesLater = lineup.fires.slice(t + 1).includes(fin);
          const finPlace = placeOf(lineup, fin, t);
          const gaugeOf = (v) => (finPlace ? v.r.end?.[finPlace - 1] ?? 0 : 0);
          // §19: where its NP fires later, whether the gauge it leaves (with the charges ready by that turn) is short of it
          const nextT = lineup.fires.findIndex((x, k) => k > t && x === fin);
          const readyAt = (v, sk, who) => (v.r.cd?.[who - 1]?.[sk.num - 1] ?? 0) - (nextT - t - 1) <= 0;
          const readyBy = (v, others = false) => {
            let n = 0;
            const reaches = (c, owner) => c.np > 0 && (c.to === 'all' || c.to === 'ally' || (c.to === 'self' && owner === fin) || (c.to === 'others' && owner !== fin));
            facts.units.forEach((u) => u?.skills?.forEach((sk) => {
              if (!sk || (others && u.who === fin) || !onFieldAt(lineup, u.who, nextT) || !readyAt(v, sk, u.who)) return;
              n += sk.charge.filter((c) => reaches(c, u.who) && chargeMeets(facts, c, fin)).reduce((m, c) => m + c.np, 0);
            }));
            return n;
          };
          // (§22: or, where its own drain is ready then, short of what the drain needs before its refill: U－奥尔加玛丽's
          // skill 3 at 100%, then her skill 2, on Wave 3 of share 97146; Buster, Quick, Arts on Wave 2 leaves her 110%)
          const drain = fin ? facts.units[fin - 1]?.skills?.find((sk) => sk?.npNeed && sk.charge.some((c) => c.np < 0 && c.to === 'self')) : null;
          const shortOf = (v) => firesLater && (gaugeOf(v) + readyBy(v) < 100
            || Boolean(drain && readyAt(v, drain, fin) && gaugeOf(v) + readyBy(v, true) < drain.npNeed));
          const bySkills = variants.slice().sort((a, b) => (b.r.sure - a.r.sure) || a.uses.length - b.uses.length);
          for (const v of ends(bySkills.filter((x) => x.r.sure).length ? bySkills.filter((x) => x.r.sure) : bySkills.slice(0, 1))) {
            const partners = timeline(facts, lineup).after[t].slice(0, 3).filter((who) => who && who !== fin);
            // H2: main-third-main ('bqb') too, still a fixed list, not a deck permutation (§39: no forced-crit shapes)
            for (const shape of ['mix', 'three', 'bqb', ...(shortOf(v) ? ['charge', 'chargeMix'] : []), ...partners.flatMap((partner) => [{ partner, shape: 'aba' }, { partner, shape: 'baa' }])]) {
              finShapeNow = shape;
              const g = tryUses(v.uses, v.nps, v.aim, v.npFirst === 'refund' ? 'refund' : npFirstNow);
              finShapeNow = null;
              if (!g || JSON.stringify(g.turn.chain) === JSON.stringify(v.turn.chain) || !g.r.sure) continue;
              // (or the 'charge' shape, as sure as it and leaving the gauge higher: the refund for its later NP)
              // (or, where it's short, any shape as sure that leaves the gauge higher: Buster, Quick, Arts, 'mix')
              if (!v.r.sure || rateOf(g) > rateOf(v) + 0.05 || ((shape === 'charge' || shape === 'chargeMix' || shortOf(v)) && gaugeOf(g) > gaugeOf(v) && rateOf(g) >= rateOf(v) - 0.05)) variants.push({ ...g, shape });
            }
          }
          // §19: where that gauge is short, the damage buffs added one at a time, strongest first, for the overkill
          // refund (光之高扬斯卡娅's skill 2 on Wave 2 of share 50361: 亚瑟's Arts crit refunds 77% in place of 57%, his
          // skill 3 then fills it for Wave 3)
          if (firesLater) {
            const plannedLater = new Set(lineup.uses.filter((u) => u.turn > t && !u.spell).map(keyOf));
            const damage = free.filter((x) => !x.s.charge.some((c) => c.np !== 0) && !(x.s.cards ?? []).length && !(x.s.shorten ?? []).length
              && !plannedLater.has(keyOf(x)) && (x.s.buffs ?? []).some((b) => ['atk', 'card', 'power', 'np'].includes(b.kind) && b.to !== 'enemy'))
              .sort((a, b) => worthOf(b.s) - worthOf(a.s));
            // (from the fewest skills that leave it short, its highest gauge: the chain shape that refunds most)
            const sureByGauge = variants.filter((v) => v.r.sure && shortOf(v)).sort((a, b) => a.uses.length - b.uses.length || gaugeOf(b) - gaugeOf(a))[0];
            if (sureByGauge) {
              let rest = sureByGauge.uses.slice();
              finShapeNow = sureByGauge.shape ?? null;
              for (const x of damage) {
                if (rest.some((u) => !u.spell && keyOf(u) === keyOf(x))) continue;
                rest = [...rest, withTarget(x)];
                const g = tryUses(rest, sureByGauge.nps, sureByGauge.aim);
                if (!g?.r.sure) break;
                if (!shortOf(g)) { variants.push({ ...g, shape: sureByGauge.shape }); break; }
              }
              finShapeNow = null;
            }
          }
          const base0 = variants.filter((v) => v.r.sure).sort((a, b) => a.uses.length - b.uses.length);
          for (const v of ends(base0)) {
            const r0 = rateOf(v);
            if (r0 >= CRIT_BAR) continue;
            for (const x of controls) {
              if (v.uses.some((u) => !u.spell && keyOf(u) === keyOf(x))) continue;
              finShapeNow = v.shape ?? null;
              // (B6c: a reset that does nothing else is cast only when the hand lacks the turn's crit cards)
              const bare = !(x.s.buffs ?? []).length && !(x.s.debuffs ?? []).length && !x.s.charge.some((c) => c.np > 0);
              const conditional = bare && (x.s.cards ?? []).includes('reset');
              const g = tryUses([...v.uses, { ...withTarget(x), ...(conditional ? { hand: 'unless' } : {}) }], v.nps, v.aim, v.npFirst === 'refund' ? 'refund' : npFirstNow);
              finShapeNow = null;
              if (g?.r.sure && rateOf(g) > r0 + 0.05) variants.push(g);
            }
          }
          // §22: the control brought back for the next turn's crit cards (its caster fires or finishes then): the free
          // cuts aimed at its caster, largest first, until the sim has it ready again (U－奥尔加玛丽's skill 1 on Wave 2,
          // then 魁札尔·科亚特尔's skill 2 and the Mystic Code's skill 3 on her: her five dealt again for Wave 3's NP and two
          // Busters, share 97146)
          const nextCrit = slotList[t + 1] && (lineup.finish?.[t + 1] || lineup.fires[t + 1]);
          if (nextCrit) {
            const backFor = (v) => v.uses.filter((u) => !u.spell && u.who !== 'mc' && (factsOf(u)?.cards ?? []).some((c) => c === 'exclude' || c === 'reset')
              && (lineup.finish?.[t + 1] === u.who || lineup.fires[t + 1] === u.who) && onFieldAt(lineup, u.who, t + 1));
            const reachOf = (y, owner) => (y.s.shorten ?? []).filter((sh) => sh.to === 'all' || (sh.to === 'self' && y.who === owner)
              || (sh.to === 'others' && y.who !== owner) || (sh.to === 'ally' && y.s.target)).reduce((n, sh) => n + sh.by, 0);
            for (const v of variants.filter((x) => x.r.sure && backFor(x).length)) {
              for (const u of backFor(v)) {
                let left = v.r.cd?.[u.who - 1]?.[u.skill - 1] ?? 0;
                if (left <= 0) continue;
                const cuts = free.filter((y) => keyOf(y) !== keyOf(u) && !loses(y) && !v.uses.some((w) => !w.spell && keyOf(w) === keyOf(y)) && reachOf(y, u.who) > 0)
                  .sort((a, b) => reachOf(b, u.who) - reachOf(a, u.who));
                const take = [];
                for (const y of cuts) { if (left <= 0) break; take.push({ who: y.who, skill: y.skill, ...(y.s.target ? { target: u.who } : {}), ...(y.option ? { option: y.option } : {}) }); left -= reachOf(y, u.who); }
                if (left > 0) continue;
                finShapeNow = v.shape ?? null;
                const g = tryUses([...v.uses, ...take], v.nps, v.aim, v.npFirst === 'refund' ? 'refund' : npFirstNow);
                finShapeNow = null;
                if (!(g?.r.sure && (g.r.cd?.[u.who - 1]?.[u.skill - 1] ?? 1) <= 0)) continue;
                variants.push({ ...g, shape: v.shape });
                // (and the refund shapes on it, where its gauge is short: the cuts' own charge counts there)
                for (const shape of shortOf(g) ? ['charge', 'chargeMix'] : []) {
                  finShapeNow = shape;
                  const h = tryUses([...v.uses, ...take], v.nps, v.aim, v.npFirst === 'refund' ? 'refund' : npFirstNow);
                  finShapeNow = null;
                  if (h?.r.sure && gaugeOf(h) > gaugeOf(g) && rateOf(h) >= rateOf(g) - 0.05) variants.push({ ...h, shape });
                }
              }
            }
          }
        }
        // B6c: the turn before a card finisher's, a hand lock cast only when the hand has the finisher's cards (`if`):
        // that hand comes back next turn, or else the next five are dealt (planner.js dealChance weighs both). On the
        // fewest-skills sure variant; the beam keeps it (`lockNext`) for the rate it gives next turn
        const lockFor = lineup.finish?.[t + 1] && slotList[t + 1] ? free.filter((x) => (x.s.cards ?? []).includes('lock')) : [];
        if (lockFor.length) {
          const base1 = variants.filter((v) => v.r.sure || !slot.last).sort((a, b) => a.uses.length - b.uses.length)[0];
          for (const x of base1 ? lockFor : []) {
            if (base1.uses.some((u) => !u.spell && keyOf(u) === keyOf(x))) continue;
            const g = tryUses([...base1.uses, { ...withTarget(x), hand: 'next' }], base1.nps, base1.aim);
            if (g && (g.r.sure || !slot.last)) variants.push({ ...g, lockNext: true });
            // after an exclude cast now as well (a sure hand: the caster's five, or theirs who takes the caster's place
            // by this turn's Order Change), always cast: 谜之代行者C.I.E.L's skill 3, then 亚瑟〔Prototype〕 in, then BB's
            // lock (share 50361); the condition (`if`) isn't written after it (the hand it reads is gone)
            for (const e of free.filter((y) => (y.s.cards ?? []).includes('exclude') && !(y.s.cards ?? []).includes('lock'))) {
              if (base1.uses.some((u) => !u.spell && keyOf(u) === keyOf(e))) continue;
              const h = tryUses([...base1.uses, withTarget(e), { ...withTarget(x), hand: 'next' }], base1.nps, base1.aim);
              if (h && (h.r.sure || !slot.last)) variants.push({ ...h, lockNext: true });
            }
          }
        }
        // §19: before a card finisher's turn, the buffs of a servant who acts later (fires or finishes) cast now as well
        // where they are ready again by its last turn, or still hold then: cast later they would be cooling down then (亚瑟's skills 1 and 2
        // on Wave 1 of share 50361: their gain and crit up carry Wave 2's crits, and they are back for Wave 3's NP)
        if (critCards && lineup.finish?.some((f, k) => f && k > t)) {
          const lastAct = (who) => Math.max(-1, ...lineup.fires.map((f, k) => (k > t && (f === who || lineup.finish?.[k] === who) ? k : -1)));
          const plannedLater = new Set(lineup.uses.filter((u) => u.turn > t && !u.spell).map(keyOf));
          // (§22: the last turn of those its buffs reach, not only its caster's: 魁札尔·科亚特尔's skill 1 and 尼禄's skill 3
          // on U－奥尔加玛丽 on Wave 1, their ATK up carrying her Wave 2 crits, share 97146)
          const fieldNow = timeline(facts, lineup).after[t].slice(0, 3).filter(Boolean);
          const reachAct = (x) => Math.max(-1, ...(x.s.buffs ?? []).flatMap((b) => (b.to === 'self' ? [x.who] : b.to === 'ally' ? (x.s.target && firer ? [firer] : [])
            : b.to === 'all' || b.to === 'others' ? fieldNow.filter((w) => b.to === 'all' || w !== x.who) : [])).map(lastAct));
          const early = free.filter((x) => x.who !== 'mc' && !loses(x) && !x.s.charge.some((c) => c.np > 0) && !(x.s.cards ?? []).length
            && !(x.s.shorten ?? []).length && !(x.s.seals ?? []).length && !x.s.diesSelf && (x.s.buffs ?? []).length
            && !plannedLater.has(keyOf(x)) && reachAct(x) > t && ((cdOf.get(keyOf(x)) ?? 99) <= reachAct(x) - t
              // or buffs that still hold then (count-free, as many turns: BB's skills 1 and 2 on Wave 1 for her Wave 2 NP,
              // share 46163)
              // (every one of them: a skill's stars now, for this turn's cards, keep it for the crit turn: 光之高扬斯卡娅's skill 2
              // on Wave 2 of share 50361)
              || x.s.buffs.every((b) => (b.count == null || b.count < 0) && (b.turns < 0 || b.turns > reachAct(x) - t))));
          // lasting NP regen that still holds for a later fire: not a damage buff, and a self-charge
          // on its owner kept it out of `chargers` and of `early` above, so a later NP that is short
          // of 100 after a mid-wave drain never sees it
          const regenAct = (x) => Math.max(-1, ...(x.s.regen ?? []).flatMap((c) => (c.np <= 0 ? []
            : c.to === 'self' ? [x.who] : c.to === 'ally' ? (x.s.target && firer ? [firer] : [])
            : c.to === 'all' || c.to === 'others' ? fieldNow.filter((w) => c.to === 'all' || w !== x.who) : [])).map(lastAct));
          for (const x of free) {
            if (x.who === 'mc' || loses(x) || plannedLater.has(keyOf(x)) || early.some((y) => keyOf(y) === keyOf(x))) continue;
            const act = regenAct(x);
            if (act <= t) continue;
            if (!(x.s.regen ?? []).some((c) => c.np > 0 && (c.turns < 0 || c.turns > act - t))) continue;
            early.push(x);
          }
          // (on the fewest skills, and on each B6c lock variant: the lock makes the finisher's deal)
          const ok = variants.filter((v) => v.r.sure || !slot.last).sort((a, b) => a.uses.length - b.uses.length);
          for (const base2 of [...new Set([ok[0], ...ok.filter((v) => v.lockNext)])].filter(Boolean)) {
            const add = early.filter((x) => !base2.uses.some((u) => !u.spell && keyOf(u) === keyOf(x)));
            if (!add.length) continue;
            const g = tryUses([...base2.uses, ...add.map(withTarget)], base2.nps, base2.aim);
            if (g && (g.r.sure || !slot.last)) variants.push(base2.lockNext ? { ...g, lockNext: true } : g);
          }
        }
        // Reach (docs/autoplan-crit-plan.md §13): on a turn before the last, the fewest-skills variant that does what
        // the turn must, with every ready charge added and each charge a ready cut brings back (the cut aimed at its
        // servant, then the charge), each charge aimed at the servant on the field with an NP furthest from full: the
        // gauges a later turn's extra NPs need, which the line-up's charges (its firers') don't plan (阿尔托莉雅·Caster's
        // support NP on Wave 3 of share 108868: the Mystic Code's cut and her skill 1 again on Wave 2).  The beam keeps
        // it by the front line's gauge (`front`)
        // (built on the variants that spend the fewest cooldown cuts, then the fewest skills: two at most; a cut spent
        // now isn't there to bring a charge back on a later turn: 领主洛格雷斯's skill 3, kept for Wave 2 of share 108868)
        const cutsIn = (v) => v.uses.filter((u) => !u.spell && (factsOf(u)?.shorten ?? []).length).length;
        // (§16: with crit cards, the cast-last rule above puts every cut reaching the firer in each variant, `later`;
        // here each variant is also tried without the `later` cuts that reach a servant whose charge the line-up plans
        // for the next turn, so that the cut is still there to bring it back: 领主洛格雷斯's skill 3 and the Mystic
        // Code's, kept on Wave 1 of share 108868 for 阿尔托莉雅·Caster's skill 1 on Wave 2)
        if (front && critCards && !fin && t < slotList.length - 1) {
          const nextCharges = lineup.uses.filter((u) => !u.spell && !u.boost && u.turn === t + 1 && u.who !== 'mc'
            && (all.find((x) => keyOf(x) === keyOf(u))?.s.charge ?? []).some((c) => c.np > 0));
          const keeps = (u) => {
            const f = factsOf(u);
            return nextCharges.some((c) => (f?.shorten ?? []).some((sh) => sh.to === 'all' || (sh.to === 'ally' && f.target)
              || (sh.to === 'self' && u.who === c.who) || (sh.to === 'others' && u.who !== c.who)));
          };
          const seen = new Set(variants.map((v) => JSON.stringify(v.uses.map(keyOf).sort())));
          for (const v of variants.filter((x) => x.r.sure || !slot.last).slice()) {
            const drop = v.uses.filter((u) => !u.spell && u.later && keeps(u));
            if (!drop.length) continue;
            const rest = v.uses.filter((u) => !drop.includes(u));
            const id = JSON.stringify(rest.map(keyOf).sort());
            if (seen.has(id)) continue;
            seen.add(id);
            const g = tryUses(rest, v.nps, v.aim, v.npFirst === 'refund' ? 'refund' : npFirstNow);
            if (g && (g.r.sure || !slot.last)) variants.push(g);
          }
        }
        // (those sure without crits under CRIT_BAR first: 领主洛格雷斯's and 哈桑·萨巴赫's NPs on Wave 2 of share 108868, not
        // his NP between two crits at 6%)
        const bases = front && !fin && t < slotList.length - 1 ? variants.filter((v) => v.r.sure || !slot.last)
          .sort((a, b) => firm(b) - firm(a) || cutsIn(a) - cutsIn(b) || a.uses.length - b.uses.length).slice(0, 2) : [];
        for (const v0 of bases) {
          {
            const field = timeline(facts, lineup).after[t].slice(0, 3);
            const hasNp = (who) => who && facts.units[who - 1] && (['all', 'one'].includes(facts.units[who - 1].np?.area) || supportNp(facts.units[who - 1]));
            const gaugeOf = (who) => v0.r.end?.[field.indexOf(who)] ?? 0;
            const low = field.filter(hasNp).sort((a, b) => gaugeOf(a) - gaugeOf(b));
            const used = (x) => v0.uses.some((u) => !u.spell && keyOf(u) === keyOf(x));
            const charges = (x) => x.s.charge.some((c) => c.np > 0 && c.to !== 'enemy' && c.to !== 'enemies') || (x.s.regen ?? []).some((c) => c.np > 0);
            const aimAt = (x, to) => ({ who: x.who, skill: x.skill, ...(x.s.target && to ? { target: to } : {}), ...(x.option ? { option: x.option } : {}) });
            const toOf = (x) => low.find((w) => !(x.s.notSelf && w === x.who)) ?? null;
            const add = free.filter((x) => !used(x) && !loses(x) && charges(x)).map((x) => aimAt(x, toOf(x)));
            const leftOf = (x) => (x.who === 'mc' ? state.mcCd?.[x.skill - 1] : state.cd?.[x.who - 1]?.[x.skill - 1]) ?? 0;
            // the cut a skill gives `owner`'s skills, aimed at `to` when it picks an ally
            const cutBy = (c, owner, to) => (c.s.shorten ?? []).filter((sh) => sh.to === 'all' || (sh.to === 'self' && c.who === owner)
              || (sh.to === 'others' && c.who !== owner) || (sh.to === 'ally' && c.s.target && to === owner)).reduce((n, sh) => n + sh.by, 0);
            const factsUse = (u) => all.find((y) => keyOf(y) === keyOf(u));
            // the turn's uses with each cut that picks an ally aimed at `who` (one variant: the turn's own cut moved)
            const moved = new Map();
            for (const x of all) {
              if (x.who === 'mc' || usable(state, lineup, t, keyOf(x), x.who) || !onFieldAt(lineup, x.who, t) || blockedOf(state, x.who)) continue;
              if (used(x) || loses(x) || !charges(x) || !(leftOf(x) > 0)) continue;
              // the cuts the turn has (as aimed), then the free ones (aimed at its servant), until its cooldown is gone
              let cut = v0.uses.filter((u) => !u.spell).reduce((n, u) => n + (factsUse(u) ? cutBy(factsUse(u), x.who, u.target) : 0), 0);
              const extra = [];
              for (const c of free) {
                if (cut >= leftOf(x)) break;
                if (keyOf(c) === keyOf(x) || used(c) || loses(c) || add.some((u) => keyOf(u) === keyOf(c))) continue;
                const by = cutBy(c, x.who, x.who);
                if (by > 0) { extra.push(aimAt(c, x.who)); cut += by; }
              }
              if (cut >= leftOf(x)) { add.push(...extra, aimAt(x, toOf(x))); continue; }
              // or a cut of the turn that picks an ally, aimed at this one's servant instead
              for (const u of v0.uses) {
                const f = u.spell ? null : factsUse(u);
                if (!f?.s.target || u.target === x.who || !(f.s.shorten ?? []).some((sh) => sh.to === 'ally')) continue;
                const by = cutBy(f, x.who, x.who) - cutBy(f, x.who, u.target);
                if (cut + by >= leftOf(x) && !moved.size) { moved.set(keyOf(u), x.who); moved.set('then', [...extra, aimAt(x, toOf(x))]); break; }
              }
            }
            const tries = [];
            if (add.length) tries.push([...v0.uses, ...add]);
            // and a skill of the turn cast on an ally whose buffs last past it (none spent by an attack) moved to
            // another servant with an NP: the buff holds for that one's NP on a later turn, and the skill may be back by
            // then (阿尔托莉雅·Caster's skill 3 on 哈桑·萨巴赫 on Wave 1 of share 108868, again on Wave 3 after Wave 2's cuts)
            const lasts = (x) => (x.s.buffs ?? []).length && x.s.buffs.every((b) => (b.turns > 1 || b.turns === -1) && b.count === -1);
            const lastingOn = (u) => { const f = u.spell ? null : factsUse(u); return f && f.who !== 'mc' && f.s.target && lasts(f) ? f : null; };
            const moves = v0.uses.filter(lastingOn).flatMap((u) => field.filter(hasNp).filter((w) => w !== u.target
              && !(lastingOn(u).s.notSelf && w === u.who) && buffValue(facts, lastingOn(u).s, u.who, w, false, critCards) > 0)
              .map((w) => v0.uses.map((x) => (x === u ? { ...u, target: w } : x))));
            for (const list of moves.slice(0, 2)) tries.push([...list, ...add]);
            if (moved.size) tries.push([...v0.uses.map((u) => (!u.spell && moved.has(keyOf(u)) ? { ...u, target: moved.get(keyOf(u)) } : u)), ...add, ...moved.get('then')]);
            for (const list of tries) {
              let g = tryUses(list, v0.nps, v0.aim);
              // a Wave's last turn it no longer clears (a cut moved: the skill it brought back gone): with every free
              // skill that helps one who fires added, the NPs in each order (哈桑·萨巴赫's skill 3, his NP first)
              if (g && !g.r.sure && slot.last) {
                const helps = free.filter((x) => !loses(x) && !g.uses.some((u) => !u.spell && keyOf(u) === keyOf(x)) && !add.some((u) => keyOf(u) === keyOf(x))
                  && v0.nps.some((who) => buffValue(facts, x.s, x.who === 'mc' ? null : x.who, who, false, critCards) > 0))
                  .map((x) => aimAt(x, v0.nps.reduce((b, who) => (buffValue(facts, x.s, x.who === 'mc' ? null : x.who, who, false, critCards)
                    > buffValue(facts, x.s, x.who === 'mc' ? null : x.who, b, false, critCards) ? who : b), firer)));
                for (const nps of [v0.nps, v0.nps.slice().reverse()]) {
                  const h = helps.length || nps !== v0.nps ? tryUses([...g.uses, ...helps], nps, v0.aim, v0.npFirst === 'refund' ? 'refund' : npFirstNow) : null;
                  if (h?.r.sure) { g = h; break; }
                }
              }
              if (g && (g.r.sure || !slot.last)) variants.push({ ...g, front: true });
            }
          }
        }
        for (let v of variants) {
          // a crit-card turn whose NP isn't charged yet is the cards alone (the sim skipped the NP).  One the turn
          // counted on doesn't clear the Wave (sim.js npLow: 淘金热羁绊 3), so the cards alone are judged again
          // (伊什塔尔's two Buster crits take 理想都市's last Wave, share 72773)
          if (critCards && v.r.low && v.turn.chain) {
            const bare = { ...v.turn, chain: v.turn.chain.filter((x) => typeof x !== 'number') };
            const again = v.r.lowNeeded ? evaluate(withTurn(state.waves, slot, bare)) : v.r;
            if (!again) continue;
            v = { ...v, turn: bare, r: again };
          }
          const used = { ...state.used };
          for (const u of v.uses) if (!u.spell) used[keyOf(u)] = t;       // a step the sim skipped is left for the clean-up (step 3)
          const spent = v.uses.filter((u) => u.spell).length;
          if (state.spells + spent > spells) continue;
          const shapes = (lineup.finish ? v.uses.filter((u) => !u.spell && (factsOf(u)?.cards?.length || factsOf(u)?.later?.facts?.cards?.length)).length : 0) + (v.shapes ?? 0);
          // a Wave left to the cards is judged by the hand odds later (step 3): neither sure nor failed here.
          // A Wave counts on its last turn; before it, the HP it keeps only ranks the turn (A11)
          const cards = !firer && slot.last;
          const done = state.doneLeft ?? 0;
          const leftNow = v.r.sure || cards ? 0 : v.r.left;
          // the gauge the next NP servant ends this turn with (its place now), for the beam's second order
          const nextFirer = lineup.fires.slice(t + 1).find((x) => x) ?? null;
          const nextPlace = nextFirer ? placeOf(lineup, nextFirer, t) : null;
          // (and the charges still ready by its turn that reach it: a state that kept 徐福's skill 3 for the next
          // Wave is ahead of one that spent it for a little more gauge now)
          const nextT = lineup.fires.findIndex((x, k) => k > t && x);
          let ready = 0;
          if (nextFirer && nextT > t) {
            const wait = nextT - t - 1;
            const reaches = (c, owner) => c.np > 0 && (c.to === 'all' || c.to === 'ally' || (c.to === 'self' && owner === nextFirer) || (c.to === 'others' && owner !== nextFirer));
            facts.units.forEach((u) => u?.skills?.forEach((sk) => {
              if (!sk || !onFieldAt(lineup, u.who, nextT) || (v.r.cd?.[u.who - 1]?.[sk.num - 1] ?? 0) - wait > 0) return;
              ready += sk.charge.filter((c) => reaches(c, u.who) && chargeMeets(facts, c, nextFirer)).reduce((n, c) => n + c.np, 0);
            }));
            facts.mc.forEach((sk, i) => {
              if (!sk || sk.swap || (v.r.mcCd?.[i] ?? 0) - wait > 0) return;
              ready += sk.charge.filter((c) => reaches(c, null) && chargeMeets(facts, c, nextFirer)).reduce((n, c) => n + c.np, 0);
            });
          }
          const ahead = nextFirer ? Math.min(200, (nextPlace ? v.r.end?.[nextPlace - 1] ?? 0 : 0) + ready) : 0;
          // the same servant's later NP (not necessarily the next fire): the gauge this turn leaves it,
          // and the damage buffs that will be ready then, including a gauge-gated one (npNeed) only when
          // that gauge is enough (U－奥尔加玛丽's skill 3 at 100%)
          const laterT = firer ? lineup.fires.findIndex((x, k) => k > t && x === firer) : -1;
          const laterPlace = laterT > t ? placeOf(lineup, firer, t) : null;
          const laterAhead = laterT > t ? Math.min(200, laterPlace ? v.r.end?.[laterPlace - 1] ?? 0 : 0) : 0;
          const laterNeed = laterT > t ? laterT - t + 1 : 0;
          const laterCover = laterNeed ? v.uses.reduce((n, u) => {
            const s = u.spell ? null : factsOf(u);
            if (!s) return n;
            return n + [...(s.buffs ?? []), ...(s.debuffs ?? [])]
              .filter((b) => (KIND_WEIGHT[b.kind] ?? 0) > 0 && (b.turns < 0 || b.turns >= laterNeed))
              .reduce((m, b) => m + (KIND_WEIGHT[b.kind] ?? 0) * b.value, 0);
          }, 0) : 0;
          let laterReadyBuffs = 0;
          if (critCards && laterT > t) {
            const waitL = laterT - t - 1;
            facts.units.forEach((u) => u?.skills?.forEach((sk) => {
              if (!sk || !onFieldAt(lineup, u.who, laterT) || (v.r.cd?.[u.who - 1]?.[sk.num - 1] ?? 0) - waitL > 0) return;
              if (sk.npNeed && laterAhead < sk.npNeed) return;
              if (sk.charge.some((c) => c.np < 0 && c.to === 'self') && u.who === firer && !u.skills.some((o) => o && o !== sk
                && o.charge.some((c) => c.np >= 100 && (c.to === 'self' || c.to === 'all')) && (v.r.cd?.[u.who - 1]?.[o.num - 1] ?? 0) - waitL <= 0)) return;
              laterReadyBuffs += (sk.buffs ?? []).filter((b) => b.to === 'all' || b.to === 'ally' || (b.to === 'self' && u.who === firer) || (b.to === 'others' && u.who !== firer))
                .reduce((n, b) => n + (KIND_WEIGHT[b.kind] ?? 0) * b.value, 0);
            }));
          }
          // §19: after a card finisher's turn, the buffs for the next NP ready by its turn (its servant's own, and the
          // others' on allies): a state that cast them a turn earlier has them back (share 50361's Wave 3)
          let readyBuffs = 0;
          if (critCards && nextFirer && nextT > t && lineup.finish?.some((f, k) => f && k <= t)) {
            const wait = nextT - t - 1;
            facts.units.forEach((u) => u?.skills?.forEach((sk) => {
              if (!sk || !onFieldAt(lineup, u.who, nextT) || (v.r.cd?.[u.who - 1]?.[sk.num - 1] ?? 0) - wait > 0) return;
              // (§22: a buff that needs a gauge, only where the gauge this turn leaves its servant has it: U－奥尔加玛丽's
              // skill 3 at 100% on Wave 3 of share 97146)
              if (sk.npNeed && (v.r.end?.[(placeOf(lineup, u.who, t) ?? 0) - 1] ?? 0) < sk.npNeed) return;
              // (and, one that drains its servant who fires then, only with a refill of its own ready too: her skill 2)
              if (sk.charge.some((c) => c.np < 0 && c.to === 'self') && u.who === nextFirer && !u.skills.some((o) => o && o !== sk
                && o.charge.some((c) => c.np >= 100 && (c.to === 'self' || c.to === 'all')) && (v.r.cd?.[u.who - 1]?.[o.num - 1] ?? 0) - wait <= 0)) return;
              readyBuffs += (sk.buffs ?? []).filter((b) => b.to === 'all' || b.to === 'ally' || (b.to === 'self' && u.who === nextFirer) || (b.to === 'others' && u.who !== nextFirer))
                .reduce((n, b) => n + (KIND_WEIGHT[b.kind] ?? 0) * b.value, 0);
            }));
            facts.mc.forEach((sk, i) => {
              if (!sk || sk.swap || (v.r.mcCd?.[i] ?? 0) - wait > 0) return;
              readyBuffs += (sk.buffs ?? []).filter((b) => b.to !== 'enemy' && b.to !== 'enemies').reduce((n, b) => n + (KIND_WEIGHT[b.kind] ?? 0) * b.value, 0);
            });
          }
          next.push({
            ahead, readyBuffs, laterAhead, laterReadyBuffs, laterCover, laterT, npFirst: v.npFirst, allyFollow: Boolean(v.allyFollow),
            waves: withTurn(state.waves, slot, v.turn), pinned: slot.k === 0 ? [...state.pinned, v.pinned] : state.pinned, used, cd: v.r.cd, mcCd: v.r.mcCd, blocked: v.r.blocked,
            spells: state.spells + spent, skills: state.skills + v.uses.length - spent,
            // support NPs fired on turns that set up a later NP (their buffs carry it): the beam keeps one
            setups: (state.setups ?? 0) + (!firer ? v.nps.length : 0),
            // how likely every crit left to the stars so far lands (`crits`), and with it that the crit cards
            // are dealt (`crit`: the deal model, B6b; the runs here play the named cards as planned)
            crits: (state.crits ?? 1) * (v.r.crit ?? 1),
            deals: v.r.deal ? [...(state.deals ?? []), v.r.deal] : state.deals ?? [],
            crit: (state.crits ?? 1) * (v.r.crit ?? 1) * dealChance(v.r.deal ? [...(state.deals ?? []), v.r.deal] : state.deals ?? []),
            // a card finisher's line-up: the skills that shape its hand (伊什塔尔's skill 3 keeping the
            // others' cards out), which the runs here (no hand) can't see and the shuffles judge later
            hand: (state.hand ?? 0) + shapes,
            lockNext: Boolean(v.lockNext),
            aimedCut: Boolean(v.aimedCut || state.aimedCut), own49: Boolean(v.own49),
            // the front line's gauge as the turn ends (each to 100), and whether this is the charge-ahead variant (§13)
            front: (v.r.end ?? []).slice(0, 3).reduce((n, x) => n + Math.min(100, x ?? 0), 0), charged: Boolean(v.front),
            spent: (state.spent ?? 0) + v.uses.reduce((n, u) => n + (u.spell ? 0 : worthOf(factsOf(u))), 0),
            sure: state.sure + (slot.last && v.r.sure && !cards ? 1 : 0), maybe: state.maybe + (slot.last && v.r.maybe && !cards ? 1 : 0),
            doneLeft: slot.last ? done + leftNow : done, left: done + leftNow, cards: state.cards + (cards ? 1 : 0),
          });
        }
      }
      // keep the best few, by two orders taken in turn: the skills saved for later (rank: most sure,
      // maybe, least HP left, least spent), and the gauge left for the next NP (aheadRank: as
      // many sure, then the most gauge), so a plan that spends now to fire again is kept too
      // (§49's states this turn only by the extra `aimedCut` place below: they spend much and keep the gauge, and in the
      // orders they took the places of those that keep skills for later: 4:108868 lost its sure plan)
      const every = uniqueWaves(next);
      const all = every.filter((x) => !x.own49);
      const byRank = all.slice().sort(rank);
      const byAhead = all.slice().sort(aheadRank);
      // a third order, while a set-up turn fired a support NP: the most fired (their buffs show only
      // on the turn the NP fires, so neither order above keeps them)
      const orders = [byRank, byAhead];
      if (all.some((x) => x.setups)) orders.push(all.slice().sort((a, b) => (b.setups ?? 0) - (a.setups ?? 0) || aheadRank(a, b)));
      // B6d: before a card finisher's turn, the state that spent the most too (its lasting buffs carry the crits:
      // 谜之代行者C.I.E.L's skill 2 cast on Wave 2 for her crit Wave 3, share 45887); neither order above keeps it
      const finLater = Boolean(lineup.finish?.some((f, k) => f && k > t));
      if (finLater) orders.push(all.slice().sort((a, b) => b.sure - a.sure || (b.lockNext ? 1 : 0) - (a.lockNext ? 1 : 0) || (b.spent ?? 0) - (a.spent ?? 0)));
      // §13: while a charge-ahead variant is in it, the most gauge on the front line too (extra NPs a later turn fires)
      // §19: after a card finisher's turn, those that charge the next NP, the most buffs ready for it
      const readied = all.some((x) => x.readyBuffs);
      if (readied) orders.push(all.slice().sort((a, b) => b.sure - a.sure || (b.ahead >= 100) - (a.ahead >= 100) || b.readyBuffs - a.readyBuffs || rank(a, b)));
      const charged = all.some((x) => x.charged);
      if (charged) orders.push(all.slice().sort((a, b) => b.sure - a.sure || (b.front ?? 0) - (a.front ?? 0) || rank(a, b)));
      // keep a later-fire refund state: most gauge and ready buffs for the same servant's later NP
      // (the leftover/crit orders drop an Arts shape that is already sure as Buster)
      // only when a refund-shaped variant was kept: an already-payable NP-colour plan must not lose its slot
      const refundLater = all.some((x) => x.npFirst === 'refund');
      if (refundLater) orders.push(all.slice().sort((a, b) => b.sure - a.sure
        || ((b.laterAhead ?? 0) >= 100) - ((a.laterAhead ?? 0) >= 100)
        || (b.laterReadyBuffs ?? 0) - (a.laterReadyBuffs ?? 0)
        || (b.laterCover ?? 0) - (a.laterCover ?? 0)
        || (b.laterAhead ?? 0) - (a.laterAhead ?? 0) || rank(a, b)));
      // No extra beam slot or order for ally follow-ups: an already-sure
      // fewest-skill / NP-colour plan must not lose its slot (96832, 27148).
      const keptNow = [];
      // two more kept while the set-ups are in it: theirs with the buffs spent, and with them saved; while charge-ahead
      // variants are in it, one more for each (four at most: a buff moved to a later firer ranks no higher on any order,
      // share 108868's Wave 1)
      const width = beam + (all.some((x) => x.setups) ? 2 : 0) + (finLater ? 1 : 0) + (readied ? 1 : 0) + (charged ? 1 + Math.min(4, all.filter((x) => x.charged).length) : 0) + (refundLater ? 1 : 0);
      for (let i = 0; keptNow.length < Math.min(width, all.length); i++) {
        const x = orders[i % orders.length][Math.floor(i / orders.length)];
        if (x && !keptNow.includes(x)) keptNow.push(x);
        if (i > orders.length * all.length) break;
      }
      // Without widening the beam: an already-sure fewest-skill NP-colour prefix
      // (NP alone, or the default NP+cards shape; not a refund Arts follow-up)
      // must keep a slot.  rank() prefers least spent and aheadRank prefers
      // leftover gauge before fewest skills, so a cheaper sure prefix can lose
      // to a higher-skill one or to refund AA.  The §35 refund slot stays; it
      // just cannot evict this cheaper prefix.  One reserved occupant per shape
      // family, replacing a higher-skill member of the same family first.
      const isSureNpColour = (s) => s.sure && !s.cards && !s.allyFollow && s.npFirst !== 'refund';
      const familyOf = (s) => (s.npFirst === 'only' ? 'only' : s.npFirst === 'plain' ? 'plain' : 'cards');
      // A kept already-sure NP-colour prefix is better to keep than the fewest-skill
      // candidate when it has strictly less leftover HP, more sure waves, or (leftover
      // tied) Pareto-better laterCover / laterReadyBuffs.  Raw laterAhead / spent /
      // end-gauge are not used here: those are why the cheaper official 96832 prefix
      // lost the default rank.  Tied later metrics still let fewest-skill take the slot.
      const laterBetter = (a, b) => {
        const ac = a.laterCover ?? 0, ar = a.laterReadyBuffs ?? 0;
        const bc = b.laterCover ?? 0, br = b.laterReadyBuffs ?? 0;
        return (ac > bc || ar > br) && ac >= bc && ar >= br;
      };
      const betterKeep = (victim, cheapest) => {
        if (!isSureNpColour(victim) || victim === cheapest) return false;
        if ((victim.sure ?? 0) > (cheapest.sure ?? 0)) return true;
        if ((victim.left ?? 0) < (cheapest.left ?? 0)) return true;
        if ((victim.left ?? 0) === (cheapest.left ?? 0) && laterBetter(victim, cheapest)) return true;
        return false;
      };
      for (const fam of ['only', 'plain', 'cards']) {
        const pool = all.filter((s) => isSureNpColour(s) && familyOf(s) === fam);
        if (!pool.length) continue;
        const cheapest = pool.slice().sort((a, b) => a.skills - b.skills || (a.spent ?? 0) - (b.spent ?? 0) || rank(a, b))[0];
        if (keptNow.includes(cheapest)) continue;
        const same = keptNow.filter((s) => isSureNpColour(s) && familyOf(s) === fam && s.skills > cheapest.skills && !betterKeep(s, cheapest));
        const fallback = keptNow.filter((s) => s !== cheapest && s.npFirst !== 'refund' && !betterKeep(s, cheapest));
        const last = keptNow.filter((s) => s !== cheapest && !betterKeep(s, cheapest));
        const victim = (same.length ? same : fallback).at(-1) ?? last.at(-1);
        if (!victim || victim === cheapest) continue;
        const at = keptNow.indexOf(victim);
        if (at >= 0) { keptNow.splice(at, 1); keptNow.push(cheapest); }
      }
      // §48: one more, past the orders (not one of them: another order there changes which the others keep, and 5:101304
      // lost its sure plan): the best state with a cut aimed at a later firer, the most sure first
      const aimedBest = every.filter((x) => x.aimedCut && !keptNow.includes(x)).sort((a, b) => b.sure - a.sure || aheadRank(a, b))[0];
      if (aimedBest) keptNow.push(aimedBest);
      states = keptNow;
      if (!states.length) break;
    }
    for (const s of states) {
      if (s.waves.length === W) out.plans.push({ waves: s.waves, lineup, from: start, pinned: s.pinned, sure: s.sure, maybe: s.maybe, left: s.left, cards: s.cards, skills: s.skills, spells: s.spells, spent: s.spent ?? 0, hand: s.hand ?? 0, rate: s.crit ?? 1 });
    }
    if (out.runs >= budget || now() > until) break;
    // enough: `keep` plans whose NP Waves all clear for sure, after the first `lineups` line-ups
    // (a Wave left to the cards isn't known to clear until the shuffles judge it, so it doesn't count here; nor
    // does a plan whose crits, their cards dealt, land less than CRIT_BAR of the time: B6b)
    if (n + 1 >= lineups && uniqueWaves(out.plans).filter((p) => p.sure >= W - start && (p.rate ?? 1) >= CRIT_BAR).length >= keep) break;
  }
  out.plans = uniqueWaves(out.plans).sort(rank);
  // the best few that fire an NP every Wave yet leave one standing at the lowest roll: their skills moved
  // between turns (rebalance), while there is time (a three-NP plan the beam spent greedily: share 26838)
  if (!out.plans.some((p) => p.sure >= W - start)) {
    const near = out.plans.filter((p) => !p.cards && p.sure < W - start && p.sure >= W - start - 1).slice(0, REBALANCE_PLANS);
    for (const p of near) {
      if (out.runs >= budget || now() > until) break;
      const got = rebalance(input, p.waves, start, p.pinned ?? []);
      if (!got) continue;
      out.runs += got.runs;
      const o = outcome(input, got.waves);
      const sure = o.sure.filter((x, w) => x && w >= start).length;
      if (sure > p.sure) out.plans.push({ ...p, waves: got.waves, sure, maybe: o.maybe.filter((x, w) => x && w >= start).length, left: 0, rebalanced: true });
    }
    out.plans = uniqueWaves(out.plans).sort(rank);
  }
  out.plans = out.plans.slice(0, Math.max(keep, pool ?? 0));
  return out;
}
