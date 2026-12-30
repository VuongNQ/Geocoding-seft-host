import { createClient, TimeoutError, TimeoutReadError } from '@redis/client';
import { inputKey } from '../address/index.ts';
import { digest } from '../shared/index.ts';
import type { Provider } from '../geocoding/index.ts';
import type { Config } from '../shared/index.ts';

type Kind = 'response' | 'search';
type Scope = string | null | undefined;

export interface CacheOptions {
  mode?: Config['cache'];
  url?: string;
  ttl?: number;
  negativeTtl?: number;
  // The cache stays off without one. A function can return another one later, or null for now.
  namespace?: string | null | (() => string | null);
  timeoutMs?: number;
  pauseMs?: number;
}

export type Cache = ReturnType<typeof createCache>;

interface Waiter {
  timer: NodeJS.Timeout;
  start: () => void;
}

interface Job<T> {
  callers: number;
  controller: AbortController;
  promise: Promise<T | null>;
}
type Execute<T> = (signal: AbortSignal) => Promise<T>;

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
}: CacheOptions) {
  const currentNamespace = typeof namespace === 'function' ? namespace : () => namespace;
  const stats = { hits: 0, misses: 0, writes: 0, errors: 0 };
  let client: ReturnType<typeof createClient> | undefined;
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
  const key = (scope: string, kind: Kind, value: unknown): string =>
    KEY_PREFIX + digest([scope, kind, value]);
  const available = () => client!.isReady && Date.now() >= pausedUntil;
  function failed(error: unknown): void {
    stats.errors++;
    if (error instanceof TimeoutError || error instanceof TimeoutReadError)
      pausedUntil = Date.now() + pauseMs;
  }
  // Cached JSON is trusted to have the shape it was stored with, hence any.
  async function read(scope: Scope, kind: Kind, value: unknown): Promise<any> {
    if (!client || !scope) return undefined;
    if (!available()) {
      stats.errors++;
      return undefined;
    }
    try {
      const payload = await client.get(key(scope, kind, value));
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
  async function write(
    scope: Scope,
    kind: Kind,
    value: unknown,
    result: unknown,
    negative = false,
  ): Promise<void> {
    if (!client || !scope || mode !== 'read_write') return;
    if (!available()) {
      stats.errors++;
      return;
    }
    try {
      const payload = JSON.stringify(result);
      if (Buffer.byteLength(payload) > 512 * 1024) return;
      await client.set(key(scope, kind, value), payload, {
        expiration: { type: 'EX', value: negative ? negativeTtl : ttl },
      });
      stats.writes++;
    } catch (error) {
      failed(error);
    }
  }
  // Keeps one namespace for a whole lookup: a result must not be stored under a version that
  // was announced after the lookup started.
  function pinned() {
    const scope = currentNamespace();
    return {
      get: (kind: Kind, value: unknown) => read(scope, kind, value),
      put: (kind: Kind, value: unknown, result: unknown, negative?: boolean) =>
        write(scope, kind, value, result, negative),
    };
  }
  return {
    pinned,
    get: (kind: Kind, value: unknown) => pinned().get(kind, value),
    put: (kind: Kind, value: unknown, result: unknown, negative?: boolean) =>
      pinned().put(kind, value, result, negative),
    status: () => ({
      mode,
      status:
        mode === 'off'
          ? 'disabled'
          : !client || !currentNamespace()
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

export function cachedProvider(provider: Provider, cache: Pick<Cache, 'get' | 'put'>): Provider {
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
export function createDeduplicator<T>(
  enabled: boolean,
  maxActive = 4,
  { maxQueued = 0, queueTimeoutMs = 5000 }: { maxQueued?: number; queueTimeoutMs?: number } = {},
) {
  const pending = new Map<string, Job<T>>();
  const queue: Waiter[] = [];
  let count = 0;
  let joined = 0;
  function acquire(signal: AbortSignal): boolean | Promise<boolean> {
    if (count < maxActive) {
      count++;
      return true;
    }
    if (queue.length >= maxQueued) return false;
    return new Promise((resolve) => {
      const leave = () => {
        clearTimeout(waiter.timer);
        signal.removeEventListener('abort', leave);
        queue.splice(queue.indexOf(waiter), 1);
        resolve(false);
      };
      const waiter: Waiter = {
        timer: setTimeout(leave, queueTimeoutMs),
        start: () => {
          clearTimeout(waiter.timer);
          signal.removeEventListener('abort', leave);
          resolve(true);
        },
      };
      signal.addEventListener('abort', leave, { once: true });
      queue.push(waiter);
    });
  }
  function release() {
    const next = queue.shift();
    // Hand the slot over directly, so that a new request cannot overtake it.
    if (next) next.start();
    else count--;
  }
  async function runInSlot(execute: Execute<T>, signal: AbortSignal): Promise<T | null> {
    if (!(await acquire(signal))) return null;
    try {
      return await execute(signal);
    } finally {
      release();
    }
  }
  function forget(key: string, job: Job<T>): void {
    if (pending.get(key) === job) pending.delete(key);
  }
  function startJob(key: string, execute: Execute<T>): Job<T> {
    const job = { callers: 0, controller: new AbortController() } as Job<T>;
    const finish = async () => {
      try {
        return await runInSlot(execute, job.controller.signal);
      } finally {
        forget(key, job);
      }
    };
    job.promise = finish();
    // Nobody is listening any more when the last caller has left.
    job.promise.catch(() => {});
    if (enabled) pending.set(key, job);
    return job;
  }
  return {
    // A caller whose signal aborts leaves at once. The work itself is only
    // aborted when no other caller waits for it.
    async run(key: string, execute: Execute<T>, signal?: AbortSignal): Promise<T | null> {
      signal?.throwIfAborted();
      let job = pending.get(key);
      if (job) joined++;
      else job = startJob(key, execute);
      job.callers++;
      if (!signal) return job.promise;
      let leave!: () => void;
      const left = new Promise<never>((resolve, reject) => {
        leave = () => {
          if (--job.callers === 0) {
            forget(key, job);
            job.controller.abort(signal.reason);
          }
          reject(signal.reason);
        };
        signal.addEventListener('abort', leave, { once: true });
      });
      try {
        return await Promise.race([job.promise, left]);
      } finally {
        signal.removeEventListener('abort', leave);
      }
    },
    status: () => ({ enabled, active: count, queued: queue.length, maxActive, maxQueued, joined }),
  };
}
