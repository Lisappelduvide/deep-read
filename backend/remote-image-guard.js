'use strict';

/**
 * SSRF-resistant remote image downloader.
 *
 * Key properties:
 *  - URL protocol / credentials / port / hostname are validated before any I/O.
 *  - DNS is resolved with all A/AAAA records; every result must be a public IP.
 *  - The TCP/TLS connection is pinned to a validated IP via an Undici custom
 *    connector, so fetch cannot re-resolve to another address (DNS rebinding).
 *  - Redirects are handled manually and every hop is fully revalidated.
 *  - Proxy mode is rejected instead of silently bypassing the IP binding.
 */

const dns = require('node:dns');
const net = require('node:net');
const tls = require('node:tls');
const undici = require('undici');

const DEFAULT_MAX_DOWNLOAD_SIZE = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15 * 1000;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

class RemoteImageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RemoteImageError';
    this.code = code;
  }
}

// IPv4 ranges that must never be treated as public image sources.
const IPV4_BLOCKS = [
  ['0.0.0.0', 8],        // "this network"
  ['10.0.0.0', 8],       // private
  ['100.64.0.0', 10],    // CGNAT
  ['127.0.0.0', 8],      // loopback
  ['169.254.0.0', 16],   // link-local / cloud metadata
  ['172.16.0.0', 12],    // private
  ['192.0.0.0', 24],     // IETF protocol assignments
  ['192.0.2.0', 24],     // documentation
  ['192.31.196.0', 24],  // AS112
  ['192.52.193.0', 24],  // AMT
  ['192.88.99.0', 24],   // deprecated 6to4 relay
  ['192.168.0.0', 16],   // private
  ['192.175.48.0', 24],  // AS112
  ['198.18.0.0', 15],    // benchmarking
  ['198.51.100.0', 24],  // documentation
  ['203.0.113.0', 24],   // documentation
  ['224.0.0.0', 4],      // multicast
  ['240.0.0.0', 4],      // reserved (includes 255.255.255.255)
];

// IPv6 ranges that must never be treated as public image sources.
const IPV6_BLOCKS = [
  ['::', 128],           // unspecified
  ['::1', 128],          // loopback
  ['::', 96],            // IPv4-compatible (deprecated)
  ['::ffff:0:0', 96],    // IPv4-mapped
  ['64:ff9b::', 96],     // NAT64 well-known prefix
  ['64:ff9b:1::', 48],   // NAT64 local-use prefix
  ['100::', 64],         // discard-only
  ['2001::', 32],        // Teredo tunneling
  ['2001:2::', 48],      // benchmarking
  ['2001:10::', 28],     // ORCHID
  ['2001:20::', 28],     // ORCHIDv2
  ['2001:db8::', 32],    // documentation
  ['2002::', 16],        // 6to4 tunneling
  ['fc00::', 7],         // unique local
  ['fe80::', 10],        // link-local
  ['ff00::', 8],         // multicast
];

function ipv4ToInt(address) {
  const parts = String(address).split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function ipv4InCidr(address, base, prefix) {
  const value = ipv4ToInt(address);
  const network = ipv4ToInt(base);
  if (value === null || network === null) return false;
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return ((value & mask) >>> 0) === ((network & mask) >>> 0);
}

function parseIpv6Bytes(address) {
  let value = String(address || '').trim().toLowerCase();
  if (value.includes('%')) return null; // zone ids are not routable public destinations
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);

  // Expand a trailing dotted-IPv4 literal into two hexadecimal groups.
  if (value.includes('.')) {
    const match = value.match(/^(.*:)((?:\d{1,3}\.){3}\d{1,3})$/);
    if (!match) return null;
    const octets = String(match[2]).split('.').map((part) => Number(part));
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const first = ((octets[0] << 8) | octets[1]).toString(16);
    const second = ((octets[2] << 8) | octets[3]).toString(16);
    value = `${match[1]}${first}:${second}`;
  }

  let groups;
  const doubleIndex = value.indexOf('::');
  if (doubleIndex !== -1) {
    if (value.indexOf('::', doubleIndex + 2) !== -1) return null;
    const leftText = value.slice(0, doubleIndex);
    const rightText = value.slice(doubleIndex + 2);
    const left = leftText ? leftText.split(':') : [];
    const right = rightText ? rightText.split(':') : [];
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill('0'), ...right];
  } else {
    groups = value.split(':');
    if (groups.length !== 8) return null;
  }

  const bytes = new Uint8Array(16);
  for (let index = 0; index < 8; index += 1) {
    const group = groups[index];
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    const number = Number.parseInt(group, 16);
    bytes[index * 2] = (number >> 8) & 0xff;
    bytes[index * 2 + 1] = number & 0xff;
  }
  return bytes;
}

function parseIpv6Base(address) {
  const bytes = parseIpv6Bytes(address);
  if (!bytes || bytes.length !== 16) throw new Error(`Invalid IPv6 CIDR base: ${address}`);
  return bytes;
}

const PARSED_IPV6_BLOCKS = IPV6_BLOCKS.map(([base, prefix]) => [parseIpv6Base(base), prefix]);

function ipv6InCidr(bytes, baseBytes, prefix) {
  const fullBytes = Math.floor(prefix / 8);
  for (let index = 0; index < fullBytes; index += 1) {
    if (bytes[index] !== baseBytes[index]) return false;
  }
  const remainingBits = prefix % 8;
  if (remainingBits === 0) return true;
  const mask = (0xff << (8 - remainingBits)) & 0xff;
  return (bytes[fullBytes] & mask) === (baseBytes[fullBytes] & mask);
}

function embeddedIpv4FromBytes(bytes, startIndex) {
  const octets = [bytes[startIndex], bytes[startIndex + 1], bytes[startIndex + 2], bytes[startIndex + 3]];
  return octets.join('.');
}

/**
 * Return true only for globally routable, non-special-purpose IP addresses.
 * This is intentionally stricter than a private-range string blacklist.
 */
function isPublicIp(address) {
  const value = String(address || '').trim().toLowerCase();

  if (net.isIPv4(value)) {
    return !IPV4_BLOCKS.some(([base, prefix]) => ipv4InCidr(value, base, prefix));
  }

  if (!net.isIPv6(value)) return false;
  const bytes = parseIpv6Bytes(value);
  if (!bytes) return false;

  // Reject all IPv6 ranges explicitly reserved by the stage 02 requirements.
  if (PARSED_IPV6_BLOCKS.some(([base, prefix]) => ipv6InCidr(bytes, base, prefix))) return false;

  // Tunneling prefixes can encode a private IPv4 destination. Validate the
  // embedded address too, even though the outer prefix is public-looking.
  if (bytes[0] === 0x20 && bytes[1] === 0x02) { // 6to4: 2002:<IPv4>::/32
    if (!isPublicIp(embeddedIpv4FromBytes(bytes, 2))) return false;
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) {
    // Teredo server IPv4 address occupies bytes 8-11.
    if (!isPublicIp(embeddedIpv4FromBytes(bytes, 8))) return false;
  }

  return true;
}

function validateUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new RemoteImageError('INVALID_URL', 'Invalid URL.');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new RemoteImageError('UNSUPPORTED_PROTOCOL', 'Only HTTP/HTTPS URLs are allowed.');
  }
  if (url.username || url.password) {
    throw new RemoteImageError('CREDENTIALS_IN_URL', 'URL credentials are not allowed.');
  }

  const expectedPort = url.protocol === 'https:' ? '443' : '80';
  if (url.port && url.port !== expectedPort) {
    throw new RemoteImageError('INVALID_PORT', 'Only default HTTP/HTTPS ports are allowed.');
  }

  let hostname = url.hostname.toLowerCase();
  if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1);
  if (hostname.endsWith('.')) hostname = hostname.slice(0, -1);
  if (!hostname || hostname.startsWith('.') || hostname.includes('..')) {
    throw new RemoteImageError('INVALID_HOST', 'Invalid hostname.');
  }
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new RemoteImageError('BLOCKED_HOST', 'Access to this host is not allowed.');
  }
  // IPv6 literals contain colons and must still reach isPublicIp(); only
  // DNS names are restricted to the standard hostname character set.
  if (!net.isIP(hostname) && !/^[a-z0-9.-]+$/.test(hostname)) {
    throw new RemoteImageError('INVALID_HOST', 'Invalid hostname.');
  }

  return { url, hostname, port: url.port || expectedPort };
}

async function resolvePublicIps(hostname, config) {
  if (net.isIP(hostname)) {
    if (!config.isPublicIp(hostname)) {
      throw new RemoteImageError('BLOCKED_IP', 'Access to private or reserved IP addresses is not allowed.');
    }
    return [hostname];
  }

  let results;
  try {
    results = await config.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new RemoteImageError('DNS_FAILURE', 'Unable to resolve the image host.');
  }
  if (!Array.isArray(results) || results.length === 0) {
    throw new RemoteImageError('DNS_FAILURE', 'Unable to resolve the image host.');
  }

  const addresses = results.map((entry) => (typeof entry === 'string' ? entry : entry && entry.address));
  for (const address of addresses) {
    if (!address || !config.isPublicIp(address)) {
      throw new RemoteImageError('BLOCKED_IP', 'Access to private or reserved IP addresses is not allowed.');
    }
  }
  return addresses;
}

/**
 * Build an Undici connector that connects only to `pinnedIp`.
 * The original hostname is preserved as TLS servername for SNI/cert checks.
 */
function createPinnedConnector(pinnedIp, config) {
  return function pinnedConnector(options, callback) {
    let settled = false;
    const done = (error, socket) => {
      if (settled) return;
      settled = true;
      callback(error || null, error ? null : socket);
    };

    const port = Number(options.port) || (options.protocol === 'https:' ? 443 : 80);
    let socket;
    if (options.protocol === 'https:') {
      socket = config.tlsConnect({
        highWaterMark: 16384,
        host: pinnedIp,
        port,
        servername: options.servername || undefined,
        rejectUnauthorized: true,
        ALPNProtocols: ['http/1.1'],
        timeout: config.timeoutMs,
      });
      socket.once('secureConnect', () => done(null, socket));
    } else {
      socket = config.netConnect({
        highWaterMark: 64 * 1024,
        host: pinnedIp,
        port,
        timeout: config.timeoutMs,
      });
      socket.once('connect', () => done(null, socket));
    }

    socket.once('error', (error) => done(error));
    socket.once('timeout', () => {
      const error = new Error('Connection timeout.');
      error.code = 'ETIMEDOUT';
      socket.destroy();
      done(error);
    });
    if (typeof socket.setNoDelay === 'function') socket.setNoDelay(true);
    return socket;
  };
}

async function fetchWithPinnedIp(url, pinnedIp, signal, config) {
  const dispatcher = new config.Agent({
    connect: createPinnedConnector(pinnedIp, config),
    keepAlive: false,
  });
  try {
    const response = await config.fetch(url.href, {
      dispatcher,
      redirect: 'manual',
      signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; DeepRead/1.0)',
        'Accept': 'image/webp,image/apng,image/*,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7',
        'Referer': url.origin,
      },
    });
    return { response, dispatcher };
  } catch (error) {
    await dispatcher.close().catch(() => {});
    throw error;
  }
}

function isTimeoutError(error) {
  return !error ? false
    : error.name === 'AbortError'
      || error.name === 'TimeoutError'
      || error.code === 'ETIMEDOUT';
}

async function readLimitedBody(response, config) {
  const contentType = String(response.headers.get('content-type') || '');
  if (!config.allowedMimeTypes.has(contentType)) {
    throw new RemoteImageError('BAD_CONTENT_TYPE', 'URL does not point to an allowed image format.');
  }

  const declaredLength = Number.parseInt(response.headers.get('content-length') || '', 10);
  if (Number.isFinite(declaredLength) && declaredLength > config.maxDownloadSize) {
    throw new RemoteImageError('TOO_LARGE', 'Image exceeds maximum download size (10 MB).');
  }

  if (!response.body) throw new RemoteImageError('EMPTY_BODY', 'Downloaded image is empty.');
  const reader = response.body.getReader();
  const chunks = [];
  let totalSize = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      totalSize += value.length;
      if (totalSize > config.maxDownloadSize) {
        await reader.cancel().catch(() => {});
        throw new RemoteImageError('TOO_LARGE', 'Image exceeds maximum download size (10 MB).');
      }
    }
  } finally {
    reader.releaseLock?.();
  }

  const buffer = Buffer.concat(chunks);
  if (!buffer.length) throw new RemoteImageError('EMPTY_BODY', 'Downloaded image is empty.');
  return { buffer, contentType };
}

async function downloadRemoteImage(rawUrl, overrides = {}) {
  const config = {
    lookup: dns.promises.lookup,
    fetch: undici.fetch,
    Agent: undici.Agent,
    netConnect: net.connect,
    tlsConnect: tls.connect,
    isPublicIp,
    allowedMimeTypes: DEFAULT_ALLOWED_MIME_TYPES,
    maxDownloadSize: DEFAULT_MAX_DOWNLOAD_SIZE,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxRedirects: DEFAULT_MAX_REDIRECTS,
    proxyUrl: process.env.IMAGE_DOWNLOAD_PROXY,
    ...overrides,
  };

  if (typeof config.proxyUrl === 'string' && config.proxyUrl.trim()) {
    throw new RemoteImageError(
      'PROXY_NOT_SUPPORTED',
      'Remote image downloads are disabled while IMAGE_DOWNLOAD_PROXY is configured.'
    );
  }

  const signal = AbortSignal.timeout(config.timeoutMs);
  const visited = new Set();
  let currentUrl = new URL(validateUrl(rawUrl).url.href);

  for (let hop = 0; hop <= config.maxRedirects; hop += 1) {
    const checked = validateUrl(currentUrl.href);
    visited.add(checked.url.href);

    const addresses = await resolvePublicIps(checked.hostname, config);
    const pinnedIp = addresses[0];

    let response;
    let dispatcher;
    try {
      ({ response, dispatcher } = await fetchWithPinnedIp(checked.url, pinnedIp, signal, config));
    } catch (error) {
      if (isTimeoutError(error)) throw new RemoteImageError('TIMEOUT', 'Image download timed out.');
      throw new RemoteImageError('NETWORK', 'Failed to download image.');
    }

    try {
      if (REDIRECT_STATUSES.has(response.status)) {
        await response.body?.cancel?.();
        const location = response.headers.get('location');
        if (!location) throw new RemoteImageError('MISSING_LOCATION', 'Redirect is missing Location.');
        let nextUrl;
        try {
          nextUrl = new URL(location, checked.url);
        } catch {
          throw new RemoteImageError('INVALID_URL', 'Invalid redirect URL.');
        }
        if (visited.has(nextUrl.href)) {
          throw new RemoteImageError('REDIRECT_LOOP', 'Redirect loop detected.');
        }
        if (hop === config.maxRedirects) {
          throw new RemoteImageError('TOO_MANY_REDIRECTS', 'Too many redirects.');
        }
        currentUrl = nextUrl;
        continue;
      }

      if (!response.ok) {
        throw new RemoteImageError('UPSTREAM_HTTP', 'Failed to download image.');
      }

      const { buffer, contentType } = await readLimitedBody(response, config);
      return { buffer, contentType, finalUrl: response.url || checked.url.href, pinnedIp };
    } finally {
      await dispatcher.close().catch(() => {});
    }
  }

  throw new RemoteImageError('TOO_MANY_REDIRECTS', 'Too many redirects.');
}

function createRemoteImageGuard(overrides = {}) {
  return {
    downloadRemoteImage: (url) => downloadRemoteImage(url, overrides),
    validateUrl,
    resolvePublicIps: (hostname) => resolvePublicIps(hostname, { ...{ lookup: dns.promises.lookup, isPublicIp }, ...overrides }),
    isPublicIp: overrides.isPublicIp || isPublicIp,
    createPinnedConnector: (ip) => createPinnedConnector(ip, {
      netConnect: overrides.netConnect || net.connect,
      tlsConnect: overrides.tlsConnect || tls.connect,
      timeoutMs: overrides.timeoutMs || DEFAULT_TIMEOUT_MS,
    }),
  };
}

module.exports = {
  RemoteImageError,
  createRemoteImageGuard,
  downloadRemoteImage,
  validateUrl,
  resolvePublicIps: (hostname, options) => resolvePublicIps(hostname, { lookup: dns.promises.lookup, isPublicIp, ...options }),
  isPublicIp,
};
