import type { Config } from '../shared/index.ts';

export type AdminMode = Config['admin'];
export type BoundaryMode = Config['boundary'];
export type AdminLevel = 'ward' | 'district' | 'city';
export type Direction = 'old_to_new' | 'new_to_old';

// The address object of a Nominatim row. OSM decides which fields are present.
export type OsmAddress = Record<string, string | undefined>;

export interface MappingSource {
  resolution?: string;
  url?: string;
  clause?: number;
  // sha256 of the administrative catalog, when the mapping comes from schema admin.
  catalog?: string;
  reference?: true;
}

// Both chains go from the smallest unit to the province.
export interface AdministrativeMapping {
  former: string[];
  current: string[];
  source: MappingSource;
}

export interface AdminContextEvidence {
  status: 'compatible' | 'unknown';
  relationship:
    | 'verified_mapping'
    | 'catalog_mapping'
    | 'legacy_ward'
    | 'legacy_district'
    | 'ambiguous_ward_or_district'
    | null;
  matchedChain?: 'former' | 'current' | null;
  ward?: string;
  source?: MappingSource;
}

// Rows of schema admin, see scripts/import-admin.mjs.
export interface CatalogSnapshot {
  revision: string;
  date: string;
  sha256: string;
  source: string;
}

export interface WardRow {
  code: string;
  name: string;
  province_code: string;
  province: string;
  resolution: string;
}

export interface MappingRow {
  old_code: string | null;
  old_ward: string;
  old_district: string | null;
  old_province: string | null;
  new_code: string;
  scope: string;
  old_alias: string | null;
}

export interface VerifiedPoint {
  lat: number;
  lon: number;
  accuracyMeters: number;
  verified: boolean;
}

export interface BoundarySnapshot {
  date: string;
  source: string;
  sha256: string;
  count: number;
}

export interface BoundaryEvidence {
  status:
    | 'disabled'
    | 'unavailable'
    | 'insufficient_point_accuracy'
    | 'invalid_position'
    | 'unique'
    | 'ambiguous';
  code?: string | null;
  checks?: { code?: string | null; relation: string }[];
  snapshot?: BoundarySnapshot;
}

export interface AdminBoundary {
  mode: BoundaryMode;
  status(): { mode: BoundaryMode; status: string; snapshot?: BoundarySnapshot | null };
  check(
    candidates: ConversionCandidate[],
    date: string | undefined,
    point: VerifiedPoint | null | undefined,
  ): BoundaryEvidence;
}

export interface ConversionCandidate {
  code?: string | null;
  provinceCode?: string;
  chain: string[];
  scope?: string;
  resolution?: string;
  source?: MappingSource;
}

export interface Conversion {
  status: 'disabled' | 'unresolved' | 'ambiguous' | 'exact' | 'current';
  reason?:
    | 'legacy_snapshot_only'
    | 'catalog_unavailable'
    | 'unsupported_or_unknown_source_snapshot'
    | 'legacy_chain_not_found'
    | 'historical_ward_type_mismatch'
    | 'multiple_or_partial_relations'
    | 'current_chain_not_found'
    | 'legacy_relation_not_found'
    | 'verified_point_boundary';
  direction?: Direction | null;
  sourceDate?: string;
  targetDate?: string;
  snapshot?: CatalogSnapshot;
  candidates: ConversionCandidate[];
  sourceCodes?: string[];
  sourceChain?: string[];
  referenceSourceChains?: string[][];
  mapping?: AdministrativeMapping;
  selected?: ConversionCandidate;
  boundary?: BoundaryEvidence;
}

export interface ConvertOptions {
  direction?: Direction | 'auto';
  sourceDate?: string;
  targetDate?: string;
  point?: VerifiedPoint | null;
}

// The trailing parts of the address that the catalog recognizes, with the level of each.
export interface CatalogContext {
  chain: string[];
  levels: AdminLevel[];
}

export interface Resolution {
  context: CatalogContext | null;
  conversion: Conversion;
}
