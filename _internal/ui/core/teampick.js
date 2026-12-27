// What the team picker lists (components/teampicker.js): the teams chosen last, then every
// team grouped by its quest's event or chapter (the war), groups with a team sortied with most lately
// first (settings.sortied), then those never sortied with, the teams edited most lately first; teams with
// no quest, then files that don't read, last.  A search keeps
// the teams it finds in a name, file, servant, quest or war (and drops 最近).

export const RECENT_SHOWN = 5;
export const NO_QUEST = 'none';
export const SAME_QUEST = 'same';
export const UNREADABLE = 'error';

const fold = (s) => String(s ?? '').toLowerCase().normalize('NFKC');

/** The words a team is found by. */
function words(x) {
  const q = x.quest ?? {};
  return fold([x.name, x.file, ...(x.servants ?? []), x.support?.servant, q.name, q.warName, q.spot, q.route]
    .filter(Boolean).join('\n'));
}

/** Whether a team has every word of `query` (split at spaces) somewhere in it. */
export function matches(x, query) {
  const want = fold(query).split(/\s+/).filter(Boolean);
  if (!want.length) return true;
  const have = words(x);
  return want.every((w) => have.includes(w));
}

/** The group a team goes in: [key, title] (title null: the page names it). */
export function groupOf(x) {
  if (x.error) return [UNREADABLE, null];
  const q = x.quest;
  if (!q) return [NO_QUEST, null];
  if (q.war != null) return [`war:${q.war}`, q.warName || q.name || `#${q.war}`];
  if (q.route) return [`route:${q.route}`, q.name || q.route];
  return [NO_QUEST, null];
}

/** Whether quest summaries `a` and `b` are the same quest: Atlas's id, else the same recorded route. */
function sameQuest(a, b) {
  if (!a || !b) return false;
  if (a.id != null || b.id != null) return a.id != null && a.id === b.id;
  return Boolean(a.route) && a.route === b.route;
}

const byName = (a, b) => String(a.name || a.file).localeCompare(String(b.name || b.file), 'zh-Hans-CN', { numeric: true });

/**
 * {lead: [{key, title, teams}], recent: [team], groups: [{key, title, teams}], count}: `teams` the summary list
 * (store's teams), `recent` file names chosen last (most recent first), `query` the search.  With `near`, the quest
 * of the team shown (switching teams): `lead`, listed first, has the teams on that quest, then those with no
 * quest; the rest follow as before.  `sortied`: {file: when it last started a task} (settings.sortied; a renamed
 * team's old file counts for it).
 */
export function pickerLists(teams, recent = [], query = '', near = null, sortied = {}) {
  const list = (teams ?? []).filter((x) => matches(x, query));
  const searching = Boolean(fold(query).trim());
  const byFile = new Map(list.map((x) => [x.file, x]));
  const recentShown = searching ? [] : recent.map((f) => byFile.get(f)).filter((x) => x && !x.error).slice(0, RECENT_SHOWN);
  const groups = new Map();
  for (const x of list) {
    const [key, title] = groupOf(x);
    if (!groups.has(key)) groups.set(key, { key, title, teams: [], latest: 0, used: 0 });
    const g = groups.get(key);
    g.teams.push(x);
    g.latest = Math.max(g.latest, x.stamp ?? 0);
    for (const f of [x.file, ...(x.was ?? [])]) g.used = Math.max(g.used, Number(sortied?.[f]) || 0);
  }
  const lead = [];
  if (near && (near.id != null || near.route)) {
    const same = list.filter((x) => !x.error && sameQuest(x.quest, near));
    if (same.length) {
      for (const g of groups.values()) g.teams = g.teams.filter((x) => !same.includes(x));
      lead.push({ key: SAME_QUEST, title: null, teams: same.sort(byName) });
    }
    const none = groups.get(NO_QUEST);
    if (none?.teams.length) lead.push({ key: NO_QUEST, title: null, teams: none.teams.sort(byName) });
    groups.delete(NO_QUEST);
  }
  const rank = (g) => (g.key === UNREADABLE ? 2 : g.key === NO_QUEST ? 1 : 0);
  const ordered = [...groups.values()]
    .filter((g) => g.teams.length)
    .sort((a, b) => rank(a) - rank(b) || b.used - a.used || b.latest - a.latest
      || String(a.title).localeCompare(String(b.title), 'zh-Hans-CN'))
    .map(({ key, title, teams: members }) => ({ key, title, teams: members.sort(byName) }));
  return { lead, recent: recentShown, groups: ordered, count: list.length };
}
