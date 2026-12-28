import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compactGeocodeResponse } from '../../src/modules/geocoding/geocode-compact.ts';
import { fakeRedis } from '../helpers/fake-redis.mjs';

const raw = '  12/3 Đường Mẫu, Tổ 2, P.1, Q. Mẫu, HCM  ';
const normalizedAddress = '12/3 Đường Mẫu, Tổ 2, phường 1, quận Mẫu, HCM';
const mapping = {
  former: ['Phường 1', 'Quận Mẫu', 'Hồ Chí Minh'],
  current: ['Phường Mẫu', 'Thành phố Hồ Chí Minh'],
};
const selected = {
  lat: 10.1,
  lon: 106.1,
  confidenceScore: 94,
  matchLevel: 'address',
  osmType: 'node',
  osmId: 7,
};
const osmSource = { provider: 'nominatim', dataset: 'openstreetmap' };
const full = {
  mode: 'nominatim',
  normalizedAddress,
  administrativeMapping: mapping,
  administrativeConversion: { status: 'exact', mapping },
  searchStatus: 'complete',
  status: 'candidate',
  coordinateKind: 'osm_representative',
  suggested: selected,
  selection: { mode: 'apply', reason: 'single_verified_candidate' },
  candidates: [{ ...selected, lat: 10.2 }, selected],
  attempts: [{ query: 'debug' }],
};

test('compact output keeps raw input, full detail, updated suffix, and only the scoring-selected point', () => {
  assert.deepEqual(compactGeocodeResponse(raw, full, { adminMode: 'apply' }), {
    rawAddress: raw,
    normalizedAddress,
    updatedAddress: '12/3 Đường Mẫu, Tổ 2, Phường Mẫu, Thành phố Hồ Chí Minh',
    administrativeStatus: 'exact',
    lat: 10.1,
    lon: 106.1,
    confidenceScore: 94,
    matchLevel: 'address',
    coordinateKind: 'osm_representative',
    coordinateSource: { ...osmSource, osmType: 'node', osmId: 7 },
    status: 'candidate',
    reviewCandidate: null,
    reason: 'single_verified_candidate',
    routingEligible: false,
  });
  assert.equal(full.attempts[0].query, 'debug');
  assert.equal(full.candidates[0].lat, 10.2);
});

test('current, legacy, ambiguous, unresolved, observe and disabled administrative states are explicit', () => {
  const current = {
    ...full,
    normalizedAddress: '12/3 Đường Mẫu, phường Mẫu, HCM',
    administrativeMapping: { former: ['phường Mẫu', 'HCM'], current: mapping.current },
    administrativeConversion: { status: 'current' },
  };
  const converted = compactGeocodeResponse(raw, current, { adminMode: 'apply' });
  assert.equal(converted.administrativeStatus, 'current');
  assert.equal(converted.updatedAddress, '12/3 Đường Mẫu, Phường Mẫu, Thành phố Hồ Chí Minh');
  assert.equal(
    compactGeocodeResponse(raw, full, { adminMode: 'legacy' }).administrativeStatus,
    'legacy',
  );
  for (const [mode, status, expected] of [
    ['apply', 'ambiguous', 'ambiguous'],
    ['apply', 'unresolved', 'unresolved'],
    ['observe', 'exact', 'observed_exact'],
    ['off', 'exact', 'disabled'],
  ]) {
    const result = compactGeocodeResponse(
      raw,
      { ...full, administrativeConversion: { status } },
      { adminMode: mode },
    );
    assert.equal(result.updatedAddress, null);
    assert.equal(result.administrativeStatus, expected);
    assert.equal(result.normalizedAddress, normalizedAddress);
  }
  assert.equal(
    compactGeocodeResponse(raw, { ...full, administrativeMapping: null }, { adminMode: 'apply' })
      .updatedAddress,
    null,
  );
});

test('does not promote review coordinates to selected coordinates when scoring did not select', () => {
  for (const reason of ['ambiguous_score_margin', 'below_min_score', 'no_verified_detail']) {
    const response = compactGeocodeResponse(raw, {
      ...full,
      status: 'needs_review',
      suggested: null,
      selection: { mode: 'apply', reason },
    });
    assert.equal(response.status, 'needs_review');
    assert.equal(response.reason, reason);
    assert.equal(response.lat, null);
    assert.equal(response.lon, null);
    assert.equal(response.confidenceScore, null);
  }
  for (const [result, reason] of [
    [{ ...full, selection: undefined }, 'confidence_scoring_disabled'],
    [{ ...full, searchStatus: 'partial' }, 'search_incomplete'],
    [{ ...full, suggested: { ...selected, lat: Infinity } }, 'invalid_selected_candidate'],
  ]) {
    const response = compactGeocodeResponse(raw, result);
    assert.equal(response.lat, null);
    assert.equal(response.lon, null);
    assert.equal(response.reason, reason);
    assert.equal(response.status, 'needs_review');
  }
  const unresolved = compactGeocodeResponse(raw, {
    ...full,
    status: 'unresolved',
    suggested: null,
    selection: { mode: 'apply', reason: 'no_candidate' },
  });
  assert.equal(unresolved.status, 'unresolved');
  assert.equal(unresolved.lat, null);
});

test('needs_review exposes the scoring top reference without selecting it', () => {
  const top = {
    label: 'Đường Mẫu, Phường Mẫu',
    lat: 10.3,
    lon: 106.3,
    score: 78,
    matchLevel: 'street',
    osmType: 'way',
    osmId: 9,
  };
  const response = compactGeocodeResponse(raw, {
    ...full,
    status: 'needs_review',
    suggested: null,
    selection: { mode: 'apply', reason: 'below_min_score', top },
  });
  assert.deepEqual(response.reviewCandidate, {
    address: top.label,
    lat: top.lat,
    lon: top.lon,
    confidenceScore: 78,
    matchLevel: 'street',
    coordinateKind: 'osm_representative',
    coordinateSource: { ...osmSource, osmType: 'way', osmId: 9 },
    routingEligible: false,
  });
  assert.equal(response.status, 'needs_review');
  assert.equal(response.lat, null);
  assert.equal(response.lon, null);
  assert.equal(response.confidenceScore, null);
  assert.equal(response.routingEligible, false);
});

test('Google Maps links appear only on request and only next to coordinates', () => {
  const link = (lat, lon) => 'https://www.google.com/maps/search/?api=1&query=' + lat + '%2C' + lon;
  const options = { includeGoogleMapsUrl: true };
  assert.equal('googleMapsUrl' in compactGeocodeResponse(raw, full), false);
  assert.equal(compactGeocodeResponse(raw, full, options).googleMapsUrl, link(10.1, 106.1));
  const needsReview = { ...full, status: 'needs_review', suggested: null, selection: undefined };
  const review = compactGeocodeResponse(raw, needsReview, options);
  assert.equal(review.googleMapsUrl, null);
  assert.equal(review.coordinateSource, null);
  assert.equal(review.reviewCandidate.googleMapsUrl, link(10.2, 106.1));
  const plain = compactGeocodeResponse(raw, needsReview);
  assert.equal('googleMapsUrl' in plain.reviewCandidate, false);
});

test('review fallback respects existing ranking, missing scores and valid coordinates', () => {
  const first = { label: 'Phường Mẫu', lat: 10.4, lon: 106.4, matchLevel: 'ward' };
  const result = {
    ...full,
    status: 'needs_review',
    suggested: null,
    selection: undefined,
    searchStatus: 'partial',
    candidates: [{ ...first, lat: 95 }, first, selected],
  };
  const response = compactGeocodeResponse(raw, result);
  assert.equal(response.reviewCandidate.address, first.label);
  assert.equal(response.reviewCandidate.lat, first.lat);
  assert.equal(response.reviewCandidate.confidenceScore, null);
  assert.equal(response.lat, null);
  assert.equal(response.routingEligible, false);
  assert.equal(compactGeocodeResponse(raw, { ...result, candidates: [] }).reviewCandidate, null);
  assert.equal(
    compactGeocodeResponse(raw, { ...result, status: 'unresolved' }).reviewCandidate,
    null,
  );
});

test(
  'HTTP compact endpoint shares the full endpoint cache and returns the original request string',
  { timeout: 10000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'drs-compact-'));
    // Populate a synthetic complete catalog (same shape/count checks as UAT).
    const adminPath = join(dir, 'admin.sqlite');
    const db = new DatabaseSync(adminPath);
    db.exec(
      "CREATE TABLE snapshot(date,sha256); INSERT INTO snapshot VALUES ('2026-09-20','fixture'); CREATE TABLE ward(code,name,province_code,province,resolution); CREATE TABLE mapping(old_code,old_ward,old_district,old_province,new_code,scope,old_alias); BEGIN",
    );
    const ward = db.prepare('INSERT INTO ward VALUES (?,?,?,?,?)');
    const relation = db.prepare('INSERT INTO mapping VALUES (?,?,?,?,?,?,?)');
    ward.run('00001', 'Xã Hoài Ân', '52', 'Gia Lai', 'fixture');
    ward.run('00002', 'Xã Mẫu B', '52', 'Gia Lai', 'fixture');
    for (let i = 3; i <= 3321; i++)
      ward.run(String(i).padStart(5, '0'), 'Xã giả ' + i, '01', 'Tỉnh giả', 'fixture');
    relation.run(
      '10001',
      'Xã Ân Tường Đông',
      'Huyện Hoài Ân',
      'Bình Định',
      '00001',
      'toàn bộ',
      null,
    );
    relation.run('10002', 'Xã Mẫu', 'Huyện Mẫu', 'Bình Định', '00001', 'một phần', null);
    relation.run('10002', 'Xã Mẫu', 'Huyện Mẫu', 'Bình Định', '00002', 'một phần', null);
    for (let i = 3; i < 10618; i++)
      relation.run('19999', 'Xã giả', 'Huyện giả', 'Tỉnh giả', '00003', 'toàn bộ', null);
    db.exec('COMMIT');
    db.close();
    const redis = await fakeRedis(t);
    const child = spawn(process.execPath, ['src/api.ts'], {
      cwd: new URL('../../', import.meta.url),
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: '0',
        GEOCODER_MODE: 'fixture',
        GEONAMES_MODE: 'off',
        WOF_MODE: 'off',
        REVERSE_VALIDATION_MODE: 'off',
        ADMIN_RESOLVER_MODE: 'apply',
        ADMIN_DB: adminPath,
        CONFIDENCE_SCORING_MODE: 'apply',
        CONFIDENCE_MIN_SCORE: '80',
        CONFIDENCE_MIN_MARGIN: '10',
        ADMIN_BOUNDARY_MODE: 'off',
        LOCAL_ADDRESS_POINTS_MODE: 'off',
        ADDRESS_CONFIRMATION_MODE: 'off',
        VN_NORMALIZATION_MODE: 'apply',
        CONTEXT_SEARCH_MODE: 'apply',
        RURAL_SEARCH_MODE: 'apply',
        GEOCODE_CACHE_MODE: 'read_write',
        REDIS_URL: redis.url,
        ADDRESS_DEDUP_MODE: 'exact',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
      await rm(dir, { recursive: true, force: true });
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    const port = await new Promise((resolve, reject) => {
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        stdout += chunk;
        const match = stdout.match(/listening on port (\d+)/);
        if (match) resolve(Number(match[1]));
      });
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error('demo exited ' + code + ': ' + stderr)));
    });
    const base = 'http://127.0.0.1:' + port;
    const post = (path, address, options) =>
      fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, ...options }),
      });
    const getHealth = async () => (await fetch(base + '/api/health')).json();
    while ((await getHealth()).cache.status !== 'ready')
      await new Promise((resolve) => setTimeout(resolve, 10));
    const address = 'Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định';
    const original = await post('/api/geocode/raw', address);
    assert.equal(original.status, 200);
    const detailed = await original.json();
    assert.equal(detailed.status, 'candidate');
    const before = await getHealth();
    const compactRequest = '  ' + address + '  ';
    const response = await post('/api/geocode/compact', compactRequest);
    assert.equal(response.status, 200);
    const compact = await response.json();
    assert.equal(compact.rawAddress, compactRequest);
    assert.equal(compact.updatedAddress, 'Lộc Giang, Xã Hoài Ân, Gia Lai');
    assert.equal(compact.administrativeStatus, 'exact');
    assert.equal(compact.lat, detailed.suggested.lat);
    assert.equal(compact.lon, detailed.suggested.lon);
    assert.equal(compact.confidenceScore, detailed.suggested.confidenceScore);
    assert.equal(compact.coordinateKind, 'synthetic');
    assert.equal(compact.routingEligible, false);
    assert.equal(compact.attempts, undefined);
    assert.equal(compact.candidates, undefined);
    assert.ok(JSON.stringify(compact).length < JSON.stringify(detailed).length);
    const after = await getHealth();
    assert.equal(after.metrics.searchCalls, before.metrics.searchCalls);
    assert.equal(after.metrics.responseHits, before.metrics.responseHits + 1);
    assert.deepEqual(compact.coordinateSource, { provider: 'fixture', dataset: 'synthetic' });
    assert.equal('googleMapsUrl' in compact, false);
    const linkOption = { includeGoogleMapsUrl: true };
    const linked = await (await post('/api/geocode/raw', address, linkOption)).json();
    assert.equal(linked.cache.status, 'hit');
    assert.match(linked.suggested.googleMapsUrl, /query=14\.28%2C108\.95$/);
    assert.equal(linked.candidates[0].googleMapsUrl, linked.suggested.googleMapsUrl);
    const compactLinked = await (await post('/api/geocode/compact', address, linkOption)).json();
    assert.equal(compactLinked.googleMapsUrl, linked.suggested.googleMapsUrl);
    const unlinked = await (await post('/api/geocode/raw', address)).json();
    assert.equal('googleMapsUrl' in unlinked.suggested, false);
    assert.equal('googleMapsUrl' in unlinked.candidates[0], false);
    for (const path of ['/api/geocode/raw', '/api/geocode/compact'])
      assert.equal((await post(path, address, { includeGoogleMapsUrl: 'true' })).status, 400);
    const current = await (
      await post('/api/geocode/compact', 'Lộc Giang, Xã Hoài Ân, Gia Lai')
    ).json();
    assert.equal(current.administrativeStatus, 'current');
    assert.equal(current.updatedAddress, compact.updatedAddress);
    const ambiguous = await (
      await post('/api/geocode/compact', 'Ấp Mẫu, Xã Mẫu, Huyện Mẫu, Bình Định')
    ).json();
    assert.equal(ambiguous.administrativeStatus, 'ambiguous');
    assert.equal(ambiguous.updatedAddress, null);
    assert.equal(ambiguous.lat, null);
    const reviewAddress = 'Phường Bồng Sơn, Gia Lai';
    const reviewFull = await (await post('/api/geocode/raw', reviewAddress)).json();
    assert.equal(reviewFull.status, 'needs_review');
    const reviewBefore = await getHealth();
    const review = await (await post('/api/geocode/compact', reviewAddress)).json();
    assert.equal(review.status, 'needs_review');
    assert.equal(review.lat, null);
    assert.equal(review.lon, null);
    assert.equal(review.reviewCandidate.address, reviewFull.selection.top.label);
    assert.equal(review.reviewCandidate.lat, reviewFull.selection.top.lat);
    assert.equal(review.reviewCandidate.lon, reviewFull.selection.top.lon);
    assert.equal(review.reviewCandidate.confidenceScore, reviewFull.selection.top.score);
    assert.equal(review.reviewCandidate.coordinateKind, 'synthetic');
    assert.equal(review.reviewCandidate.routingEligible, false);
    assert.equal((await getHealth()).metrics.searchCalls, reviewBefore.metrics.searchCalls);
    const noMatch = await (
      await post('/api/geocode/compact', 'Địa danh thử nghiệm chưa có, Việt Nam')
    ).json();
    assert.equal(noMatch.status, 'unresolved');
    assert.equal(noMatch.lat, null);
    assert.equal(noMatch.reviewCandidate, null);
    assert.equal((await post('/api/geocode/compact', '')).status, 400);
  },
);
