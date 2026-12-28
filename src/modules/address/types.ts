export type AddressField =
  'house_number' | 'road' | 'hamlet' | 'ward' | 'district' | 'city' | 'country';
export type AddressComponents = Record<AddressField, string | null>;
// catalog: filled in later from the administrative catalog.
export type ComponentSource = 'rules' | 'service_scope' | 'catalog';

export interface AlleyRoad {
  prefix: string;
  number: string;
  road: string;
}

export interface Alley extends AlleyRoad {
  // explicit: written in the address. hypothesis: guessed from a slash in the house number.
  evidence: 'explicit' | 'hypothesis';
  remainingHouseNumber: string | null;
  originalHouseNumber: string | null;
}

// index is the position of the part in the normalized address.
export interface Locality {
  index: number;
  type: string;
  name: string;
  value: string;
  embedded?: true;
}

export interface UnclassifiedPart {
  index: number;
  value: string;
  hint?: 'possible_city' | 'possible_ward_or_legacy_district';
}

export interface ParsedParts {
  components: AddressComponents;
  sources: Partial<Record<AddressField, ComponentSource>>;
  unclassified: UnclassifiedPart[];
  detailIndexes: number[];
  localities?: Locality[];
  alley: Alley | null;
  reviewReason?: 'possible_admin_in_road';
}

export interface ParsedAddress extends ParsedParts {
  mode: 'rules';
  durationMs: number;
}

export interface ParserOptions {
  enhanced?: boolean;
  rural?: boolean;
}

export interface AddressParser {
  mode: 'rules';
  parse(normalized: string, parts?: string[]): Promise<ParsedAddress>;
}
