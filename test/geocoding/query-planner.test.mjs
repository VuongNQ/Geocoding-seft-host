import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRules,
  parseAlleyRoad,
  inferAlley,
} from '../../src/modules/address/address-parser.mjs';
import {
  getAdministrativeMapping,
  adminContextEvidence,
} from '../../src/modules/administrative/admin-mapping.mjs';
import {
  enrichPlan,
  discoverVariants,
  MAX_QUERY_VARIANTS,
} from '../../src/modules/geocoding/query-planner.mjs';

function plan(normalized) {
  const parts = normalized.split(', ');
  const areas = getAdministrativeMapping(parts);
  const detail = areas ? parts.slice(0, -3) : parts.slice(0, 1);
  const variants = [{ kind: 'normalized', query: normalized }];
  if (areas) {
    variants.push({ kind: 'updated_admin', query: [...detail, ...areas.current].join(', ') });
    variants.push({ kind: 'area_only', query: areas.current.join(', ') });
  }
  return enrichPlan({ normalized, areas, detail, variants }, parseRules(normalized));
}

test('slash house parsed intact with distinct, explicitly hypothetical alley evidence', () => {
  const parsed = parseRules('53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh');
  assert.equal(parsed.components.house_number, '53/5A');
  assert.equal(parsed.components.ward, null);
  assert.equal(parsed.components.district, null);
  assert.deepEqual(parsed.alley, {
    evidence: 'hypothesis',
    prefix: 'hẻm',
    number: '53',
    road: 'Nhiêu Tứ',
    remainingHouseNumber: '5A',
    originalHouseNumber: '53/5A',
  });
  assert.equal(inferAlley({ house_number: '53-5A', road: 'Nhiêu Tứ' }), null);
  assert.equal(inferAlley({ house_number: '53/5A' }), null);
  assert.equal(
    inferAlley({ house_number: '53/5/7a', road: 'Nhiêu Tứ' }).remainingHouseNumber,
    '5/7A',
  );
});

test('explicit separate alley and road are retained; nested alley is not a guessed slash path', () => {
  assert.deepEqual(parseAlleyRoad('Hẻm 53/5 Đường Nhiêu Tứ'), {
    prefix: 'hẻm',
    number: '53/5',
    road: 'Nhiêu Tứ',
  });
  const parsed = parseRules('7a, Hẻm 53/5, Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh');
  assert.equal(parsed.components.road, 'Hẻm 53/5 Nhiêu Tứ');
  assert.deepEqual(parsed.detailIndexes, [0, 1, 2]);
  assert.equal(parsed.alley.evidence, 'explicit');
  assert.equal(parsed.alley.remainingHouseNumber, '7A');
  const p = plan('7a, Hẻm 53/5, Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh');
  assert.ok(!p.variants.some((v) => v.hypothesis === 'slash_as_alley_with_full_house_number'));
  assert.ok(p.variants.some((v) => v.scope === 'alley' && /53\/5/.test(v.query)));
});

test('structured plus slash hypotheses maintain original number and administrative context; bounded sequence', () => {
  const input = '53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh';
  const p = plan(input);
  assert.equal(p.variants[0].query, input);
  assert.equal(p.variants[0].scope, 'address');
  const structured = p.variants.find((v) => v.kind === 'structured_address');
  assert.deepEqual(structured.structured, {
    street: '53/5A Nhiêu Tứ',
    city: 'Thành phố Hồ Chí Minh',
    county: 'Phú Nhuận',
  });
  assert.ok(p.variants.some((v) => v.query === '5A hẻm 53 Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh'));
  assert.ok(p.variants.some((v) => v.query === '53/5A hẻm 53 Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh'));
  assert.ok(p.variants.some((v) => v.kind === 'alley_only' && v.scope === 'alley'));
  assert.ok(p.variants.some((v) => v.kind === 'street_only' && v.scope === 'street'));
  assert.ok(p.variants.every((v) => v.query.endsWith('Phú Nhuận, Hồ Chí Minh')));
  assert.ok(p.variants.length <= 9 && p.variants.length < MAX_QUERY_VARIANTS);
  assert.equal(p.areas, null);
});

test('mapping verifies explicit old ward chain; never infer split ward or broad district', () => {
  const mapped = getAdministrativeMapping([
    '53/5A Nhiêu Tứ',
    'phường 7',
    'quận Phú Nhuận',
    'Hồ Chí Minh',
  ]);
  assert.deepEqual(mapped.current, ['phường Cầu Kiệu', 'Thành phố Hồ Chí Minh']);
  assert.equal(mapped.source.resolution, '1685/NQ-UBTVQH15');
  assert.deepEqual(getAdministrativeMapping(['phường 9', 'Phú Nhuận', 'TP HCM']).current, [
    'phường Đức Nhuận',
    'Thành phố Hồ Chí Minh',
  ]);
  assert.deepEqual(
    getAdministrativeMapping(['phường 13', 'Phú Nhuận', 'Thành phố Hồ Chí Minh']).current,
    ['phường Phú Nhuận', 'Thành phố Hồ Chí Minh'],
  );
  assert.equal(getAdministrativeMapping(['phường 15', 'Phú Nhuận', 'Hồ Chí Minh']), null);
  assert.equal(getAdministrativeMapping(['quận Phú Nhuận', 'Hồ Chí Minh']), null);
  assert.equal(getAdministrativeMapping(['Phú Nhuận', 'Hồ Chí Minh']), null);
  assert.equal(getAdministrativeMapping(['phường 7', 'phường Phú Nhuận', 'Hồ Chí Minh']), null);
  assert.equal(getAdministrativeMapping(['phường 7', 'Phú Nhuận', 'Hà Nội']), null);
  const oldPhuNhuan = ['phường 8', 'quận Phú Nhuận', 'Hồ Chí Minh'];
  assert.equal(
    adminContextEvidence(oldPhuNhuan, { city: 'Hồ Chí Minh', city_district: 'Quận Phú Nhuận' })
      .status,
    'unknown',
  );
  assert.equal(
    adminContextEvidence(oldPhuNhuan, { city: 'Hồ Chí Minh', suburb: 'Phường Phú Nhuận' })
      .matchedChain,
    'current',
  );
  assert.equal(
    adminContextEvidence(oldPhuNhuan, {
      city: 'Hồ Chí Minh',
      suburb: 'Phường 8',
      county: 'Quận Phú Nhuận',
    }).matchedChain,
    'former',
  );
});

test('verified existing rural aliases still produce unchanged original, updated, area variant sequence', () => {
  const p = plan('Định Bình Nam, Hoài Đức, thị xã Hoài Nhơn, Bình Định');
  assert.deepEqual(
    p.variants.map((v) => [v.kind, v.query]),
    [
      ['normalized', p.normalized],
      ['updated_admin', 'Định Bình Nam, phường Bồng Sơn, Gia Lai'],
      ['area_only', 'phường Bồng Sơn, Gia Lai'],
    ],
  );
  assert.equal(p.areas.source.resolution, '1664/NQ-UBTVQH15');
  assert.equal(getAdministrativeMapping(['Hoài Đức', 'Bình Định']), null);
  assert.equal(p.variants.at(-1).scope, 'area');
});

test('candidate-guided expansion supports Cầu Kiệu only as observed hypothesis', () => {
  const p = plan('53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh');
  const row = {
    address: {
      country_code: 'vn',
      city: 'Thành phố Hồ Chí Minh',
      suburb: 'Phường Cầu Kiệu',
      road: 'Hẻm 53 Nhiêu Tứ',
    },
  };
  const variants = discoverVariants(p, [row, row]);
  assert.equal(p.areas, null);
  assert.ok(variants.length > 0 && variants.length + p.variants.length <= MAX_QUERY_VARIANTS);
  assert.ok(
    variants.some((v) => v.query === '5A Hẻm 53 Nhiêu Tứ, phường Cầu Kiệu, Thành phố Hồ Chí Minh'),
  );
  assert.ok(
    variants.every((v) => v.hypothesis && v.evidence.relationship === 'ambiguous_ward_or_district'),
  );
  assert.equal(
    adminContextEvidence(p.normalized.split(', '), row.address).relationship,
    'ambiguous_ward_or_district',
  );
  assert.deepEqual(discoverVariants({ ...p, variants: [...p.variants, ...variants] }, [row]), []);
});

test('candidate-guided expansion rejects wrong road, alley, city, ward, country, and bare homonym', () => {
  const p = plan('53/5A Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh');
  const address = {
    country_code: 'vn',
    city: 'Hồ Chí Minh',
    suburb: 'Phường Cầu Kiệu',
    road: 'Hẻm 53 Nhiêu Tứ',
  };
  for (const changed of [
    { road: 'Hẻm 53 Nguyễn Văn Trỗi' },
    { road: 'Hẻm 54 Nhiêu Tứ' },
    { city: 'Hà Nội' },
    { city: undefined },
    { country_code: 'us' },
    { suburb: 'Phường 1' },
    { suburb: 'Phú Nhuận' },
    { district: 'Quận 1' },
  ]) {
    assert.deepEqual(discoverVariants(p, [{ address: { ...address, ...changed } }]), []);
  }
  const split = plan('53/5A Đường Nhiêu Tứ, phường 15, quận Phú Nhuận, Hồ Chí Minh');
  assert.deepEqual(discoverVariants(split, [{ address }]), []);
  const explicit = plan('53/5A Đường Nhiêu Tứ, phường Phú Nhuận, Hồ Chí Minh');
  assert.deepEqual(discoverVariants(explicit, [{ address }]), []);
  assert.deepEqual(
    discoverVariants(
      {
        ...p,
        variants: Array.from({ length: MAX_QUERY_VARIANTS }, (_, i) => ({ query: String(i) })),
      },
      [{ address }],
    ),
    [],
  );
});
