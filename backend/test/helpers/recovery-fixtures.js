'use strict';

/**
 * Deterministic Admin/Guest fixtures for Stage 03 R8 recovery drills.
 *
 * Every helper writes to a caller-supplied path (always inside an os.tmpdir()
 * workspace in the tests). The schema mirrors a fully migrated production
 * database:
 *   - Admin: base schema + migration 001/002 columns (articles.user_id,
 *     auth_users.role/is_active) + guest_access_settings.
 *   - Guest: base schema only; it never runs migrations 001/002, so it has no
 *     user_id / role / is_active / guest_access_settings. That structural
 *     difference is the documented design (R7-1), not a defect.
 *
 * Data is fixed so snapshots are comparable across a backup/restore cycle.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const NOW = '2026-01-15T03:00:00.000Z';

const ADMIN_SCHEMA = `
  CREATE TABLE auth_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE BINARY UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'administrator')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
  );
  CREATE TABLE articles (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL DEFAULT '',
    highlights TEXT NOT NULL DEFAULT '[]',
    source_name TEXT NOT NULL DEFAULT '', source_url TEXT NOT NULL DEFAULT '',
    source_author TEXT NOT NULL DEFAULT '', source_published_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, user_id TEXT
  );
  CREATE TABLE tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE article_tags (
    article_id TEXT NOT NULL, tag_id INTEGER NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (article_id, tag_id),
    FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
    FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
  );
  CREATE TABLE article_blocks (
    id TEXT PRIMARY KEY, article_id TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('text', 'image')),
    content TEXT NOT NULL, thumbnail TEXT, sort_order INTEGER NOT NULL, created_at TEXT NOT NULL,
    FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
  );
  CREATE TABLE vocabulary (
    id TEXT PRIMARY KEY, word TEXT NOT NULL UNIQUE COLLATE NOCASE, definition TEXT, phonetic TEXT,
    part_of_speech TEXT, example TEXT, article_id TEXT, saved_at TEXT NOT NULL, next_review TEXT,
    review_count INTEGER NOT NULL DEFAULT 0, ease_factor REAL NOT NULL DEFAULT 2.5,
    interval INTEGER NOT NULL DEFAULT 0, context_line TEXT, raw TEXT,
    start_offset INTEGER, end_offset INTEGER,
    FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE SET NULL
  );
  CREATE TABLE article_analyses (
    id INTEGER PRIMARY KEY AUTOINCREMENT, article_id TEXT NOT NULL, page_number INTEGER NOT NULL DEFAULT 1,
    content_hash TEXT NOT NULL, analysis TEXT NOT NULL, model TEXT, prompt_version TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
  );
  CREATE TABLE article_translation_cache (
    id INTEGER PRIMARY KEY AUTOINCREMENT, article_id TEXT NOT NULL, page_number INTEGER NOT NULL,
    content_hash TEXT NOT NULL, target TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'auto',
    provider TEXT NOT NULL DEFAULT 'deeplx', translation TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
  );
  CREATE TABLE guest_access_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    is_active INTEGER NOT NULL CHECK (is_active IN (0, 1)),
    updated_at TEXT NOT NULL
  );
`;

// Guest database: base schema only. No user_id / role / is_active / switch.
const GUEST_SCHEMA = `
  CREATE TABLE auth_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE BINARY UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE articles (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL DEFAULT '',
    highlights TEXT NOT NULL DEFAULT '[]',
    source_name TEXT NOT NULL DEFAULT '', source_url TEXT NOT NULL DEFAULT '',
    source_author TEXT NOT NULL DEFAULT '', source_published_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE article_tags (
    article_id TEXT NOT NULL, tag_id INTEGER NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (article_id, tag_id),
    FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
    FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
  );
  CREATE TABLE article_blocks (
    id TEXT PRIMARY KEY, article_id TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('text', 'image')),
    content TEXT NOT NULL, thumbnail TEXT, sort_order INTEGER NOT NULL, created_at TEXT NOT NULL,
    FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
  );
  CREATE TABLE vocabulary (
    id TEXT PRIMARY KEY, word TEXT NOT NULL UNIQUE COLLATE NOCASE, definition TEXT, phonetic TEXT,
    part_of_speech TEXT, example TEXT, article_id TEXT, saved_at TEXT NOT NULL, next_review TEXT,
    review_count INTEGER NOT NULL DEFAULT 0, ease_factor REAL NOT NULL DEFAULT 2.5,
    interval INTEGER NOT NULL DEFAULT 0, context_line TEXT, raw TEXT,
    start_offset INTEGER, end_offset INTEGER,
    FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE SET NULL
  );
  CREATE TABLE article_analyses (
    id INTEGER PRIMARY KEY AUTOINCREMENT, article_id TEXT NOT NULL, page_number INTEGER NOT NULL DEFAULT 1,
    content_hash TEXT NOT NULL, analysis TEXT NOT NULL, model TEXT, prompt_version TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
  );
  CREATE TABLE article_translation_cache (
    id INTEGER PRIMARY KEY AUTOINCREMENT, article_id TEXT NOT NULL, page_number INTEGER NOT NULL,
    content_hash TEXT NOT NULL, target TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'auto',
    provider TEXT NOT NULL DEFAULT 'deeplx', translation TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
  );
`;

function withDatabase(filePath, schema, seed) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const connection = new Database(filePath);
  try {
    connection.pragma('foreign_keys = ON');
    connection.exec(schema);
    seed(connection);
  } finally {
    connection.close();
  }
  return filePath;
}

/**
 * Admin fixture: two owners, two articles (one per owner), text+image blocks
 * with thumbnail references, vocabulary, tags, an analysis and a translation.
 */
function createAdminDatabase(filePath, { guestActive = true } = {}) {
  return withDatabase(filePath, ADMIN_SCHEMA, (db) => {
    const user = db.prepare(
      'INSERT INTO auth_users (username, password_hash, created_at, updated_at, role, is_active) VALUES (?, ?, ?, ?, ?, 1)',
    );
    user.run('admin-owner', 'hash-admin', NOW, NOW, 'administrator');
    user.run('alice', 'hash-alice', NOW, NOW, 'user');

    const article = db.prepare(
      `INSERT INTO articles (id, title, content, highlights, source_name, source_url, source_author,
        source_published_at, created_at, updated_at, user_id) VALUES (?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?)`,
    );
    article.run('art-a1', 'Admin Article One', 'Body one', 'Source A', 'https://a.example/1', 'Author A', '2025-12-01', NOW, NOW, 'admin-owner');
    article.run('art-a2', 'Admin Article Two', 'Body two', 'Source B', 'https://b.example/2', 'Author B', '2025-12-02', NOW, NOW, 'alice');

    const block = db.prepare(
      'INSERT INTO article_blocks (id, article_id, type, content, thumbnail, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    block.run('blk-a1-t1', 'art-a1', 'text', 'Paragraph one', null, 1, NOW);
    block.run('blk-a1-i1', 'art-a1', 'image',
      '/api/media/users/admin-owner/articles/art-a1/cover.webp',
      '/api/media/users/admin-owner/articles/art-a1/cover_thumb.webp', 2, NOW);
    block.run('blk-a1-t2', 'art-a1', 'text', 'Paragraph two', null, 3, NOW);
    block.run('blk-a2-t1', 'art-a2', 'text', 'Alice paragraph', null, 1, NOW);

    db.prepare(
      'INSERT INTO vocabulary (id, word, definition, article_id, saved_at, start_offset, end_offset) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('voc-1', 'hello', 'greeting', 'art-a1', NOW, 0, 5);
    db.prepare(
      'INSERT INTO vocabulary (id, word, definition, article_id, saved_at) VALUES (?, ?, ?, ?, ?)',
    ).run('voc-2', 'world', 'planet', 'art-a2', NOW);

    db.prepare('INSERT INTO tags (id, name, created_at, updated_at) VALUES (1, ?, ?, ?)').run('science', NOW, NOW);
    db.prepare('INSERT INTO tags (id, name, created_at, updated_at) VALUES (2, ?, ?, ?)').run('history', NOW, NOW);
    db.prepare('INSERT INTO article_tags (article_id, tag_id, created_at) VALUES (?, ?, ?)').run('art-a1', 1, NOW);
    db.prepare('INSERT INTO article_tags (article_id, tag_id, created_at) VALUES (?, ?, ?)').run('art-a2', 2, NOW);

    db.prepare(
      `INSERT INTO article_analyses (article_id, page_number, content_hash, analysis, model, prompt_version, created_at, updated_at)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
    ).run('art-a1', 'hash-a1', 'analysis text', 'test-model', 'v1', NOW, NOW);
    db.prepare(
      `INSERT INTO article_translation_cache (article_id, page_number, content_hash, target, source, provider, translation, created_at, updated_at)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('art-a1', 'hash-a1', 'zh', 'auto', 'deeplx', 'translated text', NOW, NOW);

    db.prepare('INSERT INTO guest_access_settings (id, is_active, updated_at) VALUES (1, ?, ?)')
      .run(guestActive ? 1 : 0, NOW);
  });
}

/**
 * Guest fixture: one guest account, two articles, image + text blocks, a
 * vocabulary entry. Media URLs use the guest namespace.
 */
function createGuestDatabase(filePath) {
  return withDatabase(filePath, GUEST_SCHEMA, (db) => {
    db.prepare(
      'INSERT INTO auth_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
    ).run('guest-user', 'hash-guest', NOW, NOW);

    const article = db.prepare(
      `INSERT INTO articles (id, title, content, highlights, source_name, source_url, source_author,
        source_published_at, created_at, updated_at) VALUES (?, ?, ?, '[]', ?, ?, ?, ?, ?, ?)`,
    );
    article.run('guest-a1', 'Guest Article One', 'Guest body one', 'Guest Source', 'https://g.example/1', 'Guest Author', '2025-12-03', NOW, NOW);
    article.run('guest-a2', 'Guest Article Two', 'Guest body two', 'Guest Source', 'https://g.example/2', 'Guest Author', '2025-12-04', NOW, NOW);

    const block = db.prepare(
      'INSERT INTO article_blocks (id, article_id, type, content, thumbnail, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    block.run('gblk-a1-t1', 'guest-a1', 'text', 'Guest paragraph', null, 1, NOW);
    block.run('gblk-a1-i1', 'guest-a1', 'image',
      '/api/media/guest/guest-user/articles/guest-a1/cover.webp',
      '/api/media/guest/guest-user/articles/guest-a1/cover_thumb.webp', 2, NOW);
    block.run('gblk-a2-t1', 'guest-a2', 'text', 'Guest second paragraph', null, 1, NOW);

    db.prepare(
      'INSERT INTO vocabulary (id, word, definition, article_id, saved_at) VALUES (?, ?, ?, ?, ?)',
    ).run('gvoc-1', 'guestword', 'guest definition', 'guest-a1', NOW);
  });
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/**
 * Logical snapshot used to compare a database before backup and after restore.
 * Byte hashes are recorded for the audit trail but comparisons use the logical
 * rows, because SQLite may legitimately rewrite pages on open.
 */
function snapshot(filePath) {
  const connection = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const tables = new Set(
      connection.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name),
    );
    const counts = {};
    for (const table of ['articles', 'article_blocks', 'vocabulary', 'auth_users', 'tags',
      'article_tags', 'article_analyses', 'article_translation_cache']) {
      if (tables.has(table)) counts[table] = Number(connection.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
    }

    const hasUserId = tables.has('articles')
      && connection.pragma('table_info(articles)').some((column) => column.name === 'user_id');
    const articles = connection.prepare(
      `SELECT id, title, ${hasUserId ? 'user_id' : "NULL AS user_id"}, source_name, source_url, source_author
       FROM articles ORDER BY id`,
    ).all();

    const blocks = connection.prepare(
      'SELECT id, article_id, type, content, thumbnail, sort_order FROM article_blocks ORDER BY id',
    ).all();

    const vocabulary = connection.prepare(
      'SELECT id, word, article_id, start_offset, end_offset FROM vocabulary ORDER BY id',
    ).all();

    return {
      sha256: sha256(filePath),
      counts,
      articles,
      blocks,
      vocabulary,
      thumbnailRefs: blocks.filter((block) => block.thumbnail).map((block) => block.thumbnail).sort(),
      imageUrls: blocks.filter((block) => block.type === 'image').map((block) => block.content).sort(),
    };
  } finally {
    connection.close();
  }
}

/** Read the Admin guest switch (used by R8-4). */
function guestSwitch(filePath) {
  const connection = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const row = connection.prepare('SELECT is_active FROM guest_access_settings WHERE id = 1').get();
    return row ? Number(row.is_active) : null;
  } finally {
    connection.close();
  }
}

module.exports = {
  ADMIN_SCHEMA,
  GUEST_SCHEMA,
  createAdminDatabase,
  createGuestDatabase,
  sha256,
  snapshot,
  guestSwitch,
};
