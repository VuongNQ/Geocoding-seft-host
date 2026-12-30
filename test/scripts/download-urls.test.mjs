import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { importVnPolygon } from '../../scripts/import-vn-polygon.mjs';
import { loadGeonames } from '../../scripts/import-geonames.mjs';
import { loadWof } from '../../scripts/import-whosonfirst.mjs';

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
