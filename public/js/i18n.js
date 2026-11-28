// English text is the key. Spanish lives in es.js (bundled); Português, Français, Deutsch and Italiano are loaded on demand
// from /js/lang/<code>.json ({ English text: translation }). Missing keys simply fall back to English.
// 16.11: the packs used to be index → text against keys.json; that list was regenerated without the packs, which put
// almost every German, French, Italian and Portuguese string in the wrong place. Keyed by the English text, a pack
// can no longer drift.
// 16.11: Spanish is loaded only by those who use it (150 KB compressed that everyone else downloaded for nothing).
let ES = null;
const loadES = () => (ES ? Promise.resolve(ES) : import('./es.js').then((m) => (ES = m.default)));
export const LANGS = [['en', 'English', '🇬🇧'], ['es', 'Español', '🇪🇸'], ['pt', 'Português', '🇧🇷'], ['fr', 'Français', '🇫🇷'], ['de', 'Deutsch', '🇩🇪'], ['it', 'Italiano', '🇮🇹']];
const CODES = LANGS.map((l) => l[0]);
let lang = 'en'; let dict = null;
export function t(s, vars) {
  let r = dict !== null && Object.prototype.hasOwnProperty.call(dict, s) ? dict[s] : s;
  if (vars) r = r.replace(/\{(\w+)\}/g, (_, k) => (vars[k] === undefined ? '' : vars[k]));
  return r;
}
export const getLang = () => lang;
export const langName = (l = lang) => (LANGS.find((x) => x[0] === l) || LANGS[0])[1];
const norm = (l) => { l = String(l || '').toLowerCase().slice(0, 2); return CODES.includes(l) ? l : 'en'; };
function commit(l) { lang = l; document.documentElement.lang = l; try { localStorage.setItem('nbx.lang', l); } catch {} }
// Load a language pack and switch to it (Spanish is instant; the others are fetched once).
export async function loadLang(l) {
  l = norm(l);
  if (l === 'en') dict = null;
  else if (l === 'es') { try { dict = await loadES(); } catch { dict = null; l = 'en'; } }
  else {
    try {
      const vals = await fetch(`/js/lang/${l}.json`).then((r) => r.json());
      const d = Object.create(null); for (const k of Object.keys(vals)) if (typeof vals[k] === 'string') d[k] = vals[k];
      dict = d;
    } catch { dict = null; l = 'en'; }
  }
  commit(l); return l;
}
// Synchronous switch for code paths that reload the page right after (the pack is fetched on the next boot).
export function setLang(l) { l = norm(l); if (l === 'en') dict = null; else if (l === 'es') { dict = ES; if (!ES) loadES().then((d) => { if (lang === 'es') dict = d; }).catch(() => {}); } commit(l); }
export function detectLang() {
  try { const s = localStorage.getItem('nbx.lang'); if (s) return norm(s); } catch {}
  return norm(navigator.language || 'en');
}
// Bilingual data pairs [en, es] coming from older catalogs: Spanish uses the pair, other languages translate the English text.
export const pick2 = (pair) => (Array.isArray(pair) ? (lang === 'es' ? pair[1] : t(pair[0])) : pair);
export const locale = () => ({ en: 'en-US', es: 'es-ES', pt: 'pt-BR', fr: 'fr-FR', de: 'de-DE', it: 'it-IT' }[lang] || 'en-US');
