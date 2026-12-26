import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdminResolver } from '../../src/modules/administrative/admin-resolver.mjs';
import { createAddressParser } from '../../src/modules/address/address-parser.mjs';
import { geocode, queryPlan } from '../../src/modules/geocoding/geocode.mjs';
import {
  enrichPlan,
  discoverVariants,
  MAX_QUERY_VARIANTS,
} from '../../src/modules/geocoding/query-planner.mjs';
import { readConfig } from '../../src/modules/shared/config.mjs';

function withCatalog(t) {
  const dir = mkdtempSync(join(tmpdir(), 'drs-vn-upgrades-'));
  const path = join(dir, 'catalog.sqlite');
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE snapshot(date,sha256); INSERT INTO snapshot VALUES ('2026-09-20','fixture'); CREATE TABLE ward(code,name,province_code,province,resolution); CREATE TABLE mapping(old_code,old_ward,old_district,old_province,new_code,scope,old_alias); BEGIN",
  );
  const w = db.prepare('INSERT INTO ward VALUES (?,?,?,?,?)');
  const m = db.prepare('INSERT INTO mapping VALUES (?,?,?,?,?,?,?)');
  w.run('00001', 'Phường Mới A', '79', 'Thành phố Hồ Chí Minh', 'fixture');
  w.run('00002', 'Phường Mới B', '79', 'Thành phố Hồ Chí Minh', 'fixture');
  w.run('00003', 'Xã Mới C', '92', 'Tỉnh Mẫu Mới', 'fixture');
  for (let i = 4; i <= 3321; i++)
    w.run(String(i).padStart(5, '0'), 'Xã giả ' + i, '01', 'Tỉnh giả', 'fixture');
  const rows = [
    ['10001', 'Phường 6', 'Quận 8', 'TP. Hồ Chí Minh', '00001', 'toàn bộ', null],
    ['10002', 'Phường 5', 'Quận 8', 'TP. Hồ Chí Minh', '00001', 'một phần', null],
    ['10002', 'Phường 5', 'Quận 8', 'TP. Hồ Chí Minh', '00002', 'một phần', null],
    ['10003', 'Phường Mẫu', 'Thị xã Mẫu', 'Tỉnh Mẫu', '00003', 'toàn bộ', null],
    ['10004', 'Xã Mẫu', 'Huyện Mẫu', 'Tỉnh Mẫu', '00003', 'toàn bộ', null],
  ];
  for (const r of rows) m.run(...r);
  for (let i = rows.length; i < 10618; i++)
    m.run('19999', 'Xã giả', 'Huyện giả', 'Tỉnh giả', '00004', 'toàn bộ', null);
  db.exec('COMMIT');
  db.close();
  const resolver = createAdminResolver({ mode: 'apply', path });
  t.after(() => {
    resolver.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { resolver, path };
}
const noResults = { mode: 'fixture', search: async () => [] };
const row = (name, address, extra = {}) => ({
  name,
  lat: 10.1,
  lon: 106.2,
  display_name: name,
  addresstype: 'house',
  address: { country_code: 'vn', ...address },
  ...extra,
});

test('priority 1: normalized numeric wards, district, placeholders, separated house and street; flags validated', async (t) => {
  const { resolver } = withCatalog(t);
  const input = '174, Đường Mẫu, P.06, -, Q.08, HCM';
  const result = await geocode(input, noResults, null, undefined, null, {
    adminResolver: resolver,
  });
  assert.equal(result.normalizedAddress, '174, Đường Mẫu, phường 6, quận 8, HCM');
  assert.equal(result.addressParser.components.road, 'Mẫu');
  assert.equal(result.administrativeConversion.status, 'exact');
  assert.ok(result.attempts.some((a) => a.kind === 'updated_admin_street'));
  assert.equal(result.routingEligible, false);
  assert.equal(
    queryPlan(input, { vnNormalization: 'off' }).normalized,
    '174, Đường Mẫu, phường 06, -, quận 08, HCM',
  );
  assert.throws(() => readConfig({ CONTEXT_SEARCH_MODE: 'yes' }), /Invalid CONTEXT_SEARCH_MODE/);
  assert.equal(readConfig({}).ruralSearch, 'apply');
});

test('priority 1: whole relation versus split and ward type mismatch; no forced conversion', async (t) => {
  const { resolver, path } = withCatalog(t);
  const split = resolver.convert(['Phường 05', 'Quận 08', 'HCM']);
  assert.equal(split.status, 'ambiguous');
  assert.deepEqual(split.candidates.map((c) => c.code).sort(), ['00001', '00002']);
  assert.equal(split.mapping, undefined);
  const historic = resolver.convert(['Xã Mẫu', 'Thị xã Mẫu', 'Tỉnh Mẫu']);
  assert.equal(historic.status, 'ambiguous');
  assert.equal(historic.reason, 'historical_ward_type_mismatch');
  assert.equal(historic.mapping, undefined);
  assert.equal(resolver.convert(['Phường 11', 'Quận 8', 'HCM']).status, 'unresolved');
  const legacy = createAdminResolver({ mode: 'apply', path, enhanced: false });
  try {
    assert.equal(legacy.convert(['Xã Mẫu', 'Thị xã Mẫu', 'Tỉnh Mẫu']).status, 'unresolved');
  } finally {
    legacy.close();
  }
});

test('priority 2: split queries independently cover both targets, cannot suggest a house from hypothesis', async (t) => {
  const { resolver } = withCatalog(t);
  const provider = {
    mode: 'fixture',
    search: async (q) =>
      q.includes('Phường Mới A')
        ? [
            row('12', {
              house_number: '12',
              road: 'Mẫu',
              ward: 'Phường Mới A',
              city: 'Hồ Chí Minh',
            }),
          ]
        : [],
  };
  const result = await geocode('12 Mẫu, P.05, Q.8, HCM', provider, null, undefined, null, {
    adminResolver: resolver,
  });
  assert.deepEqual(
    result.attempts
      .filter((a) => a.kind === 'possible_admin_address')
      .map((a) => a.evidence.targetCode)
      .sort(),
    ['00001', '00002'],
  );
  assert.deepEqual(
    result.attempts
      .filter((a) => a.kind === 'possible_admin_street')
      .map((a) => a.evidence.targetCode)
      .sort(),
    ['00001', '00002'],
  );
  assert.equal(result.status, 'needs_review');
  assert.equal(result.suggested, null);
  assert.ok(result.candidates.every((c) => c.reviewOnly));
  assert.ok(result.attempts.length <= MAX_QUERY_VARIANTS);
  const off = await geocode('12 Mẫu, P.05, Q.8, HCM', noResults, null, undefined, null, {
    adminResolver: resolver,
    contextSearch: 'off',
  });
  assert.ok(off.attempts.every((a) => !a.kind.startsWith('possible_admin_')));
});

test('priority 2: missing ward permits district-only review, not a fabricated mapping', async (t) => {
  const { resolver } = withCatalog(t);
  const result = await geocode('12 Mẫu, P.11, Q.8, HCM', noResults, null, undefined, null, {
    adminResolver: resolver,
  });
  assert.equal(result.administrativeConversion.status, 'unresolved');
  assert.equal(result.administrativeMapping, null);
  assert.ok(result.attempts.some((a) => a.kind === 'legacy_district_street' && a.reviewOnly));
  assert.equal(result.suggested, null);
});

test('priority 2: verified ward boundary bias and OSM name aliases, wrong province and oversized box rejected', async (t) => {
  const { resolver } = withCatalog(t);
  const input = '12 Tên Cũ, P.06, Q.8, HCM';
  const mapping = resolver.convert(queryPlan(input).parts).mapping;
  const base = queryPlan(input, { adminMode: 'apply', mapping });
  const parsed = await createAddressParser().parse(base.normalized);
  const plan = enrichPlan({ ...base, contextSearch: 'apply' }, parsed);
  const address = { ward: 'Phường Mới A', city: 'Hồ Chí Minh' };
  const boundary = row('Phường Mới A', address, {
    category: 'boundary',
    addresstype: 'ward',
    boundingbox: ['10.0', '10.1', '106.1', '106.2'],
  });
  const biased = discoverVariants(plan, [boundary]);
  assert.ok(
    biased.some(
      (a) => a.kind === 'ward_biased_address' && a.viewbox.join(',') === '106.1,10,106.2,10.1',
    ),
  );
  const alias = row(
    'Tên Mới',
    { ...address, road: 'Tên Mới' },
    { category: 'highway', addresstype: 'road', namedetails: { old_name: 'Tên Cũ' } },
  );
  const aliases = discoverVariants(plan, [alias]);
  assert.ok(
    aliases.some(
      (a) =>
        a.kind === 'observed_road_alias_address' && a.reviewOnly && a.query.includes('Tên Mới'),
    ),
  );
  assert.deepEqual(
    discoverVariants(plan, [{ ...alias, address: { ...alias.address, city: 'Hà Nội' } }]),
    [],
  );
  assert.deepEqual(discoverVariants(plan, [{ ...boundary, boundingbox: [0, 80, 0, 170] }]), []);
  assert.deepEqual(discoverVariants({ ...plan, contextSearch: 'off' }, [boundary, alias]), []);
});

test('priority 3: village and household groups parsed separately without inventing a house number', async (t) => {
  const { resolver } = withCatalog(t);
  const parser = createAddressParser();
  const input = 'Tổ 2, Khóm Mẫu Nhỏ, X. Mẫu, H. Mẫu, Tỉnh Mẫu';
  const result = await geocode(input, noResults, null, parser, null, { adminResolver: resolver });
  assert.equal(result.addressParser.components.house_number, null);
  assert.equal(result.addressParser.components.road, null);
  assert.equal(result.addressParser.components.hamlet, 'Mẫu Nhỏ');
  assert.equal(result.addressParser.localities.length, 2);
  assert.ok(result.attempts.some((a) => a.kind === 'rural_locality' && a.reviewOnly));
});

test('priority 3: exact named khóm with complete current chain can be a village candidate only, subgroup cannot', async (t) => {
  const { resolver } = withCatalog(t);
  const provider = {
    mode: 'fixture',
    search: async () => [
      row(
        'Khóm Mẫu Nhỏ',
        { municipality: 'Xã Mới C', state: 'Tỉnh Mẫu Mới' },
        { addresstype: 'neighbourhood', category: 'place' },
      ),
    ],
  };
  const exact = await geocode(
    'Khóm Mẫu Nhỏ, X. Mẫu, H. Mẫu, Tỉnh Mẫu',
    provider,
    null,
    undefined,
    null,
    { adminResolver: resolver },
  );
  assert.equal(exact.suggested?.matchLevel, 'village');
  assert.equal(exact.routingEligible, false);
  const coarse = await geocode(
    'Tổ 2, Khóm Mẫu Nhỏ, X. Mẫu, H. Mẫu, Tỉnh Mẫu',
    provider,
    null,
    undefined,
    null,
    { adminResolver: resolver },
  );
  assert.equal(coarse.suggested, null);
  assert.equal(coarse.routingEligible, false);
  const wrong = await geocode(
    'Đường Mẫu Khóm Mẫu Nhỏ, X. Mẫu, H. Mẫu, Tỉnh Mẫu',
    provider,
    null,
    undefined,
    null,
    { adminResolver: resolver },
  );
  assert.equal(wrong.suggested, null);
  const off = await geocode(
    'Khóm Mẫu Nhỏ, X. Mẫu, H. Mẫu, Tỉnh Mẫu',
    noResults,
    null,
    createAddressParser({ rural: false }),
    null,
    { adminResolver: resolver, ruralSearch: 'off' },
  );
  assert.ok(off.attempts.every((a) => !a.kind.startsWith('rural_')));
});

test('observe mode does not use a historical type hypothesis to modify candidate selection', async (t) => {
  const { path } = withCatalog(t);
  const resolver = createAdminResolver({ mode: 'observe', path });
  t.after(() => resolver.close());
  const candidate = row('12', {
    house_number: '12',
    road: 'Mẫu',
    ward: 'Xã Mẫu',
    county: 'Thị xã Mẫu',
    state: 'Tỉnh Mẫu',
  });
  const result = await geocode(
    '12 Mẫu, Xã Mẫu, Thị xã Mẫu, Tỉnh Mẫu',
    { mode: 'fixture', search: async () => [candidate] },
    null,
    undefined,
    null,
    { adminResolver: resolver },
  );
  assert.equal(result.administrativeConversion.reason, 'historical_ward_type_mismatch');
  assert.ok(result.candidates.every((c) => !c.reviewOnly));
  assert.ok(result.attempts.every((a) => !a.kind.startsWith('possible_admin_')));
});

test('cleans spreadsheet residue and expands known province and district abbreviations', () => {
  const cases = [
    [
      '=-ẤP MẪU, XÃ TAM GIANG, H.NĂM CĂN, CÀ MAU',
      'ẤP MẪU, XÃ TAM GIANG, huyện NĂM CĂN, CÀ MAU',
    ],
    [
      'KV MẪU , PHƯỜNG: CHÂU VĂN LIÊM , Q.Ô MÔN, CẦN THƠ',
      'KV MẪU, PHƯỜNG CHÂU VĂN LIÊM, quận Ô MÔN, CẦN THƠ',
    ],
    [
      'THÔN MẪU, P.HƯƠNG VÂN, TX.HƯƠNG TRÀ, TT HUẾ',
      'THÔN MẪU, phường HƯƠNG VÂN, thị xã HƯƠNG TRÀ, Huế',
    ],
    ['P.HƯƠNG VÂN, TX.HƯƠNG TRÀ, TT. HUẾ, Việt Nam', 'phường HƯƠNG VÂN, thị xã HƯƠNG TRÀ, Huế'],
    ['X. SA LOONG, H.NGỌC HỒI, KONTUM', 'xã SA LOONG, huyện NGỌC HỒI, Kon Tum'],
    ['P.TÂN TIẾN, TP.BMT, ĐẮK LẮK', 'phường TÂN TIẾN, thành phố Buôn Ma Thuột, ĐẮK LẮK'],
    ['X.HÒA HỘI, H.XUYÊN MỘC, VŨNG TÀU', 'xã HÒA HỘI, huyện XUYÊN MỘC, Bà Rịa - Vũng Tàu'],
  ];
  for (const [input, expected] of cases) assert.equal(queryPlan(input).normalized, expected);
});

test('keeps names that only look like abbreviations', () => {
  for (const input of [
    'Phường 1, Vũng Tàu',
    'Đường BMT, phường Tân Lập, thành phố Pleiku, Gia Lai',
    'thành phố BMT, Gia Lai',
  ])
    assert.equal(queryPlan(input).normalized, input);
  const raw = '=-ẤP 7, THỚI BÌNH, KONTUM';
  assert.equal(queryPlan(raw, { vnNormalization: 'off', ruralSearch: 'off' }).normalized, raw);
});

test('catalog lookup ignores tone mark placement but not the tone itself', (t) => {
  const { path } = withCatalog(t);
  const db = new DatabaseSync(path);
  db.exec(
    "UPDATE mapping SET old_ward='Xã Hoà Thuỷ' WHERE old_code='10004'; UPDATE mapping SET old_district='Huyện Hoà' WHERE old_code='10004'",
  );
  db.close();
  const status = (enhanced, ...parts) => {
    const resolver = createAdminResolver({ mode: 'apply', path, enhanced });
    try {
      return resolver.convert(parts).status;
    } finally {
      resolver.close();
    }
  };
  assert.equal(status(true, 'xã HÒA THỦY', 'huyện HÒA', 'Tỉnh Mẫu'), 'exact');
  assert.equal(status(true, 'xã HÓA THỦY', 'huyện HÒA', 'Tỉnh Mẫu'), 'unresolved');
  assert.equal(status(false, 'xã HÒA THỦY', 'huyện HÒA', 'Tỉnh Mẫu'), 'unresolved');
});
