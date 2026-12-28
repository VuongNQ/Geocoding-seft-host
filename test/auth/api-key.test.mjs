import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createApiKey, apiKeyHeader } from '../../src/modules/auth/api-key.ts';

const key = 'test-key-with-enough-characters';

test('no key leaves the API open, a short key is refused', () => {
  assert.equal(createApiKey('').required, false);
  assert.equal(createApiKey('').authorized(undefined), true);
  assert.throws(() => createApiKey('short'), /at least 24/);
  assert.deepEqual(apiKeyHeader(''), {});
  assert.deepEqual(apiKeyHeader(key), { 'X-API-Key': key });
});

test('address endpoints require the key, health and page stay reachable', async (t) => {
  const child = spawn(process.execPath, ['src/api.ts'], {
    cwd: new URL('../../', import.meta.url),
    env: {
      PATH: process.env.PATH,
      PORT: '0',
      GEOCODER_MODE: 'fixture',
      GEONAMES_MODE: 'off',
      WOF_MODE: 'off',
      VN_POLYGON_MODE: 'off',
      GEOCODE_API_KEY: key,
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
  const post = (path, headers) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ address: 'Phường Bồng Sơn, Gia Lai' }),
    });
  for (const path of ['/api/geocode/raw', '/api/geocode/compact', '/api/address/convert']) {
    assert.equal((await post(path)).status, 401, path);
    assert.equal((await post(path, { 'X-API-Key': key + 'x' })).status, 401, path);
    assert.equal((await post(path, apiKeyHeader(key))).status, 200, path);
  }
  const health = await fetch(base + '/api/health');
  assert.equal(health.status, 200);
  const body = await health.text();
  assert.equal(JSON.parse(body).apiKeyRequired, true);
  assert.equal(body.includes(key), false);
  assert.equal((await fetch(base + '/')).status, 200);
  // The confirmation endpoints keep their own token.
  assert.equal((await post('/api/geocode/confirmed')).status, 409);
});
