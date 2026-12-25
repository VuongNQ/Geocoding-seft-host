import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRules } from '../../src/modules/address/address-parser.mjs';
import { getAdministrativeMapping } from '../../src/modules/administrative/admin-mapping.mjs';
import {
  candidateFrom,
  compareCandidates,
} from '../../src/modules/geocoding/candidate-validation.mjs';

const input = '53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh';
const planFor = (normalized = input) => ({
  normalized,
  parsed: parseRules(normalized),
  detail: [normalized.split(', ')[0]],
  areas: getAdministrativeMapping(normalized.split(', ')),
});

const loggedRow = {
  addresstype: 'building',
  category: 'building',
  type: 'apartments',
  name: 'Chung cư Nhiêu Tứ 1',
  display_name:
    'Chung cư Nhiêu Tứ 1, Hẻm 53 Nhiêu Tứ, Khu phố 5, Phường Cầu Kiệu, Thành phố Hồ Chí Minh, 72222, Việt Nam',
  lat: '10.7996883',
  lon: '106.6893471',
  osm_type: 'way',
  osm_id: 1216840356,
  place_rank: 30,
  importance: 0.00001,
  address: {
    building: 'Chung cư Nhiêu Tứ 1',
    road: 'Hẻm 53 Nhiêu Tứ',
    neighbourhood: 'Khu phố 5',
    suburb: 'Phường Cầu Kiệu',
    city: 'Thành phố Hồ Chí Minh',
    country_code: 'vn',
  },
};
const rowWith = (address, props = {}) => ({
  ...loggedRow,
  ...props,
  address: { ...loggedRow.address, ...address },
});

test('logged apartment is a possible alley match, never an exact house or a verified current ward', () => {
  const result = candidateFrom(loggedRow, 'street_only', planFor());
  assert.equal(result.objectLevel, 'building');
  assert.equal(result.matchLevel, 'alley');
  assert.equal(result.streetMatches, true);
  assert.equal(result.alleyMatches, true);
  assert.equal(result.houseMatches, false);
  assert.equal(result.detailMatches, false);
  assert.equal(result.administrativeMatch, null);
  assert.equal(result.validation.alley.status, 'hypothesis_match');
  assert.equal(result.validation.administration.context.status, 'compatible');
  assert.equal(result.confidence, 'review');
  assert.equal(result.routingEligible, false);
});

test('house suffix on hypothetical matching alley does not verify full number', () => {
  const result = candidateFrom(rowWith({ house_number: '5A' }), 'alley_house', planFor());
  assert.equal(result.validation.house.status, 'possible_suffix');
  assert.equal(result.houseMatches, false);
  assert.equal(result.matchLevel, 'alley');
  assert.equal(result.routingEligible, false);
});

test('an independently explicit alley and internal number may prove address component match', () => {
  const plan = planFor('5a Hẻm 53 Nhiêu Tứ, phường Cầu Kiệu, Hồ Chí Minh');
  const result = candidateFrom(rowWith({ house_number: '5A' }), 'normalized', plan);
  assert.equal(result.houseMatches, true);
  assert.equal(result.streetMatches, true);
  assert.equal(result.alleyMatches, true);
  assert.equal(result.administrativeMatch, true);
  assert.equal(result.matchLevel, 'address');
  assert.equal(result.precision, 'exact_address');
  assert.equal(result.routingEligible, false);
});

test('full house number and road match only on relevant object and full query', () => {
  const address = { road: 'Đường Nhiêu Tứ', house_number: '53/5a' };
  const row = rowWith(address, { addresstype: 'house' });
  const result = candidateFrom(row, 'normalized', planFor());
  assert.equal(result.matchLevel, 'address');
  assert.equal(result.detailMatches, true);
  assert.equal(result.houseMatches, true);
  assert.equal(result.streetMatches, true);
  assert.equal(result.routingEligible, false);
  assert.equal(candidateFrom(row, 'street_only', planFor()).matchLevel, 'street');
  assert.equal(
    candidateFrom(
      rowWith(address, { addresstype: 'road', category: 'highway' }),
      'normalized',
      planFor(),
    ).matchLevel,
    'street',
  );
});

test('wrong alley with familiar base road cannot be marked exact even when full house number is present', () => {
  const result = candidateFrom(
    rowWith({ road: 'Hẻm 54 Nhiêu Tứ', house_number: '53/5A' }),
    'normalized',
    planFor(),
  );
  assert.equal(result.streetMatches, true);
  assert.equal(result.alleyMatches, false);
  assert.equal(result.validation.alley.status, 'mismatch');
  assert.notEqual(result.matchLevel, 'address');
  assert.equal(result.detailMatches, false);
});

test('road evidence cannot come from building name or similar spelling', () => {
  const missingRoad = rowWith({ road: undefined }, { name: 'Nhiêu Tứ' });
  assert.equal(candidateFrom(missingRoad, 'normalized', planFor()).streetMatches, false);
  const similar = rowWith({ road: 'Nhiều Tứ' });
  assert.equal(candidateFrom(similar, 'normalized', planFor()).streetMatches, false);
});

test('explicit administrative conflict outranks numeric house or rank/importance match', () => {
  const plan = planFor('53/5a Đường Nhiêu Tứ, phường Cầu Kiệu, Hồ Chí Minh');
  const compatible = candidateFrom(loggedRow, 'alley_only', plan);
  const conflicting = candidateFrom(
    rowWith(
      { house_number: '53/5A', suburb: 'Phường Tân Sơn Nhất' },
      { place_rank: 30, importance: 0.95 },
    ),
    'normalized',
    plan,
  );
  assert.equal(compatible.administrativeMatch, true);
  assert.equal(conflicting.administrativeMatch, false);
  assert.notEqual(conflicting.matchLevel, 'address');
  assert.deepEqual([conflicting, compatible].sort(compareCandidates), [compatible, conflicting]);
  const rankChanged = candidateFrom(
    { ...loggedRow, importance: 1, place_rank: 4 },
    'alley_only',
    plan,
  );
  assert.deepEqual(rankChanged, compatible);
});

test('legacy rural alias requires administrative chain and preserves village result', () => {
  const plan = planFor('Lộc Giang, Ân Tường Đông, Hoài Ân, Bình Định');
  const row = {
    ...loggedRow,
    category: 'place',
    addresstype: 'village',
    name: 'Lộc Giang',
    address: {
      village: 'Lộc Giang',
      municipality: 'Xã Hoài Ân',
      state: 'Gia Lai',
      country_code: 'vn',
    },
  };
  const result = candidateFrom(row, 'updated_admin', plan);
  assert.equal(result.matchLevel, 'village');
  assert.equal(result.administrativeMatch, true);
  assert.equal(result.detailMatches, true);
  assert.equal(
    candidateFrom(
      { ...row, address: { ...row.address, municipality: 'Xã Tân Phú' } },
      'updated_admin',
      plan,
    ).administrativeMatch,
    false,
  );
  assert.equal(candidateFrom(row, 'area_only', plan).matchLevel, 'area');
});

test('explicitly different city excludes false positive; foreign or invalid coordinates rejected', () => {
  const wrongCity = candidateFrom(rowWith({ city: 'Hà Nội' }), 'normalized', planFor());
  assert.equal(wrongCity.administrativeMatch, false);
  assert.equal(candidateFrom(rowWith({ country_code: 'th' }), 'normalized', planFor()), null);
  for (const coordinates of [
    { lat: null },
    { lat: '91' },
    { lon: '' },
    { lon: 181 },
    { lat: NaN },
  ]) {
    assert.equal(candidateFrom({ ...loggedRow, ...coordinates }, 'normalized', planFor()), null);
  }
});

test('rejects malformed rows including null', () => {
  for (const row of [null, undefined, 42, true, [], 'text']) {
    assert.equal(candidateFrom(row, 'normalized', planFor()), null);
  }
});

test('variant scope prevents accidental upgrade to exact address', () => {
  const row = rowWith({ house_number: '53/5A' });
  for (const variant of [
    { kind: 'observed_alley_only', scope: 'alley' },
    { kind: 'updated_admin_street', scope: 'street' },
    { kind: 'arbitrary_area_query', scope: 'area' },
  ]) {
    assert.notEqual(candidateFrom(row, variant.kind, planFor(), variant).matchLevel, 'address');
  }
});

test('explicit alley prefix is part of identity', () => {
  const plan = planFor('5A Ngõ 53 Nhiêu Tứ, phường Cầu Kiệu, Hồ Chí Minh');
  const result = candidateFrom(rowWith({ house_number: '5A' }), 'normalized', plan);
  assert.equal(result.streetMatches, true);
  assert.equal(result.alleyMatches, false);
  assert.equal(result.validation.alley.status, 'mismatch');
  assert.notEqual(result.matchLevel, 'address');
});

test('unclassified locality keeps even an explicit matching district and city unverified', () => {
  const plan = planFor('53/5A Đường Nhiêu Tứ, Địa bàn chưa xác định, quận Phú Nhuận, Hồ Chí Minh');
  const result = candidateFrom(
    rowWith({ house_number: '53/5A', city_district: 'Quận Phú Nhuận' }),
    'normalized',
    plan,
  );
  assert.equal(result.administrativeMatch, null);
});

test('verified mapping must not confuse the new Phú Nhuận ward with former district', () => {
  const plan = planFor('53/5A Đường Nhiêu Tứ, phường 8, quận Phú Nhuận, Hồ Chí Minh');
  const wrong = rowWith({ suburb: undefined, city_district: 'Quận Phú Nhuận' });
  assert.equal(candidateFrom(wrong, 'updated_admin', plan).administrativeMatch, false);
  const right = rowWith({ suburb: 'Phường Phú Nhuận' });
  assert.equal(candidateFrom(right, 'updated_admin', plan).administrativeMatch, true);
});

test('a verified road is more informative than an unrelated administrative centroid despite a different house number', () => {
  const plan = planFor();
  const road = candidateFrom(
    rowWith({ road: 'Đường Nhiêu Tứ', house_number: '55' }),
    'normalized',
    plan,
  );
  const area = candidateFrom(
    rowWith(
      { road: undefined },
      { name: 'Phường Cầu Kiệu', addresstype: 'suburb', category: 'boundary' },
    ),
    'area_only',
    plan,
  );
  assert.equal(road.matchLevel, 'street');
  assert.equal(road.houseMatches, false);
  assert.deepEqual([area, road].sort(compareCandidates), [road, area]);
});
