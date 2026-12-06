'use strict';

/**
 * Client IP extraction for login rate limiting.
 *
 * Only loopback peers are treated as trusted reverse proxies. In production
 * Nginx and Node run on the same host, so socket.remoteAddress is loopback and
 * Nginx-supplied X-Real-IP is the authoritative client address.
 *
 * X-Forwarded-For is deliberately ignored: the deployed Nginx appends to the
 * client-supplied value, so trusting it would allow header injection.
 */

const net = require('node:net');

function normalizeAddress(address) {
  let value = String(address || '').trim().toLowerCase();
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);

  // Normalize IPv4-mapped IPv6 so trust checks see the underlying IPv4 address.
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  return value;
}

function isTrustedProxyAddress(address) {
  const value = normalizeAddress(address);
  if (net.isIPv4(value)) return value.startsWith('127.');
  if (net.isIPv6(value)) return value === '::1';
  return false;
}

function getClientIp(req) {
  const socketIp = normalizeAddress(req && req.socket && req.socket.remoteAddress);
  if (!isTrustedProxyAddress(socketIp)) return socketIp || 'unknown';

  const header = req && req.headers && req.headers['x-real-ip'];
  const rawRealIp = Array.isArray(header) ? header[0] : header;
  const realIp = normalizeAddress(rawRealIp);
  if (net.isIP(realIp)) return realIp;
  return socketIp || 'unknown';
}

module.exports = {
  getClientIp,
  isTrustedProxyAddress,
  normalizeAddress,
};
