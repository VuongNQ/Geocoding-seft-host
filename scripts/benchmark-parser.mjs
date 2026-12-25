import { readFile } from 'node:fs/promises';
import { createAddressParser } from '../src/modules/address/index.mjs';
import { normalizeAddress } from '../src/modules/geocoding/index.mjs';

const path = process.argv[2] ?? 'examples/parser-benchmark.json';
const rows = JSON.parse(await readFile(path, 'utf8'));
if (
  !Array.isArray(rows) ||
  !rows.length ||
  rows.some(
    (row) =>
      typeof row.address !== 'string' ||
      !row.expected ||
      typeof row.expected !== 'object' ||
      !Object.keys(row.expected).length,
  )
) {
  throw new Error('Expected a non-empty array of {address, expected} objects');
}
const canonical = (value) =>
  typeof value === 'string' ? value.normalize('NFC').trim().toLowerCase() : value;
const percentile = (values, p) =>
  values.toSorted((a, b) => a - b)[Math.max(0, Math.ceil(p * values.length) - 1)];
const parser = createAddressParser();
const fields = {};
const timings = [];
let exact = 0;
for (const row of rows) {
  const parsed = await parser.parse(normalizeAddress(row.address).normalized);
  timings.push(parsed.durationMs);
  let all = true;
  for (const [field, expected] of Object.entries(row.expected)) {
    const score = (fields[field] ??= { correct: 0, total: 0 });
    score.total++;
    const match = canonical(parsed.components[field]) === canonical(expected);
    if (match) score.correct++;
    else all = false;
  }
  if (all) exact++;
}
console.log(
  JSON.stringify(
    {
      mode: parser.mode,
      rows: rows.length,
      exact,
      fields,
      p50Ms: percentile(timings, 0.5),
      p95Ms: percentile(timings, 0.95),
    },
    null,
    2,
  ),
);
