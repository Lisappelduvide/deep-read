'use strict';

/**
 * Stage 03 batch 2 directed tests: R3 (restore path hardening) and
 * R4 (backup mechanism completion).
 *
 * Every test runs inside its own temporary directory. The scripts read their
 * paths from the environment, so the sentinel values below are installed BEFORE
 * the modules are required (backend/.env is loaded at require time and must
 * never leak a real database path into this process).
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { after, test } = require('node:test');
const Database = require('better-sqlite3');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'deepread-backup-'));
const SENTINEL = path.join(ROOT, 'sentinel-never-used');

process.env.DATABASE_PATH = path.join(SENTINEL, 'app.db');
process.env.GUEST_DATABASE_PATH = path.join(SENTINEL, 'guest.db');
process.env.BACKUP_DIR = path.join(SENTINEL, 'backups');

const backup = require('../scripts/backup.js');
const restore = require('../scripts/restore.js');

const IS_POSIX = process.platform !== 'win32';
const PERIODIC_NAME = /^(admin|guest)-\d{8}T\d{9}Z\.db$/;

// ---------------------------------------------------------------- helpers ---

function workspace(label) {
  const directory = path.join(ROOT, label);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

function schema({ legacy = false, omit = [] } = {}) {
  const statements = {
    auth_users:
      "CREATE TABLE auth_users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, role TEXT NOT NULL DEFAULT 'guest', is_active INTEGER NOT NULL DEFAULT 1)",
    articles: `CREATE TABLE articles (id TEXT PRIMARY KEY, title TEXT NOT NULL${legacy ? '' : ', user_id TEXT'})`,
    article_blocks:
      'CREATE TABLE article_blocks (id TEXT PRIMARY KEY, article_id TEXT NOT NULL, type TEXT NOT NULL, content TEXT)',
    vocabulary: 'CREATE TABLE vocabulary (id TEXT PRIMARY KEY, word TEXT NOT NULL)',
  };
  return Object.entries(statements)
    .filter(([table]) => !omit.includes(table))
    .map(([, sql]) => `${sql};`)
    .join('\n');
}

function createDatabase(filePath, { articles = 1, legacy = false, omit = [], wal = false } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const connection = new Database(filePath);
  try {
    if (wal) connection.pragma('journal_mode = WAL');
    connection.exec(schema({ legacy, omit }));
    connection
      .prepare('INSERT INTO auth_users (id, username, role, is_active) VALUES (?, ?, ?, 1)')
      .run('user-1', 'owner', 'administrator');
    const insertArticle = connection.prepare(
      `INSERT INTO articles (id, title${legacy ? '' : ', user_id'}) VALUES (?, ?${legacy ? '' : ', ?'})`,
    );
    for (let index = 0; index < articles; index += 1) {
      if (legacy) insertArticle.run(`article-${index}`, `Article ${index}`);
      else insertArticle.run(`article-${index}`, `Article ${index}`, 'user-1');
    }
    if (!omit.includes('vocabulary')) {
      connection.prepare('INSERT INTO vocabulary (id, word) VALUES (?, ?)').run('word-1', 'hello');
    }
  } finally {
    connection.close();
  }
  return filePath;
}

function articleCount(filePath) {
  const connection = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    return connection.prepare('SELECT COUNT(*) AS n FROM articles').get().n;
  } finally {
    connection.close();
  }
}

function hash(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function entries(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).sort();
}

function modeOf(target) {
  return fs.statSync(target).mode & 0o777;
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

function runBackupScript(env) {
  return spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'backup.js')], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// ---------------------------------------------------------------- R4 tests ---

test('R4-1: backup writes one integrity-verified file per database', async () => {
  const directory = workspace('r4-1');
  const adminPath = createDatabase(path.join(directory, 'app.db'), { articles: 2 });
  const guestPath = createDatabase(path.join(directory, 'guest.db'), { articles: 5 });
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const adminResult = await backup.backupDatabase('admin', adminPath, backupDir);
  const guestResult = await backup.backupDatabase('guest', guestPath, backupDir);

  assert.match(path.basename(adminResult.destination), PERIODIC_NAME);
  assert.match(path.basename(guestResult.destination), PERIODIC_NAME);
  assert.equal(path.basename(adminResult.destination).startsWith('admin-'), true);
  assert.equal(path.basename(guestResult.destination).startsWith('guest-'), true);
  assert.equal(adminResult.integrity, 'ok');
  assert.equal(guestResult.integrity, 'ok');
  assert.equal(articleCount(adminResult.destination), 2);
  assert.equal(articleCount(guestResult.destination), 5);
  assert.ok(adminResult.size > 0 && guestResult.size > 0);
});

test('R4-2: backup stamps are millisecond-precise and unique per database', async () => {
  const directory = workspace('r4-2');
  const adminPath = createDatabase(path.join(directory, 'app.db'), { articles: 1 });
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const first = await backup.backupDatabase('admin', adminPath, backupDir);
  const second = await backup.backupDatabase('admin', adminPath, backupDir);

  assert.notEqual(first.destination, second.destination);
  assert.equal(entries(backupDir).length, 2);
  // Collision suffix must not be silently pruned later as a periodic backup.
  assert.match(path.basename(first.destination), PERIODIC_NAME);
});

test('R4-3: backup never mutates the source database', async () => {
  const directory = workspace('r4-3');
  const adminPath = createDatabase(path.join(directory, 'app.db'), { articles: 3, wal: true });
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const before = hash(adminPath);

  await backup.backupDatabase('admin', adminPath, backupDir);

  assert.equal(hash(adminPath), before);
  assert.equal(articleCount(adminPath), 3);
});

test('R4-4: corrupt source is rejected and leaves no partial backup', async () => {
  const directory = workspace('r4-4');
  const corruptPath = path.join(directory, 'corrupt.db');
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(corruptPath, 'this is definitely not a sqlite database');

  await assert.rejects(
    () => backup.backupDatabase('admin', corruptPath, backupDir),
    /not a readable database|integrity_check/i,
  );
  assert.deepEqual(entries(backupDir), []);
});

test('R4-5: missing source database fails that database only', async () => {
  const directory = workspace('r4-5');
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  await assert.rejects(
    () => backup.backupDatabase('guest', path.join(directory, 'absent.db'), backupDir),
    /does not exist/,
  );
  assert.deepEqual(entries(backupDir), []);
});

test('R4-6: retention keeps the newest N periodic backups per database', () => {
  const backupDir = workspace('r4-6');
  const stamps = ['20260101T000000001Z', '20260102T000000001Z', '20260103T000000001Z'];
  for (const stamp of stamps) {
    fs.writeFileSync(path.join(backupDir, `admin-${stamp}.db`), 'x');
    fs.writeFileSync(path.join(backupDir, `guest-${stamp}.db`), 'x');
  }

  const removed = backup.pruneBackups(backupDir, 2);

  assert.equal(removed.length, 2);
  assert.deepEqual(entries(backupDir), [
    'admin-20260102T000000001Z.db',
    'admin-20260103T000000001Z.db',
    'guest-20260102T000000001Z.db',
    'guest-20260103T000000001Z.db',
  ]);
});

test('R4-7: retention never deletes safety snapshots or legacy backups', () => {
  const backupDir = workspace('r4-7');
  const protectedFiles = [
    'pre-restore-20260101T000000001Z.db',
    'pre-import-20260101T000000001Z.db',
    'app-20250101T000000001Z.db',
    'app-pre-import-20250101T000000001Z.db',
  ];
  for (const name of protectedFiles) fs.writeFileSync(path.join(backupDir, name), 'x');
  for (const stamp of ['20260101T000000001Z', '20260102T000000001Z']) {
    fs.writeFileSync(path.join(backupDir, `admin-${stamp}.db`), 'x');
  }

  const removed = backup.pruneBackups(backupDir, 1);

  assert.equal(removed.length, 1);
  for (const name of protectedFiles) {
    assert.ok(fs.existsSync(path.join(backupDir, name)), `${name} must survive retention`);
  }
  assert.deepEqual(entries(backupDir).filter((name) => name.startsWith('admin-')), [
    'admin-20260102T000000001Z.db',
  ]);
});

test('R4-8: retention 0 disables pruning entirely', () => {
  const backupDir = workspace('r4-8');
  fs.writeFileSync(path.join(backupDir, 'admin-20260101T000000001Z.db'), 'x');
  fs.writeFileSync(path.join(backupDir, 'admin-20260102T000000001Z.db'), 'x');

  assert.deepEqual(backup.pruneBackups(backupDir, 0), []);
  assert.equal(entries(backupDir).length, 2);
});

test('R4-9: invalid BACKUP_RETENTION is rejected instead of guessed', () => {
  const original = process.env.BACKUP_RETENTION;
  try {
    delete process.env.BACKUP_RETENTION;
    assert.equal(backup.parseRetention(), 30);
    process.env.BACKUP_RETENTION = '7';
    assert.equal(backup.parseRetention(), 7);
    process.env.BACKUP_RETENTION = '0';
    assert.equal(backup.parseRetention(), 0);
    for (const bad of ['abc', '-1', '1.5']) {
      process.env.BACKUP_RETENTION = bad;
      assert.throws(() => backup.parseRetention(), /non-negative integer/);
    }
  } finally {
    if (original === undefined) delete process.env.BACKUP_RETENTION;
    else process.env.BACKUP_RETENTION = original;
  }
});

test('R4-10: admin and guest paths must differ', () => {
  const original = {
    admin: process.env.DATABASE_PATH,
    guest: process.env.GUEST_DATABASE_PATH,
  };
  try {
    process.env.DATABASE_PATH = path.join(ROOT, 'same.db');
    process.env.GUEST_DATABASE_PATH = path.join(ROOT, 'same.db');
    assert.throws(() => backup.resolveDatabasePaths(), /must be different/);
  } finally {
    process.env.DATABASE_PATH = original.admin;
    process.env.GUEST_DATABASE_PATH = original.guest;
  }
});

test('R4-11: end-to-end run reports OK and exits 0', () => {
  const directory = workspace('r4-11');
  const adminPath = createDatabase(path.join(directory, 'app.db'), { articles: 2 });
  const guestPath = createDatabase(path.join(directory, 'guest.db'), { articles: 4 });
  const backupDir = path.join(directory, 'backups');

  const result = runBackupScript({
    DATABASE_PATH: adminPath,
    GUEST_DATABASE_PATH: guestPath,
    BACKUP_DIR: backupDir,
    BACKUP_RETENTION: '5',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /RESULT: OK/);
  const files = entries(backupDir);
  assert.equal(files.filter((name) => name.startsWith('admin-')).length, 1);
  assert.equal(files.filter((name) => name.startsWith('guest-')).length, 1);
});

test('R4-12: end-to-end run with a missing guest database exits non-zero and never claims success', () => {
  const directory = workspace('r4-12');
  const adminPath = createDatabase(path.join(directory, 'app.db'), { articles: 2 });
  const backupDir = path.join(directory, 'backups');

  const result = runBackupScript({
    DATABASE_PATH: adminPath,
    GUEST_DATABASE_PATH: path.join(directory, 'absent.db'),
    BACKUP_DIR: backupDir,
    BACKUP_RETENTION: '5',
  });

  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /RESULT: OK/);
  assert.match(result.stderr, /RESULT: FAILED/);
  assert.match(result.stderr, /guest FAILED/);
});

test('R4-13: backup files and directories are owner-only (POSIX)', { skip: !IS_POSIX }, async () => {
  const directory = workspace('r4-13');
  const adminPath = createDatabase(path.join(directory, 'app.db'), { articles: 1 });
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });

  const result = await backup.backupDatabase('admin', adminPath, backupDir);

  assert.equal(modeOf(result.destination), 0o600);
  assert.equal(modeOf(backupDir), 0o700);
  // The module must fail closed for everything it creates.
  assert.equal(process.umask(), 0o077);
});

// ---------------------------------------------------------------- R3 tests ---

test('R3-1: restore replaces the target and keeps a safety snapshot', async () => {
  const directory = workspace('r3-1');
  const backupDir = path.join(directory, 'backups');
  const source = createDatabase(path.join(backupDir, 'admin-20260101T000000001Z.db'), { articles: 7 });
  const target = createDatabase(path.join(directory, 'app.db'), { articles: 1 });

  const result = await restore.restoreDatabase({
    source,
    target: 'admin',
    databasePath: target,
    backupDir,
    force: true,
  });

  assert.equal(articleCount(target), 7);
  assert.equal(result.health, 'skipped');
  assert.ok(result.safetySnapshot, 'a safety snapshot must be reported');
  assert.ok(fs.existsSync(result.safetySnapshot));
  assert.match(path.basename(result.safetySnapshot), /^pre-restore-\d{8}T\d{9}Z\.db$/);
  assert.equal(articleCount(result.safetySnapshot), 1);
  assert.deepEqual(
    entries(path.dirname(target)).filter((name) => name.includes('.restore-') || name.includes('.displaced-')),
    [],
  );
});

test('R3-2: restore refuses to run while the application is listening', async () => {
  const directory = workspace('r3-2');
  const backupDir = path.join(directory, 'backups');
  const source = createDatabase(path.join(backupDir, 'admin-20260101T000000001Z.db'), { articles: 9 });
  const target = createDatabase(path.join(directory, 'app.db'), { articles: 1 });
  const before = hash(target);

  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    await assert.rejects(
      () => restore.restoreDatabase({ source, target: 'admin', databasePath: target, backupDir, port }),
      /appears to be listening/,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  assert.equal(hash(target), before);
  assert.equal(fs.existsSync(path.join(backupDir, 'safety')), false);
});

test('R3-3: corrupt backup is rejected before the target is touched', async () => {
  const directory = workspace('r3-3');
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const source = path.join(backupDir, 'admin-20260101T000000001Z.db');
  fs.writeFileSync(source, 'garbage bytes that are not sqlite');
  const target = createDatabase(path.join(directory, 'app.db'), { articles: 1 });
  const before = hash(target);

  await assert.rejects(
    () => restore.restoreDatabase({ source, target: 'admin', databasePath: target, backupDir, force: true }),
    /not a readable database|integrity_check/i,
  );

  assert.equal(hash(target), before);
  assert.equal(entries(path.dirname(target)).filter((name) => name.includes('.restore-')).length, 0);
});

test('R3-4: backup missing a core table is rejected', async () => {
  const directory = workspace('r3-4');
  const backupDir = path.join(directory, 'backups');
  const source = createDatabase(path.join(backupDir, 'admin-20260101T000000001Z.db'), {
    articles: 1,
    omit: ['vocabulary'],
  });
  const target = createDatabase(path.join(directory, 'app.db'), { articles: 1 });
  const before = hash(target);

  await assert.rejects(
    () => restore.restoreDatabase({ source, target: 'admin', databasePath: target, backupDir, force: true }),
    /missing required table: vocabulary/,
  );
  assert.equal(hash(target), before);
});

test('R3-5: pre-migration backup requires an explicit opt-in for the admin database', async () => {
  const directory = workspace('r3-5');
  const backupDir = path.join(directory, 'backups');
  const legacy = createDatabase(path.join(backupDir, 'admin-20250101T000000001Z.db'), {
    articles: 2,
    legacy: true,
  });
  const target = createDatabase(path.join(directory, 'app.db'), { articles: 1 });

  await assert.rejects(
    () => restore.restoreDatabase({ source: legacy, target: 'admin', databasePath: target, backupDir, force: true }),
    /user_id is missing/,
  );
  assert.equal(articleCount(target), 1);

  const result = await restore.restoreDatabase({
    source: legacy,
    target: 'admin',
    databasePath: target,
    backupDir,
    force: true,
    allowLegacySchema: true,
  });
  assert.equal(articleCount(target), 2);
  assert.ok(result.safetySnapshot);
});

test('R3-6: failure after replacement rolls back to the original database', async () => {
  const directory = workspace('r3-6');
  const backupDir = path.join(directory, 'backups');
  const source = createDatabase(path.join(backupDir, 'admin-20260101T000000001Z.db'), { articles: 6 });
  const target = createDatabase(path.join(directory, 'app.db'), { articles: 2 });

  const previousStage = process.env.DEEPREAD_RESTORE_TEST_FAIL_STAGE;
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  process.env.DEEPREAD_RESTORE_TEST_FAIL_STAGE = 'after-replace';
  try {
    await assert.rejects(
      () => restore.restoreDatabase({ source, target: 'admin', databasePath: target, backupDir, force: true }),
      /simulated restore failure/,
    );
  } finally {
    if (previousStage === undefined) delete process.env.DEEPREAD_RESTORE_TEST_FAIL_STAGE;
    else process.env.DEEPREAD_RESTORE_TEST_FAIL_STAGE = previousStage;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }

  assert.equal(articleCount(target), 2, 'the original database must be back in place');
  assert.deepEqual(
    entries(path.dirname(target)).filter((name) => name.includes('.restore-') || name.includes('.displaced-')),
    [],
  );
});

test('R3-7: a labelled backup may not be restored into the other database', async () => {
  const directory = workspace('r3-7');
  const backupDir = path.join(directory, 'backups');
  const guestBackup = createDatabase(path.join(backupDir, 'guest-20260101T000000001Z.db'), { articles: 3 });
  const target = createDatabase(path.join(directory, 'app.db'), { articles: 1 });
  const before = hash(target);

  await assert.rejects(
    () => restore.restoreDatabase({ source: guestBackup, target: 'admin', databasePath: target, backupDir, force: true }),
    /refusing to restore a "guest" backup into the "admin" database/,
  );
  assert.equal(hash(target), before);
});

test('R3-8: stale WAL/SHM sidecars are removed after a restore', async () => {
  const directory = workspace('r3-8');
  const backupDir = path.join(directory, 'backups');
  const source = createDatabase(path.join(backupDir, 'admin-20260101T000000001Z.db'), { articles: 4 });
  const target = createDatabase(path.join(directory, 'app.db'), { articles: 1 });
  // Empty sidecars are inert for SQLite but must still be cleaned up.
  fs.writeFileSync(`${target}-wal`, '');
  fs.writeFileSync(`${target}-shm`, '');

  await restore.restoreDatabase({ source, target: 'admin', databasePath: target, backupDir, force: true });

  assert.equal(fs.existsSync(`${target}-wal`), false);
  assert.equal(fs.existsSync(`${target}-shm`), false);
  assert.equal(articleCount(target), 4);
});

test('R3-9: restoring onto the source file itself is refused', async () => {
  const directory = workspace('r3-9');
  const backupDir = path.join(directory, 'backups');
  const target = createDatabase(path.join(directory, 'app.db'), { articles: 1 });

  await assert.rejects(
    () => restore.restoreDatabase({ source: target, target: 'admin', databasePath: target, backupDir, force: true }),
    /must be different files/,
  );
});

test('R3-10: restore into a fresh path creates the database without a safety snapshot', async () => {
  const directory = workspace('r3-10');
  const backupDir = path.join(directory, 'backups');
  const source = createDatabase(path.join(backupDir, 'admin-20260101T000000001Z.db'), { articles: 5 });
  const target = path.join(directory, 'fresh', 'app.db');

  const result = await restore.restoreDatabase({
    source,
    target: 'admin',
    databasePath: target,
    backupDir,
    force: true,
  });

  assert.equal(result.safetySnapshot, null);
  assert.equal(articleCount(target), 5);
});

test('R3-11: safety snapshot directory and files are owner-only (POSIX)', { skip: !IS_POSIX }, async () => {
  const directory = workspace('r3-11');
  const backupDir = path.join(directory, 'backups');
  const source = createDatabase(path.join(backupDir, 'admin-20260101T000000001Z.db'), { articles: 3 });
  const target = createDatabase(path.join(directory, 'app.db'), { articles: 1 });

  const result = await restore.restoreDatabase({
    source,
    target: 'admin',
    databasePath: target,
    backupDir,
    force: true,
  });

  const safetyDirectory = path.dirname(result.safetySnapshot);
  assert.equal(modeOf(safetyDirectory), 0o700);
  assert.equal(modeOf(result.safetySnapshot), 0o600);
});

test('R3-12: argument parsing maps flags to restore options', () => {
  const args = restore.parseArguments([
    '/tmp/backup.db',
    '--target',
    'guest',
    '--force',
    '--port',
    '4100',
    '--allow-legacy-schema',
  ]);
  assert.equal(args.source, '/tmp/backup.db');
  assert.equal(args.target, 'guest');
  assert.equal(args.force, true);
  assert.equal(args.port, '4100');
  assert.equal(args.allowLegacySchema, true);
  assert.throws(() => restore.parseArguments(['/tmp/x.db', '--target', 'nope']), /must be "admin" or "guest"/);
});
