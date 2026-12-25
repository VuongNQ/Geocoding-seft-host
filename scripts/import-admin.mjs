import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFile, mkdir, mkdtemp, rename, rm, chmod } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { readCsv } from './batch.mjs';
import { mode } from '../src/modules/shared/index.mjs';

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
export function inspectAdmin(path) {
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const meta = db.prepare('SELECT * FROM snapshot').get();
    const count = db.prepare('SELECT count(*) n FROM mapping').get().n;
    const targets = db.prepare('SELECT count(*) n FROM ward').get().n;
    return meta?.revision === REVISION && count === 10618 && targets === 3321 ? meta : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
export async function importAdmin({
  output = 'data/admin.sqlite',
  local,
  force = false,
  enabled = true,
} = {}) {
  if (!enabled && !force) return { status: 'disabled' };
  const previous = inspectAdmin(output);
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
  const destination = resolve(output);
  await mkdir(dirname(destination), { recursive: true });
  const stage = await mkdtemp(join(dirname(destination), '.admin-init-'));
  const file = join(stage, 'admin.sqlite');
  let db;
  try {
    db = new DatabaseSync(file);
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE snapshot (revision TEXT, date TEXT, sha256 TEXT, source TEXT);
      CREATE TABLE ward (code TEXT PRIMARY KEY, name TEXT NOT NULL, province_code TEXT NOT NULL, province TEXT NOT NULL, resolution TEXT NOT NULL);
      CREATE TABLE mapping (old_code TEXT, old_ward TEXT NOT NULL, old_district TEXT, old_province TEXT,
        new_code TEXT NOT NULL REFERENCES ward(code), scope TEXT NOT NULL, old_alias TEXT);
      CREATE INDEX mapping_old_code ON mapping(old_code);
      CREATE INDEX mapping_new_code ON mapping(new_code);
      BEGIN;
    `);
    const insertWard = db.prepare('INSERT INTO ward VALUES (?,?,?,?,?)');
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
      insertWard.run(row.ma_xa, row.ten, row.ma_tinh, row.ten_tinh, row.nghi_quyet);
      byCode.set(row.ma_xa, row);
    }
    if (new Set(wards.map((r) => r.ma_tinh)).size !== 34) throw new Error('Invalid province count');
    const insert = db.prepare('INSERT INTO mapping VALUES (?,?,?,?,?,?,?)');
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
      insert.run(
        row.ma_xa_cu || null,
        row.ten_xa_cu,
        row.quan_huyen_cu || null,
        row.tinh_cu || null,
        row.ma_xa_moi,
        row.pham_vi,
        row.ten_danh_muc_cu || null,
      );
    }
    const sha = createHash('sha256')
      .update(wardText)
      .update('\0')
      .update(mappingText)
      .digest('hex');
    db.prepare('INSERT INTO snapshot VALUES (?,?,?,?)').run(REVISION, ADMIN_DATE, sha, source);
    db.exec('COMMIT');
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
      throw new Error('Catalog integrity check failed');
    db.close();
    db = null;
    if (!inspectAdmin(file)) throw new Error('Catalog verification failed');
    await chmod(file, 0o644);
    await rename(file, destination);
    return { status: 'published', wards: wards.length, mappings: rows.length, sha256: sha };
  } finally {
    db?.close();
    await rm(stage, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: { output: { type: 'string' }, source: { type: 'string' }, force: { type: 'boolean' } },
  });
  const selected = mode(
    process.env,
    'ADMIN_RESOLVER_MODE',
    ['off', 'legacy', 'observe', 'apply'],
    'legacy',
  );
  importAdmin({
    output: values.output,
    local: values.source || process.env.ADMIN_SOURCE_DIR,
    force: values.force,
    enabled: ['observe', 'apply'].includes(selected),
  })
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
