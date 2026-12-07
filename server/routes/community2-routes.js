'use strict';
// Routes for Community+ (see server/community2.js): layout and categories, add-on bots, your own bots and webhooks
// (and their public Bot API), ticket types, moderator applications and importing from Discord.
const { S, publicUser } = require('../state');
const P = require('../perms');
const C2 = require('../community2');
const { HttpError } = require('../util');

module.exports = function register(r, H) {
  const { serverOf, channelOf, needMember, serverView, allMembers } = H;
  const hub = require('../state').hub;
  const manager = (sv, u) => { if (!P.can(sv, u, 'manage_server')) throw new HttpError(403, 'forbidden', 'You need the Manage server permission'); };
  const push = (sv) => hub.pushMany(allMembers(sv), { t: 'server', id: sv.id });

  // ----- categories and channel order -----
  r.post('/api/servers/:id/categories', { auth: true, verified: true, limit: [30, 600000, 'user'] }, async (c) => {
    const sv = serverOf(c.params.id); P.need(sv, c.user, 'manage_channels', 'You cannot manage channels');
    const cat = C2.addCat(sv, c.body.name); push(sv); return { category: cat };
  });
  r.put('/api/servers/:id/layout', { auth: true, verified: true, limit: [60, 600000, 'user'] }, async (c) => {
    const sv = serverOf(c.params.id); P.need(sv, c.user, 'manage_channels', 'You cannot manage channels');
    C2.setLayout(sv, c.body || {}); push(sv); return { server: serverView(sv, c.user) };
  });

  // ----- add-on bots -----
  r.get('/api/servers/:id/addons', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); needMember(sv, c.user); return { addons: C2.addonsView(sv) }; });
  r.patch('/api/servers/:id/addons/:k', { auth: true, verified: true, limit: [60, 600000, 'user'] }, async (c) => { const sv = serverOf(c.params.id); manager(sv, c.user); return C2.setAddon(sv, c.params.k, c.body || {}); });

  // ----- your own bots and webhooks (management) -----
  r.get('/api/servers/:id/devbots', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); manager(sv, c.user); return { bots: C2.devbots(sv).map(C2.botView) }; });
  r.post('/api/servers/:id/devbots', { auth: true, verified: true, limit: [20, 3600000, 'user'] }, async (c) => { const sv = serverOf(c.params.id); manager(sv, c.user); return C2.createBot(sv, c.user, c.body || {}); });
  r.post('/api/servers/:id/devbots/:bid/token', { auth: true, verified: true, limit: [20, 3600000, 'user'] }, async (c) => { const sv = serverOf(c.params.id); manager(sv, c.user); return C2.rotateBot(sv, c.params.bid); });
  r.delete('/api/servers/:id/devbots/:bid', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); manager(sv, c.user); C2.deleteBot(sv, c.params.bid); return { ok: true }; });

  // ----- public Bot API (Authorization: Bot <token>) -----
  const botAuth = (c) => C2.botFromToken(String(c.req.headers.authorization || '').replace(/^Bot\s+/i, ''));
  r.get('/api/bot/v1/me', { noOrigin: true }, async (c) => { const { sv, bot } = botAuth(c); return { bot: C2.botView(bot), server: { id: sv.id, name: sv.name, icon: sv.icon, members: Object.keys(sv.members).length }, channels: C2.botChannels(sv) }; });
  r.get('/api/bot/v1/channels/:cid/messages', { noOrigin: true }, async (c) => {
    const { sv } = botAuth(c); const ch = channelOf(c.params.cid); if (ch.serverId !== sv.id || P.isPrivate(ch)) throw new HttpError(404, 'no_channel', 'Channel not found');
    const { logOf } = require('./chat').internals; const log = logOf(ch.id); const limit = Math.min(Math.max(parseInt(c.query.limit, 10) || 50, 1), 100);
    const after = String(c.query.after || ''); const list = (after ? log.filter((m) => m.id > after) : log.slice(-limit)).slice(0, limit);
    return { messages: list.map((m) => ({ id: m.id, t: m.t, content: m.c, author: m.a === 'bot' ? { bot: true, name: m.b ? m.b.n : 'Bot' } : m.a === 'system' ? { system: true } : (S.users[m.a] ? { id: m.a, username: S.users[m.a].username, name: S.users[m.a].displayName || S.users[m.a].username } : null), mentions: m.m || [], reply: m.r || null })) };
  });
  r.post('/api/bot/v1/channels/:cid/messages', { noOrigin: true }, async (c) => { const { sv, bot } = botAuth(c); return { message: C2.botPost(sv, bot, channelOf(c.params.cid), c.body || {}) }; });
  // Discord-compatible incoming webhook: POST {content, username, embeds:[{title, description, color, fields, footer}]}
  r.post('/api/hooks/:key/:secret', { noOrigin: true, limit: [60, 60000] }, async (c) => {
    const { sv, bot } = C2.botFromToken(`${c.params.key}.${c.params.secret}`);
    if (bot.kind !== 'hook') throw new HttpError(404, 'not_found', 'Not found');
    const m = C2.botPost(sv, bot, S.channels[bot.ch], c.body || {});
    if (c.query.wait === 'true') return { id: m.id, channel_id: bot.ch, content: m.c };
    c.res.writeHead(204); c.res.end(); return undefined;
  });

  // ----- tickets v2 -----
  r.get('/api/servers/:id/tickets2', { auth: true, verified: true }, async (c) => {
    const sv = serverOf(c.params.id); needMember(sv, c.user); const cfg = C2.tk2(sv);
    const staff = P.can(sv, c.user, 'manage_channels') || P.can(sv, c.user, 'manage_messages');
    return { types: cfg.types, logCh: staff ? cfg.logCh : '', rating: cfg.rating, stats: staff ? C2.ticketStats(sv) : null };
  });
  r.patch('/api/servers/:id/tickets2', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); manager(sv, c.user); return C2.setTickets(sv, c.body || {}); });
  r.post('/api/servers/:id/tickets2/open', { auth: true, verified: true, limit: [10, 600000, 'user'] }, async (c) => { const sv = serverOf(c.params.id); needMember(sv, c.user); return C2.openTyped(sv, c.user, String(c.body.type || ''), c.body.answers); });
  r.post('/api/servers/:id/tickets2/panel', { auth: true, verified: true, limit: [30, 600000, 'user'] }, async (c) => {
    const sv = serverOf(c.params.id); manager(sv, c.user); const ch = S.channels[c.body.ch];
    if (!ch || ch.serverId !== sv.id) throw new HttpError(400, 'bad_channel', 'Pick a channel of this server');
    const types = C2.tk2(sv).types; if (!types.length) throw new HttpError(400, 'no_types', 'Create at least one ticket type first');
    const es = require('../community').cfgOf(sv).lang !== 'en';
    return { message: require('../community').botSay(sv, ch, '', { em: { title: String(c.body.title || '').slice(0, 100) || (es ? '🎫 Centro de soporte' : '🎫 Support center'), color: '#5865f2', desc: String(c.body.text || '').slice(0, 1000) || (es ? 'Elige el tipo de ticket que necesitas:' : 'Pick the kind of ticket you need:'), fields: types.map((t) => [t.emoji + ' ' + t.name, t.desc || '—']) }, bt: types.map((t) => ({ id: 'tkt:' + t.id, label: t.emoji + ' ' + t.name, style: 'ghost' })) }) };
  });

  // ----- moderator applications -----
  r.get('/api/servers/:id/modapp', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); needMember(sv, c.user); return C2.maView(sv, c.user); });
  r.patch('/api/servers/:id/modapp', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); manager(sv, c.user); C2.setMaCfg(sv, c.body || {}); push(sv); return C2.maView(sv, c.user); });
  r.post('/api/servers/:id/modapp/apply', { auth: true, verified: true, limit: [5, 3600000, 'user'] }, async (c) => { const sv = serverOf(c.params.id); return C2.apply(sv, c.user, c.body.answers); });
  r.get('/api/servers/:id/modapp/list', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); if (!C2.canReview(sv, c.user)) throw new HttpError(403, 'forbidden', 'Only managers can review applications'); return C2.listApps(sv, c.query.st || ''); });
  r.post('/api/servers/:id/modapp/:aid/decide', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); if (!C2.canReview(sv, c.user)) throw new HttpError(403, 'forbidden', 'Only managers can review applications'); return C2.decide(sv, c.user, c.params.aid, !!c.body.accept, c.body.note); });
  r.post('/api/servers/:id/modapp/panel', { auth: true, verified: true, limit: [20, 600000, 'user'] }, async (c) => {
    const sv = serverOf(c.params.id); manager(sv, c.user); const ch = S.channels[c.body.ch]; if (!ch || ch.serverId !== sv.id) throw new HttpError(400, 'bad_channel', 'Pick a channel of this server');
    const v = C2.maView(sv, c.user); if (!v.on) throw new HttpError(400, 'closed', 'Open applications first');
    const es = require('../community').cfgOf(sv).lang !== 'en';
    return { message: require('../community').botSay(sv, ch, '', { em: { title: '🛡️ ' + v.title, color: '#8b5cf6', desc: v.desc || (es ? '¿Quieres ayudar a cuidar la comunidad? Pulsa el botón y rellena la solicitud.' : 'Want to help look after the community? Press the button and fill in the application.') }, bt: [{ id: 'ma_open', label: es ? '📝 Aplicar' : '📝 Apply', style: 'primary' }] }) };
  });

  // ----- import from Discord -----
  r.post('/api/import/discord/preview', { auth: true, verified: true, limit: [20, 600000, 'user'], bodyLimit: 2 << 20 }, async (c) => {
    const b = c.body || {};
    if (b.builtin) { const tpl = C2.TEMPLATES[b.builtin]; if (!tpl) throw new HttpError(404, 'no_template', 'Unknown template'); return { plan: JSON.parse(JSON.stringify(tpl)) }; }
    if (b.json) { let data = b.json; if (typeof data === 'string') { try { data = JSON.parse(data); } catch { throw new HttpError(400, 'bad_json', 'Invalid JSON'); } } return { plan: C2.planFrom(data) }; }
    const code = C2.templateCode(b.template); if (!code) throw new HttpError(400, 'bad_link', 'Paste a template link like https://discord.new/AbCdEf');
    return { plan: C2.planFrom(await C2.fetchTemplate(code)) };
  });
  r.post('/api/import/discord/apply', { auth: true, verified: true, limit: [6, 3600000, 'user'], bodyLimit: 2 << 20 }, async (c) => {
    const b = c.body || {}; const plan = b.plan; if (!plan || !Array.isArray(plan.channels)) throw new HttpError(400, 'bad_plan', 'Nothing to import');
    let sv;
    if (b.server) { sv = serverOf(b.server); manager(sv, c.user); P.need(sv, c.user, 'manage_channels', 'You cannot manage channels'); if (b.roles !== false) P.need(sv, c.user, 'manage_roles', 'You cannot manage roles'); }
    else {
      if (Object.values(S.servers).filter((s) => s.ownerId === c.user.id).length >= 5) throw new HttpError(400, 'too_many', 'You can own up to 5 servers');
      const { rid, now } = require('../util'); const name = String(b.name || plan.name || 'Discord').trim().slice(0, 32); if (name.length < 2) throw new HttpError(400, 'bad_name', 'Server name must be 2-32 characters');
      sv = { id: 's' + rid(6), name, icon: typeof (b.icon || plan.icon) === 'string' && (b.icon || plan.icon).length <= 8 ? (b.icon || plan.icon) : '🎮', desc: String(plan.desc || '').slice(0, 200), ownerId: c.user.id, official: false, public: false, created: now(), members: { [c.user.id]: { role: 'owner', joined: now(), roles: [] } }, channels: [], bans: {}, roles: [], everyone: P.DEFAULT_EVERYONE.slice() };
      S.servers[sv.id] = sv;
    }
    // a manager who is not the owner cannot create roles with permissions they do not have themselves
    const allowed = P.isServerOwner(sv, c.user) ? null : P.permsOf(sv, c.user);
    const res = C2.applyPlan(sv, plan, { roles: b.roles !== false, channels: b.channels !== false, allowed });
    if (!sv.channels.length) require('./chat').internals.createChannel(sv, 'general', '');
    S.store.touch('servers'); push(sv);
    return Object.assign({ server: serverView(sv, c.user) }, res);
  });
  r.post('/api/channels/:id/import', { auth: true, verified: true, limit: [30, 3600000, 'user'], bodyLimit: 4 << 20 }, async (c) => {
    const ch = channelOf(c.params.id); const sv = serverOf(ch.serverId); manager(sv, c.user);
    return C2.importMessages(sv, ch, c.user, c.body.messages, String(c.body.source || '').slice(0, 32));
  });
  void publicUser;
};
