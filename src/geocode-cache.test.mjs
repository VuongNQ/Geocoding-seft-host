import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCache, cachedProvider, createDeduplicator } from './geocode-cache.mjs';
import { inputKey } from './address-key.mjs';
import { readConfig } from './config.mjs';

test('exact key keeps distinct houses, slash, suffix and administrative chain', () => {
  assert.equal(inputKey(' 53/5A,  Phường 5 '), inputKey('53/5A, Phường 5'));
  for (const address of ['53/5, Phường 5','53/5B, Phường 5','535A, Phường 5','53/5A, Phường 6'])
    assert.notEqual(inputKey(address),inputKey('53/5A, Phường 5'));
});
test('cache persists, namespaces isolate and read-only does not write', async () => {
  const dir=mkdtempSync(join(tmpdir(),'drs-cache-'));
  const path=join(dir,'cache.sqlite');
  const config={path,namespace:'osm-v1'};
  try {
    const off=createCache({...config,mode:'off'});
    off.put('response','a',{data:1});
    assert.equal(existsSync(path),false);
    let cache=createCache({...config,mode:'read_write'});
    let calls=0;
    const provider=cachedProvider({async search(){calls++;return [{id:1}];}},cache);
    assert.deepEqual(await provider.search('same query'),[{id:1}]);
    assert.deepEqual(await provider.search('same query'),[{id:1}]);
    assert.equal(calls,1);
    cache.put('response','a',{data:1}); cache.close();
    cache=createCache({...config,mode:'read_only'});
    assert.deepEqual(cache.get('response','a'),{data:1});
    cache.put('response','b',{data:2});
    assert.equal(cache.get('response','b'),undefined);
    cache.close();
    cache=createCache({...config,mode:'read_only',namespace:'osm-v2'});
    assert.equal(cache.get('response','a'),undefined); cache.close();
  } finally {rmSync(dir,{recursive:true,force:true});}
});
test('concurrent exact requests share work and failures release the slot', async () => {
  const dedup=createDeduplicator(true,1);
  let calls=0, release;
  const work=()=>{calls++;return new Promise(r=>{release=r;});};
  const a=dedup.run('a',work), b=dedup.run('a',work);
  assert.equal(await dedup.run('b',work),null);
  release('ok');
  assert.deepEqual(await Promise.all([a,b]),['ok','ok']);
  assert.equal(calls,1);
  await assert.rejects(dedup.run('a',()=>{throw new Error('test');}));
  assert.equal(await dedup.run('a',()=>42),42);
  assert.equal(dedup.status().active,0);
});
test('invalid modes fail fast, new modes default to compatible', () => {
  assert.equal(readConfig({}).admin,'legacy');
  assert.equal(readConfig({}).cache,'off');
  assert.throws(()=>readConfig({ADMIN_RESOLVER_MODE:'invalid'}));
});

test('query cache separates namedetails and viewbox while reusing identical searches', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'drs-cache-names-'));
  const cache=createCache({path:join(dir,'cache.sqlite'),namespace:'v2',mode:'read_write'});
  t.after(()=>{cache.close();rmSync(dir,{recursive:true,force:true});});
  let calls=0;
  const provider=cachedProvider({async search(){return [{id:++calls}];}},cache);
  for(const options of [{},{includeNames:true},{includeNames:true,viewbox:[106,10,106.1,10.1]}]){
    const first=await provider.search('query',options);
    assert.deepEqual(await provider.search('query',options),first);
  }
  assert.equal(calls,3);
});

const deferred = () => { let release; const promise = new Promise(r => { release = r; }); return { promise, release }; };
test('requests past the limit wait in order, a full queue is busy', async () => {
  const slots=createDeduplicator(false,1,{maxQueued:2,queueTimeoutMs:5000});
  const first=deferred(), order=[];
  const a=slots.run('a',()=>first.promise);
  const b=slots.run('b',()=>{order.push('b');return 'b';});
  const c=slots.run('c',()=>{order.push('c');throw new Error('failed');});
  assert.equal(slots.status().queued,2);
  assert.equal(await slots.run('d',()=>'d'),null);
  first.release('a');
  assert.equal(await a,'a');
  assert.equal(await b,'b');
  await assert.rejects(c,/failed/);
  assert.deepEqual(order,['b','c']);
  assert.equal(slots.status().active,0);
  assert.equal(slots.status().queued,0);
});
test('an expired wait is busy, never runs and frees its place', async () => {
  const slots=createDeduplicator(true,1,{maxQueued:1,queueTimeoutMs:10});
  const first=deferred();
  let ran=false;
  const a=slots.run('a',()=>first.promise);
  const b=slots.run('b',()=>{ran=true;}), joined=slots.run('b',()=>{ran=true;});
  assert.deepEqual(await Promise.all([b,joined]),[null,null]);
  assert.equal(slots.status().queued,0);
  first.release('a');
  assert.equal(await a,'a');
  assert.equal(ran,false);
  assert.equal(slots.status().active,0);
  assert.equal(await slots.run('b',()=>'b'),'b');
});
test('limits are validated, zero disables only the queue', () => {
  assert.equal(readConfig({}).maxConcurrent,4);
  assert.equal(readConfig({GEOCODE_MAX_QUEUE:'0'}).maxQueued,0);
  for(const env of [{GEOCODE_MAX_CONCURRENT:'0'},{GEOCODE_MAX_QUEUE:'-1'},{GEOCODE_MAX_QUEUE:''},{GEOCODE_QUEUE_TIMEOUT_MS:'x'}])
    assert.throws(()=>readConfig(env));
});
