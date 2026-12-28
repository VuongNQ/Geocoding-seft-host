import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import {
  haversineMeters,
  validateDataset,
  runBenchmark,
} from '../../scripts/benchmark-geocode.mjs';

const baseRow = (expected) => ({ address: 'synthetic-address', expected });
const result = (status, candidates, suggested = null, extra = {}) => ({
  status,
  candidates,
  suggested,
  mode: 'nominatim',
  coordinateKind: 'osm_representative',
  routingEligible: false,
  searchStatus: 'complete',
  attempts: [{}],
  ...extra,
});
const candidate = (matchLevel, lat, lon) => ({
  matchLevel,
  lat,
  lon,
  label: 'do-not-log-this-label',
});

async function mockServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return 'http://127.0.0.1:' + server.address().port;
}
async function readAddress(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return JSON.parse(body).address;
}

test('Haversine is measured in metres and handles antimeridian and invalid coordinates', () => {
  assert.equal(haversineMeters(1, 2, 1, 2), 0);
  assert.ok(Math.abs(haversineMeters(0, 0, 0, 1) - 111195) < 1);
  assert.ok(Math.abs(haversineMeters(0, 179.9, 0, -179.9) - 22239) < 1);
  assert.throws(() => haversineMeters(91, 0, 0, 0), /Invalid coordinate/);
  assert.throws(() => haversineMeters('1', 0, 0, 0), /Invalid coordinate/);
});

test('validates independent label shape without echoing addresses', () => {
  assert.deepEqual(
    validateDataset([
      baseRow({
        matchLevel: ['address', 'building'],
        lat: 0,
        lon: 0,
        status: 'candidate',
        routingEligible: false,
      }),
    ]),
    [
      baseRow({
        matchLevel: ['address', 'building'],
        lat: 0,
        lon: 0,
        status: 'candidate',
        routingEligible: false,
      }),
    ],
  );
  assert.throws(() => validateDataset([]), /non-empty/);
  for (const expected of [
    {},
    { matchLevel: [] },
    { matchLevel: 1 },
    { matchLevel: ['address', null] },
    { lat: 10 },
    { lat: '10', lon: 106 },
    { lat: 10, lon: 181 },
    { lon: 106 },
    { matchLevel: null, lat: 10, lon: 106 },
    { maxDistanceMeters: 5 },
    { lat: 10, lon: 106, maxDistanceMeters: -5 },
    { status: 'unknown' },
    { routingEligible: 'false' },
    { matchLevel: 'village', rawAddress: 'private-address' },
  ]) {
    assert.throws(
      () => validateDataset([baseRow(expected)]),
      (error) => {
        assert.match(error.message, /Invalid dataset row 1/);
        assert.doesNotMatch(error.message, /synthetic-address|private-address/);
        return true;
      },
    );
  }
});

test('reports separate top-candidate and suggested accuracy, coverage and distance without raw PII', async (t) => {
  const labels = [
    {
      matchLevel: 'address',
      lat: 10,
      lon: 106,
      maxDistanceMeters: 30,
      status: 'candidate',
      routingEligible: false,
    },
    {
      matchLevel: ['address', 'building'],
      lat: 10,
      lon: 106,
      status: 'needs_review',
      routingEligible: false,
    },
    { matchLevel: null, status: 'unresolved', routingEligible: false },
    { matchLevel: 'village', lat: 10, lon: 106 },
    { matchLevel: 'address' },
    { matchLevel: 'address' },
  ];
  const rows = labels.map((expected, index) => ({
    address: 'private-address-' + (index + 1),
    expected,
  }));
  const correct = candidate('address', 10, 106);
  const wrong = candidate('building', 10.1, 106);
  const farStreet = candidate('street', 10.1, 106);
  const syntheticVillage = candidate('village', 10, 106);
  const responses = [
    result('candidate', [correct, wrong], wrong),
    result('needs_review', [farStreet], null, { searchStatus: 'partial', attempts: [{}, {}] }),
    result('unresolved', []),
    result('candidate', [syntheticVillage], syntheticVillage, {
      mode: 'fixture',
      coordinateKind: 'synthetic',
    }),
  ];
  const calls = [];
  let active = 0,
    peakActive = 0;
  const url = await mockServer(t, async (req, res) => {
    calls.push({ path: req.url, method: req.method, address: await readAddress(req) });
    const i = calls.length - 1;
    active++;
    peakActive = Math.max(peakActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    res.setHeader('Content-Type', 'application/json');
    if (i === 4) {
      res.writeHead(503);
      res.end('never log this raw private-address');
    } else if (i === 5) res.end('not json: private-address');
    else res.end(JSON.stringify(responses[i]));
    active--;
  });
  const report = await runBenchmark(rows, { url });
  assert.equal(peakActive, 1);
  assert.deepEqual(
    calls.map((c) => c.address),
    rows.map((r) => r.address),
  );
  assert.ok(calls.every((c) => c.path === '/api/geocode/raw' && c.method === 'POST'));
  assert.equal(report.rows, 6);
  assert.equal(report.successfulRows, 4);
  assert.equal(report.failedRows, 2);
  assert.deepEqual(report.statuses, { candidate: 2, needs_review: 1, unresolved: 1 });
  assert.deepEqual(report.errors, { http_503: 1, invalid_response: 1 });
  assert.deepEqual(report.modes, { nominatim: 3, fixture: 1, other: 0 });
  assert.deepEqual(report.searchCompletion, { complete: 3, partial: 1, other: 0 });
  assert.deepEqual(report.datasetLabels, { matchLevel: 6, lat: 3, status: 3, routingEligible: 3 });
  assert.equal(report.routingEligibleRows, 0);
  assert.deepEqual(report.expectedStatus, { labeledRows: 3, correctRows: 3, accuracy: 1 });
  assert.deepEqual(report.expectedRouting, { labeledRows: 3, correctRows: 3, accuracy: 1 });
  const top = report.topCandidate,
    suggested = report.suggested;
  assert.equal(top.coverage, 0.5);
  assert.equal(top.coverageOnSuccess, 0.75);
  assert.equal(suggested.coverage, 0.3333);
  assert.equal(top.exactAddressReturned, 1);
  assert.equal(suggested.exactAddressReturned, 0);
  assert.deepEqual(top.matchLevel, {
    labeledRows: 4,
    correctRows: 3,
    predictionRows: 3,
    correctPredictions: 2,
    accuracy: 0.75,
    precision: 0.6667,
    coverage: 0.75,
  });
  assert.deepEqual(suggested.matchLevel, {
    labeledRows: 4,
    correctRows: 2,
    predictionRows: 2,
    correctPredictions: 1,
    accuracy: 0.5,
    precision: 0.5,
    coverage: 0.5,
  });
  assert.equal(top.distance.labeledRows, 3);
  assert.equal(top.distance.excludedSyntheticRows, 1);
  assert.equal(top.distance.evaluatedRows, 2);
  assert.equal(top.distance.measuredRows, 2);
  assert.equal(top.distance.withinThresholdRows, 1);
  assert.equal(top.distance.withinThresholdAccuracy, 0.5);
  assert.equal(top.distance.p50Meters, 0);
  assert.ok(top.distance.p95Meters > 10000);
  assert.equal(suggested.distance.measuredRows, 1);
  assert.equal(suggested.distance.coverage, 0.5);
  assert.equal(suggested.distance.withinThresholdRows, 0);
  assert.equal(top.compositeQuality.labeledRows, 3);
  assert.equal(top.compositeQuality.correctRows, 2);
  assert.equal(top.compositeQuality.precision, 0.5);
  assert.equal(suggested.compositeQuality.correctRows, 1);
  assert.equal(report.queryAttempts.p95, 2);
  assert.ok(report.latencyMs.p95 >= report.latencyMs.p50);
  assert.ok(report.latencyMs.successfulP50 > 0);
  assert.doesNotMatch(JSON.stringify(report), /private-address|do-not-log-this-label|"lat":10\.1/);
});

test('per-row threshold overrides default and candidate-level synthetic coordinates are excluded', async (t) => {
  const near = candidate('address', 10.0005, 106);
  let call = 0;
  const url = await mockServer(t, (req, res) => {
    assert.equal(req.url, '/prefix/api/geocode/raw');
    const selected = ++call === 3 ? { ...near, coordinateKind: 'synthetic' } : near;
    res.end(JSON.stringify(result('candidate', [selected], selected)));
  });
  const report = await runBenchmark(
    [
      baseRow({ lat: 10, lon: 106, maxDistanceMeters: 30 }),
      baseRow({ lat: 10, lon: 106 }),
      baseRow({ lat: 10, lon: 106 }),
    ],
    { url: url + '/prefix/api/geocode/', thresholdMeters: 100 },
  );
  assert.equal(report.suggested.distance.measuredRows, 2);
  assert.equal(report.suggested.distance.excludedSyntheticRows, 1);
  assert.equal(report.suggested.distance.withinThresholdRows, 1);
  assert.equal(report.suggested.distance.withinThresholdAccuracy, 0.5);
  assert.equal(report.suggested.matchLevel.accuracy, null);
  assert.equal(report.suggested.compositeQuality.accuracy, 0.5);
});

test('bounds requests, avoids retrying or following redirects, reports timeout and validation errors', async (t) => {
  let requests = 0;
  const url = await mockServer(t, (req, res) => {
    requests++;
    if (req.url === '/api/geocode/raw' && requests === 1) return; // Intentionally never respond.
    res.writeHead(302, { Location: '/forbidden' });
    res.end();
  });
  const row = baseRow({ matchLevel: 'address' });
  const timeout = await runBenchmark([row], { url, timeoutMs: 50 });
  assert.equal(timeout.failedRows, 1);
  assert.deepEqual(timeout.errors, { timeout: 1 });
  assert.equal(timeout.latencyMs.successfulP50, null);
  assert.equal(timeout.suggested.matchLevel.precision, null);
  const redirected = await runBenchmark([row], { url });
  assert.deepEqual(redirected.errors, { api_unavailable: 1 });
  assert.equal(requests, 2);
  await assert.rejects(runBenchmark([row], { url, timeoutMs: -1 }), /timeout-ms/);
  await assert.rejects(runBenchmark([row], { url, thresholdMeters: 0 }), /threshold/);
  await assert.rejects(runBenchmark([row], { url: 'http://user:secret@localhost' }), /credentials/);
});
