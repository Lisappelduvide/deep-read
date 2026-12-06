'use strict';

/**
 * Single source of truth for runtime paths shared by the server, migration
 * helpers and maintenance scripts.
 *
 * - DATABASE_PATH / GUEST_DATABASE_PATH / UPLOADS_PATH are read from the
 *   environment; defaults are for local development only.
 * - assertDistinctDatabasePaths() is called before any database is opened so a
 *   misconfiguration can never mix Admin and Guest data into one file.
 * - Error messages never include the configured values (they may be sensitive).
 */

const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function resolveUploadsBase() {
  return path.resolve(process.env.UPLOADS_PATH || path.join(PROJECT_ROOT, 'uploads'));
}

function resolveDatabasePaths() {
  const adminPath = path.resolve(
    process.env.DATABASE_PATH || path.join(PROJECT_ROOT, 'data', 'app.db'),
  );
  const guestPath = path.resolve(
    process.env.GUEST_DATABASE_PATH || path.join(path.dirname(adminPath), 'guest.db'),
  );
  return { adminPath, guestPath };
}

/**
 * Normalize a path for identity comparison: resolve `..`, follow the deepest
 * existing ancestor (covers symlinked directories and files), and fold case on
 * Windows where the filesystem is case-insensitive.
 */
function physicalPath(filePath) {
  const resolved = path.resolve(filePath);
  let existing = resolved;
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  let real = existing;
  try {
    real = fs.realpathSync.native(existing);
  } catch {
    // Best effort: a missing file still gets lexical normalization.
  }
  const suffix = path.relative(existing, resolved);
  const joined = suffix && suffix !== '.' ? path.join(real, suffix) : real;
  const normalized = path.normalize(joined);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function samePhysicalFile(firstPath, secondPath) {
  if (physicalPath(firstPath) === physicalPath(secondPath)) return true;

  // Hard links have different names but the same inode. stat() on both files
  // is only possible when they already exist; symlinks are covered above.
  let firstStat;
  let secondStat;
  try { firstStat = fs.statSync(firstPath); } catch { return false; }
  try { secondStat = fs.statSync(secondPath); } catch { return false; }
  return Boolean(
    firstStat.ino && secondStat.ino
    && firstStat.dev === secondStat.dev
    && firstStat.ino === secondStat.ino,
  );
}

function assertDistinctDatabasePaths(adminPath, guestPath) {
  if (samePhysicalFile(adminPath, guestPath)) {
    throw new Error(
      'Admin and Guest databases resolve to the same file. '
      + 'Set DATABASE_PATH and GUEST_DATABASE_PATH to different files before starting.',
    );
  }
}

module.exports = {
  PROJECT_ROOT,
  resolveUploadsBase,
  resolveDatabasePaths,
  physicalPath,
  samePhysicalFile,
  assertDistinctDatabasePaths,
};
