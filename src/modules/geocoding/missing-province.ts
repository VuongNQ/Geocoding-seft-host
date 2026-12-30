import type { OsmAddress } from '../administrative/index.ts';
import type { NominatimRow, PolygonObserver, QueryPlan, QueryVariant } from './types.ts';

// Some provinces are broken in the OSM extract: their wards have no province (Khánh Hòa,
// Hưng Yên) or name it in a field such as "yes" (Tuyên Quang). A search for "ward, province"
// then finds nothing, or a result that cannot be checked.

const PROVINCE_NAME = /^(tỉnh|thành phố)\s+/iu;
const CITY_FIELDS = new Set(['city', 'town', 'municipality', 'county', 'region']);

function misplacedProvince(address: OsmAddress): string | null {
  for (const [field, value] of Object.entries(address)) {
    if (!CITY_FIELDS.has(field) && typeof value === 'string' && PROVINCE_NAME.test(value))
      return value;
  }
  return null;
}

function withProvinceLabel(label: string | undefined, province: string): string | undefined {
  if (!label) return label;
  const parts = label.split(', ');
  // Before the postcode, when there is one, and the country.
  const end = parts.findLastIndex((part) => !/^(việt nam|\d{5,6})$/iu.test(part));
  return parts.toSpliced(end + 1, 0, province).join(', ');
}

// Returns the row itself when it names its province, or when the province is not certain.
export async function withProvince(
  row: NominatimRow,
  polygon?: PolygonObserver,
): Promise<NominatimRow> {
  const address = row?.address;
  if (address?.country_code !== 'vn' || address.state || address.province) return row;
  // The code is on the province, so the row is linked to it: only the field can be wrong.
  if (address['ISO3166-2-lvl4']) {
    const state = misplacedProvince(address);
    return state ? { ...row, address: { ...address, state } } : row;
  }
  const state = await polygon?.provinceAt?.(Number(row.lat), Number(row.lon));
  if (!state) return row;
  return {
    ...row,
    address: { ...address, state },
    display_name: withProvinceLabel(row.display_name, state),
  };
}

// The searches of the current ward, without its province. Wards share names, so the caller
// must keep only the results in the right province.
export function variantsWithoutProvince(
  plan: QueryPlan,
  polygon?: PolygonObserver,
): QueryVariant[] {
  if (plan.adminMode !== 'apply' || !polygon?.provinceAt || plan.areas?.current.length !== 2)
    return [];
  const [ward, province] = plan.areas.current;
  const targets = plan.conversion?.candidates ?? [];
  const code = targets.length === 1 ? targets[0].code : null;
  const viewbox = code ? polygon.wardBox?.(code) : null;
  return plan.variants
    .filter((v) => !v.structured && !v.viewbox && v.query.endsWith(`${ward}, ${province}`))
    .map((v) => ({
      ...v,
      query: v.query.slice(0, -`, ${province}`.length),
      hypothesis: 'province_missing_in_osm',
      ...(viewbox && { viewbox }),
    }));
}
