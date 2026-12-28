import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { geocodeItem, itemErrors, itemOutcome } from '../../src/modules/geocoding/geocode-item.ts';
import { NominatimError } from '../../src/modules/geocoding/provider.ts';

const point = {
  lat: 10.1,
  lon: 106.1,
  label: 'A',
  matchLevel: 'address',
  administrativeMatch: true,
};
const found = {
  searchStatus: 'complete',
  status: 'candidate',
  suggested: point,
  candidates: [point],
};
const review = (candidates, rest) => ({
  searchStatus: 'complete',
  status: 'needs_review',
  suggested: null,
  candidates,
  ...rest,
});

test('only a verified house is an exact location', () => {
  assert.deepEqual(itemOutcome(found), {
    status: 'LOCATED',
    location: { lat: 10.1, lng: 106.1 },
    is_approximate_location: false,
  });
  const village = { ...found, suggested: { ...point, matchLevel: 'village' } };
  assert.equal(itemOutcome(village).is_approximate_location, true);
  assert.equal(itemOutcome(review([point])).is_approximate_location, true);
});

test('a review result prefers the scored candidate and never leaves the area', () => {
  const other = { ...point, lat: 11, label: 'B' };
  const selection = { top: { lat: 11, lon: 106.1, label: 'B' } };
  assert.equal(itemOutcome(review([point, other], { selection })).location.lat, 11);
  const outside = { ...point, administrativeMatch: false };
  assert.equal(itemOutcome(review([outside, other])).location.lat, 11);
  assert.equal(itemOutcome(review([outside])).status, 'NO_GEOCODE');
  const mismatch = review([point], { reason: 'polygon_mismatch' });
  assert.equal(itemOutcome(mismatch).status, 'NO_GEOCODE');
});

test('busy and interrupted searches can be retried, a complete empty one is final', () => {
  assert.equal(itemOutcome(null).status, 'GEOCODING_UNAVAILABLE');
  const partial = review([point], { searchStatus: 'partial' });
  assert.equal(itemOutcome(partial).status, 'GEOCODING_UNAVAILABLE');
  assert.equal(itemOutcome(review([])).status, 'NO_GEOCODE');
});

test('geocode carries the columns of address_geocodes', async () => {
  const lookUp = (result) => async () => result;
  const scored = { ...point, detailMatches: true, confidenceScore: 95 };
  const exact = { ...found, suggested: scored, candidates: [scored] };
  const { geocode } = await geocodeItem({ address: 'x' }, lookUp(exact));
  assert.ok(Math.abs(Date.now() - Date.parse(geocode.geocoded_at)) < 5000);
  const candidate = {
    lat: 10.1,
    lng: 106.1,
    formatted_address: 'A',
    precision: 'ROOFTOP',
    partial_match: false,
    score: 0.95,
  };
  assert.deepEqual(geocode, {
    address: 'x',
    status: 'found',
    ...candidate,
    review_reason: null,
    candidates: [candidate],
    error_message: null,
    provider: 'nominatim',
    geocoded_at: geocode.geocoded_at,
  });
});

test('the stored precision agrees with is_approximate_location', async () => {
  const geocodeOf = async (result) =>
    (await geocodeItem({ address: 'x' }, async () => result)).geocode;
  const street = { ...point, matchLevel: 'street', label: 'đ'.repeat(600) };
  const doubtful = await geocodeOf(review([street], { reason: 'below_min_score' }));
  assert.equal(doubtful.precision, 'APPROXIMATE');
  assert.equal(doubtful.candidates[0].precision, 'GEOMETRIC_CENTER');
  assert.equal(doubtful.review_reason, 'below_min_score');
  assert.equal(doubtful.partial_match, true);
  assert.equal(doubtful.score, null);
  assert.equal(doubtful.formatted_address.length, 500);
  const village = { ...point, matchLevel: 'village' };
  const area = await geocodeOf({ ...found, suggested: village, candidates: [village] });
  assert.equal(area.review_reason, 'area_only');
});

test('a geocode without a location has no coordinates, and an error says why', async () => {
  const geocodeOf = async (lookUp) => (await geocodeItem({ address: 'x' }, lookUp)).geocode;
  const outside = { ...point, administrativeMatch: false };
  const rejected = await geocodeOf(async () => review([outside], { reason: 'verify_candidate' }));
  assert.deepEqual([rejected.status, rejected.lat, rejected.lng], ['not_found', null, null]);
  assert.equal(rejected.review_reason, null);
  assert.equal(rejected.candidates.length, 1);
  const errors = [
    [async () => null, 'busy'],
    [async () => review([point], { searchStatus: 'partial', searchStopReason: 'x' }), 'x'],
    [() => Promise.reject(new NominatimError('upstream_timeout')), 'upstream_timeout'],
  ];
  for (const [lookUp, message] of errors) {
    const failed = await geocodeOf(lookUp);
    assert.deepEqual([failed.status, failed.lat, failed.error_message], ['error', null, message]);
  }
});

test('request limits are those of the DRS Map contract', () => {
  const item = { address: 'a'.repeat(500), external_ref: 'r'.repeat(50), address_type: null };
  assert.deepEqual(itemErrors(item), []);
  assert.deepEqual(itemErrors({ address: '' }), []);
  const bad = [null, [], {}, { address: 'a'.repeat(501) }, { address: 'a', address_type: 1 }];
  assert.deepEqual(
    bad.map((data) => itemErrors(data).map((error) => error.loc)),
    [
      [['body']],
      [['body']],
      [['body', 'address']],
      [['body', 'address']],
      [['body', 'address_type']],
    ],
  );
});

test('an upstream error can be retried, a blank address is not looked up, a bug rejects', async () => {
  const failing = (error) => async () => {
    throw error;
  };
  const down = await geocodeItem({ address: 'x' }, failing(new NominatimError('timeout')));
  assert.equal(down.status, 'GEOCODING_UNAVAILABLE');
  const bug = failing(new Error('bug'));
  const blank = await geocodeItem({ address: ' - ' }, bug);
  assert.deepEqual([blank.status, blank.geocode], ['NO_GEOCODE', null]);
  await assert.rejects(geocodeItem({ address: 'x' }, bug), /bug/);
});

test('the deadline returns a result, a disconnect rejects', async () => {
  const lookUp = (address, signal) =>
    new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  // AbortSignal.timeout does not keep the process alive by itself.
  const alive = setTimeout(() => {}, 5000);
  try {
    const late = await geocodeItem({ address: 'slow' }, lookUp, { timeoutMs: 30 });
    assert.equal(late.status, 'GEOCODING_UNAVAILABLE');
    assert.equal(late.geocode.error_message, 'timeout');
    const client = new AbortController();
    const pending = geocodeItem({ address: 'slow' }, lookUp, { signal: client.signal });
    client.abort();
    await assert.rejects(pending, { name: 'AbortError' });
  } finally {
    clearTimeout(alive);
  }
});

test('HTTP /api/geocode returns the DRS Map envelope', async (t) => {
  const key = 'test-key-with-enough-characters';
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
  const post = async (body, headers = { 'X-API-Key': key }) => {
    const response = await fetch(base + '/api/geocode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });
    const json = await response.json();
    assert.equal(json.code, response.status);
    return json;
  };
  const item = {
    address: 'Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định',
    external_ref: 'HD001',
    address_type: 'rs',
  };
  const located = await post(JSON.stringify(item));
  const { geocode, ...data } = located.data;
  assert.deepEqual(
    { ...located, data },
    {
      code: 200,
      message: 'OK',
      data: {
        external_ref: 'HD001',
        address_type: 'rs',
        status: 'LOCATED',
        location: { lat: 14.28, lng: 108.95 },
        is_approximate_location: true,
        location_storable_until: null,
      },
    },
  );
  assert.deepEqual(
    [geocode.address, geocode.status, geocode.lat, geocode.lng, geocode.provider],
    [item.address, 'found', 14.28, 108.95, 'fixture'],
  );
  const unknown = JSON.stringify({ address: 'Địa danh thử nghiệm chưa có, Việt Nam' });
  const { geocode: missing, ...notFound } = (await post(unknown)).data;
  assert.equal(missing.status, 'not_found');
  assert.deepEqual(notFound, {
    external_ref: null,
    address_type: null,
    status: 'NO_GEOCODE',
    location: null,
    is_approximate_location: false,
    location_storable_until: null,
  });
  assert.deepEqual(await post('{}', {}), { code: 401, message: 'Invalid API key', data: null });
  assert.deepEqual((await post('{}')).data.errors[0].loc, ['body', 'address']);
  assert.equal((await post('null')).code, 422);
  assert.equal((await post('{')).code, 422);
  assert.equal((await post('a'.repeat(9000))).code, 413);
});
