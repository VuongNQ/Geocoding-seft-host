import type { Alley, AlleyRoad, ParsedAddress, ParsedParts } from '../address/index.ts';
import type {
  AdminContextEvidence,
  AdminLevel,
  AdminMode,
  AdministrativeMapping,
  CatalogContext,
  Conversion,
  ConvertOptions,
  OsmAddress,
  Resolution,
} from '../administrative/index.ts';
import type {
  CandidatePoint,
  GeonamesObservation,
  LocalPointLookup,
  PolygonObservation,
  WofObservation,
  WofPointCheck,
} from '../geodata/index.ts';
import type { GoongPlace } from '../goong/index.ts';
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

export interface Evidence<Expected = unknown, Actual = unknown> {
  status: EvidenceStatus;
  expected: Expected | null;
  actual: Actual | null;
  reason: string;
}

export interface AdministrationEvidence extends Evidence {
  // The current ward of the row, when the former ward of the address was split.
  possibleWard?: string;
  levels?: (Evidence & { level: AdminLevel })[];
  context?: AdminContextEvidence;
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
    alley: Evidence<Alley, AlleyRoad>;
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
  queryKind: QueryKind | 'reverse' | 'goong';
  // Only on a Goong result; every other candidate comes from the main geocoder.
  provider?: 'goong';
  placeId?: string | null;
  // Only when confidence scoring is on.
  confidenceScore?: number;
  confidenceBreakdown?: ConfidenceBreakdown;
}

export interface CandidateRef extends Pick<
  Candidate,
  'label' | 'osmType' | 'osmId' | 'lat' | 'lon' | 'matchLevel' | 'provider' | 'placeId'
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

export type QueryKind =
  | 'normalized'
  | 'updated_admin'
  | 'area_only'
  | 'structured_address'
  | 'alley_address'
  | 'alley_address_full'
  | 'alley_only'
  | 'street_only'
  | 'updated_admin_street'
  | 'possible_admin_address'
  | 'possible_admin_street'
  | 'legacy_district_address'
  | 'legacy_district_street'
  | 'rural_unlabeled_locality'
  | 'rural_locality'
  | 'rural_locality_name'
  | 'rural_street'
  | 'ward_biased_address'
  | 'ward_biased_street'
  | 'observed_road_alias_address'
  | 'observed_road_alias_street'
  | 'observed_admin_address'
  | 'observed_alley_address'
  | 'observed_alley_only';
export type QueryScope = 'address' | 'detail' | 'street' | 'alley' | 'village' | 'area';

export interface QueryVariant {
  kind: QueryKind;
  query: string;
  scope?: QueryScope;
  structured?: Partial<Record<'street' | 'city' | 'county' | 'state' | 'postalcode', string>>;
  // west, south, east, north
  viewbox?: number[];
  // The query rests on a guess, so its candidates are never suggested.
  reviewOnly?: boolean;
  hypothesis?: string;
  evidence?: Record<string, unknown>;
}

export interface QueryPlan {
  normalized: string;
  parts: string[];
  detail: string[];
  areas: AdministrativeMapping | null;
  // Missing means legacy.
  adminMode?: AdminMode;
  variants: QueryVariant[];
  conversion?: Conversion | null;
  catalogContext?: CatalogContext | null;
  contextSearch?: Config['contextSearch'];
  ruralSearch?: Config['ruralSearch'];
  // Set by enrichPlan.
  parsed?: ParsedParts;
  fullQueryOnly?: true;
}

// A Nominatim row as documented upstream. Nothing validates it before candidateFrom does.
export interface NominatimRow {
  lat: string | number;
  lon: string | number;
  name?: string | null;
  display_name?: string;
  addresstype?: string;
  category?: string;
  osm_type?: string;
  osm_id?: number | string;
  address?: OsmAddress;
  namedetails?: Record<string, string> | null;
  boundingbox?: (string | number)[];
}

export interface SearchOptions {
  structured?: QueryVariant['structured'];
  viewbox?: string | number[];
  includeNames?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ReverseOptions {
  zoom?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface Provider {
  mode: Config['provider'];
  search(query: string, options?: SearchOptions): Promise<NominatimRow[]>;
  reverse?(lat: number, lon: number, options?: ReverseOptions): Promise<NominatimRow | null>;
  status(): Promise<{ status?: string; dataUpdated?: string | null; version?: string | null }>;
}

export interface ErrorDetails {
  reason: string;
  [key: string]: unknown;
}

export interface SearchAttempt extends QueryVariant {
  resultCount: number;
  // Raw rows, not validated.
  results: NominatimRow[];
  error?: ErrorDetails;
}

export interface ReverseValidation {
  status: 'disabled' | 'synthetic' | 'no_candidate' | 'unavailable' | 'observed' | 'no_match';
  candidateRef?: CandidatePoint;
  raw?: NominatimRow | null;
  evidence?: Candidate | null;
  error?: ErrorDetails;
  routingEligible?: false;
}

// What geocode() needs from the other modules, so that tests can pass simple stand-ins.
export interface PlaceObserver {
  observe(plan: QueryPlan): GeonamesObservation;
}

export interface PointObserver {
  observe(plan: QueryPlan): WofObservation;
  checkPoint?(observation: WofObservation, lat: number, lon: number): WofPointCheck;
}

export interface PolygonObserver {
  observe(
    candidates: Candidate[],
    conversion: Conversion | null | undefined,
    preferred: Candidate | null,
    providerMode: Provider['mode'],
  ): PolygonObservation;
  // Both return null when unsure, and when polygons may not change a result.
  provinceAt?(lat: number, lon: number): string | null;
  // west, south, east, north
  wardBox?(code: string): number[] | null;
}

export interface GeocodeAdminResolver {
  mode: AdminMode;
  convert(parts: string[], options?: ConvertOptions): Conversion;
  current?(parts: string[]): Conversion | null;
  recognizeContext?(parts: string[]): CatalogContext | null;
  resolve?(parts: string[], options?: { includeContext?: boolean }): Resolution;
}

// Asked once, and only when the main geocoder has no suggestion.
export interface Fallback {
  search(
    address: string,
    options: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<GoongPlace[]>;
}

export interface FallbackObservation {
  provider: 'goong';
  // not_needed: OSM has a suggestion. rejected: its suggestion lies outside the ward.
  status: 'not_needed' | 'skipped_incomplete' | 'found' | 'no_match' | 'rejected' | 'unavailable';
  resultCount?: number;
  error?: ErrorDetails;
}

export interface GeocodeOptions extends Partial<
  Pick<
    Config,
    | 'adaptiveSearch'
    | 'vnNormalization'
    | 'contextSearch'
    | 'ruralSearch'
    | 'confidenceScoring'
    | 'confidenceMinScore'
    | 'confidenceMinMargin'
  >
> {
  reverseMode?: Config['reverse'];
  wofPointMode?: Config['wofPoint'];
  adminResolver?: GeocodeAdminResolver;
  localPoints?: { lookup(address: string): LocalPointLookup };
  vnPolygon?: PolygonObserver;
  fallback?: Fallback;
  signal?: AbortSignal;
}

export interface GeocodeResult {
  mode: Config['provider'];
  normalizedAddress: string;
  addressParser: ParsedAddress;
  localAddressPoints?: LocalPointLookup;
  selection?: Selection;
  queryFeatures: Pick<Config, 'vnNormalization' | 'contextSearch' | 'ruralSearch'>;
  administrativeMapping: AdministrativeMapping | null;
  administrativeConversion?: Conversion;
  geonames?: GeonamesObservation;
  whosonfirst?: WofObservation;
  vnPolygon?: PolygonObservation;
  // Missing when no fallback is configured.
  fallback?: FallbackObservation;
  searchStatus: 'complete' | 'partial';
  // Also holds the upstream error reason of a partial search.
  searchStopReason: string;
  searchMetrics: {
    attempted: number;
    skipped: number;
    skippedVariants: { kind: string; reason: string }[];
  };
  reverseValidation: ReverseValidation;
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
  coordinateKind: 'synthetic' | 'osm_representative' | 'goong_representative';
  routingEligible: false;
  suggested: Candidate | null;
  attempts: SearchAttempt[];
  candidates: Candidate[];
}
