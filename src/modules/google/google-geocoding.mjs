// Google Geocoding API v4, kept apart from the OSM pipeline: nothing here is cached, stored,
// logged, scored, or compared with other map data (Google Maps Platform Terms, 3.2.3).
const DEFAULT_BASE_URL = 'https://geocode.googleapis.com';
const DEFAULT_TIMEOUT_MS = 8000;
const FIELDS = [
  'placeId',
  'location',
  'granularity',
  'formattedAddress',
  'addressComponents',
  'types',
];
const FIELD_MASK = FIELDS.map((field) => 'results.' + field).join(',');

export class GoogleGeocodingError extends Error {
  constructor(reason, details = {}) {
    super(reason);
    this.details = { reason, ...details };
  }
}

function toResult(row) {
  const { latitude, longitude } = row?.location ?? {};
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new GoogleGeocodingError('invalid_response');
  }
  return {
    placeId: row.placeId ?? null,
    lat: latitude,
    lon: longitude,
    granularity: row.granularity ?? null,
    formattedAddress: row.formattedAddress ?? null,
    types: row.types ?? [],
    addressComponents: (row.addressComponents ?? []).map(({ longText, types }) => ({
      name: longText ?? null,
      types: types ?? [],
    })),
  };
}

// The error message of Google can name the Cloud project, so only its codes are passed on.
async function upstreamError(response) {
  const body = await response.json().catch(() => null);
  const code = body?.error?.status;
  const cause = Array.isArray(body?.error?.details)
    ? body.error.details.find((detail) => typeof detail?.reason === 'string')?.reason
    : undefined;
  return new GoogleGeocodingError('upstream_http', {
    upstreamStatus: response.status,
    ...(typeof code === 'string' && { upstreamCode: code }),
    ...(cause && { upstreamReason: cause }),
  });
}

export function createGoogleGeocoding({
  mode = 'off',
  apiKey = '',
  dailyLimit = 500,
  baseUrl = DEFAULT_BASE_URL,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = Date.now,
} = {}) {
  // Refuse to start rather than fail on the first lookup.
  if (mode === 'on' && !apiKey) {
    throw new Error('GOOGLE_GEOCODING_MODE=on needs GOOGLE_MAPS_API_KEY');
  }
  let day = null;
  let used = 0;
  // Counted in memory only, so a restart begins again: the hard limit is the quota in Google Cloud.
  function usedToday() {
    const today = new Date(now()).toISOString().slice(0, 10);
    if (today !== day) {
      day = today;
      used = 0;
    }
    return used;
  }

  async function get(path, parameters, callerSignal) {
    if (mode !== 'on') throw new GoogleGeocodingError('google_disabled');
    callerSignal?.throwIfAborted();
    if (usedToday() >= dailyLimit) {
      throw new GoogleGeocodingError('daily_limit_reached', { dailyLimit });
    }
    // A failed call counts too, because Google may already have billed it.
    used++;
    const url = new URL(path, baseUrl);
    url.search = new URLSearchParams({ ...parameters, languageCode: 'vi', regionCode: 'vn' });
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = callerSignal ? AbortSignal.any([timeout, callerSignal]) : timeout;
    try {
      const response = await fetch(url, {
        // The key goes in a header, so that it never appears in a URL.
        headers: {
          Accept: 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': FIELD_MASK,
        },
        redirect: 'error',
        signal,
      });
      if (!response.ok) throw await upstreamError(response);
      const body = await response.json();
      // Google leaves out empty fields, so an object without results means no match.
      const rows = body?.results ?? [];
      if (!body || typeof body !== 'object' || !Array.isArray(rows)) {
        throw new GoogleGeocodingError('invalid_response');
      }
      return rows.map(toResult);
    } catch (error) {
      if (error instanceof GoogleGeocodingError) throw error;
      // The caller gave up: not an upstream failure.
      callerSignal?.throwIfAborted();
      if (timeout.aborted) throw new GoogleGeocodingError('upstream_timeout');
      if (error instanceof SyntaxError) throw new GoogleGeocodingError('invalid_response');
      throw new GoogleGeocodingError('upstream_connection');
    }
  }

  return {
    // As a query parameter, because house numbers such as 53/5A contain slashes.
    geocode: (address, { signal } = {}) =>
      get('/v4/geocode/address', { addressQuery: address }, signal),
    reverse: (lat, lon, { signal } = {}) =>
      get('/v4/geocode/location/' + lat + ',' + lon, {}, signal),
    status: () => ({ mode, dailyLimit, usedToday: usedToday() }),
  };
}
