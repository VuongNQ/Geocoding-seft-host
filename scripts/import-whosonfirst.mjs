import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { key } from '../src/geonames.mjs';
import { WOF_SOURCE } from '../src/whosonfirst.mjs';
import { prepareBoundary } from '../src/wof-boundary.mjs';

const exec = promisify(execFile);
const dataRepo = WOF_SOURCE + '.git';
const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const dateSet = (value) => typeof value === 'string' && /^\d{4}/.test(value);
const strings = (value) =>
  (Array.isArray(value) ? value : [value]).filter((v) => typeof v === 'string' && v.trim());

export function readPlace(feature) {
  const p = feature?.properties;
  if (
    feature?.type !== 'Feature' ||
    !p ||
    !positiveId(p['wof:id']) ||
    typeof p['wof:name'] !== 'string' ||
    !p['wof:name'].trim() ||
    typeof p['wof:placetype'] !== 'string'
  )
    throw new Error('Invalid WOF primary feature');
  if ((p['wof:country'] || p['iso:country']) !== 'VN') return null;
  if (p['mz:is_deprecated'] === 1 || p['mz:is_funky'] === 1 || dateSet(p['edtf:deprecated']))
    return null;
  const lifecycle =
    p['mz:is_current'] === 0 ||
    p['mz:is_ceased'] === 1 ||
    p['mz:is_superseded'] === 1 ||
    dateSet(p['edtf:cessation']) ||
    p['wof:superseded_by']?.length
      ? 'historical'
      : p['mz:is_current'] === 1
        ? 'current'
        : 'unknown';
  const name = p['wof:name'];
  const names = new Set([name, ...strings(p['wof:shortname']), ...strings(p['wof:alias'])]);
  for (const [field, value] of Object.entries(p)) {
    if (/^name:.*(?:_preferred|_variant|_p|_v)$/.test(field))
      for (const alias of strings(value)) names.add(alias);
  }
  let lat = null,
    lon = null,
    coordinateKind = null;
  for (const [a, b, kind] of [
    [p['lbl:latitude'], p['lbl:longitude'], 'wof_label'],
    [p['geom:latitude'], p['geom:longitude'], 'wof_centroid'],
    ...(feature.geometry?.type === 'Point'
      ? [[feature.geometry.coordinates?.[1], feature.geometry.coordinates?.[0], 'wof_point']]
      : []),
  ]) {
    if (
      Number.isFinite(a) &&
      Number.isFinite(b) &&
      Math.abs(a) <= 90 &&
      Math.abs(b) <= 180 &&
      !(a === 0 && b === 0)
    ) {
      lat = a;
      lon = b;
      coordinateKind = kind;
      break;
    }
  }
  let hierarchies = (Array.isArray(p['wof:hierarchy']) ? p['wof:hierarchy'] : [])
    .filter((h) => h && typeof h === 'object' && !Array.isArray(h))
    .map((h) => [
      ...new Set(
        Object.entries(h)
          .filter(([k, v]) => k.endsWith('_id') && positiveId(v) && v !== p['wof:id'])
          .map(([, v]) => v),
      ),
    ]);
  if (!hierarchies.length && positiveId(p['wof:parent_id']) && p['wof:parent_id'] !== p['wof:id'])
    hierarchies = [[p['wof:parent_id']]];
  return {
    id: p['wof:id'],
    name,
    names: [...names],
    placetype: p['wof:placetype'],
    lifecycle,
    hierarchies,
    lat,
    lon,
    coordinateKind,
    geometrySource: typeof p['src:geom'] === 'string' ? p['src:geom'] : null,
  };
}

async function* primaryFiles(dir) {
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* primaryFiles(path);
    else if (entry.isFile() && /^\d+\.geojson$/.test(entry.name)) yield path;
  }
}

const ADMIN_PLACETYPES = new Set([
  'country',
  'dependency',
  'disputed',
  'macroregion',
  'region',
  'macrocounty',
  'county',
  'localadmin',
  'locality',
  'borough',
  'macrohood',
  'neighbourhood',
  'microhood',
  'district',
]);

export async function buildWof(
  source,
  destination,
  revision = null,
  { includeBoundaries = false } = {},
) {
  const root = join(source, 'data');
  const places = new Map(),
    digest = createHash('sha256');
  const date = new Date().toISOString().slice(0, 10);
  let sha256,
    boundaryRecords = 0,
    boundarySkipped = 0;
  await mkdir(dirname(destination), { recursive: true });
  const dir = await mkdtemp(join(dirname(destination), '.wof-')),
    temp = join(dir, 'index.sqlite');
  try {
    const db = new DatabaseSync(temp);
    try {
      db.exec(`CREATE TABLE snapshot(date TEXT, sha256 TEXT, revision TEXT, records INTEGER);
        CREATE TABLE place(id INTEGER PRIMARY KEY, name TEXT NOT NULL, placetype TEXT NOT NULL, lifecycle TEXT NOT NULL,
          hierarchies TEXT NOT NULL, lat REAL, lon REAL, coordinate_kind TEXT, geometry_source TEXT);
        CREATE TABLE alias(folded TEXT, exact TEXT, place_id INTEGER, PRIMARY KEY(folded,exact,place_id)) WITHOUT ROWID;
        BEGIN;`);
      let insertBoundary;
      if (includeBoundaries) {
        db.exec(`CREATE TABLE boundary(place_id INTEGER PRIMARY KEY REFERENCES place(id) DEFERRABLE INITIALLY DEFERRED,
          min_lon REAL NOT NULL, min_lat REAL NOT NULL, max_lon REAL NOT NULL, max_lat REAL NOT NULL, geometry TEXT NOT NULL);
          CREATE INDEX boundary_bbox ON boundary(min_lon,max_lon,min_lat,max_lat);`);
        insertBoundary = db.prepare('INSERT INTO boundary VALUES (?,?,?,?,?,?)');
      }
      // Process one source geometry at a time. Keep only name/hierarchy data
      // in memory while writing polygon geometry to the temporary SQLite file.
      for await (const path of primaryFiles(root)) {
        const bytes = await readFile(path);
        digest.update(relative(root, path).split('\\').join('/') + '\0');
        digest.update(bytes);
        digest.update('\0');
        const feature = JSON.parse(bytes.toString('utf8'));
        const place = readPlace(feature);
        if (!place) continue;
        if (places.has(place.id)) throw new Error('Duplicate WOF ID ' + place.id);
        places.set(place.id, place);
        if (
          insertBoundary &&
          ADMIN_PLACETYPES.has(place.placetype) &&
          ['Polygon', 'MultiPolygon'].includes(feature.geometry?.type)
        ) {
          const prepared = prepareBoundary(feature.geometry);
          if (prepared) {
            insertBoundary.run(place.id, ...prepared.bbox, JSON.stringify(prepared.geometry));
            boundaryRecords++;
          } else boundarySkipped++;
        }
      }
      if (!places.size) throw new Error('Empty WOF Vietnam extract');
      sha256 = digest.digest('hex');
      db.prepare('INSERT INTO snapshot VALUES (?,?,?,?)').run(date, sha256, revision, places.size);
      const insert = db.prepare('INSERT INTO place VALUES (?,?,?,?,?,?,?,?,?)');
      const alias = db.prepare('INSERT OR IGNORE INTO alias VALUES (?,?,?)');
      for (const place of places.values()) {
        const hierarchies = place.hierarchies.map((chain) =>
          chain
            .map((id) => places.get(id))
            .filter(Boolean)
            .map(({ id, name, names, placetype }) => ({ id, name, names, placetype })),
        );
        insert.run(
          place.id,
          place.name,
          place.placetype,
          place.lifecycle,
          JSON.stringify(hierarchies),
          place.lat,
          place.lon,
          place.coordinateKind,
          place.geometrySource,
        );
        for (const name of place.names) {
          const { folded, exact } = key(name);
          if (folded) alias.run(folded, exact, place.id);
        }
      }
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    await chmod(temp, 0o644);
    await rename(temp, destination);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return {
    records: places.size,
    date,
    revision,
    sha256,
    ...(includeBoundaries && { boundaryRecords, boundarySkipped }),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      source: { type: 'string' },
      output: { type: 'string', default: 'data/whosonfirst.sqlite' },
      help: { type: 'boolean' },
      'include-boundaries': { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(
      'npm run sync:wof -- [--source /path/to/whosonfirst-data-admin-vn] [--output data/whosonfirst.sqlite] [--include-boundaries]',
    );
    return;
  }
  const temp = values.source ? null : await mkdtemp(join(tmpdir(), 'drs-wof-'));
  const source = values.source ? resolve(values.source) : join(temp, 'repo');
  try {
    if (temp) {
      console.log('Downloading Who’s On First Vietnam administrative records...');
      await exec('git', ['clone', '--depth', '1', '--no-tags', dataRepo, source], {
        timeout: 600_000,
        maxBuffer: 1024 * 1024,
      });
    }
    let revision = null;
    try {
      const top = await exec('git', ['-C', source, 'rev-parse', '--show-toplevel'], {
        timeout: 10_000,
      });
      if (resolve(top.stdout.trim()) !== source) throw new Error('Not a repository root');
      const result = await exec('git', ['-C', source, 'rev-parse', 'HEAD'], { timeout: 10_000 });
      const dirty = await exec('git', ['-C', source, 'status', '--porcelain'], {
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
      if (!dirty.stdout.trim()) revision = result.stdout.trim();
    } catch {
      /* Local data export may not be a Git checkout. */
    }
    const result = await buildWof(source, resolve(values.output), revision, {
      includeBoundaries: values['include-boundaries'],
    });
    console.log(JSON.stringify(result, null, 2));
    console.log('WOF index ready: ' + resolve(values.output));
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
