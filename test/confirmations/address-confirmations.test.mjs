import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createAddressConfirmations } from '../../src/modules/confirmations/address-confirmations.ts';
import { startGeodata, unreachable } from '../helpers/geodata.mjs';

const { db } = await startGeodata({ after });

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

test('confirmation persists only the exact input, updates on repeat and stays review-only', async () => {
  let c = await createAddressConfirmations({ mode: 'apply', providerMode: 'nominatim', token, db });
  assert.equal(c.status().status, 'ready');
  assert.equal(c.authorized('Bearer ' + token), true);
  assert.equal(c.authorized('Bearer wrong'), false);
  assert.equal((await c.lookup(address)).status, 'no_match');
  const receipt = c.issue(address, candidate);
  assert.ok(receipt);
  assert.equal(
    (await c.confirm(address.replace('12/3', '12/4'), receipt)).status,
    'invalid_receipt',
  );
  assert.equal((await c.confirm(address, receipt + 'x')).status, 'invalid_receipt');
  assert.equal((await c.confirm(address, receipt)).status, 'saved');
  assert.equal((await c.lookup(address)).confirmedAddress.routingEligible, false);
  assert.equal((await c.lookup(address)).confirmedAddress.reviewOnly, true);
  assert.equal((await c.lookup(address)).confirmedAddress.precision, 'street');
  assert.equal((await c.lookup(address.replace('12/3', '12/4'))).status, 'no_match');
  c = await createAddressConfirmations({ mode: 'apply', providerMode: 'off', token, db });
  assert.equal((await c.lookup(address)).confirmedAddress.lat, 10);
  assert.equal((await c.lookup(address.normalize('NFD'))).status, 'found');
  const newer = { ...candidate, lat: 10.2, osmId: 2 };
  assert.equal((await c.confirm(address, c.issue(address, newer))).status, 'saved');
  assert.equal((await c.lookup(address)).confirmedAddress.lat, 10.2);
});

test('confirmation rejects expired receipts, contradictory administrative evidence and fixture mode', async () => {
  let time = 1000000;
  const c = await createAddressConfirmations({
    mode: 'apply',
    providerMode: 'nominatim',
    token,
    db,
    now: () => time,
  });
  assert.equal(c.issue(address, { ...candidate, administrativeMatch: false }), null);
  assert.equal(c.issue(address, { ...candidate, lat: NaN }), null);
  const other = 'Địa chỉ khác, ' + address;
  const receipt = c.issue(other, candidate);
  time += 20 * 60 * 1000;
  assert.equal((await c.confirm(other, receipt)).status, 'invalid_receipt');
  assert.equal((await c.lookup(other)).status, 'no_match');
  assert.equal((await createAddressConfirmations({ mode: 'off' })).status().status, 'disabled');
  assert.equal(
    (await createAddressConfirmations({ mode: 'apply', providerMode: 'fixture', token })).status()
      .status,
    'synthetic_disabled',
  );
  assert.equal(
    (
      await createAddressConfirmations({ mode: 'apply', providerMode: 'nominatim', token: 'short' })
    ).status().status,
    'missing_token',
  );
});

test('without its database, confirmation reports unavailable instead of failing the request', async (t) => {
  const options = { mode: 'apply', providerMode: 'nominatim', token };
  for (const missing of [null, unreachable(t)]) {
    const c = await createAddressConfirmations({ ...options, db: missing });
    assert.equal(c.status().status, 'unavailable');
    assert.equal(c.issue(address, candidate), null);
  }
  let lost = false;
  const c = await createAddressConfirmations({
    ...options,
    db: {
      ...db,
      query: (...args) => (lost ? Promise.reject(new Error('lost')) : db.query(...args)),
    },
  });
  const receipt = c.issue(address, candidate);
  lost = true;
  assert.equal((await c.confirm(address, receipt)).status, 'unavailable');
  assert.equal((await c.lookup(address)).status, 'unavailable');
  lost = false;
  assert.equal((await c.confirm(address, receipt)).status, 'saved');
});

test('servers that start together share one table and keep what it holds', async () => {
  const start = () =>
    createAddressConfirmations({ mode: 'apply', providerMode: 'nominatim', token, db });
  const servers = await Promise.all([start(), start(), start()]);
  assert.ok(servers.every((c) => c.status().status === 'ready'));
  await servers[0].confirm(address, servers[1].issue(address, candidate));
  assert.equal((await servers[2].lookup(address)).status, 'found');
  assert.equal((await (await start()).lookup(address)).status, 'found');
});
