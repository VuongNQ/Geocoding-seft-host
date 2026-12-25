// Shared comparison keys. Display values keep their original spelling.
export const normalizeText = (value) =>
  String(value ?? '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('vi');

// Also drops accents, so only use it where unaccented input is acceptable.
export const foldText = (value) =>
  normalizeText(value)
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .replaceAll('đ', 'd');

export const roadKey = (value) => normalizeText(value).replace(/^(đường|phố)\s+/u, '');
