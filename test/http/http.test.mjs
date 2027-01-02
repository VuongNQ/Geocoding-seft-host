import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { sendFailure, shareFor } from '../../src/modules/http/http.ts';
import { startGeodata } from '../helpers/geodata.mjs';

async function startApi(t, nominatim, env = {}) {
  const child = spawn(process.execPath, ['src/api.ts'], {
    cwd: new URL('../../', import.meta.url),
    env: {
      PATH: process.env.PATH,
      PORT: '0',
      GEOCODER_MODE: 'nominatim',
      NOMINATIM_URL: 'http://127.0.0.1:' + nominatim.address().port,
      GEONAMES_MODE: 'off',
      WOF_MODE: 'off',
      VN_POLYGON_MODE: 'off',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (child.exitCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  });
  const [line] = await Promise.race([
    once(child.stdout.setEncoding('utf8'), 'data'),
    once(child, 'exit').then(() => {
      throw new Error('server exited');
    }),
  ]);
  return 'http://127.0.0.1:' + line.match(/port (\d+)/)[1];
}

test('shareFor joins concurrent calls and reuses the outcome until it expires', async () => {
  let time = 0;
  let calls = 0;
  let release;
  const load = shareFor(
    1000,
    () => {
      calls++;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    () => time,
  );
  const first = load();
  time = 60_000;
  assert.equal(load(), first, 'a slow call is still shared');
  release('ready');
  assert.equal(await first, 'ready');
  time += 999;
  assert.equal(await load(), 'ready');
  assert.equal(calls, 1);
  time += 1;
  load();
  assert.equal(calls, 2);
});

test('shareFor reuses a failure, then tries again', async () => {
  let time = 0;
  let calls = 0;
  const load = shareFor(
    1000,
    async () => {
      if (++calls === 1) throw new Error('down');
      return 'ready';
    },
    () => time,
  );
  await assert.rejects(load(), /down/);
  await assert.rejects(load(), /down/);
  assert.equal(calls, 1);
  time = 1000;
  assert.equal(await load(), 'ready');
});

test('an internal error is logged without its message, which may hold an address', (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const response = { writeHead: t.mock.fn(), end: t.mock.fn() };
  sendFailure(response, new TypeError('1 đường Lê Lợi\nGia Lai'));
  assert.equal(response.writeHead.mock.calls[0].arguments[0], 500);
  assert.equal(response.end.mock.calls[0].arguments[0], '{"error":"internal_error"}');
  const [line] = log.mock.calls[0].arguments;
  assert.match(line, /^Internal error: TypeError\n\s+at .*http\.test\.mjs/);
  assert.doesNotMatch(line, /Lê Lợi|Gia Lai/);
});

test('HTTP server: security headers, bad requests and shared health checks', async (t) => {
  let statusCalls = 0;
  const nominatim = createServer((request, response) => {
    statusCalls++;
    setTimeout(() => response.end('{"status":0}'), 100);
  }).listen(0, '127.0.0.1');
  await once(nominatim, 'listening');
  t.after(() => nominatim.close());

  const base = await startApi(t, nominatim);

  for (const path of ['/', '/api/health', '/api/live', '/missing']) {
    const { headers } = await fetch(base + path);
    assert.match(headers.get('content-security-policy'), /form-action 'self'/, path);
    assert.equal(headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(headers.get('referrer-policy'), 'no-referrer', path);
    assert.equal(headers.get('cross-origin-resource-policy'), 'same-origin', path);
  }

  const post = async (path, body, type = 'application/json') => {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': type },
      body,
    });
    return [response.status, (await response.json()).error];
  };
  const address = JSON.stringify({ address: 'Phường Bồng Sơn, Gia Lai' });
  assert.deepEqual(await post('/api/missing', address), [404, 'not_found']);
  assert.deepEqual(await post('/api/geocode/raw', address, 'text/plain'), [415, 'expected_json']);
  assert.deepEqual(await post('/api/geocode/raw', '{'), [400, 'invalid_json']);
  assert.deepEqual(await post('/api/geocode/raw', 'null'), [400, 'invalid_address']);
  const tooLarge = JSON.stringify({ address: 'a'.repeat(9000) });
  assert.deepEqual(await post('/api/geocode/raw', tooLarge), [413, 'request_too_large']);
  const badDate = JSON.stringify({ address: 'Phường Bồng Sơn, Gia Lai', sourceDate: 1 });
  assert.deepEqual(await post('/api/address/convert', badDate), [
    400,
    'invalid_conversion_options',
  ]);

  statusCalls = 0;
  const checks = await Promise.all(Array.from({ length: 50 }, () => fetch(base + '/api/health')));
  assert.ok(checks.every((response) => response.status === 200));
  assert.ok(statusCalls <= 2, statusCalls + ' upstream calls for 50 health checks');
});

test('a client that disconnects stops its search and frees the slot', async (t) => {
  let searches = 0;
  let closed = 0;
  const nominatim = createServer((request, response) => {
    searches++;
    response.on('close', () => closed++);
  }).listen(0, '127.0.0.1');
  await once(nominatim, 'listening');
  t.after(() => nominatim.close());
  const base = await startApi(t, nominatim);
  const client = new AbortController();
  const pending = fetch(base + '/api/geocode/compact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address: '1 đường Lê Lợi, Gia Lai' }),
    signal: client.signal,
  });
  await once(nominatim, 'request');
  client.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  for (let i = 0; i < 100 && !closed; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(closed, 1, 'the upstream request is closed');
  assert.equal(searches, 1, 'no further query is sent');
});

test('compact reports an interrupted search without candidates as 503, the full API keeps the evidence', async (t) => {
  let searches = 0;
  const nominatim = createServer((request, response) => {
    response.statusCode = ++searches % 2 ? 200 : 500;
    response.end('[]');
  }).listen(0, '127.0.0.1');
  await once(nominatim, 'listening');
  t.after(() => nominatim.close());
  const base = await startApi(t, nominatim);
  const post = (path) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: 'Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định' }),
    });
  const compact = await post('/api/geocode/compact');
  assert.equal(compact.status, 503);
  assert.equal(compact.headers.get('retry-after'), '2');
  assert.deepEqual(await compact.json(), { error: 'search_incomplete', reason: 'upstream_http' });
  const full = await post('/api/geocode/raw');
  assert.equal(full.status, 200);
  assert.equal((await full.json()).searchStatus, 'partial');
});

test('health tells when the database is lost after startup', async (t) => {
  const nominatim = createServer((request, response) => response.end('{"status":0}'));
  nominatim.listen(0, '127.0.0.1');
  await once(nominatim, 'listening');
  t.after(() => nominatim.close());
  const { env, stop } = await startGeodata(t);
  const base = await startApi(t, nominatim, {
    ...env,
    ADDRESS_CONFIRMATION_MODE: 'apply',
    ADDRESS_CONFIRMATION_TOKEN: 'test-only-confirmation-token-12345',
  });
  const health = async () => {
    const { ready, database, addressConfirmation } = await (
      await fetch(base + '/api/health')
    ).json();
    return [ready, database.status, addressConfirmation.status];
  };
  assert.deepEqual(await health(), [true, 'ready', 'ready']);
  await stop();
  // The outcome of a check is reused for a second.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.deepEqual(await health(), [true, 'unavailable', 'unavailable']);

  const without = await startApi(t, nominatim);
  assert.equal((await (await fetch(without + '/api/health')).json()).database.status, 'disabled');
});
