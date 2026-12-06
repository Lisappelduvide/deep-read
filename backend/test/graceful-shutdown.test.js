'use strict';

/**
 * Stage 03 batch 3 directed tests for R7-4 graceful shutdown.
 * A real HTTP listener is used, but every database is an isolated temp file.
 */

const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { after, before, test } = require('node:test');
const helper = require('./helpers/test-db.js');

const path = require('node:path');
const fs = require('node:fs');
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

let ctx;
let serverModule;

function silentLogger(messages = []) {
  return {
    messages,
    log: (line) => messages.push(String(line)),
    warn: (line) => messages.push(String(line)),
  };
}

function makeServer(handler) {
  return http.createServer(handler || ((req, res) => res.end('ok')));
}

function start(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function stop(server) {
  return new Promise((resolve) => {
    if (!server.listening) return resolve();
    server.close(resolve);
  });
}

async function canConnect(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) });
    await response.text();
    return true;
  } catch {
    return false;
  }
}

before(() => {
  const env = helper.setup();
  const initialized = helper.initializeDatabases();
  ctx = { ...env, ...initialized };
  serverModule = require('../server.js');
});

after(async () => {
  await helper.cleanup(ctx);
});

test('R7-4a: SIGTERM stops new requests and closes both databases exactly once', async () => {
  const server = makeServer();
  const port = await start(server);
  assert.equal(await canConnect(port), true);
  const logger = silentLogger();
  const controller = serverModule.installGracefulShutdown(server, { noExit: true, logger, timeoutMs: 1000 });

  controller.shutdown('SIGTERM');
  await new Promise((resolve) => server.once('close', resolve));
  controller.dispose();

  assert.equal(await canConnect(port), false, 'no new request may be accepted while draining');
  assert.equal(controller.isShuttingDown(), true);
  assert.equal(ctx.dbModule.adminDb.open, false);
  assert.equal(ctx.dbModule.guestDb.open, false);
  assert.match(logger.messages.join('\n'), /SIGTERM received/);
  assert.equal(logger.messages.filter((line) => /databases closed/.test(line)).length, 1);
});

test('R7-4b: SIGINT uses the same shutdown path', async () => {
  const server = makeServer();
  const port = await start(server);
  const logger = silentLogger();
  const controller = serverModule.installGracefulShutdown(server, { noExit: true, logger, timeoutMs: 1000 });

  controller.shutdown('SIGINT');
  await new Promise((resolve) => server.once('close', resolve));
  controller.dispose();

  assert.equal(await canConnect(port), false);
  assert.match(logger.messages.join('\n'), /SIGINT received/);
  assert.equal(logger.messages.filter((line) => /databases closed/.test(line)).length, 1);
});

test('R7-4c: an in-flight request finishes during a normal shutdown', async () => {
  const server = makeServer((req, res) => setTimeout(() => res.end('finished'), 150));
  const port = await start(server);
  const logger = silentLogger();
  const controller = serverModule.installGracefulShutdown(server, { noExit: true, logger, timeoutMs: 1500 });

  const inFlight = fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  controller.shutdown('SIGTERM');
  const response = await inFlight;
  assert.equal(await response.text(), 'finished');
  await new Promise((resolve) => server.once('close', resolve));
  controller.dispose();
  assert.equal(await canConnect(port), false);
});

test('R7-4d: repeated signals do not start a second close sequence', async () => {
  const server = makeServer();
  await start(server);
  const logger = silentLogger();
  let closeEvents = 0;
  server.once('close', () => { closeEvents += 1; });
  const controller = serverModule.installGracefulShutdown(server, { noExit: true, logger, timeoutMs: 1000 });

  controller.shutdown('SIGTERM');
  controller.shutdown('SIGINT');
  await new Promise((resolve) => setTimeout(resolve, 50));
  controller.dispose();

  assert.match(logger.messages.join('\n'), /repeated SIGINT/);
  assert.equal(closeEvents, 1);
  assert.equal(logger.messages.filter((line) => /databases closed/.test(line)).length, 1);
});

test('R7-4e: timeout force-closes slow requests and exits the close path', async () => {
  const server = makeServer((req, res) => setTimeout(() => res.end('too late'), 600));
  const port = await start(server);
  const logger = silentLogger();
  const controller = serverModule.installGracefulShutdown(server, { noExit: true, logger, timeoutMs: 80 });

  const slow = fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  controller.shutdown('SIGTERM');

  await assert.rejects(() => slow, /fetch failed|terminated|aborted/i);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.match(logger.messages.join('\n'), /timed out after 80ms/);
  controller.dispose();
  await stop(server);
});

test('R7-4f: signal listeners can be installed and removed cleanly', async () => {
  const server = makeServer();
  await start(server);
  const beforeTerm = process.listenerCount('SIGTERM');
  const beforeInt = process.listenerCount('SIGINT');
  const controller = serverModule.installGracefulShutdown(server, { noExit: true, timeoutMs: 1000 });
  assert.equal(process.listenerCount('SIGTERM'), beforeTerm + 1);
  assert.equal(process.listenerCount('SIGINT'), beforeInt + 1);
  controller.dispose();
  assert.equal(process.listenerCount('SIGTERM'), beforeTerm);
  assert.equal(process.listenerCount('SIGINT'), beforeInt);
  await stop(server);
});

/**
 * Escalate to a child process so process.exit() is exercised for real.
 * Windows terminates spawned children with TerminateProcess instead of
 * delivering POSIX signals, so the signal is emitted inside the child.
 * That still runs the exact process.on(SIGTERM/SIGINT) handler installed by
 * installGracefulShutdown(); OS-level delivery is covered by PM2 on Linux.
 */
async function runProcessSignal(signal) {
  const script = `
    const { app, installGracefulShutdown } = require(${JSON.stringify(path.join(PROJECT_ROOT, 'backend', 'server.js'))});
    const server = app.listen(0, '127.0.0.1', () => {
      console.log('CHILD_READY');
      installGracefulShutdown(server, { timeoutMs: 1500 });
      setTimeout(() => process.emit(${JSON.stringify(signal)}), 20);
    });
  `;
  const child = spawn(process.execPath, ['-e', script], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });

  const ready = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 10000);
    child.stdout.on('data', function check(_chunk) {
      if (output.includes('CHILD_READY')) {
        clearTimeout(timer);
        child.stdout.off('data', check);
        resolve(true);
      }
    });
    child.once('exit', () => { clearTimeout(timer); resolve(false); });
  });
  assert.equal(ready, true, `child did not become ready: ${output}`);

  const exit = await new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  return { output, exit };
}

test('R7-4g: a process-level SIGTERM exits cleanly after closing databases', async () => {
  const { output, exit } = await runProcessSignal('SIGTERM');
  assert.equal(exit, 0, output);
  assert.match(output, /\[shutdown\] SIGTERM received/);
  assert.match(output, /\[shutdown\] databases closed: guest, admin/);
});

test('R7-4h: a process-level SIGINT exits cleanly after closing databases', async () => {
  const { output, exit } = await runProcessSignal('SIGINT');
  assert.equal(exit, 0, output);
  assert.match(output, /\[shutdown\] SIGINT received/);
  assert.match(output, /\[shutdown\] databases closed: guest, admin/);
});

test('R7-4i: shutdown never deletes WAL/SHM sidecars itself', () => {
  const source = fs.readFileSync(path.join(PROJECT_ROOT, 'backend', 'server.js'), 'utf8');
  assert.doesNotMatch(source, /rmSync\([^)]*-wal/);
  assert.doesNotMatch(source, /unlinkSync\([^)]*-shm/);
  assert.doesNotMatch(source, /rmSync\([^)]*-shm/);
});

test('R7-4j: PM2 kill timeout leaves room for graceful shutdown', () => {
  const ecosystem = fs.readFileSync(`${PROJECT_ROOT}/deploy/ecosystem.config.cjs`, 'utf8');
  const killTimeout = Number(ecosystem.match(/kill_timeout:\s*(\d+)/)[1]);
  const shutdownTimeout = Number(ecosystem.match(/SHUTDOWN_TIMEOUT_MS:\s*(\d+)/)[1]);
  assert.ok(killTimeout > shutdownTimeout, 'PM2 must not kill before the app finishes draining');
  assert.ok(shutdownTimeout <= 5000, 'shutdown timeout must remain reasonable');
});
