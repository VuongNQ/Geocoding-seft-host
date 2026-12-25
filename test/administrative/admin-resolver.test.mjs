import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdminResolver } from '../../src/modules/administrative/admin-resolver.mjs';
import { createAdminBoundary } from '../../src/modules/administrative/admin-boundary.mjs';

test('catalog resolves whole relations conservatively and never guesses splits or reverse', () => {
  const dir = mkdtempSync(join(tmpdir(), 'drs-admin-'));
  const path = join(dir, 'catalog.sqlite');
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE snapshot(date, sha256); INSERT INTO snapshot VALUES ('2026-09-20','test'); CREATE TABLE ward(code,name,province_code,province,resolution); CREATE TABLE mapping(old_code,old_ward,old_district,old_province,new_code,scope,old_alias); BEGIN",
  );
  const w = db.prepare('INSERT INTO ward VALUES (?,?,?,?,?)');
  const m = db.prepare('INSERT INTO mapping VALUES (?,?,?,?,?,?,?)');
  w.run('00001', 'Phường A', '79', 'Thành phố Hồ Chí Minh', 'test');
  w.run('00002', 'Phường B', '79', 'Thành phố Hồ Chí Minh', 'test');
  for (let i = 3; i <= 3321; i++)
    w.run(String(i).padStart(5, '0'), 'Xã mẫu ' + i, '01', 'Tỉnh mẫu', 'test');
  m.run('10001', 'Phường 1', 'Quận mẫu', 'TP. Hồ Chí Minh', '00001', 'toàn bộ', null);
  m.run('10002', 'Phường 2', 'Quận mẫu', 'TP. Hồ Chí Minh', '00001', 'một phần', null);
  m.run('10002', 'Phường 2', 'Quận mẫu', 'TP. Hồ Chí Minh', '00002', 'một phần', null);
  for (let i = 3; i < 10618; i++)
    m.run('19999', 'Xã mẫu', 'Huyện mẫu', 'Tỉnh mẫu', '00003', 'toàn bộ', null);
  db.exec('COMMIT');
  db.close();
  const resolver = createAdminResolver({ mode: 'apply', path });
  try {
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
    assert.equal(
      resolver.current(['53/5A đường mẫu', 'Phường A', 'Hồ Chí Minh']).status,
      'current',
    );
    assert.equal(resolver.convert(['Quận mẫu', 'Hồ Chí Minh']).status, 'unresolved');
    assert.equal(createAdminResolver({ mode: 'off' }).convert(old).status, 'disabled');
  } finally {
    resolver.close();
    rmSync(dir, { recursive: true, force: true });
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
