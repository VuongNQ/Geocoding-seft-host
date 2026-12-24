import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sources = {
  geonames: { filename: 'geonames.sqlite', script: 'import-geonames.mjs', mode: 'GEONAMES_MODE' },
  wof: { filename: 'whosonfirst.sqlite', script: 'import-whosonfirst.mjs', mode: 'WOF_MODE' },
};

function configFor(source) {
  if (!Object.hasOwn(sources, source)) throw new Error('Source must be geonames or wof');
  return sources[source];
}

// Fast, read-only readiness check, not a full integrity or geographic-coverage
// audit. Inspect the schema/metadata and presence of rows the observers need.
export function inspectIndex(source, destination, includeBoundaries = true) {
  configFor(source);
  let db;
  try {
    db = new DatabaseSync(destination, { readOnly: true });
    const snapshot = db
      .prepare(
        source === 'wof'
          ? 'SELECT date, sha256, revision, records FROM snapshot LIMIT 1'
          : 'SELECT date, sha256 FROM snapshot LIMIT 1',
      )
      .get();
    if (
      !snapshot ||
      !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.date) ||
      !/^[a-f0-9]{64}$/i.test(snapshot.sha256) ||
      (source === 'wof' && !(snapshot.records > 0))
    ) {
      return { ready: false, reason: 'invalid_snapshot' };
    }
    const place = db
      .prepare(
        source === 'wof'
          ? 'SELECT id, name, placetype, lifecycle, hierarchies, lat, lon, coordinate_kind, geometry_source FROM place LIMIT 1'
          : 'SELECT id, name, code, parents FROM place LIMIT 1',
      )
      .get();
    const alias = db.prepare('SELECT folded, exact, place_id FROM alias LIMIT 1').get();
    if (!place || !alias) return { ready: false, reason: 'empty_index' };
    // Require geometry only when explicitly requested. A name-only run can
    // reuse a DB with boundaries rather than downloading a smaller replacement.
    if (source === 'wof' && includeBoundaries) {
      try {
        const boundary = db
          .prepare(
            'SELECT place_id, min_lon, min_lat, max_lon, max_lat, geometry FROM boundary LIMIT 1',
          )
          .get();
        if (!boundary) return { ready: false, reason: 'boundary_index_unavailable' };
      } catch {
        return { ready: false, reason: 'boundary_index_unavailable' };
      }
    }
    return { ready: true, snapshot };
  } catch {
    return { ready: false, reason: 'index_missing_or_unreadable' };
  } finally {
    db?.close();
  }
}

async function runImporter(source, output, { includeBoundaries, zip, localSource }) {
  const script = fileURLToPath(new URL(configFor(source).script, import.meta.url));
  const args = [script, '--output', output];
  if (source === 'geonames' && zip) args.push('--zip', zip);
  if (source === 'wof') {
    if (localSource) args.push('--source', localSource);
    if (includeBoundaries) args.push('--include-boundaries');
  }
  await new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolvePromise();
      else reject(new Error(source + ' import failed (' + (signal ?? code) + ')'));
    });
  });
}

export async function initializeData({
  source,
  output,
  mode = 'observe',
  includeBoundaries = true,
  force = false,
  zip,
  localSource,
  importData = runImporter,
  log = console.log,
}) {
  const config = configFor(source);
  if (!['observe', 'off'].includes(mode)) throw new Error(config.mode + ' must be observe or off');
  if (typeof includeBoundaries !== 'boolean') throw new Error('Invalid boundary configuration');
  if ((zip && source !== 'geonames') || (localSource && source !== 'wof')) {
    throw new Error('--zip is for geonames; --source is for wof');
  }
  const destination = resolve(output || join('data', config.filename));
  // Off disables automatic downloads. A manual --force explicitly requests one.
  if (mode === 'off' && !force) {
    log(source + ': disabled; skipping initialization');
    return { status: 'disabled' };
  }
  const previous = inspectIndex(source, destination, includeBoundaries);
  if (!force && previous.ready) {
    log(source + ': existing index ready; reusing ' + destination);
    return { status: 'reused', snapshot: previous.snapshot };
  }

  log(source + ': ' + (force ? 'forced refresh' : previous.reason) + '; building index');
  await mkdir(dirname(destination), { recursive: true });
  // Stage on the SAME filesystem so rename is atomic. A failed download,
  // importer, or readiness check must never replace the last published DB.
  const staging = await mkdtemp(join(dirname(destination), '.' + source + '-init-'));
  const staged = join(staging, config.filename);
  try {
    await importData(source, staged, { includeBoundaries, zip, localSource });
    const next = inspectIndex(source, staged, includeBoundaries);
    if (!next.ready) throw new Error(source + ' new index not ready: ' + next.reason);
    await chmod(staged, 0o644);
    await rename(staged, destination);
    log(source + ': published ' + destination);
    return { status: 'imported', snapshot: next.snapshot };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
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
      force: { type: 'boolean' },
      zip: { type: 'string' },
      source: { type: 'string' },
      output: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(
      'node scripts/init-data.mjs <geonames|wof> [--force] [--zip VN.zip | --source /path/to/wof] [--output path]',
    );
    return;
  }
  if (positionals.length !== 1) throw new Error('Specify geonames or wof (use --help)');
  const source = positionals[0],
    config = configFor(source);
  await initializeData({
    source,
    output: values.output,
    mode: process.env[config.mode] ?? 'observe',
    includeBoundaries:
      source === 'wof' ? boundarySetting(process.env.WOF_INCLUDE_BOUNDARIES) : false,
    force: values.force ?? false,
    zip: values.zip,
    localSource: values.source,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
