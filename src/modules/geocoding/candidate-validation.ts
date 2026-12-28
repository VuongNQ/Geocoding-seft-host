import {
  adminTypes,
  hamletPrefix,
  localityName,
  normalizeAdminNumber,
  expandAdminPrefix,
  parsedAlley,
  parseAlleyRoad,
} from '../address/index.ts';
import { adminContextEvidence } from '../administrative/index.ts';
import { normalizeText, roadKey, toneKey } from '../shared/index.ts';
import type { AddressComponents, Locality } from '../address/index.ts';
import type { AdminLevel, OsmAddress } from '../administrative/index.ts';
import type {
  AdministrationEvidence,
  Candidate,
  Evidence,
  EvidenceStatus,
  LocalityEvidence,
  MatchLevel,
  NominatimRow,
  ObjectLevel,
  QueryPlan,
  QueryVariant,
} from './types.ts';

interface AdminEntry {
  field: string;
  value: string;
}

const villagePrefix = /^(thôn|ấp|làng|khu phố|xóm|bản|khóm|tổ(?: dân phố)?)\s+/iu;
function nameKey(value: unknown): string {
  const key = normalizeText(expandAdminPrefix(value))
    .replace(adminTypes, '')
    .replace(villagePrefix, '');
  return ['hcm', 'tphcm', 'tp hcm', 'ho chi minh', 'ho chi minh city', 'hồ chí minh'].includes(key)
    ? 'hồ chí minh'
    : key;
}
const houseKey = (value: unknown): string =>
  normalizeText(value)
    .replace(/^số\s+/iu, '')
    .replace(/\s*([/-])\s*/g, '$1');
const validName = (a: unknown, b: unknown, key = nameKey): boolean =>
  Boolean(key(a) && toneKey(key(a)) === toneKey(key(b)));
const evidence = <E, A, X extends object = {}>(
  status: EvidenceStatus,
  expected: E | null | undefined,
  actual: A | null | undefined,
  reason: string,
  extra: X = {} as X,
): Evidence<E, A> & X => ({
  status,
  expected: expected ?? null,
  actual: actual ?? null,
  reason,
  ...extra,
});
const cityFields = ['city', 'state', 'province', 'region'];
const districtFields = ['district', 'county', 'city_district'];
const wardFields = ['ward', 'suburb', 'quarter', 'borough', 'municipality', 'town', 'village'];
const adminFields = [...cityFields, ...districtFields, ...wardFields, 'neighbourhood'];
const isWard = (value: unknown): boolean =>
  /^(phường|xã|thị trấn|đặc khu)\s+/iu.test(normalizeText(value));
const isDistrict = (value: unknown): boolean =>
  /^(quận|huyện|thị xã)\s+/iu.test(normalizeText(value));
const isCity = (value: unknown): boolean => /^(tỉnh|thành phố)\s+/iu.test(normalizeText(value));
const fieldsIn = (address: OsmAddress | undefined, fields: string[]): string[] => [
  ...new Set(
    fields
      .map((key) => address?.[key])
      .filter((value): value is string => Boolean(typeof value === 'string' && value.trim())),
  ),
];
function namedLevel(value: unknown): AdminLevel | null {
  return isWard(value) ? 'ward' : isDistrict(value) ? 'district' : isCity(value) ? 'city' : null;
}
function administrativeEntries(
  address: OsmAddress,
  object: ObjectLevel,
  name: string | null | undefined,
): AdminEntry[] {
  const entries = adminFields
    .map((field) => ({ field, value: address[field] }))

    .filter((entry): entry is AdminEntry =>
      Boolean(typeof entry.value === 'string' && entry.value.trim()),
    );
  if (name && ['ward', 'district', 'area'].includes(object)) {
    entries.push({ field: object === 'area' ? 'city' : object, value: name });
  }
  return entries;
}
function matchesAdministrativeTier(
  expected: string,
  level: AdminLevel,
  entries: AdminEntry[],
): boolean {
  return entries.some(({ field, value }) => {
    if (
      !validName(
        normalizeAdminNumber(expandAdminPrefix(expected)),
        normalizeAdminNumber(expandAdminPrefix(value)),
      )
    )
      return false;
    const wardType = (v: unknown) =>
      normalizeText(v).match(/^(phường|xã|thị trấn|đặc khu)\s+/u)?.[1];
    if (
      level === 'ward' &&
      wardType(expected) &&
      wardType(value) &&
      wardType(expected) !== wardType(value)
    )
      return false;
    const explicit = namedLevel(expandAdminPrefix(value));
    if (explicit)
      return (
        explicit === level ||
        (level === 'district' && /^thành phố\s+/iu.test(value) && districtFields.includes(field))
      );
    // The new ward and former Phú Nhuận district share the same name.
    // Unqualified suburb or city_district is too ambiguous to establish a ward.
    if (level === 'ward' && nameKey(expected) === 'phú nhuận') return field === 'ward';
    return (
      level === 'ward' ? wardFields : level === 'district' ? districtFields : cityFields
    ).includes(field);
  });
}

function objectLevel(row: NominatimRow): ObjectLevel {
  const type = row.addresstype as string;
  if (type === 'house' || (type === 'building' && row.address?.house_number)) return 'address';
  if (type === 'building' || row.category === 'building') return 'building';
  if (['road', 'street'].includes(type) || row.category === 'highway') {
    return parseAlleyRoad(row.address?.road ?? row.name) ? 'alley' : 'street';
  }
  if (['hamlet', 'village', 'isolated_dwelling'].includes(type) && !isWard(row.name))
    return 'village';
  if (
    ['neighbourhood', 'quarter', 'suburb'].includes(type) &&
    hamletPrefix.test(row.name ?? '') &&
    row.category !== 'boundary'
  )
    return 'village';
  if (type === 'ward' || isWard(row.name)) return 'ward';
  if (['district', 'county', 'city_district'].includes(type) || isDistrict(row.name))
    return 'district';
  if (['municipality', 'town', 'quarter', 'suburb', 'borough'].includes(type)) return 'locality';
  if (['city', 'state', 'province', 'region'].includes(type) || row.category === 'boundary')
    return 'area';
  return 'unknown';
}

// A former ward split between several current ones has no single current name to compare with.
// Returns the one that holds the row, or null when there is none or the row names another ward.
function splitWardOf(plan: QueryPlan, entries: AdminEntry[]): string | null {
  const { conversion } = plan;
  if (
    plan.adminMode !== 'apply' ||
    conversion?.status !== 'ambiguous' ||
    conversion.reason !== 'multiple_or_partial_relations'
  )
    return null;
  const chains = conversion.candidates.map((c) => c.chain).filter((c) => c?.length === 2);
  const former = conversion.sourceChain?.[0];
  const wards = [...chains.map(([ward]) => ward), ...(former ? [former] : [])];
  const namesOther = entries
    .filter(({ value }) => isWard(value))
    .some((entry) => !wards.some((ward) => matchesAdministrativeTier(ward, 'ward', [entry])));
  if (namesOther) return null;
  const found = chains.find(
    ([ward, city]) =>
      matchesAdministrativeTier(ward, 'ward', entries) &&
      matchesAdministrativeTier(city, 'city', entries),
  );
  return found?.[0] ?? null;
}

// detailFound: the row is the road or the village of the address, not only a place in its area.
function adminEvidence(
  row: NominatimRow,
  plan: QueryPlan,
  object: ObjectLevel,
  detailFound = false,
): AdministrationEvidence {
  const address = row.address ?? {};
  const parts = plan.parts ?? (plan.normalized ?? '').split(/,\s*/u).filter(Boolean);
  const context = adminContextEvidence(parts, address, plan);
  // Never match a road, building, postcode or house number as an administrative name.
  const all = fieldsIn(address, adminFields);
  if (['area', 'ward', 'district', 'locality'].includes(object) && row.name) all.push(row.name);
  if (plan.areas) {
    const chains = [plan.areas.former, plan.areas.current].filter((chain) => chain?.length);
    const entries = administrativeEntries(address, object, row.name);
    const matched = chains.find((chain) =>
      chain.every((name, index) =>
        matchesAdministrativeTier(
          name,
          index === chain.length - 1 ? 'city' : index === 0 ? 'ward' : 'district',
          entries,
        ),
      ),
    );
    if (matched && plan.adminMode === 'apply') {
      // A matching value must not mask another explicit, contradictory
      // province or ward in the same result. Old/current equivalents are allowed.
      const expectedProvinces = chains.map((chain) => chain.at(-1)!);
      const expectedWards = chains.map((chain) => chain[0]);
      const provinceConflict = fieldsIn(address, ['state', 'province']).some(
        (value) => !expectedProvinces.some((p) => validName(p, value)),
      );
      const wardConflict = fieldsIn(address, ['ward']).some(
        (value) =>
          !expectedWards.some((w) =>
            matchesAdministrativeTier(w, 'ward', [{ field: 'ward', value }]),
          ),
      );
      if (provinceConflict || wardConflict)
        return evidence('mismatch', chains, all, 'catalog_explicit_administrative_conflict', {
          context,
        });
    }
    if (matched)
      return evidence('match', chains, all, 'verified_administrative_chain', { context });
    // Full legacy mapping is required. A matching province alone cannot verify a village.
    return evidence(
      all.length ? 'mismatch' : 'unknown',
      chains,
      all,
      'administrative_chain_not_verified',
      { context },
    );
  }
  const p: Partial<AddressComponents> = plan.parsed?.components ?? {};
  const levels: NonNullable<AdministrationEvidence['levels']> = [];
  const tierFields: [AdminLevel, string[]][] = [
    ['city', [...fieldsIn(address, cityFields), ...all.filter(isCity)]],
    [
      'district',
      [...fieldsIn(address, districtFields).filter((v) => !isWard(v)), ...all.filter(isDistrict)],
    ],
    [
      'ward',
      [
        ...fieldsIn(address, wardFields).filter((v) => !isDistrict(v) && !isCity(v)),
        ...all.filter(isWard),
      ],
    ],
  ];
  const entries = administrativeEntries(address, object, row.name);
  // Without the road or the village, choosing one of the wards would be a guess.
  const possibleWard = detailFound ? splitWardOf(plan, entries) : null;
  for (const [level, actual] of tierFields) {
    if (!p[level]) continue;
    const matches = matchesAdministrativeTier(p[level], level, entries);
    // Bare suburb/municipality values can have uncertain administrative level.
    const explicit =
      level === 'ward'
        ? actual.filter(isWard).concat(fieldsIn(address, ['ward']))
        : level === 'district'
          ? actual.filter(isDistrict).concat(fieldsIn(address, ['district', 'county']))
          : actual;
    // OSM may hold the current ward in "county": it does not contradict the former district.
    const renamed = possibleWard !== null && (level !== 'district' || explicit.every(isWard));
    const conflict = !matches && !renamed && explicit.length > 0;
    levels.push(
      evidence(
        matches ? 'match' : conflict ? 'mismatch' : 'unknown',
        p[level],
        [...new Set(actual)],
        matches
          ? 'explicit_component_match'
          : conflict
            ? 'explicit_component_conflict'
            : renamed
              ? 'possible_current_ward'
              : 'component_unverified',
        { level },
      ),
    );
  }
  if (levels.some((level) => level.status === 'mismatch')) {
    return evidence('mismatch', p, all, 'explicit_administrative_conflict', { levels, context });
  }
  // A legacy district or an unlabeled locality cannot by itself prove a new ward.
  // Even an authoritative many-to-one relationship here is contextual evidence only.
  const ambiguous = (plan.parsed?.unclassified ?? []).some(
    (part) => !(plan.parsed?.detailIndexes ?? []).includes(part.index),
  );
  const local = levels.some((level) => ['ward', 'district'].includes(level.level));
  if (!ambiguous && local && p.city && levels.every((level) => level.status === 'match')) {
    return evidence('match', p, all, 'explicit_administrative_components_match', {
      levels,
      context,
    });
  }
  return evidence(
    context.status === 'compatible' || levels.some((level) => level.status === 'match')
      ? 'partial'
      : 'unknown',
    p,
    all,
    context.status === 'compatible'
      ? 'compatible_administrative_context_not_verified'
      : 'administrative_context_not_verified',
    { levels, context, ...(possibleWard && { possibleWard }) },
  );
}

export function verifiedAdminChain(row: NominatimRow, plan: QueryPlan): boolean {
  return adminEvidence(row, plan, objectLevel(row)).status === 'match';
}
export function candidateFrom(
  row: NominatimRow,
  kind: Candidate['queryKind'],
  plan: QueryPlan,
  variant: Partial<QueryVariant> = {},
): Candidate | null {
  if (!row || typeof row !== 'object' || Array.isArray(row) || row.address?.country_code !== 'vn')
    return null;
  if (
    ![row.lat, row.lon].every(
      (value) => (typeof value === 'string' && value.trim()) || typeof value === 'number',
    )
  )
    return null;
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return null;

  const object = objectLevel(row);
  const parsed: Partial<AddressComponents> = plan.parsed?.components ?? {};
  const expectedAlley = parsedAlley(plan.parsed);
  // Only a road object may use its own name as street evidence. A building
  // named after a street is not evidence that it actually sits on that road.
  const actualRoad = row.address?.road ?? (['street', 'alley'].includes(object) ? row.name : null);
  const actualAlley = parseAlleyRoad(roadKey(actualRoad));
  const expectedBase = expectedAlley?.road ?? parsed.road;
  const actualBase = actualAlley?.road ?? actualRoad;
  const streetMatches = validName(expectedBase, actualBase, roadKey);
  const road = evidence(
    !expectedBase
      ? 'not_requested'
      : !actualRoad
        ? 'unknown'
        : streetMatches
          ? 'match'
          : 'mismatch',
    expectedBase,
    actualBase,
    streetMatches ? 'base_road_name_match' : 'base_road_not_verified',
  );
  const alleyMatches = Boolean(
    expectedAlley &&
    actualAlley &&
    streetMatches &&
    validName(expectedAlley.number, actualAlley.number, houseKey) &&
    (expectedAlley.evidence !== 'explicit' ||
      normalizeText(expectedAlley.prefix) === normalizeText(actualAlley.prefix)),
  );
  const alley = evidence(
    !expectedAlley
      ? 'not_requested'
      : !actualAlley
        ? 'unknown'
        : alleyMatches
          ? expectedAlley.evidence === 'explicit'
            ? 'match'
            : 'hypothesis_match'
          : 'mismatch',
    expectedAlley,
    actualAlley,
    alleyMatches
      ? expectedAlley!.evidence === 'explicit'
        ? 'explicit_alley_match'
        : 'slash_number_hypothesis_supported_not_proven'
      : 'alley_not_verified',
  );

  const number = row.address?.house_number;
  const expectedNumber = parsed.house_number;
  const fullNumberMatch = validName(expectedNumber, number, houseKey);
  const explicitAlleyNumberMatch =
    alleyMatches &&
    expectedAlley!.evidence === 'explicit' &&
    validName(expectedAlley!.remainingHouseNumber, number, houseKey);
  const houseMatches = fullNumberMatch || Boolean(explicitAlleyNumberMatch);
  const possibleSuffix =
    !houseMatches &&
    alleyMatches &&
    expectedAlley!.evidence === 'hypothesis' &&
    validName(expectedAlley!.remainingHouseNumber, number, houseKey);
  const house = evidence(
    !expectedNumber
      ? 'not_requested'
      : !number
        ? 'unknown'
        : houseMatches
          ? 'match'
          : possibleSuffix
            ? 'possible_suffix'
            : 'mismatch',
    expectedNumber,
    number,
    fullNumberMatch
      ? 'full_house_number_match'
      : explicitAlleyNumberMatch
        ? 'explicit_alley_and_internal_number_match'
        : possibleSuffix
          ? 'suffix_matches_unproven_alley_hypothesis'
          : 'house_number_not_verified',
  );

  const coarseQuery =
    [
      'area_only',
      'street_only',
      'alley_only',
      'observed_alley_only',
      'updated_admin_street',
    ].includes(kind) || ['area', 'street', 'alley', 'village'].includes(variant.scope!);
  const localities = plan.parsed?.localities ?? [];
  const localityFields = [
    'hamlet',
    'village',
    'neighbourhood',
    'quarter',
    'suburb',
    'isolated_dwelling',
  ];
  const literalLocalities = fieldsIn(row.address ?? {}, localityFields);
  const isSameLocality = (requested: Locality, actual: string) =>
    Boolean(
      localityName(requested.name) &&
      toneKey(localityName(requested.name)) === toneKey(localityName(actual)) &&
      (!hamletPrefix.test(actual) ||
        normalizeText(actual).match(hamletPrefix)?.[1] === requested.type),
    );
  const matchedLocalities = localities.filter((l) =>
    [...literalLocalities, row.name ?? ''].some((v) => isSameLocality(l, v)),
  );
  const localityMatches = matchedLocalities.length === localities.length;
  // Before the administrative part of the address: a ward alone is not a detail.
  const hasDetail =
    (plan.parts?.length ?? 0) > (plan.conversion?.sourceChain?.length ?? Number.POSITIVE_INFINITY);
  // A "khóm" or "khu phố" with a boundary is a locality in OSM.
  const villageFound =
    (object === 'village' || (object === 'locality' && !isWard(row.name))) &&
    (localities.length
      ? localities.some(
          (l) => !/^tổ(?: dân phố)?$/u.test(l.type) && isSameLocality(l, row.name ?? ''),
        )
      : hasDetail && validName(plan.detail?.[0], row.name));
  const administration = adminEvidence(row, plan, object, streetMatches || villageFound);
  const administrativeMatch =
    administration.status === 'match' ? true : administration.status === 'mismatch' ? false : null;
  const localityEvidence: LocalityEvidence | null = localities.length
    ? evidence(
        localityMatches ? 'match' : matchedLocalities.length ? 'partial' : 'unknown',
        localities.map((l) => l.value),
        [...literalLocalities, row.name].filter(Boolean),
        localityMatches
          ? 'locality_name_and_type_match'
          : matchedLocalities.length
            ? 'partial_locality_match'
            : 'locality_name_or_type_unverified',
        {
          matchedCount: matchedLocalities.length,
          requestedCount: localities.length,
          namedObjectMatch:
            object === 'village' &&
            localities.some(
              (l) => !/^tổ(?: dân phố)?$/u.test(l.type) && isSameLocality(l, row.name ?? ''),
            ),
        },
      )
    : null;
  const exactAddress =
    localityMatches &&
    !coarseQuery &&
    houseMatches &&
    streetMatches &&
    ['address', 'building'].includes(object) &&
    alley.status !== 'mismatch' &&
    (expectedAlley?.evidence !== 'explicit' || alleyMatches) &&
    administrativeMatch !== false;
  const detailNameMatch = localities.length
    ? localities.length === 1 &&
      !/^tổ(?: dân phố)?$/u.test(localities[0].type) &&
      isSameLocality(localities[0], row.name ?? '') &&
      !parsed.house_number &&
      !parsed.road &&
      (plan.detail ?? []).length === 1 &&
      !plan.parsed!.unclassified?.some((v) =>
        plan.areas
          ? v.index <
            (plan.parts?.length ?? plan.normalized.split(', ').length) - plan.areas.former.length
          : true,
      )
    : (plan.detail ?? []).length === 1 && validName(plan.detail[0], row.name);
  const detailMatches =
    object === 'village' && (parsed.house_number || parsed.road)
      ? false
      : parsed.house_number
        ? exactAddress
        : parsed.road
          ? streetMatches && (expectedAlley?.evidence !== 'explicit' || alleyMatches)
          : detailNameMatch;
  let matchLevel: MatchLevel = object;
  if (kind === 'area_only' || variant.scope === 'area') matchLevel = 'area';
  else if (exactAddress) matchLevel = 'address';
  else if (alleyMatches) matchLevel = 'alley';
  else if (streetMatches) matchLevel = 'street';
  else if (['address', 'building', 'alley', 'street'].includes(object) && !detailNameMatch)
    matchLevel = 'unknown';
  else if (object === 'address') matchLevel = 'building'; // never label a mere object type as an exact input address

  const validation = {
    house,
    road,
    alley,
    administration,
    ...(localityEvidence && { locality: localityEvidence }),
  };
  const conflict = Object.values(validation).some((item) => item.status === 'mismatch');
  return {
    label: row.display_name,
    matchLevel,
    objectLevel: object,
    precision: matchLevel === 'address' ? 'exact_address' : matchLevel,
    administrativeMatch,
    detailMatches,
    houseMatches,
    streetMatches,
    alleyMatches,
    validation,
    ...(variant.reviewOnly && { reviewOnly: true }),
    confidence: conflict || matchLevel === 'unknown' ? 'low' : 'review',
    routingEligible: false,
    lat,
    lon,
    osmType: row.osm_type ?? null,
    osmId: row.osm_id ?? null,
    queryKind: kind,
  };
}

const precisionOrder: Record<MatchLevel, number> = {
  address: 8,
  building: 7,
  alley: 6,
  street: 5,
  village: 5,
  ward: 3,
  locality: 3,
  district: 2,
  area: 1,
  unknown: 0,
};
function conflict(candidate: Candidate, field: keyof Candidate['validation']): number {
  return Number(candidate.validation?.[field]?.status === 'mismatch');
}
// Rank evidence for the requested detail ahead of broad administrative
// objects. Review-only hypotheses never outrank independently verified detail.
function evidenceTier(c: Candidate): number {
  const admin = c.administrativeMatch === true;
  if (c.administrativeMatch === false) return 0;
  if (c.matchLevel === 'address' && c.detailMatches && admin) return 8;
  if (c.matchLevel === 'village' && c.detailMatches && admin) return 7;
  if (c.matchLevel === 'alley' && c.detailMatches && admin) return 6;
  if (c.matchLevel === 'address' && c.detailMatches) return 4;
  if (c.matchLevel === 'street' && c.streetMatches && admin) return 5;
  if (c.matchLevel === 'street' && c.streetMatches) return 4;
  if (c.detailMatches && admin) return 3;
  if (
    c.confidenceScore !== undefined &&
    admin &&
    c.matchLevel === 'village' &&
    c.validation?.locality?.namedObjectMatch
  )
    return 3;
  if (['ward', 'locality', 'district', 'area'].includes(c.matchLevel)) return 2;
  return 1;
}
export function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    evidenceTier(b) - evidenceTier(a) ||
    Number(Boolean(a.reviewOnly)) - Number(Boolean(b.reviewOnly)) ||
    Number(a.administrativeMatch === false) - Number(b.administrativeMatch === false) ||
    (a.confidenceScore !== undefined && b.confidenceScore !== undefined
      ? b.confidenceScore - a.confidenceScore
      : 0) ||
    Number(b.detailMatches) - Number(a.detailMatches) ||
    conflict(a, 'road') - conflict(b, 'road') ||
    conflict(a, 'alley') - conflict(b, 'alley') ||
    (precisionOrder[b.matchLevel] ?? 0) - (precisionOrder[a.matchLevel] ?? 0) ||
    conflict(a, 'house') - conflict(b, 'house') ||
    Number(b.administrativeMatch === true) - Number(a.administrativeMatch === true) ||
    Number(b.validation?.administration?.status === 'partial') -
      Number(a.validation?.administration?.status === 'partial')
  );
}
