import test from 'node:test';
import assert from 'node:assert/strict';
import { createAddressParser, parseRules } from './address-parser.mjs';
import { readConfig } from './config.mjs';
import { geocode, queryPlan } from './geocode.mjs';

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
  const parser = createAddressParser({ mode: 'hybrid', policy: 'always', url: 'http://parser:8081',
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
  const result = await parser.parse('Căn 53/5a đường Nhiêu Tứ Phú Nhuận');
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
    const result = await parser.parse('53/5A, Phú Nhuận, Hồ Chí Minh');
    assert.equal(result.modelStatus, 'unavailable');
    assert.equal(result.components.house_number, '53/5A');
  }
});

test('original house query precedes road fallback and never enables routing', async () => {
  const queries = [];
  const result = await geocode(sample, { mode: 'fixture', async search(query, options) {
    queries.push({ query, structured: options.structured });
    return query.startsWith('53') ? [] : [{
      name: 'Nhiêu Tứ', lat: 10, lon: 106, addresstype: 'road',
      display_name: 'Nhiêu Tứ', address: { country_code: 'vn', road: 'Nhiêu Tứ' },
    }];
  } });
  assert.deepEqual(queries.map(item => item.query), [sample,
    '53/5A Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh',
    '5A hẻm 53 Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh',
    '53/5A hẻm 53 Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh',
    'hẻm 53 Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh',
    'Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh']);
  assert.equal(queries[1].structured.street, '53/5A Nhiêu Tứ');
  assert.equal(result.attempts[1].kind, 'structured_address');
  assert.equal(result.attempts.at(-1).kind, 'street_only');
  assert.equal(result.candidates[0].matchLevel, 'street');
  assert.equal(result.routingEligible, false);
  assert.equal(result.status, 'needs_review');
});

test('an exact house and road match with unverified administrative context does not suppress cautious fallback', async () => {
  const result = await geocode(sample, { mode: 'fixture', async search() {
    return [{ name: '53/5A', lat: 10, lon: 106, addresstype: 'house', display_name: 'Nhà mẫu',
      address: { country_code: 'vn', road: 'Đường Nhiêu Tứ', house_number: '53/5A' } }];
  } });
  assert.equal(result.attempts.length, 6);
  assert.equal(result.attempts.at(-1).kind, 'street_only');
  assert.equal(result.candidates[0].detailMatches, true);
  assert.equal(result.candidates[0].matchLevel, 'address');
  assert.notEqual(result.candidates[0].administrativeMatch, true);
  assert.equal(result.suggested, null);
  assert.equal(result.routingEligible, false);
});

test('old explicit ward and updated ward are separate full-address queries with verified source', async () => {
  const former = '53/5A Đường Nhiêu Tứ, phường 7, quận Phú Nhuận, Hồ Chí Minh';
  const result = await geocode(former, { mode: 'fixture', async search() { return []; } });
  assert.equal(result.attempts[0].query, former);
  assert.equal(result.attempts[1].kind, 'updated_admin');
  assert.equal(result.attempts[1].query, '53/5A Đường Nhiêu Tứ, phường Cầu Kiệu, Thành phố Hồ Chí Minh');
  assert.equal(result.administrativeMapping.source.resolution, '1685/NQ-UBTVQH15');
  assert.ok(result.attempts.some(v => v.kind === 'area_only'));
  assert.equal(result.suggested, null);
});

test('conditional skips only documented cases and keeps raw model available in always mode', async () => {
  assert.equal(readConfig({}).libpostalPolicy, 'conditional');
  assert.equal(readConfig({LIBPOSTAL_POLICY:'always'}).libpostalPolicy, 'always');
  assert.throws(() => readConfig({LIBPOSTAL_POLICY:'sometimes'}), /LIBPOSTAL_POLICY/);
  let calls = 0;
  const options = {mode:'hybrid', url:'http://model', fetcher:async () => {
    calls++;
    return Response.json({components:[{label:'house_number',value:'5'}]});
  }};
  const parser = createAddressParser(options);
  const always = createAddressParser({...options, policy:'always'});
  for (const [input, reason] of [
    [sample, 'complete_detail'],
    ['Tổ 5, Thôn Mẫu, Xã Mẫu, Tỉnh Mẫu', 'rural_locality'],
    ['Phường 5, Quận 1, TP.HCM', 'administrative_only'],
    ['Đường 3/2, Phường 5, TP.HCM', 'street_only'],
  ]) {
    const {normalized} = queryPlan(input);
    const before = calls;
    const result = await parser.parse(normalized);
    assert.equal(calls, before);
    assert.equal(result.modelStatus, 'skipped');
    assert.equal(result.modelSkipReason, reason);
    const full = await always.parse(normalized);
    assert.equal(calls, before + 1);
    assert.equal(full.modelStatus, 'ok');
    assert.deepEqual(result.components, full.components);
    assert.deepEqual(result.alley, full.alley);
  }
});

test('normalization handles explicit house and ward markers without splitting street names', async () => {
  const rules = createAddressParser();
  for (const [input, expected] of [
    ['12 Nguyễn Huệ Phường Bến Nghé Quận 1 TP.HCM', {house_number:'12',road:'Nguyễn Huệ',ward:'Bến Nghé',district:'1',city:'Thành phố Hồ Chí Minh'}],
    ['Nhà 12/3B đường Mẫu Phường Mẫu', {house_number:'12/3B',road:'Mẫu',ward:'Mẫu'}],
    ['Nhà số 5 Nguyễn Huệ P.05 Q.01 TP.HCM', {house_number:'5',road:'Nguyễn Huệ',ward:'5',district:'1'}],
    ['12 Đường Mẫu, ĐK. Phú Quốc, Tỉnh An Giang', {ward:'Phú Quốc',city:'An Giang'}],
    ['12 Đường Xã Đàn, TP. Hà Nội', {road:'Xã Đàn',ward:null}],
    ['Đường 3/2, Phường 5, TP.HCM', {road:'3/2',house_number:null}],
    ['12 Tỉnh lộ 10, Xã Mẫu', {road:'Tỉnh lộ 10',ward:'Mẫu'}],
  ]) {
    const parsed = await rules.parse(queryPlan(input).normalized);
    assert.equal(parsed.reviewReason, undefined, input);
    for (const [field,value] of Object.entries(expected)) assert.equal(parsed.components[field],value,input);
  }
  assert.equal(queryPlan('12 Nguyễn Huệ Phường 5 Quận 1', {vnNormalization:'off'}).parts.length, 1);
});

test('a suspicious embedded administrative suffix is review-only even with model output', async () => {
  const parser = createAddressParser({mode:'hybrid',url:'http://model',
    fetcher:async () => Response.json({components:[{label:'road',value:'Nguyễn Huệ'}]})});
  const provider = {mode:'fixture',async search() {
    return [{lat:10,lon:106,display_name:'Mẫu',addresstype:'house',
      address:{country_code:'vn',house_number:'12',road:'Nguyễn Huệ Quận 1',city:'Hồ Chí Minh'}}];
  }};
  const result = await geocode('12 Nguyễn Huệ Quận 1, TP.HCM',provider,null,parser);
  assert.equal(result.addressParser.modelStatus,'ok');
  assert.equal(result.addressParser.modelConflict,'road');
  assert.equal(result.addressParser.components.road,'Nguyễn Huệ Quận 1');
  assert.equal(result.addressParser.reviewReason,'possible_admin_in_road');
  assert.equal(result.status,'needs_review');
  assert.ok(result.candidates.length && result.candidates.every(c=>c.reviewOnly));
  assert.equal(result.suggested,null);
  assert.equal(result.routingEligible,false);
});

test('missing road triggers model and recomputes alley only for recovered detail', async () => {
  const parser = createAddressParser({mode:'hybrid',url:'http://model',
    fetcher:async () => Response.json({components:[{label:'road',value:'Nhiêu Tứ'}]})});
  const result = await parser.parse('53/5A, Nhiêu Tứ, Hồ Chí Minh');
  assert.equal(result.sources.road,'libpostal');
  assert.equal(result.alley.number,'53');
  assert.equal(result.alley.evidence,'hypothesis');
});

test('ward alone retains the full address without broad alley and street retries', async () => {
  const provider = {mode:'fixture', async search(){ return []; }};
  for (const input of ['Nhà 12/3B đường Mẫu Phường Mẫu', '12/3B đường Mẫu, Phường Mẫu']) {
    const r = await geocode(input,provider);
    assert.deepEqual(r.attempts.map(v=>v.kind), ['normalized']);
    assert.match(r.attempts[0].query,/12\/3B đường Mẫu, Phường Mẫu/);
  }
  const scoped = await geocode('Nhà 12/3B đường Mẫu Phường Mẫu, Tỉnh Mẫu',provider);
  assert.ok(scoped.attempts.some(v=>v.kind==='alley_address'));
});
