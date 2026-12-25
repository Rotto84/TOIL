require('dotenv').config({ quiet: true });
const express = require('express'), session = require('express-session');
const msal = require('@azure/msal-node'), Database = require('better-sqlite3'), bcrypt = require('bcryptjs'), crypto = require('crypto');

const db = new Database(process.env.DB_PATH || 'toil.db');
db.exec(`
create table if not exists users(id integer primary key, email text unique not null, name text,
  role text not null default 'member' check(role in('member','manager','admin')),
  manager_id integer references users(id), active integer not null default 1);
create table if not exists entries(id integer primary key, user_id integer not null references users(id),
  date text not null, hours real not null check(hours>0), type text not null check(type in('earned','taken')),
  reason text not null, updated_at text default current_timestamp);`);
try { db.exec('alter table users add column password_hash text'); } catch (e) { /* already migrated */ }
try { db.exec('alter table users add column entra_oid text'); } catch (e) { /* already migrated */ }
try { db.exec('alter table users add column country text'); } catch (e) { /* already migrated */ }
// Overtime pre-approval: earned entries can be pending / declined until a lead signs off. Only 'approved' entries count towards any balance.
for (const c of ["status text not null default 'approved'", 'decided_by integer', 'decided_at text', 'decision_note text'])
  try { db.exec('alter table entries add column ' + c); } catch (e) { /* already migrated */ }
db.exec("create view if not exists entries_ok as select * from entries where status='approved'");
// Clash warnings and blackout dates
db.exec(`create table if not exists blackouts(id integer primary key, team_id integer, from_date text not null, to_date text not null,
  label text not null, mode text not null default 'warn' check(mode in('warn','block')), created_by integer, created_at text default current_timestamp)`);
// Read-only API tokens: only a SHA-256 hash is stored, the token itself is shown once
db.exec(`create table if not exists api_tokens(id integer primary key, user_id integer not null, name text not null, hash text unique not null, prefix text not null,
  created_at text default current_timestamp, last_used_at integer, expires_at integer not null, revoked integer not null default 0)`);
db.exec('create table if not exists holiday_notices(id integer primary key, user_id integer not null, date text not null, holiday text not null, country text not null, kind text not null, recipients integer not null default 0, at text default current_timestamp)');
try { db.exec('alter table holiday_notices add column via text'); } catch (e) { /* already migrated */ }
db.exec('create table if not exists admin_log(id integer primary key, actor_id integer not null, action text not null, detail text, at text default current_timestamp)');
// Administrative actions are recorded here (who changed users, teams, passwords, settings). Never contains secrets.
const alog = (actor, action, detail) => db.prepare('insert into admin_log(actor_id,action,detail) values(?,?,?)').run(actor, action, JSON.stringify(detail || {}));
const badHours = db.prepare("select count(*) c from entries where typeof(hours) not in ('real','integer')").get().c;
if (badHours) console.warn(`WARNING: ${badHours} entries have non-numeric hours (counted as 0). Review them in the database.`);
const AUTH_AZURE = process.env.AUTH_AZURE !== 'false' && !!process.env.CLIENT_ID;
const AUTH_LOCAL = process.env.AUTH_LOCAL === 'true';
// Bootstrap admins from env: ADMIN_EMAILS creates missing accounts as admins, and restores them only when NO active admin
// exists (lockout recovery). It no longer re-promotes or reactivates people an admin has deliberately demoted or removed.
const adminEmails = (process.env.ADMIN_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
for (const e of adminEmails) if (!db.prepare('select 1 from users where email=?').get(e)) db.prepare("insert into users(email,role) values(?,'admin')").run(e);
if (!db.prepare("select 1 from users where role='admin' and active=1").get())
  for (const e of adminEmails) db.prepare("update users set role='admin', active=1 where email=?").run(e);
if (AUTH_LOCAL && process.env.ADMIN_PASSWORD) // sets a first password only for admins who have none; remove the var afterwards
  db.prepare("update users set password_hash=? where role='admin' and password_hash is null").run(bcrypt.hashSync(process.env.ADMIN_PASSWORD, 12));

const SS = process.env.SESSION_SECRET || '';
if (SS.length < 16 || /change-?me|example|secret123|password/i.test(SS)) { console.error('SESSION_SECRET must be a random value of at least 16 characters and not a placeholder (recommended: openssl rand -hex 32). Refusing to start.'); process.exit(1); }
if (SS.length < 32) console.warn('WARNING: SESSION_SECRET is short. Use at least 32 random characters (openssl rand -hex 32).');
// Session store backed by the same SQLite file (survives restarts; no extra dependency)
class SqliteStore extends session.Store {
  constructor(d) {
    super(); this.d = d;
    d.exec('create table if not exists sessions(sid text primary key, sess text not null, expires integer not null)');
    this.purge(); setInterval(() => this.purge(), 3600e3).unref();
  }
  purge() { this.d.prepare('delete from sessions where expires < ?').run(Date.now()); }
  get(sid, cb) {
    try { const r = this.d.prepare('select sess from sessions where sid=? and expires>=?').get(sid, Date.now()); cb(null, r ? JSON.parse(r.sess) : null); }
    catch (e) { cb(e); }
  }
  set(sid, sess, cb) {
    try {
      const exp = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 8 * 3600e3;
      this.d.prepare('insert or replace into sessions(sid,sess,expires) values(?,?,?)').run(sid, JSON.stringify(sess), exp);
      cb && cb(null);
    } catch (e) { cb && cb(e); }
  }
  touch(sid, sess, cb) { this.set(sid, sess, cb); }
  destroy(sid, cb) { try { this.d.prepare('delete from sessions where sid=?').run(sid); cb && cb(null); } catch (e) { cb && cb(e); } }
}

const app = express();
// Only trust X-Forwarded-* headers when a reverse proxy really sits in front (TRUST_PROXY=1). If the app is reachable
// directly, trusting them lets anyone spoof their IP and dodge the login lockout.
const tp = (process.env.TRUST_PROXY || '').trim();
app.set('trust proxy', ['', '0', 'false'].includes(tp) ? false : /^\d+$/.test(tp) ? Number(tp) : tp);
const HTTPS = (process.env.BASE_URL || '').startsWith('https');
if (!HTTPS) console.warn('WARNING: BASE_URL is not https. Passwords and sessions travel unencrypted. Put a TLS proxy in front (see README).');
if (HTTPS && !tp) console.warn('WARNING: BASE_URL is https but TRUST_PROXY is not set. If TLS is terminated by a proxy, set TRUST_PROXY=1 or login cookies will not be issued.');
app.disable('x-powered-by');
// The page uses inline handlers, so script/style need 'unsafe-inline'; everything else is locked to this origin.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'";
app.use((req, res, next) => {
  if (HTTPS) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (req.path.startsWith('/api/') || req.path.startsWith('/auth/')) res.setHeader('Cache-Control', 'no-store');
  next();
});
// Cross-site request defence in depth (on top of SameSite cookies and JSON-only bodies): state-changing requests must come from this site.
const SELF_ORIGIN = (() => { try { return new URL(process.env.BASE_URL).origin; } catch { return null; } })();
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const o = req.headers.origin, sfs = req.headers['sec-fetch-site'];
  let bad = sfs && !['same-origin', 'none'].includes(sfs);
  if (!bad && o) { try { bad = o !== SELF_ORIGIN && new URL(o).host !== req.headers.host; } catch { bad = true; } }
  if (bad) return res.status(403).json({ error: 'Cross-site request refused' });
  next();
});
app.use(express.json());
app.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); }); // Express 5 leaves req.body undefined when a request has no body
app.use(session({
  name: HTTPS ? '__Host-toil' : 'toil.sid', // the __Host- prefix makes browsers insist on Secure, Path=/ and no Domain
  store: new SqliteStore(db), secret: SS, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: HTTPS, path: '/', maxAge: 8 * 3600e3 }
}));
// Per-minute request limits: 600 per signed-in user, 120 per IP address when signed out (login and lockouts have their own limits).
const RLW = new Map(); setInterval(() => { const n = Date.now(); for (const [k, f] of RLW) if (f.t + 60e3 < n) RLW.delete(k); }, 60e3).unref();
const limited = (key, max) => { const n = Date.now(); let f = RLW.get(key); if (!f || f.t + 60e3 < n) { if (RLW.size > 100000) RLW.clear(); f = { n: 0, t: n }; RLW.set(key, f); } return ++f.n > max; };
app.use(['/api', '/auth', '/logout', '/connect-outlook'], (req, res, next) => {
  const uid = req.session && req.session.uid, tu = !uid && tokenUser(req); // a valid API token gets its own bucket; anything else is limited per IP
  if (limited(uid ? 'u' + uid : tu ? 't' + tu.token_id : 'i' + req.ip, uid ? 600 : tu ? 300 : 120)) return res.status(429).json({ error: 'Too many requests. Please slow down.' });
  next();
});

// ---- Auth (MFA is enforced by Entra Conditional Access on the tenant) ----
const cca = AUTH_AZURE && new msal.ConfidentialClientApplication({ auth: {
  clientId: process.env.CLIENT_ID, clientSecret: process.env.CLIENT_SECRET,
  authority: `https://login.microsoftonline.com/${process.env.TENANT_ID}` } });
const REDIRECT = process.env.BASE_URL + '/auth/callback', SCOPES = ['openid', 'profile', 'email'];

const b64u = b => b.toString('base64url');
// Microsoft Graph access for the holiday features. Delegated, per user, requested only when someone presses "Connect Outlook".
// Tokens live in memory only (never in the database, never sent to the browser) and expire after about an hour.
const GRAPH_SCOPES = ['Mail.Send', 'MailboxSettings.ReadWrite'];
const graphTokens = new Map();
const setGraphToken = (uid, token, exp) => graphTokens.set(uid, { token, exp });
const getGraphToken = uid => { const t = graphTokens.get(uid); if (!t || t.exp - 60e3 < Date.now()) { graphTokens.delete(uid); return null; } return t.token; };
setInterval(() => { for (const [k, t] of graphTokens) if (t.exp < Date.now()) graphTokens.delete(k); }, 300e3).unref();
const finishOutlook = async (req, res, o) => {
  const uid = req.session.uid;
  if (!uid || o.uid !== uid) return res.status(400).send('Please sign in to the app first, then connect Outlook.');
  const r = await cca.acquireTokenByCode({ code: req.query.code, scopes: GRAPH_SCOPES, redirectUri: REDIRECT, codeVerifier: o.verifier });
  const mu = resolveEntraUser(r.idTokenClaims || {});
  if (!mu || mu.id !== uid) return res.status(403).send('That Microsoft account does not match your account in this app.');
  const granted = (r.scopes || []).map(x => String(x).toLowerCase());
  if (!GRAPH_SCOPES.every(x => granted.includes(x.toLowerCase()))) return res.status(403).send('The required Outlook permissions were not granted.');
  setGraphToken(uid, r.accessToken, r.expiresOn ? new Date(r.expiresOn).getTime() : Date.now() + 3300e3);
  res.redirect('/#holidays');
};
app.get('/connect-outlook', async (req, res, next) => {
  if (!AUTH_AZURE) return res.status(404).send('Microsoft sign-in is disabled');
  const u = me(req); if (!u) return res.redirect('/');
  try {
    const state = b64u(crypto.randomBytes(24)), verifier = b64u(crypto.randomBytes(48));
    req.session.oauth = { state, verifier, at: Date.now(), purpose: 'outlook', uid: u.id };
    const url = await cca.getAuthCodeUrl({ scopes: GRAPH_SCOPES, redirectUri: REDIRECT, state, loginHint: u.email,
      codeChallenge: b64u(crypto.createHash('sha256').update(verifier).digest()), codeChallengeMethod: 'S256' });
    req.session.save(() => res.redirect(url));
  } catch (e) { next(e); }
});
// BEGIN entra-resolve
// Match a Microsoft sign-in to a TOIL user. The immutable object id (oid) is bound on first sign-in; afterwards the account
// is recognised by oid, so a re-used or renamed UPN/email cannot take over someone else's TOIL account.
const resolveEntraUser = c => {
  const oid = typeof c.oid === 'string' ? c.oid : '';
  const email = String(c.preferred_username || c.email || '').toLowerCase();
  if (oid) { const byOid = db.prepare('select * from users where entra_oid=? and active=1').get(oid); if (byOid) return byOid; }
  const byEmail = db.prepare('select * from users where email=? and active=1').get(email);
  if (!byEmail) return null;
  if (byEmail.entra_oid && byEmail.entra_oid !== oid) return null; // that address is already linked to a different Microsoft account
  if (!byEmail.entra_oid && oid) { db.prepare('update users set entra_oid=? where id=?').run(oid, byEmail.id); alog(byEmail.id, 'user.entra_linked', { email: byEmail.email }); }
  return byEmail;
};
// END entra-resolve
app.get('/login', async (req, res, next) => {
  if (!AUTH_AZURE) return res.status(404).send('Microsoft sign-in is disabled');
  try {
    const state = b64u(crypto.randomBytes(24)), verifier = b64u(crypto.randomBytes(48));
    req.session.oauth = { state, verifier, at: Date.now() }; // state defeats login CSRF; PKCE binds the code to this browser
    const url = await cca.getAuthCodeUrl({ scopes: SCOPES, redirectUri: REDIRECT, prompt: 'select_account', state,
      codeChallenge: b64u(crypto.createHash('sha256').update(verifier).digest()), codeChallengeMethod: 'S256' });
    req.session.save(() => res.redirect(url));
  } catch (e) { next(e); }
});
app.get('/auth/callback', async (req, res) => {
  if (!AUTH_AZURE) return res.status(404).end();
  const o = req.session.oauth; delete req.session.oauth; // single use
  try {
    if (!o || typeof req.query.state !== 'string' || req.query.state !== o.state || Date.now() - o.at > 10 * 60e3)
      return res.status(400).send('Sign-in session expired or invalid. Please go back and try again.');
    if (req.query.error || typeof req.query.code !== 'string') return res.status(401).send('Sign-in was not completed.');
    if (o.purpose === 'outlook') return await finishOutlook(req, res, o);
    const r = await cca.acquireTokenByCode({ code: req.query.code, scopes: SCOPES, redirectUri: REDIRECT, codeVerifier: o.verifier });
    const c = r.idTokenClaims || {}, T = process.env.TENANT_ID || '';
    if (/^[0-9a-f-]{36}$/i.test(T) && String(c.tid || '').toLowerCase() !== T.toLowerCase()) return res.status(403).send('Sign-in from the wrong directory.');
    const u = resolveEntraUser(c);
    if (!u) return res.status(403).send('Your account has not been added to TOIL Tracker, or is linked to a different Microsoft account. Ask an admin.');
    if (!u.name && c.name) db.prepare('update users set name=? where id=?').run(String(c.name).slice(0, 100), u.id);
    req.session.regenerate(() => { req.session.uid = u.id; res.redirect('/'); });
  } catch (e) { console.error(e); res.status(401).send('Sign-in failed'); }
});
app.get('/logout', (req, res) => res.redirect('/')); // GET no longer signs anyone out (a page could trigger it); the app uses POST
app.post('/logout', (req, res) => { const uid = req.session && req.session.uid; if (uid) graphTokens.delete(uid); req.session.destroy(() => res.json({ ok: true })); });
// End every session a person has (optionally keeping the current one), used when a password changes or an account is removed.
const revokeSessions = (uid, exceptSid) => db.prepare("delete from sessions where json_extract(sess,'$.uid') = ? and sid != ?").run(uid, exceptSid || '');
const MFA_MSG = 'This person signs in with Microsoft, where your MFA policy applies. A local password would let them sign in without it.';

// ---- Local login (email + password) ----
app.get('/api/auth-options', (req, res) => res.json({ azure: AUTH_AZURE, local: AUTH_LOCAL }));
// Lockout (15 min window): 5 failures per IP+email, 20 per email (stops spread-out guessing), 30 per IP.
const WINDOW = 15 * 60e3, fails = new Map(), DUMMY = bcrypt.hashSync('x', 12);
const bucket = k => { const now = Date.now(); let f = fails.get(k);
  if (!f || f.t + WINDOW < now) { if (fails.size > 100000) fails.clear(); f = { n: 0, t: now }; fails.set(k, f); } return f; };
setInterval(() => { const now = Date.now(); for (const [k, f] of fails) if (f.t + WINDOW < now) fails.delete(k); }, 60e3).unref();
const pwOk = p => typeof p === 'string' && p.length >= 10 && Buffer.byteLength(p) <= 72; // bcrypt ignores everything past 72 bytes
// Password hashing runs in a small pool of worker threads, so a flood of login attempts cannot stall the main thread
// (health checks and other users keep being served). Work beyond the pool plus a short queue is refused with 503.
const { Worker } = require('worker_threads');
const POOL = Math.min(2, Math.max(1, require('os').cpus().length));
const WORKER_SRC = `const {parentPort}=require('worker_threads'),b=require('bcryptjs');
parentPort.on('message',({id,op,pw,h})=>{try{parentPort.postMessage({id,r:op==='hash'?b.hashSync(pw,12):b.compareSync(pw,h)})}catch(e){parentPort.postMessage({id,e:String(e.message)})}});`;
const jobs = new Map(), workers = []; let jobSeq = 0;
const spawn = i => {
  const w = new Worker(WORKER_SRC, { eval: true }); w.pending = 0; w.unref();
  w.on('message', ({ id, r, e }) => { const j = jobs.get(id); if (!j) return; jobs.delete(id); w.pending--; e ? j.rej(new Error(e)) : j.res(r); });
  w.on('error', err => { for (const [id, j] of jobs) if (j.w === w) { jobs.delete(id); j.rej(err); } workers[i] = spawn(i); });
  return w;
};
for (let i = 0; i < POOL; i++) workers.push(spawn(i));
const run = (op, pw, h) => {
  if (jobs.size >= POOL + 25) return Promise.reject(Object.assign(new Error('Server busy. Please try again shortly.'), { status: 503 }));
  const w = workers.reduce((x, y) => (y.pending < x.pending ? y : x));
  return new Promise((res, rej) => { const id = ++jobSeq; jobs.set(id, { res, rej, w }); w.pending++; w.postMessage({ id, op, pw, h }); });
};
const hashPw = pw => run('hash', pw);
const checkPw = (pw, h) => run('compare', String(pw || '').slice(0, 200), h);
const ah = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
app.post('/auth/local', ah(async (req, res) => {
  if (!AUTH_LOCAL) return res.status(404).json({ error: 'Local login is disabled' });
  const email = String(typeof req.body.email === 'string' ? req.body.email : '').toLowerCase().trim().slice(0, 254);
  const limits = [[req.ip + '|' + email, 5], ['e:' + email, 20], ['i:' + req.ip, 30]];
  if (limits.some(([k, max]) => bucket(k).n >= max)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  limits.forEach(([k]) => bucket(k).n++); // count the attempt up front so parallel guesses cannot race past the limit
  const u = db.prepare('select * from users where email=? and active=1').get(email);
  const ok = await checkPw(req.body.password, (u && u.password_hash) || DUMMY);
  if (!(u && u.password_hash && ok)) return res.status(401).json({ error: 'Invalid email or password' });
  limits.forEach(([k]) => { const b = bucket(k); b.n = Math.max(0, b.n - 1); }); fails.delete(limits[0][0]);
  await new Promise(r => req.session.regenerate(r)); req.session.uid = u.id; res.json({ ok: true });
}));

// Read-only API tokens: "Authorization: Bearer toil_..." works only for GET on this allowlist of read endpoints (never in a URL), and the
// token's owner's normal permissions still apply. Tokens cannot create sessions, change anything, or manage tokens.
const TOKEN_PATHS = /^\/api\/(me|reports|reports\/yearly|teams|teams\/\d{1,9}\/summary|holidays\/mine|holidays\/team|people\/\d{1,9}\/entries|approvals)$/;
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const tokenUser = req => {
  if (req._tu !== undefined) return req._tu;
  req._tu = null;
  const h = req.headers.authorization;
  if (typeof h !== 'string' || !h.startsWith('Bearer ') || (req.method !== 'GET' && req.method !== 'HEAD')) return null;
  if (!TOKEN_PATHS.test((req.baseUrl || '') + req.path)) return null;
  const t = h.slice(7); if (!/^toil_[A-Za-z0-9_-]{43}$/.test(t)) return null;
  const now = Date.now(), r = db.prepare('select t.id token_id, t.last_used_at, u.* from api_tokens t join users u on u.id=t.user_id where t.hash=? and t.revoked=0 and t.expires_at>? and u.active=1').get(sha(t), now);
  if (!r) return null;
  if (!r.last_used_at || now - r.last_used_at > 60e3) db.prepare('update api_tokens set last_used_at=? where id=?').run(now, r.token_id);
  return (req._tu = r);
};
const me = req => (req.session && req.session.uid && db.prepare('select * from users where id=? and active=1').get(req.session.uid)) || tokenUser(req) || null;
const auth = (req, res, next) => (req.user = me(req)) ? next() : res.status(401).json({ error: 'Not signed in' });
const role = (...r) => (req, res, next) => r.includes(req.user.role) ? next() : res.status(403).json({ error: 'Forbidden' });
const BAL = `coalesce(sum(case e.type when 'earned' then e.hours else -e.hours end),0)`;

app.get('/healthz', (req, res) => { db.prepare('select 1').get(); res.send('ok'); });
app.use(express.static('public', { setHeaders: (res, p) => { if (/\.(html|js)$/.test(p)) res.setHeader('Cache-Control', 'no-cache'); else if (/\.woff2$/.test(p)) res.setHeader('Cache-Control', 'public, max-age=86400'); } }));
app.get('/api/me', (req, res) => {
  const u = me(req); if (!u) return res.status(401).json({});
  const { password_hash, token_id, last_used_at, ...safe } = u;
  res.json({ ...safe, has_password: !!password_hash, is_manager: isManager(u), balance: db.prepare(`select ${BAL} b from entries_ok e where user_id=?`).get(u.id).b });
});

app.post('/api/me/password', auth, ah(async (req, res) => { // only users who already have a local password
  const { current, password } = req.body;
  if (!pwOk(password)) return res.status(400).json({ error: 'Password must be 10 to 72 characters' });
  const k = 'pw:' + req.user.id;
  if (bucket(k).n >= 5) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  if (!req.user.password_hash || !(await checkPw(current, req.user.password_hash))) { bucket(k).n++; return res.status(400).json({ error: 'Current password is incorrect' }); }
  fails.delete(k);
  db.prepare('update users set password_hash=? where id=?').run(await hashPw(password), req.user.id);
  revokeSessions(req.user.id, req.sessionID); revokeTokens(req.user.id); // a changed password signs out every other browser and ends API tokens
  alog(req.user.id, 'user.password_change', { email: req.user.email });
  res.json({ ok: true });
}));

// ---- Teams (many teams, many managers per team, users can be in many teams) ----
db.exec(`
create table if not exists teams(id integer primary key, name text unique not null);
create table if not exists team_members(team_id integer not null references teams(id) on delete cascade, user_id integer not null references users(id), primary key(team_id,user_id));
create table if not exists team_managers(team_id integer not null references teams(id) on delete cascade, user_id integer not null references users(id),
  title text not null default 'lead' check(title in('lead','director')), primary key(team_id,user_id));
create table if not exists audit(id integer primary key, entry_id integer, owner_id integer not null, actor_id integer not null,
  action text not null, before text, after text, note text, at text default current_timestamp);`);
try { db.exec('alter table teams add column max_off integer'); } catch (e) { /* already migrated */ } // clash limit per team
if (!db.prepare('select 1 from teams limit 1').get()) { // one-time migration from the old single manager_id model
  for (const m of db.prepare('select distinct manager_id id from users where manager_id is not null').all()) {
    const mu = db.prepare('select * from users where id=?').get(m.id);
    const t = db.prepare('insert or ignore into teams(name) values(?)').run(`${mu.name || mu.email}'s team`).lastInsertRowid;
    db.prepare("insert or ignore into team_managers values(?,?,'lead')").run(t, m.id);
    db.prepare('insert or ignore into team_members select ?, id from users where manager_id=?').run(t, m.id);
  }
  db.exec("update users set role='member' where role='manager'");
}
const isTeamMgr = (u, tid) => u.role === 'admin' || !!db.prepare('select 1 from team_managers where team_id=? and user_id=?').get(tid, u.id);
const isManager = u => u.role === 'admin' || !!db.prepare('select 1 from team_managers where user_id=?').get(u.id);
const canManage = (u, uid) => u.role === 'admin' || (u.id !== uid && !!db.prepare(
  'select 1 from team_managers m join team_members t on t.team_id=m.team_id where m.user_id=? and t.user_id=?').get(u.id, uid));

// ---- Entries + audit trail (own entries, or corrections by a team manager / admin) ----
// ---- Settings + negative-balance guard ----
db.exec('create table if not exists settings(key text primary key, value text not null)');
const getSetting = (k, d) => { const r = db.prepare('select value from settings where key=?').get(k); return r ? r.value : d; };
const allowNegative = () => getSetting('allow_negative', 'true') === 'true';
const balOf = uid => db.prepare(`select ${BAL} b from entries_ok e where user_id=?`).get(uid).b;
// Runs fn in a transaction; rolls back if it would lower the balance below zero while negatives are disallowed.
// (Changes that don't lower the balance, like adding earned time, are always allowed, so someone already below zero can recover.)
const guard = (uid, fn) => db.transaction(() => {
  const before = balOf(uid), out = fn(), after = balOf(uid);
  if (!allowNegative() && after < 0 && after < before - 1e-9)
    throw Object.assign(new Error(`This would take the balance to ${Math.round(after * 100) / 100}h. Negative balances are turned off.`), { status: 400 });
  return out;
})();
const needApproval = () => getSetting('require_earned_approval', 'false') === 'true';
// Someone other than the owner who could sign off (another admin, or a lead/director of one of their teams). Without one, auto-approve so nothing deadlocks.
const approverExists = uid => !!db.prepare(`select 1 from users where active=1 and id!=? and (role='admin' or id in
  (select m.user_id from team_managers m join team_members t on t.team_id=m.team_id where t.user_id=?)) limit 1`).get(uid, uid);
const statusFor = (own, type, uid) => own && type === 'earned' && needApproval() && approverExists(uid) ? 'pending' : 'approved';

// Clash warnings: too many people off on one day in a team, and blackout dates (a release freeze). Only a person's own bookings are checked.
const dayName = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
function findClashes(uid, dates) {
  const teams = db.prepare(`select t.id,t.name,t.max_off from teams t where t.id in (select team_id from team_members where user_id=?)`).all(uid), ids = teams.map(t => t.id), out = [];
  const bo = db.prepare('select * from blackouts where from_date<=? and to_date>=? and (team_id is null or team_id in (' + (ids.length ? ids.map(() => '?').join() : 'null') + ')) order by from_date');
  for (const d of dates) for (const b of bo.all(d, d, ...ids)) out.push({ date: d, kind: 'blackout', label: b.label, mode: b.mode });
  for (const t of teams) {
    if (!t.max_off) continue;
    const others = db.prepare('select u.id from users u where u.active=1 and u.id!=? and u.id in (select user_id from team_members where team_id=?)').all(uid, t.id).map(r => r.id);
    if (!others.length) continue;
    const q = `select date, count(distinct user_id) c from entries where type='taken' and user_id in (${others.map(() => '?').join()}) and date in (${dates.map(() => '?').join()}) group by date`;
    for (const r of db.prepare(q).all(...others, ...dates)) if (r.c + 1 > t.max_off) out.push({ date: r.date, kind: 'clash', team: t.name, off: r.c, max: t.max_off });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
// Returns true (and answers 409) when the booking should stop. 'block' blackouts can never be overridden by the person; warnings can be acknowledged.
function clashGate(req, res, dates) {
  if (!req.own || !dates.length) return false;
  const c = findClashes(req.uid, dates); if (!c.length) return false;
  const blocked = c.some(x => x.mode === 'block');
  if (!blocked && req.body.ack_clash === true) return false;
  const line = x => x.kind === 'blackout' ? `${dayName(x.date)}: ${x.label}${x.mode === 'block' ? ' (booking not allowed)' : ' (blackout)'}` : `${dayName(x.date)}: ${x.off} already off in ${x.team} (limit ${x.max})`;
  const shown = c.slice(0, 6).map(line), more = c.length > 6 ? ` and ${c.length - 6} more` : '';
  res.status(409).json({ clash: true, blocked, details: c.slice(0, 20), error: (blocked ? 'This time off is blocked: ' : 'Heads up: ') + shown.join('; ') + more });
  return true;
}
const MIN_DATE = '2026-01-01', MAX_DATE = '2100-12-31'; // allowed entry dates
const isDate = s => { if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === s; }; // rejects 2026-02-31
const text = (s, max) => s === undefined || s === null || s === '' || (typeof s === 'string' && s.length <= max);
const isHours = h => typeof h === 'number' && Number.isFinite(h) && h > 0 && h <= 24 && Math.round(h * 100) / 100 === h; // real number, max 2 decimals
const valid = b => b && typeof b === 'object' && isDate(b.date) && b.date >= MIN_DATE && b.date <= MAX_DATE && isHours(b.hours)
  && ['earned', 'taken'].includes(b.type) && text(b.reason, 500) && text(b.note, 500)
  && (b.type === 'taken' || (typeof b.reason === 'string' && b.reason.trim().length > 0)); // reason optional for time off
const pick = e => e && { date: e.date, hours: e.hours, type: e.type, reason: e.reason };
const log = (eid, owner, actor, action, before, after, note) => db.prepare(
  'insert into audit(entry_id,owner_id,actor_id,action,before,after,note) values(?,?,?,?,?,?,?)')
  .run(eid, owner, actor, action, before && JSON.stringify(before), after && JSON.stringify(after), String(typeof note === 'string' ? note : '').trim().slice(0, 500) || null);
const P = '/api/people/:uid';
const target = (req, res, next) => {
  const t = db.prepare('select id from users where id=? and active=1').get(+req.params.uid);
  if (!t) return res.status(404).json({ error: 'Not found' });
  req.uid = t.id; req.own = t.id === req.user.id;
  if (!req.own && !canManage(req.user, t.id)) return res.status(403).json({ error: 'Forbidden' });
  next();
};
const noNote = (req, res) => !req.own && !(typeof req.body.note === 'string' && req.body.note.trim())
  && (res.status(400).json({ error: 'A note explaining the correction is required' }), true);

app.get(P + '/entries', auth, target, (req, res) =>
  res.json(db.prepare('select * from entries where user_id=? order by date desc, id desc').all(req.uid)));
app.get(P + '/audit', auth, target, (req, res) =>
  res.json(db.prepare(`select a.*, u.name actor_name, u.email actor_email from audit a join users u on u.id=a.actor_id
    where a.owner_id=? order by a.id desc limit 200`).all(req.uid)));
app.post(P + '/entries', auth, target, (req, res) => {
  if (!valid(req.body)) return res.status(400).json({ error: 'Date, hours (0-24) and type are required, plus a reason for earned time. Dates must be between 2026 and 2100' });
  if (noNote(req, res)) return;
  const b = { ...req.body, reason: (req.body.reason || '').trim() };
  if (b.type === 'taken' && clashGate(req, res, [b.date])) return;
  const st = statusFor(req.own, b.type, req.uid);
  const id = guard(req.uid, () => {
    const id = db.prepare('insert into entries(user_id,date,hours,type,reason,status) values(?,?,?,?,?,?)').run(req.uid, b.date, b.hours, b.type, b.reason, st).lastInsertRowid;
    log(id, req.uid, req.user.id, 'create', null, pick(b), req.body.note); return id;
  });
  discordEntry(req, { verb: st === 'pending' ? 'submitted for approval' : b.type === 'taken' ? 'booked' : 'logged', type: b.type, dates: [b.date], hours: b.hours, reason: b.reason, note: req.body.note });
  res.json({ id, status: st });
});
// Time off over several days: one 'taken' entry per day, so each can be edited/deleted on its own
app.post(P + '/entries/range', auth, target, (req, res) => {
  const { from, to, hours, skip_weekends = true } = req.body, reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
  if (!isDate(from) || !isDate(to) || to < from) return res.status(400).json({ error: 'Choose a valid date range' });
  if (from < MIN_DATE || to > MAX_DATE) return res.status(400).json({ error: 'Dates must be between 2026 and 2100' });
  if (!isHours(hours)) return res.status(400).json({ error: 'Hours per day must be a number between 0 and 24 (up to 2 decimals)' });
  if (reason.length > 500 || !text(req.body.note, 500) || (req.body.reason !== undefined && typeof req.body.reason !== 'string')) return res.status(400).json({ error: 'Reason and note must be text of up to 500 characters' });
  if (noNote(req, res)) return;
  const days = [], skip = skip_weekends && from !== to; // an explicit single day is never skipped
  for (let d = new Date(from + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= to && days.length <= 60; d.setUTCDate(d.getUTCDate() + 1)) {
    const w = d.getUTCDay(); if (!(skip && (w === 0 || w === 6))) days.push(d.toISOString().slice(0, 10));
  }
  if (!days.length) return res.status(400).json({ error: 'No working days in that range' });
  if (days.length > 60) return res.status(400).json({ error: 'Maximum 60 days at once' });
  if (clashGate(req, res, days)) return;
  guard(req.uid, () => { for (const date of days) {
    const b = { date, hours, type: 'taken', reason };
    const id = db.prepare('insert into entries(user_id,date,hours,type,reason) values(?,?,?,?,?)').run(req.uid, date, hours, 'taken', reason).lastInsertRowid;
    log(id, req.uid, req.user.id, 'create', null, pick(b), req.body.note);
  } });
  discordEntry(req, { verb: 'booked', type: 'taken', dates: days, hours, reason, note: req.body.note });
  res.json({ created: days.length });
});
app.put(P + '/entries/:id', auth, target, (req, res) => {
  if (!valid(req.body)) return res.status(400).json({ error: 'Invalid entry' });
  if (noNote(req, res)) return;
  const old = db.prepare('select * from entries where id=? and user_id=?').get(req.params.id, req.uid);
  if (!old) return res.status(404).json({ error: 'Not found' });
  const b = { ...req.body, reason: (req.body.reason || '').trim() };
  if (b.type === 'taken' && (old.type !== 'taken' || old.date !== b.date) && clashGate(req, res, [b.date])) return;
  // The owner changing earned time sends it back for sign-off; a lead or admin correcting it keeps its status.
  const st = b.type === 'taken' ? 'approved' : req.own ? statusFor(true, 'earned', req.uid) : old.status;
  guard(req.uid, () => {
    db.prepare("update entries set date=?,hours=?,type=?,reason=?,status=?,decided_by=case when ?='pending' then null else decided_by end,decided_at=case when ?='pending' then null else decided_at end,decision_note=case when ?='pending' then null else decision_note end,updated_at=current_timestamp where id=?")
      .run(b.date, b.hours, b.type, b.reason, st, st, st, st, old.id);
    log(old.id, req.uid, req.user.id, 'update', pick(old), pick(b), req.body.note);
  });
  discordEntry(req, { verb: st === 'pending' && old.status !== 'pending' ? 'resubmitted for approval' : 'changed', type: b.type, dates: [b.date], hours: b.hours, reason: b.reason, note: req.body.note });
  res.json({ ok: true });
});
app.delete(P + '/entries/:id', auth, target, (req, res) => {
  if (noNote(req, res)) return;
  const old = db.prepare('select * from entries where id=? and user_id=?').get(req.params.id, req.uid);
  if (!old) return res.status(404).json({ error: 'Not found' });
  guard(req.uid, () => {
    db.prepare('delete from entries where id=?').run(old.id);
    log(old.id, req.uid, req.user.id, 'delete', pick(old), null, req.body.note);
  });
  discordEntry(req, { verb: 'cancelled', type: old.type, dates: [old.date], hours: old.hours, reason: old.reason, note: req.body.note });
  res.json({ ok: true });
});

// ---- Overtime pre-approval queue ----
app.get('/api/approvals', auth, (req, res) => {
  if (!isManager(req.user)) return res.json([]);
  res.json(db.prepare(`select e.id,e.user_id,e.date,e.hours,e.reason,e.updated_at,u.name,u.email from entries e join users u on u.id=e.user_id
    where e.status='pending' and u.active=1 order by e.date,e.id`).all().filter(r => r.user_id !== req.user.id && canManage(req.user, r.user_id)).slice(0, 200));
});
app.post('/api/approvals/:id/decision', auth, (req, res) => {
  const e = db.prepare('select e.*,u.active from entries e join users u on u.id=e.user_id where e.id=?').get(+req.params.id);
  if (!e || e.status !== 'pending' || !e.active) return res.status(404).json({ error: 'Nothing waiting for approval here' });
  if (e.user_id === req.user.id || !canManage(req.user, e.user_id)) return res.status(403).json({ error: 'Forbidden' }); // nobody approves their own time
  const d = req.body.decision, note = typeof req.body.note === 'string' ? req.body.note.trim() : '';
  if (d !== 'approve' && d !== 'decline') return res.status(400).json({ error: 'Choose approve or decline' });
  if (note.length > 500) return res.status(400).json({ error: 'Note must be 500 characters or fewer' });
  if (d === 'decline' && !note) return res.status(400).json({ error: 'Please say why it was declined' });
  const st = d === 'approve' ? 'approved' : 'declined';
  const n = db.transaction(() => {
    const r = db.prepare("update entries set status=?,decided_by=?,decided_at=current_timestamp,decision_note=? where id=? and status='pending'").run(st, req.user.id, note || null, e.id);
    if (r.changes) log(e.id, e.user_id, req.user.id, d, pick(e), pick(e), note);
    return r.changes;
  })();
  if (!n) return res.status(409).json({ error: 'Someone else already decided this' });
  const owner = db.prepare('select id,name,email from users where id=?').get(e.user_id);
  discordEntry({ user: req.user, uid: e.user_id, own: false, plain: true }, { verb: d === 'approve' ? 'approved' : 'declined', type: 'earned', dates: [e.date], hours: e.hours, reason: e.reason, note });
  res.json({ ok: true, status: st, owner: owner && owner.id });
});

// ---- Team views ----
app.get('/api/teams', auth, (req, res) => {
  if (!isManager(req.user)) return res.json([]);
  const ts = req.user.role === 'admin' ? db.prepare('select * from teams order by name').all()
    : db.prepare('select t.* from teams t join team_managers m on m.team_id=t.id where m.user_id=? order by t.name').all(req.user.id);
  const mem = db.prepare('select u.id,u.name,u.email from team_members m join users u on u.id=m.user_id where m.team_id=? and u.active=1 order by u.name,u.email');
  const man = db.prepare('select u.id,u.name,u.email,m.title from team_managers m join users u on u.id=m.user_id where m.team_id=? and u.active=1');
  res.json(ts.map(t => ({ ...t, members: mem.all(t.id), managers: man.all(t.id) })));
});
app.get('/api/teams/:id/summary', auth, (req, res) => {
  if (!isTeamMgr(req.user, +req.params.id)) return res.status(403).json({ error: 'Forbidden' });
  res.json(db.prepare(`select u.id,u.name,u.email, ${BAL} balance,
    (select count(*) from entries p where p.user_id=u.id and p.status='pending') pending,
    coalesce(sum(case e.type when 'earned' then e.hours end),0) earned, coalesce(sum(case e.type when 'taken' then e.hours end),0) taken
    from team_members tm join users u on u.id=tm.user_id left join entries_ok e on e.user_id=u.id
    where tm.team_id=? and u.active=1 group by u.id order by u.name`).all(req.params.id));
});

// ---- Reports: monthly earned/taken, running balance, per-person balances ----
app.get('/api/reports', auth, (req, res) => {
  let ids;
  if (req.query.team_id) {
    if (!isTeamMgr(req.user, +req.query.team_id)) return res.status(403).json({ error: 'Forbidden' });
    ids = db.prepare('select u.id from team_members m join users u on u.id=m.user_id where m.team_id=? and u.active=1').all(req.query.team_id).map(r => r.id);
  } else {
    const uid = +(req.query.user_id || req.user.id);
    if (uid !== req.user.id && !canManage(req.user, uid)) return res.status(403).json({ error: 'Forbidden' });
    ids = [uid];
  }
  const rows = ids.length ? db.prepare(`select u.id,u.name,u.email,e.date,e.hours,e.type from users u left join entries_ok e on e.user_id=u.id
    where u.id in (${ids.map(() => '?').join()})`).all(...ids) : [];
  const people = {}, now = new Date(), months = [], ym = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), cur = ym(now);
  // window: 9 months back to at least 3 months ahead, extended to the latest booked entry (max 12 months ahead)
  let last = new Date(now.getFullYear(), now.getMonth() + 3, 1);
  for (const r of rows) if (r.date) { const [y, mo] = r.date.split('-'); const d = new Date(+y, +mo - 1, 1); if (d > last) last = d; }
  const cap = new Date(now.getFullYear(), now.getMonth() + 12, 1); if (last > cap) last = cap;
  for (let d = new Date(now.getFullYear(), now.getMonth() - 8, 1); d <= last; d.setMonth(d.getMonth() + 1))
    months.push({ m: ym(d), future: ym(d) > cur, earned: 0, taken: 0, balance: 0 });
  const todayStr = /^\d{4}-\d{2}-\d{2}$/.test(req.query.today || '') ? req.query.today : new Date().toISOString().slice(0, 10);
  let opening = 0;
  for (const r of rows) {
    const p = people[r.id] ||= { id: r.id, name: r.name || r.email, earned: 0, taken: 0, balance: 0, bal_today: 0, upcoming: 0 };
    if (!r.type) continue;
    const sg = r.type === 'earned' ? 1 : -1; p[r.type] += r.hours; p.balance += sg * r.hours;
    if (r.date <= todayStr) p.bal_today += sg * r.hours; else if (r.type === 'taken') p.upcoming += r.hours; // remaining today vs booked ahead
    const m = months.find(x => x.m === r.date.slice(0, 7));
    if (m) m[r.type] += r.hours; else if (r.date < months[0].m) opening += sg * r.hours;
  }
  let run = opening; for (const m of months) { run += m.earned - m.taken; m.balance = run; }
  const ps = Object.values(people);
  res.json({ people: ps, months, total: { earned: ps.reduce((a, p) => a + p.earned, 0), taken: ps.reduce((a, p) => a + p.taken, 0), balance: ps.reduce((a, p) => a + p.balance, 0),
    bal_today: ps.reduce((a, p) => a + p.bal_today, 0), upcoming: ps.reduce((a, p) => a + p.upcoming, 0) } });
});

// ---- Holidays: a country per person, an offline public-holiday calendar, team notices and Outlook auto-replies ----
const Holidays = require('date-holidays'); // bundled rules, no network access needed
const COUNTRIES = Object.entries(new Holidays().getCountries('en')).map(([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name));
const COUNTRY_CODES = new Set(COUNTRIES.map(c => c.code)), COUNTRY_NAME = Object.fromEntries(COUNTRIES.map(c => [c.code, c.name]));
// undefined = not supplied, null = cleared, 'GB' = valid, false = invalid
const parseCountry = v => v === undefined ? undefined : (v === null || v === '') ? null : (typeof v === 'string' && COUNTRY_CODES.has(v.toUpperCase())) ? v.toUpperCase() : false;
const hcache = new Map();
const holidaysFor = (code, year) => {
  const k = code + year; if (hcache.has(k)) return hcache.get(k);
  const seen = new Set(), out = [];
  for (const h of new Holidays(code).getHolidays(year)) { // public and bank holidays only (not observances or optional days)
    if (!['public', 'bank'].includes(h.type)) continue;
    const d = String(h.date).slice(0, 10), key = d + '|' + h.name; if (seen.has(key)) continue; seen.add(key);
    out.push({ date: d, name: h.name, type: h.type });
  }
  out.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0); hcache.set(k, out); return out;
};
const myTeams = uid => db.prepare('select id,name from teams where id in (select team_id from team_members where user_id=?) or id in (select team_id from team_managers where user_id=?) order by name').all(uid, uid);
const teamPeople = tid => db.prepare(`select id,name,email,country from users where active=1 and (id in (select user_id from team_members where team_id=?) or id in (select user_id from team_managers where team_id=?)) order by name,email`).all(tid, tid);
const iso = d => d.toISOString().slice(0, 10), nextDay = d => iso(new Date(Date.parse(d + 'T00:00:00Z') + 864e5));
const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const oneLine = (s, n) => String(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);
const textToHtml = s => '<div>' + String(s).split(/\r?\n/).map(escHtml).join('<br>') + '</div>';

app.get('/api/countries', auth, (req, res) => res.json(COUNTRIES));
app.get('/api/my-teams', auth, (req, res) => res.json(req.user.role === 'admin' ? db.prepare('select id,name from teams order by name').all() : myTeams(req.user.id)));
app.get('/api/holidays/mine', auth, (req, res) => {
  const year = Number(req.query.year || new Date().getFullYear()), u = req.user, cc = u.country;
  if (!Number.isInteger(year) || year < 2026 || year > 2100) return res.status(400).json({ error: 'Choose a year between 2026 and 2100' });
  const teams = myTeams(u.id).map(t => ({ ...t, count: teamPeople(t.id).filter(p => p.id !== u.id && p.email).length }));
  const notices = db.prepare('select date,kind,recipients,at from holiday_notices where user_id=? and date between ? and ? order by id').all(u.id, year + '-01-01', year + '-12-31');
  res.json({ country: cc ? { code: cc, name: COUNTRY_NAME[cc] || cc } : null, year, teams, outlook: { available: AUTH_AZURE, connected: !!getGraphToken(u.id) }, smtp: { available: !!SMTP }, discord: { team_ids: dRows(teams.map(t => t.id), 'holiday').map(r => r.team_id) },
    holidays: cc ? holidaysFor(cc, year).map(h => ({ ...h, notices: notices.filter(n => n.date === h.date) })) : [] });
});
app.get('/api/holidays/team', auth, (req, res) => { // who is off, when, in a team (any member or manager of that team, or an admin)
  const tid = Number(req.query.team_id), days = Math.min(366, Math.max(1, Number(req.query.days) || 90));
  if (req.user.role !== 'admin' && !myTeams(req.user.id).some(t => t.id === tid)) return res.status(403).json({ error: 'Forbidden' });
  const team = db.prepare('select name from teams where id=?').get(tid); if (!team) return res.status(404).json({ error: 'Not found' });
  const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.today || '') ? req.query.today : iso(new Date()), to = iso(new Date(Date.parse(from + 'T00:00:00Z') + days * 864e5));
  const byCountry = {}, noCountry = [], rows = [];
  for (const p of teamPeople(tid)) { const n = p.name || p.email; if (!p.country) noCountry.push(n); else (byCountry[p.country] ||= []).push({ id: p.id, name: n }); }
  for (const [cc, ps] of Object.entries(byCountry)) for (let y = +from.slice(0, 4); y <= +to.slice(0, 4); y++)
    for (const h of holidaysFor(cc, y)) if (h.date >= from && h.date <= to) rows.push({ date: h.date, name: h.name, country: cc, country_name: COUNTRY_NAME[cc] || cc, people: ps });
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.country.localeCompare(b.country));
  res.json({ team: team.name, from, to, rows, no_country: noCountry });
});

const GRAPH = (process.env.GRAPH_BASE || 'https://graph.microsoft.com/v1.0').replace(/\/$/, ''); // GRAPH_BASE is for testing only
class GraphError extends Error { constructor(status, msg) { super(msg); this.graphStatus = status; } }
const graphCall = async (token, method, path, body) => {
  let r; try { r = await fetch(GRAPH + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) }); }
  catch { throw new GraphError(0, 'Could not reach Microsoft 365 from the server.'); }
  const t = await r.text(); let j = {}; try { j = t ? JSON.parse(t) : {}; } catch { /* non-JSON body */ }
  if (!r.ok) throw new GraphError(r.status, oneLine(j.error && j.error.message ? j.error.message : 'Microsoft 365 refused the request.', 200));
  return j;
};
const attempt = async fn => { try { return { ok: true, ...(await fn()) }; }
  catch (e) { if (e instanceof GraphError) return { ok: false, error: e.message, needs_connect: e.graphStatus === 401 || e.graphStatus === 403 }; throw e; } };

// ---- Optional SMTP email, for organisations that do not use Exchange / Microsoft 365 ----
// Sends from one shared address (SMTP_FROM) with Reply-To set to the person, because a mail server will not let the app send "as" an individual.
const nodemailer = require('nodemailer');
const SMTP = (() => {
  const host = (process.env.SMTP_HOST || '').trim(); if (!host) return null;
  const mode = (process.env.SMTP_SECURE || 'starttls').trim().toLowerCase(), user = process.env.SMTP_USER || '', pass = process.env.SMTP_PASS || '', from = (process.env.SMTP_FROM || '').trim();
  const off = m => { console.warn('WARNING: SMTP email is disabled: ' + m); return null; };
  if (!['starttls', 'tls', 'none'].includes(mode)) return off('SMTP_SECURE must be starttls, tls or none.');
  if (!/^[^\s@<>"]+@[^\s@<>"]+$/.test(from)) return off('SMTP_FROM must be a plain email address such as toil@company.com.');
  if (!!user !== !!pass) return off('set both SMTP_USER and SMTP_PASS, or neither.');
  if (mode === 'none' && user) return off('SMTP_SECURE=none would send the password unencrypted. Use starttls or tls when credentials are needed.');
  const port = Number(process.env.SMTP_PORT) || { starttls: 587, tls: 465, none: 25 }[mode], insecure = process.env.SMTP_INSECURE_TLS === 'true';
  if (insecure && mode !== 'none') console.warn('WARNING: SMTP_INSECURE_TLS=true, so the mail server certificate is NOT verified. Use only for a trusted internal server with a self-signed certificate.');
  return { host, port, mode, user, from, insecure, batch: Math.min(100, Math.max(1, Number(process.env.SMTP_BATCH) || 50)), name: oneLine(process.env.SMTP_FROM_NAME || '', 80),
    transport: nodemailer.createTransport({ host, port, secure: mode === 'tls', requireTLS: mode === 'starttls', ignoreTLS: mode === 'none', auth: user ? { user, pass } : undefined,
      tls: { rejectUnauthorized: !insecure, minVersion: 'TLSv1.2' }, connectionTimeout: 10e3, greetingTimeout: 10e3, socketTimeout: 20e3 }) };
})();
const appLabel = () => oneLine(SMTP && SMTP.name ? SMTP.name : getSetting('app_name', DEFAULT_NAME), 80).replace(/[<>"]/g, '');
const mailError = e => oneLine((e && (e.response || e.message)) || 'The mail server refused the message.', 160);
const smtpSend = async (u, who, subject, html, text, recipients) => { // BCC in batches (many servers cap recipients per message); the person is in To on the first message only
  let sent = 0, rejected = 0; const personal = oneLine(who, 100).replace(/[<>"]/g, '');
  for (let i = 0; i < recipients.length; i += SMTP.batch) {
    const chunk = recipients.slice(i, i + SMTP.batch);
    try {
      const info = await SMTP.transport.sendMail({ from: { name: `${personal} via ${appLabel()}`.slice(0, 120), address: SMTP.from }, replyTo: { name: personal, address: u.email },
        to: i === 0 ? u.email : undefined, bcc: chunk, subject, html, text, headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'OOF, AutoReply' } }); // headers stop out-of-office replies bouncing back
      const rej = (info.rejected || []).filter(a => chunk.includes(a)).length; rejected += rej; sent += chunk.length - rej;
    } catch (e) { return { sent, rejected, error: mailError(e) }; }
  }
  return { sent, rejected };
};
if (SMTP) console.log('SMTP email enabled.');

app.post('/api/holidays/notify', auth, ah(async (req, res) => {
  const u = req.user, b = req.body || {}, cc = u.country, bad = m => res.status(400).json({ error: m });
  if (!cc) return bad('Your country is not set. Ask an admin to set it on your user record.');
  if (!isDate(b.date)) return bad('Choose a holiday');
  const hol = holidaysFor(cc, +b.date.slice(0, 4)).find(h => h.date === b.date); // the name and date come from our data, never from the client
  if (!hol) return bad('That date is not a public holiday in your country');
  if (b.date < iso(new Date(Date.now() - 864e5))) return bad('That holiday has already passed');
  const ar = b.auto_reply && b.auto_reply.enabled === true ? b.auto_reply : null, wantMail = b.notify_team === true, wantDiscord = b.discord === true;
  if (!wantMail && !ar && !wantDiscord) return bad('Choose at least one action');
  const note = b.note === undefined || b.note === null ? '' : b.note;
  if (typeof note !== 'string' || note.length > 500) return bad('The note must be text of up to 500 characters');
  if (b.via !== undefined && !['outlook', 'smtp'].includes(b.via)) return bad('Unknown email method');
  const via = b.via === 'smtp' ? 'smtp' : 'outlook', needGraph = !!ar || (wantMail && via === 'outlook'); // an automatic reply can only be set through Outlook
  if (wantMail && via === 'smtp' && !SMTP) return bad('Email through the company mail server is not set up. Ask an admin to configure SMTP.');
  if (needGraph && !AUTH_AZURE) return bad('Outlook features need Microsoft sign-in, which is not enabled on this server.');
  const token = needGraph ? getGraphToken(u.id) : null;
  if (needGraph && !token) return res.status(403).json({ error: 'Connect Outlook first.', needs_connect: true });

  let recipients = [];
  if (wantMail) {
    const mine = myTeams(u.id).map(t => t.id), want = Array.isArray(b.team_ids) ? [...new Set(b.team_ids.map(Number))] : mine;
    if (!want.length || want.some(t => !mine.includes(t))) return bad('Choose teams you belong to');
    recipients = [...new Set(want.flatMap(t => teamPeople(t)).filter(p => p.id !== u.id && p.email).map(p => p.email))];
    if (!recipients.length) return bad('There is nobody to notify in those teams');
    if (recipients.length > 400) return bad('Too many recipients for one message');
    if (b.resend !== true && db.prepare("select 1 from holiday_notices where user_id=? and date=? and kind='team_email'").get(u.id, b.date))
      return res.status(409).json({ already: true, error: 'You already told your team about this holiday.' });
    if (db.prepare("select count(*) c from holiday_notices where user_id=? and kind='team_email' and at > datetime('now','-1 day')").get(u.id).c >= 5)
      return res.status(429).json({ error: 'You have sent several team notices in the last 24 hours. Please try again tomorrow.' });
  }
  let dTeams = [];
  if (wantDiscord) {
    const mine = myTeams(u.id).map(t => t.id), want = Array.isArray(b.team_ids) ? [...new Set(b.team_ids.map(Number))] : mine;
    if (!want.length || want.some(t => !mine.includes(t))) return bad('Choose teams you belong to');
    dTeams = want; if (!dRows(dTeams, 'holiday').length) return bad('None of those teams posts holiday notices to Discord.');
    if (b.resend !== true && db.prepare("select 1 from holiday_notices where user_id=? and date=? and kind='discord'").get(u.id, b.date))
      return res.status(409).json({ already: true, error: 'You already posted this holiday to Discord.' });
    if (db.prepare("select count(*) c from holiday_notices where user_id=? and kind='discord' and at > datetime('now','-1 day')").get(u.id).c >= 5)
      return res.status(429).json({ error: 'You have posted several holiday notices in the last 24 hours. Please try again tomorrow.' });
  }
  let tz = 'UTC', arHtml, until, audience;
  if (ar) {
    until = ar.until === undefined ? b.date : ar.until;
    if (!isDate(until) || until < b.date || Date.parse(until) - Date.parse(b.date) > 30 * 864e5) return bad('The last day out must be on or after the holiday, within 30 days');
    const message = typeof ar.message === 'string' ? ar.message.trim() : '';
    if (!message || message.length > 2000) return bad('Write an automatic reply message of up to 2000 characters');
    audience = ['all', 'contactsOnly', 'none'].includes(ar.audience) ? ar.audience : 'all'; arHtml = textToHtml(message);
    let ms; try { ms = await graphCall(token, 'GET', '/me/mailboxSettings'); }
    catch (e) { if (e instanceof GraphError) { if (e.graphStatus === 401 || e.graphStatus === 403) graphTokens.delete(u.id); return res.status(e.graphStatus === 401 || e.graphStatus === 403 ? 403 : 502).json({ error: e.message, needs_connect: e.graphStatus === 401 || e.graphStatus === 403 }); } throw e; }
    tz = ms.timeZone || 'UTC';
    const ex = ms.automaticRepliesSetting || {}, exEnd = ex.scheduledEndDateTime && ex.scheduledEndDateTime.dateTime ? Date.parse(String(ex.scheduledEndDateTime.dateTime).slice(0, 19) + 'Z') : NaN;
    const active = ex.status === 'alwaysEnabled' || (ex.status === 'scheduled' && !(exEnd < Date.now())); // never overwrite an existing out-of-office unasked
    if (active && ar.force !== true) return res.status(409).json({ conflict: true, error: 'You already have an automatic reply set up.', existing: { status: ex.status, ends: ex.scheduledEndDateTime ? ex.scheduledEndDateTime.dateTime : null } });
  }

  const results = {}, who = u.name || u.email;
  const appName = getSetting('app_name', DEFAULT_NAME), when = new Date(b.date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const mailSubject = oneLine(`${who} is out of office on ${when}: ${hol.name}`, 200);
  const mailText = `${who} will be out of office on ${when} for ${hol.name} (${COUNTRY_NAME[cc] || cc}).\n\n` + (note.trim() ? note.trim() + '\n\n' : '') + `Sent from ${appName}.`;
  const mailHtml = `<p><b>${escHtml(who)}</b> will be out of office on <b>${escHtml(when)}</b> for <b>${escHtml(hol.name)}</b> (${escHtml(COUNTRY_NAME[cc] || cc)}).</p>`
    + (note.trim() ? `<p>${escHtml(note.trim())}</p>` : '') + `<p style="color:#666;font-size:12px">Sent from ${escHtml(appName)}.</p>`;
  if (wantMail && via === 'smtp') {
    const r = await smtpSend(u, who, mailSubject, mailHtml, mailText, recipients);
    results.team_email = !r.sent ? { ok: false, error: r.error || 'The mail server did not accept any recipient.' }
      : { ok: true, recipients: r.sent, ...(r.error ? { warn: `The mail server then stopped (${r.error}).` } : r.rejected ? { warn: `${r.rejected} address${r.rejected === 1 ? '' : 'es'} could not be delivered to.` } : {}) };
  } else if (wantMail) results.team_email = await attempt(async () => {
    await graphCall(token, 'POST', '/me/sendMail', { message: { subject: mailSubject, body: { contentType: 'HTML', content: mailHtml },
      toRecipients: [{ emailAddress: { address: u.email } }], bccRecipients: recipients.map(a => ({ emailAddress: { address: a } })) }, saveToSentItems: true });
    return { recipients: recipients.length };
  });
  if (ar) results.auto_reply = await attempt(async () => {
    await graphCall(token, 'PATCH', '/me/mailboxSettings', { automaticRepliesSetting: { status: 'scheduled', externalAudience: audience, internalReplyMessage: arHtml, externalReplyMessage: arHtml,
      scheduledStartDateTime: { dateTime: b.date + 'T00:00:00', timeZone: tz }, scheduledEndDateTime: { dateTime: nextDay(until) + 'T00:00:00', timeZone: tz } } });
    return { until };
  });
  if (wantDiscord) { results.discord = await discordHoliday(dTeams, who, hol, when, cc, note); }
  const rec = db.prepare('insert into holiday_notices(user_id,date,holiday,country,kind,recipients,via) values(?,?,?,?,?,?,?)');
  if (results.discord && results.discord.ok) rec.run(u.id, b.date, hol.name, cc, 'discord', results.discord.teams, 'discord');
  if (results.team_email && results.team_email.ok) rec.run(u.id, b.date, hol.name, cc, 'team_email', results.team_email.recipients, via);
  if (results.auto_reply && results.auto_reply.ok) rec.run(u.id, b.date, hol.name, cc, 'auto_reply', 0, 'outlook');
  if (Object.values(results).some(r => r.needs_connect)) graphTokens.delete(u.id);
  res.status(Object.values(results).some(r => r.ok) ? 200 : 502).json({ results });
}));

// ---- Yearly report: one calendar year for a person or a team (opening balance carried over from earlier years) ----
app.get('/api/reports/yearly', auth, (req, res) => {
  const year = Number(req.query.year);
  if (!Number.isInteger(year) || year < 2026 || year > 2100) return res.status(400).json({ error: 'Choose a year between 2026 and 2100' });
  let ids, scope;
  if (req.query.team_id) {
    const tid = +req.query.team_id;
    if (!isTeamMgr(req.user, tid)) return res.status(403).json({ error: 'Forbidden' });
    const t = db.prepare('select name from teams where id=?').get(tid); if (!t) return res.status(404).json({ error: 'Not found' });
    ids = db.prepare('select u.id from team_members m join users u on u.id=m.user_id where m.team_id=? and u.active=1').all(tid).map(r => r.id);
    scope = { type: 'team', name: t.name };
  } else {
    const uid = +(req.query.user_id || req.user.id);
    if (uid !== req.user.id && !canManage(req.user, uid)) return res.status(403).json({ error: 'Forbidden' });
    const u = db.prepare('select name,email from users where id=? and active=1').get(uid); if (!u) return res.status(404).json({ error: 'Not found' });
    ids = [uid]; scope = { type: 'person', name: u.name || u.email };
  }
  const todayStr = /^\d{4}-\d{2}-\d{2}$/.test(req.query.today || '') ? req.query.today : new Date().toISOString().slice(0, 10);
  const from = year + '-01-01', to = year + '-12-31', r2 = n => Math.round(n * 100) / 100, ph = ids.map(() => '?').join();
  const people = {}, months = [], entries = []; let inYear = 0;
  if (ids.length) for (const u of db.prepare(`select id,name,email from users where id in (${ph})`).all(...ids))
    people[u.id] = { id: u.id, name: u.name || u.email, opening: 0, earned: 0, taken: 0, booked: 0 };
  for (let i = 1; i <= 12; i++) months.push({ m: year + '-' + String(i).padStart(2, '0'), earned: 0, taken: 0 });
  const rows = ids.length ? db.prepare(`select user_id,date,hours,type,reason from entries_ok where user_id in (${ph}) and date<=? order by date,id`).all(...ids, to) : [];
  for (const e of rows) {
    const p = people[e.user_id], mo = months[+String(e.date).slice(5, 7) - 1]; if (!p) continue;
    if (e.date < from) { p.opening += e.type === 'earned' ? e.hours : -e.hours; continue; }
    if (!mo) continue;
    p[e.type] += e.hours; mo[e.type] += e.hours; inYear++;
    const upcoming = e.date > todayStr; if (upcoming && e.type === 'taken') p.booked += e.hours;
    if (entries.length < 20000) entries.push({ date: e.date, person: p.name, type: e.type, hours: e.hours, reason: e.reason, upcoming });
  }
  const ps = Object.values(people).sort((a, b) => a.name.localeCompare(b.name))
    .map(p => ({ ...p, closing: r2(p.opening + p.earned - p.taken), opening: r2(p.opening), earned: r2(p.earned), taken: r2(p.taken), booked: r2(p.booked) }));
  const sum = k => r2(ps.reduce((a, p) => a + p[k], 0)), opening = sum('opening');
  let run = opening; for (const m of months) { run += m.earned - m.taken; m.closing = r2(run); m.earned = r2(m.earned); m.taken = r2(m.taken); }
  res.json({ year, scope, generated: new Date().toISOString(), people: ps, months, entries, truncated: inYear > entries.length,
    total: { opening, earned: sum('earned'), taken: sum('taken'), booked: sum('booked'), closing: sum('closing') } });
});

// ---- Admin: teams ----
const adm = [auth, role('admin')];
const settingsOut = () => ({ allow_negative: allowNegative(), require_earned_approval: needApproval() });
app.get('/api/settings', auth, (req, res) => res.json(settingsOut()));
app.put('/api/settings', ...adm, (req, res) => {
  const keys = ['allow_negative', 'require_earned_approval'].filter(k => req.body[k] !== undefined);
  if (!keys.length || keys.some(k => typeof req.body[k] !== 'boolean')) return res.status(400).json({ error: 'Settings must be true or false' });
  const set = db.prepare("insert into settings(key,value) values(?,?) on conflict(key) do update set value=excluded.value");
  let released = 0;
  db.transaction(() => {
    for (const k of keys) set.run(k, req.body[k] ? 'true' : 'false');
    // Turning approval off must not leave anything stuck: waiting entries are approved.
    if (req.body.require_earned_approval === false) released = db.prepare("update entries set status='approved',decided_at=current_timestamp,decision_note='Approval was turned off' where status='pending'").run().changes;
  })();
  alog(req.user.id, 'settings.change', { ...Object.fromEntries(keys.map(k => [k, req.body[k]])), ...(released ? { auto_approved: released } : {}) });
  res.json(settingsOut());
});

// ---- Clash limits and blackout dates (admin) ----
app.put('/api/teams/:id/max-off', ...adm, (req, res) => {
  const t = db.prepare('select id,name from teams where id=?').get(+req.params.id); if (!t) return res.status(404).json({ error: 'Not found' });
  const v = req.body.max_off;
  if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 500)) return res.status(400).json({ error: 'Enter a whole number from 1 to 500, or leave it empty for no limit' });
  db.prepare('update teams set max_off=? where id=?').run(v, t.id); alog(req.user.id, 'team.max_off', { team: t.name, max_off: v }); res.json({ ok: true });
});
app.get('/api/blackouts', ...adm, (req, res) => res.json(db.prepare(`select b.id,b.team_id,b.from_date,b.to_date,b.label,b.mode,t.name team_name
  from blackouts b left join teams t on t.id=b.team_id order by b.from_date,b.id`).all()));
app.post('/api/blackouts', ...adm, (req, res) => {
  const { from, to, mode } = req.body, label = typeof req.body.label === 'string' ? req.body.label.trim() : '', tid = req.body.team_id;
  if (!isDate(from) || !isDate(to) || to < from || from < MIN_DATE || to > MAX_DATE) return res.status(400).json({ error: 'Choose a valid date range between 2026 and 2100' });
  if (!label || label.length > 80) return res.status(400).json({ error: 'Give it a name of up to 80 characters' });
  if (mode !== 'warn' && mode !== 'block') return res.status(400).json({ error: 'Mode must be warn or block' });
  let t = null; if (tid !== null && tid !== undefined) { t = db.prepare('select id,name from teams where id=?').get(Number.isInteger(tid) ? tid : -1); if (!t) return res.status(400).json({ error: 'Unknown team' }); }
  if (db.prepare('select count(*) c from blackouts').get().c >= 500) return res.status(400).json({ error: 'Too many blackout periods. Remove old ones first.' });
  const id = db.prepare('insert into blackouts(team_id,from_date,to_date,label,mode,created_by) values(?,?,?,?,?,?)').run(t ? t.id : null, from, to, label, mode, req.user.id).lastInsertRowid;
  alog(req.user.id, 'blackout.add', { label, from, to, mode, team: t ? t.name : 'all teams' }); res.json({ id });
});
app.delete('/api/blackouts/:id', ...adm, (req, res) => {
  const b = db.prepare('select * from blackouts where id=?').get(+req.params.id); if (!b) return res.status(404).json({ error: 'Not found' });
  db.prepare('delete from blackouts where id=?').run(b.id); alog(req.user.id, 'blackout.remove', { label: b.label, from: b.from_date, to: b.to_date }); res.json({ ok: true });
});

// ---- Read-only API tokens ----
const TOKEN_DAYS = [30, 90, 365], MAX_TOKENS = 5;
const tokRow = r => ({ id: r.id, name: r.name, prefix: r.prefix, created_at: r.created_at, last_used_at: r.last_used_at, expires_at: r.expires_at,
  state: r.revoked ? 'revoked' : r.expires_at <= Date.now() ? 'expired' : 'active' });
const revokeTokens = uid => db.prepare('update api_tokens set revoked=1 where user_id=? and revoked=0').run(uid).changes;
app.get('/api/tokens', auth, (req, res) => res.json(db.prepare('select * from api_tokens where user_id=? order by id desc limit 50').all(req.user.id).map(tokRow)));
app.post('/api/tokens', auth, (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '', days = req.body.days;
  if (!name || name.length > 60) return res.status(400).json({ error: 'Give the token a name of up to 60 characters' });
  if (!TOKEN_DAYS.includes(days)) return res.status(400).json({ error: 'Choose 30, 90 or 365 days' });
  if (db.prepare('select count(*) c from api_tokens where user_id=? and revoked=0 and expires_at>?').get(req.user.id, Date.now()).c >= MAX_TOKENS)
    return res.status(400).json({ error: `You can have ${MAX_TOKENS} active tokens. Revoke one first.` });
  const token = 'toil_' + crypto.randomBytes(32).toString('base64url'), exp = Date.now() + days * 864e5;
  const id = db.prepare('insert into api_tokens(user_id,name,hash,prefix,expires_at) values(?,?,?,?,?)').run(req.user.id, name, sha(token), token.slice(0, 9), exp).lastInsertRowid;
  alog(req.user.id, 'token.create', { name, days, for: req.user.email });
  res.set('Cache-Control', 'no-store').json({ id, token, expires_at: exp });
});
app.delete('/api/tokens/:id', auth, (req, res) => {
  const t = db.prepare('select * from api_tokens where id=?').get(+req.params.id);
  if (!t || (t.user_id !== req.user.id && req.user.role !== 'admin')) return res.status(404).json({ error: 'Not found' });
  db.prepare('update api_tokens set revoked=1 where id=?').run(t.id);
  alog(req.user.id, 'token.revoke', { name: t.name, owner_id: t.user_id }); res.json({ ok: true });
});
app.get('/api/admin/tokens', ...adm, (req, res) => res.json(db.prepare(`select t.*,u.name owner_name,u.email owner_email from api_tokens t join users u on u.id=t.user_id
  where t.revoked=0 and t.expires_at>? order by t.id desc limit 200`).all(Date.now()).map(r => ({ ...tokRow(r), owner: r.owner_name || r.owner_email }))));
app.get('/api/email/status', ...adm, (req, res) => res.json({ outlook: { available: AUTH_AZURE },
  smtp: SMTP ? { configured: true, host: SMTP.host, port: SMTP.port, security: SMTP.mode, from: SMTP.from, auth: !!SMTP.user, verify_certificate: !SMTP.insecure, batch: SMTP.batch } : { configured: false } })); // never includes the password
app.post('/api/email/test', ...adm, ah(async (req, res) => {
  if (!SMTP) return res.status(400).json({ error: 'SMTP is not configured on this server.' });
  const k = 'mailtest:' + req.user.id; if (bucket(k).n >= 5) return res.status(429).json({ error: 'Too many test emails. Try again later.' }); bucket(k).n++;
  try {
    await SMTP.transport.sendMail({ from: { name: appLabel(), address: SMTP.from }, to: req.user.email, subject: `Test email from ${appLabel()}`,
      text: 'This is a test email. If you can read it, outgoing email is working.', html: '<p>This is a test email. If you can read it, outgoing email is working.</p>' });
    alog(req.user.id, 'email.test', { to: req.user.email, result: 'sent' }); res.json({ ok: true, to: req.user.email });
  } catch (e) { alog(req.user.id, 'email.test', { to: req.user.email, result: 'failed' }); res.status(502).json({ error: mailError(e) }); }
}));
// ---- Discord notifications: one webhook per team (server side only; the webhook address is a secret) ----
db.exec(`create table if not exists team_discord(team_id integer primary key references teams(id) on delete cascade, url_enc text not null,
  ev_timeoff integer not null default 1, ev_earned integer not null default 0, ev_holiday integer not null default 1, ev_correction integer not null default 1,
  include_reason integer not null default 0, last_at text, last_status text)`);
// Webhook addresses are encrypted at rest (AES-256-GCM, key derived from SESSION_SECRET), so a copied database or backup does not leak them.
// Changing SESSION_SECRET therefore means entering the webhooks again.
const DKEY = Buffer.from(crypto.hkdfSync('sha256', SS, 'toil-tracker', 'discord-webhook-v1', 32));
const sealUrl = u => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', DKEY, iv, { authTagLength: 16 }), ct = Buffer.concat([c.update(u, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map(b => b.toString('base64url')).join('.'); };
const openUrl = x => { try { const [iv, tag, ct] = String(x).split('.').map(p => Buffer.from(p, 'base64url')), d = crypto.createDecipheriv('aes-256-gcm', DKEY, iv, { authTagLength: 16 });
  if (tag.length !== 16 || iv.length !== 12) return null; d.setAuthTag(tag); return Buffer.concat([d.update(ct), d.final()]).toString('utf8'); } catch { return null; } };
// Only real Discord webhook addresses are accepted (fixed hosts, https, no query string), so this feature cannot be pointed at internal services.
const DISCORD_RE = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d{1,2}\/)?webhooks\/(\d{15,25})\/([A-Za-z0-9._-]{20,120})$/;
const D_EVENTS = ['timeoff', 'earned', 'holiday', 'correction'];
// Anything a person typed is neutralised before it goes into a Discord message: markdown, mentions and line breaks.
const mdEsc = (s, max = 200) => String(s === undefined || s === null ? '' : s).replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ').replace(/[\\*_~`|>\[\]()#<]/g, '\\$&').replace(/@/g, '@\u200b').trim().slice(0, max);
async function discordPost(url, embed) {
  const body = JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }); // never ping @everyone, roles or users
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try { r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, redirect: 'error', signal: AbortSignal.timeout(6000) }); }
    catch (e) { return { ok: false, error: e && e.name === 'TimeoutError' ? 'Discord did not answer in time' : 'Could not reach Discord' }; }
    if (r.status === 429 && attempt === 0) { const j = await r.json().catch(() => ({})); await new Promise(x => setTimeout(x, Math.min(Math.max(Number(j.retry_after) || 1, 0.2), 5) * 1000)); continue; }
    if (r.ok) return { ok: true };
    if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
    return { ok: false, error: r.status === 404 ? 'Discord says this webhook no longer exists. Create a new one and save it again.'
      : r.status === 401 || r.status === 403 ? 'Discord refused the webhook' : r.status === 429 ? 'Discord rate limit reached, try again shortly' : `Discord returned an error (${r.status})` };
  }
}
const dQ = new Map(); // one queue per team, so messages go out in order and a burst cannot trip Discord's rate limit
const dEnqueue = (key, fn) => {
  const q = dQ.get(key) || { p: Promise.resolve(), n: 0 };
  if (q.n >= 20) return Promise.resolve({ ok: false, error: 'Too many messages waiting' });
  q.n++; dQ.set(key, q);
  const run = q.p.then(fn).catch(() => ({ ok: false, error: 'Unexpected error' })).then(async r => { await new Promise(x => setTimeout(x, 350)); if (--q.n === 0) dQ.delete(key); return r; });
  q.p = run; return run;
};
const dSend = (row, embed) => {
  const url = openUrl(row.url_enc);
  if (!url) return Promise.resolve({ ok: false, error: 'The saved webhook cannot be read. Enter it again (was SESSION_SECRET changed?)' });
  return dEnqueue('t' + row.team_id, async () => {
    const r = await discordPost(url, embed);
    db.prepare("update team_discord set last_at=datetime('now'), last_status=? where team_id=?").run(r.ok ? 'ok' : r.error, row.team_id); return r;
  });
};
const dRows = (teamIds, ev) => { // webhook rows for these teams that have this event on, one per distinct webhook
  if (!D_EVENTS.includes(ev) || !teamIds.length) return [];
  const rows = db.prepare(`select * from team_discord where ev_${ev}=1 and team_id in (${teamIds.map(() => '?').join()})`).all(...teamIds), seen = new Set();
  return rows.filter(r => { const u = openUrl(r.url_enc); if (!u || seen.has(u)) return false; seen.add(u); return true; });
};
const dEmbed = (title, description, color) => ({ title, description: description.slice(0, 1800), color, timestamp: new Date().toISOString(),
  footer: { text: String(getSetting('app_name', DEFAULT_NAME)).replace(/[\u0000-\u001f]+/g, ' ').slice(0, 60) } });
const dDay = s => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
// Entry changes are announced after they have been saved, in the background: Discord problems never affect the booking itself.
function discordEntry(req, c) {
  try {
    const owner = db.prepare('select name,email from users where id=?').get(req.uid); if (!owner) return;
    const ev = !req.own ? 'correction' : c.type === 'taken' ? 'timeoff' : 'earned';
    const rows = dRows(myTeams(req.uid).map(t => t.id), ev); if (!rows.length) return;
    const who = mdEsc(owner.name || owner.email, 80), by = mdEsc(req.user.name || req.user.email, 80), n = c.dates.length;
    const span = n > 1 ? `${dDay(c.dates[0])} to ${dDay(c.dates[n - 1])} (${n} days, ${c.hours}h each)` : `${dDay(c.dates[0])} (${c.hours}h)`;
    const what = c.type === 'taken' ? 'time off' : 'earned time', color = c.verb === 'cancelled' || c.verb === 'declined' ? 0xe5534b : c.type === 'taken' ? 0x5865f2 : 0x3ecf8e;
    const title = (!req.own && !req.plain ? 'Correction: ' : '') + (c.type === 'taken' ? 'Time off ' : 'Earned time ') + c.verb;
    for (const row of rows) {
      let d = req.own ? `**${who}** ${c.verb} ${what}: ${span}` : `**${by}** ${c.verb} ${what} for **${who}**: ${span}`;
      if (row.include_reason) { if (c.reason) d += `\nReason: ${mdEsc(c.reason, 300)}`; if (!req.own && c.note) d += `\nNote: ${mdEsc(c.note, 300)}`; }
      dSend(row, dEmbed(title, d, color)).catch(() => {});
    }
  } catch (e) { console.warn('Discord notification skipped:', e && e.message); }
}
async function discordHoliday(teamIds, who, hol, when, cc, note) {
  const rows = dRows(teamIds, 'holiday'); if (!rows.length) return { ok: false, error: 'None of those teams posts holiday notices to Discord.' };
  const d = `**${mdEsc(who, 80)}** will be out of office on **${mdEsc(when)}** for **${mdEsc(hol.name)}** (${mdEsc(COUNTRY_NAME[cc] || cc)}).` + (note.trim() ? `\n${mdEsc(note.trim(), 500)}` : '');
  const rs = await Promise.all(rows.map(r => dSend(r, dEmbed('Out of office', d, 0xf0a04b)))), ok = rs.filter(r => r.ok).length;
  return ok ? { ok: true, teams: ok, ...(ok < rs.length ? { warn: `${rs.length - ok} channel${rs.length - ok === 1 ? '' : 's'} could not be reached.` } : {}) } : { ok: false, error: rs[0].error };
}
const dEvents = d => ({ timeoff: !!d.ev_timeoff, earned: !!d.ev_earned, holiday: !!d.ev_holiday, correction: !!d.ev_correction });
app.get('/api/discord', ...adm, (req, res) => res.json(db.prepare('select id,name from teams order by name').all().map(t => {
  const d = db.prepare('select * from team_discord where team_id=?').get(t.id), m = d && (openUrl(d.url_enc) || '').match(DISCORD_RE); // the address itself is never sent to the browser
  return { team_id: t.id, name: t.name, configured: !!d, webhook: d ? (m ? `…/webhooks/${m[1]}/••••••••` : 'unreadable, enter it again') : null,
    events: d ? dEvents(d) : { timeoff: true, earned: false, holiday: true, correction: true }, include_reason: !!(d && d.include_reason), last_at: d ? d.last_at : null, last_status: d ? d.last_status : null };
})));
app.put('/api/discord/:id', ...adm, (req, res) => {
  const t = db.prepare('select id,name from teams where id=?').get(+req.params.id); if (!t) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {}, cur = db.prepare('select * from team_discord where team_id=?').get(t.id), ev = b.events;
  if (!ev || typeof ev !== 'object' || D_EVENTS.some(k => typeof ev[k] !== 'boolean') || typeof b.include_reason !== 'boolean') return res.status(400).json({ error: 'Invalid settings' });
  let enc;
  if (typeof b.url === 'string' && b.url.trim()) {
    if (!DISCORD_RE.test(b.url.trim())) return res.status(400).json({ error: 'That is not a Discord webhook address. It looks like https://discord.com/api/webhooks/123…/abc…' });
    enc = sealUrl(b.url.trim());
  } else if (b.url !== undefined && b.url !== null && b.url !== '') return res.status(400).json({ error: 'Invalid webhook address' });
  else if (!cur) return res.status(400).json({ error: 'Paste the webhook address from Discord' });
  else enc = cur.url_enc;
  db.prepare(`insert into team_discord(team_id,url_enc,ev_timeoff,ev_earned,ev_holiday,ev_correction,include_reason) values(?,?,?,?,?,?,?)
    on conflict(team_id) do update set url_enc=excluded.url_enc, ev_timeoff=excluded.ev_timeoff, ev_earned=excluded.ev_earned, ev_holiday=excluded.ev_holiday,
    ev_correction=excluded.ev_correction, include_reason=excluded.include_reason`).run(t.id, enc, +ev.timeoff, +ev.earned, +ev.holiday, +ev.correction, +b.include_reason);
  alog(req.user.id, 'discord.set', { team: t.name, events: D_EVENTS.filter(k => ev[k]), reasons_included: b.include_reason, webhook_changed: !cur || enc !== cur.url_enc }); res.json({ ok: true });
});
app.delete('/api/discord/:id', ...adm, (req, res) => {
  const t = db.prepare('select id,name from teams where id=?').get(+req.params.id); if (!t) return res.status(404).json({ error: 'Not found' });
  db.prepare('delete from team_discord where team_id=?').run(t.id); alog(req.user.id, 'discord.remove', { team: t.name }); res.json({ ok: true });
});
app.post('/api/discord/:id/test', ...adm, ah(async (req, res) => {
  const t = db.prepare('select id,name from teams where id=?').get(+req.params.id), d = t && db.prepare('select * from team_discord where team_id=?').get(t.id);
  if (!d) return res.status(404).json({ error: 'Save a webhook for this team first' });
  const k = 'dctest:' + req.user.id; if (bucket(k).n >= 10) return res.status(429).json({ error: 'Too many tests. Try again later.' }); bucket(k).n++;
  const r = await dSend(d, dEmbed('Test message', `Notifications for **${mdEsc(t.name)}** are working. This message was sent by ${mdEsc(req.user.name || req.user.email, 80)}.`, 0x5865f2));
  alog(req.user.id, 'discord.test', { team: t.name, result: r.ok ? 'sent' : 'failed' });
  r.ok ? res.json({ ok: true }) : res.status(502).json({ error: r.error });
}));

app.post('/api/teams', ...adm, (req, res) => {
  const n = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 80) : ''; if (!n) return res.status(400).json({ error: 'Team name required' });
  let id; try { id = db.prepare('insert into teams(name) values(?)').run(n).lastInsertRowid; }
  catch { return res.status(400).json({ error: 'A team with that name already exists' }); }
  alog(req.user.id, 'team.create', { name: n }); res.json({ id });
});
app.delete('/api/teams/:id', ...adm, (req, res) => {
  const t = db.prepare('select name from teams where id=?').get(req.params.id); if (!t) return res.status(404).json({ error: 'Not found' });
  db.prepare('delete from team_discord where team_id=?').run(req.params.id); db.prepare('delete from blackouts where team_id=?').run(req.params.id); db.prepare('delete from teams where id=?').run(req.params.id); alog(req.user.id, 'team.delete', { name: t.name }); res.json({ ok: true });
});
app.get('/api/admin-log', ...adm, (req, res) => res.json(db.prepare(`select l.id,l.action,l.detail,l.at,u.name actor_name,u.email actor_email
  from admin_log l join users u on u.id=l.actor_id order by l.id desc limit 200`).all()));

// ---- Branding: application name + logo (shown on the login screen, header and browser tab) ----
db.exec('create table if not exists branding(id integer primary key check(id=1), mime text not null, data blob not null, updated integer not null)');
const DEFAULT_NAME = 'TOIL Tracker', MAX_LOGO = 512 * 1024;
// Only raster formats, identified by their file signature (never the client's claimed type). SVG is refused on purpose:
// it can carry script, and this image is served to unauthenticated visitors.
const sniff = b => b.length < 16 ? null
  : b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.subarray(12, 16).toString('latin1') === 'IHDR' ? 'image/png'
  : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg'
  : b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : null;
app.get('/api/branding', (req, res) => { // public: the login page needs it before anyone is signed in
  const l = db.prepare('select updated from branding where id=1').get();
  res.json({ name: getSetting('app_name', DEFAULT_NAME), logo: l ? '/branding/logo?v=' + l.updated : null });
});
app.get('/branding/logo', (req, res) => {
  const l = db.prepare('select mime,data from branding where id=1').get(); if (!l) return res.status(404).end();
  res.set({ 'Content-Type': l.mime, 'Content-Disposition': 'inline', 'Cache-Control': 'public, max-age=31536000, immutable' }).send(l.data); // URL carries ?v=, so a new logo busts the cache
});
app.put('/api/branding/name', ...adm, (req, res) => {
  if (typeof req.body.name !== 'string') return res.status(400).json({ error: 'Name must be text' });
  const t = req.body.name.trim();
  if (t.length > 60 || /[\u0000-\u001f\u007f]/.test(t)) return res.status(400).json({ error: 'Name can be up to 60 characters with no control characters' });
  if (t) db.prepare("insert into settings(key,value) values('app_name',?) on conflict(key) do update set value=excluded.value").run(t);
  else db.prepare("delete from settings where key='app_name'").run(); // empty = back to the default
  alog(req.user.id, 'branding.name', { name: t || '(default)' }); res.json({ name: getSetting('app_name', DEFAULT_NAME) });
});
app.put('/api/branding/logo', ...adm, express.raw({ type: () => true, limit: MAX_LOGO }), (req, res) => {
  const b = req.body; if (!Buffer.isBuffer(b) || !b.length) return res.status(400).json({ error: 'Choose an image file' });
  const mime = sniff(b); if (!mime) return res.status(400).json({ error: 'Logo must be a PNG, JPEG or WebP image (SVG is not allowed)' });
  db.prepare('insert into branding(id,mime,data,updated) values(1,?,?,?) on conflict(id) do update set mime=excluded.mime,data=excluded.data,updated=excluded.updated').run(mime, b, Date.now());
  alog(req.user.id, 'branding.logo_upload', { type: mime, size_kb: Math.round(b.length / 1024) }); res.json({ ok: true });
});
app.delete('/api/branding/logo', ...adm, (req, res) => {
  db.prepare('delete from branding where id=1').run(); alog(req.user.id, 'branding.logo_remove', {}); res.json({ ok: true });
});

// ---- Admin: users (one role + team list per person) ----
const LEVELS = ['member', 'lead', 'director', 'admin'];
const setAccess = db.transaction((uid, level, teamIds) => {
  const ids = [...new Set((teamIds || []).map(Number))].filter(id => db.prepare('select 1 from teams where id=?').get(id));
  db.prepare('delete from team_members where user_id=?').run(uid);
  db.prepare('delete from team_managers where user_id=?').run(uid);
  db.prepare('update users set role=? where id=?').run(level === 'admin' ? 'admin' : 'member', uid);
  if (level === 'admin') return; // admins see every team
  for (const t of ids) level === 'member'
    ? db.prepare('insert into team_members values(?,?)').run(t, uid)
    : db.prepare('insert into team_managers values(?,?,?)').run(t, uid, level);
});

// ---- Admin: users (listing) ----
const teamNames = ids => ids.length ? db.prepare(`select name from teams where id in (${ids.map(() => '?').join()}) order by name`).all(...ids).map(t => t.name) : [];
const cleanIds = v => Array.isArray(v) ? [...new Set(v.map(Number).filter(Number.isInteger))].slice(0, 200) : null;
const userTarget = id => db.prepare('select id,email from users where id=? and active=1').get(+id);
app.get('/api/users', ...adm, (req, res) => {
  const us = db.prepare('select id,email,name,role,country,active,(password_hash is not null) has_password,(entra_oid is not null) has_entra from users where active=1 order by name,email').all();
  const mem = db.prepare('select t.id,t.name from team_members m join teams t on t.id=m.team_id where m.user_id=? order by t.name');
  const man = db.prepare('select t.id,t.name,m.title from team_managers m join teams t on t.id=m.team_id where m.user_id=? order by t.name');
  res.json(us.map(u => { const mg = man.all(u.id);
    const level = u.role === 'admin' ? 'admin' : mg.some(x => x.title === 'director') ? 'director' : mg.length ? 'lead' : 'member';
    return { ...u, level, teams: level === 'member' ? mem.all(u.id) : mg }; }));
});
app.post('/api/users', ...adm, ah(async (req, res) => {
  const { email, name, level = 'member', password } = req.body, ids = cleanIds(req.body.team_ids ?? []);
  if (!LEVELS.includes(level)) return res.status(400).json({ error: 'Invalid role' });
  if (typeof email !== 'string' || email.length > 254 || !/^\S+@\S+$/.test(email)) return res.status(400).json({ error: 'Valid email required' });
  if (!ids) return res.status(400).json({ error: 'team_ids must be a list' });
  if (name !== undefined && (typeof name !== 'string' || name.length > 100)) return res.status(400).json({ error: 'Name must be text of up to 100 characters' });
  if (password && !pwOk(password)) return res.status(400).json({ error: 'Password must be 10 to 72 characters' });
  const cc = parseCountry(req.body.country); if (cc === false) return res.status(400).json({ error: 'Unknown country' });
  const e = email.toLowerCase().trim(), pw = password ? await hashPw(password) : null;
  const ex = db.prepare('select entra_oid from users where email=?').get(e);
  if (pw && AUTH_AZURE && ex && ex.entra_oid && req.body.confirm_mfa_bypass !== true) return res.status(409).json({ mfa_bypass: true, error: MFA_MSG });
  db.prepare('insert into users(email) values(?) on conflict(email) do update set active=1').run(e);
  const uid = db.prepare('select id from users where email=?').get(e).id;
  setAccess(uid, level, ids);
  if ((name || '').trim()) db.prepare('update users set name=? where id=?').run(name.trim(), uid);
  if (pw) db.prepare('update users set password_hash=? where id=?').run(pw, uid);
  if (cc !== undefined) db.prepare('update users set country=? where id=?').run(cc, uid);
  alog(req.user.id, 'user.add', { email: e, role: level, teams: level === 'admin' ? [] : teamNames(ids), local_password: !!pw, ...(cc ? { country: cc } : {}) });
  res.json({ ok: true });
}));
app.put('/api/users/:id/access', ...adm, (req, res) => {
  const { level, name } = req.body, ids = cleanIds(req.body.team_ids ?? []), tu = userTarget(req.params.id);
  if (!tu) return res.status(404).json({ error: 'Not found' });
  if (!LEVELS.includes(level)) return res.status(400).json({ error: 'Invalid role' });
  if (!ids) return res.status(400).json({ error: 'team_ids must be a list' });
  if (name !== undefined && (typeof name !== 'string' || name.length > 100)) return res.status(400).json({ error: 'Name must be text of up to 100 characters' });
  if (tu.id === req.user.id && level !== 'admin') return res.status(400).json({ error: "You can't remove your own admin role" });
  const cc = parseCountry(req.body.country); if (cc === false) return res.status(400).json({ error: 'Unknown country' });
  setAccess(tu.id, level, ids);
  if (typeof name === 'string') db.prepare('update users set name=? where id=?').run(name.trim() || null, tu.id);
  if (cc !== undefined) db.prepare('update users set country=? where id=?').run(cc, tu.id);
  alog(req.user.id, 'user.update', { email: tu.email, role: level, teams: level === 'admin' ? [] : teamNames(ids), ...(typeof name === 'string' ? { name: name.trim() } : {}), ...(cc !== undefined ? { country: cc || '(none)' } : {}) });
  res.json({ ok: true });
});
app.post('/api/users/:id/password', ...adm, ah(async (req, res) => {
  if (!pwOk(req.body.password)) return res.status(400).json({ error: 'Password must be 10 to 72 characters' });
  const tu = userTarget(req.params.id); if (!tu) return res.status(404).json({ error: 'Not found' });
  const lk = db.prepare('select entra_oid from users where id=?').get(tu.id), bypass = !!(AUTH_AZURE && lk && lk.entra_oid);
  if (bypass && req.body.confirm_mfa_bypass !== true) return res.status(409).json({ mfa_bypass: true, error: MFA_MSG });
  db.prepare('update users set password_hash=? where id=?').run(await hashPw(req.body.password), tu.id);
  revokeSessions(tu.id, tu.id === req.user.id ? req.sessionID : ''); revokeTokens(tu.id); graphTokens.delete(tu.id);
  alog(req.user.id, bypass ? 'user.password_set_mfa_bypass' : 'user.password_reset', { email: tu.email }); res.json({ ok: true });
}));
app.post('/api/users/:id/unlink-entra', ...adm, (req, res) => { // lets an admin re-bind a person whose Microsoft account was recreated
  const tu = userTarget(req.params.id); if (!tu) return res.status(404).json({ error: 'Not found' });
  db.prepare('update users set entra_oid=null where id=?').run(tu.id);
  alog(req.user.id, 'user.entra_unlink', { email: tu.email }); res.json({ ok: true });
});
app.delete('/api/users/:id', ...adm, (req, res) => {
  const tu = userTarget(req.params.id); if (!tu) return res.status(404).json({ error: 'Not found' });
  if (tu.id === req.user.id) return res.status(400).json({ error: "You can't remove yourself" });
  db.prepare('update users set active=0 where id=?').run(tu.id); revokeSessions(tu.id); revokeTokens(tu.id); graphTokens.delete(tu.id); alog(req.user.id, 'user.remove', { email: tu.email }); // soft delete keeps history
  res.json({ ok: true });
});

app.use((err, req, res, next) => { // turn thrown errors into JSON instead of an HTML error page
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
});
if (require.main === module) app.listen(process.env.PORT || 3000, () => console.log('TOIL Tracker running'));
module.exports = { app, setGraphToken, db };
