// 战斗模拟: a team's plan worked through a quest, as Chaldea's simulator does,
// for the battle page.  The game data comes from the app (sim.team,
// witchalice_app/sim.py: Atlas Academy's, trimmed); this is plain arithmetic
// and has no side effects, so the page runs it again on every edit.
//
// What it follows: the plan's steps in order (skills with their levels,
// options and targets, the mystic code, Order Change, enemy targets, command
// spells), then the chain in order (NPs and known command cards): NP overcharge (gauge level, one more for
// each NP before it in the chain, 充能阶段提升), damage to each enemy hit, and
// the NP gauge each hit gives back (overkill included).  Buffs keep their
// turns and uses; cooldowns count down; passives, append skills and CEs act
// when a servant takes the field.  A Wave ends when its enemies are gone; one
// the planned turns don't clear says what is left and the next Wave goes on from there.
//
// The game's random factor runs from 0.9 to 1.1, so the battle is worked
// three times: at 0.9 (the lowest), 1.0 and 1.099 (the highest); a kill or a
// cleared Wave is sure when the lowest roll makes it, possible when only the
// highest does.  Command cards count when owner and colour are known (optional :crit); Brave Extra
// follows a same-servant 3-card chain. Bare auto cards are skipped and not invented.
//
// Formulas (Atlas Academy's docs, Chaldea):
//   NP damage = ATK × NP% × card value × (1 + card up) × class ATK rate
//     × class affinity × attribute affinity × random × 0.23
//     × (1 + ATK up − DEF up) × (1 + power up + NP damage up)
//     × (1 + special NP bonus − 1) + damage plus
//   Command card = ATK x (first-card bonus + card value x position x (1+card up)) x class/affinity/attr
//     x random x 0.23 x (1+ATK-DEF) x critMod(1|2) x extraMod x (1+power+critPower) + plus
//     + ATK x 0.2 on each Buster card of a Buster chain (flat: no random, no buffs).
//     First-card bonus: +0.5 when the first card is Buster, or the chain is Mighty; not on NPs.
//     Crit: CRIT_MOD=2 when chain entry ends in :crit; critPower (Chaldea criticalDamage −
//     criticalDamageDef) is added into the power term only then. Brave Extra after same-servant
//     3-card chain (NP counts): card extra, EXTRA_MOD 2 (or 3.5 colour-brave), the first-card bonus too; no Extra crit.
//     Card-attack buffs with a skill id in Value cast that skill from svt.funcSkills (or the CE's
//     funcSkills, the quest's for its own) before or after a card whose traits meet their ckSelfIndv. delayFunction
//     (logicTurn = Turn×2) casts when it comes due, at the end of the player's turn.
//     selfturnstartFunction casts at the start of the servant's turn, before its skills;
//     treasureDeviceAfterFunction once its NP is done. changeCommandCardType rewrites the servant's
//     command deck (svt.cards) to Value 1/2/3 = Arts/Buster/Quick for the buff's turns.
//     ParamAdd / ParamMax (アンリマユ Quick, 魔王信長 ATK): Chaldea selfTurnPass adds ParamAdd once
//     at the end of the turn, after the chain, capped at ParamMax. Cards in that turn still share
//     the pre-add value; the next turn's cards see the growth.
//     ProgressSelfTurn on the function's svals, or a buff-script ProgressSelfTurn whose absolute
//     value is greater than 1, is permille added after each of this servant's cards and NPs, so a
//     later card in the same turn is higher. Script values 0 and 1 are the shared template flag
//     (Buster Up / ATK Up / NP damage = 1, Evade / DEF Down = 0). 太空伊什塔尔's Buster card buff
//     is that flag and stays flat, the same as her Quick and Arts.
//   NP gain per hit = NP rate × (firstCardNp + card NP value × (1 + card NP up))
//     × enemy NP rate × (1 + NP gain up) × (2 on a critical), floored to 0.01%, then × 1.5 on an
//     overkill hit (the enemy's HP below 0 after it) and floored again.  multiattack repeats each hit.
//   Special NPs follow Chaldea's damage.dart: a trait bonus only when it matches; stacking NPs
//   count every buff (so stacks add up); damageNpStateIndividualFix looks at the enemy's buffs only;
//   anti-defence NPs ignore DEF up but not DEF down.  HP-ratio NPs use the attacker's current
//   HP / max HP (unset HP is a full bar).  Battle-point NPs use that servant's point phase.
//   Heals, HP loss and max HP use the recorded bar (unset stays full). lossHp / lossHpPer /
//   damageValue can kill; the Safe forms leave 1 HP. Chaldea's damageValue / damageValueSafe
//   lethal flags are the wrong way around, and this does not copy that.
//   Ally invincible, evade, guts and prevent-death change the result. An enemy's invincible
//   (and special invincible) and guts do too, including shift guts on a break bar. Evade stays
//   an ally check. Fixed damage taken (add/sub special, overwrite) is.
//   A counter NP (damageNpCounter) deals accumulated damage × its value, and reflectionFunction
//   fires it at the end of the player's turn.
//     Command cards use NiceCard adjustTdGauge by position (Arts 3/4.5/6, Quick 1/1.5/2,
//     Buster 0, Extra 1). firstCardNp is +1 when the first card is Arts, or the three
//     cards are one of each colour (Mighty). Noble Phantasms ignore the first-card bonus.
//   Stars per hit (expected) = starGen/1000 + firstCardStar + card star value × (1 + card up)
//     + 0.2 on a crit + 0.3 on an overkill hit. Card star values are NiceCard adjustCritical
//     (Quick 0.8/1.3/1.8, Buster 0.1/0.15/0.2, Arts 0, Extra 1). firstCardStar is +0.2 when
//     the first card is Quick, or the chain is Mighty. NPs do not take that bonus.
//   Arts chain (three Arts that actually play): +20% NP once per servant in the chain,
//   before the cards. An NP spends that gauge; overcharge sees it.
//   Command cards are a shuffled deck of the front line (5 each). A turn deals 5; the
//   next turn deals the next 5; an empty deck is shuffled again. The dealt five are
//   reported on the turn. The card places the plan leaves free (and an uncharged NP's) take
//   the dealt cards a run would play (fillFromHand, core/chainscore.js); handOdds runs
//   the plan over many shuffles. Input `hand: false` plays only the cards the plan names.
//   fixCommandcard (水着BB 無貌の月): the buff keeps that same five for its turns.
//   cardReset (岸波白野's 洗牌, U-奥尔加玛丽's redraw) shuffles the whole deck again
//   and clears the lock, as a command shuffle does. Order Change clears the lock but
//   deals nothing: the hand and the deck are field places (Chaldea's fieldIndex × 5 +
//   card), so the one coming in takes over the cards of the place it fills, and a hand
//   that has none of them stays (谜之代行者C.I.E.L's skill 3: her five, after an Order
//   Change too). donotSelectCommandcard (U-奥尔加玛丽 skill 1,
//   on every ally but herself) leaves that servant out of the next deal; it does
//   nothing when they are the only one left, and one deal spends the buff's count.
//   A skill's npHigher (script.NP_HIGHER, percent) refuses the skill below that gauge.
//   U-奥尔加玛丽's third skill is 100 and its lossNp then empties the gauge.
//   forms[limit] replaces attribute and traits (灵基1–2 星/恶, 灵基3 人/善).
//   overwriteSvtCardType Value 104 makes that servant's Extra an AoE card: each
//   enemy takes half when two or more are alive, and the full amount when only
//   one is. Another servant's Extra stays single-target, including after Order
//   Change (the Extra follows the servant who played the chain, not the roster
//   slot number).
//   Consecutive command cards from one servant, Extra included, keep the same
//   enemy after it dies (overkill). A different servant's card, or an NP,
//   aims at a living enemy again.
//
// The code is in ui/core/sim/, one file for each part of the battle, in the game's turn order (sim/battle.js says
// how the Battle class is put together); this file gives the app its public names.

export { DEFAULT_ROLL, defaultsFor, mulberry32, mcLevelOf, rollOf, ROLLS, signedOk } from './sim/rules.js';
export { boardSkill, bonusOn, extrasOf, NP_PITY, npCapOf } from './sim/units.js';
export { functionNotes, modelled } from './sim/coverage.js';
export { DEFAULT_LIMIT, STAGE_OF, ascensionChoices, commandRow, faceIndex, formChoices, formPicture, pictureLimit, screenOf, startForm, withLimit, withUnit } from './sim/forms.js';
export { critOddsOf, fieldStart, formAt, handClears, handOdds, killChance, npColours, runAt, simulate, turnResult, waveStartFoes, withRule } from './sim/run.js';
export { applyShareSteps, regroupWaves } from './sim/shares.js';
