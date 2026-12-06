'use strict';

/**
 * Dual-database online backup for DeepRead.
 *
 * - Reads DATABASE_PATH and GUEST_DATABASE_PATH (no hardcoded /data paths).
 * - Opens each source read-only so a backup never mutates live data.
 * - Uses SQLite's online backup API (WAL-safe) and verifies the result with
 *   PRAGMA integrity_check.
 * - Names files admin-<stamp>.db / guest-<stamp>.db with millisecond precision.
 * - Prunes only regular periodic backups matching a strict pattern; safety
 *   snapshots (pre-restore/pre-import) are never touched.
 * - Exits non-zero if either database fails, and never reports partial success.
 *
 * BACKUP_DIR          override backup directory (default <data dir>/backups)
 * BACKUP_RETENTION    keep latest N per database (default 30, 0 disables)
 */

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

// Fail closed: anything this process creates must not be group/world readable.
process.umask(0o077);

// quiet: keep cron/journal output limited to [backup] lines.
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

const PERIODIC_BACKUP_PATTERN = /^(admin|guest)-(\d{8}T\d{9}Z)\.db$/;

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace('.', '');
}

function resolveDatabasePaths() {
  const adminPath = path.resolve(
    process.env.DATABASE_PATH || path.join(__dirname, '..', '..', 'data', 'app.db'),
  );
  const guestPath = path.resolve(
    process.env.GUEST_DATABASE_PATH || path.join(path.dirname(adminPath), 'guest.db'),
  );
  if (adminPath === guestPath) {
    throw new Error('DATABASE_PATH and GUEST_DATABASE_PATH must be different files.');
  }
  return { adminPath, guestPath };
}

function resolveBackupDirectory(adminPath) {
  return path.resolve(process.env.BACKUP_DIR || path.join(path.dirname(adminPath), 'backups'));
}

function integrityOf(filePath) {
  const connection = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    return connection.pragma('integrity_check', { simple: true });
  } finally {
    connection.close();
  }
}

function uniqueDestination(backupDirectory, label, baseStamp) {
  let candidate = path.join(backupDirectory, `${label}-${baseStamp}.db`);
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(backupDirectory, `${label}-${baseStamp}-${suffix}.db`);
    suffix += 1;
  }
  return candidate;
}

async function backupDatabase(label, sourcePath, backupDirectory) {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`${label} database does not exist: ${sourcePath}`);
  }

  const sourceIntegrity = (() => {
    try {
      return integrityOf(sourcePath);
    } catch (error) {
      throw new Error(`${label} source is not a readable database: ${error.message}`);
    }
  })();
  if (sourceIntegrity !== 'ok') {
    throw new Error(`${label} source failed integrity_check: ${sourceIntegrity}`);
  }

  const destination = uniqueDestination(backupDirectory, label, stamp());
  const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
  try {
    await source.backup(destination);
  } catch (error) {
    if (fs.existsSync(destination)) {
      try { fs.rmSync(destination, { force: true }); } catch { /* best effort */ }
    }
    throw new Error(`${label} backup failed: ${error.message}`);
  } finally {
    source.close();
  }

  let destinationIntegrity;
  try {
    destinationIntegrity = integrityOf(destination);
    if (destinationIntegrity !== 'ok') {
      throw new Error(`integrity_check returned "${destinationIntegrity}"`);
    }
  } catch (error) {
    try { fs.rmSync(destination, { force: true }); } catch { /* best effort */ }
    throw new Error(`${label} backup verification failed: ${error.message}`);
  }

  try { fs.chmodSync(destination, 0o600); } catch { /* non-POSIX filesystems */ }
  const { size } = fs.statSync(destination);
  return {
    label,
    source: sourcePath,
    destination,
    size,
    integrity: destinationIntegrity,
    createdAt: new Date().toISOString(),
  };
}

function parseRetention() {
  const raw = process.env.BACKUP_RETENTION;
  if (raw === undefined || raw === '') return 30;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`BACKUP_RETENTION must be a non-negative integer, got "${raw}".`);
  }
  return value;
}

/**
 * Deletes only regular periodic backups beyond `retention` per database.
 * Safety snapshots (pre-restore-*, pre-import-*, legacy app-*) never match.
 */
function pruneBackups(backupDirectory, retention) {
  if (!Number.isInteger(retention) || retention <= 0) return [];
  if (!fs.existsSync(backupDirectory)) return [];

  const groups = { admin: [], guest: [] };
  for (const name of fs.readdirSync(backupDirectory)) {
    const match = name.match(PERIODIC_BACKUP_PATTERN);
    if (!match) continue;
    groups[match[1]].push({ name, stamp: match[2] });
  }

  const removed = [];
  for (const label of Object.keys(groups)) {
    const files = groups[label].sort((a, b) => (a.stamp < b.stamp ? 1 : -1));
    for (const file of files.slice(retention)) {
      const target = path.join(backupDirectory, file.name);
      fs.rmSync(target, { force: true });
      removed.push(target);
    }
  }
  return removed;
}

async function run() {
  const { adminPath, guestPath } = resolveDatabasePaths();
  const backupDirectory = resolveBackupDirectory(adminPath);
  fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(backupDirectory, 0o700); } catch { /* non-POSIX filesystems */ }

  const results = [];
  const failures = [];
  for (const [label, sourcePath] of [['admin', adminPath], ['guest', guestPath]]) {
    try {
      const result = await backupDatabase(label, sourcePath, backupDirectory);
      results.push(result);
      console.log(`[backup] ${label} source=${result.source} dest=${result.destination} size=${result.size} integrity=${result.integrity}`);
    } catch (error) {
      failures.push({ label, message: error.message });
      console.error(`[backup] ${label} FAILED: ${error.message}`);
    }
  }

  let removed = [];
  if (failures.length === 0) {
    try {
      removed = pruneBackups(backupDirectory, parseRetention());
      if (removed.length) console.log(`[backup] pruned ${removed.length} expired periodic backup(s)`);
    } catch (error) {
      failures.push({ label: 'retention', message: error.message });
      console.error(`[backup] retention FAILED: ${error.message}`);
    }
  }

  if (failures.length) {
    console.error('[backup] RESULT: FAILED (dual-database backup is not complete)');
    process.exitCode = 1;
    return;
  }

  console.log(`[backup] RESULT: OK admin=${results[0].destination} guest=${results[1].destination}`);
}

if (require.main === module) {
  run().catch((error) => {
    console.error(`[backup] FAILED: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  PERIODIC_BACKUP_PATTERN,
  resolveDatabasePaths,
  resolveBackupDirectory,
  integrityOf,
  backupDatabase,
  pruneBackups,
  parseRetention,
  run,
};
