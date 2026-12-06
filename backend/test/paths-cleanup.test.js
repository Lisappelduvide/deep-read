'use strict';

/**
 * Stage 03 batch 3 directed tests for R6: path consistency and temporary
 * upload cleanup. All paths are inside an OS temp directory; no real database,
 * upload or .env file is read or written.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { after, test } = require('node:test');
const Database = require('better-sqlite3');

const BACKEND_DIR = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(BACKEND_DIR, '..');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'deepread-r6-'));

const paths = require('../paths.js');
const cleanup = require('../cleanupUploads.js');

function workspace(label) {
  const directory = path.join(ROOT, label);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

function seedDatabase(filePath) {
  const connection = new Database(filePath);
  connection.exec(`
    CREATE TABLE articles (id TEXT PRIMARY KEY, content TEXT);
    CREATE TABLE article_blocks (id TEXT PRIMARY KEY, article_id TEXT, content TEXT, thumbnail TEXT);
  `);
  connection.close();
}

function touch(relativePath, ageHours = 72) {
  const absolute = path.join(ROOT, relativePath);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, 'image-bytes');
  const older = Date.now() - ageHours * 60 * 60 * 1000;
  fs.utimesSync(absolute, older / 1000, older / 1000);
  return absolute;
}

function addReference(databasePath, url) {
  const connection = new Database(databasePath);
  connection.prepare('INSERT INTO article_blocks (id, article_id, content, thumbnail) VALUES (?, ?, ?, NULL)')
    .run(`b-${Date.now()}-${Math.random()}`, 'a1', url);
  connection.close();
}

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// ------------------------------------------------------------------ R6-1 ---

test('R6-1a: identical and dot-dot paths are rejected before opening a database', () => {
  const directory = workspace('r6-1a');
  const shared = path.join(directory, 'app.db');
  seedDatabase(shared);

  assert.doesNotThrow(() => paths.assertDistinctDatabasePaths(shared, path.join(directory, 'guest.db')));
  assert.throws(
    () => paths.assertDistinctDatabasePaths(shared, shared),
    /resolve to the same file/,
  );
  assert.throws(
    () => paths.assertDistinctDatabasePaths(shared, path.join(directory, 'sub', '..', 'app.db')),
    /resolve to the same file/,
  );
  assert.equal(paths.physicalPath(path.join(directory, 'sub', '..', 'app.db')), paths.physicalPath(shared));
});

test('R6-1b: hard links to one physical file are rejected', () => {
  const directory = workspace('r6-1b');
  const first = path.join(directory, 'first.db');
  const second = path.join(directory, 'second.db');
  seedDatabase(first);
  try {
    fs.linkSync(first, second);
  } catch (error) {
    if (['EPERM', 'EOPNOTSUPP', 'EXDEV'].includes(error.code)) return; // platform limitation
    throw error;
  }
  assert.throws(
    () => paths.assertDistinctDatabasePaths(first, second),
    /resolve to the same file/,
  );
});

test('R6-1c: symlinked directory resolving to the same file is rejected', () => {
  const directory = workspace('r6-1c');
  const real = path.join(directory, 'real');
  fs.mkdirSync(real, { recursive: true });
  seedDatabase(path.join(real, 'app.db'));
  const link = path.join(directory, 'alias');
  try {
    fs.symlinkSync(real, link, 'dir');
  } catch (error) {
    if (['EPERM', 'EOPNOTSUPP'].includes(error.code)) return; // platform limitation
    throw error;
  }
  assert.throws(
    () => paths.assertDistinctDatabasePaths(path.join(real, 'app.db'), path.join(link, 'app.db')),
    /resolve to the same file/,
  );
});

test('R6-1d: startup refuses equal paths and does not leak configured values', () => {
  const directory = workspace('r6-1d');
  const shared = path.join(directory, 'shared.db');
  const result = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(BACKEND_DIR, 'db.js'))})`], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_PATH: shared,
      GUEST_DATABASE_PATH: path.join(directory, '.', 'shared.db'),
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /resolve to the same file/);
  assert.doesNotMatch(result.stderr, new RegExp(shared.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(fs.existsSync(shared), false, 'no database may be opened before the check');
});

test('R6-1e: Windows case folding is applied only on case-insensitive hosts', () => {
  const directory = workspace('r6-1e');
  const first = path.join(directory, 'app.db');
  const second = path.join(directory, 'APP.DB');
  if (process.platform === 'win32') {
    assert.throws(() => paths.assertDistinctDatabasePaths(first, second), /resolve to the same file/);
  } else {
    assert.doesNotThrow(() => paths.assertDistinctDatabasePaths(first, second));
  }
});

// ------------------------------------------------------------------ R6-2 ---

test('R6-2a: uploads resolver honours UPLOADS_PATH and keeps a local default', () => {
  const original = process.env.UPLOADS_PATH;
  try {
    process.env.UPLOADS_PATH = path.join(ROOT, 'custom-uploads');
    assert.equal(paths.resolveUploadsBase(), path.resolve(process.env.UPLOADS_PATH));
    delete process.env.UPLOADS_PATH;
    assert.equal(paths.resolveUploadsBase(), path.join(PROJECT_ROOT, 'uploads'));
  } finally {
    if (original === undefined) delete process.env.UPLOADS_PATH;
    else process.env.UPLOADS_PATH = original;
  }
});

test('R6-2b: production configs declare UPLOADS_PATH once and consistently', () => {
  const example = fs.readFileSync(path.join(PROJECT_ROOT, '.env.example'), 'utf8');
  const ecosystem = fs.readFileSync(path.join(PROJECT_ROOT, 'deploy', 'ecosystem.config.cjs'), 'utf8');
  const install = fs.readFileSync(path.join(PROJECT_ROOT, 'deploy', 'install.sh'), 'utf8');
  assert.match(example, /^UPLOADS_PATH=\/data\/deepread\/uploads$/m);
  assert.match(ecosystem, /UPLOADS_PATH: '\/data\/deepread\/uploads'/);
  assert.match(install, /UPLOADS_PATH=\/data\/deepread\/uploads/);
});

// ------------------------------------------------------------------ R6-3 ---

function setupCleanup(label) {
  const directory = workspace(label);
  const uploads = path.join(directory, 'uploads');
  const adminDb = path.join(directory, 'app.db');
  const guestDb = path.join(directory, 'guest.db');
  seedDatabase(adminDb);
  seedDatabase(guestDb);
  return { directory, uploads, adminDb, guestDb };
}

function runCleanup(ctx, options = {}) {
  return cleanup.cleanupTempUploads({
    uploadsPath: ctx.uploads,
    databasePaths: [ctx.adminDb, ctx.guestDb],
    ttlHours: 24,
    ...options,
  });
}

test('R6-3a: user, guest and legacy temp directories are all discovered', () => {
  const ctx = setupCleanup('r6-3a');
  const userTemp = path.join(ctx.uploads, 'users', 'u1', 'temp');
  const guestTemp = path.join(ctx.uploads, 'guest', 'g1', 'temp');
  const legacyTemp = path.join(ctx.uploads, 'temp');
  for (const directory of [userTemp, guestTemp, legacyTemp]) fs.mkdirSync(directory, { recursive: true });
  const discovered = cleanup.tempDirectories(ctx.uploads).map((entry) => path.resolve(entry));
  for (const directory of [userTemp, guestTemp, legacyTemp]) {
    assert.ok(discovered.includes(path.resolve(directory)), `${directory} must be scanned`);
  }
});

test('R6-3b: expired user and guest temp files are cleaned', () => {
  const ctx = setupCleanup('r6-3b');
  const userFile = touch(path.relative(ROOT, path.join(ctx.uploads, 'users', 'u1', 'temp', 'old.webp')));
  const guestFile = touch(path.relative(ROOT, path.join(ctx.uploads, 'guest', 'g1', 'temp', 'old-guest.webp')));
  const legacyFile = touch(path.relative(ROOT, path.join(ctx.uploads, 'temp', 'legacy.webp')));

  const stats = runCleanup(ctx);

  assert.equal(stats.deleted, 3);
  assert.equal(stats.scanned, 3);
  assert.equal(fs.existsSync(userFile), false);
  assert.equal(fs.existsSync(guestFile), false);
  assert.equal(fs.existsSync(legacyFile), false);
});

test('R6-3c: files referenced by either database are never deleted', () => {
  const ctx = setupCleanup('r6-3c');
  const userFile = touch(path.relative(ROOT, path.join(ctx.uploads, 'users', 'u1', 'temp', 'used.webp')));
  const guestFile = touch(path.relative(ROOT, path.join(ctx.uploads, 'guest', 'g1', 'temp', 'used-guest.webp')));
  addReference(ctx.adminDb, '/api/media/users/u1/temp/used.webp');
  addReference(ctx.guestDb, '/api/media/guest/g1/temp/used-guest.webp');

  const stats = runCleanup(ctx);

  assert.equal(stats.deleted, 0);
  assert.equal(stats.skippedReferenced, 2);
  assert.equal(fs.existsSync(userFile), true);
  assert.equal(fs.existsSync(guestFile), true);
});

test('R6-3d: files inside the retention window are kept', () => {
  const ctx = setupCleanup('r6-3d');
  const recent = touch(path.relative(ROOT, path.join(ctx.uploads, 'users', 'u1', 'temp', 'fresh.webp')), 1);

  const stats = runCleanup(ctx);

  assert.equal(stats.deleted, 0);
  assert.equal(stats.skippedRecent, 1);
  assert.equal(fs.existsSync(recent), true);
});

test('R6-3e: dry-run reports candidates without changing the filesystem', () => {
  const ctx = setupCleanup('r6-3e');
  const file = touch(path.relative(ROOT, path.join(ctx.uploads, 'users', 'u1', 'temp', 'dry.webp')));

  const stats = runCleanup(ctx, { dryRun: true });

  assert.equal(stats.dryRun, true);
  assert.equal(stats.wouldDelete, 1);
  assert.equal(stats.deleted, 0);
  assert.equal(fs.existsSync(file), true);
});

test('R6-3f: one failed deletion does not stop other files', () => {
  const ctx = setupCleanup('r6-3f');
  const locked = touch(path.relative(ROOT, path.join(ctx.uploads, 'users', 'u1', 'temp', 'locked.webp')));
  const normal = touch(path.relative(ROOT, path.join(ctx.uploads, 'guest', 'g1', 'temp', 'normal.webp')));
  const original = fs.unlinkSync;
  fs.unlinkSync = (target) => {
    if (path.resolve(target) === path.resolve(locked)) {
      throw Object.assign(new Error('simulated lock'), { code: 'EBUSY' });
    }
    return original(target);
  };
  let stats;
  try {
    stats = runCleanup(ctx);
  } finally {
    fs.unlinkSync = original;
  }

  assert.equal(stats.failed, 1);
  assert.equal(stats.deleted, 1);
  assert.equal(fs.existsSync(locked), true);
  assert.equal(fs.existsSync(normal), false);
});

test('R6-3g: symlinks are not followed and paths outside uploads are skipped', () => {
  const ctx = setupCleanup('r6-3g');
  const tempDirectory = path.join(ctx.uploads, 'users', 'u1', 'temp');
  fs.mkdirSync(tempDirectory, { recursive: true });
  const outside = touch(path.relative(ROOT, path.join(ctx.directory, 'outside.webp')));
  try {
    fs.symlinkSync(outside, path.join(tempDirectory, 'link.webp'), 'file');
  } catch (error) {
    if (['EPERM', 'EOPNOTSUPP'].includes(error.code)) return; // platform limitation
    throw error;
  }
  const stats = runCleanup(ctx);
  assert.equal(stats.scanned, 0, 'symlinks must not be treated as files');
  assert.equal(fs.existsSync(outside), true);
});

test('R6-3h: CLI supports --dry-run and rejects unknown options', () => {
  assert.deepEqual(cleanup.parseArguments(['--dry-run', '--ttl-hours', '48']), {
    dryRun: true,
    ttlHours: '48',
  });
  assert.throws(() => cleanup.parseArguments(['--delete-everything']), /Unknown option/);
});

// ------------------------------------------------------------------ R6-4 ---

test('R6-4: independent cleanup timer is installed and separated from backup', () => {
  const deploy = path.join(PROJECT_ROOT, 'deploy');
  const service = fs.readFileSync(path.join(deploy, 'deepread-cleanup.service'), 'utf8');
  const timer = fs.readFileSync(path.join(deploy, 'deepread-cleanup.timer'), 'utf8');
  const install = fs.readFileSync(path.join(deploy, 'install.sh'), 'utf8');
  const update = fs.readFileSync(path.join(deploy, 'update.sh'), 'utf8');

  assert.match(timer, /OnCalendar=\*-\*-\* 03:30:00/);
  assert.match(timer, /Unit=deepread-cleanup\.service/);
  assert.match(service, /ExecStart=\/usr\/bin\/node \/opt\/deepread\/app\/backend\/cleanupUploads\.js/);
  assert.match(service, /User=ubuntu/);
  assert.match(service, /UMask=0077/);
  assert.match(install, /systemctl enable deepread-cleanup\.timer/);
  assert.doesNotMatch(install, /systemctl disable deepread-cleanup\.timer/);
  assert.doesNotMatch(update, /systemctl (disable|stop).*deepread-cleanup/);
  assert.doesNotMatch(service, /backup-db\.js/);
});
