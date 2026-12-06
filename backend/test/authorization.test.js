'use strict';

/**
 * S7-2 Admin / Guest data isolation tests.
 *
 * VERIFIED DATA MODEL (backend/db.js + server.js:421-437):
 *   - Admin and regular users live in adminDb and are isolated by `user_id`
 *     via ownerPredicate() -> "articles.user_id = ?".
 *   - Guest lives in a separate guestDb; ownerPredicate() returns "1 = 1",
 *     i.e. all Guest data in that single shared account db is visible to any
 *     guest session. This is the DESIGNED behavior (README), so this file
 *     asserts Admin<->Guest physical separation rather than inventing a
 *     guest-to-guest isolation rule that the code does not implement.
 */

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

let ctx;
let adminCookie;
let userA;
let userB;
let cookieA;
let cookieB;
let articleA;
let articleB;
let guestUsername;
let guestPassword;
let guestCookie;
let guestArticle;

before(async () => {
  ctx = await helper.bootstrap();
  // The bootstrap owner account has role 'user' by default; promote it to
  // administrator directly in the isolated test DB to obtain an admin session.
  const ownerId = ctx.ownerId;
  ctx.dbModule.adminDb.prepare("UPDATE auth_users SET role = 'administrator' WHERE id = ?").run(ownerId);
  const ownerRow = ctx.dbModule.adminDb.prepare('SELECT username FROM auth_users WHERE id = ?').get(ownerId);
  const adminLogin = await http.login(ctx, ownerRow.username, 'test-password-at-least-12-chars');
  assert.equal(adminLogin.status, 200);
  adminCookie = adminLogin.cookie;

  // Create two regular users through the real admin API.
  const password = 'IsolationUser123';
  const createdA = await http.request(ctx, '/api/admin/users', {
    method: 'POST', cookie: adminCookie,
    body: { username: http.unique('userA'), password },
  });
  assert.equal(createdA.status, 201);
  const createdB = await http.request(ctx, '/api/admin/users', {
    method: 'POST', cookie: adminCookie,
    body: { username: http.unique('userB'), password },
  });
  assert.equal(createdB.status, 201);
  userA = createdA.body;
  userB = createdB.body;

  cookieA = (await http.login(ctx, userA.username, password)).cookie;
  cookieB = (await http.login(ctx, userB.username, password)).cookie;
  assert.ok(cookieA && cookieB);

  // Seed one article per user with distinct markers.
  articleA = http.insertArticle(ctx, {
    userId: userA.id,
    title: 'A-private-title',
    content: 'ALPHA_ONLY_MARKER content',
  });
  articleB = http.insertArticle(ctx, {
    userId: userB.id,
    title: 'B-private-title',
    content: 'BETA_ONLY_MARKER content',
  });

  // Configure a Guest account and access in the isolated DB.
  guestUsername = http.unique('guest');
  guestPassword = 'GuestIsolation123';
  http.insertGuestUser(ctx, { username: guestUsername, password: guestPassword });
  process.env.GUEST_USERNAME = guestUsername;
  process.env.GUEST_PASSWORD = guestPassword;
  http.setGuestAccess(ctx, true);
  guestCookie = (await http.login(ctx, guestUsername, guestPassword)).cookie;
  assert.ok(guestCookie, 'guest login should succeed when access is enabled');
  guestArticle = http.insertGuestArticle(ctx, {
    title: 'Guest-private-title',
    content: 'GUEST_ONLY_MARKER content',
  });
});

after(async () => {
  await helper.cleanup(ctx);
});

test('user A can read only their own article list (no B marker)', async () => {
  const result = await http.request(ctx, '/api/articles?page=1&limit=50', { cookie: cookieA });
  assert.equal(result.status, 200);
  const ids = result.body.items.map((item) => item.id);
  assert.ok(ids.includes(articleA.id));
  assert.ok(!ids.includes(articleB.id));
  const serialized = JSON.stringify(result.body.items);
  assert.ok(!serialized.includes('BETA_ONLY_MARKER'));
});

test('user B cannot read user A article detail (404)', async () => {
  const result = await http.request(ctx, `/api/articles/${articleA.id}`, { cookie: cookieB });
  assert.equal(result.status, 404);
  assert.deepEqual(result.body, { error: 'Article not found.' });
});

test('user B cannot delete user A article; DB row remains', async () => {
  const result = await http.request(ctx, `/api/articles/${articleA.id}`, {
    method: 'DELETE', cookie: cookieB,
  });
  assert.equal(result.status, 404);
  const row = ctx.dbModule.adminDb.prepare('SELECT id FROM articles WHERE id = ?').get(articleA.id);
  assert.ok(row, 'article A must still exist after B delete attempt');
});

test('article ownership in DB matches the creating user', async () => {
  const rowA = ctx.dbModule.adminDb.prepare('SELECT user_id FROM articles WHERE id = ?').get(articleA.id);
  const rowB = ctx.dbModule.adminDb.prepare('SELECT user_id FROM articles WHERE id = ?').get(articleB.id);
  assert.equal(rowA.user_id, userA.id);
  assert.equal(rowB.user_id, userB.id);
});

test('forged user_id in body does not transfer article ownership', async () => {
  const targetId = http.unique('forged');
  const response = await http.request(ctx, '/api/articles', {
    method: 'POST', cookie: cookieA,
    body: {
      id: targetId,
      title: 'Forged ownership attempt',
      content: 'FORGED_MARKER',
      user_id: userB.id,
    },
  });
  assert.equal(response.status, 200);
  const row = ctx.dbModule.adminDb.prepare('SELECT user_id FROM articles WHERE id = ?').get(targetId);
  assert.equal(row.user_id, userA.id, 'ownership must come from session, not request body');
});

test('forging a different user_id on update cannot reassign an article', async () => {
  const response = await http.request(ctx, '/api/articles', {
    method: 'POST', cookie: cookieA,
    body: {
      id: articleA.id,
      title: 'Still A',
      content: 'ALPHA_ONLY_MARKER updated',
      user_id: userB.id,
    },
  });
  assert.equal(response.status, 200);
  const row = ctx.dbModule.adminDb.prepare('SELECT user_id FROM articles WHERE id = ?').get(articleA.id);
  assert.equal(row.user_id, userA.id);
});

test('admin database articles are invisible to guest session', async () => {
  const result = await http.request(ctx, '/api/articles?page=1&limit=50', { cookie: guestCookie });
  assert.equal(result.status, 200);
  const serialized = JSON.stringify(result.body.items);
  assert.ok(!serialized.includes('ALPHA_ONLY_MARKER'));
  assert.ok(!serialized.includes('BETA_ONLY_MARKER'));
  assert.ok(serialized.includes('GUEST_ONLY_MARKER'));
});

test('guest article cannot be read by an admin-side user', async () => {
  const result = await http.request(ctx, `/api/articles/${guestArticle.id}`, { cookie: cookieA });
  assert.equal(result.status, 404);
});

test('guest cannot access administrator-only endpoints (403)', async () => {
  for (const endpoint of ['/api/admin/users', '/api/admin/overview']) {
    const result = await http.request(ctx, endpoint, { cookie: guestCookie });
    assert.equal(result.status, 403, `${endpoint} must deny guest`);
  }
});

test('regular user cannot access administrator-only endpoints (403)', async () => {
  const result = await http.request(ctx, '/api/admin/users', { cookie: cookieA });
  assert.equal(result.status, 403);
});

test('disabling guest access invalidates existing guest sessions', async () => {
  http.setGuestAccess(ctx, false);
  const result = await http.request(ctx, '/api/articles', { cookie: guestCookie });
  assert.equal(result.status, 401);
  // Restore for any later test in this file.
  http.setGuestAccess(ctx, true);
});
