'use strict';

/**
 * Post-restore database health verification for DeepRead.
 *
 * This is a READ-ONLY diagnostic. It never writes to the database it inspects,
 * never migrates it, and never opens the live application. It answers a
 * stricter question than `PRAGMA integrity_check`: "is this file structurally
 * sound, does it still contain coherent business data, and can the current
 * application read it?"
 *
 * Three independent layers are reported so a passing integrity check is never
 * mistaken for a successful restore:
 *
 *   1. structural   - file integrity, required tables/columns, foreign keys,
 *                     WAL/SHM sidecar state.
 *   2. business     - core row counts, article<->block coherence, image and
 *                     thumbnail references, ownership and namespace isolation.
 *   3. application  - the exact read queries the running app depends on.
 *
 * `ok` is true only when all three layers pass. Warnings never fail the run;
 * they flag situations an operator must review (e.g. a legacy database that
 * legitimately predates a column).
 *
 * Usage:
 *   node backend/scripts/verify-restore.js --database-path PATH --role admin|guest [--json]
 *
 * Options:
 *   --database-path PATH   database file to inspect (required)
 *   --role admin|guest     expected database role (default admin)
 *   --json                 emit a single JSON document instead of a summary
 *   --allow-legacy-schema  downgrade missing admin columns to warnings
 */

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

process.umask(0o077);

// The four tables restore.js already requires before it will install a backup.
const CORE_TABLES = ['articles', 'article_blocks', 'vocabulary', 'auth_users'];

// Tables the current application expects in the Admin database. A legacy
// backup may predate them, so a missing table is a warning, not a hard error.
const ADMIN_DESIGN_TABLES = [
  'guest_access_settings',
  'tags',
  'article_tags',
  'article_analyses',
  'article_translation_cache',
];

// Columns every database must have for the application to function.
const REQUIRED_COLUMNS = {
  articles: ['id', 'title', 'content', 'created_at', 'updated_at'],
  auth_users: ['id', 'username', 'password_hash'],
  article_blocks: ['id', 'article_id', 'type', 'content', 'sort_order'],
  vocabulary: ['id', 'word', 'saved_at'],
};

// Columns added by migrations 001/002. Guest DB never runs those migrations,
// so these are only required (and only meaningful) for the Admin database.
const ADMIN_COLUMNS = {
  articles: ['user_id'],
  auth_users: ['role', 'is_active'],
};

// Columns introduced by additive ALTERs that older backups may lack.
const OPTIONAL_COLUMNS = {
  article_blocks: ['thumbnail'],
};

const MEDIA_NAMESPACE_PATTERN = /\/api\/media\/(users|guest)\//g;

function listTables(connection) {
  return new Set(
    connection.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name),
  );
}

function columnSet(connection, table) {
  return new Set(connection.pragma(`table_info(${table})`).map((column) => column.name));
}

function scalar(connection, sql, params = []) {
  return connection.prepare(sql).get(...params);
}

function pushCheck(layer, name, passed, detail) {
  layer.checks.push({ name, passed: Boolean(passed), detail: detail || null });
  if (!passed) layer.errors.push(`${name}${detail ? `: ${detail}` : ''}`);
}

function pushWarning(layer, message) {
  layer.warnings.push(message);
}

function inspectStructural(connection, { role, databasePath, allowLegacySchema }) {
  const layer = { name: 'structural', ok: true, checks: [], errors: [], warnings: [] };
  const tables = listTables(connection);

  // 1. Integrity.
  let integrity = 'unavailable';
  try {
    integrity = connection.pragma('integrity_check', { simple: true });
  } catch (error) {
    integrity = `error: ${error.message}`;
  }
  pushCheck(layer, 'integrity_check', integrity === 'ok', integrity);

  // 2. Core tables.
  for (const table of CORE_TABLES) {
    pushCheck(layer, `table:${table}`, tables.has(table), tables.has(table) ? 'present' : 'missing');
  }

  // 3. Admin design tables (warnings only: a legacy backup may predate them).
  if (role === 'admin') {
    for (const table of ADMIN_DESIGN_TABLES) {
      if (!tables.has(table)) pushWarning(layer, `expected Admin table is missing: ${table}`);
    }
  } else if (tables.has('guest_access_settings')) {
    pushWarning(
      layer,
      'Guest database contains guest_access_settings; the switch belongs in the Admin database (R7-1 design)',
    );
  }

  // 4. Required columns.
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    if (!tables.has(table)) continue;
    const present = columnSet(connection, table);
    for (const column of columns) {
      pushCheck(layer, `column:${table}.${column}`, present.has(column), present.has(column) ? 'present' : 'missing');
    }
  }

  // 5. Admin-only columns. A legacy backup may lack them; that is a warning
  //    unless the caller explicitly demands the current schema.
  if (role === 'admin') {
    for (const [table, columns] of Object.entries(ADMIN_COLUMNS)) {
      if (!tables.has(table)) continue;
      const present = columnSet(connection, table);
      for (const column of columns) {
        const ok = present.has(column);
        if (ok) {
          pushCheck(layer, `column:${table}.${column}`, true, 'present');
        } else if (allowLegacySchema) {
          pushWarning(layer, `Admin column is missing (legacy schema allowed): ${table}.${column}`);
        } else {
          pushCheck(layer, `column:${table}.${column}`, false, 'missing');
        }
      }
    }
  }

  // 6. Optional columns: report presence, never fail.
  for (const [table, columns] of Object.entries(OPTIONAL_COLUMNS)) {
    if (!tables.has(table)) continue;
    const present = columnSet(connection, table);
    for (const column of columns) {
      if (!present.has(column)) pushWarning(layer, `optional column is absent (older data): ${table}.${column}`);
    }
  }

  // 7. Foreign keys.
  let violations = [];
  try {
    violations = connection.pragma('foreign_key_check');
  } catch (error) {
    violations = [{ error: error.message }];
  }
  pushCheck(layer, 'foreign_key_check', violations.length === 0, `${violations.length} violation(s)`);

  // 8. WAL/SHM state. A restore removes stale sidecars; a healthy live database
  //    may recreate them. Flag a WAL far larger than the main file, which is a
  //    sign of an interrupted checkpoint rather than normal operation.
  let journalMode = 'unknown';
  try {
    journalMode = connection.pragma('journal_mode', { simple: true });
  } catch { /* reported below */ }
  if (journalMode !== 'wal') pushWarning(layer, `journal_mode is "${journalMode}", expected "wal"`);

  const sidecars = {};
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${databasePath}${suffix}`;
    sidecars[suffix] = fs.existsSync(sidecar) ? fs.statSync(sidecar).size : 0;
  }
  const mainSize = fs.existsSync(databasePath) ? fs.statSync(databasePath).size : 0;
  if (sidecars['-wal'] > 0 && mainSize > 0 && sidecars['-wal'] > mainSize * 4) {
    pushWarning(layer, `WAL sidecar (${sidecars['-wal']} B) is unusually large versus the main file (${mainSize} B)`);
  }
  layer.checks.push({
    name: 'wal_state',
    passed: true,
    detail: { journalMode, walBytes: sidecars['-wal'], shmBytes: sidecars['-shm'], mainBytes: mainSize },
  });

  layer.ok = layer.errors.length === 0;
  return layer;
}

function inspectBusiness(connection, { role }) {
  const layer = { name: 'business', ok: true, checks: [], errors: [], warnings: [], counts: {} };
  const tables = listTables(connection);

  // Core counts are always reported so the operator can compare against the
  // pre-restore baseline (R8-3 records these numbers).
  for (const table of ['articles', 'article_blocks', 'vocabulary', 'auth_users', 'tags']) {
    if (!tables.has(table)) continue;
    layer.counts[table] = Number(scalar(connection, `SELECT COUNT(*) AS n FROM ${table}`).n);
  }

  // Article <-> block coherence: a block whose article is gone is corruption.
  if (tables.has('articles') && tables.has('article_blocks')) {
    const orphanBlocks = Number(scalar(connection, `
      SELECT COUNT(*) AS n FROM article_blocks b
      LEFT JOIN articles a ON a.id = b.article_id
      WHERE a.id IS NULL`).n);
    pushCheck(layer, 'no_orphan_blocks', orphanBlocks === 0, `${orphanBlocks} orphan block(s)`);

    const imageBlocks = Number(scalar(connection,
      "SELECT COUNT(*) AS n FROM article_blocks WHERE type = 'image'").n);
    const withThumb = Number(scalar(connection, `
      SELECT COUNT(*) AS n FROM article_blocks
      WHERE type = 'image' AND thumbnail IS NOT NULL AND thumbnail <> ''`).n);
    layer.counts.imageBlocks = imageBlocks;
    layer.counts.imageBlocksWithThumbnail = withThumb;
    layer.checks.push({ name: 'image_references', passed: true, detail: { imageBlocks, withThumb } });
  }

  // Vocabulary references an article with ON DELETE SET NULL; a dangling
  // non-null id means the reference was not maintained.
  if (tables.has('articles') && tables.has('vocabulary')) {
    const danglingVocab = Number(scalar(connection, `
      SELECT COUNT(*) AS n FROM vocabulary v
      LEFT JOIN articles a ON a.id = v.article_id
      WHERE v.article_id IS NOT NULL AND a.id IS NULL`).n);
    pushCheck(layer, 'vocabulary_references_valid', danglingVocab === 0, `${danglingVocab} dangling reference(s)`);
  }

  // Ownership: Admin articles should carry a user_id. Legacy rows may be null,
  // so this is a warning rather than a failure.
  if (role === 'admin' && tables.has('articles') && columnSet(connection, 'articles').has('user_id')) {
    const unowned = Number(scalar(connection,
      'SELECT COUNT(*) AS n FROM articles WHERE user_id IS NULL OR user_id = \'\'').n);
    if (unowned > 0) pushWarning(layer, `${unowned} Admin article(s) have no owner (legacy rows?)`);
  }

  // Namespace isolation: media URLs are scoped to /api/media/users/... or
  // /api/media/guest/... . An Admin row pointing at the guest namespace (or the
  // reverse) suggests data crossed databases.
  if (tables.has('article_blocks')) {
    const columns = columnSet(connection, 'article_blocks');
    const expressions = ['content'];
    if (columns.has('thumbnail')) expressions.push('thumbnail');
    const rows = connection.prepare(
      `SELECT ${expressions.join(', ')} FROM article_blocks WHERE type = 'image'`,
    ).all();
    const foreignNamespace = role === 'admin' ? 'guest' : 'users';
    let crossings = 0;
    for (const row of rows) {
      for (const value of Object.values(row)) {
        if (typeof value !== 'string') continue;
        for (const match of value.matchAll(MEDIA_NAMESPACE_PATTERN)) {
          if (match[1] === foreignNamespace) crossings += 1;
        }
      }
    }
    if (crossings > 0) {
      pushWarning(layer, `${crossings} media reference(s) point at the other database's namespace`);
    }
    layer.checks.push({ name: 'namespace_isolation', passed: true, detail: { foreignNamespace, crossings } });
  }

  layer.ok = layer.errors.length === 0;
  return layer;
}

function inspectApplication(connection, { role }) {
  const layer = { name: 'application', ok: true, checks: [], errors: [], warnings: [] };
  const tables = listTables(connection);

  // These mirror the read paths the server relies on: article list with blocks,
  // account lookup for login, and (Admin) per-owner article filtering.
  const probes = [
    ['articles_read', 'SELECT COUNT(*) AS n FROM articles'],
    [
      'article_blocks_join',
      'SELECT a.id AS article_id, b.id AS block_id FROM articles a LEFT JOIN article_blocks b ON b.article_id = a.id LIMIT 5',
    ],
    ['auth_users_read', 'SELECT COUNT(*) AS n FROM auth_users'],
  ];
  if (role === 'admin' && tables.has('articles') && columnSet(connection, 'articles').has('user_id')) {
    probes.push(['owner_filter', 'SELECT COUNT(*) AS n FROM articles WHERE user_id IS NOT NULL']);
  }

  for (const [name, sql] of probes) {
    try {
      connection.prepare(sql).all();
      pushCheck(layer, name, true, 'ok');
    } catch (error) {
      pushCheck(layer, name, false, error.message);
    }
  }

  layer.ok = layer.errors.length === 0;
  return layer;
}

/**
 * Inspect a restored database without modifying it.
 *
 * @param {object} options
 * @param {string} options.databasePath  file to inspect
 * @param {'admin'|'guest'} [options.role='admin']
 * @param {boolean} [options.allowLegacySchema=false]
 * @returns {object} layered report
 */
function verifyRestoredDatabase({ databasePath, role = 'admin', allowLegacySchema = false }) {
  const resolved = path.resolve(databasePath);
  const report = {
    role,
    databasePath: resolved,
    ok: false,
    layers: {},
    errors: [],
    warnings: [],
  };

  if (!fs.existsSync(resolved)) {
    report.errors.push(`database file does not exist: ${resolved}`);
    return report;
  }
  if (!fs.statSync(resolved).isFile()) {
    report.errors.push(`database path is not a file: ${resolved}`);
    return report;
  }

  let connection;
  try {
    connection = new Database(resolved, { readonly: true, fileMustExist: true });
  } catch (error) {
    report.errors.push(`database is not readable: ${error.message}`);
    return report;
  }

  try {
    // A file can open lazily and only fail on the first real read. Probe the
    // schema before reporting any layer so a non-database file is never
    // mistaken for a healthy empty database.
    try {
      connection.prepare('SELECT name FROM sqlite_master LIMIT 1').all();
    } catch (error) {
      report.errors.push(`database is not readable: ${error.message}`);
      return report;
    }

    report.layers.structural = inspectStructural(connection, { role, databasePath: resolved, allowLegacySchema });
    report.layers.business = inspectBusiness(connection, { role });
    report.layers.application = inspectApplication(connection, { role });
  } catch (error) {
    report.errors.push(`database inspection failed: ${error.message}`);
  } finally {
    connection.close();
  }

  for (const layer of Object.values(report.layers)) {
    report.errors.push(...layer.errors.map((message) => `[${layer.name}] ${message}`));
    report.warnings.push(...layer.warnings.map((message) => `[${layer.name}] ${message}`));
  }
  report.ok = report.errors.length === 0;
  return report;
}

function summarize(report) {
  const lines = [];
  lines.push(`[verify-restore] ${report.role} database: ${report.databasePath}`);
  for (const layer of Object.values(report.layers)) {
    lines.push(`[verify-restore] layer ${layer.name}: ${layer.ok ? 'OK' : 'FAILED'}`);
    for (const check of layer.checks) {
      lines.push(`  - ${check.passed ? 'pass' : 'FAIL'} ${check.name}${check.detail ? ` (${JSON.stringify(check.detail)})` : ''}`);
    }
    for (const warning of layer.warnings) lines.push(`  ! ${warning}`);
  }
  for (const error of report.errors) lines.push(`[verify-restore] ERROR ${error}`);
  lines.push(`[verify-restore] RESULT: ${report.ok ? 'OK' : 'FAILED'}`);
  return lines.join('\n');
}

function parseArguments(argv) {
  const args = { databasePath: null, role: 'admin', json: false, allowLegacySchema: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--database-path') args.databasePath = argv[++index];
    else if (value === '--role') args.role = argv[++index];
    else if (value === '--json') args.json = true;
    else if (value === '--allow-legacy-schema') args.allowLegacySchema = true;
  }
  if (!args.databasePath) throw new Error('--database-path is required');
  if (args.role !== 'admin' && args.role !== 'guest') throw new Error('--role must be "admin" or "guest"');
  return args;
}

function main() {
  const args = parseArguments(process.argv.slice(2));
  const report = verifyRestoredDatabase(args);
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else console.log(summarize(report));
  process.exitCode = report.ok ? 0 : 1;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`[verify-restore] FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  CORE_TABLES,
  ADMIN_DESIGN_TABLES,
  verifyRestoredDatabase,
  parseArguments,
};
