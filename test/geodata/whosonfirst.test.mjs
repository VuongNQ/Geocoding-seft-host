import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildWof, loadWof, readPlace } from '../../scripts/import-whosonfirst.mjs';
import { publish } from '../../scripts/geodata-db.mjs';
import { createWofObserver } from '../../src/modules/geodata/whosonfirst.ts';
import { geocode, queryPlan } from '../../src/modules/geocoding/geocode.ts';
import { createProvider } from '../../src/modules/geocoding/provider.ts';
import { startGeodata, unreachable } from '../helpers/geodata.mjs';

const feature = (id, name, placetype, extra = {}) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [106.5, 10.5] },
  properties: {
    'wof:id': id,
    'wof:name': name,
    'wof:placetype': placetype,
    'wof:country': 'VN',
    'mz:is_current': 1,
    ...extra,
  },
});

const { db } = await startGeodata({ after });
const publishWof = (dir, revision) =>
  publish(db, 'wof', (sql, schema) => buildWof(sql, schema, dir, revision));

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'drs-wof-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = join(dir, 'data', '1');
  await mkdir(data, { recursive: true });
  const records = [
    feature(1, 'Ho Chi Minh City', 'region', { 'name:vie_x_preferred': ['Hồ Chí Minh'] }),
    feature(2, 'Tỉnh khác', 'region'),
    feature(3, 'Phú Nhuận', 'county', { 'wof:hierarchy': [{ region_id: 2, county_id: 3 }] }),
    feature(4, 'Phu Nhuan', 'county', {
      'name:vie_x_preferred': ['Phú Nhuận'],
      'wof:hierarchy': [{ region_id: 1, county_id: 4 }],
    }),
    feature(5, 'Phú Nhuận', 'locality', {
      'mz:is_current': 0,
      'wof:superseded_by': [4],
      'wof:parent_id': 1,
    }),
    feature(6, 'Phú Nhuận', 'county', { 'edtf:deprecated': '2020-01-01' }),
    feature(7, 'Phú Nhuận', 'locality', { 'wof:country': 'US' }),
    feature(8, 'Địa danh', 'locality', {
      'wof:hierarchy': [
        { region_id: 1, locality_id: 8 },
        { region_id: 2, locality_id: 8 },
      ],
    }),
    feature(9, 'Tân Phú', 'county', { 'mz:is_current': -1, 'wof:parent_id': 1 }),
  ];
  for (const f of records)
    await writeFile(join(data, f.properties['wof:id'] + '.geojson'), JSON.stringify(f));
  await writeFile(join(data, '4-alt-foo.geojson'), 'not primary');
  const snapshot = await publishWof(dir, 'test-commit');
  return { dir, data, observer: await createWofObserver(db), snapshot };
}

test('reads Vietnamese aliases, historical labels, geometry and validates coordinate pairs', () => {
  const p = readPlace(
    feature(10, 'Phu Nhuan', 'county', {
      'name:vie_p': ['Phú Nhuận'],
      'mz:is_current': 0,
      'lbl:latitude': null,
      'lbl:longitude': 106,
      'geom:latitude': 10,
      'geom:longitude': 106,
      'src:geom': 'test',
    }),
  );
  assert.deepEqual(p.names, ['Phu Nhuan', 'Phú Nhuận']);
  assert.equal(p.lifecycle, 'historical');
  assert.equal(p.coordinateKind, 'wof_centroid');
  assert.equal(p.lat, 10);
  assert.equal(readPlace(feature(11, 'bad', 'county', { 'mz:is_funky': 1 })), null);
});

test('imports local WOF, prioritizes matching parent, marks historical, ignores alternate geometry', async (t) => {
  const { observer, snapshot } = await fixture(t);
  assert.equal(snapshot.records, 7);
  assert.equal(observer.status().status, 'ready');
  const r = await observer.observe(queryPlan('53/5A Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh'));
  assert.equal(r.status, 'ambiguous');
  assert.equal(r.term, 'Phú Nhuận');
  assert.equal(r.parentFallback, true);
  assert.equal(r.total, 3);
  assert.equal(r.candidates[0].id, 4);
  assert.deepEqual(r.candidates[0].matchedParents, ['Ho Chi Minh City']);
  assert.equal(r.candidates[1].lifecycle, 'historical');
  assert.equal(r.candidates[0].routingEligible, false);
  assert.equal(r.snapshot.revision, 'test-commit');
});

test('does not combine distinct alternative hierarchies; handles no match and missing db', async (t) => {
  const { observer } = await fixture(t);
  const r = await observer.observe(queryPlan('Địa danh, Hồ Chí Minh, Tỉnh khác'));
  assert.equal(r.candidates[0].matchedParents.length, 1);
  assert.equal(r.candidates[0].hierarchies.length, 2);
  assert.equal((await observer.observe(queryPlan('Không tồn tại'))).status, 'no_match');
  const status = async (observer) => (await (await observer).observe(queryPlan('A'))).status;
  assert.equal(await status(createWofObserver(null)), 'unavailable');
  assert.equal(await status(createWofObserver(unreachable(t))), 'unavailable');
  assert.equal(await status(createWofObserver(db, false)), 'disabled');
});

test('WOF_REPO_URL ending in .zip imports the same data as a checkout', async (t) => {
  const { dir, data, snapshot } = await fixture(t);
  // A directory and a file with the same prefix: both sources must read them in the same order.
  await mkdir(join(data, '10'));
  await writeFile(join(data, '10', '11.geojson'), JSON.stringify(feature(11, 'A', 'locality')));
  await writeFile(join(data, '10.geojson'), JSON.stringify(feature(10, 'B', 'locality')));
  const checkout = await publishWof(dir);
  assert.equal(checkout.records, snapshot.records + 2);

  const zip = new AdmZip();
  zip.addLocalFolder(dir, 'whosonfirst-data-admin-vn-master');
  zip.addFile('whosonfirst-data-admin-vn-master/README.md', Buffer.from('not data'));
  const commit = 'c'.repeat(40);
  zip.addZipComment(commit);
  const archive = zip.toBuffer();
  const server = createServer((_, response) => response.end(archive));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const previous = process.env.WOF_REPO_URL;
  t.after(() => {
    server.close();
    if (previous === undefined) delete process.env.WOF_REPO_URL;
    else process.env.WOF_REPO_URL = previous;
  });
  process.env.WOF_REPO_URL = `http://127.0.0.1:${server.address().port}/master.zip`;
  const result = await loadWof({}, (build) => publish(db, 'wof', build));
  assert.equal(result.records, checkout.records);
  assert.equal(result.sha256, checkout.sha256);
  assert.equal(result.revision, commit);
});

test('failed import does not replace previously published index', async (t) => {
  const { dir, data } = await fixture(t);
  const contents = () =>
    Promise.all(
      ['snapshot', 'place', 'alias'].map((table) =>
        db.query(`SELECT * FROM wof.${table} ORDER BY 1, 2`),
      ),
    );
  const before = await contents();
  await writeFile(join(data, '10.geojson'), 'invalid JSON');
  await assert.rejects(publishWof(dir), SyntaxError);
  assert.deepEqual(await contents(), before);
});

test('WOF observation is independent of Nominatim candidates, including unavailable and off', async (t) => {
  const { observer } = await fixture(t);
  const provider = createProvider({ mode: 'fixture' });
  const address = 'Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định';
  const baseline = await geocode(address, provider);
  for (const [obs, expectedStatus] of [
    [observer, 'no_match'],
    [await createWofObserver(null), 'unavailable'],
    [await createWofObserver(db, false), 'disabled'],
  ]) {
    const { whosonfirst, ...result } = await geocode(address, provider, undefined, undefined, obs);
    assert.equal(whosonfirst.status, expectedStatus);
    assert.deepEqual(
      { ...result, addressParser: { ...result.addressParser, durationMs: 0 } },
      { ...baseline, addressParser: { ...baseline.addressParser, durationMs: 0 } },
    );
  }
});

test('WOF ignores street details with place-like names but keeps locality evidence', async (t) => {
  const { observer } = await fixture(t);
  const plan = queryPlan('Tân Phú, Hồ Chí Minh');
  const parsed = { detailIndexes: [0] };
  assert.equal((await observer.observe({ ...plan, parsed })).term, 'Hồ Chí Minh');
  assert.equal(
    (await observer.observe({ ...plan, parsed: { ...parsed, localities: [{ index: 0 }] } })).term,
    'Tân Phú',
  );
});
