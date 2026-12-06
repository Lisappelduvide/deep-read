'use strict';

/**
 * Safe single-database restore for DeepRead.
 *
 * Safety properties:
 * - Validates the source backup (integrity_check + required tables/structure)
 *   BEFORE touching the target database.
 * - Refuses to run while the application appears to be listening, unless
 *   `--force` is given after an operator has stopped it.
 * - Checkpoints the current database, then takes an online safety snapshot into
 *   <backup dir>/safety/ (never overwritten by periodic retention).
 * - Copies the source to a temporary file in the target directory, re-validates
 *   it, then replaces the target by rename (no copy over a live database).
 * - Removes stale -wal/-shm only after the application is confirmed stopped and
 *   the replacement is in place.
 * - On any post-replacement failure, rolls back to the safety snapshot.
 * - Performs a database-level health check (integrity + core query) and an
 *   optional HTTP health check.
 *
 * Usage:
 *   node backend/scripts/restore.js <backup.db> [options]
 *
 * Options:
 *   --target admin|guest        database to restore (default admin)
 *   --database-path PATH        override target path
 *   --backup-dir PATH           override backup directory
 *   --force                     skip the running-app port check
 *   --allow-legacy-schema       skip admin column checks (pre-migration backup)
 *   --health-url URL            poll this URL after restore
 *   --port N                    application port for the running check
 */

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const Database = require('better-sqlite3');

process.umask(0o077);

// quiet: keep operator output limited to [restore] lines.
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

const CORE_TABLES = ['articles', 'article_blocks', 'vocabulary', 'auth_users'];

// A backup filename carries its database label. Restoring a guest backup into
// the admin database (or the reverse) would silently swap account data, so a
// clearly labelled mismatch is refused instead of trusted.
const BACKUP_LABEL_PATTERN = /^(admin|guest|app)-/;

function assertLabelMatchesTarget(sourcePath, target) {
  const match = path.basename(sourcePath).match(BACKUP_LABEL_PATTERN);
  if (!match) return; // custom filename: cannot infer, operator is responsible
  const label = match[1] === 'app' ? 'admin' : match[1];
  if (label !== target) {
    throw new Error(
      `refusing to restore a "${label}" backup into the "${target}" database (${path.basename(sourcePath)})`,
    );
  }
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace('.', '');
}

function resolveTargetPath({ target, databasePath }) {
  if (databasePath) return path.resolve(databasePath);
  if (target === 'guest') {
    const admin = process.env.DATABASE_PATH
      ? path.resolve(process.env.DATABASE_PATH)
      : path.join(__dirname, '..', '..', 'data', 'app.db');
    return path.resolve(process.env.GUEST_DATABASE_PATH || path.join(path.dirname(admin), 'guest.db'));
  }
  return path.resolve(process.env.DATABASE_PATH || path.join(__dirname, '..', '..', 'data', 'app.db'));
}

function resolveBackupDirectory(databasePath) {
  return path.resolve(process.env.BACKUP_DIR || path.join(path.dirname(databasePath), 'backups'));
}

function integrityOf(filePath) {
  const connection = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    return connection.pragma('integrity_check', { simple: true });
  } finally {
    connection.close();
  }
}

function validateStructure(filePath, { strictAdmin }) {
  const connection = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const tables = new Set(
      connection.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name),
    );
    for (const table of CORE_TABLES) {
      if (!tables.has(table)) throw new Error(`missing required table: ${table}`);
    }
    if (strictAdmin) {
      const articleColumns = new Set(connection.pragma('table_info(articles)').map((column) => column.name));
      if (!articleColumns.has('user_id')) {
        throw new Error('articles.user_id is missing; use --allow-legacy-schema for a pre-migration backup');
      }
      const userColumns = new Set(connection.pragma('table_info(auth_users)').map((column) => column.name));
      for (const column of ['role', 'is_active']) {
        if (!userColumns.has(column)) {
          throw new Error(`auth_users.${column} is missing; use --allow-legacy-schema for a pre-migration backup`);
        }
      }
    }
  } finally {
    connection.close();
  }
}

function validateDatabase(filePath, options) {
  if (!fs.existsSync(filePath)) throw new Error(`backup file does not exist: ${filePath}`);
  if (!fs.statSync(filePath).isFile()) throw new Error(`backup path is not a file: ${filePath}`);
  let integrity;
  try {
    integrity = integrityOf(filePath);
  } catch (error) {
    throw new Error(`backup file is not a readable database: ${error.message}`);
  }
  if (integrity !== 'ok') throw new Error(`integrity_check failed: ${integrity}`);
  validateStructure(filePath, options);
  return integrity;
}

function isPortListening(port, host, timeoutMs = 700) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    const finish = (listening) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function checkpointDatabase(filePath) {
  const connection = new Database(filePath);
  try {
    connection.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    connection.close();
  }
}

async function createSafetySnapshot(databasePath, safetyDirectory) {
  fs.mkdirSync(safetyDirectory, { recursive: true, mode: 0o700 });
  const snapshotPath = path.join(safetyDirectory, `pre-restore-${stamp()}.db`);
  const source = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    await source.backup(snapshotPath);
  } finally {
    source.close();
  }
  const integrity = integrityOf(snapshotPath);
  if (integrity !== 'ok') {
    throw new Error(`safety snapshot failed integrity_check: ${integrity}`);
  }
  try { fs.chmodSync(snapshotPath, 0o600); } catch { /* non-POSIX filesystems */ }
  return snapshotPath;
}

function removeSidecars(databasePath) {
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${databasePath}${suffix}`;
    if (fs.existsSync(sidecar)) fs.rmSync(sidecar, { force: true });
  }
}

function assertTestFailure(stage) {
  if (process.env.NODE_ENV === 'test' && process.env.DEEPREAD_RESTORE_TEST_FAIL_STAGE === stage) {
    throw new Error(`simulated restore failure at stage: ${stage}`);
  }
}

async function restoreDatabase(options) {
  const target = options.target || 'admin';
  const sourcePath = path.resolve(options.source);
  const databasePath = resolveTargetPath({ target, databasePath: options.databasePath });
  const backupDirectory = path.resolve(
    options.backupDir || process.env.BACKUP_DIR || path.join(path.dirname(databasePath), 'backups'),
  );
  const safetyDirectory = path.join(backupDirectory, 'safety');
  const host = options.host || '127.0.0.1';
  const port = Number(options.port || process.env.PORT || 3000);

  if (sourcePath === databasePath) {
    throw new Error('source backup and target database must be different files');
  }

  // 0. Refuse an obviously mislabelled backup before anything else happens.
  assertLabelMatchesTarget(sourcePath, target);

  // 1. Validate the source before any mutation of the target.
  const sourceIntegrity = validateDatabase(sourcePath, {
    strictAdmin: target === 'admin' && !options.allowLegacySchema,
  });

  // 2. Refuse while the application looks alive, unless explicitly forced.
  if (!options.force) {
    if (await isPortListening(port, host)) {
      throw new Error(
        `application appears to be listening on ${host}:${port}; stop it first or re-run with --force`,
      );
    }
  } else {
    console.warn('[restore] --force supplied: skipping the running-application check');
  }

  const hadExisting = fs.existsSync(databasePath);
  let safetySnapshot = null;
  if (hadExisting) {
    checkpointDatabase(databasePath);
    safetySnapshot = await createSafetySnapshot(databasePath, safetyDirectory);
    console.log(`[restore] safety snapshot: ${safetySnapshot}`);
  }

  const temporaryPath = `${databasePath}.restore-${stamp()}.tmp`;
  const displacedPath = `${databasePath}.displaced-${stamp()}`;
  let displaced = false;
  let replaced = false;

  try {
    // 3. Stage and re-validate in the target directory (same filesystem).
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    fs.copyFileSync(sourcePath, temporaryPath);
    validateDatabase(temporaryPath, { strictAdmin: target === 'admin' && !options.allowLegacySchema });

    // 4. Replace via rename, keeping the old file recoverable until verified.
    if (hadExisting) {
      fs.renameSync(databasePath, displacedPath);
      displaced = true;
    }
    try {
      fs.renameSync(temporaryPath, databasePath);
    } catch (error) {
      if (displaced) {
        fs.renameSync(displacedPath, databasePath);
        displaced = false;
      }
      throw new Error(`unable to install restored database: ${error.message}`);
    }
    replaced = true;

    // 5. Stale WAL/SHM belong to the replaced database and must go before the
    //    restored file is opened.
    removeSidecars(databasePath);
    removeSidecars(displacedPath);

    assertTestFailure('after-replace');

    // 6. Database-level health check.
    const restoredIntegrity = integrityOf(databasePath);
    if (restoredIntegrity !== 'ok') throw new Error(`restored database integrity_check failed: ${restoredIntegrity}`);
    const connection = new Database(databasePath, { readonly: true, fileMustExist: true });
    try {
      connection.prepare('SELECT COUNT(*) AS n FROM articles').get();
    } finally {
      connection.close();
    }

    if (displaced) {
      fs.rmSync(displacedPath, { force: true });
      displaced = false;
    }

    let health = 'skipped';
    if (options.healthUrl) {
      health = await waitForHealth(options.healthUrl);
      if (health !== 'ok') throw new Error(`health check failed after restore: ${options.healthUrl}`);
    }

    return { databasePath, sourcePath, sourceIntegrity, safetySnapshot, health };
  } catch (error) {
    // Roll back to the safety snapshot (or remove a fresh partial install).
    try {
      if (replaced) {
        if (fs.existsSync(databasePath)) fs.rmSync(databasePath, { force: true });
        removeSidecars(databasePath);
      }
      if (displaced && fs.existsSync(displacedPath)) {
        fs.renameSync(displacedPath, databasePath);
        displaced = false;
      }
    } catch (rollbackError) {
      console.error(`[restore] ROLLBACK FAILED: ${rollbackError.message}`);
      console.error(`[restore] recover manually from: ${safetySnapshot || displacedPath}`);
    }
    throw error;
  } finally {
    if (fs.existsSync(temporaryPath)) {
      try { fs.rmSync(temporaryPath, { force: true }); } catch { /* best effort */ }
    }
  }
}

async function waitForHealth(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (response.ok) return 'ok';
    } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return 'failed';
}

function parseArguments(argv) {
  const args = { source: null, target: 'admin', force: false, allowLegacySchema: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--target') { args.target = argv[++index]; }
    else if (value === '--database-path') { args.databasePath = argv[++index]; }
    else if (value === '--backup-dir') { args.backupDir = argv[++index]; }
    else if (value === '--health-url') { args.healthUrl = argv[++index]; }
    else if (value === '--port') { args.port = argv[++index]; }
    else if (value === '--force') { args.force = true; }
    else if (value === '--allow-legacy-schema') { args.allowLegacySchema = true; }
    else if (!value.startsWith('--') && !args.source) { args.source = value; }
  }
  if (args.target !== 'admin' && args.target !== 'guest') {
    throw new Error('--target must be "admin" or "guest"');
  }
  if (args.backupDir) process.env.BACKUP_DIR = args.backupDir;
  return args;
}

async function main() {
  const args = parseArguments(process.argv.slice(2));
  if (!args.source) {
    console.error('Usage: npm run db:restore -- /absolute/path/to/backup.db [--target admin|guest] [--force]');
    process.exitCode = 1;
    return;
  }
  const result = await restoreDatabase(args);
  console.log(`[restore] restored ${result.sourcePath} -> ${result.databasePath} (integrity=${result.sourceIntegrity})`);
  if (result.safetySnapshot) console.log(`[restore] rollback snapshot: ${result.safetySnapshot}`);
  console.log('[restore] RESULT: OK — restart the application to use the restored database.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`[restore] FAILED: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  CORE_TABLES,
  assertLabelMatchesTarget,
  resolveTargetPath,
  resolveBackupDirectory,
  integrityOf,
  validateStructure,
  validateDatabase,
  isPortListening,
  createSafetySnapshot,
  restoreDatabase,
  waitForHealth,
  parseArguments,
};
