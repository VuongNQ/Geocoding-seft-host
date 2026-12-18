import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { geocode, queryPlan } from './geocode.mjs';
import { createProvider } from './provider.mjs';

const locGiang = 'Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định';
const fixture = createProvider({ mode: 'fixture' });

test('expands the old chain and preserves the village in the updated query', () => {
  const plan = queryPlan(locGiang.normalize('NFD'));
  assert.equal(plan.normalized, 'Lộc Giang, xã Ân Tường Đông, huyện Hoài Ân, Bình Định');
  assert.equal(plan.variants[1].query, 'Lộc Giang, xã Hoài Ân, Gia Lai');
  assert.equal(queryPlan('X. Mỹ Đức, H. An Lão, Bình Định').variants.length, 1);
});

test('records a village suggestion while blocking routing', async () => {
  const result = await geocode(locGiang, fixture);
  assert.equal(result.status, 'candidate');
  assert.equal(result.coordinateKind, 'synthetic');
  assert.equal(result.suggested.matchLevel, 'village');
  assert.equal(result.routingEligible, false);
});

test('records an area fallback without upgrading it to a village match', async () => {
  const result = await geocode('Định Bình Nam, Hoài Đức, TX. Hoài Nhơn, Bình Định', fixture);
  assert.equal(result.status, 'needs_review');
  assert.equal(result.candidates[0].matchLevel, 'area');
  assert.equal(result.suggested, null);
});

test('requires review for a same-named village in the wrong commune', async () => {
  const result = await geocode('Thôn Tân Phú, X. Mỹ Đức, H. Phù Mỹ, Bình Định', fixture);
  assert.equal(result.status, 'needs_review');
  assert.equal(result.candidates[0].administrativeMatch, false);
  assert.equal(result.suggested, null);
});

test('reports an unresolved query without assigning coordinates', async () => {
  const result = await geocode('Địa danh thử nghiệm chưa có, Việt Nam', fixture);
  assert.equal(result.status, 'unresolved');
  assert.equal(result.suggested, null);
  assert.equal(result.candidates.length, 0);
});

test('production adapter uses the Nominatim API contract and detects status errors', async (t) => {
  const requests = [];
  const upstream = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    requests.push(url);
    response.setHeader('Content-Type', 'application/json');
    response.end(url.pathname === '/status' ? '{"status":700}' : '[]');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));

  const provider = createProvider({ mode: 'nominatim', baseUrl: 'http://127.0.0.1:' + upstream.address().port });
  assert.deepEqual(await provider.search('Quy Nhơn'), []);
  assert.equal(requests[0].pathname, '/search');
  assert.equal(requests[0].searchParams.get('q'), 'Quy Nhơn');
  assert.equal(requests[0].searchParams.get('format'), 'jsonv2');
  assert.equal(requests[0].searchParams.get('countrycodes'), 'vn');
  assert.equal(requests[0].searchParams.get('addressdetails'), '1');
  await assert.rejects(provider.status(), { details: { reason: 'database_not_ready', statusCode: 700 } });
});

test('distinguishes Nominatim HTTP errors and invalid search responses', async (t) => {
  let status = 503;
  const upstream = createServer((request, response) => {
    response.writeHead(status);
    response.end('unavailable');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const provider = createProvider({ mode: 'nominatim', baseUrl: 'http://127.0.0.1:' + upstream.address().port });
  await assert.rejects(provider.search('Quy Nhơn'), { details: { reason: 'upstream_http', upstreamStatus: 503 } });
  status = 200;
  await assert.rejects(provider.search('Quy Nhơn'), { details: { reason: 'invalid_response' } });
});

test('keeps complete provider rows in each query attempt, including rejected candidates', async () => {
  const raw = {
    name: 'Định Bình Nam', display_name: 'Định Bình Nam, Gia Lai, Việt Nam',
    lat: '14.4139001', lon: '109.0455101', osm_type: 'node', osm_id: 123,
    addresstype: 'hamlet', importance: 0.2, place_rank: 20,
    boundingbox: ['14.4', '14.5', '109.0', '109.1'],
    address: { country_code: 'vn', municipality: 'Phường Bồng Sơn', state: 'Gia Lai' },
  };
  const rejected = { ...raw, lat: 'invalid', osm_id: 456 };
  const provider = {
    mode: 'nominatim',
    async search(query) { return query.includes('Bồng Sơn') ? [raw, rejected] : []; },
  };
  const result = await geocode('Định Bình Nam, Hoài Đức, TX. Hoài Nhơn, Bình Định', provider);
  assert.deepEqual(result.attempts[0].results, []);
  assert.deepEqual(result.attempts[1].results, [raw, rejected]);
  assert.equal(result.attempts[1].resultCount, 2);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.suggested.osmId, 123);
});
