// What lights up while an AI tool is connected (agent.css): the sidebar's icon, and the circle on the AI 工具接入 page.
// The circle is the wallpaper's sigil (tools/dark_sigil.py) in small: faint and still while AI access is off, a pale
// light searching along its rim while it waits, and gold with a beam from each connected tool to WitchGO's mark.
// 设置's 动态效果 off, or the system's reduced motion: the light without the movement.
import { html } from '../core/html.js';
import { store } from '../core/app.js';

const still = () => (store.state.value?.settings?.effect === false ? ' is-still' : '');

const STAR = 'M12 6.8l1.4 3.8 3.800 1.400-3.800 1.400L12 17.200l-1.400-3.800L6.800 12l3.800-1.400z';

/** The sidebar's icon: a star in an open ring, which turns with a light on it while a tool is connected. */
export function AgentIcon({ on, size = 18 }) {
  const svg = (shape) => html`<svg viewBox="0 0 24 24" width=${size} height=${size} fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" dangerouslySetInnerHTML=${{ __html: shape }}></svg>`;
  return html`
    <span class=${'icon ag-icon' + (on ? ' is-on' : '') + still()} aria-hidden="true">
      <span class="ag-icon-ring">${svg('<path d="M20.800 9.200A9.200 9.200 0 1 1 14.800 3.200"/><circle cx="18.500" cy="5.500" r="1.300" fill="currentColor" stroke="none"/>')}</span>
      <span class="ag-icon-star">${svg(`<path d="${STAR}"/>`)}</span>
    </span>`;
}

const at = (r, deg) => {
  const a = (deg - 90) * Math.PI / 180;               // 0 is straight up
  return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`;
};
const circle = (r, o) => `<circle r="${r}" opacity="${o}"/>`;
const star = (r, n, step, o) => `<path opacity="${o}" d="M${Array.from({ length: n }, (_, i) => at(r, 360 * (i * step % n) / n)).join('L')}Z"/>`;
const ticks = (n, from, to, long, every, o) => `<path opacity="${o}" d="${Array.from({ length: n }, (_, i) => {
  const a = 360 * i / n;
  return `M${at(from, a)}L${at(i % every ? to : long, a)}`;
}).join('')}"/>`;
const dots = (n, r, size, turn = 0) => Array.from({ length: n }, (_, i) => {
  const [x, y] = at(r, turn + 360 * i / n).split(' ');
  return `<circle cx="${x}" cy="${y}" r="${size}" fill="currentColor" stroke="none"/>`;
}).join('');

// each turns by itself: the rim, the seven-pointed star, and the still middle
const RIM = circle(114, .75) + circle(109, .4) + ticks(120, 109, 105.500, 102, 10, .5);
const SEVEN = circle(88, .6) + circle(85, .3) + star(85, 7, 3, .5) + dots(7, 85, 1.700);
const MIDDLE = circle(46, .7) + circle(42.500, .35) + ticks(8, 46, 50, 53, 2, .7);

const Layer = ({ name, shape }) => html`
  <svg class=${'ag-layer ' + name} viewBox="-120 -120 240 240" fill="none" stroke="currentColor" stroke-width=".8"
       stroke-linejoin="round" dangerouslySetInnerHTML=${{ __html: shape }}></svg>`;

/** The page's circle.  `state` is off, waiting or on; `names` the connected tools, a beam for each. */
export function AgentCircle({ state, names }) {
  return html`
    <div class=${`ag-circle is-${state}` + still()} aria-hidden="true">
      <i class="ag-halo"></i>
      <${Layer} name="is-rim" shape=${RIM} />
      <${Layer} name="is-star" shape=${SEVEN} />
      <${Layer} name="is-middle" shape=${MIDDLE} />
      ${state !== 'off' && html`<i class="ag-comet"></i>`}
      ${names.map((name, i) => html`<i key=${name} class="ag-beam" style=${`--turn: ${360 * i / names.length}deg; --late: ${-0.9 * i}s`}><b></b></i>`)}
      ${names.length > 0 && html`<i class="ag-ripple" key=${'ripple ' + names.join()}></i>`}
      <i class="ag-core"></i>
    </div>`;
}
