// Community+ (Nebulix 16.12): channel types and categories, add-on bots, your own bots and webhooks, tickets with
// types and questions, moderator applications and importing a server from Discord.
import { h, mount, fmt } from '../util.js';
import { t } from '../i18n.js';
import { api } from '../api.js';
import { S } from '../state.js';
import { icon } from '../icons.js';
import { avatarEl } from '../cosmetics.js';
import { modal, field, switchEl, toast, toastErr, loading, emptyState, confirmBox, copyBtn, segEl } from '../ui.js';
import { can, roleChip } from './chat-roles.js';

export const KINDS = [['text', 'Text', 'hash'], ['announce', 'Announcements', 'bell'], ['rules', 'Rules', 'book'], ['voice', 'Voice', 'volume'], ['media', 'Media', 'image'], ['suggest', 'Suggestions', 'spark'], ['count', 'Counting', 'list'], ['star', 'Starboard', 'star']];
export function chIcon(ch) { const k = KINDS.find((x) => x[0] === (ch.kind || 'text')); if (ch.ticket) return 'mail'; if ((!ch.kind || ch.kind === 'text') && ch.readOnly) return 'lock'; return k ? k[2] : 'hash'; }
export const chLabel = (ch) => (ch.emoji ? ch.emoji + ' ' : '') + ch.name;
const chans = (sv) => sv.channels.filter((c) => !c.private);
const chSel = (sv, val, onChange, none = t('Pick a channel')) => h('select.input', { onChange: (e) => onChange(e.target.value) }, h('option', { value: '' }, none), chans(sv).map((c) => h('option', { value: c.id, selected: c.id === val }, '#' + chLabel(c))));
const roleSel = (sv, val, onChange, none = t('None')) => h('select.input', { onChange: (e) => onChange(e.target.value) }, h('option', { value: '' }, none), (sv.roles || []).map((r) => h('option', { value: r.id, selected: r.id === val }, (r.icon ? r.icon + ' ' : '') + r.name)));
const row = (label, input, hint) => h('div.bt-row', h('div.grow', h('b', label), hint ? h('div.tiny.muted', hint) : null), input);
const roleChecks = (sv, selected, onToggle) => h('div.bt-chips', (sv.roles || []).map((r) => h('button.bt-chip' + (selected.includes(r.id) ? '.on' : ''), { type: 'button', onClick: () => onToggle(r.id) }, roleChip(r))));

// ---------------- channel fields (create / settings) ----------------
export function channelFields(sv, ch = {}) {
  const kind = h('select.input', { 'aria-label': t('Channel type') }, KINDS.map(([v, l]) => h('option', { value: v, selected: (ch.kind || 'text') === v }, t(l))));
  const cat = h('select.input', { 'aria-label': t('Category') }, h('option', { value: '' }, t('No category')), (sv.cats || []).map((c) => h('option', { value: c.id, selected: c.id === ch.cat }, c.name)));
  const emoji = h('input.input', { value: ch.emoji || '', maxlength: 8, placeholder: '💬', style: 'width:70px;text-align:center;font-size:18px', 'aria-label': t('Emoji') });
  const hint = h('div.tiny.muted');
  const HINT = { announce: 'Only moderators can post. Members get the news.', rules: 'Read-only channel for the rules.', voice: 'A voice room with its own chat.', media: 'For images, clips and art.', suggest: 'Needs the Suggestions bot: every message becomes a suggestion people vote on.', count: 'Needs the Counting bot: members count up one by one.', star: 'Needs the Starboard bot: the most starred messages are copied here.' };
  const upd = () => { hint.textContent = HINT[kind.value] ? t(HINT[kind.value]) : ''; }; kind.addEventListener('change', upd); upd();
  const el = h('div.col', { style: 'gap:8px' }, h('div.row', { style: 'gap:8px;align-items:flex-end' }, field(t('Emoji'), emoji), h('div.grow', field(t('Type'), kind))), hint, field(t('Category'), cat));
  el.get = () => ({ kind: kind.value, cat: cat.value, emoji: emoji.value.trim() });
  return el;
}

// ---------------- categories and order ----------------
export async function layoutModal(sv, onSaved) {
  let cats = (sv.cats || []).map((c) => ({ id: c.id, name: c.name }));
  let order = sv.channels.map((c) => ({ id: c.id, cat: c.cat || '', label: chLabel(c), icon: chIcon(c) }));
  const body = h('div.col.cp-layout');
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= order.length) return; [order[i], order[j]] = [order[j], order[i]]; paint(); };
  function paint() {
    const groups = [{ id: '', name: t('No category') }].concat(cats);
    mount(body, h('p.small.muted', t('Group channels into categories and change their order. Members see them like this in the list.')),
      h('div.row', { style: 'gap:8px' }, h('button.btn.sm', { onClick: () => { cats.push({ id: 'new' + Date.now(), name: t('New category') }); paint(); } }, icon('plus', 13), t('Add category'))),
      groups.map((g) => h('div.cp-group', h('div.cp-ghead', g.id ? [h('input.input.sm', { value: g.name, maxlength: 32, onInput: (e) => { g.name = e.target.value; } }), h('button.btn.sm.ghost', { title: t('Delete category'), onClick: () => { cats = cats.filter((c) => c !== g); order.forEach((o) => { if (o.cat === g.id) o.cat = ''; }); paint(); } }, icon('trash', 13))] : h('b.small.muted', g.name)),
        order.map((o, i) => (o.cat === g.id ? h('div.cp-ch', icon(o.icon, 14), h('span.grow', o.label),
          h('select.input.sm', { onChange: (e) => { o.cat = e.target.value; paint(); } }, groups.map((x) => h('option', { value: x.id, selected: x.id === o.cat }, x.name))),
          h('button.btn.sm.ghost', { 'aria-label': t('Move up'), onClick: () => move(i, -1) }, icon('up', 13)), h('button.btn.sm.ghost', { 'aria-label': t('Move down'), onClick: () => move(i, 1) }, icon('down', 13))) : null)))));
  }
  paint();
  const r = await modal({ title: t('Categories and order'), cls: 'wide', body, actions: [{ label: t('Cancel'), value: null }, { label: t('Save'), kind: 'primary', value: 'save', onClick: async () => {
    try { await api.put(`/api/servers/${sv.id}/layout`, { cats: cats.map((c) => ({ id: c.id, name: c.name })), order: order.map((o) => ({ id: o.id, cat: o.cat })) }); } catch (e) { toastErr(e); return false; }
  } }] });
  if (r === 'save') { toast(t('Saved'), 'good'); onSaved && onSaved(); }
}

// ---------------- bots ----------------
const ADDON_INFO = { suggest: 'Members post ideas in #suggestions (or with /sugerir) and everyone votes 👍 👎. Moderators approve or reject them.', count: 'A counting game: members count 1, 2, 3… one at a time. Break the chain and it starts again.', star: 'Messages that get enough ⭐ reactions are copied to #starboard.', trivia: '/trivia posts a question with 4 answers. The first right answer wins XP.' };
export async function renderBots(body, sv, ctx = {}) {
  mount(body, loading()); let a; let mine = [];
  try { a = (await api.get(`/api/servers/${sv.id}/addons`)).addons; if (can(sv, 'manage_server')) mine = (await api.get(`/api/servers/${sv.id}/devbots`)).bots; } catch (e) { mount(body, emptyState('alert', e.message)); return; }
  const isMgr = can(sv, 'manage_server');
  const setA = async (k, patch) => { try { const r = await api.patch(`/api/servers/${sv.id}/addons/${k}`, patch); if (r.channel) toast(t('Channel created'), 'good'); ctx.onChanged && ctx.onChanged(); renderBots(body, sv, ctx); } catch (e) { toastErr(e); } };
  const showToken = (r) => modal({ title: r.url ? t('Webhook created') : t('Bot token'), body: h('div.col', h('p.small', r.url ? t('Send a POST with JSON {"content": "..."} to this URL. It works like a Discord webhook, so tools that post to Discord can post here.') : t('Use this token in the Authorization header: Bot <token>. Keep it secret: anyone with it can post as the bot.')),
    h('div.row', { style: 'gap:6px' }, h('code.cp-secret.grow', r.url ? location.origin + r.url : r.token), copyBtn(r.url ? location.origin + r.url : r.token)), h('div.tiny.muted', t('It will not be shown again. You can make a new one later.'))), actions: [{ label: t('Done'), kind: 'primary' }] });
  const nm = h('input.input', { maxlength: 32, placeholder: t('My bot') }); const ic = h('input.input', { maxlength: 8, placeholder: '🤖', style: 'width:70px;text-align:center' }); let kind = 'app'; let hch = '';
  const hookCh = h('div', { style: 'display:none' }, field(t('Channel'), chSel(sv, '', (v) => { hch = v; })));
  mount(body,
    h('h4', t('Bots you can add')),
    h('div.cp-bots', Object.entries(a).map(([k, x]) => h('div.cp-bot' + (x.on ? '.on' : ''), h('div.cp-bicon', x.icon), h('div.grow', h('b', x.name), h('div.tiny.muted', t(ADDON_INFO[k])), x.on && x.channel ? h('button.btn.sm.ghost', { onClick: () => ctx.onChannel && ctx.onChannel(x.channel) }, '#', (sv.channels.find((c) => c.id === x.channel) || {}).name || '') : null,
      x.on && k === 'star' && isMgr ? h('div.row', { style: 'gap:6px;align-items:center;margin-top:4px' }, h('span.tiny', t('Stars needed')), h('input.input.sm', { type: 'number', min: 1, max: 50, value: x.n || 3, style: 'width:70px', onChange: (e) => setA(k, { n: Number(e.target.value) }) })) : null,
      x.on && k === 'trivia' && isMgr ? h('div.row', { style: 'gap:6px;align-items:center;margin-top:4px' }, h('span.tiny', t('XP per right answer')), h('input.input.sm', { type: 'number', min: 0, max: 500, value: x.xp === undefined ? 50 : x.xp, style: 'width:80px', onChange: (e) => setA(k, { xp: Number(e.target.value) }) })) : null),
      isMgr ? h('button.btn.sm' + (x.on ? '' : '.primary'), { onClick: () => setA(k, { on: !x.on }) }, x.on ? t('Remove') : t('Add')) : h('span.pill', x.on ? t('Added') : t('Off'))))),
    isMgr ? [h('hr'), h('h4', t('Your own bots and webhooks')),
      h('p.small.muted', t('Make a bot with its own name and icon and control it from your code with the Bot API, or a webhook that posts in one channel (Discord-compatible).')),
      mine.length ? h('div.col', { style: 'gap:6px' }, mine.map((b) => h('div.cp-dev', h('span.cp-bicon.sm', b.icon), h('div.grow', h('b', b.name), ' ', h('span.pill', b.kind === 'hook' ? 'WEBHOOK' : 'BOT'), h('div.tiny.muted', (b.kind === 'hook' ? '#' + ((sv.channels.find((c) => c.id === b.ch) || {}).name || '?') + ' · ' : '') + t('{n} requests', { n: b.used }) + (b.last ? ' · ' + fmt.dt(b.last) : ''))),
        h('button.btn.sm', { title: t('New token'), onClick: async () => { if (!(await confirmBox(t('Make a new token? The old one stops working.')))) return; try { showToken(await api.post(`/api/servers/${sv.id}/devbots/${b.id}/token`, {})); } catch (e) { toastErr(e); } } }, icon('key', 13)),
        h('button.btn.sm.ghost', { onClick: async () => { if (!(await confirmBox(t('Delete {n}?', { n: b.name }), { danger: true }))) return; try { await api.del(`/api/servers/${sv.id}/devbots/${b.id}`); renderBots(body, sv, ctx); } catch (e) { toastErr(e); } } }, icon('trash', 13))))) : h('p.muted.small', t('None yet.')),
      h('div.cp-new', segEl([['app', t('Bot (API)')], ['hook', 'Webhook']], 'app', (v) => { kind = v; hookCh.style.display = v === 'hook' ? '' : 'none'; }),
        h('div.row', { style: 'gap:8px;align-items:flex-end' }, field(t('Icon'), ic), h('div.grow', field(t('Name'), nm))), hookCh,
        h('button.btn.primary', { style: 'align-self:flex-start', onClick: async () => { try { const r = await api.post(`/api/servers/${sv.id}/devbots`, { kind, name: nm.value, icon: ic.value, ch: hch }); showToken(r); renderBots(body, sv, ctx); } catch (e) { toastErr(e); } } }, icon('plus', 13), t('Create'))),
      h('details.cp-docs', h('summary', t('Bot API')), h('pre.small', `GET  ${location.origin}/api/bot/v1/me\nGET  ${location.origin}/api/bot/v1/channels/<id>/messages?after=<messageId>\nPOST ${location.origin}/api/bot/v1/channels/<id>/messages\n     {"content": "Hola", "embeds": [{"title": "…", "description": "…", "color": 5793266}]}\n\nHeader: Authorization: Bot <token>\n${t('Up to 30 requests per minute.')}`))] : null);
}

// ---------------- tickets v2 ----------------
export async function renderTickets2(el, sv, ctx = {}) {
  let r; try { r = await api.get(`/api/servers/${sv.id}/tickets2`); } catch (e) { mount(el, emptyState('alert', e.message)); return; }
  const isMgr = can(sv, 'manage_server'); let types = r.types.map((x) => Object.assign({}, x, { qs: x.qs.slice(), staff: x.staff.slice() }));
  const save = async (patch) => { try { await api.patch(`/api/servers/${sv.id}/tickets2`, patch); toast(t('Saved'), 'good'); renderTickets2(el, sv, ctx); } catch (e) { toastErr(e); } };
  const st = r.stats;
  let pch = ''; const pt = h('input.input', { placeholder: t('Support center'), maxlength: 100 }); const px = h('textarea.input', { rows: 2, maxlength: 1000, placeholder: t('Pick the kind of ticket you need:') });
  const typeEl = (x, i) => h('div.cp-type', h('div.row', { style: 'gap:6px;align-items:center' }, h('input.input', { value: x.emoji, maxlength: 8, style: 'width:56px;text-align:center', onInput: (e) => { x.emoji = e.target.value; } }), h('input.input.grow', { value: x.name, maxlength: 40, placeholder: t('Name'), onInput: (e) => { x.name = e.target.value; } }), h('button.btn.sm.ghost', { onClick: () => { types.splice(i, 1); paint(); } }, icon('trash', 13))),
    h('input.input', { value: x.desc, maxlength: 120, placeholder: t('Short description'), onInput: (e) => { x.desc = e.target.value; } }),
    h('textarea.input', { rows: 3, placeholder: t('Questions the member answers when opening it (one per line, up to 5)'), onInput: (e) => { x.qs = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 5); } }, x.qs.join('\n')),
    h('div.field', h('label.tiny', t('Extra staff roles for this type')), roleChecks(sv, x.staff, (id) => { x.staff = x.staff.includes(id) ? x.staff.filter((y) => y !== id) : [...x.staff, id]; paint(); })));
  const box = h('div.col', { style: 'gap:8px' });
  function paint() {
    mount(box, types.map(typeEl), h('div.row', { style: 'gap:8px' }, types.length < 8 ? h('button.btn.sm', { onClick: () => { types.push({ id: '', emoji: '🎫', name: '', desc: '', qs: [], staff: [] }); paint(); } }, icon('plus', 13), t('Add type')) : null, h('button.btn.sm.primary', { onClick: () => save({ types }) }, t('Save types'))));
  }
  paint();
  mount(el, h('hr'), h('h4', t('Tickets+')),
    st ? h('div.cp-stats', h('div', h('b', String(st.open)), h('span.tiny.muted', t('open'))), h('div', h('b', String(st.total)), h('span.tiny.muted', t('in total'))), h('div', h('b', st.avg ? st.avg + ' ⭐' : '—'), h('span.tiny.muted', t('{n} ratings', { n: st.rated }))),
      st.staff.length ? h('div.grow', h('span.tiny.muted', t('Most tickets handled')), h('div.row', { style: 'gap:6px;flex-wrap:wrap' }, st.staff.map((x) => h('span.pill', avatarEl(x.user, { size: 16, frame: false }), ' ' + (x.user.displayName || x.user.username) + ' · ' + x.n)))) : null) : null,
    isMgr ? [h('p.small.muted', t('Ticket types: each one gets its own button, questions and staff. The member answers the questions before the ticket opens; staff can claim it and the member rates the help when it closes.')), box,
      row(t('Transcript channel'), chSel(sv, r.logCh, (v) => save({ logCh: v }), t('Off')), t('When a ticket closes, a summary with the transcript is posted there.')),
      row(t('Ask for a rating when it closes'), switchEl(r.rating, (v) => save({ rating: v }))),
      h('h4', t('Post the ticket center')), field(t('Channel'), chSel(sv, '', (v) => { pch = v; })), field(t('Title'), pt), field(t('Text'), px),
      h('button.btn.primary', { style: 'align-self:flex-start', onClick: async () => { if (!pch) return toast(t('Pick a channel'), 'info'); try { await api.post(`/api/servers/${sv.id}/tickets2/panel`, { ch: pch, title: pt.value, text: px.value }); toast(t('Panel posted'), 'good'); } catch (e) { toastErr(e); } } }, t('Post panel'))]
      : r.types.length ? h('div.row', { style: 'gap:6px;flex-wrap:wrap' }, r.types.map((x) => h('button.btn', { onClick: () => ticketForm(sv, { type: x.id, name: x.name, emoji: x.emoji, qs: x.qs }, ctx.onChannel) }, x.emoji + ' ' + x.name))) : null);
}
export async function ticketForm(sv, form, onChannel) {
  const inputs = form.qs.map(() => h('textarea.input', { rows: 2, maxlength: 500 })); const err = h('div.error.small'); let out = null;
  if (!form.qs.length) { try { out = await api.post(`/api/servers/${sv.id}/tickets2/open`, { type: form.type, answers: [] }); } catch (e) { toastErr(e); return; } }
  else await modal({ title: form.emoji + ' ' + form.name, body: h('div.col', form.qs.map((q, i) => field(q, inputs[i])), err), actions: [{ label: t('Cancel'), value: null }, { label: t('Open ticket'), kind: 'primary', onClick: async () => { try { out = await api.post(`/api/servers/${sv.id}/tickets2/open`, { type: form.type, answers: inputs.map((x) => x.value) }); } catch (e) { err.textContent = e.message; return false; } } }] });
  if (out && out.channel) { toast(out.existing ? t('You already have an open ticket.') : t('Ticket created'), 'good'); onChannel && onChannel(out.channel); }
}

// ---------------- moderator applications ----------------
export async function applyModal(sv) {
  let v; try { v = await api.get(`/api/servers/${sv.id}/modapp`); } catch (e) { toastErr(e); return; }
  if (!v.on) return toast(t('Applications are closed in this server'), 'info');
  if (v.mine && v.mine.st === 'pending') return modal({ title: '🛡️ ' + v.title, body: h('p', t('Your application from {d} is being reviewed. You will get a notification with the answer.', { d: fmt.date(v.mine.t) })), actions: [{ label: t('OK'), kind: 'primary' }] });
  const inputs = v.qs.map(() => h('textarea.input', { rows: 3, maxlength: 1000 })); const err = h('div.error.small');
  const prev = v.mine ? h('div.cp-prev.small', v.mine.st === 'accepted' ? '✅ ' + t('Your last application was accepted.') : '❌ ' + t('Your last application was not accepted.'), v.mine.note ? h('div.muted', '“' + v.mine.note + '”') : null) : null;
  let sent = false;
  await modal({ title: '🛡️ ' + v.title, cls: 'wide', body: h('div.col', v.desc ? h('p.small', v.desc) : null, v.role ? h('div.small.muted', t('Role you get if accepted:'), ' ', roleChip(v.role)) : null, prev, v.qs.map((q, i) => field(q, inputs[i])), err),
    actions: [{ label: t('Cancel'), value: null }, { label: t('Send application'), kind: 'primary', onClick: async () => { try { await api.post(`/api/servers/${sv.id}/modapp/apply`, { answers: inputs.map((x) => x.value) }); sent = true; } catch (e) { err.textContent = e.message; return false; } } }] });
  if (sent) toast(t('Application sent. Good luck!'), 'good');
}
export async function renderApps(body, sv) {
  mount(body, loading()); let v; let list;
  try { v = await api.get(`/api/servers/${sv.id}/modapp`); list = v.review ? await api.get(`/api/servers/${sv.id}/modapp/list`) : null; } catch (e) { mount(body, emptyState('alert', e.message)); return; }
  const isMgr = can(sv, 'manage_server'); const save = async (patch) => { try { await api.patch(`/api/servers/${sv.id}/modapp`, patch); toast(t('Saved'), 'good'); renderApps(body, sv); } catch (e) { toastErr(e); } };
  const title = h('input.input', { value: v.title, maxlength: 60 }); const desc = h('textarea.input', { rows: 2, maxlength: 600, placeholder: t('What moderators do here and what you look for') }, v.desc); const qs = h('textarea.input', { rows: 6 }, v.qs.join('\n'));
  let pch = ''; let filter = 'pending';
  const listEl = h('div.col', { style: 'gap:8px' });
  const paintList = () => { const apps = list.apps.filter((a) => filter === 'all' || a.st === filter); const U = (id) => list.users[id] || { username: '?', displayName: '?' };
    mount(listEl, apps.length ? apps.map((a) => h('details.cp-app' + '.' + a.st, { open: a.st === 'pending' }, h('summary', avatarEl(U(a.uid), { size: 28 }), h('b.grow', U(a.uid).displayName || U(a.uid).username), h('span.tiny.muted', t('Level') + ' ' + a.level + ' · ' + t('{n} warnings', { n: a.warns }) + ' · ' + fmt.date(a.t)), h('span.pill', { pending: '⏳ ' + t('Pending'), accepted: '✅ ' + t('Accepted'), rejected: '❌ ' + t('Rejected') }[a.st])),
      h('div.cp-answers', a.qs.map((q, i) => h('div', h('b.small', q), h('p.small', a.answers[i] || '—')))),
      !a.member ? h('div.tiny.muted', t('This person is no longer in the server.')) : null,
      a.st === 'pending' ? (() => { const note = h('input.input', { maxlength: 300, placeholder: t('Note for the applicant (optional)') }); const decide = async (accept) => { try { await api.post(`/api/servers/${sv.id}/modapp/${a.id}/decide`, { accept, note: note.value }); toast(accept ? t('Accepted') : t('Rejected'), 'good'); renderApps(body, sv); } catch (e) { toastErr(e); } };
        return h('div.row', { style: 'gap:6px;align-items:center' }, note, h('button.btn.sm.primary', { onClick: () => decide(true) }, '✅ ' + t('Accept')), h('button.btn.sm.danger', { onClick: () => decide(false) }, '❌ ' + t('Reject'))); })()
        : h('div.tiny.muted', (a.by ? t('Reviewed by {n}', { n: '@' + U(a.by).username }) + ' · ' + fmt.dt(a.at2) : '') + (a.note ? ' · “' + a.note + '”' : '')))) : h('p.muted', t('No applications here.')));
  };
  mount(body,
    isMgr ? [row(t('Accept moderator applications'), switchEl(v.on, (x) => save({ on: x })), t('Members see “Apply for moderator” in the server menu.')),
      h('div.cp-cfg', field(t('Title'), title), field(t('Description'), desc), field(t('Questions (one per line)'), qs),
        h('div.row', { style: 'gap:8px;flex-wrap:wrap' }, field(t('Role given when accepted'), roleSel(sv, v.role ? v.role.id : '', (x) => save({ role: x }), t('No role'))), field(t('Notify in channel'), chSel(sv, v.ch, (x) => save({ ch: x }), t('Mod log channel')))),
        h('div.row', { style: 'gap:8px' }, field(t('Days in the server to apply'), h('input.input', { type: 'number', min: 0, max: 365, value: v.minDays, style: 'width:100px', onChange: (e) => save({ minDays: Number(e.target.value) }) })), field(t('Days before applying again'), h('input.input', { type: 'number', min: 0, max: 365, value: v.cooldown, style: 'width:100px', onChange: (e) => save({ cooldown: Number(e.target.value) }) }))),
        h('button.btn.primary', { style: 'align-self:flex-start', onClick: () => save({ title: title.value, desc: desc.value, qs: qs.value.split('\n') }) }, t('Save')),
        v.on ? h('div.row', { style: 'gap:8px;align-items:flex-end' }, h('div.grow', field(t('Post an “Apply” button in'), chSel(sv, '', (x) => { pch = x; }))), h('button.btn', { onClick: async () => { if (!pch) return toast(t('Pick a channel'), 'info'); try { await api.post(`/api/servers/${sv.id}/modapp/panel`, { ch: pch }); toast(t('Panel posted'), 'good'); } catch (e) { toastErr(e); } } }, t('Post panel'))) : null), h('hr')] : null,
    list ? [h('div.row', { style: 'gap:8px;align-items:center' }, h('h4.grow', t('Applications')), segEl([['pending', t('Pending')], ['accepted', t('Accepted')], ['rejected', t('Rejected')], ['all', t('All')]], filter, (x) => { filter = x; paintList(); })), listEl] : null);
  if (list) paintList();
}

// ---------------- import from Discord ----------------
const TPL = [['gaming', '🎮', 'Gaming'], ['study', '📚', 'Study'], ['friends', '🍕', 'Friends'], ['creators', '🎨', 'Creators']];
function planSummary(plan) {
  const byCat = new Map([['', []]]); (plan.cats || []).forEach((c) => byCat.set(c.key, [])); for (const c of plan.channels) (byCat.get(c.cat) || byCat.get('')).push(c);
  const KI = Object.fromEntries(KINDS.map(([k, , i]) => [k, i]));
  return h('div.cp-plan', h('div.row', { style: 'gap:8px;flex-wrap:wrap' }, h('span.pill', t('{n} channels', { n: plan.channels.length })), h('span.pill', t('{n} categories', { n: (plan.cats || []).length })), h('span.pill', t('{n} roles', { n: (plan.roles || []).length }))),
    (plan.roles || []).length ? h('div.bt-chips', plan.roles.map((r) => roleChip({ name: r.name, color: r.color }))) : null,
    h('div.cp-tree', [...byCat.entries()].filter(([, l]) => l.length).map(([k, l]) => h('div', k ? h('div.tiny.muted.cp-cat', ((plan.cats || []).find((c) => c.key === k) || {}).name || '') : null, l.map((c) => h('div.cp-ch.small', icon(KI[c.kind] || 'hash', 13), (c.emoji ? c.emoji + ' ' : '') + c.name, c.private ? icon('lock', 11) : null))))));
}
// target: a server object to import into, or null to create a new server
export async function importWizard(target, onDone) {
  let plan = null; let src = 'link'; const out = h('div'); const err = h('div.error.small');
  const link = h('input.input', { placeholder: 'https://discord.new/AbCdEfGh', 'aria-label': t('Template link') });
  const json = h('textarea.input', { rows: 4, placeholder: t('Paste the template JSON here') });
  const name = h('input.input', { maxlength: 32, placeholder: t('Server name') }); let wantRoles = true;
  const linkBox = h('div.col', { style: 'gap:6px' }, h('p.small.muted', t('In Discord: Server settings → Server template → Generate template, then copy the link. Channels, categories, roles and permissions are copied (not messages or members).')), link);
  const jsonBox = h('div.col', { style: 'gap:6px;display:none' }, json);
  const tplBox = h('div.cp-tpls', { style: 'display:none' }, TPL.map(([k, e, l]) => h('button.cp-tpl', { type: 'button', onClick: () => preview({ builtin: k }) }, h('span', e), h('b', t(l)))));
  const seg = segEl([['link', t('Discord template link')], ['json', 'JSON'], ['tpl', t('Nebulix templates')]], 'link', (v) => { src = v; linkBox.style.display = v === 'link' ? '' : 'none'; jsonBox.style.display = v === 'json' ? '' : 'none'; tplBox.style.display = v === 'tpl' ? '' : 'none'; fetchBtn.style.display = v === 'tpl' ? 'none' : ''; });
  async function preview(b) {
    err.textContent = ''; mount(out, loading());
    try { plan = (await api.post('/api/import/discord/preview', b)).plan; if (!name.value) name.value = plan.name || ''; mount(out, h('hr'), planSummary(plan), target ? h('label.row', { style: 'gap:8px;align-items:center' }, switchEl(true, (v) => { wantRoles = v; }), t('Also import the roles')) : field(t('Server name'), name)); }
    catch (e) { plan = null; mount(out); err.textContent = e.message; }
  }
  const fetchBtn = h('button.btn', { onClick: () => preview(src === 'json' ? { json: json.value } : { template: link.value }) }, icon('search', 14), t('Preview'));
  let res = null;
  await modal({ title: target ? t('Import from Discord into {n}', { n: target.name }) : t('Import a server from Discord'), cls: 'wide', body: h('div.col', seg, linkBox, jsonBox, tplBox, h('div.row', fetchBtn), err, out),
    actions: [{ label: t('Cancel'), value: null }, { label: t('Import'), kind: 'primary', onClick: async () => {
      if (!plan) { err.textContent = t('Preview it first'); return false; }
      try { res = await api.post('/api/import/discord/apply', { plan, server: target ? target.id : undefined, name: name.value, roles: wantRoles }); } catch (e) { err.textContent = e.message; return false; }
    } }] });
  if (res) { toast(t('Imported: {c} channels, {r} roles', { c: res.channels, r: res.roles }), 'good'); onDone && onDone(res.server); }
}
// messages exported with DiscordChatExporter (JSON) into one channel
export async function renderImport(body, sv, ctx = {}) {
  let ch = ''; const file = h('input', { type: 'file', accept: '.json,application/json' }); const status = h('div.small.muted');
  mount(body, h('h4', t('Channels, categories and roles')), h('p.small.muted', t('Copy the structure of a Discord server (from a template link) into this server, or start from a Nebulix template.')),
    h('button.btn.primary', { style: 'align-self:flex-start', onClick: () => importWizard(sv, () => ctx.onChanged && ctx.onChanged()) }, icon('download', 14), t('Import from Discord')),
    h('hr'), h('h4', t('Messages')), h('p.small.muted', t('Import the messages of a Discord channel exported with DiscordChatExporter (JSON format). They show with the original author name and a “Imported” tag. Up to 5000 per channel.')),
    field(t('Into channel'), chSel(sv, '', (v) => { ch = v; })), file, status,
    h('button.btn', { style: 'align-self:flex-start', onClick: async () => {
      if (!ch) return toast(t('Pick a channel'), 'info'); const f = file.files && file.files[0]; if (!f) return toast(t('Pick a JSON file'), 'info');
      if (f.size > 60 * 1024 * 1024) return toast(t('That file is too big (60 MB max)'), 'err');
      let data; try { data = JSON.parse(await f.text()); } catch { return toast(t('That is not a valid JSON file'), 'err'); }
      const list = Array.isArray(data) ? data : Array.isArray(data.messages) ? data.messages : null; if (!list) return toast(t('No messages found in that file'), 'err');
      const msgs = list.filter((m) => !m.type || m.type === 'Default' || m.type === 'Reply' || m.type === 0).map((m) => ({ id: m.id || m.ID, timestamp: m.timestamp || m.Timestamp, author: m.author ? { name: m.author.name, nickname: m.author.nickname } : undefined, content: m.content || m.Contents || '', attachments: (m.attachments || []).map((a) => a.url || a).filter(Boolean), embeds: (m.embeds || []).slice(0, 1) }));
      let done = 0; let total = 0;
      for (let i = 0; i < msgs.length && i < 5000; i += 500) {
        status.textContent = t('Importing… {n}/{t}', { n: Math.min(i, msgs.length), t: Math.min(msgs.length, 5000) });
        try { const r = await api.post(`/api/channels/${ch}/import`, { messages: msgs.slice(i, i + 500), source: 'Discord' }); done += r.imported; total = r.total; } catch (e) { toastErr(e); break; }
      }
      status.textContent = t('Imported {n} messages ({t} in this channel).', { n: done, t: total }); toast(t('Imported {n} messages', { n: done }), 'good');
    } }, icon('upload', 14), t('Import messages')));
}
