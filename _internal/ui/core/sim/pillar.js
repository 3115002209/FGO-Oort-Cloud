/** 终章柱子戦 (war 407): weaken tier N = 空想樹／決断戦 cumulative clears (砍树数).
 *  Field AI 空想別離 on 追憶 (and 決断) scales with N; wave-start skip is per enemy AI.
 */

import CONSTANTS from '../constants.json' with { type: 'json' };

/** 终章's war and the 决断战 / 追忆战 quest ids ([first, last]): core/constants.json's, as witchalice/files/team.py
 *  is_pillar (tests/fixtures/is_pillar.json checks both). */
export const PILLAR_WAR = CONSTANTS.pillarWar;
const PILLAR_QUESTS = CONSTANTS.pillarQuests;

/** Quest id → pillar key, for every id of PILLAR_QUESTS. 決断戦 4000751–58 and 追憶戦 4000801–48, six quests each.
 *  砍树 clears unlock commonRelease → field 空想別離 (10018–10024) on 追憶/決断.
 *  Most pillars share one enemy AI for 決断+追憶 (opening can act none at high N).
 *  オロチ is unique: 決断 AI 404480 gates opening; 追憶 AI 404350 casts フリーズエンド at every N (its evade drops at N≥2; NP −30% / attack down stay). */
const RANGES = [
  // 決断 オロチ only (AI 404480): act none at individuality 10021+ (N≥4)
  ['orochiDecision', 4000751, 4000751],
  ['sombrero', 4000752, 4000752],
  ['mayall', 4000753, 4000753],
  ['spiral', 4000754, 4000754],
  ['magellan', 4000755, 4000755],
  ['seyfert', 4000756, 4000756],
  ['quasar', 4000757, 4000757],
  ['spectrum', 4000758, 4000758],
  // 追憶 オロチ (AI 404350): フリーズエンド cast at every N; its evade drops via buff INDIVIDUALITIE at N≥2,
  // while NP −30% / attack down stay (only targets without 2632 / 2821)
  ['orochi', 4000801, 4000806],
  ['sombrero', 4000807, 4000812],
  ['mayall', 4000813, 4000818],
  ['spiral', 4000819, 4000824],
  ['magellan', 4000825, 4000830],
  ['seyfert', 4000831, 4000836],
  ['quasar', 4000837, 4000842],
  ['spectrum', 4000843, 4000848],
];

/**
 * Per-pillar effect breakpoints: the N where the wave-start opening left changes (not every 0–7).
 * The panel lists every 砍树 count N = 0..7 (pillarOptions); each N shows the remainKey of the highest
 * breakpoint <= N. remainKey: the opening effects still active at that N (sim.pillar.remain.none = opening skipped).
 */
const BREAKPOINTS = {
  // 追憶 オロチ (AI 404350): waveStart casts フリーズエンド at every N. Inside it, NP −30% (lossNp) and attack down
  // (downAtk 127) both target enemyFull with tvals [−2632 魔兽型, −2821 兽科], so servants with either trait are
  // left out of both, at every N. The self evade (94152217) has buff cond NOT 10019–10024 → drops at N≥2.
  orochi: [
    { n: 0, remainKey: 'sim.pillar.remain.orochi.0' },
    { n: 2, remainKey: 'sim.pillar.remain.orochi.2' },
  ],
  // 決断 オロチ (AI 404480): フリーズエンド if trait ≤10020 (N≤3) or none; act none at 10021+ (N≥4).
  orochiDecision: [
    { n: 0, remainKey: 'sim.pillar.remain.orochi.0' },
    { n: 2, remainKey: 'sim.pillar.remain.orochi.2' },
    { n: 4, remainKey: 'sim.pillar.remain.none' },
  ],
  // ソンブレロ (AI 404490): special resist always in the skill; guts buff cond NOT 10019+ → N≥2 no guts; act none N≥4.
  sombrero: [
    { n: 0, remainKey: 'sim.pillar.remain.sombrero.0' },
    { n: 2, remainKey: 'sim.pillar.remain.sombrero.2' },
    { n: 4, remainKey: 'sim.pillar.remain.none' },
  ],
  // メイオール (AI 404450): opening at N≤1 (10018); act none at 10019+ (N≥2).
  mayall: [
    { n: 0, remainKey: 'sim.pillar.remain.mayall.0' },
    { n: 2, remainKey: 'sim.pillar.remain.none' },
  ],
  // スパイラル (AI 404430): full opening N≤1; 94152232 without the opening attack down at N=2,3; act none N≥4.
  spiral: [
    { n: 0, remainKey: 'sim.pillar.remain.spiral.0' },
    { n: 2, remainKey: 'sim.pillar.remain.spiral.2' },
    { n: 4, remainKey: 'sim.pillar.remain.none' },
  ],
  // マゼラン (AI 404500): same skill N≤3, its defence up has buff cond NOT 10019+ → N≥2 no defence up; act none N≥4.
  magellan: [
    { n: 0, remainKey: 'sim.pillar.remain.magellan.0' },
    { n: 2, remainKey: 'sim.pillar.remain.magellan.2' },
    { n: 4, remainKey: 'sim.pillar.remain.none' },
  ],
  // セイファート (AI 404460): sleep opening at N≤1 (10018); act none at 10019+ (N≥2).
  seyfert: [
    { n: 0, remainKey: 'sim.pillar.remain.seyfert.0' },
    { n: 2, remainKey: 'sim.pillar.remain.none' },
  ],
  // クエーサー (AI 404470): full opening N≤1; 94152233 without charge +5 at N=2,3; act none N≥4.
  quasar: [
    { n: 0, remainKey: 'sim.pillar.remain.quasar.0' },
    { n: 2, remainKey: 'sim.pillar.remain.quasar.2' },
    { n: 4, remainKey: 'sim.pillar.remain.none' },
  ],
  // Ｍ・スペクトラム (AI 404440): full opening N≤4; 94152234 without 强化无效 at N=5; act none N≥6.
  spectrum: [
    { n: 0, remainKey: 'sim.pillar.remain.spectrum.0' },
    { n: 5, remainKey: 'sim.pillar.remain.spectrum.5' },
    { n: 6, remainKey: 'sim.pillar.remain.none' },
  ],
};

/** Panel title for a 砍树 count: 未变弱（砍树 0）, 砍树 1…6, 满削弱（砍树 7）. */
function tierLabelKey(n) {
  return n === 0 ? 'sim.pillar.opt.cut0' : n === 7 ? 'sim.pillar.opt.cut7' : 'sim.pillar.opt.cut';
}

/** 空想別離 (field AI 404350 / 404360 / 404400 / 404420, same ladder on every pillar, 追憶 and 決断): the highest
 *  step with n <= N is cast on the enemies at wave start. 特殊耐性ダウン 10% x N (trait 10017+N); from N=3 also
 *  防御力ダウン〔全体攻撃宝具〕 (op 4101, AoE NP only) 20%, and from N=4 a second 30% (50% together). */
function pillarWeakenKey(n) {
  return `sim.pillar.weaken.${Math.max(0, Math.min(7, n))}`;
}

/** The fewest trees cut before a pillar's quests appear: Ｍ・スペクトラム (pretender, ロストベルト-NO_No.) only once 4
 *  are cut (決断 4000758 needs 4000749 cleared, 追憶 4000843–48 4000748: Atlas releaseConditions); the others from 0. */
const MIN_CUT = { spectrum: 4 };

/** The lowest 砍树 count N this pillar quest can be played at (0, or 4 for Ｍ・スペクトラム). */
export function pillarMinN(quest) {
  return MIN_CUT[pillarKey(quest)] ?? 0;
}

/** Every 砍树 count N = min..7 for this pillar, each with the opening left at that N and its 空想別離 weaken. */
function everyTier(steps, min = 0) {
  return Array.from({ length: 8 - min }, (_, i) => {
    const n = min + i;
    let remainKey = steps[0].remainKey;
    for (const s of steps) if (s.n <= n) remainKey = s.remainKey;
    return { n, labelKey: tierLabelKey(n), remainKey, weakenKey: pillarWeakenKey(n) };
  });
}

export function isPillarQuest(quest) {
  if (!quest) return false;
  const war = Number(quest.war);
  if (war === PILLAR_WAR) return true;
  const id = Number(quest.id);
  return Number.isInteger(id) && PILLAR_QUESTS.some(([a, b]) => id >= a && id <= b);
}

export function pillarKey(quest) {
  const id = Number(quest?.id);
  if (!Number.isInteger(id)) return null;
  for (const [key, a, b] of RANGES) if (id >= a && id <= b) return key;
  return null;
}

/** The enemy class of a pillar quest (Atlas's className: 'berserker' ... 'pretender'), else null: constants.json
 *  pillarClasses, one a pillar in quest order (決断戦 one quest each, 追憶戦 six), as witchalice/constants.py
 *  pillar_class. */
export function pillarClass(quest) {
  const id = Number(quest?.id);
  if (!Number.isInteger(id)) return null;
  const [[d0, d1], [r0, r1]] = PILLAR_QUESTS;
  if (id >= d0 && id <= d1) return CONSTANTS.pillarClasses[id - d0] ?? null;
  if (id >= r0 && id <= r1) return CONSTANTS.pillarClasses[Math.floor((id - r0) / 6)] ?? null;
  return null;
}

export function pillarOptions(quest) {
  const key = pillarKey(quest);
  return key ? everyTier(BREAKPOINTS[key] ?? BREAKPOINTS.orochi, pillarMinN(quest)) : null;
}

/** Default N: 未变弱（砍树 0）, or the lowest N the quest is played at (Ｍ・スペクトラム: 4).  Chaldea shares carry no
 *  weaken tier, and Chaldea's Laplace does not run the related field AI 空想別離, so a Chaldea share replays as 砍树 0
 *  (Ｍ・スペクトラム's as 4: the game has it no lower). */
export function defaultPillarN(quest) {
  return pillarMinN(quest);
}

/** The lowest N of whichever of `quest` / the team's quest is a pillar's (data.quest may lack the id). */
function minOf(team, quest) {
  return Math.max(pillarMinN(quest), pillarMinN(team?.quest));
}

/** N stored on the team, or the 未变弱 default (0) when unset / not a pillar.
 *  `quest` is usually data.quest; if that row lacks war/id, team.quest still gates N. */
export function pillarNOf(team, quest = team?.quest) {
  const q = [quest, team?.quest].find(isPillarQuest) ?? null;
  if (!q) return null;
  const n = team?.sim?.pillarN;
  // an N below the quest's lowest (a team saved before it was known) plays at the lowest
  if (Number.isInteger(n) && n >= 0 && n <= 7) return Math.max(n, minOf(team, quest));
  return Math.max(defaultPillarN(q), minOf(team, quest));
}

/** N for 空想別離 only (`sim.pillarWeakenN`), else the same as pillarNOf (battle panel couples them). */
export function pillarWeakenNOf(team, quest = team?.quest) {
  const q = [quest, team?.quest].find(isPillarQuest) ?? null;
  if (!q) return null;
  const n = team?.sim?.pillarWeakenN;
  if (Number.isInteger(n) && n >= 0 && n <= 7) return Math.max(n, minOf(team, quest));
  return pillarNOf(team, quest);
}

/** Finder / cut-only: openings stay at pillarN (usually 0); 空想別離 uses pillarWeakenN. */
export function pillarCutOnlyOf(team) {
  return Boolean(team?.sim?.pillarCutOnly);
}

/** Only a native account snapshot with matching distinct Decision clears
 * can select a tier automatically. Public HP and repeat clears never do. */
export function detectedPillarCut(profile, quest) {
  const { cut, cleared } = profile?.pillarProgress ?? {};
  if (!isPillarQuest(quest) || profile?.parsedOnly || !Number.isInteger(cut) ||
      cut < pillarMinN(quest) || cut > 7 || !Array.isArray(cleared) ||
      cleared.length !== new Set(cleared).size || Math.min(7, cleared.length) !== cut ||
      !cleared.every((id) => Number.isInteger(id) && id >= 4000751 && id <= 4000758)) return null;
  return cut;
}
