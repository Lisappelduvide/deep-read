'use strict';

/**
 * Safe cleanup of abandoned temporary uploads.
 *
 * Scope is deliberately narrow: only files inside a `temp/` directory under a
 * user or guest account (plus the legacy `<uploads>/temp/`). Files still
 * referenced by either database, files younger than the retention window, and
 * anything outside the uploads root are never touched.
 *
 * Paths come from the shared resolver in ./paths, so database/upload layout
 * changes only need to be made in one place. Both databases are opened
 * read-only; this script never writes to them and never touches production
 * data unless it is explicitly invoked with production paths.
 */

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { resolveDatabasePaths, resolveUploadsBase } = require('./paths');

// dotenv never overrides variables already present in the environment, so
// systemd/test overrides win and production .env values are only a fallback.
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

const DEFAULT_TTL_HOURS = 24;
const CURRENT_TEMP_URL = /\/api\/media\/(users|guest)\/([^/\s"'<>]+?)\/temp\/([A-Za-z0-9._-]+)/g;
const LEGACY_TEMP_URL = /\/uploads\/temp\/([A-Za-z0-9._-]+)/g;

function isWithin(base, target) {
  const root = path.resolve(base);
  const candidate = path.resolve(target);
  const relative = path.relative(root, candidate);
  return Boolean(
    relative
    && relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative),
  );
}

function textValuesFromDatabase(databasePath) {
  if (!fs.existsSync(databasePath)) return [];
  let connection;
  try {
    connection = new Database(databasePath, { readonly: true, fileMustExist: true });
  } catch (error) {
    console.warn(`[Cleanup] Cannot read database for reference scan: ${error.message}`);
    return [];
  }
  const values = [];
  try {
    for (const sql of [
      'SELECT content FROM articles',
      'SELECT content, thumbnail FROM article_blocks',
    ]) {
      try {
        for (const row of connection.prepare(sql).all()) {
          if (typeof row.content === 'string') values.push(row.content);
          if (typeof row.thumbnail === 'string') values.push(row.thumbnail);
        }
      } catch (error) {
        // A legacy schema may not have article_blocks.thumbnail yet.
        if (!/no such column/i.test(error.message) && !/no such table/i.test(error.message)) {
          throw error;
        }
      }
    }
  } finally {
    connection.close();
  }
  return values;
}

function collectReferences(uploadsBase, databasePaths) {
  const absolute = new Set();
  const names = new Set();
  for (const databasePath of databasePaths) {
    for (const value of textValuesFromDatabase(databasePath)) {
      for (const match of value.matchAll(CURRENT_TEMP_URL)) {
        const candidate = path.join(
          uploadsBase,
          match[1] === 'guest' ? 'guest' : 'users',
          decodeURIComponent(match[2]),
          'temp',
          match[3],
        );
        if (isWithin(uploadsBase, candidate)) {
          absolute.add(path.resolve(candidate));
          names.add(match[3]);
        }
      }
      for (const match of value.matchAll(LEGACY_TEMP_URL)) {
        const candidate = path.join(uploadsBase, 'temp', match[1]);
        if (isWithin(uploadsBase, candidate)) {
          absolute.add(path.resolve(candidate));
          names.add(match[1]);
        }
      }
    }
  }
  return { absolute, names };
}

function tempDirectories(uploadsBase) {
  const directories = [];
  const legacy = path.join(uploadsBase, 'temp');
  if (fs.existsSync(legacy)) directories.push(legacy);
  for (const namespace of ['users', 'guest']) {
    const namespaceRoot = path.join(uploadsBase, namespace);
    if (!fs.existsSync(namespaceRoot)) continue;
    for (const entry of fs.readdirSync(namespaceRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const tempDirectory = path.join(namespaceRoot, entry.name, 'temp');
      if (fs.existsSync(tempDirectory)) directories.push(tempDirectory);
    }
  }
  return directories;
}

function removeFileWithRetry(filePath) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      fs.unlinkSync(filePath);
      return null;
    } catch (error) {
      lastError = error;
      // EBUSY/EPERM happen when an image is still held by libvips or another
      // process. Other errors are not retried.
      if (!['EBUSY', 'EPERM'].includes(error.code)) break;
      if (attempt < 3) {
        const busyWaitUntil = Date.now() + 25 * (attempt + 1);
        while (Date.now() < busyWaitUntil) { /* synchronous backoff */ }
      }
    }
  }
  return lastError;
}

function cleanupTempUploads(options = {}) {
  const uploadsBase = path.resolve(options.uploadsPath || resolveUploadsBase());
  const { adminPath, guestPath } = resolveDatabasePaths();
  const databasePaths = options.databasePaths || [adminPath, guestPath];
  const ttlHours = Number.isFinite(Number(options.ttlHours))
    ? Number(options.ttlHours)
    : Number(process.env.UPLOAD_TEMP_TTL_HOURS || DEFAULT_TTL_HOURS);
  const maxAgeMs = Math.max(0, ttlHours) * 60 * 60 * 1000;
  const dryRun = Boolean(options.dryRun);
  const now = Date.now();
  const references = collectReferences(uploadsBase, databasePaths);

  const stats = {
    scanned: 0,
    deleted: 0,
    wouldDelete: 0,
    skippedReferenced: 0,
    skippedRecent: 0,
    failed: 0,
    dryRun,
  };

  for (const directory of tempDirectories(uploadsBase)) {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      console.warn(`[Cleanup] Cannot read temp directory: ${error.message}`);
      stats.failed += 1;
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue; // symlinks and directories are never followed
      stats.scanned += 1;
      const filePath = path.resolve(directory, entry.name);
      if (!isWithin(uploadsBase, filePath)) {
        stats.failed += 1;
        continue;
      }
      if (references.absolute.has(filePath) || references.names.has(entry.name)) {
        stats.skippedReferenced += 1;
        continue;
      }
      let stat;
      try {
        stat = fs.lstatSync(filePath);
      } catch (error) {
        console.warn(`[Cleanup] Cannot stat temp file: ${error.message}`);
        stats.failed += 1;
        continue;
      }
      if (now - stat.mtimeMs < maxAgeMs) {
        stats.skippedRecent += 1;
        continue;
      }
      if (dryRun) {
        stats.wouldDelete += 1;
        continue;
      }
      const error = removeFileWithRetry(filePath);
      if (error) {
        console.warn(`[Cleanup] Failed to delete a temp file: ${error.message}`);
        stats.failed += 1;
      } else {
        stats.deleted += 1;
      }
    }
  }

  console.log(
    `[Cleanup] RESULT: ${stats.failed ? 'FAILED' : 'OK'} scanned=${stats.scanned} deleted=${stats.deleted} `
    + `wouldDelete=${stats.wouldDelete} skippedReferenced=${stats.skippedReferenced} `
    + `skippedRecent=${stats.skippedRecent} failed=${stats.failed} dryRun=${dryRun}`,
  );
  return stats;
}

function parseArguments(argv) {
  const options = { dryRun: false, ttlHours: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--dry-run') options.dryRun = true;
    else if (value === '--ttl-hours') options.ttlHours = argv[++index];
    else if (!value.startsWith('--')) continue;
    else throw new Error(`Unknown option: ${value}`);
  }
  return options;
}

if (require.main === module) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const stats = cleanupTempUploads(options);
    if (stats.failed) process.exitCode = 1;
  } catch (error) {
    console.error(`[Cleanup] FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  DEFAULT_TTL_HOURS,
  cleanupTempUploads,
  collectReferences,
  tempDirectories,
  isWithin,
  parseArguments,
};
