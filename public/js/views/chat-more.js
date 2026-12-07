// Community 3 (Nebulix 16.13): server events, insights, entry rules and the developer mode.
import { h, mount, fmt, ls, download } from '../util.js';
import { t } from '../i18n.js';
import { api } from '../api.js';
import { S } from '../state.js';
import { icon } from '../icons.js';
import { avatarEl } from '../cosmetics.js';
import { modal, field, switchEl, toast, toastErr, loading, emptyState, confirmBox } from '../ui.js';
import { can } from './chat-roles.js';

// ---------------- developer mode (server owners, managers and Nebulix admins) ----------------
export const canDevMode = () => !!S.me && (['owner', 'admin'].includes(S.me.role) || (S.servers || []).some((s) => s.ownerId === S.me.id || (s.myPerms || []).includes('manage_server')));
export const devOn = () => canDevMode() && ls('cm.dev') === true;
export function setDev(v) { ls('cm.dev', !!v); toast(v ? t('Developer mode on: you can copy IDs and see raw data') : t('Developer mode off'), 'good'); }
export const copyId = (id, what = 'ID') => navigator.clipboard.writeText(String(id)).then(() => toast(t('{w} copied: {id}', { w: what, id }), 'good', 1400));
export function jsonModal(title, obj) {
  const txt = JSON.stringify(obj, null, 2);
  return modal({ title, cls: 'wide', body: h('pre.cx-json', txt), actions: [{ label: t('Copy'), onClick: () => { navigator.clipboard.writeText(txt); toast(t('Copied!'), 'good', 1000); return false; } }, { label: t('Close'), kind: 'primary' }] });
}
export async function renderDev(body, sv) {
  mount(body, loading()); let d; try { d = await api.get(`/api/servers/${sv.id}/dev`); } catch (e) { mount(body, emptyState('alert', e.message)); return; }
  const idRow = (label, id) => h('div.cx-idrow', h('span.grow', label), h('code', id), h('button.btn.sm.ghost', { 'aria-label': t('Copy ID'), onClick: () => copyId(id) }, icon('copy', 13)));
  mount(body,
    h('div.row', { style: 'gap:8px;align-items:center' }, h('p.small.muted.grow', t('Developer mode shows the IDs and raw data of this server. Use them with the Bot API and webhooks.')), switchEl(devOn(), (v) => setDev(v), t('Developer mode'))),
    idRow(t('Server') + ' · ' + d.name, d.id),
    h('h4', t('Channels')), h('div.cx-ids', d.channels.map((c) => idRow(`#${c.name} · ${c.kind}${c.private ? ' · 🔒' : ''} · ${t('{n} messages', { n: c.messages })}`, c.id))),
    d.cats.length ? [h('h4', t('Categories')), h('div.cx-ids', d.cats.map((c) => idRow(c.name, c.id)))] : null,
    h('h4', t('Roles')), h('div.cx-ids', d.roles.map((r) => idRow(r.name + ' · ' + (r.perms.join(', ') || '—'), r.id))),
    d.bots.length ? [h('h4', t('Bots and webhooks')), h('div.cx-ids', d.bots.map((b) => idRow(`${b.name} · ${b.kind} · ${t('{n} requests', { n: b.used })}`, b.id)))] : null,
    h('h4', 'Bot API'), h('pre.small.cx-json', `GET  ${location.origin}${d.api}/me\nGET  ${location.origin}${d.api}/channels/<channelId>/messages?after=<messageId>\nPOST ${location.origin}${d.api}/channels/<channelId>/messages  {"content": "…"}\nAuthorization: Bot <token>`),
    h('div.row', { style: 'gap:8px' }, h('button.btn', { onClick: () => jsonModal(t('Raw data') + ' · ' + d.name, d) }, icon('terminal', 14), t('See JSON')), h('button.btn', { onClick: () => download(`nebulix-server-${d.id}.json`, JSON.stringify(d, null, 2), 'application/json') }, icon('download', 14), t('Download JSON'))));
}

// ---------------- events ----------------
const pad = (n) => String(n).padStart(2, '0');
const localInput = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function until(ms) { const s = Math.round((ms - Date.now()) / 1000); if (s <= 0) return t('Now'); const d = Math.floor(s / 86400); const hh = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60); return d ? t('in {d} d {h} h', { d, h: hh }) : hh ? t('in {h} h {m} min', { h: hh, m }) : t('in {m} min', { m: Math.max(1, m) }); }
export async function renderEvents(body, sv, ctx = {}) {
  mount(body, loading()); let r; try { r = await api.get(`/api/servers/${sv.id}/events`); } catch (e) { mount(body, emptyState('alert', e.message)); return; }
  const chans = sv.channels.filter((c) => !c.private);
  const title = h('input.input', { maxlength: 80, placeholder: t('Movie night, tournament, Q&A…') }); const desc = h('textarea.input', { rows: 2, maxlength: 600, placeholder: t('What will happen?') });
  const emoji = h('input.input', { maxlength: 4, value: '📅', style: 'width:64px;text-align:center;font-size:18px' }); const when = h('input.input', { type: 'datetime-local', value: localInput(Date.now() + 3600000) });
  const where = h('select.input', h('option', { value: '' }, t('No channel')), chans.map((c) => h('option', { value: c.id }, '#' + c.name)));
  const ann = h('select.input', h('option', { value: '' }, t('Do not announce')), chans.map((c) => h('option', { value: c.id }, '#' + c.name))); let ping = false;
  mount(body,
    r.events.length ? h('div.cx-events', r.events.map((e) => h('div.cx-ev' + (e.live ? '.live' : ''), h('div.cx-evico', e.emoji), h('div.grow', h('b', e.title), h('div.tiny.muted', fmt.dt(e.at) + ' · ' + (e.live ? '🔴 ' + t('Live now') : until(e.at)) + (e.ch ? ' · #' + ((sv.channels.find((c) => c.id === e.ch) || {}).name || '') : '')), e.desc ? h('div.small', e.desc) : null),
      h('button.btn.sm' + (e.me ? '.primary' : ''), { onClick: async () => { try { await api.post(`/api/servers/${sv.id}/events/${e.id}/rsvp`, {}); renderEvents(body, sv, ctx); } catch (er) { toastErr(er); } } }, (e.me ? '✓ ' : '⭐ ') + t('Interested') + ' · ' + e.going),
      e.ch ? h('button.btn.sm.ghost', { title: t('Go to channel'), onClick: () => ctx.onChannel && ctx.onChannel(e.ch) }, icon('fwd', 13)) : null,
      (e.by === S.me.id || can(sv, 'manage_server')) ? h('button.btn.sm.ghost', { 'aria-label': t('Delete'), onClick: async () => { if (!(await confirmBox(t('Delete the event “{n}”?', { n: e.title }), { danger: true }))) return; try { await api.del(`/api/servers/${sv.id}/events/${e.id}`); renderEvents(body, sv, ctx); ctx.onChanged && ctx.onChanged(); } catch (er) { toastErr(er); } } }, icon('trash', 13)) : null))) : h('p.muted', t('No upcoming events.')),
    r.canCreate ? [h('hr'), h('h4', t('New event')), h('div.row', { style: 'gap:8px;align-items:flex-end' }, field(t('Emoji'), emoji), h('div.grow', field(t('Title'), title))), field(t('Description'), desc),
      h('div.row', { style: 'gap:8px;flex-wrap:wrap' }, field(t('When'), when), field(t('Where'), where), field(t('Announce in'), ann)),
      can(sv, 'mention_everyone') ? h('label.row', { style: 'gap:8px;align-items:center' }, switchEl(false, (v) => { ping = v; }), t('Mention @everyone in the announcement')) : null,
      h('p.tiny.muted', t('Interested members get a notice 15 minutes before and when it starts.')),
      h('button.btn.primary', { style: 'align-self:flex-start', onClick: async () => { try { await api.post(`/api/servers/${sv.id}/events`, { title: title.value, desc: desc.value, emoji: emoji.value, at: new Date(when.value).getTime(), ch: where.value, announce: ann.value, ping }); toast(t('Event created'), 'good'); renderEvents(body, sv, ctx); ctx.onChanged && ctx.onChanged(); } catch (e) { toastErr(e); } } }, icon('plus', 14), t('Create event'))] : null);
}

// ---------------- insights ----------------
function bars(values, labels, color) {
  const max = Math.max(1, ...values);
  return h('div.cx-bars', values.map((v, i) => h('div.cx-bar', { title: `${labels[i]}: ${v}` }, h('i', { style: { height: Math.max(2, Math.round((v / max) * 100)) + '%', background: color } }), h('span.tiny.muted', labels[i]))));
}
export async function renderInsights(body, sv) {
  mount(body, loading()); let d; try { d = await api.get(`/api/servers/${sv.id}/insights`); } catch (e) { mount(body, emptyState('alert', e.message)); return; }
  const lab = d.days.map((ms) => new Date(ms).getDate() + '/' + (new Date(ms).getMonth() + 1));
  const tile = (n, l) => h('div.cx-tile', h('b', fmt.num(n)), h('span.tiny.muted', l));
  mount(body, h('div.cx-tiles', tile(d.members, t('members')), tile(d.online, t('online now')), tile(d.week, t('messages in 7 days')), tile(d.channels, t('channels')), tile(d.tickets, t('open tickets')), tile(d.events, t('upcoming events'))),
    h('h4', t('Messages per day (14 days)')), bars(d.msgs, lab, 'var(--accent)'),
    h('h4', t('New members per day (14 days)')), bars(d.joins, lab, '#22c55e'),
    h('div.cx-cols', h('div', h('h4', t('Most active channels (7 days)')), d.topChannels.length ? h('ol.cx-top', d.topChannels.map((c) => h('li', h('span.grow', (c.emoji ? c.emoji + ' ' : '#') + c.name), h('b', fmt.num(c.n))))) : h('p.muted.small', t('Nothing yet.'))),
      h('div', h('h4', t('Most active members (7 days)')), d.topMembers.length ? h('ol.cx-top', d.topMembers.map((m) => h('li', avatarEl(m.user, { size: 22, frame: false }), h('span.grow', m.user.displayName || m.user.username), h('b', fmt.num(m.n))))) : h('p.muted.small', t('Nothing yet.')))));
}

// ---------------- entry rules ----------------
export async function renderScreen(body, sv, ctx = {}) {
  mount(body, loading()); let s; try { s = await api.get(`/api/servers/${sv.id}/screen`); } catch (e) { mount(body, emptyState('alert', e.message)); return; }
  const txt = h('textarea.input', { rows: 8, maxlength: 2000, placeholder: t('1. Be respectful\n2. No spam or self-promotion\n3. Keep it safe for work') }, s.text || '');
  const save = async (patch) => { try { await api.patch(`/api/servers/${sv.id}/screen`, patch); toast(t('Saved'), 'good'); ctx.onChanged && ctx.onChanged(); renderScreen(body, sv, ctx); } catch (e) { toastErr(e); } };
  mount(body, h('p.small.muted', t('New members must read and accept these rules before they can write. People already in the server are not asked. Moderators are never asked.')),
    field(t('Rules'), txt), h('button.btn', { style: 'align-self:flex-start', onClick: () => save({ text: txt.value }) }, t('Save rules')),
    h('div.bt-row', h('div.grow', h('b', t('Ask new members to accept the rules')), !s.text ? h('div.tiny.muted', t('Write the rules first')) : null), switchEl(!!s.on, (v) => save({ text: txt.value, on: v }))));
}
// banner shown in place of the composer until the member accepts
export function screenBanner(sv, onDone) {
  return h('div.cx-screen', h('div.cx-sh', icon('book', 16), h('b', t('Server rules'))), h('div.cx-rules.small', sv.screen.text),
    h('button.btn.primary', { onClick: async () => { try { await api.post(`/api/servers/${sv.id}/screen/accept`, {}); sv.screen.ok = true; toast(t('Welcome! You can write now.'), 'good'); onDone && onDone(); } catch (e) { toastErr(e); } } }, '✓ ' + t('I have read and accept the rules')));
}
