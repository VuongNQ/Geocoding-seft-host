import { createAddressParser, inputKey } from '../address/index.ts';
import { createAdminBoundary, createAdminResolver } from '../administrative/index.ts';
import { cachedProvider, createCache, createDeduplicator } from '../cache/index.ts';
import {
  createLocalAddressPoints,
  createObserver,
  createVnPolygon,
  createWofObserver,
} from '../geodata/index.ts';
import { createGoong, type GoongPlace } from '../goong/index.ts';
import { digest } from '../shared/index.ts';
import { geocode } from './geocode.ts';
import { createProvider, NominatimError } from './provider.ts';
import type { AddressParser } from '../address/index.ts';
import type { BoundaryMode } from '../administrative/index.ts';
import type { Config, Env } from '../shared/index.ts';
import type { Fallback, GeocodeResult, Provider } from './types.ts';

type CachedResult = GeocodeResult & { cache: { status: 'hit' | 'miss' | 'disabled' } };

// Connects the data sources, the cache and the queue to the geocoder. HTTP stays in src/api.ts.
export function createGeocodeService(config: Config, env: Env = process.env) {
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
  const observer = createObserver(
    env.GEONAMES_DB ?? 'data/geonames.sqlite',
    config.geonames !== 'off',
  );
  const wofObserver = createWofObserver(
    env.WOF_DB ?? 'data/whosonfirst.sqlite',
    config.wof !== 'off',
  );
  const provider = createProvider({ mode: config.provider, baseUrl: env.NOMINATIM_URL });
  const goong = createGoong({
    mode: config.goong,
    apiKey: env.GOONG_API_KEY?.trim(),
    dailyLimit: config.goongDailyLimit,
    baseUrl: env.GOONG_URL?.trim() || undefined,
  });
  // Real coordinates must not mix with synthetic ones.
  const useGoong = config.goong === 'fallback' && config.provider === 'nominatim';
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
  const adminResolver = createAdminResolver({
    mode: config.admin,
    path: env.ADMIN_DB,
    boundary,
    enhanced: config.vnNormalization === 'apply',
  });
  // The expected ward comes from the resolver, so an observed one cannot change a result.
  const vnPolygon = createVnPolygon({
    mode: config.vnPolygon === 'apply' && config.admin !== 'apply' ? 'observe' : config.vnPolygon,
    path: env.VN_POLYGON_DB,
  });
  const sourceName = config.provider === 'fixture' ? 'fixture' : 'nominatim';
  const namespace =
    sourceName === 'fixture' || config.osmVersion
      ? digest([
          'drs-cache-v13',
          vnPolygon.status(),
          sourceName,
          config.osmVersion,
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
          // Absent when off, so that adding Goong did not empty existing caches.
          ...(useGoong ? ['goong-v1'] : []),
        ])
      : null;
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
  const cached = cachedProvider(measured, cache);

  // Every call is billed, so an empty answer is kept as long as a found one.
  const fallback: Fallback = {
    async search(address, options) {
      const key = ['goong', inputKey(address)];
      const hit: GoongPlace[] | undefined = await cache.get('search', key);
      if (hit !== undefined) return hit;
      const places = await goong.search(address, options);
      void cache.put('search', key, places);
      return places;
    },
  };

  function cacheable(result: GeocodeResult): boolean {
    return (
      result.searchStatus === 'complete' &&
      result.fallback?.status !== 'unavailable' &&
      !(result.vnPolygon?.status === 'unavailable' && vnPolygon.status().status === 'ready') &&
      result.geonames?.status !== 'unavailable' &&
      result.whosonfirst?.status !== 'unavailable' &&
      result.reverseValidation?.status !== 'unavailable' &&
      result.administrativeConversion?.reason !== 'catalog_unavailable'
    );
  }

  async function execute(address: string, key: string, signal: AbortSignal): Promise<CachedResult> {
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
      ...(useGoong && { fallback }),
      confidenceMinScore: config.confidenceMinScore,
      confidenceMinMargin: config.confidenceMinMargin,
      signal,
    });
    if (cacheable(result)) void cache.put('response', key, result, result.status !== 'candidate');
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
    goong,
    localPoints,
    lookUp,
    metrics,
    observer,
    parser,
    provider,
    vnPolygon,
    wofObserver,
  };
}
