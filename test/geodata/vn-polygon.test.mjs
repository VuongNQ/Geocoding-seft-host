import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createVnPolygon,
  createPointLookup,
  loadAreas,
  observeCandidates,
  GIS,
} from '../../src/modules/geodata/vn-polygon.ts';
import { readConfig } from '../../src/modules/shared/config.ts';
import { geocode } from '../../src/modules/geocoding/geocode.ts';
import { compactGeocodeResponse } from '../../src/modules/geocoding/geocode-compact.ts';
import { publish } from '../../scripts/geodata-db.mjs';
import { importVnPolygon, indexAreas } from '../../scripts/import-vn-polygon.mjs';
import { startGeodata, unreachable } from '../helpers/geodata.mjs';

const { db } = await startGeodata({ after });

const ring = (x, y, w) => [
  [x, y],
  [x + w, y],
  [x + w, y + w],
  [x, y + w],
  [x, y],
];
const shape = (x, y, w) => ({ type: 'Polygon', coordinates: [ring(x, y, w)] });
function entry(code, geometry, parent = '01') {
  return {
    entryName:
      'geojson/' +
      parent +
      '_example/' +
      (code.length === 5 ? 'wards/' : '') +
      code +
      '_example.geojson',
    getData: () =>
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', id: code, properties: { code, fullName: 'Test ' + code }, geometry },
        ],
      }),
  };
}
const publishAreas = (entries) =>
  publish(db, 'vn_polygon', (sql, schema) => indexAreas(sql, schema, entries));
async function fixture(extra = []) {
  const result = await publishAreas([
    entry('01', shape(104, 9, 5)),
    entry('00001', {
      type: 'MultiPolygon',
      coordinates: [[ring(105, 10, 1), ring(105.7, 10.7, 0.1)], [ring(106, 11, 1)]],
    }),
    entry('00002', shape(106, 10, 1)),
    ...extra,
  ]);
  assert.equal(result.wards + result.provinces, 3 + extra.length);
  return { lookup: createPointLookup(db, await loadAreas(db)) };
}
const point = { lat: 10.25, lon: 105.25 };
const current = {
  status: 'current',
  sourceDate: GIS.date,
  candidates: [{ code: '00001', provinceCode: '01' }],
};
const check = async (lookup, conversion = current, candidate = point) =>
  (await observeCandidates(lookup, [candidate], conversion)).pointChecks[0];

test('Vietnam GIS queries actual rings including holes and islands, keeps leading zeros', async () => {
  const { lookup } = await fixture();
  const hit = await check(lookup);
  assert.equal(hit.status, 'match');
  assert.equal(hit.wards[0].code, '00001');
  assert.equal(hit.provinces[0].code, '01');
  assert.equal((await lookup(10.75, 105.75)).status, 'no_coverage');
  assert.equal((await lookup(11.5, 106.3)).wards[0].code, '00001');
  assert.equal((await lookup(10.5, 105)).status, 'boundary');
  assert.equal((await lookup(10.5, 106)).status, 'ambiguous');
  assert.equal((await lookup(-1, -1)).status, 'no_coverage');
  assert.equal((await lookup(105, 10)).status, 'invalid_coordinate');
  assert.equal((await check(lookup, current, { lat: 10.4, lon: 106.3 })).status, 'mismatch');
});

test('overlap cannot be hidden by expected code, including other provinces', async () => {
  const { lookup } = await fixture([
    entry('00003', shape(105.1, 10.1, 0.4)),
    entry('00004', shape(105, 10, 0.5)),
    entry('02', shape(106.1, 10.1, 0.5), '02'),
    entry('00005', shape(108, 12, 0.5), '02'),
  ]);
  const hit = await check(lookup);
  assert.equal(hit.status, 'ambiguous');
  assert.deepEqual(
    hit.wards.map((w) => w.code),
    ['00001', '00003', '00004'],
  );
  assert.equal((await lookup(10.25, 106.25)).status, 'ambiguous');
  assert.equal((await lookup(12.25, 108.25)).status, 'inconsistent');
});

test('only a unique current code or whole old-to-new conversion provides context', async () => {
  const { lookup } = await fixture();
  const old = {
    status: 'exact',
    direction: 'old_to_new',
    targetDate: GIS.date,
    candidates: current.candidates,
  };
  assert.equal((await check(lookup, old)).status, 'match');
  assert.equal((await check(lookup, { ...old, direction: 'new_to_old' })).status, 'no_context');
  assert.equal(
    (await check(lookup, { ...old, reason: 'verified_point_boundary' })).status,
    'no_context',
  );
  assert.equal(
    (await check(lookup, { ...current, sourceDate: '2025-06-30' })).status,
    'no_context',
  );
  assert.equal((await check(lookup, null)).status, 'no_context');
  assert.equal((await check(lookup, { ...old, status: 'ambiguous' })).status, 'ambiguous');
  const selected = { ...point, osmId: 4 };
  const observed = await observeCandidates(
    lookup,
    [point, point, point, selected],
    current,
    selected,
  );
  assert.equal(observed.truncated, true);
  assert.deepEqual(
    observed.pointChecks.map((c) => c.candidateIndex),
    [0, 1, 3],
  );
});

test('reject unsupported GIS features and missing or corrupt indexes without inventing a mismatch', async (t) => {
  const { lookup } = await fixture();
  await db.query("UPDATE vn_polygon.area SET geometry='broken' WHERE code='00001'");
  assert.equal((await check(lookup)).status, 'unavailable');
  const areas = () => db.query('SELECT * FROM vn_polygon.area ORDER BY code');
  const before = await areas();
  for (const invalid of [entry('00003', shape(105, 10, 0)), entry('002', shape(105, 10, 1))])
    await assert.rejects(publishAreas([invalid]), /Invalid GIS/);
  // A ward whose province is not in the archive.
  await assert.rejects(publishAreas([entry('00003', shape(105, 10, 1))]), { code: '23503' });
  assert.equal(readConfig({}).vnPolygon, 'apply');
  assert.throws(() => readConfig({ VN_POLYGON_MODE: 'yes' }), /VN_POLYGON_MODE/);
  const dir = await mkdtemp(join(tmpdir(), 'vn-gis-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const zip = join(dir, 'bad.zip');
  await writeFile(zip, 'corrupt');
  await assert.rejects(importVnPolygon({ db, zip, force: true }), /checksum/);
  assert.deepEqual(await areas(), before);
  assert.equal((await createVnPolygon({ mode: 'off', db })).status().status, 'disabled');
  // Not imported, not the expected release, or no server.
  for (const missing of [null, db, unreachable(t)]) {
    const gis = await createVnPolygon({ mode: 'apply', db: missing });
    assert.equal(gis.status().status, 'unavailable');
    assert.equal((await gis.observe([point], current, null, 'nominatim')).status, 'unavailable');
    assert.equal(await gis.provinceAt(10.25, 105.25), null);
    assert.equal(gis.wardBox('00001'), null);
  }
});

// One verified house, so only the GIS evidence can change the outcome.
const houseAt = (lat, lon) => {
  const provider = {
    mode: 'nominatim',
    search: async () => [
      {
        lat,
        lon,
        name: '12',
        display_name: '12, Đường Mẫu, Phường Mẫu, Tỉnh Mẫu',
        osm_type: 'node',
        osm_id: 1,
        addresstype: 'house',
        category: 'place',
        address: {
          house_number: '12',
          road: 'Đường Mẫu',
          ward: 'Phường Mẫu',
          state: 'Tỉnh Mẫu',
          country_code: 'vn',
        },
      },
    ],
  };
  const adminResolver = { mode: 'observe', resolve: () => ({ conversion: current }) };
  return (vnPolygon, options) =>
    geocode('12 Đường Mẫu, Phường Mẫu, Tỉnh Mẫu', provider, null, undefined, null, {
      adminResolver,
      vnPolygon,
      ...options,
    });
};
const gis = (lookup, mode) => ({
  observe: async (...args) => ({ mode, ...(await observeCandidates(lookup, ...args)) }),
});

test('observe mode leaves selection, candidates, scores and queries unchanged', async () => {
  const { lookup } = await fixture();
  const run = houseAt(10.25, 106.25);
  const original = await run();
  const observed = await run(gis(lookup, 'observe'));
  assert.equal(observed.vnPolygon.pointChecks[0].status, 'mismatch');
  for (const field of [
    'status',
    'selection',
    'suggested',
    'attempts',
    'candidates',
    'routingEligible',
  ])
    assert.deepEqual(observed[field], original[field]);
  assert.equal(observed.routingEligible, false);
});

test('apply mode sends a suggestion in another ward to review and keeps the evidence', async () => {
  const { lookup } = await fixture();
  const run = houseAt(10.25, 106.25);
  const original = await run();
  assert.equal(original.status, 'candidate');
  const applied = await run(gis(lookup, 'apply'));
  assert.equal(applied.vnPolygon.pointChecks[0].status, 'mismatch');
  assert.equal(applied.status, 'needs_review');
  assert.equal(applied.reason, 'polygon_mismatch');
  assert.equal(applied.suggested, null);
  assert.deepEqual(applied.selection, { ...original.selection, reason: 'polygon_mismatch' });
  assert.deepEqual(applied.candidates, original.candidates);

  const compact = compactGeocodeResponse('12 Đường Mẫu', applied);
  assert.equal(compact.status, 'needs_review');
  assert.equal(compact.reason, 'polygon_mismatch');
  assert.equal(compact.lat, null);
  assert.equal(compact.reviewCandidate.lat, 10.25);

  const unscored = await run(gis(lookup, 'apply'), { confidenceScoring: 'off' });
  assert.equal(unscored.status, 'needs_review');
  assert.equal(unscored.reason, 'polygon_mismatch');
});

test('apply mode keeps the suggestion unless the mismatch is definite', async () => {
  const { lookup } = await fixture();
  for (const [lat, lon, expected] of [
    [10.25, 105.25, 'match'],
    [10.5, 105, 'boundary'],
    [10.5, 106, 'ambiguous'],
    [10.75, 105.75, 'no_coverage'],
  ]) {
    const result = await houseAt(lat, lon)(gis(lookup, 'apply'));
    assert.equal(result.vnPolygon.pointChecks[0].status, expected);
    assert.equal(result.status, 'candidate');
    assert.equal(result.suggested.lat, lat);
  }
});

test('apply mode does not suggest a point that could not be checked', async (t) => {
  await fixture();
  const lookup = createPointLookup(unreachable(t), await loadAreas(db));
  const run = houseAt(10.25, 105.25);
  const result = await run(gis(lookup, 'apply'));
  assert.equal(result.vnPolygon.pointChecks[0].status, 'unavailable');
  assert.equal(result.searchStatus, 'partial');
  assert.equal(result.searchStopReason, 'database_unavailable');
  assert.equal(result.status, 'needs_review');
  assert.equal(result.suggested, null);
  assert.equal(result.selection.reason, 'search_incomplete');
  assert.equal(result.candidates.length, 1);
  assert.equal((await run(gis(lookup, 'observe'))).status, 'candidate');
});

// Set VN_POLYGON_TEST_ZIP for a hermetic, full-release regression without
// downloading data in ordinary unit tests or modifying a deployment index.
if (process.env.VN_POLYGON_TEST_ZIP)
  test('pinned v5.2.0 archive: full import, sample wards and real overlap', async () => {
    const report = await importVnPolygon({ db, zip: process.env.VN_POLYGON_TEST_ZIP });
    assert.equal(report.status, 'published');
    assert.equal(report.wards, 3321);
    assert.equal(report.provinces, 34);
    assert.equal((await importVnPolygon({ db })).status, 'reused');
    const gis = await createVnPolygon({ mode: 'observe', db });
    assert.equal(gis.status().status, 'ready');
    const points = [
      { lat: 10.7799475, lon: 106.702495 },
      { lat: 13.7802365, lon: 109.238233 },
      { lat: 22.52, lon: 103.937 },
    ];
    const conversion = { ...current, candidates: [{ code: '26740', provinceCode: '79' }] };
    const { pointChecks, routingEligible } = await gis.observe(
      points,
      conversion,
      null,
      'nominatim',
    );
    assert.equal(routingEligible, false);
    assert.deepEqual(
      pointChecks.map((r) => r.status),
      ['match', 'mismatch', 'ambiguous'],
    );
    assert.deepEqual(
      pointChecks.map((r) => r.wards.map((w) => w.code)),
      [['26740'], ['21583'], ['02647', '02683', '02746']],
    );
    assert.equal((await gis.observe(points, conversion, null, 'fixture')).status, 'synthetic');
    assert.equal((await gis.observe([], conversion, null, 'nominatim')).status, 'no_candidate');
  });
