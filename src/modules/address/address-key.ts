// Keep punctuation, accents, house suffixes, and administrative context intact.
// Only normalize representations that the existing pipeline treats identically.
export function inputKey(address: string): string {
  return address
    .normalize('NFC')
    .trim()
    .replace(/[ \t]+/gu, ' ')
    .replace(/ *, */gu, ', ');
}
