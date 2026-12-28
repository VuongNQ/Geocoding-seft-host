import {
  normalizeVietnamParts,
  adminTypes,
  expandAdminPrefix,
  createAddressParser,
} from '../address/index.ts';
import { getAdministrativeMapping } from '../administrative/index.ts';
import { enrichPlan, discoverVariants, MAX_QUERY_VARIANTS } from './query-planner.ts';
import { candidateFrom, compareCandidates } from './candidate-validation.ts';
import { variantsWithoutProvince, withProvince } from './missing-province.ts';
import { goongCandidates } from './goong-candidates.ts';
import { NominatimError } from './provider.ts';
import { GoongError } from '../goong/index.ts';
import { contradictsSuggestion } from '../geodata/index.ts';
import { scoreCandidate, chooseCandidate, compareScores } from './confidence-scoring.ts';
import type { AddressComponents, AddressParser, ParsedAddress } from '../address/index.ts';
import type {
  AdministrativeMapping,
  AdminMode,
  CatalogContext,
  Conversion,
} from '../administrative/index.ts';
import type { Config } from '../shared/index.ts';
import type {
  Candidate,
  Fallback,
  FallbackObservation,
  GeocodeAdminResolver,
  GeocodeOptions,
  GeocodeResult,
  NominatimRow,
  PlaceObserver,
  PointObserver,
  Provider,
  QueryPlan,
  QueryVariant,
  ReverseValidation,
  SearchAttempt,
} from './types.ts';

interface NormalizedAddress {
  parts: string[];
  normalized: string;
}
type NormalizeOptions = Partial<Pick<Config, 'vnNormalization' | 'ruralSearch'>>;
interface PlanOptions {
  adminMode?: AdminMode;
  mapping?: AdministrativeMapping | null;
}

const adminPrefix = /^(thị xã|thị trấn|thành phố|tỉnh|huyện|quận|phường|xã)\s+/iu;
const villagePrefix = /^(thôn|ấp|làng|khu phố|xóm|bản)\s+/iu;

function nameKey(value: string): string {
  return value.replace(adminPrefix, '').replace(villagePrefix, '').trim().toLocaleLowerCase('vi');
}

export function normalizeAddress(
  address: string,
  { vnNormalization = 'apply', ruralSearch = 'apply' }: NormalizeOptions = {},
): NormalizedAddress {
  let parts = address
    .normalize('NFC')
    .replace(/[;\n\r]+/g, ',')
    .split(',')
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .map(expandAdminPrefix);
  parts = normalizeVietnamParts(parts, {
    admin: vnNormalization === 'apply',
    rural: ruralSearch === 'apply',
  });
  if (nameKey(parts.at(-1) ?? '') === 'việt nam') parts.pop();
  return { parts, normalized: parts.join(', ') };
}

export function queryPlan(
  address: string,
  options: NormalizeOptions & PlanOptions = {},
): QueryPlan {
  return buildQueryPlan(normalizeAddress(address, options), options);
}

function buildQueryPlan(
  { parts, normalized }: NormalizedAddress,
  { adminMode = 'legacy', mapping }: PlanOptions = {},
): QueryPlan {
  const alias =
    adminMode === 'off'
      ? null
      : (mapping ?? (adminMode === 'apply' ? null : getAdministrativeMapping(parts)));
  const detail = alias ? parts.slice(0, -alias.former.length) : parts.slice(0, 1);
  const variants: QueryVariant[] = [{ kind: 'normalized', query: normalized }];
  if (alias) {
    variants.push({ kind: 'updated_admin', query: [...detail, ...alias.current].join(', ') });
    if (detail.length) variants.push({ kind: 'area_only', query: alias.current.join(', ') });
  }
  const areas = alias ?? null;
  return {
    normalized,
    ...(adminMode !== 'legacy' && { adminMode }),
    parts,
    detail,
    areas,
    variants: variants.filter(
      ({ query }, index) =>
        query && variants.findIndex((variant) => variant.query === query) === index,
    ),
  };
}

function integrateCatalogContext(
  parsed: ParsedAddress,
  parts: string[],
  context: CatalogContext | null,
): ParsedAddress {
  if (!context) return parsed;
  const offset = parts.length - context.chain.length;
  const components = { ...parsed.components },
    sources = { ...parsed.sources };
  const known = new Set<number>();
  for (const [i, level] of context.levels.entries()) {
    const index = offset + i;
    const value = expandAdminPrefix(context.chain[i]).replace(adminTypes, '');
    // Do not steal a token already identified as an address detail.
    if (parsed.detailIndexes.includes(index) || parsed.localities?.some((l) => l.index === index))
      continue;
    components[level] = value;
    sources[level] = 'catalog';
    known.add(index);
  }
  return {
    ...parsed,
    components,
    sources,
    unclassified: parsed.unclassified.filter((v) => !known.has(v.index)),
  };
}
function resolveAdministration(
  resolver: GeocodeAdminResolver,
  parts: string[],
  includeContext: boolean,
): { context: CatalogContext | null | undefined; conversion: Conversion } {
  if (resolver.resolve) return resolver.resolve(parts, { includeContext });
  // Also support injected resolvers exposing the individual operations.
  const context =
    resolver.mode === 'apply' && includeContext ? resolver.recognizeContext?.(parts) : null;
  let conversion = resolver.convert(parts, { direction: 'old_to_new' });
  if (conversion?.reason === 'legacy_chain_not_found')
    conversion = resolver.current?.(parts) ?? conversion;
  return { context, conversion };
}

const rulesParser = createAddressParser();
const REQUEST_BUDGET_MS = 22000;
const SEARCH_TIMEOUT_MS = 8000;
const isMatchingVillage = (c: Candidate) =>
  !c.reviewOnly && c.administrativeMatch === true && c.detailMatches && c.matchLevel === 'village';
const isMatchingAddress = (c: Candidate) =>
  !c.reviewOnly && c.administrativeMatch === true && c.detailMatches && c.matchLevel === 'address';

const isArea = (c: Candidate) => ['ward', 'locality', 'district', 'area'].includes(c.objectLevel);

async function observeReverse(
  provider: Provider,
  candidate: Candidate | undefined,
  plan: QueryPlan,
  mode: Config['reverse'] | undefined,
  remainingMs: number,
  signal: AbortSignal | undefined,
): Promise<ReverseValidation> {
  if (mode !== 'observe') return { status: 'disabled' };
  if (provider.mode === 'fixture') return { status: 'synthetic' };
  if (!candidate) return { status: 'no_candidate' };
  if (typeof provider.reverse !== 'function' || remainingMs < 1) return { status: 'unavailable' };
  try {
    const raw = await provider.reverse(candidate.lat, candidate.lon, {
      zoom: 18,
      timeoutMs: Math.min(SEARCH_TIMEOUT_MS, remainingMs),
      signal,
    });
    const evidence = raw && candidateFrom(raw, 'reverse', plan, { scope: 'address' });
    return {
      status: raw ? 'observed' : 'no_match',
      candidateRef: {
        osmType: candidate.osmType,
        osmId: candidate.osmId,
        lat: candidate.lat,
        lon: candidate.lon,
      },
      raw,
      evidence: evidence ?? null,
      routingEligible: false,
    };
  } catch (error) {
    if (!(error instanceof NominatimError)) throw error;
    return { status: 'unavailable', error: error.details };
  }
}

async function searchFallback(
  fallback: Fallback,
  plan: QueryPlan,
  reviewOnly: boolean,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<{ found: Candidate[]; observation: FallbackObservation }> {
  try {
    const places = await fallback.search(plan.normalized, { timeoutMs, signal });
    const found = await goongCandidates(places, plan, reviewOnly);
    return {
      found,
      observation: {
        provider: 'goong',
        status: found.length ? 'found' : 'no_match',
        resultCount: found.length,
      },
    };
  } catch (error) {
    if (!(error instanceof GoongError)) throw error;
    // The OSM result still stands.
    return {
      found: [],
      observation: { provider: 'goong', status: 'unavailable', error: error.details },
    };
  }
}

export async function geocode(
  address: string,
  provider: Provider,
  observer?: PlaceObserver,
  parser: AddressParser = rulesParser,
  wofObserver?: PointObserver,
  options: GeocodeOptions = {},
): Promise<GeocodeResult> {
  const start = performance.now();
  const remaining = () => Math.max(0, Math.floor(REQUEST_BUDGET_MS - (performance.now() - start)));
  const adminMode = options.adminResolver?.mode ?? 'legacy';
  const vnNormalization = options.vnNormalization ?? 'apply';
  const contextSearch = options.contextSearch ?? 'apply';
  const ruralSearch = options.ruralSearch ?? 'apply';
  const initial = normalizeAddress(address, { vnNormalization, ruralSearch });
  if (parser === rulesParser && (vnNormalization === 'off' || ruralSearch === 'off'))
    parser = createAddressParser({
      enhanced: vnNormalization === 'apply',
      rural: ruralSearch === 'apply',
    });
  let parsed = await parser.parse(initial.normalized, initial.parts);
  const { context: catalogContext, conversion } = ['observe', 'apply'].includes(adminMode)
    ? resolveAdministration(options.adminResolver!, initial.parts, vnNormalization === 'apply')
    : { context: null, conversion: null };
  if (catalogContext) parsed = integrateCatalogContext(parsed, initial.parts, catalogContext);
  const mapped =
    adminMode === 'apply' && ['exact', 'current'].includes(conversion?.status as string)
      ? conversion!.mapping
      : null;
  const plan = enrichPlan(
    {
      ...buildQueryPlan(initial, { adminMode, mapping: mapped }),
      conversion,
      catalogContext,
      contextSearch,
      ruralSearch,
    },
    parsed,
  );
  const reviewOnly =
    Boolean(parsed.reviewReason) ||
    (adminMode === 'apply' && conversion?.reason === 'historical_ward_type_mismatch');
  const geonames = observer?.observe(plan);
  const whosonfirst = wofObserver?.observe(plan);
  const candidates = new Map<string, Candidate>();
  const attempts: SearchAttempt[] = [];
  const skipped: GeocodeResult['searchMetrics']['skippedVariants'] = [];
  const adaptiveSearch = options.adaptiveSearch ?? 'apply';
  let searchStatus: GeocodeResult['searchStatus'] = 'complete';
  let searchStopReason: string = 'variants_exhausted';

  let maxVariants = MAX_QUERY_VARIANTS;
  let withoutProvince: QueryVariant[] | undefined;

  for (let i = 0; i < plan.variants.length && i < maxVariants; i++) {
    options.signal?.throwIfAborted();
    const variant = plan.variants[i];
    const current = [...candidates.values()];
    // Finish all address-level attempts before suppressing coarse retries.
    // A verified road is useful for review, and never creates a house suggestion.
    const verifiedStreet = current.some(
      (c) =>
        !c.reviewOnly &&
        c.administrativeMatch === true &&
        c.streetMatches &&
        ['street', 'address', 'alley'].includes(c.matchLevel),
    );
    if (
      adaptiveSearch === 'apply' &&
      verifiedStreet &&
      ['street', 'alley', 'area'].includes(variant.scope!) &&
      !['possible_admin_street'].includes(variant.kind)
    ) {
      skipped.push({ kind: variant.kind, reason: 'verified_street' });
      searchStopReason = 'verified_street';
      continue;
    }
    if (variant.kind === 'area_only' && current.some(isMatchingVillage)) {
      searchStopReason = 'matching_village';
      continue;
    }
    if (current.filter(isMatchingAddress).length === 1 && variant.scope !== 'address') {
      searchStopReason = 'matching_address';
      continue;
    }
    const timeoutMs = Math.min(SEARCH_TIMEOUT_MS, remaining());
    if (!timeoutMs) {
      searchStatus = 'partial';
      searchStopReason = 'budget_exhausted';
      break;
    }
    let rows: NominatimRow[];
    try {
      rows = await provider.search(variant.query, {
        structured: variant.structured,
        viewbox: variant.viewbox,
        includeNames: contextSearch === 'apply',
        timeoutMs,
        signal: options.signal,
      });
    } catch (error) {
      if (
        !(error instanceof NominatimError) ||
        error.details.reason === 'invalid_request' ||
        !attempts.length
      )
        throw error;
      attempts.push({ ...variant, resultCount: 0, results: [], error: error.details });
      searchStatus = 'partial';
      searchStopReason = error.details.reason;
      break;
    }
    attempts.push({ ...variant, resultCount: rows.length, results: rows });
    const validRows: NominatimRow[] = [];
    for (const rawRow of rows) {
      const row = withProvince(rawRow, options.vnPolygon);
      const candidate = candidateFrom(
        row,
        variant.kind,
        plan,
        reviewOnly ? { ...variant, reviewOnly: true } : variant,
      );
      if (!candidate) continue;
      if (withoutProvince?.includes(variant) && candidate.administrativeMatch !== true) continue;
      // "Phường A, Tỉnh B" also finds a "Bệnh viện tỉnh B" in that ward: not the ward itself.
      if (row !== rawRow && variant.scope === 'area' && !isArea(candidate)) continue;
      validRows.push(row);
      const key =
        candidate.osmType && candidate.osmId
          ? candidate.osmType + ':' + candidate.osmId + ':' + (row.category ?? '')
          : candidate.label + ':' + candidate.lat + ':' + candidate.lon;
      const previous = candidates.get(key);
      if (!previous || compareCandidates(candidate, previous) < 0) candidates.set(key, candidate);
    }
    const discovered = discoverVariants(plan, validRows);
    plan.variants.splice(
      i + 1,
      0,
      ...discovered.slice(0, Math.max(0, MAX_QUERY_VARIANTS - plan.variants.length)),
    );
    // Last resort, once every search that names the province has failed.
    const isLast = i + 1 >= Math.min(plan.variants.length, maxVariants);
    if (
      isLast &&
      !withoutProvince &&
      ![...candidates.values()].some((c) => c.administrativeMatch === true)
    ) {
      withoutProvince = variantsWithoutProvince(plan, options.vnPolygon);
      plan.variants.splice(i + 1, Infinity, ...withoutProvince);
      maxVariants = plan.variants.length;
    }
  }

  const localAddressPoints = options.localPoints?.lookup(address);
  const scoring = options.confidenceScoring ?? 'apply';
  // Selection and reverse checks use the evidence ranking, so a broad area with a high
  // score cannot displace verified detail. The response lists candidates by score.
  const assess = (found: Candidate[]) => {
    const ranked = found
      .map((c) =>
        scoring === 'apply'
          ? scoreCandidate(c, plan, provider.mode === 'fixture' ? null : localAddressPoints)
          : c,
      )
      .sort(compareCandidates);
    const choice = chooseCandidate(ranked, {
      searchStatus,
      mode: scoring,
      minScore: options.confidenceMinScore,
      minMargin: options.confidenceMinMargin,
    });
    const results = scoring === 'apply' ? ranked.toSorted(compareScores) : ranked;
    const vnPolygon = options.vnPolygon?.observe(
      results,
      conversion,
      choice.suggested,
      provider.mode,
    );
    // GIS can only withdraw a suggestion for review. It never picks another candidate.
    const polygonMismatch = contradictsSuggestion(vnPolygon, results, choice.suggested);
    return { ranked, choice, results, vnPolygon, polygonMismatch };
  };
  let assessment = assess([...candidates.values()]);
  let fallback: FallbackObservation | undefined;
  if (options.fallback) {
    const { choice, polygonMismatch } = assessment;
    if (searchStatus !== 'complete') {
      fallback = { provider: 'goong', status: 'skipped_incomplete' };
    } else if (choice.suggested && !polygonMismatch) {
      fallback = { provider: 'goong', status: 'not_needed' };
    } else {
      const { found, observation } = await searchFallback(
        options.fallback,
        plan,
        reviewOnly,
        remaining(),
        options.signal,
      );
      fallback = observation;
      if (found.length) {
        // An OSM suggestion outside its ward must not compete with the new candidates.
        const kept = assessment.ranked.filter((c) => !polygonMismatch || c !== choice.suggested);
        const next = assess([...kept, ...found]);
        if (next.polygonMismatch || (polygonMismatch && !next.choice.suggested))
          fallback.status = 'rejected';
        else assessment = next;
      }
    }
  }
  const { ranked, choice, results, vnPolygon, polygonMismatch } = assessment;
  // The WOF point-in-polygon and reverse evidence is observational. It cannot
  // upgrade a result or silently select a different candidate.
  if (
    options.wofPointMode !== 'off' &&
    whosonfirst &&
    typeof wofObserver!.checkPoint === 'function' &&
    provider.mode !== 'fixture'
  ) {
    whosonfirst.pointChecks = ranked.slice(0, 3).map((c) => ({
      candidateRef: { osmType: c.osmType, osmId: c.osmId, lat: c.lat, lon: c.lon },
      ...wofObserver!.checkPoint!(whosonfirst, c.lat, c.lon),
    }));
  }
  const reverseValidation = await observeReverse(
    provider,
    ranked[0],
    plan,
    options.reverseMode,
    remaining(),
    options.signal,
  );
  const suggested = polygonMismatch ? null : choice.suggested;
  const selection: GeocodeResult['selection'] =
    polygonMismatch && choice.selection
      ? { ...choice.selection, reason: 'polygon_mismatch' }
      : choice.selection;

  return {
    ...(vnPolygon && { vnPolygon }),
    ...(geonames && { geonames }),
    ...(whosonfirst && { whosonfirst }),
    mode: provider.mode,
    normalizedAddress: plan.normalized,
    addressParser: parsed,
    ...(options.localPoints && { localAddressPoints }),
    ...(selection && { selection }),
    queryFeatures: { vnNormalization, contextSearch, ruralSearch },
    administrativeMapping: plan.areas,
    ...(conversion && { administrativeConversion: conversion }),
    ...(fallback && { fallback }),
    searchStatus,
    searchStopReason,
    searchMetrics: {
      attempted: attempts.length,
      skipped: skipped.length,
      skippedVariants: skipped,
    },
    reverseValidation,
    status: suggested ? 'candidate' : results.length ? 'needs_review' : 'unresolved',
    reason:
      searchStatus === 'partial'
        ? 'search_incomplete'
        : polygonMismatch
          ? 'polygon_mismatch'
          : suggested
            ? suggested.matchLevel === 'address'
              ? 'administrative_chain_and_address_match'
              : 'administrative_chain_and_village_match'
            : results.length
              ? selection?.reason === 'ambiguous_score_margin' ||
                selection?.reason === 'below_min_score'
                ? selection.reason
                : 'verify_candidate'
              : 'no_candidate',
    coordinateKind:
      provider.mode === 'fixture'
        ? 'synthetic'
        : suggested?.provider === 'goong'
          ? 'goong_representative'
          : 'osm_representative',
    routingEligible: false,
    suggested,
    attempts,
    candidates: results,
  };
}
