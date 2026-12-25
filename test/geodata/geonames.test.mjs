import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createObserver } from '../../src/modules/geodata/geonames.mjs';
import { geocode, queryPlan } from '../../src/modules/geocoding/geocode.mjs';
import { createProvider } from '../../src/modules/geocoding/provider.mjs';

function testObserver(t) {
  const dir = mkdtempSync(join(tmpdir(), 'drs-geonames-'));
  const path = join(dir, 'index.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE snapshot(date TEXT, sha256 TEXT);
    INSERT INTO snapshot VALUES ('test','test');
    CREATE TABLE place(id INTEGER PRIMARY KEY, name TEXT, code TEXT, parents TEXT);
    CREATE TABLE alias(folded TEXT, exact TEXT, place_id INTEGER);
    INSERT INTO place VALUES (1,'Tân Phú','PPL','["Tỉnh khác"]'), (2,'Tân Phú','PPL','["Gia Lai"]');
    INSERT INTO alias VALUES ('tan phu','tân phú',1), ('tan phu','tân phú',2);`);
  db.close();
  const observer = createObserver(path);
  t.after(() => {
    observer.close();
    rmSync(dir, { recursive: true });
  });
  return observer;
}

test('shows ambiguity, matched parents and the wider fallback term', (t) => {
  const observer = testObserver(t);
  const result = observer.observe(queryPlan('Địa danh khác, Tan Phu, Gia Lai'));
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.total, 2);
  assert.equal(result.term, 'Tan Phu');
  assert.equal(result.parentFallback, true);
  assert.equal(result.candidates[0].id, 2);
  assert.deepEqual(result.candidates[0].matchedParents, ['Gia Lai']);
  assert.equal(result.candidates[0].nameMatch, 'accent_folded');
});

test('observations leave all Nominatim request and result fields unchanged', async (t) => {
  const provider = createProvider({ mode: 'fixture' });
  const address = 'Thôn Tân Phú, X. Mỹ Đức, H. Phù Mỹ, Bình Định';
  const baseline = await geocode(address, provider);
  for (const [observer, expected] of [
    [testObserver(t), 'ambiguous'],
    [createObserver('/missing/drs/geonames.sqlite'), 'unavailable'],
    [createObserver('', false), 'disabled'],
  ]) {
    const { geonames, ...actual } = await geocode(address, provider, observer);
    assert.equal(geonames.status, expected);
    assert.deepEqual(
      { ...actual, addressParser: { ...actual.addressParser, durationMs: 0 } },
      { ...baseline, addressParser: { ...baseline.addressParser, durationMs: 0 } },
    );
  }
});

test('reports no_match for absent names without suggesting any coordinates', (t) => {
  const result = testObserver(t).observe(queryPlan('Địa danh chưa có'));
  assert.equal(result.status, 'no_match');
  assert.equal(result.total, 0);
});

test('skips a street or house term and reconciles HCMC parent labels', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'drs-geonames-hcm-'));
  const path = join(dir, 'index.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE snapshot(date TEXT, sha256 TEXT);
    INSERT INTO snapshot VALUES ('test','test');
    CREATE TABLE place(id INTEGER PRIMARY KEY, name TEXT, code TEXT, parents TEXT);
    CREATE TABLE alias(folded TEXT, exact TEXT, place_id INTEGER);
    INSERT INTO place VALUES (1,'Phú Nhuận','PPL','["Tỉnh khác"]'), (2,'Phú Nhuận','ADM2','["Ho Chi Minh City (HCMC)"]');
    INSERT INTO alias VALUES ('phu nhuan','phú nhuận',1), ('phu nhuan','phú nhuận',2);`);
  db.close();
  const observer = createObserver(path);
  t.after(() => {
    observer.close();
    rmSync(dir, { recursive: true });
  });
  const result = observer.observe({
    ...queryPlan('53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh'),
    parsed: { detailIndexes: [0] },
  });
  assert.equal(result.term, 'Phú Nhuận');
  assert.equal(result.candidates[0].id, 2);
});
