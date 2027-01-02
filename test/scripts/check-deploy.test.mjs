import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { checkDeploy } from '../../scripts/check-deploy.mjs';

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function run(selected, env) {
  const lines = [];
  const ok = await checkDeploy(selected, { env, log: (line) => lines.push(line) });
  return { ok, lines };
}

test('reports every problem at once, and only the selected checks', async () => {
  const { ok, lines } = await run(['database', 'nominatim'], {});
  assert.equal(ok, false);
  assert.match(lines[0], /^MISSING {2}database: set GEODATA_DB_HOST/);
  assert.match(lines[1], /^MISSING {2}NOMINATIM_URL: set NOMINATIM_URL/);
  assert.equal(lines.length, 2);
  await assert.rejects(run(['databse'], {}), /Unknown check/);
});

test('Nominatim must answer on /status', async (t) => {
  const url = await listen(t, (request, response) => {
    response.statusCode = request.url === '/status' ? 200 : 404;
    response.end();
  });
  assert.equal((await run(['nominatim'], { NOMINATIM_URL: url + '/' })).ok, true);
  const wrong = await run(['nominatim'], { NOMINATIM_URL: url + '/other' });
  assert.deepEqual(wrong.lines, ['MISSING  NOMINATIM_URL: HTTP 404']);
});

test('sources of a disabled mode are not checked', async (t) => {
  const url = await listen(t, (_, response) => response.end());
  process.env.GEONAMES_URL = url + '/VN.zip';
  process.env.VN_POLYGON_URL = './missing/gis.zip';
  t.after(() => {
    delete process.env.GEONAMES_URL;
    delete process.env.VN_POLYGON_URL;
  });
  const off = await run(['sources'], { WOF_MODE: 'off', VN_POLYGON_MODE: 'off' });
  assert.deepEqual(off, { ok: true, lines: ['OK       GEONAMES_URL'] });
  const on = await run(['sources'], { WOF_MODE: 'off' });
  assert.equal(on.ok, false);
  assert.match(on.lines[1], /^MISSING {2}VN_POLYGON_URL: ENOENT/);
});
