'use strict';

/**
 * Administrator personal-business API closure (phase 10).
 *
 * An administrator must not read or modify personal reading data through
 * ordinary business APIs. requireNonAdministrator runs after global /api
 * authentication (401) and before any handler or owner-scoped query (403).
 * guestDb isolation and user owner filtering must remain intact for user/guest.
 *
 * All sessions, cookies and requests go through the real Express app and the
 * existing isolated temp-DB fixture. No production data or service is used.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, before, test } = require('node:test');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

const DENIAL_ERROR = 'This operation is not available for this account.';
const OWNER_PASSWORD = 'test-password-at-least-12-chars';
const USER_PASSWORD = 'AdminBoundaryUser123';
const GUEST_PASSWORD = 'AdminBoundaryGuest123';
const missingArticleId = 'missing-article-id';

let ctx;
let adminCookie;
let adminUserId;
let userAccount;
let otherAccount;
let userCookie;
let otherCookie;
let guestCookie;
let userArticle;
let otherArticle;
let guestArticle;
let userTagId;
let userWord;
let guestWord;
let legacyFileName;
let legacyNestedFileName;

function assertBusinessDenied(result) {
  assert.equal(result.status, 403);
  assert.deepEqual(result.body, { error: DENIAL_ERROR });
  assert.ok(!JSON.stringify(result.body).includes('USER_ONLY_MARKER'));
  assert.ok(!JSON.stringify(result.body).includes('OTHER_ONLY_MARKER'));
  assert.ok(!JSON.stringify(result.body).includes('GUEST_ONLY_MARKER'));
}

function insertTag(userId, name) {
  // tags.id is INTEGER PRIMARY KEY AUTOINCREMENT; let SQLite assign it and
  // return the numeric row id so URL params and id comparisons stay valid.
  const now = new Date().toISOString();
  const result = ctx.dbModule.adminDb.prepare(
    'INSERT INTO tags (name, created_at, updated_at, user_id) VALUES (?, ?, ?, ?)',
  ).run(name, now, now, userId);
  return Number(result.lastInsertRowid);
}

function insertVocabulary({ word, userId, articleId = null }) {
  const now = new Date().toISOString();
  ctx.dbModule.adminDb.prepare(
    'INSERT INTO vocabulary (id, word, article_id, saved_at, user_id) VALUES (?, ?, ?, ?, ?)',
  ).run(http.unique('word'), word, articleId, now, userId);
}

function insertGuestVocabulary(word) {
  ctx.dbModule.guestDb.prepare(
    'INSERT INTO vocabulary (id, word, saved_at) VALUES (?, ?, ?)',
  ).run(http.unique('word'), word, new Date().toISOString());
}

function insertArticleBlock(articleId, content) {
  ctx.dbModule.adminDb.prepare(
    `INSERT INTO article_blocks (id, article_id, type, content, thumbnail, sort_order, created_at)
     VALUES (?, ?, 'image', ?, NULL, 0, ?)`,
  ).run(http.unique('block'), articleId, content, new Date().toISOString());
}

before(async () => {
  ctx = await helper.bootstrap();

  // Administrator: promote the bootstrap owner inside the isolated DB.
  ctx.dbModule.adminDb.prepare("UPDATE auth_users SET role = 'administrator' WHERE id = ?").run(ctx.ownerId);
  const owner = ctx.dbModule.adminDb.prepare('SELECT username FROM auth_users WHERE id = ?').get(ctx.ownerId);
  adminUserId = ctx.ownerId;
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
    title: 'Admin boundary user article',
    content: 'USER_ONLY_MARKER content',
  });
  otherArticle = http.insertArticle(ctx, {
    userId: otherAccount.id,
    title: 'Admin boundary other article',
    content: 'OTHER_ONLY_MARKER content',
  });
  guestArticle = http.insertGuestArticle(ctx, {
    title: 'Admin boundary guest article',
    content: 'GUEST_ONLY_MARKER content',
  });

  userTagId = insertTag(userAccount.id, http.unique('tagname'));
  userWord = 'admin-boundary-user-word';
  guestWord = 'admin-boundary-guest-word';
  insertVocabulary({ word: userWord, userId: userAccount.id });
  insertVocabulary({ word: 'admin-boundary-article-word', userId: userAccount.id, articleId: userArticle.id });
  insertGuestVocabulary(guestWord);

  // Legacy uploads root is derived from the isolated UPLOADS_PATH. Create real
  // files with referenced blocks so user access is proven and admin denial is
  // not merely a "file not found" side effect.
  legacyFileName = 'legacy-boundary.png';
  legacyNestedFileName = 'legacy-nested.webp';
  const legacyDir = path.join(ctx.paths.uploads, 'articles');
  const nestedDir = path.join(legacyDir, userArticle.id);
  fs.mkdirSync(nestedDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, legacyFileName), Buffer.from('89504e470d0a1a0a', 'hex'));
  fs.writeFileSync(path.join(nestedDir, legacyNestedFileName), Buffer.from('52494646', 'hex'));
  insertArticleBlock(userArticle.id, `/uploads/articles/${legacyFileName}`);
  insertArticleBlock(userArticle.id, `/uploads/articles/${userArticle.id}/${legacyNestedFileName}`);
});

after(async () => {
  await helper.cleanup(ctx);
});

test('1. administrator is rejected by tag endpoints', async () => {
  const results = await Promise.all([
    http.request(ctx, '/api/tags', { cookie: adminCookie }),
    http.request(ctx, '/api/tags', { method: 'POST', cookie: adminCookie, body: { name: 'admin-tag' } }),
    http.request(ctx, `/api/tags/${userTagId}`, { method: 'PATCH', cookie: adminCookie, body: { name: 'renamed' } }),
    http.request(ctx, `/api/tags/${userTagId}`, { method: 'DELETE', cookie: adminCookie }),
    http.request(ctx, `/api/articles/${userArticle.id}/tags`, { cookie: adminCookie }),
    http.request(ctx, `/api/articles/${userArticle.id}/tags/${userTagId}`, { method: 'POST', cookie: adminCookie }),
    http.request(ctx, `/api/articles/${userArticle.id}/tags/${userTagId}`, { method: 'DELETE', cookie: adminCookie }),
  ]);
  for (const result of results) assertBusinessDenied(result);
});

test('2. administrator is rejected by vocabulary endpoints', async () => {
  const results = await Promise.all([
    http.request(ctx, `/api/vocabulary/check/${userWord}`, { cookie: adminCookie }),
    http.request(ctx, `/api/vocabulary/${userWord}`, { cookie: adminCookie }),
    http.request(ctx, '/api/vocabulary', {
      method: 'POST', cookie: adminCookie, body: { word: 'admin-word' },
    }),
    http.request(ctx, `/api/vocabulary/${userWord}`, { method: 'DELETE', cookie: adminCookie }),
    http.request(ctx, `/api/articles/${userArticle.id}/vocabulary`, { cookie: adminCookie }),
  ]);
  for (const result of results) assertBusinessDenied(result);
});

test('3. administrator is rejected by article write endpoints', async () => {
  const results = await Promise.all([
    http.request(ctx, '/api/articles', {
      method: 'POST', cookie: adminCookie, body: { title: 'admin article', content: 'body' },
    }),
    http.request(ctx, `/api/articles/${userArticle.id}`, { method: 'DELETE', cookie: adminCookie }),
    http.request(ctx, `/api/articles/${userArticle.id}/analysis`, {
      method: 'DELETE', cookie: adminCookie, body: { text: 'body' },
    }),
    http.request(ctx, '/api/articles/images', {
      method: 'POST', cookie: adminCookie, body: { data: 'data:image/webp;base64,AAAA', mimeType: 'image/webp' },
    }),
    http.request(ctx, '/api/articles/images/from-url', {
      method: 'POST', cookie: adminCookie, body: { url: 'https://example.invalid/image.webp' },
    }),
  ]);
  for (const result of results) assertBusinessDenied(result);
});

test('4. administrator is rejected by sync, translate and analyze endpoints', async () => {
  const results = await Promise.all([
    http.request(ctx, '/api/sync', {
      method: 'POST', cookie: adminCookie, body: { articles: [], vocabulary: [] },
    }),
    http.request(ctx, '/api/translate', {
      method: 'POST', cookie: adminCookie, body: { text: 'hello' },
    }),
    http.request(ctx, '/api/analyze', {
      method: 'POST', cookie: adminCookie, body: { text: 'hello' },
    }),
  ]);
  for (const result of results) assertBusinessDenied(result);
});

test('5. administrator is rejected by private media endpoints', async () => {
  const prefixes = [
    `/api/media/users/${adminUserId}/temp/boundary.webp`,
    `/api/media/users/${adminUserId}/articles/boundary.webp`,
    `/api/media/users/${adminUserId}/articles/${userArticle.id}/boundary.webp`,
  ];
  for (const endpoint of prefixes) {
    const result = await http.request(ctx, endpoint, { cookie: adminCookie });
    assertBusinessDenied(result);
  }
});

test('6. administrator is rejected by legacy uploads routes while user still succeeds', async () => {
  for (const endpoint of [
    `/uploads/articles/${legacyFileName}`,
    `/uploads/articles/${userArticle.id}/${legacyNestedFileName}`,
  ]) {
    const userResult = await http.request(ctx, endpoint, { cookie: userCookie });
    assert.equal(userResult.status, 200, `${endpoint} must work for its owner`);
    const adminResult = await http.request(ctx, endpoint, { cookie: adminCookie });
    assert.equal(adminResult.status, 404, `${endpoint} must deny administrator`);
    assert.equal(adminResult.text, '');
  }
});

test('7. administrator is rejected by self-service export', async () => {
  for (const method of ['GET', 'POST']) {
    const result = await http.request(ctx, '/api/export', {
      method, cookie: adminCookie, body: method === 'POST' ? { browserData: { settings: {} } } : undefined,
    });
    assertBusinessDenied(result);
  }
});

test('8. regular user keeps personal business operations', async () => {
  const tagList = await http.request(ctx, '/api/tags', { cookie: userCookie });
  assert.equal(tagList.status, 200);
  assert.ok(tagList.body.some((tag) => tag.id === userTagId));

  const created = await http.request(ctx, '/api/tags', {
    method: 'POST', cookie: userCookie, body: { name: http.unique('tagname') },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.name.length > 0, true);

  const vocab = await http.request(ctx, `/api/vocabulary/${userWord}`, { cookie: userCookie });
  assert.equal(vocab.status, 200);
  assert.equal(vocab.body.word, userWord);

  const check = await http.request(ctx, `/api/vocabulary/check/${userWord}`, { cookie: userCookie });
  assert.equal(check.status, 200);
  assert.deepEqual(check.body, { saved: true });

  const articleTags = await http.request(ctx, `/api/articles/${userArticle.id}/tags`, { cookie: userCookie });
  assert.equal(articleTags.status, 200);
  assert.ok(Array.isArray(articleTags.body));
});

test('9. guest keeps allowed personal operations', async () => {
  const tagList = await http.request(ctx, '/api/tags', { cookie: guestCookie });
  assert.equal(tagList.status, 200);

  const created = await http.request(ctx, '/api/vocabulary', {
    method: 'POST', cookie: guestCookie, body: { word: http.unique('guestword') },
  });
  assert.equal(created.status, 201);

  const check = await http.request(ctx, `/api/vocabulary/check/${guestWord}`, { cookie: guestCookie });
  assert.equal(check.status, 200);
  assert.deepEqual(check.body, { saved: true });

  const articleTags = await http.request(ctx, `/api/articles/${guestArticle.id}/tags`, { cookie: guestCookie });
  assert.equal(articleTags.status, 200);

  const articleVocab = await http.request(ctx, `/api/articles/${guestArticle.id}/vocabulary`, { cookie: guestCookie });
  assert.equal(articleVocab.status, 200);
  assert.ok(Array.isArray(articleVocab.body));
});

test('10. user cross-owner access remains denied', async () => {
  for (const endpoint of [
    `/api/articles/${otherArticle.id}/tags`,
    `/api/articles/${otherArticle.id}/vocabulary`,
  ]) {
    const result = await http.request(ctx, endpoint, { cookie: userCookie });
    assert.equal(result.status, 404, `${endpoint} must deny cross-owner user`);
    assert.deepEqual(result.body, { error: 'Article not found.' });
  }
});

test('11. guest cross-database access remains denied', async () => {
  for (const endpoint of [
    `/api/articles/${userArticle.id}/tags`,
    `/api/articles/${userArticle.id}/vocabulary`,
  ]) {
    const result = await http.request(ctx, endpoint, { cookie: guestCookie });
    assert.equal(result.status, 404, `${endpoint} must deny guest reading user DB`);
    assert.deepEqual(result.body, { error: 'Article not found.' });
  }
});

test('12. article vocabulary ownership check returns 404 for missing article', async () => {
  const result = await http.request(ctx, `/api/articles/${missingArticleId}/vocabulary`, { cookie: userCookie });
  assert.equal(result.status, 404);
  assert.deepEqual(result.body, { error: 'Article not found.' });
});

test('13. administrator management endpoints remain available', async () => {
  for (const endpoint of ['/api/admin/overview', '/api/admin/users']) {
    const result = await http.request(ctx, endpoint, { cookie: adminCookie });
    assert.equal(result.status, 200, `${endpoint} must remain available to administrator`);
  }
});

test('14. administrator dedicated export remains available', async () => {
  const result = await http.request(ctx, `/api/admin/users/${userAccount.id}/export`, { cookie: adminCookie });
  assert.equal(result.status, 200);
  assert.equal(result.body.app, 'DeepRead');
  assert.equal(result.body.exportScope !== undefined, true);
});

test('15. Eudic sync remains denied for all authenticated roles', async () => {
  for (const cookie of [adminCookie, userCookie, guestCookie]) {
    const result = await http.request(ctx, '/api/eudic/vocabulary', {
      method: 'POST', cookie, body: { word: 'alpha' },
    });
    assert.equal(result.status, 403);
    assert.deepEqual(result.body, { error: 'Vocabulary sync to Eudic is not available.' });
  }
  const anonymous = await http.request(ctx, '/api/eudic/vocabulary', {
    method: 'POST', body: { word: 'alpha' },
  });
  assert.equal(anonymous.status, 401);
});

test('16. vocabulary version endpoint keeps its original behavior', async () => {
  for (const cookie of [adminCookie, userCookie, guestCookie]) {
    const result = await http.request(ctx, '/api/vocabulary/version', { cookie });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { version: 1 });
  }
});

test('17. article vocabulary returns owned words with unchanged response shape', async () => {
  const result = await http.request(ctx, `/api/articles/${userArticle.id}/vocabulary`, { cookie: userCookie });
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.body));
  assert.ok(result.body.includes('admin-boundary-article-word'));
});
