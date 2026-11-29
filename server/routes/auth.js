'use strict';
const crypto = require('crypto');
const { promisify } = require('util');
const cfg = require('../config');
const { S, hub, selfUser, publicUser, audit, hasOwner } = require('../state');
const econ = require('../economy');
const mail = require('../mail');
const totp = require('../totp');
const { HttpError, rid, sha256, hmac, now, safeEqual, parseCookies, cookieStr, Limiter, Semaphore, V, WEAK, maskEmail } = require('../util');

const scrypt = promisify(crypto.scrypt);
const hashSem = new Semaphore(3);
const COOKIE = () => (cfg.secureCookies ? '__Host-nx_sid' : 'nx_sid');
const RESERVED = new Set(['vicstyles', 'nebulix', 'admin', 'administrator', 'mod', 'moderator', 'system', 'support', 'staff', 'nova', 'owner', 'root', 'official', 'everyone', 'here', 'null', 'undefined']);

async function hashPw(pw) {
  return hashSem.run(async () => {
    const salt = crypto.randomBytes(16);
    const h = await scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return `s1$${salt.toString('base64')}$${h.toString('base64')}`;
  });
}
async function checkPw(pw, stored) {
  return hashSem.run(async () => {
    const [v, s, h] = String(stored).split('$');
    if (v !== 's1') return false;
    const hh = await scrypt(pw, Buffer.from(s, 'base64'), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const want = Buffer.from(h, 'base64');
    return want.length === hh.length && crypto.timingSafeEqual(hh, want);
  });
}
let DUMMY = null;

function isLocalReq(req) {
  const ra = req.socket.remoteAddress;
  const loop = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
  return loop && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'] && cfg.isLoopbackHost(req.headers.host);
}

// On a private local server with no mail configured, the owner sees the code on screen instead of hunting the terminal.
function devCode(req, code) {
  if (cfg.devShowCode && !cfg.isPublic) return code;
  if (mail.mode() === 'console' && !cfg.isPublic && isLocalReq(req)) return code;
  return undefined;
}

// True on a public server that has no way to deliver email (codes would only reach the server log).
const noMail = () => mail.mode() === 'console' && cfg.isPublic;

function newUser({ username, email, pass, lang }) {
  const id = 'u' + rid(8);
  return {
    id, username, usernameLower: username.toLowerCase(), email, emailLower: (email || '').toLowerCase(), pass, verified: false,
    created: now(), lang, role: 'user', coins: 0, tx: [], inv: {}, eq: {}, daily: { last: 0, streak: 0 },
    displayName: username, bio: '', avatar: null, banner: null, bannerColor: null, proUntil: 0,
    friends: [], incoming: [], outgoing: [], blocked: [], settings: { dm: 'everyone' }, bookmarks: [], stats: {},
    uploadBytes: 0, themesPublished: 0, pub: null, keyBackup: null,
  };
}

function issueCode(u, kind) {
  const slot = kind === 'verify' ? 'vcode' : 'rcode';
  const prev = u[slot];
  if (prev && now() - prev.sent < 45000) throw new HttpError(429, 'too_soon', 'Wait a few seconds before requesting another code');
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  u[slot] = { h: hmac(cfg.secret, u.id + ':' + kind + ':' + code), exp: now() + 10 * 60000, tries: 0, sent: now() };
  S.store.touch('users');
  return code;
}
function checkCode(u, kind, code) {
  const slot = kind === 'verify' ? 'vcode' : 'rcode';
  const c = u[slot];
  if (!c || c.exp < now()) throw new HttpError(400, 'code_expired', 'This code expired. Request a new one.');
  if (c.tries >= 5) throw new HttpError(429, 'too_many_tries', 'Too many wrong codes. Request a new one.');
  c.tries++; S.store.touch('users');
  if (!/^\d{6}$/.test(String(code)) || !safeEqual(c.h, hmac(cfg.secret, u.id + ':' + kind + ':' + code))) throw new HttpError(400, 'bad_code', 'Wrong code');
  u[slot] = null;
}

// The emailed link carries the same one-time code, so opening it is the same as typing the code.
const linkFor = (kind, u, code) => `${cfg.appOrigin}/#/link?a=${kind}&u=${u.id}&c=${code}`;

// Alt accounts: besides the active session cookie, the browser keeps an HttpOnly list of the other accounts it is
// signed in to (their session tokens, max 5). Switching only swaps which of those sessions is active; every
// account still had to sign in with its own password (and 2FA) once.
const ALTS = () => (cfg.secureCookies ? '__Host-nx_alts' : 'nx_alts');
const MAX_ALTS = 5;
const HANDOFF = new Map(); /* one-time native → web view sign-in codes: sha256(code) → { uid, exp } */
function sessionOf(tok) {
  if (!tok || tok.length > 80) return null;
  const s = S.sessions[sha256(tok)]; if (!s || now() - s.created > 30 * 86400000) return null;
  const u = S.users[s.uid]; if (!u || u.deleted || (u.banned && (!u.banned.until || u.banned.until > now()))) return null;
  return u;
}
function altTokens(req) { return String(parseCookies(req.headers.cookie)[ALTS()] || '').split('.').filter((x) => /^[\w-]{20,80}$/.test(x)); }
function setCookies(c, active, alts) {
  const out = [];
  if (active !== undefined) out.push(cookieStr(COOKIE(), active || '', { maxAge: active ? 30 * 86400 : 0, secure: cfg.secureCookies }));
  if (alts !== undefined) out.push(cookieStr(ALTS(), alts.join('.'), { maxAge: alts.length ? 30 * 86400 : 0, secure: cfg.secureCookies }));
  addCookie(c, out); /* keeps cookies set earlier in the same response (the OAuth state cookie being cleared) */
}
function createSession(c, u) {
  const token = rid(32);
  S.sessions[sha256(token)] = { uid: u.id, created: now(), last: now(), ua: String(c.req.headers['user-agent'] || '').slice(0, 140), ip: sha256(c.ip + cfg.secret).slice(0, 8) };
  S.store.touch('sessions');
  // remember it next to the other accounts of this browser (one entry per account, newest first)
  const alts = [token, ...altTokens(c.req).filter((x) => { const o = sessionOf(x); return o && o.id !== u.id; })].slice(0, MAX_ALTS);
  setCookies(c, token, alts);
}

function fromRequest(req) {
  const tok = parseCookies(req.headers.cookie)[COOKIE()];
  if (!tok || tok.length > 80) return null;
  const sh = sha256(tok); const s = S.sessions[sh];
  if (!s) return null;
  if (now() - s.created > 30 * 86400000) { delete S.sessions[sh]; return null; }
  const u = S.users[s.uid];
  if (!u || u.deleted) return null;
  if (u.banned && (!u.banned.until || u.banned.until > now())) return null;
  if (now() - s.last > 300000) { s.last = now(); S.store.touch('sessions'); }
  return { user: u, session: s, sh };
}

function revokeUserSessions(uid, exceptHash) {
  for (const [h, s] of Object.entries(S.sessions)) if (s.uid === uid && h !== exceptHash) delete S.sessions[h];
  S.store.touch('sessions');
}

// Sign-in history (last 12): shown in Settings → Security so the owner can spot a login that was not theirs.
const devKey = (c) => sha256(c.ip + cfg.secret).slice(0, 8);
function noteLogin(c, u, ok) {
  const ua = String(c.req.headers['user-agent'] || '').slice(0, 140); const ip = devKey(c);
  const seen = (u.logins || []).some((l) => l.ok && l.ip === ip && l.ua === ua);
  u.logins = [{ t: now(), ua, ip, ok: !!ok }, ...(u.logins || [])].slice(0, 12); S.store.touch('users');
  if (ok && !seen && (u.logins.filter((l) => l.ok).length > 1) && u.email && !u.noEmail && mail.mode() !== 'console') mail.sendAlert(u.email, u.lang || 'en', { ua, when: new Date().toUTCString() }).catch((e) => console.error('[mail]', e.message));
}

function onVerified(u, req) {
  if (u.verified) return;
  u.verified = true;
  if (!u.welcomed) { u.welcomed = true; econ.adjust(u, 50, 'welcome'); }
  S.meta.verifiedCount = (S.meta.verifiedCount || 0) + 1;
  if (S.meta.verifiedCount <= 100) u.early = true;
  if (cfg.adminEmails.includes(u.emailLower)) u.role = 'owner';
  else if (!hasOwner() && isLocalReq(req)) u.role = 'owner';
  S.store.touch('meta'); S.store.touch('users');
  try { require('./chat').joinOfficial(u); } catch (e) { console.error('[auth] joinOfficial failed', e.message); }
  try { require('../progress').checkAchievements(u); } catch {}
}


// ----- Sign in with Google / GitHub (OAuth 2.0 authorization code; PKCE for Google) -----
// /api/oauth/<p>/start sets a short signed cookie (state, PKCE verifier, mode, where to go) and sends the browser to the
// provider; /api/oauth/<p>/callback checks that cookie, exchanges the code on the server and reads the profile.
// An account is found by its linked provider id; a verified provider email also links to a Nebulix account whose own
// email is verified (never to an unverified one, which anybody could have typed). Otherwise a new account is created.
// Accounts with two-step verification still need their code (/api/oauth/2fa).
const OAUTH = {
  google: { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'openid email profile', pkce: true },
  github: { auth: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', scope: 'read:user user:email', pkce: false },
};
// credentials: the admin panel (S.meta.oauth, owner only) wins over GOOGLE_/GITHUB_CLIENT_ID/_SECRET in the environment
const oauthCfg = (p) => { const m = (S.meta && S.meta.oauth && S.meta.oauth[p]) || {}; const e = (cfg.oauth && cfg.oauth[p]) || {}; return { id: m.id || e.id || '', secret: m.secret || e.secret || '', from: m.id ? 'admin' : e.id ? 'env' : null }; };
const oauthOn = (p) => { if (!OAUTH[p]) return false; const o = oauthCfg(p); return !!(o.id && o.secret); };
const OCOOKIE = () => (cfg.secureCookies ? '__Host-nx_oauth' : 'nx_oauth');
const OAUTH_2FA = new Map(); /* sha256(token) → { uid, exp } */
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sealO = (o) => { const v = b64u(JSON.stringify(o)); return v + '.' + hmac(cfg.secret, 'oauth:' + v); };
const openO = (s) => { const [v, sig] = String(s || '').split('.'); if (!v || !sig || !safeEqual(sig, hmac(cfg.secret, 'oauth:' + v))) return null; try { return JSON.parse(Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch { return null; } };
function addCookie(c, str) { const prev = c.res.getHeader('Set-Cookie'); c.res.setHeader('Set-Cookie', [].concat(prev || [], str)); }
function backTo(c, hash) { c.res.writeHead(302, { Location: '/#/' + hash, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); c.res.end(); }
async function oauthProfile(p, code, verifier) {
  const o = oauthCfg(p); const redirect = `${cfg.appOrigin}/api/oauth/${p}/callback`;
  const form = new URLSearchParams({ client_id: o.id, client_secret: o.secret, code, redirect_uri: redirect, grant_type: 'authorization_code' });
  if (OAUTH[p].pkce) form.set('code_verifier', verifier);
  const tr = await fetch(OAUTH[p].token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: form, signal: AbortSignal.timeout(10000) });
  const tok = await tr.json().catch(() => ({}));
  if (!tr.ok || !tok.access_token) throw new Error('token exchange failed: ' + (tok.error || tr.status));
  const H = { Authorization: 'Bearer ' + tok.access_token, Accept: 'application/json', 'User-Agent': 'Nebulix' };
  if (p === 'google') {
    const u = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: H, signal: AbortSignal.timeout(10000) })).json();
    if (!u.sub) throw new Error('no Google profile');
    return { id: String(u.sub), email: u.email_verified ? String(u.email || '').toLowerCase() : '', name: String(u.name || u.given_name || ''), login: String(u.email || '').split('@')[0] };
  }
  const u = await (await fetch('https://api.github.com/user', { headers: H, signal: AbortSignal.timeout(10000) })).json();
  if (!u.id) throw new Error('no GitHub profile');
  let email = '';
  try { const list = await (await fetch('https://api.github.com/user/emails', { headers: H, signal: AbortSignal.timeout(10000) })).json(); const m = Array.isArray(list) && list.find((e) => e.primary && e.verified); if (m) email = String(m.email).toLowerCase(); } catch {}
  return { id: String(u.id), email, name: String(u.name || ''), login: String(u.login || '') };
}
function freeUsername(prov) {
  let base = String(prov.login || prov.name || 'user').normalize('NFKD').replace(/[^\w]/g, '').slice(0, 16);
  if (base.length < 3) base = (base + 'user').slice(0, 16);
  for (let i = 0; i < 200; i++) {
    const n = i ? (base.slice(0, 20 - String(i).length) + i) : base;
    if (V.username(n) && !RESERVED.has(n.toLowerCase()) && !S.byName.has(n.toLowerCase())) return n;
  }
  return 'user' + rid(6).replace(/[^\w]/g, '').slice(0, 10);
}

module.exports = function register(r) {
  const loginIp = new Limiter(30, 600000); const loginId = new Limiter(8, 600000);

  r.get('/api/me', async (c) => {
    const p = require('./pay');
    return {
      user: c.user ? selfUser(c.user) : null,
      config: {
        brand: cfg.brand, creator: cfg.creator, version: cfg.VERSION, proxyOrigin: cfg.proxyOrigin, appOrigin: cfg.appOrigin,
        payments: p.enabled(), proLabels: p.labelsFor(c.user),
        ai: require('./ai').mode(), mail: mail.mode(), oauth: { google: oauthOn('google'), github: oauthOn('github') }, canMail: !noMail(), guestProxy: cfg.allowGuestProxy, signups: cfg.signupsOpen,
        fairNote: true, gamesDomain: !!cfg.gamesOrigin, gamesOrigin: cfg.gamesOrigin, lockdown: !!(S.meta && S.meta.lockdown && S.meta.lockdown.on),
      },
    };
  });

  r.post('/api/auth/signup', { limit: [8, 3600000] }, async (c) => {
    if (!cfg.signupsOpen) throw new HttpError(403, 'closed', 'Sign-ups are closed');
    const { username, password } = c.body; let email = String(c.body.email || '').trim(); const lang = ['es', 'pt', 'fr', 'de', 'it'].includes(c.body.lang) ? c.body.lang : 'en';
    if (!V.username(username)) throw new HttpError(400, 'bad_username', 'Username must be 3-20 characters: letters, numbers or _');
    if (email && !V.email(email)) throw new HttpError(400, 'bad_email', 'Enter a valid email address');
    if (email && noMail()) email = ''; // a public server with no mail service cannot confirm addresses: create the account without one
    if (!V.password(password)) throw new HttpError(400, 'bad_password', 'Password must be 8-128 characters');
    if (WEAK.has(password.toLowerCase())) throw new HttpError(400, 'weak_password', 'That password is too easy to guess');
    const ul = username.toLowerCase(); const el = email.toLowerCase();
    const mayReserve = cfg.adminEmails.includes(el) || (!hasOwner() && isLocalReq(c.req));
    if (RESERVED.has(ul) && !mayReserve) throw new HttpError(409, 'username_taken', 'That username is reserved');
    // Email is optional. Without one the account works straight away; adding and confirming an email later earns the welcome coins and the Verified badge.
    if (!email) {
      if (S.byName.has(ul)) throw new HttpError(409, 'username_taken', 'That username is already taken');
      const nu = newUser({ username, email: '', pass: await hashPw(password), lang });
      nu.verified = true; nu.noEmail = true;
      if (!hasOwner() && isLocalReq(c.req)) nu.role = 'owner';
      S.users[nu.id] = nu; S.byName.set(ul, nu.id); S.store.touch('users');
      try { require('./chat').joinOfficial(nu); } catch (e) { console.error('[auth] joinOfficial failed', e.message); }
      createSession(c, nu); audit('signup_noemail', nu.id, nu.username);
      return { ok: true, user: selfUser(nu) };
    }
    const existing = S.byEmail.get(el);
    if (existing) {
      const ex = S.users[existing];
      if (ex.verified) { mail.sendExists(email, lang).catch((e) => console.error('[mail]', e.message)); }
      else {
        const code = issueCode(ex, 'verify');
        await mail.sendCode(ex.email, 'verify', ex.lang || lang, code, linkFor('verify', ex, code)).catch((e) => { console.error('[mail]', e.message); throw new HttpError(502, 'mail_failed', 'We could not send the email'); });
        return { ok: true, verify: true, email: maskEmail(email), emailRaw: email, dev: devCode(c.req, code) };
      }
      return { ok: true, verify: true, email: maskEmail(email), emailRaw: email };
    }
    if (S.byName.has(ul)) throw new HttpError(409, 'username_taken', 'That username is already taken');
    const pass = await hashPw(password);
    const u = newUser({ username, email, pass, lang });
    S.users[u.id] = u; S.byName.set(ul, u.id); S.byEmail.set(el, u.id);
    S.store.touch('users');
    const code = issueCode(u, 'verify');
    try { await mail.sendCode(email, 'verify', lang, code, linkFor('verify', u, code)); } catch (e) {
      console.error('[mail] send failed:', e.message);
      delete S.users[u.id]; S.byName.delete(ul); S.byEmail.delete(el); S.store.touch('users');
      throw new HttpError(502, 'mail_failed', 'We could not send the verification email. The server owner must configure email (see README).');
    }
    return { ok: true, verify: true, email: maskEmail(email), emailRaw: email, dev: devCode(c.req, code) };
  });

  r.post('/api/auth/resend', { limit: [6, 3600000] }, async (c) => {
    const email = String(c.body.email || '').toLowerCase();
    const u = S.users[S.byEmail.get(email)];
    let dev;
    if (u && !u.verified) {
      const code = issueCode(u, 'verify');
      await mail.sendCode(u.email, 'verify', u.lang || 'en', code, linkFor('verify', u, code)).catch((e) => console.error('[mail]', e.message));
      dev = devCode(c.req, code);
    }
    return { ok: true, dev };
  });

  r.post('/api/auth/verify', { limit: [20, 600000] }, async (c) => {
    const email = String(c.body.email || '').toLowerCase();
    const u = S.users[S.byEmail.get(email)];
    if (!u) throw new HttpError(400, 'bad_code', 'Wrong code');
    if (u.verified) throw new HttpError(400, 'already_verified', 'This account is already verified. Log in.');
    checkCode(u, 'verify', String(c.body.code || '').trim());
    onVerified(u, c.req);
    createSession(c, u);
    audit('verify', u.id, u.username);
    return { ok: true, welcome: 50, user: selfUser(u) };
  });

  // Add an email to an account that was created without one (step 1: send the code).
  r.post('/api/auth/email', { auth: true, limit: [6, 3600000, 'user'] }, async (c) => {
    const u = c.user; const email = String(c.body.email || '').trim(); const el = email.toLowerCase();
    if (!u.noEmail) throw new HttpError(400, 'has_email', 'This account already has an email');
    if (noMail()) throw new HttpError(503, 'mail_off', 'Email is not set up on this server yet. Try again later.');
    if (!V.email(email)) throw new HttpError(400, 'bad_email', 'Enter a valid email address');
    if (S.byEmail.has(el)) throw new HttpError(409, 'email_taken', 'That email is already used by another account');
    const code = issueCode(u, 'verify'); u.pendEmail = { email, at: now() }; S.store.touch('users');
    try { await mail.sendCode(email, 'verify', u.lang || 'en', code, linkFor('addmail', u, code)); } catch (e) {
      console.error('[mail] send failed:', e.message); u.pendEmail = null; u.vcode = null; S.store.touch('users');
      throw new HttpError(502, 'mail_failed', 'We could not send the verification email. Try again later.');
    }
    return { ok: true, email: maskEmail(email), dev: devCode(c.req, code) };
  });
  // Step 2: confirm the code → the email is saved and the reward is paid once.
  const completeEmail = (u, code) => {
    const p = u.pendEmail;
    if (!u.noEmail || !p) throw new HttpError(400, 'bad_code', 'Wrong code');
    const el = p.email.toLowerCase();
    if (S.byEmail.has(el)) { u.pendEmail = null; S.store.touch('users'); throw new HttpError(409, 'email_taken', 'That email is already used by another account'); }
    checkCode(u, 'verify', code);
    u.email = p.email; u.emailLower = el; u.pendEmail = null; u.noEmail = false; S.byEmail.set(el, u.id);
    let welcome = 0;
    if (!u.welcomed) { u.welcomed = true; welcome = 50; econ.adjust(u, 50, 'welcome'); }
    S.meta.verifiedCount = (S.meta.verifiedCount || 0) + 1; if (S.meta.verifiedCount <= 100) u.early = true;
    if (cfg.adminEmails.includes(el)) u.role = 'owner';
    S.store.touch('meta'); S.store.touch('users');
    try { require('../progress').checkAchievements(u); } catch {}
    audit('email_added', u.id, u.username);
    return { ok: true, welcome, user: selfUser(u) };
  };
  r.post('/api/auth/email/verify', { auth: true, limit: [20, 600000, 'user'] }, async (c) => completeEmail(c.user, String(c.body.code || '').trim()));

  // The link in the email: confirms a new account (and signs it in) or an added email, with the same one-time code.
  r.post('/api/auth/link', { limit: [20, 600000] }, async (c) => {
    const u = S.users[String(c.body.u || '')]; const code = String(c.body.c || '').trim(); const a = c.body.a;
    if (!u || u.deleted) throw new HttpError(400, 'bad_code', 'This link is no longer valid. Request a new one.');
    if (a === 'addmail') { const r2 = completeEmail(u, code); return { ok: true, welcome: r2.welcome, user: c.user && c.user.id === u.id ? r2.user : undefined }; }
    if (a !== 'verify') throw new HttpError(400, 'bad_request', 'This link is no longer valid. Request a new one.');
    if (u.verified) throw new HttpError(400, 'already_verified', 'This account is already verified. Log in.');
    checkCode(u, 'verify', code);
    onVerified(u, c.req); createSession(c, u); audit('verify', u.id, u.username);
    return { ok: true, welcome: 50, user: selfUser(u) };
  });

  r.post('/api/auth/login', async (c) => {
    const id = String(c.body.id || '').trim().toLowerCase(); const password = String(c.body.password || '');
    if (!id || !password || id.length > 254 || password.length > 128) throw new HttpError(400, 'bad_request', 'Enter your username/email and password');
    if (!loginIp.hit(c.ip) || !loginId.hit(id)) { const e = new HttpError(429, 'rate_limited', 'Too many attempts. Try again in a few minutes.'); e.retryAfter = 300; throw e; }
    const uid = S.byEmail.get(id) || S.byName.get(id);
    const u = uid ? S.users[uid] : null;
    if (!DUMMY) DUMMY = await hashPw('dummy-password');
    const ok = await checkPw(password, u ? u.pass : DUMMY);
    if (u && !ok) noteLogin(c, u, false);
    if (!u || !ok) throw new HttpError(401, 'bad_login', 'Wrong username/email or password');
    if (u.banned && (!u.banned.until || u.banned.until > now())) throw new HttpError(403, 'banned', 'This account is suspended' + (u.banned.reason ? ': ' + u.banned.reason : ''));
    if (!u.verified) {
      loginId.reset(id);
      let sent = true; let dev;
      try { const code = issueCode(u, 'verify'); await mail.sendCode(u.email, 'verify', u.lang || 'en', code, linkFor('verify', u, code)); dev = devCode(c.req, code); } catch (e) { sent = e.status !== 429 ? false : true; }
      return { needsVerify: true, email: maskEmail(u.email), emailRaw: u.email, sent, dev };
    }
    // Two-step verification: the password alone is not enough. The attempt limiter is only cleared after the code is right,
    // so knowing the password does not allow unlimited guesses at the 6 digits.
    if (u.tfa && u.tfa.on) {
      const code = String(c.body.code || '').trim();
      if (!code) return { needs2fa: true };
      if (!totp.check(u, code)) { noteLogin(c, u, false); throw new HttpError(401, 'bad_2fa', 'Wrong verification code'); }
      S.store.touch('users');
    }
    loginId.reset(id);
    createSession(c, u); noteLogin(c, u, true);
    return { ok: true, user: selfUser(u) };
  });

  // ----- two-step verification -----
  r.post('/api/auth/2fa/setup', { auth: true, limit: [10, 3600000, 'user'] }, async (c) => {
    const u = c.user;
    if (u.tfa && u.tfa.on) throw new HttpError(400, 'tfa_on', 'Two-step verification is already on');
    if (!/^s1\$/.test(u.pass || '')) throw new HttpError(400, 'no_password', 'Set a password first (Settings → Security)'); /* Google/GitHub-only account */
    if (!(await checkPw(String(c.body.password || ''), u.pass))) throw new HttpError(403, 'bad_password', 'Wrong password');
    const secret = totp.newSecret(); u.tfa = { on: false, pend: totp.seal(secret) }; S.store.touch('users');
    return { secret, uri: totp.uri(u.username, secret) };
  });
  r.post('/api/auth/2fa/enable', { auth: true, limit: [20, 600000, 'user'] }, async (c) => {
    const u = c.user; const t = u.tfa;
    if (!t || t.on || !t.pend) throw new HttpError(400, 'bad_request', 'Start the setup again');
    const step = totp.verify(totp.open(t.pend), c.body.code);
    if (!step) throw new HttpError(400, 'bad_2fa', 'Wrong verification code');
    const codes = totp.newBackupCodes();
    u.tfa = { on: true, enc: t.pend, last: step, backup: codes.map(totp.hashBackup), since: now() };
    revokeUserSessions(u.id, c.sh); S.store.touch('users'); audit('tfa_on', u.id, u.username);
    return { ok: true, codes, user: selfUser(u) };
  });
  r.post('/api/auth/2fa/disable', { auth: true, limit: [10, 600000, 'user'] }, async (c) => {
    const u = c.user;
    if (!u.tfa || !u.tfa.on) throw new HttpError(400, 'bad_request', 'Two-step verification is not on');
    if (!/^s1\$/.test(u.pass || '')) throw new HttpError(400, 'no_password', 'Set a password first (Settings → Security)'); /* Google/GitHub-only account */
    if (!(await checkPw(String(c.body.password || ''), u.pass))) throw new HttpError(403, 'bad_password', 'Wrong password');
    if (!totp.check(u, String(c.body.code || ''))) throw new HttpError(400, 'bad_2fa', 'Wrong verification code');
    delete u.tfa; S.store.touch('users'); audit('tfa_off', u.id, u.username);
    return { ok: true, user: selfUser(u) };
  });
  r.get('/api/auth/logins', { auth: true }, async (c) => {
    const me = devKey(c); const ua = String(c.req.headers['user-agent'] || '').slice(0, 140);
    return { logins: (c.user.logins || []).map((l) => ({ t: l.t, ua: l.ua, ok: l.ok, here: l.ip === me && l.ua === ua })), backupLeft: c.user.tfa && c.user.tfa.on ? (c.user.tfa.backup || []).length : 0 };
  });

  r.post('/api/auth/logout', { noOrigin: false }, async (c) => {
    if (c.sh) { delete S.sessions[c.sh]; S.store.touch('sessions'); }
    // sign out of this account only; if the browser has other accounts, continue as the most recent one
    const rest = altTokens(c.req).filter((x) => sha256(x) !== c.sh && sessionOf(x));
    if (c.body && c.body.all) { for (const x of rest) delete S.sessions[sha256(x)]; S.store.touch('sessions'); setCookies(c, '', []); return { ok: true }; }
    setCookies(c, rest[0] || '', rest);
    return { ok: true, switched: !!rest[0] };
  });

  // ----- native app → web view hand-off -----
  // The native apps can open the exact website inside the app (a system web view). So that it starts signed in, the
  // app asks for a one-time code with its own session and the web view opens /api/auth/handoff?t=<code>, which signs
  // that web view in as a new session of the same account. Codes live 60 s in memory, work once and are stored hashed.
  r.post('/api/auth/handoff', { auth: true, limit: [20, 600000, 'user'] }, async (c) => {
    const t = now();
    for (const [k, v] of HANDOFF) if (v.exp < t) HANDOFF.delete(k);
    if (HANDOFF.size > 5000) throw new HttpError(503, 'busy', 'Try again in a minute');
    const code = rid(32);
    HANDOFF.set(sha256(code), { uid: c.user.id, exp: t + 60000 });
    return { code, expiresIn: 60 };
  });
  r.get('/api/auth/handoff', { limit: [30, 600000] }, async (c) => {
    const code = String(c.query.t || '');
    const key = /^[\w-]{20,80}$/.test(code) ? sha256(code) : '';
    const h = key && HANDOFF.get(key); if (key) HANDOFF.delete(key);
    const to = /^#\/[\w\-/?=&.%]{0,200}$/.test(String(c.query.to || '')) ? String(c.query.to) : '#/home';
    const u = h && h.exp >= now() ? S.users[h.uid] : null;
    if (u && !u.deleted && !(u.banned && (!u.banned.until || u.banned.until > now()))) createSession(c, u);
    c.res.writeHead(302, { Location: '/' + to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); c.res.end();
  });

  // ----- Sign in with Google / GitHub -----
  r.get('/api/oauth/:p/start', { limit: [30, 600000] }, async (c) => {
    const p = c.params.p;
    if (!oauthOn(p)) return backTo(c, 'oauth?r=error&e=off');
    // a mirror domain: providers know only the main domain's callback, so the flow runs there and comes back with a
    // one-time hand-off code (the session cookie belongs to the mirror)
    const host = String(c.req.headers.host || '').toLowerCase();
    if (host !== cfg.appHost && cfg.appHosts().includes(host)) {
      if (c.query.mode === 'link') return backTo(c, 'oauth?r=error&e=mirror');
      c.res.writeHead(302, { Location: `${cfg.appOrigin}/api/oauth/${p}/start?back=${encodeURIComponent(host)}&to=${encodeURIComponent(String(c.query.to || ''))}`, 'Cache-Control': 'no-store' }); return c.res.end();
    }
    const back = cfg.appHosts().includes(String(c.query.back || '').toLowerCase()) && c.query.back !== cfg.appHost ? String(c.query.back).toLowerCase() : '';
    const mode = c.query.mode === 'link' && c.user ? 'link' : 'login';
    const state = rid(24); const verifier = rid(48);
    const to = /^[\w\-/?=&.%]{0,120}$/.test(String(c.query.to || '')) ? String(c.query.to || '') : '';
    addCookie(c, cookieStr(OCOOKIE(), sealO({ s: state, p, m: mode, v: verifier, to, b: back, u: mode === 'link' ? c.user.id : '', exp: now() + 600000 }), { maxAge: 600, secure: cfg.secureCookies }));
    const q = new URLSearchParams({ client_id: oauthCfg(p).id, redirect_uri: `${cfg.appOrigin}/api/oauth/${p}/callback`, response_type: 'code', scope: OAUTH[p].scope, state });
    if (OAUTH[p].pkce) { q.set('code_challenge', b64u(crypto.createHash('sha256').update(verifier).digest())); q.set('code_challenge_method', 'S256'); q.set('prompt', 'select_account'); }
    if (p === 'github') q.set('allow_signup', 'true');
    c.res.writeHead(302, { Location: OAUTH[p].auth + '?' + q.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); c.res.end();
  });
  r.get('/api/oauth/:p/callback', { limit: [30, 600000] }, async (c) => {
    const p = c.params.p;
    const st = openO(parseCookies(c.req.headers.cookie)[OCOOKIE()]);
    addCookie(c, cookieStr(OCOOKIE(), '', { maxAge: 0, secure: cfg.secureCookies }));
    const mirror = st && st.b && cfg.appHosts().includes(st.b) ? 'https://' + st.b : '';
    const backTo = (c2, hash) => { c2.res.writeHead(302, { Location: mirror + '/#/' + hash, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); c2.res.end(); };
    if (!oauthOn(p)) return backTo(c, 'oauth?r=error&e=off');
    if (c.query.error) return backTo(c, 'oauth?r=error&e=cancelled');
    if (!st || st.p !== p || st.exp < now() || !c.query.state || !safeEqual(String(c.query.state), st.s) || !c.query.code) return backTo(c, 'oauth?r=error&e=state');
    let prov;
    try { prov = await oauthProfile(p, String(c.query.code), st.v); } catch (e) { console.error('[oauth]', p, e.message); return backTo(c, 'oauth?r=error&e=provider'); }
    const linked = Object.values(S.users).find((x) => !x.deleted && x.oauth && x.oauth[p] && x.oauth[p].id === prov.id);
    const info = { id: prov.id, email: prov.email, name: prov.name.slice(0, 60), login: prov.login.slice(0, 60), at: now() };
    // link to the signed-in account (Settings → Security)
    if (st.m === 'link') {
      if (!c.user || c.user.id !== st.u) return backTo(c, 'oauth?r=error&e=state');
      if (linked && linked.id !== c.user.id) return backTo(c, 'oauth?r=error&e=taken');
      c.user.oauth = Object.assign({}, c.user.oauth, { [p]: info }); S.store.touch('users'); audit('oauth_link', c.user.id, p);
      return backTo(c, 'oauth?r=linked&p=' + p);
    }
    let u = linked;
    if (!u && prov.email) {
      const ex = S.users[S.byEmail.get(prov.email)];
      if (ex && !ex.deleted) {
        if (!ex.verified) return backTo(c, 'oauth?r=error&e=unverified');
        ex.oauth = Object.assign({}, ex.oauth, { [p]: info }); S.store.touch('users'); audit('oauth_link', ex.id, p + ' (email)'); u = ex;
      }
    }
    if (!u) {
      if (!cfg.signupsOpen) return backTo(c, 'oauth?r=error&e=closed');
      const lang = ['es', 'pt', 'fr', 'de', 'it'].find((l) => String(c.req.headers['accept-language'] || '').toLowerCase().startsWith(l)) || 'en';
      const username = freeUsername(prov);
      u = newUser({ username, email: prov.email, pass: '', lang });
      u.displayName = (prov.name || username).replace(/\s+/g, ' ').trim().slice(0, 32) || username;
      u.oauth = { [p]: info };
      S.users[u.id] = u; S.byName.set(username.toLowerCase(), u.id);
      if (prov.email) { S.byEmail.set(prov.email, u.id); onVerified(u, c.req); } else { u.verified = true; u.noEmail = true; }
      S.store.touch('users');
      try { require('./chat').joinOfficial(u); } catch (e) { console.error('[auth] joinOfficial failed', e.message); }
      audit('signup_oauth', u.id, u.username + ' · ' + p);
    }
    if (u.banned && (!u.banned.until || u.banned.until > now())) return backTo(c, 'oauth?r=error&e=banned');
    if (u.tfa && u.tfa.on) {
      const t = rid(32); for (const [k, v] of OAUTH_2FA) if (v.exp < now()) OAUTH_2FA.delete(k);
      OAUTH_2FA.set(sha256(t), { uid: u.id, exp: now() + 300000 });
      return backTo(c, 'oauth?r=2fa&t=' + t);
    }
    const dest = st.to ? st.to.replace(/^#?\/?/, '') : 'home';
    if (mirror) { /* sign the mirror in with a one-time hand-off code instead of a cookie for this domain */
      const code = rid(32); HANDOFF.set(sha256(code), { uid: u.id, exp: now() + 60000 }); noteLogin(c, u, true);
      c.res.writeHead(302, { Location: `${mirror}/api/auth/handoff?t=${code}&to=${encodeURIComponent('#/' + dest)}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); return c.res.end();
    }
    createSession(c, u); noteLogin(c, u, true);
    return backTo(c, dest);
  });
  // the second step after Google/GitHub for accounts with two-step verification
  r.post('/api/oauth/2fa', { limit: [12, 600000] }, async (c) => {
    const key = sha256(String(c.body.t || '')); const pend = OAUTH_2FA.get(key);
    const u = pend && pend.exp >= now() ? S.users[pend.uid] : null;
    if (!u) throw new HttpError(400, 'expired', 'This sign-in expired. Try again.');
    if (!totp.check(u, String(c.body.code || '').trim())) { noteLogin(c, u, false); throw new HttpError(401, 'bad_2fa', 'Wrong verification code'); }
    OAUTH_2FA.delete(key); S.store.touch('users');
    createSession(c, u); noteLogin(c, u, true);
    return { ok: true, user: selfUser(u) };
  });
  r.post('/api/oauth/unlink', { auth: true, limit: [20, 600000, 'user'] }, async (c) => {
    const p = String(c.body.provider || ''); const u = c.user;
    if (!u.oauth || !u.oauth[p]) throw new HttpError(404, 'not_linked', 'That account is not linked');
    const others = Object.keys(u.oauth).filter((x) => x !== p).length;
    if (!/^s1\$/.test(u.pass || '') && !others) throw new HttpError(400, 'last_login', 'Set a password first, or you could not sign in any more');
    const o = Object.assign({}, u.oauth); delete o[p]; u.oauth = o; S.store.touch('users'); audit('oauth_unlink', u.id, p);
    return { ok: true, user: selfUser(u) };
  });

  // ----- owner: Google / GitHub sign-in credentials from the admin panel -----
  const omask = (k) => (k ? k.slice(0, 4) + '…' + k.slice(-4) : '');
  const oauthView = () => ({ providers: Object.keys(OAUTH).map((p) => { const o = oauthCfg(p); return { id: p, clientId: o.id, secretSet: !!o.secret, secretMasked: omask(o.secret), from: o.from, on: oauthOn(p), callback: `${cfg.appOrigin}/api/oauth/${p}/callback`, origin: cfg.appOrigin }; }) });
  r.get('/api/admin/oauth', { auth: true, role: 'owner' }, async () => oauthView());
  r.put('/api/admin/oauth', { auth: true, role: 'owner', limit: [30, 600000, 'user'] }, async (c) => {
    const p = String(c.body.provider || ''); if (!OAUTH[p]) throw new HttpError(400, 'bad_provider', 'Unknown provider');
    const all = Object.assign({}, S.meta.oauth || {}); const cur = Object.assign({}, all[p] || {});
    if (c.body.clear) delete all[p];
    else {
      const id = c.body.clientId !== undefined ? String(c.body.clientId || '').trim() : cur.id || '';
      const secret = c.body.secret ? String(c.body.secret).trim() : cur.secret || '';
      if (p === 'google' && id && !/^[\w.-]{3,200}\.apps\.googleusercontent\.com$/.test(id)) throw new HttpError(400, 'bad_id', 'A Google client ID ends with .apps.googleusercontent.com');
      if (p === 'github' && id && !/^[A-Za-z0-9._-]{10,80}$/.test(id)) throw new HttpError(400, 'bad_id', 'That does not look like a GitHub client ID');
      if (secret && !/^[A-Za-z0-9._-]{10,200}$/.test(secret)) throw new HttpError(400, 'bad_secret', 'That does not look like a client secret');
      if (!id || !secret) throw new HttpError(400, 'missing', 'Enter both the client ID and the client secret');
      all[p] = { id, secret, at: now(), by: c.user.id };
    }
    S.meta.oauth = all; S.store.touch('meta'); audit('oauth.settings', c.user.id, p + (c.body.clear ? ' removed' : ' set'));
    return oauthView();
  });
  // checks the credentials with the provider: a made-up code must fail as "bad code", not as "bad client"
  r.post('/api/admin/oauth/test', { auth: true, role: 'owner', limit: [20, 600000, 'user'] }, async (c) => {
    const p = String(c.body.provider || ''); if (!OAUTH[p]) throw new HttpError(400, 'bad_provider', 'Unknown provider');
    const o = oauthCfg(p); if (!o.id || !o.secret) throw new HttpError(400, 'missing', 'Save the client ID and secret first');
    const form = new URLSearchParams({ client_id: o.id, client_secret: o.secret, code: 'nebulix-credential-check', redirect_uri: `${cfg.appOrigin}/api/oauth/${p}/callback`, grant_type: 'authorization_code' });
    if (OAUTH[p].pkce) form.set('code_verifier', rid(48));
    let j = {};
    try { const r2 = await fetch(OAUTH[p].token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: form, signal: AbortSignal.timeout(10000) }); j = await r2.json().catch(() => ({})); }
    catch (e) { throw new HttpError(502, 'unreachable', 'Could not reach ' + (p === 'google' ? 'Google' : 'GitHub') + ': ' + e.message); }
    const err = String(j.error || '');
    if (/invalid_client|incorrect_client_credentials|unauthorized_client|^not found$/i.test(err)) return { ok: false, message: 'The client ID or secret is wrong' }; /* GitHub answers "Not Found" for an unknown client ID */
    if (/redirect_uri_mismatch/.test(err)) return { ok: false, message: 'The callback URL is not registered in the provider app' };
    if (/invalid_grant|bad_verification_code/.test(err)) return { ok: true, message: 'The credentials are valid' };
    return { ok: false, message: 'Unexpected answer: ' + (err || 'none') };
  });

  // ----- alt accounts -----
  r.get('/api/auth/accounts', { auth: true }, async (c) => {
    const list = []; const seen = new Set();
    for (const tok of altTokens(c.req)) { const u = sessionOf(tok); if (!u || seen.has(u.id)) continue; seen.add(u.id); list.push({ id: u.id, username: u.username, displayName: u.displayName, avatar: u.avatar || null, current: u.id === c.user.id }); }
    if (!seen.has(c.user.id)) list.unshift({ id: c.user.id, username: c.user.username, displayName: c.user.displayName, avatar: c.user.avatar || null, current: true });
    return { accounts: list, max: MAX_ALTS };
  });
  r.post('/api/auth/switch', { auth: true, limit: [30, 60000, 'user'] }, async (c) => {
    const target = String(c.body.id || '');
    const toks = altTokens(c.req); const tok = toks.find((x) => { const u = sessionOf(x); return u && u.id === target; });
    if (!tok) throw new HttpError(404, 'no_account', 'That account is not signed in on this browser. Add it again.');
    const cur = parseCookies(c.req.headers.cookie)[COOKIE()];
    const alts = [tok, ...toks.filter((x) => x !== tok)]; if (cur && !alts.includes(cur) && sessionOf(cur)) alts.push(cur);
    setCookies(c, tok, alts.slice(0, MAX_ALTS));
    return { ok: true, user: selfUser(sessionOf(tok)) };
  });
  // "Add account": leave the current account signed in (kept in the list) and show the login screen.
  r.post('/api/auth/add-account', { auth: true }, async (c) => {
    const toks = altTokens(c.req);
    if (toks.filter((x) => sessionOf(x)).length >= MAX_ALTS) throw new HttpError(400, 'too_many', `Up to ${MAX_ALTS} accounts per browser. Sign out of one first.`);
    const cur = parseCookies(c.req.headers.cookie)[COOKIE()];
    const alts = cur && !toks.includes(cur) ? [cur, ...toks] : toks;
    setCookies(c, '', alts);
    return { ok: true };
  });

  r.post('/api/auth/forgot', { limit: [6, 3600000] }, async (c) => {
    const email = String(c.body.email || '').toLowerCase();
    const u = S.users[S.byEmail.get(email)];
    if (u && u.verified) {
      try { const code = issueCode(u, 'reset'); await mail.sendCode(u.email, 'reset', u.lang || 'en', code, linkFor('reset', u, code)); } catch (e) { if (e.status !== 429) console.error('[mail]', e.message); }
    }
    return { ok: true };
  });

  r.post('/api/auth/reset', { limit: [12, 3600000] }, async (c) => {
    const email = String(c.body.email || '').toLowerCase(); const password = c.body.password;
    const u = c.body.uid ? S.users[String(c.body.uid)] : S.users[S.byEmail.get(email)]; // uid: opened from the emailed link
    if (!u || !u.verified || u.deleted) throw new HttpError(400, 'bad_code', 'Wrong code');
    if (!V.password(password) || WEAK.has(String(password).toLowerCase())) throw new HttpError(400, 'bad_password', 'Choose a stronger password (8+ characters)');
    checkCode(u, 'reset', String(c.body.code || '').trim());
    u.pass = await hashPw(password);
    revokeUserSessions(u.id);
    S.store.touch('users');
    audit('pw_reset', u.id, u.username);
    return { ok: true };
  });

  r.post('/api/auth/password', { auth: true, limit: [10, 600000, 'user'] }, async (c) => {
    const { current, next } = c.body;
    const hasPw = /^s1\$/.test(c.user.pass || ''); /* Google/GitHub-only accounts set their first password without one */
    if (hasPw && !(await checkPw(String(current || ''), c.user.pass))) throw new HttpError(403, 'bad_password', 'Current password is wrong');
    if (!V.password(next) || WEAK.has(String(next).toLowerCase())) throw new HttpError(400, 'bad_password', 'Choose a stronger password (8+ characters)');
    c.user.pass = await hashPw(next);
    revokeUserSessions(c.user.id, c.sh);
    S.store.touch('users');
    return { ok: true };
  });

  r.get('/api/auth/sessions', { auth: true }, async (c) => {
    return {
      sessions: Object.entries(S.sessions).filter(([, s]) => s.uid === c.user.id)
        .map(([h, s]) => ({ id: h.slice(0, 12), current: h === c.sh, created: s.created, last: s.last, ua: s.ua }))
        .sort((a, b) => b.last - a.last),
    };
  });

  r.post('/api/auth/sessions/revoke', { auth: true }, async (c) => {
    if (c.body.all) { revokeUserSessions(c.user.id, c.sh); return { ok: true }; }
    const id = String(c.body.id || '');
    for (const h of Object.keys(S.sessions)) if (S.sessions[h].uid === c.user.id && h.startsWith(id) && h !== c.sh && id.length >= 8) delete S.sessions[h];
    S.store.touch('sessions');
    return { ok: true };
  });

  r.get('/api/auth/export', { auth: true, limit: [5, 3600000, 'user'] }, async (c) => {
    const u = c.user;
    const themes = Object.values(S.themes).filter((t) => t.owner === u.id).map((t) => ({ id: t.id, name: t.name, data: t.data }));
    const { pass, vcode, rcode, tfa, logins, ...rest } = u; void tfa; void logins;
    c.res.setHeader('Content-Disposition', 'attachment; filename="nebulix-data.json"');
    return { exportedAt: new Date().toISOString(), account: rest, publishedThemes: themes };
  });

  r.post('/api/auth/delete', { auth: true, limit: [5, 3600000, 'user'] }, async (c) => {
    const u = c.user;
    if (/^s1\$/.test(u.pass || '')) { if (!(await checkPw(String(c.body.password || ''), u.pass))) throw new HttpError(403, 'bad_password', 'Wrong password'); }
    else if (String(c.body.confirm || '').toLowerCase() !== u.usernameLower) throw new HttpError(403, 'bad_confirm', 'Type your username to confirm'); /* Google/GitHub-only account */
    if (u.role === 'owner') throw new HttpError(403, 'owner', 'The owner account cannot be deleted from here');
    for (const o of Object.values(S.users)) {
      for (const k of ['friends', 'incoming', 'outgoing', 'blocked']) { const i = (o[k] || []).indexOf(u.id); if (i >= 0) o[k].splice(i, 1); }
    }
    for (const sv of Object.values(S.servers)) { if (sv.members[u.id]) delete sv.members[u.id]; }
    S.byName.delete(u.usernameLower); S.byEmail.delete(u.emailLower);
    revokeUserSessions(u.id);
    Object.assign(u, { deleted: true, email: 'deleted:' + u.id, emailLower: 'deleted:' + u.id, username: 'deleted_' + u.id.slice(1, 6), usernameLower: 'deleted_' + u.id.slice(1, 6), displayName: 'Deleted User', bio: '', avatar: null, banner: null, pub: null, keyBackup: null, pass: '', bookmarks: [], coins: 0, inv: {}, eq: {} });
    S.store.touch('users'); S.store.touch('servers');
    audit('delete_account', u.id, '');
    c.res.setHeader('Set-Cookie', cookieStr(COOKIE(), '', { maxAge: 0, secure: cfg.secureCookies }));
    return { ok: true };
  });
};

module.exports.fromRequest = fromRequest;
module.exports.isLocalReq = isLocalReq;
module.exports.hashPw = hashPw;
module.exports.checkPw = checkPw;
module.exports.COOKIE = COOKIE;
