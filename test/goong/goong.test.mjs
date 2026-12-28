import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createGoong } from '../../src/modules/goong/index.ts';
import { readConfig } from '../../src/modules/shared/index.ts';
import {
  compactGeocodeResponse,
  createGeocodeService,
  geocodeItem,
} from '../../src/modules/geocoding/index.ts';
import { geocode } from '../../src/modules/geocoding/geocode.ts';

const KEY = 'goong-test-key';
const ADDRESS = '91 Trung Kính, Phường Trung Hòa, Quận Cầu Giấy, Thành phố Hà Nội';
// Shaped like the V2 example in the Goong documentation.
const house = {
  formatted_address: '91 Trung Kính, Yên Hòa, Hà Nội',
  geometry: { location: { lat: 21.01367, lng: 105.79825 }, boundary: null },
  place_id: 'place-91',
  compound: { commune: 'Yên Hòa', province: 'Hà Nội' },
  types: ['house_number'],
  name: '91 Trung Kính',
  deprecated_description: '91 Trung Kính, Trung Hòa, Cầu Giấy, Hà Nội',
  deprecated_compound: { district: 'Cầu Giấy', commune: 'Trung Hòa', province: 'Hà Nội' },
};
const shop = {
  ...house,
  place_id: 'shop',
  name: 'Cửa hàng 91',
  types: ['grocery_store'],
  formatted_address: 'Cửa hàng 91, 91 Trung Kính, Yên Hòa, Hà Nội',
  deprecated_description: 'Cửa hàng 91, 91 Trung Kính, Trung Hòa, Cầu Giấy, Hà Nội',
};
const osmWard = {
  lat: '21.01',
  lon: '105.8',
  name: 'Phường Trung Hòa',
  display_name: 'Phường Trung Hòa, Quận Cầu Giấy, Hà Nội, Việt Nam',
  addresstype: 'suburb',
  osm_type: 'relation',
  osm_id: 1,
  address: {
    suburb: 'Phường Trung Hòa',
    city_district: 'Quận Cầu Giấy',
    city: 'Hà Nội',
    country_code: 'vn',
  },
};
const osmHouse = {
  ...osmWard,
  name: '',
  display_name: '91, Trung Kính, Phường Trung Hòa, Quận Cầu Giấy, Hà Nội, Việt Nam',
  addresstype: 'house',
  osm_id: 2,
  address: { ...osmWard.address, house_number: '91', road: 'Trung Kính' },
};

async function serve(t, reply) {
  const calls = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    calls.push(url);
    const { status = 200, body } = reply(url);
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { calls, url: 'http://127.0.0.1:' + server.address().port };
}
const ok = (...results) => ({ body: { results, status: 'OK' } });

async function setup(t, { osm = [osmWard], goong = () => ok(house), env = {} } = {}) {
  const nominatim = await serve(t, () => ({ body: osm }));
  const upstream = await serve(t, goong);
  const variables = {
    GEOCODER_MODE: 'nominatim',
    GEONAMES_MODE: 'off',
    WOF_MODE: 'off',
    VN_POLYGON_MODE: 'off',
    NOMINATIM_URL: nominatim.url,
    GOONG_MODE: 'fallback',
    GOONG_API_KEY: KEY,
    GOONG_URL: upstream.url,
    ...env,
  };
  return { ...createGeocodeService(readConfig(variables), variables), calls: upstream.calls };
}

test('a house that OSM lacks is located by Goong, under the former units', async (t) => {
  const { lookUp, calls } = await setup(t, { goong: () => ok(house, shop) });
  const result = await lookUp(ADDRESS);
  assert.equal(result.status, 'candidate');
  assert.equal(result.suggested.provider, 'goong');
  assert.equal(result.suggested.matchLevel, 'address');
  assert.equal(result.coordinateKind, 'goong_representative');
  assert.deepEqual(result.fallback, { provider: 'goong', status: 'found', resultCount: 2 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pathname, '/v2/geocode');
  assert.equal(calls[0].searchParams.get('has_deprecated_administrative_unit'), 'true');
  assert.equal(calls[0].searchParams.get('api_key'), KEY);
  assert.ok(!JSON.stringify(result).includes(KEY));

  const compact = compactGeocodeResponse(ADDRESS, result);
  assert.deepEqual([compact.lat, compact.lon], [21.01367, 105.79825]);
  assert.deepEqual(compact.coordinateSource, {
    provider: 'goong',
    dataset: 'goong',
    placeId: 'place-91',
  });
  const item = await geocodeItem({ address: ADDRESS }, async () => result);
  assert.equal(item.is_approximate_location, false);
  assert.deepEqual([item.geocode.provider, item.geocode.precision], ['goong', 'ROOFTOP']);
});

test('an address in the current units is matched too', async (t) => {
  const { lookUp } = await setup(t);
  const result = await lookUp('91 Trung Kính, Phường Yên Hòa, Thành phố Hà Nội');
  assert.equal(result.suggested?.provider, 'goong');
});

test('an alley written out matches the former description of the house', async (t) => {
  const inAlley = {
    ...house,
    name: '43/91 Trung Kính',
    formatted_address: '43/91 Trung Kính, Yên Hòa, Hà Nội',
    deprecated_description: '91 Ngõ 43 Trung Kính, Trung Hòa, Cầu Giấy, Hà Nội',
  };
  const { lookUp } = await setup(t, { goong: () => ok(inAlley) });
  for (const address of [
    '91 Ngõ 43 Trung Kính, Phường Yên Hòa, Thành phố Hà Nội',
    '43/91 Trung Kính, Phường Trung Hòa, Quận Cầu Giấy, Thành phố Hà Nội',
  ])
    assert.equal((await lookUp(address)).suggested?.provider, 'goong', address);
});

test('another house or another ward is never suggested', async (t) => {
  const nearby = {
    ...house,
    name: '89 Trung Kính',
    formatted_address: '89 Trung Kính, Yên Hòa, Hà Nội',
    deprecated_description: '89 Trung Kính, Trung Hòa, Cầu Giấy, Hà Nội',
  };
  const near = await (await setup(t, { goong: () => ok(nearby) })).lookUp(ADDRESS);
  assert.equal(near.suggested, null);
  const item = await geocodeItem({ address: ADDRESS }, async () => near);
  // The right street of the right ward is better than the centre of the ward.
  assert.deepEqual([item.geocode.provider, item.is_approximate_location], ['goong', true]);
  assert.equal(
    compactGeocodeResponse(ADDRESS, near).reviewCandidate.coordinateSource.provider,
    'goong',
  );

  const elsewhere = {
    ...house,
    compound: { commune: 'Hà Đông', province: 'Hà Nội' },
    deprecated_compound: { district: 'Hà Đông', commune: 'Quang Trung', province: 'Hà Nội' },
  };
  const far = await (await setup(t, { goong: () => ok(elsewhere) })).lookUp(ADDRESS);
  assert.equal(far.suggested, null);
  const kept = await geocodeItem({ address: ADDRESS }, async () => far);
  assert.equal(kept.geocode.provider, 'nominatim');
});

test('Goong is not called when OSM has a suggestion, or when the flag is off', async (t) => {
  const found = await setup(t, { osm: [osmHouse] });
  const result = await found.lookUp(ADDRESS);
  assert.equal(result.suggested.osmId, 2);
  assert.equal(result.fallback.status, 'not_needed');
  assert.equal(found.calls.length, 0);
  for (const env of [{ GOONG_MODE: 'off' }, { GEOCODER_MODE: 'fixture' }]) {
    const off = await setup(t, { env });
    assert.equal('fallback' in (await off.lookUp(ADDRESS)), false);
    assert.equal(off.calls.length, 0);
  }
});

test('a Goong failure leaves the OSM result, without the key or the address', async (t) => {
  const { lookUp, goong } = await setup(t, {
    goong: () => ({
      status: 403,
      body: { error: { code: 'API_KEY_INVALID', message: ADDRESS } },
    }),
  });
  const result = await lookUp(ADDRESS);
  assert.equal(result.status, 'needs_review');
  assert.deepEqual(result.fallback, {
    provider: 'goong',
    status: 'unavailable',
    error: { reason: 'upstream_http', upstreamStatus: 403, upstreamCode: 'API_KEY_INVALID' },
  });
  assert.equal(goong.status().lastError, 'API_KEY_INVALID');
});

test('the daily limit stops the calls and resets at midnight in Vietnam', async (t) => {
  const { url, calls } = await serve(t, () => ok());
  let time = Date.parse('2026-12-28T16:59:00Z');
  const goong = createGoong({
    mode: 'fallback',
    apiKey: KEY,
    dailyLimit: 1,
    baseUrl: url,
    minIntervalMs: 0,
    now: () => time,
  });
  assert.deepEqual(await goong.search('a'), []);
  await assert.rejects(goong.search('a'), { message: 'daily_limit_reached' });
  time += 60_000;
  await goong.search('a');
  assert.equal(calls.length, 2);
});

test('calls are spaced, and a caller that leaves is not a Goong failure', async (t) => {
  const { url, calls } = await serve(t, () => ok());
  const goong = createGoong({
    mode: 'fallback',
    apiKey: KEY,
    baseUrl: url,
    minIntervalMs: 60_000,
  });
  await goong.search('a');
  await assert.rejects(goong.search('b', { timeoutMs: 20 }), { message: 'upstream_timeout' });
  const client = new AbortController();
  const pending = goong.search('c', { signal: client.signal });
  client.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls.length, 1);
});

test('unexpected answers are errors, and unusable rows are dropped', async (t) => {
  const replies = [
    { body: { status: 'INVALID_REQUEST' } },
    { body: { status: 'OK' } },
    ok({}, house),
  ];
  const { url } = await serve(t, () => replies.shift());
  const goong = createGoong({ mode: 'fallback', apiKey: KEY, baseUrl: url, minIntervalMs: 0 });
  await assert.rejects(goong.search('a'), { message: 'upstream_status' });
  await assert.rejects(goong.search('a'), { message: 'invalid_response' });
  assert.equal((await goong.search('a')).length, 1);
});

test('the flag needs a key', () => {
  assert.throws(() => createGoong({ mode: 'fallback' }), /GOONG_API_KEY/);
  assert.equal(createGoong().status().mode, 'off');
});

test('the ward polygon also judges Goong, and an outside OSM suggestion gives way', async () => {
  const place = {
    placeId: 'p',
    lat: 21.01367,
    lon: 105.79825,
    name: house.name,
    types: house.types,
    label: house.formatted_address,
    admin: { commune: 'Yên Hòa', district: null, province: 'Hà Nội' },
    former: {
      label: house.deprecated_description,
      admin: { commune: 'Trung Hòa', district: 'Cầu Giấy', province: 'Hà Nội' },
    },
  };
  const run = (rows, isOutside) =>
    geocode(
      ADDRESS,
      { mode: 'nominatim', search: async () => rows, status: async () => ({}) },
      undefined,
      undefined,
      undefined,
      {
        fallback: { search: async () => [place] },
        vnPolygon: {
          observe: (candidates, conversion, preferred) => ({
            mode: 'apply',
            pointChecks: candidates.map((c, candidateIndex) => ({
              candidateIndex,
              status: c === preferred && isOutside(c) ? 'mismatch' : 'match',
            })),
          }),
        },
      },
    );
  const replaced = await run([osmHouse], (c) => c.provider !== 'goong');
  assert.equal(replaced.suggested.provider, 'goong');
  const rejected = await run([osmWard], (c) => c.provider === 'goong');
  assert.equal(rejected.fallback.status, 'rejected');
  assert.deepEqual([rejected.status, rejected.reason], ['needs_review', 'verify_candidate']);
  assert.ok(rejected.candidates.every((c) => c.provider !== 'goong'));
  const neither = await run([osmHouse], () => true);
  assert.equal(neither.reason, 'polygon_mismatch');
});
