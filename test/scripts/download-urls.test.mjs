import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { importVnPolygon } from '../../scripts/import-vn-polygon.mjs';
import { loadGeonames } from '../../scripts/import-geonames.mjs';
import { loadWof } from '../../scripts/import-whosonfirst.mjs';
import { DownloadError, readSource } from '../../scripts/geodata-db.mjs';

const requests = [];
const server = createServer((request, response) => {
  requests.push(request.url);
  response.statusCode = 404;
  response.end();
});
// No index to reuse, so every import downloads.
const db = {
  query: async () => {
    throw Object.assign(new Error('no schema'), { code: '3F000' });
  },
};
const names = ['GEONAMES_URL', 'WOF_REPO_URL', 'VN_POLYGON_URL'];
const previous = names.map((name) => [name, process.env[name]]);
let base;

before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  for (const [name, value] of previous) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  server.close();
});

const publish = () => assert.fail('nothing was downloaded');
for (const [name, path, load, expected] of [
  ['GEONAMES_URL', '/mirror/VN.zip', () => loadGeonames({}, publish), ['/mirror/VN.zip']],
  ['VN_POLYGON_URL', '/mirror/gis.zip', () => importVnPolygon({ db }), ['/mirror/gis.zip']],
  ['WOF_REPO_URL', '/mirror/wof.zip', () => loadWof({}, publish), ['/mirror/wof.zip']],
  [
    'WOF_REPO_URL',
    '/wof.git',
    () => loadWof({}, publish),
    ['/wof.git/info/refs?service=git-upload-pack'],
  ],
])
  test(`${name}=${path} is the download address`, async () => {
    requests.length = 0;
    process.env[name] = base + path;
    await assert.rejects(load);
    assert.deepEqual([...new Set(requests)].sort(), expected);
  });

test('a missing download address names the variable to set', async () => {
  for (const name of names) delete process.env[name];
  await assert.rejects(() => loadGeonames({}, publish), /Set GEONAMES_URL/);
  await assert.rejects(() => loadWof({}, publish), /Set WOF_REPO_URL/);
  await assert.rejects(() => importVnPolygon({ db }), /Set VN_POLYGON_URL/);
});

const root = fileURLToPath(new URL('../../', import.meta.url));
const loaders = {
  GEONAMES_URL: () => loadGeonames({}, publish),
  VN_POLYGON_URL: () => importVnPolygon({ db }),
  WOF_REPO_URL: () => loadWof({}, publish),
};
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'drs-source-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('a file is read from an absolute path or one relative to the project, not to cwd', async (t) => {
  const dir = await temporary(t);
  const file = join(dir, 'VN.zip');
  await writeFile(file, 'content');
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  process.chdir(dir);
  for (const name of names)
    for (const value of [file, relative(root, file), './' + relative(root, file)]) {
      process.env[name] = value;
      assert.equal(String(await readSource(name, 1000)), 'content', value);
    }
});

test('WOF_REPO_URL also takes a directory', async (t) => {
  const dir = await temporary(t);
  await mkdir(join(dir, 'data'));
  for (const value of [dir, relative(root, dir)]) {
    process.env.WOF_REPO_URL = value;
    assert.equal(await loadWof({}, async () => 'read'), 'read');
  }
});

for (const [value, reason] of [
  ['./missing/x.zip', /cannot read .*missing\/x\.zip: ENOENT/],
  ['/missing/x.zip', /cannot read \/missing\/x\.zip: ENOENT/],
  ['mirror.example/x.zip', /cannot read .*: ENOENT/],
  ['ftp://user:secret@host/x.zip', /must be an http\(s\) URL or a file path/],
  ['http://user:secret@127.0.0.1/x.zip', /download failed/],
  // Nothing listens on port 2.
  ['http://127.0.0.1:2/x.zip', /download failed: ECONNREFUSED/],
])
  test(`${value} fails, naming the variable and the reason`, async () => {
    for (const [name, load] of Object.entries(loaders)) {
      process.env[name] = value;
      await assert.rejects(load, (error) => {
        assert.ok(error instanceof DownloadError);
        assert.ok(error.message.startsWith(name), error.message);
        assert.match(error.message, reason);
        assert.doesNotMatch(error.message, /secret/);
        return true;
      });
    }
  });

test('an HTTP error, a timeout and a failed clone are download errors', async (t) => {
  process.env.GEONAMES_URL = base + '/VN.zip';
  await assert.rejects(loaders.GEONAMES_URL, /^Error: GEONAMES_URL: download failed: HTTP 404$/);
  const silent = createServer(() => {});
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    silent.closeAllConnections();
    silent.close();
  });
  process.env.GEONAMES_URL = `http://127.0.0.1:${silent.address().port}/VN.zip`;
  await assert.rejects(() => readSource('GEONAMES_URL', 50), /GEONAMES_URL: .* timed out/);
  process.env.WOF_REPO_URL = base + '/wof.git';
  await assert.rejects(loaders.WOF_REPO_URL, /WOF_REPO_URL: git clone failed: ./);
  process.env.WOF_REPO_URL = './missing/wof';
  await assert.rejects(loaders.WOF_REPO_URL, /WOF_REPO_URL: .* neither a \.zip file nor a dir/);
});

// Runs fetch_pbf of the container entrypoint, without the container.
const fetchPbf = (env) =>
  new Promise((resolve) => {
    const script = `set -euo pipefail
      log() { echo "$*"; }
      as_nominatim() { "$@"; }
      eval "$(sed -n '/^fetch_pbf()/,/^}/p' scripts/nominatim-start.sh)"
      fetch_pbf
      echo "file=$osm_file"`;
    execFile(
      'bash',
      ['-c', script],
      { cwd: root, env: { ...process.env, ...env } },
      (error, out, err) => resolve({ code: error?.code ?? 0, out, err }),
    );
  });

test('PBF_URL takes a URL or a file and fails when it cannot be reached', async (t) => {
  const dir = await temporary(t);
  const file = join(dir, 'vn.pbf');
  await writeFile(file, 'pbf');
  const env = { PROJECT_DIR: dir, APP_DIR: dir };
  for (const PBF_URL of [file, 'vn.pbf', './vn.pbf']) {
    const { code, out } = await fetchPbf({ ...env, PBF_URL });
    assert.equal(code, 0);
    assert.ok(out.endsWith(`file=${file}\n`), out);
  }
  const server = createServer((_, response) => response.end('remote'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const remote = await fetchPbf({ ...env, PBF_URL: `http://127.0.0.1:${server.address().port}/a` });
  assert.equal(remote.code, 0, remote.err);
  assert.ok(remote.out.endsWith(`file=${join(dir, 'data.osm.pbf')}\n`), remote.out);
  for (const [PBF_URL, reason] of [
    ['./missing.pbf', /PBF_URL: cannot read .*missing\.pbf/],
    ['ftp://host/vn.pbf', /PBF_URL must be/],
    [base + '/vn.pbf', /PBF_URL: download failed/],
    ['http://127.0.0.1:2/vn.pbf', /PBF_URL: download failed/],
  ]) {
    const { code, err } = await fetchPbf({ ...env, PBF_URL });
    assert.equal(code, 1, PBF_URL);
    assert.match(err, reason);
  }
});
