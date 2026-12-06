'use strict';

/**
 * Stage 03 batch 4 directed tests: R8-3 (dual-database backup and restore
 * drill) including the required abnormal cases.
 *
 * The drill invokes the real CLI entry points (backup.js, restore.js) as child
 * processes against isolated os.tmpdir() workspaces. It never touches the
 * project databases or uploads.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { after, test } = require('node:test');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'deepread-r8-drill-'));
const SENTINEL = path.join(ROOT, 'sentinel-never-used');
process.env.DATABASE_PATH = path.join(SENTINEL, 'app.db');
process.env.GUEST_DATABASE_PATH = path.join(SENTINEL, 'guest.db');
process.env.BACKUP_DIR = path.join(SENTINEL, 'backups');

const verify = require('../scripts/verify-restore.js');
const fixtures = require('./helpers/recovery-fixtures.js');

const BACKUP_JS = path.join(__dirname, '..', 'scripts', 'backup.js');
const RESTORE_JS = path.join(__dirname, '..', 'scripts', 'restore.js');
const PERIODIC_NAME = /^(admin|guest)-\d{8}T\d{9}Z(-\d+)?\.db$/;

function workspace(label) {
  const directory = path.join(ROOT, label);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

function run(script, args, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

function runBackup(adminPath, guestPath, backupDir) {
  return run(BACKUP_JS, [], {
    DATABASE_PATH: adminPath,
    GUEST_DATABASE_PATH: guestPath,
    BACKUP_DIR: backupDir,
    BACKUP_RETENTION: '10',
  });
}

function runRestore(source, target, databasePath, backupDir, extra = [], env = {}) {
  return run(RESTORE_JS, [
    source, '--target', target, '--database-path', databasePath, '--backup-dir', backupDir, ...extra,
  ], env);
}

function latestBackup(backupDir, label) {
  const names = fs.readdirSync(backupDir)
    .filter((name) => name.startsWith(`${label}-`) && name.endsWith('.db'))
    .sort();
  assert.ok(names.length > 0, `expected a ${label} backup in ${backupDir}`);
  return path.join(backupDir, names[names.length - 1]);
}

function runSql(filePath, sql) {
  const Database = require('better-sqlite3');
  const connection = new Database(filePath);
  try {
    connection.exec(sql);
  } finally {
    connection.close();
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// ---------------------------------------------------------------- R8-3a ---

test('R8-3a: full dual-database drill: backup, damage, restore, re-verify, compare', () => {
  const directory = workspace('r8-3a');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  // 1-3. Baseline: row counts, key records and SHA256 before backup.
  const adminBaseline = fixtures.snapshot(adminPath);
  const guestBaseline = fixtures.snapshot(guestPath);
  assert.ok(adminBaseline.sha256.length === 64);
  assert.equal(adminBaseline.counts.articles, 2);
  assert.equal(guestBaseline.counts.articles, 2);

  // 4-5. Real backup CLI produces one file per database.
  const backupRun = runBackup(adminPath, guestPath, backupDir);
  assert.equal(backupRun.status, 0, backupRun.stderr);
  assert.match(backupRun.stdout, /RESULT: OK/);
  const adminBackup = latestBackup(backupDir, 'admin');
  const guestBackup = latestBackup(backupDir, 'guest');
  assert.match(path.basename(adminBackup), PERIODIC_NAME);
  assert.match(path.basename(guestBackup), PERIODIC_NAME);

  // 6. Each backup is itself a healthy database.
  assert.equal(verify.verifyRestoredDatabase({ databasePath: adminBackup, role: 'admin' }).ok, true);
  assert.equal(verify.verifyRestoredDatabase({ databasePath: guestBackup, role: 'guest' }).ok, true);

  // 7. Simulate damage / operator error in both live databases.
  runSql(adminPath, "DELETE FROM articles WHERE id = 'art-a1'; DELETE FROM vocabulary WHERE id = 'voc-2';");
  runSql(guestPath, "DELETE FROM articles WHERE id = 'guest-a1';");
  assert.equal(fixtures.snapshot(adminPath).counts.articles, 1);
  assert.equal(fixtures.snapshot(guestPath).counts.articles, 1);

  // 8. Restore each database with the real CLI.
  const adminRestore = runRestore(adminBackup, 'admin', adminPath, backupDir, ['--force']);
  assert.equal(adminRestore.status, 0, adminRestore.stderr);
  const guestRestore = runRestore(guestBackup, 'guest', guestPath, backupDir, ['--force']);
  assert.equal(guestRestore.status, 0, guestRestore.stderr);

  // 9. Re-verify both databases.
  const adminReport = verify.verifyRestoredDatabase({ databasePath: adminPath, role: 'admin' });
  const guestReport = verify.verifyRestoredDatabase({ databasePath: guestPath, role: 'guest' });
  assert.equal(adminReport.ok, true, JSON.stringify(adminReport.errors));
  assert.equal(guestReport.ok, true, JSON.stringify(guestReport.errors));

  // 10-11. Business data matches the baseline; associations and isolation hold.
  const adminRestored = fixtures.snapshot(adminPath);
  const guestRestored = fixtures.snapshot(guestPath);
  assert.deepEqual(adminRestored.counts, adminBaseline.counts);
  assert.deepEqual(adminRestored.articles, adminBaseline.articles);
  assert.deepEqual(adminRestored.blocks, adminBaseline.blocks);
  assert.deepEqual(adminRestored.vocabulary, adminBaseline.vocabulary);
  assert.deepEqual(adminRestored.thumbnailRefs, adminBaseline.thumbnailRefs);
  assert.deepEqual(guestRestored.counts, guestBaseline.counts);
  assert.deepEqual(guestRestored.articles, guestBaseline.articles);
  assert.deepEqual(guestRestored.blocks, guestBaseline.blocks);
  assert.deepEqual(guestRestored.thumbnailRefs, guestBaseline.thumbnailRefs);

  // No Admin article leaked into Guest or vice versa.
  assert.equal(adminRestored.articles.some((row) => row.id.startsWith('guest-')), false);
  assert.equal(guestRestored.articles.some((row) => row.id.startsWith('art-')), false);
});

// ---------------------------------------------------------------- R8-3b ---

test('R8-3b: a missing backup file is rejected and the target is untouched', () => {
  const directory = workspace('r8-3b');
  const target = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const before = fixtures.sha256(target);

  const result = runRestore(path.join(backupDir, 'admin-20260101T000000001Z.db'), 'admin', target, backupDir, ['--force']);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not exist/);
  assert.equal(fixtures.sha256(target), before);
});

// ---------------------------------------------------------------- R8-3c ---

test('R8-3c: a corrupt backup is rejected and the target is untouched', () => {
  const directory = workspace('r8-3c');
  const target = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const corrupt = path.join(backupDir, 'admin-20260101T000000001Z.db');
  fs.writeFileSync(corrupt, 'not a sqlite database, just bytes');
  const before = fixtures.sha256(target);

  const result = runRestore(corrupt, 'admin', target, backupDir, ['--force']);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a readable database|integrity_check/i);
  assert.equal(fixtures.sha256(target), before);
});

// ---------------------------------------------------------------- R8-3d ---

test('R8-3d: cross-labelled backups are refused in both directions', () => {
  const directory = workspace('r8-3d');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const guestAsAdmin = path.join(backupDir, 'guest-20260101T000000001Z.db');
  const adminAsGuest = path.join(backupDir, 'admin-20260101T000000001Z.db');
  fs.copyFileSync(guestPath, guestAsAdmin);
  fs.copyFileSync(adminPath, adminAsGuest);

  const adminBefore = fixtures.sha256(adminPath);
  const guestBefore = fixtures.sha256(guestPath);

  const intoAdmin = runRestore(guestAsAdmin, 'admin', adminPath, backupDir, ['--force']);
  assert.equal(intoAdmin.status, 1);
  assert.match(intoAdmin.stderr, /refusing to restore a "guest" backup into the "admin" database/);
  assert.equal(fixtures.sha256(adminPath), adminBefore);

  const intoGuest = runRestore(adminAsGuest, 'guest', guestPath, backupDir, ['--force']);
  assert.equal(intoGuest.status, 1);
  assert.match(intoGuest.stderr, /refusing to restore a "admin" backup into the "guest" database/);
  assert.equal(fixtures.sha256(guestPath), guestBefore);
});

// ---------------------------------------------------------------- R8-3e ---

test('R8-3e: restore is refused while the target application is listening', async () => {
  const directory = workspace('r8-3e');
  const target = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const source = path.join(backupDir, 'admin-20260101T000000001Z.db');
  fs.copyFileSync(target, source);
  const before = fixtures.sha256(target);

  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const result = runRestore(source, 'admin', target, backupDir, ['--port', String(port)]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /appears to be listening/);
    assert.equal(fixtures.sha256(target), before);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ---------------------------------------------------------------- R8-3f ---

test('R8-3f: a failure after replacement rolls back to the original database', () => {
  const directory = workspace('r8-3f');
  const target = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const source = path.join(backupDir, 'admin-20260101T000000001Z.db');
  // Backup carries 2 articles; damage the live copy so a successful restore
  // would be observable, then force a post-replace failure.
  fs.copyFileSync(target, source);
  runSql(target, "DELETE FROM articles WHERE id = 'art-a2';");
  assert.equal(fixtures.snapshot(target).counts.articles, 1);

  const result = runRestore(source, 'admin', target, backupDir, ['--force'], {
    NODE_ENV: 'test',
    DEEPREAD_RESTORE_TEST_FAIL_STAGE: 'after-replace',
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /simulated restore failure/);
  assert.equal(fixtures.snapshot(target).counts.articles, 1, 'the damaged original must be back in place');
  const leftovers = fs.readdirSync(directory).filter((name) => name.includes('.restore-') || name.includes('.displaced-'));
  assert.deepEqual(leftovers, []);
});

// ---------------------------------------------------------------- R8-3g ---

test('R8-3g: the safety snapshot captures the pre-restore data', () => {
  const directory = workspace('r8-3g');
  const target = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const source = path.join(backupDir, 'admin-20260101T000000001Z.db');
  fs.copyFileSync(target, source);

  // Pre-restore state: remove one article so the snapshot is distinguishable.
  runSql(target, "DELETE FROM articles WHERE id = 'art-a2';");

  const result = runRestore(source, 'admin', target, backupDir, ['--force']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /safety snapshot:/);

  const safetyDir = path.join(backupDir, 'safety');
  const snapshots = fs.readdirSync(safetyDir).filter((name) => /^pre-restore-\d{8}T\d{9}Z\.db$/.test(name));
  assert.equal(snapshots.length, 1);
  const safety = path.join(safetyDir, snapshots[0]);
  assert.equal(fixtures.snapshot(safety).counts.articles, 1, 'the snapshot must hold the pre-restore rows');
  assert.equal(fixtures.snapshot(target).counts.articles, 2, 'the target must hold the restored rows');
});

// ---------------------------------------------------------------- R8-3h ---

test('R8-3h: naming rules: an unprefixed filename is accepted, a wrong label is refused', () => {
  const directory = workspace('r8-3h');
  const target = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  // Documented limitation: restore.js only infers a label from admin-/guest-/app-
  // prefixes. An arbitrary filename is treated as operator-supplied and accepted.
  const custom = path.join(backupDir, 'my-custom-copy.db');
  fs.copyFileSync(target, custom);
  const customResult = runRestore(custom, 'admin', target, backupDir, ['--force']);
  assert.equal(customResult.status, 0, customResult.stderr);
  assert.match(customResult.stdout, /RESULT: OK/);

  // A file that carries the wrong label is always refused, regardless of path.
  const wrongLabel = path.join(backupDir, 'guest-manual.db');
  fs.copyFileSync(target, wrongLabel);
  const wrongResult = runRestore(wrongLabel, 'admin', target, backupDir, ['--force']);
  assert.equal(wrongResult.status, 1);
  assert.match(wrongResult.stderr, /refusing to restore a "guest" backup into the "admin" database/);
});

// ---------------------------------------------------------------- R8-3i ---

test('R8-3i: the drill leaves no temporary or displaced files behind', () => {
  const directory = workspace('r8-3i');
  const target = fixtures.createAdminDatabase(path.join(directory, 'app.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const source = path.join(backupDir, 'admin-20260101T000000001Z.db');
  fs.copyFileSync(target, source);

  runRestore(source, 'admin', target, backupDir, ['--force']);

  const leftovers = fs.readdirSync(directory)
    .filter((name) => name.includes('.restore-') || name.includes('.displaced-') || name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
  assert.equal(fs.existsSync(path.join(backupDir, 'safety')), true);
});
