'use strict';

/**
 * Stage 03 batch 1 targeted tests: R1 (atomic article save), R2 (post-delete
 * image cleanup), R5 (thumbnail preservation and validation).
 *
 * Uses only helpers/test-db.js isolated temp databases and temp uploads.
 * Never touches data/*.db or the real uploads directory.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, before, test } = require('node:test');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

// Valid 40x30 PNG fixture (same as article-content.test.js), no network.
const PNG_FIXTURE = 'iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAPUlEQVRIie3VQQ0AMAwCwGlCE2KRNRnb45L+mzSUO2uezLG4Tj3hineqApnKDCSKxWCxWBwWg8VicV+xeAE9iWj7oKHkXgAAAABJRU5ErkJggg==';

let ctx;
let cookie;
let userId;
let cookieB;
let userIdB;

before(async () => {
  ctx = await helper.bootstrap();
  const user = http.insertAdminUser(ctx, { password: 'IntegrityUser123' });
  userId = user.id;
  cookie = (await http.login(ctx, user.username, user.password)).cookie;
  const other = http.insertAdminUser(ctx, { password: 'OtherUser123456' });
  userIdB = other.id;
  cookieB = (await http.login(ctx, other.username, other.password)).cookie;
});

after(async () => {
  await helper.cleanup(ctx);
});

function db() { return ctx.dbModule.adminDb; }

function mediaPath(url) {
  return path.join(ctx.paths.uploads, String(url).replace(/^\/api\/media\//, ''));
}

async function uploadTempImage(activeCookie = cookie) {
  const result = await http.request(ctx, '/api/articles/images', {
    method: 'POST',
    cookie: activeCookie,
    body: { data: `data:image/png;base64,${PNG_FIXTURE}`, mimeType: 'image/png' },
  });
  assert.equal(result.status, 201, `upload failed: ${JSON.stringify(result.body)}`);
  assert.match(result.body.path, /^\/api\/media\//);
  return result.body.path;
}

function save(activeCookie, id, body) {
  return http.request(ctx, '/api/articles', {
    method: 'POST',
    cookie: activeCookie,
    body: {
      id,
      title: body.title || 'Integrity Test',
      content: body.content || 'body content',
      ...(Array.isArray(body.blocks) ? { blocks: body.blocks } : {}),
    },
  });
}

function blocksOf(id, database = db()) {
  return database.prepare('SELECT id, type, content, thumbnail, sort_order FROM article_blocks WHERE article_id = ? ORDER BY sort_order').all(id);
}

function articleOf(id) {
  return db().prepare('SELECT id, title, content, user_id FROM articles WHERE id = ?').get(id);
}

function seedArticle(id, ownerId = userId) {
  const now = new Date().toISOString();
  db().prepare(`INSERT INTO articles (id, title, content, highlights, user_id, created_at, updated_at)
    VALUES (?, ?, ?, '[]', ?, ?, ?)`).run(id, 'ORIGINAL', 'original body', ownerId, now, now);
  return now;
}

async function saveImageArticle(id, activeCookie = cookie) {
  const tempUrl = await uploadTempImage(activeCookie);
  const targetDb = tempUrl.startsWith('/api/media/guest/') ? ctx.dbModule.guestDb : db();
  const result = await save(activeCookie, id, {
    content: 'image article',
    blocks: [{ id: http.unique('block'), type: 'image', content: tempUrl }],
  });
  assert.equal(result.status, 200, `save failed: ${JSON.stringify(result.body)}`);
  const block = blocksOf(id, targetDb).find((item) => item.type === 'image');
  assert.ok(block, 'image block must be persisted');
  return { url: block.content, thumbnail: block.thumbnail, tempUrl };
}

// ---------------------------------------------------------------------------
// R1 — atomic article save
// ---------------------------------------------------------------------------

test('R1-1 normal save persists article row and every block', async () => {
  const id = http.unique('article');
  const first = { id: http.unique('block'), type: 'text', content: 'FIRST' };
  const second = { id: http.unique('block'), type: 'text', content: 'SECOND' };
  const result = await save(cookie, id, { content: 'two blocks', blocks: [first, second] });
  assert.equal(result.status, 200);
  assert.equal(articleOf(id).content, 'two blocks');
  const rows = blocksOf(id);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.content), ['FIRST', 'SECOND']);
});

test('R1-2 duplicate block id makes INSERT fail; article row and blocks roll back', async () => {
  const id = http.unique('article');
  seedArticle(id);
  const originalBlockId = http.unique('block');
  assert.equal((await save(cookie, id, {
    title: 'ORIGINAL',
    content: 'original body',
    blocks: [{ id: originalBlockId, type: 'text', content: 'ORIGINAL BLOCK' }],
  })).status, 200);
  const before = blocksOf(id);

  const duplicateId = http.unique('block');
  const result = await save(cookie, id, {
    title: 'SHOULD-NOT-PERSIST',
    content: 'should not persist',
    blocks: [
      { id: duplicateId, type: 'text', content: 'NEW ONE' },
      { id: duplicateId, type: 'text', content: 'NEW TWO' },
    ],
  });
  assert.equal(result.status, 500);
  assert.equal(articleOf(id).title, 'ORIGINAL');
  assert.equal(articleOf(id).content, 'original body');
  assert.deepEqual(blocksOf(id), before);
});

test('R1-3 image processing failure leaves original article intact', async () => {
  const id = http.unique('article');
  seedArticle(id);
  const blockId = http.unique('block');
  assert.equal((await save(cookie, id, {
    title: 'ORIGINAL',
    content: 'original body',
    blocks: [{ id: blockId, type: 'text', content: 'ORIGINAL BLOCK' }],
  })).status, 200);
  const before = blocksOf(id);

  const tempUrl = await uploadTempImage();
  fs.writeFileSync(mediaPath(tempUrl), Buffer.from('not a real webp image'));
  const result = await save(cookie, id, {
    title: 'SHOULD-NOT-PERSIST',
    content: 'broken image',
    blocks: [{ id: http.unique('block'), type: 'image', content: tempUrl }],
  });
  assert.equal(result.status, 500);
  assert.equal(articleOf(id).title, 'ORIGINAL');
  assert.deepEqual(blocksOf(id), before);
  assert.equal(fs.readdirSync(path.join(ctx.paths.uploads, 'users', String(userId), 'articles', id)).length, 0);
  assert.equal(fs.existsSync(mediaPath(tempUrl)), true, 'temp source must be preserved for retry');
});

test('R1-4 DB commit failure removes staged files and preserves temp sources', async () => {
  const id = http.unique('article');
  seedArticle(id);
  const tempA = await uploadTempImage();
  const tempB = await uploadTempImage();
  const sharedBlockId = http.unique('block');

  const result = await save(cookie, id, {
    title: 'SHOULD-NOT-PERSIST',
    content: 'commit failure',
    blocks: [
      { id: sharedBlockId, type: 'image', content: tempA },
      { id: sharedBlockId, type: 'image', content: tempB },
    ],
  });
  assert.equal(result.status, 500);
  assert.equal(articleOf(id).title, 'ORIGINAL');
  assert.equal(blocksOf(id).length, 0);
  assert.equal(fs.existsSync(mediaPath(tempA)), true);
  assert.equal(fs.existsSync(mediaPath(tempB)), true);
  const articleDir = path.join(ctx.paths.uploads, 'users', String(userId), 'articles', id);
  assert.equal(fs.existsSync(articleDir) ? fs.readdirSync(articleDir).length : 0, 0);
});

test('R1-5 concurrent saves of one article leave a complete single block set', async () => {
  const id = http.unique('article');
  const idsA = [http.unique('block'), http.unique('block'), http.unique('block')];
  const idsB = [http.unique('block'), http.unique('block'), http.unique('block')];
  const [a, b] = await Promise.all([
    save(cookie, id, {
      content: 'concurrent A',
      blocks: idsA.map((blockId, index) => ({ id: blockId, type: 'text', content: `A-${index}` })),
    }),
    save(cookie, id, {
      content: 'concurrent B',
      blocks: idsB.map((blockId, index) => ({ id: blockId, type: 'text', content: `B-${index}` })),
    }),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const rows = blocksOf(id);
  assert.equal(rows.length, 3);
  const owner = idsA.includes(rows[0].id) ? 'A' : 'B';
  const expectedIds = owner === 'A' ? idsA : idsB;
  assert.deepEqual(rows.map((row) => row.id), expectedIds);
  assert.ok(['concurrent A', 'concurrent B'].includes(articleOf(id).content));
});

test('R1-6 concurrent saves keep an image referenced by both requests', async () => {
  const id = http.unique('article');
  const seeded = await saveImageArticle(id);
  const existingBlock = blocksOf(id).find((item) => item.type === 'image');
  const [a, b] = await Promise.all([
    save(cookie, id, {
      content: 'keep image A',
      blocks: [existingBlock, { id: http.unique('block'), type: 'text', content: 'EXTRA A' }],
    }),
    save(cookie, id, {
      content: 'keep image B',
      blocks: [existingBlock, { id: http.unique('block'), type: 'text', content: 'EXTRA B' }],
    }),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(fs.existsSync(mediaPath(seeded.url)), true);
  assert.equal(fs.existsSync(mediaPath(seeded.thumbnail)), true);
  assert.ok(blocksOf(id).some((item) => item.content === seeded.url));
});

// ---------------------------------------------------------------------------
// R2 — post-delete image cleanup
// ---------------------------------------------------------------------------

test('R2-1 deleting an article removes its image and thumbnail files', async () => {
  const id = http.unique('article');
  const seeded = await saveImageArticle(id);
  assert.equal(fs.existsSync(mediaPath(seeded.url)), true);
  assert.equal(fs.existsSync(mediaPath(seeded.thumbnail)), true);

  const result = await http.request(ctx, `/api/articles/${id}`, { method: 'DELETE', cookie });
  assert.equal(result.status, 204);
  assert.equal(articleOf(id), undefined);
  assert.equal(fs.existsSync(mediaPath(seeded.url)), false);
  assert.equal(fs.existsSync(mediaPath(seeded.thumbnail)), false);
  assert.equal(fs.existsSync(path.dirname(mediaPath(seeded.url))), false);
});

test('R2-2 deleting an article with two images removes all four files', async () => {
  const id = http.unique('article');
  const tempA = await uploadTempImage();
  const tempB = await uploadTempImage();
  const result = await save(cookie, id, {
    content: 'two images',
    blocks: [
      { id: http.unique('block'), type: 'image', content: tempA },
      { id: http.unique('block'), type: 'image', content: tempB },
    ],
  });
  assert.equal(result.status, 200);
  const rows = blocksOf(id);
  assert.equal(rows.length, 2);
  const files = rows.flatMap((row) => [mediaPath(row.content), mediaPath(row.thumbnail)]);
  for (const file of files) assert.equal(fs.existsSync(file), true);

  assert.equal((await http.request(ctx, `/api/articles/${id}`, { method: 'DELETE', cookie })).status, 204);
  for (const file of files) assert.equal(fs.existsSync(file), false);
});

test('R2-3 shared image survives deletion of the article that uploaded it', async () => {
  const id = http.unique('article');
  const seeded = await saveImageArticle(id);
  const otherId = http.unique('article');
  const now = new Date().toISOString();
  db().prepare(`INSERT INTO articles (id, title, content, highlights, user_id, created_at, updated_at)
    VALUES (?, ?, ?, '[]', ?, ?, ?)`).run(otherId, 'SHARED', 'shared body', userId, now, now);
  db().prepare(`INSERT INTO article_blocks (id, article_id, type, content, thumbnail, sort_order, created_at)
    VALUES (?, ?, 'image', ?, ?, 0, ?)`).run(http.unique('block'), otherId, seeded.url, seeded.thumbnail, now);

  assert.equal((await http.request(ctx, `/api/articles/${id}`, { method: 'DELETE', cookie })).status, 204);
  assert.equal(fs.existsSync(mediaPath(seeded.url)), true);
  assert.equal(fs.existsSync(mediaPath(seeded.thumbnail)), true);
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM article_blocks WHERE article_id = ?').get(otherId).n, 1);
});

test('R2-4 failed DB delete keeps images untouched', async () => {
  const id = http.unique('article');
  const seeded = await saveImageArticle(id);
  db().exec(`CREATE TRIGGER fail_article_delete BEFORE DELETE ON articles
    BEGIN SELECT RAISE(ABORT, 'simulated delete failure'); END;`);
  try {
    const result = await http.request(ctx, `/api/articles/${id}`, { method: 'DELETE', cookie });
    assert.equal(result.status, 500);
    assert.ok(articleOf(id), 'article row must remain');
    assert.equal(fs.existsSync(mediaPath(seeded.url)), true);
    assert.equal(fs.existsSync(mediaPath(seeded.thumbnail)), true);
  } finally {
    db().exec('DROP TRIGGER fail_article_delete');
  }
});

test('R2-5 user A cannot delete user B article or affect B images', async () => {
  const id = http.unique('article');
  const seeded = await saveImageArticle(id, cookieB);
  const result = await http.request(ctx, `/api/articles/${id}`, { method: 'DELETE', cookie });
  assert.equal(result.status, 404);
  assert.ok(articleOf(id));
  assert.equal(fs.existsSync(mediaPath(seeded.url)), true);
  assert.equal(fs.existsSync(mediaPath(seeded.thumbnail)), true);
});

test('R2-6 guest namespace images are cleaned on guest article delete', async () => {
  const guestUser = http.insertGuestUser(ctx, { password: 'GuestIntegrity123' });
  const previousGuest = process.env.GUEST_USERNAME;
  process.env.GUEST_USERNAME = guestUser.username;
  http.setGuestAccess(ctx, true);
  try {
    const guestCookie = (await http.login(ctx, guestUser.username, guestUser.password)).cookie;
    assert.ok(guestCookie);
    const id = http.unique('guest-article');
    const seeded = await saveImageArticle(id, guestCookie);
    assert.match(seeded.url, /^\/api\/media\/guest\//);
    assert.equal(fs.existsSync(mediaPath(seeded.url)), true);
    assert.equal((await http.request(ctx, `/api/articles/${id}`, { method: 'DELETE', cookie: guestCookie })).status, 204);
    assert.equal(fs.existsSync(mediaPath(seeded.url)), false);
    assert.equal(fs.existsSync(mediaPath(seeded.thumbnail)), false);
  } finally {
    if (previousGuest === undefined) delete process.env.GUEST_USERNAME;
    else process.env.GUEST_USERNAME = previousGuest;
  }
});

// ---------------------------------------------------------------------------
// R5 — thumbnail preservation and validation
// ---------------------------------------------------------------------------

test('R5-1 new image article stores a valid thumbnail', async () => {
  const id = http.unique('article');
  const seeded = await saveImageArticle(id);
  const block = blocksOf(id).find((item) => item.type === 'image');
  assert.equal(block.thumbnail, seeded.thumbnail);
  assert.match(block.thumbnail, /_thumb\.webp$/);
  assert.equal(fs.existsSync(mediaPath(block.thumbnail)), true);
});

test('R5-2 editing only the title keeps the thumbnail', async () => {
  const id = http.unique('article');
  await saveImageArticle(id);
  const before = blocksOf(id);
  const fetched = await http.request(ctx, `/api/articles/${id}`, { cookie });
  assert.equal(fetched.status, 200);
  const result = await save(cookie, id, { title: 'RENAMED', content: 'body content', blocks: fetched.body.blocks });
  assert.equal(result.status, 200);
  assert.equal(articleOf(id).title, 'RENAMED');
  assert.deepEqual(blocksOf(id), before);
});

test('R5-3 editing the body keeps the thumbnail', async () => {
  const id = http.unique('article');
  await saveImageArticle(id);
  const before = blocksOf(id);
  const fetched = await http.request(ctx, `/api/articles/${id}`, { cookie });
  const result = await save(cookie, id, { content: 'edited body', blocks: fetched.body.blocks });
  assert.equal(result.status, 200);
  assert.equal(articleOf(id).content, 'edited body');
  assert.deepEqual(blocksOf(id), before);
});

test('R5-4 GET article detail returns the stored thumbnail', async () => {
  const id = http.unique('article');
  const seeded = await saveImageArticle(id);
  const fetched = await http.request(ctx, `/api/articles/${id}`, { cookie });
  assert.equal(fetched.status, 200);
  const block = fetched.body.blocks.find((item) => item.type === 'image');
  assert.equal(block.thumbnail, seeded.thumbnail);
  assert.equal(block.content, seeded.url);
});

test('R5-5 foreign or temp thumbnail URLs are rejected', async () => {
  const id = http.unique('article');
  const seeded = await saveImageArticle(id);
  const block = blocksOf(id).find((item) => item.type === 'image');
  const foreignThumb = `/api/media/users/${userIdB}/articles/${id}/fake_thumb.webp`;
  const foreignResult = await save(cookie, id, {
    blocks: [{ ...block, thumbnail: foreignThumb }],
  });
  assert.equal(foreignResult.status, 400);
  assert.equal(blocksOf(id).find((item) => item.type === 'image').thumbnail, seeded.thumbnail);

  const tempThumb = seeded.tempUrl.replace(/\.webp$/, '_thumb.webp');
  const tempResult = await save(cookie, id, {
    blocks: [{ ...block, thumbnail: tempThumb }],
  });
  assert.equal(tempResult.status, 400);
  assert.equal(blocksOf(id).find((item) => item.type === 'image').thumbnail, seeded.thumbnail);
});

test('R5-6 legacy article without thumbnail stays readable and editable', async () => {
  const id = http.unique('article');
  const seeded = await saveImageArticle(id);
  const block = blocksOf(id).find((item) => item.type === 'image');
  db().prepare('UPDATE article_blocks SET thumbnail = NULL WHERE id = ?').run(block.id);

  const fetched = await http.request(ctx, `/api/articles/${id}`, { cookie });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.blocks.find((item) => item.type === 'image').thumbnail, null);

  const result = await save(cookie, id, { title: 'LEGACY EDIT', blocks: fetched.body.blocks });
  assert.equal(result.status, 200);
  assert.equal(blocksOf(id).find((item) => item.type === 'image').thumbnail, null);
  assert.equal(fs.existsSync(mediaPath(seeded.url)), true);
});
