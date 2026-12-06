'use strict';

/**
 * Eudic sync permission boundary (phase 04 permission decision).
 *
 * Sync is disabled for every role. Unauthenticated callers must be rejected
 * with 401 by the global /api middleware; every authenticated role must be
 * rejected with 403 by the endpoint itself, so a direct API call cannot get
 * past the frontend permission guard. Role fields in the request body must
 * never create a privilege path: the role comes from the signed session.
 */

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

const ENDPOINT = '/api/eudic/vocabulary';
const WORD_PAYLOAD = { word: 'alpha', contextLine: 'alpha beta gamma' };

let ctx;
let userCookie;
let adminCookie;
let guestCookie;

before(async () => {
  ctx = await helper.bootstrap();

  // Administrator: promote the bootstrap owner in the isolated test DB.
  ctx.dbModule.adminDb.prepare("UPDATE auth_users SET role = 'administrator' WHERE id = ?").run(ctx.ownerId);
  const owner = ctx.dbModule.adminDb.prepare('SELECT username FROM auth_users WHERE id = ?').get(ctx.ownerId);
  adminCookie = (await http.login(ctx, owner.username, 'test-password-at-least-12-chars')).cookie;
  assert.ok(adminCookie, 'administrator login must succeed in the isolated DB');

  // Regular user.
  const regular = http.insertAdminUser(ctx, { password: 'EudicUser123' });
  userCookie = (await http.login(ctx, regular.username, regular.password)).cookie;
  assert.ok(userCookie, 'regular user login must succeed in the isolated DB');

  // Guest: separate database, enabled switch, real login endpoint.
  const guestUsername = http.unique('guest');
  const guestPassword = 'EudicGuest123';
  http.insertGuestUser(ctx, { username: guestUsername, password: guestPassword });
  process.env.GUEST_USERNAME = guestUsername;
  process.env.GUEST_PASSWORD = guestPassword;
  http.setGuestAccess(ctx, true);
  guestCookie = (await http.login(ctx, guestUsername, guestPassword)).cookie;
  assert.ok(guestCookie, 'guest login must succeed when access is enabled');
});

after(async () => {
  await helper.cleanup(ctx);
});

test('anonymous POST is rejected with 401 before any role check', async () => {
  const result = await http.request(ctx, ENDPOINT, {
    method: 'POST',
    body: WORD_PAYLOAD,
  });
  assert.equal(result.status, 401);
  assert.deepEqual(result.body, { error: 'Authentication required.' });
});

test('administrator is rejected with 403 even on a direct API call', async () => {
  const result = await http.request(ctx, ENDPOINT, {
    method: 'POST',
    cookie: adminCookie,
    body: WORD_PAYLOAD,
  });
  assert.equal(result.status, 403);
  assert.ok(!JSON.stringify(result.body).includes('201'));
});

test('regular user and guest are rejected with 403', async () => {
  for (const [label, cookie] of [['user', userCookie], ['guest', guestCookie]]) {
    const result = await http.request(ctx, ENDPOINT, {
      method: 'POST',
      cookie,
      body: WORD_PAYLOAD,
    });
    assert.equal(result.status, 403, `${label} must not sync`);
  }
});

test('role fields in the request body cannot grant the sync', async () => {
  // The server reads the role from the signed, DB-backed session. Sending
  // administrator/admin in the body must not open a privilege path.
  for (const claimedRole of ['administrator', 'admin', 'user']) {
    const result = await http.request(ctx, ENDPOINT, {
      method: 'POST',
      cookie: userCookie,
      body: { ...WORD_PAYLOAD, role: claimedRole },
    });
    assert.equal(
      result.status,
      403,
      `body role ${JSON.stringify(claimedRole)} must not grant sync`,
    );
  }
});

test('a missing or malformed word still cannot reach the sync tool', async () => {
  // Every role is rejected before input validation; no payload shape should
  // be able to reach callEudicTool.
  for (const body of [{}, { word: 42 }, { word: 'alpha beta' }]) {
    const result = await http.request(ctx, ENDPOINT, {
      method: 'POST',
      cookie: adminCookie,
      body,
    });
    assert.equal(result.status, 403);
  }
});
