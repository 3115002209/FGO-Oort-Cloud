// The shared CE library (witchalice_app/ce_library.py): one list of CEs by Atlas id,
// that the CE pickers of 出击 / 编队 and the 羁绊 page take their names, pictures and
// hovers from, so a CE reads the same wherever it is shown.  Loaded once per server.
import { signal } from '../vendor/signals-core.js';
import { call } from './api.js';

const libs = signal({});            // server -> the indexed library, once loaded
const asked = new Set();

/** {server, ces, byId: Map, byName: Map (each of its names), traitNames} from `ces.library`'s answer. */
export function indexLibrary(data) {
  const ces = (data?.ces ?? []).map((e) => ({ names: [], note: '', strip: false, ...e }));
  const byId = new Map();
  const byName = new Map();
  for (const e of ces) {
    if (e.id !== null && e.id !== undefined) byId.set(e.id, e);
    for (const n of [e.name, ...e.names]) if (!byName.has(n)) byName.set(n, e);
  }
  for (const e of ces) byName.set(e.name, e);          // a CE's own name before another's other name
  return { server: data?.server ?? null, ces, byId, byName, traitNames: data?.traitNames ?? {} };
}

/** The server's library, or null until loaded (it is asked for the first time). */
export function ceLibrary(server) {
  if (!server) return null;
  if (!asked.has(server)) {
    asked.add(server);
    call('ces.library', { server })
      .then((data) => { libs.value = { ...libs.value, [server]: indexLibrary(data) }; })
      .catch(() => { asked.delete(server); });
  }
  return libs.value[server] ?? null;
}

// A CE's effect when the library has no note of it (a CE only in Atlas's list, or one bond data doesn't
// describe): its skills' own text, asked of the program (ces.notes) for the CEs a picker shows.
const notes = signal({});           // server -> {CE id: its effect, '' when it has none, null while asked}

// the ids asked for while a page renders, sent together once it has (100 to a request)
const queued = new Map();           // server -> Set of ids
function flush() {
  for (const [server, ids] of queued) {
    const all = [...ids];
    for (let k = 0; k < all.length; k += 100) {
      const ask = all.slice(k, k + 100);
      call('ces.notes', { server, ids: ask })
        .then((got) => {
          const now = notes.value[server] ?? {};
          notes.value = { ...notes.value, [server]: { ...now, ...Object.fromEntries(ask.map((id) => [id, got?.[String(id)] ?? ''])) } };
        })
        .catch((error) => { console.error('CE notes', error); });
    }
  }
  queued.clear();
}

/** The effects known for `server` ({id: text}); those of `ids` not yet known are asked for, all that a render asks
 * in one go. */
export function ceNotes(server, ids = []) {
  const known = notes.value[server] ?? {};
  const ask = [...new Set(ids.filter((id) => Number.isInteger(id) && !(id in known)))];
  if (ask.length) {
    notes.value = { ...notes.value, [server]: { ...known, ...Object.fromEntries(ask.map((id) => [id, null])) } };
    if (!queued.size) queueMicrotask(flush);
    const set = queued.get(server) ?? new Set();
    ask.forEach((id) => set.add(id));
    queued.set(server, set);
  }
  return known;
}

/** A CE's effect, one source for every picker: the library's note, else its bond effect, else its skills' text (ceNotes). */
export function ceEffect(entry, known = {}, id = entry?.id) {
  return entry?.note || entry?.bond?.text || (Number.isInteger(id) ? known[id] || '' : '');
}

/** Read the library again (a CE was added, the bond data or the CE library changed). */
export function reloadCeLibrary(server = null) {
  if (server) asked.delete(server);
  else asked.clear();
  for (const s of server ? [server] : Object.keys(libs.value)) ceLibrary(s);
}

/**
 * The CE kinds both CE pickers sort by (出击 / 编队 and 羁绊), in this order, each CE in one:
 * 全队加成 (the bond data's party-wide and flat ones), 特性限定, "bond" for a CE the library
 * calls a bond CE that the bond data hasn't yet (在线获取礼装 before 更新数据; its chip shows
 * only then), 掉落加成, 活动加成 (an event's points, drops or damage: the library's eventBonus;
 * it wins over an event-limited bond bonus), 活动羁绊限定 (an event-limited bond bonus only),
 * 普通礼装.  The chip before them all is 常用礼装 (FAVORITES: the viewer's own list, a CE there
 * stays in its kind too).  Labels: ce.kind.<kind>.
 */
export const CE_KINDS = ['party', 'trait', 'bond', 'drop', 'eventBonus', 'event', 'normal'];
export const FAVORITES = 'fav';
// 最近使用: the CEs picked last in any CE picker, newest first (their 常用 keys: favoriteKey; settings recentCes)
export const RECENT = 'recent';

/** A 最近使用 list with `key` put first (null: as it was), each once, at most `max`. */
export function withRecent(list, key, max = 12) {
  const now = Array.isArray(list) ? list : [];
  if (key === null || key === undefined || key === '') return now.slice(0, max);
  return [key, ...now.filter((k) => k !== key)].slice(0, max);
}

/** A CE's key in the pickers' own list (settings myCes): its Atlas id, else (a CE of the CE library with none) its name. */
export function listKey(entry, name = null) {
  return Number.isInteger(entry?.id) ? entry.id : (entry?.name ?? name ?? null);
}

/**
 * Whether a CE is in a picker's own list: one the page lists of itself (`own`: the CE library's strips and the
 * bond CEs, 组队's suggestions), or one the viewer added (myCes.added), and not one taken out (myCes.hidden).
 */
export function inMyList(myCes, key, own) {
  if (key === null || key === undefined) return own;
  if ((myCes?.hidden ?? []).includes(key)) return false;
  return own || (myCes?.added ?? []).includes(key);
}

/** myCes with `key` added (and no longer taken out), or taken out (`add` false: no longer added either). */
export function withMyCe(myCes, key, add) {
  const added = (myCes?.added ?? []).filter((k) => k !== key);
  const hidden = (myCes?.hidden ?? []).filter((k) => k !== key);
  return add ? { added: [...added, key], hidden } : { added, hidden: [...hidden, key] };
}

/** The `n` newest CEs of the library's list (by 图鉴编号), newest first. */
export function newestCes(lib, n = 24) {
  return (lib?.ces ?? []).filter((e) => Number.isInteger(e.no) && Number.isInteger(e.id)).sort((a, b) => b.no - a.no).slice(0, n);
}

/** A CE's kind (CE_KINDS) from its library entry, else from a bond-data kind and a library
 * category (bond / drop / normal). */
export function ceKind(entry, category = null, bondKind = null) {
  const b = entry?.bond?.kind ?? bondKind;
  if (b === 'party' || b === 'flat') return 'party';
  if (b === 'trait') return 'trait';
  if (b === 'event') return entry?.eventBonus ? 'eventBonus' : 'event';
  const cat = entry?.category ?? category;
  if (cat === 'bond' || cat === 'drop') return cat;
  return entry?.eventBonus ? 'eventBonus' : 'normal';
}

/** A CE's key in the 常用礼装 list (settings favoriteCes): its Atlas id, or a 自定义礼装's key; null: none. */
export function favoriteKey(entry, custom = null) {
  if (custom) return custom;
  return Number.isInteger(entry?.id) ? entry.id : null;
}

/** A CE of the library by Atlas id or by any of its names, or null. */
export function ceEntry(lib, key) {
  if (!lib || key === null || key === undefined || key === '') return null;
  return (typeof key === 'number' ? lib.byId.get(key) : lib.byName.get(key) ?? lib.byId.get(Number(key))) ?? null;
}

/** Text as a search compares it: full-width letters and digits as half-width (ＮＦＦ = NFF), lower case. */
export function searchKey(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().trim();
}

/** Whether `query` is in any of a CE's names (`entry`), else in `name` (a CE the library hasn't), or, a number,
 * is its 图鉴编号 (`no`) or Atlas id, as 在线搜索 finds it; every CE matches an empty query. */
export function ceMatches(entry, query, name = null) {
  const q = searchKey(query);
  if (!q) return true;
  if (/^\d+$/.test(q) && entry && (String(entry.no ?? '') === q || String(entry.id ?? '') === q)) return true;
  return [...(entry ? [entry.name, ...(entry.names ?? [])] : []), name].some((n) => n && searchKey(n).includes(q));
}

/** A CE's square face (ce_library.face_file), or null without an Atlas id. */
export function ceFaceUrl(server, entry) {
  return entry?.id ? `/ceface/${server}/${entry.id}.png` : null;
}

/** A trait's name: the page's own translation (`t`, key bond.trait.<id>), else null.  Atlas's own names
 * (alignmentChaotic, standardClassServant, unknown...) are its code's, never shown to the user. */
export function traitName(t, lib, id) {
  const key = 'bond.trait.' + id;
  const own = t(key);
  return own !== key ? own : null;
}

/** "Only for 〔A〕 + 〔B〕 or 〔C〕": every trait of a group, any group; '' for none, and '' while one of
 * them has no name of ours (the CE's own effect text, shown above it, says it in words: 迦勒底之人's
 * 〔混沌且七骑士〕). */
export function onlyText(t, lib, groups) {
  if (!groups?.length) return '';
  const named = groups.map((g) => g.map((id) => traitName(t, lib, id)));
  if (named.some((g) => g.some((x) => x == null))) return '';
  return t('bond.onlyFor', { who: named.map((g) => g.map((x) => `〔${x}〕`).join(' + ')).join(t('bond.traitOr')) });
}

/** A CE's effect lines: its note (the CE's own text, else its bond effect), and the
 * traits a bond CE is limited to. */
export function ceNote(t, lib, entry) {
  if (!entry) return '';
  const only = onlyText(t, lib, entry.bond?.only);
  return [entry.note || entry.bond?.text || '', only].filter(Boolean).join('\n');
}

/** The hover every page shows for a CE: its name, then its effect lines.  A CE the library has no note of
 * and that raises no bond (a servant's own bond CE: 一夏之城) shows its skills' own text (ceNotes, asked for
 * the first time it is shown; the library's server says whose). */
export function ceTip(t, lib, entry, name = null) {
  if (!entry) return name ?? '';
  let note = ceNote(t, lib, entry);
  if (!note && lib?.server && Number.isInteger(entry.id)) note = ceNotes(lib.server, [entry.id])[entry.id] || '';
  return note ? `${entry.name}\n${note}` : entry.name;
}
