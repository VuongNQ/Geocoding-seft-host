import { inputKey } from '../src/modules/address/index.ts';
import { apiKeyHeader } from '../src/modules/auth/index.ts';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const SUCCESS_STATUSES = new Set(['candidate', 'needs_review', 'unresolved']);
const MAX_ROWS = 10000;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (value, key) => Object.hasOwn(value, key);
const isCoordinate = (lat, lon) =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
const isThreshold = (value) => Number.isFinite(value) && value > 0 && value <= 20040000;
const rate = (count, total) => (total ? Number((count / total).toFixed(4)) : null);
const rounded = (value) => Number(value.toFixed(2));

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return rounded(sorted[Math.ceil(p * sorted.length) - 1]);
}

export function haversineMeters(lat1, lon1, lat2, lon2) {
  if (!isCoordinate(lat1, lon1) || !isCoordinate(lat2, lon2)) {
    throw new Error('Invalid coordinate pair');
  }
  const rad = (value) => (value * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 6371008.8 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, a))));
}

export function validateDataset(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_ROWS) {
    throw new Error('Dataset must be a non-empty array of at most ' + MAX_ROWS + ' rows');
  }
  return rows.map((row, index) => {
    const fail = (reason) => {
      throw new Error('Invalid dataset row ' + (index + 1) + ': ' + reason);
    };
    if (
      !isRecord(row) ||
      typeof row.address !== 'string' ||
      !/[\p{L}\p{N}]/u.test(row.address) ||
      row.address.length > 500 ||
      !isRecord(row.expected)
    ) {
      fail(
        'expected {address, expected}; address must contain letters or numbers and be at most 500 characters',
      );
    }
    const e = row.expected;
    const labels = ['matchLevel', 'lat', 'lon', 'maxDistanceMeters', 'status', 'routingEligible'];
    if (Object.keys(e).some((k) => !labels.includes(k))) fail('unsupported expected field');
    if (!['matchLevel', 'lat', 'status', 'routingEligible'].some((k) => has(e, k))) {
      fail('at least one expected label is required');
    }

    if (has(e, 'matchLevel')) {
      const levels = Array.isArray(e.matchLevel) ? e.matchLevel : [e.matchLevel];
      if (
        e.matchLevel !== null &&
        (!levels.length ||
          levels.some((level) => typeof level !== 'string' || !/^[a-z][a-z_]{0,49}$/.test(level)))
      ) {
        fail('matchLevel must be a match-level string, non-empty array of strings, or null');
      }
    }
    const coordinateLabel = has(e, 'lat') || has(e, 'lon');
    if (coordinateLabel && !isCoordinate(e.lat, e.lon))
      fail('valid numeric lat and lon are required together');
    if (coordinateLabel && e.matchLevel === null)
      fail('null matchLevel conflicts with an expected coordinate');
    if (has(e, 'maxDistanceMeters') && (!coordinateLabel || !isThreshold(e.maxDistanceMeters))) {
      fail('maxDistanceMeters requires coordinates and a positive threshold');
    }
    if (has(e, 'status') && !SUCCESS_STATUSES.has(e.status)) fail('invalid expected status');
    if (has(e, 'routingEligible') && typeof e.routingEligible !== 'boolean')
      fail('routingEligible must be boolean');
    return { address: row.address, expected: { ...e } };
  });
}

function endpointUrl(url) {
  const base = new URL(url);
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error(
      'URL must be an HTTP(S) API base URL without credentials, query string, or fragment',
    );
  }
  const prefix = base.pathname.replace(/\/+$/, '').replace(/\/api\/geocode(\/raw)?$/, '');
  base.pathname = prefix + '/api/geocode/raw';
  return base;
}

function validCandidate(candidate) {
  return isRecord(candidate) && typeof candidate.matchLevel === 'string';
}

function validResult(result) {
  return (
    isRecord(result) &&
    SUCCESS_STATUSES.has(result.status) &&
    Array.isArray(result.candidates) &&
    result.candidates.every(validCandidate) &&
    (result.suggested == null || validCandidate(result.suggested)) &&
    typeof result.routingEligible === 'boolean'
  );
}

function createChannel() {
  return {
    returned: 0,
    exactAddressReturned: 0,
    levels: { labeled: 0, correct: 0, predicted: 0, correctPredictions: 0 },
    distance: { labeled: 0, excludedSynthetic: 0, measured: 0, within: 0, values: [] },
    quality: { labeled: 0, correct: 0, predicted: 0, correctPredictions: 0 },
  };
}

function recordCheck(counter, correct, present) {
  counter.labeled++;
  if (correct) counter.correct++;
  if (present) {
    counter.predicted++;
    if (correct) counter.correctPredictions++;
  }
}

function inspectChannel(channel, candidate, expected, isSynthetic, threshold) {
  const present = candidate != null;
  isSynthetic ||= candidate?.coordinateKind === 'synthetic';
  if (present) {
    channel.returned++;
    if (['address', 'exact_address'].includes(candidate.matchLevel)) channel.exactAddressReturned++;
  }
  const levelLabeled = has(expected, 'matchLevel');
  const coordinateLabeled = has(expected, 'lat');
  let levelCorrect = true;
  if (levelLabeled) {
    const acceptable = Array.isArray(expected.matchLevel)
      ? expected.matchLevel
      : [expected.matchLevel];
    levelCorrect =
      expected.matchLevel === null
        ? !present
        : present && acceptable.includes(candidate.matchLevel);
    recordCheck(channel.levels, levelCorrect, present);
  }
  let within = true;
  if (coordinateLabeled) {
    channel.distance.labeled++;
    if (isSynthetic) channel.distance.excludedSynthetic++;
    else {
      within = false;
      if (present && isCoordinate(candidate.lat, candidate.lon)) {
        const d = haversineMeters(candidate.lat, candidate.lon, expected.lat, expected.lon);
        within = d <= (expected.maxDistanceMeters ?? threshold);
        channel.distance.values.push(d);
        channel.distance.measured++;
        if (within) channel.distance.within++;
      }
    }
  }
  // No geographic accuracy claim when synthetic fixture coordinates are present.
  if ((levelLabeled || coordinateLabeled) && !(isSynthetic && coordinateLabeled)) {
    recordCheck(channel.quality, levelCorrect && within, present);
  }
}

function formatCheck(counter) {
  return {
    labeledRows: counter.labeled,
    correctRows: counter.correct,
    predictionRows: counter.predicted,
    correctPredictions: counter.correctPredictions,
    accuracy: rate(counter.correct, counter.labeled),
    precision: rate(counter.correctPredictions, counter.predicted),
    coverage: rate(counter.predicted, counter.labeled),
  };
}

function summarizeChannel(channel, total, success) {
  const d = channel.distance;
  const evaluated = d.labeled - d.excludedSynthetic;
  return {
    returned: channel.returned,
    coverage: rate(channel.returned, total),
    coverageOnSuccess: rate(channel.returned, success),
    exactAddressReturned: channel.exactAddressReturned,
    matchLevel: formatCheck(channel.levels),
    distance: {
      labeledRows: d.labeled,
      excludedSyntheticRows: d.excludedSynthetic,
      evaluatedRows: evaluated,
      measuredRows: d.measured,
      withinThresholdRows: d.within,
      coverage: rate(d.measured, evaluated),
      withinThresholdRate: rate(d.within, d.measured),
      withinThresholdAccuracy: rate(d.within, evaluated),
      p50Meters: percentile(d.values, 0.5),
      p95Meters: percentile(d.values, 0.95),
    },
    compositeQuality: formatCheck(channel.quality),
  };
}

export async function runBenchmark(
  rows,
  { url = 'http://127.0.0.1:3000', thresholdMeters = 100, timeoutMs = 30000 } = {},
) {
  const dataset = validateDataset(rows);
  if (!isThreshold(thresholdMeters))
    throw new Error('threshold must be positive and reasonably bounded');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) {
    throw new Error('timeout-ms must be an integer from 1 to 120000');
  }
  const endpoint = endpointUrl(url);
  const counts = { candidate: 0, needs_review: 0, unresolved: 0 };
  const searchCompletion = { complete: 0, partial: 0, other: 0 };
  const errors = {};
  const modes = { nominatim: 0, fixture: 0, other: 0 };
  const coordinateKinds = { synthetic: 0, osm_representative: 0, other: 0 };
  const channels = { topCandidate: createChannel(), suggested: createChannel() };
  const timings = [],
    successTimings = [],
    attemptCounts = [];
  const expectedStatus = { labeledRows: 0, correctRows: 0 };
  const expectedRouting = { labeledRows: 0, correctRows: 0 };
  let successes = 0,
    routingEligible = 0;
  const cache = { hit: 0, miss: 0, disabled: 0, other: 0 };
  const uniqueAddresses = new Set(dataset.map((row) => inputKey(row.address))).size;
  const addError = (key) => {
    errors[key] = (errors[key] ?? 0) + 1;
  };

  // Sequential on purpose: exercise service capacity without flooding it or retrying a failing row.
  for (const row of dataset) {
    const started = performance.now();
    let outcome = null;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...apiKeyHeader() },
        body: JSON.stringify({ address: row.address }),
        redirect: 'error',
        signal,
      });
      if (!response.ok) {
        addError('http_' + response.status);
        try {
          await response.body?.cancel();
        } catch {
          /* HTTP status is already recorded. */
        }
      } else {
        let result;
        try {
          result = await response.json();
        } catch {
          addError(signal.aborted ? 'timeout' : 'invalid_response');
          continue;
        }
        if (!validResult(result)) addError('invalid_response');
        else {
          outcome = result;
          successes++;
          cache[
            ['hit', 'miss', 'disabled'].includes(result.cache?.status)
              ? result.cache.status
              : 'other'
          ]++;
          counts[result.status]++;
          searchCompletion[
            ['complete', 'partial'].includes(result.searchStatus) ? result.searchStatus : 'other'
          ]++;
          modes[result.mode === 'fixture' || result.mode === 'nominatim' ? result.mode : 'other']++;
          coordinateKinds[
            ['synthetic', 'osm_representative'].includes(result.coordinateKind)
              ? result.coordinateKind
              : 'other'
          ]++;
          if (result.routingEligible) routingEligible++;
          if (Array.isArray(result.attempts)) attemptCounts.push(result.attempts.length);

          const synthetic = result.mode === 'fixture' || result.coordinateKind === 'synthetic';
          inspectChannel(
            channels.topCandidate,
            result.candidates[0] ?? null,
            row.expected,
            synthetic,
            thresholdMeters,
          );
          inspectChannel(
            channels.suggested,
            result.suggested ?? null,
            row.expected,
            synthetic,
            thresholdMeters,
          );
          if (has(row.expected, 'status')) {
            expectedStatus.labeledRows++;
            if (row.expected.status === result.status) expectedStatus.correctRows++;
          }
          if (has(row.expected, 'routingEligible')) {
            expectedRouting.labeledRows++;
            if (row.expected.routingEligible === result.routingEligible)
              expectedRouting.correctRows++;
          }
        }
      }
    } catch {
      addError(signal.aborted ? 'timeout' : 'api_unavailable');
    } finally {
      const elapsed = performance.now() - started;
      timings.push(elapsed);
      if (outcome) successTimings.push(elapsed);
    }
  }

  return {
    rows: dataset.length,
    uniqueAddresses,
    duplicateRows: dataset.length - uniqueAddresses,
    responseCache: cache,
    successfulRows: successes,
    failedRows: dataset.length - successes,
    statuses: counts,
    searchCompletion,
    datasetLabels: Object.fromEntries(
      ['matchLevel', 'lat', 'status', 'routingEligible'].map((key) => [
        key,
        dataset.filter((row) => has(row.expected, key)).length,
      ]),
    ),
    errors,
    modes,
    coordinateKinds,
    routingEligibleRows: routingEligible,
    thresholdMeters,
    expectedStatus: {
      ...expectedStatus,
      accuracy: rate(expectedStatus.correctRows, expectedStatus.labeledRows),
    },
    expectedRouting: {
      ...expectedRouting,
      accuracy: rate(expectedRouting.correctRows, expectedRouting.labeledRows),
    },
    topCandidate: summarizeChannel(channels.topCandidate, dataset.length, successes),
    suggested: summarizeChannel(channels.suggested, dataset.length, successes),
    latencyMs: {
      p50: percentile(timings, 0.5),
      p95: percentile(timings, 0.95),
      successfulP50: percentile(successTimings, 0.5),
      successfulP95: percentile(successTimings, 0.95),
    },
    queryAttempts: {
      measuredRows: attemptCounts.length,
      p50: percentile(attemptCounts, 0.5),
      p95: percentile(attemptCounts, 0.95),
    },
  };
}

const USAGE =
  'Usage: npm run benchmark:geocode -- [dataset.json] [--url http://127.0.0.1:3000] [--threshold-m 100] [--timeout-ms 30000]\n' +
  'Rows: {address, expected:{matchLevel:string|string[]|null, lat?, lon?, maxDistanceMeters?, status?, routingEligible?}}\n' +
  'Use independently verified labels; fixture/synthetic responses do not count toward coordinate accuracy.\n' +
  'Quality metrics cover successful responses only (coverage includes failed requests); a label is not inherently coordinate truth.\n' +
  'Default dataset: examples/geocode-benchmark.json (synthetic smoke-test expectations only).';

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      url: { type: 'string', default: 'http://127.0.0.1:3000' },
      'threshold-m': { type: 'string', default: '100' },
      'timeout-ms': { type: 'string', default: '30000' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (positionals.length > 1) throw new Error(USAGE);
  // Never print JSON parser exceptions (they may contain raw addresses).
  let rows;
  const file = await readFile(positionals[0] ?? 'examples/geocode-benchmark.json', 'utf8');
  try {
    rows = JSON.parse(file.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('Dataset is not valid JSON');
  }
  const result = await runBenchmark(rows, {
    url: values.url,
    thresholdMeters: Number(values['threshold-m']),
    timeoutMs: Number(values['timeout-ms']),
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.failedRows) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
