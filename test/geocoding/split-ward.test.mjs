import test from 'node:test';
import assert from 'node:assert/strict';
import { geocode } from '../../src/modules/geocoding/geocode.ts';
import { itemOutcome } from '../../src/modules/geocoding/geocode-item.ts';

const sourceChain = ['Phường Cũ', 'Quận Cũ', 'Tỉnh Trước'];
const split = {
  status: 'ambiguous',
  reason: 'multiple_or_partial_relations',
  sourceChain,
  candidates: [
    { code: '00001', chain: ['Phường Một', 'Tỉnh Mẫu'] },
    { code: '00002', chain: ['Phường Hai', 'Tỉnh Mẫu'] },
  ],
};
const road = (address, more = {}) => ({
  lat: '12.77',
  lon: '109.29',
  name: 'Đường Hoa Mai',
  display_name: 'Đường Hoa Mai',
  category: 'highway',
  addresstype: 'road',
  osm_type: 'way',
  osm_id: 1,
  address: { road: 'Đường Hoa Mai', country_code: 'vn', ...address },
  ...more,
});
const inWard = (suburb, state = 'Tỉnh Mẫu') => ({ suburb, state });
const place = (name, addresstype, address) =>
  road(
    { road: undefined, ...address },
    { name, display_name: name, category: 'place', addresstype },
  );

// Every search returns the same rows.
const run = (detail, rows, conversion = split) =>
  geocode(
    [...detail, ...sourceChain].join(', '),
    { mode: 'nominatim', search: async () => rows },
    undefined,
    undefined,
    undefined,
    { adminResolver: { mode: 'apply', convert: () => conversion } },
  );

test('a road in one of the wards of a split ward is an approximate location', async () => {
  const result = await run(['2 Hoa Mai'], [road(inWard('Phường Hai'))]);
  assert.equal(result.candidates[0].administrativeMatch, null);
  assert.equal(result.suggested, null);
  assert.equal(result.status, 'needs_review');
  assert.deepEqual(itemOutcome(result), {
    status: 'LOCATED',
    location: { lat: 12.77, lng: 109.29 },
    is_approximate_location: true,
  });
});

test('a road outside those wards is still rejected', async () => {
  const outside = [
    inWard('Phường Ba'),
    inWard('Phường Hai', 'Tỉnh Khác'),
    { ...inWard('Phường Hai'), quarter: 'Phường Ba' },
    { ...inWard('Phường Hai'), county: 'Quận Khác' },
  ];
  for (const address of outside) {
    const result = await run(['2 Hoa Mai'], [road(address)]);
    assert.equal(result.candidates[0].administrativeMatch, false);
    assert.equal(itemOutcome(result).status, 'NO_GEOCODE');
  }
});

test('only a split makes the other ward names acceptable', async () => {
  const mismatch = { ...split, reason: 'historical_ward_type_mismatch' };
  const result = await run(['2 Hoa Mai'], [road(inWard('Phường Hai'))], mismatch);
  assert.equal(itemOutcome(result).status, 'NO_GEOCODE');
});

test('a village needs the name in the address, and a ward alone is never chosen', async () => {
  const village = place('Thôn Đông', 'hamlet', inWard('Phường Một'));
  assert.equal(itemOutcome(await run(['Thôn Đông'], [village])).status, 'LOCATED');
  assert.equal(itemOutcome(await run(['Thôn Tây'], [village])).status, 'NO_GEOCODE');
  const ward = place('Phường Một', 'suburb', inWard('Phường Một'));
  assert.equal(itemOutcome(await run([], [ward])).status, 'NO_GEOCODE');
  assert.equal(itemOutcome(await run(['Thôn Đông'], [ward])).status, 'NO_GEOCODE');
});
