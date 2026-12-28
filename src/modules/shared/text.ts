// Shared comparison keys. Display values keep their original spelling.
export const normalizeText = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('vi');

// Also drops accents, so only use it where unaccented input is acceptable.
export const foldText = (value: unknown): string =>
  normalizeText(value)
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .replaceAll('đ', 'd');

// "Hòa" and "Hoà" are the same syllable with the tone mark placed differently.
// Moving the mark to the end of the syllable makes both spellings compare equal
// while different tones ("Hòa", "Hóa") stay different.
const toneMark = /[\u0300\u0301\u0303\u0309\u0323]/gu;
export const toneKey = (value: unknown): string =>
  normalizeText(value)
    .normalize('NFD')
    .replace(/[\p{L}\p{Mn}]+/gu, (syllable) => {
      const tones = syllable.match(toneMark);
      return tones ? syllable.replace(toneMark, '') + tones.join('') : syllable;
    });

export const roadKey = (value: unknown): string =>
  normalizeText(value).replace(/^(đường|phố)\s+/u, '');
