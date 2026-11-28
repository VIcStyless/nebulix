// Nebulix Beat Maker (16.11) — a step sequencer in the browser: eight drum voices and a bass synth, all synthesised
// with Web Audio (no samples), 16 or 32 steps, four patterns that can play as a chain, tempo, swing, volume and mute
// per track, starter beats; export the loop as a WAV file (rendered offline, so it is exact) or save it to Drive
// (.nbxbeat). The work in progress stays on this device. #/beats
import { h, mount, ls, download, pickFile, readFile } from '../util.js';
import { t } from '../i18n.js';
import { api } from '../api.js';
import { icon } from '../icons.js';
import { toast, toastErr, modal } from '../ui.js';
import { encodeWav } from './audio.js';

const DRUMS = [['kick', 'Kick drum'], ['snare', 'Snare'], ['clap', 'Clap'], ['chat', 'Closed hi-hat'], ['ohat', 'Open hi-hat'], ['tom', 'Tom'], ['rim', 'Rim'], ['bell', 'Cowbell']];
const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const NT = DRUMS.length; const BASS = NT; // track index of the bass (volume / mute arrays have NT + 1 entries)
const PATS = ['A', 'B', 'C', 'D'];

// ---------- voices: (ctx, out, time, volume) — the same code plays live and renders the WAV ----------
const noiseOf = new WeakMap();
function noise(ac) { let b = noiseOf.get(ac); if (!b) { b = ac.createBuffer(1, ac.sampleRate, ac.sampleRate); const d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; noiseOf.set(ac, b); } return b; }
function env(ac, out, t0, peak, dur, attack = 0.002) { const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + attack); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur); g.connect(out); return g; }
function noiseHit(ac, out, t0, v, dur, type, freq, q = 0.8) { const s = ac.createBufferSource(); s.buffer = noise(ac); const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; s.connect(f); f.connect(env(ac, out, t0, v, dur)); s.start(t0); s.stop(t0 + dur + 0.02); }
function tone(ac, out, t0, v, dur, type, f0, f1, fdur) { const o = ac.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t0); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t0 + (fdur || dur)); o.connect(env(ac, out, t0, v, dur)); o.start(t0); o.stop(t0 + dur + 0.02); }
export const VOICE = {
  kick: (ac, out, t0, v) => { tone(ac, out, t0, v * 1.1, 0.42, 'sine', 155, 42, 0.13); tone(ac, out, t0, v * 0.25, 0.02, 'square', 900, 300, 0.02); },
  snare: (ac, out, t0, v) => { noiseHit(ac, out, t0, v * 0.6, 0.2, 'highpass', 1200); tone(ac, out, t0, v * 0.45, 0.11, 'triangle', 190, 160); },
  clap: (ac, out, t0, v) => { for (const d of [0, 0.011, 0.023]) noiseHit(ac, out, t0 + d, v * 0.55, d === 0.023 ? 0.17 : 0.012, 'bandpass', 1500, 1.2); },
  chat: (ac, out, t0, v) => noiseHit(ac, out, t0, v * 0.32, 0.045, 'highpass', 7600),
  ohat: (ac, out, t0, v) => noiseHit(ac, out, t0, v * 0.28, 0.32, 'highpass', 7000),
  tom: (ac, out, t0, v) => tone(ac, out, t0, v * 0.8, 0.3, 'sine', 230, 110, 0.22),
  rim: (ac, out, t0, v) => { tone(ac, out, t0, v * 0.4, 0.03, 'triangle', 820); noiseHit(ac, out, t0, v * 0.25, 0.02, 'bandpass', 2600, 2); },
  bell: (ac, out, t0, v) => { const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 800; f.Q.value = 1.4; f.connect(out); tone(ac, f, t0, v * 0.5, 0.26, 'square', 540); tone(ac, f, t0, v * 0.5, 0.26, 'square', 800); },
};
function bassNote(ac, out, t0, v, note, octave, wave, cutoff, len) {
  const fr = 32.703 * Math.pow(2, octave - 1 + note / 12); const o = ac.createOscillator(); o.type = wave; o.frequency.setValueAtTime(fr, t0);
  const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 6; f.frequency.setValueAtTime(cutoff * 2.2, t0); f.frequency.exponentialRampToValueAtTime(Math.max(60, cutoff * 0.5), t0 + len * 0.9);
  const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(v * 0.5, t0 + 0.006); g.gain.setValueAtTime(v * 0.5, t0 + len * 0.7); g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
  o.connect(f); f.connect(g); g.connect(out); o.start(t0); o.stop(t0 + len + 0.02);
}

// ---------- starter beats (16 steps): which steps each drum plays, and bass notes (step: semitone) ----------
const S = (...steps) => steps;
const PRESETS = [
  { n: 'Four on the floor', bpm: 124, sw: 0, d: { kick: S(0, 4, 8, 12), clap: S(4, 12), chat: S(2, 6, 10, 14), ohat: S(14), rim: S(7) }, b: { 0: 0, 3: 0, 6: 7, 8: 0, 11: 3, 14: 5 } },
  { n: 'Boom bap', bpm: 90, sw: 0.18, d: { kick: S(0, 7, 10), snare: S(4, 12), chat: S(0, 2, 4, 6, 8, 10, 12, 14), ohat: S(15) }, b: { 0: 0, 7: 0, 10: 10 } },
  { n: 'Trap', bpm: 140, sw: 0, d: { kick: S(0, 6, 11), clap: S(8), snare: S(8), chat: S(0, 2, 4, 6, 7, 8, 10, 12, 13, 14, 15), ohat: S(5) }, b: { 0: 0, 6: 0, 11: 3 } },
  { n: 'Dembow', bpm: 96, sw: 0, d: { kick: S(0, 4, 8, 12), snare: S(3, 6, 11, 14), chat: S(0, 2, 4, 6, 8, 10, 12, 14), rim: S(7, 15) }, b: { 0: 0, 4: 0, 8: 5, 12: 7 } },
  { n: 'Breakbeat', bpm: 132, sw: 0.08, d: { kick: S(0, 2, 10), snare: S(4, 12), chat: S(0, 2, 4, 6, 8, 10, 12, 14), tom: S(14), ohat: S(6) }, b: { 0: 0, 2: 0, 10: 7, 13: 5 } },
];

const emptyPat = () => ({ d: DRUMS.map(() => Array(32).fill(false)), b: Array(32).fill(-1) });
function fromPreset(p) { const pat = emptyPat(); DRUMS.forEach(([id], i) => { for (const s of p.d[id] || []) { pat.d[i][s] = true; pat.d[i][s + 16] = true; } }); for (const [s, n] of Object.entries(p.b)) { pat.b[+s] = n; pat.b[+s + 16] = n; } return pat; }
export function toProject(st) {
  return { app: 'nebulix-beats', v: 1, name: st.name, bpm: st.bpm, swing: st.swing, steps: st.steps, chain: st.chain, vol: st.vol, mute: st.mute, wave: st.wave, cutoff: st.cutoff, octave: st.octave,
    patterns: st.patterns.map((p) => ({ d: p.d.map((r) => r.map((x) => (x ? '1' : '0')).join('')), b: p.b.slice() })) };
}
export function fromProject(j) {
  if (!j || j.app !== 'nebulix-beats' || !Array.isArray(j.patterns)) throw new Error(t('That is not a Beat Maker project'));
  const num = (v, a, b, d) => (Number.isFinite(+v) ? Math.max(a, Math.min(b, +v)) : d);
  return {
    name: String(j.name || '').slice(0, 60), bpm: num(j.bpm, 50, 220, 120), swing: num(j.swing, 0, 0.5, 0), steps: j.steps === 32 ? 32 : 16, chain: !!j.chain,
    vol: Array.from({ length: NT + 1 }, (_, i) => num((j.vol || [])[i], 0, 1, 0.8)), mute: Array.from({ length: NT + 1 }, (_, i) => !!(j.mute || [])[i]),
    wave: ['sawtooth', 'square', 'triangle'].includes(j.wave) ? j.wave : 'sawtooth', cutoff: num(j.cutoff, 120, 6000, 900), octave: num(j.octave, 1, 4, 2) | 0,
    patterns: PATS.map((_, k) => { const p = j.patterns[k] || {}; const out = emptyPat(); (p.d || []).slice(0, NT).forEach((r, i) => { for (let s = 0; s < 32; s++) out.d[i][s] = String(r)[s] === '1'; }); (p.b || []).slice(0, 32).forEach((n, s) => { out.b[s] = Number.isInteger(n) && n >= 0 && n < 12 ? n : -1; }); return out; }),
  };
}

export default {
  full: true,
  title: () => t('Beat Maker'),
  async mount(root) {
    const AC = window.AudioContext || window.webkitAudioContext;
    let st = { name: t('My beat'), bpm: 120, swing: 0, steps: 16, chain: false, vol: Array(NT + 1).fill(0.8), mute: Array(NT + 1).fill(false), wave: 'sawtooth', cutoff: 900, octave: 2, patterns: PATS.map(() => emptyPat()) };
    const d0 = ls('beats.draft'); if (d0) { try { st = fromProject(d0); } catch {} } else { const p = fromPreset(PRESETS[0]); st.patterns[0] = p; st.bpm = PRESETS[0].bpm; }
    let pat = 0; let ac = null; let master = null; let playing = false; let step = 0; let playPat = 0; let nextT = 0; let timer = 0; let raf = 0; const queue = []; let shown = -1;

    function audio() {
      if (!ac) { ac = new AC(); const comp = ac.createDynamicsCompressor(); comp.threshold.value = -10; comp.ratio.value = 4; master = ac.createGain(); master.gain.value = 0.9; master.connect(comp); comp.connect(ac.destination); }
      if (ac.state === 'suspended') ac.resume(); return ac;
    }
    const sixteenth = () => 60 / st.bpm / 4;
    function playStep(ctx, out, p, s, t0) {
      const P = st.patterns[p];
      DRUMS.forEach(([id], i) => { if (P.d[i][s] && !st.mute[i]) VOICE[id](ctx, out, t0, st.vol[i]); });
      const n = P.b[s]; if (n >= 0 && !st.mute[BASS]) bassNote(ctx, out, t0, st.vol[BASS], n, st.octave, st.wave, st.cutoff, sixteenth() * 0.95);
    }
    const nextPat = (p) => { if (!st.chain) return p; for (let k = 1; k <= PATS.length; k++) { const q = (p + k) % PATS.length; if (st.patterns[q].d.some((r) => r.slice(0, st.steps).some(Boolean)) || st.patterns[q].b.slice(0, st.steps).some((n) => n >= 0)) return q; } return p; };
    function schedule() {
      while (nextT < ac.currentTime + 0.12) {
        playStep(ac, master, playPat, step, nextT); queue.push([nextT, playPat, step]);
        nextT += sixteenth() * (step % 2 === 0 ? 1 + st.swing : 1 - st.swing);
        step = (step + 1) % st.steps; if (step === 0) playPat = nextPat(playPat);
      }
    }
    function play() { if (playing) return; audio(); playing = true; step = 0; playPat = pat; nextT = ac.currentTime + 0.06; schedule(); timer = setInterval(schedule, 25); raf = requestAnimationFrame(frame); paintBar(); }
    function stop() { playing = false; clearInterval(timer); cancelAnimationFrame(raf); queue.length = 0; shown = -1; paintHead(); paintBar(); }
    function frame() { raf = requestAnimationFrame(frame); let cur = null; while (queue.length && queue[0][0] <= ac.currentTime) cur = queue.shift(); if (cur) { if (cur[1] !== pat) { pat = cur[1]; paintAll(); } if (cur[2] !== shown) { shown = cur[2]; paintHead(); } } }

    // ---------- offline render → WAV ----------
    async function renderWav(loops = 2) {
      const order = []; let p = pat; for (let k = 0; k < loops; k++) { order.push(p); p = nextPat(p); }
      const sw = (i) => sixteenth() * (i % 2 === 0 ? 1 + st.swing : 1 - st.swing); let len = 0; for (let i = 0; i < st.steps; i++) len += sw(i);
      const rate = 44100; const total = len * order.length + 1.2; const oc = new OfflineAudioContext(2, Math.ceil(total * rate), rate);
      const comp = oc.createDynamicsCompressor(); comp.threshold.value = -10; comp.ratio.value = 4; const g = oc.createGain(); g.gain.value = 0.9; g.connect(comp); comp.connect(oc.destination);
      let tt = 0.02; for (const q of order) for (let i = 0; i < st.steps; i++) { playStep(oc, g, q, i, tt); tt += sw(i); }
      const buf = await oc.startRendering(); return encodeWav([buf.getChannelData(0), buf.getChannelData(1)], rate);
    }
    const fileName = (ext) => (st.name.trim() || 'beat').replace(/[\\/:*?"<>|]+/g, '').slice(0, 60) + '.' + ext;
    async function exportDialog() {
      const loops = h('select.select', [1, 2, 4, 8].map((n) => h('option', { value: n, selected: n === (st.chain ? 4 : 2) }, t('{n}× the loop', { n }))));
      const go = async (drive) => { try { busyEl.hidden = false; const blob = await renderWav(Number(loops.value)); if (drive) { await api.put('/api/drive/upload?name=' + encodeURIComponent(fileName('wav')), blob, { type: 'audio/wav' }); toast(t('Saved to Drive'), 'good'); } else download(fileName('wav'), blob, 'audio/wav'); } catch (e) { toastErr(e); } finally { busyEl.hidden = true; } };
      const busyEl = h('p.muted', { hidden: true }, t('Rendering…'));
      modal({ title: t('Export as WAV'), body: h('div.col', { style: 'gap:10px' }, h('label.row', { style: 'gap:8px;align-items:center' }, h('span', t('Length')), loops), st.chain ? h('p.tiny.muted', t('The chain plays the patterns that have notes, in order.')) : null, h('div.row', { style: 'gap:8px;flex-wrap:wrap' }, h('button.btn.primary', { onClick: () => go(false) }, icon('download', 14), t('Download WAV')), h('button.btn', { onClick: () => go(true) }, icon('upload', 14), t('WAV to Drive'))), busyEl), actions: [{ label: t('Close') }] });
    }
    async function saveDrive() { try { await api.put('/api/drive/upload?name=' + encodeURIComponent(fileName('nbxbeat')), new Blob([JSON.stringify(toProject(st))], { type: 'application/json' }), { type: 'application/json' }); toast(t('Saved to Drive'), 'good'); } catch (e) { toastErr(e); } }
    function load(n) { stop(); st = n; pat = 0; paintAll(); changed(); }
    async function openDrive() {
      let items = []; try { items = (await api.get('/api/drive/list?view=recent')).items.filter((x) => /\.nbxbeat$/i.test(x.name)); } catch (e) { return toastErr(e); }
      const m = modal({ title: t('Open from Drive'), body: items.length ? h('div.col', { style: 'gap:6px' }, items.map((x) => h('button.btn', { type: 'button', onClick: async () => { try { load(fromProject(await (await fetch(x.url)).json())); m.close(); } catch (e) { toastErr(e); } } }, x.name))) : h('p.muted', t('No saved beats yet.')), actions: [{ label: t('Close') }] });
    }
    async function openDevice() { const f = await pickFile('.nbxbeat,application/json'); if (!f) return; try { load(fromProject(JSON.parse(await readFile(f)))); } catch (e) { toastErr(e); } }
    let saveT = 0; function changed() { clearTimeout(saveT); saveT = setTimeout(() => { try { ls('beats.draft', toProject(st)); } catch {} }, 800); }

    // ---------- UI ----------
    const barEl = h('div.bm-bar'); const gridEl = h('div.bm-grid'); const bassEl = h('div.bm-bass');
    const cells = []; // [track][step] → button (drums), bass: [note][step]
    function paintBar() {
      const bpm = h('input.input.bm-num', { type: 'number', min: 50, max: 220, value: st.bpm, 'aria-label': t('Tempo'), onChange: (e) => { st.bpm = Math.max(50, Math.min(220, Number(e.target.value) || 120)); e.target.value = st.bpm; changed(); } });
      mount(barEl,
        h('input.input.bm-title', { value: st.name, maxlength: 60, 'aria-label': t('Name'), onInput: (e) => { st.name = e.target.value; changed(); } }),
        h('button.btn.bm-play' + (playing ? '.danger' : '.primary'), { onClick: () => (playing ? stop() : play()), title: t('Play') + ' / ' + t('Stop') + ' (Space)' }, icon(playing ? 'pause' : 'play', 16), playing ? t('Stop') : t('Play')),
        h('label.bm-f', h('span', 'BPM'), bpm),
        h('label.bm-f', h('span', t('Swing')), h('input', { type: 'range', min: 0, max: 50, value: Math.round(st.swing * 100), 'aria-label': t('Swing'), onInput: (e) => { st.swing = Number(e.target.value) / 100; changed(); } })),
        h('div.seg.bm-seg', [16, 32].map((n) => h('button' + (st.steps === n ? '.on' : ''), { type: 'button', onClick: () => { st.steps = n; paintAll(); changed(); } }, t('{n} steps', { n })))),
        h('div.seg.bm-seg', PATS.map((p, i) => h('button' + (pat === i ? '.on' : ''), { type: 'button', title: t('Pattern {p}', { p }) + ' (' + (i + 1) + ')', onClick: () => { pat = i; if (playing) playPat = i; paintAll(); } }, p))),
        h('label.bm-chk', h('input', { type: 'checkbox', checked: st.chain, onChange: (e) => { st.chain = e.target.checked; changed(); } }), t('Chain A→D')),
        h('select.select.bm-preset', { 'aria-label': t('Starter beats'), onChange: (e) => { const p = PRESETS[Number(e.target.value)]; if (!p) return; st.patterns[pat] = fromPreset(p); st.bpm = p.bpm; st.swing = p.sw; e.target.value = ''; paintAll(); changed(); } }, h('option', { value: '' }, t('Starter beats…')), PRESETS.map((p, i) => h('option', { value: i }, t(p.n)))),
        h('button.btn.sm.ghost', { onClick: () => { st.patterns[pat] = emptyPat(); paintAll(); changed(); } }, icon('trash', 14), t('Clear')),
        h('button.btn.sm.ghost', { onClick: () => { st.patterns[(pat + 1) % 4] = JSON.parse(JSON.stringify(st.patterns[pat])); pat = (pat + 1) % 4; paintAll(); changed(); }, title: t('Copy this pattern to the next one') }, icon('copy', 14), t('Copy →')),
        h('span.grow'),
        h('button.btn.sm', { onClick: openDevice }, icon('folder', 14), t('Open')), h('button.btn.sm', { onClick: openDrive }, icon('layers', 14), 'Drive'),
        h('button.btn.sm', { onClick: saveDrive }, icon('upload', 14), t('Save to Drive')), h('button.btn.sm.primary', { onClick: exportDialog }, icon('download', 14), 'WAV'));
    }
    let paint = null; // drag-painting with a mouse: the value the first cell got
    const stepsRow = (track, getOn, set, preview) => {
      const row = h('div.bm-steps'); cells[track] = [];
      for (let s = 0; s < st.steps; s++) {
        const b = h('button.bm-cell' + (getOn(s) ? '.on' : '') + (s % 4 === 0 ? '.beat' : ''), { type: 'button', 'aria-label': t('Step {n}', { n: s + 1 }), 'aria-pressed': String(getOn(s)) });
        // a mouse toggles on press and can paint across cells; touch toggles on tap, so scrolling the grid sideways never
        // changes it
        const toggle = () => { const v = !getOn(s); set(s, v); if (v && !playing) preview(); paintCell(b, v); changed(); return v; };
        let mouse = false;
        b.addEventListener('pointerdown', (e) => { mouse = e.pointerType === 'mouse'; if (mouse) paint = { v: toggle(), set, getOn, paintCell }; });
        b.addEventListener('click', () => { if (mouse) { mouse = false; return; } toggle(); });
        b.addEventListener('pointerenter', () => { if (paint && paint.set === set && getOn(s) !== paint.v) { set(s, paint.v); paintCell(b, paint.v); changed(); } });
        cells[track][s] = b; row.append(b);
      }
      return row;
    };
    const paintCell = (b, on) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); };
    function paintGrid() {
      const P = st.patterns[pat];
      mount(gridEl, DRUMS.map(([id, label], i) => h('div.bm-row',
        h('div.bm-head', h('button.bm-name', { type: 'button', title: t('Preview sound'), onClick: () => { const a = audio(); VOICE[id](a, master, a.currentTime + 0.01, st.vol[i]); } }, t(label)),
          h('button.bm-mute' + (st.mute[i] ? '.on' : ''), { type: 'button', title: t('Mute'), 'aria-label': t('Mute') + ' ' + t(label), onClick: (e) => { st.mute[i] = !st.mute[i]; e.currentTarget.classList.toggle('on', st.mute[i]); changed(); } }, 'M'),
          h('input.bm-vol', { type: 'range', min: 0, max: 100, value: Math.round(st.vol[i] * 100), 'aria-label': t('Volume') + ' ' + t(label), onInput: (e) => { st.vol[i] = Number(e.target.value) / 100; changed(); } })),
        stepsRow(i, (s) => P.d[i][s], (s, v) => { P.d[i][s] = v; }, () => { const a = audio(); VOICE[id](a, master, a.currentTime + 0.01, st.vol[i]); }))));
    }
    function paintBass() {
      const P = st.patterns[pat];
      const head = h('div.bm-bhead', h('b', t('Bass')),
        h('select.select', { 'aria-label': t('Waveform'), onChange: (e) => { st.wave = e.target.value; changed(); } }, [['sawtooth', 'Saw'], ['square', 'Square'], ['triangle', 'Triangle']].map(([v, l]) => h('option', { value: v, selected: st.wave === v }, t(l)))),
        h('label.bm-f', h('span', t('Filter')), h('input', { type: 'range', min: 120, max: 4000, value: st.cutoff, 'aria-label': t('Filter'), onInput: (e) => { st.cutoff = Number(e.target.value); changed(); } })),
        h('label.bm-f', h('span', t('Octave')), h('select.select', { onChange: (e) => { st.octave = Number(e.target.value); changed(); } }, [1, 2, 3, 4].map((o) => h('option', { value: o, selected: st.octave === o }, String(o))))),
        h('button.bm-mute' + (st.mute[BASS] ? '.on' : ''), { type: 'button', title: t('Mute'), 'aria-label': t('Mute') + ' ' + t('Bass'), onClick: (e) => { st.mute[BASS] = !st.mute[BASS]; e.currentTarget.classList.toggle('on', st.mute[BASS]); changed(); } }, 'M'),
        h('input.bm-vol', { type: 'range', min: 0, max: 100, value: Math.round(st.vol[BASS] * 100), 'aria-label': t('Volume') + ' ' + t('Bass'), onInput: (e) => { st.vol[BASS] = Number(e.target.value) / 100; changed(); } }),
        h('span.tiny.muted', t('One note per step. Tap again to remove it.')));
      const rows = NOTES.map((nm, ni) => 11 - ni).map((n) => h('div.bm-row.bm-nrow' + (NOTES[n].includes('#') ? '.sharp' : ''),
        h('div.bm-head.bm-key', h('button.bm-name', { type: 'button', onClick: () => { const a = audio(); bassNote(a, master, a.currentTime + 0.01, st.vol[BASS], n, st.octave, st.wave, st.cutoff, 0.3); } }, NOTES[n] + st.octave)),
        stepsRow(NT + 1 + n, (s) => P.b[s] === n, (s, v) => { P.b[s] = v ? n : -1; if (v) for (let m = 0; m < 12; m++) if (m !== n && cells[NT + 1 + m] && cells[NT + 1 + m][s]) paintCell(cells[NT + 1 + m][s], false); }, () => { const a = audio(); bassNote(a, master, a.currentTime + 0.01, st.vol[BASS], n, st.octave, st.wave, st.cutoff, 0.25); })));
      mount(bassEl, head, h('div.bm-roll', rows));
    }
    function paintHead() { for (const row of cells) if (row) row.forEach((b, s) => b.classList.toggle('now', s === shown && playPat === pat)); }
    function paintAll() { cells.length = 0; paintBar(); paintGrid(); paintBass(); paintHead(); }
    const up = () => { paint = null; }; document.addEventListener('pointerup', up);

    mount(root, h('div.bm', barEl, h('div.bm-scroll', gridEl, bassEl)));
    paintAll();
    const onKey = (e) => {
      if (!root.isConnected || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '') || document.querySelector('.modal') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ') { e.preventDefault(); playing ? stop() : play(); } else if (/^[1-4]$/.test(e.key)) { pat = Number(e.key) - 1; if (playing) playPat = pat; paintAll(); }
    };
    document.addEventListener('keydown', onKey);
    window.__nbxBeats = { get state() { return { playing, pat, steps: st.steps, bpm: st.bpm, hits: st.patterns[pat].d.map((r) => r.slice(0, st.steps).filter(Boolean).length) }; }, renderWav, project: () => toProject(st) }; // used by tests
    return () => { stop(); document.removeEventListener('keydown', onKey); document.removeEventListener('pointerup', up); clearTimeout(saveT); try { ls('beats.draft', toProject(st)); } catch {} if (ac) ac.close().catch(() => {}); delete window.__nbxBeats; };
  },
};
