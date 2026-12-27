// 启动 FGO: the button on 设备's bar and, as one of the window's own, on 出击 (titlebar.js).
import { useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { notice, run, store, t, tell } from '../core/app.js';

// The connections with a shell to open the game through.
const GAME_KINDS = new Set(['mumu', 'ldplayer', 'adb']);

/** For device `d` (or none).  `always`: there but off while the device isn't connected, instead of gone; a device
    that can't open FGO, or farms, has none either way. */
export function StartGame({ d, always = false, className = 'k-btn', children = null }) {
  const [opening, setOpening] = useState(false);
  const { settings, acquisition } = store.state.value ?? {};
  const connected = d?.status === 'connected';
  if (d ? !GAME_KINDS.has(d.kind) || ['preparing', 'running', 'stopping'].includes(d.task?.status) : !always) return null;
  if (!connected && !always) return null;
  // a fetch and the way to 主页 have the banners over every page (shell.js); when FGO was only opened, why is told
  // there too, but for 自动获取 being off: that is the user's own choice, and each press would say it
  const open = () => {
    setOpening(true);
    if (notice.value?.info) notice.value = null;         // what the last press said
    run(call('device.startGame', { id: d.id })
      .then((got) => { if (got.notFetched && got.notFetched !== 'off') tell('device.startGame.only.' + got.notFetched); })
      .finally(() => setOpening(false)));
  };
  const under = opening || d?.entering?.status === 'running' || (acquisition?.status === 'running' && acquisition.device === d?.id);
  return html`
    <button type="button" class=${className} disabled=${!connected || under} aria-busy=${String(under)}
            title=${t(!connected ? 'device.startGame.connectFirst' : settings?.autoAcquire ? 'device.startGame.autoHint' : 'device.startGame.hint')}
            onClick=${open}>${children}${t('device.startGame')}</button>`;
}
