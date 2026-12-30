import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import AdmZip from 'adm-zip';
import { publish } from '../../scripts/geodata-db.mjs';
import { buildGeonames } from '../../scripts/import-geonames.mjs';
import { createObserver } from '../../src/modules/geodata/geonames.ts';
import { geocode, queryPlan } from '../../src/modules/geocoding/geocode.ts';
import { createProvider } from '../../src/modules/geocoding/provider.ts';
import { startGeodata, unreachable } from '../helpers/geodata.mjs';

const { db } = await startGeodata({ after });
// rows: GeoNames records reduced to [id, name, feature code, province name].
async function testObserver(rows) {
  const provinces = [...new Set(rows.map((row) => row[3]))];
  const line = (id, name, featureClass, code, admin) =>
    [id, name, name, '', 10, 106, featureClass, code, 'VN', '', ...admin, 0, '', '', '', ''].join(
      '\t',
    );
  const lines = provinces.map((name, i) => line(100 + i, name, 'A', 'ADM1', [i + 1, '', '', '']));
  for (const [id, name, code, province] of rows)
    lines.push(
      line(id, name, code === 'PPL' ? 'P' : 'A', code, [
        provinces.indexOf(province) + 1,
        id,
        '',
        '',
      ]),
    );
  const zip = new AdmZip();
  zip.addFile('VN.txt', Buffer.from(lines.join('\n')));
  await publish(db, 'geonames', (sql, schema) => buildGeonames(sql, schema, zip.toBuffer()));
  return createObserver(db);
}
const tanPhu = [
  [1, 'Tân Phú', 'PPL', 'Tỉnh khác'],
  [2, 'Tân Phú', 'PPL', 'Gia Lai'],
];

test('shows ambiguity, matched parents and the wider fallback term', async () => {
  const observer = await testObserver(tanPhu);
  const result = await observer.observe(queryPlan('Địa danh khác, Tan Phu, Gia Lai'));
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.total, 2);
  assert.equal(result.term, 'Tan Phu');
  assert.equal(result.parentFallback, true);
  assert.equal(result.candidates[0].id, 2);
  assert.deepEqual(result.candidates[0].matchedParents, ['Gia Lai']);
  assert.equal(result.candidates[0].nameMatch, 'accent_folded');
});

test('observations leave all Nominatim request and result fields unchanged', async (t) => {
  const provider = createProvider({ mode: 'fixture' });
  const address = 'Thôn Tân Phú, X. Mỹ Đức, H. Phù Mỹ, Bình Định';
  const baseline = await geocode(address, provider);
  for (const [observer, expected] of [
    [await testObserver(tanPhu), 'ambiguous'],
    [await createObserver(null), 'unavailable'],
    [await createObserver(unreachable(t)), 'unavailable'],
    [await createObserver(db, false), 'disabled'],
  ]) {
    const { geonames, ...actual } = await geocode(address, provider, observer);
    assert.equal(geonames.status, expected);
    assert.deepEqual(
      { ...actual, addressParser: { ...actual.addressParser, durationMs: 0 } },
      { ...baseline, addressParser: { ...baseline.addressParser, durationMs: 0 } },
    );
  }
});

test('reports no_match for absent names without suggesting any coordinates', async () => {
  const result = await (await testObserver(tanPhu)).observe(queryPlan('Địa danh chưa có'));
  assert.equal(result.status, 'no_match');
  assert.equal(result.total, 0);
});

test('skips a street or house term and reconciles HCMC parent labels', async () => {
  const observer = await testObserver([
    [1, 'Phú Nhuận', 'PPL', 'Tỉnh khác'],
    [2, 'Phú Nhuận', 'ADM2', 'Ho Chi Minh City (HCMC)'],
  ]);
  const result = await observer.observe({
    ...queryPlan('53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh'),
    parsed: { detailIndexes: [0] },
  });
  assert.equal(result.term, 'Phú Nhuận');
  assert.equal(result.candidates[0].id, 2);
});
