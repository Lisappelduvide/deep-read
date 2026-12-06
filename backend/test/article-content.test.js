'use strict';

/**
 * S7-5 Article content persistence tests.
 * Verifies body/blocks/image metadata survive save+reload; checks cascade
 * cleanup on delete. All uploads go to the isolated temp UPLOADS_PATH
 * configured by helpers/test-db.js. No real image service or production dir.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, before, test } = require('node:test');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

let ctx;
let cookie;
let userId;

before(async () => {
  ctx = await helper.bootstrap();
  const user = http.insertAdminUser(ctx, { password: 'ContentUser123' });
  userId = user.id;
  cookie = (await http.login(ctx, user.username, user.password)).cookie;
});

after(async () => {
  await helper.cleanup(ctx);
});

function save(id, body) {
  return http.request(ctx, '/api/articles', {
    method: 'POST', cookie,
    body: { id, title: 'Content Test', content: body.content, blocks: body.blocks },
  });
}

test('short body survives save and reload byte-for-byte', async () => {
  const id = http.unique('article');
  const content = 'A short body with punctuation, and Ünïcödé ✓.';
  const created = await save(id, { content });
  assert.equal(created.status, 200);
  const fetched = await http.request(ctx, `/api/articles/${id}`, { cookie });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.content, content);
});

test('long body (~50k chars) survives save and reload without truncation', async () => {
  const id = http.unique('article');
  const content = 'LONG_PARAGRAPH_SENTENCE. '.repeat(2000); // ~50k chars
  assert.ok(content.length > 40000);
  const created = await save(id, { content });
  assert.equal(created.status, 200);
  const fetched = await http.request(ctx, `/api/articles/${id}`, { cookie });
  assert.equal(fetched.body.content.length, content.length);
  assert.equal(fetched.body.content, content);
});

test('multi-paragraph body with newlines survives save and reload', async () => {
  const id = http.unique('article');
  const content = ['First paragraph.', 'Second paragraph line one.\nline two.', 'Third paragraph with <tags> & entities.'].join('\n\n');
  await save(id, { content });
  const fetched = await http.request(ctx, `/api/articles/${id}`, { cookie });
  assert.equal(fetched.body.content, content);
});

test('text blocks are persisted and restored in order', async () => {
  const id = http.unique('article');
  const blocks = [
    { id: http.unique('block'), type: 'text', content: 'BLOCK_ONE' },
    { id: http.unique('block'), type: 'text', content: 'BLOCK_TWO' },
  ];
  const created = await save(id, { content: 'blocked body', blocks });
  assert.equal(created.status, 200);
  const fetched = await http.request(ctx, `/api/articles/${id}`, { cookie });
  assert.equal(fetched.body.blocks.length, 2);
  assert.equal(fetched.body.blocks[0].content, 'BLOCK_ONE');
  assert.equal(fetched.body.blocks[1].content, 'BLOCK_TWO');
});

test('image block: uploaded temp image is promoted and persists with thumbnail', async () => {
  const id = http.unique('article');
  // A valid 40x30 PNG encoded inline (produced by sharp once, captured as a
  // literal fixture). No test-process image handles and no network; the server
  // still runs its real sharp pipeline on the upload.
  const base64 = 'iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAPUlEQVRIie3VQQ0AMAwCwGlCE2KRNRnb45L+mzSUO2uezLG4Tj3hineqApnKDCSKxWCxWBwWg8VicV+xeAE9iWj7oKHkXgAAAABJRU5ErkJggg==';
  const upload = await http.request(ctx, '/api/articles/images', {
    method: 'POST', cookie,
    body: { data: `data:image/png;base64,${base64}`, mimeType: 'image/png' },
  });
  assert.equal(upload.status, 201);
  const tempUrl = upload.body.path;
  assert.match(tempUrl, /^\/api\/media\//);

  const blockId = http.unique('block');
  const created = await save(id, {
    content: 'image article',
    blocks: [{ id: blockId, type: 'image', content: tempUrl }],
  });
  assert.equal(created.status, 200);
  const imageBlock = created.body.blocks.find((b) => b.type === 'image');
  assert.ok(imageBlock);
  assert.match(imageBlock.content, /\/articles\//, 'temp path must be promoted to article path');

  const fetched = await http.request(ctx, `/api/articles/${id}`, { cookie });
  const persisted = fetched.body.blocks.find((b) => b.type === 'image');
  assert.ok(persisted);
  assert.equal(persisted.content, imageBlock.content);

  // Regression guard for the production defect fixed in backend/server.js:
  // getArticleBlocks() must SELECT thumbnail so GET /api/articles/:id returns
  // the same thumbnail that is stored in the DB and returned by POST.
  assert.ok(persisted.thumbnail, 'thumbnail must be returned by article detail');

  // Verify the promoted file exists inside the isolated uploads directory.
  // Keep the namespace/user segments so the path maps to
  // uploads/users/<userId>/articles/<articleId>/<fileName>, which is where the
  // production promotion logic writes the file.
  const relative = persisted.content.replace(/^\/api\/media\//, '');
  const filePath = path.join(ctx.paths.uploads, relative);
  assert.equal(fs.existsSync(filePath), true, 'image file must exist in temp uploads');
});

test('editing blocks replaces old blocks and DB reflects new structure', async () => {
  const id = http.unique('article');
  const first = [{ id: http.unique('block'), type: 'text', content: 'OLD_BLOCK' }];
  await save(id, { content: 'edit blocks', blocks: first });
  const second = [{ id: http.unique('block'), type: 'text', content: 'NEW_BLOCK' }];
  const updated = await save(id, { content: 'edit blocks', blocks: second });
  assert.equal(updated.status, 200);
  const rows = ctx.dbModule.adminDb.prepare(
    'SELECT content FROM article_blocks WHERE article_id = ? ORDER BY sort_order'
  ).all(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].content, 'NEW_BLOCK');
});

test('deleting an article cascades to its blocks in DB', async () => {
  const id = http.unique('article');
  await save(id, {
    content: 'cascade body',
    blocks: [{ id: http.unique('block'), type: 'text', content: 'CASCADE_BLOCK' }],
  });
  const before = ctx.dbModule.adminDb.prepare('SELECT COUNT(*) AS n FROM article_blocks WHERE article_id = ?').get(id).n;
  assert.equal(before, 1);
  const response = await http.request(ctx, `/api/articles/${id}`, { method: 'DELETE', cookie });
  assert.equal(response.status, 204);
  const afterCount = ctx.dbModule.adminDb.prepare('SELECT COUNT(*) AS n FROM article_blocks WHERE article_id = ?').get(id).n;
  assert.equal(afterCount, 0, 'article_blocks must cascade on article delete');
});

test('article reload after multiple edits keeps final content and structure', async () => {
  const id = http.unique('article');
  await save(id, { content: 'v1', blocks: [{ id: http.unique('block'), type: 'text', content: 'v1-block' }] });
  await save(id, { content: 'v2 with more text', blocks: [{ id: http.unique('block'), type: 'text', content: 'v2-block' }] });
  await save(id, { content: 'FINAL_VERSION', blocks: [{ id: http.unique('block'), type: 'text', content: 'FINAL_BLOCK' }] });
  const fetched = await http.request(ctx, `/api/articles/${id}`, { cookie });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.content, 'FINAL_VERSION');
  assert.equal(fetched.body.blocks.length, 1);
  assert.equal(fetched.body.blocks[0].content, 'FINAL_BLOCK');
});
