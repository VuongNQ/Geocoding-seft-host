import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCsv, runBatch } from '../../scripts/batch.mjs';

const parse = async (chunks) => {
  const rows = [];
  for await (const row of readCsv(chunks)) rows.push(row);
  return rows;
};

test('CSV handles BOM, chunk boundaries, CRLF, commas, quotes and newlines', async () => {
  assert.deepEqual(
    await parse(['\uFEFFid,address\r', '\n1,"Thôn, ', 'xã ""A"', '"\r\nViệt Nam"\r\n\r\n2,']),
    [
      ['id', 'address'],
      ['1', 'Thôn, xã "A"\r\nViệt Nam'],
      ['2', ''],
    ],
  );
  await assert.rejects(parse(['id,address\n1,"bad']), /unterminated/);
});

test('batch preserves schema, handles errors and never overwrites results', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'drs-batch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { address } = JSON.parse(body);
    if (address === 'busy') {
      res.writeHead(429);
      res.end();
      return;
    }
    if (address === 'invalid') {
      res.end('invalid json');
      return;
    }
    assert.equal(address, 'Thôn, xã');
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        status: 'candidate',
        reason: 'matched',
        mode: 'fixture',
        coordinateKind: 'village',
        suggested: { matchLevel: 'village', lat: 0, lon: 108 },
        candidates: [{}],
        routingEligible: false,
        geonames: {
          status: 'found',
          total: 1,
          candidates: [{ id: 123 }],
          term: '=unsafe',
          parentFallback: false,
          snapshot: { sha256: 'abc' },
        },
        whosonfirst: {
          status: 'found',
          total: 1,
          candidates: [{ id: 456 }],
          term: '=wof',
          parentFallback: true,
          snapshot: { sha256: 'xyz' },
        },
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const input = join(dir, 'input.csv'),
    output = join(dir, 'output.csv');
  await writeFile(input, '\uFEFFid,address\r\n=1,"Thôn, xã"\r\n2,busy\r\n3,invalid\r\n4,\r\n');
  assert.equal(await runBatch(input, output, endpoint), 3);
  const raw = await readFile(output, 'utf8');
  assert.ok(raw.startsWith('\uFEFF'));
  const [header, ...rows] = await parse([raw]);
  assert.deepEqual(header, [
    'id',
    'status',
    'reason',
    'mode',
    'coordinate_kind',
    'match_level',
    'lat',
    'lon',
    'candidate_count',
    'routing_eligible',
    'geonames_status',
    'geonames_total',
    'geonames_ids',
    'geonames_term',
    'geonames_parent_fallback',
    'geonames_snapshot',
    'wof_status',
    'wof_total',
    'wof_ids',
    'wof_term',
    'wof_parent_fallback',
    'wof_snapshot',
  ]);
  assert.deepEqual(rows[0], [
    "'=1",
    'candidate',
    'matched',
    'fixture',
    'village',
    'village',
    '0',
    '108',
    '1',
    'false',
    'found',
    '1',
    '123',
    "'=unsafe",
    'false',
    'abc',
    'found',
    '1',
    '456',
    "'=wof",
    'true',
    'xyz',
  ]);
  assert.deepEqual(
    rows.slice(1).map((row) => row.slice(0, 3)),
    [
      ['2', 'error', 'http_429'],
      ['3', 'error', 'api_unavailable'],
      ['4', 'error', 'missing_id_or_address'],
    ],
  );
  await assert.rejects(runBatch(input, output, endpoint), { code: 'EEXIST' });
  assert.equal(await readFile(output, 'utf8'), raw);
  await writeFile(input, 'id,wrong\n1,2');
  await assert.rejects(runBatch(input, join(dir, 'new.csv'), endpoint), /id and address/);
});
