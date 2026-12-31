import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/modules/database/index.ts';

const WAIT_MS = 120_000;

export async function openGeodata(env = process.env) {
  const db = await openDatabase(env, { waitMs: WAIT_MS });
  if (!db) throw new Error('Set PGHOST, PGUSER and PGPASSWORD of the PostgreSQL server');
  return db;
}

// The source named by a *_URL variable cannot be reached or read.
export class DownloadError extends Error {}

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Download addresses are configuration only: compose.yaml holds the defaults. One is either
// remote (https://host/file, git@host:repo) or a path, relative to the project directory.
export function sourceAddress(name) {
  const value = process.env[name]?.trim();
  if (!value)
    throw new DownloadError(`Set ${name} to the download address or a file (see .env.example)`);
  return /^[^./][^/]*:/.test(value) ? { url: value } : { path: resolve(ROOT, value) };
}

export async function readSource(name, timeoutMs) {
  const { url, path } = sourceAddress(name);
  if (path) {
    try {
      return await readFile(path);
    } catch (cause) {
      throw new DownloadError(`${name}: cannot read ${path}: ${cause.code}`, { cause });
    }
  }
  // The address stays out of the messages: it may hold a password.
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url))
    throw new DownloadError(`${name} must be an http(s) URL or a file path`);
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (response.ok) return Buffer.from(await response.arrayBuffer());
  } catch (error) {
    const reason =
      error.name === 'TimeoutError'
        ? 'timed out'
        : (error.cause?.code ?? error.cause?.message ?? error.name);
    throw new DownloadError(`${name}: download failed: ${reason}`);
  }
  throw new DownloadError(`${name}: download failed: HTTP ${response.status}`);
}

// Builds a source in its own schema, then swaps it in, all in one transaction: a failure keeps
// the previous data, and readers never see a partial import.
export async function publish(db, schema, build) {
  const staged = schema + '_next';
  return db.transaction(async (sql) => {
    await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['geodata.' + schema]);
    await sql.query(`DROP SCHEMA IF EXISTS ${staged} CASCADE`);
    await sql.query(`CREATE SCHEMA ${staged}`);
    const result = await build(sql, staged);
    // Check deferred references now: a table with pending ones cannot be analyzed or renamed.
    await sql.query('SET CONSTRAINTS ALL IMMEDIATE');
    const tables = await sql.query('SELECT tablename FROM pg_tables WHERE schemaname = $1', [
      staged,
    ]);
    for (const { tablename } of tables) await sql.query(`ANALYZE ${staged}.${tablename}`);
    await sql.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await sql.query(`ALTER SCHEMA ${staged} RENAME TO ${schema}`);
    return result;
  });
}

// columns: { name: type }. rows: arrays in the same order.
export async function insertRows(sql, table, columns, rows, { batch = 1000 } = {}) {
  const names = Object.keys(columns);
  const arrays = Object.values(columns).map((type, i) => `$${i + 1}::${type}[]`);
  const text = `INSERT INTO ${table} (${names}) SELECT * FROM unnest(${arrays})`;
  for (let i = 0; i < rows.length; i += batch) {
    const part = rows.slice(i, i + batch);
    await sql.query(
      text,
      names.map((_, column) => part.map((row) => row[column])),
    );
  }
}

// Null when the source was never imported, or by an incompatible version.
export async function readOrNull(read) {
  try {
    return await read();
  } catch (error) {
    // Class 42: missing schema, table or column.
    if (error.code?.startsWith('42') || error.code === '3F000') return null;
    throw error;
  }
}
