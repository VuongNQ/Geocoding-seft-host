import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { mode } from '../src/config.mjs';
import { GIS, GIS_DB, readSnapshot } from '../src/vn-polygon.mjs';
import { prepareBoundary } from '../src/wof-boundary.mjs';

const archiveUrl =
  'https://raw.githubusercontent.com/thanglequoc/vietnamese-provinces-database/' +
  GIS.revision +
  '/json/vn_provinces_wards_geojson.zip';
// SHA-256 of sorted "ma_tinh/ma_xa" pairs joined with LF (no trailing LF)
// from xa.csv at HuyChuong/vietnam-administrative-units@17bc7dd, as in import-admin.
const catalogDigest = '161f35f9853f6808fa5d0dd74691b5739d59809a3ca9831c633f31938f61e4a1';
const hash = (data) => createHash('sha256').update(data).digest('hex');

async function download() {
  const response = await fetch(archiveUrl, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error('Vietnam GIS download failed: HTTP ' + response.status);
  return Buffer.from(await response.arrayBuffer());
}

export function indexAreas(db, entries) {
  db.exec(`CREATE TABLE snapshot(version TEXT, revision TEXT, date TEXT, sha256 TEXT, provinces INTEGER, wards INTEGER);
    CREATE TABLE area(id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      province_code TEXT NOT NULL REFERENCES area(code) DEFERRABLE INITIALLY DEFERRED, geometry TEXT NOT NULL);
    CREATE VIRTUAL TABLE bbox USING rtree(id,min_lon,max_lon,min_lat,max_lat);`);
  const add = db.prepare('INSERT INTO area(code,name,province_code,geometry) VALUES(?,?,?,?)');
  const index = db.prepare('INSERT INTO bbox VALUES(?,?,?,?,?)');
  let provinces = 0;
  const pairs = [];
  // Inflate a single GeoJSON at a time. Never extract ZIP paths to disk.
  for (const entry of entries) {
    const path = entry.entryName;
    const match = /^geojson\/(\d{2})_[^/]+\/(wards\/)?(\d+)_[^/]+\.geojson$/.exec(path);
    if (!match || entry.isDirectory) throw new Error('Unexpected GIS entry: ' + path);
    const [, province, ward, code] = match;
    const data = JSON.parse(entry.getData().toString('utf8'));
    const feature = data.features?.[0];
    if (
      data.type !== 'FeatureCollection' ||
      data.features?.length !== 1 ||
      feature?.type !== 'Feature' ||
      feature.id !== code ||
      feature.properties?.code !== code ||
      typeof feature.properties.fullName !== 'string' ||
      !feature.properties.fullName.trim() ||
      (ward ? code.length !== 5 : code !== province)
    )
      throw new Error('Invalid GIS feature: ' + path);
    const shape = prepareBoundary(feature.geometry);
    if (!shape) throw new Error('Invalid GIS geometry: ' + path);
    const [west, south, east, north] = shape.bbox;
    const { lastInsertRowid } = add.run(
      code,
      feature.properties.fullName,
      province,
      JSON.stringify(shape.geometry),
    );
    index.run(lastInsertRowid, west, east, south, north);
    if (ward) pairs.push(province + '/' + code);
    else provinces++;
  }
  return { provinces, wards: pairs.length, codes: hash(pairs.sort().join('\n')) };
}

async function build(file, archive) {
  if (hash(archive) !== GIS.sha256) throw new Error('Vietnam GIS v5.2.0 ZIP checksum mismatch');
  const { default: AdmZip } = await import('adm-zip');
  const zip = new AdmZip(archive);
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys=ON; BEGIN');
    const result = indexAreas(db, zip.getEntries());
    if (
      result.provinces !== GIS.provinces ||
      result.wards !== GIS.wards ||
      result.codes !== catalogDigest
    )
      throw new Error('GIS release does not match the DRS administrative catalog');
    db.prepare('INSERT INTO snapshot VALUES (?,?,?,?,?,?)').run(
      GIS.version,
      GIS.revision,
      GIS.date,
      GIS.sha256,
      result.provinces,
      result.wards,
    );
    db.exec('COMMIT');
    if (
      db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      db.prepare("SELECT rtreecheck('bbox') AS result").get().result !== 'ok'
    )
      throw new Error('GIS integrity check failed');
  } finally {
    db.close();
  }
}

function inspect(path) {
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const snapshot = readSnapshot(db);
    db.prepare('SELECT name,province_code,geometry FROM area LIMIT 1').get();
    return snapshot;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function importVnPolygon({
  output = GIS_DB,
  zip,
  enabled = true,
  force = false,
} = {}) {
  if (!enabled && !force) return { status: 'disabled' };
  const destination = resolve(output);
  if (!force && inspect(destination)) return { status: 'reused', ...GIS };
  const archive = zip ? await readFile(zip) : await download();
  await mkdir(dirname(destination), { recursive: true });
  const stage = await mkdtemp(join(dirname(destination), '.vn-polygon-'));
  const file = join(stage, 'vn-boundaries.sqlite');
  try {
    await build(file, archive);
    if (!inspect(file)) throw new Error('GIS index is not ready');
    await chmod(file, 0o644);
    await rename(file, destination);
    return { status: 'published', ...GIS };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      zip: { type: 'string' },
      output: { type: 'string' },
      force: { type: 'boolean' },
      init: { type: 'boolean' },
    },
  });
  const selected = mode(process.env, 'VN_POLYGON_MODE', ['off', 'observe', 'apply'], 'apply');
  const enabled = !values.init || selected !== 'off';
  importVnPolygon({
    output: values.output,
    zip: values.zip || process.env.VN_POLYGON_ZIP,
    enabled,
    force: values.force || Boolean(values.zip),
  })
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error('Vietnam GIS initialization failed:', error.message);
      // Optional observer: an offline first boot must not prevent normal geocoding.
      if (!values.init || values.force || values.zip) process.exitCode = 1;
    });
}
