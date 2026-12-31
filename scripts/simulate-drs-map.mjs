import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { apiKeyHeader } from '../src/modules/auth/index.ts';

// Plays the part of 101-hds-drs-map: sends each batch of addresses to POST /api/geocode, one
// request per address, and compares the statuses with the expected ones.
export const BATCH_SIZE = 20;
const DEFAULT_SCENARIO = 'examples/drs-map-batches.json';
// As _MAX_CONCURRENT_REQUESTS in nominatim_geocoder.py of 101.
const DEFAULT_CONCURRENCY = 8;
// The service itself gives up after 30 s.
const TIMEOUT_MS = 35_000;
const EXPECTED = new Set(['LOCATED', 'NO_GEOCODE', 'HTTP_422']);

export function validateScenario(batches) {
  if (!Array.isArray(batches) || !batches.length) throw new Error('Scenario must be a list');
  for (const { name, items } of batches) {
    if (!name || items?.length !== BATCH_SIZE) {
      throw new Error(`Batch "${name}" must have a name and exactly ${BATCH_SIZE} items`);
    }
    for (const { external_ref: ref, address, expected } of items) {
      if (!ref || typeof address !== 'string' || !EXPECTED.has(expected)) {
        throw new Error(`Invalid item ${ref} in batch "${name}"`);
      }
    }
  }
  return batches;
}

async function send(url, { address, external_ref, address_type }) {
  try {
    const response = await fetch(url.replace(/\/+$/, '') + '/api/geocode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...apiKeyHeader() },
      redirect: 'error',
      body: JSON.stringify({ address, external_ref, address_type }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return { status: 'HTTP_' + response.status };
    const { data } = await response.json();
    if (data?.external_ref !== external_ref) return { status: 'WRONG_REF' };
    return data;
  } catch (error) {
    return { status: error.name === 'TimeoutError' ? 'TIMEOUT' : 'UNREACHABLE' };
  }
}

// The results keep the order of the items.
export async function runBatch(url, items, concurrency = DEFAULT_CONCURRENCY) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      const started = performance.now();
      const response = await send(url, items[index]);
      const ms = Math.round(performance.now() - started);
      const ok = response.status === items[index].expected;
      results[index] = { ...items[index], ok, ms, response };
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

function printBatch(name, results, elapsedMs) {
  console.log(`\n=== ${name} ===`);
  for (const { ok, ms, external_ref: ref, address, expected, response } of results) {
    const { status, location, is_approximate_location: approximate, geocode } = response;
    const place = location
      ? ` ${location.lat.toFixed(5)},${location.lng.toFixed(5)}${approximate ? ' (gần đúng)' : ''}`
      : '';
    const error = geocode?.error_message ? ` [${geocode.error_message}]` : '';
    const shown = address.length > 60 ? address.slice(0, 57) + '...' : address;
    const note = ok ? '' : `  <- mong đợi ${expected}`;
    console.log(
      `${ok ? 'OK ' : 'SAI'} ${ref} ${String(ms).padStart(5)}ms ${status}${place}${error} | ${JSON.stringify(shown)}${note}`,
    );
  }
  const counts = {};
  for (const { response } of results) counts[response.status] = (counts[response.status] ?? 0) + 1;
  const summary = Object.entries(counts).map(([status, count]) => `${status}: ${count}`);
  const slowest = Math.max(...results.map(({ ms }) => ms));
  console.log(`${summary.join(', ')} | cả lượt ${elapsedMs}ms, chậm nhất ${slowest}ms`);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: 'string', default: 'http://127.0.0.1:3000' },
      concurrency: { type: 'string', default: String(DEFAULT_CONCURRENCY) },
      output: { type: 'string' },
    },
  });
  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error('--concurrency must be a positive integer');
  }
  const scenario = JSON.parse(await readFile(positionals[0] ?? DEFAULT_SCENARIO, 'utf8'));
  const report = [];
  for (const { name, items } of validateScenario(scenario)) {
    const started = performance.now();
    const results = await runBatch(values.url, items, concurrency);
    printBatch(name, results, Math.round(performance.now() - started));
    report.push({ name, results });
  }
  // wx: never overwrite earlier results.
  if (values.output) {
    await writeFile(values.output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
  const all = report.flatMap(({ results }) => results);
  const wrong = all.filter(({ ok }) => !ok).length;
  console.log(`\nTổng: ${all.length - wrong}/${all.length} đúng mong đợi, ${wrong} sai lệch`);
  if (wrong) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
