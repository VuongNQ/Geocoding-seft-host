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
import { withGoogleMapsUrl } from './google-maps.mjs';
import { readJson, send, sendBusy, sendFailure, setSecurityHeaders, shareFor } from './http.mjs';

const config = readConfig();
const apiKey = createApiKey(process.env.GEOCODE_API_KEY);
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
const provider = createProvider({ mode: config.provider, baseUrl: process.env.NOMINATIM_URL });
// /api/health needs no key, so repeated calls must not add load on Nominatim.
const providerStatus = shareFor(1000, () => provider.status());
// The boundary check never does more than the resolver it supports.
function boundaryMode() {
  if (['off', 'legacy'].includes(config.admin)) return 'off';
  if (config.admin === 'observe' && config.boundary === 'apply') return 'observe';
  return config.boundary;
}
const boundary = createAdminBoundary({
  mode: boundaryMode(),
  path: process.env.ADMIN_BOUNDARY_FILE,
});
const adminResolver = createAdminResolver({
  mode: config.admin,
  path: process.env.ADMIN_DB,
  boundary,
  enhanced: config.vnNormalization === 'apply',
});
// The expected ward comes from the resolver, so an observed one cannot change a result.
const vnPolygon = createVnPolygon({
  mode: config.vnPolygon === 'apply' && config.admin !== 'apply' ? 'observe' : config.vnPolygon,
  path: process.env.VN_POLYGON_DB,
});
const sourceName = config.provider === 'fixture' ? 'fixture' : 'nominatim';
const namespace =
  sourceName === 'fixture' || config.osmVersion
    ? digest([
        'drs-cache-v8',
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
if (provider.reverse) {
  measured.reverse = async (...args) => {
    metrics.reverseCalls++;
    return provider.reverse(...args);
  };
}
const measuredParser = {
  ...parser,
  async parse(...args) {
    metrics.parserCalls++;
    return parser.parse(...args);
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

async function handleHealth(response) {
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
  if (provider.mode === 'off') {
    return send(response, 200, {
      ready: true,
      ...health,
      geocoderStatus: 'disabled',
      reverseValidationStatus: config.reverse === 'off' ? 'disabled' : 'disabled_dependency',
    });
  }
  try {
    return send(response, 200, { ready: true, ...health, ...(await providerStatus()) });
  } catch (error) {
    return sendFailure(response, error, { ready: false, ...health });
  }
}

// Wraps the operator endpoints, which have their own bearer token.
function withConfirmationToken(handle) {
  return (context) => {
    const { request, response } = context;
    if (confirmations.status().status !== 'ready') {
      return send(response, 409, { error: 'confirmation_unavailable' });
    }
    if (!confirmations.authorized(request.headers.authorization)) {
      return send(response, 401, { error: 'unauthorized' });
    }
    return handle(context);
  };
}

function handleConfirm({ response, address, data }) {
  const saved = confirmations.confirm(address, data.receipt);
  return send(response, saved.status === 'saved' ? 200 : 400, saved);
}

function handleConfirmed({ response, address }) {
  return send(response, 200, confirmations.lookup(address));
}

const isOptionalDate = (value) =>
  value === undefined || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value));

function handleConvert({ response, address, data }) {
  const { direction, sourceDate, targetDate, point } = data;
  if (
    ![undefined, 'auto', 'old_to_new', 'new_to_old'].includes(direction) ||
    !isOptionalDate(sourceDate) ||
    !isOptionalDate(targetDate)
  ) {
    return send(response, 400, { error: 'invalid_conversion_options' });
  }
  const { parts } = normalizeAddress(address, {
    vnNormalization: config.vnNormalization,
    ruralSearch: config.ruralSearch,
  });
  const result = adminResolver.convert(parts, { direction, sourceDate, targetDate, point });
  const selected = result.selected ?? (result.status === 'exact' ? result.candidates[0] : null);
  const convertedAddress = selected
    ? [...parts.slice(0, -result.sourceChain.length), ...selected.chain].join(', ')
    : null;
  // Observe mode exposes the reference result but does not change geocode plans.
  return send(response, 200, { address, ...result, convertedAddress });
}

// Resolves to null when the service is busy.
function lookUp(address) {
  metrics.requests++;
  const key = inputKey(address);
  return dedup.run(key, () => execute(address, key));
}

// Links are added per request, so cached and deduplicated results stay link-free.
function withMapOption(handle) {
  return (context) => {
    const { includeGoogleMapsUrl = false } = context.data;
    if (typeof includeGoogleMapsUrl !== 'boolean') {
      return send(context.response, 400, { error: 'invalid_include_google_maps_url' });
    }
    return handle({ ...context, includeGoogleMapsUrl });
  };
}

async function handleGeocodeCompact({ response, address, includeGoogleMapsUrl }) {
  const result = await lookUp(address);
  if (result === null) return sendBusy(response);
  return send(
    response,
    200,
    compactGeocodeResponse(address, result, { adminMode: config.admin, includeGoogleMapsUrl }),
  );
}

async function handleGeocode({ request, response, address, includeGoogleMapsUrl }) {
  const result = await lookUp(address);
  if (result === null) return sendBusy(response);
  // Receipts and confirmations are request-time metadata; never persist them
  // in the response cache or share them through the deduplicator.
  const candidates = result.candidates.map((candidate) => {
    const receipt = confirmations.issue(address, candidate);
    const shown = includeGoogleMapsUrl ? withGoogleMapsUrl(candidate) : candidate;
    return receipt ? { ...shown, confirmationReceipt: receipt } : shown;
  });
  const saved = confirmations.authorized(request.headers.authorization)
    ? confirmations.lookup(address)
    : null;
  return send(response, 200, {
    ...result,
    candidates,
    ...(includeGoogleMapsUrl && { suggested: withGoogleMapsUrl(result.suggested) }),
    ...(saved?.status === 'found' && { confirmedAddress: saved.confirmedAddress }),
  });
}

const addressRoutes = new Map([
  ['/api/geocode', { apiKey: true, handle: withMapOption(handleGeocode) }],
  ['/api/geocode/compact', { apiKey: true, handle: withMapOption(handleGeocodeCompact) }],
  ['/api/address/convert', { apiKey: true, handle: handleConvert }],
  ['/api/geocode/confirm', { apiKey: false, handle: withConfirmationToken(handleConfirm) }],
  ['/api/geocode/confirmed', { apiKey: false, handle: withConfirmationToken(handleConfirmed) }],
]);

const isJson = (request) =>
  request.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json';
const isAddress = (value) =>
  typeof value === 'string' && /[\p{L}\p{N}]/u.test(value) && value.length <= 500;

// Bodies being read and requests joined to an identical one also count here.
const maxRequests = config.maxConcurrent + config.maxQueued + 16;
let active = 0;

async function handleAddressRequest(request, response, route) {
  if (route.apiKey && !apiKey.authorized(request.headers['x-api-key'])) {
    return send(response, 401, { error: 'invalid_api_key' });
  }
  if (!isJson(request)) return send(response, 415, { error: 'expected_json' });
  if (active >= maxRequests) return sendBusy(response);
  active++;
  try {
    const { data, status, error } = await readJson(request);
    if (error) return send(response, status, { error });
    const address = data?.address;
    if (!isAddress(address)) return send(response, 400, { error: 'invalid_address' });
    return await route.handle({ request, response, address, data });
  } catch (error) {
    return sendFailure(response, error);
  } finally {
    active--;
  }
}

const server = createServer((request, response) => {
  setSecurityHeaders(response);
  const path = request.url.split('?', 1)[0];
  if (request.method === 'GET') {
    const asset = assets.get(path);
    if (asset) return response.writeHead(200, { 'Content-Type': asset.type }).end(asset.data);
    if (path === '/api/health') return handleHealth(response);
  }
  const route = request.method === 'POST' && addressRoutes.get(path);
  if (!route) return send(response, 404, { error: 'not_found' });
  return handleAddressRequest(request, response, route);
});
server.requestTimeout = 15000;
server.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1', () => {
  console.log('DRS geocoding (' + provider.mode + ') listening on port ' + server.address().port);
});
