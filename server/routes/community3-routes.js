'use strict';
// Routes for Community 3 (see server/community3.js): Nebulix staff applications, server events, insights,
// entry rules and the developer mode.
const P = require('../perms');
const C3 = require('../community3');
const { HttpError } = require('../util');

module.exports = function register(r, H) {
  const { serverOf, needMember } = H;
  const manager = (sv, u) => { if (!P.can(sv, u, 'manage_server')) throw new HttpError(403, 'forbidden', 'You need the Manage server permission'); };
  const admin = (u) => { if (!require('../state').isAdmin(u)) throw new HttpError(403, 'forbidden', 'Admins only'); };
  C3.start();

  // ----- Nebulix staff applications -----
  r.get('/api/staff/apply', { auth: true }, async (c) => C3.staffView(c.user));
  r.post('/api/staff/apply', { auth: true, verified: true, limit: [3, 3600000, 'user'] }, async (c) => C3.apply(c.user, c.body.answers));
  r.get('/api/staff/apps', { auth: true, verified: true }, async (c) => { admin(c.user); return C3.listApps(String(c.query.st || 'pending')); });
  r.post('/api/staff/apps/:id/decide', { auth: true, verified: true, limit: [120, 600000, 'user'] }, async (c) => C3.decide(c.user, c.params.id, !!c.body.accept, c.body.note));
  r.patch('/api/staff/config', { auth: true, verified: true }, async (c) => { admin(c.user); C3.setCfg(c.body || {}); return C3.staffView(c.user); });

  // ----- events -----
  r.get('/api/servers/:id/events', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); needMember(sv, c.user); return { events: C3.upcoming(sv).map((e) => C3.evView(e, c.user.id)), canCreate: P.can(sv, c.user, 'manage_server') || P.can(sv, c.user, 'manage_channels') || P.can(sv, c.user, 'mention_everyone') }; });
  r.post('/api/servers/:id/events', { auth: true, verified: true, limit: [20, 3600000, 'user'] }, async (c) => {
    const sv = serverOf(c.params.id); needMember(sv, c.user);
    if (!(P.can(sv, c.user, 'manage_server') || P.can(sv, c.user, 'manage_channels') || P.can(sv, c.user, 'mention_everyone'))) throw new HttpError(403, 'forbidden', 'You cannot create events here');
    const b = Object.assign({}, c.body || {}); if (b.ping && !P.can(sv, c.user, 'mention_everyone')) b.ping = false;
    return C3.createEvent(sv, c.user, b);
  });
  r.post('/api/servers/:id/events/:eid/rsvp', { auth: true, verified: true, limit: [60, 60000, 'user'] }, async (c) => { const sv = serverOf(c.params.id); needMember(sv, c.user); return C3.rsvp(sv, c.user, c.params.eid); });
  r.delete('/api/servers/:id/events/:eid', { auth: true, verified: true }, async (c) => {
    const sv = serverOf(c.params.id); const e = (sv.events || []).find((x) => x.id === c.params.eid);
    if (!e) throw new HttpError(404, 'no_event', 'Not found');
    if (e.by !== c.user.id && !P.can(sv, c.user, 'manage_server')) throw new HttpError(403, 'forbidden', 'Only who created it or a manager can delete it');
    C3.deleteEvent(sv, e.id); return { ok: true };
  });

  // ----- insights, entry rules, developer mode -----
  r.get('/api/servers/:id/insights', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); manager(sv, c.user); return C3.insights(sv); });
  r.get('/api/servers/:id/screen', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); needMember(sv, c.user); return Object.assign({}, C3.screenOf(sv), { me: C3.screenView(sv, c.user) }); });
  r.patch('/api/servers/:id/screen', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); manager(sv, c.user); return C3.setScreen(sv, c.body || {}); });
  r.post('/api/servers/:id/screen/accept', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); return C3.acceptScreen(sv, c.user); });
  r.get('/api/servers/:id/dev', { auth: true, verified: true }, async (c) => { const sv = serverOf(c.params.id); if (!C3.canDev(sv, c.user)) throw new HttpError(403, 'forbidden', 'Developer mode is for server owners and managers'); return C3.devInfo(sv, c.user); });
};
