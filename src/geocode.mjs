import { createAddressParser } from './address-parser.mjs';

// Nghị quyết 1664/NQ-UBTVQH15, các khoản 112, 25 và 15.
// Require the full legacy parent chain before applying an alias.
const aliases = [
  { former: ['Hoài Đức', 'Hoài Nhơn', 'Bình Định'], current: ['phường Bồng Sơn', 'Gia Lai'] },
  { former: ['Ân Tường Đông', 'Hoài Ân', 'Bình Định'], current: ['xã Hoài Ân', 'Gia Lai'] },
  { former: ['Mỹ Đức', 'Phù Mỹ', 'Bình Định'], current: ['xã Phù Mỹ Bắc', 'Gia Lai'] },
];

const expansions = { 'tx.': 'thị xã', 'tt.': 'thị trấn', 'tp.': 'thành phố', 'x.': 'xã', 'p.': 'phường', 'h.': 'huyện', 'q.': 'quận', 't.': 'tỉnh' };
const adminPrefix = /^(thị xã|thị trấn|thành phố|tỉnh|huyện|quận|phường|xã)\s+/iu;
const villagePrefix = /^(thôn|ấp|làng|khu phố|xóm|bản)\s+/iu;

function nameKey(value) {
  return value.replace(adminPrefix, '').replace(villagePrefix, '').trim().toLocaleLowerCase('vi');
}

export function queryPlan(address) {
  const parts = address.normalize('NFC').replace(/[;\n\r]+/g, ',').split(',')
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .map((part) => part.replace(/^(tx\.|tt\.|tp\.|x\.|p\.|h\.|q\.|t\.)\s*/iu,
      (match, prefix) => expansions[prefix.toLowerCase()] + ' '));
  if (nameKey(parts.at(-1) ?? '') === 'việt nam') parts.pop();
  const normalized = parts.join(', ');
  const alias = aliases.find(({ former }) =>
    parts.length >= 3 && former.every((name, index) => nameKey(parts.at(index - 3)) === nameKey(name)));
  const detail = alias ? parts.slice(0, -3) : parts.slice(0, 1);
  const variants = [{ kind: 'normalized', query: normalized }];
  if (alias) {
    variants.push({ kind: 'updated_admin', query: [...detail, ...alias.current].join(', ') });
    if (detail.length) variants.push({ kind: 'area_only', query: alias.current.join(', ') });
  }
  const areas = alias ? { former: alias.former, current: alias.current } : null;
  return {
    normalized,
    detail,
    areas,
    variants: variants.filter(({ query }, index) =>
      query && variants.findIndex((variant) => variant.query === query) === index),
  };
}

function objectLevel(row) {
  const type = row.addresstype;
  if (['house', 'building'].includes(type) && row.address?.house_number) return 'address';
  if (['road', 'street'].includes(type)) return 'street';
  if (['hamlet', 'village', 'isolated_dwelling'].includes(type)) return 'village';
  if (['municipality', 'town', 'quarter', 'suburb', 'city_district'].includes(type)) return 'locality';
  if (['city', 'county', 'state', 'province', 'region'].includes(type)) return 'area';
  if (row.category === 'boundary') return 'area';
  return 'unknown';
}

function areaMatch(row, areas) {
  if (!areas) return null;
  const locationNames = [row.name, ...Object.values(row.address ?? {})]
    .filter((value) => typeof value === 'string').map(nameKey);
  return [areas.former, areas.current].some((chain) =>
    chain.every((name) => locationNames.includes(nameKey(name))));
}

function candidateFrom(row, kind, plan) {
  if (row.address?.country_code !== 'vn') return null;
  if (![row.lat, row.lon].every((value) =>
    (typeof value === 'string' && value.trim()) || typeof value === 'number')) return null;
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const object = objectLevel(row);
  const parsed = plan.parsed?.components;
  const streetMatches = Boolean(parsed?.road && nameKey(parsed.road) === nameKey(
    String(row.address?.road ?? row.name ?? '').replace(/^(đường|phố)\s+/iu, '')));
  const houseMatches = Boolean(parsed?.house_number && nameKey(parsed.house_number) === nameKey(String(row.address?.house_number ?? '')));
  const detailMatches = parsed?.house_number ? houseMatches && streetMatches
    : plan.detail.length === 1 && nameKey(plan.detail[0]) === nameKey(row.name ?? '');
  const matchLevel = kind === 'area_only' ? 'area'
    : kind === 'street_only' && object === 'address' ? 'unknown' : object;

  return {
    label: row.display_name,
    matchLevel,
    administrativeMatch: areaMatch(row, plan.areas),
    detailMatches,
    ...(parsed?.house_number && { houseMatches, streetMatches }),
    lat,
    lon,
    osmType: row.osm_type ?? null,
    osmId: row.osm_id ?? null,
    queryKind: kind,
  };
}

const rulesParser = createAddressParser();

export async function geocode(address, provider, observer, parser = rulesParser, wofObserver) {
  const plan = queryPlan(address);
  const parsed = await parser.parse(plan.normalized);
  plan.parsed = parsed;
  // Preserve original/updated-admin queries. Only relax a clearly identified
  // house-and-road query, never remove administrative context.
  const parts = plan.normalized.split(', ');
  const context = parts.filter((_, index) => !parsed.detailIndexes.includes(index));
  if (parsed.components.house_number && parsed.components.road && parsed.sources.road === 'rules'
      && parsed.detailIndexes.length && context.length >= 1) {
    const road = [parsed.components.road, ...context].join(', ');
    if (!plan.variants.some(({ query }) => query === road)) plan.variants.push({ kind: 'street_only', query: road });
  }
  const geonames = observer?.observe(plan);
  const whosonfirst = wofObserver?.observe(plan);
  const candidates = new Map();
  const attempts = [];

  const isMatchingVillage = (candidate) =>
    candidate.administrativeMatch === true && candidate.detailMatches && candidate.matchLevel === 'village';

  for (const variant of plan.variants) {
    if (variant.kind === 'street_only' && [...candidates.values()].some(c => c.matchLevel === 'address' && c.detailMatches)) break;
    if (variant.kind === 'area_only' && [...candidates.values()].some(isMatchingVillage)) break;
    const rows = await provider.search(variant.query);
    attempts.push({ ...variant, resultCount: rows.length, results: rows });
    for (const row of rows) {
      const candidate = candidateFrom(row, variant.kind, plan);
      if (!candidate) continue;
      const key = candidate.osmType && candidate.osmId
        ? candidate.osmType + ':' + candidate.osmId + ':' + (row.category ?? '')
        : candidate.label + ':' + candidate.lat + ':' + candidate.lon;
      if (!candidates.has(key)) candidates.set(key, candidate);
    }
  }

  const results = [...candidates.values()].sort((a, b) =>
    Number(b.administrativeMatch === true) - Number(a.administrativeMatch === true)
    || Number(b.detailMatches) - Number(a.detailMatches));
  const matching = results.filter(isMatchingVillage);
  const suggested = matching.length === 1 ? matching[0] : null;

  return {
    ...(geonames && { geonames }),
    ...(whosonfirst && { whosonfirst }),
    mode: provider.mode,
    normalizedAddress: plan.normalized,
    addressParser: parsed,
    status: suggested ? 'candidate' : results.length ? 'needs_review' : 'unresolved',
    reason: suggested ? 'administrative_chain_and_village_match' : results.length ? 'verify_candidate' : 'no_candidate',
    coordinateKind: provider.mode === 'fixture' ? 'synthetic' : 'osm_representative',
    routingEligible: false,
    suggested,
    attempts,
    candidates: results,
  };
}
