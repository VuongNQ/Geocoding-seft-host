import { hasCoordinates } from './coordinates.ts';
import type { Candidate, GeocodeResult, MatchLevel } from './types.ts';

// The columns of address_geocodes in 101-hds-drs-map (src/db/models/address_geocode.py) that
// this service knows. 101 sets the others itself: address_key and expires_at follow its own
// normalization and cache settings.
const MAX_TEXT_LENGTH = 500;
// 101 stores the location_type values of Google and reads APPROXIMATE as "area only".
const AREA_ONLY = 'APPROXIMATE';
const PRECISION: Partial<Record<MatchLevel, string>> = {
  address: 'ROOFTOP',
  building: 'GEOMETRIC_CENTER',
  alley: 'GEOMETRIC_CENTER',
  street: 'GEOMETRIC_CENTER',
  village: AREA_ONLY,
  ward: AREA_ONLY,
  locality: AREA_ONLY,
  district: AREA_ONLY,
  area: AREA_ONLY,
};

export interface Choice {
  candidate: Candidate;
  verified: boolean;
  approximate: boolean;
}

interface RecordCandidate {
  lat: number;
  lng: number;
  formatted_address: string;
  precision: string | null;
  partial_match: boolean;
  score: number | null;
}

export interface GeocodeRecord extends Omit<RecordCandidate, 'lat' | 'lng' | 'formatted_address'> {
  address: string;
  status: 'found' | 'not_found' | 'error';
  lat: number | null;
  lng: number | null;
  formatted_address: string | null;
  review_reason: string | null;
  candidates: RecordCandidate[];
  error_message: string | null;
  provider: string;
  geocoded_at: string;
}

// By characters, as PostgreSQL counts them.
const truncate = (text: string): string => [...text].slice(0, MAX_TEXT_LENGTH).join('');

const toCandidate = (candidate: Candidate): RecordCandidate => ({
  lat: candidate.lat,
  lng: candidate.lon,
  formatted_address: truncate(candidate.label ?? ''),
  precision: PRECISION[candidate.matchLevel] ?? null,
  partial_match: !(candidate.detailMatches && candidate.administrativeMatch === true),
  // null when confidence scoring is off.
  score: Number.isFinite(candidate.confidenceScore) ? candidate.confidenceScore! / 100 : null,
});

function reviewReason(result: GeocodeResult, { verified, approximate }: Choice): string | null {
  if (!verified) return result.reason ?? 'verify_candidate';
  return approximate ? 'area_only' : null;
}

const record = (
  address: string,
  provider: string,
  fields: Partial<GeocodeRecord>,
): GeocodeRecord => ({
  address,
  status: 'not_found',
  lat: null,
  lng: null,
  precision: null,
  partial_match: false,
  formatted_address: null,
  score: null,
  review_reason: null,
  candidates: [],
  error_message: null,
  provider,
  geocoded_at: new Date().toISOString(),
  ...fields,
});

// The reason is a code of this service, it never holds the address.
export const failedGeocode = (address: string, provider: string, reason: string): GeocodeRecord =>
  record(address, provider, { status: 'error', error_message: reason });

// choice is null when no candidate can be used; those that were rejected are still listed.
export function addressGeocode(
  address: string,
  provider: string,
  result: GeocodeResult,
  choice: Choice | null,
): GeocodeRecord {
  const candidates = result.candidates.filter(hasCoordinates).map(toCandidate);
  if (!choice) return record(address, provider, { candidates });
  const chosen = toCandidate(choice.candidate);
  return record(address, choice.candidate.provider ?? provider, {
    status: 'found',
    ...chosen,
    formatted_address: chosen.formatted_address || null,
    // 101 derives is_approximate_location from the stored precision: the two must agree.
    precision: choice.approximate ? AREA_ONLY : chosen.precision,
    review_reason: reviewReason(result, choice),
    candidates,
  });
}
