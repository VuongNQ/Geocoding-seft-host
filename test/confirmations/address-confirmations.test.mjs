import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAddressConfirmations } from '../../src/modules/confirmations/address-confirmations.mjs';

const address = '12/3 Đường Mẫu, Phường Mẫu, Tỉnh Mẫu';
const candidate = {
  label: 'Đường Mẫu',
  matchLevel: 'street',
  precision: 'street',
  lat: 10,
  lon: 106,
  osmType: 'way',
  osmId: 1,
  administrativeMatch: true,
  confidenceScore: 55,
};
const token = 'test-only-confirmation-token-12345';

test('confirmation persists only the exact input, updates on repeat and stays review-only', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'drs-confirmations-'));
  const path = join(dir, 'confirmation.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let c = createAddressConfirmations({ mode: 'apply', providerMode: 'nominatim', token, path });
  assert.equal(c.status().status, 'ready');
  assert.equal(c.authorized('Bearer ' + token), true);
  assert.equal(c.authorized('Bearer wrong'), false);
  assert.equal(c.lookup(address).status, 'no_match');
  const receipt = c.issue(address, candidate);
  assert.ok(receipt);
  assert.equal(c.confirm(address.replace('12/3', '12/4'), receipt).status, 'invalid_receipt');
  assert.equal(c.confirm(address, receipt + 'x').status, 'invalid_receipt');
  assert.equal(c.confirm(address, receipt).status, 'saved');
  assert.equal(c.lookup(address).confirmedAddress.routingEligible, false);
  assert.equal(c.lookup(address).confirmedAddress.reviewOnly, true);
  assert.equal(c.lookup(address).confirmedAddress.precision, 'street');
  assert.equal(c.lookup(address.replace('12/3', '12/4')).status, 'no_match');
  c.close();
  c = createAddressConfirmations({ mode: 'apply', providerMode: 'off', token, path });
  try {
    assert.equal(c.lookup(address).confirmedAddress.lat, 10);
    assert.equal(c.lookup(address.normalize('NFD')).status, 'found');
    const newer = { ...candidate, lat: 10.2, osmId: 2 };
    assert.equal(c.confirm(address, c.issue(address, newer)).status, 'saved');
    assert.equal(c.lookup(address).confirmedAddress.lat, 10.2);
  } finally {
    c.close();
  }
});

test('confirmation rejects expired receipts, contradictory administrative evidence and fixture mode', () => {
  let time = 1000000;
  const c = createAddressConfirmations({
    mode: 'apply',
    providerMode: 'nominatim',
    token,
    path: ':memory:',
    now: () => time,
  });
  try {
    assert.equal(c.issue(address, { ...candidate, administrativeMatch: false }), null);
    assert.equal(c.issue(address, { ...candidate, lat: NaN }), null);
    const receipt = c.issue(address, candidate);
    time += 20 * 60 * 1000;
    assert.equal(c.confirm(address, receipt).status, 'invalid_receipt');
    assert.equal(c.lookup(address).status, 'no_match');
  } finally {
    c.close();
  }
  assert.equal(createAddressConfirmations({ mode: 'off' }).status().status, 'disabled');
  assert.equal(
    createAddressConfirmations({ mode: 'apply', providerMode: 'fixture', token }).status().status,
    'synthetic_disabled',
  );
  assert.equal(
    createAddressConfirmations({
      mode: 'apply',
      providerMode: 'nominatim',
      token: 'short',
    }).status().status,
    'missing_token',
  );
});
