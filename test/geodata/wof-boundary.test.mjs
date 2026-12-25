import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildWof } from '../../scripts/import-whosonfirst.mjs';
import { createWofObserver } from '../../src/modules/geodata/whosonfirst.mjs';
import { pointRelation, prepareBoundary } from '../../src/modules/geodata/wof-boundary.mjs';

// Synthetic coordinates only: no claim about real Vietnamese boundaries.
const ring = (x0, y0, x1, y1) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];
const box = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [ring(x0, y0, x1, y1)] });
const main = box(106, 10, 108, 12);
const hole = ring(106.5, 10.5, 107, 11);
const holed = { type: 'Polygon', coordinates: [main.coordinates[0], hole] };

test('classifies polygons with holes, using latitude/longitude in public API', () => {
  assert.deepEqual(prepareBoundary(holed).bbox, [106, 10, 108, 12]);
  assert.equal(pointRelation(holed, 10.25, 106.25), 'inside');
  assert.equal(pointRelation(holed, 10.75, 106.75), 'outside');
  assert.equal(pointRelation(holed, 10.75, 106.5), 'boundary');
  assert.equal(pointRelation(holed, 10, 106), 'boundary');
  assert.equal(pointRelation(holed, 11, 108), 'boundary');
  assert.equal(pointRelation(holed, 9, 107), 'outside');
  // Ring orientation does not determine whether the ring is exterior or hole.
  assert.equal(
    pointRelation(
      { type: 'Polygon', coordinates: [main.coordinates[0].slice().reverse(), hole] },
      10.75,
      106.75,
    ),
    'outside',
  );
});

test('classifies multipolygons and intersections without using enclosing rectangle as evidence', () => {
  const geometry = {
    type: 'MultiPolygon',
    coordinates: [holed.coordinates, box(110, 15, 111, 16).coordinates],
  };
  assert.equal(pointRelation(geometry, 15.5, 110.5), 'inside');
  assert.equal(pointRelation(geometry, 14, 109), 'outside');
  assert.equal(pointRelation(geometry, 10.75, 106.75), 'outside');
  assert.equal(pointRelation(geometry, 15, 110), 'boundary');
  const overlap = {
    type: 'MultiPolygon',
    coordinates: [main.coordinates, box(107, 11, 109, 13).coordinates],
  };
  assert.equal(pointRelation(overlap, 11.5, 108), 'inside'); // boundary of first, inside second
});

test('rejects structurally invalid, degenerate and unsupported boundaries; invalid point is not outside', () => {
  for (const geometry of [
    null,
    { type: 'Point', coordinates: [106, 10] },
    { type: 'Polygon', coordinates: [] },
    {
      type: 'Polygon',
      coordinates: [
        [
          [1, 1],
          [1, 2],
          [2, 2],
          [2, 1],
        ],
      ],
    }, // not closed
    {
      type: 'Polygon',
      coordinates: [
        [
          [1, 1],
          [1, 2],
          [1, 3],
          [1, 1],
        ],
      ],
    }, // degenerate
    { type: 'Polygon', coordinates: [ring(0, 0, 181, 2)] },
    { type: 'Polygon', coordinates: [ring(0, 0, 12, 92)] },
    { type: 'Polygon', coordinates: [ring(-179, 0, 179, 2)] },
    { type: 'Polygon', coordinates: [ring(0, 0, Infinity, 2)] },
    { type: 'Polygon', coordinates: [ring('0', 0, 12, 2)] },
    { type: 'MultiPolygon', coordinates: [main.coordinates, []] },
  ]) {
    assert.equal(prepareBoundary(geometry), null);
    assert.equal(pointRelation(geometry, 10, 106), 'unavailable');
  }
  assert.equal(pointRelation(main, '10', 106), 'unavailable');
  assert.equal(pointRelation(main, 106, 10), 'unavailable');
});

const feature = (id, name, placetype, geometry, extra = {}) => ({
  type: 'Feature',
  geometry,
  properties: {
    'wof:id': id,
    'wof:name': name,
    'wof:placetype': placetype,
    'wof:country': 'VN',
    'mz:is_current': 1,
    'src:geom': 'synthetic',
    ...extra,
  },
});
async function fixture(t, includeBoundaries) {
  const dir = await mkdtemp(join(tmpdir(), 'drs-wof-boundary-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'index.sqlite');
  await mkdir(join(dir, 'data'));
  const f = [
    feature(1, 'Hồ Chí Minh', 'region', main),
    feature(2, 'Tỉnh khác', 'region', main),
    feature(3, 'Phú Nhuận', 'county', holed, { 'wof:parent_id': 1 }),
    feature(4, 'Phú Nhuận', 'county', main, { 'wof:parent_id': 1, 'mz:is_current': 0 }),
    feature(5, 'Phú Nhuận', 'county', main, { 'wof:parent_id': 2 }),
    feature(
      6,
      'Phường X',
      'locality',
      { type: 'Point', coordinates: [106, 10] },
      { 'wof:parent_id': 1 },
    ),
    feature(7, 'Phường Y', 'locality', main, { 'wof:parent_id': 1, 'mz:is_current': -1 }),
    feature(
      8,
      'Phường Y',
      'locality',
      { type: 'Point', coordinates: [106, 10] },
      { 'wof:parent_id': 1 },
    ),
    feature(
      9,
      'Phường Z',
      'locality',
      { type: 'Polygon', coordinates: [] },
      { 'wof:parent_id': 1 },
    ),
    feature(10, 'Cửa hàng', 'venue', main, { 'wof:parent_id': 1 }),
  ];
  for (const x of f)
    await writeFile(join(dir, 'data', x.properties['wof:id'] + '.geojson'), JSON.stringify(x));
  const result = await buildWof(dir, path, 'test-revision', { includeBoundaries });
  const observer = createWofObserver(path);
  t.after(() => observer.close());
  return { path, observer, result };
}

test('optional boundary import keeps independent name index and excludes non-admin/invalid geometries', async (t) => {
  const { observer, result, path } = await fixture(t, true);
  assert.equal(result.records, 10);
  assert.equal(result.boundaryRecords, 6);
  assert.equal(result.boundarySkipped, 1);
  assert.deepEqual(observer.status().boundaries, { status: 'ready', records: 6 });
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.deepEqual(
      {
        ...db
          .prepare('SELECT min_lon,min_lat,max_lon,max_lat FROM boundary WHERE place_id = 3')
          .get(),
      },
      { min_lon: 106, min_lat: 10, max_lon: 108, max_lat: 12 },
    );
    assert.equal(
      db
        .prepare(
          "SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name='boundary_bbox'",
        )
        .get().n,
      1,
    );
    assert.equal(
      db.prepare('SELECT count(*) AS n FROM boundary WHERE place_id IN (6,8,9,10)').get().n,
      0,
    );
  } finally {
    db.close();
  }
});

test('observes source geometry only for matched parents, preserves lifecycle and detects conflicting containment', async (t) => {
  const { observer } = await fixture(t, true);
  const observation = observer.observe({ normalized: '53/5A Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh' });
  assert.equal(observation.total, 3);
  const overlapping = observer.checkPoint(observation, 10.25, 106.25);
  assert.equal(overlapping.status, 'ambiguous');
  assert.equal(overlapping.scope, 'contextual_wof_candidates');
  assert.equal(overlapping.routingEligible, false);
  assert.deepEqual(
    overlapping.candidates.map((c) => [c.id, c.lifecycle, c.relation]),
    [
      [3, 'current', 'inside'],
      [4, 'historical', 'inside'],
    ],
  );
  assert.equal(
    overlapping.candidates.some((c) => c.id === 5),
    false,
  );
  assert.equal(
    overlapping.candidates.some((c) => Object.hasOwn(c, 'geometry')),
    false,
  );
  const hole = observer.checkPoint(observation, 10.75, 106.75);
  assert.equal(hole.status, 'inside'); // historical only; no assertion of current validity
  assert.deepEqual(
    hole.candidates.map((c) => c.relation),
    ['outside', 'inside'],
  );
  const edge = observer.checkPoint(observation, 10, 107);
  assert.equal(edge.status, 'ambiguous');
  assert.deepEqual(
    edge.candidates.map((c) => c.relation),
    ['boundary', 'boundary'],
  );
  assert.equal(observer.checkPoint(observation, 8, 107).status, 'outside');
  // No positive context match => never evaluate other same-name geometries.
  assert.equal(
    observer.checkPoint(observer.observe({ normalized: 'Phú Nhuận' }), 11, 107).status,
    'no_context',
  );
});

test('reports missing, partial, stale, invalid or truncated evidence explicitly', async (t) => {
  const { observer } = await fixture(t, true);
  const observe = (normalized) => observer.observe({ normalized });
  assert.equal(
    observer.checkPoint(observe('Phường X, Hồ Chí Minh'), 11, 107).status,
    'no_geometry',
  );
  assert.equal(
    observer.checkPoint(observe('Phường Z, Hồ Chí Minh'), 11, 107).status,
    'no_geometry',
  );
  assert.equal(observer.checkPoint(observe('Không có'), 11, 107).status, 'no_context');
  const obs = observe('Phường Y, Hồ Chí Minh');
  const r = observer.checkPoint(obs, 11, 107);
  assert.equal(r.status, 'partial');
  assert.equal(r.candidates.find((c) => c.id === 7).lifecycle, 'unknown');
  assert.equal(r.candidates.find((c) => c.id === 7).relation, 'inside');
  assert.equal(
    observer.checkPoint({ ...obs, snapshot: { sha256: 'stale' } }, 11, 107).status,
    'no_context',
  );
  assert.equal(observer.checkPoint(obs, 999, 107).reason, 'invalid_coordinate');
  assert.equal(observer.checkPoint({ ...obs, total: 8 }, 11, 107).observationTruncated, true);
});

test('previous/default DB and disabled observer remain usable without geometry', async (t) => {
  const { observer, result, path } = await fixture(t, false);
  assert.equal(Object.hasOwn(result, 'boundaryRecords'), false);
  assert.deepEqual(observer.status().boundaries, { status: 'unavailable', records: 0 });
  const obs = observer.observe({ normalized: 'Phú Nhuận, Hồ Chí Minh' });
  assert.equal(obs.status, 'ambiguous');
  assert.equal(observer.checkPoint(obs, 11, 107).status, 'unavailable');
  const off = createWofObserver(path, false);
  assert.equal(off.status().boundaries.status, 'disabled');
  assert.equal(off.checkPoint(obs, 11, 107).status, 'disabled');
});
