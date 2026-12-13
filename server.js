require('dotenv').config();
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
db.exec('create table if not exists holiday_notices(id integer primary key, user_id integer not null, date text not null, holiday text not null, country text not null, kind text not null, recipients integer not null default 0, at text default current_timestamp)');
db.exec('create table if not exists admin_log(id integer primary key, actor_id integer not null, action text not null, detail text, at text default current_timestamp)');
// Administrative actions are recorded here (who changed users, teams, passwords, settings). Never contains secrets.
const alog = (actor, action, detail) => db.prepare('insert into admin_log(actor_id,action,detail) values(?,?,?)').run(actor, action, JSON.stringify(detail || {}));
const badHours = db.prepare("select count(*) c from entries where typeof(hours) not in ('real','integer')").get().c;
if (badHours) console.warn(`WARNING: ${badHours} entries have non-numeric hours (counted as 0). Review them in the database.`);
const AUTH_AZURE = process.env.AUTH_AZURE !== 'false' && !!process.env.CLIENT_ID;
const AUTH_LOCAL = process.env.AUTH_LOCAL === 'true';
// Bootstrap admins from env
for (const e of (process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean))
  db.prepare("insert into users(email,role) values(?,'admin') on conflict(email) do update set role='admin',active=1").run(e);
if (AUTH_LOCAL && process.env.ADMIN_PASSWORD) // sets a first password only for admins who have none; remove the var afterwards
  db.prepare("update users set password_hash=? where role='admin' and password_hash is null").run(bcrypt.hashSync(process.env.ADMIN_PASSWORD, 12));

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
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'";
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
app.use(express.json());
app.use(session({
  store: new SqliteStore(db), secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: HTTPS, maxAge: 8 * 3600e3 }
}));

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
app.get('/logout', (req, res) => { graphTokens.delete(req.session && req.session.uid); req.session.destroy(() => res.redirect('/')); });

// ---- Local login (email + password) ----
app.get('/api/auth-options', (req, res) => res.json({ azure: AUTH_AZURE, local: AUTH_LOCAL }));
// Lockout (15 min window): 5 failures per IP+email, 20 per email (stops spread-out guessing), 30 per IP.
const WINDOW = 15 * 60e3, fails = new Map(), DUMMY = bcrypt.hashSync('x', 12);
const bucket = k => { const now = Date.now(); let f = fails.get(k);
  if (!f || f.t + WINDOW < now) { if (fails.size > 100000) fails.clear(); f = { n: 0, t: now }; fails.set(k, f); } return f; };
setInterval(() => { const now = Date.now(); for (const [k, f] of fails) if (f.t + WINDOW < now) fails.delete(k); }, 60e3).unref();
const pwOk = p => typeof p === 'string' && p.length >= 10 && p.length <= 200;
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

const me = req => req.session.uid && db.prepare('select * from users where id=? and active=1').get(req.session.uid);
const auth = (req, res, next) => (req.user = me(req)) ? next() : res.status(401).json({ error: 'Not signed in' });
const role = (...r) => (req, res, next) => r.includes(req.user.role) ? next() : res.status(403).json({ error: 'Forbidden' });
const BAL = `coalesce(sum(case e.type when 'earned' then e.hours else -e.hours end),0)`;

app.get('/healthz', (req, res) => { db.prepare('select 1').get(); res.send('ok'); });
app.use(express.static('public'));
app.get('/api/me', (req, res) => {
  const u = me(req); if (!u) return res.status(401).json({});
  const { password_hash, ...safe } = u;
  res.json({ ...safe, has_password: !!password_hash, is_manager: isManager(u), balance: db.prepare(`select ${BAL} b from entries e where user_id=?`).get(u.id).b });
});

app.post('/api/me/password', auth, ah(async (req, res) => { // only users who already have a local password
  const { current, password } = req.body;
  if (!pwOk(password)) return res.status(400).json({ error: 'Password must be at least 10 characters' });
  const k = 'pw:' + req.user.id;
  if (bucket(k).n >= 5) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  if (!req.user.password_hash || !(await checkPw(current, req.user.password_hash))) { bucket(k).n++; return res.status(400).json({ error: 'Current password is incorrect' }); }
  fails.delete(k);
  db.prepare('update users set password_hash=? where id=?').run(await hashPw(password), req.user.id);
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
const balOf = uid => db.prepare(`select ${BAL} b from entries e where user_id=?`).get(uid).b;
// Runs fn in a transaction; rolls back if it would lower the balance below zero while negatives are disallowed.
// (Changes that don't lower the balance, like adding earned time, are always allowed, so someone already below zero can recover.)
const guard = (uid, fn) => db.transaction(() => {
  const before = balOf(uid), out = fn(), after = balOf(uid);
  if (!allowNegative() && after < 0 && after < before - 1e-9)
    throw Object.assign(new Error(`This would take the balance to ${Math.round(after * 100) / 100}h. Negative balances are turned off.`), { status: 400 });
  return out;
})();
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
  const id = guard(req.uid, () => {
    const id = db.prepare('insert into entries(user_id,date,hours,type,reason) values(?,?,?,?,?)').run(req.uid, b.date, b.hours, b.type, b.reason).lastInsertRowid;
    log(id, req.uid, req.user.id, 'create', null, pick(b), req.body.note); return id;
  });
  res.json({ id });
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
  guard(req.uid, () => { for (const date of days) {
    const b = { date, hours, type: 'taken', reason };
    const id = db.prepare('insert into entries(user_id,date,hours,type,reason) values(?,?,?,?,?)').run(req.uid, date, hours, 'taken', reason).lastInsertRowid;
    log(id, req.uid, req.user.id, 'create', null, pick(b), req.body.note);
  } });
  res.json({ created: days.length });
});
app.put(P + '/entries/:id', auth, target, (req, res) => {
  if (!valid(req.body)) return res.status(400).json({ error: 'Invalid entry' });
  if (noNote(req, res)) return;
  const old = db.prepare('select * from entries where id=? and user_id=?').get(req.params.id, req.uid);
  if (!old) return res.status(404).json({ error: 'Not found' });
  const b = { ...req.body, reason: (req.body.reason || '').trim() };
  guard(req.uid, () => {
    db.prepare('update entries set date=?,hours=?,type=?,reason=?,updated_at=current_timestamp where id=?').run(b.date, b.hours, b.type, b.reason, old.id);
    log(old.id, req.uid, req.user.id, 'update', pick(old), pick(b), req.body.note);
  });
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
  res.json({ ok: true });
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
    coalesce(sum(case e.type when 'earned' then e.hours end),0) earned, coalesce(sum(case e.type when 'taken' then e.hours end),0) taken
    from team_members tm join users u on u.id=tm.user_id left join entries e on e.user_id=u.id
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
  const rows = ids.length ? db.prepare(`select u.id,u.name,u.email,e.date,e.hours,e.type from users u left join entries e on e.user_id=u.id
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
  res.json({ country: cc ? { code: cc, name: COUNTRY_NAME[cc] || cc } : null, year, teams, outlook: { available: AUTH_AZURE, connected: !!getGraphToken(u.id) },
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

app.post('/api/holidays/notify', auth, ah(async (req, res) => {
  const u = req.user, b = req.body || {}, cc = u.country, bad = m => res.status(400).json({ error: m });
  if (!cc) return bad('Your country is not set. Ask an admin to set it on your user record.');
  if (!AUTH_AZURE) return bad('Outlook features need Microsoft sign-in, which is not enabled on this server.');
  if (!isDate(b.date)) return bad('Choose a holiday');
  const hol = holidaysFor(cc, +b.date.slice(0, 4)).find(h => h.date === b.date); // the name and date come from our data, never from the client
  if (!hol) return bad('That date is not a public holiday in your country');
  if (b.date < iso(new Date(Date.now() - 864e5))) return bad('That holiday has already passed');
  const ar = b.auto_reply && b.auto_reply.enabled === true ? b.auto_reply : null, wantMail = b.notify_team === true;
  if (!wantMail && !ar) return bad('Choose at least one action');
  const note = b.note === undefined || b.note === null ? '' : b.note;
  if (typeof note !== 'string' || note.length > 500) return bad('The note must be text of up to 500 characters');
  const token = getGraphToken(u.id);
  if (!token) return res.status(403).json({ error: 'Connect Outlook first.', needs_connect: true });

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
  if (wantMail) results.team_email = await attempt(async () => {
    const when = new Date(b.date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const html = `<p><b>${escHtml(who)}</b> will be out of office on <b>${escHtml(when)}</b> for <b>${escHtml(hol.name)}</b> (${escHtml(COUNTRY_NAME[cc] || cc)}).</p>`
      + (note.trim() ? `<p>${escHtml(note.trim())}</p>` : '') + `<p style="color:#666;font-size:12px">Sent from ${escHtml(getSetting('app_name', DEFAULT_NAME))}.</p>`;
    await graphCall(token, 'POST', '/me/sendMail', { message: { subject: oneLine(`${who} is out of office on ${when}: ${hol.name}`, 200),
      body: { contentType: 'HTML', content: html }, toRecipients: [{ emailAddress: { address: u.email } }], bccRecipients: recipients.map(a => ({ emailAddress: { address: a } })) }, saveToSentItems: true });
    return { recipients: recipients.length };
  });
  if (ar) results.auto_reply = await attempt(async () => {
    await graphCall(token, 'PATCH', '/me/mailboxSettings', { automaticRepliesSetting: { status: 'scheduled', externalAudience: audience, internalReplyMessage: arHtml, externalReplyMessage: arHtml,
      scheduledStartDateTime: { dateTime: b.date + 'T00:00:00', timeZone: tz }, scheduledEndDateTime: { dateTime: nextDay(until) + 'T00:00:00', timeZone: tz } } });
    return { until };
  });
  const rec = db.prepare('insert into holiday_notices(user_id,date,holiday,country,kind,recipients) values(?,?,?,?,?,?)');
  if (results.team_email && results.team_email.ok) rec.run(u.id, b.date, hol.name, cc, 'team_email', recipients.length);
  if (results.auto_reply && results.auto_reply.ok) rec.run(u.id, b.date, hol.name, cc, 'auto_reply', 0);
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
  const rows = ids.length ? db.prepare(`select user_id,date,hours,type,reason from entries where user_id in (${ph}) and date<=? order by date,id`).all(...ids, to) : [];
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
app.get('/api/settings', auth, (req, res) => res.json({ allow_negative: allowNegative() }));
app.put('/api/settings', ...adm, (req, res) => {
  if (typeof req.body.allow_negative !== 'boolean') return res.status(400).json({ error: 'allow_negative must be true or false' });
  db.prepare("insert into settings(key,value) values('allow_negative',?) on conflict(key) do update set value=excluded.value").run(req.body.allow_negative ? 'true' : 'false');
  alog(req.user.id, 'settings.change', { allow_negative: req.body.allow_negative });
  res.json({ allow_negative: allowNegative() });
});
app.post('/api/teams', ...adm, (req, res) => {
  const n = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 80) : ''; if (!n) return res.status(400).json({ error: 'Team name required' });
  let id; try { id = db.prepare('insert into teams(name) values(?)').run(n).lastInsertRowid; }
  catch { return res.status(400).json({ error: 'A team with that name already exists' }); }
  alog(req.user.id, 'team.create', { name: n }); res.json({ id });
});
app.delete('/api/teams/:id', ...adm, (req, res) => {
  const t = db.prepare('select name from teams where id=?').get(req.params.id); if (!t) return res.status(404).json({ error: 'Not found' });
  db.prepare('delete from teams where id=?').run(req.params.id); alog(req.user.id, 'team.delete', { name: t.name }); res.json({ ok: true });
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
  if (password && !pwOk(password)) return res.status(400).json({ error: 'Password must be at least 10 characters' });
  const cc = parseCountry(req.body.country); if (cc === false) return res.status(400).json({ error: 'Unknown country' });
  const e = email.toLowerCase().trim(), pw = password ? await hashPw(password) : null;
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
  if (!pwOk(req.body.password)) return res.status(400).json({ error: 'Password must be at least 10 characters' });
  const tu = userTarget(req.params.id); if (!tu) return res.status(404).json({ error: 'Not found' });
  db.prepare('update users set password_hash=? where id=?').run(await hashPw(req.body.password), tu.id);
  alog(req.user.id, 'user.password_reset', { email: tu.email }); res.json({ ok: true });
}));
app.post('/api/users/:id/unlink-entra', ...adm, (req, res) => { // lets an admin re-bind a person whose Microsoft account was recreated
  const tu = userTarget(req.params.id); if (!tu) return res.status(404).json({ error: 'Not found' });
  db.prepare('update users set entra_oid=null where id=?').run(tu.id);
  alog(req.user.id, 'user.entra_unlink', { email: tu.email }); res.json({ ok: true });
});
app.delete('/api/users/:id', ...adm, (req, res) => {
  const tu = userTarget(req.params.id); if (!tu) return res.status(404).json({ error: 'Not found' });
  if (tu.id === req.user.id) return res.status(400).json({ error: "You can't remove yourself" });
  db.prepare('update users set active=0 where id=?').run(tu.id); alog(req.user.id, 'user.remove', { email: tu.email }); // soft delete keeps history
  res.json({ ok: true });
});

app.use((err, req, res, next) => { // turn thrown errors into JSON instead of an HTML error page
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
});
if (require.main === module) app.listen(process.env.PORT || 3000, () => console.log('TOIL Tracker running'));
module.exports = { app, setGraphToken };
