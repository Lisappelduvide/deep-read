'use strict';

/**
 * Stage 03 batch 4 directed tests: R8-1 (post-restore health check) and
 * R8-2 (business-level restore verification).
 *
 * Every database lives under an os.tmpdir() workspace. Env sentinels are set
 * BEFORE requiring the scripts so backend/.env can never leak a real path.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { after, test } = require('node:test');
const Database = require('better-sqlite3');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'deepread-r8-verify-'));
const SENTINEL = path.join(ROOT, 'sentinel-never-used');
process.env.DATABASE_PATH = path.join(SENTINEL, 'app.db');
process.env.GUEST_DATABASE_PATH = path.join(SENTINEL, 'guest.db');
process.env.BACKUP_DIR = path.join(SENTINEL, 'backups');

const backup = require('../scripts/backup.js');
const restore = require('../scripts/restore.js');
const verify = require('../scripts/verify-restore.js');
const fixtures = require('./helpers/recovery-fixtures.js');

function workspace(label) {
  const directory = path.join(ROOT, label);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

function runSql(filePath, sql) {
  const connection = new Database(filePath);
  try {
    connection.exec(sql);
  } finally {
    connection.close();
  }
}

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// ---------------------------------------------------------------- R8-1 ---

test('R8-1a: a healthy Admin fixture passes all three layers', () => {
  const directory = workspace('r8-1a');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'));

  const report = verify.verifyRestoredDatabase({ databasePath: adminPath, role: 'admin' });

  assert.equal(report.ok, true, JSON.stringify(report.errors));
  assert.equal(report.layers.structural.ok, true);
  assert.equal(report.layers.business.ok, true);
  assert.equal(report.layers.application.ok, true);
  assert.equal(report.layers.business.counts.articles, 2);
  assert.equal(report.layers.business.counts.article_blocks, 4);
  assert.equal(report.layers.business.counts.vocabulary, 2);
});

test('R8-1b: a healthy Guest fixture passes and reports no Admin-only table', () => {
  const directory = workspace('r8-1b');
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));

  const report = verify.verifyRestoredDatabase({ databasePath: guestPath, role: 'guest' });

  assert.equal(report.ok, true, JSON.stringify(report.errors));
  assert.equal(report.layers.business.counts.articles, 2);
  assert.equal(report.warnings.some((warning) => warning.includes('guest_access_settings')), false);
});

test('R8-1c: a missing core table fails the structural layer', () => {
  const directory = workspace('r8-1c');
  const target = path.join(directory, 'app.db');
  fs.writeFileSync(target, '');
  runSql(target, 'CREATE TABLE articles (id TEXT PRIMARY KEY);');

  const report = verify.verifyRestoredDatabase({ databasePath: target, role: 'admin' });

  assert.equal(report.ok, false);
  assert.equal(report.layers.structural.ok, false);
  assert.ok(report.errors.some((error) => error.includes('table:article_blocks')));
});

test('R8-1d: missing Admin columns fail by default and warn with --allow-legacy-schema', () => {
  const directory = workspace('r8-1d');
  const target = path.join(directory, 'app.db');
  // Guest-shaped schema restored as admin: core tables present, user_id/role absent.
  fixtures.createGuestDatabase(target);

  const strict = verify.verifyRestoredDatabase({ databasePath: target, role: 'admin' });
  assert.equal(strict.ok, false);
  assert.ok(strict.errors.some((error) => error.includes('column:articles.user_id')));

  const legacy = verify.verifyRestoredDatabase({ databasePath: target, role: 'admin', allowLegacySchema: true });
  assert.equal(legacy.ok, true, JSON.stringify(legacy.errors));
  assert.ok(legacy.warnings.some((warning) => warning.includes('legacy schema allowed')));
});

test('R8-1e: an orphan block fails the business layer even when integrity is ok', () => {
  const directory = workspace('r8-1e');
  const target = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  // Insert an orphan with foreign keys disabled (simulates a broken restore).
  const connection = new Database(target);
  try {
    connection.pragma('foreign_keys = OFF');
    connection.prepare(
      'INSERT INTO article_blocks (id, article_id, type, content, thumbnail, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('orphan-block', 'does-not-exist', 'text', 'orphan', null, 1, '2026-01-15T03:00:00.000Z');
  } finally {
    connection.close();
  }

  const report = verify.verifyRestoredDatabase({ databasePath: target, role: 'admin' });
  const integrity = report.layers.structural.checks.find((check) => check.name === 'integrity_check');
  assert.equal(integrity.passed, true, 'integrity_check alone would have passed');
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((error) => error.includes('no_orphan_blocks')));
  assert.ok(report.errors.some((error) => error.includes('foreign_key_check')), 'the dangling block also violates the FK check');
});

test('R8-1f: a corrupt file is reported as unreadable, not as a pass', () => {
  const directory = workspace('r8-1f');
  const target = path.join(directory, 'corrupt.db');
  fs.writeFileSync(target, 'this is not a sqlite database at all');

  const report = verify.verifyRestoredDatabase({ databasePath: target, role: 'admin' });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((error) => error.includes('not readable')));
});

test('R8-1g: a Guest database that contains the Admin switch is flagged as a design mismatch', () => {
  const directory = workspace('r8-1g');
  const target = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));
  runSql(target, `CREATE TABLE guest_access_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1), is_active INTEGER NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO guest_access_settings VALUES (1, 1, '2026-01-15T03:00:00.000Z');`);

  const report = verify.verifyRestoredDatabase({ databasePath: target, role: 'guest' });
  assert.equal(report.ok, true);
  assert.ok(report.warnings.some((warning) => warning.includes('guest_access_settings')));
});

test('R8-1h: a missing database file is reported without throwing', () => {
  const directory = workspace('r8-1h');
  const report = verify.verifyRestoredDatabase({ databasePath: path.join(directory, 'absent.db'), role: 'admin' });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((error) => error.includes('does not exist')));
});

test('R8-1i: the CLI exits 0 on a healthy database and 1 on a corrupt one', () => {
  const directory = workspace('r8-1i');
  const healthy = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const script = path.join(__dirname, '..', 'scripts', 'verify-restore.js');

  const pass = spawnSync(process.execPath, [script, '--database-path', healthy, '--role', 'admin'], { encoding: 'utf8' });
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /RESULT: OK/);
  assert.match(pass.stdout, /layer structural: OK/);

  const corrupt = path.join(directory, 'corrupt.db');
  fs.writeFileSync(corrupt, 'not a database');
  const fail = spawnSync(process.execPath, [script, '--database-path', corrupt, '--role', 'admin'], { encoding: 'utf8' });
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /RESULT: FAILED/);

  const json = spawnSync(process.execPath, [script, '--database-path', healthy, '--role', 'admin', '--json'], { encoding: 'utf8' });
  assert.equal(json.status, 0);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.role, 'admin');
});

// ---------------------------------------------------------------- R8-2 ---

test('R8-2a: Admin business data survives a full backup -> damage -> restore cycle', async () => {
  const directory = workspace('r8-2a');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const baseline = fixtures.snapshot(adminPath);

  const produced = await backup.backupDatabase('admin', adminPath, backupDir);
  assert.equal(produced.integrity, 'ok');
  const backupSnapshot = fixtures.snapshot(produced.destination);
  assert.deepEqual(backupSnapshot.articles, baseline.articles);
  assert.deepEqual(backupSnapshot.blocks, baseline.blocks);

  // Simulate operator error: delete an article (cascades blocks) and a word.
  runSql(adminPath, `
    DELETE FROM articles WHERE id = 'art-a1';
    DELETE FROM vocabulary WHERE id = 'voc-2';
  `);
  assert.equal(fixtures.snapshot(adminPath).counts.articles, 1);

  await restore.restoreDatabase({
    source: produced.destination,
    target: 'admin',
    databasePath: adminPath,
    backupDir,
    force: true,
  });

  const restored = fixtures.snapshot(adminPath);
  assert.deepEqual(restored.counts, baseline.counts, 'row counts must match the baseline');
  assert.deepEqual(restored.articles, baseline.articles, 'article rows and ownership must match');
  assert.deepEqual(restored.blocks, baseline.blocks, 'blocks and thumbnails must match');
  assert.deepEqual(restored.vocabulary, baseline.vocabulary, 'vocabulary must match');
  assert.deepEqual(restored.thumbnailRefs, baseline.thumbnailRefs);
  assert.deepEqual(restored.imageUrls, baseline.imageUrls);

  const report = verify.verifyRestoredDatabase({ databasePath: adminPath, role: 'admin' });
  assert.equal(report.ok, true, JSON.stringify(report.errors));
});

test('R8-2b: Guest business data survives a full backup -> damage -> restore cycle', async () => {
  const directory = workspace('r8-2b');
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const baseline = fixtures.snapshot(guestPath);

  const produced = await backup.backupDatabase('guest', guestPath, backupDir);
  assert.equal(produced.integrity, 'ok');

  runSql(guestPath, `
    DELETE FROM articles WHERE id = 'guest-a2';
    DELETE FROM vocabulary WHERE id = 'gvoc-1';
  `);

  await restore.restoreDatabase({
    source: produced.destination,
    target: 'guest',
    databasePath: guestPath,
    backupDir,
    force: true,
  });

  const restored = fixtures.snapshot(guestPath);
  assert.deepEqual(restored.counts, baseline.counts);
  assert.deepEqual(restored.articles, baseline.articles);
  assert.deepEqual(restored.blocks, baseline.blocks);
  assert.deepEqual(restored.thumbnailRefs, baseline.thumbnailRefs);
  assert.deepEqual(restored.imageUrls, baseline.imageUrls);

  const report = verify.verifyRestoredDatabase({ databasePath: guestPath, role: 'guest' });
  assert.equal(report.ok, true, JSON.stringify(report.errors));
});

test('R8-2c: restored databases keep Admin and Guest data isolated', async () => {
  const directory = workspace('r8-2c');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const adminBackup = await backup.backupDatabase('admin', adminPath, backupDir);
  const guestBackup = await backup.backupDatabase('guest', guestPath, backupDir);

  runSql(adminPath, "DELETE FROM articles;");
  runSql(guestPath, "DELETE FROM articles;");

  await restore.restoreDatabase({ source: adminBackup.destination, target: 'admin', databasePath: adminPath, backupDir, force: true });
  await restore.restoreDatabase({ source: guestBackup.destination, target: 'guest', databasePath: guestPath, backupDir, force: true });

  const admin = fixtures.snapshot(adminPath);
  const guest = fixtures.snapshot(guestPath);

  // Admin must only contain admin articles; Guest must only contain guest ones.
  assert.deepEqual(admin.articles.map((row) => row.id).sort(), ['art-a1', 'art-a2']);
  assert.deepEqual(guest.articles.map((row) => row.id).sort(), ['guest-a1', 'guest-a2']);
  assert.equal(admin.articles.some((row) => row.id.startsWith('guest-')), false);
  assert.equal(guest.articles.some((row) => row.id.startsWith('art-')), false);

  // Media references stay in their own namespace.
  assert.ok(admin.imageUrls.every((url) => url.includes('/api/media/users/')));
  assert.ok(guest.imageUrls.every((url) => url.includes('/api/media/guest/')));

  // The Admin switch exists only in Admin; Guest has no such table.
  const guestTables = new Database(guestPath, { readonly: true });
  try {
    const names = guestTables.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
    assert.equal(names.includes('guest_access_settings'), false);
  } finally {
    guestTables.close();
  }
});

// ---------------------------------------------------------------- R8-5/6 ---

test('R8-5: the disaster-recovery runbook covers every required section', () => {
  const projectRoot = path.resolve(__dirname, '..', '..');
  const docPath = path.join(projectRoot, 'docs', 'DISASTER_RECOVERY.md');
  assert.ok(fs.existsSync(docPath), 'docs/DISASTER_RECOVERY.md must exist');
  const text = fs.readFileSync(docPath, 'utf8');

  for (const heading of [
    '备份目录与命名规则',
    'Admin DB 与 Guest DB 的备份对应关系',
    '恢复前检查',
    '恢复前安全快照确认',
    '单库恢复操作',
    '双库联合恢复操作顺序',
    'Guest 开关人工复核',
    '恢复后数据库健康检查',
    '恢复后业务级验证',
    'uploads 图片文件恢复注意事项',
    '恢复失败时的回滚操作',
    '恢复完成后的应用启动检查',
    '恢复操作记录模板',
    '定期恢复演练建议',
  ]) {
    assert.ok(text.includes(heading), `runbook must document: ${heading}`);
  }

  // Must distinguish database backup from uploads, and state the non-atomic limit.
  assert.match(text, /数据库备份不包含 uploads|数据库备份不包含\s*uploads/);
  assert.match(text, /不支持原子化双库恢复|非原子/);
  assert.match(text, /safety\/pre-restore-/);
});

test('R8-6: the production checklist lists every locally-unverifiable item', () => {
  const projectRoot = path.resolve(__dirname, '..', '..');
  const docPath = path.join(projectRoot, 'docs', 'PRODUCTION_VERIFICATION.md');
  assert.ok(fs.existsSync(docPath), 'docs/PRODUCTION_VERIFICATION.md must exist');
  const text = fs.readFileSync(docPath, 'utf8');

  for (const item of [
    'backup timer',
    'cleanup timer',
    '文件权限',
    '安全快照权限',
    '优雅关闭',
    'UPLOADS_PATH',
    'Nginx alias',
    '数据库恢复',
    'sqlite3',
  ]) {
    assert.ok(text.includes(item), `production checklist must cover: ${item}`);
  }
  assert.match(text, /不得声称该项"已通过"|不得.*已通过/);
});
