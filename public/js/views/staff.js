// Nebulix 16.13 — The Nebulix team: who moderates Nebulix, the form to apply for moderator and, for admins and the
// owner, the review of applications (accept gives the moderator role and a seat in the Nebulix Mods server). #/staff
import { h, mount, fmt } from '../util.js';
import { t } from '../i18n.js';
import { api } from '../api.js';
import { S } from '../state.js';
import { icon } from '../icons.js';
import { avatarEl } from '../cosmetics.js';
import { toast, toastErr, loading, emptyState, field, segEl, switchEl, confirmBox } from '../ui.js';

const ROLE = { owner: ['👑', 'Owner'], admin: ['⭐', 'Admin'], mod: ['🛡️', 'Moderator'] };
export default {
  title: () => t('Nebulix team'),
  async mount(root, ctx) {
    const go = (ctx && ctx.go) || ((r) => { location.hash = '#/' + r; });
    const inner = h('div.inner.sf'); mount(root, inner, loading());
    let v; let filter = 'pending'; let tab = 'apply';
    async function load() { try { v = await api.get('/api/staff/apply'); paint(); } catch (e) { mount(inner, emptyState('alert', t('Could not load this'), e.message)); } }
    function applyBox() {
      if (v.staff) return h('div.sf-card.ok', h('div.sf-big', '🛡️'), h('div', h('h3', t('You are part of the Nebulix team')), h('p.small.muted', t('Your role: {r}', { r: t(ROLE[v.role] ? ROLE[v.role][1] : v.role) })), h('button.btn.primary', { onClick: () => go('chat') }, icon('users', 15), t('Open the Nebulix Mods server'))));
      if (v.mine && v.mine.st === 'pending') return h('div.sf-card', h('div.sf-big', '⏳'), h('div', h('h3', t('Your application is being reviewed')), h('p.small.muted', t('Sent on {d}. You will get a notification with the answer.', { d: fmt.date(v.mine.t) }))));
      if (!v.on) return h('div.sf-card', h('div.sf-big', '🔒'), h('div', h('h3', t('Applications are closed right now')), h('p.small.muted', t('Come back later: the team opens them when it needs more moderators.'))));
      if (v.mine && v.mine.st === 'rejected' && v.mine.wait) return h('div.sf-card', h('div.sf-big', '🕒'), h('div', h('h3', t('Your last application was not accepted')), v.mine.note ? h('p.small', '“' + v.mine.note + '”') : null, h('p.small.muted', t('You can apply again in {n} days.', { n: v.mine.wait }))));
      if (v.minDays && v.ageDays < v.minDays) return h('div.sf-card', h('div.sf-big', '🌱'), h('div', h('h3', t('Your account is very new')), h('p.small.muted', t('You can apply when your account is {n} days old.', { n: v.minDays }))));
      const inputs = v.qs.map(() => h('textarea.input', { rows: 3, maxlength: 1500 })); const err = h('div.error.small');
      return h('div.sf-card.form', h('h3', '📝 ' + t('Apply for moderator')), v.intro ? h('p.small', v.intro) : h('p.small.muted', t('Moderators keep Nebulix safe and friendly: they answer reports, help new people and stop spam. Answer honestly; the admins read every application.')),
        v.mine && v.mine.st === 'rejected' ? h('div.cp-prev.small', '❌ ' + t('Your last application was not accepted.'), v.mine.note ? h('div.muted', '“' + v.mine.note + '”') : null) : null,
        v.qs.map((q, i) => field(q, inputs[i])), err,
        h('button.btn.primary', { onClick: async (e) => { const b = e.currentTarget; b.disabled = true; err.textContent = ''; try { await api.post('/api/staff/apply', { answers: inputs.map((x) => x.value) }); toast(t('Application sent. Good luck!'), 'good'); await load(); } catch (er) { err.textContent = er.message; b.disabled = false; } } }, icon('send', 15), t('Send application')));
    }
    async function reviewBox(el) {
      mount(el, loading()); let r; try { r = await api.get('/api/staff/apps?st=' + filter); } catch (e) { mount(el, emptyState('alert', e.message)); return; }
      const U = (id) => r.users[id] || { username: '?', displayName: '?' };
      const qs = h('textarea.input', { rows: 6 }, v.qs.join('\n')); const intro = h('textarea.input', { rows: 2, maxlength: 800, placeholder: t('Text shown above the form (optional)') }, v.intro || '');
      const saveCfg = async (patch) => { try { v = await api.patch('/api/staff/config', patch); toast(t('Saved'), 'good'); paint(); } catch (e) { toastErr(e); } };
      mount(el,
        h('div.row', { style: 'gap:8px;align-items:center;flex-wrap:wrap' }, h('h3.grow', t('Applications')), segEl([['pending', t('Pending')], ['accepted', t('Accepted')], ['rejected', t('Rejected')], ['all', t('All')]], filter, (x) => { filter = x; reviewBox(el); })),
        r.apps.length ? r.apps.map((a) => h('details.cp-app.' + a.st, { open: a.st === 'pending' },
          h('summary', avatarEl(U(a.uid), { size: 30 }), h('b.grow', U(a.uid).displayName || U(a.uid).username, ' ', h('span.tiny.muted', '@' + U(a.uid).username)),
            h('span.tiny.muted', t('Account: {d}', { d: fmt.date(a.created) }) + ' · ' + t('{n} warnings', { n: a.warns }) + (a.banned ? ' · ⛔' : '') + ' · ' + fmt.dt(a.t)), h('span.pill', { pending: '⏳ ' + t('Pending'), accepted: '✅ ' + t('Accepted'), rejected: '❌ ' + t('Rejected') }[a.st])),
          h('div.cp-answers', a.qs.map((q, i) => h('div', h('b.small', q), h('p.small', a.answers[i] || '—')))),
          h('div.row', { style: 'gap:6px' }, h('button.btn.sm.ghost', { onClick: () => go('profile', U(a.uid).username) }, icon('user', 13), t('View profile'))),
          a.st === 'pending' ? (() => { const note = h('input.input', { maxlength: 300, placeholder: t('Note for the applicant (optional)') });
            const decide = async (accept) => { if (accept && !(await confirmBox(t('Make @{n} a Nebulix moderator?', { n: U(a.uid).username })))) return; try { await api.post(`/api/staff/apps/${a.id}/decide`, { accept, note: note.value }); toast(accept ? t('Accepted: @{n} is now a moderator', { n: U(a.uid).username }) : t('Rejected'), 'good'); reviewBox(el); } catch (e) { toastErr(e); } };
            return h('div.row', { style: 'gap:6px;align-items:center;margin-top:8px' }, note, h('button.btn.sm.primary', { onClick: () => decide(true) }, '✅ ' + t('Accept')), h('button.btn.sm.danger', { onClick: () => decide(false) }, '❌ ' + t('Reject'))); })()
            : h('div.tiny.muted', (a.by ? t('Reviewed by {n}', { n: '@' + U(a.by).username }) + ' · ' + fmt.dt(a.at2) : '') + (a.note ? ' · “' + a.note + '”' : '')))) : h('p.muted', t('No applications here.')),
        h('hr'), h('h3', t('Settings')),
        h('div.bt-row', h('div.grow', h('b', t('Applications open'))), switchEl(v.on, (x) => saveCfg({ on: x }))),
        field(t('Intro'), intro), field(t('Questions (one per line)'), qs),
        h('div.row', { style: 'gap:8px' }, field(t('Minimum account age (days)'), h('input.input', { type: 'number', min: 0, max: 365, value: v.minDays, style: 'width:110px', onChange: (e) => saveCfg({ minDays: Number(e.target.value) }) })), field(t('Days before applying again'), h('input.input', { type: 'number', min: 0, max: 365, value: v.cooldown, style: 'width:110px', onChange: (e) => saveCfg({ cooldown: Number(e.target.value) }) }))),
        h('button.btn.primary', { style: 'align-self:flex-start', onClick: () => saveCfg({ intro: intro.value, qs: qs.value.split('\n') }) }, t('Save')));
    }
    function paint() {
      const body = h('div.col', { style: 'gap:14px' });
      mount(inner, h('div.page-title', h('div', h('h2', icon('shield', 22), ' ', t('Nebulix team')), h('p', t('The people who keep Nebulix safe. Want to help? Apply to be a moderator.')))),
        v.review ? segEl([['apply', t('Team')], ['review', t('Applications') + (v.pending ? ` (${v.pending})` : '')]], tab, (x) => { tab = x; paint(); }) : null, body);
      if (tab === 'review' && v.review) { reviewBox(body); return; }
      mount(body, applyBox(),
        h('h3', t('The team')), h('div.sf-team', v.team.map((u) => h('button.sf-mem', { type: 'button', onClick: () => go('profile', u.username) }, avatarEl(u, { size: 44 }), h('b', u.displayName || u.username), h('span.tiny.muted', (ROLE[u.staffRole] || ['', ''])[0] + ' ' + t((ROLE[u.staffRole] || ['', u.staffRole])[1]))))));
    }
    await load();
  },
};
