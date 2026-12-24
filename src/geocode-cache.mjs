import { createHash } from 'node:crypto';
import { createClient, TimeoutError, TimeoutReadError } from '@redis/client';
import { inputKey } from './address-key.mjs';

export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const KEY_PREFIX = 'geocode:';

// The cache is optional at run time: a Redis problem is a miss, never a failed request.
// After a timeout, skip Redis for pauseMs instead of delaying every lookup.
export function createCache({
  mode = 'off',
  url,
  ttl = 86400,
  negativeTtl = 900,
  namespace,
  timeoutMs = 500,
  pauseMs = 5000,
}) {
  const stats = { hits: 0, misses: 0, writes: 0, errors: 0 };
  let client;
  let reported = false;
  let pausedUntil = 0;
  if (mode !== 'off' && namespace) {
    client = createClient({
      url,
      disableOfflineQueue: true,
      commandOptions: { timeout: timeoutMs, rejectInFlight: true },
      socket: {
        connectTimeout: 2000,
        reconnectStrategy: (retries) => Math.min(100 * 2 ** Math.min(retries, 6), 5000),
      },
    });
    // One line per outage, not one per reconnect attempt.
    client.on('error', (error) => {
      if (!reported) console.error('Geocode cache unavailable: ' + (error.code ?? error.message));
      reported = true;
    });
    client.on('ready', () => {
      reported = false;
    });
    // Connects in the background, so that the API starts without Redis.
    client.connect().catch(() => {});
  }
  const key = (kind, value) => KEY_PREFIX + digest([namespace, kind, value]);
  const available = () => client.isReady && Date.now() >= pausedUntil;
  function failed(error) {
    stats.errors++;
    if (error instanceof TimeoutError || error instanceof TimeoutReadError)
      pausedUntil = Date.now() + pauseMs;
  }
  async function get(kind, value) {
    if (!client) return undefined;
    if (!available()) {
      stats.errors++;
      return undefined;
    }
    try {
      const payload = await client.get(key(kind, value));
      if (payload === null) {
        stats.misses++;
        return undefined;
      }
      const result = JSON.parse(payload);
      stats.hits++;
      return result;
    } catch (error) {
      failed(error);
    }
    return undefined;
  }
  // Never rejects, so callers do not need to wait for the write.
  async function put(kind, value, result, negative = false) {
    if (!client || mode !== 'read_write') return;
    if (!available()) {
      stats.errors++;
      return;
    }
    try {
      const payload = JSON.stringify(result);
      if (Buffer.byteLength(payload) > 512 * 1024) return;
      await client.set(key(kind, value), payload, {
        expiration: { type: 'EX', value: negative ? negativeTtl : ttl },
      });
      stats.writes++;
    } catch (error) {
      failed(error);
    }
  }
  return {
    get,
    put,
    status: () => ({
      mode,
      status:
        mode === 'off'
          ? 'disabled'
          : !client
            ? 'version_missing'
            : available()
              ? 'ready'
              : 'unavailable',
      ...stats,
    }),
    close: () => {
      if (client?.isOpen) client.destroy();
    },
  };
}

export function cachedProvider(provider, cache) {
  return {
    ...provider,
    async search(query, options = {}) {
      const key = options.structured
        ? [
            'structured',
            Object.entries(options.structured).sort(),
            options.viewbox ?? null,
            options.includeNames === true,
          ]
        : ['free', inputKey(query), options.viewbox ?? null, options.includeNames === true];
      const cached = await cache.get('search', key);
      if (cached !== undefined) return cached;
      const result = await provider.search(query, options);
      void cache.put('search', key, result, result.length === 0);
      return result;
    },
  };
}

// Share only identical execution contexts, release slots on failure and success.
// Past maxActive, requests wait in arrival order; a full queue or an expired
// wait returns null, which the API reports as busy.
export function createDeduplicator(
  enabled,
  maxActive = 4,
  { maxQueued = 0, queueTimeoutMs = 5000 } = {},
) {
  const pending = new Map();
  const queue = [];
  let count = 0;
  let joined = 0;
  function acquire() {
    if (count < maxActive) {
      count++;
      return true;
    }
    if (queue.length >= maxQueued) return false;
    return new Promise((resolve) => {
      const waiter = { resolve };
      waiter.timer = setTimeout(() => {
        queue.splice(queue.indexOf(waiter), 1);
        resolve(false);
      }, queueTimeoutMs);
      queue.push(waiter);
    });
  }
  function release() {
    const next = queue.shift();
    if (!next) {
      count--;
      return;
    }
    // Hand the slot over directly, so that a new request cannot overtake it.
    clearTimeout(next.timer);
    next.resolve(true);
  }
  async function runInSlot(execute) {
    if (!(await acquire())) return null;
    try {
      return await execute();
    } finally {
      release();
    }
  }
  return {
    async run(key, execute) {
      if (!enabled) return runInSlot(execute);
      if (pending.has(key)) {
        joined++;
        return pending.get(key);
      }
      const promise = runInSlot(execute);
      pending.set(key, promise);
      try {
        return await promise;
      } finally {
        pending.delete(key);
      }
    },
    status: () => ({ enabled, active: count, queued: queue.length, maxActive, maxQueued, joined }),
  };
}
