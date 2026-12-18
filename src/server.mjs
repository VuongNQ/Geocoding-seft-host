import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createProvider, NominatimError } from './provider.mjs';
import { geocode } from './geocode.mjs';
import { createAddressParser } from './address-parser.mjs';

import { createObserver } from './geonames.mjs';
import { createWofObserver } from './whosonfirst.mjs';

const reverseMode = process.env.REVERSE_VALIDATION_MODE ?? 'off';
if (!['off', 'observe'].includes(reverseMode)) throw new Error('Invalid REVERSE_VALIDATION_MODE');
const parser = createAddressParser({ mode: process.env.ADDRESS_PARSER_MODE ?? 'rules', url: process.env.LIBPOSTAL_URL });
const observer = createObserver(process.env.GEONAMES_DB ?? 'data/geonames.sqlite', process.env.GEONAMES_MODE !== 'off');
const wofObserver = createWofObserver(process.env.WOF_DB ?? 'data/whosonfirst.sqlite', process.env.WOF_MODE !== 'off');
const provider = createProvider({
  mode: process.env.GEOCODER_MODE,
  baseUrl: process.env.NOMINATIM_URL,
});
const assets = new Map(await Promise.all([
  ['/', 'index.html', 'text/html'],
  ['/app.js', 'app.js', 'text/javascript'],
  ['/styles.css', 'styles.css', 'text/css'],
].map(async ([path, file, type]) =>
  [path, { type: type + '; charset=utf-8', data: await readFile(new URL('../public/' + file, import.meta.url)) }])));

function sendFailure(response, error, extra = {}) {
  if (error instanceof NominatimError) {
    return send(response, 503, { ...extra, error: 'geocoder_unavailable', ...error.details });
  }
  return send(response, 500, { ...extra, error: 'internal_error' });
}

function send(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 8192) {
      request.resume();
      return { error: 413 };
    }
    chunks.push(chunk);
  }
  try {
    return { data: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { error: 400 };
  }
}

let active = 0;
const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  const path = request.url.split('?', 1)[0];

  if (request.method === 'GET' && assets.has(path)) {
    const asset = assets.get(path);
    response.writeHead(200, { 'Content-Type': asset.type });
    return response.end(asset.data);
  }

  if (request.method === 'GET' && path === '/api/health') {
    const health = { mode: provider.mode, addressParserMode: parser.mode, reverseValidationMode: reverseMode, whosonfirst: wofObserver.status() };
    try {
      return send(response, 200, { ready: true, ...health, ...await provider.status() });
    } catch (error) {
      return sendFailure(response, error, { ready: false, ...health });
    }
  }

  if (request.method !== 'POST' || path !== '/api/geocode') {
    return send(response, 404, { error: 'not_found' });
  }
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return send(response, 415, { error: 'expected_json' });
  }
  if (active >= 4) return send(response, 429, { error: 'busy' });
  active += 1;
  try {
    const { data, error } = await readJson(request);
    if (error) return send(response, error, { error: error === 413 ? 'request_too_large' : 'invalid_json' });
    const address = data?.address;
    if (typeof address !== 'string' || !/[\p{L}\p{N}]/u.test(address) || address.length > 500) {
      return send(response, 400, { error: 'invalid_address' });
    }
    return send(response, 200, await geocode(address, provider, observer, parser, wofObserver, { reverseMode }));
  } catch (error) {
    return sendFailure(response, error);
  } finally {
    active -= 1;
  }
});
server.requestTimeout = 15000;
server.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1', () => {
  console.log('DRS geocoding (' + provider.mode + ') listening on port ' + server.address().port);
});
