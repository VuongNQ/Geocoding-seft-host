import test from 'node:test';
import assert from 'node:assert/strict';
import { importAdmin, REVISION } from '../../scripts/import-admin.mjs';
import { startGeodata } from '../helpers/geodata.mjs';

test('the catalog in the repository is imported without a download, then reused', async (t) => {
  const { db } = await startGeodata(t);
  t.mock.method(globalThis, 'fetch', () => assert.fail('no download expected'));
  const first = await importAdmin({ db });
  assert.deepEqual([first.status, first.wards, first.mappings], ['published', 3321, 10618]);
  const second = await importAdmin({ db });
  assert.deepEqual([second.status, second.revision], ['reused', REVISION]);
});
