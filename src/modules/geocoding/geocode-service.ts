import { createAddressParser, inputKey } from '../address/index.ts';
import { createAdminBoundary, createAdminResolver } from '../administrative/index.ts';
import {
  cachedProvider,
  createCache,
  createDeduplicator,
  createOsmVersion,
} from '../cache/index.ts';
import {
  createLocalAddressPoints,
  createObserver,
  createVnPolygon,
  createWofObserver,
} from '../geodata/index.ts';
import { digest } from '../shared/index.ts';
import { geocode } from './geocode.ts';
import { createProvider, NominatimError } from './provider.ts';
import type { AddressParser } from '../address/index.ts';
import type { BoundaryMode } from '../administrative/index.ts';
import type { Database } from '../database/index.ts';
import type { Config, Env } from '../shared/index.ts';
import type { GeocodeResult, Provider } from './types.ts';

type CachedResult = GeocodeResult & { cache: { status: 'hit' | 'miss' | 'disabled' } };

// Connects the data sources, the cache and the queue to the geocoder. HTTP stays in src/api.ts.
export async function createGeocodeService(
  config: Config,
  db: Database | null,
  env: Env = process.env,
) {
  const localPoints = createLocalAddressPoints({
    mode: config.localPoints,
    path: env.LOCAL_ADDRESS_POINTS_FILE ?? 'data/address-points.jsonl',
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
  const observer = await createObserver(db, config.geonames !== 'off');
  const wofObserver = await createWofObserver(db, config.wof !== 'off');
  const provider = createProvider({ mode: config.provider, baseUrl: env.NOMINATIM_URL });
  // The boundary check never does more than the resolver it supports.
  function boundaryMode(): BoundaryMode {
    if (['off', 'legacy'].includes(config.admin)) return 'off';
    if (config.admin === 'observe' && config.boundary === 'apply') return 'observe';
    return config.boundary;
  }
  const boundary = createAdminBoundary({
    mode: boundaryMode(),
    path: env.ADMIN_BOUNDARY_FILE,
  });
  const adminResolver = await createAdminResolver({
    mode: config.admin,
    db,
    boundary,
    enhanced: config.vnNormalization === 'apply',
  });
  // The expected ward comes from the resolver, so an observed one cannot change a result.
  const vnPolygon = await createVnPolygon({
    mode: config.vnPolygon === 'apply' && config.admin !== 'apply' ? 'observe' : config.vnPolygon,
    db,
  });
  const sourceName = config.provider === 'fixture' ? 'fixture' : 'nominatim';
  // With a database that could not be opened, the label is unknown: an old one from the
  // environment could bring back old results.
  const osmVersion =
    config.cache === 'off' || sourceName === 'fixture' || (!db && env.PGHOST)
      ? null
      : await createOsmVersion({ provider, db, initialLabel: config.osmVersion });
  const baseNamespace = digest([
    'drs-cache-v14',
    vnPolygon.status(),
    sourceName,
    'vn-rules-v2',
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
  ]);
  function namespace(): string | null {
    if (sourceName === 'fixture') return baseNamespace;
    const version = osmVersion?.current();
    return version ? digest([baseNamespace, version.label, version.dataUpdated]) : null;
  }
  const cache = createCache({
    mode: config.cache,
    url: config.redisUrl,
    ttl: config.ttl,
    negativeTtl: config.negativeTtl,
    namespace,
  });
  const dedup = createDeduplicator<CachedResult>(config.dedup === 'exact', config.maxConcurrent, {
    maxQueued: config.maxQueued,
    queueTimeoutMs: config.queueTimeoutMs,
  });
  const measured: Provider = {
    ...provider,
    async search(...args) {
      metrics.searchCalls++;
      return provider.search(...args);
    },
  };
  if (provider.reverse) {
    measured.reverse = async (...args) => {
      metrics.reverseCalls++;
      return provider.reverse!(...args);
    };
  }
  const measuredParser: AddressParser = {
    ...parser,
    async parse(...args) {
      metrics.parserCalls++;
      return parser.parse(...args);
    },
  };

  function cacheable(result: GeocodeResult): boolean {
    return (
      result.searchStatus === 'complete' &&
      !(result.vnPolygon?.status === 'unavailable' && vnPolygon.status().status === 'ready') &&
      result.geonames?.status !== 'unavailable' &&
      result.whosonfirst?.status !== 'unavailable' &&
      result.reverseValidation?.status !== 'unavailable' &&
      result.administrativeConversion?.reason !== 'catalog_unavailable'
    );
  }

  async function execute(address: string, key: string, signal: AbortSignal): Promise<CachedResult> {
    const lookupCache = cache.pinned();
    const hit = await lookupCache.get('response', key);
    if (hit) {
      metrics.responseHits++;
      return { ...hit, cache: { status: 'hit' } };
    }
    if (provider.mode === 'off') throw new NominatimError('geocoder_disabled');
    metrics.executions++;
    const failures = db?.failures();
    const cached = cachedProvider(measured, lookupCache);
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
      signal,
    });
    // A failed lookup can also have changed the search itself.
    if (cacheable(result) && db?.failures() === failures)
      void lookupCache.put('response', key, result, result.status !== 'candidate');
    return { ...result, cache: { status: config.cache === 'off' ? 'disabled' : 'miss' } };
  }

  // Resolves to null when the service is busy, rejects when signal aborts.
  function lookUp(address: string, signal?: AbortSignal): Promise<CachedResult | null> {
    metrics.requests++;
    const key = inputKey(address);
    return dedup.run(key, (jobSignal) => execute(address, key, jobSignal), signal);
  }

  return {
    adminResolver,
    cache,
    dedup,
    localPoints,
    lookUp,
    metrics,
    observer,
    osmVersion,
    parser,
    provider,
    vnPolygon,
    wofObserver,
  };
}
