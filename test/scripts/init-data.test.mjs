import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { publish } from '../../scripts/geodata-db.mjs';
import { initializeData, inspectIndex } from '../../scripts/init-data.mjs';
import { startGeodata } from '../helpers/geodata.mjs';

const exec = promisify(execFile);
const hash = 'a'.repeat(64);
const log = () => {};
const { db, env } = await startGeodata({ after });
const schemas = async () =>
  (
    await db.query(
      "SELECT nspname FROM pg_namespace WHERE nspname ~ '^(geonames|wof)' ORDER BY nspname",
    )
  ).map((row) => row.nspname);
beforeEach(() => db.query('DROP SCHEMA IF EXISTS geonames, wof CASCADE'));

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'drs-init-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const fixture =
  (source, { boundaries = true, digest = hash, empty = false } = {}) =>
  async (sql, schema) => {
    const run = (text) => sql.query(text.replaceAll('$s', schema));
    if (source === 'geonames') {
      await run('CREATE TABLE $s.snapshot(date text, sha256 text)');
      await run('CREATE TABLE $s.place(id bigint, name text, code text, parents text)');
      await run(`INSERT INTO $s.snapshot VALUES ('2026-01-01', '${digest}')`);
      if (!empty) await run("INSERT INTO $s.place VALUES (1, 'Mẫu', 'PPL', '[]')");
    } else {
      await run('CREATE TABLE $s.snapshot(date text, sha256 text, revision text, records int)');
      await run(`CREATE TABLE $s.place(id bigint, name text, placetype text, lifecycle text,
        hierarchies text, lat float8, lon float8, coordinate_kind text, geometry_source text)`);
      await run(
        'CREATE TABLE $s.boundary(place_id bigint, min_lon float8, min_lat float8, max_lon float8, max_lat float8, geometry text)',
      );
      await run(
        `INSERT INTO $s.snapshot VALUES ('2026-01-01', '${digest}', null, ${empty ? 0 : 1})`,
      );
      if (!empty)
        await run(`INSERT INTO $s.place
          VALUES (1, 'Mẫu', 'locality', 'current', '[]', 10, 106, 'wof_label', 'test')`);
      if (boundaries) await run("INSERT INTO $s.boundary VALUES (1, 105, 9, 107, 11, '{}')");
    }
    await run('CREATE TABLE $s.alias(folded text, exact text, place_id bigint)');
    if (!empty) await run("INSERT INTO $s.alias VALUES ('mau', 'mẫu', 1)");
  };

test('empty and name-only indexes are distinguished', async () => {
  await publish(db, 'geonames', fixture('geonames', { empty: true }));
  assert.equal((await inspectIndex(db, 'geonames')).reason, 'empty_index');
  await publish(db, 'wof', fixture('wof', { boundaries: false }));
  assert.equal((await inspectIndex(db, 'wof', true)).reason, 'boundary_index_unavailable');
  assert.equal((await inspectIndex(db, 'wof', false)).ready, true);
});

test('first boot publishes an index; repeated initialization reuses it without download', async () => {
  let calls = 0;
  const options = {
    db,
    source: 'geonames',
    log,
    load: (_, publishIndex) => {
      calls++;
      return publishIndex(fixture('geonames'));
    },
  };
  assert.equal((await initializeData(options)).status, 'imported');
  assert.equal((await initializeData(options)).status, 'reused');
  assert.equal(calls, 1);
  assert.deepEqual(await schemas(), ['geonames']);
});

test('an index with another table layout is rebuilt', async () => {
  await db.query('CREATE SCHEMA geonames');
  await db.query('CREATE TABLE geonames.snapshot(other text)');
  const load = (_, publishIndex) => publishIndex(fixture('geonames'));
  const result = await initializeData({ db, source: 'geonames', log, load });
  assert.equal(result.status, 'imported');
  assert.equal((await inspectIndex(db, 'geonames')).ready, true);
});

test('WOF name-only index is upgraded when boundaries requested, and never downgraded implicitly', async () => {
  await publish(db, 'wof', fixture('wof', { boundaries: false }));
  let calls = 0;
  const options = {
    db,
    source: 'wof',
    log,
    load: ({ includeBoundaries }, publishIndex) => {
      calls++;
      return publishIndex(fixture('wof', { boundaries: includeBoundaries }));
    },
  };
  assert.equal((await initializeData({ ...options, includeBoundaries: true })).status, 'imported');
  assert.equal((await inspectIndex(db, 'wof', true)).ready, true);
  assert.equal((await initializeData({ ...options, includeBoundaries: false })).status, 'reused');
  assert.equal((await inspectIndex(db, 'wof', true)).ready, true);
  assert.equal(calls, 1);
});

test('force refresh replaces the index only after staged validation', async () => {
  await publish(db, 'geonames', fixture('geonames'));
  const digest = 'b'.repeat(64);
  const result = await initializeData({
    db,
    source: 'geonames',
    force: true,
    log,
    load: async (_, publishIndex) => {
      assert.equal((await inspectIndex(db, 'geonames')).snapshot.sha256, hash);
      return publishIndex(fixture('geonames', { digest }));
    },
  });
  assert.equal(result.status, 'imported');
  assert.equal(result.snapshot.sha256, digest);
  assert.equal((await inspectIndex(db, 'geonames')).snapshot.sha256, digest);
});

test('failed download or missing requested boundary preserves the existing index and cleans staging', async () => {
  await publish(db, 'wof', fixture('wof'));
  const options = { db, source: 'wof', force: true, log };
  const digest = 'b'.repeat(64);
  const failures = [
    [() => Promise.reject(new Error('offline')), /offline/],
    [
      (_, publishIndex) =>
        publishIndex(async (sql, schema) => {
          await fixture('wof', { digest })(sql, schema);
          throw new Error('interrupted');
        }),
      /interrupted/,
    ],
    [
      (_, publishIndex) => publishIndex(fixture('wof', { digest, boundaries: false })),
      /boundary_index_unavailable/,
    ],
  ];
  for (const [load, message] of failures) {
    await assert.rejects(initializeData({ ...options, load }), message);
    assert.equal((await inspectIndex(db, 'wof', true)).snapshot.sha256, hash);
    assert.deepEqual(await schemas(), ['wof']);
  }
});

test('off skips initialization without a database; force needs one', async () => {
  const run = (...args) =>
    exec(process.execPath, ['scripts/init-data.mjs', 'geonames', ...args], {
      env: { PATH: process.env.PATH, GEONAMES_MODE: 'off' },
    });
  assert.match((await run()).stdout, /disabled/);
  await assert.rejects(run('--force'), /Set PGHOST/);
});

test('CLI invokes actual WOF importer using local GeoJSON, then skips subsequent download', async (t) => {
  const source = await temporary(t);
  await mkdir(join(source, 'data'), { recursive: true });
  await writeFile(
    join(source, 'data', '1.geojson'),
    JSON.stringify({
      type: 'Feature',
      properties: {
        'wof:id': 1,
        'wof:name': 'Mẫu',
        'wof:placetype': 'locality',
        'wof:country': 'VN',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [105, 9],
            [107, 9],
            [107, 11],
            [105, 11],
            [105, 9],
          ],
        ],
      },
    }),
  );
  const options = {
    env: { ...process.env, ...env, WOF_MODE: 'observe', WOF_INCLUDE_BOUNDARIES: 'true' },
  };
  const args = ['scripts/init-data.mjs', 'wof'];
  const first = await exec(process.execPath, [...args, '--source', source], options);
  assert.match(first.stdout, /published/);
  assert.equal((await inspectIndex(db, 'wof', true)).ready, true);
  await rm(source, { recursive: true });
  const second = await exec(process.execPath, args, options);
  assert.match(second.stdout, /reusing/);
  await assert.rejects(exec(process.execPath, [...args, '--force', '--source', source], options), {
    code: 1,
  });
  assert.equal((await inspectIndex(db, 'wof', true)).ready, true);
});

test('CLI imports a local GeoNames ZIP and reuses the resulting index', async (t) => {
  const archive = join(await temporary(t), 'VN.zip');
  const zip = new AdmZip();
  const row = '1|Mẫu|Mau||10|106|P|PPL|VN||01||||0|||Asia/Ho_Chi_Minh|2026-01-01'.split('|');
  zip.addFile('VN.txt', Buffer.from(row.join('\t') + '\n'));
  zip.writeZip(archive);
  const options = { env: { ...process.env, ...env, GEONAMES_MODE: 'observe' } };
  const args = ['scripts/init-data.mjs', 'geonames'];
  const first = await exec(process.execPath, [...args, '--zip', archive], options);
  assert.match(first.stdout, /published/);
  assert.equal((await inspectIndex(db, 'geonames')).ready, true);
  await rm(archive);
  const second = await exec(process.execPath, args, options);
  assert.match(second.stdout, /reusing/);
});

test('init jobs exit with 1 when their source cannot be reached', async (t) => {
  const missing = join(await temporary(t), 'missing.zip');
  const jobs = [
    ['GEONAMES_URL', ['scripts/init-data.mjs', 'geonames'], { GEONAMES_MODE: 'observe' }],
    ['WOF_REPO_URL', ['scripts/init-data.mjs', 'wof'], { WOF_MODE: 'observe' }],
    ['VN_POLYGON_URL', ['scripts/import-vn-polygon.mjs', '--init'], { VN_POLYGON_MODE: 'apply' }],
  ];
  for (const [name, args, mode] of jobs) {
    const options = {
      env: { ...process.env, ...env, ...mode, VN_POLYGON_ZIP: '', [name]: missing },
    };
    await assert.rejects(exec(process.execPath, args, options), (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, new RegExp(name + ': cannot read .*ENOENT'));
      return true;
    });
  }
});
