import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { BATCH_SIZE, runBatch, validateScenario } from '../../scripts/simulate-drs-map.mjs';

test('the example scenario has batches of 20 with located and not located addresses', async () => {
  const file = new URL('../../examples/drs-map-batches.json', import.meta.url);
  const batches = validateScenario(JSON.parse(await readFile(file, 'utf8')));
  const expected = new Set(batches.flatMap(({ items }) => items.map((item) => item.expected)));
  assert.deepEqual([...expected].sort(), ['HTTP_422', 'LOCATED', 'NO_GEOCODE']);
  assert.throws(() => validateScenario([{ name: 'short', items: [] }]), /exactly 20/);
});

test('sends one request per address, within the concurrency, and keeps the order', async (t) => {
  let active = 0;
  let maxActive = 0;
  let requests = 0;
  const server = createServer(async (request, response) => {
    requests++;
    maxActive = Math.max(maxActive, ++active);
    let body = '';
    for await (const chunk of request) body += chunk;
    const { external_ref, address } = JSON.parse(body);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    if (address === 'invalid') return response.writeHead(422).end('{}');
    response.end(JSON.stringify({ code: 200, data: { external_ref, status: address } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const items = Array.from({ length: BATCH_SIZE }, (_, i) => ({
    external_ref: 'R' + i,
    address: 'LOCATED',
    expected: 'LOCATED',
  }));
  items[1] = { external_ref: 'R1', address: 'invalid', expected: 'HTTP_422' };
  items[2] = { external_ref: 'R2', address: 'GEOCODING_UNAVAILABLE', expected: 'NO_GEOCODE' };
  const results = await runBatch(`http://127.0.0.1:${server.address().port}`, items, 4);

  assert.equal(requests, BATCH_SIZE);
  assert.ok(maxActive <= 4);
  assert.deepEqual(
    results.map((result) => result.external_ref),
    items.map((item) => item.external_ref),
  );
  assert.deepEqual(
    results.filter(({ ok }) => !ok).map((result) => result.external_ref),
    ['R2'],
  );
});
