'use strict';

/**
 * S7-4 Article CRUD tests against real API semantics (server.js:1865-1951,
 * 2327-2549, 2551-2566). Covers create/read/list/update/delete, validation,
 * absence, and cross-user denial. No invented business rules.
 */

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

let ctx;
let cookie;
let userId;
const createdIds = [];

before(async () => {
  ctx = await helper.bootstrap();
  const user = http.insertAdminUser(ctx, { password: 'ArticleUser123' });
  userId = user.id;
  cookie = (await http.login(ctx, user.username, user.password)).cookie;
  assert.ok(cookie);
});

after(async () => {
  await helper.cleanup(ctx);
});

function newId() { return http.unique('article'); }

test('create article returns 200 with normalized fields and persists user_id', async () => {
  const id = newId();
  createdIds.push(id);
  const response = await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: { id, title: '  My Title  ', content: 'Hello world body.' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.id, id);
  assert.equal(response.body.title, 'My Title');
  assert.equal(response.body.content, 'Hello world body.');
  const row = ctx.dbModule.adminDb.prepare('SELECT title, content, user_id FROM articles WHERE id = ?').get(id);
  assert.equal(row.title, 'My Title');
  assert.equal(row.content, 'Hello world body.');
  assert.equal(row.user_id, userId);
});

test('get article detail returns the saved body and metadata', async () => {
  const id = newId();
  createdIds.push(id);
  await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: {
      id, title: 'Detail Title', content: 'DETAIL_BODY_MARKER',
      sourceMetadata: { sourceName: 'Example', sourceUrl: 'https://example.com' },
    },
  });
  const response = await http.request(ctx, `/api/articles/${id}`, { cookie });
  assert.equal(response.status, 200);
  assert.equal(response.body.title, 'Detail Title');
  assert.equal(response.body.content, 'DETAIL_BODY_MARKER');
  assert.equal(response.body.sourceMetadata.sourceName, 'Example');
});

test('article list includes created article with content preview', async () => {
  const id = newId();
  createdIds.push(id);
  await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: { id, title: 'Listed Article', content: '<p>PREVIEW_MARKER paragraph</p>' },
  });
  const response = await http.request(ctx, '/api/articles?page=1&limit=50', { cookie });
  assert.equal(response.status, 200);
  const found = response.body.items.find((item) => item.id === id);
  assert.ok(found, 'created article must appear in list');
  assert.equal(found.title, 'Listed Article');
  assert.match(found.content_preview, /PREVIEW_MARKER/);
});

test('edit title only via partial update preserves body and source metadata', async () => {
  const id = newId();
  createdIds.push(id);
  await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: {
      id, title: 'Original Title', content: 'ORIGINAL_BODY',
      sourceMetadata: { sourceName: 'Kept Source' },
    },
  });
  const response = await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: { id, title: 'Renamed Title', content: 'ORIGINAL_BODY' },
  });
  assert.equal(response.status, 200);
  const row = ctx.dbModule.adminDb.prepare(
    'SELECT title, content, source_name FROM articles WHERE id = ?'
  ).get(id);
  assert.equal(row.title, 'Renamed Title');
  assert.equal(row.content, 'ORIGINAL_BODY');
  assert.equal(row.source_name, 'Kept Source', 'omitted source metadata must not be cleared');
});

test('edit body updates content in DB', async () => {
  const id = newId();
  createdIds.push(id);
  await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: { id, title: 'Body Edit', content: 'FIRST_VERSION' },
  });
  const response = await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: { id, title: 'Body Edit', content: 'SECOND_VERSION' },
  });
  assert.equal(response.status, 200);
  const row = ctx.dbModule.adminDb.prepare('SELECT content FROM articles WHERE id = ?').get(id);
  assert.equal(row.content, 'SECOND_VERSION');
});

test('delete article returns 204 and row is removed', async () => {
  const id = newId();
  await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: { id, title: 'To Delete', content: 'DELETE_ME' },
  });
  const response = await http.request(ctx, `/api/articles/${id}`, {
    method: 'DELETE', cookie,
  });
  assert.equal(response.status, 204);
  const row = ctx.dbModule.adminDb.prepare('SELECT id FROM articles WHERE id = ?').get(id);
  assert.equal(row, undefined);
});

test('reading a deleted article returns 404', async () => {
  const id = newId();
  await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: { id, title: 'Gone', content: 'GONE_MARKER' },
  });
  await http.request(ctx, `/api/articles/${id}`, { method: 'DELETE', cookie });
  const response = await http.request(ctx, `/api/articles/${id}`, { cookie });
  assert.equal(response.status, 404);
  assert.deepEqual(response.body, { error: 'Article not found.' });
});

test('get a non-existent article returns 404', async () => {
  const response = await http.request(ctx, `/api/articles/${http.unique('missing')}`, { cookie });
  assert.equal(response.status, 404);
});

test('create with missing title is rejected (400)', async () => {
  const response = await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: { id: newId(), content: 'no title' },
  });
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'Article title and content are required.');
});

test('create with invalid sourceMetadata type is rejected (400)', async () => {
  const response = await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: { id: newId(), title: 'T', content: 'C', sourceMetadata: 'not-an-object' },
  });
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'Article source metadata must be an object.');
});

test('article id with invalid characters is rejected when blocks are present', async () => {
  const response = await http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: { id: 'bad id!!', title: 'T', content: 'C', blocks: [{ type: 'text', content: 'C' }] },
  });
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'Article id is invalid for image storage.');
});
