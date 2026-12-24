// A presentation-only adapter for consumers that do not need candidate evidence.
// Keep the full geocode result/cache unchanged and never choose a fallback here.
function formatAdministrativeAddress(result, adminMode) {
  const conversion = result.administrativeConversion;
  const unresolved = (administrativeStatus) => ({ updatedAddress: null, administrativeStatus });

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

function hasCoordinates(candidate) {
  return (
    candidate &&
    Number.isFinite(candidate.lat) &&
    Math.abs(candidate.lat) <= 90 &&
    Number.isFinite(candidate.lon) &&
    Math.abs(candidate.lon) <= 180
  );
}

// Review is presentation only: prefer the scoring engine's top reference,
// otherwise use the first valid result in the existing evidence-ranked list.
// This also supports scoring off, partial searches and older cache records.
function formatReviewCandidate(result) {
  const top = result.selection?.top;
  const candidate = hasCoordinates(top) ? top : result.candidates?.find(hasCoordinates);
  if (!candidate) return null;
  const score = candidate.confidenceScore ?? candidate.score;
  return {
    address: typeof candidate.label === 'string' && candidate.label.trim() ? candidate.label : null,
    lat: candidate.lat,
    lon: candidate.lon,
    confidenceScore: Number.isFinite(score) ? score : null,
    matchLevel: candidate.matchLevel ?? null,
    coordinateKind: result.coordinateKind ?? null,
    routingEligible: false,
  };
}

export function compactGeocodeResponse(rawAddress, result, { adminMode = 'legacy' } = {}) {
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
  return {
    rawAddress,
    normalizedAddress: result.normalizedAddress,
    ...formatAdministrativeAddress(result, adminMode),
    lat: picked?.lat ?? null,
    lon: picked?.lon ?? null,
    confidenceScore: picked?.confidenceScore ?? null,
    matchLevel: picked?.matchLevel ?? null,
    coordinateKind: picked ? result.coordinateKind : null,
    status,
    reviewCandidate: status === 'needs_review' ? formatReviewCandidate(result) : null,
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
}
