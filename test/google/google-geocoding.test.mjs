import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createGoogleGeocoding } from '../../src/modules/google/google-geocoding.mjs';

const KEY = 'test-google-key';
const ROW = {
  placeId: 'place-1',
  location: { latitude: 10.8, longitude: 106.68 },
  granularity: 'ROOFTOP',
  formattedAddress: '53/5A Nhiêu Tứ, Hồ Chí Minh, Việt Nam',
  addressComponents: [{ longText: '53/5A', shortText: '53/5A', types: ['street_number'] }],
  types: ['street_address'],
};
const RESULT = {
  placeId: 'place-1',
  lat: 10.8,
  lon: 106.68,
  granularity: 'ROOFTOP',
  formattedAddress: '53/5A Nhiêu Tứ, Hồ Chí Minh, Việt Nam',
  types: ['street_address'],
  addressComponents: [{ name: '53/5A', types: ['street_number'] }],
};

async function fakeGoogle(t, answer) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ url: new URL(request.url, 'http://localhost'), headers: request.headers });
    answer(response, requests.length);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { requests, baseUrl: 'http://127.0.0.1:' + server.address().port };
}

const reply = (response, body, status = 200) => {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const reason = (expected) => (error) => {
  assert.equal(error.details.reason, expected);
  return true;
};

test('geocode sends the address as a parameter and the key as a header', async (t) => {
  const { requests, baseUrl } = await fakeGoogle(t, (res) => reply(res, { results: [ROW] }));
  const google = createGoogleGeocoding({ mode: 'on', apiKey: KEY, baseUrl });
  assert.deepEqual(await google.geocode('53/5a Đường Nhiêu Tứ, Phú Nhuận'), [RESULT]);
  const [{ url, headers }] = requests;
  assert.equal(url.pathname, '/v4/geocode/address');
  assert.equal(url.searchParams.get('addressQuery'), '53/5a Đường Nhiêu Tứ, Phú Nhuận');
  assert.equal(url.searchParams.get('languageCode'), 'vi');
  assert.equal(url.searchParams.get('regionCode'), 'vn');
  assert.equal(headers['x-goog-api-key'], KEY);
  assert.match(headers['x-goog-fieldmask'], /results\.location/);
  assert.ok(!url.href.includes(KEY));
});

test('reverse sends the coordinates, and an empty object means no match', async (t) => {
  const { requests, baseUrl } = await fakeGoogle(t, (res, call) =>
    reply(res, call === 1 ? { results: [ROW] } : {}),
  );
  const google = createGoogleGeocoding({ mode: 'on', apiKey: KEY, baseUrl });
  assert.deepEqual(await google.reverse(10.8, 106.68), [RESULT]);
  assert.equal(requests[0].url.pathname, '/v4/geocode/location/10.8,106.68');
  assert.deepEqual(await google.reverse(0, 0), []);
});

test('off makes no request, and on without a key refuses to start', async (t) => {
  const { requests, baseUrl } = await fakeGoogle(t, (res) => reply(res, {}));
  const google = createGoogleGeocoding({ apiKey: KEY, baseUrl });
  await assert.rejects(google.geocode('Hà Nội'), reason('google_disabled'));
  assert.equal(requests.length, 0);
  assert.throws(() => createGoogleGeocoding({ mode: 'on' }), /GOOGLE_MAPS_API_KEY/);
});

test('the daily limit covers both lookups and starts again the next day', async (t) => {
  let time = Date.parse('2026-12-25T23:59:00Z');
  const { requests, baseUrl } = await fakeGoogle(t, (res) => reply(res, {}));
  const google = createGoogleGeocoding({
    mode: 'on',
    apiKey: KEY,
    baseUrl,
    dailyLimit: 2,
    now: () => time,
  });
  await google.geocode('Hà Nội');
  await google.reverse(21, 105.8);
  await assert.rejects(google.geocode('Hà Nội'), reason('daily_limit_reached'));
  assert.equal(requests.length, 2);
  time += 60_000;
  assert.equal(google.status().usedToday, 0);
  await google.geocode('Hà Nội');
  assert.equal(requests.length, 3);
});

test('failures carry codes only, never the message or the key', async (t) => {
  const answers = [
    (res) =>
      reply(
        res,
        {
          error: {
            status: 'PERMISSION_DENIED',
            message: 'project 12345 with ' + KEY,
            details: [{ reason: 'SERVICE_DISABLED' }],
          },
        },
        403,
      ),
    (res) => reply(res, 'not json'),
    (res) => reply(res, { results: [{ placeId: 'no location' }] }),
    (res) => res.destroy(),
    () => {},
  ];
  const { baseUrl } = await fakeGoogle(t, (res, call) => answers[call - 1](res));
  const google = createGoogleGeocoding({ mode: 'on', apiKey: KEY, baseUrl, timeoutMs: 200 });
  await assert.rejects(google.geocode('Hà Nội'), (error) => {
    assert.deepEqual(error.details, {
      reason: 'upstream_http',
      upstreamStatus: 403,
      upstreamCode: 'PERMISSION_DENIED',
      upstreamReason: 'SERVICE_DISABLED',
    });
    return true;
  });
  await assert.rejects(google.geocode('Hà Nội'), reason('invalid_response'));
  await assert.rejects(google.geocode('Hà Nội'), reason('invalid_response'));
  await assert.rejects(google.geocode('Hà Nội'), reason('upstream_connection'));
  await assert.rejects(google.geocode('Hà Nội'), reason('upstream_timeout'));
});

async function startApi(t, env) {
  const child = spawn(process.execPath, ['src/api.mjs'], {
    cwd: new URL('../../', import.meta.url),
    env: {
      PATH: process.env.PATH,
      PORT: '0',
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
  const [line] = await once(child.stdout.setEncoding('utf8'), 'data');
  const base = 'http://127.0.0.1:' + line.match(/port (\d+)/)[1];
  return {
    base,
    post: async (path, body, headers = {}) => {
      const response = await fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      return [response.status, await response.json()];
    },
  };
}

test('HTTP API: both routes, input checks, API key and daily limit', async (t) => {
  const { requests, baseUrl } = await fakeGoogle(t, (res) => reply(res, { results: [ROW] }));
  const apiKey = 'a-shared-key-with-24-characters';
  const { base, post } = await startApi(t, {
    GOOGLE_GEOCODING_MODE: 'on',
    GOOGLE_MAPS_API_KEY: KEY,
    GOOGLE_GEOCODING_URL: baseUrl,
    GOOGLE_DAILY_LIMIT: '2',
    GEOCODE_API_KEY: apiKey,
  });
  const auth = { 'X-API-Key': apiKey };
  const [denied] = await post('/api/google/geocode', { address: 'Hà Nội' });
  assert.equal(denied, 401);
  for (const point of [{ lat: 91, lon: 0 }, { lat: '10', lon: 106 }, { lat: 10 }, null]) {
    assert.deepEqual(await post('/api/google/reverse', point, auth), [
      400,
      { error: 'invalid_coordinates' },
    ]);
  }
  assert.equal((await post('/api/google/geocode', {}, auth))[0], 400);
  assert.equal(requests.length, 0, 'rejected input never reaches Google');

  assert.deepEqual(await post('/api/google/geocode', { address: 'Hà Nội' }, auth), [
    200,
    { provider: 'google', address: 'Hà Nội', results: [RESULT] },
  ]);
  assert.deepEqual(await post('/api/google/reverse', { lat: 10.8, lon: 106.68 }, auth), [
    200,
    { provider: 'google', lat: 10.8, lon: 106.68, results: [RESULT] },
  ]);
  assert.deepEqual(await post('/api/google/geocode', { address: 'Hà Nội' }, auth), [
    429,
    { error: 'google_daily_limit', dailyLimit: 2 },
  ]);
  const health = await (await fetch(base + '/api/health')).text();
  assert.deepEqual(JSON.parse(health).googleGeocoding, { mode: 'on', dailyLimit: 2, usedToday: 2 });
  assert.ok(!health.includes(KEY));
});

test('HTTP API: Google is off by default', async (t) => {
  const { post } = await startApi(t, {});
  assert.deepEqual(await post('/api/google/geocode', { address: 'Hà Nội' }), [
    503,
    { error: 'google_disabled' },
  ]);
});
