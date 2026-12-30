import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { openGeodata, publish, readOrNull } from './geodata-db.mjs';
import { loadGeonames } from './import-geonames.mjs';
import { loadWof } from './import-whosonfirst.mjs';

// Each source has its own schema, with the same name.
const sources = {
  geonames: { load: loadGeonames, mode: 'GEONAMES_MODE' },
  wof: { load: loadWof, mode: 'WOF_MODE' },
};

function configFor(source) {
  if (!Object.hasOwn(sources, source)) throw new Error('Source must be geonames or wof');
  return sources[source];
}

// Fast readiness check, not a full integrity or geographic-coverage audit. Inspect the
// metadata and presence of rows the observers need.
export async function inspectIndex(sql, source, includeBoundaries = true, schema = source) {
  configFor(source);
  const [snapshot] = await sql.query(
    source === 'wof'
      ? `SELECT date, sha256, revision, records FROM ${schema}.snapshot LIMIT 1`
      : `SELECT date, sha256 FROM ${schema}.snapshot LIMIT 1`,
  );
  if (
    !snapshot ||
    !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.date) ||
    !/^[a-f0-9]{64}$/i.test(snapshot.sha256) ||
    (source === 'wof' && !(snapshot.records > 0))
  )
    return { ready: false, reason: 'invalid_snapshot' };
  const [place] = await sql.query(
    source === 'wof'
      ? `SELECT id, name, placetype, lifecycle, hierarchies, lat, lon, coordinate_kind,
          geometry_source FROM ${schema}.place LIMIT 1`
      : `SELECT id, name, code, parents FROM ${schema}.place LIMIT 1`,
  );
  const [alias] = await sql.query(`SELECT folded, exact, place_id FROM ${schema}.alias LIMIT 1`);
  if (!place || !alias) return { ready: false, reason: 'empty_index' };
  // Require geometry only when explicitly requested. A name-only run can
  // reuse data with boundaries rather than downloading a smaller replacement.
  if (source === 'wof' && includeBoundaries) {
    const [boundary] = await sql.query(`SELECT place_id, min_lon, min_lat, max_lon, max_lat
      FROM ${schema}.boundary LIMIT 1`);
    if (!boundary) return { ready: false, reason: 'boundary_index_unavailable' };
  }
  return { ready: true, snapshot };
}

export async function initializeData({
  db,
  source,
  includeBoundaries = true,
  force = false,
  zip,
  localSource,
  load = configFor(source).load,
  log = console.log,
}) {
  if (typeof includeBoundaries !== 'boolean') throw new Error('Invalid boundary configuration');
  if ((zip && source !== 'geonames') || (localSource && source !== 'wof')) {
    throw new Error('--zip is for geonames; --source is for wof');
  }
  const previous = (await readOrNull(() => inspectIndex(db, source, includeBoundaries))) ?? {
    ready: false,
    reason: 'index_missing_or_unreadable',
  };
  if (!force && previous.ready) {
    log(source + ': existing index ready; reusing it');
    return { status: 'reused', snapshot: previous.snapshot };
  }

  log(source + ': ' + (force ? 'forced refresh' : previous.reason) + '; building index');
  let snapshot;
  await load({ includeBoundaries, zip, localSource }, (build) =>
    publish(db, source, async (sql, schema) => {
      const result = await build(sql, schema);
      const next = await inspectIndex(sql, source, includeBoundaries, schema);
      if (!next.ready) throw new Error(source + ' new index not ready: ' + next.reason);
      snapshot = next.snapshot;
      return result;
    }),
  );
  log(source + ': published');
  return { status: 'imported', snapshot };
}

function boundarySetting(value = 'true') {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error('WOF_INCLUDE_BOUNDARIES must be true or false');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      force: { type: 'boolean', default: false },
      zip: { type: 'string' },
      source: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(
      'node scripts/init-data.mjs <geonames|wof> [--force] [--zip VN.zip | --source /path/to/wof]',
    );
    return;
  }
  if (positionals.length !== 1) throw new Error('Specify geonames or wof (use --help)');
  const source = positionals[0],
    config = configFor(source);
  const mode = process.env[config.mode] ?? 'observe';
  if (!['observe', 'off'].includes(mode)) throw new Error(config.mode + ' must be observe or off');
  const includeBoundaries =
    source === 'wof' ? boundarySetting(process.env.WOF_INCLUDE_BOUNDARIES) : false;
  // Off disables automatic downloads. A manual --force explicitly requests one.
  if (mode === 'off' && !values.force) {
    console.log(source + ': disabled; skipping initialization');
    return;
  }
  const db = await openGeodata();
  try {
    await initializeData({
      db,
      source,
      includeBoundaries,
      force: values.force,
      zip: values.zip,
      localSource: values.source,
    });
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
