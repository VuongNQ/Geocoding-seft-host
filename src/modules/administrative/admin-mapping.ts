import { foldText } from '../shared/index.ts';
import type {
  AdminContextEvidence,
  AdministrativeMapping,
  AdminMode,
  MappingSource,
  OsmAddress,
} from './types.ts';

// Verified full-chain aliases only. Never infer a 2025 ward from the old district
// alone. A locality split across wards (for example old Ward 15) is not a mapping.
const SOURCE_1664 = {
  resolution: '1664/NQ-UBTVQH15',
  url: 'https://vanban.chinhphu.vn/?classid=2&docid=213987&pageid=27160',
};
const SOURCE_1685 = {
  resolution: '1685/NQ-UBTVQH15',
  url: 'https://vanban.chinhphu.vn/?docid=214007&pageid=27160',
};
const rural = [
  {
    former: ['Hoài Đức', 'Hoài Nhơn', 'Bình Định'],
    current: ['phường Bồng Sơn', 'Gia Lai'],
    clause: 112,
  },
  {
    former: ['Ân Tường Đông', 'Hoài Ân', 'Bình Định'],
    current: ['xã Hoài Ân', 'Gia Lai'],
    clause: 25,
  },
  { former: ['Mỹ Đức', 'Phù Mỹ', 'Bình Định'], current: ['xã Phù Mỹ Bắc', 'Gia Lai'], clause: 15 },
];
const formerPhuNhuan = [
  { wards: ['1', '2', '7'], current: 'phường Cầu Kiệu', clause: 54 },
  { wards: ['4', '5', '9'], current: 'phường Đức Nhuận', clause: 53 },
  { wards: ['8', '10', '11', '13'], current: 'phường Phú Nhuận', clause: 55 },
];
function key(value: unknown): string {
  const text = foldText(value).replace(
    /^(thi xa|thi tran|thanh pho|tinh|huyen|quan|phuong|xa)\s+/,
    '',
  );
  return ['ho chi minh', 'ho chi minh city', 'hcm', 'tphcm', 'tp hcm'].includes(text)
    ? 'ho chi minh'
    : text;
}
const hasSuffix = (parts: string[], chain: string[]): boolean =>
  parts.length >= chain.length &&
  chain.every((part, i) => key(parts.at(i - chain.length)) === key(part));
const ADMIN_FIELDS = [
  'city',
  'town',
  'municipality',
  'county',
  'district',
  'city_district',
  'state',
  'province',
  'region',
  'village',
  'suburb',
  'quarter',
  'borough',
  'ward',
  'neighbourhood',
];
const WARD_FIELDS = [
  'ward',
  'suburb',
  'quarter',
  'borough',
  'city_district',
  'municipality',
  'village',
  'town',
];
const CITY_FIELDS = ['city', 'state', 'province', 'region'];
const DISTRICT_FIELDS = ['district', 'county', 'city_district'];
const valuesFor = (address: OsmAddress | undefined, fields: string[]): string[] =>
  fields.map((field) => address?.[field]).filter((value) => typeof value === 'string');
const copyMapping = (
  former: string[],
  current: string[],
  source: MappingSource,
  clause: number,
): AdministrativeMapping => ({
  former: [...former],
  current: [...current],
  source: { ...source, clause },
});

export function getAdministrativeMapping(parts: string[]): AdministrativeMapping | null {
  if (!Array.isArray(parts)) return null;
  const ruralMapping = rural.find(({ former }) => hasSuffix(parts, former));
  if (ruralMapping)
    return copyMapping(ruralMapping.former, ruralMapping.current, SOURCE_1664, ruralMapping.clause);
  if (
    !hasSuffix(parts, ['Phú Nhuận', 'Hồ Chí Minh']) ||
    parts.length < 3 ||
    !/^phuong\s+\d+$/.test(foldText(parts.at(-3))) ||
    !['phu nhuan', 'quan phu nhuan'].includes(foldText(parts.at(-2)))
  )
    return null;
  const oldWard = key(parts.at(-3));
  const mapping = formerPhuNhuan.find(({ wards }) => wards.includes(oldWard));
  if (!mapping) return null;
  return copyMapping(
    ['phường ' + oldWard, 'Phú Nhuận', 'Hồ Chí Minh'],
    [mapping.current, 'Thành phố Hồ Chí Minh'],
    SOURCE_1685,
    mapping.clause,
  );
}

const currentWards = formerPhuNhuan.map(({ current }) => current);
const isExplicitWard = (value: unknown) => /^(phuong|xa|thi tran)\s+/.test(foldText(value));
const isExplicitDistrict = (value: unknown) => /^(quan|huyen|thi xa)\s+/.test(foldText(value));
const isExplicitCity = (value: unknown) => /^(thanh pho|tinh)\s+/.test(foldText(value));
function hasCity(address: OsmAddress | undefined, city: string): boolean {
  return valuesFor(address, CITY_FIELDS).some(
    (value) => !isExplicitWard(value) && !isExplicitDistrict(value) && key(value) === key(city),
  );
}
function hasWard(address: OsmAddress | undefined, ward: string, strict = false): boolean {
  return [...WARD_FIELDS, ...CITY_FIELDS].some((field) => {
    const value = address?.[field];
    if (isExplicitDistrict(value) || isExplicitCity(value) || key(value) !== key(ward))
      return false;
    // A city_district can be a ward in post-reform OSM extracts, but only
    // explicit prefixes or a ward field resolve homonymous old districts.
    return (
      isExplicitWard(value) ||
      field === 'ward' ||
      (!strict && WARD_FIELDS.includes(field) && field !== 'city_district')
    );
  });
}
function hasDistrict(address: OsmAddress | undefined, district: string): boolean {
  return valuesFor(address, DISTRICT_FIELDS).some(
    (value) => !isExplicitWard(value) && !isExplicitCity(value) && key(value) === key(district),
  );
}
function conflictingDistrict(address: OsmAddress | undefined): boolean {
  return valuesFor(address, DISTRICT_FIELDS).some(
    (value) => isExplicitDistrict(value) && key(value) !== 'phu nhuan',
  );
}
// Legacy district and unqualified homonymous locality are different hypotheses.
function phuNhuanContext(
  parts: string[],
): 'legacy_ward' | 'legacy_district' | 'ambiguous_ward_or_district' | null {
  if (!hasSuffix(parts, ['Phú Nhuận', 'Hồ Chí Minh'])) return null;
  const preceding = foldText(parts.at(-3));
  if (/^(phuong|xa|thi tran)\s+/.test(preceding)) return 'legacy_ward';
  const district = foldText(parts.at(-2));
  if (district === 'quan phu nhuan') return 'legacy_district';
  if (district === 'phu nhuan') return 'ambiguous_ward_or_district';
  return null; // Explicit current "phường Phú Nhuận" is not old district context.
}

export function adminContextEvidence(
  parts: string[],
  address: OsmAddress | undefined,
  plan?: { adminMode?: AdminMode; areas?: AdministrativeMapping | null },
): AdminContextEvidence {
  if (plan?.adminMode === 'off') return { status: 'unknown', relationship: null };
  if (plan?.adminMode === 'apply') {
    // Catalog mappings are validated by candidate-validation against the full chain.
    // Do not use legacy Phú Nhuận-specific guesses for catalog or split areas.
    return { status: 'unknown', relationship: plan.areas ? 'catalog_mapping' : null };
  }
  if (!Array.isArray(parts)) return { status: 'unknown', relationship: null };
  const candidates = valuesFor(address, ADMIN_FIELDS);
  const candidateKeys = candidates.map(key);
  const mapped = getAdministrativeMapping(parts);
  if (mapped) {
    if (mapped.source.resolution === SOURCE_1685.resolution) {
      // Disambiguate current phường Phú Nhuận from the old, same-name district.
      if (!hasCity(address, 'Hồ Chí Minh') || conflictingDistrict(address)) {
        return { status: 'unknown', relationship: 'verified_mapping', matchedChain: null };
      }
      const [ward, district] = mapped.former;
      const former = hasWard(address, ward, true) && hasDistrict(address, district);
      const current = hasWard(address, mapped.current[0], key(mapped.current[0]) === 'phu nhuan');
      return {
        status: former || current ? 'compatible' : 'unknown',
        relationship: 'verified_mapping',
        matchedChain: former ? 'former' : current ? 'current' : null,
        source: mapped.source,
      };
    }
    const matches = [mapped.current, mapped.former].some((chain) =>
      chain.every((part) => candidateKeys.includes(key(part))),
    );
    return { status: matches ? 'compatible' : 'unknown', relationship: 'verified_mapping' };
  }
  const relation = phuNhuanContext(parts);
  if (!relation || relation === 'legacy_ward') return { status: 'unknown', relationship: relation };
  // New ward names must be real administrative values (never parsed from
  // display_name or a road string). If the row lacks city evidence, do not expand.
  if (!hasCity(address, 'Hồ Chí Minh') || conflictingDistrict(address))
    return { status: 'unknown', relationship: relation };
  const verified = currentWards.filter((ward) => hasWard(address, ward, key(ward) === 'phu nhuan'));
  if (verified.length !== 1) return { status: 'unknown', relationship: relation };
  return { status: 'compatible', relationship: relation, ward: verified[0], source: SOURCE_1685 };
}
