import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { readCsv } from './batch.mjs';
import { mode } from '../src/modules/shared/index.ts';
import { insertRows, openGeodata, publish, readOrNull } from './geodata-db.mjs';

export const REVISION = '17bc7dd44aa71b1aff671664c6ccb2bd21ed5e32';
const base =
  'https://raw.githubusercontent.com/HuyChuong/vietnam-administrative-units/' + REVISION + '/data/';
const expectedHashes = {
  'xa.csv': '6ab00248124472ea335303a1c7bc8d9da68547f154c9b64af66d0d604919787a',
  'xa-cu-moi.csv': '5274a4282c2bfa57ad61f6984715e848c886b987c8b857f12ce4ac8b5757b930',
};
const normalizedText = (text) => text.replace(/^\uFEFF/u, '').replace(/\r\n/g, '\n');
const source = 'Địa Chỉ Việt (diachiviet.com), CC BY 4.0 — https://diachiviet.com/du-lieu-mo/';
export const ADMIN_DATE = '2026-09-20';
async function csv(text) {
  const result = [];
  let header;
  for await (const row of readCsv([text])) {
    if (!header) {
      header = row;
      continue;
    }
    if (row.length !== header.length) throw new Error('Malformed catalog CSV row');
    result.push(Object.fromEntries(header.map((key, i) => [key, row[i]])));
  }
  return result;
}
async function load(name, local) {
  if (local) return readFile(join(local, name), 'utf8');
  const response = await fetch(base + name, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error('Download failed: ' + name + ' ' + response.status);
  const text = await response.text();
  if (text.length > 10_000_000) throw new Error('Catalog too large');
  return text;
}
export async function inspectAdmin(sql, schema = 'admin') {
  const [meta] = await sql.query(`SELECT revision, date, sha256, source FROM ${schema}.snapshot`);
  const [counts] = await sql.query(`SELECT
    (SELECT count(*) FROM ${schema}.mapping)::int AS mappings,
    (SELECT count(*) FROM ${schema}.ward)::int AS wards`);
  return meta?.revision === REVISION && counts.mappings === 10618 && counts.wards === 3321
    ? meta
    : null;
}
export async function importAdmin({ db, local, force = false }) {
  const previous = await readOrNull(() => inspectAdmin(db));
  if (previous && !force) return { status: 'reused', ...previous };
  const [wardText, mappingText] = await Promise.all([
    load('xa.csv', local),
    load('xa-cu-moi.csv', local),
  ]);
  for (const [name, text] of [
    ['xa.csv', wardText],
    ['xa-cu-moi.csv', mappingText],
  ]) {
    if (createHash('sha256').update(normalizedText(text)).digest('hex') !== expectedHashes[name])
      throw new Error('Catalog checksum mismatch: ' + name);
  }
  const [wards, rows] = await Promise.all([csv(wardText), csv(mappingText)]);
  if (wards.length !== 3321 || rows.length !== 10618) throw new Error('Unexpected catalog counts');
  const byCode = new Map();
  for (const row of wards) {
    if (
      !/^\d{5}$/.test(row.ma_xa) ||
      !/^\d{2}$/.test(row.ma_tinh) ||
      !row.ten ||
      !row.ten_tinh ||
      !row.nghi_quyet
    )
      throw new Error('Invalid current ward');
    byCode.set(row.ma_xa, row);
  }
  if (new Set(wards.map((r) => r.ma_tinh)).size !== 34) throw new Error('Invalid province count');
  const mappings = [];
  for (const row of rows) {
    const target = byCode.get(row.ma_xa_moi);
    if (
      !target ||
      target.ma_tinh !== row.ma_tinh ||
      target.ten !== row.ten_xa_moi ||
      !row.ten_xa_cu ||
      !row.pham_vi ||
      (row.ma_xa_cu && !/^\d{5}$/.test(row.ma_xa_cu))
    )
      throw new Error('Invalid mapping relation');
    mappings.push([
      row.ma_xa_cu || null,
      row.ten_xa_cu,
      row.quan_huyen_cu || null,
      row.tinh_cu || null,
      row.ma_xa_moi,
      row.pham_vi,
      row.ten_danh_muc_cu || null,
    ]);
  }
  const sha = createHash('sha256').update(wardText).update('\0').update(mappingText).digest('hex');
  await publish(db, 'admin', async (sql, schema) => {
    await sql.query(`CREATE TABLE ${schema}.snapshot(revision text, date text, sha256 text,
      source text)`);
    await sql.query(`CREATE TABLE ${schema}.ward(id integer GENERATED ALWAYS AS IDENTITY,
      code text PRIMARY KEY, name text NOT NULL, province_code text NOT NULL,
      province text NOT NULL, resolution text NOT NULL)`);
    // id keeps the order of the source file.
    await sql.query(`CREATE TABLE ${schema}.mapping(id integer GENERATED ALWAYS AS IDENTITY,
      old_code text, old_ward text NOT NULL, old_district text, old_province text,
      new_code text NOT NULL REFERENCES ${schema}.ward(code), scope text NOT NULL,
      old_alias text)`);
    await sql.query(`INSERT INTO ${schema}.snapshot VALUES ($1, $2, $3, $4)`, [
      REVISION,
      ADMIN_DATE,
      sha,
      source,
    ]);
    const text = (...names) => Object.fromEntries(names.map((name) => [name, 'text']));
    await insertRows(
      sql,
      schema + '.ward',
      text('code', 'name', 'province_code', 'province', 'resolution'),
      wards.map((w) => [w.ma_xa, w.ten, w.ma_tinh, w.ten_tinh, w.nghi_quyet]),
    );
    await insertRows(
      sql,
      schema + '.mapping',
      text(
        'old_code',
        'old_ward',
        'old_district',
        'old_province',
        'new_code',
        'scope',
        'old_alias',
      ),
      mappings,
    );
    if (!(await inspectAdmin(sql, schema))) throw new Error('Catalog verification failed');
  });
  return { status: 'published', wards: wards.length, mappings: rows.length, sha256: sha };
}
async function main() {
  const { values } = parseArgs({
    options: { source: { type: 'string' }, force: { type: 'boolean' } },
  });
  const selected = mode(
    process.env,
    'ADMIN_RESOLVER_MODE',
    ['off', 'legacy', 'observe', 'apply'],
    'legacy',
  );
  if (!['observe', 'apply'].includes(selected) && !values.force) return { status: 'disabled' };
  const db = await openGeodata();
  try {
    const local = values.source || process.env.ADMIN_SOURCE_DIR;
    return await importAdmin({ db, local, force: values.force });
  } finally {
    await db.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
