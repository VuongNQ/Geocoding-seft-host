import { hasCoordinates } from './coordinates.ts';
import { withGoogleMapsUrl } from './google-maps.ts';
import type { AdminMode } from '../administrative/index.ts';
import type { Candidate, CandidateRef, GeocodeResult } from './types.ts';

// A presentation-only adapter for consumers that do not need candidate evidence.
// Keep the full geocode result/cache unchanged and never choose a fallback here.
function formatAdministrativeAddress(result: GeocodeResult, adminMode: AdminMode) {
  const conversion = result.administrativeConversion;
  const unresolved = (administrativeStatus: string) => ({
    updatedAddress: null,
    administrativeStatus,
  });

  if (adminMode === 'off') return unresolved('disabled');
  if (adminMode === 'observe')
    return unresolved('observed_' + (conversion?.status ?? 'unresolved'));

  const administrativeStatus =
    adminMode === 'legacy'
      ? result.administrativeMapping
        ? 'legacy'
        : 'unresolved'
      : (conversion?.status ?? 'unresolved');
  if (!['legacy', 'exact', 'current'].includes(administrativeStatus))
    return unresolved(administrativeStatus);

  const mapping = result.administrativeMapping;
  const parts = result.normalizedAddress.split(', ');
  if (
    !Array.isArray(mapping?.former) ||
    !mapping.former.length ||
    !Array.isArray(mapping.current) ||
    mapping.current.length !== 2 ||
    parts.length < mapping.former.length
  )
    return unresolved('unresolved');

  // Replace only the verified administrative suffix; retain every detail,
  // including slash house numbers and rural locality/group names.
  return {
    updatedAddress: [...parts.slice(0, -mapping.former.length), ...mapping.current].join(', '),
    administrativeStatus,
  };
}

// Names where lat/lon came from. Only OSM and Goong supply coordinates: GeoNames,
// WOF and the GIS polygons are cross-checks and never replace them.
function formatCoordinateSource(
  result: GeocodeResult,
  candidate: Pick<Candidate, 'osmType' | 'osmId' | 'provider' | 'placeId'>,
) {
  if (candidate.provider === 'goong')
    return { provider: 'goong', dataset: 'goong', placeId: candidate.placeId ?? null };
  if (result.mode === 'fixture') return { provider: 'fixture', dataset: 'synthetic' };
  if (result.mode !== 'nominatim') return null;
  return {
    provider: 'nominatim',
    dataset: 'openstreetmap',
    osmType: candidate.osmType ?? null,
    osmId: candidate.osmId ?? null,
  };
}

// A selection reference or a full candidate: each names the score differently.
type ReviewSource = Pick<
  Candidate,
  'label' | 'lat' | 'lon' | 'matchLevel' | 'osmType' | 'osmId' | 'provider' | 'placeId'
> &
  Partial<Pick<Candidate, 'confidenceScore'> & Pick<CandidateRef, 'score'>>;

// Review is presentation only: prefer the scoring engine's top reference,
// otherwise use the first valid result in the existing evidence-ranked list.
// This also supports scoring off, partial searches and older cache records.
function formatReviewCandidate(result: GeocodeResult) {
  const top = result.selection?.top;
  const candidate: ReviewSource | undefined = hasCoordinates(top)
    ? top
    : result.candidates?.find(hasCoordinates);
  if (!candidate) return null;
  const score = candidate.confidenceScore ?? candidate.score;
  return {
    address: typeof candidate.label === 'string' && candidate.label.trim() ? candidate.label : null,
    lat: candidate.lat,
    lon: candidate.lon,
    confidenceScore: Number.isFinite(score) ? score : null,
    matchLevel: candidate.matchLevel ?? null,
    coordinateKind:
      candidate.provider === 'goong' ? 'goong_representative' : (result.coordinateKind ?? null),
    coordinateSource: formatCoordinateSource(result, candidate),
    routingEligible: false,
  };
}

export function compactGeocodeResponse(
  rawAddress: string,
  result: GeocodeResult,
  {
    adminMode = 'legacy',
    includeGoogleMapsUrl = false,
  }: { adminMode?: AdminMode; includeGoogleMapsUrl?: boolean } = {},
) {
  const scoring = result.selection;
  const suggested = result.suggested;
  const picked =
    scoring?.mode === 'apply' &&
    result.searchStatus === 'complete' &&
    result.status === 'candidate' &&
    suggested &&
    ['single_verified_candidate', 'score_margin_passed'].includes(scoring.reason) &&
    Number.isFinite(suggested.confidenceScore) &&
    hasCoordinates(suggested)
      ? suggested
      : null;

  const status = picked
    ? 'candidate'
    : result.status === 'unresolved'
      ? 'unresolved'
      : 'needs_review';
  const reviewCandidate = status === 'needs_review' ? formatReviewCandidate(result) : null;
  const response = {
    rawAddress,
    normalizedAddress: result.normalizedAddress,
    ...formatAdministrativeAddress(result, adminMode),
    lat: picked?.lat ?? null,
    lon: picked?.lon ?? null,
    confidenceScore: picked?.confidenceScore ?? null,
    matchLevel: picked?.matchLevel ?? null,
    coordinateKind: picked ? result.coordinateKind : null,
    coordinateSource: picked ? formatCoordinateSource(result, picked) : null,
    status,
    reviewCandidate: includeGoogleMapsUrl ? withGoogleMapsUrl(reviewCandidate) : reviewCandidate,
    reason:
      scoring?.mode !== 'apply'
        ? 'confidence_scoring_disabled'
        : result.searchStatus !== 'complete'
          ? 'search_incomplete'
          : picked
            ? scoring.reason
            : result.status === 'candidate'
              ? 'invalid_selected_candidate'
              : (scoring.reason ?? result.reason),
    routingEligible: false,
  };
  return includeGoogleMapsUrl ? withGoogleMapsUrl(response) : response;
}
