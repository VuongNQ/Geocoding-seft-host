import type { ParsedParts } from '../address/index.ts';
import type { AdministrativeMapping } from '../administrative/index.ts';
import type { Config } from '../shared/index.ts';

// longitude, latitude
export type Position = number[];
export type Ring = Position[];
export type Geometry =
  { type: 'Polygon'; coordinates: Ring[] } | { type: 'MultiPolygon'; coordinates: Ring[][] };

export interface PreparedBoundary {
  geometry: Geometry;
  // west, south, east, north
  bbox: [number, number, number, number];
  // Number of vertices.
  positions: number;
}

export type PointRelation = 'inside' | 'outside' | 'boundary' | 'unavailable';

// The parts of a query plan that the place observers read.
export interface ObservedPlan {
  normalized: string;
  parts?: string[];
  parsed?: ParsedParts;
  areas?: AdministrativeMapping | null;
}

export type SourceStatus = 'disabled' | 'ready' | 'unavailable';
export type NameStatus = SourceStatus | 'no_match' | 'found' | 'ambiguous';
export type NameMatch = 'name_or_alias' | 'accent_folded';

export interface GeonamesObservation {
  mode: 'off' | 'observe';
  status: NameStatus;
  snapshot: { date: string; sha256: string } | null;
  candidates: {
    id: number;
    name: string;
    featureCode: string;
    parents: string[];
    matchedParents: string[];
    nameMatch: NameMatch;
  }[];
  total: number;
  term?: string;
  parentFallback?: boolean;
}

export interface WofCandidate {
  id: number;
  name: string;
  placetype: string;
  lifecycle: string;
  parents: string[];
  matchedParents: string[];
  hierarchies: { id: number; name: string; placetype: string }[][];
  nameMatch: NameMatch;
  lat: number | null;
  lon: number | null;
  coordinateKind: string | null;
  geometrySource: string | null;
  routingEligible: false;
}

export interface WofStatus {
  mode: 'off' | 'observe';
  status: SourceStatus;
  snapshot: { date: string; sha256: string; revision: string; records: number } | null;
  source: string;
  license: string;
  boundaries: { status: SourceStatus; records: number };
}

export interface WofObservation extends Omit<WofStatus, 'status'> {
  status: NameStatus;
  candidates: WofCandidate[];
  total: number;
  term?: string;
  parentFallback?: boolean;
  // Added by the geocoder for its first candidates.
  pointChecks?: (WofPointCheck & { candidateRef: CandidatePoint })[];
}

export interface WofPointCheck {
  scope: 'contextual_wof_candidates';
  status:
    | 'disabled'
    | 'unavailable'
    | 'no_context'
    | 'no_geometry'
    | 'ambiguous'
    | 'partial'
    | 'inside'
    | 'boundary'
    | 'outside';
  reason?: 'boundary_index_unavailable' | 'invalid_coordinate';
  candidates: (Pick<WofCandidate, 'id' | 'name' | 'placetype' | 'lifecycle' | 'geometrySource'> & {
    relation: PointRelation;
  })[];
  observationTruncated: boolean;
  routingEligible: false;
}

export interface CandidatePoint {
  lat: number;
  lon: number;
  osmType: string | null;
  osmId: number | string | null;
}

export interface GisSnapshot {
  version: string;
  revision: string;
  date: string;
  sha256: string;
  provinces: number;
  wards: number;
}

export interface GisArea {
  code: string;
  name: string;
  relation: PointRelation;
}

export type SpatialStatus =
  | 'invalid_coordinate'
  | 'unavailable'
  | 'unique'
  | 'ambiguous'
  | 'boundary'
  | 'no_coverage'
  | 'inconsistent';

export interface PointArea {
  status: SpatialStatus;
  wards: (GisArea & { provinceCode: string })[];
  provinces: GisArea[];
}
export type PointLookup = (lat: number, lon: number) => Promise<PointArea>;

export type ExpectedArea =
  | { status: 'resolved'; wardCode: string; provinceCode: string | null }
  | { status: 'ambiguous'; wardCodes: string[] }
  | { status: 'no_context' };

export interface PolygonPointCheck {
  candidateIndex: number;
  candidateRef: CandidatePoint;
  status: SpatialStatus | ExpectedArea['status'] | 'match' | 'mismatch';
  spatialStatus: SpatialStatus;
  wards: PointArea['wards'];
  provinces: PointArea['provinces'];
}

export interface PolygonEvidence {
  expected: ExpectedArea;
  pointChecks: PolygonPointCheck[];
  truncated: boolean;
}

export interface PolygonStatus {
  mode: Config['vnPolygon'];
  status: SourceStatus;
  version: string;
  source: string;
  snapshot: GisSnapshot | null;
}

export interface PolygonObservation
  extends Omit<PolygonStatus, 'status'>, Partial<Omit<PolygonEvidence, 'pointChecks'>> {
  status: SourceStatus | 'synthetic' | 'no_candidate' | 'observed';
  pointChecks: PolygonPointCheck[];
  routingEligible: false;
}

export interface AddressPoint {
  lat: number;
  lon: number;
  source: string;
  verifiedAt: string | null;
}

export interface LocalPointLookup {
  status: SourceStatus | 'no_match' | 'exact' | 'ambiguous';
  candidates: AddressPoint[];
  total?: number;
  reviewOnly?: true;
  routingEligible?: false;
}
