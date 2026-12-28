import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { createApiKey } from './modules/auth/index.ts';
import { createAddressConfirmations } from './modules/confirmations/index.ts';
import {
  compactGeocodeResponse,
  createGeocodeService,
  geocodeItem,
  itemErrors,
  normalizeAddress,
  withGoogleMapsUrl,
} from './modules/geocoding/index.ts';
import {
  disconnectSignal,
  readJson,
  send,
  sendBusy,
  sendEnvelope,
  sendFailure,
  sendIncomplete,
  setSecurityHeaders,
  shareFor,
} from './modules/http/index.ts';
import { readConfig } from './modules/shared/index.ts';

interface AddressContext {
  request: IncomingMessage;
  response: ServerResponse;
  address: string;
  // The request body: only its address has been validated.
  data: any;
  signal: AbortSignal;
}
interface MapContext extends AddressContext {
  includeGoogleMapsUrl: boolean;
}
type Handler<Context = AddressContext> = (context: Context) => unknown;
interface AddressRoute {
  apiKey: boolean;
  handle: Handler;
}

const config = readConfig();
const apiKey = createApiKey(process.env.GEOCODE_API_KEY);
const confirmations = createAddressConfirmations({
  mode: config.addressConfirmation,
  providerMode: config.provider,
  token: process.env.ADDRESS_CONFIRMATION_TOKEN,
  path: process.env.ADDRESS_CONFIRMATION_DB ?? 'data/cache/address-confirmations.sqlite',
});
const {
  adminResolver,
  cache,
  dedup,
  goong,
  localPoints,
  lookUp,
  metrics,
  observer,
  parser,
  provider,
  vnPolygon,
  wofObserver,
} = createGeocodeService(config);
// /api/health needs no key, so repeated calls must not add load on Nominatim.
const providerStatus = shareFor(1000, () => provider.status());
const assets = new Map<string, { type: string; data: Buffer }>(
  await Promise.all(
    [
      ['/', 'index.html', 'text/html'],
      ['/app.js', 'app.js', 'text/javascript'],
      ['/styles.css', 'styles.css', 'text/css'],
    ].map(async ([path, file, type]): Promise<[string, { type: string; data: Buffer }]> => [
      path,
      {
        type: type + '; charset=utf-8',
        data: await readFile(new URL('../public/' + file, import.meta.url)),
      },
    ]),
  ),
);

async function handleHealth(response: ServerResponse) {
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
    goong: goong.status(),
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
function withConfirmationToken(handle: Handler): Handler {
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

function handleConfirm({ response, address, data }: AddressContext) {
  const saved = confirmations.confirm(address, data.receipt);
  return send(response, saved.status === 'saved' ? 200 : 400, saved);
}

function handleConfirmed({ response, address }: AddressContext) {
  return send(response, 200, confirmations.lookup(address));
}

const isOptionalDate = (value: unknown): boolean =>
  value === undefined || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value));

function handleConvert({ response, address, data }: AddressContext) {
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
    ? [...parts.slice(0, -result.sourceChain!.length), ...selected.chain].join(', ')
    : null;
  // Observe mode exposes the reference result but does not change geocode plans.
  return send(response, 200, { address, ...result, convertedAddress });
}

// Links are added per request, so cached and deduplicated results stay link-free.
function withMapOption(handle: Handler<MapContext>): Handler {
  return (context) => {
    const { includeGoogleMapsUrl = false } = context.data;
    if (typeof includeGoogleMapsUrl !== 'boolean') {
      return send(context.response, 400, { error: 'invalid_include_google_maps_url' });
    }
    return handle({ ...context, includeGoogleMapsUrl });
  };
}

async function handleGeocodeCompact({
  response,
  address,
  signal,
  includeGoogleMapsUrl,
}: MapContext) {
  const result = await lookUp(address, signal);
  if (result === null) return sendBusy(response);
  // Without this, a caller would record a failed search as an address that does not exist.
  if (result.searchStatus !== 'complete' && result.status === 'unresolved') {
    return sendIncomplete(response, result.searchStopReason);
  }
  return send(
    response,
    200,
    compactGeocodeResponse(address, result, { adminMode: config.admin, includeGoogleMapsUrl }),
  );
}

// The full evidence, for the page, the scripts and address confirmations.
async function handleGeocodeRaw({
  request,
  response,
  address,
  signal,
  includeGoogleMapsUrl,
}: MapContext) {
  const result = await lookUp(address, signal);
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

const addressRoutes = new Map<string, AddressRoute>([
  ['/api/geocode/raw', { apiKey: true, handle: withMapOption(handleGeocodeRaw) }],
  ['/api/geocode/compact', { apiKey: true, handle: withMapOption(handleGeocodeCompact) }],
  ['/api/address/convert', { apiKey: true, handle: handleConvert }],
  ['/api/geocode/confirm', { apiKey: false, handle: withConfirmationToken(handleConfirm) }],
  ['/api/geocode/confirmed', { apiKey: false, handle: withConfirmationToken(handleConfirmed) }],
]);

const isJson = (request: IncomingMessage): boolean =>
  request.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json';
const isAddress = (value: unknown): value is string =>
  typeof value === 'string' && /[\p{L}\p{N}]/u.test(value) && value.length <= 500;

// Bodies being read and requests joined to an identical one also count here.
const maxRequests = config.maxConcurrent + config.maxQueued + 16;
let active = 0;

async function handleAddressRequest(
  request: IncomingMessage,
  response: ServerResponse,
  route: AddressRoute,
) {
  if (route.apiKey && !apiKey.authorized(request.headers['x-api-key'])) {
    return send(response, 401, { error: 'invalid_api_key' });
  }
  if (!isJson(request)) return send(response, 415, { error: 'expected_json' });
  if (active >= maxRequests) return sendBusy(response);
  active++;
  const signal = disconnectSignal(response);
  try {
    const { data, status, error } = await readJson(request);
    if (error) return send(response, status, { error });
    const address = data?.address;
    if (!isAddress(address)) return send(response, 400, { error: 'invalid_address' });
    return await route.handle({ request, response, address, data, signal });
  } catch (error) {
    if (signal.aborted) return;
    return sendFailure(response, error);
  } finally {
    active--;
  }
}

// Synthetic coordinates must not pass for real ones where they are stored.
const providerName = provider.mode === 'fixture' ? 'fixture' : 'nominatim';

// Called by 101-hds-drs-map, with its request item, result and envelope.
async function handleGeocode(request: IncomingMessage, response: ServerResponse) {
  if (!apiKey.authorized(request.headers['x-api-key'])) {
    return sendEnvelope(response, 401, 'Invalid API key');
  }
  if (!isJson(request)) return sendEnvelope(response, 415, 'Expected application/json');
  if (active >= maxRequests) {
    response.setHeader('Retry-After', '2');
    return sendEnvelope(response, 429, 'Service busy');
  }
  active++;
  const signal = disconnectSignal(response);
  try {
    const { data, status, error } = await readJson(request);
    if (status === 413) return sendEnvelope(response, 413, 'Request too large');
    const errors = error ? [{ loc: ['body'], msg: 'invalid JSON' }] : itemErrors(data);
    if (errors.length) {
      return sendEnvelope(response, 422, 'Cannot process the given data', { errors });
    }
    return sendEnvelope(
      response,
      200,
      'OK',
      await geocodeItem(data, lookUp, { signal, provider: providerName }),
    );
  } catch {
    if (signal.aborted) return;
    return sendEnvelope(response, 500, 'Internal server error');
  } finally {
    active--;
  }
}

// Node applies the longer of the two timeouts to the body, whichever name it has,
// so headersTimeout (60 s by default) must stay below requestTimeout.
const timeouts = {
  headersTimeout: 10_000,
  requestTimeout: 15_000,
  connectionsCheckingInterval: 5000,
};
const server = createServer(timeouts, (request, response) => {
  setSecurityHeaders(response);
  const path = request.url!.split('?', 1)[0];
  if (request.method === 'GET') {
    const asset = assets.get(path);
    if (asset) return response.writeHead(200, { 'Content-Type': asset.type }).end(asset.data);
    if (path === '/api/health') return handleHealth(response);
  }
  if (request.method === 'POST' && path === '/api/geocode') return handleGeocode(request, response);
  const route = request.method === 'POST' && addressRoutes.get(path);
  if (!route) return send(response, 404, { error: 'not_found' });
  return handleAddressRequest(request, response, route);
});
server.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1', () => {
  console.log(
    'DRS geocoding (' +
      provider.mode +
      ') listening on port ' +
      (server.address() as AddressInfo).port,
  );
});
