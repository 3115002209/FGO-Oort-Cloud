// Each route gesture consumes one user-requested screenshot. Nothing is shared
// with application state, retained on disk or fetched in the background.
import { useRef, useState } from 'preact/hooks';
import { html } from '../core/html.js';
import { call } from '../core/api.js';
import { notice, run, t } from '../core/app.js';

const DRAG = 30;  // design pixels

function designPoint(event) {
  const rect = event.currentTarget.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;
  return {
    x: Math.min(1919, Math.round(x * 1920 / rect.width)),
    y: Math.min(1079, Math.round(y * 1080 / rect.height)),
  };
}

export function RouteSnapshot({ device, onBusy }) {
  const [image, setImage] = useState(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const down = useRef(null);

  const perform = (action) => {
    if (pending.current) return;
    pending.current = true;
    down.current = null;
    setImage(null);
    setBusy(true);
    onBusy(true);
    run(action().finally(() => {
      pending.current = false;
      setBusy(false);
      onBusy(false);
    }));
  };
  const capture = () => perform(async () => {
    const shot = await call('era.snapshot', { id: device.id });
    if (shot?.fromTask || typeof shot?.jpeg !== 'string' || !shot.jpeg) {
      notice.value = { key: 'quest.snapshotUnavailable' };
      return;
    }
    setImage('data:image/jpeg;base64,' + shot.jpeg);
  });
  const clear = () => { down.current = null; };
  const begin = (event) => {
    if (event.button !== 0 || !event.isPrimary || pending.current || !event.currentTarget.naturalWidth) return;
    const point = designPoint(event);
    if (!point) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    down.current = { id: event.pointerId, point, at: performance.now() };
  };
  const finish = (event) => {
    const from = down.current;
    if (!from || event.pointerId !== from.id) return;
    clear();
    const to = designPoint(event);
    if (!to) return;
    if (Math.hypot(to.x - from.point.x, to.y - from.point.y) < DRAG) {
      perform(() => call('device.tap', { id: device.id, ...to }));
    } else {
      const duration = Math.min(3, Math.max(0.3, (performance.now() - from.at) / 1000));
      perform(() => call('device.swipe', { id: device.id, x1: from.point.x, y1: from.point.y,
        x2: to.x, y2: to.y, duration }));
    }
  };
  const failed = () => {
    setImage(null);
    notice.value = { key: 'quest.snapshotUnavailable' };
  };
  return html`
    <div class="route-snapshot" aria-busy=${String(busy)}>
      <button type="button" class="btn primary" disabled=${busy} onClick=${capture}>${t('quest.snapshot')}</button>
      ${image && html`<img class="route-image" src=${image} alt=${t('quest.snapshotAlt', { name: device.name })}
        draggable="false" onError=${failed} onPointerDown=${begin} onPointerUp=${finish}
        onPointerCancel=${clear} onLostPointerCapture=${clear} />`}
    </div>`;
}
