import type { AddressComponents } from '../address/index.ts';
import type { AdminLevel } from '../administrative/index.ts';
import type { LocalPointLookup } from '../geodata/index.ts';
import type { Coordinates } from './coordinates.ts';
import type {
  AdministrationEvidence,
  Candidate,
  CandidateRef,
  ConfidenceBreakdown,
  QueryPlan,
  Selection,
} from './types.ts';

export function distanceMeters(a: Coordinates, b: Coordinates): number {
  const rad = Math.PI / 180;
  const dLat = (a.lat - b.lat) * rad,
    dLon = (a.lon - b.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function scoreCandidate(
  candidate: Candidate,
  plan: QueryPlan,
  localPoints?: LocalPointLookup | null,
): Candidate {
  const v: Partial<Candidate['validation']> = candidate.validation ?? {},
    p: Partial<AddressComponents> = plan.parsed?.components ?? {};
  const admin: Partial<AdministrationEvidence> = v.administration ?? {};
  const adminLevel = (levels: AdminLevel[]) =>
    admin.status === 'match'
      ? 'match'
      : ((admin.levels ?? []).find((l) => levels.includes(l.level))?.status ?? 'unknown');
  const parts: ConfidenceBreakdown['components'] = [];
  const add = (
    field: string,
    weight: number,
    requested: boolean,
    status: string,
    fraction = status === 'match' ? 1 : 0,
  ) => {
    if (requested) parts.push({ field, weight, status, earned: weight * fraction });
  };
  add('house', 30, Boolean(v.house?.expected), v.house?.status ?? 'unknown');
  add('road', 25, Boolean(v.road?.expected), v.road?.status ?? 'unknown');
  add(
    'localAdministration',
    20,
    Boolean(p.ward || p.district || plan.areas),
    adminLevel(p.ward ? ['ward'] : ['district', 'ward']),
  );
  add('province', 10, Boolean(p.city || plan.areas), adminLevel(['city']));
  const explicitAlley = v.alley?.expected?.evidence === 'explicit';
  const bareLocality =
    !v.locality &&
    !p.house_number &&
    !p.road &&
    Boolean(p.hamlet || (plan.areas && plan.detail?.length === 1));
  const locality = Boolean(v.locality || bareLocality);
  if (explicitAlley) add('alley', locality ? 5 : 10, true, v.alley!.status);
  if (v.locality)
    add(
      'locality',
      explicitAlley ? 5 : 10,
      true,
      v.locality.status,
      v.locality.status === 'match'
        ? 1
        : v.locality.status === 'partial'
          ? Math.min(
              0.5,
              (v.locality.matchedCount ?? 0) / Math.max(1, v.locality.requestedCount ?? 1),
            )
          : 0,
    );
  else if (bareLocality)
    add(
      'locality',
      explicitAlley ? 5 : 10,
      true,
      candidate.matchLevel === 'village' && candidate.detailMatches ? 'match' : 'unknown',
    );
  const corroborated =
    localPoints?.status === 'exact' &&
    localPoints.candidates?.some((point) => distanceMeters(candidate, point) <= 50);
  add(
    'independentPoint',
    5,
    true,
    corroborated ? 'match' : localPoints?.status === 'ambiguous' ? 'ambiguous' : 'unverified',
  );
  const availableWeight = parts.reduce((sum, p) => sum + p.weight, 0);
  const earned = parts.reduce((sum, p) => sum + p.earned, 0);
  return {
    ...candidate,
    confidenceScore: availableWeight > 5 ? Math.round((100 * earned) / availableWeight) : 0,
    confidenceBreakdown: { availableWeight, earned, components: parts },
  };
}

// Highest score first; a stable sort keeps the evidence ranking between equal scores.
export const compareScores = (a: Candidate, b: Candidate): number =>
  b.confidenceScore! - a.confidenceScore!;

export function chooseCandidate(
  results: Candidate[],
  {
    searchStatus = 'complete',
    mode = 'apply',
    minScore = 80,
    minMargin = 10,
  }: {
    searchStatus?: 'complete' | 'partial';
    mode?: 'off' | 'apply';
    minScore?: number;
    minMargin?: number;
  } = {},
): { suggested: Candidate | null; selection?: Selection } {
  const eligible = (c: Candidate) =>
    !c.reviewOnly && c.administrativeMatch === true && c.detailMatches;
  const addresses = results.filter((c) => eligible(c) && c.matchLevel === 'address');
  const villages = results.filter((c) => eligible(c) && c.matchLevel === 'village');
  const pool = addresses.length ? addresses : villages;
  if (mode === 'off')
    return { suggested: searchStatus === 'complete' && pool.length === 1 ? pool[0] : null };
  // Compare evidence only within the strongest eligible precision class. The
  // best broad fallback is never a competing verified house or village.
  const ranked = [...pool].sort(compareScores);
  const samePoint = (a: Candidate, b: Candidate) =>
    a.lat === b.lat &&
    a.lon === b.lon &&
    ((a.osmType && a.osmId && a.osmType === b.osmType && a.osmId === b.osmId) ||
      a.label === b.label);
  const distinct = ranked.filter(
    (c, i, list) => list.findIndex((other) => samePoint(c, other)) === i,
  );
  const top = distinct[0] ?? results[0] ?? null,
    runner = distinct[1] ?? (!distinct.length ? results[1] : null) ?? null;
  const margin =
    distinct.length > 1 && top && runner ? top.confidenceScore! - runner.confidenceScore! : null;
  let reason: Selection['reason'];
  let suggested: Candidate | null = null;
  if (searchStatus !== 'complete') reason = 'search_incomplete';
  else if (!distinct.length) reason = top ? 'no_verified_detail' : 'no_candidate';
  else if (top!.confidenceScore! < minScore) reason = 'below_min_score';
  else if (distinct.length > 1 && margin! < minMargin) reason = 'ambiguous_score_margin';
  else {
    suggested = top;
    reason = distinct.length > 1 ? 'score_margin_passed' : 'single_verified_candidate';
  }
  const ref = (c: Candidate | null): CandidateRef | null =>
    c
      ? {
          label: c.label,
          osmType: c.osmType,
          osmId: c.osmId,
          lat: c.lat,
          lon: c.lon,
          matchLevel: c.matchLevel,
          score: c.confidenceScore!,
          ...(c.provider && { provider: c.provider, placeId: c.placeId }),
        }
      : null;
  return {
    suggested,
    selection: {
      mode,
      reason,
      minScore,
      minMargin,
      eligibleCount: distinct.length,
      comparisonScope: addresses.length
        ? 'verified_address'
        : villages.length
          ? 'verified_village'
          : 'review_only',
      top: ref(top),
      runnerUp: ref(runner),
      margin,
      routingEligible: false,
    },
  };
}
