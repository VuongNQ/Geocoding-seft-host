import { openDatabase } from '../src/modules/database/index.ts';

const WAIT_MS = 120_000;

export async function openGeodata(env = process.env) {
  const db = await openDatabase(env, { waitMs: WAIT_MS });
  if (!db) throw new Error('Set PGHOST, PGUSER and PGPASSWORD of the PostgreSQL server');
  return db;
}

// Download addresses are configuration only: compose.yaml holds the defaults.
export function downloadUrl(name) {
  const url = process.env[name];
  if (!url) throw new Error(`Set ${name} to the download address (see .env.example)`);
  return url;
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
