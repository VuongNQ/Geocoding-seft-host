import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { initializeData, inspectIndex } from '../../scripts/init-data.mjs';

const exec = promisify(execFile);
const hash = 'a'.repeat(64);
const log = () => {};
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'drs-init-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function fixture(path, source, { boundaries = true, digest = hash, empty = false } = {}) {
  const db = new DatabaseSync(path);
  try {
    if (source === 'geonames') {
      db.exec(
        'CREATE TABLE snapshot(date TEXT, sha256 TEXT); CREATE TABLE place(id INTEGER PRIMARY KEY,name TEXT,code TEXT,parents TEXT);',
      );
      db.prepare('INSERT INTO snapshot VALUES (?,?)').run('2026-01-01', digest);
      if (!empty) db.exec("INSERT INTO place VALUES (1,'Mẫu','PPL','[]');");
    } else {
      db.exec(
        'CREATE TABLE snapshot(date TEXT,sha256 TEXT,revision TEXT,records INTEGER); CREATE TABLE place(id INTEGER PRIMARY KEY,name TEXT,placetype TEXT,lifecycle TEXT,hierarchies TEXT,lat REAL,lon REAL,coordinate_kind TEXT,geometry_source TEXT);',
      );
      db.prepare('INSERT INTO snapshot VALUES (?,?,?,?)').run(
        '2026-01-01',
        digest,
        null,
        empty ? 0 : 1,
      );
      if (!empty)
        db.exec(
          "INSERT INTO place VALUES (1,'Mẫu','locality','current','[]',10,106,'wof_label','test');",
        );
      if (boundaries)
        db.exec(
          "CREATE TABLE boundary(place_id INTEGER,min_lon REAL,min_lat REAL,max_lon REAL,max_lat REAL,geometry TEXT); INSERT INTO boundary VALUES (1,105,9,107,11,'{}');",
        );
    }
    db.exec('CREATE TABLE alias(folded TEXT,exact TEXT,place_id INTEGER);');
    if (!empty) db.exec("INSERT INTO alias VALUES ('mau','mẫu',1);");
  } finally {
    db.close();
  }
}

test('missing, malformed, empty and name-only DBs are distinguished', async (t) => {
  const dir = await temporary(t);
  const path = join(dir, 'db.sqlite');
  assert.equal(inspectIndex('geonames', path).ready, false);
  await writeFile(path, 'not SQLite');
  assert.equal(inspectIndex('geonames', path).ready, false);
  await rm(path);
  fixture(path, 'geonames', { empty: true });
  assert.equal(inspectIndex('geonames', path).reason, 'empty_index');
  await rm(path);
  fixture(path, 'wof', { boundaries: false });
  assert.equal(inspectIndex('wof', path, true).reason, 'boundary_index_unavailable');
  assert.equal(inspectIndex('wof', path, false).ready, true);
});

test('first boot publishes an index; repeated initialization reuses it without download', async (t) => {
  const dir = await temporary(t);
  const path = join(dir, 'data', 'geonames.sqlite');
  let calls = 0;
  const options = {
    source: 'geonames',
    output: path,
    log,
    importData: async (source, staged) => {
      calls++;
      fixture(staged, source);
    },
  };
  assert.equal((await initializeData(options)).status, 'imported');
  assert.equal((await initializeData(options)).status, 'reused');
  assert.equal(calls, 1);
  assert.deepEqual(await readdir(join(dir, 'data')), ['geonames.sqlite']);
});

test('WOF name-only DB is upgraded when boundaries requested, and never downgraded implicitly', async (t) => {
  const dir = await temporary(t),
    path = join(dir, 'whosonfirst.sqlite');
  fixture(path, 'wof', { boundaries: false });
  let calls = 0;
  const options = {
    source: 'wof',
    output: path,
    log,
    importData: async (source, staged, opts) => {
      calls++;
      fixture(staged, source, { boundaries: opts.includeBoundaries });
    },
  };
  assert.equal((await initializeData({ ...options, includeBoundaries: true })).status, 'imported');
  assert.equal(inspectIndex('wof', path, true).ready, true);
  assert.equal((await initializeData({ ...options, includeBoundaries: false })).status, 'reused');
  assert.equal(inspectIndex('wof', path, true).ready, true);
  assert.equal(calls, 1);
});

test('force refresh replaces the DB only after staged validation', async (t) => {
  const dir = await temporary(t),
    path = join(dir, 'geonames.sqlite');
  fixture(path, 'geonames');
  const digest = 'b'.repeat(64);
  const result = await initializeData({
    source: 'geonames',
    output: path,
    force: true,
    log,
    importData: async (source, staged) => {
      assert.equal(inspectIndex(source, path).snapshot.sha256, hash);
      fixture(staged, source, { digest });
    },
  });
  assert.equal(result.status, 'imported');
  assert.equal(inspectIndex('geonames', path).snapshot.sha256, digest);
});

test('failed download or missing requested boundary preserves existing DB and cleans staging', async (t) => {
  const dir = await temporary(t),
    path = join(dir, 'wof.sqlite');
  fixture(path, 'wof');
  const before = await readFile(path);
  const options = { source: 'wof', output: path, force: true, log };
  await assert.rejects(
    initializeData({
      ...options,
      importData: async (_, staged) => {
        await writeFile(staged, 'partial download');
        throw new Error('offline');
      },
    }),
    /offline/,
  );
  await assert.rejects(
    initializeData({
      ...options,
      importData: async (source, staged) => fixture(staged, source, { boundaries: false }),
    }),
    /boundary_index_unavailable/,
  );
  assert.deepEqual(await readFile(path), before);
  assert.deepEqual(await readdir(dir), ['wof.sqlite']);
});

test('off skips download; force is an explicit refresh even when observer disabled', async (t) => {
  const dir = await temporary(t),
    path = join(dir, 'data', 'geonames.sqlite');
  let calls = 0;
  const options = {
    source: 'geonames',
    output: path,
    mode: 'off',
    log,
    importData: async (source, staged) => {
      calls++;
      fixture(staged, source);
    },
  };
  assert.equal((await initializeData(options)).status, 'disabled');
  assert.equal(calls, 0);
  assert.deepEqual(await readdir(dir), []);
  assert.equal((await initializeData({ ...options, force: true })).status, 'imported');
  assert.equal(calls, 1);
});

test('two independent resources can initialize concurrently without losing files', async (t) => {
  const dir = await temporary(t);
  await Promise.all(
    ['geonames', 'wof'].map((source) =>
      initializeData({
        source,
        output: join(dir, source + '.sqlite'),
        log,
        importData: async (s, staged) => fixture(staged, s),
      }),
    ),
  );
  assert.equal(inspectIndex('geonames', join(dir, 'geonames.sqlite')).ready, true);
  assert.equal(inspectIndex('wof', join(dir, 'wof.sqlite')).ready, true);
});

test('CLI invokes actual WOF importer using local GeoJSON, then skips subsequent download', async (t) => {
  const dir = await temporary(t),
    source = join(dir, 'source'),
    output = join(dir, 'out.sqlite');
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
  const env = { ...process.env, WOF_MODE: 'observe', WOF_INCLUDE_BOUNDARIES: 'true' };
  const args = ['scripts/init-data.mjs', 'wof', '--output', output];
  const first = await exec(process.execPath, [...args, '--source', source], { env });
  assert.match(first.stdout, /published/);
  assert.equal(inspectIndex('wof', output, true).ready, true);
  await rm(source, { recursive: true });
  const second = await exec(process.execPath, args, { env });
  assert.match(second.stdout, /reusing/);
  await assert.rejects(exec(process.execPath, [...args, '--force', '--source', source], { env }), {
    code: 1,
  });
  assert.equal(inspectIndex('wof', output, true).ready, true);
});

test('CLI imports a local GeoNames ZIP and reuses the resulting SQLite', async (t) => {
  let AdmZip;
  try {
    ({ default: AdmZip } = await import('adm-zip'));
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    t.skip('npm ci is required for the actual GeoNames ZIP importer');
    return;
  }
  const dir = await temporary(t),
    archive = join(dir, 'VN.zip'),
    output = join(dir, 'geonames.sqlite');
  const zip = new AdmZip();
  const row = [
    '1',
    'Mẫu',
    'Mau',
    '',
    '10',
    '106',
    'P',
    'PPL',
    'VN',
    '',
    '01',
    '',
    '',
    '',
    '0',
    '',
    '',
    'Asia/Ho_Chi_Minh',
    '2026-01-01',
  ];
  zip.addFile('VN.txt', Buffer.from(row.join('\t') + '\n'));
  zip.writeZip(archive);
  const env = { ...process.env, GEONAMES_MODE: 'observe' };
  const args = ['scripts/init-data.mjs', 'geonames', '--output', output];
  const first = await exec(process.execPath, [...args, '--zip', archive], { env });
  assert.match(first.stdout, /published/);
  assert.equal(inspectIndex('geonames', output).ready, true);
  await rm(archive);
  const second = await exec(process.execPath, args, { env });
  assert.match(second.stdout, /reusing/);
});
