export class NominatimError extends Error {
  constructor(reason, details = {}) {
    super(reason);
    this.details = { reason, ...details };
  }
}

function mockPlace(name, hierarchy, lat, lon, addresstype) {
  return {
    name, lat, lon, addresstype,
    display_name: [name, ...Object.values(hierarchy), 'Việt Nam'].join(', '),
    address: { ...hierarchy, country_code: 'vn' },
  };
}

// Synthetic coordinates and responses for demonstrating the UI and matching logic.
const fixtures = new Map([
  ['lộc giang, xã hoài ân, gia lai', [
    mockPlace('Lộc Giang', { municipality: 'Xã Hoài Ân', state: 'Gia Lai' }, 14.28, 108.95, 'hamlet'),
  ]],
  ['phường bồng sơn, gia lai', [
    mockPlace('Phường Bồng Sơn', { state: 'Gia Lai' }, 14.43, 109.04, 'town'),
  ]],
  ['thôn tân phú, xã phù mỹ bắc, gia lai', [
    mockPlace('Tân Phú', { municipality: 'Xã khác', state: 'Gia Lai' }, 14.17, 108.91, 'hamlet'),
  ]],
]);

export function createProvider({ mode = 'fixture', baseUrl }) {
  if (mode === 'fixture') {
    return {
      mode,
      async search(query) { return fixtures.get(query.toLocaleLowerCase('vi')) ?? []; },
      async status() { return { dataUpdated: null }; },
    };
  }
  if (mode !== 'nominatim' || !baseUrl) throw new Error('Invalid geocoder configuration');
  const base = new URL(baseUrl);
  if (!['http:', 'https:'].includes(base.protocol)) throw new Error('Invalid Nominatim URL');

  async function get(path, parameters) {
    const url = new URL(path, base);
    url.search = new URLSearchParams(parameters);
    const signal = AbortSignal.timeout(8000);
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json' }, redirect: 'error', signal,
      });
      if (!response.ok) throw new NominatimError('upstream_http', { upstreamStatus: response.status });
      return await response.json();
    } catch (error) {
      if (error instanceof NominatimError) throw error;
      if (signal.aborted) throw new NominatimError('upstream_timeout');
      if (error instanceof SyntaxError) throw new NominatimError('invalid_response');
      throw new NominatimError('upstream_connection');
    }
  }

  return {
    mode,
    async search(query) {
      const rows = await get('/search', {
        q: query, format: 'jsonv2', countrycodes: 'vn', addressdetails: '1',
        limit: '5', 'accept-language': 'vi',
      });
      if (!Array.isArray(rows)) throw new NominatimError('invalid_response');
      return rows.slice(0, 5);
    },
    async status() {
      const result = await get('/status', { format: 'json' });
      if (!Number.isInteger(result?.status)) throw new NominatimError('invalid_response');
      if (result.status !== 0) throw new NominatimError('database_not_ready', { statusCode: result.status });
      return { dataUpdated: result.data_updated ?? null, version: result.software_version ?? null };
    },
  };
}
