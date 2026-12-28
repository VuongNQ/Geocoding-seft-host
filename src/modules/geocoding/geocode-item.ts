import {
  addressGeocode,
  failedGeocode,
  type Choice,
  type GeocodeRecord,
} from './address-geocode.ts';
import { distanceMeters } from './confidence-scoring.ts';
import { hasCoordinates } from './coordinates.ts';
import { NominatimError } from './provider.ts';
import type { Candidate, GeocodeResult } from './types.ts';

// One item and its result, as in POST /api/v1/geocodes/batch of 101-hds-drs-map
// (src/api/v1/schemas/geocode.py), plus geocode, the row to store in its address_geocodes.
// Change both services together.
const MAX_LENGTHS = { address: 500, external_ref: 50, address_type: 20 };
const TIMEOUT_MS = 30_000;

export interface GeocodeItem {
  address: string;
  external_ref?: string | null;
  address_type?: string | null;
}

interface ItemOutcome {
  status: 'LOCATED' | 'NO_GEOCODE' | 'GEOCODING_UNAVAILABLE';
  location?: { lat: number; lng: number };
  is_approximate_location?: boolean;
  geocode?: GeocodeRecord;
}

// Resolves to null when the service is busy.
type LookUp = (address: string, signal: AbortSignal) => Promise<GeocodeResult | null>;
interface LocateOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  provider: string;
}

const NO_GEOCODE: ItemOutcome = { status: 'NO_GEOCODE' };
const GEOCODING_UNAVAILABLE: ItemOutcome = { status: 'GEOCODING_UNAVAILABLE' };

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const hasText = (address: string): boolean => /[\p{L}\p{N}]/u.test(address);

// The errors never repeat the input, it may hold a customer address.
export function itemErrors(item: unknown): { loc: string[]; msg: string }[] {
  if (!isObject(item)) return [{ loc: ['body'], msg: 'must be an object' }];
  return Object.entries(MAX_LENGTHS)
    .filter(([field, maxLength]) => {
      const value = item[field];
      if (field !== 'address' && (value === undefined || value === null)) return false;
      return typeof value !== 'string' || [...value].length > maxLength;
    })
    .map(([field, maxLength]) => ({
      loc: ['body', field],
      msg: `must be a string of at most ${maxLength} characters`,
    }));
}

// A road may cross two wards. Farther apart, they are two places with the same name.
const SAME_PLACE_METERS = 2000;

// A split ward leaves "Ấp 8" in two current wards: nothing tells which one is meant.
function hasRival(chosen: Candidate, usable: Candidate[]): boolean {
  const wardOf = (c: Candidate) => c.validation?.administration.possibleWard;
  const ward = wardOf(chosen);
  return usable.some(
    (c) =>
      ward &&
      wardOf(c) &&
      wardOf(c) !== ward &&
      (c.confidenceScore ?? 0) >= (chosen.confidenceScore ?? 0) &&
      distanceMeters(c, chosen) > SAME_PLACE_METERS,
  );
}

// The contract has no review status. A result that needs review is returned as approximate,
// unless the evidence places it outside the area named in the address.
function referenceCandidate(result: GeocodeResult): Candidate | null {
  if (result.reason === 'polygon_mismatch') return null;
  const top = result.selection?.top;
  const isTop = (c: Candidate) =>
    top && c.lat === top.lat && c.lon === top.lon && c.label === top.label;
  const usable = result.candidates.filter(
    (c) => hasCoordinates(c) && c.administrativeMatch !== false && c.matchLevel !== 'unknown',
  );
  const chosen = usable.find(isTop) ?? usable[0];
  return chosen && !hasRival(chosen, usable) ? chosen : null;
}

// The candidate to return and how far to trust it, null when there is none.
function chooseCandidate(result: GeocodeResult): Choice | null {
  const verified = result.status === 'candidate' && hasCoordinates(result.suggested);
  const candidate = verified ? result.suggested! : referenceCandidate(result);
  if (!candidate) return null;
  return { candidate, verified, approximate: !verified || candidate.matchLevel !== 'address' };
}

// Why the search has no final answer: the service is busy (null), or a partial search may
// have missed the address.
function failureReason(result: GeocodeResult | null): string | null {
  if (!result) return 'busy';
  return result.searchStatus === 'complete' ? null : (result.searchStopReason ?? 'partial');
}

export function itemOutcome(result: GeocodeResult | null): ItemOutcome {
  if (failureReason(result)) return GEOCODING_UNAVAILABLE;
  const choice = chooseCandidate(result!);
  if (!choice) return NO_GEOCODE;
  return {
    status: 'LOCATED',
    location: { lat: choice.candidate.lat, lng: choice.candidate.lon },
    is_approximate_location: choice.approximate,
  };
}

function itemGeocode(
  address: string,
  provider: string,
  result: GeocodeResult | null,
): GeocodeRecord {
  const failure = failureReason(result);
  if (failure) return failedGeocode(address, provider, failure);
  return addressGeocode(address, provider, result!, chooseCandidate(result!));
}

const toItemResult = (item: GeocodeItem, outcome: ItemOutcome) => ({
  external_ref: item.external_ref ?? null,
  address_type: item.address_type ?? null,
  status: outcome.status,
  location: outcome.location ?? null,
  is_approximate_location: outcome.is_approximate_location ?? false,
  // OSM coordinates may be kept; only providers such as Google set a limit.
  location_storable_until: null,
  // null for a blank address, which 101 cannot store.
  geocode: outcome.geocode ?? null,
});

async function locate(
  address: string,
  lookUp: LookUp,
  { signal, timeoutMs, provider }: LocateOptions,
): Promise<ItemOutcome> {
  if (!hasText(address)) return NO_GEOCODE;
  const deadline = AbortSignal.timeout(timeoutMs);
  const either = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const result = await lookUp(address, either);
    return { ...itemOutcome(result), geocode: itemGeocode(address, provider, result) };
  } catch (error) {
    signal?.throwIfAborted();
    if (!deadline.aborted && !(error instanceof NominatimError)) throw error;
    const reason = error instanceof NominatimError ? error.details.reason : 'timeout';
    return { ...GEOCODING_UNAVAILABLE, geocode: failedGeocode(address, provider, reason) };
  }
}

// Rejects when signal aborts.
export async function geocodeItem(
  item: GeocodeItem,
  lookUp: LookUp,
  { signal, timeoutMs = TIMEOUT_MS, provider = 'nominatim' }: Partial<LocateOptions> = {},
) {
  return toItemResult(item, await locate(item.address, lookUp, { signal, timeoutMs, provider }));
}
