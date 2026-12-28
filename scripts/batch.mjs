import { createReadStream } from 'node:fs';
import { open, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inputKey } from '../src/modules/address/index.ts';
import { mode } from '../src/modules/shared/index.ts';
import { apiKeyHeader } from '../src/modules/auth/index.ts';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const FIELDS = [
  'id',
  'status',
  'reason',
  'mode',
  'coordinate_kind',
  'match_level',
  'lat',
  'lon',
  'candidate_count',
  'routing_eligible',
  'geonames_status',
  'geonames_total',
  'geonames_ids',
  'geonames_term',
  'geonames_parent_fallback',
  'geonames_snapshot',
  'wof_status',
  'wof_total',
  'wof_ids',
  'wof_term',
  'wof_parent_fallback',
  'wof_snapshot',
];

// Parse UTF-8 CSV incrementally, including BOM, quoted commas, escaped quotes and multiline fields.
export async function* readCsv(chunks, delimiter = ',') {
  let row = [],
    field = '',
    state = 'start',
    skipLf = false,
    first = true;
  let hasRecord = false;
  for await (const chunk of chunks) {
    for (const char of chunk) {
      if (first) {
        first = false;
        if (char === '\uFEFF') continue;
      }
      if (skipLf) {
        skipLf = false;
        if (char === '\n') continue;
      }
      if (state === 'quoted') {
        if (char === '"') state = 'closed';
        else field += char;
        continue;
      }
      if (state === 'closed' && char === '"') {
        field += '"';
        state = 'quoted';
        continue;
      }
      if (char === delimiter) {
        row.push(field);
        field = '';
        state = 'start';
        hasRecord = true;
        continue;
      }
      if (char === '\r' || char === '\n') {
        if (hasRecord || row.length || field || state !== 'start') yield [...row, field];
        row = [];
        field = '';
        state = 'start';
        hasRecord = false;
        skipLf = char === '\r';
        continue;
      }
      if (state === 'closed')
        throw new Error('Invalid CSV: unexpected character after closing quote');
      if (char === '"' && state === 'start') {
        state = 'quoted';
        hasRecord = true;
      } else {
        field += char;
        state = 'plain';
        hasRecord = true;
      }
    }
  }
  if (state === 'quoted') throw new Error('Invalid CSV: unterminated quoted field');
  if (hasRecord || row.length || field) yield [...row, field];
}

export function spreadsheetText(value) {
  const text = String(value ?? '');
  return /^[=+\-@]/.test(text.trimStart()) || /^[\t\r\n]/.test(text) ? "'" + text : text;
}

function csvRow(values) {
  return (
    values
      .map((value) => {
        const text = String(value ?? '');
        return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
      })
      .join(',') + '\r\n'
  );
}

async function geocode(endpoint, address) {
  try {
    const response = await fetch(endpoint.replace(/\/+$/, '') + '/api/geocode/raw', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...apiKeyHeader() },
      redirect: 'error',
      body: JSON.stringify({ address }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) return { status: 'error', reason: 'http_' + response.status };
    const result = await response.json();
    if (!result || typeof result.status !== 'string' || !Array.isArray(result.candidates)) {
      return { status: 'error', reason: 'api_unavailable' };
    }
    const observation = result.geonames ?? {};
    const suggestion = result.suggested ?? {};
    const wof = result.whosonfirst ?? {};
    return {
      status: result.status,
      reason: result.reason,
      mode: result.mode,
      coordinate_kind: result.coordinateKind,
      match_level: suggestion.matchLevel,
      lat: suggestion.lat,
      lon: suggestion.lon,
      candidate_count: result.candidates.length,
      routing_eligible: result.routingEligible == null ? '' : String(result.routingEligible),
      geonames_status: observation.status,
      geonames_total: observation.total,
      geonames_ids: (observation.candidates ?? []).map((c) => c.id).join('|'),
      geonames_term: spreadsheetText(observation.term),
      geonames_parent_fallback:
        observation.parentFallback == null ? '' : String(observation.parentFallback),
      geonames_snapshot: observation.snapshot?.sha256,
      wof_status: wof.status,
      wof_total: wof.total,
      wof_ids: (wof.candidates ?? []).map((c) => c.id).join('|'),
      wof_term: spreadsheetText(wof.term),
      wof_parent_fallback: wof.parentFallback == null ? '' : String(wof.parentFallback),
      wof_snapshot: wof.snapshot?.sha256,
    };
  } catch {
    return { status: 'error', reason: 'api_unavailable' };
  }
}

export async function runBatch(input, output, endpoint = 'http://127.0.0.1:3000') {
  const dedup = mode(process.env, 'ADDRESS_DEDUP_MODE', ['off', 'exact'], 'off') === 'exact';
  let jobDir, db;
  const source = createReadStream(input, { encoding: 'utf8' });
  const rows = readCsv(source);
  let destination;
  let errors = 0;
  try {
    const { value: header } = await rows.next();
    const idIndex = header?.lastIndexOf('id') ?? -1;
    const addressIndex = header?.lastIndexOf('address') ?? -1;
    if (idIndex < 0 || addressIndex < 0) throw new Error('CSV must contain id and address columns');
    destination = await open(output, 'wx');
    if (dedup) {
      jobDir = await mkdtemp(join(tmpdir(), 'drs-batch-'));
      db = new DatabaseSync(join(jobDir, 'dedup.sqlite'));
      db.exec('CREATE TABLE result (key TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    }
    await destination.writeFile('\uFEFF' + csvRow(FIELDS));
    for await (const row of rows) {
      const id = spreadsheetText(row[idIndex]);
      const address = (row[addressIndex] ?? '').trim();
      const key = inputKey(address);
      let result;
      if (!id || !address) result = { status: 'error', reason: 'missing_id_or_address' };
      else {
        const hit = db?.prepare('SELECT payload FROM result WHERE key=?').get(key);
        result = hit ? JSON.parse(hit.payload) : await geocode(endpoint, address);
        if (db && !hit && result.status !== 'error' && result.reason !== 'search_incomplete') {
          db.prepare('INSERT INTO result VALUES (?,?)').run(key, JSON.stringify(result));
        }
      }
      await destination.writeFile(
        csvRow(FIELDS.map((field) => (field === 'id' ? id : result[field]))),
      );
      if (result.status === 'error') errors++;
    }
  } finally {
    await rows.return();
    source.destroy();
    await destination?.close();
    db?.close();
    if (jobDir) await rm(jobDir, { recursive: true, force: true });
  }
  return errors;
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      url: { type: 'string', default: 'http://127.0.0.1:3000' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  });
  const usage = 'Usage: npm run batch -- <input.csv> <output.csv> [--url http://127.0.0.1:3000]';
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 2) throw new Error(usage);
  const errors = await runBatch(...positionals, values.url);
  if (errors) {
    console.error('Finished with ' + errors + ' failed row(s). Inspect the output CSV.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
