import test from 'node:test';
import assert from 'node:assert/strict';
import { geocode } from '../../src/modules/geocoding/geocode.ts';
import { itemOutcome } from '../../src/modules/geocoding/geocode-item.ts';
import { PolygonUnavailableError } from '../../src/modules/geodata/index.ts';
import { withProvince } from '../../src/modules/geocoding/missing-province.ts';

const ward = (name, address = {}, more = {}) => ({
  lat: '12.77',
  lon: '109.29',
  name,
  display_name: name + ', Việt Nam',
  category: 'boundary',
  addresstype: 'suburb',
  osm_type: 'relation',
  osm_id: 1,
  address: { suburb: name, country_code: 'vn', ...address },
  ...more,
});
// Ward 00001 is in Tỉnh Mẫu, around longitude 109. Everything else is in another province.
const polygon = {
  observe: () => undefined,
  provinceAt: (lat, lon) => (lon > 109 ? 'Tỉnh Mẫu' : 'Tỉnh Khác'),
  wardBox: (code) => (code === '00001' ? [109, 12, 110, 13] : null),
};
const chain = ['Xã Mới', 'Tỉnh Mẫu'];
const adminResolver = {
  mode: 'apply',
  convert: () => ({
    status: 'exact',
    candidates: [{ code: '00001', chain }],
    mapping: { former: ['Xã Cũ', 'Huyện Cũ', 'Tỉnh Mẫu'], current: chain, source: {} },
  }),
};
const input = 'Thôn A, Xã Cũ, Huyện Cũ, Tỉnh Mẫu';
async function run(answers, options = {}) {
  const calls = [];
  const provider = {
    mode: 'nominatim',
    async search(query, { viewbox } = {}) {
      calls.push({ query, viewbox });
      return answers[query] ?? [];
    },
  };
  const result = await geocode(input, provider, undefined, undefined, undefined, {
    adminResolver,
    vnPolygon: polygon,
    ...options,
  });
  return { result, calls };
}

test('a province in the wrong field is moved, one that is absent comes from the polygon', async () => {
  const misplaced = ward('Xã Mới', { yes: 'Tỉnh Mẫu', 'ISO3166-2-lvl4': 'VN-00' });
  assert.equal((await withProvince(misplaced)).address.state, 'Tỉnh Mẫu');
  const absent = ward('Xã Mới', { postcode: '57100' });
  absent.display_name = 'Xã Mới, 57100, Việt Nam';
  const repaired = await withProvince(absent, polygon);
  assert.equal(repaired.address.state, 'Tỉnh Mẫu');
  assert.equal(repaired.display_name, 'Xã Mới, Tỉnh Mẫu, 57100, Việt Nam');
  assert.equal(absent.address.state, undefined);
});

test('a row that names its province, or whose province is unsure, is left alone', async () => {
  const rows = [
    ward('Xã Mới', { state: 'Tỉnh Khác' }),
    ward('Phường Mới', { city: 'Thành phố Mẫu', 'ISO3166-2-lvl4': 'VN-00' }),
    ward('Xã Mới', { country_code: 'la' }),
  ];
  for (const row of rows) assert.equal(await withProvince(row, polygon), row);
  const absent = ward('Xã Mới');
  assert.equal(await withProvince(absent), absent);
  assert.equal(await withProvince(absent, { ...polygon, provinceAt: () => null }), absent);
});

test('a ward without a province is found by name, only in the right province', async () => {
  const homonym = ward('Xã Mới', {}, { lon: '105.1', osm_id: 2 });
  const { result, calls } = await run({ 'Xã Mới': [homonym, ward('Xã Mới')] });
  assert.deepEqual(
    result.candidates.map((c) => [c.osmId, c.administrativeMatch, c.label]),
    [[1, true, 'Xã Mới, Tỉnh Mẫu, Việt Nam']],
  );
  assert.equal(result.status, 'needs_review');
  assert.deepEqual(calls.at(-1), { query: 'Xã Mới', viewbox: [109, 12, 110, 13] });
  assert.ok(calls.slice(0, 2).every(({ query }) => query.endsWith('Tỉnh Mẫu')));
});

test('a public building named after the province does not stand for the ward', async () => {
  const hospital = ward(
    'Bệnh viện tỉnh Mẫu',
    { suburb: 'Xã Mới' },
    { category: 'amenity', addresstype: 'amenity', osm_id: 3 },
  );
  const { result } = await run({
    'Xã Mới, Tỉnh Mẫu': [hospital],
    'Xã Mới': [ward('Xã Mới')],
  });
  assert.deepEqual(
    result.candidates.map((c) => c.osmId),
    [1],
  );
});

test('no extra search when a result matches, or without polygons', async () => {
  const linked = ward('Xã Mới', { state: 'Tỉnh Mẫu' });
  const found = await run({ 'Xã Mới, Tỉnh Mẫu': [linked] });
  const none = await run({ 'Xã Mới': [ward('Xã Mới')] }, { vnPolygon: undefined });
  for (const { calls } of [found, none])
    assert.ok(calls.every(({ query }) => query.endsWith('Tỉnh Mẫu')));
  assert.equal(none.result.status, 'unresolved');
});

test('without its polygons, a ward without a province is an interrupted search, not a missing address', async () => {
  const lost = {
    ...polygon,
    provinceAt: async () => {
      throw new PolygonUnavailableError();
    },
  };
  const { result, calls } = await run({ 'Xã Mới': [ward('Xã Mới')] }, { vnPolygon: lost });
  assert.equal(result.searchStatus, 'partial');
  assert.equal(result.searchStopReason, 'database_unavailable');
  assert.equal(result.reason, 'search_incomplete');
  assert.equal(itemOutcome(result).status, 'GEOCODING_UNAVAILABLE');
  assert.equal(calls.at(-1).query, 'Xã Mới', 'no further search');
  // The polygons are not needed when the row names its province.
  const linked = ward('Xã Mới', { state: 'Tỉnh Mẫu' });
  const found = await run({ 'Xã Mới, Tỉnh Mẫu': [linked] }, { vnPolygon: lost });
  assert.equal(found.result.searchStatus, 'complete');
  const broken = { ...polygon, provinceAt: async () => assert.fail('bug') };
  await assert.rejects(run({ 'Xã Mới': [ward('Xã Mới')] }, { vnPolygon: broken }), /bug/);
});
