'use strict';

/**
 * S2-2 login rate-limit identity tests.
 *
 * Unit tests use synthetic req objects to exercise trusted/untrusted proxy
 * boundaries. HTTP integration tests use the isolated Express app and X-Real-IP
 * headers to simulate distinct real clients behind a loopback reverse proxy.
 */

const assert = require('node:assert/strict');
const { after, before, describe, test } = require('node:test');
const { getClientIp, isTrustedProxyAddress } = require('../client-ip.js');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

function fakeReq(socketAddress, headers = {}) {
  return { socket: { remoteAddress: socketAddress }, headers };
}

describe('S2-2 client IP extraction', () => {
  test('untrusted TCP peer ignores X-Real-IP and X-Forwarded-For', () => {
    const req = fakeReq('203.0.113.5', {
      'x-real-ip': '198.51.100.9',
      'x-forwarded-for': '192.0.2.7',
    });
    assert.equal(isTrustedProxyAddress('203.0.113.5'), false);
    assert.equal(getClientIp(req), '203.0.113.5');
  });

  test('loopback proxy trusts valid X-Real-IP but ignores X-Forwarded-For', () => {
    assert.equal(getClientIp(fakeReq('127.0.0.1', { 'x-real-ip': '198.51.100.23' })), '198.51.100.23');
    assert.equal(getClientIp(fakeReq('127.0.0.1', { 'x-forwarded-for': '198.51.100.24' })), '127.0.0.1');
  });

  test('missing or invalid X-Real-IP falls back to socket address', () => {
    assert.equal(getClientIp(fakeReq('127.0.0.1', {})), '127.0.0.1');
    assert.equal(getClientIp(fakeReq('127.0.0.1', { 'x-real-ip': 'not-an-ip' })), '127.0.0.1');
    assert.equal(getClientIp(fakeReq('127.0.0.1', { 'x-real-ip': '198.51.100.25:443' })), '127.0.0.1');
  });

  test('IPv6 loopback and IPv4-mapped loopback are trusted proxy addresses', () => {
    assert.equal(isTrustedProxyAddress('::1'), true);
    assert.equal(isTrustedProxyAddress('::ffff:127.0.0.1'), true);
    assert.equal(getClientIp(fakeReq('::ffff:127.0.0.1', { 'x-real-ip': '198.51.100.26' })), '198.51.100.26');
    assert.equal(isTrustedProxyAddress('::ffff:10.0.0.1'), false);
  });
});

describe('S2-2 login rate limiting through isolated HTTP app', () => {
  let ctx;
  let account;
  let ipCounter = 0;

  function nextIp() {
    ipCounter += 1;
    return `203.0.113.${ipCounter}`;
  }

  async function failedLogin(ip, extraHeaders = {}) {
    return http.request(ctx, '/api/auth/login', {
      method: 'POST',
      headers: { 'x-real-ip': ip, ...extraHeaders },
      body: { username: account.username, password: 'DefinitelyWrong123' },
    });
  }

  async function successfulLogin(ip) {
    return http.request(ctx, '/api/auth/login', {
      method: 'POST',
      headers: { 'x-real-ip': ip },
      body: { username: account.username, password: account.password },
    });
  }

  before(async () => {
    ctx = await helper.bootstrap();
    account = http.insertAdminUser(ctx, { password: 'RateLimitPass123' });
  });

  after(async () => {
    await helper.cleanup(ctx);
  });

  test('different real clients have independent failure counters', async () => {
    const clientA = nextIp();
    const clientB = nextIp();

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const result = await failedLogin(clientA);
      assert.equal(result.status, 401, `client A attempt ${attempt + 1} should be 401`);
    }
    const lockedA = await failedLogin(clientA);
    assert.equal(lockedA.status, 429);
    assert.deepEqual(lockedA.body, { error: 'Too many login attempts. Try again later.' });

    const clientBAfterALocked = await failedLogin(clientB);
    assert.equal(clientBAfterALocked.status, 401, 'client B must not inherit client A failures');

    const loginB = await successfulLogin(clientB);
    assert.equal(loginB.status, 200, 'client B must still be able to log in');
  });

  test('client B reaching the threshold does not alter client A state', async () => {
    const clientA = nextIp();
    const clientB = nextIp();

    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.equal((await failedLogin(clientA)).status, 401);
    }
    assert.equal((await failedLogin(clientA)).status, 429);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.equal((await failedLogin(clientB)).status, 401);
    }
    assert.equal((await failedLogin(clientB)).status, 429);
    assert.equal((await failedLogin(clientA)).status, 429, 'client A must remain locked');
  });

  test('successful login clears only the current client counter', async () => {
    const clientA = nextIp();
    const clientB = nextIp();

    for (let attempt = 0; attempt < 9; attempt += 1) {
      assert.equal((await failedLogin(clientA)).status, 401);
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.equal((await failedLogin(clientB)).status, 401);
    }
    assert.equal((await failedLogin(clientB)).status, 429);

    assert.equal((await successfulLogin(clientA)).status, 200);
    const afterSuccess = await failedLogin(clientA);
    assert.equal(afterSuccess.status, 401, 'client A counter must be cleared by its own success');
    assert.equal((await failedLogin(clientB)).status, 429, 'client B counter must remain locked');
  });

  test('forged X-Forwarded-For cannot change the rate-limit identity', async () => {
    const client = nextIp();

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const result = await failedLogin(client, { 'x-forwarded-for': `198.51.100.${100 + attempt}` });
      assert.equal(result.status, 401);
    }
    const locked = await failedLogin(client, { 'x-forwarded-for': '192.0.2.200' });
    assert.equal(locked.status, 429, 'same X-Real-IP must stay locked despite changed XFF');

    const differentClient = nextIp();
    const other = await failedLogin(differentClient, { 'x-forwarded-for': '192.0.2.200' });
    assert.equal(other.status, 401, 'a different X-Real-IP must not inherit the lock');
  });

  test('invalid X-Real-IP falls back to the loopback socket identity', async () => {
    // No other test in this file uses the bare socket identity, so this bucket
    // is isolated from the X-Real-IP buckets above.
    const invalid = 'not-an-ip';
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const result = await failedLogin(invalid);
      assert.equal(result.status, 401);
    }
    const locked = await failedLogin(invalid);
    assert.equal(locked.status, 429);
  });
});
