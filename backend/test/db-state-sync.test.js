'use strict';

/**
 * Stage 03 batch 3 directed tests for R7-1..R7-3.
 * Uses only isolated temp databases/uploads via helpers/test-db.js.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const Database = require('better-sqlite3');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const guestManagement = require('../guest-management.js');

let ctx;
let cookie;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'deepread-r7-'));

function connection(name) {
  const filePath = path.join(scratch, `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const database = new Database(filePath);
  database.pragma('foreign_keys = ON');
  return database;
}

function names(connectionHandle, type = 'table') {
  return connectionHandle.prepare('SELECT name FROM sqlite_master WHERE type = ?').all(type).map((row) => row.name);
}

function seedGuestDatabases(active, articleCount) {
  const admin = connection('admin-guest-flag');
  const guest = connection('guest-data');
  admin.exec(`
    CREATE TABLE guest_access_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      is_active INTEGER NOT NULL CHECK (is_active IN (0, 1)),
      updated_at TEXT NOT NULL
    );
    CREATE TABLE auth_users (id INTEGER PRIMARY KEY, username TEXT);
  `);
  guest.exec(`
    CREATE TABLE auth_users (id INTEGER PRIMARY KEY, username TEXT);
    CREATE TABLE articles (id TEXT PRIMARY KEY, content TEXT);
  `);
  admin.prepare('INSERT INTO guest_access_settings VALUES (1, ?, ?)').run(active ? 1 : 0, new Date().toISOString());
  admin.prepare('INSERT INTO auth_users VALUES (1, ?)').run('guest-user');
  guest.prepare('INSERT INTO auth_users VALUES (1, ?)').run('guest-user');
  for (let index = 0; index < articleCount; index += 1) {
    guest.prepare('INSERT INTO articles VALUES (?, ?)').run(`a${index}`, 'body');
  }
  return { admin, guest };
}

before(async () => {
  ctx = await helper.bootstrap();
  const login = await http.login(ctx, process.env.AUTH_USERNAME, process.env.AUTH_PASSWORD);
  assert.equal(login.status, 200, JSON.stringify(login.body));
  cookie = login.cookie;
});

after(async () => {
  await helper.cleanup(ctx);
  fs.rmSync(scratch, { recursive: true, force: true });
});

// ------------------------------------------------------------------ R7-1 ---

test('R7-1a: Guest switch diagnostics report mismatched states without changing either database', () => {
  const originalUsername = process.env.GUEST_USERNAME;
  try {
    // Deliberately not present in the seeded Guest auth_users table.
    process.env.GUEST_USERNAME = 'configured-but-missing';

    let pair = seedGuestDatabases(true, 0);
    let diagnostics = guestManagement.getGuestStateDiagnostics(pair.admin, pair.guest);
    assert.equal(diagnostics.isActive, true);
    assert.equal(diagnostics.loginConfigured, false);
    assert.equal(diagnostics.warnings.length, 1);
    assert.match(diagnostics.warnings[0], /enabled but no Guest login/);
    pair.admin.close(); pair.guest.close();

    pair = seedGuestDatabases(false, 2);
    diagnostics = guestManagement.getGuestStateDiagnostics(pair.admin, pair.guest);
    assert.equal(diagnostics.isActive, false);
    assert.equal(diagnostics.articleCount, 2);
    assert.match(diagnostics.warnings.join(' '), /disabled while Guest articles/);
    assert.equal(
      pair.admin.prepare('SELECT is_active FROM guest_access_settings WHERE id = 1').get().is_active,
      0,
      'diagnostics must be read-only',
    );
    pair.admin.close(); pair.guest.close();
  } finally {
    if (originalUsername === undefined) delete process.env.GUEST_USERNAME;
    else process.env.GUEST_USERNAME = originalUsername;
  }
});

test('R7-1b: restore shell and health check document the single-database policy', () => {
  const restore = fs.readFileSync(path.join(PROJECT_ROOT, 'deploy', 'restore-db.sh'), 'utf8');
  const check = fs.readFileSync(path.join(PROJECT_ROOT, 'deploy', 'check.sh'), 'utf8');
  const docs = fs.readFileSync(path.join(PROJECT_ROOT, 'DEPLOYMENT.md'), 'utf8');
  assert.match(restore, /GUEST SWITCH POLICY/);
  assert.match(restore, /other database was NOT modified/);
  assert.match(check, /single-database restore/);
  assert.match(docs, /Guest switch policy \(R7-1\)/);
  assert.doesNotMatch(docs, /moved guest_access_settings into the Guest database/);
});

// ------------------------------------------------------------------ R7-2 ---

test('R7-2a: fresh initialization is complete and repeating it changes nothing', () => {
  const database = connection('fresh-init');
  ctx.dbModule.migrate(database);
  const firstTables = names(database).sort();
  for (const table of ['articles', 'article_blocks', 'vocabulary', 'article_analyses', 'article_translation_cache']) {
    assert.ok(firstTables.includes(table), `${table} must be created`);
  }
  assert.match(
    database.prepare("SELECT sql FROM sqlite_master WHERE name = 'auth_users'").get().sql,
    /COLLATE BINARY/,
  );

  ctx.dbModule.migrate(database);
  assert.deepEqual(names(database).sort(), firstTables, 're-running must not add objects');
  assert.equal(database.pragma('integrity_check', { simple: true }), 'ok');
  database.close();
});

test('R7-2b: a mid-initialization failure rolls back all DDL in the transaction', () => {
  const database = connection('rollback-init');
  database.exec(`
    CREATE TABLE article_translation_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT, article_id TEXT, page_number INTEGER,
      content_hash TEXT, target TEXT, translation TEXT, created_at TEXT, updated_at TEXT
    );
    INSERT INTO article_translation_cache (article_id, page_number, content_hash, target, translation, created_at, updated_at)
      VALUES ('a', 1, 'h', 'zh', 'x', 'now', 'now'),
             ('a', 1, 'h', 'zh', 'y', 'now', 'now');
  `);

  assert.throws(() => ctx.dbModule.migrate(database), /UNIQUE constraint failed/);
  assert.equal(
    names(database).includes('article_analyses'),
    false,
    'tables created earlier in the same initialization must be rolled back',
  );
  assert.equal(database.pragma('integrity_check', { simple: true }), 'ok');
  database.close();
});

test('R7-2c: NOCASE username rebuild preserves rows and restores foreign keys', () => {
  const database = connection('nocase-init');
  database.exec(`
    CREATE TABLE auth_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO auth_users (username, password_hash, created_at, updated_at)
      VALUES ('Owner', 'hash', 'now', 'now');
  `);

  ctx.dbModule.migrate(database);

  assert.match(
    database.prepare("SELECT sql FROM sqlite_master WHERE name = 'auth_users'").get().sql,
    /COLLATE BINARY/,
  );
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM auth_users').get().n, 1);
  assert.equal(database.pragma('foreign_keys', { simple: true }), 1);
  assert.equal(database.pragma('foreign_key_check').length, 0);
  database.close();
});

// ------------------------------------------------------------------ R7-3 ---

async function sync(body) {
  return http.request(ctx, '/api/sync', { method: 'POST', cookie, body });
}

function articleCount() {
  return ctx.dbModule.adminDb.prepare('SELECT COUNT(*) AS n FROM articles').get().n;
}

function vocabularyCount() {
  return ctx.dbModule.adminDb.prepare('SELECT COUNT(*) AS n FROM vocabulary').get().n;
}

test('R7-3a: normal batch sync writes every article and vocabulary entry', async () => {
  const before = { articles: articleCount(), vocabulary: vocabularyCount() };
  const response = await sync({
    articles: [
      { id: http.unique('sync-a'), title: 'One', content: 'body 1' },
      { id: http.unique('sync-b'), title: 'Two', content: 'body 2' },
    ],
    vocabulary: [{ id: http.unique('sync-v'), word: 'syncword', definition: 'definition' }],
  });

  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body, { ok: true, articlesSaved: 2, vocabularySaved: 1 });
  assert.equal(articleCount(), before.articles + 2);
  assert.equal(vocabularyCount(), before.vocabulary + 1);
});

test('R7-3b: invalid payload shape is rejected before any write', async () => {
  const before = { articles: articleCount(), vocabulary: vocabularyCount() };
  const response = await sync({ articles: {}, vocabulary: [] });
  assert.equal(response.status, 400);
  assert.equal(articleCount(), before.articles);
  assert.equal(vocabularyCount(), before.vocabulary);
});

test('R7-3c: cross-account article id is rejected with no partial writes', async () => {
  const other = http.insertAdminUser(ctx, { role: 'user' });
  const foreignId = http.unique('foreign-article');
  ctx.dbModule.adminDb.prepare(
    'INSERT INTO articles (id, title, content, highlights, user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(foreignId, 'Foreign', 'body', '[]', other.id, new Date().toISOString(), new Date().toISOString());
  const before = { articles: articleCount(), vocabulary: vocabularyCount() };

  const response = await sync({
    articles: [
      { id: http.unique('own-article'), title: 'Mine', content: 'body' },
      { id: foreignId, title: 'Stolen', content: 'body' },
    ],
    vocabulary: [],
  });

  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(articleCount(), before.articles, 'the first article must be rolled back too');
  assert.equal(
    ctx.dbModule.adminDb.prepare('SELECT id FROM articles WHERE id = ?').get(foreignId).id,
    foreignId,
  );
});

test('R7-3d: a write failure rolls back earlier writes in the batch', async () => {
  const before = articleCount();
  const firstId = http.unique('rollback-first');
  ctx.dbModule.adminDb.exec(`
    CREATE TRIGGER sync_force_failure BEFORE INSERT ON articles
    WHEN NEW.id = 'sync-force-failure'
    BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;
  `);
  try {
    const response = await sync({
      articles: [
        { id: firstId, title: 'First', content: 'body' },
        { id: 'sync-force-failure', title: 'Second', content: 'body' },
      ],
      vocabulary: [{ id: http.unique('rollback-vocab'), word: 'rollbackword' }],
    });
    assert.equal(response.status, 500, JSON.stringify(response.body));
    assert.equal(articleCount(), before, 'no article from the failed batch may survive');
    assert.equal(
      ctx.dbModule.adminDb.prepare('SELECT COUNT(*) AS n FROM vocabulary WHERE word = ?').get('rollbackword').n,
      0,
      'no vocabulary from the failed batch may survive',
    );
  } finally {
    ctx.dbModule.adminDb.exec('DROP TRIGGER sync_force_failure');
  }
});

test('R7-3e: concurrent sync requests leave a consistent state', async () => {
  const before = articleCount();
  const ids = Array.from({ length: 6 }, () => http.unique('concurrent'));
  const responses = await Promise.all(ids.map((id) => sync({
    articles: [{ id, title: 'Concurrent', content: 'body' }],
    vocabulary: [],
  })));

  assert.ok(responses.every((response) => response.status === 200));
  assert.equal(articleCount(), before + ids.length);
  for (const id of ids) {
    assert.equal(ctx.dbModule.adminDb.prepare('SELECT COUNT(*) AS n FROM articles WHERE id = ?').get(id).n, 1);
  }
});
