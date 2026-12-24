import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { inputKey } from './address-key.mjs';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function createCache({ mode = 'off', path, ttl = 86400, negativeTtl = 900, maxEntries = 20000, namespace }) {
  let db;
  let failure = false;
  if (mode !== 'off' && namespace) {
    try {
      if (mode === 'read_write') mkdirSync(dirname(path), { recursive: true });
      db = new DatabaseSync(path, { readOnly: mode === 'read_only' });
      db.exec('PRAGMA busy_timeout=1000');
      if (mode === 'read_write') db.exec(`
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS cache (
          key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER NOT NULL, written INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS cache_written ON cache(written);
      `);
      db.prepare('SELECT value FROM cache LIMIT 1').get();
    } catch {
      db?.close(); db = null; failure = true;
    }
  }
  const stats = { hits: 0, misses: 0, writes: 0, errors: 0 };
  const key = (kind, value) => digest([namespace, kind, value]);
  function get(kind, value) {
    if (!db) return undefined;
    try {
      const row = db.prepare('SELECT value FROM cache WHERE key=? AND expires>?').get(key(kind, value), Date.now());
      if (row) { stats.hits++; return JSON.parse(row.value); }
      stats.misses++;
    } catch { stats.errors++; }
    return undefined;
  }
  function put(kind, value, result, negative = false) {
    if (!db || mode !== 'read_write') return;
    try {
      const payload = JSON.stringify(result);
      if (Buffer.byteLength(payload) > 512 * 1024) return;
      const now = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM cache WHERE expires<=?').run(now);
        db.prepare('INSERT OR REPLACE INTO cache VALUES (?,?,?,?)').run(key(kind,value),payload,now+1000*(negative?negativeTtl:ttl),now);
        db.prepare('DELETE FROM cache WHERE key IN (SELECT key FROM cache ORDER BY written DESC, key DESC LIMIT -1 OFFSET ?)').run(maxEntries);
        db.exec('COMMIT'); stats.writes++;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    } catch { stats.errors++; }
  }
  return { get, put, status: () => ({ mode, status: mode === 'off' ? 'disabled' : db ? 'ready' : failure ? 'unavailable' : 'version_missing', ...stats }), close: () => db?.close() };
}

export function cachedProvider(provider, cache) {
  return {
    ...provider,
    async search(query, options = {}) {
      const key = options.structured
        ? ['structured', Object.entries(options.structured).sort(), options.viewbox ?? null, options.includeNames === true]
        : ['free', inputKey(query), options.viewbox ?? null, options.includeNames === true];
      const cached = cache.get('search', key);
      if (cached !== undefined) return cached;
      const result = await provider.search(query, options);
      cache.put('search', key, result, result.length === 0);
      return result;
    },
  };
}

// Share only identical execution contexts, release slots on failure and success.
// Past maxActive, requests wait in arrival order; a full queue or an expired
// wait returns null, which the API reports as busy.
export function createDeduplicator(enabled, maxActive = 4, { maxQueued = 0, queueTimeoutMs = 5000 } = {}) {
  const pending = new Map();
  const queue = [];
  let count = 0;
  let joined = 0;
  function acquire() {
    if (count < maxActive) { count++; return true; }
    if (queue.length >= maxQueued) return false;
    return new Promise(resolve => {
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
    if (!next) { count--; return; }
    // Hand the slot over directly, so that a new request cannot overtake it.
    clearTimeout(next.timer);
    next.resolve(true);
  }
  async function runInSlot(execute) {
    if (!await acquire()) return null;
    try { return await execute(); }
    finally { release(); }
  }
  return {
    async run(key, execute) {
      if (!enabled) return runInSlot(execute);
      if (pending.has(key)) { joined++; return pending.get(key); }
      const promise = runInSlot(execute);
      pending.set(key, promise);
      try { return await promise; }
      finally { pending.delete(key); }
    },
    status: () => ({ enabled, active: count, queued: queue.length, maxActive, maxQueued, joined }),
  };
}
