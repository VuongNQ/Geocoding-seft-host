import { inferAlley, parseAlleyRoad } from './address-parser.mjs';
import { adminContextEvidence } from './admin-mapping.mjs';

export const MAX_QUERY_VARIANTS = 12;
const normalize = value => String(value ?? '').normalize('NFC').toLocaleLowerCase('vi').trim().replace(/\s+/g, ' ');
const roadKey = value => normalize(value).replace(/^(đường|phố)\s+/u, '');
const contextOf = (plan, parsed) => plan.normalized.split(', ').filter((_, index) => !parsed.detailIndexes.includes(index));
const join = (detail, context) => [detail, ...context].filter(Boolean).join(', ');
const variantKey = variant => variant.structured
  ? 'structured:' + JSON.stringify(Object.entries(variant.structured).sort())
  : 'free:' + normalize(variant.query);
function dedupe(variants) {
  const seen = new Set();
  return variants.filter(variant => {
    if (!variant.query) return false;
    const key = variantKey(variant);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, MAX_QUERY_VARIANTS);
}

function structuredAddress(parsed, detail, context) {
  if (!parsed.components.city) return null;
  const { city, district, ward } = parsed.components;
  // Structured Nominatim has no general "ward" field. Use city/state for
  // known locality + parent municipality and a county hint for ambiguous
  // district-or-ward. Never silently discard unexplained locality tokens.
  const unknown = parsed.unclassified.filter(({ index }) => !parsed.detailIndexes.includes(index));
  if (unknown.some(({ hint }) => hint !== 'possible_ward_or_legacy_district') || unknown.length > 1) return null;
  if (unknown.length && (ward || district)) return null;
  const ambiguousLocality = unknown[0]?.value;
  if (parsed.components.hamlet) return null;
  if (!context.length) return null;
  const structured = { street: detail, ...(ward ? { city: ward, state: city } : { city }) };
  if (district || ambiguousLocality) structured.county = district || ambiguousLocality;
  return { structured, ...(ambiguousLocality && { hypothesis: 'ambiguous_locality_as_county' }) };
}

export function enrichPlan(plan, parsed) {
  const components = parsed.components;
  const { house_number: house, road } = components;
  const mapped = plan.areas;
  const samePathScope = house && road ? 'address' : parsed.alley?.evidence === 'explicit' ? 'alley' : road ? 'street' : 'detail';
  const existing = plan.variants.map(variant => ({
    ...variant, scope: variant.scope ?? (variant.kind === 'area_only' ? 'area' : samePathScope),
  }));
  const context = contextOf(plan, parsed);
  const high = existing.filter(variant => variant.scope !== 'area');
  const lower = [];
  // Only strip detail portions confidently identified by rules. Libpostal-only
  // components do not establish which original tokens can safely be removed.
  if (road && parsed.sources.road === 'rules' && parsed.detailIndexes.length && context.length) {
    const exactDetail = [house, road].filter(Boolean).join(' ');
    if (house) {
      const info = structuredAddress(parsed, exactDetail, context);
      if (info) high.push({ kind: 'structured_address', query: join(exactDetail, context), scope: 'address', ...info });
    }

    const alley = parsed.alley ?? inferAlley(components);
    if (alley) {
      const alleyDetail = alley.evidence === 'explicit' ? road : [alley.prefix, alley.number, alley.road].join(' ');
      if (alley.evidence === 'hypothesis' && house) {
        high.push(
          { kind: 'alley_address', query: join(alley.remainingHouseNumber + ' ' + alleyDetail, context),
            scope: 'address', hypothesis: 'slash_as_alley_and_local_house_number' },
          { kind: 'alley_address_full', query: join(house + ' ' + alleyDetail, context),
            scope: 'address', hypothesis: 'slash_as_alley_with_full_house_number' },
        );
      }
      lower.push({ kind: 'alley_only', query: join(alleyDetail, context), scope: 'alley',
        ...(alley.evidence === 'hypothesis' && { hypothesis: 'slash_as_alley' }) });
      lower.push({ kind: 'street_only', query: join(alley.road, context), scope: 'street' });
    } else if (house) {
      lower.push({ kind: 'street_only', query: join(road, context), scope: 'street' });
    }
    if (mapped && house) {
      lower.push({ kind: 'updated_admin_street', query: join(alley?.road ?? road, mapped.current), scope: 'street' });
    }
  }
  return { ...plan, parsed, variants: dedupe([...high, ...lower, ...existing.filter(v => v.scope === 'area')]) };
}

// Add candidate-driven retries only with independent administrative context and
// exact base-road evidence. Rows are not proof of house identity, their fields
// merely justify bounded alternative searches; no assignment of a ward occurs.
export function discoverVariants(plan, rawRows) {
  const parsed = plan.parsed;
  if (!parsed?.components.road || !parsed?.components.house_number || !Array.isArray(rawRows)) return [];
  const { road, house_number: house } = parsed.components;
  if (parsed.sources.road !== 'rules' || !parsed.detailIndexes.length) return [];
  const alley = parsed.alley ?? inferAlley(parsed.components);
  const baseRoad = alley?.road ?? road;
  const parts = plan.normalized.split(', ');
  const found = [];
  for (const row of rawRows) {
    const address = row?.address;
    if (address?.country_code !== 'vn') continue;
    const ward = adminContextEvidence(parts, address, plan);
    if (ward.status !== 'compatible') continue;
    // No ward guesses from display names, unrelated streets, or nearby roads.
    const observed = address.road || address.street ||
      (['road', 'street'].includes(row.addresstype) ? row.name : null);
    if (typeof observed !== 'string') continue;
    const observedAlley = parseAlleyRoad(observed);
    const baseMatches = roadKey(observedAlley?.road ?? observed) === roadKey(baseRoad);
    if (!baseMatches) continue;
    if (observedAlley && (!alley || normalize(observedAlley.number) !== normalize(alley.number))) continue;
    if (alley?.evidence === 'explicit' && observedAlley && observedAlley.prefix !== alley.prefix) continue;
    const context = ward.relationship === 'verified_mapping' ? plan.areas?.current
      : ward.ward ? [ward.ward, parsed.components.city] : null;
    if (!context?.length) continue;
    const evidence = { relationship: ward.relationship, observedRoad: observed, ...(ward.ward && { observedWard: ward.ward }) };
    found.push({ kind: 'observed_admin_address', query: join(house + ' ' + road, context), scope: 'address',
      hypothesis: 'candidate_supported_admin_context', evidence });
    if (observedAlley && alley?.remainingHouseNumber) {
      found.push({
        kind: 'observed_alley_address',
        query: join(alley.remainingHouseNumber + ' ' + observed, context),
        scope: 'address', hypothesis: 'candidate_supported_alley_context', evidence,
      });
      // Do not issue an unconstrained "5A" query; retain the full alley and city.
      found.push({ kind: 'observed_alley_only', query: join(observed, context), scope: 'alley',
        hypothesis: 'candidate_supported_alley_context', evidence });
    }
  }
  // Existing queries take precedence. The caller may splice new queries before
  // lower-priority fallbacks while respecting the same global cap.
  const known = new Set(plan.variants.map(variantKey));
  return dedupe(found).filter(variant => !known.has(variantKey(variant)))
    .slice(0, Math.max(0, MAX_QUERY_VARIANTS - plan.variants.length));
}
