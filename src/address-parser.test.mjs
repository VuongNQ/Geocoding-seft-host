import test from 'node:test';
import assert from 'node:assert/strict';
import { createAddressParser, parseRules } from './address-parser.mjs';
import { geocode } from './geocode.mjs';

const sample = '53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh';

test('preserves slash house numbers and ambiguous post-reform admin names', () => {
  const parsed = parseRules(sample);
  assert.equal(parsed.components.house_number, '53/5A');
  assert.equal(parsed.components.road, 'Nhiêu Tứ');
  assert.equal(parsed.components.ward, null);
  assert.equal(parsed.components.district, null);
  assert.equal(parsed.components.city, 'Thành phố Hồ Chí Minh');
  assert.deepEqual(parsed.unclassified.map(x => x.value), ['Phú Nhuận']);
  assert.equal(parseRules('53/5a, Phú Nhuận, Hồ Chí Minh').components.road, null);
});

test('handles explicit administrative levels and rural names', () => {
  const parsed = parseRules('Thôn Mẫu, xã Mẫu, huyện Mẫu, tỉnh Mẫu');
  assert.deepEqual(parsed.components, {
    house_number: null, road: null, hamlet: 'Mẫu', ward: 'Mẫu',
    district: 'Mẫu', city: 'Mẫu', country: 'Việt Nam',
  });
});

test('hybrid retains raw model predictions, explicit rules win', async () => {
  const parser = createAddressParser({ mode: 'hybrid', url: 'http://parser:8081',
    fetcher: async (url, options) => {
      assert.equal(url.pathname, '/parse');
      assert.equal(JSON.parse(options.body).address, sample);
      return Response.json({ components: [
        { label: 'house_number', value: '53' },
        { label: 'road', value: 'đường nhiêu tứ' },
        { label: 'city_district', value: 'phú nhuận' },
      ] });
    } });
  const result = await parser.parse(sample);
  assert.equal(result.modelStatus, 'ok');
  assert.equal(result.model.length, 3);
  assert.equal(result.components.house_number, '53/5A');
  assert.equal(result.components.district, null);
});

test('hybrid can recover literal detail in unstructured input but cannot invent it', async () => {
  const parser = createAddressParser({ mode: 'hybrid', url: 'http://parser:8081',
    fetcher: async () => Response.json({ components: [
      { label: 'house_number', value: '5A' }, { label: 'house_number', value: '53/5a' },
      { label: 'road', value: 'nhiêu tứ' }, { label: 'city', value: 'hcm' },
    ] }) });
  const result = await parser.parse('Nhà 53/5a đường Nhiêu Tứ Phú Nhuận');
  assert.equal(result.components.house_number, '53/5A');
  assert.equal(result.sources.house_number, 'libpostal');
  assert.equal(result.components.road, 'nhiêu tứ');
  assert.equal(result.components.city, null);
});

test('model transport failure and invalid output fall back safely', async () => {
  for (const fetcher of [
    async () => { throw new Error('offline'); },
    async () => Response.json({ components: [{}] }),
    async () => new Response('', { status: 503 }),
  ]) {
    const parser = createAddressParser({ mode: 'hybrid', url: 'http://parser:8081', fetcher });
    const result = await parser.parse(sample);
    assert.equal(result.modelStatus, 'unavailable');
    assert.equal(result.components.house_number, '53/5A');
  }
});

test('original house query precedes road fallback and never enables routing', async () => {
  const queries = [];
  const result = await geocode(sample, { mode: 'fixture', async search(query) {
    queries.push(query);
    return query.startsWith('53') ? [] : [{
      name: 'Nhiêu Tứ', lat: 10, lon: 106, addresstype: 'road',
      display_name: 'Nhiêu Tứ', address: { country_code: 'vn', road: 'Nhiêu Tứ' },
    }];
  } });
  assert.deepEqual(queries, [sample, 'Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh']);
  assert.equal(result.attempts[1].kind, 'street_only');
  assert.equal(result.candidates[0].matchLevel, 'street');
  assert.equal(result.routingEligible, false);
  assert.equal(result.status, 'needs_review');
});

test('an exact house and road match avoids street fallback, but requires human review', async () => {
  const result = await geocode(sample, { mode: 'fixture', async search() {
    return [{ name: '53/5A', lat: 10, lon: 106, addresstype: 'house', display_name: 'Nhà mẫu',
      address: { country_code: 'vn', road: 'Đường Nhiêu Tứ', house_number: '53/5A' } }];
  } });
  assert.equal(result.attempts.length, 1);
  assert.equal(result.candidates[0].detailMatches, true);
  assert.equal(result.candidates[0].matchLevel, 'address');
  assert.equal(result.routingEligible, false);
});
