'use strict';

/**
 * Isolated test environment bootstrap for DeepRead backend tests.
 *
 * CRITICAL ORDERING (verified against source, 2026-12-02):
 *   - backend/db.js:7,194-195  reads DATABASE_PATH / GUEST_DATABASE_PATH and
 *     opens (and migrates) both databases AT MODULE LOAD TIME.
 *   - backend/server.js:27      computes uploadsBase from UPLOADS_PATH at load time.
 *   - backend/server.js:316-320 writes guest settings / ensures accounts at load time.
 *   - backend/server.js:159-160 calls dotenv.config() WITHOUT override:true,
 *     so process.env values already set take precedence over backend/.env.
 *
 * Therefore: all env vars and all fuse checks MUST run before any require of
 * ./db, ./server, or ./scripts/migrate that opens a database.
 *
 * This module itself only requires Node built-ins at top level, so importing it
 * has no database side effects.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEST_TMP_PREFIX = 'deepread-test-';

// Resolve module paths relative to this helper (backend/test/helpers/).
const BACKEND_DIR = path.resolve(__dirname, '..', '..');
const PROJECT_ROOT = path.resolve(BACKEND_DIR, '..');
const MIGRATIONS_DIR = path.join(PROJECT_ROOT, 'deploy', 'migrations');
const DB_MODULE_PATH = path.join(BACKEND_DIR, 'db.js');
const PASSWORD_MODULE_PATH = path.join(BACKEND_DIR, 'password.js');
const MIGRATE_MODULE_PATH = path.join(BACKEND_DIR, 'scripts', 'migrate.js');
const SERVER_MODULE_PATH = path.join(BACKEND_DIR, 'server.js');

/**
 * FUSE: assert `target` is strictly inside `root`.
 * Uses path.resolve() for normalization and path.relative() for a true boundary
 * check (startsWith is unsafe: /tmp/a vs /tmp/ab, '..' normalization, etc.).
 *
 * @param {string} root   authorized parent directory
 * @param {string} target path to validate
 * @param {string} label  label used in error messages
 * @returns {string} resolved target
 */
function assertWithin(root, target, label) {
  const base = path.resolve(root);
  const dest = path.resolve(target);
  const rel = path.relative(base, dest);
  const escapes =
    rel === '' ||
    rel === '..' ||
    rel.startsWith('..' + path.sep) ||
    path.isAbsolute(rel);
  if (escapes) {
    throw new Error(
      `[test-db fuse] ${label} escapes isolated root: base=${base} target=${dest} rel=${rel}`
    );
  }
  return dest;
}

/**
 * Validate a candidate test path set against the isolated root.
 * Pure function: no I/O, no module loading. Safe to call standalone.
 */
function assertTestPaths(root, paths) {
  const realRoot = fs.realpathSync.native(path.resolve(root));
  const admin = assertWithin(realRoot, paths.adminDb, 'DATABASE_PATH');
  const guest = assertWithin(realRoot, paths.guestDb, 'GUEST_DATABASE_PATH');
  const uploads = assertWithin(realRoot, paths.uploads, 'UPLOADS_PATH');
  if (path.resolve(admin) === path.resolve(guest)) {
    throw new Error('[test-db fuse] Admin and Guest databases must be different files.');
  }
  return { adminDb: admin, guestDb: guest, uploads };
}

/**
 * Create an isolated temp root under the OS temp directory and verify that the
 * temp root itself is a real directory inside os.tmpdir() (symlink-safe).
 */
function createTempRoot() {
  const systemTmp = fs.realpathSync.native(path.resolve(os.tmpdir()));
  const candidate = fs.mkdtempSync(path.join(systemTmp, TEST_TMP_PREFIX));
  // Resolve symlinks for the freshly created directory, then re-assert boundary.
  const realRoot = fs.realpathSync.native(candidate);
  assertWithin(systemTmp, realRoot, 'testRoot');
  return { systemTmp, testRoot: realRoot };
}

/**
 * Build env overrides. dotenv (no override) will NOT replace values already in
 * process.env, so these win over backend/.env real credentials.
 */
function applyTestEnv(paths, ownerUsername, ownerPassword) {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_PATH = paths.adminDb;
  process.env.GUEST_DATABASE_PATH = paths.guestDb;
  process.env.UPLOADS_PATH = paths.uploads;
  process.env.CORS_ORIGIN = '';
  process.env.AUTH_USERNAME = ownerUsername;
  process.env.AUTH_PASSWORD = ownerPassword;
  process.env.AUTH_SESSION_SECRET = 'test-only-session-secret-not-for-production';
  // Disable guest account creation: ensureGuestUser() returns early when blank.
  process.env.GUEST_USERNAME = '';
  process.env.GUEST_PASSWORD = '';
  // Neutralize external API credentials so no real secret is loaded/used.
  for (const key of [
    'EUDIC_TOKEN',
    'BAIDU_TRANSLATE_APPID',
    'BAIDU_AI_TRANSLATE_API_KEY',
    'BAIDU_TRANSLATE_SECRET',
    'TRANSLATE_API_KEY',
    'TENCENT_SECRET_ID',
    'TENCENT_SECRET_KEY',
    'GOOGLE_GEMINI_API_KEY',
    'MERRIAM_WEBSTER_LEARNERS_KEY',
    'OPENAI_API_KEY',
  ]) {
    process.env[key] = '';
  }
}

/**
 * Prepare an isolated environment: fuse checks happen BEFORE any DB write and
 * BEFORE loading db.js / server.js.
 */
function setup() {
  const { systemTmp, testRoot } = createTempRoot();
  const candidatePaths = {
    adminDb: path.join(testRoot, 'app.db'),
    guestDb: path.join(testRoot, 'guest.db'),
    uploads: path.join(testRoot, 'uploads'),
  };
  const paths = assertTestPaths(testRoot, candidatePaths);
  applyTestEnv(paths, 'test-owner', 'test-password-at-least-12-chars');
  return { systemTmp, testRoot, paths };
}

/**
 * Initialize databases: load db.js (creates base schema), insert the legacy
 * owner account, then apply deploy/migrations 001 -> 002.
 * NOTE: insertion MUST precede runMigrations because 001 requires an existing
 * auth_users row to resolve __LEGACY_OWNER_ID__.
 */
function initializeDatabases() {
  const { hashPassword } = require(PASSWORD_MODULE_PATH);
  const { runMigrations } = require(MIGRATE_MODULE_PATH);
  const dbModule = require(DB_MODULE_PATH); // opens both DBs, builds base schema

  const now = new Date().toISOString();
  const username = process.env.AUTH_USERNAME;
  const password = process.env.AUTH_PASSWORD;
  const info = dbModule.adminDb.prepare(
    'INSERT INTO auth_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run(username, hashPassword(password), now, now);
  const ownerId = Number(info.lastInsertRowid);

  const applied = runMigrations(dbModule.adminDb, MIGRATIONS_DIR, {
    legacyOwnerId: ownerId,
  });

  // Verify the expected post-migration schema.
  const authColumns = dbModule.adminDb.pragma('table_info(auth_users)').map((c) => c.name);
  for (const column of ['role', 'is_active']) {
    if (!authColumns.includes(column)) {
      throw new Error(`[test-db] migration did not add auth_users.${column}`);
    }
  }
  const articleColumns = dbModule.adminDb.pragma('table_info(articles)').map((c) => c.name);
  if (!articleColumns.includes('user_id')) {
    throw new Error('[test-db] migration did not add articles.user_id');
  }

  return { dbModule, ownerId, applied };
}

/**
 * Start the Express app on an ephemeral loopback port.
 * server.js app.listen() is guarded by require.main === module, so requiring it
 * here does not auto-listen; we control the listener explicitly.
 */
async function startServer() {
  const { app } = require(SERVER_MODULE_PATH);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    port: address.port,
  };
}

/** Release libvips file caches held by the server's sharp instance. */
function releaseSharpFileHandles() {
  try {
    const sharp = require(path.join(BACKEND_DIR, 'node_modules', 'sharp'));
    if (typeof sharp.cache === 'function') sharp.cache(false);
  } catch {
    // sharp is optional for tests that do not process images.
  }
}

/** Close server and DB connections, then remove the temp root. */
async function cleanup(ctx) {
  if (!ctx) return;
  if (ctx.server) {
    await new Promise((resolve) => ctx.server.close(resolve));
  }
  if (ctx.dbModule) {
    ctx.dbModule.guestDb.close();
    ctx.dbModule.adminDb.close();
  }
  releaseSharpFileHandles();
  if (ctx.testRoot && fs.existsSync(ctx.testRoot)) {
    // On Windows, sharp / native image handles can briefly keep a file locked
    // after toFile() resolves. Retry before giving up so a valid cleanup is not
    // reported as a false-positive EBUSY failure. Only retry lock errors;
    // surface genuine filesystem failures immediately.
    let lastError;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.rmSync(ctx.testRoot, {
          recursive: true,
          force: true,
          maxRetries: 2,
          retryDelay: 100,
        });
        return;
      } catch (error) {
        if (error.code !== 'EBUSY' && error.code !== 'EPERM') throw error;
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
      }
    }
    throw lastError;
  }
}

/** Full bootstrap: env+fuse -> databases -> server. */
async function bootstrap() {
  const env = setup();
  const { dbModule, ownerId, applied } = initializeDatabases();
  const http = await startServer();
  return { ...env, ...http, dbModule, ownerId, applied };
}

module.exports = {
  assertWithin,
  assertTestPaths,
  createTempRoot,
  setup,
  initializeDatabases,
  startServer,
  cleanup,
  bootstrap,
  MIGRATIONS_DIR,
};
