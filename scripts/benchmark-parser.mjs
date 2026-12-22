import { readFile } from 'node:fs/promises';
import { createAddressParser } from '../src/address-parser.mjs';
import { normalizeAddress } from '../src/geocode.mjs';

const path = process.argv[2] ?? 'examples/parser-benchmark.json';
const rows = JSON.parse(await readFile(path, 'utf8'));
if (!Array.isArray(rows) || !rows.length || rows.some(row => typeof row.address !== 'string' ||
    !row.expected || typeof row.expected !== 'object' || !Object.keys(row.expected).length)) {
  throw new Error('Expected a non-empty array of {address, expected} objects');
}
const canonical = value => typeof value === 'string' ? value.normalize('NFC').trim().toLowerCase() : value;
const percentile = (values, p) => values.toSorted((a,b) => a-b)[Math.max(0, Math.ceil(p * values.length) - 1)];
const modes = process.env.LIBPOSTAL_URL ? ['rules', 'hybrid'] : ['rules'];
for (const mode of modes) {
  const policy = process.env.LIBPOSTAL_POLICY ?? 'conditional';
  let libpostalCalls = 0;
  const parser = createAddressParser({ mode, policy, url: process.env.LIBPOSTAL_URL,
    fetcher: (...args) => { libpostalCalls++; return fetch(...args); } });
  const fields = {};
  const status = {};
  const timings = [];
  let exact = 0;
  for (const row of rows) {
    const parsed = await parser.parse(normalizeAddress(row.address).normalized);
    timings.push(parsed.durationMs);
    status[parsed.modelStatus] = (status[parsed.modelStatus] ?? 0) + 1;
    let all = true;
    for (const [field, expected] of Object.entries(row.expected)) {
      const score = fields[field] ??= { correct: 0, total: 0 };
      score.total++;
      const match = canonical(parsed.components[field]) === canonical(expected);
      if (match) score.correct++; else all = false;
    }
    if (all) exact++;
  }
  console.log(JSON.stringify({ mode, policy, libpostalCalls, rows: rows.length, exact, fields, modelStatus: status,
    p50Ms: percentile(timings, .5), p95Ms: percentile(timings, .95) }, null, 2));
  if (mode === 'hybrid' && (status.unavailable ?? 0) > 0) process.exitCode = 1;
}
