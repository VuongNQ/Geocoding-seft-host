import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHandlers, type DatabaseStatus } from './handlers.ts';
import { createApiKey } from './modules/auth/index.ts';
import { createAddressConfirmations } from './modules/confirmations/index.ts';
import { openDatabase } from './modules/database/index.ts';
import { createGeocodeService } from './modules/geocoding/index.ts';
import {
  createJsonRoute,
  envelopeErrors,
  loadAssets,
  send,
  setSecurityHeaders,
  type RouteHandler,
} from './modules/http/index.ts';
import { readConfig } from './modules/shared/index.ts';

const config = readConfig();
const apiKey = createApiKey(process.env.GEOCODE_API_KEY);
const needsDatabase =
  config.geonames !== 'off' ||
  config.wof !== 'off' ||
  config.vnPolygon !== 'off' ||
  config.addressConfirmation !== 'off' ||
  // Holds the version of the OSM data that the cache keys need.
  (config.cache !== 'off' && config.provider !== 'fixture') ||
  ['observe', 'apply'].includes(config.admin);
// The sources are only opened here, so a database that is still starting is worth a wait.
const db = needsDatabase
  ? await openDatabase(process.env, { waitMs: 30_000, queryTimeoutMs: 3000 }).catch((error) => {
      console.error('Database unavailable, restart once it is ready:', error.message);
      return null;
    })
  : null;
const confirmations = await createAddressConfirmations({
  mode: config.addressConfirmation,
  providerMode: config.provider,
  token: process.env.ADDRESS_CONFIRMATION_TOKEN,
  db,
});
const service = await createGeocodeService(config, db);
async function databaseStatus(): Promise<DatabaseStatus> {
  if (!needsDatabase || !process.env.PGHOST) return 'disabled';
  // Null: it could not be opened, which is only tried at startup.
  if (!db) return 'unavailable';
  return db.query('SELECT 1').then(
    () => 'ready',
    () => 'unavailable',
  );
}
const handlers = createHandlers({ config, service, apiKey, confirmations, databaseStatus });

// API key, JSON content type, free slot, body, then the handler.
const jsonRoute = createJsonRoute({
  apiKey,
  maxRequests: config.maxConcurrent + config.maxQueued + 16,
});

const routes = new Map<string, RouteHandler>([
  ...(await loadAssets()),
  ['GET /api/health', handlers.health],
  // Only tells that the process answers: /api/health fails while Nominatim is down, which
  // restarting this service would not fix.
  ['GET /api/live', (_request, response) => send(response, 200, { live: true })],
  ['POST /api/geocode', jsonRoute(handlers.geocode, { errors: envelopeErrors })],
  ['POST /api/geocode/raw', jsonRoute(handlers.raw)],
  ['POST /api/geocode/compact', jsonRoute(handlers.compact)],
  ['POST /api/address/convert', jsonRoute(handlers.convert)],
  // These two have their own bearer token.
  ['POST /api/geocode/confirm', jsonRoute(handlers.confirm, { needsApiKey: false })],
  ['POST /api/geocode/confirmed', jsonRoute(handlers.confirmed, { needsApiKey: false })],
]);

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
  const handle = routes.get(request.method + ' ' + path);
  return handle ? handle(request, response) : send(response, 404, { error: 'not_found' });
});
server.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1', () => {
  const { port } = server.address() as AddressInfo;
  console.log('DRS geocoding (' + service.provider.mode + ') listening on port ' + port);
});
