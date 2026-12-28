import {
  createAddressParser,
  hamletPrefix,
  normalizeVietnamParts,
  type ParsedAddress,
} from '../address/index.ts';
import { candidateFrom, compareCandidates } from './candidate-validation.ts';
import type { GoongAdmin, GoongPlace } from '../goong/index.ts';
import type { Candidate, NominatimRow, QueryPlan } from './types.ts';

const parser = createAddressParser();

function parseLabel(label: string): Promise<ParsedAddress> {
  const parts = normalizeVietnamParts(label.split(',').map((part) => part.trim()));
  return parser.parse(parts.join(', '), parts);
}

// Goong types a house as "house_number" and leaves the types of a street empty. A shop or a
// building is not the house itself, even when its label holds the number.
function toRow(place: GoongPlace, parsed: ParsedAddress, admin: GoongAdmin): NominatimRow {
  const isHouse = place.types.includes('house_number');
  const isHamlet = !isHouse && hamletPrefix.test(place.name ?? '');
  const isArea =
    place.name !== null && [admin.commune, admin.district, admin.province].includes(place.name);
  const isStreet = !isHouse && !isHamlet && !isArea && !place.types.length;
  const { house_number, road } = parsed.components;
  const address: Record<string, string | null | undefined> = {
    country_code: 'vn',
    house_number: isHouse ? house_number : null,
    road: isStreet ? place.name : road,
    hamlet: parsed.localities?.[0]?.value,
    neighbourhood: parsed.localities?.[1]?.value,
    ward: admin.commune,
    district: admin.district,
    state: admin.province,
  };
  const type = isHouse
    ? 'house'
    : isHamlet
      ? 'hamlet'
      : isStreet
        ? 'road'
        : place.types.includes('building')
          ? 'building'
          : isArea && place.name === admin.commune
            ? 'ward'
            : isArea
              ? 'state'
              : undefined;
  return {
    lat: place.lat,
    lon: place.lon,
    name: place.name,
    display_name: place.label,
    ...(type && { addresstype: type }),
    address: Object.fromEntries(
      Object.entries(address).filter(([, value]) => value),
    ) as NominatimRow['address'],
  };
}

// Goong describes a place under both the current and the former units ("43/91 Trung Kính, Yên
// Hòa" and "91 Ngõ 43 Trung Kính, Trung Hòa, Cầu Giấy"), and the input may use either. All
// describe one point, so the description that fits best is the evidence for it.
async function toCandidate(
  place: GoongPlace,
  plan: QueryPlan,
  reviewOnly: boolean,
): Promise<Candidate | null> {
  const descriptions = [{ label: place.label, admin: place.admin }];
  if (place.former) descriptions.push(place.former);
  const parsed = await Promise.all(descriptions.map(({ label }) => parseLabel(label)));
  const [best] = descriptions
    .flatMap(({ admin }) => parsed.map((detail) => toRow(place, detail, admin)))
    .map((row) =>
      candidateFrom(row, 'goong', plan, { scope: 'address', ...(reviewOnly && { reviewOnly }) }),
    )
    .filter((candidate) => candidate !== null)
    .sort(compareCandidates);
  return best ? { ...best, provider: 'goong', placeId: place.placeId } : null;
}

export async function goongCandidates(
  places: GoongPlace[],
  plan: QueryPlan,
  reviewOnly: boolean,
): Promise<Candidate[]> {
  const candidates = await Promise.all(places.map((p) => toCandidate(p, plan, reviewOnly)));
  return candidates.filter((candidate) => candidate !== null);
}
