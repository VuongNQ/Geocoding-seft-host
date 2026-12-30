import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdminResolver } from '../../src/modules/administrative/admin-resolver.ts';
import { createAdminBoundary } from '../../src/modules/administrative/admin-boundary.ts';
import { publishCatalog, startGeodata, unreachable } from '../helpers/geodata.mjs';

const { db } = await startGeodata({ after });

test('catalog resolves whole relations conservatively and never guesses splits or reverse', async (t) => {
  await publishCatalog(
    db,
    [
      ['00001', 'Phường A', '79', 'Thành phố Hồ Chí Minh'],
      ['00002', 'Phường B', '79', 'Thành phố Hồ Chí Minh'],
    ],
    [
      ['10001', 'Phường 1', 'Quận mẫu', 'TP. Hồ Chí Minh', '00001', 'toàn bộ'],
      ['10002', 'Phường 2', 'Quận mẫu', 'TP. Hồ Chí Minh', '00001', 'một phần'],
      ['10002', 'Phường 2', 'Quận mẫu', 'TP. Hồ Chí Minh', '00002', 'một phần'],
    ],
  );
  const resolver = await createAdminResolver({ mode: 'apply', db });
  assert.equal(resolver.status().status, 'ready');
  const old = ['Phường 1', 'Quận mẫu', 'Hồ Chí Minh'];
  for (const parts of [
    old,
    ['Phường 2', 'Quận mẫu', 'Hồ Chí Minh'],
    ['12 đường mẫu', 'Phường A', 'Hồ Chí Minh'],
    ['Quận mẫu', 'Hồ Chí Minh'],
    ['Xã 1', 'Quận mẫu', 'Hồ Chí Minh'],
    ['Huyện khác', 'Phường A', 'Hồ Chí Minh'],
  ]) {
    const resolved = resolver.resolve(parts);
    const converted = resolver.convert(parts, { direction: 'old_to_new' });
    const expected =
      converted.reason === 'legacy_chain_not_found'
        ? (resolver.current(parts) ?? converted)
        : converted;
    assert.deepEqual(resolved.conversion, expected);
    assert.deepEqual(resolved.context, resolver.recognizeContext(parts));
  }
  assert.equal(resolver.resolve(old, { includeContext: false }).context, null);
  assert.equal(resolver.resolve(old).conversion.status, 'exact');
  assert.equal(resolver.resolve(['Phường A', 'Hồ Chí Minh']).conversion.status, 'current');
  assert.equal(
    resolver.resolve(['Phường 2', 'Quận mẫu', 'Hồ Chí Minh']).conversion.status,
    'ambiguous',
  );
  assert.equal(resolver.convert(old).status, 'exact');
  assert.equal(resolver.convert(old, { sourceDate: '2020-01-01' }).status, 'unresolved');
  const split = resolver.convert(['Phường 2', 'Quận mẫu', 'Hồ Chí Minh']);
  assert.equal(split.status, 'ambiguous');
  assert.equal(split.candidates.length, 2);
  assert.equal(
    resolver.convert(['Phường A', 'Hồ Chí Minh'], { direction: 'new_to_old' }).status,
    'ambiguous',
  );
  assert.equal(resolver.current(['53/5A đường mẫu', 'Phường A', 'Hồ Chí Minh']).status, 'current');
  assert.equal(resolver.convert(['Quận mẫu', 'Hồ Chí Minh']).status, 'unresolved');
  assert.equal((await createAdminResolver({ mode: 'off' })).convert(old).status, 'disabled');
  for (const missing of [null, unreachable(t)]) {
    const unavailable = await createAdminResolver({ mode: 'apply', db: missing });
    assert.equal(unavailable.status().status, 'unavailable');
    assert.equal(unavailable.convert(old).reason, 'catalog_unavailable');
  }
});
test('reviewed boundaries require all shapes, accurate point, and correct snapshot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'drs-boundary-'));
  try {
    const path = join(dir, 'boundaries.json');
    const feature = (code, x) => ({
      type: 'Feature',
      properties: { ward_code: code },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [x, 10],
            [x + 0.01, 10],
            [x + 0.01, 10.01],
            [x, 10.01],
            [x, 10],
          ],
        ],
      },
    });
    writeFileSync(
      path,
      JSON.stringify({
        type: 'FeatureCollection',
        date: '2026-09-20',
        source: 'test',
        features: [feature('00001', 106), feature('00002', 106.01)],
      }),
    );
    const b = createAdminBoundary({ mode: 'apply', path });
    const candidates = [{ code: '00001' }, { code: '00002' }];
    const point = { lat: 10.005, lon: 106.005, verified: true, accuracyMeters: 10 };
    assert.equal(b.check(candidates, '2026-09-20', point).code, '00001');
    assert.equal(
      b.check(candidates, '2026-09-20', { ...point, verified: false }).status,
      'insufficient_point_accuracy',
    );
    assert.equal(b.check(candidates, '2026-09-20', { ...point, lon: 106.01 }).status, 'ambiguous');
    assert.equal(
      b.check([...candidates, { code: '00003' }], '2026-09-20', point).status,
      'ambiguous',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
