import { setTimeout as sleep } from 'node:timers/promises';
import type { Config } from '../shared/index.ts';

// Goong Geocode V2: https://help.goong.io/kb/rest-api-v2/geocode-rest-api-v2/geocode-v2/
// Every call is billed and sends the address outside, so geocode() only uses it when OSM
// has no suggestion.
const DEFAULT_BASE_URL = 'https://rsapi.goong.io';
const MAX_TIMEOUT_MS = 5000;
// The smallest plans allow 240 calls per minute.
const MIN_INTERVAL_MS = 250;
const VIETNAM_OFFSET_MS = 7 * 3600 * 1000;

export interface GoongAdmin {
  commune: string | null;
  // Only before the 2025 merger.
  district: string | null;
  province: string | null;
}

// What this service uses of a Goong result.
export interface GoongPlace {
  placeId: string | null;
  lat: number;
  lon: number;
  name: string | null;
  types: string[];
  label: string;
  admin: GoongAdmin;
  // The same place under the units before the merger.
  former: { label: string; admin: GoongAdmin } | null;
}

export class GoongError extends Error {
  declare details: { reason: string; upstreamStatus?: number; upstreamCode?: string };
  constructor(reason: string, details: { upstreamStatus?: number; upstreamCode?: string } = {}) {
    super(reason);
    this.details = { reason, ...details };
  }
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;
const toAdmin = (compound: any): GoongAdmin => ({
  commune: text(compound?.commune),
  district: text(compound?.district),
  province: text(compound?.province),
});
// Codes only: a message could repeat the address.
const upstreamCode = (value: unknown) =>
  typeof value === 'string' && /^[A-Z_]{1,40}$/.test(value) ? { upstreamCode: value } : {};

// The response is not validated before this, hence any.
function toPlace(row: any): GoongPlace | null {
  const { lat, lng } = row?.geometry?.location ?? {};
  const label = text(row?.formatted_address);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !label) return null;
  const formerLabel = text(row.deprecated_description);
  return {
    placeId: text(row.place_id),
    lat,
    lon: lng,
    name: text(row.name),
    types: Array.isArray(row.types) ? row.types.filter((t: unknown) => typeof t === 'string') : [],
    label,
    admin: toAdmin(row.compound),
    former:
      formerLabel && row.deprecated_compound
        ? { label: formerLabel, admin: toAdmin(row.deprecated_compound) }
        : null,
  };
}

export type Goong = ReturnType<typeof createGoong>;

export function createGoong({
  mode = 'off',
  apiKey = '',
  dailyLimit = 1000,
  baseUrl = DEFAULT_BASE_URL,
  minIntervalMs = MIN_INTERVAL_MS,
  now = Date.now,
}: {
  mode?: Config['goong'];
  apiKey?: string;
  dailyLimit?: number;
  baseUrl?: string;
  minIntervalMs?: number;
  now?: () => number;
} = {}) {
  // Refuse to start rather than run without the results the operator expects.
  if (mode !== 'off' && !apiKey) throw new Error('GOONG_MODE=' + mode + ' needs GOONG_API_KEY');
  let day = '';
  let used = 0;
  let nextStart = 0;
  let lastError: string | null = null;
  // Kept in memory: a restart, or a second instance, begins again from 0.
  function usedToday(): number {
    const today = new Date(now() + VIETNAM_OFFSET_MS).toISOString().slice(0, 10);
    if (today !== day) {
      day = today;
      used = 0;
    }
    return used;
  }

  async function request(address: string, signal: AbortSignal): Promise<GoongPlace[]> {
    const url = new URL('/v2/geocode', baseUrl);
    // Goong only accepts the key in the URL: never log the URL or a fetch error.
    url.search = new URLSearchParams({
      address,
      has_deprecated_administrative_unit: 'true',
      api_key: apiKey,
    }).toString();
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      const body: any = await response.json().catch(() => null);
      throw new GoongError('upstream_http', {
        upstreamStatus: response.status,
        ...upstreamCode(body?.error?.code),
      });
    }
    const body: any = await response.json();
    if (body?.status === 'ZERO_RESULTS') return [];
    if (body?.status !== 'OK') throw new GoongError('upstream_status', upstreamCode(body?.status));
    if (!Array.isArray(body.results)) throw new GoongError('invalid_response');
    return body.results.map(toPlace).filter((place: GoongPlace | null) => place !== null);
  }

  async function search(
    address: string,
    {
      timeoutMs = MAX_TIMEOUT_MS,
      signal: caller,
    }: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<GoongPlace[]> {
    caller?.throwIfAborted();
    if (mode === 'off') throw new GoongError('disabled');
    if (usedToday() >= dailyLimit) {
      lastError = 'daily_limit_reached';
      throw new GoongError(lastError);
    }
    // Counted before the call: a failed one may be billed too.
    used++;
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, MAX_TIMEOUT_MS)));
    const signal = caller ? AbortSignal.any([timeout, caller]) : timeout;
    const start = Math.max(Date.now(), nextStart);
    nextStart = start + minIntervalMs;
    try {
      if (start > Date.now()) await sleep(start - Date.now(), undefined, { signal });
      const places = await request(address, signal);
      lastError = null;
      return places;
    } catch (error) {
      // The caller gave up: not a Goong failure.
      caller?.throwIfAborted();
      const failure =
        error instanceof GoongError
          ? error
          : new GoongError(
              timeout.aborted
                ? 'upstream_timeout'
                : error instanceof SyntaxError
                  ? 'invalid_response'
                  : 'upstream_connection',
            );
      lastError = failure.details.upstreamCode ?? failure.details.reason;
      throw failure;
    }
  }

  return {
    search,
    status: () => ({ mode, dailyLimit, usedToday: usedToday(), lastError }),
  };
}
