import AdmZip from 'adm-zip';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { key } from '../src/modules/geodata/index.ts';
import { insertRows } from './geodata-db.mjs';

const SOURCE = 'https://download.geonames.org/export/dump/VN.zip';
async function download() {
  console.log('Downloading GeoNames VN.zip...');
  const response = await fetch(SOURCE, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error('GeoNames download failed: HTTP ' + response.status);
  return Buffer.from(await response.arrayBuffer());
}

export async function buildGeonames(sql, schema, archive) {
  const digest = createHash('sha256').update(archive).digest('hex');
  const zip = new AdmZip(archive);
  const entry = zip.getEntry('VN.txt');
  if (!entry || entry.isDirectory) throw new Error('Archive does not contain VN.txt');
  const time = entry.header.time;
  const date = [time.getFullYear(), time.getMonth() + 1, time.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
  const records = [];
  for (const line of new TextDecoder('utf-8', { fatal: true })
    .decode(entry.getData())
    .split(/\r?\n/u)) {
    if (!line) continue;
    const row = line.split('\t');
    if (row.length !== 19 || !/^\d+$/u.test(row[0])) throw new Error('Invalid GeoNames record');
    if (row[8] === 'VN' && ['A', 'P'].includes(row[6])) records.push(row);
  }
  if (!records.length) throw new Error('Empty VN administrative / populated place extract');

  const admin = new Map();
  for (const row of records) {
    if (!/^ADM[1-4]$/u.test(row[7])) continue;
    const level = Number(row[7][3]);
    const path = row.slice(10, 10 + level);
    if (!path.at(-1)) continue;
    const id = JSON.stringify(path);
    const names = admin.get(id) ?? [];
    names.push(row[1]);
    admin.set(id, names);
  }

  const places = [],
    aliases = new Map();
  for (const row of records) {
    const depth = /^ADM[1-4]H?$/u.test(row[7]) ? Number(row[7][3]) - 1 : 4;
    const parents = [];
    for (let level = 1; level <= depth; level++) {
      const names = admin.get(JSON.stringify(row.slice(10, 10 + level))) ?? [];
      if (names.length === 1) parents.push(names[0]);
    }
    const id = Number(row[0]);
    places.push([id, row[1], row[7], JSON.stringify(parents)]);
    for (const name of [row[1], row[2], ...row[3].split(',')]) {
      const { exact, folded } = key(name);
      if (folded) aliases.set(JSON.stringify([folded, exact, id]), [folded, exact, id]);
    }
  }
  await sql.query(`CREATE TABLE ${schema}.snapshot(date text NOT NULL, sha256 text NOT NULL)`);
  await sql.query(`CREATE TABLE ${schema}.place(id bigint PRIMARY KEY, name text NOT NULL,
    code text NOT NULL, parents text NOT NULL)`);
  await sql.query(`CREATE TABLE ${schema}.alias(folded text, exact text, place_id bigint,
    PRIMARY KEY (folded, exact, place_id))`);
  await sql.query(`INSERT INTO ${schema}.snapshot VALUES ($1, $2)`, [date, digest]);
  await insertRows(
    sql,
    schema + '.place',
    { id: 'bigint', name: 'text', code: 'text', parents: 'text' },
    places,
  );
  await insertRows(sql, schema + '.alias', { folded: 'text', exact: 'text', place_id: 'bigint' }, [
    ...aliases.values(),
  ]);
  console.log(`${records.length} places · snapshot ${date} · SHA-256 ${digest}`);
}

// Downloads or reads the archive first, so the import transaction stays short.
export async function loadGeonames({ zip }, publishIndex) {
  const archive = zip ? await readFile(zip) : await download();
  return publishIndex((sql, schema) => buildGeonames(sql, schema, archive));
}
