'use strict';

/**
 * HTTP + fixture helpers for S7 business tests.
 * Depends on the isolated context produced by test-db.js bootstrap().
 * Does not modify production code and does not touch real data.
 */

const path = require('node:path');
const { hashPassword } = require(path.resolve(__dirname, '..', '..', 'password.js'));

let sequence = 0;
function unique(prefix = 't') {
  sequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${sequence.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function request(ctx, target, options = {}) {
  const { method = 'GET', cookie, body, headers = {} } = options;
  const finalHeaders = { ...headers };
  if (cookie) finalHeaders.Cookie = cookie;
  if (body !== undefined) finalHeaders['Content-Type'] = 'application/json';
  const response = await fetch(`${ctx.baseUrl}${target}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = null;
  if (text) {
    try { parsed = JSON.parse(text); } catch { parsed = text; }
  }
  return { status: response.status, headers: response.headers, body: parsed, text };
}

/** Login via the real API; returns cookie when successful. */
async function login(ctx, username, password) {
  const result = await request(ctx, '/api/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  if (result.status !== 200) return { ...result, cookie: null };
  const raw = result.headers.get('set-cookie') || '';
  return { ...result, cookie: raw.split(';')[0] };
}

/** Insert an Admin-side account directly (bypasses admin API on purpose). */
function insertAdminUser(ctx, options = {}) {
  const username = options.username || unique('user');
  const password = options.password || 'Password123456';
  const role = options.role || 'user';
  const isActive = options.isActive === undefined ? 1 : options.isActive;
  const now = new Date().toISOString();
  const info = ctx.dbModule.adminDb.prepare(
    'INSERT INTO auth_users (username, password_hash, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(username, hashPassword(password), role, isActive, now, now);
  return { id: Number(info.lastInsertRowid), username, password, role, isActive };
}

/** Insert a Guest-side account (guest auth_users has no role/is_active columns). */
function insertGuestUser(ctx, options = {}) {
  const username = options.username || unique('guest');
  const password = options.password || 'GuestPassword123';
  const now = new Date().toISOString();
  const info = ctx.dbModule.guestDb.prepare(
    'INSERT INTO auth_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run(username, hashPassword(password), now, now);
  return { id: Number(info.lastInsertRowid), username, password };
}

function setGuestAccess(ctx, active) {
  ctx.dbModule.adminDb.prepare('UPDATE guest_access_settings SET is_active = ?, updated_at = ? WHERE id = 1')
    .run(active ? 1 : 0, new Date().toISOString());
}

function insertArticle(ctx, options = {}) {
  const id = options.id || unique('article');
  const userId = options.userId;
  const title = options.title || 'Seed Article';
  const content = options.content || 'Seed body content.';
  const highlights = options.highlights || '[]';
  const now = options.createdAt || new Date().toISOString();
  ctx.dbModule.adminDb.prepare(
    'INSERT INTO articles (id, title, content, highlights, user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(id, title, content, highlights, userId, now, now);
  return { id, title, content, userId };
}

function insertGuestArticle(ctx, options = {}) {
  const id = options.id || unique('guest-article');
  const title = options.title || 'Guest Seed Article';
  const content = options.content || 'Guest body content.';
  const now = new Date().toISOString();
  ctx.dbModule.guestDb.prepare(
    'INSERT INTO articles (id, title, content, highlights, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, title, content, '[]', now, now);
  return { id, title, content };
}

module.exports = {
  unique,
  request,
  login,
  insertAdminUser,
  insertGuestUser,
  setGuestAccess,
  insertArticle,
  insertGuestArticle,
};
