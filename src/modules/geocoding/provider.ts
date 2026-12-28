import type {
  ErrorDetails,
  NominatimRow,
  Provider,
  ReverseOptions,
  SearchOptions,
} from './types.ts';

export class NominatimError extends Error {
  declare details: ErrorDetails;
  constructor(reason: string, details: Record<string, unknown> = {}) {
    super(reason);
    this.details = { reason, ...details };
  }
}

function mockPlace(
  name: string,
  hierarchy: Record<string, string>,
  lat: number,
  lon: number,
  addresstype: string,
): NominatimRow {
  return {
    name,
    lat,
    lon,
    addresstype,
    display_name: [name, ...Object.values(hierarchy), 'Việt Nam'].join(', '),
    address: { ...hierarchy, country_code: 'vn' },
  };
}

// Synthetic coordinates and responses for demonstrating the UI and matching logic.
const fixtures = new Map<string, NominatimRow[]>([
  [
    'lộc giang, xã hoài ân, gia lai',
    [
      mockPlace(
        'Lộc Giang',
        { municipality: 'Xã Hoài Ân', state: 'Gia Lai' },
        14.28,
        108.95,
        'hamlet',
      ),
    ],
  ],
  [
    'phường bồng sơn, gia lai',
    [mockPlace('Phường Bồng Sơn', { state: 'Gia Lai' }, 14.43, 109.04, 'town')],
  ],
  [
    'thôn tân phú, xã phù mỹ bắc, gia lai',
    [mockPlace('Tân Phú', { municipality: 'Xã khác', state: 'Gia Lai' }, 14.17, 108.91, 'hamlet')],
  ],
]);

const MAX_TIMEOUT_MS = 8000;
const STRUCTURED_FIELDS = new Set(['street', 'city', 'county', 'state', 'postalcode']);

function invalid(parameter: string): NominatimError {
  return new NominatimError('invalid_request', { parameter });
}

function validateTimeout(timeoutMs = MAX_TIMEOUT_MS) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw invalid('timeoutMs');
  }
  return timeoutMs;
}

function coordinate(value: unknown, min: number, max: number, parameter: string): number {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) {
    throw invalid(parameter);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw invalid(parameter);
  return number;
}

// Use a soft geographic bias, never a bounded filter. Internally the supplied
// corners are understood as west, south, east, north (longitude/latitude).
function validateViewbox(viewbox: unknown): string {
  const parts = typeof viewbox === 'string' ? viewbox.split(',') : viewbox;
  if (!Array.isArray(parts) || parts.length !== 4) throw invalid('viewbox');
  const [west, south, east, north] = parts.map((part, i) =>
    coordinate(part, i % 2 ? -90 : -180, i % 2 ? 90 : 180, 'viewbox'),
  );
  if (west >= east || south >= north) throw invalid('viewbox');
  return [west, south, east, north].join(',');
}

function searchParameters(
  query: unknown,
  { structured, viewbox, includeNames }: SearchOptions = {},
): Record<string, string> {
  const parameters: Record<string, string> = {
    format: 'jsonv2',
    countrycodes: 'vn',
    addressdetails: '1',
    limit: '5',
    'accept-language': 'vi',
  };
  if (includeNames === true) parameters.namedetails = '1';
  if (structured !== undefined) {
    if (!structured || typeof structured !== 'object' || Array.isArray(structured))
      throw invalid('structured');
    let count = 0;
    for (const [key, value] of Object.entries(structured)) {
      if (!STRUCTURED_FIELDS.has(key)) throw invalid('structured');
      if (value === null || value === undefined || value === '') continue;
      if (typeof value !== 'string') throw invalid('structured');
      if (!value.trim()) continue;
      parameters[key] = value.trim();
      count++;
    }
    if (!count) throw invalid('structured');
  } else {
    if (typeof query !== 'string' || !query.trim()) throw invalid('q');
    parameters.q = query;
  }
  if (viewbox !== undefined) parameters.viewbox = validateViewbox(viewbox);
  return parameters;
}

function reverseParameters(lat: unknown, lon: unknown, { zoom = 18 }: ReverseOptions = {}) {
  if (!Number.isInteger(zoom) || zoom < 0 || zoom > 18) throw invalid('zoom');
  return {
    lat: coordinate(lat, -90, 90, 'lat'),
    lon: coordinate(lon, -180, 180, 'lon'),
    zoom,
    format: 'jsonv2',
    addressdetails: '1',
    'accept-language': 'vi',
  };
}

export function createProvider({
  mode = 'fixture',
  baseUrl,
}: {
  mode?: Provider['mode'];
  baseUrl?: string;
}): Provider {
  if (mode === 'off')
    return {
      mode,
      async search() {
        throw new NominatimError('geocoder_disabled');
      },
      async status() {
        return { status: 'disabled' };
      },
    };
  if (mode === 'fixture') {
    return {
      mode,
      async search(query, options = {}) {
        validateTimeout(options.timeoutMs);
        const parameters = searchParameters(query, options);
        // There are no structured fixtures: do not manufacture an address match.
        if (!parameters.q) return [];
        return fixtures.get(parameters.q.toLocaleLowerCase('vi')) ?? [];
      },
      async reverse(lat, lon, options = {}) {
        validateTimeout(options.timeoutMs);
        const parameters = reverseParameters(lat, lon, options);
        // Fixture-mode coordinates are synthetic, not real reverse geocoding.
        return (
          [...fixtures.values()]
            .flat()
            .find((row) => row.lat === parameters.lat && row.lon === parameters.lon) ?? null
        );
      },
      async status() {
        return { dataUpdated: null };
      },
    };
  }
  if (mode !== 'nominatim' || !baseUrl) throw new Error('Invalid geocoder configuration');
  const base = new URL(baseUrl);
  if (!['http:', 'https:'].includes(base.protocol)) throw new Error('Invalid Nominatim URL');

  // The response is not validated here, hence any.
  async function get(
    path: string,
    parameters: Record<string, string | number>,
    { timeoutMs, signal: callerSignal }: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<any> {
    const url = new URL(path, base);
    url.search = new URLSearchParams(parameters as Record<string, string>).toString();
    const timeout = AbortSignal.timeout(validateTimeout(timeoutMs));
    const signal = callerSignal ? AbortSignal.any([timeout, callerSignal]) : timeout;
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal,
      });
      if (!response.ok)
        throw new NominatimError('upstream_http', { upstreamStatus: response.status });
      return await response.json();
    } catch (error) {
      if (error instanceof NominatimError) throw error;
      // The caller gave up: not an upstream failure.
      callerSignal?.throwIfAborted();
      if (timeout.aborted) throw new NominatimError('upstream_timeout');
      if (error instanceof SyntaxError) throw new NominatimError('invalid_response');
      throw new NominatimError('upstream_connection');
    }
  }

  return {
    mode,
    async search(query, options = {}) {
      const rows = await get('/search', searchParameters(query, options), options);
      if (!Array.isArray(rows)) throw new NominatimError('invalid_response');
      return rows.slice(0, 5);
    },
    async reverse(lat, lon, options = {}) {
      const result = await get('/reverse', reverseParameters(lat, lon, options), options);
      if (
        !result ||
        typeof result !== 'object' ||
        Array.isArray(result) ||
        result.error ||
        !result.address ||
        typeof result.address !== 'object' ||
        Array.isArray(result.address)
      ) {
        throw new NominatimError('invalid_response');
      }
      // Nominatim reverse finds a nearby suitable OSM object, not necessarily
      // the supplied location's address. Preserve its raw response for the caller.
      return result;
    },
    async status() {
      const result = await get('/status', { format: 'json' });
      if (!Number.isInteger(result?.status)) throw new NominatimError('invalid_response');
      if (result.status !== 0)
        throw new NominatimError('database_not_ready', { statusCode: result.status });
      return { dataUpdated: result.data_updated ?? null, version: result.software_version ?? null };
    },
  };
}
