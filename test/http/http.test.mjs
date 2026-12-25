import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { shareFor } from '../../src/modules/http/http.mjs';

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

test('HTTP server: security headers, bad requests and shared health checks', async (t) => {
  let statusCalls = 0;
  const nominatim = createServer((request, response) => {
    statusCalls++;
    setTimeout(() => response.end('{"status":0}'), 100);
  }).listen(0, '127.0.0.1');
  await once(nominatim, 'listening');
  t.after(() => nominatim.close());

  const child = spawn(process.execPath, ['src/api.mjs'], {
    cwd: new URL('../../', import.meta.url),
    env: {
      PATH: process.env.PATH,
      PORT: '0',
      GEOCODER_MODE: 'nominatim',
      NOMINATIM_URL: 'http://127.0.0.1:' + nominatim.address().port,
      GEONAMES_MODE: 'off',
      WOF_MODE: 'off',
      VN_POLYGON_MODE: 'off',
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
  const base = 'http://127.0.0.1:' + line.match(/port (\d+)/)[1];

  for (const path of ['/', '/api/health', '/missing']) {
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
  assert.deepEqual(await post('/api/geocode', address, 'text/plain'), [415, 'expected_json']);
  assert.deepEqual(await post('/api/geocode', '{'), [400, 'invalid_json']);
  assert.deepEqual(await post('/api/geocode', 'null'), [400, 'invalid_address']);
  const tooLarge = JSON.stringify({ address: 'a'.repeat(9000) });
  assert.deepEqual(await post('/api/geocode', tooLarge), [413, 'request_too_large']);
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
