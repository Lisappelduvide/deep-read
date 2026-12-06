'use strict';

/**
 * Stage 03 batch 4 directed tests: R8-4 (Guest two-database state mismatch).
 *
 * Verifies the R7-1 policy without changing it: the Guest switch stays in the
 * Admin database, Guest data stays in the Guest database, a single-database
 * restore never touches the other database, and getGuestStateDiagnostics()
 * reports the states an operator must review.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'deepread-r8-guest-'));
const SENTINEL = path.join(ROOT, 'sentinel-never-used');
process.env.DATABASE_PATH = path.join(SENTINEL, 'app.db');
process.env.GUEST_DATABASE_PATH = path.join(SENTINEL, 'guest.db');
process.env.BACKUP_DIR = path.join(SENTINEL, 'backups');
process.env.GUEST_USERNAME = 'guest-user';

const restore = require('../scripts/restore.js');
const guestManagement = require('../guest-management.js');
const fixtures = require('./helpers/recovery-fixtures.js');

function workspace(label) {
  const directory = path.join(ROOT, label);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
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

function diagnostics(adminPath, guestPath) {
  const Database = require('better-sqlite3');
  const admin = new Database(adminPath, { readonly: true, fileMustExist: true });
  const guest = new Database(guestPath, { readonly: true, fileMustExist: true });
  try {
    return guestManagement.getGuestStateDiagnostics(admin, guest);
  } finally {
    admin.close();
    guest.close();
  }
}

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// ------------------------------------------------------------- normal/A/B ---

test('R8-4a: normal state (switch on, Guest data and login present) reports no warning', () => {
  const directory = workspace('r8-4a');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'), { guestActive: true });
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));

  const result = diagnostics(adminPath, guestPath);
  assert.equal(result.isActive, true);
  assert.equal(result.loginConfigured, true);
  assert.equal(result.articleCount, 2);
  assert.deepEqual(result.warnings, []);
});

test('R8-4b: scenario A (switch on, no Guest login) is reported', () => {
  const directory = workspace('r8-4b');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'), { guestActive: true });
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));
  runSql(guestPath, "DELETE FROM auth_users WHERE username = 'guest-user';");

  const result = diagnostics(adminPath, guestPath);
  assert.equal(result.isActive, true);
  assert.equal(result.loginConfigured, false);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /enabled but no Guest login/);
});

test('R8-4c: scenario B (switch off, Guest articles remain) is reported', () => {
  const directory = workspace('r8-4c');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'), { guestActive: false });
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));

  const result = diagnostics(adminPath, guestPath);
  assert.equal(result.isActive, false);
  assert.equal(result.articleCount, 2);
  assert.match(result.warnings.join(' '), /disabled while Guest articles/);
});

// ---------------------------------------------------------------- C / D ---

test('R8-4d: scenario C - restoring an old Admin DB does not touch the current Guest DB', async () => {
  const directory = workspace('r8-4d');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'), { guestActive: true });
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  // "Old" Admin backup with the switch OFF.
  const oldAdmin = fixtures.createAdminDatabase(path.join(backupDir, 'admin-20260101T000000001Z.db'), { guestActive: false });

  const guestBefore = fixtures.sha256(guestPath);
  const guestSnapshotBefore = fixtures.snapshot(guestPath);

  await restore.restoreDatabase({
    source: oldAdmin,
    target: 'admin',
    databasePath: adminPath,
    backupDir,
    force: true,
  });

  // The Admin switch now comes from the old backup...
  assert.equal(fixtures.guestSwitch(adminPath), 0);
  // ...while the Guest database is byte-for-byte unchanged (single-DB policy).
  assert.equal(fixtures.sha256(guestPath), guestBefore);
  assert.deepEqual(fixtures.snapshot(guestPath), guestSnapshotBefore);

  const result = diagnostics(adminPath, guestPath);
  assert.equal(result.isActive, false);
  assert.equal(result.articleCount, 2);
  assert.match(result.warnings.join(' '), /disabled while Guest articles/);
});

test('R8-4e: scenario D - restoring an old Guest DB does not touch the Admin switch', async () => {
  const directory = workspace('r8-4e');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'), { guestActive: true });
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));
  const backupDir = path.join(directory, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  // "Old" Guest backup without a Guest login account.
  const oldGuest = fixtures.createGuestDatabase(path.join(backupDir, 'guest-20260101T000000001Z.db'));
  runSql(oldGuest, "DELETE FROM auth_users WHERE username = 'guest-user';");

  const adminBefore = fixtures.sha256(adminPath);
  const switchBefore = fixtures.guestSwitch(adminPath);

  await restore.restoreDatabase({
    source: oldGuest,
    target: 'guest',
    databasePath: guestPath,
    backupDir,
    force: true,
  });

  // The Admin database (and its switch) is untouched.
  assert.equal(fixtures.sha256(adminPath), adminBefore);
  assert.equal(fixtures.guestSwitch(adminPath), switchBefore);

  const result = diagnostics(adminPath, guestPath);
  assert.equal(result.isActive, true);
  assert.equal(result.loginConfigured, false);
  assert.match(result.warnings.join(' '), /enabled but no Guest login/);
});

// ------------------------------------------------------------- limitation ---

test('R8-4f: a same-instant mismatch (data from a different point in time) is NOT auto-detected', () => {
  const directory = workspace('r8-4f');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'), { guestActive: true });
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));

  // Switch on, login present, articles present: every condition the diagnostic
  // can observe is satisfied. It cannot tell that the Guest rows were restored
  // from an older backup, which is the documented limit of the R7-1 policy.
  const result = diagnostics(adminPath, guestPath);
  assert.equal(result.isActive, true);
  assert.equal(result.loginConfigured, true);
  assert.equal(result.articleCount, 2);
  assert.deepEqual(result.warnings, [], 'this is the case the operator must judge manually');
});

test('R8-4g: diagnostics are read-only (neither database is modified)', () => {
  const directory = workspace('r8-4g');
  const adminPath = fixtures.createAdminDatabase(path.join(directory, 'app.db'), { guestActive: false });
  const guestPath = fixtures.createGuestDatabase(path.join(directory, 'guest.db'));
  const adminBefore = fixtures.sha256(adminPath);
  const guestBefore = fixtures.sha256(guestPath);

  diagnostics(adminPath, guestPath);

  assert.equal(fixtures.sha256(adminPath), adminBefore);
  assert.equal(fixtures.sha256(guestPath), guestBefore);
});
