// The wallpaper behind every page, as in BBchannel·Witch (web_ui/static/js/app.js):
// each theme has its own, read from the old program's folder (the dark ones in
// assets/bg, the light one with its web client), and the theme follows it: the
// picture's dominant hue and colourfulness become --hue / --sat, from which
// witch.css derives every surface colour, and its brightness becomes --dim,
// which thickens the veil so text stays readable on a light picture (--dim-dark
// does the same for the light theme's pale veil on a dark picture).
import { effect, signal } from '../vendor/signals-core.js';
import { store } from './app.js';

// declared before the effect below, which runs at once and uses them
export const wallpaperUrl = signal(null);
export const darkWallpaperUrl = signal(null);     // the dark theme's etched copy (etch)
let tintedFrom, etchedFrom;
let ink = null, laid = '';                          // etch's ink, and the size it was last laid at

function pick(list, chosen) {
  if (!list?.length) return null;
  return list.includes(chosen) ? chosen : list[0];
}

effect(() => {
  const state = store.state.value;
  const chosen = state?.settings?.theme ?? 'system';
  const system = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  const theme = (chosen === 'system' ? system : chosen) === 'light' ? 'light' : 'dark';
  const lists = state?.resources?.wallpapers;
  const settings = state?.settings ?? {};
  // One wallpaper for both themes: the light theme shows it as it is and takes its
  // tint from it; the dark theme shows only its lines on black (etch, below)
  // and stays neutral.
  const name = pick(lists?.light, settings.wallpaperLight);
  const url = !name ? null : `/res/wallpaper/${encodeURIComponent(name)}`;
  wallpaperUrl.value = url;
  tint(theme === 'light' ? url : null);
  // a hand-made dark version, if there is one: the same name in assets/bg
  // (wallpapers/sigil.jpg -> bg/sigil.svg); otherwise its lines are etched here
  const stem = (f) => f.replace(/\.[^.]+$/, '');
  const drawn = name && lists?.dark?.find((f) => stem(f) === stem(name));
  if (theme === 'dark') etch(url, drawn ? `/res/bg/${encodeURIComponent(drawn)}` : null);
});

// The dark theme's picture: only the wallpaper's drawn lines, lifted off its ground
// and laid as faint grey on pure black.  A CSS filter cannot do this: the light
// picture's ground has its own gradient, so any global curve either drops the faint
// lines or lets the gradient through as haze and grain.  Here each pixel is compared
// with a blurred copy of the picture (its local ground) and only what is darker than
// that ground (the ink) is kept.
// The lines are one pixel wide, so the result is laid at the window's own size in
// device pixels and drawn 1:1: let the browser resample it (cover onto a screen of
// another size) and each line smears into two grey ones, which on black reads as
// blur.  Here the ink is resized first and then sharpened back to thin lines.
function etch(url, drawn) {
  if ((drawn ?? url) === etchedFrom) return;
  etchedFrom = drawn ?? url;
  ink = null; laid = '';
  setDark(drawn);
  if (drawn || !url) return;
  const img = new Image();
  img.onload = () => {
    if (url !== etchedFrom) return;
    try { ink = inkOf(img); lay(); } catch (err) { /* plain black */ }
  };
  img.src = url;
}

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

// The picture's ink at its own size: white where it is drawn, black elsewhere.
function inkOf(img) {
  const w = img.naturalWidth, h = img.naturalHeight;
  const full = canvas(w, h).getContext('2d', { willReadFrequently: true });
  full.drawImage(img, 0, 0, w, h);
  const px = full.getImageData(0, 0, w, h);
  // the ground: shrunk to 1/24 and stretched back, a cheap wide blur
  const small = canvas(Math.max(1, Math.round(w / 24)), Math.max(1, Math.round(h / 24)));
  const sctx = small.getContext('2d');
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(img, 0, 0, small.width, small.height);
  const ground = canvas(w, h).getContext('2d', { willReadFrequently: true });
  ground.imageSmoothingQuality = 'high';
  ground.drawImage(small, 0, 0, w, h);
  const bg = ground.getImageData(0, 0, w, h).data;
  const d = px.data;
  const lum = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
  for (let i = 0; i < d.length; i += 4) {
    // depth below the ground, past a small floor that drops JPEG noise
    d[i] = d[i + 1] = d[i + 2] = 255 * Math.min(1, Math.max(0, (lum(bg, i) - lum(d, i)) / 255 - 0.006) * 14);
    d[i + 3] = 255;
  }
  full.putImageData(px, 0, 0);
  return full.canvas;
}

// The ink as the background: cut to cover the window, at its device-pixel size.
function lay() {
  const from = ink;
  if (!from) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
  const key = `${w}x${h}`;
  if (!w || !h || key === laid) return;
  laid = key;
  const scale = Math.max(w / from.width, h / from.height);
  const sw = w / scale, sh = h / scale;
  const out = canvas(w, h).getContext('2d', { willReadFrequently: true });
  out.imageSmoothingQuality = 'high';
  out.drawImage(from, (from.width - sw) / 2, (from.height - sh) / 2, sw, sh, 0, 0, w, h);
  const px = out.getImageData(0, 0, w, h), d = px.data;
  for (let i = 0; i < d.length; i += 4) {
    // sharpen: drop the faint fringe the resize leaves beside each line, keep its core
    const v = Math.min(1, Math.max(0, (d[i] / 255 - 0.15) / 0.55));
    d[i] = d[i + 1] = d[i + 2] = 255 * 0.27 * Math.pow(v, 0.9);
  }
  out.putImageData(px, 0, 0);
  out.canvas.toBlob((blob) => { if (blob && ink === from && laid === key) setDark(URL.createObjectURL(blob)); }, 'image/png');
}

function setDark(url) {
  const old = darkWallpaperUrl.peek();
  darkWallpaperUrl.value = url;
  if (old?.startsWith('blob:')) URL.revokeObjectURL(old);
}

// a new window size (or zoom, or a move to another screen) needs a new one
let relay;
addEventListener('resize', () => { clearTimeout(relay); relay = setTimeout(lay, 150); });

function tint(url) {
  if (url === tintedFrom) return;
  tintedFrom = url;
  const root = document.documentElement.style;
  const reset = () => { for (const k of ['--hue', '--sat', '--dim', '--dim-dark']) root.removeProperty(k); };
  if (!url) { reset(); return; }
  const img = new Image();
  img.onload = () => {
    if (url !== tintedFrom) return;
    try {
      const size = 32;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, size, size);
      const px = ctx.getImageData(0, 0, size, size).data;
      // Chroma-weighted circular mean, so grey areas do not vote on the hue.
      let x = 0, y = 0, chromaSum = 0, light = 0;
      for (let i = 0; i < px.length; i += 4) {
        const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255;
        light += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const max = Math.max(r, g, b), chroma = max - Math.min(r, g, b);
        if (chroma < 0.04) continue;
        const hue = max === r ? ((g - b) / chroma) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
        x += Math.cos(hue * Math.PI / 3) * chroma;
        y += Math.sin(hue * Math.PI / 3) * chroma;
        chromaSum += chroma;
      }
      const count = px.length / 4;
      // Nothing extra up to a night-sky brightness, then more veil the lighter it gets.
      root.setProperty('--dim', Math.min(0.5, Math.max(0, (light / count - 0.2) * 1.1)).toFixed(2));
      root.setProperty('--dim-dark', Math.min(0.4, Math.max(0, (0.75 - light / count) * 0.7)).toFixed(2));
      // How strongly the picture agrees on one hue (0..1) times how colourful it is.
      const agreement = chromaSum ? Math.hypot(x, y) / chromaSum : 0;
      const colour = (chromaSum / count) * agreement;
      if (colour < 0.03) { root.removeProperty('--hue'); root.setProperty('--sat', '10%'); return; }
      root.setProperty('--hue', String(Math.round((Math.atan2(y, x) * 180 / Math.PI + 360) % 360)));
      root.setProperty('--sat', Math.round(Math.min(44, Math.max(16, colour * 160))) + '%');
    } catch (err) { reset(); }
  };
  img.onerror = reset;
  img.src = url;
}
