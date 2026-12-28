export type Env = Record<string, string | undefined>;

export function mode<const T extends string>(
  env: Env,
  name: string,
  values: readonly T[],
  fallback: NoInfer<T>,
): T {
  const value = env[name] ?? fallback;
  const known = values.find((item) => item === value);
  if (known === undefined) throw new Error('Invalid ' + name + ': ' + value);
  return known;
}
export function positiveInt(env: Env, name: string, fallback: number, max: number): number {
  const value = Number(env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error('Invalid ' + name);
  return value;
}
export function nonNegativeInt(env: Env, name: string, fallback: number, max: number): number {
  const raw = env[name] ?? fallback;
  const value = raw === '' ? NaN : Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error('Invalid ' + name);
  return value;
}
function redisUrl(env: Env): string {
  const value = env.REDIS_URL?.trim() || 'redis://127.0.0.1:6379';
  // The value stays out of the error, it may contain a password.
  if (!URL.canParse(value) || !['redis:', 'rediss:'].includes(new URL(value).protocol))
    throw new Error('Invalid REDIS_URL');
  return value;
}
export function readConfig(env: Env = process.env) {
  return {
    provider: mode(env, 'GEOCODER_MODE', ['fixture', 'nominatim', 'off'], 'fixture'),
    geonames: mode(env, 'GEONAMES_MODE', ['off', 'observe'], 'observe'),
    wof: mode(env, 'WOF_MODE', ['off', 'observe'], 'observe'),
    vnPolygon: mode(env, 'VN_POLYGON_MODE', ['off', 'observe', 'apply'], 'apply'),
    wofPoint: mode(
      env,
      'WOF_POINT_CHECK_MODE',
      ['off', 'observe'],
      env.WOF_INCLUDE_BOUNDARIES === 'false' ? 'off' : 'observe',
    ),
    reverse: mode(env, 'REVERSE_VALIDATION_MODE', ['off', 'observe'], 'off'),
    admin: mode(env, 'ADMIN_RESOLVER_MODE', ['off', 'legacy', 'observe', 'apply'], 'legacy'),
    boundary: mode(env, 'ADMIN_BOUNDARY_MODE', ['off', 'observe', 'apply'], 'off'),
    confidenceScoring: mode(env, 'CONFIDENCE_SCORING_MODE', ['off', 'apply'], 'apply'),
    confidenceMinScore: positiveInt(env, 'CONFIDENCE_MIN_SCORE', 80, 100),
    confidenceMinMargin: positiveInt(env, 'CONFIDENCE_MIN_MARGIN', 10, 100),
    addressConfirmation: mode(env, 'ADDRESS_CONFIRMATION_MODE', ['off', 'apply'], 'off'),
    localPoints: mode(env, 'LOCAL_ADDRESS_POINTS_MODE', ['off', 'observe'], 'off'),
    adaptiveSearch: mode(env, 'ADAPTIVE_SEARCH_MODE', ['off', 'apply'], 'apply'),
    vnNormalization: mode(env, 'VN_NORMALIZATION_MODE', ['off', 'apply'], 'apply'),
    contextSearch: mode(env, 'CONTEXT_SEARCH_MODE', ['off', 'apply'], 'apply'),
    ruralSearch: mode(env, 'RURAL_SEARCH_MODE', ['off', 'apply'], 'apply'),
    dedup: mode(env, 'ADDRESS_DEDUP_MODE', ['off', 'exact'], 'off'),
    cache: mode(env, 'GEOCODE_CACHE_MODE', ['off', 'read_only', 'read_write'], 'off'),
    ttl: positiveInt(env, 'GEOCODE_CACHE_TTL_SECONDS', 86400, 31536000),
    negativeTtl: positiveInt(env, 'GEOCODE_CACHE_NEGATIVE_TTL_SECONDS', 900, 86400),
    redisUrl: redisUrl(env),
    maxConcurrent: positiveInt(env, 'GEOCODE_MAX_CONCURRENT', 4, 32),
    maxQueued: nonNegativeInt(env, 'GEOCODE_MAX_QUEUE', 16, 256),
    queueTimeoutMs: positiveInt(env, 'GEOCODE_QUEUE_TIMEOUT_MS', 5000, 30000),
    osmVersion: env.GEOCODE_SOURCE_VERSION?.trim() || '',
  };
}

export type Config = ReturnType<typeof readConfig>;
