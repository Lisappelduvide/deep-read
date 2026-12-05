'use strict';

/**
 * Reading API role-level authorization (phase 05).
 *
 * Only server-confirmed reading roles (user, guest) may read the three reading
 * GET endpoints. Unauthenticated callers are rejected by the global /api
 * middleware with 401; administrator is rejected by requireReadingRole with
 * 403 before any handler query runs. All sessions, cookies and data below go
 * through the real Express app and the existing isolated test fixtures.
 *
 * Unknown/missing/non-string role boundary is not synthesized here: login and
 * currentSession() both re-validate the database role, so a real session with
 * such a role cannot be produced without modifying authentication logic.
 */

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

const ARTICLES_PATH = '/api/articles';
const VOCABULARY_PATH = '/api/vocabulary';
const READING_ENDPOINTS = [ARTICLES_PATH, VOCABULARY_PATH];
const OWNER_PASSWORD = 'test-password-at-least-12-chars';
const USER_PASSWORD = 'ReadingRoleUser123';
const GUEST_PASSWORD = 'ReadingRoleGuest123';
const DENIAL_ERROR = 'Reading access is not available for this account.';

let ctx;
let userAccount;
let otherAccount;
let userCookie;
let otherCookie;
let adminCookie;
let guestCookie;
let userArticle;
let otherArticle;
let guestArticle;
const missingArticleId = 'missing-article-id';

function insertAdminVocabulary(userId, id, word) {
  ctx.dbModule.adminDb.prepare(
    'INSERT INTO vocabulary (id, word, saved_at, user_id) VALUES (?, ?, ?, ?)',
  ).run(id, word, new Date().toISOString(), userId);
}

function insertGuestVocabulary(id, word) {
  ctx.dbModule.guestDb.prepare(
    'INSERT INTO vocabulary (id, word, saved_at) VALUES (?, ?, ?)',
  ).run(id, word, new Date().toISOString());
}

function assertReadingDenied(result) {
  assert.equal(result.status, 403);
  assert.equal(result.body.error, DENIAL_ERROR);
  assert.ok(!JSON.stringify(result.body).includes('ALPHA_ONLY_MARKER'));
  assert.ok(!JSON.stringify(result.body).includes('BETA_ONLY_MARKER'));
  assert.ok(!JSON.stringify(result.body).includes('GUEST_ONLY_MARKER'));
}

before(async () => {
  ctx = await helper.bootstrap();

  // Promote the bootstrap owner in the isolated test DB to administrator.
  ctx.dbModule.adminDb.prepare("UPDATE auth_users SET role = 'administrator' WHERE id = ?").run(ctx.ownerId);
  const owner = ctx.dbModule.adminDb.prepare('SELECT username FROM auth_users WHERE id = ?').get(ctx.ownerId);
  adminCookie = (await http.login(ctx, owner.username, OWNER_PASSWORD)).cookie;
  assert.ok(adminCookie, 'administrator login must succeed in the isolated DB');

  userAccount = http.insertAdminUser(ctx, { password: USER_PASSWORD });
  otherAccount = http.insertAdminUser(ctx, { password: USER_PASSWORD });
  userCookie = (await http.login(ctx, userAccount.username, USER_PASSWORD)).cookie;
  otherCookie = (await http.login(ctx, otherAccount.username, USER_PASSWORD)).cookie;
  assert.ok(userCookie && otherCookie, 'regular user logins must succeed');

  const guestUsername = http.unique('guest');
  http.insertGuestUser(ctx, { username: guestUsername, password: GUEST_PASSWORD });
  process.env.GUEST_USERNAME = guestUsername;
  process.env.GUEST_PASSWORD = GUEST_PASSWORD;
  http.setGuestAccess(ctx, true);
  guestCookie = (await http.login(ctx, guestUsername, GUEST_PASSWORD)).cookie;
  assert.ok(guestCookie, 'guest login must succeed when access is enabled');

  userArticle = http.insertArticle(ctx, {
    userId: userAccount.id,
    title: 'User reading article',
    content: 'ALPHA_ONLY_MARKER content',
  });
  otherArticle = http.insertArticle(ctx, {
    userId: otherAccount.id,
    title: 'Other user article',
    content: 'BETA_ONLY_MARKER content',
  });
  guestArticle = http.insertGuestArticle(ctx, {
    title: 'Guest reading article',
    content: 'GUEST_ONLY_MARKER content',
  });

  insertAdminVocabulary(userAccount.id, http.unique('word'), 'user-reading-word');
  insertGuestVocabulary(http.unique('word'), 'guest-reading-word');
});

after(async () => {
  await helper.cleanup(ctx);
});

test('anonymous requests to all reading endpoints are rejected with 401', async () => {
  for (const endpoint of [...READING_ENDPOINTS, `${ARTICLES_PATH}/${userArticle.id}`]) {
    const result = await http.request(ctx, endpoint);
    assert.equal(result.status, 401, `${endpoint} must deny anonymous`);
    assert.deepEqual(result.body, { error: 'Authentication required.' });
  }
});

test('administrator is rejected with 403 by all three reading endpoints', async () => {
  const results = await Promise.all([
    http.request(ctx, ARTICLES_PATH, { cookie: adminCookie }),
    http.request(ctx, `${ARTICLES_PATH}/${userArticle.id}`, { cookie: adminCookie }),
    http.request(ctx, VOCABULARY_PATH, { cookie: adminCookie }),
  ]);
  for (const result of results) assertReadingDenied(result);
});

test('administrator is rejected before the article handler queries an id', async () => {
  // A real and a nonexistent id must behave identically: the role check runs
  // before the owner-scoped lookup, so no article existence can be inferred.
  for (const articleId of [userArticle.id, otherArticle.id, missingArticleId]) {
    const result = await http.request(ctx, `${ARTICLES_PATH}/${articleId}`, { cookie: adminCookie });
    assertReadingDenied(result);
  }
});

test('regular user keeps successful article list with unchanged response shape', async () => {
  const result = await http.request(ctx, `${ARTICLES_PATH}?page=1&limit=50`, { cookie: userCookie });
  assert.equal(result.status, 200);
  assert.deepEqual(
    Object.keys(result.body).sort(),
    ['allTotal', 'items', 'limit', 'page', 'tags', 'total', 'totalPages', 'untaggedTotal'].sort(),
  );
  const ids = result.body.items.map((item) => item.id);
  assert.ok(ids.includes(userArticle.id));
  assert.ok(!ids.includes(otherArticle.id));
  assert.ok(!JSON.stringify(result.body).includes('BETA_ONLY_MARKER'));
});

test('guest keeps successful article list with unchanged response shape', async () => {
  const result = await http.request(ctx, `${ARTICLES_PATH}?page=1&limit=50`, { cookie: guestCookie });
  assert.equal(result.status, 200);
  assert.deepEqual(
    Object.keys(result.body).sort(),
    ['allTotal', 'items', 'limit', 'page', 'tags', 'total', 'totalPages', 'untaggedTotal'].sort(),
  );
  assert.ok(result.body.items.some((item) => item.id === guestArticle.id));
  assert.ok(!JSON.stringify(result.body).includes('ALPHA_ONLY_MARKER'));
  assert.ok(!JSON.stringify(result.body).includes('BETA_ONLY_MARKER'));
});

test('regular user keeps successful article detail with unchanged response shape', async () => {
  const result = await http.request(ctx, `${ARTICLES_PATH}/${userArticle.id}`, { cookie: userCookie });
  assert.equal(result.status, 200);
  assert.equal(result.body.id, userArticle.id);
  assert.equal(result.body.title, userArticle.title);
  assert.ok(JSON.stringify(result.body).includes('ALPHA_ONLY_MARKER'));
  assert.ok(Array.isArray(result.body.tags));
  assert.ok(Array.isArray(result.body.blocks));
});

test('guest keeps successful article detail with unchanged response shape', async () => {
  const result = await http.request(ctx, `${ARTICLES_PATH}/${guestArticle.id}`, { cookie: guestCookie });
  assert.equal(result.status, 200);
  assert.equal(result.body.id, guestArticle.id);
  assert.equal(result.body.title, guestArticle.title);
  assert.ok(JSON.stringify(result.body).includes('GUEST_ONLY_MARKER'));
  assert.ok(Array.isArray(result.body.tags));
  assert.ok(Array.isArray(result.body.blocks));
});

test('regular user keeps successful vocabulary list with unchanged response shape', async () => {
  const result = await http.request(ctx, `${VOCABULARY_PATH}?page=1&limit=50`, { cookie: userCookie });
  assert.equal(result.status, 200);
  assert.deepEqual(Object.keys(result.body).sort(), ['items', 'limit', 'page', 'total', 'totalPages']);
  assert.ok(result.body.items.some((item) => item.word === 'user-reading-word'));
});

test('guest keeps successful vocabulary list with unchanged response shape', async () => {
  const result = await http.request(ctx, `${VOCABULARY_PATH}?page=1&limit=50`, { cookie: guestCookie });
  assert.equal(result.status, 200);
  assert.deepEqual(Object.keys(result.body).sort(), ['items', 'limit', 'page', 'total', 'totalPages']);
  assert.ok(result.body.items.some((item) => item.word === 'guest-reading-word'));
});

test('a regular user cannot read another user article detail', async () => {
  const result = await http.request(ctx, `${ARTICLES_PATH}/${otherArticle.id}`, { cookie: userCookie });
  assert.equal(result.status, 404);
  assert.deepEqual(result.body, { error: 'Article not found.' });
});

test('a guest cannot read an admin-side user article', async () => {
  const result = await http.request(ctx, `${ARTICLES_PATH}/${userArticle.id}`, { cookie: guestCookie });
  assert.equal(result.status, 404);
  assert.deepEqual(result.body, { error: 'Article not found.' });
});

test('a regular user cannot see another user article in the list', async () => {
  const result = await http.request(ctx, `${ARTICLES_PATH}?page=1&limit=50`, { cookie: otherCookie });
  assert.equal(result.status, 200);
  const ids = result.body.items.map((item) => item.id);
  assert.ok(ids.includes(otherArticle.id));
  assert.ok(!ids.includes(userArticle.id));
  assert.ok(!JSON.stringify(result.body).includes('ALPHA_ONLY_MARKER'));
});

test('nonexistent article ids remain 404 for user and guest', async () => {
  for (const cookie of [userCookie, guestCookie]) {
    const result = await http.request(ctx, `${ARTICLES_PATH}/${missingArticleId}`, { cookie });
    assert.equal(result.status, 404, 'missing article must keep its existing 404');
    assert.deepEqual(result.body, { error: 'Article not found.' });
  }
});
