import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalAddressPoints } from '../../src/modules/geodata/local-address-points.mjs';
import {
  candidateFrom,
  compareCandidates,
} from '../../src/modules/geocoding/candidate-validation.mjs';
import { geocode } from '../../src/modules/geocoding/geocode.mjs';

test('local exact points preserve house identity and expose conflicting records for review', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'drs-points-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'points.jsonl');
  const base = {
    address: '12/5 Đường Mẫu, Phường 1, HCM',
    lat: 10.7,
    lon: 106.7,
    source: 'survey',
    verified: true,
  };
  writeFileSync(
    path,
    [base, { ...base, lat: 10.8 }, { ...base, verified: false }, { ...base, lat: 0 }]
      .map(JSON.stringify)
      .join('\n'),
  );
  const points = createLocalAddressPoints({ mode: 'observe', path });
  assert.equal(points.status().rejected, 2);
  assert.equal(points.lookup('12/5 đường mẫu,phường 1,hcm').status, 'ambiguous');
  assert.equal(points.lookup('12/6 Đường Mẫu, Phường 1, HCM').status, 'no_match');
  assert.equal(points.lookup(base.address).routingEligible, false);
  assert.equal(
    createLocalAddressPoints({ mode: 'observe', path: path + 'missing' }).status().status,
    'unavailable',
  );
});

test('verified street outranks area and adaptive search skips coarse retries', async () => {
  const street = {
    name: 'Mẫu',
    lat: 10,
    lon: 106,
    addresstype: 'road',
    category: 'highway',
    address: { country_code: 'vn', road: 'Mẫu', ward: 'Phường 1', city: 'Hồ Chí Minh' },
  };
  const area = {
    name: 'Phường 1',
    lat: 10,
    lon: 106,
    addresstype: 'ward',
    category: 'boundary',
    address: { country_code: 'vn', ward: 'Phường 1', city: 'Hồ Chí Minh' },
  };
  const plan = {
    normalized: '12 Mẫu, Phường 1, Hồ Chí Minh',
    parsed: {
      components: { house_number: '12', road: 'Mẫu', ward: '1', city: 'Hồ Chí Minh' },
      unclassified: [],
    },
  };
  const a = candidateFrom(street, 'street_only', plan),
    b = candidateFrom(area, 'area_only', plan);
  assert.ok(compareCandidates(a, b) < 0);
  const result = await geocode('12 Mẫu, Phường 1, Hồ Chí Minh', {
    mode: 'fixture',
    search: async () => [street],
  });
  assert.ok(result.searchMetrics.skipped > 0);
  assert.equal(result.suggested, null);
  assert.equal(result.routingEligible, false);
});
