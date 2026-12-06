'use strict';

/**
 * Backend smoke test: verifies the API boots against an isolated temp database
 * and that GET /api/health returns the real response shape defined at
 * backend/server.js:3101-3108 -> res.json({ status: 'ok' }).
 *
 * No real database, no real credentials, no external API calls.
 */

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const helper = require('./helpers/test-db.js');

let ctx;

before(async () => {
  ctx = await helper.bootstrap();
});

after(async () => {
  await helper.cleanup(ctx);
});

test('GET /api/health returns { status: ok } on isolated test database', async () => {
  const response = await fetch(`${ctx.baseUrl}/api/health`, {
    method: 'GET',
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body, { status: 'ok' });

  // Assert the listener is strictly loopback.
  const address = ctx.server.address();
  assert.equal(address.address, '127.0.0.1');
});

test('isolated databases are real files under the temp root', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  assert.equal(path.dirname(ctx.paths.adminDb), ctx.testRoot);
  assert.equal(path.dirname(ctx.paths.guestDb), ctx.testRoot);
  assert.equal(fs.existsSync(ctx.paths.adminDb), true);
  assert.equal(fs.existsSync(ctx.paths.guestDb), true);
});
