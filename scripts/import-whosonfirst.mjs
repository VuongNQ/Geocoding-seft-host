import AdmZip from 'adm-zip';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { key, prepareBoundary } from '../src/modules/geodata/index.ts';
import { DownloadError, insertRows, readSource, sourceAddress } from './geodata-db.mjs';

const exec = promisify(execFile);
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

async function* directoryFiles(source) {
  const root = join(source, 'data');
  for await (const path of primaryFiles(root))
    yield { path: relative(root, path).split('\\').join('/'), bytes: await readFile(path) };
}

// ZIP of the repository, as GitHub serves it: everything is under one top directory. Same files
// in the same order as directoryFiles, so the same data has the same SHA-256.
export function readWofArchive(archive) {
  const zip = new AdmZip(archive);
  const order = (path) => path.replaceAll('/', '\0');
  const files = zip
    .getEntries()
    .map((entry) => ({
      entry,
      path: /^[^/]+\/data\/((?:[^/]+\/)*\d+\.geojson)$/.exec(entry.entryName)?.[1],
    }))
    .filter(({ path }) => path)
    .sort((a, b) => (order(a.path) < order(b.path) ? -1 : 1));
  // GitHub writes the commit in the comment, the last bytes of the ZIP. adm-zip does not read it
  // from an archive of more than 65535 entries (ZIP64), like this one.
  const comment = archive.subarray(-40).toString('latin1');
  return {
    revision: /^[a-f0-9]{40}$/.test(comment) ? comment : null,
    // Inflate a single GeoJSON at a time. Never extract ZIP paths to disk.
    *files() {
      for (const { entry, path } of files) yield { path, bytes: entry.getData() };
    },
  };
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

// source: a checkout or export of whosonfirst-data-admin-vn, with its data/ directory, or the
// files of readWofArchive.
export async function buildWof(
  sql,
  schema,
  source,
  revision = null,
  { includeBoundaries = false } = {},
) {
  const files = typeof source === 'string' ? directoryFiles(source) : source;
  const places = new Map(),
    digest = createHash('sha256');
  const date = new Date().toISOString().slice(0, 10);
  let boundaryRecords = 0,
    boundarySkipped = 0;
  await sql.query(`CREATE TABLE ${schema}.snapshot(date text NOT NULL, sha256 text NOT NULL,
    revision text, records integer NOT NULL)`);
  await sql.query(`CREATE TABLE ${schema}.place(id bigint PRIMARY KEY, name text NOT NULL,
    placetype text NOT NULL, lifecycle text NOT NULL, hierarchies text NOT NULL,
    lat double precision, lon double precision, coordinate_kind text, geometry_source text)`);
  await sql.query(`CREATE TABLE ${schema}.alias(folded text, exact text, place_id bigint,
    PRIMARY KEY (folded, exact, place_id))`);
  // Stays empty without includeBoundaries.
  await sql.query(`CREATE TABLE ${schema}.boundary(place_id bigint PRIMARY KEY,
    min_lon double precision NOT NULL, min_lat double precision NOT NULL,
    max_lon double precision NOT NULL, max_lat double precision NOT NULL,
    geometry text NOT NULL)`);
  // Process one source geometry at a time. Keep only name/hierarchy data in memory.
  for await (const { path, bytes } of files) {
    digest.update(path + '\0');
    digest.update(bytes);
    digest.update('\0');
    const feature = JSON.parse(bytes.toString('utf8'));
    const place = readPlace(feature);
    if (!place) continue;
    if (places.has(place.id)) throw new Error('Duplicate WOF ID ' + place.id);
    places.set(place.id, place);
    if (
      includeBoundaries &&
      ADMIN_PLACETYPES.has(place.placetype) &&
      ['Polygon', 'MultiPolygon'].includes(feature.geometry?.type)
    ) {
      const prepared = prepareBoundary(feature.geometry);
      if (prepared) {
        await sql.query(`INSERT INTO ${schema}.boundary VALUES ($1, $2, $3, $4, $5, $6)`, [
          place.id,
          ...prepared.bbox,
          JSON.stringify(prepared.geometry),
        ]);
        boundaryRecords++;
      } else boundarySkipped++;
    }
  }
  if (!places.size) throw new Error('Empty WOF Vietnam extract');
  const sha256 = digest.digest('hex');
  await sql.query(`INSERT INTO ${schema}.snapshot VALUES ($1, $2, $3, $4)`, [
    date,
    sha256,
    revision,
    places.size,
  ]);
  function placeRow(place) {
    const hierarchies = place.hierarchies.map((chain) =>
      chain
        .map((id) => places.get(id))
        .filter(Boolean)
        .map(({ id, name, names, placetype }) => ({ id, name, names, placetype })),
    );
    return [
      place.id,
      place.name,
      place.placetype,
      place.lifecycle,
      JSON.stringify(hierarchies),
      place.lat,
      place.lon,
      place.coordinateKind,
      place.geometrySource,
    ];
  }
  // The hierarchies repeat the names of every parent: build them in small batches.
  const all = [...places.values()];
  for (let i = 0; i < all.length; i += 500) {
    await insertRows(
      sql,
      schema + '.place',
      {
        id: 'bigint',
        name: 'text',
        placetype: 'text',
        lifecycle: 'text',
        hierarchies: 'text',
        lat: 'float8',
        lon: 'float8',
        coordinate_kind: 'text',
        geometry_source: 'text',
      },
      all.slice(i, i + 500).map(placeRow),
    );
  }
  const aliases = new Map();
  for (const place of all) {
    for (const name of place.names) {
      const { folded, exact } = key(name);
      if (folded) {
        aliases.set(JSON.stringify([folded, exact, place.id]), [folded, exact, place.id]);
      }
    }
  }
  await insertRows(sql, schema + '.alias', { folded: 'text', exact: 'text', place_id: 'bigint' }, [
    ...aliases.values(),
  ]);
  return {
    records: places.size,
    date,
    revision,
    sha256,
    ...(includeBoundaries && { boundaryRecords, boundarySkipped }),
  };
}

async function sourceRevision(source) {
  try {
    const top = await exec('git', ['-C', source, 'rev-parse', '--show-toplevel'], {
      timeout: 10_000,
    });
    if (resolve(top.stdout.trim()) !== source) return null;
    const result = await exec('git', ['-C', source, 'rev-parse', 'HEAD'], { timeout: 10_000 });
    const dirty = await exec('git', ['-C', source, 'status', '--porcelain'], {
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    });
    return dirty.stdout.trim() ? null : result.stdout.trim();
  } catch {
    /* Local data export may not be a Git checkout. */
    return null;
  }
}

async function clone(url, target) {
  try {
    await exec('git', ['clone', '--depth', '1', '--no-tags', '--', url, target], {
      timeout: 600_000,
      maxBuffer: 1024 * 1024,
      // Fail instead of waiting for a user name.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  } catch (error) {
    const reason = error.killed ? 'timed out' : (error.stderr?.trim().split('\n').at(-1) ?? '');
    throw new DownloadError('WOF_REPO_URL: git clone failed: ' + (reason || error.code));
  }
}

async function requireDirectory(path) {
  const found = await stat(path).catch(() => null);
  if (!found?.isDirectory())
    throw new DownloadError(`WOF_REPO_URL: ${path} is neither a .zip file nor a directory`);
}

// WOF_REPO_URL is the ZIP of the repository (URL or file), a Git repository to clone, or a
// directory holding data/, read like --source.
export async function loadWof({ localSource, includeBoundaries }, publishIndex) {
  const { url, path } = localSource ? { path: localSource } : sourceAddress('WOF_REPO_URL');
  if (!localSource) console.log('Downloading Who’s On First Vietnam administrative records...');
  if (!localSource && /\.zip$/i.test(path ?? url.split(/[?#]/)[0])) {
    const { files, revision } = readWofArchive(await readSource('WOF_REPO_URL', 600_000));
    const result = await publishIndex((sql, schema) =>
      buildWof(sql, schema, files(), revision, { includeBoundaries }),
    );
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  if (path && !localSource) await requireDirectory(path);
  const temp = path ? null : await mkdtemp(join(tmpdir(), 'drs-wof-'));
  const source = path ? resolve(path) : join(temp, 'repo');
  try {
    if (temp) await clone(url, source);
    const revision = await sourceRevision(source);
    const result = await publishIndex((sql, schema) =>
      buildWof(sql, schema, source, revision, { includeBoundaries }),
    );
    console.log(JSON.stringify(result, null, 2));
    return result;
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}
