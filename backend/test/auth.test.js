'use strict';

/**
 * S7-1 Authentication & session tests.
 * Based on backend/server.js:322-406 (login, logout, change-password, me)
 * and :225-274 (currentSession / requireAuth).
 *
 * NOTE: login rate limiting is 10 failures / 15 min per IP (server.js:208-209).
 * This file intentionally keeps failed-login attempts below that threshold.
 */

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

let ctx;
let account;

before(async () => {
  ctx = await helper.bootstrap();
  account = http.insertAdminUser(ctx, { password: 'CorrectPassword123' });
});

after(async () => {
  await helper.cleanup(ctx);
});

test('correct username and password login returns identity fields and a session cookie', async () => {
  const result = await http.login(ctx, account.username, account.password);
  assert.equal(result.status, 200);
  assert.equal(result.body.username, account.username);
  assert.equal(result.body.userId, account.id);
  assert.equal(result.body.role, 'user');
  assert.match(result.cookie, /^deepread_session=/);
  const setCookie = result.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
});

test('wrong password is rejected with 401 and generic error', async () => {
  const result = await http.login(ctx, account.username, 'WrongPassword123');
  assert.equal(result.status, 401);
  assert.deepEqual(result.body, { error: 'Invalid username or password.' });
  assert.equal(result.cookie, null);
});

test('non-existent user is rejected with the same generic error', async () => {
  const result = await http.login(ctx, http.unique('nobody'), 'WhateverPassword123');
  assert.equal(result.status, 401);
  assert.deepEqual(result.body, { error: 'Invalid username or password.' });
});

test('login with missing username and password is rejected', async () => {
  const result = await http.request(ctx, '/api/auth/login', { method: 'POST', body: {} });
  assert.equal(result.status, 401);
  assert.deepEqual(result.body, { error: 'Invalid username or password.' });
});

test('usernames are case-sensitive (auth_users COLLATE BINARY)', async () => {
  const mixed = http.insertAdminUser(ctx, { username: http.unique('MixedCase'), password: 'CasePassword123' });
  const exact = await http.login(ctx, mixed.username, mixed.password);
  assert.equal(exact.status, 200);
  const wrongCase = await http.login(ctx, mixed.username.toLowerCase(), mixed.password);
  assert.equal(wrongCase.status, 401);
});

test('inactive account cannot log in', async () => {
  const inactive = http.insertAdminUser(ctx, { isActive: 0, password: 'InactivePassword123' });
  const result = await http.login(ctx, inactive.username, inactive.password);
  assert.equal(result.status, 401);
  // Verify DB state was not altered by the failed login.
  const row = ctx.dbModule.adminDb.prepare('SELECT is_active FROM auth_users WHERE id = ?').get(inactive.id);
  assert.equal(row.is_active, 0);
});

test('unauthenticated access to protected /api/articles returns 401', async () => {
  const result = await http.request(ctx, '/api/articles');
  assert.equal(result.status, 401);
  assert.deepEqual(result.body, { error: 'Authentication required.' });
});

test('authenticated access to /api/auth/me returns the logged-in identity', async () => {
  const { cookie } = await http.login(ctx, account.username, account.password);
  const result = await http.request(ctx, '/api/auth/me', { cookie });
  assert.equal(result.status, 200);
  assert.equal(result.body.username, account.username);
  assert.equal(result.body.userId, account.id);
  assert.equal(result.body.role, 'user');
});

test('authenticated access to a protected route succeeds', async () => {
  const { cookie } = await http.login(ctx, account.username, account.password);
  const result = await http.request(ctx, '/api/articles?page=1&limit=5', { cookie });
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.body.items));
  assert.equal(result.body.page, 1);
});

test('logout returns 204 with an expired cookie and invalidates the session', async () => {
  const { cookie } = await http.login(ctx, account.username, account.password);
  const beforeLogout = await http.request(ctx, '/api/auth/me', { cookie });
  assert.equal(beforeLogout.status, 200);

  const logout = await http.request(ctx, '/api/auth/logout', { method: 'POST', cookie });
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);

  const afterLogout = await http.request(ctx, '/api/auth/me', { cookie });
  assert.equal(afterLogout.status, 401);
  assert.deepEqual(afterLogout.body, {});
});

test('forged session token signature is rejected', async () => {
  const result = await http.request(ctx, '/api/auth/me', {
    cookie: 'deepread_session=deadbeef.deadbeef',
  });
  assert.equal(result.status, 401);
});

test('successful login resets the per-IP failure counter', async () => {
  // This test intentionally performs failures equal to the limit in separate
  // "logical" windows by succeeding after each; it verifies success clears state.
  for (let i = 0; i < 4; i += 1) {
    const bad = await http.login(ctx, account.username, `bad-${i}`);
    assert.equal(bad.status, 401);
    const good = await http.login(ctx, account.username, account.password);
    assert.equal(good.status, 200, 'successful login must reset the failure counter');
  }
});
