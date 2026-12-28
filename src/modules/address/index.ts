export { inputKey } from './address-key.ts';
export { createAddressParser, parseAlleyRoad, parsedAlley } from './address-parser.ts';
export {
  adminTypes,
  expandAdminPrefix,
  hamletPrefix,
  localityName,
  normalizeAdminNumber,
  normalizeVietnamParts,
} from './vietnam-address.ts';
export type {
  AddressComponents,
  AddressField,
  AddressParser,
  Alley,
  AlleyRoad,
  Locality,
  ParsedAddress,
  ParsedParts,
  ParserOptions,
  UnclassifiedPart,
} from './types.ts';
