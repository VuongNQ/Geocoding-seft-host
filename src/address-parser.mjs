import { hamletPrefix, adminTypes } from './vietnam-address.mjs';
// Explicit Vietnamese syntax takes precedence over statistical predictions.
const fields = ['house_number', 'road', 'hamlet', 'ward', 'district', 'city', 'country'];
const prefixes = [
  ['ward', /^(phường|xã|thị trấn)\s+(.+)$/iu],
  ['district', /^(quận|huyện|thị xã)\s+(.+)$/iu],
  ['city', /^(tỉnh|thành phố)\s+(.+)$/iu],
  ['hamlet', /^(thôn|ấp|làng|khu phố|xóm|bản)\s+(.+)$/iu],
];
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '').replaceAll('đ', 'd').trim();
const isHcm = (s) => ['ho chi minh', 'ho chi minh city', 'hcm', 'tphcm', 'tp hcm'].includes(fold(s).replace(/^thanh pho\s+/, ''));
const house = /^(?:số\s+)?(\d+[\p{L}]?(?:[/-](?:\d+[\p{L}]?|[\p{L}]))*)(?:\s+|$)(.*)$/iu;
const alleyRoad = /^(hẻm|ngõ|ngách|kiệt)\s+(\d+[\p{L}]?(?:\/\d+[\p{L}]?)*)\s+(?:(?:đường|phố)\s+)?(.+)$/iu;
const alleyOnly = /^(hẻm|ngõ|ngách|kiệt)\s+\d+[\p{L}]?(?:\/\d+[\p{L}]?)*$/iu;

export function parseAlleyRoad(road) {
  const match = String(road ?? '').trim().match(alleyRoad);
  if (!match) return null;
  return { prefix: match[1].toLocaleLowerCase('vi'), number: match[2].toUpperCase(), road: match[3] };
}

// A slash in a house number is not sufficient evidence that the first segment
// is an alley. Expose this as a query hypothesis, without changing the number.
export function inferAlley({ house_number = null, road = null } = {}) {
  const explicit = parseAlleyRoad(road);
  if (explicit) return { evidence: 'explicit', ...explicit, remainingHouseNumber: house_number, originalHouseNumber: house_number };
  if (!road || !house_number) return null;
  const match = String(house_number).match(/^(\d+)\/(\d+[\p{L}]?(?:\/\d+[\p{L}]?)*)$/iu);
  if (!match) return null;
  return { evidence: 'hypothesis', prefix: 'hẻm', number: match[1], road,
    remainingHouseNumber: match[2].toUpperCase(), originalHouseNumber: house_number };
}

export function parseRules(normalized, {enhanced=true,rural=true}={}) {
  const parts = normalized.split(', ').filter(Boolean);
  const components = Object.fromEntries(fields.map((field) => [field, null]));
  const sources = {};
  const unclassified = [];
  const detailIndexes = [];
  const localities = [];
  const set = (field, value, source = 'rules') => {
    if (!components[field] && value) { components[field] = value; sources[field] = source; }
  };
  set('country', 'Việt Nam', 'service_scope');
  for (const [index, part] of parts.entries()) {
    const ruralMatch = rural && part.match(hamletPrefix);
    // Preserve every distinct sublocality. A named hamlet plus a household group
    // still requests more detail than the hamlet representative point.
    if (ruralMatch) {
      localities.push({index, type:ruralMatch[1].toLocaleLowerCase('vi'), name:ruralMatch[2], value:part});
      if(components.hamlet && /^tổ(?: dân phố)?$/u.test(localities[0].type) && !/^tổ(?: dân phố)?$/iu.test(ruralMatch[1]))components.hamlet=ruralMatch[2];
      else set('hamlet', ruralMatch[2]);
      continue;
    }
    const embedded = rural && part.match(/^(.+?)\s+((?:thôn|ấp|khóm|khu phố|xóm|bản|làng)\s+.+)$/iu);
    if (embedded && /^(đường|phố)\s+/iu.test(embedded[1])) {
      set('road',embedded[1].replace(/^(đường|phố)\s+/iu,''));
      const h=embedded[2].match(hamletPrefix);
      set('hamlet',h[2]);
      localities.push({index,type:h[1].toLocaleLowerCase('vi'),name:h[2],value:embedded[2],embedded:true});
      detailIndexes.push(index);
      continue;
    }
    const match = prefixes.find(([, regex]) => regex.test(part));
    if (match) {
      if (enhanced && match[0]==='city' && /^thành phố\s+/iu.test(part) && index===parts.length-2 &&
          !isHcm(part)) { set('district',part.match(match[1])[2]); continue; }
      set(match[0], match[0] === 'city' && isHcm(part) ? 'Thành phố Hồ Chí Minh' : part.match(match[1])[2]);
    } else if (index === parts.length - 1 && isHcm(part)) {
      set('city', 'Thành phố Hồ Chí Minh');
    } else if (index === 0 && house.test(part)) {
      const [, number, rest] = part.match(house);
      set('house_number', number.toUpperCase());
      const ruralRest = rural && rest.match(hamletPrefix);
      if (ruralRest) {
        set('hamlet',ruralRest[2]);
        localities.push({index,type:ruralRest[1].toLocaleLowerCase('vi'),name:ruralRest[2],value:rest,embedded:true});
      } else if (rest) set('road', rest.replace(/^(đường|phố)\s+/iu, '').trim());
      detailIndexes.push(index);
    } else if (enhanced && index===1 && components.house_number && !components.road &&
        !components.hamlet && parts.length>=4 && parts.slice(2).some(p=>/^(phường|xã|thị trấn)\s+/iu.test(p)) &&
        !adminTypes.test(part) && !hamletPrefix.test(part) && !parseAlleyRoad(part) && !alleyOnly.test(part)) {
      // A separate house-number token followed by street text and an explicit
      // ward is a recoverable address structure. Do not assume a bare locality.
      set('road',part.replace(/^(đường|phố)\s+/iu,''),'rules');
      detailIndexes.push(index);
    } else if (/^(đường|phố)\s+/iu.test(part) || parseAlleyRoad(part) ||
        (alleyOnly.test(part) && /^(đường|phố)\s+/iu.test(parts[index + 1] ?? ''))) {
      const value = part.replace(/^(đường|phố)\s+/iu, '');
      if (alleyOnly.test(components.road ?? '') && /^(đường|phố)\s+/iu.test(part)) {
        components.road += ' ' + value; // explicitly separated alley and base road
      } else set('road', value);
      detailIndexes.push(index);
    } else if (index === parts.length - 1 && parts.length >= 2) {
      // A trailing unlabeled token is not proof of a province.
      unclassified.push({ index, value: part, hint: 'possible_city' });
    } else if (index === parts.length - 2 && components.house_number && isHcm(parts.at(-1))) {
      // Do not treat all HCMC names as districts after the administrative reform.
      unclassified.push({ index, value: part, hint: 'possible_ward_or_legacy_district' });
    } else {
      unclassified.push({ index, value: part });
    }
  }
  return { components, sources, unclassified, detailIndexes, ...(localities.length&&{localities}), alley: inferAlley(components) };
}

export function createAddressParser({ mode = 'rules', url, timeoutMs = 1500, fetcher = fetch, enhanced=true, rural=true } = {}) {
  if (!['rules', 'hybrid'].includes(mode)) throw new Error('Invalid ADDRESS_PARSER_MODE');
  const base = url ? new URL(url) : null;
  if (base && !['http:', 'https:'].includes(base.protocol)) throw new Error('Invalid LIBPOSTAL_URL');
  return {
    mode,
    async parse(normalized) {
      const start = performance.now();
      const result = parseRules(normalized,{enhanced,rural});
      let modelStatus = mode === 'rules' ? 'disabled' : 'unavailable';
      let model = [];
      if (mode === 'hybrid' && base) {
        try {
          const response = await fetcher(new URL('/parse', base), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address: normalized }), redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!response.ok) throw new Error('parser_http');
          const data = await response.json();
          if (!Array.isArray(data.components) || data.components.length > 100 ||
              !data.components.every((p) => typeof p.label === 'string' && typeof p.value === 'string')) throw new Error('invalid_parser_response');
          model = data.components;
          modelStatus = model.length ? 'ok' : 'empty';
        } catch { modelStatus = 'unavailable'; }
      }
      // Only recover detail fields from model when they are present in the original text.
      // Administrative predictions are visible as evidence, not accepted as verified geography.
      for (const { label, value } of model) {
        if (!['house_number', 'road'].includes(label) || result.components[label] || !value.trim()) continue;
        // A model frequently mistakes a hamlet/group/ward number for a house
        // or the name of a hamlet for a street. Keep such predictions raw.
        if (rural && result.localities?.length) continue;
        if (label === 'house_number' && !/^[0-9]+[\p{L}]?(?:[/-](?:\d+[\p{L}]?|[\p{L}]))*$/iu.test(value)) continue;
        const text = fold(normalized);
        const literal = fold(value);
        const index = text.indexOf(literal);
        if (index < 0 || /[\p{L}\p{N}/-]/u.test(text[index - 1] ?? '') || /[\p{L}\p{N}/-]/u.test(text[index + literal.length] ?? '')) continue;
        result.components[label] = label === 'house_number' ? value.toUpperCase() : value;
        result.sources[label] = 'libpostal';
      }
      result.alley = inferAlley(result.components);
      return { mode, modelStatus, ...result, model, durationMs: Number((performance.now() - start).toFixed(2)) };
    },
  };
}
