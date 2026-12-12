const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'thumbs'), { recursive: true });

const db = new Database(path.join(DATA_DIR, 'contentflow.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  studio TEXT,
  password_hash TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'photoshoot',
  client_name TEXT,
  client_email TEXT,
  message TEXT,
  share_token TEXT UNIQUE NOT NULL,
  password_hash TEXT,
  allow_download INTEGER NOT NULL DEFAULT 1,
  expires_at TEXT,
  cover_asset_id INTEGER,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT,
  size INTEGER NOT NULL,
  kind TEXT NOT NULL,
  thumb_name TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  asset_id INTEGER,
  type TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_id);
CREATE INDEX IF NOT EXISTS idx_events_project ON events(project_id);
`);

// Where an asset's bytes live: NULL = local disk (DATA_DIR/uploads), 's3' = object storage (R2).
if (!db.prepare('PRAGMA table_info(assets)').all().some((c) => c.name === 'storage'))
  db.exec('ALTER TABLE assets ADD COLUMN storage TEXT');

// The folder a file was dropped in, as "BTS" or "BTS/Raw" (NULL = not in a folder).
if (!db.prepare('PRAGMA table_info(assets)').all().some((c) => c.name === 'folder'))
  db.exec('ALTER TABLE assets ADD COLUMN folder TEXT');

// A screen-sized JPEG of a photo for the client gallery (src/media.js makeView): a file name in
// DATA_DIR/thumbs for files on disk, or a bucket key ("views/<id>.jpg") for files in object storage.
if (!db.prepare('PRAGMA table_info(assets)').all().some((c) => c.name === 'view_name'))
  db.exec('ALTER TABLE assets ADD COLUMN view_name TEXT');

// Upload links for AI assistants (server.js), kept here so a restart or redeploy doesn't void them.
// files: JSON list of [file key, state] for files partway into a multipart upload in the bucket.
db.exec(`
CREATE TABLE IF NOT EXISTS upload_links (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  folder TEXT,
  until INTEGER NOT NULL,
  files TEXT
);
`);

// Folders a creator made by hand on the project page. A folder with files in it also shows
// without a row here (it comes from the files' own folder); this keeps empty ones around.
db.exec(`
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, path)
);
`);

// Whether a folder is folded shut on the project page ('' is the "No folder" group).
if (!db.prepare('PRAGMA table_info(folders)').all().some((c) => c.name === 'collapsed'))
  db.exec('ALTER TABLE folders ADD COLUMN collapsed INTEGER NOT NULL DEFAULT 0');

// A folder's own delivery link: whoever has it sees only that folder (NULL = no link).
if (!db.prepare('PRAGMA table_info(folders)').all().some((c) => c.name === 'share_token'))
  db.exec('ALTER TABLE folders ADD COLUMN share_token TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_share ON folders(share_token)');

// Where a folder sits in the list the creator and client see (NULL = after the ordered ones, in upload order).
if (!db.prepare('PRAGMA table_info(folders)').all().some((c) => c.name === 'position'))
  db.exec('ALTER TABLE folders ADD COLUMN position INTEGER');

// How the files inside a folder are ordered, for the creator and the client: 'custom' (dragged by hand,
// kept in assets.position), 'name', 'name_desc', 'newest', 'oldest', 'kind' or 'size'. NULL = the default
// ('name' for a folder, 'custom' for loose files, which is upload order until they're dragged).
if (!db.prepare('PRAGMA table_info(folders)').all().some((c) => c.name === 'sort'))
  db.exec('ALTER TABLE folders ADD COLUMN sort TEXT');

// Storage plan and Stripe subscription, per creator.
const userCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
for (const [name, type] of [['plan', "TEXT NOT NULL DEFAULT 'free'"], ['plan_interval', 'TEXT'], ['plan_status', 'TEXT'],
  ['plan_period_end', 'INTEGER'], ['plan_cancel_at_end', 'INTEGER NOT NULL DEFAULT 0'],
  ['stripe_customer_id', 'TEXT'], ['stripe_subscription_id', 'TEXT'],
  // 'test' or 'live': which kind of Stripe key the saved customer and subscription belong to.
  ['stripe_mode', 'TEXT'],
  // Branding (Pro and up): logo files under DATA_DIR/brand. logo_dark is the dark-ink version for
  // light backgrounds, logo_light the light-ink version for dark ones. Either can stand in for both.
  ['logo_dark', 'TEXT'], ['logo_light', 'TEXT'],
  // The creator's own Vault (their storage platform), connected under Connect: its address, a read-only
  // access key made in the Vault, and the Vault account it opens (shown so they know which one).
  ['vault_url', 'TEXT'], ['vault_key', 'TEXT'], ['vault_email', 'TEXT'],
  // Set when the creator closes the "New: Add from Vault" card on their dashboard, so it stays closed.
  ['vault_promo_hidden', 'INTEGER'],
  // The creator's Google Drive, connected under Connect with Google sign-in (read-only): the refresh
  // token that lets ContentFlows copy files from it, and the Google account's email (shown to them).
  ['gdrive_refresh', 'TEXT'], ['gdrive_email', 'TEXT'],
  // The creator's profile on their Deliveries page: a round profile photo, a wide header photo (files
  // under DATA_DIR/brand, like logos) and a short line about them.
  ['avatar', 'TEXT'], ['header_photo', 'TEXT'], ['bio', 'TEXT']]) {
  if (!userCols.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
}

// Keys a creator makes so an AI assistant can work on their deliveries through /mcp.
// Only a SHA-256 hash of each key is kept; the key itself is shown once, when it's made.
db.exec(`
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_hash TEXT UNIQUE NOT NULL,
  hint TEXT NOT NULL,
  last_used_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);
`);

// The last time the delivery link was emailed from the app, and to whom (shown on the delivery's page).
const projectCols = new Set(db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name));
for (const name of ['emailed_to', 'emailed_at']) if (!projectCols.has(name)) db.exec(`ALTER TABLE projects ADD COLUMN ${name} TEXT`);

// Auto-delete (opt-in): auto_delete = 1 means the delivery deletes itself auto_delete_days after the client's
// first download (see src/retention.js); delete_at is when, set on that first download (NULL = not started).
// New deliveries are always inserted with auto_delete set explicitly (0 unless the creator turns it on).
if (!projectCols.has('auto_delete')) db.exec('ALTER TABLE projects ADD COLUMN auto_delete INTEGER NOT NULL DEFAULT 0');
if (!projectCols.has('delete_at')) db.exec('ALTER TABLE projects ADD COLUMN delete_at TEXT');
if (!projectCols.has('auto_delete_days')) {
  db.exec('ALTER TABLE projects ADD COLUMN auto_delete_days INTEGER');
  // Auto-delete briefly shipped switched on for every delivery. Now that it's opt-in, turn it off
  // everywhere (running countdowns included) so nothing is deleted that the creator didn't choose.
  db.exec('UPDATE projects SET auto_delete = 0, delete_at = NULL');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_projects_delete_at ON projects(delete_at)');
// Whether the creator has confirmed they own their login email (by opening a link sent to it).
// Accounts made before this check existed count as confirmed.
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'email_verified')) {
  db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0');
  db.exec('UPDATE users SET email_verified = 1');
}
// Confirmation links sent to creators. Only a hash of each link's token is kept.
db.exec(`
CREATE TABLE IF NOT EXISTS email_checks (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_checks_user ON email_checks(user_id);
`);

// ---------- portfolio ----------
// A creator's public portfolio at /p/<handle>, built from their deliveries. Nothing is public until the
// creator publishes the portfolio (portfolio_public) and adds a delivery to it. handle is the address,
// portfolio_contact an email or link shown as "Get in touch".
{
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  for (const [name, type] of [['handle', 'TEXT'], ['portfolio_public', 'INTEGER NOT NULL DEFAULT 0'], ['portfolio_contact', 'TEXT']])
    if (!cols.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_handle ON users(handle)');
  // Set when the creator says "Not this one" to a delivery the portfolio suggests, so it stops suggesting it.
  if (!db.prepare('PRAGMA table_info(projects)').all().some((c) => c.name === 'portfolio_dismissed'))
    db.exec('ALTER TABLE projects ADD COLUMN portfolio_dismissed INTEGER NOT NULL DEFAULT 0');
}
// One piece of work in the portfolio, made from a delivery. It outlives the delivery: when the delivery
// is deleted (by hand or by auto-delete) project_id goes NULL and the work stays, with its files.
// visible = 0 keeps it in the creator's list but off the public page.
// Each file keeps its own copy of the original's address (stored_name, storage, project_dir), so the
// original bytes are kept when the delivery's copy goes (see removeAssetFiles in server.js), plus its
// own thumbnail and screen-sized view (pf-<id>.jpg / pf-<id>-v.jpg), so asset ids can be reused safely.
db.exec(`
CREATE TABLE IF NOT EXISTS portfolio_works (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  type TEXT,
  client_name TEXT,
  show_client INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  year TEXT,
  cover_item_id INTEGER,
  position INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_pf_works_user ON portfolio_works(user_id);
CREATE INDEX IF NOT EXISTS idx_pf_works_project ON portfolio_works(project_id);
CREATE TABLE IF NOT EXISTS portfolio_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_id INTEGER NOT NULL REFERENCES portfolio_works(id) ON DELETE CASCADE,
  asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
  project_dir INTEGER NOT NULL,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  storage TEXT,
  mime TEXT,
  size INTEGER NOT NULL,
  kind TEXT NOT NULL,
  thumb_name TEXT,
  view_name TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_pf_items_work ON portfolio_items(work_id);
CREATE INDEX IF NOT EXISTS idx_pf_items_stored ON portfolio_items(stored_name);
`);

module.exports = { db, DATA_DIR };
