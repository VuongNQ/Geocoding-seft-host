// Syntax corrections only; never invent a street abbreviation or historic ward.
export const hamletPrefix = /^(thôn|ấp|làng|khu phố|xóm|bản|khóm|tổ(?: dân phố)?)\s+(.+)$/iu;
export function expandAdminPrefix(part) {
  const expansions = {
    'đk.': 'đặc khu',
    'tx.': 'thị xã',
    'tt.': 'thị trấn',
    'tp.': 'thành phố',
    'x.': 'xã',
    'p.': 'phường',
    'h.': 'huyện',
    'q.': 'quận',
    't.': 'tỉnh',
  };
  return String(part ?? '').replace(
    /^(đk\.|tx\.|tt\.|tp\.|x\.|p\.|h\.|q\.|t\.)\s*/iu,
    (_, prefix) => expansions[prefix.toLowerCase()] + ' ',
  );
}
export const adminTypes = /^(thành phố|tỉnh|quận|huyện|thị xã|phường|xã|thị trấn|đặc khu)\s+/iu;
export function normalizeAdminNumber(value) {
  return String(value ?? '').replace(/^(phường|quận)\s+0+(\d+)$/iu, '$1 $2');
}
export function normalizeVietnamParts(parts, { admin = true, rural = true } = {}) {
  const tokens = admin ? parts.flatMap(splitAdministrativeSuffix) : parts;
  return tokens.flatMap((part) => {
    if (admin && /^[-–—]+$/u.test(part)) return [];
    if (admin) part = normalizeAdminNumber(part);
    if (rural) {
      // A leading dash before a recognized rural locality is formatting noise.
      const trimmed = part.replace(/^[-–—]+\s*/u, '');
      if (hamletPrefix.test(trimmed)) part = trimmed;
    }
    return [part];
  });
}
export function localityName(value) {
  return String(value ?? '')
    .trim()
    .replace(hamletPrefix, '$2')
    .normalize('NFC')
    .toLocaleLowerCase('vi')
    .replace(/\s+/gu, ' ');
}

// Recover omitted delimiters only after a recognisable detail. In particular,
// "Đường Xã Đàn" has no street name before "Xã" and must stay intact.
const marker =
  /\s+(phường|xã|thị trấn|đặc khu|quận|huyện|thị xã|thành phố|tỉnh)(?=\s+\S)|\s+(p\.|x\.|tt\.|đk\.|q\.|h\.|tx\.|tp\.|t\.)(?=\s*\S)/giu;
const tiers = [
  /^(phường|xã|thị trấn|đặc khu) /iu,
  /^(quận|huyện|thị xã) /iu,
  /^(thành phố|tỉnh) /iu,
];

export function splitAdministrativeSuffix(part) {
  const marks = [...part.matchAll(marker)];
  if (!marks.length) return [part];
  const detail = part.slice(0, marks[0].index);
  const street = detail.replace(
    /^(?:(?:nhà(?: số)?|số)\s+)?\d+[\p{L}]?(?:[/-][\p{L}\d]+)*\s+/iu,
    '',
  );
  if (street === detail && !/^(đường|phố) /iu.test(detail)) return [part];
  if (/^(?:đường|phố)$/iu.test(street)) return [part];
  const suffix = marks.map((m, i) =>
    expandAdminPrefix(part.slice(m.index, marks[i + 1]?.index).trim()),
  );
  const levels = suffix.map((s) => tiers.findIndex((t) => t.test(s)));
  // A lone administrative-looking word may be part of a street name.
  if (levels[0] !== 0 || levels.some((level, i) => i && level <= levels[i - 1])) return [part];
  if (suffix.length === 1 && !/^(đường|phố) /iu.test(street) && !/^phường \d+$/iu.test(suffix[0]))
    return [part];
  return [detail, ...suffix];
}
