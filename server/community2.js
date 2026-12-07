'use strict';
// Nebulix 16.12 — Community+: channel categories and channel types, add-on bots (suggestions, counting, starboard,
// trivia), your own bots (Bot API with a token) and webhooks (Discord-compatible), tickets with types, questions,
// claiming and ratings, importing a server from Discord (template link or exported JSON) and moderator applications.
const crypto = require('crypto');
const { S, hub, publicUser } = require('./state');
const P = require('./perms');
const { HttpError, rid, sha256, now } = require('./util');

const CM = () => require('./community');
const chat = () => require('./routes/chat').internals;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f‪-‮⁦-⁩]/g, '').trim().slice(0, n);
const T = (sv, en, es) => (CM().cfgOf(sv).lang === 'en' ? en : es);
const chIn = (sv, id) => (id && sv.channels.includes(id) && S.channels[id]) || null;
const nameOf = (uid) => { const u = S.users[uid]; return u ? u.displayName || u.username : '?'; };
const MAX_CHANNELS = 80;
const KINDS = ['text', 'announce', 'rules', 'voice', 'suggest', 'count', 'star', 'media'];
const EMOJI1 = /^(\p{Extended_Pictographic}(?:‍\p{Extended_Pictographic}|️|\p{Emoji_Modifier})*)/u;

// ---------------- posting as any bot identity ----------------
// b = { n: name, i: emoji icon, k: 'app' | 'hook' | 'imp' | 'addon' }
function postAs(sv, ch, b, text, extra = {}) {
  if (!ch || !S.channels[ch.id]) return null;
  const { logOf, pubMsg } = chat();
  const msg = Object.assign({ id: require('./util').msgId(), a: 'bot', c: clean(text, 2000), t: now(), b }, extra);
  const log = logOf(ch.id); log.push(msg); if (log.length > 5000) log.splice(0, 500); S.store.touchLog('c_' + ch.id);
  const pm = pubMsg(msg, ch.id);
  hub.pushMany(P.viewersOf(P.ensureRoles(sv), ch), { t: 'msg', ch: ch.id, sv: sv.id, m: pm, u: null });
  return pm;
}
function editMsg(sv, ch, m) { S.store.touchLog('c_' + ch.id); hub.pushMany(P.viewersOf(sv, ch), { t: 'msg_edit', ch: ch.id, id: m.id, c: m.c, e: m.e || 0, em: m.em || null, bt: m.bt || null }); }
const pushServer = (sv) => hub.pushMany(Object.keys(sv.members), { t: 'server', id: sv.id });

// ---------------- channel names, categories and types ----------------
function slug(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
}
// "📢│anuncios" → { emoji: '📢', name: 'anuncios' }
function splitName(raw, fallback) {
  let s = String(raw || '').trim(); let emoji = '';
  const m = EMOJI1.exec(s); if (m) { emoji = m[1]; s = s.slice(m[1].length); }
  if (!emoji) { const m2 = /(\p{Extended_Pictographic}(?:‍\p{Extended_Pictographic}|️|\p{Emoji_Modifier})*)/u.exec(s); if (m2) emoji = m2[1]; }
  s = s.replace(/\p{Extended_Pictographic}|‍|️|\p{Emoji_Modifier}/gu, '').replace(/[│|・•·┃]/g, ' ');
  const name = slug(s) || slug(fallback) || 'canal';
  return { emoji, name: name.length < 2 ? name + '-1' : name };
}
const cats = (sv) => (sv.cats = Array.isArray(sv.cats) ? sv.cats : []);
function addCat(sv, name) { if (cats(sv).length >= 20) throw new HttpError(400, 'too_many', 'Up to 20 categories'); const c = { id: 'k' + rid(5), name: clean(name, 32) || 'Category' }; sv.cats.push(c); S.store.touch('servers'); return c; }
function catByName(sv, name) { const low = String(name).toLowerCase(); return cats(sv).find((c) => c.name.toLowerCase() === low) || addCat(sv, name); }
function applyKind(ch, kind) {
  if (!KINDS.includes(kind)) throw new HttpError(400, 'bad_kind', 'Unknown channel type');
  ch.kind = kind;
  if (kind === 'announce' || kind === 'rules') ch.readOnly = true;
}
function setChannelMeta(sv, ch, b) {
  if (b.kind !== undefined) applyKind(ch, String(b.kind));
  if (b.emoji !== undefined) { const e = String(b.emoji || '').trim(); ch.emoji = e && EMOJI1.test(e) ? EMOJI1.exec(e)[1] : ''; }
  if (b.cat !== undefined) ch.cat = b.cat && cats(sv).some((c) => c.id === b.cat) ? b.cat : '';
  if (b.name !== undefined && !ch.ticket) { const n = slug(b.name); if (n.length >= 2) ch.name = n; }
}
// full reorder from the layout editor: cats = [{id, name}], order = [{id, cat}]
function setLayout(sv, b) {
  if (Array.isArray(b.cats)) {
    const keep = new Map(cats(sv).map((c) => [c.id, c]));
    sv.cats = b.cats.slice(0, 20).map((c) => { const old = keep.get(c.id); const name = clean(c.name, 32); if (old) { if (name) old.name = name; old.collapsed = !!c.collapsed; return old; } return { id: 'k' + rid(5), name: name || 'Category', _tmp: c.id }; });
  }
  const tmp = new Map(sv.cats.filter((c) => c._tmp).map((c) => [c._tmp, c.id])); sv.cats.forEach((c) => delete c._tmp);
  if (Array.isArray(b.order)) {
    const ids = b.order.map((x) => x && x.id).filter((id) => sv.channels.includes(id));
    if (new Set(ids).size === ids.length) {
      for (const x of b.order) { const ch = S.channels[x.id]; if (!ch || ch.serverId !== sv.id) continue; const cid = tmp.get(x.cat) || x.cat; ch.cat = cid && sv.cats.some((c) => c.id === cid) ? cid : ''; }
      sv.channels = ids.concat(sv.channels.filter((id) => !ids.includes(id)));
    }
  }
  for (const id of sv.channels) { const ch = S.channels[id]; if (ch && ch.cat && !sv.cats.some((c) => c.id === ch.cat)) ch.cat = ''; }
  S.store.touch('servers'); S.store.touch('channels');
}
function newChannel(sv, name, topic, extra = {}) {
  if (sv.channels.length >= MAX_CHANNELS) throw new HttpError(400, 'too_many', `Up to ${MAX_CHANNELS} channels`);
  return chat().createChannel(sv, name, clean(topic, 120), extra);
}

// ---------------- add-on bots ----------------
const ADDONS = {
  suggest: { n: 'Sugerencias', i: '💡', ch: ['sugerencias', 'suggestions'], kind: 'suggest' },
  count: { n: 'Contador', i: '🔢', ch: ['contar', 'counting'], kind: 'count' },
  star: { n: 'Starboard', i: '⭐', ch: ['destacados', 'starboard'], kind: 'star' },
  trivia: { n: 'Trivia', i: '🧠' },
};
const addonsOf = (sv) => (sv.addons = sv.addons && typeof sv.addons === 'object' ? sv.addons : {});
const addonOn = (sv, k) => !!(addonsOf(sv)[k] && addonsOf(sv)[k].on);
const addonId = (k) => ({ n: ADDONS[k].n, i: ADDONS[k].i, k: 'addon' });
function setAddon(sv, k, b) {
  if (!ADDONS[k]) throw new HttpError(404, 'no_addon', 'Unknown bot');
  const a = addonsOf(sv)[k] = Object.assign({ on: false }, addonsOf(sv)[k]);
  if (b.on !== undefined) a.on = !!b.on;
  if (k === 'star') { if (b.n !== undefined) a.n = Math.max(1, Math.min(50, Math.trunc(b.n) || 3)); if (b.emoji !== undefined && EMOJI1.test(String(b.emoji))) a.emoji = EMOJI1.exec(String(b.emoji))[1]; a.n = a.n || 3; a.emoji = a.emoji || '⭐'; }
  if (k === 'trivia' && b.xp !== undefined) a.xp = Math.max(0, Math.min(500, Math.trunc(b.xp) || 0));
  let made = null;
  if (a.on && ADDONS[k].kind && !sv.channels.some((id) => S.channels[id] && S.channels[id].kind === ADDONS[k].kind)) {
    const es = CM().cfgOf(sv).lang !== 'en'; const topic = { suggest: es ? 'Escribe aquí tus ideas: la comunidad vota con los botones' : 'Post your ideas here: the community votes with the buttons', count: es ? 'Contad del 1 en adelante, de uno en uno. ¡No falles!' : 'Count up from 1, one person at a time. Don’t break it!', star: es ? 'Los mensajes con más ⭐ del servidor' : 'The most ⭐ messages of the server' }[k];
    made = newChannel(sv, ADDONS[k].ch[es ? 0 : 1], topic, { kind: ADDONS[k].kind, readOnly: k === 'star', emoji: ADDONS[k].i, cat: catByName(sv, 'Bots').id });
  }
  S.store.touch('servers'); pushServer(sv);
  return { addons: addonsView(sv), channel: made ? made.id : null };
}
function addonsView(sv) { const a = addonsOf(sv); return Object.fromEntries(Object.entries(ADDONS).map(([k, d]) => [k, Object.assign({ name: d.n, icon: d.i, on: false }, a[k] || {}, { channel: d.kind ? (sv.channels.find((id) => S.channels[id] && S.channels[id].kind === d.kind) || null) : null })])); }

// Runs for every message before it is saved. Returns a result to send back instead of saving it, or null.
function beforeMessage(sv, ch, u, content, hasExtras) {
  if (ch.kind === 'count' && addonOn(sv, 'count')) {
    const st = ch.count = ch.count || { n: 0, last: '', best: 0 };
    const v = /^\d{1,9}$/.test(content.trim()) && !hasExtras ? Number(content.trim()) : NaN;
    if (Number.isNaN(v)) throw new HttpError(400, 'count_only', T(sv, 'Only numbers in this channel. Next: ' + (st.n + 1), 'En este canal solo números. Siguiente: ' + (st.n + 1)));
    if (v === st.n + 1 && st.last !== u.id) { st.n = v; st.last = u.id; if (v > st.best) st.best = v; S.store.touch('channels'); return { react: '✅' }; }
    const was = st.n; const twice = st.last === u.id && v === was + 1; st.n = 0; st.last = ''; S.store.touch('channels');
    return { react: '❌', after: () => postAs(sv, ch, addonId('count'), '', { em: { title: T(sv, '❌ Broken at ' + was, '❌ ¡Roto en el ' + was + '!'), color: '#ef4444', desc: T(sv, `@${u.username} ${twice ? 'counted twice in a row' : 'wrote ' + v + ' instead of ' + (was + 1)}. Start again from **1**. Record: **${st.best}**`, `@${u.username} ${twice ? 'ha contado dos veces seguidas' : 'ha escrito ' + v + ' en vez de ' + (was + 1)}. Volved a empezar desde **1**. Récord: **${st.best}**`) }, m: [u.id] }) };
  }
  if (ch.kind === 'suggest' && addonOn(sv, 'suggest') && content && !content.startsWith('/')) {
    return { message: suggestion(sv, ch, u, content) };
  }
  return null;
}
function suggestion(sv, ch, u, text) {
  const n = (addonsOf(sv).suggest.n = (addonsOf(sv).suggest.n || 0) + 1); S.store.touch('servers');
  return postAs(sv, ch, addonId('suggest'), '', { sg: { by: u.id, up: [], down: [], st: 'open', n }, em: sgEmbed(sv, { by: u.id, up: [], down: [], st: 'open', n }, clean(text, 1500)), bt: sgButtons(sv, { up: [], down: [], st: 'open' }) });
}
function sgEmbed(sv, sg, text) {
  const ST = { open: [T(sv, 'Open for votes', 'Abierta a votación'), '#f59e0b'], ok: [T(sv, '✅ Approved', '✅ Aprobada'), '#22c55e'], no: [T(sv, '❌ Rejected', '❌ Rechazada'), '#ef4444'] };
  return { title: `💡 ${T(sv, 'Suggestion', 'Sugerencia')} #${sg.n} · @${(S.users[sg.by] || {}).username || '?'}`, desc: text, color: ST[sg.st][1], fields: [[T(sv, 'Status', 'Estado'), ST[sg.st][0]], ['👍', String(sg.up.length)], ['👎', String(sg.down.length)]].concat(sg.note ? [[T(sv, 'Staff note', 'Nota del staff'), sg.note]] : []), thumb: sg.by };
}
const sgButtons = (sv, sg) => (sg.st === 'open' ? [{ id: 'sg_up', label: '👍 ' + sg.up.length, style: 'ghost' }, { id: 'sg_down', label: '👎 ' + sg.down.length, style: 'ghost' }, { id: 'sg_ok', label: T(sv, '✅ Approve', '✅ Aprobar'), style: 'primary' }, { id: 'sg_no', label: T(sv, '❌ Reject', '❌ Rechazar'), style: 'danger' }] : null);

// starboard: called after every reaction change
function onReaction(sv, ch, m) {
  const a = addonsOf(sv).star; if (!a || !a.on || ch.kind === 'star' || P.isPrivate(ch)) return;
  const emoji = a.emoji || '⭐'; const n = ((m.rx || {})[emoji] || []).length; if (n < (a.n || 3)) return;
  const sb = sv.channels.map((id) => S.channels[id]).find((c) => c && c.kind === 'star'); if (!sb) return;
  const { logOf } = chat(); const log = logOf(sb.id); const old = log.find((x) => x.sb === m.id);
  const fields = [[T(sv, 'Channel', 'Canal'), '#' + ch.name], [emoji, String(n)]];
  if (old) { old.em = Object.assign({}, old.em, { fields }); editMsg(sv, sb, old); return; }
  const author = m.a === 'bot' ? (m.b ? m.b.n : 'Bot') : nameOf(m.a);
  postAs(sv, sb, addonId('star'), '', { sb: m.id, em: { title: `${emoji} ${author}`, desc: clean(m.c || (m.at && m.at.length ? '🖼️' : '…'), 1500), color: '#facc15', fields, thumb: m.a !== 'bot' ? m.a : undefined }, at: (m.at || []).slice(0, 1) });
}

// trivia
const TRIVIA_CMDS = new Set(['trivia', 'suggest', 'sugerir']);
function isCommand(sv, content) {
  if (!/^\/[A-Za-z]{3,12}(\s|$)/.test(content)) return false;
  const name = content.slice(1).split(/\s/)[0].toLowerCase();
  return (name === 'trivia' && addonOn(sv, 'trivia')) || ((name === 'suggest' || name === 'sugerir') && addonOn(sv, 'suggest'));
}
function command(sv, ch, u, content) {
  const name = content.slice(1).split(/\s/)[0].toLowerCase(); const arg = content.slice(1 + name.length).trim();
  if (name === 'trivia') {
    const banks = require('./quiz').BANKS; const bank = banks.find((b) => b.id === arg.toLowerCase()) || banks[Math.floor(Math.random() * banks.length)];
    const q = bank.questions[Math.floor(Math.random() * bank.questions.length)];
    const order = q.a.map((_, i) => i).sort(() => Math.random() - 0.5);
    const msg = postAs(sv, ch, addonId('trivia'), '', { tv: { c: order.indexOf(q.c), out: [], won: '', a: order.map((i) => q.a[i]) }, cmd: { by: u.id, n: '/trivia' }, em: { title: `${bank.emoji} ${q.q}`, color: '#8b5cf6', desc: T(sv, 'First right answer wins XP. One try each!', '¡La primera respuesta correcta gana XP! Un intento por persona.'), footer: bank.title }, bt: order.map((i, k) => ({ id: 'tv:' + k, label: ['🅰️', '🅱️', '🅲', '🅳'][k] + ' ' + q.a[i], style: 'ghost' })) });
    return { command: true, message: msg };
  }
  if (!arg) return { command: true, ephemeral: T(sv, 'Use: /suggest your idea', 'Usa: /sugerir tu idea') };
  const sch = sv.channels.map((id) => S.channels[id]).find((c) => c && c.kind === 'suggest');
  if (!sch) return { command: true, ephemeral: T(sv, 'This server has no suggestions channel.', 'Este servidor no tiene canal de sugerencias.') };
  suggestion(sv, sch, u, arg);
  return { command: true, ephemeral: T(sv, `💡 Suggestion posted in #${sch.name}.`, `💡 Sugerencia publicada en #${sch.name}.`) };
}
const ADDON_HELP = [['/trivia [general|science|geo…]', 'Trivia question (first right answer wins XP)', 'trivia'], ['/sugerir idea', 'Post a suggestion', 'suggest']];
const addonHelp = (sv) => ADDON_HELP.filter((x) => addonOn(sv, x[2])).map(([a, b]) => [a, b]);

// ---------------- your own bots and webhooks ----------------
const devbots = (sv) => (sv.devbots = Array.isArray(sv.devbots) ? sv.devbots : []);
const botView = (b) => ({ id: b.id, name: b.name, icon: b.icon, kind: b.kind, ch: b.ch || '', created: b.created, by: b.by, used: b.used || 0, last: b.last || 0 });
function createBot(sv, u, b) {
  if (devbots(sv).length >= 15) throw new HttpError(400, 'too_many', 'Up to 15 bots and webhooks per server');
  const kind = b.kind === 'hook' ? 'hook' : 'app'; const name = clean(b.name, 32); if (name.length < 2) throw new HttpError(400, 'bad_name', 'Name: 2-32 characters');
  const icon = EMOJI1.test(String(b.icon || '')) ? EMOJI1.exec(String(b.icon))[1] : (kind === 'hook' ? '🪝' : '🤖');
  let ch = '';
  if (kind === 'hook') { const c = chIn(sv, b.ch); if (!c || P.isPrivate(c)) throw new HttpError(400, 'bad_channel', 'Pick a public channel for the webhook'); ch = c.id; }
  const secret = crypto.randomBytes(24).toString('base64url'); const bot = { id: 'b' + rid(8), name, icon, kind, ch, th: sha256(secret), created: now(), by: u.id };
  devbots(sv).push(bot); S.store.touch('servers');
  return { bot: botView(bot), token: `${sv.id}.${bot.id}.${secret}`, url: kind === 'hook' ? `/api/hooks/${sv.id}.${bot.id}/${secret}` : null };
}
function rotateBot(sv, id) { const b = devbots(sv).find((x) => x.id === id); if (!b) throw new HttpError(404, 'no_bot', 'Bot not found'); const secret = crypto.randomBytes(24).toString('base64url'); b.th = sha256(secret); S.store.touch('servers'); return { bot: botView(b), token: `${sv.id}.${b.id}.${secret}`, url: b.kind === 'hook' ? `/api/hooks/${sv.id}.${b.id}/${secret}` : null }; }
function deleteBot(sv, id) { sv.devbots = devbots(sv).filter((x) => x.id !== id); S.store.touch('servers'); }
const botLimiter = new (require('./util').Limiter)(30, 60000);
function botFromToken(tok) {
  const m = /^(s[A-Za-z0-9_-]{4,16})\.(b[A-Za-z0-9_-]{4,16})\.([A-Za-z0-9_-]{20,64})$/.exec(String(tok || '')); if (!m) throw new HttpError(401, 'bad_token', 'Invalid bot token');
  const sv = S.servers[m[1]]; const b = sv && devbots(sv).find((x) => x.id === m[2]);
  if (!b || !require('./util').safeEqual(b.th, sha256(m[3]))) throw new HttpError(401, 'bad_token', 'Invalid bot token');
  if (!botLimiter.hit(b.id)) throw new HttpError(429, 'rate_limited', 'Bots can send up to 30 requests per minute');
  b.used = (b.used || 0) + 1; b.last = now(); S.store.touch('servers');
  return { sv: P.ensureRoles(sv), bot: b };
}
const hexColor = (c) => (typeof c === 'number' && c >= 0 && c <= 0xffffff ? '#' + c.toString(16).padStart(6, '0') : /^#[0-9a-f]{6}$/i.test(String(c || '')) ? c : '#5865f2');
// Discord-style embed → Nebulix embed
function embedFrom(e) {
  if (!e || typeof e !== 'object') return null;
  const fields = (Array.isArray(e.fields) ? e.fields : []).slice(0, 12).map((f) => [clean(f && f.name, 100), clean(f && f.value, 500)]).filter((f) => f[0] || f[1]);
  const out = { title: clean(e.title, 200), desc: clean(e.description || e.desc, 2000), color: hexColor(e.color), fields, footer: clean(e.footer && (e.footer.text || e.footer), 200) };
  if (e.url && /^https:\/\/[^\s]{3,300}$/.test(String(e.url))) out.desc = (out.desc ? out.desc + '\n' : '') + String(e.url);
  return out.title || out.desc || fields.length ? out : null;
}
function botPost(sv, b, ch, body) {
  if (!ch || ch.serverId !== sv.id || P.isPrivate(ch)) throw new HttpError(404, 'no_channel', 'Channel not found');
  const em = embedFrom((Array.isArray(body.embeds) && body.embeds[0]) || body.embed);
  const content = clean(body.content, 2000); if (!content && !em) throw new HttpError(400, 'empty', 'Send content or an embed');
  const name = b.kind === 'hook' && body.username ? clean(body.username, 32) || b.name : b.name;
  const extra = {}; if (em) extra.em = em;
  return postAs(sv, ch, { n: name, i: b.icon, k: b.kind, bid: b.id }, content, extra);
}
function botChannels(sv) { return sv.channels.map((id) => S.channels[id]).filter((c) => c && !P.isPrivate(c)).map((c) => ({ id: c.id, name: c.name, topic: c.topic, kind: c.kind || 'text' })); }

// ---------------- tickets v2: types, questions, claim, rating, log ----------------
const tk2 = (sv) => (sv.tk2 = Object.assign({ types: [], logCh: '', rating: true }, sv.tk2 || {}));
function setTickets(sv, b) {
  const c = tk2(sv); const roleOk = (id) => sv.roles.some((r) => r.id === id);
  if (Array.isArray(b.types)) c.types = b.types.slice(0, 8).map((x) => ({ id: /^[a-z0-9]{3,10}$/.test(String(x.id || '')) ? x.id : rid(5).toLowerCase().replace(/[^a-z0-9]/g, 'x'), name: clean(x.name, 40) || 'Soporte', emoji: EMOJI1.test(String(x.emoji || '')) ? EMOJI1.exec(String(x.emoji))[1] : '🎫', desc: clean(x.desc, 120), qs: (Array.isArray(x.qs) ? x.qs : []).map((q) => clean(q, 120)).filter(Boolean).slice(0, 5), staff: (Array.isArray(x.staff) ? x.staff : []).filter(roleOk).slice(0, 10) }));
  if (b.logCh !== undefined) { if (b.logCh && !chIn(sv, b.logCh)) throw new HttpError(400, 'bad_channel', 'Unknown channel'); c.logCh = b.logCh || ''; }
  if (b.rating !== undefined) c.rating = !!b.rating;
  S.store.touch('servers'); return c;
}
function openTyped(sv, u, typeId, answers) {
  const c = tk2(sv); const ty = c.types.find((x) => x.id === typeId); if (!ty) throw new HttpError(404, 'no_type', 'That ticket type does not exist');
  const open = sv.channels.map((id) => S.channels[id]).find((ch) => ch && ch.ticket && ch.ticket.open && ch.ticket.by === u.id);
  if (open) return { channel: open.id, existing: true };
  const ans = (Array.isArray(answers) ? answers : []).map((a) => clean(a, 500));
  if (ty.qs.some((q, i) => !ans[i])) throw new HttpError(400, 'answers', T(sv, 'Answer every question', 'Responde a todas las preguntas'));
  const cfg = CM().cfgOf(sv); cfg.tickets.n = (cfg.tickets.n || 0) + 1; const n = String(cfg.tickets.n).padStart(4, '0');
  const staff = [...new Set([...(cfg.tickets.staff || []), ...ty.staff])].filter((id) => sv.roles.some((r) => r.id === id));
  const cat = catByName(sv, T(sv, 'Tickets', 'Tickets'));
  const ch = newChannel(sv, `${slug(ty.name).slice(0, 12) || 'ticket'}-${n}`, `${ty.emoji} ${ty.name} · @${u.username}`, { private: true, roles: staff, users: [u.id], cat: cat.id, emoji: ty.emoji, ticket: { by: u.id, n: cfg.tickets.n, open: true, at: now(), type: ty.id } });
  S.store.touch('servers');
  CM().botSay(sv, ch, '', { m: [u.id], em: { title: `${ty.emoji} ${ty.name} · #${n}`, color: '#5865f2', desc: T(sv, `Hi @${u.username}! The team will answer here. Only you and the staff can see this channel.`, `¡Hola @${u.username}! El equipo te responderá aquí. Solo tú y el staff podéis ver este canal.`), fields: ty.qs.map((q, i) => [q, ans[i]]) }, bt: [{ id: 'tk_claim', label: T(sv, '🙋 Claim', '🙋 Atender'), style: 'primary' }, { id: 'ticket_close', label: T(sv, '🔒 Close ticket', '🔒 Cerrar ticket'), style: 'danger' }] });
  CM().modlog(sv, u.id, 'ticket_open', u.id, '#' + ch.name);
  pushServer(sv);
  return { channel: ch.id };
}
function afterClose(sv, ch, u) {
  const c = tk2(sv); const tk = ch.ticket;
  if (c.rating && tk.by !== u.id) CM().botSay(sv, ch, '', { m: [tk.by], em: { title: T(sv, '⭐ How did we do?', '⭐ ¿Qué tal te hemos atendido?'), color: '#facc15', desc: T(sv, `@${(S.users[tk.by] || {}).username || '?'}, rate the help you got.`, `@${(S.users[tk.by] || {}).username || '?'}, valora la ayuda que has recibido.`) }, bt: [1, 2, 3, 4, 5].map((k) => ({ id: 'tk_rate:' + k, label: '⭐'.repeat(k), style: 'ghost' })) });
  const log = chIn(sv, c.logCh);
  if (log) {
    const text = CM().transcript(sv, ch);
    CM().botSay(sv, log, '', { em: { title: `🗂️ ${T(sv, 'Ticket closed', 'Ticket cerrado')} · #${ch.name}`, color: '#64748b', fields: [[T(sv, 'Opened by', 'Abierto por'), '@' + ((S.users[tk.by] || {}).username || '?')], [T(sv, 'Closed by', 'Cerrado por'), '@' + u.username], [T(sv, 'Claimed by', 'Atendido por'), tk.claim ? '@' + ((S.users[tk.claim] || {}).username || '?') : '—'], [T(sv, 'Messages', 'Mensajes'), String(chat().logOf(ch.id).length)]], footer: text.length > 1400 ? T(sv, 'Full transcript: Tickets → download', 'Transcripción completa: Tickets → descargar') : '', desc: '```\n' + text.slice(-1400) + '\n```' } });
  }
}
function ticketStats(sv) {
  const list = sv.channels.map((id) => S.channels[id]).filter((ch) => ch && ch.ticket);
  const rated = list.filter((ch) => ch.ticket.rating); const by = {};
  for (const ch of list) if (ch.ticket.claim) by[ch.ticket.claim] = (by[ch.ticket.claim] || 0) + 1;
  return { total: list.length, open: list.filter((ch) => ch.ticket.open).length, avg: rated.length ? Math.round((rated.reduce((a, ch) => a + ch.ticket.rating, 0) / rated.length) * 10) / 10 : 0, rated: rated.length, staff: Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([id, n]) => ({ user: S.users[id] ? publicUser(S.users[id]) : null, n })).filter((x) => x.user) };
}

// ---------------- buttons (called by community.button for ids it does not know) ----------------
function button(sv, ch, m, u, id) {
  if (id === 'sg_up' || id === 'sg_down') {
    const sg = m.sg; if (!sg || sg.st !== 'open') throw new HttpError(400, 'closed', T(sv, 'Voting is closed', 'La votación está cerrada'));
    const mine = id === 'sg_up' ? sg.up : sg.down; const other = id === 'sg_up' ? sg.down : sg.up;
    const i = mine.indexOf(u.id); if (i >= 0) mine.splice(i, 1); else { mine.push(u.id); const j = other.indexOf(u.id); if (j >= 0) other.splice(j, 1); }
    m.em = sgEmbed(sv, sg, m.em.desc); m.bt = sgButtons(sv, sg); editMsg(sv, ch, m); return { voted: i < 0 };
  }
  if (id === 'sg_ok' || id === 'sg_no') {
    if (!P.can(sv, u, 'manage_messages') && !P.can(sv, u, 'manage_server')) throw new HttpError(403, 'forbidden', T(sv, 'Only moderators can decide', 'Solo los moderadores pueden decidir'));
    const sg = m.sg; if (!sg) throw new HttpError(404, 'no_button', 'Not a suggestion');
    sg.st = id === 'sg_ok' ? 'ok' : 'no'; sg.dec = u.id; m.em = sgEmbed(sv, sg, m.em.desc); m.bt = null; editMsg(sv, ch, m);
    hub.push(sg.by, { t: 'notice', text: `💡 Your suggestion #${sg.n} in ${sv.name} was ${sg.st === 'ok' ? 'approved' : 'rejected'}`, es: `💡 Tu sugerencia #${sg.n} en ${sv.name} ha sido ${sg.st === 'ok' ? 'aprobada' : 'rechazada'}` });
    return { ok: true };
  }
  if (id.startsWith('tv:')) {
    const tv = m.tv; if (!tv) throw new HttpError(404, 'no_button', 'Not a trivia question');
    if (tv.won) throw new HttpError(400, 'done', T(sv, 'Someone already got it', 'Alguien ya ha acertado'));
    if (tv.out.includes(u.id)) throw new HttpError(400, 'tried', T(sv, 'You already answered this one', 'Ya has respondido a esta'));
    const k = Number(id.slice(3));
    if (k !== tv.c) { tv.out.push(u.id); S.store.touchLog('c_' + ch.id); return { correct: false, ephemeral: T(sv, '❌ Wrong!', '❌ ¡Fallaste!') }; }
    tv.won = u.id; const xp = addonsOf(sv).trivia && addonsOf(sv).trivia.xp !== undefined ? addonsOf(sv).trivia.xp : 50;
    if (xp) { sv.xp = sv.xp || {}; const x = sv.xp[u.id] = sv.xp[u.id] || { xp: 0, msgs: 0, at: 0 }; x.xp += xp; S.store.touch('servers'); }
    m.bt = null; m.em = Object.assign({}, m.em, { color: '#22c55e', fields: [[T(sv, 'Answer', 'Respuesta'), tv.a[tv.c]], [T(sv, 'Winner', 'Ganador'), '@' + u.username + (xp ? ` (+${xp} XP)` : '')]] }); editMsg(sv, ch, m);
    return { correct: true, ephemeral: T(sv, '🎉 Correct!', '🎉 ¡Correcto!') };
  }
  if (id.startsWith('tkt:')) {
    const ty = tk2(sv).types.find((x) => x.id === id.slice(4)); if (!ty) throw new HttpError(404, 'no_type', 'That ticket type does not exist');
    if (ty.qs.length) return { form: { type: ty.id, name: ty.name, emoji: ty.emoji, qs: ty.qs } };
    return openTyped(sv, u, ty.id, []);
  }
  if (id === 'tk_claim') {
    const tk = ch.ticket; if (!tk) throw new HttpError(400, 'no_ticket', 'Not a ticket');
    if (!P.can(sv, u, 'manage_messages') && !P.can(sv, u, 'manage_channels') && !(tk2(sv).types.find((x) => x.id === tk.type) || { staff: [] }).staff.some((r) => (sv.members[u.id].roles || []).includes(r)) && !(CM().cfgOf(sv).tickets.staff || []).some((r) => (sv.members[u.id].roles || []).includes(r))) throw new HttpError(403, 'forbidden', T(sv, 'Staff only', 'Solo el staff'));
    if (tk.claim) throw new HttpError(400, 'claimed', T(sv, `Already claimed by @${(S.users[tk.claim] || {}).username || '?'}`, `Ya lo atiende @${(S.users[tk.claim] || {}).username || '?'}`));
    tk.claim = u.id; S.store.touch('channels');
    m.bt = (m.bt || []).filter((b) => b.id !== 'tk_claim'); m.em = Object.assign({}, m.em, { footer: T(sv, `Claimed by @${u.username}`, `Atendido por @${u.username}`) }); editMsg(sv, ch, m);
    CM().botSay(sv, ch, T(sv, `🙋 @${u.username} is handling this ticket.`, `🙋 @${u.username} se encarga de este ticket.`), { m: [tk.by] });
    return { ok: true };
  }
  if (id.startsWith('tk_rate:')) {
    const tk = ch.ticket; if (!tk || tk.by !== u.id) throw new HttpError(403, 'forbidden', T(sv, 'Only the person who opened the ticket can rate it', 'Solo quien abrió el ticket puede valorarlo'));
    const k = Math.max(1, Math.min(5, Number(id.slice(8)) || 0)); tk.rating = k; S.store.touch('channels');
    m.bt = null; m.em = Object.assign({}, m.em, { desc: T(sv, `Thanks! You rated it ${'⭐'.repeat(k)}`, `¡Gracias! Has valorado con ${'⭐'.repeat(k)}`) }); editMsg(sv, ch, m);
    return { ok: true, rated: k };
  }
  if (id === 'ma_open') return { modapp: true };
  throw new HttpError(404, 'no_button', 'Unknown button');
}

// ---------------- moderator applications ----------------
const maTable = () => S.store.table('modapps');
const maCfg = (sv) => (sv.modapp = Object.assign({ on: false, title: '', desc: '', qs: [], role: '', minDays: 0, cooldown: 14, ch: '' }, sv.modapp || {}));
const DEFAULT_QS_ES = ['¿Cuántos años tienes?', '¿Por qué quieres ser moderador/a?', '¿Cuántas horas al día puedes estar conectado/a?', '¿Tienes experiencia moderando? Cuéntanos.', 'Alguien insulta a otro miembro en #general. ¿Qué haces?'];
const DEFAULT_QS_EN = ['How old are you?', 'Why do you want to be a moderator?', 'How many hours a day can you be online?', 'Do you have moderation experience? Tell us.', 'Someone insults another member in #general. What do you do?'];
const canReview = (sv, u) => P.can(sv, u, 'manage_server') || P.can(sv, u, 'manage_roles');
function maView(sv, u) {
  const c = maCfg(sv); const mine = Object.values(maTable()).filter((a) => a.sv === sv.id && a.uid === u.id).sort((a, b) => b.t - a.t)[0] || null;
  const role = sv.roles.find((r) => r.id === c.role);
  return { on: c.on, title: c.title || T(sv, 'Moderator application', 'Solicitud para moderador'), desc: c.desc, qs: c.qs.length ? c.qs : (CM().cfgOf(sv).lang === 'en' ? DEFAULT_QS_EN : DEFAULT_QS_ES), role: role ? { id: role.id, name: role.name, color: role.color } : null, minDays: c.minDays, cooldown: c.cooldown, ch: c.ch,
    mine: mine ? { id: mine.id, st: mine.st, t: mine.t, note: mine.st !== 'pending' ? mine.note || '' : '' } : null, review: canReview(sv, u), pending: canReview(sv, u) ? Object.values(maTable()).filter((a) => a.sv === sv.id && a.st === 'pending').length : 0 };
}
function setMaCfg(sv, b) {
  const c = maCfg(sv);
  if (b.on !== undefined) c.on = !!b.on;
  if (b.title !== undefined) c.title = clean(b.title, 60);
  if (b.desc !== undefined) c.desc = clean(b.desc, 600);
  if (Array.isArray(b.qs)) c.qs = b.qs.map((q) => clean(q, 160)).filter(Boolean).slice(0, 10);
  if (b.role !== undefined) { if (b.role && !sv.roles.some((r) => r.id === b.role)) throw new HttpError(400, 'bad_role', 'Unknown role'); c.role = b.role || ''; }
  if (b.minDays !== undefined) c.minDays = Math.max(0, Math.min(365, Math.trunc(b.minDays) || 0));
  if (b.cooldown !== undefined) c.cooldown = Math.max(0, Math.min(365, Math.trunc(b.cooldown) || 0));
  if (b.ch !== undefined) { if (b.ch && !chIn(sv, b.ch)) throw new HttpError(400, 'bad_channel', 'Unknown channel'); c.ch = b.ch || ''; }
  S.store.touch('servers'); return c;
}
function apply(sv, u, answers) {
  const c = maCfg(sv); if (!c.on) throw new HttpError(400, 'closed', T(sv, 'Applications are closed', 'Las solicitudes están cerradas'));
  const mem = sv.members[u.id]; if (!mem) throw new HttpError(403, 'not_member', 'Join this server first');
  if (canReview(sv, u) || ['kick', 'ban', 'timeout', 'manage_messages'].some((p) => P.can(sv, u, p))) throw new HttpError(400, 'already', T(sv, 'You are already part of the staff', 'Ya formas parte del staff'));
  if (c.minDays && now() - (mem.joined || 0) < c.minDays * 864e5) throw new HttpError(400, 'too_new', T(sv, `You need to be a member for ${c.minDays} days`, `Necesitas llevar ${c.minDays} días en el servidor`));
  const prev = Object.values(maTable()).filter((a) => a.sv === sv.id && a.uid === u.id).sort((a, b) => b.t - a.t)[0];
  if (prev && prev.st === 'pending') throw new HttpError(400, 'pending', T(sv, 'Your application is being reviewed', 'Tu solicitud se está revisando'));
  if (prev && prev.st === 'rejected' && c.cooldown && now() - (prev.at2 || prev.t) < c.cooldown * 864e5) throw new HttpError(400, 'cooldown', T(sv, `You can apply again in ${Math.ceil((c.cooldown * 864e5 - (now() - (prev.at2 || prev.t))) / 864e5)} days`, `Podrás volver a aplicar dentro de ${Math.ceil((c.cooldown * 864e5 - (now() - (prev.at2 || prev.t))) / 864e5)} días`));
  const qs = maView(sv, u).qs; const ans = (Array.isArray(answers) ? answers : []).map((a) => clean(a, 1000));
  if (qs.some((q, i) => !ans[i] || ans[i].length < 2)) throw new HttpError(400, 'answers', T(sv, 'Answer every question', 'Responde a todas las preguntas'));
  const a = { id: rid(10), sv: sv.id, uid: u.id, qs, answers: ans.slice(0, qs.length), st: 'pending', t: now() }; maTable()[a.id] = a; S.store.touch('modapps');
  const ch = chIn(sv, c.ch) || chIn(sv, CM().cfgOf(sv).logCh);
  if (ch) CM().botSay(sv, ch, '', { em: { title: T(sv, '📝 New moderator application', '📝 Nueva solicitud para moderador'), color: '#8b5cf6', thumb: u.id, desc: '@' + u.username + ' · ' + T(sv, 'Review it in Bot & moderation → Applications', 'Revísala en Bot y moderación → Solicitudes') } });
  const reviewers = Object.keys(sv.members).filter((id) => S.users[id] && canReview(sv, S.users[id]));
  hub.pushMany(reviewers, { t: 'notice', text: `📝 New moderator application in ${sv.name} from @${u.username}`, es: `📝 Nueva solicitud para moderador en ${sv.name} de @${u.username}` });
  return { ok: true, id: a.id };
}
function listApps(sv, st) {
  const list = Object.values(maTable()).filter((a) => a.sv === sv.id && (!st || a.st === st)).sort((a, b) => b.t - a.t).slice(0, 100);
  return { apps: list.map((a) => ({ id: a.id, uid: a.uid, qs: a.qs, answers: a.answers, st: a.st, t: a.t, by: a.by || '', at2: a.at2 || 0, note: a.note || '', member: !!sv.members[a.uid], warns: ((sv.warns || {})[a.uid] || []).length, level: CM().rankOf(sv, a.uid).lvl, joined: (sv.members[a.uid] || {}).joined || 0 })), users: Object.fromEntries([...new Set(list.flatMap((a) => [a.uid, a.by]).filter(Boolean))].filter((id) => S.users[id]).map((id) => [id, publicUser(S.users[id])])) };
}
function decide(sv, u, id, accept, note) {
  const a = maTable()[id]; if (!a || a.sv !== sv.id) throw new HttpError(404, 'no_app', 'Application not found');
  if (a.st !== 'pending') throw new HttpError(400, 'done', 'This application was already reviewed');
  const c = maCfg(sv); let roleName = '';
  if (accept && c.role && sv.members[a.uid]) {
    const role = sv.roles.find((r) => r.id === c.role);
    if (role) {
      if (!P.can(sv, u, 'manage_roles')) throw new HttpError(403, 'forbidden', 'You need the Manage roles permission to give the moderator role');
      const myTop = P.topPos(sv, u); const idx = sv.roles.indexOf(role);
      if (!P.isServerOwner(sv, u) && !(myTop < idx)) throw new HttpError(403, 'forbidden', 'The moderator role is above your highest role');
      const mem = sv.members[a.uid]; if (!(mem.roles || []).includes(role.id)) { mem.roles = [...(mem.roles || []), role.id]; S.store.touch('servers'); }
      roleName = role.name; hub.pushMany([a.uid], { t: 'server', id: sv.id });
    }
  }
  a.st = accept ? 'accepted' : 'rejected'; a.by = u.id; a.at2 = now(); a.note = clean(note, 300); S.store.touch('modapps');
  CM().modlog(sv, u.id, accept ? 'modapp_accept' : 'modapp_reject', a.uid, a.note);
  hub.push(a.uid, { t: 'notice', text: accept ? `🎉 Your moderator application in ${sv.name} was accepted!${roleName ? ' Role: ' + roleName : ''}` : `Your moderator application in ${sv.name} was not accepted this time.${a.note ? ' Note: ' + a.note : ''}`, es: accept ? `🎉 ¡Tu solicitud para moderador en ${sv.name} ha sido aceptada!${roleName ? ' Rol: ' + roleName : ''}` : `Tu solicitud para moderador en ${sv.name} no ha sido aceptada esta vez.${a.note ? ' Nota: ' + a.note : ''}` });
  return { ok: true };
}

// ---------------- import from Discord ----------------
// Discord permission bits → Nebulix permissions
const DPERM = [[3n, 'admin'], [5n, 'manage_server'], [4n, 'manage_channels'], [28n, 'manage_roles'], [1n, 'kick'], [2n, 'ban'], [40n, 'timeout'], [13n, 'manage_messages'], [17n, 'mention_everyone'], [11n, 'send'], [15n, 'attach'], [6n, 'react'], [0n, 'invite']];
const bit = (perms, n) => { try { return (BigInt(perms || 0) >> n) & 1n; } catch { return 0n; } };
const ADMIN_EQ = ['manage_server', 'manage_channels', 'manage_roles', 'kick', 'ban', 'timeout', 'manage_messages', 'mention_everyone', 'post_readonly', 'send', 'attach', 'react', 'invite'];
// "admin" is never copied as-is: it becomes every management permission (Nebulix keeps the full admin flag for owners)
const permsFrom = (p) => { const l = DPERM.filter(([n]) => bit(p, n)).map(([, k]) => k); if (l.includes('admin')) return ADMIN_EQ.slice(); if (l.includes('manage_messages') && !l.includes('post_readonly')) l.push('post_readonly'); return l; };
const VIEW = 10n; const SEND = 11n;
const colorHex = (c) => (c ? '#' + Number(c).toString(16).padStart(6, '0') : null);
function templateCode(s) {
  const t = String(s || '').trim(); const m = /(?:discord\.new\/|discord(?:app)?\.com\/template\/)([A-Za-z0-9-]{2,40})/.exec(t);
  if (m) return m[1]; if (/^[A-Za-z0-9-]{2,40}$/.test(t)) return t; return null;
}
async function fetchTemplate(code) {
  let r; try { r = await fetch(`https://discord.com/api/v10/guilds/templates/${encodeURIComponent(code)}`, { headers: { 'User-Agent': 'NebulixImporter (+https://nebulix.fly.dev, 1.0)' }, signal: AbortSignal.timeout(10000) }); } catch { throw new HttpError(502, 'discord_down', 'Could not reach Discord. Try again or paste the template JSON.'); }
  if (r.status === 404 || r.status === 400) throw new HttpError(404, 'no_template', 'That Discord template does not exist (or it was deleted).');
  if (!r.ok) throw new HttpError(502, 'discord_error', 'Discord answered with an error (' + r.status + '). Try again later.');
  return r.json();
}
// any of: a template API response, its serialized_source_guild, or a guild-like object with roles + channels
function planFrom(data) {
  const g = data && (data.serialized_source_guild || data.guild || data);
  if (!g || !Array.isArray(g.channels)) throw new HttpError(400, 'bad_json', 'This does not look like a Discord server template');
  const everyoneId = String((g.roles || []).find((r) => String(r.id) === '0' || r.name === '@everyone')?.id ?? '0');
  const roles = (g.roles || []).filter((r) => String(r.id) !== everyoneId && r.name !== '@everyone' && !r.managed).slice(0, 25);
  const everyone = (g.roles || []).find((r) => String(r.id) === everyoneId);
  const plan = { name: clean(data.name || g.name, 32) || 'Discord', desc: clean(data.description || g.description, 200), icon: '🎮',
    everyone: everyone ? permsFrom(everyone.permissions).filter((p) => ['send', 'attach', 'react', 'invite'].includes(p)) : ['send', 'attach', 'react', 'invite'],
    roles: roles.sort((a, b) => (b.position || 0) - (a.position || 0)).map((r) => ({ key: String(r.id), name: clean(r.name, 32) || 'Role', color: colorHex(r.color), perms: permsFrom(r.permissions), hoist: !!r.hoist, mentionable: !!r.mentionable })),
    cats: [], channels: [] };
  const chans = g.channels.slice().sort((a, b) => (a.position || 0) - (b.position || 0));
  for (const c of chans.filter((c) => c.type === 4)) plan.cats.push({ key: String(c.id), name: clean(String(c.name || '').replace(/\p{Extended_Pictographic}|‍|️/gu, '').replace(/[│|・•┃]/g, ' ').trim(), 32) || 'Category' });
  const rank = (c) => { const parent = chans.find((p) => String(p.id) === String(c.parent_id)); return [parent ? (parent.position || 0) + 1 : 0, c.type === 2 || c.type === 13 ? 1 : 0, c.position || 0]; };
  const ordered = chans.filter((c) => c.type !== 4).sort((a, b) => { const x = rank(a); const y = rank(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
  for (const c of ordered) {
    const ow = Array.isArray(c.permission_overwrites) ? c.permission_overwrites : [];
    const parent = chans.find((p) => String(p.id) === String(c.parent_id)); const pow = parent && Array.isArray(parent.permission_overwrites) ? parent.permission_overwrites : [];
    const all = ow.length ? ow : pow; const evo = all.find((o) => String(o.id) === everyoneId);
    const hidden = evo && bit(evo.deny, VIEW); const noSend = evo && bit(evo.deny, SEND);
    const kind = c.type === 5 ? 'announce' : c.type === 2 || c.type === 13 ? 'voice' : c.type === 15 || c.type === 16 ? 'media' : /^(rules|reglas|normas)/i.test(String(c.name).replace(/[^\p{L}]/gu, '')) ? 'rules' : 'text';
    const { emoji, name } = splitName(c.name, 'canal');
    plan.channels.push({ name, emoji, topic: clean(c.topic, 120), kind, cat: c.parent_id != null ? String(c.parent_id) : '', private: !!hidden, roles: hidden ? all.filter((o) => String(o.id) !== everyoneId && bit(o.allow, VIEW)).map((o) => String(o.id)) : [], readOnly: !!noSend || kind === 'announce' || kind === 'rules', slow: Math.max(0, Math.min(3600, c.rate_limit_per_user || 0)) });
  }
  plan.channels = plan.channels.slice(0, MAX_CHANNELS); plan.cats = plan.cats.slice(0, 20);
  return plan;
}
// apply a plan to a server (new or existing); returns counts
function applyPlan(sv, plan, { roles = true, channels = true, allowed = null } = {}) {
  const roleMap = new Map(); let nr = 0; let nc = 0;
  if (roles && Array.isArray(plan.roles)) {
    for (const r of plan.roles) {
      if (sv.roles.length >= 25) break;
      const ex = sv.roles.find((x) => x.name.toLowerCase() === String(r.name).toLowerCase());
      if (ex) { roleMap.set(r.key, ex.id); continue; }
      const role = { id: 'r' + rid(6), name: clean(r.name, 32) || 'Role', color: /^#[0-9a-f]{6}$/i.test(r.color || '') ? r.color : null, icon: '', perms: (r.perms || []).filter((p) => P.PERMS.includes(p) && p !== 'admin' && (!allowed || allowed.has(p))), hoist: !!r.hoist, mentionable: !!r.mentionable, created: now() };
      sv.roles.push(role); roleMap.set(r.key, role.id); nr++;
    }
    if (Array.isArray(plan.everyone) && plan.everyone.length) sv.everyone = [...new Set(plan.everyone.filter((p) => ['send', 'attach', 'react', 'invite'].includes(p)))];
  }
  if (channels && Array.isArray(plan.channels)) {
    const catMap = new Map(); for (const c of plan.cats || []) { if (cats(sv).length >= 20) break; catMap.set(c.key, (cats(sv).find((x) => x.name.toLowerCase() === String(c.name).toLowerCase()) || addCat(sv, c.name)).id); }
    for (const c of plan.channels) {
      if (sv.channels.length >= MAX_CHANNELS) break;
      const kind = KINDS.includes(c.kind) ? c.kind : 'text';
      const extra = { kind, emoji: c.emoji && EMOJI1.test(c.emoji) ? EMOJI1.exec(c.emoji)[1] : '', cat: catMap.get(c.cat) || '', readOnly: !!c.readOnly || kind === 'announce' || kind === 'rules', slow: Math.max(0, Math.min(3600, Math.trunc(c.slow) || 0)) };
      if (c.private) { extra.private = true; extra.roles = (c.roles || []).map((k) => roleMap.get(k)).filter(Boolean); }
      newChannel(sv, slug(c.name) || 'canal', c.topic || '', extra); nc++;
    }
  }
  S.store.touch('servers'); S.store.touch('channels');
  return { roles: nr, channels: nc, cats: cats(sv).length };
}
// Nebulix's own starter templates (same plan format)
const C = (name, emoji, cat, kind = 'text', topic = '') => ({ name, emoji, cat, kind, topic, readOnly: kind === 'announce' || kind === 'rules' });
const TEMPLATES = {
  gaming: { name: 'Gaming', icon: '🎮', desc: 'Una comunidad para jugar juntos', cats: [{ key: 'i', name: 'Información' }, { key: 'c', name: 'Comunidad' }, { key: 'g', name: 'Juegos' }, { key: 'v', name: 'Voz' }],
    roles: [{ key: 'a', name: 'Admin', color: '#ef4444', perms: ['manage_server', 'manage_channels', 'manage_roles', 'kick', 'ban', 'timeout', 'manage_messages', 'mention_everyone', 'post_readonly'], hoist: true }, { key: 'm', name: 'Moderador', color: '#22c55e', perms: ['kick', 'timeout', 'manage_messages', 'post_readonly'], hoist: true, mentionable: true }, { key: 'v', name: 'VIP', color: '#f59e0b', perms: [], hoist: true }],
    channels: [C('bienvenida', '👋', 'i', 'rules'), C('reglas', '📜', 'i', 'rules'), C('anuncios', '📢', 'i', 'announce'), C('general', '💬', 'c'), C('memes', '😂', 'c'), C('clips', '🎬', 'c', 'media'), C('buscar-equipo', '🔎', 'g'), C('minecraft', '⛏️', 'g'), C('fortnite', '🔫', 'g'), C('juegos-nebulix', '🌌', 'g'), C('sala-1', '🔊', 'v', 'voice'), C('sala-2', '🔊', 'v', 'voice')] },
  study: { name: 'Estudio', icon: '📚', desc: 'Para estudiar y ayudarse', cats: [{ key: 'i', name: 'Información' }, { key: 's', name: 'Asignaturas' }, { key: 'v', name: 'Salas de estudio' }],
    roles: [{ key: 'p', name: 'Profe', color: '#3b82f6', perms: ['kick', 'timeout', 'manage_messages', 'post_readonly', 'mention_everyone'], hoist: true, mentionable: true }, { key: 'h', name: 'Ayudante', color: '#22c55e', perms: ['manage_messages'], hoist: true }],
    channels: [C('normas', '📜', 'i', 'rules'), C('avisos', '📢', 'i', 'announce'), C('general', '💬', 'i'), C('mates', '➗', 's'), C('lengua', '📖', 's'), C('ciencias', '🔬', 's'), C('ingles', '🇬🇧', 's'), C('deberes', '📝', 's'), C('estudio-1', '🎧', 'v', 'voice'), C('estudio-2', '🎧', 'v', 'voice')] },
  friends: { name: 'Amigos', icon: '🍕', desc: 'Nuestro rincón', cats: [{ key: 'c', name: 'Charla' }, { key: 'v', name: 'Voz' }], roles: [],
    channels: [C('general', '💬', 'c'), C('fotos', '📸', 'c', 'media'), C('musica', '🎵', 'c'), C('planes', '📅', 'c'), C('quedada', '🔊', 'v', 'voice')] },
  creators: { name: 'Creadores', icon: '🎨', desc: 'Comunidad de un creador de contenido', cats: [{ key: 'i', name: 'Información' }, { key: 'c', name: 'Comunidad' }, { key: 's', name: 'Soporte' }, { key: 'v', name: 'Voz' }],
    roles: [{ key: 'm', name: 'Moderador', color: '#22c55e', perms: ['kick', 'ban', 'timeout', 'manage_messages', 'post_readonly'], hoist: true, mentionable: true }, { key: 's', name: 'Suscriptor', color: '#a855f7', perms: [], hoist: true }],
    channels: [C('reglas', '📜', 'i', 'rules'), C('anuncios', '📢', 'i', 'announce'), C('directos', '🔴', 'i', 'announce'), C('general', '💬', 'c'), C('fan-art', '🎨', 'c', 'media'), C('ideas-videos', '💡', 'c'), C('ayuda', '❓', 's'), C('directo-voz', '🎙️', 'v', 'voice')] },
};
// import messages exported with DiscordChatExporter (JSON) or Discord's own data package (messages.json)
function importMessages(sv, ch, u, list, src) {
  const { logOf } = chat(); const log = logOf(ch.id);
  const already = log.filter((m) => m.imp).length; if (already >= 5000) throw new HttpError(400, 'too_many', 'Up to 5000 imported messages per channel');
  const room = Math.min(500, 5000 - already); let n = 0; const seen = new Set(log.filter((m) => m.imp && m.ext).map((m) => m.ext));
  for (const x of (Array.isArray(list) ? list : []).slice(0, room)) {
    if (!x || typeof x !== 'object') continue;
    const t = Date.parse(x.timestamp || x.Timestamp || x.t || '') || Number(x.t) || 0; if (!t || t > now()) continue;
    const ext = String(x.id || x.ID || '').slice(0, 24); if (ext && seen.has(ext)) continue;
    const author = clean((x.author && (x.author.nickname || x.author.name)) || x.author || x.Author || src || 'Discord', 32) || 'Discord';
    const content = clean(x.content || x.Contents || '', 2000);
    const at = (Array.isArray(x.attachments) ? x.attachments : []).map((a) => String((a && a.url) || a || '')).filter((s) => /^https:\/\/(cdn|media)\.discordapp\.(com|net)\/[^\s]{5,400}$/.test(s)).slice(0, 4);
    const em = Array.isArray(x.embeds) && x.embeds[0] ? embedFrom(x.embeds[0]) : null;
    if (!content && !at.length && !em) continue;
    const id = t.toString(36).padStart(9, '0') + 'im' + crypto.randomBytes(3).toString('hex');
    const msg = { id, a: 'bot', c: content, t, b: { n: author, i: '💬', k: 'imp' }, imp: 1 }; if (ext) { msg.ext = ext; seen.add(ext); }
    if (em) msg.em = em; if (at.length) msg.c = (content ? content + '\n' : '') + at.join('\n');
    log.push(msg); n++;
  }
  log.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (log.length > 5000) log.splice(0, log.length - 5000);
  S.store.touchLog('c_' + ch.id);
  CM().modlog(sv, u.id, 'import', null, `#${ch.name} ← ${n}`);
  hub.pushMany(P.viewersOf(sv, ch), { t: 'server', id: sv.id });
  return { imported: n, total: already + n };
}

module.exports = { KINDS, MAX_CHANNELS, slug, splitName, cats, addCat, setChannelMeta, setLayout, ADDONS, setAddon, addonsView, addonOn, beforeMessage, onReaction, isCommand, command, addonHelp, TRIVIA_CMDS,
  devbots, botView, createBot, rotateBot, deleteBot, botFromToken, botPost, botChannels, tk2, setTickets, openTyped, afterClose, ticketStats, button,
  maCfg, maView, setMaCfg, apply, listApps, decide, canReview, templateCode, fetchTemplate, planFrom, applyPlan, TEMPLATES, importMessages, postAs };
