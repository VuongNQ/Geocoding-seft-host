import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCache,
  cachedProvider,
  createDeduplicator,
} from '../../src/modules/cache/geocode-cache.mjs';
import { inputKey } from '../../src/modules/address/address-key.mjs';
import { readConfig } from '../../src/modules/shared/config.mjs';
import { fakeRedis } from '../helpers/fake-redis.mjs';

test('exact key keeps distinct houses, slash, suffix and administrative chain', () => {
  assert.equal(inputKey(' 53/5A,  Phường 5 '), inputKey('53/5A, Phường 5'));
  for (const address of ['53/5, Phường 5', '53/5B, Phường 5', '535A, Phường 5', '53/5A, Phường 6'])
    assert.notEqual(inputKey(address), inputKey('53/5A, Phường 5'));
});
async function waitFor(cache, status) {
  for (let i = 0; i < 300 && cache.status().status !== status; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(cache.status().status, status);
}
async function openCache(t, options) {
  const cache = createCache({ namespace: 'osm-v1', mode: 'read_write', ...options });
  t.after(() => cache.close());
  await waitFor(cache, 'ready');
  return cache;
}
test('cache is shared between clients, namespaces isolate and read-only does not write', async (t) => {
  const { url, store } = await fakeRedis(t);
  const first = await openCache(t, { url });
  let calls = 0;
  const provider = cachedProvider(
    {
      async search() {
        calls++;
        return [{ id: 1 }];
      },
    },
    first,
  );
  assert.deepEqual(await provider.search('same query'), [{ id: 1 }]);
  assert.deepEqual(await provider.search('same query'), [{ id: 1 }]);
  assert.equal(calls, 1);
  await first.put('response', 'a', { data: 'Phường 5' });
  const readOnly = await openCache(t, { url, mode: 'read_only' });
  assert.deepEqual(await readOnly.get('response', 'a'), { data: 'Phường 5' });
  await readOnly.put('response', 'b', { data: 2 });
  assert.equal(await readOnly.get('response', 'b'), undefined);
  assert.equal(store.size, 2);
  const other = await openCache(t, { url, namespace: 'osm-v2' });
  assert.equal(await other.get('response', 'a'), undefined);
});
test('entries expire by result kind and keys do not reveal the address', async (t) => {
  const { url, store } = await fakeRedis(t);
  const cache = await openCache(t, { url, ttl: 100, negativeTtl: 7 });
  await cache.put('response', '53/5A Phuong 5', { data: 1 });
  await cache.put('response', 'none', { data: 2 }, true);
  assert.deepEqual(
    [...store.values()].map((e) => [e.ex, e.seconds]),
    [
      ['EX', '100'],
      ['EX', '7'],
    ],
  );
  for (const key of store.keys()) assert.match(key, /^geocode:[0-9a-f]{64}$/);
  await cache.put('response', 'large', 'x'.repeat(512 * 1024));
  assert.equal(store.size, 2);
});
test('disabled cache or missing version never connects', async () => {
  for (const [options, status] of [
    [{ mode: 'off', namespace: 'v1' }, 'disabled'],
    [{ mode: 'read_write', namespace: null }, 'version_missing'],
  ]) {
    const cache = createCache({ url: 'redis://127.0.0.1:1', ...options });
    await cache.put('response', 'a', 1);
    assert.equal(await cache.get('response', 'a'), undefined);
    assert.equal(cache.status().status, status);
    assert.equal(cache.status().errors, 0);
    cache.close();
  }
});
test('geocoding continues while Redis is down and the cache returns by itself', async (t) => {
  t.mock.method(console, 'error', () => {});
  const redis = await fakeRedis(t);
  const cache = await openCache(t, { url: redis.url });
  await redis.stop();
  await waitFor(cache, 'unavailable');
  const provider = cachedProvider(
    {
      async search() {
        return [{ id: 1 }];
      },
    },
    cache,
  );
  assert.deepEqual(await provider.search('query'), [{ id: 1 }]);
  assert.equal(cache.status().errors, 2);
  assert.equal(console.error.mock.callCount(), 1);
  await fakeRedis(t, redis.port);
  await waitFor(cache, 'ready');
  await cache.put('response', 'a', 1);
  assert.equal(await cache.get('response', 'a'), 1);
});
test('a hanging Redis delays one lookup, then is skipped for a while', async (t) => {
  const { url, state } = await fakeRedis(t);
  const cache = await openCache(t, { url, timeoutMs: 50, pauseMs: 60000 });
  state.hang = true;
  assert.equal(await cache.get('response', 'a'), undefined);
  assert.equal(cache.status().status, 'unavailable');
  const start = performance.now();
  for (let i = 0; i < 20; i++) await cache.get('response', 'a');
  assert.ok(performance.now() - start < 50);
});
test('REDIS_URL is validated without revealing it', () => {
  assert.equal(readConfig({}).redisUrl, 'redis://127.0.0.1:6379');
  assert.equal(
    readConfig({ REDIS_URL: 'rediss://u:p@host:6380/1' }).redisUrl,
    'rediss://u:p@host:6380/1',
  );
  for (const REDIS_URL of ['host:6379', 'http://u:secret@host'])
    assert.throws(() => readConfig({ REDIS_URL }), { message: 'Invalid REDIS_URL' });
});
test('concurrent exact requests share work and failures release the slot', async () => {
  const dedup = createDeduplicator(true, 1);
  let calls = 0,
    release;
  const work = () => {
    calls++;
    return new Promise((r) => {
      release = r;
    });
  };
  const a = dedup.run('a', work),
    b = dedup.run('a', work);
  assert.equal(await dedup.run('b', work), null);
  release('ok');
  assert.deepEqual(await Promise.all([a, b]), ['ok', 'ok']);
  assert.equal(calls, 1);
  await assert.rejects(
    dedup.run('a', () => {
      throw new Error('test');
    }),
  );
  assert.equal(await dedup.run('a', () => 42), 42);
  assert.equal(dedup.status().active, 0);
});
test('invalid modes fail fast, new modes default to compatible', () => {
  assert.equal(readConfig({}).admin, 'legacy');
  assert.equal(readConfig({}).cache, 'off');
  assert.throws(() => readConfig({ ADMIN_RESOLVER_MODE: 'invalid' }));
});

test('query cache separates namedetails and viewbox while reusing identical searches', async (t) => {
  const cache = await openCache(t, { url: (await fakeRedis(t)).url });
  let calls = 0;
  const provider = cachedProvider(
    {
      async search() {
        return [{ id: ++calls }];
      },
    },
    cache,
  );
  for (const options of [
    {},
    { includeNames: true },
    { includeNames: true, viewbox: [106, 10, 106.1, 10.1] },
  ]) {
    const first = await provider.search('query', options);
    assert.deepEqual(await provider.search('query', options), first);
  }
  assert.equal(calls, 3);
});

const deferred = () => {
  let release;
  const promise = new Promise((r) => {
    release = r;
  });
  return { promise, release };
};
test('requests past the limit wait in order, a full queue is busy', async () => {
  const slots = createDeduplicator(false, 1, { maxQueued: 2, queueTimeoutMs: 5000 });
  const first = deferred(),
    order = [];
  const a = slots.run('a', () => first.promise);
  const b = slots.run('b', () => {
    order.push('b');
    return 'b';
  });
  const c = slots.run('c', () => {
    order.push('c');
    throw new Error('failed');
  });
  assert.equal(slots.status().queued, 2);
  assert.equal(await slots.run('d', () => 'd'), null);
  first.release('a');
  assert.equal(await a, 'a');
  assert.equal(await b, 'b');
  await assert.rejects(c, /failed/);
  assert.deepEqual(order, ['b', 'c']);
  assert.equal(slots.status().active, 0);
  assert.equal(slots.status().queued, 0);
});
test('an expired wait is busy, never runs and frees its place', async () => {
  const slots = createDeduplicator(true, 1, { maxQueued: 1, queueTimeoutMs: 10 });
  const first = deferred();
  let ran = false;
  const a = slots.run('a', () => first.promise);
  const b = slots.run('b', () => {
      ran = true;
    }),
    joined = slots.run('b', () => {
      ran = true;
    });
  assert.deepEqual(await Promise.all([b, joined]), [null, null]);
  assert.equal(slots.status().queued, 0);
  first.release('a');
  assert.equal(await a, 'a');
  assert.equal(ran, false);
  assert.equal(slots.status().active, 0);
  assert.equal(await slots.run('b', () => 'b'), 'b');
});
test('shared work is aborted only after its last caller leaves', async () => {
  const slots = createDeduplicator(true, 1);
  const first = new AbortController();
  const second = new AbortController();
  let work;
  const execute = (signal) => {
    work = signal;
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });
  };
  const a = slots.run('a', execute, first.signal);
  const b = slots.run('a', execute, second.signal);
  await Promise.resolve();
  first.abort();
  await assert.rejects(a, { name: 'AbortError' });
  assert.equal(work.aborted, false);
  second.abort();
  // A new caller must not join the work that was just aborted.
  const c = slots.run('a', () => 'fresh');
  await assert.rejects(b, { name: 'AbortError' });
  assert.equal(work.aborted, true);
  assert.equal(await c, null, 'the slot is only free once the work has stopped');
  assert.equal(slots.status().active, 0);
  assert.equal(await slots.run('a', () => 'fresh'), 'fresh');
});
test('a caller that leaves the queue frees its place and never runs', async () => {
  const slots = createDeduplicator(true, 1, { maxQueued: 1, queueTimeoutMs: 5000 });
  const first = deferred();
  const client = new AbortController();
  let ran = false;
  const a = slots.run('a', () => first.promise);
  const b = slots.run(
    'b',
    () => {
      ran = true;
    },
    client.signal,
  );
  client.abort();
  await assert.rejects(b, { name: 'AbortError' });
  assert.equal(slots.status().queued, 0);
  const c = slots.run('c', () => 'c');
  first.release('a');
  assert.deepEqual(await Promise.all([a, c]), ['a', 'c']);
  assert.equal(ran, false);
  assert.equal(slots.status().active, 0);
});
test('limits are validated, zero disables only the queue', () => {
  assert.equal(readConfig({}).maxConcurrent, 4);
  assert.equal(readConfig({ GEOCODE_MAX_QUEUE: '0' }).maxQueued, 0);
  for (const env of [
    { GEOCODE_MAX_CONCURRENT: '0' },
    { GEOCODE_MAX_QUEUE: '-1' },
    { GEOCODE_MAX_QUEUE: '' },
    { GEOCODE_QUEUE_TIMEOUT_MS: 'x' },
  ])
    assert.throws(() => readConfig(env));
});
