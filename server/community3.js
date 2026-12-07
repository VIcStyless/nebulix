'use strict';
// Nebulix 16.13 — Community 3: the private "Nebulix Mods" server for the site staff (kept in sync with site roles),
// applications to join the Nebulix staff (reviewed by admins and the owner), server events with RSVP and reminders,
// server insights, entry rules (members accept the rules before chatting) and data for the developer mode.
const { S, hub, publicUser, isStaff, isAdmin, audit } = require('./state');
const isBanned = (u) => !!(u && u.banned && (!u.banned.until || u.banned.until > now()));
const P = require('./perms');
const { HttpError, rid, now } = require('./util');

const CM = () => require('./community');
const C2 = () => require('./community2');
const chat = () => require('./routes/chat').internals;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f‪-‮⁦-⁩]/g, '').trim().slice(0, n);
const T = (sv, en, es) => (CM().cfgOf(sv).lang === 'en' ? en : es);
const push = (sv, ids) => hub.pushMany(ids || Object.keys(sv.members), { t: 'server', id: sv.id });
const STAFF_BOT = { n: 'Nebulix Staff', i: '🛡️', k: 'addon' };

// ---------------- the Nebulix Mods server ----------------
const ADMIN_PERMS = ['manage_server', 'manage_channels', 'manage_roles', 'kick', 'ban', 'timeout', 'manage_messages', 'mention_everyone', 'post_readonly', 'send', 'attach', 'react', 'invite'];
const MOD_PERMS = ['kick', 'ban', 'timeout', 'manage_messages', 'mention_everyone', 'post_readonly', 'send', 'attach', 'react'];
function modsServer() {
  let sv = S.servers[S.meta.modsId];
  if (sv) return P.ensureRoles(sv);
  const admin = P.mkRole('Admin', '#ef4444', '👑', ADMIN_PERMS, true, true); const mod = P.mkRole('Moderador', '#22c55e', '🛡️', MOD_PERMS, true, true);
  sv = { id: 's' + rid(6), name: 'Nebulix Mods', icon: '🛡️', desc: 'Servidor privado del equipo de moderación de Nebulix.', ownerId: 'system', official: true, staff: true, public: false, created: now(), members: {}, channels: [], bans: {}, roles: [admin, mod], everyone: ['send', 'attach', 'react'], cats: [] };
  S.servers[sv.id] = sv; S.meta.modsId = sv.id; S.store.touch('meta');
  const C = C2(); const k = (n) => C.addCat(sv, n).id;
  const info = k('Información'); const moder = k('Moderación'); const team = k('Equipo'); const adm = k('Admin'); const voz = k('Voz');
  const mk = (name, emoji, cat, topic, extra = {}) => { const ch = chat().createChannel(sv, name, topic, Object.assign({ emoji, cat }, extra)); return ch; };
  const rules = mk('normas-staff', '📜', info, 'Cómo moderamos Nebulix', { kind: 'rules', readOnly: true });
  mk('avisos-staff', '📢', info, 'Avisos del equipo de administración', { kind: 'announce', readOnly: true });
  mk('general', '💬', moder, 'Charla del equipo');
  mk('reportes', '🚨', moder, 'Reportes que hay que revisar');
  mk('casos', '📁', moder, 'Un mensaje por caso: quién, qué pasó y qué se hizo');
  mk('dudas', '🤝', moder, '¿No sabes qué hacer? Pregunta aquí');
  mk('solicitudes', '📝', team, 'Solicitudes para entrar al staff (las revisan los admins)', { readOnly: true, staffApps: true });
  mk('votaciones', '🗳️', team, 'Decisiones del equipo');
  mk('admins', '🔒', adm, 'Solo administradores', { private: true, roles: [admin.id] });
  mk('reunion', '🔊', voz, 'Reuniones del equipo', { kind: 'voice' });
  chat().logOf(rules.id).push({ id: require('./util').msgId(), a: 'system', c: '**Normas del staff**\n1. Sé justo y amable: moderas para ayudar, no para castigar.\n2. Antes de banear, avisa (salvo spam, estafas o contenido ilegal).\n3. Apunta cada sanción en #casos.\n4. Lo que se habla aquí es privado.\n5. Si dudas, pregunta en #dudas.', t: now() });
  S.store.touchLog('c_' + rules.id); S.store.touch('servers');
  return sv;
}
const roleByName = (sv, name) => sv.roles.find((r) => r.name === name);
// add or remove someone from the mods server so it always matches their site role
function syncStaff(u) {
  if (!u) return;
  const sv = modsServer(); const want = isStaff(u) && u.verified && !isBanned(u);
  const mem = sv.members[u.id]; const rAdmin = roleByName(sv, 'Admin'); const rMod = roleByName(sv, 'Moderador');
  if (want) {
    const roles = [isAdmin(u) ? rAdmin : rMod].filter(Boolean).map((r) => r.id);
    if (!mem) {
      sv.members[u.id] = { role: 'member', joined: now(), roles }; S.store.touch('servers');
      const gen = sv.channels.map((id) => S.channels[id]).find((c) => c && c.name === 'general');
      if (gen) C2().postAs(sv, gen, STAFF_BOT, `👋 ¡Bienvenido/a al equipo, @${u.username}! Lee #normas-staff antes de empezar.`, { m: [u.id] });
      push(sv);
    } else {
      const keep = (mem.roles || []).filter((id) => id !== (rAdmin || {}).id && id !== (rMod || {}).id);
      const next = keep.concat(roles); if (next.join() !== (mem.roles || []).join()) { mem.roles = next; S.store.touch('servers'); push(sv, [u.id]); }
    }
  } else if (mem) {
    delete sv.members[u.id]; S.store.touch('servers');
    hub.push(u.id, { t: 'server', id: sv.id }); push(sv);
  }
}
function syncAll() { for (const u of Object.values(S.users)) if (isStaff(u) || (S.servers[S.meta.modsId] && S.servers[S.meta.modsId].members[u.id])) syncStaff(u); }

// ---------------- applications to the Nebulix staff ----------------
const apps = () => S.store.table('staffapps');
const DEF_QS = ['¿Cuántos años tienes?', '¿Por qué quieres ser moderador/a de Nebulix?', '¿Cuántas horas a la semana puedes dedicarle?', '¿Qué partes de Nebulix usas más (comunidad, juegos, foros…)?', '¿Has moderado antes? ¿Dónde?', 'Un usuario hace spam de enlaces en #general. ¿Qué haces?', 'Dos usuarios se insultan en un chat. ¿Cómo lo resuelves?'];
const cfg = () => (S.meta.staffapp = Object.assign({ on: true, qs: [], minDays: 3, cooldown: 30, intro: '' }, S.meta.staffapp || {}));
const qsOf = () => (cfg().qs.length ? cfg().qs : DEF_QS);
const latest = (uid) => Object.values(apps()).filter((a) => a.uid === uid).sort((a, b) => b.t - a.t)[0] || null;
function staffView(u) {
  const c = cfg(); const mine = latest(u.id); const ageDays = Math.floor((now() - (u.created || now())) / 864e5);
  const left = mine && mine.st === 'rejected' && c.cooldown ? Math.max(0, Math.ceil((c.cooldown * 864e5 - (now() - (mine.at2 || mine.t))) / 864e5)) : 0;
  return { on: c.on, intro: c.intro, qs: qsOf(), minDays: c.minDays, cooldown: c.cooldown, ageDays, staff: isStaff(u), role: u.role || 'user', review: isAdmin(u),
    pending: isAdmin(u) ? Object.values(apps()).filter((a) => a.st === 'pending').length : 0,
    mine: mine ? { id: mine.id, st: mine.st, t: mine.t, note: mine.st !== 'pending' ? mine.note || '' : '', wait: left } : null,
    team: Object.values(S.users).filter(isStaff).map((x) => Object.assign(publicUser(x), { staffRole: x.role })).sort((a, b) => ['owner', 'admin', 'mod'].indexOf(a.staffRole) - ['owner', 'admin', 'mod'].indexOf(b.staffRole)).slice(0, 60) };
}
function setCfg(b) {
  const c = cfg();
  if (b.on !== undefined) c.on = !!b.on;
  if (b.intro !== undefined) c.intro = clean(b.intro, 800);
  if (Array.isArray(b.qs)) c.qs = b.qs.map((q) => clean(q, 200)).filter(Boolean).slice(0, 12);
  if (b.minDays !== undefined) c.minDays = Math.max(0, Math.min(365, Math.trunc(b.minDays) || 0));
  if (b.cooldown !== undefined) c.cooldown = Math.max(0, Math.min(365, Math.trunc(b.cooldown) || 0));
  S.store.touch('meta'); return c;
}
function appEmbed(a) {
  const u = S.users[a.uid] || {}; const ST = { pending: ['⏳ Pendiente', '#f59e0b'], accepted: ['✅ Aceptada', '#22c55e'], rejected: ['❌ Rechazada', '#ef4444'] }[a.st];
  return { title: `📝 Solicitud de @${u.username || '?'}`, color: ST[1], thumb: a.uid, desc: a.qs.map((q, i) => `**${q}**\n${a.answers[i] || '—'}`).join('\n\n').slice(0, 1900),
    fields: [['Estado', ST[0]], ['Cuenta creada', '<t:' + (u.created || 0) + '>'], ['Nivel', String(require('./progress').levelOfUser ? require('./progress').levelOfUser(u) : 1)], ['Avisos', String((u.warnings || []).length)]].concat(a.by ? [['Revisada por', '@' + ((S.users[a.by] || {}).username || '?') + (a.note ? ' — ' + a.note : '')]] : []) };
}
function apply(u, answers) {
  const c = cfg(); if (!c.on) throw new HttpError(400, 'closed', 'Las solicitudes para el staff están cerradas ahora mismo');
  if (!u.verified) throw new HttpError(403, 'not_verified', 'Verifica tu correo primero');
  if (isStaff(u)) throw new HttpError(400, 'already', 'Ya formas parte del staff');
  if (isBanned(u) || (u.mutedUntil && u.mutedUntil > now())) throw new HttpError(403, 'sanctioned', 'No puedes aplicar mientras tienes una sanción');
  if (c.minDays && now() - (u.created || now()) < c.minDays * 864e5) throw new HttpError(400, 'too_new', `Tu cuenta necesita al menos ${c.minDays} días`);
  const prev = latest(u.id);
  if (prev && prev.st === 'pending') throw new HttpError(400, 'pending', 'Tu solicitud ya se está revisando');
  if (prev && prev.st === 'rejected' && c.cooldown && now() - (prev.at2 || prev.t) < c.cooldown * 864e5) throw new HttpError(400, 'cooldown', `Podrás volver a aplicar dentro de ${Math.ceil((c.cooldown * 864e5 - (now() - (prev.at2 || prev.t))) / 864e5)} días`);
  const qs = qsOf(); const ans = (Array.isArray(answers) ? answers : []).map((x) => clean(x, 1500));
  if (qs.some((q, i) => !ans[i] || ans[i].length < 2)) throw new HttpError(400, 'answers', 'Responde a todas las preguntas');
  const a = { id: rid(10), uid: u.id, qs, answers: ans.slice(0, qs.length), st: 'pending', t: now() }; apps()[a.id] = a; S.store.touch('staffapps');
  const sv = modsServer(); const ch = sv.channels.map((id) => S.channels[id]).find((x) => x && x.staffApps);
  if (ch) { const m = C2().postAs(sv, ch, STAFF_BOT, '', { sa: a.id, em: appEmbed(a), bt: [{ id: 'sa_ok:' + a.id, label: '✅ Aceptar', style: 'primary' }, { id: 'sa_no:' + a.id, label: '❌ Rechazar', style: 'danger' }] }); if (m) { a.mid = m.id; a.ch = ch.id; } }
  hub.pushMany(Object.values(S.users).filter(isAdmin).map((x) => x.id), { t: 'notice', text: `📝 New staff application from @${u.username}`, es: `📝 Nueva solicitud para el staff de @${u.username}` });
  return { ok: true, id: a.id };
}
function listApps(st) {
  const list = Object.values(apps()).filter((a) => !st || st === 'all' || a.st === st).sort((a, b) => b.t - a.t).slice(0, 150);
  return { apps: list.map((a) => { const u = S.users[a.uid] || {}; return { id: a.id, uid: a.uid, qs: a.qs, answers: a.answers, st: a.st, t: a.t, by: a.by || '', at2: a.at2 || 0, note: a.note || '', created: u.created || 0, warns: (u.warnings || []).length, role: u.role || 'user', banned: isBanned(u) }; }),
    users: Object.fromEntries([...new Set(list.flatMap((a) => [a.uid, a.by]).filter(Boolean))].filter((id) => S.users[id]).map((id) => [id, publicUser(S.users[id])])) };
}
function decide(reviewer, id, accept, note) {
  if (!isAdmin(reviewer)) throw new HttpError(403, 'forbidden', 'Solo los administradores y el dueño pueden decidir');
  const a = apps()[id]; if (!a) throw new HttpError(404, 'no_app', 'Solicitud no encontrada');
  if (a.st !== 'pending') throw new HttpError(400, 'done', 'Esta solicitud ya está revisada');
  if (a.uid === reviewer.id) throw new HttpError(403, 'forbidden', 'No puedes revisar tu propia solicitud');
  const u = S.users[a.uid];
  a.st = accept ? 'accepted' : 'rejected'; a.by = reviewer.id; a.at2 = now(); a.note = clean(note, 300); S.store.touch('staffapps');
  if (accept && u && (u.role || 'user') === 'user') { u.role = 'mod'; S.store.touch('users'); hub.push(u.id, { t: 'me', user: require('./state').selfUser(u) }); syncStaff(u); }
  audit(accept ? 'staffapp_accept' : 'staffapp_reject', reviewer.id, (u || {}).username || a.uid);
  if (u) hub.push(u.id, { t: 'notice', text: accept ? '🎉 Your application was accepted: you are now a Nebulix moderator! Check the Nebulix Mods server.' : `Your staff application was not accepted this time.${a.note ? ' Note: ' + a.note : ''}`, es: accept ? '🎉 ¡Tu solicitud ha sido aceptada: ya eres moderador/a de Nebulix! Mira el servidor Nebulix Mods.' : `Tu solicitud para el staff no ha sido aceptada esta vez.${a.note ? ' Nota: ' + a.note : ''}` });
  const sv = S.servers[S.meta.modsId]; const ch = sv && a.ch && S.channels[a.ch];
  if (ch) { const m = chat().logOf(ch.id).find((x) => x.id === a.mid); if (m) { m.em = appEmbed(a); m.bt = null; S.store.touchLog('c_' + ch.id); hub.pushMany(P.viewersOf(sv, ch), { t: 'msg_edit', ch: ch.id, id: m.id, c: m.c, e: 0, em: m.em, bt: null }); } }
  return { ok: true };
}

// ---------------- server events ----------------
const evs = (sv) => (sv.events = Array.isArray(sv.events) ? sv.events : []);
const evView = (e, uid) => ({ id: e.id, title: e.title, desc: e.desc, emoji: e.emoji, at: e.at, ch: e.ch, by: e.by, going: e.going.length, me: !!uid && e.going.includes(uid), live: e.at <= now() && !e.ended, ended: !!e.ended });
const evButtons = (sv, e) => (e.ended ? null : [{ id: 'ev:' + e.id, label: T(sv, '⭐ Interested', '⭐ Me interesa') + ' · ' + e.going.length, style: 'primary' }]);
function evEmbed(sv, e) { return { title: (e.emoji || '📅') + ' ' + e.title, color: e.ended ? '#64748b' : '#ec4899', desc: e.desc || '', fields: [[T(sv, 'When', 'Cuándo'), '<t:' + e.at + '>'], [T(sv, 'Where', 'Dónde'), e.ch && S.channels[e.ch] ? '#' + S.channels[e.ch].name : '—'], [T(sv, 'Interested', 'Interesados'), String(e.going.length)]] }; }
function upcoming(sv) { const t = now(); return evs(sv).filter((e) => !e.ended && e.at > t - 6 * 36e5).sort((a, b) => a.at - b.at); }
function createEvent(sv, u, b) {
  if (upcoming(sv).length >= 20) throw new HttpError(400, 'too_many', 'Up to 20 upcoming events');
  const title = clean(b.title, 80); if (title.length < 2) throw new HttpError(400, 'bad_title', T(sv, 'Give the event a title', 'Ponle un título al evento'));
  const at = Number(b.at); if (!Number.isFinite(at) || at < now() - 60000 || at > now() + 180 * 864e5) throw new HttpError(400, 'bad_date', T(sv, 'Pick a date in the next 6 months', 'Elige una fecha en los próximos 6 meses'));
  const ch = b.ch && sv.channels.includes(b.ch) ? b.ch : '';
  const e = { id: rid(8), title, desc: clean(b.desc, 600), emoji: /^\p{Extended_Pictographic}/u.test(String(b.emoji || '')) ? [...String(b.emoji)][0] : '📅', at, ch, by: u.id, going: [u.id], created: now() };
  evs(sv).push(e);
  const ach = b.announce && sv.channels.includes(b.announce) ? S.channels[b.announce] : null;
  if (ach) { const m = CM().botSay(sv, ach, b.ping ? '@everyone' : '', { em: evEmbed(sv, e), bt: evButtons(sv, e), ev: e.id }); if (m) { e.mid = m.id; e.ach = ach.id; } }
  S.store.touch('servers'); push(sv);
  return { event: evView(e, u.id) };
}
function refreshEvMsg(sv, e) {
  const ch = e.ach && S.channels[e.ach]; if (!ch) return; const m = chat().logOf(ch.id).find((x) => x.id === e.mid); if (!m) return;
  m.em = evEmbed(sv, e); m.bt = evButtons(sv, e); S.store.touchLog('c_' + ch.id); hub.pushMany(P.viewersOf(sv, ch), { t: 'msg_edit', ch: ch.id, id: m.id, c: m.c, e: 0, em: m.em, bt: m.bt });
}
function rsvp(sv, u, id) {
  const e = evs(sv).find((x) => x.id === id); if (!e || e.ended) throw new HttpError(404, 'no_event', T(sv, 'This event is over', 'Este evento ya terminó'));
  const i = e.going.indexOf(u.id); if (i >= 0) e.going.splice(i, 1); else e.going.push(u.id);
  S.store.touch('servers'); refreshEvMsg(sv, e); return { going: i < 0, n: e.going.length };
}
function deleteEvent(sv, id) { const e = evs(sv).find((x) => x.id === id); if (!e) throw new HttpError(404, 'no_event', 'Not found'); e.ended = true; refreshEvMsg(sv, e); sv.events = evs(sv).filter((x) => x.id !== id); S.store.touch('servers'); push(sv); }
function tick() {
  const t = now();
  for (const sv of Object.values(S.servers)) {
    if (!Array.isArray(sv.events) || !sv.events.length) continue; let changed = false;
    for (const e of sv.events) {
      if (e.ended) continue;
      if (!e.r15 && e.at - t <= 15 * 60000 && e.at > t) { e.r15 = true; changed = true; hub.pushMany(e.going.filter((id) => sv.members[id]), { t: 'notice', text: `⏰ “${e.title}” starts in 15 minutes (${sv.name})`, es: `⏰ «${e.title}» empieza en 15 minutos (${sv.name})` }); }
      if (!e.started && e.at <= t) {
        e.started = true; changed = true; const ch = (e.ach && S.channels[e.ach]) || (e.ch && S.channels[e.ch]);
        if (ch && sv.channels.includes(ch.id)) CM().botSay(sv, ch, T(sv, `🔴 **${e.title}** is starting now!`, `🔴 ¡**${e.title}** empieza ahora!`) + (e.ch ? ' → #' + (S.channels[e.ch] || {}).name : ''), { m: e.going.filter((id) => sv.members[id]).slice(0, 50) });
        hub.pushMany(e.going.filter((id) => sv.members[id]), { t: 'notice', text: `🔴 “${e.title}” is starting now (${sv.name})`, es: `🔴 «${e.title}» empieza ahora (${sv.name})` });
      }
      if (!e.ended && e.at < t - 6 * 36e5) { e.ended = true; changed = true; refreshEvMsg(sv, e); }
    }
    if (changed) { sv.events = sv.events.filter((e) => !e.ended || e.at > t - 30 * 864e5).slice(-60); S.store.touch('servers'); }
  }
}
let timer = null; function start() { if (timer) return; timer = setInterval(() => { try { tick(); } catch (e) { console.error('[community3] tick', e); } }, 20000); timer.unref && timer.unref(); try { modsServer(); syncAll(); } catch (e) { console.error('[community3] mods', e); } }

// ---------------- insights ----------------
function insights(sv) {
  const DAY = 864e5; const today = Math.floor(now() / DAY) * DAY; const days = Array.from({ length: 14 }, (_, i) => today - (13 - i) * DAY);
  const msgs = new Array(14).fill(0); const joins = new Array(14).fill(0); const byCh = {}; const byUser = {}; let week = 0;
  for (const id of sv.channels) {
    const ch = S.channels[id]; if (!ch) continue; const log = chat().logOf(id);
    for (let i = log.length - 1; i >= 0; i--) { const m = log[i]; if (m.t < days[0]) break; if (m.a === 'bot' || m.a === 'system') continue; const d = Math.floor((m.t - days[0]) / DAY); if (d >= 0 && d < 14) msgs[d]++; if (m.t >= now() - 7 * DAY) { week++; byCh[id] = (byCh[id] || 0) + 1; byUser[m.a] = (byUser[m.a] || 0) + 1; } }
  }
  for (const mem of Object.values(sv.members)) { const d = Math.floor(((mem.joined || 0) - days[0]) / DAY); if (d >= 0 && d < 14) joins[d]++; }
  const ids = Object.keys(sv.members);
  return { days, msgs, joins, week, members: ids.length, online: ids.filter((id) => hub.online(id)).length, channels: sv.channels.length, roles: sv.roles.length,
    topChannels: Object.entries(byCh).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id, n]) => ({ id, name: (S.channels[id] || {}).name || '?', emoji: (S.channels[id] || {}).emoji || '', n })),
    topMembers: Object.entries(byUser).filter(([id]) => S.users[id]).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id, n]) => ({ user: publicUser(S.users[id]), n })),
    tickets: (C2().ticketStats(sv) || {}).open || 0, events: upcoming(sv).length };
}

// ---------------- entry rules ----------------
const screenOf = (sv) => (sv.screen = Object.assign({ on: false, text: '' }, sv.screen || {}));
function setScreen(sv, b) {
  const s = screenOf(sv);
  if (b.text !== undefined) s.text = clean(b.text, 2000);
  if (b.on !== undefined) { const was = s.on; s.on = !!b.on && !!s.text; if (s.on && !was) for (const m of Object.values(sv.members)) m.ok = true; } // people already inside are not asked
  S.store.touch('servers'); push(sv); return s;
}
const exempt = (sv, u) => P.isServerOwner(sv, u) || ['kick', 'ban', 'timeout', 'manage_messages', 'manage_server'].some((p) => P.can(sv, u, p));
function needScreen(sv, u) { const s = sv.screen; if (!s || !s.on) return; const mem = sv.members[u.id]; if (!mem || mem.ok || exempt(sv, u)) return; throw new HttpError(403, 'screen', T(sv, 'Accept the server rules first', 'Primero acepta las normas del servidor')); }
function acceptScreen(sv, u) { const mem = sv.members[u.id]; if (!mem) throw new HttpError(403, 'not_member', 'Join this server first'); mem.ok = true; mem.okAt = now(); S.store.touch('servers'); return { ok: true }; }
const screenView = (sv, u) => { const s = sv.screen; if (!s || !s.on) return null; const mem = sv.members[u.id]; return { text: s.text, ok: !!(mem && (mem.ok || exempt(sv, u))) }; };

// ---------------- developer mode ----------------
function devInfo(sv, u) {
  const { logOf } = chat();
  return { id: sv.id, name: sv.name, ownerId: sv.ownerId, created: sv.created, official: !!sv.official, staff: !!sv.staff,
    channels: sv.channels.map((id) => S.channels[id]).filter((c) => c && P.canView(sv, c, u)).map((c) => ({ id: c.id, name: c.name, kind: c.kind || 'text', cat: c.cat || '', private: P.isPrivate(c), messages: logOf(c.id).length, last: (logOf(c.id).slice(-1)[0] || {}).id || null })),
    cats: (sv.cats || []).map((c) => ({ id: c.id, name: c.name })), roles: sv.roles.map((r) => ({ id: r.id, name: r.name, perms: r.perms })), everyone: sv.everyone,
    members: Object.keys(sv.members).length, bots: (sv.devbots || []).map((b) => ({ id: b.id, name: b.name, kind: b.kind, used: b.used || 0, last: b.last || 0 })), addons: Object.keys(sv.addons || {}).filter((k) => sv.addons[k].on), api: '/api/bot/v1' };
}
const canDev = (sv, u) => P.isServerOwner(sv, u) || isAdmin(u) || P.can(sv, u, 'manage_server');

// ---------------- buttons ----------------
function button(sv, ch, m, u, id) {
  if (id.startsWith('ev:')) return rsvp(sv, u, id.slice(3));
  if (id.startsWith('sa_ok:') || id.startsWith('sa_no:')) { if (!isAdmin(u)) throw new HttpError(403, 'forbidden', 'Solo los administradores y el dueño pueden decidir'); return decide(u, id.slice(6), id.startsWith('sa_ok:'), ''); }
  throw new HttpError(404, 'no_button', 'Unknown button');
}

module.exports = { modsServer, syncStaff, syncAll, staffView, setCfg, apply, listApps, decide, createEvent, rsvp, deleteEvent, upcoming, evView, insights, setScreen, screenOf, needScreen, acceptScreen, screenView, devInfo, canDev, button, start };
