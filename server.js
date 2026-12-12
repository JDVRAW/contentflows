const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const { ZipArchive } = require('archiver');
const { pipeline } = require('stream');
const { db, DATA_DIR } = require('./src/db');
const { kindOf, makeThumb, makeView, squashPhoto } = require('./src/media');
const storage = require('./src/storage');
const billing = require('./src/billing');
const { PLANS, PAID, INTERVALS, planOf, canBrand, brandOf } = require('./src/plans');
const V = require('./src/views');
const { mcpRouter, newKey, hashKey } = require('./src/mcp');
const mail = require('./src/mail');
const vault = require('./src/vault');
const gdrive = require('./src/gdrive');
const { makeImporter } = require('./src/import-file');
const retention = require('./src/retention');

const PORT = process.env.PORT || 3000;
// Cookie signing key: SESSION_SECRET if set, otherwise one generated on first start and kept with the data.
const SECRET = process.env.SESSION_SECRET || (() => {
  const f = path.join(DATA_DIR, '.secret');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) {}
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
})();
const MAX_UPLOAD = Number(process.env.MAX_UPLOAD_MB || 10240) * 1024 * 1024;
const LIMIT_TEXT = MAX_UPLOAD >= 1024 ** 3 ? `${+(MAX_UPLOAD / 1024 ** 3).toFixed(1)} GB` : `${Math.round(MAX_UPLOAD / 1024 ** 2)} MB`;
const UPLOADS = path.join(DATA_DIR, 'uploads');
const THUMBS = path.join(DATA_DIR, 'thumbs');
const BRAND = path.join(DATA_DIR, 'brand');

const app = express();
// Railway's proxy adds the visitor's real address as the last X-Forwarded-For entry. Trusting only
// that one hop means a visitor can't fake their address (which the password-guessing limits rely on)
// by sending their own X-Forwarded-For. TRUST_PROXY_HOPS changes it for a host with more proxies.
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 1));
// Browser safety rules for every page. Routes that serve files set a stricter policy of their own.
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "frame-ancestors 'none'",
    // Delivery links are secrets: never send them to other sites as the page a visitor came from.
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (process.env.NODE_ENV === 'production') res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
});
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser(SECRET));
app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
const ICONS = path.join(__dirname, 'public', 'icons');
app.get('/healthz', (req, res) => { db.prepare('SELECT 1').get(); res.type('text').send('ok'); });

// Stripe tells us about subscription changes here (signed with STRIPE_WEBHOOK_SECRET).
app.post('/stripe/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  if (!billing.webhookReady) return res.status(503).json({ error: 'Stripe is not set up on this server.' });
  try {
    const type = await billing.handleWebhook(req.body, req.headers['stripe-signature']);
    res.json({ received: true, type });
  } catch (e) {
    const msg = String(e.message).split('\n')[0].trim();
    console.error('stripe webhook', msg);
    res.status(400).json({ error: msg });
  }
});
app.get('/favicon.ico', (req, res) => res.sendFile(path.join(ICONS, 'favicon.ico'), { maxAge: '7d' }));
app.get('/apple-touch-icon.png', (req, res) => res.sendFile(path.join(ICONS, 'apple-touch-icon.png'), { maxAge: '7d' }));
app.get('/manifest.webmanifest', (req, res) => res.type('application/manifest+json').sendFile(path.join(ICONS, 'manifest.webmanifest')));

const token = (n = 24) => crypto.randomBytes(n).toString('base64url');
const cookieOpts = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' };

// ---------- password guessing ----------
// Wrong passwords are counted per address and per target (one delivery, or one account email).
// After too many in 15 minutes, more tries are refused until the 15 minutes are up, so nobody can
// run through guesses at speed. The per-target count also covers guesses spread over many addresses.
const GUESS_WINDOW = 15 * 60 * 1000;
const PER_ADDRESS = 10, PER_TARGET = 30;
const misses = new Map(); // key -> { n, until }
const missKeys = (req, target) => [[`${target}|${req.ip}`, PER_ADDRESS], [target, PER_TARGET]];
// Minutes to wait before another try is allowed, or 0.
function guessWait(req, target) {
  const now = Date.now();
  for (const [k, max] of missKeys(req, target)) {
    const m = misses.get(k);
    if (m && m.until > now && m.n >= max) return Math.ceil((m.until - now) / 60000);
  }
  return 0;
}
function countMiss(req, target) {
  const now = Date.now();
  for (const [k] of missKeys(req, target)) {
    const m = misses.get(k);
    if (m && m.until > now) m.n++;
    // Past this many tracked addresses, keep counting per target only, so the map can't be flooded.
    else if (k === target || misses.size < 50000) misses.set(k, { n: 1, until: now + GUESS_WINDOW });
  }
}
const clearMisses = (req, target) => misses.delete(`${target}|${req.ip}`);
const waitText = (min) => `Too many wrong passwords. Try again in ${min} minute${min === 1 ? '' : 's'}.`;
setInterval(() => { const now = Date.now(); for (const [k, m] of misses) if (m.until <= now) misses.delete(k); }, 60 * 1000).unref();

// ---------- auth ----------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
app.use((req, res, next) => {
  const t = req.signedCookies.cf_session;
  if (t) {
    const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND s.expires_at > ?`).get(t, Date.now());
    // Seen through the current Stripe key: a test-mode subscription doesn't count on live keys.
    if (row) req.user = billing.view(row);
  }
  next();
});
const requireUser = (req, res, next) => {
  if (req.user) return next();
  if (req.xhr) return res.status(401).json({ ok: false, error: 'You were logged out. Log in again and retry.' });
  res.redirect('/login');
};

function startSession(res, userId) {
  const t = token();
  const maxAge = 30 * 24 * 3600 * 1000;
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(t, userId, Date.now() + maxAge);
  res.cookie('cf_session', t, { ...cookieOpts, signed: true, maxAge });
}

app.get('/', (req, res) => (req.user ? res.redirect('/dashboard') : res.send(V.landing())));
// A plan picked on the home page (?plan=pro) is carried through sign up or log in to the plans page.
const pickedPlan = (v) => (PAID.includes(v) ? v : undefined);
const afterAuth = (plan) => (plan ? `/pricing?plan=${plan}` : '/dashboard');
app.get('/signup', (req, res) => res.send(V.authForm({ mode: 'signup', plan: pickedPlan(req.query.plan) })));
app.get('/login', (req, res) => res.send(V.authForm({ mode: 'login', plan: pickedPlan(req.query.plan) })));

// New accounts per address per hour, so nobody can make throwaway accounts in bulk.
const SIGNUPS_PER_HOUR = Number(process.env.SIGNUPS_PER_HOUR || 5);
const signups = new Map(); // ip -> { n, until }
setInterval(() => { const now = Date.now(); for (const [k, m] of signups) if (m.until <= now) signups.delete(k); }, 60 * 1000).unref();

app.post('/signup', async (req, res) => {
  const { name = '', studio = '', email = '', password = '' } = req.body;
  const values = { name, studio, email };
  const plan = pickedPlan(req.body.plan);
  const fail = (status, error) => res.status(status).send(V.authForm({ mode: 'signup', error, values, plan }));
  if (!name.trim() || !EMAIL_RE.test(email.trim()) || password.length < 8)
    return fail(400, 'Name, a valid email and an 8+ character password are required.');
  const seen = signups.get(req.ip);
  if (seen && seen.until > Date.now() && seen.n >= SIGNUPS_PER_HOUR) return fail(429, 'Too many new accounts from here. Try again in an hour.');
  let user;
  try {
    user = { email: email.trim().toLowerCase(), name: name.trim() };
    const r = db.prepare('INSERT INTO users (email, name, studio, password_hash) VALUES (?, ?, ?, ?)')
      .run(user.email, user.name, studio.trim() || null, bcrypt.hashSync(password, 10));
    user.id = r.lastInsertRowid;
  } catch (e) {
    return fail(400, 'An account with that email already exists.');
  }
  if (seen && seen.until > Date.now()) seen.n++;
  else if (signups.size < 50000) signups.set(req.ip, { n: 1, until: Date.now() + 3600e3 });
  startSession(res, user.id);
  await sendVerification(req, user);
  res.redirect(afterAuth(plan));
});

app.post('/login', (req, res) => {
  const { email = '', password = '' } = req.body;
  const plan = pickedPlan(req.body.plan);
  const target = `login:${email.trim().toLowerCase()}`;
  const wait = guessWait(req, target);
  if (wait) return res.status(429).send(V.authForm({ mode: 'login', error: waitText(wait), values: { email }, plan }));
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase());
  if (!u || !bcrypt.compareSync(password, u.password_hash)) {
    countMiss(req, target);
    return res.status(401).send(V.authForm({ mode: 'login', error: 'Wrong email or password.', values: { email }, plan }));
  }
  clearMisses(req, target);
  startSession(res, u.id);
  res.redirect(afterAuth(plan));
});

app.post('/logout', (req, res) => {
  const t = req.signedCookies.cf_session;
  if (t) db.prepare('DELETE FROM sessions WHERE token = ?').run(t);
  res.clearCookie('cf_session');
  res.redirect('/');
});

// ---------- storage plans ----------
// Portfolio files whose delivery copy is gone still take space, so they count too.
const usedBytes = (userId) => db.prepare(`SELECT
  (SELECT COALESCE(SUM(a.size), 0) FROM assets a JOIN projects p ON p.id = a.project_id WHERE p.user_id = ?) +
  (SELECT COALESCE(SUM(i.size), 0) FROM portfolio_items i JOIN portfolio_works w ON w.id = i.work_id
    WHERE w.user_id = ? AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.stored_name = i.stored_name)) AS n`).get(userId, userId).n;
// Space held by uploads that are still in progress, so parallel uploads can't overshoot the plan.
const reserved = new Map();
const reservedBytes = (userId) => {
  let n = 0;
  for (const [id, r] of reserved) {
    if (Date.now() - r.at > 24 * 3600e3) reserved.delete(id);
    else if (r.userId === userId) n += r.size;
  }
  return n;
};
const usage = (user) => ({ used: usedBytes(user.id), plan: planOf(user) });
// Why a file of this size can't be added right now, or null if it fits.
function spaceProblem(user, size) {
  const plan = planOf(user);
  if (plan.limit === Infinity) return null;
  const used = usedBytes(user.id) + reservedBytes(user.id);
  if (used + size <= plan.limit) return null;
  return `This file needs ${V.fmtSize(size)}, but your ${plan.name} plan has ${V.fmtSize(Math.max(0, plan.limit - used))} left. Upgrade for more space, or delete files you no longer need.`;
}
// Bytes the creator can still add, counting uploads in progress.
const spaceLeft = (user) => {
  const plan = planOf(user);
  return plan.limit === Infinity ? Infinity : Math.max(0, plan.limit - usedBytes(user.id) - reservedBytes(user.id));
};
const originOf = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;

// ---------- confirming a creator's email ----------
// A creator confirms they own their login email by opening a link sent to it. Until then they can't
// email delivery links from the site, so a throwaway account can't use it to send mail to strangers.
const VERIFY_TTL = 2 * 24 * 3600e3;
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
// Emails the whole site may send in a day (delivery emails and confirmation links), whoever sends them.
const MAIL_SITE_DAILY = Number(process.env.MAIL_SITE_DAILY_LIMIT || 500);
const siteMailToday = () =>
  db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'email' AND created_at > datetime('now', '-1 day')").get().n
  + db.prepare('SELECT COUNT(*) AS n FROM email_checks WHERE created_at > ?').get(Date.now() - 864e5).n;
// Send a confirmation link to the user's current email. Resolves to null once sent, or a reason it wasn't.
async function sendVerification(req, user) {
  if (!mail.enabled) return 'off';
  const recent = db.prepare('SELECT COUNT(*) AS n, MAX(created_at) AS last FROM email_checks WHERE user_id = ? AND created_at > ?')
    .get(user.id, Date.now() - 864e5);
  if (recent.n >= 5) return 'limit';
  if (recent.last && Date.now() - recent.last < 60e3) return 'wait';
  if (siteMailToday() >= MAIL_SITE_DAILY) return 'busy';
  const t = token(24);
  db.prepare('INSERT INTO email_checks (user_id, email, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(user.id, user.email, hashToken(t), Date.now() + VERIFY_TTL, Date.now());
  const origin = originOf(req);
  try {
    await mail.send({ to: user.email, ...mail.verifyEmail({ name: user.name, link: `${origin}/verify/${t}`, origin }), fromName: 'ContentFlows' });
    return null;
  } catch (e) {
    console.error('verify email', String(e.message).split('\n')[0]);
    return 'failed';
  }
}
setInterval(() => db.prepare('DELETE FROM email_checks WHERE created_at < ?').run(Date.now() - 7 * 864e5), 3600e3).unref();

// The link from the email. It works without being logged in (it may be opened on a phone), and only
// for the email it was sent to: after an email change, older links stop working.
app.get('/verify/:token', (req, res) => {
  const row = db.prepare('SELECT c.user_id, c.email, c.expires_at, u.email AS current FROM email_checks c JOIN users u ON u.id = c.user_id WHERE c.token_hash = ?')
    .get(hashToken(String(req.params.token)));
  if (!row || row.expires_at < Date.now() || row.email !== row.current)
    return res.status(400).send(V.messagePage('This link has expired', 'Log in and send a new confirmation link from your profile.'));
  db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(row.user_id);
  if (req.user && req.user.id === row.user_id) return res.redirect('/profile?notice=verified#details');
  res.send(V.messagePage('Email confirmed', 'Thanks. You can now email delivery links to your clients from ContentFlows.'));
});

app.get('/pricing', (req, res) => {
  res.send(V.pricingPage({ user: req.user, usage: req.user && usage(req.user), plans: PLANS, billingOn: billing.enabled,
    subscribed: !!req.user && billing.hasLiveSubscription(req.user), notice: req.query }));
});

const billingError = (res, e) => {
  console.error('billing', e.type || '', e.message);
  res.status(502).send(V.messagePage('Payment problem', `Stripe couldn't complete that: ${e.message}`));
};
const needBilling = (req, res, next) => (billing.enabled ? next()
  : res.status(503).send(V.messagePage('Payments aren\'t set up yet', 'Upgrades open as soon as payments are connected. Try again soon.')));

app.post('/billing/checkout', requireUser, needBilling, async (req, res) => {
  const { plan, interval } = req.body;
  if (!PAID.includes(plan) || !INTERVALS.includes(interval)) return res.redirect('/pricing');
  if (req.user.plan === plan && req.user.plan_interval === interval && billing.hasLiveSubscription(req.user) && !req.user.plan_cancel_at_end)
    return res.redirect('/pricing');
  if (usedBytes(req.user.id) > PLANS[plan].limit) return res.redirect(`/pricing?toosmall=${plan}`);
  try { res.redirect(303, await billing.choosePlan(req.user, plan, interval, originOf(req))); } catch (e) { billingError(res, e); }
});
app.get('/billing/done', requireUser, needBilling, async (req, res) => {
  try { await billing.finishCheckout(req.user, String(req.query.session_id || '')); } catch (e) { console.error('billing done', e.message); }
  res.redirect('/pricing?welcome=1');
});
app.post('/billing/cancel', requireUser, needBilling, async (req, res) => {
  try { await billing.setCancelAtEnd(req.user, true); res.redirect('/pricing?canceled=1'); } catch (e) { billingError(res, e); }
});
app.post('/billing/resume', requireUser, needBilling, async (req, res) => {
  try { await billing.setCancelAtEnd(req.user, false); res.redirect('/pricing?resumed=1'); } catch (e) { billingError(res, e); }
});
app.post('/billing/portal', requireUser, needBilling, async (req, res) => {
  try { res.redirect(303, await billing.portalUrl(req.user, originOf(req))); } catch (e) { billingError(res, e); }
});

// ---------- creator: projects ----------
app.get('/dashboard', requireUser, (req, res) => {
  const projects = db.prepare(`
    SELECT p.*,
      (SELECT COUNT(*) FROM assets a WHERE a.project_id = p.id) AS asset_count,
      (SELECT SUM(size) FROM assets a WHERE a.project_id = p.id) AS total_size,
      (SELECT COUNT(*) FROM events e WHERE e.project_id = p.id AND e.type IN ('download', 'zip')) AS download_count,
      (SELECT COUNT(*) FROM events e WHERE e.project_id = p.id AND e.type = 'view') AS view_count,
      COALESCE(
        (SELECT a.id FROM assets a WHERE a.id = p.cover_asset_id AND a.thumb_name IS NOT NULL),
        (SELECT a.id FROM assets a WHERE a.project_id = p.id AND a.thumb_name IS NOT NULL ORDER BY a.position, a.id LIMIT 1)
      ) AS cover_id
    FROM projects p WHERE p.user_id = ? ORDER BY p.created_at DESC, p.id DESC`).all(req.user.id)
    .map((p) => ({ ...p, cover_thumb: !!p.cover_id }));
  res.send(V.dashboard({ user: req.user, projects, usage: usage(req.user),
    vaultPromo: !vault.connected(req.user) && !req.user.vault_promo_hidden }));
});

// Closes the "New: Add from Vault" card on the dashboard for good.
app.post('/vault-promo/hide', requireUser, (req, res) => {
  db.prepare('UPDATE users SET vault_promo_hidden = 1 WHERE id = ?').run(req.user.id);
  if (req.get('accept') === 'application/json') return res.json({ ok: true });
  res.redirect('/dashboard');
});

const TYPES = Object.keys(V.TYPES);
app.post('/projects', requireUser, (req, res) => {
  const { title = '', type, client_name, client_email, auto_delete, auto_delete_days } = req.body;
  if (!title.trim()) return res.redirect('/dashboard');
  const r = db.prepare(`INSERT INTO projects (user_id, title, type, client_name, client_email, share_token, auto_delete, auto_delete_days)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(req.user.id, title.trim(), TYPES.includes(type) ? type : 'project',
    client_name?.trim() || null, client_email?.trim() || null, token(16), auto_delete ? 1 : 0, retention.cleanDays(auto_delete_days));
  res.redirect(`/projects/${r.lastInsertRowid}`);
});

function ownProject(req, res, next) {
  const p = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!p && req.xhr) return res.status(404).json({ ok: false, error: 'This delivery no longer exists.' });
  if (!p) return res.status(404).send(V.messagePage('Not found', 'That delivery does not exist.'));
  req.project = p;
  next();
}

app.get('/projects/:id', requireUser, ownProject, (req, res) => {
  const p = req.project;
  const assets = db.prepare(`SELECT a.*, (SELECT COUNT(*) FROM events e WHERE e.asset_id = a.id AND e.type = 'download') AS downloads
    FROM assets a WHERE a.project_id = ? ORDER BY a.position, a.id`).all(p.id);
  const stats = db.prepare(`SELECT
      SUM(type = 'view') AS views, SUM(type IN ('download', 'zip')) AS downloads, MAX(CASE WHEN type != 'email' THEN created_at END) AS last
    FROM events WHERE project_id = ?`).get(p.id);
  const rows = db.prepare('SELECT path, collapsed, share_token, position, sort FROM folders WHERE project_id = ? ORDER BY id').all(p.id);
  const folders = rows.map((r) => r.path).filter(Boolean);
  const collapsed = rows.filter((r) => r.collapsed).map((r) => r.path);
  const folderOrder = rows.filter((r) => r.path && r.position !== null).sort((a, b) => a.position - b.position).map((r) => r.path);
  const folderLinks = Object.fromEntries(rows.filter((r) => r.share_token && r.path).map((r) => [r.path, r.share_token]));
  const sorts = Object.fromEntries(rows.filter((r) => r.sort).map((r) => [r.path, r.sort]));
  res.send(V.projectPage({ user: req.user, project: p, assets, folders, collapsed, folderLinks, folderOrder, sorts, saved: req.query.saved, notice: req.query.notice,
    mail: { enabled: mail.enabled, partlySet: mail.partlySet, verified: !!req.user.email_verified, email: req.user.email, sent: !!req.query.emailed, error: req.query.mail_error, maxTo: MAIL_MAX_TO },
    stats: { views: stats.views || 0, downloads: stats.downloads || 0, last: stats.last },
    origin: originOf(req), direct: storage.enabled, storageMissing: storage.partlySet, usage: usage(req.user),
    vault: !!vault.connected(req.user),
    portfolio: { work: db.prepare(`SELECT w.id, w.visible, (SELECT COUNT(*) FROM portfolio_items i WHERE i.work_id = w.id) AS item_count
      FROM portfolio_works w WHERE w.project_id = ?`).get(p.id), visual: assets.some((a) => a.kind === 'image' || a.kind === 'video') } }));
});

app.post('/projects/:id/settings', requireUser, ownProject, (req, res) => {
  const b = req.body;
  let pw = req.project.password_hash;
  if (b.remove_password) pw = null;
  else if (b.password) pw = bcrypt.hashSync(b.password, 10);
  // Turning auto-delete off stops a countdown that already started; turning it back on waits for the next
  // download. A new length moves a running countdown, which still counts from the first download.
  const days = retention.cleanDays(b.auto_delete_days);
  const p0 = req.project;
  const deleteAt = !b.auto_delete || !p0.auto_delete || !p0.delete_at ? null : retention.shiftDeleteAt(p0.delete_at, retention.daysOf(p0), days);
  db.prepare(`UPDATE projects SET title = ?, type = ?, client_name = ?, client_email = ?, message = ?,
    password_hash = ?, allow_download = ?, expires_at = ?, auto_delete = ?, auto_delete_days = ?, delete_at = ? WHERE id = ?`).run(
    (b.title || '').trim() || req.project.title, TYPES.includes(b.type) ? b.type : req.project.type,
    b.client_name?.trim() || null, b.client_email?.trim() || null, b.message?.trim() || null,
    pw, b.allow_download ? 1 : 0, /^\d{4}-\d{2}-\d{2}$/.test(b.expires_at || '') ? b.expires_at : null,
    b.auto_delete ? 1 : 0, days, deleteAt, req.project.id);
  res.redirect(`/projects/${req.project.id}?saved=1`);
});

// "Keep this delivery": stops the countdown and turns auto-delete off for this delivery (it can be turned back on in Settings).
app.post('/projects/:id/keep', requireUser, ownProject, (req, res) => {
  db.prepare('UPDATE projects SET auto_delete = 0, delete_at = NULL WHERE id = ?').run(req.project.id);
  res.redirect(`/projects/${req.project.id}?saved=1`);
});

app.post('/projects/:id/rotate', requireUser, ownProject, (req, res) => {
  db.prepare('UPDATE projects SET share_token = ? WHERE id = ?').run(token(16), req.project.id);
  res.redirect(`/projects/${req.project.id}`);
});

// Email the delivery link to the client, branded with the creator's name or logo. Replies go to the creator.
// Each creator can send to MAIL_DAILY addresses a day, so nobody can use the site to send bulk mail.
const MAIL_DAILY = Number(process.env.MAIL_DAILY_LIMIT || 50);
const MAIL_MAX_TO = 5;
app.post('/projects/:id/email', requireUser, ownProject, async (req, res) => {
  const p = req.project;
  const back = (q) => res.redirect(`/projects/${p.id}?${q}#share`);
  if (!mail.enabled) return back('mail_error=off');
  if (!req.user.email_verified) return back('mail_error=unverified');
  const { list, error } = mail.parseRecipients(req.body.to, MAIL_MAX_TO);
  if (error) return back(`mail_error=${error}`);
  if (siteMailToday() + list.length > MAIL_SITE_DAILY) return back('mail_error=busy');
  const sentToday = db.prepare(`SELECT COUNT(*) AS n FROM events e JOIN projects p ON p.id = e.project_id
    WHERE p.user_id = ? AND e.type = 'email' AND e.created_at > datetime('now', '-1 day')`).get(req.user.id).n;
  if (sentToday + list.length > MAIL_DAILY) return back('mail_error=limit');
  const files = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS size FROM assets WHERE project_id = ?').get(p.id);
  const origin = originOf(req);
  const brand = brandOf(req.user);
  const msg = mail.deliveryEmail({ project: p, brand, link: `${origin}/d/${p.share_token}`, origin,
    fileCount: files.n, totalSize: files.size, fmtSize: V.fmtSize, fmtDate: V.fmtDate, typeLabel: V.TYPES[p.type] });
  try {
    // One email per address, so clients don't see each other's addresses.
    for (const to of list) await mail.send({ to, ...msg, fromName: `${brand.name} via ContentFlows`, replyTo: req.user.email });
  } catch (e) {
    console.error('delivery email', String(e.message).split('\n')[0]);
    return back('mail_error=failed');
  }
  const addEvent = db.prepare("INSERT INTO events (project_id, type) VALUES (?, 'email')");
  for (const _ of list) addEvent.run(p.id);
  db.prepare("UPDATE projects SET emailed_to = ?, emailed_at = datetime('now'), client_email = COALESCE(client_email, ?) WHERE id = ?")
    .run(list.join(', '), list[0], p.id);
  back('emailed=1');
});

app.post('/projects/:id/cover/:aid', requireUser, ownProject, (req, res) => {
  db.prepare('UPDATE projects SET cover_asset_id = ? WHERE id = ? AND EXISTS (SELECT 1 FROM assets WHERE id = ? AND project_id = ?)')
    .run(req.params.aid, req.project.id, req.params.aid, req.project.id);
  res.redirect(`/projects/${req.project.id}`);
});

// A file shown in the portfolio keeps its original when the delivery's copy goes: the portfolio has its
// own thumbnail and view, so only the original bytes are shared (see portfolio_items in src/db.js).
const inPortfolio = (storedName) => !!db.prepare('SELECT 1 FROM portfolio_items WHERE stored_name = ?').get(storedName);
function removeOriginal(a) {
  if (a.storage === 's3') { if (storage.enabled) storage.remove(a.stored_name); }
  else fs.rm(path.join(UPLOADS, String(a.project_id), a.stored_name), { force: true }, () => {});
}
function removeAssetFiles(a) {
  if (inPortfolio(a.stored_name)) {
    if (a.thumb_name) fs.rm(path.join(THUMBS, a.thumb_name), { force: true }, () => {});
    if (a.view_name) { if (a.storage === 's3') { if (storage.enabled) storage.remove(a.view_name); } else fs.rm(path.join(THUMBS, a.view_name), { force: true }, () => {}); }
    return;
  }
  if (a.storage === 's3') { if (storage.enabled) storage.remove(a.stored_name); }
  else fs.rm(path.join(UPLOADS, String(a.project_id), a.stored_name), { force: true }, () => {});
  if (a.thumb_name) fs.rm(path.join(THUMBS, a.thumb_name), { force: true }, () => {});
  if (a.view_name) { if (a.storage === 's3') { if (storage.enabled) storage.remove(a.view_name); } else fs.rm(path.join(THUMBS, a.view_name), { force: true }, () => {}); }
}

app.post('/projects/:id/assets/:aid/delete', requireUser, ownProject, (req, res) => {
  const a = db.prepare('SELECT * FROM assets WHERE id = ? AND project_id = ?').get(req.params.aid, req.project.id);
  if (a) { db.prepare('DELETE FROM assets WHERE id = ?').run(a.id); removeAssetFiles(a); }
  res.redirect(`/projects/${req.project.id}`);
});

// ---------- creator: organizing files ----------
// The ids picked on the project page (checkboxes send "ids" once per file), limited to this delivery.
function pickedAssets(req) {
  const raw = [].concat(req.body?.ids ?? []).flatMap((v) => String(v).split(','));
  const ids = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return [];
  return db.prepare(`SELECT * FROM assets WHERE project_id = ? AND id IN (${ids.map(() => '?').join(',')})`).all(req.project.id, ...ids);
}
const back = (req, res, notice) => {
  const url = `/projects/${req.project.id}${notice ? `?notice=${encodeURIComponent(notice)}` : ''}#files`;
  return req.xhr ? res.json({ ok: true, redirect: url }) : res.redirect(url);
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const saveFolder = db.prepare('INSERT OR IGNORE INTO folders (project_id, path) VALUES (?, ?)');

app.post('/projects/:id/folders', requireUser, ownProject, (req, res) => {
  const parent = cleanFolder(req.body?.parent);
  const name = cleanFolder(req.body?.name);
  if (!name) return back(req, res, 'Give the folder a name.');
  const full = cleanFolder(parent ? `${parent}/${name}` : name);
  saveFolder.run(req.project.id, full);
  back(req, res, `Folder “${full.split('/').join(' / ')}” created.`);
});

// Fold a folder shut or open it again; the page remembers it. folder "" is the "No folder" group.
app.post('/projects/:id/folders/collapse', requireUser, ownProject, (req, res) => {
  const raw = String(req.body?.folder ?? '');
  const folder = raw ? cleanFolder(raw) : '';
  if (folder === null) return res.status(400).json({ ok: false });
  db.prepare(`INSERT INTO folders (project_id, path, collapsed) VALUES (?, ?, ?)
    ON CONFLICT (project_id, path) DO UPDATE SET collapsed = excluded.collapsed`)
    .run(req.project.id, folder, req.body?.collapsed === '1' ? 1 : 0);
  res.json({ ok: true });
});

// A folder's own link: the client who gets it sees and downloads only that folder (and the folders
// inside it). It follows the delivery's password, expiry and download settings. on=0 turns it off.
app.post('/projects/:id/folders/link', requireUser, ownProject, (req, res) => {
  const folder = cleanFolder(req.body?.folder);
  if (!folder) return back(req, res);
  const label = `“${folder.split('/').join(' / ')}”`;
  if (req.body?.on === '0') {
    db.prepare('UPDATE folders SET share_token = NULL WHERE project_id = ? AND path = ?').run(req.project.id, folder);
    return back(req, res, `The link for ${label} is off. Anyone who had it can no longer open it.`);
  }
  saveFolder.run(req.project.id, folder);
  db.prepare('UPDATE folders SET share_token = COALESCE(share_token, ?) WHERE project_id = ? AND path = ?').run(token(16), req.project.id, folder);
  back(req, res, `Link for ${label} is ready. Whoever opens it only sees that folder.`);
});

// The creator's folder order for a delivery, as folder paths.
const folderOrderOf = (projectId) => db.prepare("SELECT path FROM folders WHERE project_id = ? AND path != '' AND position IS NOT NULL ORDER BY position")
  .all(projectId).map((r) => r.path);

// Move a folder one place up or down. The whole list as shown is saved, so the order sticks.
app.post('/projects/:id/folders/order', requireUser, ownProject, (req, res) => {
  const folder = cleanFolder(req.body?.folder);
  const assets = db.prepare('SELECT folder, original_name FROM assets WHERE project_id = ? ORDER BY position, id').all(req.project.id);
  const kept = db.prepare("SELECT path FROM folders WHERE project_id = ? AND path != '' ORDER BY id").all(req.project.id).map((r) => r.path);
  const list = V.byFolder(assets, kept, folderOrderOf(req.project.id)).map((g) => g.folder).filter(Boolean);
  const i = list.indexOf(folder), j = i + (req.body?.dir === 'up' ? -1 : 1);
  if (i < 0 || j < 0 || j >= list.length) return back(req, res);
  [list[i], list[j]] = [list[j], list[i]];
  db.transaction(() => list.forEach((f, n) => {
    saveFolder.run(req.project.id, f);
    db.prepare('UPDATE folders SET position = ? WHERE project_id = ? AND path = ?').run(n, req.project.id, f);
  }))();
  back(req, res);
});

// How each folder's files are ordered, as { path: sort } ('' = loose files). Through a folder link the
// paths are read from inside that folder, like the files themselves ("BTS" becomes '', "BTS/Raw" "Raw").
function sortsOf(projectId, scope = null) {
  const out = {};
  for (const r of db.prepare('SELECT path, sort FROM folders WHERE project_id = ? AND sort IS NOT NULL').all(projectId)) {
    if (!scope) out[r.path] = r.sort;
    else if (r.path === scope) out[''] = r.sort;
    else if (r.path.startsWith(scope + '/')) out[r.path.slice(scope.length + 1)] = r.sort;
  }
  // Inside a folder link the folder's own files are the loose ones, so they keep the folder's default (name).
  if (scope && !out['']) out[''] = 'name';
  return out;
}
// The files of one folder ('' = loose files) in the order they show now.
function folderFiles(projectId, folder) {
  const assets = db.prepare('SELECT * FROM assets WHERE project_id = ? AND COALESCE(folder, \'\') = ?').all(projectId, folder);
  return V.byFolder(assets, [], [], sortsOf(projectId)).find((g) => g.folder === folder)?.items || [];
}
// Save a folder's custom order: its files take the places they already hold in the project's list,
// in the new order, and every file is renumbered 1, 2, 3… so no two share a place.
function placeFiles(projectId, folder, ids) {
  const all = db.prepare('SELECT id, folder FROM assets WHERE project_id = ? ORDER BY position, id').all(projectId);
  const mine = new Set(all.filter((a) => (a.folder || '') === folder).map((a) => a.id));
  const wanted = [...new Set(ids)].filter((id) => mine.has(id));
  const rest = [...mine].filter((id) => !wanted.includes(id));
  const queue = [...wanted, ...rest.filter((id) => !wanted.includes(id))];
  const next = all.map((a) => (mine.has(a.id) ? queue.shift() : a.id));
  const set = db.prepare('UPDATE assets SET position = ? WHERE id = ?');
  db.transaction(() => next.forEach((id, i) => set.run(i + 1, id)))();
}
const setSort = db.prepare(`INSERT INTO folders (project_id, path, sort) VALUES (?, ?, ?)
  ON CONFLICT (project_id, path) DO UPDATE SET sort = excluded.sort`);

// Pick how a folder's files are ordered. Switching to custom starts from the order showing now,
// so the creator drags from what they see instead of from upload order.
app.post('/projects/:id/folders/sort', requireUser, ownProject, (req, res) => {
  const raw = String(req.body?.folder ?? '');
  const folder = raw ? cleanFolder(raw) : '';
  const sort = String(req.body?.sort || '');
  if (folder === null || !V.SORTS[sort]) return req.xhr ? res.status(400).json({ ok: false }) : back(req, res);
  if (sort === 'custom') placeFiles(req.project.id, folder, folderFiles(req.project.id, folder).map((a) => a.id));
  setSort.run(req.project.id, folder, sort);
  back(req, res);
});

// Save a folder's custom order after the creator drags files around (ids in their new order).
app.post('/projects/:id/assets/order', requireUser, ownProject, (req, res) => {
  const raw = String(req.body?.folder ?? '');
  const folder = raw ? cleanFolder(raw) : '';
  const ids = [].concat(req.body?.ids ?? []).flatMap((v) => String(v).split(',')).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (folder === null || !ids.length) return req.xhr ? res.status(400).json({ ok: false }) : back(req, res);
  placeFiles(req.project.id, folder, ids);
  setSort.run(req.project.id, folder, 'custom');
  req.xhr ? res.json({ ok: true }) : back(req, res);
});

// Move one file a place earlier or later in a custom-ordered folder (the arrows under each file).
app.post('/projects/:id/assets/:aid/nudge', requireUser, ownProject, (req, res) => {
  const a = db.prepare('SELECT id, folder FROM assets WHERE id = ? AND project_id = ?').get(req.params.aid, req.project.id);
  if (!a) return back(req, res);
  const ids = folderFiles(req.project.id, a.folder || '').map((x) => x.id);
  const i = ids.indexOf(a.id), j = i + (req.body?.dir === 'up' ? -1 : 1);
  if (i < 0 || j < 0 || j >= ids.length) return back(req, res);
  [ids[i], ids[j]] = [ids[j], ids[i]];
  placeFiles(req.project.id, a.folder || '', ids);
  back(req, res);
});

// Rename a folder (only its own name; it stays inside the same parent). Its files, the folders
// inside it, its link, its place in the order and whether it's closed all carry over.
app.post('/projects/:id/folders/rename', requireUser, ownProject, (req, res) => {
  const folder = cleanFolder(req.body?.folder);
  const name = String(req.body?.name || '').replace(/[\\/]+/g, ' ');
  if (!folder || !cleanFolder(name)) return back(req, res, 'Give the folder a name.');
  const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : null;
  const next = cleanFolder((parent ? parent + '/' : '') + cleanFolder(name));
  if (next === folder) return back(req, res);
  const pid = req.project.id;
  const taken = db.prepare('SELECT 1 FROM folders WHERE project_id = ? AND (path = ? OR path LIKE ? ESCAPE ?) UNION SELECT 1 FROM assets WHERE project_id = ? AND (folder = ? OR folder LIKE ? ESCAPE ?)');
  const like = next.replace(/[\\%_]/g, '\\$&') + '/%';
  if (taken.get(pid, next, like, '\\', pid, next, like, '\\'))
    return back(req, res, `There's already a folder called “${next.split('/').join(' / ')}”. Pick another name.`);
  const swap = (f) => (f === folder ? next : next + f.slice(folder.length));
  const inside = (f) => f === folder || (f || '').startsWith(folder + '/');
  db.transaction(() => {
    for (const a of db.prepare('SELECT id, folder FROM assets WHERE project_id = ? AND folder IS NOT NULL').all(pid))
      if (inside(a.folder)) setFolder.run(swap(a.folder), a.id);
    for (const f of db.prepare('SELECT id, path FROM folders WHERE project_id = ?').all(pid))
      if (inside(f.path)) db.prepare('UPDATE folders SET path = ? WHERE id = ?').run(swap(f.path), f.id);
    // A folder that only existed through its files gets a row now, so it keeps its place in the order.
    saveFolder.run(pid, next);
  })();
  back(req, res, `Renamed to “${next.split('/').join(' / ')}”.`);
});

// Removing a folder keeps its files: they move up into the folder it was in (or out of folders).
app.post('/projects/:id/folders/remove', requireUser, ownProject, (req, res) => {
  const folder = cleanFolder(req.body?.folder);
  if (!folder) return back(req, res);
  const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : null;
  const lift = (f) => cleanFolder((parent ? parent + '/' : '') + f.slice(folder.length + 1)) || null;
  db.transaction(() => {
    db.prepare('UPDATE assets SET folder = ? WHERE project_id = ? AND folder = ?').run(parent, req.project.id, folder);
    for (const a of db.prepare("SELECT id, folder FROM assets WHERE project_id = ? AND folder LIKE ? ESCAPE '\\'")
      .all(req.project.id, folder.replace(/[\\%_]/g, '\\$&') + '/%')) setFolder.run(lift(a.folder), a.id);
    for (const f of db.prepare('SELECT id, path FROM folders WHERE project_id = ?').all(req.project.id)) {
      if (f.path === folder) db.prepare('DELETE FROM folders WHERE id = ?').run(f.id);
      else if (f.path.startsWith(folder + '/')) {
        db.prepare('DELETE FROM folders WHERE id = ?').run(f.id);
        saveFolder.run(req.project.id, lift(f.path));
      }
    }
  })();
  back(req, res, `Folder removed. Its files were kept.`);
});

// Move picked files into a folder: an existing one, a new one, or "" for no folder.
app.post('/projects/:id/assets/move', requireUser, ownProject, (req, res) => {
  const picked = pickedAssets(req);
  if (!picked.length) return back(req, res, 'Pick the files to move first.');
  let target = req.body?.folder === '__new' ? cleanFolder(req.body?.new_folder) : cleanFolder(req.body?.folder);
  if (req.body?.folder === '__new' && !target) return back(req, res, 'Give the new folder a name.');
  db.transaction(() => {
    if (target) saveFolder.run(req.project.id, target);
    // Moved files land at the end of the folder they go to (in a custom order, they then sit last).
    const end = db.prepare('UPDATE assets SET position = (SELECT COALESCE(MAX(position), 0) + 1 FROM assets WHERE project_id = ?) WHERE id = ?');
    picked.sort((x, y) => (x.position - y.position) || (x.id - y.id)).forEach((a) => { setFolder.run(target, a.id); end.run(req.project.id, a.id); });
  })();
  back(req, res, `Moved ${plural(picked.length, 'file')} to ${target ? `“${target.split('/').join(' / ')}”` : 'no folder'}.`);
});

app.post('/projects/:id/assets/delete', requireUser, ownProject, (req, res) => {
  const picked = pickedAssets(req);
  if (!picked.length) return back(req, res, 'Pick the files to delete first.');
  db.transaction(() => {
    picked.forEach((a) => db.prepare('DELETE FROM assets WHERE id = ?').run(a.id));
    if (picked.some((a) => a.id === req.project.cover_asset_id))
      db.prepare('UPDATE projects SET cover_asset_id = NULL WHERE id = ?').run(req.project.id);
  })();
  picked.forEach(removeAssetFiles);
  back(req, res, `Deleted ${plural(picked.length, 'file')}.`);
});

function deleteDelivery(id) {
  const files = db.prepare('SELECT * FROM assets WHERE project_id = ?').all(id);
  // The row goes first (files, folders and events cascade), then the stored bytes.
  db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  files.forEach(removeAssetFiles);
  return files;
}

app.post('/projects/:id/delete', requireUser, ownProject, (req, res) => {
  deleteDelivery(req.project.id);
  res.redirect('/dashboard');
});

// Deliveries whose auto-delete date has passed go for good, files included. Runs on start and hourly;
// until then their links already refuse clients (see loadDelivery).
function deleteDueDeliveries() {
  const due = db.prepare('SELECT id, title FROM projects WHERE auto_delete = 1 AND delete_at IS NOT NULL AND delete_at <= ?')
    .all(retention.sqlTime(Date.now()));
  for (const p of due) {
    try {
      const files = deleteDelivery(p.id);
      console.log(`[auto-delete] removed delivery ${p.id} (${files.length} file${files.length === 1 ? '' : 's'}, ${(files.reduce((n, a) => n + a.size, 0) / 1024 ** 3).toFixed(2)} GB)`);
    } catch (e) { console.error('[auto-delete]', p.id, e.message); }
  }
  return due.length;
}

// ---------- creator: uploads ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(UPLOADS, String(req.project.id));
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => cb(null, token(12) + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: MAX_UPLOAD },
});

// Uploads cut off by a restart (a redeploy, a crash) leave files that no asset points to.
// Nothing is uploading while the server starts, so any such file is safe to remove then.
function sweepUnfinishedUploads() {
  const kept = new Set(db.prepare(`SELECT project_id || '/' || stored_name AS k FROM assets WHERE storage IS NULL
    UNION SELECT project_dir || '/' || stored_name FROM portfolio_items WHERE storage IS NULL`).all().map((r) => r.k));
  let count = 0, bytes = 0;
  for (const dir of fs.readdirSync(UPLOADS)) {
    let names;
    try { names = fs.readdirSync(path.join(UPLOADS, dir)); } catch (e) { continue; }
    for (const n of names) {
      if (kept.has(`${dir}/${n}`)) continue;
      const f = path.join(UPLOADS, dir, n);
      try {
        const st = fs.statSync(f);
        if (!st.isFile()) continue;
        fs.rmSync(f);
        count++; bytes += st.size;
      } catch (e) { console.error('cleanup', f, e.message); }
    }
  }
  if (count) console.log(`Removed ${count} unfinished upload${count === 1 ? '' : 's'} (${(bytes / 1024 ** 3).toFixed(2)} GB)`);
}

const insertAsset = db.prepare(`INSERT INTO assets (project_id, original_name, stored_name, mime, size, kind, storage, position)
  VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM assets WHERE project_id = ?))`);

// Folders come from the uploader's own computer: keep plain names only, a few levels deep.
const cleanFolder = (v) => String(v || '').split(/[\\/]+/)
  .map((s) => s.replace(/[\x00-\x1f]/g, '').trim().slice(0, 100))
  .filter((s) => s && s !== '.' && s !== '..').slice(0, 8).join('/') || null;
const setFolder = db.prepare('UPDATE assets SET folder = ? WHERE id = ?');

// Refuse before reading the body when the upload can't fit in the creator's plan.
// The body is cut off at Content-Length, so a request that states its size can't bring more bytes than
// that. One that doesn't state it (chunked) could bring any amount, so it is refused.
const checkSpace = (req, res, next) => {
  const size = Number(req.headers['content-length']);
  if (!Number.isFinite(size) || size <= 0) {
    req.resume();
    return req.on('end', () => res.status(411).json({ ok: false, error: 'The upload did not say how big it is. Refresh the page and try again.' }));
  }
  const problem = spaceProblem(req.user, size);
  if (problem) {
    // Read and discard the body so the browser gets this answer instead of a dropped connection.
    req.resume();
    return req.on('end', () => res.status(413).json({ ok: false, error: problem, upgrade: '/pricing' }));
  }
  // Hold the space while the file streams in, then count the saved file instead.
  const id = `form:${token(9)}`;
  reserved.set(id, { userId: req.user.id, size, at: Date.now() });
  res.on('close', () => reserved.delete(id));
  next();
};

app.post('/projects/:id/upload', requireUser, ownProject, checkSpace, upload.array('files'), async (req, res) => {
  const out = [];
  for (const f of req.files || []) {
    // Browsers send filenames as latin1 through multipart; recover UTF-8 names.
    const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
    const kind = kindOf(f.mimetype, name);
    const r = insertAsset.run(req.project.id, name, f.filename, f.mimetype, f.size, kind, null, req.project.id);
    const folder = cleanFolder(req.body && req.body.folder);
    if (folder) setFolder.run(folder, r.lastInsertRowid);
    const thumb = await makeThumb(f.path, kind, r.lastInsertRowid);
    if (thumb) db.prepare('UPDATE assets SET thumb_name = ? WHERE id = ?').run(thumb, r.lastInsertRowid);
    queueView(r.lastInsertRowid);
    out.push({ id: r.lastInsertRowid, name, kind, size: f.size });
  }
  res.json({ ok: true, files: out });
});

// ---------- upload links (for AI assistants on the creator's computer) ----------
// The assistant's create_upload_links tool makes one link per delivery folder (src/mcp.js). An
// assistant that can run commands on the creator's computer (Claude Desktop with folder access,
// Claude Code…) sends every file of a folder on that computer to it, each with
// `curl -T <file> "<link>?name=<file name>"` (and &dir=<subfolder> to keep subfolders), so photos and
// videos go from the computer straight into the delivery without being shared anywhere first.
// A link takes any number of files for 24 hours. Links live in the database (upload_links), so they
// survive a restart; so does a file partway into the bucket (its multipart upload id and the parts
// that arrived), and the next part picks up where it left off. Without a bucket, a half-sent file
// on disk is removed on restart (sweepUnfinishedUploads) and starts again from part 1.
const UPLOAD_LINK_HOURS = 24;
const uploadLinks = new Map(); // token -> { userId, projectId, folder, until, files: Map(file key -> { partial, busy }) }
function makeUploadLink(user, p, { folder }) {
  const t = token(24);
  const link = { userId: user.id, projectId: p.id, folder: folder || null, until: Date.now() + UPLOAD_LINK_HOURS * 3600e3, files: new Map() };
  uploadLinks.set(t, link);
  saveLink(t, link);
  return { token: t, expires_at: new Date(Date.now() + UPLOAD_LINK_HOURS * 3600e3).toISOString() };
}
// Types for files sent without one (curl -T sends none), so videos and photos still play in the browser.
const TYPE_BY_EXT = { '.mp4': 'video/mp4', '.m4v': 'video/x-m4v', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.heic': 'image/heic',
  '.tif': 'image/tiff', '.tiff': 'image/tiff', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.flac': 'audio/flac', '.pdf': 'application/pdf', '.zip': 'application/zip' };

// Big files go in parts: Cloudflare in front of the site refuses any request body over 100 MB, so
// the assistant splits the file (split -b 90m) and PUTs each piece with ?part=N&parts=M, in order.
// Pieces are appended to one file on disk; after the last one it is stored like any other upload.
// A failed piece can be sent again; a piece that already arrived is answered as done.
const PART_MAX = 99 * 1000 * 1000;
const PART_HINT = 'Files over 90 MB must go in parts: split -b 90m <file> and PUT each piece in order to <link>?part=N&parts=TOTAL.';
// A file partway in (slot.partial) is thrown away: its pieces on disk, or its upload in the bucket.
function dropParts(slot) {
  const st = slot && slot.partial;
  if (!st) return;
  if (st.uploadId) storage.abortUpload(st.key, st.uploadId); else fs.rm(st.tmp, { force: true }, () => {});
  slot.partial = null;
}
const dropLink = (link) => { for (const slot of link.files.values()) dropParts(slot); link.files.clear(); };
const saveLinkRow = db.prepare('INSERT OR REPLACE INTO upload_links (token, user_id, project_id, folder, until, files) VALUES (?, ?, ?, ?, ?, ?)');
function saveLink(t, l) {
  const files = [...l.files].filter(([, slot]) => slot.partial && slot.partial.uploadId).map(([k, slot]) => [k, slot.partial]);
  saveLinkRow.run(t, l.userId, l.projectId, l.folder, l.until, JSON.stringify(files));
}
const forgetLink = (t) => db.prepare('DELETE FROM upload_links WHERE token = ?').run(t);
function endLink(t, l) { dropLink(l); uploadLinks.delete(t); forgetLink(t); }
// Links from before the last restart. Expired ones give back their half-sent bucket uploads.
for (const r of db.prepare('SELECT * FROM upload_links').all()) {
  let files = [];
  try { files = JSON.parse(r.files || '[]'); } catch (e) { /* keep the link, lose the half-sent files */ }
  const l = { userId: r.user_id, projectId: r.project_id, folder: r.folder, until: r.until,
    files: new Map(files.filter(([, st]) => st && st.uploadId && storage.enabled).map(([k, partial]) => [k, { partial, busy: false }])) };
  if (l.until < Date.now()) endLink(r.token, l); else uploadLinks.set(r.token, l);
}
// The minimum size of every part but the last in a bucket multipart upload.
const BUCKET_PART_MIN = 5 * 1024 * 1024;
setInterval(() => { const now = Date.now(); for (const [t, l] of uploadLinks) if (l.until < now) endLink(t, l); }, 3600e3).unref();

async function receiveUpload(req, res) {
  const t = req.params.t;
  const link = uploadLinks.get(t);
  // Answers only once the whole body has been read: answering early and closing makes curl stop
  // with "Failed sending data to the peer" (exit 55) even when the answer is ok.
  const answer = (status, body) => {
    const send = () => { if (!res.headersSent) res.status(status).json(body); };
    if (req.complete || req.readableEnded) return send();
    req.on('end', send);
    req.on('error', () => {});
    req.resume();
  };
  if (!link || link.until < Date.now()) return answer(404, { ok: false, error: 'This upload link is unknown, used or expired. Ask for a new one.' });
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(link.projectId);
  const row = p && db.prepare('SELECT * FROM users WHERE id = ? AND id = ?').get(link.userId, p.user_id);
  if (!row) { endLink(t, link); return answer(404, { ok: false, error: 'The delivery for this link was deleted.' }); }
  const user = billing.view(row);
  const max = Math.min(MAX_UPLOAD, spaceLeft(user));
  const declared = Number(req.headers['content-length']);
  const tooBig = (n) => spaceProblem(user, n) || `That file is over the ${LIMIT_TEXT} limit per file.`;

  // Which piece this is, when the file comes in parts.
  const hasPart = req.query.part !== undefined || req.query.parts !== undefined;
  const part = Number(req.query.part), parts = Number(req.query.parts);
  if (hasPart && !(Number.isInteger(part) && Number.isInteger(parts) && part >= 1 && parts >= 1 && part <= parts && parts <= 10000))
    return answer(400, { ok: false, error: 'part and parts must be whole numbers with 1 <= part <= parts.' });
  // Which file this is: its name, and the subfolder it sits in under the link's folder.
  const name = String(req.query.name || '').replace(/[\\/\x00-\x1f]/g, '_').trim().slice(0, 255);
  if (!name) return answer(400, { ok: false, error: 'Add the file name to the link: <link>?name=<file name> (curl --url-query "name=…" -T <file> <link>).' });
  const folder = cleanFolder([link.folder, req.query.dir].filter(Boolean).join('/'));
  const fileKey = `${folder || ''}\n${name}`;
  if (!link.files.has(fileKey)) link.files.set(fileKey, { partial: null, busy: false });
  const slot = link.files.get(fileKey);
  if (slot.busy) return answer(409, { ok: false, error: `${name} is already being sent. Wait for it to finish.` });
  let st = slot.partial;
  if (hasPart) {
    if (st && st.parts !== parts) return answer(409, { ok: false, error: `${name} was started with parts=${st.parts}. Keep sending that, or ask for a new link.` });
    const got = st ? st.got : 0;
    if (part <= got) return answer(200, { ok: true, part, parts, received: got, note: 'That part already arrived.' });
    if (part !== got + 1) return answer(409, { ok: false, error: `Send part ${got + 1} next.`, next_part: got + 1 });
    if (Number.isFinite(declared) && declared > PART_MAX) return answer(413, { ok: false, error: `Each part must be under ${PART_MAX / 1e6} MB. Split with split -b 90m.` });
  } else if (st) {
    return answer(409, { ok: false, error: `${name} is partway through a ${st.parts}-part upload. Send part ${st.got + 1} next.`, next_part: st.got + 1 });
  }
  const before = st ? st.bytes : 0;
  if (Number.isFinite(declared) && before + declared > max) return answer(413, { ok: false, error: tooBig(before + declared) });

  let type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!type || type === 'application/octet-stream' || type === 'application/x-www-form-urlencoded') type = TYPE_BY_EXT[path.extname(name).toLowerCase()] || 'application/octet-stream';
  if (storage.enabled) return receiveToBucket(req, res, { t, link, slot, fileKey, folder, p, user, declared, hasPart, part, parts, before, name, type, tooBig, answer });
  const dir = path.join(UPLOADS, String(p.id));
  fs.mkdirSync(dir, { recursive: true });
  if (!st) {
    st = { tmp: path.join(dir, `${token(12)}.part`), got: 0, bytes: 0, parts: hasPart ? parts : 1 };
    if (hasPart) slot.partial = st;
  }
  const last = !hasPart || part === parts;
  const hold = `link:${token(9)}`;
  reserved.set(hold, { userId: user.id, size: Number.isFinite(declared) ? before + declared : max, at: Date.now() });
  slot.busy = true;
  let size = 0;
  let stored = false;
  try {
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(st.tmp, { flags: before ? 'r+' : 'w', start: before });
      req.on('data', (c) => {
        size += c.length;
        if (before + size > max) req.destroy(Object.assign(new Error('too big'), { code: 'ETOOBIG' }));
        else if (hasPart && size > PART_MAX) req.destroy(Object.assign(new Error('part too big'), { code: 'EPARTBIG' }));
      });
      pipeline(req, out, (e) => (e ? reject(e) : resolve()));
    });
    if (!size) throw Object.assign(new Error('empty'), { code: 'EEMPTY' });
    if (Number.isFinite(declared) && size !== declared) throw Object.assign(new Error(`got ${size} of ${declared} bytes`), { code: 'ESHORT' });
    st.got += 1; st.bytes = before + size;
    if (!last) return res.json({ ok: true, part, parts, received: st.got, next_part: st.got + 1 });
    const f = await importFile.store(p, st.tmp, { name, type, size: st.bytes, folder });
    stored = true;
    res.json({ ok: true, file: { id: f.id, name: f.name, kind: f.kind, size: V.fmtSize(f.size) }, delivery: `${originOf(req)}/d/${p.share_token}` });
  } catch (e) {
    // The link stays usable after a failed or cut-off upload; a part can be sent again.
    if (st.got === (hasPart ? part : 1)) st.got -= 1; // the store step failed after the last part landed
    fs.truncate(st.tmp, before, () => {});
    if (e.code === 'ETOOBIG') return res.status(413).json({ ok: false, error: tooBig(before + size) });
    if (e.code === 'EPARTBIG') return res.status(413).json({ ok: false, error: `Each part must be under ${PART_MAX / 1e6} MB. Split with split -b 90m.` });
    if (e.code === 'EEMPTY') return res.status(400).json({ ok: false, error: 'No file arrived. Send it with curl -T <file> <link>.' });
    if (!res.headersSent) res.status(e.friendly ? 500 : 400).json({ ok: false, error: e.friendly ? e.message : `The upload was cut off: ${e.message}. Send ${hasPart ? `part ${part}` : 'it'} again.` });
  } finally {
    slot.busy = false;
    reserved.delete(hold);
    if (uploadLinks.get(t) === link) saveLink(t, link);
    if (last && (stored || !hasPart)) { fs.rm(st.tmp, { force: true }, () => {}); if (slot.partial === st) slot.partial = null; }
    if (stored && link.files.get(fileKey) === slot) link.files.delete(fileKey);
  }
}
// With object storage set up, each piece goes straight on to the bucket as one part of a multipart
// upload, without touching this server's disk. The disk is small (it holds the database and
// thumbnails), and a few big files arriving at once used to fill it.
async function receiveToBucket(req, res, { t, link, slot, fileKey, folder, p, user, declared, hasPart, part, parts, before, name, type, tooBig, answer }) {
  if (!Number.isFinite(declared) || declared <= 0)
    return answer(411, { ok: false, error: 'The file size is missing. Send the file with curl -T <file> <link>.' });
  const last = !hasPart || part === parts;
  let st = slot.partial;
  const split = 'Split the file with split -b 90m and send the pieces in order.';
  if (!last && declared < BUCKET_PART_MIN) return answer(400, { ok: false, error: `Every part but the last must be at least 5 MB. ${split}` });
  if (st && st.partSize && (last ? declared > st.partSize : declared !== st.partSize))
    return answer(400, { ok: false, error: `Every part but the last must be the same size (${st.partSize} bytes), and the last no bigger. ${split}` });
  const hold = `link:${token(9)}`;
  reserved.set(hold, { userId: user.id, size: before + declared, at: Date.now() });
  slot.busy = true;
  let stored = false;
  try {
    if (!st) {
      const ext = path.extname(name).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 12);
      const key = `projects/${p.id}/${token(12)}${ext}`;
      st = { key, uploadId: await storage.startUpload(key, type), got: 0, bytes: 0, parts: hasPart ? parts : 1, partSize: last ? null : declared, done: [] };
      slot.partial = st;
    }
    const PartNumber = st.got + 1;
    const ETag = await storage.putPart(st.key, st.uploadId, PartNumber, req, declared);
    st.done.push({ PartNumber, ETag });
    st.got = PartNumber; st.bytes += declared;
    if (!last) return res.json({ ok: true, part, parts, received: st.got, next_part: st.got + 1 });
    const size = await storage.completeUpload(st.key, st.uploadId, st.done);
    slot.partial = null;
    stored = true;
    if (link.files.get(fileKey) === slot) link.files.delete(fileKey);
    const f = await storeFromBucket(p, st.key, { name, type, size, folder });
    res.json({ ok: true, file: { id: f.id, name: f.name, kind: f.kind, size: V.fmtSize(f.size) }, delivery: `${originOf(req)}/d/${p.share_token}` });
  } catch (e) {
    if (stored) { // in the bucket, but the delivery couldn't be updated
      console.error('upload link store', e);
      if (!res.headersSent) res.status(500).json({ ok: false, error: `The file arrived but couldn't be saved: ${e.message}` });
      return;
    }
    if (st && st.got === (hasPart ? part : 1)) { st.got -= 1; st.bytes -= declared; st.done.pop(); } // completing failed: send the last part again
    if (!hasPart) dropParts(slot); // a single-piece upload simply starts over
    console.error('upload link', e.name, e.message);
    if (!res.headersSent) res.status(400).json({ ok: false, error: `The upload was cut off: ${e.message}. Send ${hasPart ? `part ${part}` : 'it'} again.` });
  } finally {
    slot.busy = false;
    reserved.delete(hold);
    if (uploadLinks.get(t) === link) saveLink(t, link);
  }
}

// Adds a file already in the bucket to a delivery, then makes its thumbnail from there.
async function storeFromBucket(p, key, { name: raw, type, size, folder }) {
  const name = String(raw || 'file').replace(/[\\/\x00-\x1f]/g, '_').slice(0, 255) || 'file';
  const kind = kindOf(type || '', name);
  const r = insertAsset.run(p.id, name, key, type, size, kind, 's3', p.id);
  if (folder) setFolder.run(folder, r.lastInsertRowid);
  await thumbFromStorage(key, kind, r.lastInsertRowid);
  return { id: Number(r.lastInsertRowid), name, kind, size };
}
app.put('/up/:t', receiveUpload);
app.post('/up/:t', receiveUpload);

// ---------- thumbnails for files in object storage ----------
// ffmpeg reads the file through this loopback-only relay, which fetches just the byte ranges it asks
// for from the bucket with the same client the rest of the app uses. That way ffmpeg never makes
// its own TLS or DNS connections, and only the frames it needs are downloaded.
const relays = new Map();
app.get('/_relay/:t', async (req, res) => {
  const r = relays.get(req.params.t);
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  if (!local || !r) return res.sendStatus(404);
  try {
    const o = await storage.getRange(r.key, req.headers.range);
    res.status(o.ContentRange ? 206 : 200).set({
      'Accept-Ranges': 'bytes', 'Content-Length': String(o.ContentLength),
      'Content-Type': o.ContentType || 'application/octet-stream', ...(o.ContentRange ? { 'Content-Range': o.ContentRange } : {}),
    });
    pipeline(o.Body, res, () => {}); // stops the download from the bucket when ffmpeg hangs up
  } catch (e) {
    if (e.name === 'InvalidRange') return res.sendStatus(416);
    console.error('relay', r.key, e.name, e.message);
    res.sendStatus(502);
  }
});

// Runs fn with a loopback URL ffmpeg can read the bucket object through.
async function viaRelay(key, fn) {
  const t = token(18);
  relays.set(t, { key });
  try { return await fn(`http://127.0.0.1:${PORT}/_relay/${t}`); } finally { relays.delete(t); }
}

async function thumbFromStorage(key, kind, id) {
  if (kind !== 'image' && kind !== 'video') return null;
  const thumb = await viaRelay(key, (url) => makeThumb(url, kind, id));
  if (thumb) db.prepare('UPDATE assets SET thumb_name = ? WHERE id = ?').run(thumb, id);
  queueView(id);
  return thumb;
}

// Photos and videos in the bucket that have no thumbnail yet (an earlier attempt failed) get another
// try after each start, one at a time.
async function backfillThumbs() {
  if (!storage.enabled) return;
  const missing = db.prepare(`SELECT id, stored_name, kind FROM assets
    WHERE storage = 's3' AND thumb_name IS NULL AND kind IN ('image', 'video') ORDER BY id DESC LIMIT 50`).all();
  for (const a of missing) {
    const ok = await thumbFromStorage(a.stored_name, a.kind, a.id).catch((e) => console.error('backfill', a.id, e.message));
    console.log(`thumbnail for asset ${a.id}: ${ok ? 'made' : 'failed'}`);
  }
}

// ---------- screen-sized views of photos ----------
// The client gallery's cover and big viewer show a 2560 px JPEG instead of the original, so a delivery
// of 50 MB PNGs opens as fast as one of JPEGs. Made after upload, or on first look for older photos.
// Files in the bucket keep their view in the bucket too (views/<id>.jpg), so the server's small disk
// doesn't fill up with them.
const viewJobs = new Map(); // asset id -> promise of the updated asset (or null)
function ensureView(a) {
  if (!a || a.kind !== 'image') return Promise.resolve(null);
  if (a.view_name) return Promise.resolve(a);
  if (viewJobs.has(a.id)) return viewJobs.get(a.id);
  const job = (async () => {
    const s3 = a.storage === 's3';
    if (s3 && !storage.enabled) return null;
    const made = s3 ? await viaRelay(a.stored_name, (url) => makeView(url, a.id))
      : await makeView(path.join(UPLOADS, String(a.project_id), a.stored_name), a.id);
    if (!made) return null;
    let name = made;
    if (s3) {
      const local = path.join(THUMBS, made);
      name = `views/${a.id}.jpg`;
      try { await storage.putFile(name, local, 'image/jpeg'); } finally { fs.rm(local, { force: true }, () => {}); }
    }
    // The photo may have been deleted while its view was being made.
    if (!db.prepare('UPDATE assets SET view_name = ? WHERE id = ?').run(name, a.id).changes) {
      if (s3) storage.remove(name); else fs.rm(path.join(THUMBS, name), { force: true }, () => {});
      return null;
    }
    return { ...a, view_name: name };
  })().catch((e) => { console.error(`view image failed for asset ${a.id}: ${e.message}`); return null; })
    .finally(() => viewJobs.delete(a.id));
  viewJobs.set(a.id, job);
  return job;
}
const queueView = (id) => { ensureView(db.prepare('SELECT * FROM assets WHERE id = ?').get(id)); };

// Photos from before views existed get theirs after each start, one at a time, newest first.
async function backfillViews() {
  // With a bucket set up, only photos in it: views of older photos on the small disk are made on first look.
  const missing = db.prepare(`SELECT * FROM assets WHERE kind = 'image' AND view_name IS NULL
    AND (storage = 's3' OR ?) ORDER BY id DESC LIMIT 500`).all(storage.enabled ? 0 : 1);
  for (const a of missing) await ensureView(a);
}

// ---------- creator: direct uploads to object storage (R2) ----------
// The browser asks for signed part URLs, PUTs the file's parts straight to the bucket, then
// reports the parts back here. File bytes never pass through this server.
const direct = [requireUser, ownProject, (req, res, next) => (storage.enabled ? next()
  : res.status(404).json({ ok: false, error: 'Direct uploads are not set up on this server.' })), express.json({ limit: '2mb' })];
const keyPrefix = (req) => `projects/${req.project.id}/`;
const fileInfo = (req, res) => {
  const b = req.body || {};
  const key = String(b.key || ''), uploadId = String(b.uploadId || '');
  if (!uploadId || !key.startsWith(keyPrefix(req)) || !/^[\w\-./]+$/.test(key) || key.includes('..')) {
    res.status(400).json({ ok: false, error: 'This upload is not valid. Try again.' });
    return null;
  }
  return { key, uploadId, b };
};

app.post('/projects/:id/uploads/start', ...direct, async (req, res) => {
  const { name, type } = req.body || {};
  const size = Number(req.body?.size);
  if (!name || !Number.isFinite(size) || size < 0) return res.status(400).json({ ok: false, error: 'Missing file details.' });
  if (size > MAX_UPLOAD) return res.status(413).json({ ok: false, error: `This file is over the ${LIMIT_TEXT} limit.` });
  const problem = spaceProblem(req.user, size);
  if (problem) return res.status(413).json({ ok: false, error: problem, upgrade: '/pricing' });
  const ext = path.extname(String(name)).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 12);
  const key = keyPrefix(req) + token(12) + ext;
  const uploadId = await storage.startUpload(key, String(type || '').slice(0, 200));
  reserved.set(uploadId, { userId: req.user.id, size, at: Date.now() });
  res.json({ ok: true, key, uploadId, partSize: storage.partSizeFor(size) });
});

app.post('/projects/:id/uploads/sign', ...direct, async (req, res) => {
  const f = fileInfo(req, res);
  if (!f) return;
  // Only as many parts as the size given at the start needs (when the server still knows it).
  const held = reserved.get(f.uploadId);
  const most = held ? Math.max(1, Math.ceil(held.size / storage.partSizeFor(held.size))) : 10000;
  const nums = (Array.isArray(f.b.parts) ? f.b.parts : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= most);
  if (!nums.length || nums.length > 100) return res.status(400).json({ ok: false, error: 'This upload is not valid. Try again.' });
  res.json({ ok: true, urls: await storage.signParts(f.key, f.uploadId, nums) });
});

app.post('/projects/:id/uploads/complete', ...direct, async (req, res) => {
  const f = fileInfo(req, res);
  if (!f) return;
  const parts = Array.isArray(f.b.parts) ? f.b.parts : [];
  if (!parts.length || parts.some((p) => !p || !p.ETag || !Number.isInteger(+p.PartNumber)))
    return res.status(400).json({ ok: false, error: 'The upload finished without all of its parts. Try again.' });
  const name = String(f.b.name || 'file').slice(0, 255);
  const type = String(f.b.type || '').slice(0, 200) || null;
  // The uploader retries when an answer gets lost on the way back; the file may already be saved.
  const saved = () => db.prepare('SELECT id, original_name AS name, kind, size FROM assets WHERE project_id = ? AND stored_name = ?').get(req.project.id, f.key);
  if (saved()) return res.json({ ok: true, files: [saved()] });
  let size;
  try { size = await storage.completeUpload(f.key, f.uploadId, parts); } catch (e) {
    if (e.name === 'NoSuchUpload' && saved()) return res.json({ ok: true, files: [saved()] });
    throw e;
  }
  if (saved()) return res.json({ ok: true, files: [saved()] }); // a retry finished it while this one waited
  reserved.delete(f.uploadId);
  // The size given at the start is only the browser's word. Check the real size in the bucket against
  // the per-file limit and the plan, and remove the file if it doesn't fit.
  const problem = size > MAX_UPLOAD ? `This file is over the ${LIMIT_TEXT} limit.` : spaceProblem(req.user, size);
  if (problem) {
    await storage.remove(f.key);
    return res.status(413).json({ ok: false, error: problem, upgrade: '/pricing' });
  }
  const kind = kindOf(type || '', name);
  const r = insertAsset.run(req.project.id, name, f.key, type, size, kind, 's3', req.project.id);
  const folder = cleanFolder(f.b.folder);
  if (folder) setFolder.run(folder, r.lastInsertRowid);
  await thumbFromStorage(f.key, kind, r.lastInsertRowid);
  res.json({ ok: true, files: [{ id: r.lastInsertRowid, name, kind, size }] });
});

app.post('/projects/:id/uploads/abort', ...direct, async (req, res) => {
  const f = fileInfo(req, res);
  if (!f) return;
  reserved.delete(f.uploadId);
  await storage.abortUpload(f.key, f.uploadId);
  res.json({ ok: true });
});

// ---------- AI assistants (MCP) ----------
// Creators make API keys on /connect, then add ContentFlows as a connector in Claude or another
// assistant, which can then list, create and fill deliveries for them (src/mcp.js).
const mcpUrl = (req, key) => `${originOf(req)}/mcp/${key}`;
const keysOf = (userId) => db.prepare('SELECT id, name, hint, last_used_at, created_at FROM api_keys WHERE user_id = ? ORDER BY id DESC').all(userId);

app.get('/connect', requireUser, (req, res) => {
  res.send(connectWith(req, {
    vaultNotice: req.query.vault === 'connected' ? 'Your Vault is connected. Open a delivery and choose Add from Vault.' : null,
    googleNotice: req.query.google === 'connected' ? 'Google Drive is connected. Ask your AI assistant to add files from it to any delivery.'
      : req.query.google === 'cancelled' ? 'Google Drive wasn’t connected.' : null }));
});
app.post('/connect/keys', requireUser, (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80) || 'AI assistant';
  if (keysOf(req.user.id).length >= 20)
    return res.status(400).send(connectWith(req, { error: 'You have 20 keys. Revoke one you no longer use first.' }));
  const key = newKey();
  db.prepare('INSERT INTO api_keys (user_id, name, key_hash, hint) VALUES (?, ?, ?, ?)').run(req.user.id, name, hashKey(key), key.slice(-4));
  // Shown once, on this page; only its hash is kept.
  res.set('Cache-Control', 'no-store');
  res.send(connectWith(req, { fresh: { name, key, url: mcpUrl(req, key) } }));
});
app.post('/connect/keys/:kid/delete', requireUser, (req, res) => {
  db.prepare('DELETE FROM api_keys WHERE id = ? AND user_id = ?').run(req.params.kid, req.user.id);
  res.redirect('/connect');
});
// ---------- creator: Vault ----------
// The creator's own storage platform. They paste its address and a read-only access key made there;
// then each delivery page has "Add from Vault", which copies the picked files in server to server.
const vaultView = (user) => (vault.connected(user) ? { address: user.vault_url, email: user.vault_email } : null);
const googleView = (user) => (gdrive.enabled ? { connected: gdrive.connected(user), email: user.gdrive_email } : null);
const connectWith = (req, extra) => V.connectPage({ user: req.user, keys: keysOf(req.user.id), origin: originOf(req), vault: vaultView(req.user), google: googleView(req.user), ...extra });

app.post('/connect/vault', requireUser, async (req, res) => {
  const address = vault.cleanAddress(req.body.address);
  const key = String(req.body.key || '').trim();
  const values = { address: req.body.address || '' };
  if (!address) return res.status(400).send(connectWith(req, { vaultError: 'Enter your Vault’s address, like storage.yourstudio.com.', vaultValues: values }));
  if (!/^spk_[\w-]{20,}$/.test(key)) return res.status(400).send(connectWith(req, { vaultError: 'Paste the access key from your Vault (it starts with spk_).', vaultValues: values }));
  let email;
  try { email = await vault.check(address, key); } catch (e) {
    return res.status(400).send(connectWith(req, { vaultError: e.message, vaultValues: values }));
  }
  db.prepare('UPDATE users SET vault_url = ?, vault_key = ?, vault_email = ? WHERE id = ?').run(address, key, email || null, req.user.id);
  res.redirect('/connect?vault=connected#vault');
});
app.post('/connect/vault/remove', requireUser, (req, res) => {
  db.prepare('UPDATE users SET vault_url = NULL, vault_key = NULL, vault_email = NULL WHERE id = ?').run(req.user.id);
  res.redirect('/connect#vault');
});

const needVault = (req, res, next) => (vault.connected(req.user) ? next()
  : res.status(409).json({ ok: false, error: 'Connect your Vault first, under Connect.', connect: '/connect#vault' }));

// One folder of the Vault (or its top level) for the picker.
app.get('/vault/browse', requireUser, needVault, async (req, res) => {
  try {
    const r = await vault.browse(req.user, req.query.folder ? String(req.query.folder) : null);
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, path: r.path || [], folders: r.folders || [], files: r.files || [] });
  } catch (e) {
    res.status(e.status === 401 ? 409 : 502).json({ ok: false, error: e.message });
  }
});

// A Vault file's thumbnail, passed through so the key stays on this server.
app.get('/vault/thumb/:fileId', requireUser, needVault, async (req, res) => {
  let r;
  try { r = await vault.thumbnail(req.user, req.params.fileId); } catch (e) { return res.status(404).end(); }
  const type = String(r.headers['content-type'] || '');
  if (r.statusCode !== 200 || !/^image\/(jpeg|png|webp|gif)$/.test(type.split(';')[0].trim())) { r.resume(); return res.status(404).end(); }
  res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
  if (r.headers['content-length']) res.set('Content-Length', r.headers['content-length']);
  r.pipe(res);
  res.on('close', () => r.destroy());
});

// Copies run one file at a time per delivery, in the background, so a 650 MB video doesn't hold a
// request open. The page polls for progress. Kept in memory: a restart drops copies not yet done.
// The same queue copies files an AI assistant picked from the creator's Google Drive (src/mcp.js).
const vaultJobs = new Map(); // project id -> { items: [{ key, from, vaultId | driveId, name, size, state, error }], running }
const jobView = (job) => ({ ok: true, running: !!(job && job.running),
  items: job ? job.items.map(({ key, name, size, state, error }) => ({ key, name, size, state, error })) : [] });

async function runVaultJob(projectId) {
  const job = vaultJobs.get(projectId);
  if (!job || job.running) return;
  job.running = true;
  try {
    for (let item; (item = job.items.find((i) => i.state === 'waiting'));) {
      item.state = 'copying';
      const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
      const owner = p && db.prepare('SELECT * FROM users WHERE id = ?').get(p.user_id);
      const drive = item.from === 'drive';
      let src = null;
      try {
        src = !owner ? null : drive ? (gdrive.connected(owner) ? await gdrive.source(owner, item.driveId) : null) : vault.source(owner, item.vaultId);
      } catch (e) { item.state = 'failed'; item.error = e.message; continue; }
      if (!src) {
        item.state = 'failed';
        item.error = !p ? 'The delivery was deleted.' : drive ? 'Google Drive isn’t connected any more.' : 'Your Vault isn’t connected any more.';
        continue;
      }
      try {
        // Drive downloads don't carry the file's name, so the name picked earlier is used.
        const f = await importFile(billing.view(owner), p, src.url, { headers: src.headers, folder: item.folder, filename: drive ? item.name : undefined });
        item.state = 'done';
        item.name = f.name;
        item.fileId = f.id;
      } catch (e) {
        item.state = 'failed';
        item.error = !/HTTP 401/.test(e.message) ? e.message
          : drive ? gdrive.RECONNECT : 'Your Vault key was removed or is wrong. Connect your Vault again.';
      }
    }
  } finally {
    job.running = false;
    job.finishedAt = Date.now();
  }
}
// Forget finished jobs after a day.
setInterval(() => {
  for (const [id, j] of vaultJobs) if (!j.running && j.finishedAt && Date.now() - j.finishedAt > 24 * 3600e3) vaultJobs.delete(id);
}, 3600e3).unref();

app.get('/projects/:id/vault', requireUser, ownProject, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(jobView(vaultJobs.get(req.project.id)));
});
app.post('/projects/:id/vault', requireUser, ownProject, needVault, express.json({ limit: '256kb' }), (req, res) => {
  const files = Array.isArray(req.body && req.body.files) ? req.body.files.slice(0, 500) : [];
  const picked = files.filter((f) => f && /^[\w-]{1,64}$/.test(String(f.id || '')));
  if (!picked.length) return res.status(400).json({ ok: false, error: 'Pick at least one file.' });
  const full = spaceProblem(req.user, picked.reduce((n, f) => n + (Number(f.size) || 0), 0));
  if (full) return res.status(413).json({ ok: false, error: full, upgrade: '/pricing' });
  const folder = cleanFolder(req.body.folder);
  let job = vaultJobs.get(req.project.id);
  // A new batch after the last one finished starts a fresh list.
  if (!job || (!job.running && !job.items.some((i) => i.state === 'waiting'))) vaultJobs.set(req.project.id, (job = { items: [] }));
  for (const f of picked) {
    job.items.push({ key: token(6), vaultId: String(f.id), name: String(f.name || 'file').slice(0, 255),
      size: Number(f.size) || 0, folder, state: 'waiting', error: null });
  }
  runVaultJob(req.project.id).catch((e) => console.error('vault import', e));
  res.json(jobView(job));
});

// Queue files for the background copy from outside a browser request (the AI assistant's tools).
// items: [{ from: 'drive', driveId, name, size } | { from: 'vault', vaultId, name, size }].
function queueImport(projectId, items, folder) {
  let job = vaultJobs.get(projectId);
  if (!job || (!job.running && !job.items.some((i) => i.state === 'waiting'))) vaultJobs.set(projectId, (job = { items: [] }));
  for (const it of items) {
    job.items.push({ key: token(6), from: it.from, vaultId: it.vaultId, driveId: it.driveId, name: String(it.name || 'file').slice(0, 255),
      size: Number(it.size) || 0, folder: folder || null, state: 'waiting', error: null });
  }
  runVaultJob(projectId).catch((e) => console.error('import', e));
  return job;
}
const importStatus = (projectId) => {
  const job = vaultJobs.get(projectId);
  return { running: !!(job && job.running), items: job ? job.items.map(({ name, size, folder, state, error, fileId }) => ({ name, size, folder, state, error, file_id: fileId || null })) : [] };
};

// ---------- creator: Google Drive ----------
// Google sign-in with read-only Drive access, so an AI assistant can copy files from the creator's
// Drive into a delivery without the files being shared publicly. Only the refresh token is kept.
const googleRedirect = (req) => `${originOf(req)}/connect/google/callback`;
const needGoogle = (req, res, next) => (gdrive.enabled ? next()
  : res.status(404).send(V.messagePage('Not set up', 'Google Drive isn’t set up on this server yet.')));
app.post('/connect/google', requireUser, needGoogle, (req, res) => {
  const state = token(18);
  res.cookie('cf_gstate', state, { ...cookieOpts, signed: true, maxAge: 10 * 60 * 1000 });
  res.redirect(gdrive.authUrl(googleRedirect(req), state));
});
app.get('/connect/google/callback', requireUser, needGoogle, async (req, res) => {
  const state = req.signedCookies.cf_gstate;
  res.clearCookie('cf_gstate', cookieOpts);
  if (req.query.error) return res.redirect('/connect?google=cancelled#google');
  if (!state || state !== req.query.state || !req.query.code)
    return res.status(400).send(connectWith(req, { googleError: 'That sign-in link expired. Choose Connect Google Drive again.' }));
  try {
    const { refresh, email } = await gdrive.finish(String(req.query.code), googleRedirect(req));
    if (req.user.gdrive_refresh && req.user.gdrive_refresh !== refresh) gdrive.revoke(req.user.gdrive_refresh);
    db.prepare('UPDATE users SET gdrive_refresh = ?, gdrive_email = ? WHERE id = ?').run(refresh, email || null, req.user.id);
    res.redirect('/connect?google=connected#google');
  } catch (e) {
    res.status(400).send(connectWith(req, { googleError: e.message }));
  }
});
app.post('/connect/google/remove', requireUser, (req, res) => {
  if (req.user.gdrive_refresh) gdrive.revoke(req.user.gdrive_refresh);
  db.prepare('UPDATE users SET gdrive_refresh = NULL, gdrive_email = NULL WHERE id = ?').run(req.user.id);
  res.redirect('/connect#google');
});

// ---------- creator: profile ----------
// One page for the creator's own account: their name and login email, the brand/studio name
// clients see (every plan), their logo (Pro and up) and their password.
const LOGO_MAX = 2 * 1024 * 1024;
const logoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: LOGO_MAX, files: 1 } }).single('logo');
// The file type is read from the bytes, not the name the browser sent.
function logoType(buf) {
  if (buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47) return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (/<svg[\s>]/i.test(buf.toString('utf8', 0, Math.min(buf.length, 4096)))) return 'svg';
  return null;
}
const LOGO_KINDS = { dark: 'logo_dark', light: 'logo_light' };
const dropLogoFile = (f) => { if (f) fs.rm(path.join(BRAND, path.basename(f)), { force: true }, () => {}); };
const profilePage = (req, extra = {}) => V.profilePage({ user: req.user, canBrand: canBrand(req.user), mailOn: mail.enabled, ...extra });
const PROFILE_NOTICES = {
  details: 'Your details are saved.', password: 'Password changed. Other devices were logged out.',
  saved: 'Brand/Studio name saved.', logo: 'Logo saved. Your deliveries show it now.', removed: 'Logo removed.',
  photo: 'Photo saved.', photo_removed: 'Photo removed.', bio: 'Bio saved.',
  details_verify: 'Your details are saved. We sent a link to your new email; open it to confirm the address.',
  details_unsent: 'Your details are saved. Confirm your new email with the button below.',
  verify_sent: 'We sent a confirmation link to your email. It works for 2 days.',
  verified: 'Your email is confirmed.',
  verify_wait: 'A link was just sent. Give it a minute, and check your spam folder.',
  verify_limit: 'You\'ve asked for 5 links today. Try again tomorrow.',
  verify_busy: 'Email is busy right now. Try again later.',
  verify_failed: 'The email didn\'t go out. Try again in a minute.',
  verify_off: 'Email is not set up on this site yet.',
};

app.get('/profile', requireUser, (req, res) => {
  res.send(profilePage(req, { notice: PROFILE_NOTICES[req.query.notice] }));
});
// Branding lived on its own page before it moved into the profile.
app.get('/branding', (req, res) => res.redirect(301, '/profile#brand'));

// Name and login email. A new email needs the current password, since it's how the account logs in.
app.post('/profile/details', requireUser, async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 254);
  const values = { name, email };
  const fail = (status, msg) => res.status(status).send(profilePage(req, { error: msg, section: 'details', values }));
  if (!name) return fail(400, 'Add your name.');
  if (!EMAIL_RE.test(email)) return fail(400, 'That email doesn\'t look right.');
  if (email !== req.user.email) {
    const target = `profile:${req.user.id}`;
    const wait = guessWait(req, target);
    if (wait) return fail(429, waitText(wait));
    if (!bcrypt.compareSync(String(req.body.current || ''), req.user.password_hash)) {
      countMiss(req, target);
      return fail(401, 'To change your email, enter your current password.');
    }
    clearMisses(req, target);
    if (db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(email, req.user.id))
      return fail(400, 'Another account already uses that email.');
  }
  const changed = email !== req.user.email;
  // A new email has to be confirmed again before delivery emails can go out.
  db.prepare('UPDATE users SET name = ?, email = ?, email_verified = ? WHERE id = ?').run(name, email, changed ? 0 : req.user.email_verified, req.user.id);
  if (!changed) return res.redirect('/profile?notice=details');
  billing.updateCustomerEmail(req.user, email);
  const why = await sendVerification(req, { ...req.user, email, name });
  res.redirect(`/profile?notice=${why ? 'details_unsent' : 'details_verify'}#details`);
});

app.post('/profile/verify', requireUser, async (req, res) => {
  if (req.user.email_verified) return res.redirect('/profile?notice=verified#details');
  const why = await sendVerification(req, req.user);
  res.redirect(`/profile?notice=verify_${why || 'sent'}#details`);
});

// A new password logs out every other session, in case the old one was known to someone else.
app.post('/profile/password', requireUser, (req, res) => {
  const { current = '', password = '', confirm = '' } = req.body;
  const fail = (status, msg) => res.status(status).send(profilePage(req, { error: msg, section: 'password' }));
  const target = `profile:${req.user.id}`;
  const wait = guessWait(req, target);
  if (wait) return fail(429, waitText(wait));
  if (!bcrypt.compareSync(String(current), req.user.password_hash)) {
    countMiss(req, target);
    return fail(401, 'Your current password isn\'t right.');
  }
  clearMisses(req, target);
  if (String(password).length < 8) return fail(400, 'Use at least 8 characters for the new password.');
  if (password !== confirm) return fail(400, 'The two new passwords don\'t match.');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(String(password), 10), req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.user.id, req.signedCookies.cf_session);
  res.redirect('/profile?notice=password');
});

app.post('/profile/studio', requireUser, (req, res) => {
  const studio = String(req.body.studio || '').trim().slice(0, 80);
  db.prepare('UPDATE users SET studio = ? WHERE id = ?').run(studio || null, req.user.id);
  res.redirect('/profile?notice=saved#brand');
});
app.post('/profile/logo', requireUser, (req, res) => {
  if (!canBrand(req.user)) return res.status(403).send(profilePage(req, { error: 'Logos come with Pro and Studio. Upgrade to add yours.', section: 'brand' }));
  logoUpload(req, res, (err) => {
    const fail = (msg) => res.status(400).send(profilePage(req, { error: msg, section: 'brand' }));
    if (err) return fail(err.code === 'LIMIT_FILE_SIZE' ? 'That logo is over 2 MB. Export a smaller PNG or SVG and try again.' : 'That upload didn\'t go through. Try again.');
    const col = LOGO_KINDS[req.body.kind];
    if (!col) return fail('Choose which logo this is.');
    if (!req.file) return fail('Choose a logo file first.');
    const type = logoType(req.file.buffer);
    if (!type) return fail('Use a PNG, SVG, JPG or WebP file.');
    fs.mkdirSync(BRAND, { recursive: true });
    const name = `${req.user.id}-${req.body.kind}-${token(8)}.${type}`;
    fs.writeFileSync(path.join(BRAND, name), req.file.buffer);
    dropLogoFile(req.user[col]);
    db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(name, req.user.id);
    res.redirect('/profile?notice=logo#brand');
  });
});
app.post('/profile/logo/remove', requireUser, (req, res) => {
  const col = LOGO_KINDS[req.body.kind];
  if (col) {
    dropLogoFile(req.user[col]);
    db.prepare(`UPDATE users SET ${col} = NULL WHERE id = ?`).run(req.user.id);
  }
  res.redirect('/profile?notice=removed#brand');
});
// Profile photo and header photo, on every plan. Saved as resized JPEGs next to the logos.
const PHOTO_MAX = 15 * 1024 * 1024;
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PHOTO_MAX, files: 1 } }).single('photo');
const PHOTO_KINDS = { avatar: 'avatar', header: 'header_photo' };
// Where to go after a photo change: back to the Deliveries page when it was made there.
const photoBack = (req, notice) => (req.body && req.body.back === 'dashboard' ? '/dashboard' : `/profile?notice=${notice}#look`);
app.post('/profile/photo', requireUser, (req, res) => {
  photoUpload(req, res, async (err) => {
    const fail = (msg) => res.status(400).send(profilePage(req, { error: msg, section: 'look' }));
    if (err) return fail(err.code === 'LIMIT_FILE_SIZE' ? 'That photo is over 15 MB. Export a smaller JPG and try again.' : 'That upload didn\'t go through. Try again.');
    const col = PHOTO_KINDS[req.body.kind];
    if (!col) return fail('Choose which photo this is.');
    if (!req.file) return fail('Choose a photo first.');
    const type = logoType(req.file.buffer);
    if (!type || type === 'svg') return fail('Use a JPG, PNG or WebP photo.');
    const jpg = await squashPhoto(req.file.buffer, req.body.kind);
    if (!jpg) return fail('That photo couldn\'t be read. Try a JPG or PNG.');
    fs.mkdirSync(BRAND, { recursive: true });
    const name = `${req.user.id}-${req.body.kind}-${token(8)}.jpg`;
    fs.writeFileSync(path.join(BRAND, name), jpg);
    dropLogoFile(req.user[col]);
    db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(name, req.user.id);
    res.redirect(photoBack(req, 'photo'));
  });
});
app.post('/profile/photo/remove', requireUser, (req, res) => {
  const col = PHOTO_KINDS[req.body.kind];
  if (col) {
    dropLogoFile(req.user[col]);
    db.prepare(`UPDATE users SET ${col} = NULL WHERE id = ?`).run(req.user.id);
  }
  res.redirect(photoBack(req, 'photo_removed'));
});
app.post('/profile/bio', requireUser, (req, res) => {
  const bio = String(req.body.bio || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(bio || null, req.user.id);
  res.redirect('/profile?notice=bio#look');
});

// Logos are public (they show on delivery pages). Each upload gets a new name, so they cache for good.
// An SVG opened on its own runs no scripts.
app.get('/brand/:file', (req, res) => {
  const f = req.params.file;
  if (!/^\d+-(dark|light|avatar|header)-[\w-]+\.(png|jpg|webp|svg)$/.test(f)) return res.status(404).end();
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  res.set('X-Content-Type-Options', 'nosniff');
  res.sendFile(path.join(BRAND, f), { maxAge: '365d', immutable: true }, (e) => { if (e && !res.headersSent) res.status(404).end(); });
});

// ---------- portfolio ----------
// Each creator can publish a portfolio at /p/<handle>, made from their deliveries. The portfolio page
// suggests every delivery with photos or films, with a cover and files already picked, but nothing is
// public until the creator adds a delivery and publishes the portfolio. Clients' names stay off unless
// the creator turns them on per piece of work.
const PF_AUTO_FILES = 12; // files picked for a new piece of work
const PF_MAX_FILES = 60;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/;
const RESERVED_HANDLES = new Set(['admin', 'api', 'app', 'brand', 'connect', 'contentflows', 'dashboard', 'login', 'logout', 'mcp', 'portfolio', 'pricing', 'profile', 'signup', 'static', 'support', 'www']);
const suggestHandle = (user) => String(user.studio || user.name || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '');
const isVisual = (a) => a.kind === 'image' || a.kind === 'video';
const pfWorks = (userId) => db.prepare(`SELECT w.*, (SELECT COUNT(*) FROM portfolio_items i WHERE i.work_id = w.id) AS item_count,
    (SELECT SUM(i.kind = 'image') FROM portfolio_items i WHERE i.work_id = w.id) AS photo_count
  FROM portfolio_works w WHERE w.user_id = ? ORDER BY w.position, w.id`).all(userId);
const pfItems = (workId) => db.prepare('SELECT * FROM portfolio_items WHERE work_id = ? ORDER BY position, id').all(workId);
// The cover of a piece of work: the one the creator chose, else the first file with a picture.
const pfCover = (w, items) => items.find((i) => i.id === w.cover_item_id) || items.find((i) => i.thumb_name) || items[0] || null;

// The photos and films of a delivery, in the order the creator sees them, cover first.
function visualAssets(p) {
  const all = db.prepare('SELECT * FROM assets WHERE project_id = ? ORDER BY position, id').all(p.id).filter(isVisual);
  const cover = all.find((a) => a.id === p.cover_asset_id);
  return cover ? [cover, ...all.filter((a) => a !== cover)] : all;
}
// Deliveries the portfolio suggests: ones with photos or films that aren't in it yet and weren't turned down.
function pfSuggestions(userId) {
  return db.prepare(`SELECT p.* FROM projects p WHERE p.user_id = ? AND p.portfolio_dismissed = 0
      AND NOT EXISTS (SELECT 1 FROM portfolio_works w WHERE w.project_id = p.id)
    ORDER BY p.created_at DESC, p.id DESC`).all(userId)
    .map((p) => ({ project: p, picks: visualAssets(p).slice(0, PF_AUTO_FILES) })).filter((s) => s.picks.length);
}

// Copies a file into a piece of work: the original is shared with the delivery (and kept when the
// delivery's copy goes), the thumbnail is the portfolio's own copy.
const insertItem = db.prepare(`INSERT INTO portfolio_items (work_id, asset_id, project_dir, original_name, stored_name, storage, mime, size, kind, position)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM portfolio_items WHERE work_id = ?))`);
function addItem(workId, a) {
  if (db.prepare('SELECT 1 FROM portfolio_items WHERE work_id = ? AND stored_name = ?').get(workId, a.stored_name)) return null;
  const id = insertItem.run(workId, a.id, a.project_id, a.original_name, a.stored_name, a.storage, a.mime, a.size, a.kind, workId).lastInsertRowid;
  copyThumb({ id, asset_id: a.id }, a);
  return id;
}
function copyThumb(item, a = item.asset_id && db.prepare('SELECT * FROM assets WHERE id = ?').get(item.asset_id)) {
  if (!a || !a.thumb_name) return null;
  const name = `pf-${item.id}.jpg`;
  try { fs.copyFileSync(path.join(THUMBS, a.thumb_name), path.join(THUMBS, name)); } catch (e) { return null; }
  db.prepare('UPDATE portfolio_items SET thumb_name = ? WHERE id = ?').run(name, item.id);
  return name;
}
function removeItemFiles(i) {
  if (i.thumb_name) fs.rm(path.join(THUMBS, i.thumb_name), { force: true }, () => {});
  if (i.view_name) { if (i.storage === 's3') { if (storage.enabled) storage.remove(i.view_name); } else fs.rm(path.join(THUMBS, i.view_name), { force: true }, () => {}); }
  // The original goes only when neither a delivery nor another piece of work still uses it.
  if (!db.prepare('SELECT 1 FROM assets WHERE stored_name = ?').get(i.stored_name) && !inPortfolio(i.stored_name))
    removeOriginal({ storage: i.storage, stored_name: i.stored_name, project_id: i.project_dir });
}
function deleteItems(items) {
  const del = db.prepare('DELETE FROM portfolio_items WHERE id = ?');
  db.transaction(() => items.forEach((i) => del.run(i.id)))();
  items.forEach(removeItemFiles);
}
function createWork(user, p, picks = visualAssets(p).slice(0, PF_AUTO_FILES)) {
  const pos = db.prepare('SELECT COALESCE(MIN(position), 1) - 1 AS n FROM portfolio_works WHERE user_id = ?').get(user.id).n;
  const id = db.prepare(`INSERT INTO portfolio_works (user_id, project_id, title, type, client_name, year, position, visible)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)`).run(user.id, p.id, p.title, p.type, p.client_name, String(p.created_at || '').slice(0, 4) || null, pos).lastInsertRowid;
  picks.forEach((a) => addItem(id, a));
  const coverAsset = picks.find((a) => a.id === p.cover_asset_id);
  if (coverAsset) db.prepare('UPDATE portfolio_works SET cover_item_id = (SELECT id FROM portfolio_items WHERE work_id = ? AND asset_id = ?) WHERE id = ?').run(id, coverAsset.id, id);
  return id;
}

const pfBack = (res, notice, hash = '') => res.redirect(`/portfolio${notice ? `?notice=${encodeURIComponent(notice)}` : ''}${hash}`);
function ownWork(req, res, next) {
  const w = db.prepare('SELECT * FROM portfolio_works WHERE id = ? AND user_id = ?').get(req.params.wid, req.user.id);
  if (!w) return res.status(404).send(V.messagePage('Not found', 'That piece of work is not in your portfolio.'));
  req.work = w;
  next();
}

app.get('/portfolio', requireUser, (req, res) => {
  res.send(V.portfolioAdmin({ user: req.user, works: pfWorks(req.user.id).map((w) => ({ ...w, cover: pfCover(w, pfItems(w.id)) })),
    suggestions: pfSuggestions(req.user.id), origin: originOf(req), suggested: suggestHandle(req.user),
    notice: req.query.notice, error: req.query.error }));
});

// The portfolio's address, contact and whether it's public.
app.post('/portfolio/settings', requireUser, (req, res) => {
  const handle = String(req.body.handle || '').trim().toLowerCase();
  const contact = String(req.body.contact || '').trim().slice(0, 200);
  const wantsPublic = !!req.body.public;
  const fail = (msg) => res.redirect(`/portfolio?error=${encodeURIComponent(msg)}#settings`);
  if (handle && (!HANDLE_RE.test(handle) || RESERVED_HANDLES.has(handle)))
    return fail('Use 3 to 30 lowercase letters, numbers or dashes for your address.');
  if (handle && db.prepare('SELECT 1 FROM users WHERE handle = ? AND id != ?').get(handle, req.user.id))
    return fail('Another creator already uses that address. Try another.');
  if (wantsPublic && !handle) return fail('Choose your portfolio address before you publish it.');
  if (contact && !EMAIL_RE.test(contact) && !/^https?:\/\/[^\s]+$/i.test(contact))
    return fail('For contact, add an email or a link that starts with https://');
  db.prepare('UPDATE users SET handle = ?, portfolio_contact = ?, portfolio_public = ? WHERE id = ?')
    .run(handle || null, contact || null, wantsPublic ? 1 : 0, req.user.id);
  pfBack(res, wantsPublic ? 'Your portfolio is public.' : 'Portfolio saved. It is private until you publish it.', '#settings');
});

// Add a suggested delivery (or all of them) with the files the portfolio picked.
app.post('/portfolio/add/:pid', requireUser, (req, res) => {
  const p = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(req.params.pid, req.user.id);
  if (!p) return pfBack(res, 'That delivery no longer exists.');
  const had = db.prepare('SELECT id FROM portfolio_works WHERE project_id = ?').get(p.id);
  if (had) return res.redirect(`/portfolio/works/${had.id}`);
  if (!visualAssets(p).length) return res.redirect(`/projects/${p.id}?notice=${encodeURIComponent('Add photos or films to this delivery before you put it in your portfolio.')}`);
  const id = db.transaction(() => createWork(req.user, p))();
  if (req.body.back === 'work') return res.redirect(`/portfolio/works/${id}?notice=added`);
  pfBack(res, `“${p.title}” is in your portfolio.`, '#works');
});
app.post('/portfolio/add-all', requireUser, (req, res) => {
  const list = pfSuggestions(req.user.id);
  db.transaction(() => list.forEach((s) => createWork(req.user, s.project, s.picks)))();
  pfBack(res, `Added ${list.length} ${list.length === 1 ? 'delivery' : 'deliveries'} to your portfolio.`, '#works');
});
app.post('/portfolio/dismiss/:pid', requireUser, (req, res) => {
  db.prepare('UPDATE projects SET portfolio_dismissed = 1 WHERE id = ? AND user_id = ?').run(req.params.pid, req.user.id);
  pfBack(res, 'Hidden from suggestions. You can still add it from the delivery’s page.', '#suggested');
});

// Order of the works on the public page: one step up or down.
app.post('/portfolio/works/:wid/move', requireUser, ownWork, (req, res) => {
  const list = pfWorks(req.user.id).map((w) => w.id);
  const i = list.indexOf(req.work.id), j = i + (req.body.dir === 'up' ? -1 : 1);
  if (j >= 0 && j < list.length) {
    [list[i], list[j]] = [list[j], list[i]];
    const set = db.prepare('UPDATE portfolio_works SET position = ? WHERE id = ?');
    db.transaction(() => list.forEach((id, k) => set.run(k, id)))();
  }
  pfBack(res, '', '#works');
});
app.post('/portfolio/works/:wid/visible', requireUser, ownWork, (req, res) => {
  db.prepare('UPDATE portfolio_works SET visible = ? WHERE id = ?').run(req.body.visible ? 1 : 0, req.work.id);
  if (req.body.back === 'work') return res.redirect(`/portfolio/works/${req.work.id}?notice=saved`);
  pfBack(res, req.body.visible ? `“${req.work.title}” shows on your portfolio.` : `“${req.work.title}” is hidden from your portfolio.`, '#works');
});
app.post('/portfolio/works/:wid/delete', requireUser, ownWork, (req, res) => {
  const items = pfItems(req.work.id);
  deleteItems(items);
  db.prepare('DELETE FROM portfolio_works WHERE id = ?').run(req.work.id);
  // Removed by hand: don't suggest it again straight away.
  if (req.work.project_id) db.prepare('UPDATE projects SET portfolio_dismissed = 1 WHERE id = ?').run(req.work.project_id);
  pfBack(res, `Removed “${req.work.title}” from your portfolio.`, '#works');
});

// One piece of work: its text, which files show, the cover and their order.
app.get('/portfolio/works/:wid', requireUser, ownWork, (req, res) => {
  const w = req.work;
  const items = pfItems(w.id);
  const project = w.project_id ? db.prepare('SELECT * FROM projects WHERE id = ?').get(w.project_id) : null;
  const used = new Set(items.map((i) => i.stored_name));
  const available = project ? visualAssets(project).filter((a) => !used.has(a.stored_name)) : [];
  res.send(V.portfolioWork({ user: req.user, work: w, items, cover: pfCover(w, items), project, available, max: PF_MAX_FILES,
    notice: { added: 'Added to your portfolio with a cover and your first photos and films. Change anything below.', saved: 'Saved.' }[req.query.notice] || req.query.notice }));
});
app.post('/portfolio/works/:wid', requireUser, ownWork, (req, res) => {
  const b = req.body;
  const clip = (v, n) => String(v || '').trim().slice(0, n) || null;
  db.prepare('UPDATE portfolio_works SET title = ?, description = ?, year = ?, client_name = ?, show_client = ?, visible = ? WHERE id = ?').run(
    clip(b.title, 120) || req.work.title, clip(b.description, 600), /^\d{4}$/.test(b.year || '') ? b.year : null,
    clip(b.client_name, 80), b.show_client ? 1 : 0, b.visible ? 1 : 0, req.work.id);
  res.redirect(`/portfolio/works/${req.work.id}?notice=saved`);
});
// Files picked from the delivery go in at the end.
app.post('/portfolio/works/:wid/files', requireUser, ownWork, (req, res) => {
  const w = req.work;
  const ids = new Set([].concat(req.body.ids ?? []).map(Number));
  const p = w.project_id && db.prepare('SELECT * FROM projects WHERE id = ?').get(w.project_id);
  const room = PF_MAX_FILES - pfItems(w.id).length;
  const picks = p ? visualAssets(p).filter((a) => ids.has(a.id)).slice(0, Math.max(0, room)) : [];
  db.transaction(() => picks.forEach((a) => addItem(w.id, a)))();
  res.redirect(`/portfolio/works/${w.id}?notice=${encodeURIComponent(picks.length ? `Added ${plural(picks.length, 'file')}.` : room <= 0 ? `A piece of work holds up to ${PF_MAX_FILES} files.` : 'Pick the files to add first.')}#files`);
});
const ownItem = (req) => db.prepare('SELECT * FROM portfolio_items WHERE id = ? AND work_id = ?').get(req.params.iid, req.work.id);
app.post('/portfolio/works/:wid/files/:iid/remove', requireUser, ownWork, (req, res) => {
  const i = ownItem(req);
  if (i) {
    deleteItems([i]);
    if (req.work.cover_item_id === i.id) db.prepare('UPDATE portfolio_works SET cover_item_id = NULL WHERE id = ?').run(req.work.id);
  }
  res.redirect(`/portfolio/works/${req.work.id}#files`);
});
app.post('/portfolio/works/:wid/files/:iid/cover', requireUser, ownWork, (req, res) => {
  const i = ownItem(req);
  if (i) db.prepare('UPDATE portfolio_works SET cover_item_id = ? WHERE id = ?').run(i.id, req.work.id);
  res.redirect(`/portfolio/works/${req.work.id}#files`);
});
app.post('/portfolio/works/:wid/files/:iid/move', requireUser, ownWork, (req, res) => {
  const list = pfItems(req.work.id).map((i) => i.id);
  const k = list.indexOf(Number(req.params.iid)), j = k + (req.body.dir === 'up' ? -1 : 1);
  if (k >= 0 && j >= 0 && j < list.length) {
    [list[k], list[j]] = [list[j], list[k]];
    const set = db.prepare('UPDATE portfolio_items SET position = ? WHERE id = ?');
    db.transaction(() => list.forEach((id, n) => set.run(n, id)))();
  }
  res.redirect(`/portfolio/works/${req.work.id}#files`);
});

// Thumbnails for the creator's own Portfolio pages, whether or not the portfolio has an address yet.
app.get('/portfolio/f/:iid/thumb', requireUser, (req, res) => {
  const i = db.prepare(`SELECT i.* FROM portfolio_items i JOIN portfolio_works w ON w.id = i.work_id WHERE i.id = ? AND w.user_id = ?`).get(req.params.iid, req.user.id);
  const name = i && (i.thumb_name || copyThumb(i));
  if (!name) return res.sendStatus(404);
  res.sendFile(path.join(THUMBS, name), { maxAge: '7d' });
});

// ---------- portfolio: the public pages ----------
// Anyone can open a published portfolio. The creator can always open their own, to preview it.
function loadPortfolio(req, res, next) {
  const owner = db.prepare('SELECT * FROM users WHERE handle = ?').get(String(req.params.handle || '').toLowerCase());
  const isOwner = !!(owner && req.user && req.user.id === owner.id);
  if (!owner || (!owner.portfolio_public && !isOwner))
    return res.status(404).send(V.messagePage('Portfolio not found', 'This portfolio doesn’t exist or isn’t public right now.'));
  req.owner = owner;
  req.isOwner = isOwner;
  next();
}
const publicWorks = (owner) => pfWorks(owner.id).filter((w) => w.visible && w.item_count);
function publicWork(req) {
  const w = db.prepare('SELECT * FROM portfolio_works WHERE id = ? AND user_id = ?').get(req.params.wid, req.owner.id);
  return w && (w.visible || req.isOwner) ? w : null;
}
function publicItem(req) {
  const i = db.prepare(`SELECT i.*, w.visible FROM portfolio_items i JOIN portfolio_works w ON w.id = i.work_id
    WHERE i.id = ? AND w.user_id = ?`).get(req.params.iid, req.owner.id);
  return i && (i.visible || req.isOwner) ? i : null;
}

app.get('/p/:handle', loadPortfolio, (req, res) => {
  const o = req.owner;
  const works = (req.isOwner ? pfWorks(o.id).filter((w) => w.visible && w.item_count) : publicWorks(o))
    .map((w) => ({ ...w, cover: pfCover(w, pfItems(w.id)) }));
  res.send(V.portfolioPage({ owner: o, brand: brandOf(billing.view(o)), works, preview: req.isOwner && !o.portfolio_public, isOwner: req.isOwner, origin: originOf(req) }));
});
app.get('/p/:handle/w/:wid', loadPortfolio, (req, res) => {
  const w = publicWork(req);
  if (!w) return res.status(404).send(V.messagePage('Not found', 'This piece of work isn’t in the portfolio.'));
  const items = pfItems(w.id);
  const list = publicWorks(req.owner);
  const at = list.findIndex((x) => x.id === w.id);
  const next = list.length > 1 ? list[(at + 1) % list.length] : null;
  res.send(V.portfolioWorkPage({ owner: req.owner, brand: brandOf(billing.view(req.owner)), work: w, items, cover: pfCover(w, items),
    next: next ? { ...next, cover: pfCover(next, pfItems(next.id)) } : null, preview: req.isOwner && (!req.owner.portfolio_public || !w.visible) }));
});
app.get('/p/:handle/f/:iid/thumb', loadPortfolio, (req, res) => {
  const i = publicItem(req);
  const name = i && (i.thumb_name || copyThumb(i));
  if (!name) return res.sendStatus(404);
  res.sendFile(path.join(THUMBS, name), { maxAge: '7d' });
});
// A screen-sized photo, made once per portfolio file (the delivery's own may be deleted with it).
const pfViewJobs = new Map();
function ensureItemView(i) {
  if (i.view_name || i.kind !== 'image') return Promise.resolve(i.view_name || null);
  if (pfViewJobs.has(i.id)) return pfViewJobs.get(i.id);
  const job = (async () => {
    const s3 = i.storage === 's3';
    if (s3 && !storage.enabled) return null;
    const tag = `pf-${i.id}`;
    const made = s3 ? await viaRelay(i.stored_name, (url) => makeView(url, tag))
      : await makeView(path.join(UPLOADS, String(i.project_dir), i.stored_name), tag);
    if (!made) return null;
    let name = made;
    if (s3) {
      const local = path.join(THUMBS, made);
      name = `views/${tag}.jpg`;
      try { await storage.putFile(name, local, 'image/jpeg'); } finally { fs.rm(local, { force: true }, () => {}); }
    }
    if (!db.prepare('UPDATE portfolio_items SET view_name = ? WHERE id = ?').run(name, i.id).changes) {
      if (s3) storage.remove(name); else fs.rm(path.join(THUMBS, name), { force: true }, () => {});
      return null;
    }
    return name;
  })().catch((e) => { console.error(`portfolio view failed for item ${i.id}: ${e.message}`); return null; })
    .finally(() => pfViewJobs.delete(i.id));
  pfViewJobs.set(i.id, job);
  return job;
}
app.get('/p/:handle/f/:iid/view', loadPortfolio, async (req, res) => {
  const i = publicItem(req);
  if (!i) return res.sendStatus(404);
  const name = await ensureItemView(i);
  if (!name) return res.redirect(302, `/p/${req.owner.handle}/f/${i.id}/media`);
  res.set({ 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' });
  if (i.storage !== 's3') return res.sendFile(path.join(THUMBS, name), (e) => { if (e && !res.headersSent) res.sendStatus(404); });
  try { res.type('image/jpeg'); pipeline(await storage.getStream(name), res, () => {}); } catch (e) {
    if (!res.headersSent) res.redirect(302, `/p/${req.owner.handle}/f/${i.id}/media`);
  }
});
// Films (and photos the view can't be made for) stream from the original. Nothing in a portfolio downloads.
app.get('/p/:handle/f/:iid/media', loadPortfolio, async (req, res) => {
  const i = publicItem(req);
  if (!i || !opensInline(i.mime)) return res.sendStatus(404);
  // A photo's full-size original is only sent when its screen-sized view can't be made.
  if (i.kind === 'image' && await ensureItemView(i)) return res.sendStatus(404);
  if (i.storage === 's3') return sendFromStorage(res, i, false);
  res.type(i.mime || 'application/octet-stream');
  res.sendFile(path.join(UPLOADS, String(i.project_dir), i.stored_name),
    { headers: { ...fileHeaders, 'Content-Disposition': storage.disposition('inline', i.original_name) } });
});

const importFile = makeImporter({ db, token, storage, kindOf, makeThumb, queueView, insertAsset, spaceProblem, spaceLeft, reserved, MAX_UPLOAD, UPLOADS, fmtSize: V.fmtSize, storeFromBucket });

app.use('/mcp', mcpRouter({
  db, token, TYPES: V.TYPES, deleteDelivery, removeAssetFiles, importFile, usage, originOf, fmtSize: V.fmtSize, userView: billing.view,
  gdrive, vault, queueImport, importStatus, spaceProblem, cleanFolder,
  makeUploadLink,
}));

// ---------- client: delivery ----------
const unlockValue = (p) => crypto.createHash('sha256').update(`${p.id}:${p.password_hash}`).digest('hex').slice(0, 32);

// A delivery link opens the whole delivery; a folder link opens the same delivery limited to one
// folder (req.scope). Then the page, thumbnails, files and zips only ever reach files in that folder.
function loadDelivery(req, res, next) {
  const q = 'SELECT p.*, u.name AS owner_name, u.studio AS owner_studio FROM projects p JOIN users u ON u.id = p.user_id';
  let p = db.prepare(`${q} WHERE p.share_token = ?`).get(req.params.token);
  req.scope = null;
  if (!p) {
    const f = db.prepare('SELECT project_id, path FROM folders WHERE share_token = ?').get(req.params.token);
    const whole = f && db.prepare(`${q} WHERE p.id = ?`).get(f.project_id);
    if (whole) {
      req.scope = f.path;
      // Links and forms on the client's pages keep using this folder link, never the delivery's own.
      p = { ...whole, share_token: req.params.token, title: `${whole.title} · ${f.path.split('/').pop()}` };
    }
  }
  if (!p) return res.status(404).send(V.messagePage('Link not found', 'This delivery link is invalid, has been replaced, or the delivery was removed.'));
  const isOwner = req.user && req.user.id === p.user_id;
  if (!isOwner && p.expires_at && new Date(`${p.expires_at}T23:59:59Z`) < new Date())
    return res.status(410).send(V.messagePage('Delivery expired', 'This delivery is no longer available. Contact your creator for a new link.'));
  if (!isOwner && retention.isDue(p))
    return res.status(410).send(V.messagePage('Delivery removed', 'These files were removed after they were downloaded. Contact your creator if you need them again.'));
  req.project = p;
  req.isOwner = isOwner;
  req.unlocked = isOwner || !p.password_hash || req.signedCookies[`cf_unlock_${p.id}`] === unlockValue(p);
  next();
}
const requireUnlocked = (req, res, next) => (req.unlocked ? next() : res.status(401).send('Locked'));
const track = (req, type, assetId = null) => {
  if (req.isOwner) return;
  db.prepare('INSERT INTO events (project_id, asset_id, type) VALUES (?, ?, ?)').run(req.project.id, assetId, type);
  // The client's first download starts the auto-delete countdown.
  if ((type === 'download' || type === 'zip') && req.project.auto_delete && !req.project.delete_at)
    db.prepare('UPDATE projects SET delete_at = ? WHERE id = ? AND auto_delete = 1 AND delete_at IS NULL').run(retention.deleteAtFrom(retention.daysOf(req.project)), req.project.id);
};
const inScope = (req, a) => !req.scope || a.folder === req.scope || (a.folder || '').startsWith(req.scope + '/');
const getAsset = (req) => {
  const a = db.prepare('SELECT * FROM assets WHERE id = ? AND project_id = ?').get(req.params.aid, req.project.id);
  return a && inScope(req, a) ? a : undefined;
};
// The files a link can see. Through a folder link, folders are shown from inside that folder:
// its own files are loose and "BTS/Raw" under a link for "BTS" shows as "Raw".
const deliveryAssets = (req) => db.prepare('SELECT * FROM assets WHERE project_id = ? ORDER BY position, id').all(req.project.id)
  .filter((a) => inScope(req, a))
  .map((a) => (req.scope ? { ...a, folder: a.folder === req.scope ? null : a.folder.slice(req.scope.length + 1) } : a));

// The creator's name and, on Pro and up, their logo, as the client sees them.
const ownerBrand = (p) => brandOf(billing.view(db.prepare('SELECT * FROM users WHERE id = ?').get(p.user_id)));

app.get('/d/:token', loadDelivery, (req, res) => {
  const p = req.project;
  const studio = p.owner_studio || p.owner_name;
  const brand = ownerBrand(p);
  if (!req.unlocked) return res.send(V.unlockPage({ project: p, studio, brand }));
  track(req, 'view');
  const assets = deliveryAssets(req);
  // Through a folder link, the order is the same but read from inside that folder.
  const order = folderOrderOf(p.id).filter((f) => !req.scope || f.startsWith(req.scope + '/')).map((f) => (req.scope ? f.slice(req.scope.length + 1) : f));
  res.send(V.deliveryPage({ project: p, assets, studio, brand, host: req.get('host'), folderOrder: order, sorts: sortsOf(p.id, req.scope) }));
});

app.post('/d/:token/unlock', loadDelivery, (req, res) => {
  const p = req.project;
  const studio = p.owner_studio || p.owner_name;
  const target = `delivery:${p.id}`;
  const wait = guessWait(req, target);
  if (wait) return res.status(429).send(V.unlockPage({ project: p, studio, brand: ownerBrand(p), error: waitText(wait) }));
  if (p.password_hash && bcrypt.compareSync(req.body.password || '', p.password_hash)) {
    clearMisses(req, target);
    res.cookie(`cf_unlock_${p.id}`, unlockValue(p), { ...cookieOpts, signed: true, maxAge: 30 * 24 * 3600 * 1000 });
    return res.redirect(`/d/${p.share_token}`);
  }
  countMiss(req, target);
  res.status(401).send(V.unlockPage({ project: p, studio, brand: ownerBrand(p), error: 'That password is not right.' }));
});

app.get('/d/:token/thumb/:aid', loadDelivery, requireUnlocked, (req, res) => {
  const a = getAsset(req);
  if (!a || !a.thumb_name) return res.sendStatus(404);
  res.sendFile(path.join(THUMBS, a.thumb_name), { maxAge: '7d' });
});

// Only photos, video and audio are shown in the browser. Anything else opened on its own (an HTML
// page, an SVG with a script in it) downloads instead of rendering, so an uploaded file can never run
// as a page. SVGs still show as images in the gallery: an <img> ignores the download header.
const opensInline = (mime) => /^(image\/(?!svg)|video\/|audio\/)/i.test(mime || '');

// Files in object storage are served by the bucket itself through a short-lived signed link.
async function sendFromStorage(res, a, attachment) {
  if (!storage.enabled) return res.sendStatus(404);
  res.set('Cache-Control', 'no-store');
  res.redirect(302, await storage.signedGet(a.stored_name, { name: a.original_name, contentType: a.mime, attachment: attachment || !opensInline(a.mime) }));
}

// Files on this server's disk come from the site's own address, so they also get a sandbox: even if
// a browser did render one as a page, it couldn't run scripts or act as the signed-in creator.
const fileHeaders = { 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' };

// A photo at screen size (see ensureView) for the gallery's cover and viewer. Falls back to the
// original when a view can't be made (a format ffmpeg can't read).
app.get('/d/:token/view/:aid', loadDelivery, requireUnlocked, async (req, res) => {
  let a = getAsset(req);
  if (!a) return res.sendStatus(404);
  if (a.kind === 'image' && !a.view_name) a = (await ensureView(a)) || a;
  if (!a.view_name) return res.redirect(302, `/d/${req.params.token}/media/${a.id}`);
  res.set({ 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff' });
  if (a.storage !== 's3') return res.sendFile(path.join(THUMBS, a.view_name), (e) => { if (e && !res.headersSent) res.sendStatus(404); });
  try {
    const body = await storage.getStream(a.view_name);
    res.type('image/jpeg');
    pipeline(body, res, () => {});
  } catch (e) {
    console.error('view', a.id, e.name, e.message);
    if (!res.headersSent) res.redirect(302, `/d/${req.params.token}/media/${a.id}`);
  }
});

// Inline streaming (sendFile handles HTTP Range requests for video seeking).
app.get('/d/:token/media/:aid', loadDelivery, requireUnlocked, async (req, res) => {
  const a = getAsset(req);
  if (!a) return res.sendStatus(404);
  if (a.storage === 's3') return sendFromStorage(res, a, false);
  res.type(a.mime || 'application/octet-stream');
  res.sendFile(path.join(UPLOADS, String(a.project_id), a.stored_name),
    { headers: { ...fileHeaders, 'Content-Disposition': storage.disposition(opensInline(a.mime) ? 'inline' : 'attachment', a.original_name) } });
});

app.get('/d/:token/download/:aid', loadDelivery, requireUnlocked, async (req, res) => {
  if (!req.project.allow_download && !req.isOwner) return res.sendStatus(403);
  const a = getAsset(req);
  if (!a) return res.sendStatus(404);
  if (!req.headers.range) track(req, 'download', a.id);
  if (a.storage === 's3') return sendFromStorage(res, a, true);
  res.download(path.join(UPLOADS, String(a.project_id), a.stored_name), a.original_name, { headers: fileHeaders });
});

app.get('/d/:token/zip', loadDelivery, requireUnlocked, (req, res) => {
  const p = req.project;
  if (!p.allow_download && !req.isOwner) return res.sendStatus(403);
  let assets = deliveryAssets(req);
  // ?ids=1,2,3 zips only the files the client picked in the gallery.
  const ids = new Set(String(req.query.ids || '').split(',').map(Number).filter(Boolean));
  if (ids.size) assets = assets.filter((a) => ids.has(a.id));
  // ?folder=BTS zips one folder, with the folders inside it.
  const folder = req.query.folder ? cleanFolder(req.query.folder) : null;
  if (folder) assets = assets.filter((a) => a.folder === folder || (a.folder || '').startsWith(folder + '/'));
  if (!assets.length) return res.sendStatus(404);
  track(req, 'zip');
  const safe = p.title.replace(/[^\w\- ]+/g, ' ').replace(/\s+/g, ' ').trim() || 'delivery';
  res.attachment(`${safe}${folder ? ` - ${folder.split('/').pop()}` : ids.size ? ' (selection)' : ''}.zip`);
  const zip = new ZipArchive({ store: true }); // media is already compressed
  zip.on('error', (e) => { console.error('zip', e.message); res.destroy(); });
  res.on('close', () => { if (!res.writableFinished) zip.abort(); });
  zip.pipe(res);
  const used = new Set();
  // Files keep the folders they were uploaded in.
  const entries = assets.map((a) => {
    const full = (a.folder ? a.folder + '/' : '') + a.original_name.replace(/[\\/]/g, '_');
    let n = full, i = 1;
    while (used.has(n)) n = full.replace(/(\.[^./]*)?$/, ` (${i++})$1`);
    used.add(n);
    return { a, name: n };
  });
  // Add files one at a time, so only one download from the bucket is open at once.
  const next = async () => {
    const e = entries.shift();
    if (!e) return zip.finalize();
    if (e.a.storage !== 's3') return zip.file(path.join(UPLOADS, String(e.a.project_id), e.a.stored_name), { name: e.name });
    try {
      if (!storage.enabled) throw new Error('object storage is not configured');
      zip.append(await storage.getStream(e.a.stored_name), { name: e.name });
    } catch (err) { console.error('zip', e.a.stored_name, err.message); res.destroy(); }
  };
  const step = () => next().catch((e) => { console.error('zip', e.message); res.destroy(); });
  zip.on('entry', () => { if (!res.destroyed) step(); });
  step();
});

// Errors from R2, explained in terms of the setup step that fixes them.
function storageError(err) {
  if (!err.$metadata && !['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT'].includes(err.code)) return null;
  const why = {
    NoSuchBucket: 'The bucket in S3_BUCKET does not exist.',
    InvalidAccessKeyId: 'The R2 access key in S3_ACCESS_KEY_ID is wrong.',
    SignatureDoesNotMatch: 'The R2 secret in S3_SECRET_ACCESS_KEY is wrong.',
    AccessDenied: 'The R2 API token is not allowed to write to this bucket.',
    Unauthorized: 'The R2 API token is not allowed to write to this bucket.',
    NoSuchUpload: 'This upload expired on the storage side. Try again.',
    InvalidPart: 'A part of this upload went missing. Try again.',
    ENOTFOUND: 'The address in S3_ENDPOINT can’t be reached.',
    ECONNREFUSED: 'The address in S3_ENDPOINT can’t be reached.',
    ETIMEDOUT: 'Cloud storage took too long to answer. Try again.',
  };
  return [502, `Cloud storage error: ${why[err.name] || why[err.code] || err.message || err.name}`];
}

app.use((err, req, res, next) => {
  // API keys can be part of /mcp addresses; keep them out of the logs.
  console.error(req.method, req.originalUrl.replace(/^\/mcp\/[^/?]+/, '/mcp/…'), err);
  if (req.xhr) {
    // Upload errors go back as JSON so the uploader can show the reason on the file's row.
    const known = {
      LIMIT_FILE_SIZE: [413, `This file is over the ${LIMIT_TEXT} limit.`],
      ENOSPC: [507, 'The server is out of storage space. Make the volume bigger in Railway.'],
      EDQUOT: [507, 'The server is out of storage space. Make the volume bigger in Railway.'],
      EACCES: [500, "The server can't write to its storage folder."],
      EROFS: [500, "The server's storage folder is read-only."],
    }[err.code];
    const [status, error] = known || storageError(err) || [500, `Server error: ${err.message || err.code || 'unknown'}`];
    if (!res.headersSent) return res.status(status).json({ ok: false, error });
    return;
  }
  res.status(500).send(V.messagePage('Something went wrong', 'Please try again.'));
});

if (require.main === module) {
  // A stray rejected promise would otherwise stop the whole server (Node's default), dropping every
  // upload and delivery in progress. Log it with what was going on instead, and keep serving.
  const mb = () => { const m = process.memoryUsage(); return `memory ${Math.round(m.rss / 1048576)} MB (heap ${Math.round(m.heapUsed / 1048576)} MB)`; };
  process.on('unhandledRejection', (e) => console.error('[crash-guard] unhandled rejection, kept running:', e, mb()));
  // A thrown error the code didn't expect leaves the process in an unknown state: log it clearly,
  // then exit so Railway starts a clean one.
  process.on('uncaughtException', (e) => { console.error('[crash] uncaught exception, restarting:', e, mb()); process.exit(1); });
  // Railway stops the old copy with SIGTERM on each deploy; say so, so it isn't mistaken for a crash.
  process.on('SIGTERM', () => { console.log('[stop] SIGTERM received (redeploy or restart),', mb()); process.exit(0); });
  // Memory is the usual reason a container gets killed without a word in the logs; note when it runs high.
  let warned = 0;
  setInterval(() => {
    const rss = process.memoryUsage().rss / 1048576;
    if (rss > Number(process.env.MEMORY_WARN_MB || 700) && Date.now() - warned > 5 * 60e3) { warned = Date.now(); console.warn('[memory] high:', mb()); }
  }, 15e3).unref();
  try { sweepUnfinishedUploads(); } catch (e) { console.error('cleanup failed', e); }
  try { deleteDueDeliveries(); } catch (e) { console.error('[auto-delete] failed', e); }
  setInterval(() => { try { deleteDueDeliveries(); } catch (e) { console.error('[auto-delete] failed', e); } }, 3600e3).unref();
  console.log(`Files are stored in ${storage.enabled ? `object storage, ${storage.describe}` : storage.describe}`);
  const server = app.listen(PORT, () => {
    console.log(`ContentFlows running on http://localhost:${PORT}`);
    setTimeout(() => backfillThumbs().catch((e) => console.error('backfill', e)).then(() => backfillViews()).catch((e) => console.error('views backfill', e)), 2000);
    billing.labelOldCustomers().catch((e) => console.error('stripe mode check', e.message));
  });
  // Node cuts any request after 5 minutes by default, which kills big uploads on slow connections.
  server.requestTimeout = 2 * 3600 * 1000;
}
module.exports = app;
app.deleteDueDeliveries = deleteDueDeliveries;
