// Tells everything that would stop a deployment, before it starts. Changes no data.
// node scripts/check-deploy.mjs [database] [sources] [nominatim]   (default: all)
import { access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createDatabase } from '../src/modules/database/index.ts';
import { sourceAddress } from './geodata-db.mjs';

const TIMEOUT_MS = 15_000;
const SOURCES = {
  GEONAMES_URL: 'GEONAMES_MODE',
  WOF_REPO_URL: 'WOF_MODE',
  VN_POLYGON_URL: 'VN_POLYGON_MODE',
};

async function database(env) {
  const db = createDatabase(env);
  if (!db) throw new Error('set GEODATA_DB_HOST');
  try {
    const [row] = await db.query(
      `SELECT has_database_privilege(current_database(), 'CREATE') AS allowed`,
    );
    if (!row.allowed)
      throw new Error(`${env.PGUSER} may not create schemas: make it the owner of the database`);
  } catch (error) {
    if (error.code === '3D000' && (await mayCreateDatabase(env))) return;
    if (/no encryption|SSL off/.test(error.message))
      throw new Error(error.message + ' (the server requires TLS: GEODATA_DB_SSLMODE=require)');
    throw error;
  } finally {
    await db.close();
  }
}

// The import then creates the missing database.
async function mayCreateDatabase(env) {
  const server = createDatabase(env, { database: 'postgres' });
  try {
    const [row] = await server.query(
      'SELECT rolcreatedb OR rolsuper AS allowed FROM pg_roles WHERE rolname = current_user',
    );
    return row.allowed;
  } catch {
    return false;
  } finally {
    await server.close();
  }
}

async function source(name) {
  const { url, path } = sourceAddress(name);
  if (path) return access(path);
  // A Git address is only known to work once cloned.
  if (!/^https?:/i.test(url) || url.endsWith('.git')) return;
  const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
}

async function nominatim(env) {
  if (!env.NOMINATIM_URL) throw new Error('set NOMINATIM_URL');
  const url = env.NOMINATIM_URL.replace(/\/+$/, '') + '/status';
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
}

export async function checkDeploy(selected, { env = process.env, log = console.log } = {}) {
  const checks = {
    database: [['database', () => database(env)]],
    sources: Object.entries(SOURCES)
      .filter(([, mode]) => env[mode] !== 'off')
      .map(([name]) => [name, () => source(name)]),
    nominatim: [['NOMINATIM_URL', () => nominatim(env)]],
  };
  const names = selected.length ? selected : Object.keys(checks);
  const unknown = names.find((name) => !Object.hasOwn(checks, name));
  if (unknown) throw new Error('Unknown check: ' + unknown);
  const results = await Promise.all(
    names
      .flatMap((name) => checks[name])
      .map(([name, run]) =>
        run().then(
          () => ({ name, ok: true }),
          (error) => ({ name, ok: false, reason: error.cause?.code ?? error.message }),
        ),
      ),
  );
  for (const { name, ok, reason } of results)
    log(ok ? `OK       ${name}` : `MISSING  ${name}: ${reason}`);
  return results.every(({ ok }) => ok);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  checkDeploy(process.argv.slice(2)).then(
    (ok) => {
      if (!ok) process.exitCode = 1;
    },
    (error) => {
      console.error(error.message);
      process.exitCode = 1;
    },
  );
}
