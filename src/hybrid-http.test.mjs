import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('hybrid HTTP counters, fallback and persistent cache separation by policy', {timeout:15000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hybrid-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  let calls = 0;
  let offline = false;
  const service = createServer((req, res) => {
    req.resume();
    calls++;
    res.writeHead(offline ? 503 : 200, {'Content-Type':'application/json'});
    res.end(JSON.stringify({components:[{label:'house_number',value:'53/5A'}]}));
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => service.close());
  const samples = JSON.parse(await readFile(new URL('../examples/parser-benchmark.json', import.meta.url)));
  async function run(policy) {
    const child = spawn(process.execPath, ['src/server.mjs'], {env:{
      ...process.env, PORT:'0', HOST:'127.0.0.1', GEOCODER_MODE:'fixture', ADDRESS_PARSER_MODE:'hybrid',
      ADDRESS_PARSER_VERSION:'fixture-1', LIBPOSTAL_URL:'http://127.0.0.1:' + service.address().port,
      LIBPOSTAL_POLICY:policy, GEOCODE_CACHE_MODE:'read_write', GEOCODE_CACHE_DB:join(dir,'cache.sqlite'),
      GEONAMES_MODE:'off', WOF_MODE:'off', ADMIN_RESOLVER_MODE:'off', ADDRESS_CONFIRMATION_MODE:'off',
      LOCAL_ADDRESS_POINTS_MODE:'off', VN_NORMALIZATION_MODE:'apply', RURAL_SEARCH_MODE:'apply'
    }});
    try {
      const lines = createInterface({input:child.stdout});
      const [startup] = await Promise.race([
        once(lines,'line'),
        once(child,'exit').then(([code]) => { throw new Error('Server exited with ' + code); }),
      ]);
      const base = 'http://127.0.0.1:' + startup.match(/port (\d+)/)[1];
      async function geocode(address) {
        const response = await fetch(base + '/api/geocode', {method:'POST',
          headers:{'Content-Type':'application/json'}, body:JSON.stringify({address})});
        assert.equal(response.status,200);
        return response.json();
      }
      const results = [];
      const before = calls;
      for (const {address} of samples) {
        const result = await geocode(address);
        assert.equal(result.cache.status,'miss');
        assert.equal(result.routingEligible,false);
        results.push([result.addressParser.components, result.attempts.map(a=>[a.kind,a.query,a.structured])]);
      }
      assert.equal((await geocode(samples[0].address)).cache.status, 'hit');
      const health = await (await fetch(base + '/api/health')).json();
      assert.equal(health.libpostalPolicy,policy);
      assert.equal(health.metrics.parserCalls,samples.length);
      assert.equal(health.metrics.libpostalCalls,calls-before);
      assert.equal(health.metrics.libpostalSkipped + health.metrics.libpostalCalls,samples.length);
      t.diagnostic(policy + ' HTTP calls = ' + (calls-before) + ', searches = ' + health.metrics.searchCalls);
      if (policy === 'conditional') {
        assert.ok(calls-before > 0 && calls-before < samples.length);
        offline = true;
        try {
          const input = 'Căn 53/5A đường Mẫu';
          assert.equal((await geocode(input)).addressParser.modelStatus,'unavailable');
          offline = false;
          assert.equal((await geocode(input)).addressParser.modelStatus,'ok');
        } finally { offline = false; }
      } else assert.equal(calls-before,samples.length);
      return results;
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child,'exit');
        child.kill();
        await exit;
      }
    }
  }
  assert.deepEqual(await run('conditional'), await run('always'));
});
