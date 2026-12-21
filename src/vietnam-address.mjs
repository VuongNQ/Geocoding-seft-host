// Syntax corrections only; never invent a street abbreviation or historic ward.
export const hamletPrefix = /^(thôn|ấp|làng|khu phố|xóm|bản|khóm|tổ(?: dân phố)?)\s+(.+)$/iu;
export function expandAdminPrefix(part) {
  const expansions={'tx.':'thị xã','tt.':'thị trấn','tp.':'thành phố','x.':'xã','p.':'phường','h.':'huyện','q.':'quận','t.':'tỉnh'};
  return String(part??'').replace(/^(tx\.|tt\.|tp\.|x\.|p\.|h\.|q\.|t\.)\s*/iu,(_,prefix)=>expansions[prefix.toLowerCase()]+' ');
}
export const adminTypes = /^(thành phố|tỉnh|quận|huyện|thị xã|phường|xã|thị trấn|đặc khu)\s+/iu;
export function normalizeAdminNumber(value) {
  return String(value ?? '').replace(/^(phường|quận)\s+0+(\d+)$/iu, '$1 $2');
}
export function normalizeVietnamParts(parts, {admin = true, rural = true} = {}) {
  return parts.flatMap(part => {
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
  return String(value ?? '').trim().replace(hamletPrefix, '$2').normalize('NFC')
    .toLocaleLowerCase('vi').replace(/\s+/gu, ' ');
}
