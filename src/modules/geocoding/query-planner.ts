import { expandAdminPrefix, parsedAlley, parseAlleyRoad } from '../address/index.ts';
import { verifiedAdminChain } from './candidate-validation.ts';
import { adminContextEvidence } from '../administrative/index.ts';
import { normalizeText, roadKey } from '../shared/index.ts';
import type { ParsedParts } from '../address/index.ts';
import type { AdminContextEvidence } from '../administrative/index.ts';
import type { NominatimRow, QueryPlan, QueryVariant } from './types.ts';

export const MAX_QUERY_VARIANTS = 12;
const planParts = (plan: QueryPlan): string[] => plan.parts ?? plan.normalized.split(', ');
const contextOf = (plan: QueryPlan, parsed: ParsedParts): string[] =>
  planParts(plan).flatMap((part, index) =>
    !parsed.detailIndexes.includes(index)
      ? [part]
      : (parsed.localities ?? []).filter((l) => l.index === index).map((l) => l.value),
  );
const join = (detail: string | null, context: (string | null)[]): string =>
  [detail, ...context].filter(Boolean).join(', ');
const variantKey = (variant: QueryVariant): string =>
  variant.structured
    ? 'structured:' +
      JSON.stringify(Object.entries(variant.structured).sort()) +
      JSON.stringify(variant.viewbox ?? null)
    : 'free:' + normalizeText(variant.query) + JSON.stringify(variant.viewbox ?? null);
function dedupe(variants: QueryVariant[]): QueryVariant[] {
  const seen = new Set<string>();
  return variants
    .filter((variant) => {
      if (!variant.query) return false;
      const key = variantKey(variant);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_QUERY_VARIANTS);
}

function structuredAddress(
  parsed: ParsedParts,
  detail: string,
  context: string[],
): Pick<QueryVariant, 'structured' | 'hypothesis'> | null {
  if (!parsed.components.city) return null;
  const { city, district, ward } = parsed.components;
  // Structured Nominatim has no general "ward" field. Use city/state for
  // known locality + parent municipality and a county hint for ambiguous
  // district-or-ward. Never silently discard unexplained locality tokens.
  const unknown = parsed.unclassified.filter(({ index }) => !parsed.detailIndexes.includes(index));
  if (unknown.some(({ hint }) => hint !== 'possible_ward_or_legacy_district') || unknown.length > 1)
    return null;
  if (unknown.length && (ward || district)) return null;
  const ambiguousLocality = unknown[0]?.value;
  if (parsed.components.hamlet) return null;
  if (!context.length) return null;
  const structured: QueryVariant['structured'] = {
    street: detail,
    ...(ward ? { city: ward, state: city } : { city }),
  };
  if (district || ambiguousLocality) structured.county = district || ambiguousLocality;
  return { structured, ...(ambiguousLocality && { hypothesis: 'ambiguous_locality_as_county' }) };
}

function ambiguousVariants(plan: QueryPlan, parsed: ParsedParts): QueryVariant[] {
  if (
    plan.adminMode !== 'apply' ||
    plan.contextSearch === 'off' ||
    plan.conversion?.status !== 'ambiguous'
  )
    return [];
  const conversion = plan.conversion;
  const targets = conversion.candidates ?? [];
  // Never arbitrarily choose a subset of a large split.
  if (
    !targets.length ||
    targets.length > 4 ||
    !conversion.sourceChain?.length ||
    targets.some((t) => t.chain?.length !== 2)
  )
    return [];
  const detail = plan.parts.slice(0, -conversion.sourceChain.length).join(', ');
  const base = parsed.alley?.road ?? parsed.components.road;
  const full = targets.map((t): QueryVariant => ({
    kind: 'possible_admin_address',
    query: join(detail, t.chain),
    scope: parsed.components.house_number && base ? 'address' : 'detail',
    hypothesis: conversion.reason,
    reviewOnly: true,
    evidence: { targetCode: t.code },
  }));
  const streets = base
    ? targets.map((t): QueryVariant => ({
        kind: 'possible_admin_street',
        query: join(base, t.chain),
        scope: 'street',
        hypothesis: conversion.reason,
        reviewOnly: true,
        evidence: { targetCode: t.code },
      }))
    : [];
  return [...full, ...streets];
}

function districtFallback(plan: QueryPlan, parsed: ParsedParts): QueryVariant[] {
  if (
    plan.adminMode !== 'apply' ||
    plan.contextSearch === 'off' ||
    plan.areas ||
    plan.conversion?.reason !== 'legacy_chain_not_found' ||
    plan.catalogContext?.levels.join(',') !== 'district,city' ||
    !parsed.components.ward ||
    parsed.sources.road !== 'rules' ||
    !parsed.components.road
  )
    return [];
  const road = parsed.alley?.road ?? parsed.components.road;
  const context = plan.catalogContext!.chain.map(expandAdminPrefix);
  return [
    ...(parsed.components.house_number
      ? ([
          {
            kind: 'legacy_district_address',
            query: join(parsed.components.house_number + ' ' + road, context),
            scope: 'address',
            reviewOnly: true,
            hypothesis: 'ward_missing_in_reference_snapshot',
          },
        ] satisfies QueryVariant[])
      : []),
    {
      kind: 'legacy_district_street',
      query: join(road, context),
      scope: 'street',
      reviewOnly: true,
      hypothesis: 'ward_missing_in_reference_snapshot',
    },
  ];
}
function ruralVariants(plan: QueryPlan, parsed: ParsedParts): QueryVariant[] {
  if (plan.ruralSearch === 'off') return [];
  const { localities = [], components } = parsed;
  if (!localities.length) {
    // Bare rural names are not asserted to be a hamlet. Only an exact catalog
    // chain justifies these extra queries, and all are review-only.
    if (plan.adminMode !== 'apply' || !plan.areas || components.road) return [];
    const detail = plan.detail ?? [];
    const name =
      components.house_number && detail.length === 2
        ? detail[1]
        : !components.house_number && detail.length === 1
          ? detail[0]
          : null;
    if (!name || !/^\p{L}/u.test(name)) return [];
    return [
      {
        kind: 'rural_unlabeled_locality',
        query: join(name, plan.areas.current),
        scope: 'village',
        reviewOnly: true,
        hypothesis: 'unlabeled_locality',
      },
      ...['thôn', 'ấp'].map((prefix): QueryVariant => ({
        kind: 'rural_unlabeled_locality',
        query: join(prefix + ' ' + name, plan.areas!.current),
        scope: 'village',
        reviewOnly: true,
        hypothesis: 'unlabeled_locality_type',
      })),
    ];
  }
  const named = localities.filter((l) => !/^tổ(?: dân phố)?$/u.test(l.type));
  if (named.length !== 1) return [];
  const locality = named[0];
  const original = planParts(plan).slice(Math.max(...localities.map((l) => l.index)) + 1);
  const possible =
    plan.adminMode === 'apply' &&
    plan.contextSearch !== 'off' &&
    plan.conversion?.status === 'ambiguous' &&
    plan.conversion.candidates?.length <= 4
      ? plan.conversion.candidates.map((t) => t.chain).filter((c) => c?.length === 2)
      : [];
  const contexts: { chain: string[]; reviewOnly?: boolean }[] = [
    ...(plan.areas ? [{ chain: plan.areas.current }] : []),
    ...possible.map((chain) => ({ chain, reviewOnly: true })),
    { chain: original },
  ].filter((c) => c.chain?.length >= 2);
  const reviewOnly = Boolean(
    components.house_number ||
    components.road ||
    localities.length > 1 ||
    parsed.unclassified.some((v) => v.index < locality.index),
  );
  const villages = contexts.map(({ chain, reviewOnly: speculative }): QueryVariant => ({
    kind: 'rural_locality',
    query: join(locality.value, chain),
    scope: 'village',
    reviewOnly: reviewOnly || Boolean(speculative),
  }));
  const roads =
    components.road && parsed.sources.road === 'rules'
      ? contexts.map(({ chain }): QueryVariant => ({
          kind: 'rural_street',
          query: join(components.road, [locality.value, ...chain]),
          scope: 'street',
          reviewOnly: true,
        }))
      : [];
  const names = contexts.map(({ chain, reviewOnly: speculative }): QueryVariant => ({
    kind: 'rural_locality_name',
    query: join(locality.name, chain),
    scope: 'village',
    reviewOnly: reviewOnly || Boolean(speculative),
    hypothesis: 'locality_prefix_omitted',
  }));
  return [...villages, ...roads, ...names];
}

export function enrichPlan(plan: QueryPlan, parsed: ParsedParts): QueryPlan {
  const components = parsed.components;
  const { house_number: house, road } = components;
  const mapped = plan.areas;
  const samePathScope =
    house && road
      ? 'address'
      : parsed.alley?.evidence === 'explicit'
        ? 'alley'
        : road
          ? 'street'
          : 'detail';
  const existing = plan.variants.map((variant): QueryVariant => ({
    ...variant,
    scope: variant.scope ?? (variant.kind === 'area_only' ? 'area' : samePathScope),
  }));
  const context = contextOf(plan, parsed);
  // A ward alone cannot disambiguate an alley or street across provinces.
  // Keep the complete query, including the original house number.
  if (
    road &&
    !mapped &&
    components.ward &&
    !components.city &&
    !components.district &&
    context.length === 1 &&
    !parsed.unclassified.length
  ) {
    return { ...plan, parsed, variants: existing, fullQueryOnly: true };
  }
  const high = existing.filter((variant) => variant.scope !== 'area');
  const lower: QueryVariant[] = [];
  // Only strip detail portions confidently identified by rules. Unclassified
  // components do not establish which original tokens can safely be removed.
  if (road && parsed.sources.road === 'rules' && parsed.detailIndexes.length && context.length) {
    const exactDetail = [house, road].filter(Boolean).join(' ');
    if (house) {
      const info = structuredAddress(parsed, exactDetail, context);
      if (info)
        high.push({
          kind: 'structured_address',
          query: join(exactDetail, context),
          scope: 'address',
          ...info,
        });
    }

    const alley = parsedAlley(parsed);
    if (alley) {
      const alleyDetail =
        alley.evidence === 'explicit' ? road : [alley.prefix, alley.number, alley.road].join(' ');
      if (alley.evidence === 'hypothesis' && house) {
        high.push(
          {
            kind: 'alley_address',
            query: join(alley.remainingHouseNumber + ' ' + alleyDetail, context),
            scope: 'address',
            hypothesis: 'slash_as_alley_and_local_house_number',
          },
          {
            kind: 'alley_address_full',
            query: join(house + ' ' + alleyDetail, context),
            scope: 'address',
            hypothesis: 'slash_as_alley_with_full_house_number',
          },
        );
      }
      lower.push({
        kind: 'alley_only',
        query: join(alleyDetail, context),
        scope: 'alley',
        ...(alley.evidence === 'hypothesis' && { hypothesis: 'slash_as_alley' }),
      });
      lower.push({ kind: 'street_only', query: join(alley.road, context), scope: 'street' });
    } else if (house) {
      lower.push({ kind: 'street_only', query: join(road, context), scope: 'street' });
    }
    if (mapped && house) {
      lower.push({
        kind: 'updated_admin_street',
        query: join(alley?.road ?? road, mapped.current),
        scope: 'street',
      });
    }
  }
  const ambiguous = ambiguousVariants(plan, parsed);
  const rural = ruralVariants(plan, parsed);
  const area = existing.filter((v) => v.scope === 'area');
  // Preserve the full original and all bounded split branches before coarse
  // defaults; keep the original shared query and time caps.
  const ordered = dedupe([
    ...high.slice(0, 2),
    ...ambiguous.filter((v) => v.scope !== 'street'),
    ...ambiguous.filter((v) => v.scope === 'street'),
    ...high.slice(2),
    ...rural,
    ...districtFallback(plan, parsed),
    ...lower,
    ...area,
  ]);
  return { ...plan, parsed, variants: ordered };
}

// Add candidate-driven retries only with independent administrative context and
// exact base-road evidence. Rows are not proof of house identity, their fields
// merely justify bounded alternative searches; no assignment of a ward occurs.
function observedRoadAliases(row: NominatimRow): string[] {
  if (!['road', 'street'].includes(row.addresstype!) && row.category !== 'highway') return [];
  return Object.entries(row.namedetails ?? {})
    .filter(
      ([key, value]) =>
        /^(name(?::vi)?|alt_name(?::vi)?|official_name(?::vi)?|old_name(?::vi)?|short_name(?::vi)?)$/u.test(
          key,
        ) && typeof value === 'string',
    )
    .flatMap(([, value]) => value.split(';').map((v) => v.trim()))
    .filter(Boolean);
}
function wardViewbox(row: NominatimRow, plan: QueryPlan): number[] | null {
  if (
    !plan.areas?.current?.length ||
    row.category !== 'boundary' ||
    ![
      'ward',
      'village',
      'municipality',
      'town',
      'city_district',
      'suburb',
      'administrative',
    ].includes(row.addresstype!)
  )
    return null;
  if (!row.name || normalizeText(row.name) !== normalizeText(plan.areas.current[0])) return null;
  if (
    !verifiedAdminChain(row, plan) ||
    !Array.isArray(row.boundingbox) ||
    row.boundingbox.length !== 4 ||
    row.boundingbox.some((v) => !['string', 'number'].includes(typeof v) || !String(v).trim())
  )
    return null;
  const [south, north, west, east] = row.boundingbox.map(Number);
  if (
    ![south, north, west, east].every(Number.isFinite) ||
    south >= north ||
    west >= east ||
    south < -90 ||
    north > 90 ||
    west < -180 ||
    east > 180 ||
    north - south > 0.5 ||
    east - west > 0.5
  )
    return null;
  return [west, south, east, north];
}

export function discoverVariants(plan: QueryPlan, rawRows: NominatimRow[]): QueryVariant[] {
  const parsed = plan.parsed;
  if (
    plan.fullQueryOnly ||
    plan.contextSearch === 'off' ||
    !parsed?.components.road ||
    !parsed?.components.house_number ||
    !Array.isArray(rawRows)
  )
    return [];
  const { road, house_number: house } = parsed.components;
  if (parsed.sources.road !== 'rules' || !parsed.detailIndexes.length) return [];
  const alley = parsedAlley(parsed);
  const baseRoad = alley?.road ?? road;
  const parts = planParts(plan);
  const found: QueryVariant[] = [];
  for (const row of rawRows) {
    const address = row?.address;
    if (address?.country_code !== 'vn') continue;
    const catalogVerified =
      plan.adminMode === 'apply' && plan.areas && verifiedAdminChain(row, plan);
    const ward: AdminContextEvidence = catalogVerified
      ? { status: 'compatible', relationship: 'verified_mapping' }
      : adminContextEvidence(parts, address, plan);
    if (ward.status !== 'compatible') continue;
    const box = catalogVerified ? wardViewbox(row, plan) : null;
    if (box) {
      found.push({
        kind: 'ward_biased_address',
        query: join(house + ' ' + road, plan.areas!.current),
        scope: 'address',
        viewbox: box,
        hypothesis: 'verified_ward_bbox_bias',
        evidence: { relationship: 'verified_mapping', ward: row.name },
      });
      found.push({
        kind: 'ward_biased_street',
        query: join(baseRoad, plan.areas!.current),
        scope: 'street',
        viewbox: box,
        hypothesis: 'verified_ward_bbox_bias',
        evidence: { relationship: 'verified_mapping', ward: row.name },
      });
    }
    // No ward guesses from display names, unrelated streets, or nearby roads.
    const observed =
      address.road ||
      address.street ||
      (['road', 'street'].includes(row.addresstype!) ? row.name : null);
    if (typeof observed !== 'string') continue;
    const observedAlley = parseAlleyRoad(observed);
    const baseMatches = roadKey(observedAlley?.road ?? observed) === roadKey(baseRoad);
    const observedAlias =
      catalogVerified &&
      observedRoadAliases(row).some((value) => roadKey(value) === roadKey(baseRoad));
    if (!baseMatches && !observedAlias) continue;
    if (
      observedAlley &&
      (!alley || normalizeText(observedAlley.number) !== normalizeText(alley.number))
    )
      continue;
    if (alley?.evidence === 'explicit' && observedAlley && observedAlley.prefix !== alley.prefix)
      continue;
    const context =
      ward.relationship === 'verified_mapping'
        ? plan.areas?.current
        : ward.ward
          ? [ward.ward, parsed.components.city]
          : null;
    if (!context?.length) continue;
    const evidence = {
      relationship: ward.relationship,
      observedRoad: observed,
      ...(ward.ward && { observedWard: ward.ward }),
    };
    if (observedAlias && !baseMatches && !observedAlley) {
      found.push({
        kind: 'observed_road_alias_address',
        query: join(house + ' ' + observed, context),
        scope: 'address',
        reviewOnly: true,
        hypothesis: 'osm_namedetails_alias',
        evidence,
      });
      found.push({
        kind: 'observed_road_alias_street',
        query: join(observed, context),
        scope: 'street',
        reviewOnly: true,
        hypothesis: 'osm_namedetails_alias',
        evidence,
      });
      continue;
    }
    found.push({
      kind: 'observed_admin_address',
      query: join(house + ' ' + road, context),
      scope: 'address',
      hypothesis: 'candidate_supported_admin_context',
      evidence,
    });
    if (observedAlley && alley?.remainingHouseNumber) {
      found.push({
        kind: 'observed_alley_address',
        query: join(alley.remainingHouseNumber + ' ' + observed, context),
        scope: 'address',
        hypothesis: 'candidate_supported_alley_context',
        evidence,
      });
      // Do not issue an unconstrained "5A" query; retain the full alley and city.
      found.push({
        kind: 'observed_alley_only',
        query: join(observed, context),
        scope: 'alley',
        hypothesis: 'candidate_supported_alley_context',
        evidence,
      });
    }
  }
  // Existing queries take precedence. The caller may splice new queries before
  // lower-priority fallbacks while respecting the same global cap.
  const known = new Set(plan.variants.map(variantKey));
  return dedupe(found)
    .filter((variant) => !known.has(variantKey(variant)))
    .slice(0, Math.max(0, MAX_QUERY_VARIANTS - plan.variants.length));
}
