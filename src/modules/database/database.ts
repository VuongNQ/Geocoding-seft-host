import pg from 'pg';
import type { Env } from '../shared/index.ts';

export interface Sql {
  query<Row>(text: string, params?: unknown[]): Promise<Row[]>;
}
export interface Database extends Sql {
  transaction<T>(run: (sql: Sql) => Promise<T>): Promise<T>;
  // Waits until the server answers. False when it does not, or has no such database.
  ready(timeoutMs: number): Promise<boolean>;
  // How many queries have failed so far.
  failures(): number;
  close(): Promise<void>;
}

const GEODATA_DB = 'geodata';
// After losing the server, fail at once for this long instead of making every query wait.
const RETRY_MS = 3000;

// Errors that the server reports are DatabaseError. Anything else is the connection, and so are
// 57P01 to 57P03: shutting down, crashed, starting up.
const isLost = (error: unknown): boolean =>
  !(error instanceof pg.DatabaseError) || /^57P0[123]$/.test(error.code ?? '');

// "prefer" connects without TLS, unlike libpq, which tries TLS first.
function sslOption(mode = 'prefer') {
  if (['disable', 'allow', 'prefer'].includes(mode)) return false;
  if (mode === 'require') return { rejectUnauthorized: false };
  if (['verify-ca', 'verify-full'].includes(mode)) return { rejectUnauthorized: true };
  throw new Error('Invalid PGSSLMODE');
}

// Uses the standard PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE and PGSSLMODE.
// Returns null without PGHOST: the sources are then unavailable.
export function createDatabase(
  env: Env = process.env,
  { queryTimeoutMs = 0, database }: { queryTimeoutMs?: number; database?: string } = {},
): Database | null {
  if (!env.PGHOST) return null;
  const pool = new pg.Pool({
    host: env.PGHOST,
    port: Number(env.PGPORT || 5432),
    user: env.PGUSER,
    password: env.PGPASSWORD,
    database: database ?? (env.PGDATABASE || GEODATA_DB),
    ssl: sslOption(env.PGSSLMODE || undefined),
    connectionTimeoutMillis: 3000,
    query_timeout: queryTimeoutMs || undefined,
  });
  // An idle connection was lost. The pool replaces it; without a listener Node would exit.
  pool.on('error', () => {});
  let failed = 0,
    retryAt = 0,
    lost = false;

  async function query<Row>(text: string, params?: unknown[]): Promise<Row[]> {
    try {
      if (Date.now() < retryAt) throw new Error('Database is unreachable');
      const { rows } = await pool.query(text, params);
      if (lost) console.error('Database reachable again');
      lost = false;
      return rows as Row[];
    } catch (error) {
      failed++;
      if (isLost(error) && Date.now() >= retryAt) {
        retryAt = Date.now() + RETRY_MS;
        // Once per outage.
        if (!lost) console.error('Database unreachable:', (error as Error).message);
        lost = true;
      }
      throw error;
    }
  }

  async function transaction<T>(run: (sql: Sql) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      const result = await run({
        query: async <Row>(text: string, params?: unknown[]) =>
          (await client.query(text, params)).rows as Row[],
      });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch((rollbackError: Error) => {
        broken = rollbackError;
      });
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async function ready(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch (error) {
        // 57P03: starting up. Other answers, such as a wrong password, will not change.
        if (error instanceof pg.DatabaseError && error.code !== '57P03') return false;
        if (Date.now() >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  return { query, transaction, ready, failures: () => failed, close: () => pool.end() };
}

const errorCode = (error: unknown) => (error instanceof pg.DatabaseError ? error.code : undefined);

// Waits for the server, and creates the database on first use. Null without PGHOST.
export async function openDatabase(
  env: Env,
  { waitMs, queryTimeoutMs }: { waitMs: number; queryTimeoutMs?: number },
): Promise<Database | null> {
  const db = createDatabase(env, { queryTimeoutMs });
  if (!db || (await db.ready(waitMs))) return db;
  try {
    // Tells why it is not ready. 3D000: no such database.
    await db.query('SELECT 1').catch((error: unknown) => {
      if (errorCode(error) !== '3D000') throw error;
      return createMissing(env);
    });
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

async function createMissing(env: Env): Promise<void> {
  const dbName = env.PGDATABASE || GEODATA_DB;
  const server = createDatabase(env, { database: 'postgres' })!;
  try {
    const name = pg.escapeIdentifier(dbName);
    // template1 cannot be copied while another client, such as a Nominatim import, uses it.
    await server.query(`CREATE DATABASE ${name} TEMPLATE template0 ENCODING 'UTF8'`);
  } catch (error) {
    // Another process has just created it.
    if (['42P04', '23505'].includes(errorCode(error)!)) return;
    // 42501: insufficient_privilege. On infrastructure that provisions the database ahead of
    // time and never grants this role CREATEDB, this means the role, host or database name is
    // misconfigured rather than that the database is genuinely missing.
    if (errorCode(error) === '42501') {
      throw new Error(
        `Database "${dbName}" does not exist on ${env.PGHOST}:${env.PGPORT || 5432}, and ` +
          `role "${env.PGUSER}" has no permission to create it. Create the database ` +
          'beforehand, or check that PGHOST/PGPORT/PGDATABASE/PGUSER point to the right server.',
      );
    }
    throw error;
  } finally {
    await server.close();
  }
}
