// Nebulix Pixel Studio (16.11) — pixel art and sprite animation in the browser: pencil, eraser, fill, line, rectangle,
// ellipse, eyedropper and move tools, mirror drawing, brush sizes, a palette, animation frames with onion skin and a
// live preview, undo/redo; export a scaled PNG, a sprite sheet or an animated GIF (own encoder, below); projects are
// saved to Drive as .nbxpixel files and the work in progress is kept on this device. Works with mouse, pen and touch.
// #/pixel
import { h, mount, ls, download, pickFile, readFile } from '../util.js';
import { t } from '../i18n.js';
import { api } from '../api.js';
import { icon } from '../icons.js';
import { toast, toastErr, modal } from '../ui.js';

// our own 32-colour palette: greys, then three shades per hue
const PALETTE = ['#000000', '#ffffff', '#1f2937', '#6b7280', '#d1d5db', '#7f1d1d', '#dc2626', '#f87171', '#9a3412', '#f97316', '#fdba74', '#a16207',
  '#facc15', '#fef08a', '#14532d', '#16a34a', '#86efac', '#115e59', '#14b8a6', '#99f6e4', '#1e3a8a', '#2563eb', '#93c5fd', '#4338ca', '#818cf8',
  '#581c87', '#a855f7', '#e9d5ff', '#9d174d', '#ec4899', '#fbcfe8', '#78350f'];
const SIZES = [[16, 16], [24, 24], [32, 32], [48, 48], [64, 64], [128, 128], [64, 32], [32, 64]];
const TOOLS = [['pencil', 'Pencil', 'edit', 'b'], ['eraser', 'Erase', 'x', 'e'], ['fill', 'Fill', 'drop', 'g'], ['line', 'Line', 'minus', 'l'], ['rect', 'Rectangle', 'square', 'u'],
  ['ellipse', 'Ellipse', 'circle', 'o'], ['picker', 'Eyedropper', 'eye', 'i'], ['move', 'Move', 'move', 'v']];
const MAX = 256;

// pixels are packed like ImageData on little-endian machines: 0xAABBGGRR; 0 = transparent
const pack = (hex) => { const n = parseInt(hex.slice(1), 16); return ((255 << 24) | ((n & 255) << 16) | (n & 0xff00) | ((n >> 16) & 255)) >>> 0; };
const unpack = (p) => '#' + [p & 255, (p >> 8) & 255, (p >> 16) & 255].map((v) => v.toString(16).padStart(2, '0')).join('');
const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };

// ---------- project file (.nbxpixel): palette-indexed frames, base64 ----------
export function toProject(name, w, hh, fps, frames) {
  const map = new Map(); const palette = [];
  const idx = frames.map((f) => { const out = new Uint16Array(f.length); for (let i = 0; i < f.length; i++) { const p = f[i]; if (!(p >>> 24)) continue; let k = map.get(p); if (k === undefined) { palette.push(unpack(p)); k = palette.length; map.set(p, k); } out[i] = k; } return b64(new Uint8Array(out.buffer)); });
  return { app: 'nebulix-pixel', v: 1, name, w, h: hh, fps, palette, frames: idx };
}
export function fromProject(j) {
  if (!j || j.app !== 'nebulix-pixel' || !(j.w > 0 && j.w <= MAX && j.h > 0 && j.h <= MAX) || !Array.isArray(j.frames) || !j.frames.length) throw new Error(t('That is not a Pixel Studio project'));
  const pal = (j.palette || []).map(pack); const n = j.w * j.h;
  const frames = j.frames.slice(0, 200).map((s) => { const u = unb64(s); const ix = new Uint16Array(u.buffer, 0, Math.min(n, u.length >> 1)); const f = new Uint32Array(n); for (let i = 0; i < ix.length; i++) f[i] = ix[i] ? pal[ix[i] - 1] || 0 : 0; return f; });
  return { name: String(j.name || ''), w: j.w, h: j.h, fps: Math.max(1, Math.min(24, j.fps | 0 || 8)), frames };
}

// ---------- animated GIF (GIF89a): global palette, index 0 transparent, LZW as in the spec ----------
function lzw(ix, min) {
  const out = []; let acc = 0, bits = 0; const clear = 1 << min, eoi = clear + 1; let size = min + 1, next = eoi + 1; let dict = new Map();
  const emit = (c) => { acc |= c << bits; bits += size; while (bits >= 8) { out.push(acc & 255); acc >>>= 8; bits -= 8; } };
  emit(clear); let pre = ix[0];
  for (let i = 1; i < ix.length; i++) {
    const k = ix[i]; const key = pre * 256 + k; const v = dict.get(key);
    if (v !== undefined) { pre = v; continue; }
    emit(pre);
    if (next === 4096) { emit(clear); dict = new Map(); size = min + 1; next = eoi + 1; }
    else { if (next >= (1 << size)) size++; dict.set(key, next++); }
    pre = k;
  }
  emit(pre); emit(eoi); if (bits > 0) out.push(acc & 255);
  return out;
}
export function encodeGif(frames, w, hh, scale = 1, delayCs = 12) {
  const pal = [0]; const map = new Map([[0, 0]]); const near = (p) => { let best = 1, bd = Infinity; for (let i = 1; i < pal.length; i++) { const q = pal[i]; const d = ((p & 255) - (q & 255)) ** 2 + (((p >> 8) & 255) - ((q >> 8) & 255)) ** 2 + (((p >> 16) & 255) - ((q >> 16) & 255)) ** 2; if (d < bd) { bd = d; best = i; } } return best; };
  for (const f of frames) for (let i = 0; i < f.length; i++) { const p = f[i] >>> 24 ? f[i] : 0; if (!map.has(p)) { if (pal.length < 256) { map.set(p, pal.length); pal.push(p); } else map.set(p, near(p)); } }
  let bitsN = 1; while ((1 << bitsN) < pal.length) bitsN++; const tsize = 1 << bitsN;
  const W = w * scale, H = hh * scale; const out = [];
  const u16 = (v) => out.push(v & 255, (v >> 8) & 255); const str = (s) => { for (const c of s) out.push(c.charCodeAt(0)); };
  str('GIF89a'); u16(W); u16(H); out.push(0x80 | 0x70 | (bitsN - 1), 0, 0);
  for (let i = 0; i < tsize; i++) { const p = pal[i] || 0; out.push(p & 255, (p >> 8) & 255, (p >> 16) & 255); }
  out.push(0x21, 0xff, 11); str('NETSCAPE2.0'); out.push(3, 1, 0, 0, 0); // loop forever
  const min = Math.max(2, bitsN);
  for (const f of frames) {
    out.push(0x21, 0xf9, 4, (2 << 2) | 1); u16(delayCs); out.push(0, 0); // restore to background, index 0 transparent
    out.push(0x2c); u16(0); u16(0); u16(W); u16(H); out.push(0);
    const ix = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) { const sy = (y / scale) | 0; for (let x = 0; x < W; x++) { const p = f[sy * w + ((x / scale) | 0)]; ix[y * W + x] = map.get(p >>> 24 ? p : 0); } }
    out.push(min); const data = lzw(ix, min);
    for (let i = 0; i < data.length; i += 255) { const n = Math.min(255, data.length - i); out.push(n); for (let j = 0; j < n; j++) out.push(data[i + j]); }
    out.push(0);
  }
  out.push(0x3b);
  return new Blob([new Uint8Array(out)], { type: 'image/gif' });
}

export default {
  full: true,
  title: () => t('Pixel Studio'),
  async mount(root) {
    // ---------- state ----------
    let W = 32, H = 32, fps = 8, name = t('Untitled sprite'), cur = 0; let frames = [new Uint32Array(W * H)];
    let tool = 'pencil', brush = 1, mirror = false, grid = true, onion = true, zoom = 0, playing = false;
    let fg = pack('#2563eb'), bg = 0; const recent = [];
    const undo = []; const redo = [];
    const draft = ls('pixel.draft'); if (draft) { try { const p = fromProject(draft); ({ w: W, h: H, fps, frames } = p); name = p.name || name; } catch {} }

    // ---------- canvas ----------
    const cv = h('canvas.px-cv', { 'aria-label': t('Drawing canvas') }); const g = cv.getContext('2d');
    const off = document.createElement('canvas'); const og = off.getContext('2d');
    const stage = h('div.px-stage', cv);
    const fit = () => { if (zoom) return zoom; const r = stage.getBoundingClientRect(); return Math.max(1, Math.min(48, Math.floor(Math.min((r.width - 16) / W, (r.height - 16) / H)) || 1)); };
    let Z = 8; let hover = null;
    function blit(c, f) { if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } const ctx = c.getContext('2d'); const img = ctx.createImageData(W, H); new Uint32Array(img.data.buffer).set(f); ctx.putImageData(img, 0, 0); return c; }
    function draw() {
      Z = fit(); if (cv.width !== W * Z || cv.height !== H * Z) { cv.width = W * Z; cv.height = H * Z; }
      g.imageSmoothingEnabled = false;
      const s = Math.max(4, Z * (W > 64 ? 2 : 1)); // checkerboard for transparency
      for (let y = 0; y < cv.height; y += s) for (let x = 0; x < cv.width; x += s) { g.fillStyle = ((x / s + y / s) & 1) ? '#cbd5e1' : '#f1f5f9'; g.fillRect(x, y, s, s); }
      if (onion && !playing && frames.length > 1) { g.globalAlpha = 0.28; g.drawImage(blit(off, frames[(cur - 1 + frames.length) % frames.length]), 0, 0, W * Z, H * Z); g.globalAlpha = 1; }
      g.drawImage(blit(off, frames[cur]), 0, 0, W * Z, H * Z);
      if (grid && Z >= 6) { g.strokeStyle = 'rgba(15,23,42,.18)'; g.lineWidth = 1; g.beginPath(); for (let x = 1; x < W; x++) { g.moveTo(x * Z + 0.5, 0); g.lineTo(x * Z + 0.5, H * Z); } for (let y = 1; y < H; y++) { g.moveTo(0, y * Z + 0.5); g.lineTo(W * Z, y * Z + 0.5); } g.stroke(); }
      if (mirror) { g.strokeStyle = 'rgba(236,72,153,.7)'; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(W * Z / 2, 0); g.lineTo(W * Z / 2, H * Z); g.stroke(); g.setLineDash([]); }
      if (hover && !down) { g.strokeStyle = 'rgba(37,99,235,.9)'; g.lineWidth = 2; const o = Math.floor((brush - 1) / 2); g.strokeRect((hover.x - o) * Z + 1, (hover.y - o) * Z + 1, brush * Z - 2, brush * Z - 2); }
      paintThumb(cur); paintPreview();
    }

    // ---------- drawing ----------
    const px = (f, x, y, c) => { if (x >= 0 && y >= 0 && x < W && y < H) f[y * W + x] = c; };
    const stamp = (f, x, y, c) => { const o = Math.floor((brush - 1) / 2); for (let j = 0; j < brush; j++) for (let i = 0; i < brush; i++) { px(f, x - o + i, y - o + j, c); if (mirror) px(f, W - 1 - (x - o + i), y - o + j, c); } };
    const line = (f, x0, y0, x1, y1, c) => { const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1; let e = dx + dy; for (;;) { stamp(f, x0, y0, c); if (x0 === x1 && y0 === y1) break; const e2 = 2 * e; if (e2 >= dy) { e += dy; x0 += sx; } if (e2 <= dx) { e += dx; y0 += sy; } } };
    const rect = (f, x0, y0, x1, y1, c, fill) => { const [a, b] = [Math.min(x0, x1), Math.max(x0, x1)]; const [p, q] = [Math.min(y0, y1), Math.max(y0, y1)]; if (fill) { for (let y = p; y <= q; y++) for (let x = a; x <= b; x++) stamp(f, x, y, c); return; } line(f, a, p, b, p, c); line(f, a, q, b, q, c); line(f, a, p, a, q, c); line(f, b, p, b, q, c); };
    const ellipse = (f, x0, y0, x1, y1, c, fill) => {
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2 + 0.5, ry = Math.abs(y1 - y0) / 2 + 0.5;
      for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
        const v = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2; if (v > 1) continue;
        if (fill) { stamp(f, x, y, c); continue; }
        const inner = (((x - cx) / Math.max(0.5, rx - 1)) ** 2 + ((y - cy) / Math.max(0.5, ry - 1)) ** 2) <= 1; if (!inner) stamp(f, x, y, c);
      }
    };
    const flood = (f, x, y, c) => { const target = f[y * W + x]; if (target === c) return; const st = [[x, y]]; while (st.length) { const [a, b] = st.pop(); let l = a; while (l >= 0 && f[b * W + l] === target) l--; for (let i = l + 1; i < W && f[b * W + i] === target; i++) { f[b * W + i] = c; if (b > 0 && f[(b - 1) * W + i] === target) st.push([i, b - 1]); if (b < H - 1 && f[(b + 1) * W + i] === target) st.push([i, b + 1]); } } if (mirror) { const mx = W - 1 - x; if (f[y * W + mx] !== c && f[y * W + mx] === target) flood(f, mx, y, c); } };
    const shift = (src, dx, dy) => { const out = new Uint32Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[(((y + dy) % H + H) % H) * W + (((x + dx) % W + W) % W)] = src[y * W + x]; return out; };

    const pushUndo = (entry) => { undo.push(entry); if (undo.length > 80) undo.shift(); redo.length = 0; changed(); };
    const snapFrame = () => ({ k: 'frame', i: cur, d: frames[cur].slice() });
    const snapAll = () => ({ k: 'all', w: W, h: H, cur, d: frames.map((f) => f.slice()) });
    function restore(e) { if (e.k === 'frame') { const now = { k: 'frame', i: e.i, d: frames[e.i] ? frames[e.i].slice() : null }; if (frames[e.i]) frames[e.i] = e.d; cur = e.i; return now; } const now = snapAll(); W = e.w; H = e.h; frames = e.d; cur = Math.min(e.cur, frames.length - 1); return now; }
    const doUndo = () => { const e = undo.pop(); if (!e) return; redo.push(restore(e)); changed(true); };
    const doRedo = () => { const e = redo.pop(); if (!e) return; undo.push(restore(e)); changed(true); };

    let down = null;
    const cell = (e) => { const r = cv.getBoundingClientRect(); return { x: Math.floor((e.clientX - r.left) / (r.width / W)), y: Math.floor((e.clientY - r.top) / (r.height / H)) }; };
    function setColor(p) { fg = p; if (p >>> 24) { const hx = unpack(p); const i = recent.indexOf(hx); if (i >= 0) recent.splice(i, 1); recent.unshift(hx); recent.length = Math.min(recent.length, 10); } paintColors(); }
    cv.addEventListener('pointerdown', (e) => {
      if (playing) stopPlay(); e.preventDefault(); try { cv.setPointerCapture(e.pointerId); } catch {}
      const p = cell(e); const erase = e.button === 2 || tool === 'eraser'; const c = erase ? 0 : fg; const f = frames[cur];
      if (tool === 'picker') { const v = f[p.y * W + p.x]; if (v !== undefined && v >>> 24) { setColor(v); tool = 'pencil'; paintTools(); } return; }
      if (tool === 'fill') { if (p.x < 0 || p.y < 0 || p.x >= W || p.y >= H) return; pushUndo(snapFrame()); flood(f, p.x, p.y, c); draw(); return; }
      pushUndo(snapFrame()); down = { x0: p.x, y0: p.y, x: p.x, y: p.y, c, base: f.slice(), fill: e.shiftKey };
      if (tool === 'pencil' || tool === 'eraser') { stamp(f, p.x, p.y, c); draw(); }
    });
    cv.addEventListener('pointermove', (e) => {
      const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      if (!down) { const p = cell(e); if (!hover || hover.x !== p.x || hover.y !== p.y) { hover = p; draw(); } return; }
      const f = frames[cur];
      for (const ev of list.length ? list : [e]) {
        const p = cell(ev);
        if (tool === 'pencil' || tool === 'eraser') { if (p.x !== down.x || p.y !== down.y) line(f, down.x, down.y, p.x, p.y, down.c); }
        else if (tool === 'move') frames[cur] = shift(down.base, p.x - down.x0, p.y - down.y0);
        else { f.set(down.base); if (tool === 'line') line(f, down.x0, down.y0, p.x, p.y, down.c); if (tool === 'rect') rect(f, down.x0, down.y0, p.x, p.y, down.c, down.fill || filled); if (tool === 'ellipse') ellipse(f, down.x0, down.y0, p.x, p.y, down.c, down.fill || filled); }
        down.x = p.x; down.y = p.y;
      }
      draw();
    });
    const end = () => { if (!down) return; down = null; changed(); };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', () => { if (!down && hover) { hover = null; draw(); } });
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    let filled = false;

    // ---------- frames ----------
    const framesEl = h('div.px-frames-list'); const thumbs = [];
    function paintFrames() {
      thumbs.length = 0;
      mount(framesEl, frames.map((f, i) => { const c = h('canvas.px-th', { width: W, height: H }); thumbs[i] = c; return h('button.px-fr' + (i === cur ? '.on' : ''), { type: 'button', title: t('Animation frame {n}', { n: i + 1 }), onClick: () => { cur = i; paintFrames(); draw(); } }, c, h('span', String(i + 1))); }));
      frames.forEach((_, i) => paintThumb(i));
    }
    function paintThumb(i) { const c = thumbs[i]; if (!c) return; c.width = W; c.height = H; c.getContext('2d').drawImage(blit(off, frames[i]), 0, 0); }
    const addFrame = (copy) => { if (frames.length >= 200) return toast(t('200 frames at most'), 'info'); pushUndo(snapAll()); frames.splice(cur + 1, 0, copy ? frames[cur].slice() : new Uint32Array(W * H)); cur++; paintFrames(); draw(); };
    const delFrame = () => { if (frames.length < 2) return; pushUndo(snapAll()); frames.splice(cur, 1); cur = Math.min(cur, frames.length - 1); paintFrames(); draw(); };
    const moveFrame = (d) => { const j = cur + d; if (j < 0 || j >= frames.length) return; pushUndo(snapAll()); [frames[cur], frames[j]] = [frames[j], frames[cur]]; cur = j; paintFrames(); draw(); };

    // ---------- preview (animated) ----------
    const prev = h('canvas.px-prev', { width: 96, height: 96 }); let pf = 0, pt = 0, raf = 0;
    function paintPreview() { const s = Math.max(1, Math.floor(96 / Math.max(W, H))); prev.width = W * s; prev.height = H * s; const pg = prev.getContext('2d'); pg.imageSmoothingEnabled = false; pg.clearRect(0, 0, prev.width, prev.height); pg.drawImage(blit(off, frames[playing ? pf % frames.length : cur]), 0, 0, W * s, H * s); }
    function tick(ts) { raf = requestAnimationFrame(tick); if (ts - pt < 1000 / fps) return; pt = ts; pf = (pf + 1) % frames.length; paintPreview(); }
    const startPlay = () => { if (playing || frames.length < 2) return; playing = true; pf = cur; raf = requestAnimationFrame(tick); paintFrameBar(); };
    function stopPlay() { playing = false; cancelAnimationFrame(raf); paintFrameBar(); draw(); }

    // ---------- files ----------
    const fileName = (ext) => (name.trim() || 'sprite').replace(/[\\/:*?"<>|]+/g, '').slice(0, 60) + '.' + ext;
    const project = () => toProject(name, W, H, fps, frames);
    const exportPng = (scale, sheet) => new Promise((res) => { const n = sheet ? frames.length : 1; const c = document.createElement('canvas'); c.width = W * scale * n; c.height = H * scale; const cg = c.getContext('2d'); cg.imageSmoothingEnabled = false; (sheet ? frames : [frames[cur]]).forEach((f, i) => cg.drawImage(blit(off, f), i * W * scale, 0, W * scale, H * scale)); c.toBlob(res, 'image/png'); });
    async function exportDialog() {
      const scale = h('select.select', ['1', '2', '4', '8', '16'].map((s) => h('option', { value: s, selected: s === (W <= 32 ? '8' : W <= 64 ? '4' : '2') }, '×' + s)));
      const go = async (kind) => { const s = Number(scale.value); try { if (kind === 'gif') { download(fileName('gif'), encodeGif(frames, W, H, s, Math.round(100 / fps)), 'image/gif'); } else download(fileName(kind === 'sheet' ? 'sheet.png' : 'png'), await exportPng(s, kind === 'sheet'), 'image/png'); } catch (e) { toastErr(e); } };
      const toDriveImg = async () => { try { const s = Number(scale.value); const gif = frames.length > 1; const blob = gif ? encodeGif(frames, W, H, s, Math.round(100 / fps)) : await exportPng(s, false); await api.put('/api/drive/upload?name=' + encodeURIComponent(fileName(gif ? 'gif' : 'png')), blob, { type: blob.type }); toast(t('Saved to Drive'), 'good'); } catch (e) { toastErr(e); } };
      modal({ title: t('Export'), body: h('div.col', { style: 'gap:10px' }, h('label.row', { style: 'gap:8px;align-items:center' }, h('span', t('Pixel size')), scale),
        h('div.px-exp', h('button.btn', { onClick: () => go('png') }, icon('image', 14), t('PNG (this frame)')), h('button.btn', { onClick: () => go('sheet') }, icon('layers', 14), t('Sprite sheet')), h('button.btn.primary', { onClick: () => go('gif'), disabled: frames.length < 2 }, icon('play', 14), t('Animated GIF')), h('button.btn', { onClick: toDriveImg }, icon('upload', 14), t('Image to Drive')))),
        actions: [{ label: t('Close') }] });
    }
    async function saveDrive() { try { await api.put('/api/drive/upload?name=' + encodeURIComponent(fileName('nbxpixel')), new Blob([JSON.stringify(project())], { type: 'application/json' }), { type: 'application/json' }); toast(t('Saved to Drive'), 'good'); } catch (e) { toastErr(e); } }
    function load(p) { pushUndo(snapAll()); W = p.w; H = p.h; fps = p.fps; frames = p.frames; cur = 0; if (p.name) name = p.name; nameIn.value = name; zoom = 0; paintAll(); }
    async function openDrive() {
      let items = []; try { items = (await api.get('/api/drive/list?view=recent')).items.filter((x) => /\.nbxpixel$/i.test(x.name)); } catch (e) { return toastErr(e); }
      const m = modal({ title: t('Open from Drive'), body: items.length ? h('div.col', { style: 'gap:6px' }, items.map((x) => h('button.btn', { type: 'button', onClick: async () => { try { load(fromProject(await (await fetch(x.url)).json())); m.close(); } catch (e) { toastErr(e); } } }, x.name))) : h('p.muted', t('No saved sprites yet.')), actions: [{ label: t('Close') }] });
    }
    async function openDevice() {
      const f = await pickFile('.nbxpixel,application/json,image/png,image/gif,image/jpeg,image/webp'); if (!f) return;
      try {
        if (/\.nbxpixel$|json/i.test(f.name + f.type)) return load(fromProject(JSON.parse(await readFile(f))));
        const img = new Image(); img.src = await readFile(f, 'dataurl'); await img.decode();
        let w = img.naturalWidth, hh = img.naturalHeight; const k = Math.min(1, 128 / Math.max(w, hh)); w = Math.max(1, Math.round(w * k)); hh = Math.max(1, Math.round(hh * k));
        const c = document.createElement('canvas'); c.width = w; c.height = hh; const cg = c.getContext('2d'); cg.imageSmoothingEnabled = k < 1; cg.drawImage(img, 0, 0, w, hh);
        const d = new Uint32Array(cg.getImageData(0, 0, w, hh).data.buffer.slice(0)); for (let i = 0; i < d.length; i++) if ((d[i] >>> 24) < 128) d[i] = 0; else d[i] = (d[i] | 0xff000000) >>> 0;
        load({ w, h: hh, fps, frames: [d], name: f.name.replace(/\.[^.]+$/, '') });
      } catch (e) { toastErr(e); }
    }
    function newDialog() {
      const sel = h('div.px-sizes', SIZES.map(([w, hh]) => h('button.btn', { type: 'button', onClick: () => { pushUndo(snapAll()); W = w; H = hh; frames = [new Uint32Array(W * H)]; cur = 0; zoom = 0; name = t('Untitled sprite'); nameIn.value = name; m.close(); paintAll(); } }, w + ' × ' + hh)));
      const m = modal({ title: t('New sprite'), body: h('div.col', { style: 'gap:8px' }, h('p.muted', t('Pick a size. Your current sprite can be brought back with Undo.')), sel), actions: [{ label: t('Cancel') }] });
    }
    let saveT = 0;
    function changed(redraw) { clearTimeout(saveT); saveT = setTimeout(() => { try { ls('pixel.draft', project()); } catch {} }, 1200); if (redraw) paintAll(); }

    // ---------- UI ----------
    const nameIn = h('input.input.px-name', { value: name, 'aria-label': t('Name'), maxlength: 60, onInput: (e) => { name = e.target.value; changed(); } });
    const bar = h('div.px-bar', nameIn,
      h('button.btn.sm', { onClick: newDialog }, icon('plus', 14), t('New sprite')),
      h('button.btn.sm', { onClick: openDevice }, icon('folder', 14), t('Open')),
      h('button.btn.sm', { onClick: openDrive }, icon('layers', 14), 'Drive'),
      h('button.btn.sm', { onClick: saveDrive }, icon('upload', 14), t('Save to Drive')),
      h('button.btn.sm.primary', { onClick: exportDialog }, icon('download', 14), t('Export')),
      h('span.grow'),
      h('button.btn.sm.ghost', { title: t('Undo') + ' (Ctrl+Z)', 'aria-label': t('Undo'), onClick: doUndo }, '↶'), h('button.btn.sm.ghost', { title: t('Redo') + ' (Ctrl+Y)', 'aria-label': t('Redo'), onClick: doRedo }, '↷'));
    const toolsEl = h('div.px-tools');
    function paintTools() {
      mount(toolsEl, TOOLS.map(([id, label, ic, key]) => h('button.px-tool' + (tool === id ? '.on' : ''), { type: 'button', title: t(label) + ' (' + key.toUpperCase() + ')', 'aria-label': t(label), onClick: () => { tool = id; paintTools(); } }, toolIcon(ic))),
        h('i.px-sep'),
        h('button.px-tool' + (filled ? '.on' : ''), { type: 'button', title: t('Filled shapes'), 'aria-label': t('Filled shapes'), onClick: () => { filled = !filled; paintTools(); } }, toolIcon('squarefill')),
        h('button.px-tool' + (mirror ? '.on' : ''), { type: 'button', title: t('Mirror drawing') + ' (M)', 'aria-label': t('Mirror drawing'), onClick: () => { mirror = !mirror; paintTools(); draw(); } }, toolIcon('mirror')),
        h('button.px-tool' + (grid ? '.on' : ''), { type: 'button', title: t('Grid'), 'aria-label': t('Grid'), onClick: () => { grid = !grid; paintTools(); draw(); } }, icon('grid', 18)),
        h('i.px-sep'),
        [1, 2, 3, 4].map((n) => h('button.px-tool.px-bs' + (brush === n ? '.on' : ''), { type: 'button', title: t('Brush size {n}', { n }), 'aria-label': t('Brush size {n}', { n }), onClick: () => { brush = n; paintTools(); } }, h('i', { style: `width:${n * 3 + 2}px;height:${n * 3 + 2}px` }))),
        h('i.px-sep'),
        h('button.px-tool', { type: 'button', title: t('Zoom in'), 'aria-label': t('Zoom in'), onClick: () => { zoom = Math.min(48, fit() + 2); draw(); } }, icon('zoomin', 18)),
        h('button.px-tool', { type: 'button', title: t('Zoom out'), 'aria-label': t('Zoom out'), onClick: () => { zoom = Math.max(1, fit() - 2); draw(); } }, icon('zoomout', 18)),
        h('button.px-tool', { type: 'button', title: t('Fit to screen'), 'aria-label': t('Fit to screen'), onClick: () => { zoom = 0; draw(); } }, icon('fullscreen', 18)));
    }
    const colorsEl = h('div.px-colors');
    function paintColors() {
      const picker = h('input.px-picker', { type: 'color', value: fg >>> 24 ? unpack(fg) : '#000000', 'aria-label': t('Colour'), onInput: (e) => setColor(pack(e.target.value)) });
      mount(colorsEl,
        h('div.px-cur', h('span.px-fg', { style: { background: fg >>> 24 ? unpack(fg) : 'transparent' }, title: t('Colour') }), h('span.px-bg', { style: { background: bg >>> 24 ? unpack(bg) : 'transparent' }, title: t('Second colour') }),
          h('button.btn.sm.ghost', { type: 'button', title: t('Swap colours') + ' (X)', onClick: () => { [fg, bg] = [bg, fg]; paintColors(); } }, '⇄'), picker),
        h('div.px-pal', PALETTE.map((c) => h('button.px-sw', { type: 'button', style: { background: c }, title: c, 'aria-label': c, onClick: () => setColor(pack(c)), onContextmenu: (e) => { e.preventDefault(); bg = pack(c); paintColors(); } }))),
        recent.length ? h('div.px-rec', h('span.tiny.muted', t('Recent')), recent.map((c) => h('button.px-sw.sm', { type: 'button', style: { background: c }, title: c, onClick: () => setColor(pack(c)) }))) : null);
    }
    const fpsIn = h('input', { type: 'range', min: 1, max: 24, value: fps, 'aria-label': t('Speed'), onInput: (e) => { fps = Number(e.target.value); fpsLbl.textContent = fps + ' fps'; changed(); } }); const fpsLbl = h('span.tiny', fps + ' fps');
    const frameBar = h('div.px-fbar');
    function paintFrameBar() {
      fpsIn.value = fps; fpsLbl.textContent = fps + ' fps';
      mount(frameBar,
        h('button.btn.sm' + (playing ? '.primary' : ''), { onClick: () => (playing ? stopPlay() : startPlay()), disabled: frames.length < 2 }, icon(playing ? 'pause' : 'play', 14), playing ? t('Stop') : t('Play')),
        h('button.btn.sm', { onClick: () => addFrame(false) }, icon('plus', 14), t('New frame')), h('button.btn.sm', { onClick: () => addFrame(true) }, icon('copy', 14), t('Duplicate')),
        h('button.btn.sm.ghost', { onClick: () => moveFrame(-1), title: t('Move left'), 'aria-label': t('Move left') }, '◀'), h('button.btn.sm.ghost', { onClick: () => moveFrame(1), title: t('Move right'), 'aria-label': t('Move right') }, '▶'),
        h('button.btn.sm.ghost', { onClick: delFrame, disabled: frames.length < 2, title: t('Delete frame'), 'aria-label': t('Delete frame') }, icon('trash', 14)),
        h('label.px-onion', h('input', { type: 'checkbox', checked: onion, onChange: (e) => { onion = e.target.checked; draw(); } }), t('Onion skin')),
        h('span.grow'), h('span.px-fps', fpsIn, fpsLbl));
    }
    function paintAll() { paintTools(); paintColors(); paintFrames(); paintFrameBar(); draw(); }

    const side = h('aside.px-side', colorsEl, h('div.px-pv', h('span.tiny.muted', t('Preview')), prev));
    mount(root, h('div.px', bar, h('div.px-main', toolsEl, stage, side), h('div.px-anim', frameBar, framesEl)));
    paintAll();
    const ro = new ResizeObserver(() => draw()); ro.observe(stage);

    // ---------- keyboard ----------
    const onKey = (e) => {
      if (!root.isConnected || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '') || document.querySelector('.modal')) return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); return e.shiftKey ? doRedo() : doUndo(); }
      if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); return doRedo(); }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tl = TOOLS.find((x) => x[3] === k); if (tl) { tool = tl[0]; paintTools(); return; }
      if (k === 'm') { mirror = !mirror; paintTools(); draw(); } else if (k === 'x') { [fg, bg] = [bg, fg]; paintColors(); }
      else if (k === '[') { brush = Math.max(1, brush - 1); paintTools(); } else if (k === ']') { brush = Math.min(4, brush + 1); paintTools(); }
      else if (k === 'arrowleft') { cur = (cur - 1 + frames.length) % frames.length; paintFrames(); draw(); } else if (k === 'arrowright') { cur = (cur + 1) % frames.length; paintFrames(); draw(); }
      else if (k === ' ') { e.preventDefault(); playing ? stopPlay() : startPlay(); }
    };
    document.addEventListener('keydown', onKey);
    window.__nbxPixel = { get state() { return { W, H, cur, frames: frames.length, tool, fg: unpack(fg) }; }, frame: (i = cur) => frames[i], encodeGif, project }; // used by tests
    return () => { document.removeEventListener('keydown', onKey); cancelAnimationFrame(raf); ro.disconnect(); clearTimeout(saveT); try { ls('pixel.draft', project()); } catch {} delete window.__nbxPixel; };
  },
};

// tool glyphs the shared icon set does not have
const GLYPH = { drop: 'M12 3s6 6.6 6 11a6 6 0 0 1-12 0c0-4.4 6-11 6-11z', minus: 'M5 19L19 5', square: 'M5 5h14v14H5z', squarefill: 'M5 5h14v14H5zM8 8h8v8H8zM10 10h4v4h-4z', circle: 'M12 4a8 7 0 1 0 0 16 8 7 0 1 0 0-16z',
  move: 'M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3', mirror: 'M12 3v18M9 6L4 12l5 6zM15 6l5 6-5 6z' };
function toolIcon(name) { return GLYPH[name] ? h('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, h('path', { d: GLYPH[name] })) : icon(name, 18); }
