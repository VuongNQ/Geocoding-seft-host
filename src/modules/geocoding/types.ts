import type { ParsedAddress } from '../address/index.ts';
import type { Config } from '../shared/index.ts';

export type ObjectLevel =
  | 'address'
  | 'building'
  | 'alley'
  | 'street'
  | 'village'
  | 'ward'
  | 'locality'
  | 'district'
  | 'area'
  | 'unknown';
// What the candidate proves about the requested address, not what kind of object it is.
export type MatchLevel = ObjectLevel;

export type EvidenceStatus =
  | 'match'
  | 'mismatch'
  | 'partial'
  | 'unknown'
  | 'not_requested'
  | 'hypothesis_match'
  | 'possible_suffix';

export interface Evidence {
  status: EvidenceStatus;
  expected: unknown;
  actual: unknown;
  reason: string;
}

export interface AdministrationEvidence extends Evidence {
  levels?: (Evidence & { level: 'ward' | 'district' | 'city' })[];
  context?: { status: string; [key: string]: unknown };
}

export interface LocalityEvidence extends Evidence {
  matchedCount: number;
  requestedCount: number;
  namedObjectMatch: boolean;
}

export interface ConfidenceBreakdown {
  availableWeight: number;
  earned: number;
  components: { field: string; weight: number; status: string; earned: number }[];
}

export interface Candidate {
  // Missing when Nominatim returns a row without display_name.
  label?: string;
  matchLevel: MatchLevel;
  objectLevel: ObjectLevel;
  precision: 'exact_address' | Exclude<MatchLevel, 'address'>;
  // null: the evidence neither proves nor contradicts the administrative area.
  administrativeMatch: boolean | null;
  detailMatches: boolean;
  houseMatches: boolean;
  streetMatches: boolean;
  alleyMatches: boolean;
  validation: {
    house: Evidence;
    road: Evidence;
    alley: Evidence;
    administration: AdministrationEvidence;
    locality?: LocalityEvidence;
  };
  reviewOnly?: true;
  confidence: 'low' | 'review';
  routingEligible: false;
  lat: number;
  lon: number;
  osmType: string | null;
  osmId: number | string | null;
  queryKind: string;
  // Only when confidence scoring is on.
  confidenceScore?: number;
  confidenceBreakdown?: ConfidenceBreakdown;
}

export interface CandidateRef extends Pick<
  Candidate,
  'label' | 'osmType' | 'osmId' | 'lat' | 'lon' | 'matchLevel'
> {
  score: number;
}

export interface Selection {
  mode: 'apply';
  reason:
    | 'search_incomplete'
    | 'no_verified_detail'
    | 'no_candidate'
    | 'below_min_score'
    | 'ambiguous_score_margin'
    | 'score_margin_passed'
    | 'single_verified_candidate'
    | 'polygon_mismatch';
  minScore: number;
  minMargin: number;
  eligibleCount: number;
  comparisonScope: 'verified_address' | 'verified_village' | 'review_only';
  top: CandidateRef | null;
  runnerUp: CandidateRef | null;
  margin: number | null;
  routingEligible: false;
}

export interface QueryVariant {
  kind: string;
  query: string;
  scope?: string;
  structured?: Partial<Record<'street' | 'city' | 'county' | 'state' | 'postalcode', string>>;
  viewbox?: string | number[];
  [key: string]: unknown;
}

export interface SearchAttempt extends QueryVariant {
  resultCount: number;
  // Raw Nominatim rows, not validated.
  results: unknown[];
  error?: { reason: string; [key: string]: unknown };
}

// Reports of modules that are still JavaScript. Replace with their own types once converted.
export interface Observation {
  status: string;
  [key: string]: unknown;
}

export interface AdministrativeMapping {
  former: string[];
  current: string[];
  [key: string]: unknown;
}

export interface GeocodeResult {
  mode: Config['provider'];
  normalizedAddress: string;
  addressParser: ParsedAddress;
  localAddressPoints?: Observation;
  selection?: Selection;
  queryFeatures: Pick<Config, 'vnNormalization' | 'contextSearch' | 'ruralSearch'>;
  administrativeMapping: AdministrativeMapping | null;
  administrativeConversion?: Observation;
  geonames?: Observation;
  whosonfirst?: Observation;
  vnPolygon?: Observation;
  searchStatus: 'complete' | 'partial';
  // Also holds the upstream error reason of a partial search.
  searchStopReason: string;
  searchMetrics: {
    attempted: number;
    skipped: number;
    skippedVariants: { kind: string; reason: string }[];
  };
  reverseValidation: Observation;
  status: 'candidate' | 'needs_review' | 'unresolved';
  reason:
    | 'search_incomplete'
    | 'polygon_mismatch'
    | 'administrative_chain_and_address_match'
    | 'administrative_chain_and_village_match'
    | 'ambiguous_score_margin'
    | 'below_min_score'
    | 'verify_candidate'
    | 'no_candidate';
  coordinateKind: 'synthetic' | 'osm_representative';
  routingEligible: false;
  suggested: Candidate | null;
  attempts: SearchAttempt[];
  candidates: Candidate[];
}
