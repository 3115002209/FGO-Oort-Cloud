// Pictures and servant data from BBchannel·Witch's folder
// (witchalice_app/resources.py): looked up by name, so team files only hold
// names.  Everything here falls back to nothing: without the folder the
// pages show names and initials.
import { signal } from '../vendor/signals-core.js';
import CONSTANTS from './constants.json' with { type: 'json' };
import { call } from './api.js';
import { lockedLimit } from './team.js';

const tables = signal({});          // server -> table, once loaded
const asked = new Set();

/** The server's table: {servants: {name: [sn, cls, star, skills, arts, faces, np]}, aliases, masters}, or null until loaded. */
export function table(server, ok = true) {
  if (!server || !ok) return null;
  const found = tables.value[server];
  if (!found && !asked.has(server)) {
    asked.add(server);
    call('resources.table', { server })
      .then((t) => { tables.value = { ...tables.value, [server]: t }; })
      .catch(() => { asked.delete(server); });
  }
  return found ?? null;
}

// Atlas Academy's CE names per server, for support CEs with no picture saved
// (the program makes one from Atlas's image).  Loaded once, on first ask.
const atlasLists = signal({});
const atlasAsked = new Set();

/** The CE names Atlas lists for `server`, or [] until loaded (or when it can't be reached). */
export function atlasCes(server) {
  if (!server) return [];
  if (!atlasAsked.has(server)) {
    atlasAsked.add(server);
    call('support.atlasCes', { server })
      .then((res) => { atlasLists.value = { ...atlasLists.value, [server]: res.names ?? [] }; })
      .catch(() => { atlasAsked.delete(server); });
  }
  return atlasLists.value[server] ?? [];
}

/** Read Atlas's CE list for `server` again (在线获取礼装 added some). */
export function reloadAtlasCes(server) {
  atlasAsked.delete(server);
  atlasCes(server);
}

/** Forget loaded tables (the folder changed). */
export function reloadTables() {
  asked.clear();
  tables.value = {};
}

export function resUrl(kind, file) {
  return `/res/${kind}/${encodeURIComponent(file)}`;
}

// The old data's rows that are one servant's form (table `forms`: 玛修·基列莱特(奥特瑙斯), (Paladin)) are
// left out of the pickers, so their portraits and faces are that servant's too: numbered after its
// own, form by form in battle-limit order.  name -> [{sn, name, arts, faces}]
const formPictures = new WeakMap();
function formsOf(tableData, key) {
  let found = formPictures.get(tableData);
  if (!found) {
    found = new Map();
    const rows = Object.entries(tableData.forms ?? {}).sort((a, b) => a[1][1] - b[1][1]);
    for (const [form, [owner]] of rows) {
      const row = tableData.servants[form];
      if (!row || form === owner) continue;
      found.set(owner, [...(found.get(owner) ?? []), { sn: row[0], name: form, arts: row[4] || 1, faces: row[5] || 1 }]);
    }
    formPictures.set(tableData, found);
  }
  return found.get(key) ?? [];
}

function info(tableData, key) {
  const row = tableData.servants[key];
  if (!row) return null;
  const [sn, cls, star, skills, ownArts, faces, np, aliases = []] = row;
  const forms = formsOf(tableData, key);
  const arts = ownArts + forms.reduce((n, f) => n + f.arts, 0);
  return { name: key, sn, cls, star, skills, arts, faces, np, aliases, ownArts, forms, formArts: tableData.formArts?.[key] ?? null };
}

/** The portrait number (team `art`) for battle limit `limit` of `servant`: the table's formArts where
 *  its pictures are split over form rows (玛修), else `face`, Atlas's number (灵基1-4, then costumes);
 *  not given: the ascension's (a costume's isn't known without the servant's game data: null). */
export function formArt(servant, limit, face = CONSTANTS.stageOf[limit] ?? null) {
  const hit = Number.isInteger(limit) ? servant?.formArts?.[String(limit)] : null;
  if (!hit) return face;
  const [sn, n] = hit;
  if (sn === servant.sn) return n;
  let before = servant.ownArts ?? servant.arts;
  for (const f of servant.forms ?? []) {
    if (f.sn === sn) return before + n;
    before += f.arts;
  }
  return face;
}

/** The portrait number place `i` (0-5) of `team` shows where no battle is simulated (出击, the team lists): the one
 *  picked for it (`art`), else the one of the ascension the team sets it to start in (组队's teams, 导入 Chaldea's: as
 *  战斗 shows it, whose skills and NP the plan was judged with), else the first.  `team`: a file's own JSON, 出击's
 *  view of one (`units`) or the program's list entry (`limits`); `choices` the servant's ascensionChoices, for a costume's. */
export function placeArt(team, i, servant, choices = null) {
  const units = team?.sim?.units ?? team?.units;
  const limit = lockedLimit(servant?.name, team?.quest) ?? (units ? units[i]?.limit : team?.limits?.[i]);
  return team?.art?.[i] ?? (servant && Number.isInteger(limit) ? formArt(servant, limit, choices?.find((o) => o.limit === limit)?.face) : null) ?? 1;
}

/** Portrait `n` of `servant` as [sn, name, n within it, its face's file number]: its own, or a form's after them. */
function pictureOf(servant, n) {
  let k = Math.min(Math.max(1, n || 1), servant.arts ?? Infinity);
  const own = servant.ownArts ?? servant.arts;
  const picture = (x, i, arts) => [x.sn, x.name, i, faceFile(x, i, arts)];
  if (k <= own) return picture(servant, k, own);
  k -= own;
  for (const f of servant.forms ?? []) {
    if (k <= f.arts) return picture(f, k, f.arts);
    k -= f.arts;
  }
  return picture(servant, own, own);
}

// The face files that aren't numbered as the portraits: the file of portrait 1, 2, 3 ...  Faces alike are kept once
// (witchalice_app/servant_update.py), so a servant with four ascensions and fewer than four faces has one for 灵基1-3,
// one for 灵基4, then its costumes' (BB: her 灵基3 is face 1; face 2 is 灵基4's).  By SN the few kept another way.
// (Every servant's files compared with Atlas's faces by ascension and costume, 2026-12-22.)
const SHARED_FACES = [1, 1, 1, 2, 3];
const FACE_FILES = {
  700700: [1, 1, 2, 3], 400600: [1, 1, 2, 3], 203000: [1, 2, 2, 3],          // 弗拉德三世, 乔尔乔斯, 喀戎
  900700: SHARED_FACES, 403800: [1, 2, 4, 5, 2], 100100: [1, 2, 3, 4, 2],     // 魁札尔·科亚特尔〔桑巴／圣诞〕, 奥德修斯, 阿尔托莉雅
};
function faceFile({ sn, faces }, k, arts) {
  const files = FACE_FILES[sn] ?? (arts >= 4 && faces < 4 ? SHARED_FACES : null);
  return Math.min(files?.[k - 1] ?? k, faces);
}

// lower-cased name / other name -> the servants it names, per table
const indexes = new WeakMap();
function index(tableData) {
  let found = indexes.get(tableData);
  if (!found) {
    found = new Map();
    for (const [name, row] of Object.entries(tableData.servants)) {
      for (const n of [name, ...(row[7] ?? [])]) {
        const key = String(n).toLowerCase();
        found.set(key, [...(found.get(key) ?? []), name]);
      }
    }
    for (const [alias, name] of Object.entries(tableData.aliases ?? {})) {
      const key = alias.toLowerCase();
      if (!found.has(key)) found.set(key, [name]);
    }
    indexes.set(tableData, found);
  }
  return found;
}

/** A servant by name or one of its other names (any letter case), or null when
 * nothing or more than one servant goes by it: {name, sn, cls, star, skills, arts, faces, np, aliases}. */
export function servantOf(tableData, name) {
  if (!tableData || !name) return null;
  if (tableData.servants[name]) return info(tableData, name);
  const names = index(tableData).get(String(name).trim().toLowerCase()) ?? [];
  return names.length === 1 ? info(tableData, names[0]) : null;
}

/** Servants whose name or other names start with `query` (first) or contain it,
 * any letter case, as in the old program: [{...servant, matched: the other name that matched or null}]. */
export function matchServants(tableData, query, limit = Infinity) {
  if (!tableData) return [];
  const q = String(query ?? '').trim().toLowerCase();
  const all = Object.keys(tableData.servants).map((name) => info(tableData, name));
  if (!q) return all.slice(0, limit).map((x) => ({ ...x, matched: null }));
  const prefix = [];
  const contains = [];
  for (const x of all) {
    const names = [x.name, ...x.aliases];
    const starts = names.find((n) => n.toLowerCase().startsWith(q));
    const has = starts ?? names.find((n) => n.toLowerCase().includes(q));
    if (has !== undefined) (starts !== undefined ? prefix : contains).push({ ...x, matched: has === x.name ? null : has });
  }
  return prefix.concat(contains).slice(0, limit);
}

export function artUrl(servant, n = 1) {
  const [sn, , k] = pictureOf(servant, n);
  return resUrl('art', `${sn}_${k}.png`);
}

export function faceUrl(servant, n = 1) {
  const [, name, , file] = pictureOf(servant, n);
  return resUrl('face', `${name}_${file}.png`);
}

/** A servant's command-card art (the picture its cards show in battle). */
export function cardArtUrl(tableData, servant, n = 1) {
  const count = tableData?.cardArts?.[servant.name] ?? 1;
  return resUrl('card', `${servant.sn}_${Math.min(Math.max(1, n || 1), count)}.png`);
}

/** Command-card file for one form, without clamping to cardArts.
 *  灵基3 may be card 3 while the count field still says 1, and a costume is card 13. */
export function commandArtUrl(servant, n) {
  const i = Number.isInteger(n) && n > 0 ? n : 1;
  return resUrl('card', `${servant.sn}_${i}.png`);
}

export function skillUrl(icon) {
  return icon ? resUrl('skill', `${icon}.png`) : null;
}

/** A servant's diamond class mark in its rarity's frame (black 0★, bronze 1-2★,
 *  silver 3★, gold 4-5★), from assets/atlas/classicons (tools/atlas.py). */
export function classIconUrl(servant) {
  if (!servant?.cls) return null;
  const name = { Alterego: 'alterEgo', MoonCancer: 'moonCancer' }[servant.cls] ?? servant.cls[0].toLowerCase() + servant.cls.slice(1);
  const star = servant.star ?? 0;
  const frame = star >= 4 ? 3 : star === 3 ? 2 : star >= 1 ? 1 : 0;
  return resUrl('classframe', `${frame}_${name}.png`);
}

/** A Grand servant's class mark (冠位, e.g. classicons/3_grandSaber.png) in its rarity's frame,
 *  or null for a class without one.  The table's Beasts that can be Grand have their own
 *  (Atlas's grandUnBeast…: U－奥尔加玛丽, 德拉科, 埃列什基伽勒(Beast)), found by their SN. */
export function grandClassIconUrl(servant) {
  if (!servant?.cls) return null;
  const cls = servant.cls[0].toUpperCase() + servant.cls.slice(1);
  const mark = cls === 'Beast' ? GRAND_BEASTS[String(servant.sn)] : GRAND_CLASSES.has(cls) ? cls : null;
  if (!mark) return null;
  const star = servant.star ?? 0;
  const frame = star >= 4 ? 3 : star === 3 ? 2 : star >= 1 ? 1 : 3;
  return resUrl('classframe', `${frame}_grand${mark}.png`);
}
const GRAND_BEASTS = { 4000100: 'UnBeastUOlgaMarie', 3300100: 'UnBeastDraco', 3300200: 'UnBeastEresh' };
const GRAND_CLASSES = new Set(['Saber', 'Archer', 'Lancer', 'Rider', 'Caster', 'Assassin', 'Berserker', 'Shielder', 'Ruler',
  'Avenger', 'Alterego', 'MoonCancer', 'Foreigner', 'Pretender']);

const KINDS = { 0: 'none', 1: 'ally', 2: 'swap', 3: 'ally' };

/** What a servant's skill (1-3) asks for when used: 'none', 'ally', 'swap', or null when the data doesn't say. */
export function skillKind(tableData, name, skill) {
  const key = servantOf(tableData, name)?.name;
  return KINDS[tableData?.skillTypes?.[key]?.[skill - 1]] ?? null;
}

/** The same for a mystic code's skill. */
export function masterKind(tableData, equip, skill) {
  return KINDS[tableData?.masterTypes?.[equip]?.[skill - 1]] ?? null;
}

export function masterSkills(tableData, equip) {
  return (tableData?.masters ?? {})[equip] ?? null;
}

export function masterFaceUrl(equip, look = 0) {
  return resUrl('master', `${equip}_${look ? 1 : 0}.png`);
}

export function uiUrl(name) {
  return resUrl('ui', `${name}.png`);
}

// The 令咒 crest (UIimage/CommandSpell.png, the old program's) is drawn on a black square, which
// showed as a black tile on the light theme.  Once loaded it is redrawn with the black let
// through (a pixel's alpha from its brightest channel, so the crest's soft edge stays soft);
// until then, or where a canvas can't, the picture as it is.
const SPELL_DARK = 28;           // brightest channel at or under this: background, transparent
const SPELL_RAMP = 60;           // ... over this many levels above it the crest fades in
const spellKeyed = signal(null);
let spellAsked = false;

function keySpell() {
  if (spellAsked || typeof document === 'undefined' || typeof Image === 'undefined') return;
  spellAsked = true;
  const img = new Image();
  img.onload = () => {
    try {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, c.width, c.height);
      const px = data.data;
      for (let i = 0; i < px.length; i += 4) {
        const top = Math.max(px[i], px[i + 1], px[i + 2]);
        px[i + 3] = Math.round(px[i + 3] * Math.min(1, Math.max(0, (top - SPELL_DARK) / SPELL_RAMP)));
      }
      g.putImageData(data, 0, 0);
      spellKeyed.value = c.toDataURL('image/png');
    } catch { /* kept as it is */ }
  };
  img.src = uiUrl('CommandSpell');
}

/** The 令咒 crest without its black square (see above), or the picture itself until it is ready. */
export function spellUrl() {
  keySpell();
  return spellKeyed.value ?? uiUrl('CommandSpell');
}

/** The icon of a plan step: a servant's skill, a mystic code's skill, 换人, or a command spell; none for an enemy target. */
export function stepIcon(step, names, tableData, master) {
  if (!tableData || 'enemy' in step) return null;
  if ('spell' in step) return spellUrl();
  if ('skill' in step) {
    const servant = servantOf(tableData, names[step.skill[0] - 1]);
    return servant ? skillUrl(servant.skills[step.skill[1] - 1]) : null;
  }
  const skills = masterSkills(tableData, master?.equip);
  if (skills) return skillUrl(skills[step.master - 1]);
  return 'swap' in step ? skillUrl('换人') : null;
}
