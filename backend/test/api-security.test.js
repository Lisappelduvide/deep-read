'use strict';

/**
 * S7-6 API permission, error handling and information-leak tests.
 * Verifies unauthenticated denials, role checks, invalid input handling,
 * and that error responses do not leak DB paths / SQL / secrets / stacks.
 */

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

let ctx;
let userCookie;
let adminCookie;

before(async () => {
  ctx = await helper.bootstrap();
  const user = http.insertAdminUser(ctx, { password: 'SecurityUser123' });
  userCookie = (await http.login(ctx, user.username, user.password)).cookie;

  // Promote bootstrap owner to administrator for admin-scope tests.
  ctx.dbModule.adminDb.prepare("UPDATE auth_users SET role = 'administrator' WHERE id = ?").run(ctx.ownerId);
  const owner = ctx.dbModule.adminDb.prepare('SELECT username FROM auth_users WHERE id = ?').get(ctx.ownerId);
  adminCookie = (await http.login(ctx, owner.username, 'test-password-at-least-12-chars')).cookie;
});

after(async () => {
  await helper.cleanup(ctx);
});

const PROTECTED = [
  '/api/articles',
  '/api/vocabulary',
  '/api/tags',
  '/api/export',
  '/api/admin/overview',
  '/api/admin/users',
];

test('every protected endpoint denies unauthenticated requests with 401', async () => {
  for (const endpoint of PROTECTED) {
    const result = await http.request(ctx, endpoint);
    assert.equal(result.status, 401, `${endpoint} must deny anonymous`);
    assert.deepEqual(result.body, { error: 'Authentication required.' });
  }
});

test('regular user is denied administrator endpoints (403)', async () => {
  for (const endpoint of ['/api/admin/overview', '/api/admin/users']) {
    const result = await http.request(ctx, endpoint, { cookie: userCookie });
    assert.equal(result.status, 403, `${endpoint} must deny regular user`);
  }
});

test('administrator can access their authorized endpoints', async () => {
  const overview = await http.request(ctx, '/api/admin/overview', { cookie: adminCookie });
  assert.equal(overview.status, 200);
  const users = await http.request(ctx, '/api/admin/users', { cookie: adminCookie });
  assert.equal(users.status, 200);
  assert.ok(Array.isArray(users.body));
});

test('invalid article id on protected route returns a clean 404, not 500', async () => {
  const result = await http.request(ctx, `/api/articles/${http.unique('none')}`, { cookie: userCookie });
  assert.equal(result.status, 404);
  assert.deepEqual(result.body, { error: 'Article not found.' });
});

test('invalid tag id returns 400 with a stable error field', async () => {
  const result = await http.request(ctx, '/api/articles?tag=not-a-number', { cookie: userCookie });
  assert.equal(result.status, 400);
  assert.equal(typeof result.body.error, 'string');
});

test('malformed JSON body returns a client error without leaking internals', async () => {
  // DEFECT (production code, confirmed 2026-12-02): Express has no custom
  // error handler, so a malformed JSON body returns the default HTML error
  // page containing a full stack trace AND absolute server paths
  // (e.g. D:\Projects\deep-read\backend\node_modules\...). This assertion
  // intentionally FAILS to preserve the reproducer. Do not weaken it; add a
  // sanitizing error handler in a separately authorized change.
  const response = await fetch(`${ctx.baseUrl}/api/articles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userCookie },
    body: '{ this is not json',
  });
  assert.ok(response.status >= 400 && response.status < 500);
  const text = await response.text();
  assert.ok(!text.includes('D:\\'), 'error body must not expose absolute server paths (KNOWN DEFECT)');
  assert.ok(!text.includes('C:\\'));
  assert.ok(!text.includes('at Object.'));
});

test('admin creation rejects role escalation field in request body', async () => {
  const result = await http.request(ctx, '/api/admin/users', {
    method: 'POST', cookie: adminCookie,
    body: { username: http.unique('escalate'), password: 'LongEnoughPassword123', role: 'administrator' },
  });
  assert.equal(result.status, 400);
  assert.equal(result.body.error, 'Account roles cannot be assigned through this endpoint.');
});

test('error responses do not expose secrets, SQL, absolute paths or stacks', async () => {
  const cases = [
    await http.request(ctx, '/api/articles', { method: 'POST', cookie: userCookie, body: {} }),
    await http.request(ctx, `/api/articles/${http.unique('x')}`, { cookie: userCookie }),
    await http.request(ctx, '/api/admin/overview', { cookie: userCookie }),
  ];
  const forbidden = [
    /D:\\/, /C:\\/, /\/data\/deepread/,
    /SELECT\s+.+\s+FROM/i, /INSERT\s+INTO/i,
    /scrypt\$/, /AUTH_SESSION_SECRET/, /OPENAI_API_KEY/,
    /Authorization:/, /\n\s+at\s+\S+ \(/,
  ];
  for (const result of cases) {
    const text = JSON.stringify(result.body);
    for (const pattern of forbidden) {
      assert.ok(!pattern.test(text), `response leaked ${pattern}: ${text}`);
    }
  }
});

test('health endpoint remains public and does not disclose internals', async () => {
  const result = await http.request(ctx, '/api/health');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { status: 'ok' });
});
