// Nebulix touch controls (16.11): an on-screen gamepad for games that only had keyboard and mouse controls, and
// physical gamepads (Gamepad API) through the very same handlers.
//   createPad(host, { stick, look, buttons, onStick, onLook, onTap, onButton, gpLook })
//   · stick:  a floating joystick on the left half — onStick(x, y, strength), x/y in -1…1 (y down is positive)
//   · look:   drag on the right half to turn the camera — onLook(dx, dy) in pixels; a quick tap calls onTap()
//   · buttons: [{ id, icon | label, size, pos: [right, bottom] (top: true → from the top, left: true → from the left),
//               toggle, look, main, gp }] — sizes and positions shrink on short screens (landscape phones)
//             onButton(id, down). `toggle` buttons latch; `look` buttons also turn the camera while held (fire + aim
//             with one thumb); `gp` is the gamepad button index (or a list) that presses it.
// The overlay shows on touch-first devices; a small button hides it (remembered). Gamepads work everywhere.
import { h, ls } from './util.js';
import { icon } from './icons.js';
import { t } from './i18n.js';

const CSS = `
.tp{position:absolute;inset:0;z-index:6;pointer-events:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.tp.off>*,.tp.hide>:not(.tp-toggle){display:none!important}
.tp-zone{position:absolute;top:24%;bottom:0;pointer-events:auto;touch-action:none}
.tp-left{left:0;width:44%}.tp-right{right:0;width:56%}
.tp-base{position:absolute;left:calc(var(--tps,1) * 96px + env(safe-area-inset-left,0px));top:calc(100% - var(--tps,1) * 96px - env(safe-area-inset-bottom,0px));width:112px;height:112px;margin:-56px 0 0 -56px;border-radius:50%;background:rgba(255,255,255,.07);border:2px solid rgba(255,255,255,.22);pointer-events:none;opacity:.5;transition:opacity .15s}
.tp-base.on{opacity:1}
.tp-knob{position:absolute;left:50%;top:50%;width:48px;height:48px;margin:-24px 0 0 -24px;border-radius:50%;background:rgba(255,255,255,.55);box-shadow:0 2px 12px rgba(0,0,0,.45)}
.tp-btn{position:absolute;pointer-events:auto;touch-action:none;border-radius:50%;border:2px solid rgba(255,255,255,.34);background:rgba(12,12,22,.42);color:#fff;display:grid;place-items:center;font:800 calc(var(--tps,1) * 16px)/1 system-ui,sans-serif;padding:0;-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);-webkit-tap-highlight-color:transparent;transition:transform .08s,background .12s}
.tp-btn.main{background:rgba(239,68,68,.42);border-color:rgba(255,255,255,.6)}
.tp-btn.on{background:rgba(255,255,255,.4);border-color:#fff;transform:scale(.93)}
.tp-btn.gone{display:none}
.tp-btn svg{width:42%;height:42%}
.tp-toggle{position:absolute;left:calc(8px + env(safe-area-inset-left,0px));top:40%;width:36px;height:36px;border-radius:50%;pointer-events:auto;border:1px solid rgba(255,255,255,.3);background:rgba(12,12,22,.5);color:#fff;display:grid;place-items:center;padding:0;opacity:.75}
.tp.hide .tp-toggle{opacity:1;box-shadow:0 0 0 2px rgba(255,255,255,.25)}
.tp-imm{position:fixed;inset:0;z-index:60;background:#000;display:flex}
.tp-imm>:first-child{flex:1;width:100%!important;height:100%!important;max-height:none!important;min-height:0!important;border-radius:0!important;margin:0!important;aspect-ratio:auto!important}
.tp-close{position:absolute;top:calc(8px + env(safe-area-inset-top,0px));right:calc(8px + env(safe-area-inset-right,0px));z-index:8;width:36px;height:36px;border-radius:50%;border:1px solid rgba(255,255,255,.35);background:rgba(12,12,22,.6);color:#fff;display:grid;place-items:center;padding:0}
`;
let styled = false;
function injectCss() { if (styled) return; styled = true; document.head.appendChild(h('style', { id: 'tp-css' }, CSS)); }

// a phone or tablet: touch is the main input (a touch laptop with a mouse keeps its mouse controls)
export function touchFirst() { try { return matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && !matchMedia('(hover: hover)').matches); } catch { return false; } }

// A game area that covers the whole screen on a phone (moved to <body>: a transformed ancestor would trap a fixed
// layer), with a button to leave; exit() puts it back where it was.
export function immersive(el, onExit) {
  injectCss();
  const home = el.parentNode, next = el.nextSibling; const layer = h('div.tp-imm'); document.body.appendChild(layer); layer.appendChild(el);
  const api = { active: true, exit() { if (!api.active) return; api.active = false; if (document.fullscreenElement === layer) document.exitFullscreen().catch(() => {}); if (home && home.isConnected) home.insertBefore(el, next && next.parentNode === home ? next : null); else el.remove(); layer.remove(); if (onExit) onExit(); }, layer };
  layer.appendChild(h('button.tp-close', { type: 'button', title: t('Exit full screen'), 'aria-label': t('Exit full screen'), onClick: () => api.exit() }, icon('x', 18)));
  return api;
}

export function createPad(host, o = {}) {
  const touch = o.force || touchFirst();
  let first = !!o.onFirstTouch; // called once, on the first touch of the controls (a user gesture: e.g. go full screen)
  const fire = (id, down) => { try { o.onButton && o.onButton(id, down); } catch (e) { console.error(e); } };
  const el = h('div.tp'); const buttons = new Map(); const off = [];
  let shown = touch && !ls('tp.hide');
  if (touch) {
    injectCss();
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    // ---- joystick: appears where the thumb lands on the left half
    if (o.stick !== false) {
      const zone = h('div.tp-zone.tp-left'); const knob = h('div.tp-knob'); const base = h('div.tp-base', knob); el.append(zone, base);
      let id = null, sx = 0, sy = 0;
      const R = 48;
      const move = (e) => { let dx = e.clientX - sx, dy = e.clientY - sy; const d = Math.hypot(dx, dy); if (d > R) { dx *= R / d; dy *= R / d; } knob.style.transform = `translate(${dx}px,${dy}px)`; const m = Math.min(1, d / R); if (o.onStick) o.onStick(m < 0.15 ? 0 : dx / R, m < 0.15 ? 0 : dy / R, m < 0.15 ? 0 : m); };
      zone.addEventListener('pointerdown', (e) => { if (id !== null) return; e.preventDefault(); id = e.pointerId; try { zone.setPointerCapture(id); } catch {} const r = el.getBoundingClientRect(); sx = e.clientX; sy = e.clientY; base.style.left = (sx - r.left) + 'px'; base.style.top = (sy - r.top) + 'px'; base.classList.add('on'); move(e); });
      zone.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
      const end = (e) => { if (e.pointerId !== id) return; id = null; base.classList.remove('on'); base.style.left = ''; base.style.top = ''; knob.style.transform = ''; if (o.onStick) o.onStick(0, 0, 0); };
      zone.addEventListener('pointerup', end); zone.addEventListener('pointercancel', end);
    }
    // ---- look: drag anywhere on the right half
    if (o.look) {
      const zone = h('div.tp-zone.tp-right'); el.append(zone);
      let id = null, lx = 0, ly = 0, t0 = 0, moved = 0;
      zone.addEventListener('pointerdown', (e) => { if (id !== null) return; e.preventDefault(); id = e.pointerId; try { zone.setPointerCapture(id); } catch {} lx = e.clientX; ly = e.clientY; t0 = performance.now(); moved = 0; });
      zone.addEventListener('pointermove', (e) => { if (e.pointerId !== id) return; const dx = e.clientX - lx, dy = e.clientY - ly; lx = e.clientX; ly = e.clientY; moved += Math.abs(dx) + Math.abs(dy); if (o.onLook && (dx || dy)) o.onLook(dx, dy); });
      const end = (e) => { if (e.pointerId !== id) return; id = null; if (moved < 12 && performance.now() - t0 < 260 && o.onTap) o.onTap(); };
      zone.addEventListener('pointerup', end); zone.addEventListener('pointercancel', end);
    }
    // ---- buttons
    for (const b of o.buttons || []) {
      if (!b) continue;
      const size = b.size || 52; const [r, y] = b.pos || [20, 20]; const k = (v) => `calc(var(--tps,1) * ${v}px)`;
      const style = { width: k(size), height: k(size) };
      if (b.left) style.left = `calc(var(--tps,1) * ${r}px + env(safe-area-inset-left,0px))`; else style.right = `calc(var(--tps,1) * ${r}px + env(safe-area-inset-right,0px))`;
      if (b.top) style.top = `calc(var(--tps,1) * ${y}px + env(safe-area-inset-top,0px))`; else style.bottom = `calc(var(--tps,1) * ${y}px + env(safe-area-inset-bottom,0px))`;
      const btn = h('button.tp-btn' + (b.main ? '.main' : ''), { type: 'button', 'aria-label': t(b.title || b.id), style }, b.icon ? icon(b.icon, Math.round(size * 0.42)) : h('span', b.label || ''));
      let lk = null;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation(); try { btn.setPointerCapture(e.pointerId); } catch {}
        if (b.toggle) { const on = !btn.classList.contains('on'); btn.classList.toggle('on', on); fire(b.id, on); } else { btn.classList.add('on'); fire(b.id, true); }
        if (b.look) lk = { id: e.pointerId, x: e.clientX, y: e.clientY };
      });
      btn.addEventListener('pointermove', (e) => { if (!lk || e.pointerId !== lk.id || !o.onLook) return; const dx = e.clientX - lk.x, dy = e.clientY - lk.y; lk.x = e.clientX; lk.y = e.clientY; if (dx || dy) o.onLook(dx, dy); });
      const up = (e) => { if (lk && e.pointerId === lk.id) lk = null; if (!b.toggle && btn.classList.contains('on')) { btn.classList.remove('on'); fire(b.id, false); } };
      btn.addEventListener('pointerup', up); btn.addEventListener('pointercancel', up);
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
      buttons.set(b.id, btn); el.append(btn);
    }
    if (first) el.addEventListener('pointerdown', () => { if (!first) return; first = false; try { o.onFirstTouch(); } catch {} }, { capture: true });
    const toggle = h('button.tp-toggle', { type: 'button', title: t('Touch controls'), 'aria-label': t('Touch controls'), onClick: () => { shown = !shown; ls('tp.hide', shown ? null : true); el.classList.toggle('hide', !shown); } }, icon('gamepad', 18));
    el.append(toggle); el.classList.toggle('hide', !shown); host.appendChild(el);
    // a landscape phone is only ~330 px tall: scale the whole layout with the height of the game area
    const fit = () => { const hh = host.clientHeight || innerHeight; el.style.setProperty('--tps', String(Math.max(0.6, Math.min(1, hh / 440)).toFixed(3))); };
    fit(); if (window.ResizeObserver) { const ro = new ResizeObserver(fit); ro.observe(host); off.push(() => ro.disconnect()); } else { addEventListener('resize', fit); off.push(() => removeEventListener('resize', fit)); }
  }

  // ---- physical gamepads (any device): left stick / d-pad = joystick, right stick = look, buttons by index
  let raf = 0; const prev = {}; let gs = { x: 0, y: 0 };
  const dz = (v) => (Math.abs(v) < 0.18 ? 0 : v);
  function poll() {
    raf = requestAnimationFrame(poll);
    const list = navigator.getGamepads ? navigator.getGamepads() : []; let gp = null; for (const p of list) if (p && p.connected) { gp = p; break; }
    if (!gp) return;
    const pressed = (i) => !!(gp.buttons[i] && gp.buttons[i].pressed);
    const x = dz(gp.axes[0] || 0) || (pressed(15) ? 1 : 0) - (pressed(14) ? 1 : 0); const y = dz(gp.axes[1] || 0) || (pressed(13) ? 1 : 0) - (pressed(12) ? 1 : 0);
    if (x !== gs.x || y !== gs.y) { gs = { x, y }; if (o.onStick) o.onStick(x, y, Math.min(1, Math.hypot(x, y))); }
    const rx = dz(gp.axes[2] || 0), ry = dz(gp.axes[3] || 0); const sp = o.gpLook || 18;
    if ((rx || ry) && o.onLook) o.onLook(rx * Math.abs(rx) * sp, ry * Math.abs(ry) * sp);
    for (const b of o.buttons || []) {
      if (!b || b.gp === undefined) continue;
      const down = [].concat(b.gp).some(pressed); if (down === !!prev[b.id]) continue; prev[b.id] = down;
      const btn = buttons.get(b.id);
      if (b.toggle) { if (down) { const on = btn ? !btn.classList.contains('on') : !prev['~' + b.id]; prev['~' + b.id] = on; if (btn) btn.classList.toggle('on', on); fire(b.id, on); } }
      else fire(b.id, down);
    }
  }
  const startGp = () => { if (!raf) raf = requestAnimationFrame(poll); };
  try { if (navigator.getGamepads && [...navigator.getGamepads()].some((p) => p && p.connected)) startGp(); } catch {}
  addEventListener('gamepadconnected', startGp); off.push(() => removeEventListener('gamepadconnected', startGp));

  return {
    el, touch,
    get shown() { return touch && shown; },
    // reflect a state changed elsewhere (keyboard, game rules) on a toggle button
    set(id, on) { const b = buttons.get(id); if (b && b.classList.contains('on') !== !!on) b.classList.toggle('on', !!on); prev['~' + id] = !!on; },
    // hide a button that makes no sense right now (e.g. build pieces outside build mode)
    show(id, on) { const b = buttons.get(id); if (b) b.classList.toggle('gone', !on); },
    // overlays of the game (menus, end screen) take the touches while open
    suspend(on) { if (el.classList.contains('off') !== !!on) el.classList.toggle('off', !!on); },
    destroy() { cancelAnimationFrame(raf); raf = 0; off.forEach((f) => f()); el.remove(); },
  };
}
