import type { ServerResponse } from 'node:http';
import type { createApiKey } from './modules/auth/index.ts';
import type { createAddressConfirmations } from './modules/confirmations/index.ts';
import {
  compactGeocodeResponse,
  geocodeItem,
  itemErrors,
  normalizeAddress,
  withGoogleMapsUrl,
  type createGeocodeService,
} from './modules/geocoding/index.ts';
import {
  send,
  sendBusy,
  sendEnvelope,
  sendFailure,
  sendIncomplete,
  shareFor,
  type JsonContext,
  type RouteHandler,
} from './modules/http/index.ts';
import type { Config } from './modules/shared/index.ts';

interface Dependencies {
  config: Config;
  service: Awaited<ReturnType<typeof createGeocodeService>>;
  apiKey: ReturnType<typeof createApiKey>;
  confirmations: Awaited<ReturnType<typeof createAddressConfirmations>>;
  databaseStatus: () => Promise<DatabaseStatus>;
}
export type DatabaseStatus = 'ready' | 'unavailable' | 'disabled';
interface AddressContext extends JsonContext {
  address: string;
}
interface MapContext extends AddressContext {
  includeGoogleMapsUrl: boolean;
}
type Handler<Context> = (context: Context) => unknown;

const isAddress = (value: unknown): value is string =>
  typeof value === 'string' && /[\p{L}\p{N}]/u.test(value) && value.length <= 500;
const isOptionalDate = (value: unknown): boolean =>
  value === undefined || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value));

const sendUnconfirmed = (response: ServerResponse) =>
  send(response, 409, { error: 'confirmation_unavailable' });

function withAddress(handle: Handler<AddressContext>): Handler<JsonContext> {
  return (context) => {
    const address = context.data?.address;
    if (!isAddress(address)) return send(context.response, 400, { error: 'invalid_address' });
    return handle({ ...context, address });
  };
}

// Links are added per request, so cached and deduplicated results stay link-free.
function withMapOption(handle: Handler<MapContext>): Handler<AddressContext> {
  return (context) => {
    const { includeGoogleMapsUrl = false } = context.data;
    if (typeof includeGoogleMapsUrl !== 'boolean') {
      return send(context.response, 400, { error: 'invalid_include_google_maps_url' });
    }
    return handle({ ...context, includeGoogleMapsUrl });
  };
}

// What each route of src/api.ts does once its request has been accepted.
export function createHandlers({
  config,
  service,
  apiKey,
  confirmations,
  databaseStatus,
}: Dependencies) {
  const { adminResolver, lookUp, provider } = service;
  // /api/health needs no key, so repeated calls must not add load on Nominatim.
  const providerStatus = shareFor(1000, () => provider.status());
  const sharedDatabaseStatus = shareFor(1000, databaseStatus);
  // Synthetic coordinates must not pass for real ones where they are stored.
  const providerName = provider.mode === 'fixture' ? 'fixture' : 'nominatim';

  // Wraps the operator endpoints, which have their own bearer token.
  function withConfirmationToken(handle: Handler<AddressContext>): Handler<AddressContext> {
    return (context) => {
      const { request, response } = context;
      if (confirmations.status().status !== 'ready') {
        return sendUnconfirmed(response);
      }
      if (!confirmations.authorized(request.headers.authorization)) {
        return send(response, 401, { error: 'unauthorized' });
      }
      return handle(context);
    };
  }

  const health: RouteHandler = async (_request, response) => {
    const database = await sharedDatabaseStatus();
    // These sources know if they were loaded at startup, not if they can still be read. The
    // administrative catalog is held in memory and needs no database after that.
    const readable = <T extends { status: string }>(source: T) =>
      database === 'unavailable' && source.status === 'ready'
        ? { ...source, status: 'unavailable' }
        : source;
    const details = {
      apiKeyRequired: apiKey.required,
      mode: provider.mode,
      addressParserMode: service.parser.mode,
      reverseValidationMode: config.reverse,
      wofPointCheckMode: config.wofPoint,
      confidenceScoringMode: config.confidenceScoring,
      confidenceMinScore: config.confidenceMinScore,
      confidenceMinMargin: config.confidenceMinMargin,
      database: { status: database },
      addressConfirmation: readable(confirmations.status()),
      localAddressPoints: service.localPoints.status(),
      adaptiveSearchMode: config.adaptiveSearch,
      vnNormalizationMode: config.vnNormalization,
      contextSearchMode: config.contextSearch,
      ruralSearchMode: config.ruralSearch,
      geonames: readable(service.observer.status()),
      whosonfirst: readable(service.wofObserver.status()),
      vnPolygon: readable(service.vnPolygon.status()),
      administrative: adminResolver.status(),
      cache: { ...service.cache.status(), osmVersion: service.osmVersion?.current() ?? null },
      dedup: service.dedup.status(),
      metrics: service.metrics,
    };
    if (provider.mode === 'off') {
      return send(response, 200, {
        ready: true,
        ...details,
        geocoderStatus: 'disabled',
        reverseValidationStatus: config.reverse === 'off' ? 'disabled' : 'disabled_dependency',
      });
    }
    try {
      return send(response, 200, { ready: true, ...details, ...(await providerStatus()) });
    } catch (error) {
      return sendFailure(response, error, { ready: false, ...details });
    }
  };

  // Called by 101-hds-drs-map, with its request item, result and envelope.
  async function geocode({ response, data, signal }: JsonContext) {
    const errors = itemErrors(data);
    if (errors.length) {
      return sendEnvelope(response, 422, 'Cannot process the given data', { errors });
    }
    const result = await geocodeItem(data, lookUp, { signal, provider: providerName });
    return sendEnvelope(response, 200, 'OK', result);
  }

  async function compact({ response, address, signal, includeGoogleMapsUrl }: MapContext) {
    const result = await lookUp(address, signal);
    if (result === null) return sendBusy(response);
    // Without this, a caller would record a failed search as an address that does not exist.
    if (result.searchStatus !== 'complete' && result.status === 'unresolved') {
      return sendIncomplete(response, result.searchStopReason);
    }
    const options = { adminMode: config.admin, includeGoogleMapsUrl };
    return send(response, 200, compactGeocodeResponse(address, result, options));
  }

  // The full evidence, for the page, the scripts and address confirmations.
  async function raw({ request, response, address, signal, includeGoogleMapsUrl }: MapContext) {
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
      ? await confirmations.lookup(address)
      : null;
    return send(response, 200, {
      ...result,
      candidates,
      ...(includeGoogleMapsUrl && { suggested: withGoogleMapsUrl(result.suggested) }),
      ...(saved?.status === 'found' && { confirmedAddress: saved.confirmedAddress }),
    });
  }

  function convert({ response, address, data }: AddressContext) {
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

  async function confirm({ response, address, data }: AddressContext) {
    const saved = await confirmations.confirm(address, data.receipt);
    if (saved.status === 'unavailable') return sendUnconfirmed(response);
    return send(response, saved.status === 'saved' ? 200 : 400, saved);
  }

  async function confirmed({ response, address }: AddressContext) {
    const saved = await confirmations.lookup(address);
    if (saved.status === 'unavailable') return sendUnconfirmed(response);
    return send(response, 200, saved);
  }

  return {
    health,
    geocode,
    raw: withAddress(withMapOption(raw)),
    compact: withAddress(withMapOption(compact)),
    convert: withAddress(convert),
    confirm: withAddress(withConfirmationToken(confirm)),
    confirmed: withAddress(withConfirmationToken(confirmed)),
  };
}
