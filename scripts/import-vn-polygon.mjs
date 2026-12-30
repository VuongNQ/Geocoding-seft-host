import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { mode } from '../src/modules/shared/index.ts';
import { GIS, readSnapshot, prepareBoundary } from '../src/modules/geodata/index.ts';
import { openGeodata, publish, readOrNull } from './geodata-db.mjs';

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

export async function indexAreas(sql, schema, entries) {
  await sql.query(`CREATE TABLE ${schema}.snapshot(version text, revision text, date text,
    sha256 text, provinces integer, wards integer)`);
  await sql.query(`CREATE TABLE ${schema}.area(code text PRIMARY KEY, name text NOT NULL,
    province_code text NOT NULL REFERENCES ${schema}.area(code) DEFERRABLE INITIALLY DEFERRED,
    min_lon double precision NOT NULL, min_lat double precision NOT NULL,
    max_lon double precision NOT NULL, max_lat double precision NOT NULL,
    geometry text NOT NULL)`);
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
    await sql.query(`INSERT INTO ${schema}.area VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [
      code,
      feature.properties.fullName,
      province,
      ...shape.bbox,
      JSON.stringify(shape.geometry),
    ]);
    if (ward) pairs.push(province + '/' + code);
    else provinces++;
  }
  return { provinces, wards: pairs.length, codes: hash(pairs.sort().join('\n')) };
}

async function build(sql, schema, entries) {
  const result = await indexAreas(sql, schema, entries);
  if (
    result.provinces !== GIS.provinces ||
    result.wards !== GIS.wards ||
    result.codes !== catalogDigest
  )
    throw new Error('GIS release does not match the DRS administrative catalog');
  await sql.query(`INSERT INTO ${schema}.snapshot VALUES ($1, $2, $3, $4, $5, $6)`, [
    GIS.version,
    GIS.revision,
    GIS.date,
    GIS.sha256,
    result.provinces,
    result.wards,
  ]);
  if (!(await readSnapshot(sql, schema))) throw new Error('GIS data is not ready');
}

export async function importVnPolygon({ db, zip, force = false }) {
  if (!force && (await readOrNull(() => readSnapshot(db)))) return { status: 'reused', ...GIS };
  const archive = zip ? await readFile(zip) : await download();
  if (hash(archive) !== GIS.sha256) throw new Error('Vietnam GIS v5.2.0 ZIP checksum mismatch');
  const { default: AdmZip } = await import('adm-zip');
  const entries = new AdmZip(archive).getEntries();
  await publish(db, 'vn_polygon', (sql, schema) => build(sql, schema, entries));
  return { status: 'published', ...GIS };
}

async function main(values) {
  const selected = mode(process.env, 'VN_POLYGON_MODE', ['off', 'observe', 'apply'], 'apply');
  const force = values.force || Boolean(values.zip);
  if (values.init && selected === 'off' && !force) return { status: 'disabled' };
  const db = await openGeodata();
  try {
    return await importVnPolygon({ db, zip: values.zip || process.env.VN_POLYGON_ZIP, force });
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      zip: { type: 'string' },
      force: { type: 'boolean' },
      init: { type: 'boolean' },
    },
  });
  main(values)
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error('Vietnam GIS initialization failed:', error.message);
      // Optional observer: an offline first boot must not prevent normal geocoding.
      if (!values.init || values.force || values.zip) process.exitCode = 1;
    });
}
