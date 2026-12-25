import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createProvider } from '../../src/modules/geocoding/provider.mjs';

async function mockProvider(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return createProvider({
    mode: 'nominatim',
    baseUrl: 'http://127.0.0.1:' + server.address().port,
  });
}

const urlOf = (req) => new URL(req.url, 'http://localhost');
const json = (res, body, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

test('free-form search remains unchanged; structured search omits q and uses only known fields', async (t) => {
  const received = [];
  const rows = Array.from({ length: 6 }, (_, i) => ({ place_id: i, extra: 'raw' }));
  const provider = await mockProvider(t, (req, res) => {
    received.push(urlOf(req));
    json(res, rows);
  });
  assert.deepEqual(await provider.search('Đường Nhiêu Tứ'), rows.slice(0, 5));
  assert.equal(received[0].pathname, '/search');
  assert.equal(received[0].searchParams.get('q'), 'Đường Nhiêu Tứ');
  assert.deepEqual(
    await provider.search('original query', {
      structured: {
        street: '53/5a Đường Nhiêu Tứ',
        city: 'Hồ Chí Minh',
        county: 'Phú Nhuận',
        state: 'Hồ Chí Minh',
        postalcode: '700000',
      },
      viewbox: [106.65, 10.76, 106.74, 10.83],
      timeoutMs: 2000,
    }),
    rows.slice(0, 5),
  );
  assert.equal(received[1].pathname, '/search');
  const params = received[1].searchParams;
  assert.equal(params.has('q'), false);
  assert.equal(params.has('country'), false);
  assert.equal(params.has('bounded'), false);
  assert.equal(params.get('viewbox'), '106.65,10.76,106.74,10.83');
  assert.equal(params.get('street'), '53/5a Đường Nhiêu Tứ');
  assert.equal(params.get('city'), 'Hồ Chí Minh');
  assert.equal(params.get('county'), 'Phú Nhuận');
  assert.equal(params.get('state'), 'Hồ Chí Minh');
  assert.equal(params.get('postalcode'), '700000');
  for (const request of received) {
    assert.equal(request.searchParams.get('countrycodes'), 'vn');
    assert.equal(request.searchParams.get('addressdetails'), '1');
    assert.equal(request.searchParams.get('format'), 'jsonv2');
    assert.equal(request.searchParams.get('limit'), '5');
    assert.equal(request.searchParams.get('accept-language'), 'vi');
  }
});

test('invalid search/reverse options fail before an upstream request', async (t) => {
  let requests = 0;
  const provider = await mockProvider(t, (_, res) => {
    requests++;
    json(res, []);
  });
  for (const options of [
    { structured: {} },
    { structured: null },
    { structured: ['street'] },
    { structured: { country: 'Vietnam' } },
    { structured: { city: '' } },
    { structured: { city: true } },
    { viewbox: [106.75, 10.8, 106.7, 10.85] },
    { viewbox: '106.65,10.76,106.74' },
    { viewbox: [106.65, 10.76, 106.74, ''] },
    { viewbox: [106.65, 10.76, 106.74, 100] },
    { timeoutMs: 0 },
    { timeoutMs: 9000 },
    { timeoutMs: '1000' },
  ])
    await assert.rejects(provider.search('query', options), {
      details: { reason: 'invalid_request', parameter: Object.keys(options)[0] },
    });
  for (const [lat, lon, parameter] of [
    ['', 106, 'lat'],
    [NaN, 106, 'lat'],
    [91, 106, 'lat'],
    [10, Infinity, 'lon'],
    [10, 181, 'lon'],
    [10, null, 'lon'],
    [true, 106, 'lat'],
  ])
    await assert.rejects(provider.reverse(lat, lon), {
      details: { reason: 'invalid_request', parameter },
    });
  await assert.rejects(provider.reverse(10, 106, { zoom: 19 }), {
    details: { reason: 'invalid_request', parameter: 'zoom' },
  });
  assert.equal(requests, 0);
});

test('reverse returns raw adjacent OSM object and preserves country evidence', async (t) => {
  const row = {
    place_id: 3,
    lat: '10.798',
    lon: '106.69',
    display_name: 'Adjacent object',
    address: { road: 'Đường khác', country_code: 'kh' },
    extra: { raw: true },
  };
  const provider = await mockProvider(t, (req, res) => {
    const url = urlOf(req);
    assert.equal(url.pathname, '/reverse');
    assert.equal(url.searchParams.get('lat'), '10.79');
    assert.equal(url.searchParams.get('lon'), '106.68');
    assert.equal(url.searchParams.get('zoom'), '17');
    assert.equal(url.searchParams.get('format'), 'jsonv2');
    assert.equal(url.searchParams.get('addressdetails'), '1');
    assert.equal(url.searchParams.get('accept-language'), 'vi');
    assert.equal(url.searchParams.has('countrycodes'), false);
    json(res, row);
  });
  assert.deepEqual(await provider.reverse('10.79', 106.68, { zoom: 17, timeoutMs: 3000 }), row);
});

test('reverse and search preserve timeout and upstream failure reasons', async (t) => {
  let response = 'error';
  const provider = await mockProvider(t, (_, res) => {
    if (response === 'error') json(res, { error: 'no coverage' }, 404);
    else if (response === 'invalid') json(res, { error: 'no coverage' });
    else if (response === 'syntax') res.end('{malformed');
    // Keep the response pending for timeout assertions.
  });
  await assert.rejects(provider.reverse(10, 106), {
    details: { reason: 'upstream_http', upstreamStatus: 404 },
  });
  response = 'invalid';
  await assert.rejects(provider.reverse(10, 106), { details: { reason: 'invalid_response' } });
  response = 'syntax';
  await assert.rejects(provider.reverse(10, 106), { details: { reason: 'invalid_response' } });
  response = 'timeout';
  await assert.rejects(provider.reverse(10, 106, { timeoutMs: 20 }), {
    details: { reason: 'upstream_timeout' },
  });
  await assert.rejects(provider.search('query', { timeoutMs: 20 }), {
    details: { reason: 'upstream_timeout' },
  });
});

test('fixture remains deterministic and does not invent structured or nearby matches', async () => {
  const provider = createProvider({ mode: 'fixture' });
  const rows = await provider.search('phường bồng sơn, gia lai');
  assert.equal(rows.length, 1);
  assert.deepEqual(
    await provider.search('phường bồng sơn, gia lai', { structured: { state: 'Gia Lai' } }),
    [],
  );
  assert.deepEqual(await provider.reverse(rows[0].lat, rows[0].lon), rows[0]);
  assert.equal(await provider.reverse(rows[0].lat + 0.0001, rows[0].lon), null);
});

test('optional OSM name details and geographic bias preserve country filter without hard bounding', async (t) => {
  const provider = await mockProvider(t, (req, res) => {
    const params = urlOf(req).searchParams;
    assert.equal(params.get('namedetails'), '1');
    assert.equal(params.get('viewbox'), '106.1,10,106.2,10.1');
    assert.equal(params.get('countrycodes'), 'vn');
    assert.equal(params.has('bounded'), false);
    json(res, [{ name: 'Đường mẫu', namedetails: { old_name: 'Tên cũ' } }]);
  });
  const rows = await provider.search('Đường mẫu', {
    includeNames: true,
    viewbox: [106.1, 10, 106.2, 10.1],
  });
  assert.equal(rows[0].namedetails.old_name, 'Tên cũ');
});
