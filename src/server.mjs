import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createProvider, NominatimError } from './provider.mjs';
import { geocode, normalizeAddress } from './geocode.mjs';
import { createAddressParser } from './address-parser.mjs';
import { createObserver } from './geonames.mjs';
import { createWofObserver } from './whosonfirst.mjs';
import { createVnPolygon } from './vn-polygon.mjs';
import { readConfig } from './config.mjs';
import { createAdminResolver } from './admin-resolver.mjs';
import { createAdminBoundary } from './admin-boundary.mjs';
import { createCache, cachedProvider, createDeduplicator, digest } from './geocode-cache.mjs';
import { createLocalAddressPoints } from './local-address-points.mjs';
import { inputKey } from './address-key.mjs';
import { createAddressConfirmations } from './address-confirmations.mjs';
import { createApiKey } from './api-key.mjs';
import { compactGeocodeResponse } from './geocode-compact.mjs';

const config = readConfig();
const apiKey = createApiKey(process.env.GEOCODE_API_KEY);
// These have their own bearer token.
const confirmationPaths = ['/api/geocode/confirm', '/api/geocode/confirmed'];
const confirmations = createAddressConfirmations({
  mode: config.addressConfirmation,
  providerMode: config.provider,
  token: process.env.ADDRESS_CONFIRMATION_TOKEN,
  path: process.env.ADDRESS_CONFIRMATION_DB ?? 'data/cache/address-confirmations.sqlite',
});
const localPoints = createLocalAddressPoints({
  mode: config.localPoints,
  path: process.env.LOCAL_ADDRESS_POINTS_FILE ?? 'data/address-points.jsonl',
});
const metrics = {
  requests: 0,
  executions: 0,
  responseHits: 0,
  searchCalls: 0,
  reverseCalls: 0,
  parserCalls: 0,
};
const parser = createAddressParser({
  enhanced: config.vnNormalization === 'apply',
  rural: config.ruralSearch === 'apply',
});
const observer = createObserver(
  process.env.GEONAMES_DB ?? 'data/geonames.sqlite',
  config.geonames !== 'off',
);
const wofObserver = createWofObserver(
  process.env.WOF_DB ?? 'data/whosonfirst.sqlite',
  config.wof !== 'off',
);
const vnPolygon = createVnPolygon({ mode: config.vnPolygon, path: process.env.VN_POLYGON_DB });
const provider = createProvider({ mode: config.provider, baseUrl: process.env.NOMINATIM_URL });
const boundary = createAdminBoundary({
  mode:
    config.admin === 'off' || config.admin === 'legacy'
      ? 'off'
      : config.admin === 'observe' && config.boundary === 'apply'
        ? 'observe'
        : config.boundary,
  path: process.env.ADMIN_BOUNDARY_FILE,
});
const adminResolver = createAdminResolver({
  mode: config.admin,
  path: process.env.ADMIN_DB,
  boundary,
  enhanced: config.vnNormalization === 'apply',
});
const sourceName = config.provider === 'fixture' ? 'fixture' : 'nominatim';
const namespace =
  sourceName === 'fixture' || config.osmVersion
    ? digest([
        'drs-cache-v7',
        vnPolygon.status(),
        sourceName,
        config.osmVersion,
        'vn-rules-v1',
        config.reverse,
        localPoints.status(),
        config.confidenceScoring,
        config.confidenceMinScore,
        config.confidenceMinMargin,
        config.wofPoint,
        config.adaptiveSearch,
        config.vnNormalization,
        config.contextSearch,
        config.ruralSearch,
        observer.status(),
        wofObserver.status(),
        adminResolver.status(),
      ])
    : null;
const cache = createCache({
  mode: config.cache,
  url: config.redisUrl,
  ttl: config.ttl,
  negativeTtl: config.negativeTtl,
  namespace,
});
const dedup = createDeduplicator(config.dedup === 'exact', config.maxConcurrent, {
  maxQueued: config.maxQueued,
  queueTimeoutMs: config.queueTimeoutMs,
});
const measured = {
  ...provider,
  async search(...args) {
    metrics.searchCalls++;
    return provider.search(...args);
  },
};
if (provider.reverse)
  measured.reverse = async (...args) => {
    metrics.reverseCalls++;
    return provider.reverse(...args);
  };
const measuredParser = {
  ...parser,
  async parse(...args) {
    metrics.parserCalls++;
    const parsed = await parser.parse(...args);
    return parsed;
  },
};
const cached = cachedProvider(measured, cache);
const assets = new Map(
  await Promise.all(
    [
      ['/', 'index.html', 'text/html'],
      ['/app.js', 'app.js', 'text/javascript'],
      ['/styles.css', 'styles.css', 'text/css'],
    ].map(async ([path, file, type]) => [
      path,
      {
        type: type + '; charset=utf-8',
        data: await readFile(new URL('../public/' + file, import.meta.url)),
      },
    ]),
  ),
);

function send(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}
function sendBusy(response) {
  response.setHeader('Retry-After', '2');
  return send(response, 429, { error: 'busy' });
}
function sendFailure(response, error, extra = {}) {
  if (error instanceof NominatimError)
    return send(response, 503, {
      ...extra,
      error:
        error.details.reason === 'geocoder_disabled' ? 'geocoder_disabled' : 'geocoder_unavailable',
      ...error.details,
    });
  return send(response, 500, { ...extra, error: 'internal_error' });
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
function cacheable(result) {
  return (
    result.searchStatus === 'complete' &&
    !(result.vnPolygon?.status === 'unavailable' && vnPolygon.status().status === 'ready') &&
    result.geonames?.status !== 'unavailable' &&
    result.whosonfirst?.status !== 'unavailable' &&
    result.reverseValidation?.status !== 'unavailable' &&
    result.administrativeConversion?.reason !== 'catalog_unavailable'
  );
}
async function execute(address, key) {
  const hit = await cache.get('response', key);
  if (hit) {
    metrics.responseHits++;
    return { ...hit, cache: { status: 'hit' } };
  }
  if (provider.mode === 'off') throw new NominatimError('geocoder_disabled');
  metrics.executions++;
  const result = await geocode(address, cached, observer, measuredParser, wofObserver, {
    reverseMode: config.reverse,
    wofPointMode: config.wofPoint,
    adminResolver,
    localPoints,
    adaptiveSearch: config.adaptiveSearch,
    vnNormalization: config.vnNormalization,
    contextSearch: config.contextSearch,
    ruralSearch: config.ruralSearch,
    confidenceScoring: config.confidenceScoring,
    vnPolygon,
    confidenceMinScore: config.confidenceMinScore,
    confidenceMinMargin: config.confidenceMinMargin,
  });
  if (cacheable(result)) void cache.put('response', key, result, result.status !== 'candidate');
  return { ...result, cache: { status: config.cache === 'off' ? 'disabled' : 'miss' } };
}
// Bodies being read and requests joined to an identical one also count here.
const maxRequests = config.maxConcurrent + config.maxQueued + 16;
let active = 0;
const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  const path = request.url.split('?', 1)[0];
  if (request.method === 'GET' && assets.has(path)) {
    const asset = assets.get(path);
    response.writeHead(200, { 'Content-Type': asset.type });
    return response.end(asset.data);
  }
  if (request.method === 'GET' && path === '/api/health') {
    const health = {
      apiKeyRequired: apiKey.required,
      mode: provider.mode,
      addressParserMode: parser.mode,
      reverseValidationMode: config.reverse,
      wofPointCheckMode: config.wofPoint,
      confidenceScoringMode: config.confidenceScoring,
      confidenceMinScore: config.confidenceMinScore,
      confidenceMinMargin: config.confidenceMinMargin,
      addressConfirmation: confirmations.status(),
      localAddressPoints: localPoints.status(),
      adaptiveSearchMode: config.adaptiveSearch,
      vnNormalizationMode: config.vnNormalization,
      contextSearchMode: config.contextSearch,
      ruralSearchMode: config.ruralSearch,
      geonames: observer.status(),
      whosonfirst: wofObserver.status(),
      vnPolygon: vnPolygon.status(),
      administrative: adminResolver.status(),
      cache: cache.status(),
      dedup: dedup.status(),
      metrics,
    };
    if (provider.mode === 'off')
      return send(response, 200, {
        ready: true,
        ...health,
        geocoderStatus: 'disabled',
        reverseValidationStatus: config.reverse === 'off' ? 'disabled' : 'disabled_dependency',
      });
    try {
      return send(response, 200, { ready: true, ...health, ...(await provider.status()) });
    } catch (error) {
      return sendFailure(response, error, { ready: false, ...health });
    }
  }
  if (
    request.method !== 'POST' ||
    ![
      '/api/geocode',
      '/api/geocode/compact',
      '/api/address/convert',
      '/api/geocode/confirm',
      '/api/geocode/confirmed',
    ].includes(path)
  )
    return send(response, 404, { error: 'not_found' });
  if (!confirmationPaths.includes(path) && !apiKey.authorized(request.headers['x-api-key']))
    return send(response, 401, { error: 'invalid_api_key' });
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    return send(response, 415, { error: 'expected_json' });
  if (active >= maxRequests) return sendBusy(response);
  active++;
  try {
    const { data, error } = await readJson(request);
    if (error)
      return send(response, error, { error: error === 413 ? 'request_too_large' : 'invalid_json' });
    const address = data?.address;
    if (typeof address !== 'string' || !/[\p{L}\p{N}]/u.test(address) || address.length > 500)
      return send(response, 400, { error: 'invalid_address' });
    if (confirmationPaths.includes(path)) {
      if (confirmations.status().status !== 'ready')
        return send(response, 409, { error: 'confirmation_unavailable' });
      if (!confirmations.authorized(request.headers.authorization))
        return send(response, 401, { error: 'unauthorized' });
      if (path === '/api/geocode/confirmed')
        return send(response, 200, confirmations.lookup(address));
      const saved = confirmations.confirm(address, data.receipt);
      return send(response, saved.status === 'saved' ? 200 : 400, saved);
    }
    if (path === '/api/address/convert') {
      if (
        (data.direction !== undefined &&
          !['auto', 'old_to_new', 'new_to_old'].includes(data.direction)) ||
        [data.sourceDate, data.targetDate].some(
          (v) => v !== undefined && (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)),
        )
      )
        return send(response, 400, { error: 'invalid_conversion_options' });
      const { parts } = normalizeAddress(address, {
        vnNormalization: config.vnNormalization,
        ruralSearch: config.ruralSearch,
      });
      const result = adminResolver.convert(parts, {
        direction: data.direction,
        sourceDate: data.sourceDate,
        targetDate: data.targetDate,
        point: data.point,
      });
      const selected = result.selected ?? (result.status === 'exact' ? result.candidates[0] : null);
      const convertedAddress = selected
        ? [...parts.slice(0, -result.sourceChain.length), ...selected.chain].join(', ')
        : null;
      // Observe mode exposes the reference result but does not change geocode plans.
      return send(response, 200, { address, ...result, convertedAddress });
    }
    metrics.requests++;
    const key = inputKey(address);
    const result = await dedup.run(key, () => execute(address, key));
    if (result === null) return sendBusy(response);
    if (path === '/api/geocode/compact')
      return send(
        response,
        200,
        compactGeocodeResponse(address, result, { adminMode: config.admin }),
      );
    // Receipts and confirmations are request-time metadata; never persist them
    // in the response cache or share them through the deduplicator.
    const confirmationReady = confirmations.status().status === 'ready';
    const reviewCandidates = confirmationReady
      ? result.candidates.map((c) => {
          const receipt = confirmations.issue(address, c);
          return receipt ? { ...c, confirmationReceipt: receipt } : c;
        })
      : result.candidates;
    const saved = confirmations.authorized(request.headers.authorization)
      ? confirmations.lookup(address)
      : null;
    return send(response, 200, {
      ...result,
      candidates: reviewCandidates,
      ...(saved?.status === 'found' && { confirmedAddress: saved.confirmedAddress }),
    });
  } catch (error) {
    return sendFailure(response, error);
  } finally {
    active--;
  }
});
server.requestTimeout = 15000;
server.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1', () => {
  console.log('DRS geocoding (' + provider.mode + ') listening on port ' + server.address().port);
});
