'use strict';

/**
 * S7-3 Database migration tests.
 * Uses isolated temp databases only. Never touches data/app.db or data/guest.db.
 * Verifies: fresh migration, ordering, schema, indexes, FK enforcement,
 * idempotency, and error handling when preconditions are missing.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const Database = require('better-sqlite3');

const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

const { runMigrations } = require(path.resolve(__dirname, '..', 'scripts', 'migrate.js'));
const MIGRATIONS_DIR = helper.MIGRATIONS_DIR;

let tmpRoot;
let ctx;
const openedDbs = [];

before(async () => {
  // Own isolated root for migration tests (separate from the HTTP context).
  tmpRoot = helper.createTempRoot().testRoot;
  // Full bootstrap so ctx.dbModule exists and the app's own migration sequence
  // can be asserted. Server is started but not used in this file.
  ctx = await helper.bootstrap();
});

after(async () => {
  for (const db of openedDbs) {
    try { db.close(); } catch { /* already closed */ }
  }
  await helper.cleanup(ctx);
  if (tmpRoot && fs.existsSync(tmpRoot)) fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function openIsolatedDb(name) {
  const file = path.join(tmpRoot, name);
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  openedDbs.push(db);
  return db;
}

function baseSchema(db) {
  // Exact copy of db.js:10-61 schemaSql (the real legacy schema that 001/002
  // are designed to migrate). Kept verbatim so the fixture cannot drift.
  db.exec(`
    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL DEFAULT '',
      highlights TEXT NOT NULL DEFAULT '[]', source_name TEXT NOT NULL DEFAULT '',
      source_url TEXT NOT NULL DEFAULT '', source_author TEXT NOT NULL DEFAULT '',
      source_published_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL COLLATE BINARY UNIQUE,
      password_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS article_tags (
      article_id TEXT NOT NULL, tag_id INTEGER NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY (article_id, tag_id),
      FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
      FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS article_tags_tag_idx ON article_tags (tag_id, article_id);
    CREATE TABLE IF NOT EXISTS article_blocks (
      id TEXT PRIMARY KEY, article_id TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('text', 'image')),
      content TEXT NOT NULL, thumbnail TEXT, sort_order INTEGER NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS article_blocks_article_order_idx ON article_blocks (article_id, sort_order);
    CREATE TABLE IF NOT EXISTS vocabulary (
      id TEXT PRIMARY KEY, word TEXT NOT NULL UNIQUE COLLATE NOCASE, definition TEXT, phonetic TEXT,
      part_of_speech TEXT, example TEXT, article_id TEXT, saved_at TEXT NOT NULL, next_review TEXT,
      review_count INTEGER NOT NULL DEFAULT 0, ease_factor REAL NOT NULL DEFAULT 2.5,
      interval INTEGER NOT NULL DEFAULT 0, context_line TEXT, raw TEXT,
      FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS articles_updated_at_idx ON articles (updated_at DESC);
    CREATE INDEX IF NOT EXISTS vocabulary_saved_at_idx ON vocabulary (saved_at DESC);
    CREATE TABLE IF NOT EXISTS article_analyses (
      id INTEGER PRIMARY KEY AUTOINCREMENT, article_id TEXT NOT NULL, page_number INTEGER NOT NULL DEFAULT 1,
      content_hash TEXT NOT NULL, analysis TEXT NOT NULL, model TEXT, prompt_version TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
      UNIQUE (article_id, page_number, content_hash, prompt_version)
    );
    CREATE INDEX IF NOT EXISTS article_analyses_lookup_idx ON article_analyses (article_id, content_hash, prompt_version);
    CREATE TABLE IF NOT EXISTS article_translation_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT, article_id TEXT NOT NULL, page_number INTEGER NOT NULL,
      content_hash TEXT NOT NULL, target TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'auto',
      provider TEXT NOT NULL DEFAULT 'deeplx', translation TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
      UNIQUE (article_id, page_number, content_hash, source, target, provider)
    );
  `);
  // db.js:151-152 adds these during openDatabase(); 001 SELECTs them, so the
  // fixture must reflect the real pre-migration state after db.js migrate().
  db.exec(`
    ALTER TABLE vocabulary ADD COLUMN start_offset INTEGER;
    ALTER TABLE vocabulary ADD COLUMN end_offset INTEGER;
  `);
}

test('001 then 002 apply in order to a fresh legacy schema', () => {
  const db = openIsolatedDb('fresh.db');
  baseSchema(db);
  const inserted = db.prepare(
    'INSERT INTO auth_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run('legacy-owner', 'hash', new Date().toISOString(), new Date().toISOString());
  const ownerId = Number(inserted.lastInsertRowid);

  const applied = runMigrations(db, MIGRATIONS_DIR, { legacyOwnerId: ownerId });
  assert.deepEqual(applied, ['001-account-ownership', '002-strict-ownership-and-account-status']);
  const rows = db.prepare('SELECT id FROM migrations ORDER BY id').all();
  assert.deepEqual(rows.map((r) => r.id), ['001-account-ownership', '002-strict-ownership-and-account-status']);
  // connection closed in after() hook
});

test('post-migration schema has ownership columns, role/is_active and indexes', () => {
  const db = openIsolatedDb('schema.db');
  baseSchema(db);
  const info = db.prepare(
    'INSERT INTO auth_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run('owner', 'hash', new Date().toISOString(), new Date().toISOString());
  runMigrations(db, MIGRATIONS_DIR, { legacyOwnerId: Number(info.lastInsertRowid) });

  for (const [table, column] of [
    ['articles', 'user_id'], ['tags', 'user_id'], ['article_tags', 'user_id'],
    ['vocabulary', 'user_id'], ['auth_users', 'role'], ['auth_users', 'is_active'],
  ]) {
    const columns = db.pragma(`table_info(${table})`).map((c) => c.name);
    assert.ok(columns.includes(column), `${table}.${column} must exist`);
  }
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name);
  assert.ok(indexes.includes('articles_user_updated_at_idx'));
  assert.ok(indexes.includes('vocabulary_user_saved_at_idx'));
  assert.ok(indexes.includes('article_analyses_page_lookup_idx'));

  const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all().map((r) => r.name);
  assert.ok(triggers.includes('vocabulary_article_owner_insert'));
  assert.ok(triggers.includes('vocabulary_article_owner_update'));
  // connection closed in after() hook
});

test('foreign key enforcement is required before runMigrations', () => {
  const db = openIsolatedDb('fk.db');
  baseSchema(db);
  db.pragma('foreign_keys = OFF');
  assert.throws(
    () => runMigrations(db, MIGRATIONS_DIR, { legacyOwnerId: 1 }),
    /foreign-key enforcement must be enabled/i
  );
  // connection closed in after() hook
});

test('re-running migrations is idempotent (no pending migrations)', () => {
  const db = openIsolatedDb('idem.db');
  baseSchema(db);
  const info = db.prepare(
    'INSERT INTO auth_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run('owner', 'hash', new Date().toISOString(), new Date().toISOString());
  runMigrations(db, MIGRATIONS_DIR, { legacyOwnerId: Number(info.lastInsertRowid) });
  const second = runMigrations(db, MIGRATIONS_DIR, { legacyOwnerId: Number(info.lastInsertRowid) });
  assert.deepEqual(second, []);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM migrations').get().n, 2);
  // connection closed in after() hook
});

test('missing auth_users table causes a clear migration error without recording state', () => {
  const db = openIsolatedDb('missing-users.db');
  // Create only unrelated table; no auth_users.
  db.exec('CREATE TABLE IF NOT EXISTS unrelated (id INTEGER PRIMARY KEY);');
  assert.throws(
    () => runMigrations(db, MIGRATIONS_DIR, { legacyOwnerId: 1 }),
    /requires the existing Admin auth_users table/i
  );
  // No migration should be recorded for the failed 001.
  const count = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='migrations'").get().n;
  if (count) {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM migrations').get().n, 0);
  }
  // connection closed in after() hook
});

test('ambiguous legacy ownership without legacyOwnerId is rejected', () => {
  const db = openIsolatedDb('ambiguous.db');
  baseSchema(db);
  for (const name of ['one', 'two']) {
    db.prepare('INSERT INTO auth_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(name, 'hash', new Date().toISOString(), new Date().toISOString());
  }
  assert.throws(
    () => runMigrations(db, MIGRATIONS_DIR),
    /ambiguous legacy ownership/i
  );
  // connection closed in after() hook
});

test('legacy owner id not found in auth_users is rejected', () => {
  const db = openIsolatedDb('bad-owner.db');
  baseSchema(db);
  db.prepare('INSERT INTO auth_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('only', 'hash', new Date().toISOString(), new Date().toISOString());
  assert.throws(
    () => runMigrations(db, MIGRATIONS_DIR, { legacyOwnerId: 999 }),
    /legacy owner account ID 999 does not exist/i
  );
  // connection closed in after() hook
});

test('application bootstrap applies both migrations to its isolated admin DB', () => {
  const appliedRows = ctx.dbModule.adminDb.prepare('SELECT id FROM migrations ORDER BY id').all();
  assert.deepEqual(appliedRows.map((r) => r.id), [
    '001-account-ownership', '002-strict-ownership-and-account-status',
  ]);
  const fkCheck = ctx.dbModule.adminDb.pragma('foreign_key_check');
  assert.deepEqual(fkCheck, []);
});
