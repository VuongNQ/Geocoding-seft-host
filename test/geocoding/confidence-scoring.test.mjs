import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scoreCandidate,
  chooseCandidate,
} from '../../src/modules/geocoding/confidence-scoring.mjs';
import { compareCandidates } from '../../src/modules/geocoding/candidate-validation.mjs';
import { geocode } from '../../src/modules/geocoding/geocode.mjs';
import { readConfig } from '../../src/modules/shared/config.mjs';

const plan = { parsed: { components: { ward: 'Phường Mẫu', city: 'Tỉnh Mẫu' } } };
const base = {
  label: '12 Đường Mẫu',
  lat: 10,
  lon: 106,
  osmType: 'node',
  osmId: 1,
  detailMatches: true,
  administrativeMatch: true,
  matchLevel: 'address',
  precision: 'exact_address',
  validation: {
    house: { expected: '12', status: 'match' },
    road: { expected: 'Mẫu', status: 'match' },
    administration: { status: 'match' },
  },
  routingEligible: false,
};
const independent = { status: 'exact', candidates: [{ lat: 10, lon: 106 }] };
const a = scoreCandidate(base, plan, independent);
const b = scoreCandidate({ ...base, osmId: 2, lat: 11 }, plan, independent);

test('confidence uses requested components and only corroborates verified exact local points', () => {
  assert.equal(a.confidenceScore, 100);
  assert.equal(b.confidenceScore, 94);
  assert.equal(a.confidenceBreakdown.availableWeight, 90);
  assert.equal(
    scoreCandidate(base, plan, { ...independent, status: 'ambiguous' }).confidenceScore,
    94,
  );
  const wrong = scoreCandidate(
    { ...base, validation: { ...base.validation, house: { expected: '12', status: 'mismatch' } } },
    plan,
  );
  assert.ok(wrong.confidenceScore < b.confidenceScore);
});

test('strict evidence, score threshold and margin are independent safety checks', () => {
  assert.equal(chooseCandidate([a, b]).suggested, null);
  assert.equal(chooseCandidate([a, b]).selection.reason, 'ambiguous_score_margin');
  assert.equal(chooseCandidate([a, b], { minMargin: 5 }).suggested, a);
  assert.equal(chooseCandidate([a, b], { minMargin: 5 }).selection.margin, 6);
  assert.equal(chooseCandidate([b], { minScore: 95 }).selection.reason, 'below_min_score');
  assert.equal(chooseCandidate([a], { searchStatus: 'partial' }).suggested, null);
  for (const candidate of [
    { ...a, reviewOnly: true },
    { ...a, administrativeMatch: false },
    { ...a, detailMatches: false },
    { ...a, matchLevel: 'street' },
  ]) {
    assert.equal(chooseCandidate([candidate], { minScore: 1, minMargin: 1 }).suggested, null);
  }
  assert.equal(chooseCandidate([a], { mode: 'off' }).suggested, a);
  assert.equal(chooseCandidate([a, b], { mode: 'off' }).suggested, null);
  assert.equal(
    chooseCandidate([a, { ...a, queryKind: 'second_attempt' }]).selection.eligibleCount,
    1,
  );
  assert.equal(
    chooseCandidate([a, { ...a, osmId: 3, lat: 12 }]).selection.reason,
    'ambiguous_score_margin',
  );
});

test('verified partial named rural locality ranks ahead of generic area but is not suggested', () => {
  const village = {
    ...base,
    matchLevel: 'village',
    detailMatches: false,
    confidenceScore: 60,
    validation: { locality: { status: 'partial', namedObjectMatch: true } },
  };
  const area = { ...base, matchLevel: 'area', detailMatches: false, confidenceScore: 90 };
  assert.equal([area, village].sort(compareCandidates)[0], village);
  assert.equal(chooseCandidate([village, area]).suggested, null);
});

test('geocode integrates candidate scores and can disable scoring; fixtures cannot corroborate real points', async () => {
  const raw = {
    lat: '10.1',
    lon: '106.1',
    name: '12',
    display_name: '12 Đường Mẫu',
    osm_type: 'node',
    osm_id: 1,
    addresstype: 'house',
    address: {
      country_code: 'vn',
      house_number: '12',
      road: 'Mẫu',
      ward: 'Phường Mẫu',
      state: 'Tỉnh Mẫu',
    },
  };
  const provider = {
    mode: 'fixture',
    search: async () => [raw, { ...raw, osm_id: 2, lat: '10.2' }],
  };
  const address = '12 Đường Mẫu, Phường Mẫu, Tỉnh Mẫu';
  const result = await geocode(address, provider, null, undefined, null, {
    localPoints: { lookup: () => ({ status: 'exact', candidates: [{ lat: 10.1, lon: 106.1 }] }) },
  });
  assert.equal(result.selection.eligibleCount, 2);
  assert.equal(result.selection.reason, 'ambiguous_score_margin');
  assert.equal(result.suggested, null);
  assert.equal(result.routingEligible, false);
  const off = await geocode(address, provider, null, undefined, null, { confidenceScoring: 'off' });
  assert.equal(off.selection, undefined);
  assert.equal(off.candidates[0].confidenceScore, undefined);
  assert.equal(off.suggested, null);
});

test('runtime configuration validates modes and thresholds', () => {
  assert.equal(readConfig({}).confidenceMinScore, 80);
  assert.equal(readConfig({}).confidenceMinMargin, 10);
  assert.equal(readConfig({}).addressConfirmation, 'off');
  assert.throws(() => readConfig({ CONFIDENCE_MIN_MARGIN: '0' }), /Invalid CONFIDENCE_MIN_MARGIN/);
  assert.throws(
    () => readConfig({ CONFIDENCE_SCORING_MODE: 'yes' }),
    /Invalid CONFIDENCE_SCORING_MODE/,
  );
  assert.throws(
    () => readConfig({ ADDRESS_CONFIRMATION_MODE: 'yes' }),
    /Invalid ADDRESS_CONFIRMATION_MODE/,
  );
});

test('the response lists candidates by score without changing the evidence-based selection', async () => {
  const address = { country_code: 'vn', ward: 'Phường Mẫu', state: 'Tỉnh Mẫu' };
  const row = (osm_id, extra) => ({
    lat: 10 + osm_id / 10,
    lon: 106,
    name: 'Mẫu',
    display_name: 'Ứng viên ' + osm_id,
    osm_type: 'way',
    osm_id,
    ...extra,
  });
  const provider = {
    mode: 'fixture',
    search: async () => [
      // Same road, but nothing confirms the ward or province.
      row(1, { addresstype: 'road', address: { country_code: 'vn', road: 'Đường Mẫu' } }),
      row(2, { addresstype: 'ward', name: 'Phường Mẫu', address }),
      row(3, { addresstype: 'road', address: { ...address, road: 'Đường Mẫu' } }),
    ],
  };
  const result = await geocode('Đường Mẫu, Phường Mẫu, Tỉnh Mẫu', provider);
  const ids = result.candidates.map((c) => c.osmId);
  const scores = result.candidates.map((c) => c.confidenceScore);
  assert.deepEqual(
    scores,
    scores.toSorted((a, b) => b - a),
  );
  assert.deepEqual(ids, [3, 2, 1]);
  assert.deepEqual(
    result.candidates.toSorted(compareCandidates).map((c) => c.osmId),
    [3, 1, 2],
  );
  assert.equal(result.selection.top.osmId, 3);
});
