import AdmZip from 'adm-zip';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { key } from '../src/modules/geodata/index.mjs';

const SOURCE = 'https://download.geonames.org/export/dump/VN.zip';
const { values } = parseArgs({
  options: {
    zip: { type: 'string' },
    output: { type: 'string', default: 'data/geonames.sqlite' },
    help: { type: 'boolean' },
  },
});

async function download() {
  console.log('Downloading GeoNames VN.zip...');
  const response = await fetch(SOURCE, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error('GeoNames download failed: HTTP ' + response.status);
  return Buffer.from(await response.arrayBuffer());
}

async function build(archive, destination) {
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

  await mkdir(dirname(destination), { recursive: true });
  const tempDir = await mkdtemp(join(dirname(destination), '.geonames-'));
  const tempPath = join(tempDir, 'index.sqlite');
  try {
    const db = new DatabaseSync(tempPath);
    try {
      db.exec(`
        CREATE TABLE snapshot(date TEXT, sha256 TEXT);
        CREATE TABLE place(id INTEGER PRIMARY KEY, name TEXT, code TEXT, parents TEXT);
        CREATE TABLE alias(folded TEXT, exact TEXT, place_id INTEGER,
                           PRIMARY KEY(folded, exact, place_id)) WITHOUT ROWID;
        BEGIN;
      `);
      db.prepare('INSERT INTO snapshot VALUES (?,?)').run(date, digest);
      const insertPlace = db.prepare('INSERT INTO place VALUES (?,?,?,?)');
      const insertAlias = db.prepare('INSERT OR IGNORE INTO alias VALUES (?,?,?)');
      for (const row of records) {
        const depth = /^ADM[1-4]H?$/u.test(row[7]) ? Number(row[7][3]) - 1 : 4;
        const parents = [];
        for (let level = 1; level <= depth; level++) {
          const names = admin.get(JSON.stringify(row.slice(10, 10 + level))) ?? [];
          if (names.length === 1) parents.push(names[0]);
        }
        const id = Number(row[0]);
        insertPlace.run(id, row[1], row[7], JSON.stringify(parents));
        for (const name of [row[1], row[2], ...row[3].split(',')]) {
          const { exact, folded } = key(name);
          if (folded) insertAlias.run(folded, exact, id);
        }
      }
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    await chmod(tempPath, 0o644);
    await rename(tempPath, destination);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
  console.log(`${records.length} places · snapshot ${date} · SHA-256 ${digest}`);
  console.log('Index ready: ' + destination);
}

if (values.help) {
  console.log('npm run sync:geonames -- [--zip VN.zip] [--output data/geonames.sqlite]');
} else {
  try {
    const archive = values.zip ? await readFile(values.zip) : await download();
    await build(archive, resolve(values.output));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
