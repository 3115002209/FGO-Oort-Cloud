// 下载关卡数据: the button that downloads Atlas Academy's quest data into assets/atlas/, with its
// progress.  The 战斗 page shows it beside the simulator; the quest picker and the error banner
// show it when what was asked for isn't downloaded yet (error.quest.notDownloaded).
import { useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { store, t } from '../core/app.js';

export const NOT_DOWNLOADED = 'error.quest.notDownloaded';

/** 下载关卡数据 (atlas.update): what  python tools/atlas.py --only quests sim teamcards  does, from the app,
 *  the teams' quests among it; its progress and end come as atlasUpdate events, and useSim
 *  reads the team's data again when it ends. */
export function AtlasUpdate({ server, primary = false, why = [] }) {
  const u = store.state.value?.atlasUpdate;
  const [refused, setRefused] = useState(null);
  const mine = u && u.server === server;
  const running = Boolean(u && !u.finished);
  const go = () => {
    setRefused(null);
    call('atlas.update', { server })
      .then((r) => { if (!r.started) setRefused(t('sim.atlas.busy')); })
      .catch((e) => setRefused(e.detail ?? t(e.key ?? 'sim.failed')));
  };
  const failKey = u && u.kept ? 'sim.atlas.failedKept' : 'sim.atlas.failed';
  const state = running
    ? (u.title && u.total ? t('sim.atlas.progress', { part: t('sim.atlas.part.' + u.part), done: u.done, total: u.total }) : t('sim.atlas.starting'))
    : mine && u.finished ? (u.failed ? t(failKey, { n: u.failed }) : t('sim.atlas.done', { seconds: u.seconds })) : null;
  return html`
    <span class="sim-atlas">
      <button type="button" class="k-btn small ${primary ? 'primary' : ''}" disabled=${running} onClick=${go}
              title=${why.length ? `${t('sim.atlas.why', { names: why.join('、') })}\n\n${t('sim.atlas.hint')}` : t('sim.atlas.hint')}>
        ${t('sim.atlas.button')}</button>
      ${state && html`<small class=${mine && u.finished && u.failed ? 'is-bad' : 'muted'} title=${(mine && u.first?.map((line) => {
        const m = /^(quests|sim|shares)\b(.*)$/.exec(line || '');
        return m ? `${t('sim.atlas.part.' + m[1])}${m[2]}` : line;
      }).join('\n')) || ''}>${state}</small>`}
      ${mine && u.finished && why.length > 0 && html`<small class="is-bad">${t('sim.atlas.still', { names: why.join('、') })}</small>`}
      ${refused && html`<small class="is-bad">${refused}</small>`}
    </span>`;
}

/** A download for `server` that has just ended: its event (changes with each download), or null. */
export function finishedDownload(server) {
  const u = store.state.value?.atlasUpdate;
  return u && u.finished && u.server === server ? u : null;
}
