import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createCache, createOsmVersion } from '../../src/modules/cache/index.ts';
import { fakeRedis } from '../helpers/fake-redis.mjs';
import { startGeodata, unreachable } from '../helpers/geodata.mjs';

const { db } = await startGeodata({ after });
beforeEach(() => db.query('DROP SCHEMA IF EXISTS settings CASCADE'));

const nominatim = (dataUpdated) => ({
  mode: 'nominatim',
  dataUpdated,
  async status() {
    if (this.dataUpdated === undefined) throw new Error('down');
    return { dataUpdated: this.dataUpdated };
  },
});
async function open(t, options) {
  const version = await createOsmVersion({
    db,
    initialLabel: 'v1',
    intervalMs: 10,
    retryMs: 10,
    ...options,
  });
  t.after(() => version.stop());
  return version;
}
async function until(read, expected) {
  for (let i = 0; i < 300; i++) {
    try {
      return assert.deepEqual(await read(), expected);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  assert.deepEqual(await read(), expected);
}
const setLabel = (value) =>
  db.query("UPDATE settings.app SET value = $1 WHERE key = 'osm_version'", [value]);

test('a label changed in the database and a new Nominatim date are both noticed', async (t) => {
  const provider = nominatim('2026-01-01');
  const version = await open(t, { provider });
  await until(version.current, { label: 'v1', dataUpdated: '2026-01-01' });
  await setLabel('v2');
  await until(version.current, { label: 'v2', dataUpdated: '2026-01-01' });
  provider.dataUpdated = '2026-02-02';
  await until(version.current, { label: 'v2', dataUpdated: '2026-02-02' });
});

test('the label in the database wins over the initial one after a restart', async (t) => {
  const provider = nominatim('2026-01-01');
  (await open(t, { provider })).stop();
  await setLabel('v2');
  const version = await open(t, { provider, initialLabel: 'v1' });
  await until(version.current, { label: 'v2', dataUpdated: '2026-01-01' });
});

test('the last known date is used while Nominatim is down or switched off', async (t) => {
  const provider = nominatim(undefined);
  const first = await open(t, { provider });
  assert.equal(first.current(), null, 'unknown data is never cached');
  provider.dataUpdated = '2026-01-01';
  const known = { label: 'v1', dataUpdated: '2026-01-01' };
  await until(first.current, known);
  await until(
    async () =>
      (await db.query("SELECT value FROM settings.app WHERE key = 'osm_data_updated'"))[0]?.value,
    '2026-01-01',
  );
  first.stop();
  assert.deepEqual((await open(t, { provider: nominatim(undefined) })).current(), known);
  const off = { mode: 'off', status: async () => ({ status: 'disabled' }) };
  assert.deepEqual((await open(t, { provider: off })).current(), known);
});

test('without its database the version stays unknown; without any, the initial label is used', async (t) => {
  t.mock.method(console, 'error', () => {});
  const provider = nominatim('2026-01-01');
  const lost = await open(t, { provider, db: unreachable(t) });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(lost.current(), null);
  const none = await open(t, { provider, db: null });
  await until(none.current, { label: 'v1', dataUpdated: '2026-01-01' });
});

test('a new version hides old entries, and a running lookup stores under the one it began with', async (t) => {
  const { url } = await fakeRedis(t);
  let namespace = null;
  const cache = createCache({ url, mode: 'read_write', namespace: () => namespace });
  t.after(() => cache.close());
  assert.equal(cache.status().status, 'version_missing');
  namespace = 'v1';
  await until(() => cache.status().status, 'ready');
  const lookup = cache.pinned();
  namespace = 'v2';
  await lookup.put('response', 'a', 'old');
  assert.equal(await cache.get('response', 'a'), undefined);
  namespace = 'v1';
  assert.equal(await cache.get('response', 'a'), 'old');
});
