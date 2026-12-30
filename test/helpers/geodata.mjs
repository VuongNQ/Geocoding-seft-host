import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { insertRows, publish } from '../../scripts/geodata-db.mjs';
import { createDatabase } from '../../src/modules/database/index.ts';

// PostgreSQL inside the test process, reached over TCP like the real one. No server is needed.
export async function startGeodata(t) {
  const postgres = await PGlite.create();
  const server = new PGLiteSocketServer({ db: postgres, port: 0, maxConnections: 10 });
  await server.start();
  const env = {
    PGHOST: '127.0.0.1',
    PGPORT: server.getServerConn().split(':').at(-1),
    PGUSER: 'postgres',
    PGPASSWORD: 'postgres',
    PGDATABASE: 'postgres',
  };
  const db = createDatabase(env);
  let stopped;
  // Ends the connections too, like a server that goes down.
  const stop = () => (stopped ??= server.stop());
  t.after(async () => {
    await db.close();
    await stop();
    await postgres.close();
  });
  return { db, env, stop };
}

// A server that refuses connections.
export function unreachable(t) {
  const db = createDatabase({ PGHOST: '127.0.0.1', PGPORT: '1', PGUSER: 'x', PGPASSWORD: 'x' });
  t.after(() => db.close());
  return db;
}

// wards: [code, name, province_code, province]. mappings: [old_code, old_ward, old_district,
// old_province, new_code, scope]. Filled up to the size that the resolver requires.
export async function publishCatalog(db, wards, mappings) {
  const filler = String(wards.length + 1).padStart(5, '0');
  const allWards = wards.map((w) => [...w, 'fixture']);
  for (let i = wards.length + 1; i <= 3321; i++)
    allWards.push([String(i).padStart(5, '0'), 'Xã giả ' + i, '01', 'Tỉnh giả', 'fixture']);
  const allMappings = [...mappings];
  while (allMappings.length < 10618)
    allMappings.push(['19999', 'Xã giả', 'Huyện giả', 'Tỉnh giả', filler, 'toàn bộ']);
  const text = (...names) => Object.fromEntries(names.map((name) => [name, 'text']));
  await publish(db, 'admin', async (sql, schema) => {
    await sql.query(
      `CREATE TABLE ${schema}.snapshot(revision text, date text, sha256 text, source text)`,
    );
    await sql.query(`INSERT INTO ${schema}.snapshot VALUES ('r', '2026-09-20', 'fixture', 's')`);
    await sql.query(`CREATE TABLE ${schema}.ward(id serial, code text, name text,
      province_code text, province text, resolution text)`);
    await sql.query(`CREATE TABLE ${schema}.mapping(id serial, old_code text, old_ward text,
      old_district text, old_province text, new_code text, scope text, old_alias text)`);
    await insertRows(
      sql,
      schema + '.ward',
      text('code', 'name', 'province_code', 'province', 'resolution'),
      allWards,
    );
    await insertRows(
      sql,
      schema + '.mapping',
      text('old_code', 'old_ward', 'old_district', 'old_province', 'new_code', 'scope'),
      allMappings,
    );
  });
}
