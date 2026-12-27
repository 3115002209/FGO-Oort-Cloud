// Skills that ask a question before they act (库库尔坎's crit stars, 太空伊什塔尔's
// NP colour, 卫宫's NP type ...): which dialog the game shows, and its options
// left to right.  The dialog's shape picks the taps (layouts/CH.json
// battle.option.<dialog>.<n>), taken from BBchannel·Witch, which played these
// skills; its UIimage pictures of the dialogs are shown in the editor.
//   image:  one picture of the whole dialog, its options side by side
//   images: one picture per option (NP-type cards)
const KUKULKAN = { dialog: 'buttons2', image: 'Kukulkan', options: ['opt.noStars', 'opt.stars'] };
const COLOURS3 = ['opt.quick', 'opt.arts', 'opt.buster'];
const HAKUNO = { 3: { dialog: 'buttons3', image: 'Hakuno', options: ['opt.n1', 'opt.n2', 'opt.n3'] } };
const PRELATI = { 1: { dialog: 'buttons2', image: 'Prelati', options: ['opt.keep', 'opt.replace'] } };

const CHOICES = {
  库库尔坎: { 1: KUKULKAN, 2: KUKULKAN, 3: KUKULKAN },
  'UDK-巴格斯特': { 3: { dialog: 'buttons2', image: 'Barghest', options: ['opt.aoe', 'opt.single'] } },
  静希草十郎: { 3: { dialog: 'buttons3', image: 'Soujyuro', options: COLOURS3 } },
  BB迪拜: { 3: { dialog: 'cards2', image: 'BBDubai', options: ['opt.n1', 'opt.n2'] } },
  '岸波白野(女性)': HAKUNO,
  '岸波白野(男性)': HAKUNO,
  '梵高〔矿工〕': { 1: { dialog: 'buttons3', options: COLOURS3 } },
  太空伊什塔尔: { 2: { dialog: 'cards3', images: ['ishtar_1', 'ishtar_2', 'ishtar_3'], options: COLOURS3 } },
  // 回路接続: the NP as Arts (ActSet 1) or Buster (ActSet 2)
  卫宫: { 3: { dialog: 'cards2', images: ['emiya_1', 'emiya_2'], options: ['opt.arts', 'opt.buster'] } },
  '但丁·阿利吉耶里': { 2: { dialog: 'buttons2', image: 'Dante', options: ['opt.n1', 'opt.n2'] } },
  玉兔: { 2: { dialog: 'buttons2', image: 'Gyokuto', options: ['opt.aoe', 'opt.single'] } },
  '夏洛特·科黛': { 3: { dialog: 'buttons3', image: 'Charlotte', options: ['opt.n1', 'opt.n2', 'opt.n3'] } },
  芙萝拉: { 3: { dialog: 'buttons2', image: 'Flora', options: ['opt.n1', 'opt.n2'] } },
  '弗朗索瓦·普勒拉蒂': PRELATI,
  '弗兰切斯卡·普勒拉蒂': PRELATI,
  '莉莉丝(Rider)': { 3: { dialog: 'buttons2', image: 'Lilith', options: ['opt.noDeath', 'opt.death'] } },
  马嘶: { 1: { dialog: 'buttons2', image: 'Masi', options: ['opt.invincible', 'opt.guts'] } },
};

/** The choice skill `skill` (1-3) of `name` asks, or null. */
export function choiceOf(name, skill) {
  return (name && CHOICES[name]?.[skill]) ?? null;
}

const COLOUR_OPTIONS = { 'opt.quick': 'quick', 'opt.arts': 'arts', 'opt.buster': 'buster' };

/** An NP type picked in a skill's option (太空伊什塔尔's), as a card colour (the sim's colourOf). */
export function colourOfPick(name, skill, pick) {
  const choice = choiceOf(name, skill);
  return pick && choice ? COLOUR_OPTIONS[choice.options[pick - 1]] ?? null : null;
}

// Skills that transform their servant: the battle allows their long animation.
const TRANSFORMS = { 妖精骑士兰斯洛特: [3], 托勒密: [3] };

export function transformOf(name, skill) {
  return Boolean(name && TRANSFORMS[name]?.includes(skill));
}

// A skill that deals the command cards again (岸波白野's 洗牌 ...): its icon says so.
export const SHUFFLE_ICONS = ['洗牌'];
