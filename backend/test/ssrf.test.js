'use strict';

/**
 * S2-1 SSRF regression tests.
 *
 * All network behaviour is simulated or bound to an injected connector. No
 * test contacts a real private network, cloud metadata service or production
 * server. The connection-target tests exercise the actual Undici connector
 * implementation with injected net/tls connect functions.
 */

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { after, before, describe, test } = require('node:test');
const {
  createRemoteImageGuard,
  RemoteImageError,
} = require('../remote-image-guard.js');
const helper = require('./helpers/test-db.js');
const http = require('./helpers/http.js');

const VALID_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAPUlEQVRIie3VQQ0AMAwCwGlCE2KRNRnb45L+mzSUO2uezLG4Tj3hineqApnKDCSKxWCxWBwWg8VicV+xeAE9iWj7oKHkXgAAAABJRU5ErkJggg==';
const VALID_PNG = Buffer.from(VALID_PNG_BASE64, 'base64');

function makeBody(chunks) {
  let index = 0;
  return {
    async cancel() {},
    getReader() {
      return {
        async read() {
          if (index < chunks.length) return { done: false, value: chunks[index++] };
          return { done: true, value: undefined };
        },
        async cancel() {},
        releaseLock() {},
      };
    },
  };
}

function makeResponse(options = {}) {
  const {
    status = 200,
    headers = {},
    body = VALID_PNG,
    url = 'https://public.example/image.png',
  } = options;
  return {
    status,
    statusText: '',
    ok: status >= 200 && status < 300,
    headers: new Headers(headers),
    body: body === null ? null : makeBody(Array.isArray(body) ? body : [body]),
    url,
  };
}

function makeGuard(overrides = {}) {
  return createRemoteImageGuard({
    proxyUrl: '', // tests must not depend on ambient proxy configuration
    lookup: async () => [{ address: '8.8.8.8', family: 4 }],
    fetch: async () => makeResponse(),
    ...overrides,
  });
}

async function assertRejected(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof RemoteImageError, `expected RemoteImageError, got ${error && error.name}`);
    assert.equal(error.code, code);
    return true;
  });
}

function fakeSocket(eventName) {
  const socket = new EventEmitter();
  socket.setNoDelay = () => {};
  socket.destroy = () => {};
  process.nextTick(() => socket.emit(eventName));
  return socket;
}

describe('S2-1 URL and IP validation', () => {
  test('rejects localhost, *.localhost, credentials, bad protocols and non-default ports before network I/O', async () => {
    let fetchCalls = 0;
    const guard = makeGuard({ fetch: async () => { fetchCalls += 1; return makeResponse(); } });
    const cases = [
      ['http://localhost/image.png', 'BLOCKED_HOST'],
      ['http://foo.localhost/image.png', 'BLOCKED_HOST'],
      ['http://user:pass@public.example/image.png', 'CREDENTIALS_IN_URL'],
      ['file:///etc/passwd', 'UNSUPPORTED_PROTOCOL'],
      ['http://public.example:8080/image.png', 'INVALID_PORT'],
      ['https://public.example:80/image.png', 'INVALID_PORT'],
      ['not a url', 'INVALID_URL'],
    ];
    for (const [url, code] of cases) {
      await assertRejected(guard.downloadRemoteImage(url), code);
    }
    assert.equal(fetchCalls, 0, 'blocked URLs must never reach fetch');
  });

  test('rejects loopback, private, link-local, metadata and reserved IP literals', async () => {
    const guard = makeGuard();
    const blocked = [
      'http://127.0.0.1/',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://0.0.0.0/',
      'http://100.64.0.1/',
      'http://198.18.0.1/',
      'http://224.0.0.1/',
      'http://240.0.0.1/',
      'http://2130706433/',
      'http://0xa9fea9fe/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[fc00::1]/',
      'http://[fe80::1]/',
      'http://[ff00::1]/',
      'http://[2001:db8::1]/',
      'http://[2002:7f00:1::]/',
    ];
    for (const url of blocked) {
      await assertRejected(guard.downloadRemoteImage(url), 'BLOCKED_IP');
    }
  });

  test('rejects DNS failure, empty results and any mixed private/public result', async () => {
    await assertRejected(
      makeGuard({ lookup: async () => { throw new Error('ENOTFOUND'); } }).downloadRemoteImage('http://public.example/a.png'),
      'DNS_FAILURE'
    );
    await assertRejected(
      makeGuard({ lookup: async () => [] }).downloadRemoteImage('http://public.example/a.png'),
      'DNS_FAILURE'
    );
    await assertRejected(
      makeGuard({
        lookup: async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.2', family: 4 }],
      }).downloadRemoteImage('http://public.example/a.png'),
      'BLOCKED_IP'
    );
  });

  test('rejects proxy mode instead of silently bypassing IP binding', async () => {
    let fetchCalls = 0;
    const guard = makeGuard({
      proxyUrl: 'http://127.0.0.1:7890',
      fetch: async () => { fetchCalls += 1; return makeResponse(); },
    });
    await assertRejected(guard.downloadRemoteImage('https://public.example/a.png'), 'PROXY_NOT_SUPPORTED');
    assert.equal(fetchCalls, 0);
  });
});

describe('S2-1 redirects and download limits', () => {
  test('rejects a public-to-private redirect before the second hop connects', async () => {
    const calls = [];
    const guard = makeGuard({
      fetch: async (url) => {
        calls.push(url);
        if (calls.length === 1) {
          return makeResponse({ status: 302, headers: { location: 'http://127.0.0.1/internal' }, body: null });
        }
        return makeResponse();
      },
    });
    await assertRejected(guard.downloadRemoteImage('https://public.example/start.png'), 'BLOCKED_IP');
    assert.equal(calls.length, 1, 'second hop must not be fetched after private redirect target is detected');
  });

  test('allows public-to-public redirects and resolves relative Location', async () => {
    const calls = [];
    const guard = makeGuard({
      fetch: async (url) => {
        calls.push(url);
        if (calls.length === 1) {
          return makeResponse({
            status: 302,
            headers: { location: 'images/final.png' },
            body: null,
            url: 'https://public.example/a/start.png',
          });
        }
        return makeResponse({
          headers: { 'content-type': 'image/png' },
          url: 'https://public.example/a/images/final.png',
        });
      },
    });
    const result = await guard.downloadRemoteImage('https://public.example/a/start.png');
    assert.deepEqual(calls, ['https://public.example/a/start.png', 'https://public.example/a/images/final.png']);
    assert.equal(result.finalUrl, 'https://public.example/a/images/final.png');
  });

  test('rejects redirect loops and more than 3 redirects', async () => {
    const loopGuard = makeGuard({
      fetch: async (url) => makeResponse({
        status: 302,
        headers: { location: url.endsWith('/a') ? 'https://public.example/b' : 'https://public.example/a' },
        body: null,
      }),
    });
    await assertRejected(loopGuard.downloadRemoteImage('https://public.example/a'), 'REDIRECT_LOOP');

    let hop = 0;
    const manyGuard = makeGuard({
      fetch: async () => {
        hop += 1;
        return makeResponse({ status: 302, headers: { location: `https://public.example/hop${hop + 1}` }, body: null });
      },
    });
    await assertRejected(manyGuard.downloadRemoteImage('https://public.example/hop0'), 'TOO_MANY_REDIRECTS');
  });

  test('rejects non-image content, oversized declared body and oversized stream', async () => {
    await assertRejected(
      makeGuard({
        fetch: async () => makeResponse({ headers: { 'content-type': 'text/html' }, body: Buffer.from('<html>') }),
      }).downloadRemoteImage('https://public.example/a.png'),
      'BAD_CONTENT_TYPE'
    );
    await assertRejected(
      makeGuard({
        fetch: async () => makeResponse({
          headers: { 'content-type': 'image/png', 'content-length': String(10 * 1024 * 1024 + 1) },
          body: VALID_PNG,
        }),
      }).downloadRemoteImage('https://public.example/a.png'),
      'TOO_LARGE'
    );
    await assertRejected(
      makeGuard({
        maxDownloadSize: 4,
        fetch: async () => makeResponse({ headers: { 'content-type': 'image/png' }, body: Buffer.from('12345') }),
      }).downloadRemoteImage('https://public.example/a.png'),
      'TOO_LARGE'
    );
  });

  test('preserves normal public image download', async () => {
    const result = await makeGuard({
      fetch: async () => makeResponse({ headers: { 'content-type': 'image/png' } }),
    }).downloadRemoteImage('https://public.example/a.png');
    assert.equal(result.contentType, 'image/png');
    assert.equal(result.pinnedIp, '8.8.8.8');
    assert.deepEqual(result.buffer, VALID_PNG);
  });
});

describe('S2-1 DNS rebinding / connection binding', () => {
  test('connector connects to validated IP, not the DNS name, and is not affected by later DNS answers', async () => {
    let lookupCount = 0;
    const lookup = async () => {
      lookupCount += 1;
      return lookupCount === 1
        ? [{ address: '8.8.8.8', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }];
    };

    let capturedConnector = null;
    class CapturingAgent {
      constructor(options) { capturedConnector = options.connect; }
      async close() {}
    }

    const netCalls = [];
    const guard = makeGuard({
      lookup,
      Agent: CapturingAgent,
      netConnect: (options) => {
        netCalls.push(options);
        return fakeSocket('connect');
      },
      fetch: async () => makeResponse({ headers: { 'content-type': 'image/png' } }),
    });

    await guard.downloadRemoteImage('https://public.example/a.png');
    assert.equal(lookupCount, 1, 'guard must not re-resolve after validation');

    await new Promise((resolve, reject) => {
      capturedConnector(
        { hostname: 'public.example', protocol: 'http:', port: '80', servername: null },
        (error, socket) => (error ? reject(error) : resolve(socket))
      );
    });
    assert.equal(netCalls.length, 1);
    assert.equal(netCalls[0].host, '8.8.8.8', 'must connect to the IP validated before DNS could change');
  });

  test('HTTP connector uses pinned IP as connect host', async () => {
    const calls = [];
    const connector = createRemoteImageGuard({
      netConnect: (options) => {
        calls.push(options);
        return fakeSocket('connect');
      },
      timeoutMs: 1000,
    }).createPinnedConnector('8.8.8.8');

    await new Promise((resolve, reject) => {
      connector({ hostname: 'public.example', protocol: 'http:', port: '80', servername: null }, (error) => {
        if (error) reject(error); else resolve();
      });
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].host, '8.8.8.8');
    assert.equal(calls[0].port, 80);
  });

  test('HTTPS connector uses pinned IP for TCP but original hostname for SNI and certificate verification', async () => {
    const tlsCalls = [];
    const connector = createRemoteImageGuard({
      tlsConnect: (options) => {
        tlsCalls.push(options);
        return fakeSocket('secureConnect');
      },
      timeoutMs: 1000,
    }).createPinnedConnector('8.8.8.8');

    await new Promise((resolve, reject) => {
      connector({ hostname: 'public.example', protocol: 'https:', port: '443', servername: 'public.example' }, (error) => {
        if (error) reject(error); else resolve();
      });
    });
    assert.equal(tlsCalls.length, 1);
    assert.equal(tlsCalls[0].host, '8.8.8.8');
    assert.equal(tlsCalls[0].servername, 'public.example');
    assert.equal(tlsCalls[0].rejectUnauthorized, true);
  });
});

describe('S2-1 route wiring (isolated server)', () => {
  let ctx;
  let cookie;

  before(async () => {
    ctx = await helper.bootstrap();
    const account = http.insertAdminUser(ctx, { password: 'SsrfRoutePass123' });
    cookie = (await http.login(ctx, account.username, account.password)).cookie;
  });

  after(async () => {
    await helper.cleanup(ctx);
  });

  test('route rejects private URL through the guard and never returns a success response', async () => {
    const result = await http.request(ctx, '/api/articles/images/from-url', {
      method: 'POST',
      cookie,
      body: { url: 'http://127.0.0.1/latest/meta-data/' },
    });
    assert.equal(result.status, 400);
    assert.deepEqual(result.body, { error: 'Access to private or reserved IP addresses is not allowed.' });
  });

  test('route rejects localhost hostname through the guard', async () => {
    const result = await http.request(ctx, '/api/articles/images/from-url', {
      method: 'POST',
      cookie,
      body: { url: 'http://localhost/a.png' },
    });
    assert.equal(result.status, 400);
    assert.deepEqual(result.body, { error: 'Access to this host is not allowed.' });
  });
});
